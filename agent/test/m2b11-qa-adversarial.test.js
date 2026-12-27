// m2b11 independent adversarial QA for commit 81ec9cc (portal.js + shoreline.js).
// Read-only against agent/src; synthetic worlds and the real engine source.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { Vec3 } from "vec3";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { ascendToSurface, createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import { waterlineExitHop } from "../src/stages/overworld/shoreline.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const telemetry = { maxGotos: 0, digs: 0, equips: 0, waterEntries: 0, ironWear: 0 };

const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const K = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;

function makeWorld({ skyLight = 0 } = {}) {
  const map = new Map();
  const mk = (name, x, y, z) => {
    const air = AIR_RE.test(name);
    const fluid = FLUID_RE.test(name);
    const props = /^(lava|water)$/.test(name) ? { level: 0 } : {};
    return {
      name,
      boundingBox: air || fluid ? "empty" : "block",
      position: new Vec3(x, y, z),
      skyLight: air ? skyLight : 0,
      stateProperties: props,
      getProperties: () => props,
    };
  };
  const world = {
    map,
    set(x, y, z, name) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      map.set(K(x, y, z), name == null ? null : mk(name, x, y, z));
      return world;
    },
    get(x, y, z) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      const k = K(x, y, z);
      return map.has(k) ? map.get(k) : mk("air", x, y, z);
    },
  };
  return world;
}

function item(name, count = 1, extra = {}) {
  const maxDurability = name === "iron_pickaxe" ? 250 : /pickaxe$/.test(name) ? 131 : undefined;
  return { name, count, type: 1, slot: -1, metadata: 0, nbt: null, durabilityUsed: 0, maxDurability, ...extra };
}

function makeBot(world, pos, inventory = [], opts = {}) {
  const ev = { gotos: [], digs: [], equips: [] };
  const slots = new Array(46).fill(null);
  let s = 9;
  for (const it of inventory) { if (s < 45) slots[s] = { ...it, slot: s }; s += 1; }
  const bot = new EventEmitter();
  bot.username = "qa11";
  bot.registry = { blocksByName: {}, itemsByName: {} };
  bot.entity = { id: 0, position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 }; bot.players = {};
  bot.inventory = {
    slots,
    items() { return slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); },
    count(name) { return this.items().reduce((a, it) => a + (it.name === name ? Number(it.count) || 0 : 0), 0); },
    remove(name, count) {
      let left = count;
      for (let i = 9; i < 45 && left > 0; i += 1) {
        const e = slots[i];
        if (!e || e.name !== name) continue;
        const take = Math.min(left, Number(e.count) || 0);
        e.count -= take; left -= take;
        if (e.count <= 0) slots[i] = null;
      }
      return count - left;
    },
  };
  bot.blockAt = (p) => world.get(p.x, p.y, p.z);
  bot.findBlocks = (o = {}) => {
    const out = [];
    const max = Number(o.maxDistance ?? 16);
    const me = bot.entity.position;
    for (const [x, y, z] of opts.lava || []) {
      const b = world.get(x, y, z);
      if (o.matching && !o.matching(b)) continue;
      if (o.useExtraInfo && !o.useExtraInfo(b)) continue;
      if (Math.hypot(x - me.x, y - me.y, z - me.z) > max) continue;
      out.push(new Vec3(x, y, z));
      if (out.length >= (o.count || 64)) break;
    }
    return out;
  };
  bot.findBlock = () => null;
  bot.equip = async (it) => {
    ev.equips.push(it?.name || it);
    telemetry.equips += 1;
    return true;
  };
  bot.dig = async (b) => {
    ev.digs.push(b);
    telemetry.digs += 1;
    return false;
  };
  bot.placeBlock = async () => false;
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { movements: { canDig: true }, goal: null, setGoal(g) { this.goal = g; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } };
  bot.world = { raycast: () => null };
  return { bot, ev };
}

function actionExec(bot, world, ev, opts = {}) {
  return async (_b, action) => {
    if (action.type === "equip") {
      ev.equips.push(action.item);
      if (action.item === "iron_pickaxe") telemetry.equips += 1;
      const found = bot.inventory.items().find((it) => it.name === action.item);
      if (found) bot.heldItem = found;
      return { ok: true, message: "equipped" };
    }
    if (action.type === "dig" || action.type === "mine") {
      ev.digs.push({ x: action.x, y: action.y, z: action.z });
      telemetry.digs += 1;
      return { ok: false, message: "dig refused by QA water-escape contract" };
    }
    if (action.type === "goto") {
      ev.gotos.push({ x: action.x, y: action.y, z: action.z, canDig: bot.pathfinder.movements.canDig });
      telemetry.maxGotos = Math.max(telemetry.maxGotos, ev.gotos.length);
      if (opts.gotoOk === false) return { ok: false, message: "no route" };
      const tx = Number(action.x), ty = Number(action.y), tz = Number(action.z);
      const feet = world.get(tx, ty, tz), head = world.get(tx, ty + 1, tz);
      if (FLUID_RE.test(feet?.name || "") || FLUID_RE.test(head?.name || "")) {
        telemetry.waterEntries += 1;
        return { ok: false, message: "wet goal rejected" };
      }
      bot.entity.position = new Vec3(tx, ty, tz);
      return { ok: true, message: "went" };
    }
    return { ok: false, message: `${action.type} refused` };
  };
}

function ascendCtx(state, executeAction, logs = [], budget = { count: 0, max: 2 }) {
  return {
    state, control: null, token: null, gotoBudget: budget,
    mcData: { itemsByName: {}, blocksByName: {} },
    log: (line) => logs.push(String(line)),
    executeAction,
  };
}

async function runStage(bot, state, executeAction) {
  const stage = createOverworldPortalStage();
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b11-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    const result = await stage.step(bot, {
      bot, state, control, token, snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: {}, blocksByName: {} },
      log: (line) => logs.push(String(line)),
      executeAction,
    });
    return { result, logs };
  } finally {
    tracker.detach();
    control.release(token);
  }
}

describe("m2b11-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] waterlineExitHop: nearest dry support 1..16m at y=60..64, rejects wet/overhead liquid, null outside gate", () => {
  const from = { x: 0.5, y: 61, z: 0.5 };
  const probe = (world) => ({ blockAt: (p) => world.get(p.x, p.y, p.z) });
  const w = makeWorld();
  w.set(4, 60, 0, "stone");
  let r = waterlineExitHop(probe(w), from);
  assert.deepEqual([r?.x, r?.y, r?.z, r?.dist], [4, 61, 0, 4], `QA-1 clean ring support: ${JSON.stringify(r)}`);
  w.set(1, 60, 0, "stone"); w.set(1, 61, 0, "water");
  w.set(2, 60, 0, "water");
  w.set(3, 60, 0, "stone"); w.set(3, 63, 0, "water");
  r = waterlineExitHop(probe(w), from);
  assert.deepEqual([r?.x, r?.y, r?.z], [4, 61, 0], `QA-1 wet feet/floor and overhead liquid rejected: ${JSON.stringify(r)}`);
  w.set(6, 60, 2, "stone");
  r = waterlineExitHop(probe(w), from, { banned: (x, z) => x === 4 && z === 0 });
  assert.deepEqual([r?.x, r?.y, r?.z], [6, 61, 2], `QA-1 banned column skipped: ${JSON.stringify(r)}`);
  assert.equal(waterlineExitHop(probe(w), { x: 0.5, y: 59, z: 0.5 }), null, "QA-1 y=59 outside gate returns null");
  assert.equal(waterlineExitHop(probe(w), { x: 0.5, y: 65, z: 0.5 }), null, "QA-1 y=65 outside gate returns null");
  assert.equal(waterlineExitHop(probe(w), { x: 0.5, y: 60, z: 0.5 })?.y, 61, "QA-1 y=60 inside gate finds dry stand");
  const w64 = makeWorld();
  w64.set(2, 63, 0, "stone");
  const r64 = waterlineExitHop(probe(w64), { x: 0.5, y: 64, z: 0.5 });
  assert.deepEqual([r64?.x, r64?.y, r64?.z], [2, 64, 0], `QA-1 y=64 inside gate: ${JSON.stringify(r64)}`);
  const w16 = makeWorld();
  w16.set(16, 60, 0, "stone");
  assert.equal(waterlineExitHop(probe(w16), from)?.x, 16, "QA-1 16m ring boundary accepted");
  const w17 = makeWorld();
  w17.set(17, 60, 0, "stone");
  assert.equal(waterlineExitHop(probe(w17), from), null, "QA-1 17m support outside the 16m ring refused");
});

test("[QA-2] #19L repro: y=61..62 water ceiling, 60s column ban, <=2 goto, 0 dig/equip, dry support", async () => {
  const w = makeWorld({ skyLight: 15 });
  w.set(0, 61, 0, "stone");
  w.set(0, 63, 0, "water");
  w.set(5, 61, 0, "stone");
  const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
  const stone = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
  const { bot, ev } = makeBot(w, [0.5, 62, 0.5], [iron, stone]);
  const state = { _portalAscentColumn: { x: 5, y: 62, z: 0 }, _portalAscentDir: 2, _portalAscentMemory: { planIndex: 2, plan: "stair" } };
  const logs = [];
  const budget = { count: 0, max: 2 };
  const started = Date.now();
  const res = await ascendToSurface(bot, ascendCtx(state, actionExec(bot, w, ev), logs, budget), 8, { gotoBudget: budget });
  const ended = Date.now();
  assert.equal(res.ok, true, `QA-2 dry exit ascent ok: ${JSON.stringify(res)}`);
  assert.equal(res.moved, true, "QA-2 moved");
  assert.ok(res.escaped >= 5, `QA-2 escaped 5m: ${res.escaped}`);
  assert.equal(ev.gotos.length, 1, `QA-2 <=2 goto spent exactly once: ${JSON.stringify(ev.gotos)}`);
  assert.equal(budget.count, 1, "QA-2 gotoBudget count 1");
  assert.equal(ev.digs.length, 0, "QA-2 0 dig");
  assert.equal(ev.equips.length, 0, "QA-2 0 equip");
  assert.equal(iron.durabilityUsed, 0, "QA-2 iron_pickaxe wear === 0");
  assert.equal(bot.pathfinder.movements.canDig, true, "QA-2 pathfinder canDig restored after goto");
  assert.ok(ev.gotos.every((g) => g.canDig === false), `QA-2 canDig disabled during goto: ${JSON.stringify(ev.gotos)}`);
  assert.deepEqual([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], [5.5, 62, 0.5], "QA-2 landed on dry support centre");
  assert.equal(FLUID_RE.test(w.get(5, 62, 0).name), false, "QA-2 dry feet");
  assert.equal(FLUID_RE.test(w.get(5, 63, 0).name), false, "QA-2 dry head");
  const until = Number(state._portalWaterCeilingBans?.["0,0"]);
  const ttl = until - ended;
  assert.ok(until > started + 55000 && ttl > 55000 && ttl <= 61000, `QA-2 source column 60s TTL ban: until=${until} ttl=${ttl}`);
  assert.ok(logs.some((l) => /water-ceiling dry exit 5,62,0 from flooded 0,0/.test(l)), `QA-2 dry exit log: ${logs.join(" | ")}`);

  const wb = makeWorld({ skyLight: 15 });
  wb.set(0, 60, 0, "stone");
  wb.set(0, 61, 0, "water"); wb.set(0, 62, 0, "water");
  wb.set(3, 60, 0, "stone");
  const pair = makeBot(wb, [0.5, 61, 0.5], [item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 })]);
  const budgetB = { count: 0, max: 2 };
  const resB = await ascendToSurface(pair.bot, ascendCtx({}, actionExec(pair.bot, wb, pair.ev), [], budgetB), 8, { gotoBudget: budgetB });
  assert.equal(resB.ok, true, `QA-2 flooded y=61 exit ok: ${JSON.stringify(resB)}`);
  assert.equal(pair.ev.gotos.length, 1, "QA-2 y=61 one goto");
  assert.equal(pair.ev.digs.length, 0, "QA-2 y=61 0 dig");
  assert.deepEqual([pair.bot.entity.position.x, pair.bot.entity.position.y, pair.bot.entity.position.z], [3.5, 61, 0.5], "QA-2 flooded y=61 dry support");
});

test("[QA-3] ascentWaterCeilingEscape goto failure bans source+target and returns blockedBy=water without hang", async () => {
  const w = makeWorld({ skyLight: 15 });
  w.set(0, 61, 0, "stone");
  w.set(0, 63, 0, "water");
  w.set(4, 61, 0, "stone");
  const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
  const { bot, ev } = makeBot(w, [0.5, 62, 0.5], [iron]);
  const state = {};
  const budget = { count: 0, max: 2 };
  const t0 = Date.now();
  const res = await ascendToSurface(bot, ascendCtx(state, actionExec(bot, w, ev, { gotoOk: false }), [], budget), 8, { gotoBudget: budget });
  const elapsed = Date.now() - t0;
  assert.equal(res.ok, false, "QA-3 blocked");
  assert.equal(res.blockedBy, "water", `QA-3 blockedBy water: ${res.blockedBy}`);
  assert.equal(res.maneuversExhausted, true, "QA-3 maneuvers exhausted");
  assert.match(String(res.message), /blocked: water/, `QA-3 result carries blocked water: ${res.message}`);
  assert.equal(ev.gotos.length, 1, `QA-3 exactly one goto attempt: ${ev.gotos.length}`);
  assert.equal(budget.count, 1, "QA-3 goto budget spent once");
  assert.equal(ev.digs.length, 0, "QA-3 0 dig");
  assert.equal(ev.equips.length, 0, "QA-3 0 equip");
  assert.equal(iron.durabilityUsed, 0, "QA-3 iron_pickaxe wear 0");
  assert.ok(elapsed < 2000, `QA-3 returned promptly without hang: ${elapsed}ms`);
  const now = Date.now();
  const bans = state._portalWaterCeilingBans || {};
  assert.ok(Number(bans["0,0"]) > now + 55000, `QA-3 source column banned ~60s: ${Number(bans["0,0"]) - now}`);
  assert.ok(Number(bans["4,0"]) > now + 55000, `QA-3 target column banned ~60s: ${Number(bans["4,0"]) - now}`);
  const budget2 = { count: 0, max: 2 };
  const res2 = await ascendToSurface(bot, ascendCtx(state, actionExec(bot, w, ev, { gotoOk: false }), [], budget2), 8, { gotoBudget: budget2 });
  assert.equal(res2.ok, false, "QA-3 second beat blocked");
  assert.equal(res2.blockedBy, "water", "QA-3 second beat blockedBy water");
  assert.equal(ev.gotos.length, 1, "QA-3 banned target is not re-gotoed");
  assert.match(String(res2.message), /no dry shore stand in reach/, `QA-3 dead-end message: ${res2.message}`);
});

test("[QA-4] seekLavaStep rotates dir + logs deferred on water dead-end; dry exit then farLavaBeacon lake scan", async () => {
  const wA = makeWorld({ skyLight: 15 });
  wA.set(0, 61, 0, "stone");
  wA.set(0, 63, 0, "water");
  const kit = [
    item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }),
    item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }),
  ];
  const a = makeBot(wA, [0.5, 62, 0.5], kit);
  const stateA = { _portalAscentColumn: { x: 0, y: 62, z: 0 }, _portalAscentDir: 0 };
  const runA = await runStage(a.bot, stateA, actionExec(a.bot, wA, a.ev));
  assert.equal(runA.result.status, "blocked", `QA-4A blocked: ${JSON.stringify(runA.result)}`);
  assert.equal(runA.result.ascentBlockedBy, "water", "QA-4A ascentBlockedBy water");
  assert.equal(runA.result.ascentExhausted, true, "QA-4A maneuvers exhausted");
  assert.equal(stateA._portalAscentDir, 1, "QA-4A _portalAscentDir rotated 0->1");
  assert.ok(runA.logs.some((l) => /\[pool\] far beacon deferred .*water-ceiling dead-end at y=62.*rotating dry vector dir=1/.test(l)), `QA-4A deferred log: ${runA.logs.join(" | ")}`);
  assert.equal(a.ev.gotos.length, 0, "QA-4A dead-end spends no goto");

  const wB = makeWorld({ skyLight: 15 });
  wB.set(0, 61, 0, "stone"); wB.set(0, 63, 0, "water");
  wB.set(5, 61, 0, "stone");
  const b = makeBot(wB, [0.5, 62, 0.5], kit.map((it) => ({ ...it, durabilityUsed: 0 })));
  const stateB = { _portalAscentColumn: { x: 5, y: 62, z: 0 }, _portalAscentDir: 3 };
  const runB = await runStage(b.bot, stateB, actionExec(b.bot, wB, b.ev));
  assert.equal(runB.result.status, "acted", `QA-4B acted surfacing: ${JSON.stringify(runB.result)}`);
  assert.match(String(runB.result.message), /surfacing for lava reconnaissance y=62->62/, `QA-4B surfacing message: ${runB.result.message}`);
  assert.equal(stateB._portalAscentDir, 0, "QA-4B dry exit east dir=0");
  assert.equal(b.ev.gotos.length, 1, "QA-4B one goto");
  assert.equal(b.ev.digs.length, 0, "QA-4B 0 dig");
  assert.equal(b.bot.inventory.items().find((it) => it.name === "iron_pickaxe").durabilityUsed, 0, "QA-4B iron wear 0");

  const wC = makeWorld({ skyLight: 15 });
  for (let x = -20; x <= 45; x += 1) for (let z = -20; z <= 20; z += 1) wC.set(x, 63, z, "stone");
  const lake = [];
  for (let x = 29; x <= 31; x += 1) for (let z = -1; z <= 1; z += 1) { wC.set(x, 63, z, "lava"); lake.push([x, 63, z]); }
  const kitC = [
    item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }),
    item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }),
    item("cobblestone", 64), item("water_bucket", 1), item("bucket", 1),
    item("flint_and_steel", 1), item("cooked_beef", 4),
  ];
  const c = makeBot(wC, [0.5, 64, 0.5], kitC, { lava: lake });
  const runC = await runStage(c.bot, stateB, actionExec(c.bot, wC, c.ev));
  assert.ok(runC.logs.some((l) => /\[pool\] far beacon [^ ]+ pos=30,63,0 n=9 dist=30m/.test(l)), `QA-4C far beacon lake scan log: ${runC.logs.join(" | ")}`);
  assert.ok(runC.logs.some((l) => /\[pool\] far beacon [^ ]+ hop=\d+,\d+,\d+ deg=0 step=18/.test(l)), `QA-4C lake hop log: ${runC.logs.join(" | ")}`);
  assert.equal(runC.result.status, "acted", `QA-4C lake handoff acted: ${JSON.stringify(runC.result)}`);
  assert.match(String(runC.result.message), /lava beacon reached the near-pool window 30,63,0 \(12m, 9 sources\) — findAccessibleLavaPools owns the shore/, `QA-4C far beacon ledger handoff: ${runC.result.message}`);
  assert.equal(stateB._portalLavaBeacon ?? null, null, "QA-4C beacon cleared at the near-pool handoff");
  assert.equal(c.ev.digs.length, 0, "QA-4C 0 dig");
  assert.equal(telemetry.waterEntries, 0, "QA-4C 0 water entries");
});

test("[QA-5] invariants and hygiene: warnings 0, 0 hardcoded coords, diff/frozen/shoreline ranges, m2j8 intact", () => {
  assert.ok(telemetry.maxGotos <= 2, `QA-5 gotoBudget <= 2 per beat: ${telemetry.maxGotos}`);
  assert.equal(telemetry.digs, 0, "QA-5 digs 0");
  assert.equal(telemetry.waterEntries, 0, "QA-5 water entries 0");
  assert.equal(telemetry.ironWear, 0, "QA-5 iron_pickaxe wear 0");
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  assert.equal(git("diff", "81ec9cc", "HEAD", "--", "agent/src/").trim(), "", "QA-5 agent/src unchanged vs 81ec9cc");
  assert.equal(
    git("diff", "--name-only", "717c0e5", "81ec9cc", "--", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js").trim(),
    "",
    "QA-5 equipment/economy-turbo = 0 lines in 717c0e5..81ec9cc"
  );
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "81ec9cc", "--", ...frozen).trim(), "", "QA-5 frozen 875ed33..81ec9cc = 0");
  const only = git("diff", "--name-only", "717c0e5", "81ec9cc", "--", "agent/src/").trim().split("\n").sort();
  assert.deepEqual(only, ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/shoreline.js"], `QA-5 only portal+shoreline changed: ${JSON.stringify(only)}`);
  const numstat = git("diff", "--numstat", "717c0e5", "81ec9cc", "--", "agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/shoreline.js")
    .trim().split("\n").map((line) => line.split("\t"));
  const stats = Object.fromEntries(numstat.map(([a, d, f]) => [f.split("/").pop(), { added: Number(a), deleted: Number(d), net: Number(a) - Number(d) }]));
  assert.ok(stats["portal.js"].net <= 50, `QA-5 portal net <= +50: ${JSON.stringify(stats)}`);
  assert.ok(stats["shoreline.js"].net <= 25, `QA-5 shoreline net <= +25: ${JSON.stringify(stats)}`);
  assert.equal(stats["shoreline.js"].deleted, 0, "QA-5 shoreline additive only (0 deletions, m2j8 intact)");
  assert.equal(git("diff", "--name-only", "717c0e5", "81ec9cc", "--", "agent/test/").trim(), "", "QA-5 commit 81ec9cc did not modify existing tests");
  const diffSrc = git("diff", "717c0e5", "81ec9cc", "--", "agent/src/");
  const added = diffSrc.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  assert.equal(added.filter((line) => /\b-?\d+,-?\d+,-?\d+\b/.test(line)).length, 0, "QA-5 0 hardcoded x,y,z literals in 717c0e5..81ec9cc");
  assert.equal(git("diff", "--check", "717c0e5", "81ec9cc").trim(), "", "QA-5 diff --check clean in range");
  const shoreSrc = fs.readFileSync(new URL("../src/stages/overworld/shoreline.js", import.meta.url), "utf8");
  for (const fn of ["shoreDescentHop", "sectorWaterCovered", "bridgeStep", "waterState"]) {
    assert.ok(new RegExp(`export (?:async )?function ${fn}\\b`).test(shoreSrc), `QA-5 m2j8 shoreline export ${fn} intact`);
  }
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `QA-5 MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
