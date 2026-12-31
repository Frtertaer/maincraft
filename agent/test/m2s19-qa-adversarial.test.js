import { describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { Vec3 } from "vec3";
import minecraftData from "minecraft-data";
import { CombatReflex } from "../src/combat-reflex.js";
import * as barter from "../src/stages/nether/barter.js";
import * as expedition from "../src/stages/nether/expedition.js";

const src = new URL("../src/", import.meta.url), nether = "stages/nether/";
const read = file => readFileSync(new URL(file, src), "utf8");
const data = minecraftData("1.21.1"), origin = new Vec3(24.5, 60, 32.5);
const payouts = { spectral_arrow: 7, potion: 1, splash_potion: 1, ender_pearl: 2, gravel: 8,
  blackstone: 12, enchanted_book: 1, iron_boots: 1, obsidian: 1, crying_obsidian: 2, iron_nugget: 14,
  quartz: 6, string: 4, leather: 3, fire_charge: 1, soul_sand: 5, nether_brick: 4 };

// Keep independent reproductions visible even when the first assertion fails.
async function scenarios(run) {
  const failures = [], original = Date.now;
  try {
    await run(async (label, fn) => {
      try { await fn(); }
      catch (e) { failures.push(label + " — " + (e.code === "ERR_ASSERTION" ? e.message : e.stack)); }
    });
  } finally { Date.now = original; }
  if (failures.length) assert.fail(failures.join("\n"));
}

function world() {
  let now = 0;
  Date.now = () => now;
  const slots = Array(46).fill(null), log = [], goals = [], controls = [], digs = [], tosses = [];
  const state = {}, exact = {}, terrain = new Map();
  function add(name, count, slot = slots.indexOf(null, 9)) {
    const stack = slots.find(i => i?.name === name) || (slots[slot] = {
      ...data.itemsByName[name], type: data.itemsByName[name].id, slot, count: 0, durabilityUsed: 0 });
    stack.count += count;
    exact[name] = stack.count;
    return stack;
  }
  const iron = add("iron_pickaxe", 1, 36), stone = add("stone_pickaxe", 1, 37);
  add("golden_helmet", 1, 5);
  const gold = add("gold_ingot", 2);
  const pig = { id: 2, name: "piglin", type: "mob", position: origin.offset(3, 0, 0), health: 16, isValid: true };
  const entities = { 2: pig };
  function drop(id, name, position) {
    const item = { name, count: payouts[name] || 1 };
    entities[id] = { id, name: "item", position, item, getDroppedItem: () => item };
  }
  const bot = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: origin.clone(), height: 1.8, onGround: true, metadata: [0] },
    entities, game: { dimension: "the_nether" }, registry: data, health: 20, food: 20,
    inventory: { items: () => slots.filter(i => i?.slot >= 9 && i.count > 0), slots },
    heldItem: iron, quickBarSlot: 0, canDigBlock: () => true, canSeeBlock: () => true,
    blockAt(pos) {
      const position = pos.floored();
      const name = terrain.get(position.toString()) ?? (position.y < 60 ? "netherrack" : "air");
      const b = data.blocksByName[name];
      return { ...b, position, type: b.id, biome: { name: "nether_wastes" }, canHarvest: () => true, digTime: () => 50 };
    },
    async equip(item, where) {
      if (where === "hand") { this.heldItem = item; this.quickBarSlot = item.slot - 36; }
    },
    async dig(b) {
      digs.push([b.name, this.heldItem.name]);
      this.heldItem.durabilityUsed++;
      terrain.set(b.position.toString(), "air");
      this.emit("blockUpdate", b, this.blockAt(b.position));
    },
    async toss(type, meta, count) {
      tosses.push([type, count]);
      add("gold_ingot", -count);
      drop(3, "gold_ingot", pig.position.clone());
    },
    lookAt() {}, clearControlStates() {},
    setControlState(k, on) { controls.push([k, on]); },
    pathfinder: { movements: {}, setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      goals.push(goal);
      bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
      for (const e of Object.values(entities)) {
        if (e.item && e.position.distanceTo(bot.entity.position) <= 1) {
          add(e.item.name, e.item.count);
          delete entities[e.id];
        }
      }
      queueMicrotask(() => bot.emit("goal_reached", goal));
    } },
  });
  const snapshot = { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact } };
  const ctx = { log: s => log.push(s), state, snapshot, mcData: data, gotoBudget: { count: 0, max: 2 },
    control: { generation: 1, exec: (_token, fn) => fn() }, token: { generation: 1 } };
  const step = (ms, api = barter) => { now = ms; return api.barterStep(bot, ctx); };
  const stage = (ms, api = expedition) => { now = ms; return api.createNetherExpeditionStage().step(bot, ctx); };
  return { bot, ctx, pig, entities, state, snapshot, add, drop, gold, iron, stone, log, goals, controls,
    digs, terrain, tosses, step, stage, tx: () => state._plannerBarter };
}

async function offer(w, api = barter) {
  const out = await w.step(0, api);
  assert.equal(out.status, "acted", out.message);
  assert.deepEqual(w.tosses, [[w.gold.type, 1]]);
  const tx = w.tx();
  assert.equal(tx.phase, "offered");
  assert.deepEqual([tx.offeredAt, tx.timeoutAt, tx.hardDeadline, tx.startGold, w.gold.count], [0, 7000, 12000, 2, 1]);
  return tx;
}
async function claimed(w, api = barter, holding = false) {
  const tx = await offer(w, api);
  await w.step(1000, api);
  assert.equal(tx.claimedAt, undefined);
  // Keep the ground entity for one tick to isolate hand evidence from disappearance.
  if (holding) w.pig.heldItem = { name: "gold_ingot" };
  else delete w.entities[3];
  await w.step(3000, api);
  assert.deepEqual([tx.claimedAt, tx.payoutDeadline], [3000, 17000]);
  delete w.entities[3];
  return tx;
}
function reset(w, now) {
  assert.equal(w.tx(), null);
  assert.equal(w.tosses.length, 1);
  assert.equal(w.log.filter(s => /transaction reset .*banned=1/.test(s)).length, 1);
  for (const key of ["id:2", "cell:6,8"]) assert.equal(w.state.barterBannedPiglins[key], now + 120000);
  assert.equal(barter.nearestCalmPiglin(w.bot, 18, w.state), null);
}
function clean(w) {
  assert.equal(w.tx(), null);
  assert.equal(w.log.some(s => /unpaid|pickup-timeout|banned=1/.test(s)), false);
  assert.deepEqual(w.state.barterBannedPiglins ?? {}, {});
  assert.equal(barter.nearestCalmPiglin(w.bot, 18, w.state), w.pig);
}
async function payment(api, name = "spectral_arrow") {
  const w = world();
  w.add("spectral_arrow", 5); w.add("blackstone", 10); w.add("gravel", 2);
  const tx = await claimed(w, api);
  w.add("netherrack", 4); w.add("gold_nugget", 3);
  await w.step(8000, api);
  assert.equal(w.tx(), tx);
  w.add(name, payouts[name]);
  const out = await w.step(9000, api);
  assert.equal(out.status, "acted", "inventory payout " + name);
  assert.equal(tx.startInv.spectral_arrow, 5);
  assert.equal(tx.startInv.blackstone, 10);
  assert.match(out.message, new RegExp("item=" + name + " \\+" + payouts[name] + " "));
  clean(w);
  await w.step(9001, api);
  assert.equal(w.tosses.length, 2);
}
async function trade(check) {
  for (const holding of [true, false]) await check("claim holding=" + holding, async () => {
    const w = world(), tx = await claimed(w, barter, holding);
    for (const ms of [8000, 10000, 12000, 16000, 16999]) {
      const out = await w.step(ms);
      assert.equal(out.reason, "payout-window");
      assert.equal(w.tx(), tx);
      assert.deepEqual([tx.claimedAt, tx.payoutDeadline, w.tosses.length], [3000, 17000, 1]);
    }
    assert.equal((await w.step(17500)).reason, "pickup-timeout");
    reset(w, 17500);
    await w.step(18000);
    reset(w, 17500);
  });
  for (const times of [[2000, 5000, 10000], [4000, 12000]]) await check("unclaimed " + times, async () => {
    const w = world(), tx = await offer(w);
    for (const ms of times) {
      await w.step(ms);
      assert.equal(tx.hardDeadline, 12000);
      assert.equal(tx.claimedAt, undefined);
      if (ms < times.at(-1)) assert.equal(w.tx(), tx);
    }
    reset(w, times.at(-1));
    assert.equal(w.goals.length, 1);
  });
  await check("registry", () => assert.deepEqual(barter.BARTER_DROPS, new Set(Object.keys(payouts))));
  for (const name of Object.keys(payouts)) await check(name, () => payment(barter, name));
  await check("other ingot while piglin holds the offer", async () => {
    const w = world(), tx = await claimed(w, barter, true);
    w.add("gold_ingot", 1);
    assert.equal((await w.step(8000)).reason, "payout-window");
    w.ctx.token.generation = ++w.ctx.control.generation;
    assert.equal((await w.step(10000)).reason, "reconnect");
    assert.equal((await w.step(16000)).reason, "payout-window");
    assert.deepEqual([tx.claimedAt, tx.payoutDeadline, w.tosses.length], [3000, 17000, 1]);
    await w.step(17500); reset(w, 17500);
  });
  for (const used of [0, 1, 2, null]) await check("loot budget used=" + used, async () => {
    const w = world();
    await claimed(w);
    if (used === null) delete w.ctx.gotoBudget;
    else w.ctx.gotoBudget = { count: used, max: 9 };
    w.drop(4, "spectral_arrow", origin.offset(4, 0, 0));
    w.drop(5, "blackstone", origin.offset(0, 0, 4));
    w.drop(6, "gravel", origin.offset(-4, 0, 0));
    const out = await w.step(10000);
    assert.equal(w.goals.length, 2 - (used ?? 0), "actual goto calls=" + w.goals.length);
    if (used !== null) assert.equal(w.ctx.gotoBudget.count, 2);
    if (used !== 2) assert.equal(w.snapshot.inventory.exact.spectral_arrow, 7);
    assert.equal(out.status, "acted"); clean(w);
  });
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) await check("ledge " + [x, z], async () => {
    const w = world(), p = origin.offset(4, 0, 0);
    await claimed(w);
    w.drop(4, "spectral_arrow", p);
    for (let i = 1; i <= 8; i++) w.terrain.set(p.floored().offset(x, -i, z).toString(), "air");
    await w.step(10000);
    assert.equal(w.goals.length + w.ctx.gotoBudget.count, 0);
  });
  await check("old drop, offered ingot still on ground", async () => {
    const w = world();
    w.drop(4, "spectral_arrow", origin.offset(-4, 0, 0));
    const tx = await offer(w);
    assert.deepEqual(tx.startLootKeys, ["id:4"]);
    const out = await w.step(1000);
    assert.ok(w.entities[3]);
    assert.ok(w.tx() === tx && out.status === "waiting", out.message);
  });
}

function stalled(w, reads = []) {
  const course = { slot: 2, ring: 1, stuck: 4, stationaryHolds: 4, relocations: 3,
    lastPos: origin.clone(), routeCooldownUntil: 30000 };
  const before = structuredClone(course);
  w.state._forceTunnelRelocate = true;
  w.state.memory = { _forceTunnelRelocate: true };
  for (const key of ["_plannerGoldScout", "_plannerPiglinScout", "_plannerScoutCourse"]) {
    Object.defineProperty(w.state, key, { configurable: true, get() { reads.push(key); return course; } });
  }
  return () => {
    assert.deepEqual(reads, []);
    assert.deepEqual(structuredClone(course), before);
    assert.ok(w.state._forceTunnelRelocate && w.state.memory._forceTunnelRelocate);
    assert.equal(w.log.some(s => /route-cooldown|forced.*relocat|scout/i.test(s)), false);
    assert.deepEqual([w.goals.length, w.ctx.gotoBudget.count, w.controls.length], [0, 0, 0]);
    assert.deepEqual(w.bot.entity.position, origin);
  };
}
async function frozen(api, paid = true) {
  const w = world(), reads = [], tx = await claimed(w), unchanged = stalled(w, reads);
  for (const ms of [4000, 6000, 8000, 10000, 12000, 16000]) {
    const out = await w.stage(ms, api);
    assert.equal(out.reason, "payout-window", "freeze bypassed: " + out.message);
    assert.equal(w.tx(), tx);
    assert.equal(tx.payoutDeadline, 17000);
    assert.equal(w.tosses.length, 1);
    unchanged();
  }
  const end = paid ? 16500 : 17500;
  if (paid) w.add("spectral_arrow", 7);
  const out = await w.stage(end, api);
  if (paid) { assert.match(out.message, /spectral_arrow \+7/); clean(w); }
  else { assert.equal(out.reason, "pickup-timeout"); reset(w, end); }
  unchanged();
  assert.equal(barter.barterTransactionActive(w.state), false);
  assert.equal(barter.barterWaitActive(w.state), false);
  // The incomplete kit should now send the very next beat back through preparation.
  const resumed = await w.stage(end + 1, api);
  assert.equal(resumed.reason, "portal-missing", "resupply not resumed: " + resumed.message);
  await w.step(end + 2);
  if (paid) assert.equal(w.tosses.length, 2);
  else {
    assert.ok(reads.includes("_plannerPiglinScout"), "scouting did not resume after ban");
    reset(w, end);
  }
}
async function routing(check) {
  for (const paid of [true, false]) await check("resume paid=" + paid, () => frozen(expedition, paid));
  await check("unclaimed across cooldown", async () => {
    const w = world(), tx = await offer(w), unchanged = stalled(w);
    for (const ms of [4000, 6000]) {
      const out = await w.stage(ms);
      assert.equal(out.status, "waiting");
      assert.equal(tx.claimedAt, undefined);
      assert.equal(w.tx(), tx); unchanged();
    }
    delete w.entities[3];
    for (const ms of [6500, 8000, 10000, 12000]) {
      assert.equal((await w.stage(ms)).reason, "payout-window");
      assert.equal(tx.payoutDeadline, 20500);
      assert.equal(w.tosses.length, 1); unchanged();
    }
  });
  await check("critical health", async () => {
    const w = world();
    await claimed(w);
    w.snapshot.hp = w.bot.health = 6;
    const out = await w.stage(4000);
    assert.match(JSON.stringify(out), /critical-hp|retreat|shelter/i);
    assert.equal(w.tosses.length, 1);
  });
  for (const ms of [12500, 30000]) await check("expired unclaimed, both entities gone at " + ms, async () => {
    const w = world(), tx = await offer(w);
    await w.stage(4000);
    delete w.entities[2]; delete w.entities[3];
    const out = await w.stage(ms);
    assert.ok(!w.tx() && tx.claimedAt == null, out.message + " until " + tx.payoutDeadline);
  });
  await check("final pearl payout through expedition", async () => {
    const w = world();
    w.add("ender_pearl", 10); w.snapshot.fireResistance = { bottles: 1 };
    await claimed(w);
    w.add("ender_pearl", 2);
    assert.equal(barter.barterComplete(w.snapshot), true);
    const out = await w.stage(9500);
    assert.ok(!w.tx(), "completed barter left active tx during " + out.message);
  });
}

async function selfPickup(api) {
  const w = world(), tx = await offer(w, api);
  delete w.entities[3]; w.add("gold_ingot", 1);
  const out = await w.step(1000, api);
  assert.equal(out.reason, "self-pickup", "missed self-pickup");
  assert.deepEqual([tx.claimedAt, tx.payoutDeadline], [undefined, undefined]);
  clean(w);
  await w.step(1600, api);
  assert.equal(w.tosses.length, 2);
}
async function stand(hazard, diagonal) {
  // Two non-overlapping mobs. The straight diagonal to the dry destination
  // crosses (-1,-1), outside the four neighbors of the destination (-2,-2).
  const w = world(), p = w.bot.entity.position = new Vec3(24.4, 60, 32.4);
  const d = 0.63;
  w.pig.position = diagonal ? p.offset(d, 0, d) : p.offset(1.75, 0, 0);
  const behind = p.floored().offset(-1, 0, diagonal ? -1 : 0);
  if (hazard === "lava") w.terrain.set(behind.toString(), "lava");
  if (hazard === "cliff") for (let i = 1; i <= 8; i++) w.terrain.set(behind.offset(0, -i, 0).toString(), "air");
  if (hazard === "ledge") w.terrain.set(behind.offset(0, -1, 1).toString(), "air");
  await w.step(0);
  assert.equal(w.goals.length + w.ctx.gotoBudget.count, 0);
  assert.deepEqual(w.controls, hazard ? [] : [["back", true], ["back", false]], "back commands=" + JSON.stringify(w.controls));
  if (!hazard) assert.equal(w.tosses.length, 1);
}
async function mine(distance, extra, blocked) {
  const w = world(), ore = origin.floored().offset(3, 0, 0);
  w.add("gold_ingot", -2);
  w.terrain.set(ore.toString(), "nether_gold_ore");
  Object.assign(w.pig, extra, { position: ore.offset(distance, 0, 0) });
  assert.ok(w.pig.position.distanceTo(origin) > 16 || distance <= 12);
  w.bot.findBlocks = () => [ore];
  w.bot.findBlock = () => w.bot.blockAt(ore);
  const out = await w.step(1000);
  const trace = out.message + " " + JSON.stringify(w.digs);
  assert.deepEqual([w.iron.durabilityUsed, w.stone.durabilityUsed], [0, blocked ? 0 : 1], trace);
  assert.deepEqual(w.digs, blocked ? [] : [["nether_gold_ore", "stone_pickaxe"]], trace);
  if (blocked) assert.equal(out.reason, "gold-piglin-guard", trace);
  else assert.equal(out.status, "acted", trace);
}
async function safety(check) {
  await check("self-pickup", () => selfPickup(barter));
  for (const hazard of ["", "lava", "cliff", "ledge"]) await check("back " + hazard, () => stand(hazard, false));
  for (const hazard of ["", "lava", "cliff"]) await check("diagonal " + hazard, () => stand(hazard, true));
  for (const [d, extra, blocked] of [[15.5, {}, true], [16, {}, true], [12, { isBaby: true }, true],
    [12, { metadata: { 17: true } }, true], [17.5, {}, false], [10, { health: 0 }, false],
    [10, { isValid: false }, false], [10, { health: 0, isValid: false }, false]]) {
    await check("ore " + d + " " + JSON.stringify(extra), () => mine(d, extra, blocked));
  }
}

function load(file, body) {
  const resolved = body.replace(/(from\s+["'])([^"']+)/g, (_, prefix, spec) =>
    prefix + (spec.startsWith(".") ? new URL(spec, new URL(file, src)).href : import.meta.resolve(spec)));
  return import("data:text/javascript;base64," + Buffer.from(resolved).toString("base64"));
}
async function mutants(check) {
  for (const [file, from, to, probe, marker] of [
    ["barter.js", '"spectral_arrow", ', "", payment, "inventory payout spectral_arrow"],
    ["expedition.js", "&& barterTransactionActive(state)", "&& false", frozen, "freeze bypassed"],
    ["barter.js", "if (selfPickupReturned(bot, tx, evidence))", "if (false)", selfPickup, "missed self-pickup"],
  ]) await check(marker, async () => {
    const body = read(nether + file);
    assert.equal(body.split(from).length, 2);
    await probe(await load(nether + file, body));
    const mutant = await load(nether + file, body.replace(from, to));
    await assert.rejects(() => probe(mutant), e => e.code === "ERR_ASSERTION" && e.message.startsWith(marker));
    console.log(marker, "baseline PASS -> mutant FAIL");
  });
}

function dag() {
  const graph = new Map(), active = new Set(), done = new Set(), cycles = [];
  for (const name of readdirSync(new URL(nether, src)).filter(n => n.endsWith(".js"))) {
    const file = nether + name;
    const deps = [...read(file).matchAll(/\b(?:from\s*|import\s*)["'](\.[^"']+)["']/g)]
      .map(m => new URL(m[1], new URL(file, src)).href.slice(src.href.length));
    graph.set(file, deps);
  }
  function visit(file) {
    if (active.has(file)) return cycles.push([...active, file]);
    if (done.has(file) || !graph.has(file)) return;
    active.add(file);
    for (const dep of graph.get(file)) visit(dep);
    active.delete(file); done.add(file);
  }
  for (const file of graph.keys()) visit(file);
  assert.deepEqual(cycles, []);
}
function audit() {
  const git = (...args) => execFileSync("git", ["diff", ...args], {
    cwd: new URL("../../", src), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  const stat = git("--numstat", "d3e55ac", "34f4281", "--", "agent/src/");
  const diff = git("d3e55ac", "34f4281");
  const expected = ["barter.js", "expedition.js"].map(name => "agent/src/" + nether + name);
  assert.deepEqual(stat.trim().split("\n").map(line => line.split("\t")[2]), expected);
  assert.deepEqual([...diff.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map(m => m.slice(1)), expected.map(p => [p, p]));
  const frozen = ["progression", "selftest", "insurance"].map(name => ":(glob)agent/src/**/" + name + ".js");
  assert.equal(git("875ed33", "34f4281", "--", ...frozen), "");
  assert.equal(git("d3e55ac", "34f4281", "--", ...frozen, "agent/test/"), "");
  const lines = file => read(file).split("\n").length - 1;
  for (const [name, pin] of Object.entries({ barter: 377, expedition: 214, travel: 496, "biome-exit": 148,
    "direct-carve": 180, "cavern-escape": 196, "gold-route": 199, "gold-scan": 145, "tunnel-recovery": 134,
    "tunnel-escape": 319, "nether-survival": 348 })) assert.equal(lines(nether + name + ".js"), pin, name);
  assert.equal(lines("combat-reflex.js"), 1386);
  assert.doesNotMatch(diff, /-62,\s*48,\s*-74|-67,\s*43,\s*-56|\b4,\s*54,\s*-67|-19,\s*50,\s*-105/);
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"),
    "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
  dag();
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 500 && self.trimEnd() + "\n" === self);
  assert.doesNotMatch(self, /setTimeout\s*\(|\bHE[A]D\b|server\/speedrun[1]|git\s+diff\s+[0-9a-f]{7}\s+--/);
  for (const [, args] of self.matchAll(/\bgit\(([^)\n]+)\)/g))
    assert.match(args, /"(?:d3e55ac|875ed33)", "34f4281"/);
  assert.match(self, /describe\([\s\S]+before\([\s\S]+process\.on\("warning"[\s\S]+after\([\s\S]+removeListener\("warning"/);
}

describe("m2s-19 cross-model adversarial QA", () => {
  const warnings = [], onWarning = w => warnings.push(w.message);
  before(() => { process.on("warning", onWarning); });
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.removeListener("warning", onWarning);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] claim deadlines, all payouts, loot safety and budget", () => scenarios(trade));
  it("[QA-2] freeze routing, resume immediately, preserve safety", () => scenarios(routing));
  it("[QA-3] self-pickup, standoff and gold mining", () => scenarios(safety));
  it("[QA-4] three independent live baseline / mutant pairs", () => scenarios(mutants));
  it("[QA-5] pinned scope, prototype, DAG and hygiene", audit);
});
