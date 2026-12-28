import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import minecraft from "minecraft-data";
import recipes from "prismarine-recipe";
import { executeAction, computeCraftPlan } from "../src/actions.js";
import { mostWornStonePickaxe, toolRemainingUses } from "../src/core/equip.js";
import { collectSnapshot } from "../src/planner/snapshot.js";
import * as survival from "../src/stages/nether/nether-survival.js";
import * as tunnel from "../src/stages/nether/tunnel-escape.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { createNetherExpeditionStage } from "../src/stages/nether/expedition.js";

const eq = assert.deepStrictEqual, ok = assert.ok, data = minecraft("1.21.1");
const root = new URL("../../", import.meta.url), dir = "agent/src/stages/nether/";
const read = url => readFileSync(url, "utf8"), live = name => new URL(dir + name + ".js", root);
const key = p => [p.x, p.y, p.z].join(","), start = new Vec3(0.5, 64, 0.5);
const pick = "stone_pickaxe", table = "crafting_table", ore = "nether_gold_ore";
const locks = [undefined, false, true];
async function matrix(cases) {
  const errors = [];
  for (const [label, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errors.push(label + " → " + e.message); }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

// Only the selected URL changes. All dependencies resolve against the working tree.
async function load(name, tag, transform) {
  const url = live(name), source = transform(read(url));
  url.search = "m2s3=" + tag;
  const hook = registerHooks({ load(id, context, next) {
    return id === url.href ? { format: "module", shortCircuit: true, source } : next(id, context);
  } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const { scoutBfsReachable } = await load("travel", "bfs", s => s + "\nexport { scoutBfsReachable };");

// World overrides are also the searchable blocks. Move completion uses real goal events.
function world(floor = p => p.y < 64 ? "netherrack" : "air") {
  const bot = new EventEmitter(), blocks = new Map(), goals = [], events = [], hits = [], unlocked = [];
  const ctx = { state: { memory: {} }, mcData: data, gotoBudget: { count: 0, max: 2 } };
  const slots = Array(46).fill(null), items = () => slots.slice(9, 45).filter(Boolean);
  const count = id => items().reduce((n, it) => n + (it.type === id ? it.count : 0), 0);
  function add(name, n = 1, slot = slots.findIndex((it, i) => i >= 9 && i < 45 && !it)) {
    if (slot < 0 || slot > 45 || slots[slot]) throw Error("bag overflow");
    return slots[slot] = { name, slot, count: n, type: data.itemsByName[name]?.id };
  }
  function take(it, n) {
    if (!it || it.count < n) throw Error("missing ingredient");
    if (!(it.count -= n)) {
      slots[it.slot] = null;
      if (bot.heldItem === it) bot.heldItem = null;
    }
  }
  const put = (p, name) => blocks.set(key(p), { position: p, name });
  const iron = add("iron_pickaxe", 1, 36);
  Object.assign(iron, { maxDurability: 250, durabilityUsed: 0 });
  const track = what => { events.push(what); if (bot._toolLock !== true) unlocked.push(what); };
  Object.assign(bot, {
    entity: { position: start.clone(), eyeHeight: 1.62, onGround: true }, entities: {},
    health: 20, food: 20, game: { dimension: "the_nether" }, heldItem: iron,
    inventory: { items, slots, count }, setControlState() {}, clearControlStates() {}, async lookAt() {},
    blockAt(point) {
      const position = point.floored(), name = blocks.get(key(position))?.name ?? floor(position);
      return { position, name, type: data.blocksByName[name].id, canHarvest: () => true,
        boundingBox: /^(air|lava)$/.test(name) ? "empty" : "block" };
    },
    findBlocks({ matching, maxDistance, count, useExtraInfo }) {
      const dist = p => p.distanceTo(bot.entity.position);
      return [...blocks.values()].map(b => b.position).filter(p => dist(p) <= maxDistance &&
        matching(bot.blockAt(p)) && (!useExtraInfo || useExtraInfo(bot.blockAt(p))))
        .sort((a, b) => dist(a) - dist(b)).slice(0, count);
    },
    findBlock(opts) { const [p] = bot.findBlocks({ ...opts, count: 1 }); return p ? bot.blockAt(p) : null; },
    async equip(it, dest) {
      if (dest === "head") { slots[it.slot] = null; slots[5] = it; it.slot = 5; }
      else bot.heldItem = it;
    },
    async tossStack(it) { events.push("drop:" + it.name); slots[it.slot] = null; },
    async placeBlock(ref, face) {
      track("placed"); take(bot.heldItem, 1); put(ref.position.plus(face), table);
    },
    async dig(b) {
      track("dig:" + b.name);
      hits.push(bot.heldItem?.name);
      const held = bot.heldItem;
      if (held?.name.endsWith("_pickaxe")) held.durabilityUsed = (held.durabilityUsed ?? 0) + 1;
      put(b.position, "air");
      if (b.name === table) add(table);
    },
    pathfinder: { movements: { _ours: true, canDig: true }, setGoal(g) {
      this.goal = g;
      if (!g) return;
      const to = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
      goals.push({ to, forced: ctx.state._forceTunnelRelocate === true, canDig: this.movements.canDig });
      queueMicrotask(() => { bot.entity.position = to; bot.emit("goal_reached", g); });
    } },
  });

  // Use 1.21.1 recipes and apply the actual ingredient deltas. Keep equipment's
  // placement, confirmed-table craft, reclaim, dig guards and path budget live.
  const { Recipe } = recipes(data);
  const fits = (r, n) => r.delta.every(d => count(d.id) + n * d.count >= 0);
  bot.recipesFor = (id, _, min, bench) => {
    if (bench && id === data.itemsByName[pick].id) {
      track("confirmed");
      if (bot.fault === "sync") throw Error("recipe lookup failed");
      if (bot.fault === "refuse") return [];
    }
    return Recipe.find(id, null).filter(r => (!r.requiresTable || bench) && fits(r, 1));
  };
  bot.craft = async (r, n, bench) => {
    const name = data.items[r.result.id].name;
    track("make:" + name);
    if (name === pick && bot.fault === "async") throw Error("craft rejected");
    if ((r.requiresTable && bench?.name !== table) || !fits(r, n)) throw Error("invalid craft");
    for (const d of r.delta) {
      if (d.count < 0) take(items().find(it => it.type === d.id), -d.count * n);
      else if (data.items[d.id].stackSize === 1) {
        for (let i = 0; i < n * d.count; i++) add(data.items[d.id].name);
      } else {
        const it = items().find(it => it.type === d.id);
        if (it) it.count += n * d.count;
        else add(data.items[d.id].name, n * d.count);
      }
    }
    if (name === pick && bot.fault === "reseat") bot.heldItem = iron;
  };
  ctx.executeAction = async (_, a) => {
    events.push(a.type + ":" + (a.item || ""));
    if (a.type === "place" && bot.fault === "denied") return { ok: false };
    if (a.type !== "craft") return executeAction(bot, a, data);
    const bench = bot.findBlock({ matching: b => b.name === table, maxDistance: 4 });
    const [r] = bot.recipesFor(data.itemsByName[a.item].id, null, 1, bench);
    if (!r) return { ok: false };
    await bot.craft(r, computeCraftPlan(r, a.count).repetitions, bench);
    return { ok: true };
  };
  return { bot, ctx, add, put, goals, events, hits, unlocked, iron, items };
}

function kit({ wood = "birch_log", logs = 2, rock = "blackstone", stones = 3, sticks = 0,
  bench = false, lock, damage = 131, full = false, floor } = {}) {
  const w = world(floor), { bot, add } = w;
  if (lock !== undefined) bot._toolLock = lock;
  if (damage != null) add(pick).nbt = { type: "compound", value: { Damage: { type: "int", value: damage } } };
  add(rock, stones);
  if (logs) add(wood, logs);
  if (sticks) add("stick", sticks);
  if (bench) add(table);
  if (full) while (w.items().length < 36) add("dirt", 64);
  return w;
}
async function guarded(w, api = survival) {
  const { bot, hits, iron, ctx } = w, lock = Object.getOwnPropertyDescriptor(bot, "_toolLock");
  try { return await api.ensureNetherStonePickStep(bot, ctx); }
  finally {
    eq(Object.getOwnPropertyDescriptor(bot, "_toolLock"), lock, "restore exact lock");
    eq(hits.filter(h => h === iron.name), []);
    eq(toolRemainingUses(iron), 250);
    eq(w.unlocked, [], "unlocked craft or strike");
  }
}
async function crafted(w, api = survival) {
  const r = await guarded(w, api);
  eq(r?.reason, "craft-nether-pick", "missing craft-nether-pick");
  eq(toolRemainingUses(mostWornStonePickaxe(w.bot)), 131 - w.hits.filter(h => h === pick).length);
  eq(w.events.filter(e => ["placed", "confirmed", "dig:" + table].includes(e)), ["placed", "confirmed", "dig:" + table]);
  eq(w.hits.length, 1);
  ok(w.items().some(i => i.name === table), "bench actually reclaimed");
  eq(w.ctx.state._netherPickCraftFailUntil, 0);
}
async function cooled(w) {
  eq(await guarded(w), null);
  const until = w.ctx.state._netherPickCraftFailUntil;
  ok(until > Date.now(), "no failure cooldown");
  const before = [w.events.length, w.goals.length, w.hits.length];
  eq(await guarded(w), null);
  eq([w.events.length, w.goals.length, w.hits.length], before);
  eq(w.ctx.state._netherPickCraftFailUntil, until);
}
async function niche() {
  const w = kit({ logs: 0, sticks: 2, bench: true, damage: null,
    floor: p => p.y < 64 || (p.x === 1 && p.z === 0) ? "netherrack" : "air" });
  w.bot.fault = "denied";
  // Break a potentially unbounded placement → niche → recraft loop at the action boundary.
  let aborted = false;
  w.ctx.token = {};
  w.ctx.control = { exec(_, fn) {
    if (w.events.length < 60) return fn();
    aborted = true;
    throw Error("stop runaway recraft");
  } };
  await cooled(w);
  ok(w.events.includes("place:" + table));
  eq(aborted, false, "placement refused: reached 60 actions before cooldown (" +
    w.events.filter(e => e === "craft:" + pick).length + " pick requests)");
}

const pocket = (x, z) => world(p => Math.abs(p.x) <= x && Math.abs(p.z) <= z &&
  [64, 65].includes(p.y) ? "air" : "netherrack");
const bfs = w => scoutBfsReachable(w.bot, start, start.offset(80, 0, 0));
const macro = start.offset(-28, 0, 0), portal = start.offset(-31, 0, 0);
const post = () => ({ slot: 4, ring: 0, tunnelActive: false, tunnelOrigin: null, tunnelDir: null,
  everTunneled: true, macroEscapeOrigin: macro, portalPos: portal });
function next(w, course, api = tunnel, bans = null) {
  const search = bfs(w);
  eq(search.exhausted, true);
  const c = api.chooseTunnelVector(w.bot, start, search.cells, course, Date.now(), bans);
  ok(c, "missing frontier");
  return new Vec3(c.nx + 0.5, 64, c.nz + 0.5);
}
async function antiReturn(api = tunnel) {
  const w = world(p => p.x === -28 && p.z === 0 && [64, 65].includes(p.y) ? "air" : "netherrack"), course = {};
  w.bot.entity.position = macro.clone();
  w.add(pick);
  const env = { course, bfs: scoutBfsReachable(w.bot, macro, start), forcedRelocate: true };
  eq((await api.tunnelEscapeStep(w.bot, w.ctx, env)).reason, "tunnel-escape");
  const initial = { x: macro.x, y: macro.y, z: macro.z };
  eq(course.macroEscapeOrigin, initial);
  eq(course.everTunneled, true);
  const stop = pocket(0, 0), gold = new Vec3(-9, 64, 0);
  stop.put(gold, ore);
  Object.assign(course, { tunnelOrigin: start.offset(-22, 0, 0), portalPos: portal });
  eq(await api.tunnelEscapeStep(stop.bot, stop.ctx, { course, bfs: bfs(stop) }), null);
  eq([course.tunnelActive, course.tunnelOrigin, course.tunnelDir], [false, null, null]);
  eq([course.macroEscapeOrigin, course.everTunneled], [initial, true]);
  eq(stop.bot.findBlocks({ matching: b => b.name === ore, maxDistance: 32, count: 4 }), [gold]);
  for (const origin of [macro, portal]) {
    ok(gold.minus(start).dot(start.minus(origin)) < 0 && gold.distanceTo(origin) < start.distanceTo(origin));
    const to = next(stop, course, api);
    ok(to.distanceTo(origin) >= start.distanceTo(origin), "turned back toward origin: " + key(to));
  }
  ok(next(stop, { ...course, macroEscapeOrigin: null }, api).x > start.x);
}
function distinctPortal() {
  const w = pocket(2, 2), p = start.offset(-14, 0, 14), course = { ...post(), portalPos: p };
  const gold = new Vec3(1, 64, 8), neutral = next(w, course);
  ok(neutral.distanceTo(p) >= start.distanceTo(p) && neutral.distanceTo(macro) >= 28);
  ok(gold.minus(start).dot(start.minus(p)) < 0 && gold.distanceTo(p) < start.distanceTo(p) - 2);
  w.put(gold, ore);
  const to = next(w, course);
  ok(to.distanceTo(p) >= start.distanceTo(p), "gold turns toward distinct portal: " +
    start.distanceTo(p).toFixed(3) + " → " + to.distanceTo(p).toFixed(3) + " at " + key(to));
}
async function travelChecks() {
  for (const origin of [macro, null]) {
    const w = pocket(6, 0), course = { ...post(), macroEscapeOrigin: origin, portalPos: null };
    eq(bfs(w).exhausted, true);
    Object.assign(w.ctx.state, { netherPortalPos: portal, _plannerScoutCourse: course });
    eq((await scoutStep(w.bot, w.ctx, { label: "gold" })).status, "acted");
    eq(w.goals.length, 1);
    ok(w.goals[0].to.x > start.x, "backTrack must reject the west BFS alternative");
    eq([course.everTunneled, course.macroEscapeOrigin, course.portalPos.x], [true, origin, portal.x]);
  }
  const w = world(), c = w.ctx.state._plannerScoutCourse = { ...post(), tunnelActive: true,
    tunnelOrigin: macro, tunnelDir: { dx: 1, dz: 0, dy: 0 } };
  eq(bfs(w).exhausted, false);
  eq((await scoutStep(w.bot, w.ctx)).status, "acted");
  eq([c.tunnelActive, c.tunnelOrigin, c.tunnelDir, c.macroEscapeOrigin, c.everTunneled], [false, null, null, null, false]);
}

const A = "40,35,-20", B = "42,35,-24", C = "46,34,-23";
function approach(w, k = A, end = 12.8, api = survival) {
  return api.recordNetherGoldStep(w.bot, w.ctx, { reason: "gold-ore-approach",
    message: "approached nether_gold_ore at " + k + " (14.1m -> " + end + "m)" });
}
function stalls(keys, api = survival, w = world()) {
  for (const [i, k] of keys.entries()) {
    eq(approach(w, k, 12.8, api), i === keys.length - 1, "redirect at step " + (i + 1));
    if (i < keys.length - 1) eq(w.ctx.state._netherGoldStall.totalStalls, i + 1);
  }
  const s = w.ctx.state, g = s._netherGoldStall;
  for (const map of [g.bannedKeys, s._oreFailBan, s.memory.unreachableIronOres]) ok(map[keys.at(-1)] > Date.now());
  ok(g.cooldownUntil > Date.now());
  eq([s._forceTunnelRelocate, s.memory._forceTunnelRelocate], [true, true]);
  return w;
}
function resetAfterGain(w, name, n) {
  w.add(name, n);
  eq(survival.netherGoldApproachBlocked(w.bot, w.ctx), false, "pickup ignored: " + name);
  const g = w.ctx.state._netherGoldStall;
  eq([g.totalStalls, g.keys, g.cooldownUntil], [0, {}, 0]);
}
function expedition() {
  const w = world(), stage = createNetherExpeditionStage();
  w.add("iron_chestplate", 1, 6); w.add("iron_leggings", 1, 7); w.add("shield", 1, 45);
  w.add("cooked_beef", 32); w.add(pick);
  w.put(new Vec3(0, 64, -2), table);
  w.step = async () => {
    w.ctx.snapshot = collectSnapshot(w.bot, w.ctx.state);
    w.ctx.gotoBudget = { count: 0, max: 2 };
    const n = w.goals.length, r = await stage.step(w.bot, w.ctx);
    ok(w.goals.length - n <= 2 && w.ctx.gotoBudget.count <= 2, "goto budget exceeded");
    return r;
  };
  return w;
}
async function helmet(ingots, nuggets) {
  const w = expedition();
  if (ingots) w.add("gold_ingot", ingots);
  if (nuggets) w.add("gold_nugget", nuggets);
  stalls([A, A, A], survival, w);
  const g = w.ctx.state._netherGoldStall;
  eq(survival.netherGoldApproachBlocked(w.bot, w.ctx), false);
  ok(g.cooldownUntil > Date.now(), "craftability must override a live cooldown");
  for (let i = ingots; i < 5; i++) eq((await w.step()).reason, "craft-gold-ingot");
  eq((await w.step()).reason, "craft-gold-helmet");
  eq(w.bot.inventory.slots[5]?.name, "golden_helmet");
  eq(w.goals, []);
}
async function redirect(n) {
  const w = expedition(), path = [];
  for (let i = 0; i < n; i++) {
    if (path.length) w.put(path.at(-1), "air");
    const dx = n === 3 ? 14 : [14, 0, -14][i % 3];
    path.push(new Vec3(dx, 64, dx ? 0 : 14));
    w.put(path.at(-1), ore);
    w.bot.entity.position = start.clone();
    const r = await w.step();
    if (i < n - 1) eq(r.reason, "gold-ore-approach");
    else eq(r.phase, "gold");
    eq(w.ctx.gotoBudget.count, i < n - 1 ? 1 : 2);
  }
  const first = Array(n).fill(false);
  eq(w.goals.map(g => g.forced), [...first, true]);
  ok(w.ctx.state._netherGoldStall.bannedKeys[key(path.at(-1))] > Date.now());
  ok(w.goals.every(g => !g.canDig));
  eq(survival.netherGoldApproachBlocked(w.bot, w.ctx), true);
  w.put(w.bot.entity.position.floored().offset(0, 0, 14), ore);
  const calls = w.events.length;
  eq((await w.step()).phase, "gold");
  eq(w.events.length, calls, "blocked approach issued an equipment action");
  eq(w.goals.map(g => g.forced), [...first, true, true]);
}

describe("m2s-3-qa independent Nether survival", () => {
  const warnings = [], onWarn = w => warnings.push(w.message);
  before(() => process.on("warning", onWarn));
  after(() => { process.off("warning", onWarn); eq(warnings, []); });

  test("[QA-1] recipes, bag pressure, NBT, iron reserve, exact hand lock and cooldown", async () => {
    const cases = { niche,
      mixedWood: () => { const w = kit({ logs: 1 }); w.add("spruce_log"); return crafted(w); },
      async onePickEnough() {
        await crafted(kit({ stones: 3, sticks: 2, logs: 1 }));
        await crafted(kit({ stones: 6, sticks: 2, logs: 1 }));
      },
      async ironReseatedBeforeReclaim() {
        const w = kit();
        w.bot.fault = "reseat";
        await crafted(w);
        eq(w.hits, [pick], "harvest guard must replace iron before the strike");
      },
      full: async () => {
        const w = kit({ full: true });
        eq(w.items().length, 36);
        await crafted(w);
        eq(w.events[0], "drop:dirt");
        ok(w.ctx.state.memory.ironTunnel.junkDrop.freeAfter > 0);
      },
    };
    for (const lock of locks) {
      for (const wood of ["birch_log", "spruce_log", "crimson_stem", "warped_stem"]) {
        cases[wood + lock] = () => crafted(kit({ wood, lock }));
      }
      for (const rock of ["cobblestone", "cobbled_deepslate", "blackstone"]) {
        cases[rock + lock] = () => crafted(kit({ rock, lock, bench: true, logs: 1 }));
      }
      for (const fault of ["sync", "async", "refuse", "noDry"]) cases[fault + lock] = async () => {
        const island = p => p.y >= 64 ? "air" : p.x || p.z ? "lava" : "netherrack";
        const w = kit({ lock, floor: fault === "noDry" ? island : undefined });
        w.bot.fault = fault;
        await cooled(w);
        eq(w.events.includes("placed"), fault !== "noDry");
        eq(w.events.includes("confirmed"), fault !== "noDry");
        eq(w.events.includes("make:" + pick), fault === "async");
      };
    }
    for (const mode of ["short", "working", "overworld"]) cases[mode] = async () => {
      const w = kit({ logs: mode === "short" ? 1 : 2, damage: mode === "working" ? 94 : 131 });
      if (mode === "overworld") w.bot.game.dimension = "overworld";
      if (mode === "working") eq(toolRemainingUses(mostWornStonePickaxe(w.bot)), 37);
      eq(await guarded(w), null);
      eq([w.events, w.goals], [[], []]);
    };
    await matrix(cases);
  });

  test("[QA-2] reset at 22m, backward and banned gold, BFS backTrack and open exit", async () => {
    await matrix({ antiReturn, distinctPortal, travelChecks, attraction() {
      for (const [radius, course] of [[0, { macroEscapeOrigin: start.offset(-3, 0, 0) }], [2, post()]]) {
        const w = pocket(radius, radius), gold = new Vec3(1, 64, 8), neutral = next(w, course);
        w.put(gold, ore);
        const attracted = next(w, course);
        ok(attracted.z > neutral.z && attracted.distanceTo(gold) < neutral.distanceTo(gold));
        eq(next(w, course, tunnel, { [key(gold)]: Date.now() + 60000 }), neutral);
        eq(next(w, course, tunnel, { [key(gold)]: Date.now() - 1 }), attracted);
      }
    } });
  });

  test("[QA-3] per-vein and total stalls, genuine progress, scout redirect and helmet priority", async () => {
    await matrix({
      single: () => stalls([A, A, A]), rotated: () => stalls([A, B, C, A, B, C]),
      pairs: () => stalls([A, A, B, B, C, C]), redirect3: () => redirect(3), redirect6: () => redirect(6),
      ingots: () => helmet(5, 0), nuggets: () => helmet(0, 45), combined: () => helmet(3, 18),
      async oneShort() {
        const w = expedition();
        w.add("gold_ingot", 4); w.add("gold_nugget", 8);
        stalls([A, A, A], survival, w);
        eq(survival.netherGoldApproachBlocked(w.bot, w.ctx), true);
        eq((await w.step()).phase, "gold");
        eq(w.goals.map(g => g.forced), [true]);
        eq(w.events, []);
      },
      distance() {
        const w = world();
        approach(w); approach(w, A, 12.3);
        const g = w.ctx.state._netherGoldStall;
        eq(g.keys[A], { best: 12.8, stalls: 2 });
        eq(approach(w, A, 12.2), false);
        eq([g.keys[A], g.totalStalls], [{ best: 12.2, stalls: 0 }, 0]);
      },
      pickups() {
        for (const name of ["gold_nugget", "raw_gold", "gold_ingot", ore, "golden_helmet", "gold_helmet"]) {
          const w = world();
          approach(w); approach(w);
          resetAfterGain(w, name, 1);
          resetAfterGain(stalls([A, A, A]), name, 1);
        }
      },
      async afterConversion() {
        const w = expedition();
        w.add("gold_nugget", 9);
        eq((await w.step()).reason, "craft-gold-ingot");
        eq(w.items().filter(i => i.name === "gold_ingot").length, 1);
        stalls([A, A, A], survival, w);
        resetAfterGain(w, "gold_nugget", 4);
      },
      concurrentPickup() {
        const w = world();
        approach(w); approach(w);
        w.add("gold_nugget", 3);
        eq(approach(w), false);
        const g = w.ctx.state._netherGoldStall;
        eq([g.totalStalls, g.keys, g.cooldownUntil], [0, {}, 0], "pickup during approach");
      },
    });
  });

  test("[QA-4] three live baseline → failing in-memory mutant controls", async () => {
    function replace(s, from, to) {
      eq(s.split(from).length, 2, "unique mutant anchor " + from);
      return s.replace(from, to);
    }
    await crafted(kit());
    const noPick = await load("nether-survival", "pick", s => replace(s,
      "ensureNetherStonePickStep(bot, ctx) {", "ensureNetherStonePickStep(bot, ctx) { return null;"));
    await assert.rejects(crafted(kit(), noPick), { code: "ERR_ASSERTION", message: /missing craft-nether-pick/ });
    await antiReturn();
    const noMacro = await load("tunnel-escape", "macro", s => replace(replace(s,
      "score += macroEscapeAdjust(cand, { me, course, origin });", ""),
      "rawGold && !suppressGoldBonus(rawGold, me, course, bannedGoldKeys)", "rawGold"));
    await assert.rejects(antiReturn(noMacro), { code: "ERR_ASSERTION", message: /turned back toward origin: -0.5,/ });
    const noStalls = await load("nether-survival", "stalls", s => replace(s,
      "rec.stalls >= GOLD_STALL_PER_KEY || stall.totalStalls >= GOLD_STALL_TOTAL", "false"));
    for (const keys of [[A, A, A], [A, B, C, A, B, C]]) {
      stalls(keys);
      assert.throws(() => stalls(keys, noStalls), { code: "ERR_ASSERTION", message: /redirect at step [36]/ });
    }
  });

  test("[QA-5] pinned scope, frozen cores, line limits, DAG, seed literals and hygiene", async () => {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const stat = git("diff", "--numstat", "6c9a5dd", "9599f28", "--", "agent/src/");
    const rows = stat.trim().split("\n").map(line => line.split("\t"));
    eq(rows, [["14", "0", dir + "expedition.js"], ["294", "0", dir + "nether-survival.js"],
      ["10", "5", dir + "travel.js"], ["7", "7", dir + "tunnel-escape.js"]]);
    eq(git("diff", "--numstat", "6c9a5dd", "9599f28", "--"), stat);
    for (const [i, cap] of [[0, 45], [1, 350], [2, 35]]) ok(rows[i][0] - rows[i][1] <= cap);
    const frozen = ["progression", "selftest", "insurance"].map(n => "agent/src/" + n + ".js");
    const cast = "agent/src/stages/overworld/speedrun-cast.js";
    const protectedPaths = [dir + "equipment.js", dir + "economy-turbo.js", "agent/test/", cast,
      ...["core/", "actions.js", "combat-reflex.js", "combat/", "planner/goal-planner.js",
        "stages/overworld/portal.js", "stages/overworld/portal/"].map(n => "agent/src/" + n)];
    eq(git("diff", "6c9a5dd", "9599f28", "--", ...protectedPaths), "");
    eq(git("diff", "6c9a5dd", "9599f28", "--", ...frozen), "");
    eq(git("diff", "875ed33", "9599f28", "--", ...frozen), "");
    const lines = s => s.split("\n").length - 1;
    eq(lines(read(live("tunnel-escape"))), 319);
    ok(lines(read(live("nether-survival"))) <= 350);
    eq(lines(read(live("economy-turbo"))), 350);
    const castText = read(new URL(cast, root));
    assert.match(castText.split("\n")[699], /^export async function coolStarterPadStep\(/);
    eq(castText.match(/^import\b.*$/gm), ['import { Vec3 } from "vec3";']);
    eq(Object.keys(await import(new URL(cast, root))).length, 18);

    // Historical blobs are data for the static graph only.
    const files = git("ls-tree", "-r", "--name-only", "9599f28", "--", dir).trim().split("\n");
    const graph = new Map(), active = new Set(), done = new Set(), cycles = [];
    for (const f of files.filter(f => f.endsWith(".js"))) {
      const source = git("show", "9599f28:" + f);
      const deps = [...source.matchAll(/\b(?:from\s*|import\s*\(?\s*)["'](\.[^"']+)["']/g)];
      graph.set(f, deps.map(m => new URL(m[1], "file:///" + f).pathname.slice(1)));
    }
    function visit(f) {
      if (active.has(f)) return cycles.push([...active, f]);
      if (!graph.has(f) || done.has(f)) return;
      active.add(f); graph.get(f).forEach(visit); active.delete(f); done.add(f);
    }
    for (const f of graph.keys()) visit(f);
    eq(cycles, []);
    ok(!graph.get(dir + "tunnel-escape.js").includes(dir + "travel.js"));
    for (const n of ["expedition", "travel", "tunnel-escape"])
      ok(!graph.get(dir + "nether-survival.js").includes(dir + n + ".js"));
    const delta = git("diff", "-U0", "6c9a5dd", "9599f28", "--", "agent/src/");
    const added = delta.split("\n").filter(l => /^\+(?!\+\+)/.test(l));
    eq(added.length, 325);
    const code = added.join("\n");
    const coordinates = /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/;
    eq(added.filter(l => coordinates.test(l)), ["+    for (const dy of [0, -1, 1, -2]) {"]);
    for (const seed of ["28,35,-12", "24,43,-3", "18,43,-27", "25.3", "9.64", "-14.5", "23.73", "19,41,10"])
      ok(!code.replace(/\s/g, "").includes(seed), seed);

    const self = read(new URL(import.meta.url));
    ok(lines(self) <= 550 && /\S\n$/.test(self));
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(|\bgit\s+diff\b/);
    for (const forbidden of ["HE" + "AD", "server/" + "speedrun1"]) ok(!self.includes(forbidden));
    const calls = self.split("\n").filter(l => /git\("diff"/.test(l));
    eq(calls.length, 6);
    for (const l of calls) assert.match(l, /"(?:6c9a5dd|875ed33)", "9599f28", "--"/);
    eq(self.match(/process\.on\("warning"/g)?.length, 1);
    eq(self.match(/process\.off\("warning"/g)?.length, 1);
    assert.match(self, /^  before\(\(\) => process\.on\("warning", onWarn\)\);$/m);
    assert.match(self, /^  after\(\(\) => \{ process\.off\("warning", onWarn\);/m);
    eq(process.listeners("warning").filter(fn => fn === onWarn).length, 1);
    await flush();
    eq(warnings, []);
  });
});
