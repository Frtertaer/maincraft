import { describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import * as barter from "../src/stages/nether/barter.js";
import * as direct from "../src/stages/nether/direct-carve.js";
import * as cave from "../src/stages/nether/cavern-escape.js";
import { scoutStep, scoutDryBfs } from "../src/stages/nether/travel.js";

const src = new URL("../src/", import.meta.url), nether = "stages/nether/";
const read = file => readFileSync(new URL(file, src), "utf8");
const noop = () => {}, origin = () => new Vec3(24.5, 60, 32.5), zp = "zombified_piglin";
const mob = (name, dx, extra = {}) => ({ id: 2, name, type: "mob", position: origin().offset(dx, 0, 0),
  isValid: true, health: 20, velocity: new Vec3(0, 0, 0), ...extra });
const block = (p, name = p.y < 60 ? "netherrack" : "air") => ({ name, position: p.floored(),
  boundingBox: /^(air|lava|fire)$/.test(name) ? "empty" : "block", biome: { name: "basalt_deltas" } });

function world(items = []) {
  const slots = Array(46).fill(null), log = [], goals = [], equips = [], controls = [];
  for (const item of items) slots[item.slot] = item;
  const bot = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: origin(), metadata: [0], onGround: true, height: 1.8 },
    game: { dimension: "the_nether" }, entities: {}, health: 20, food: 20, quickBarSlot: 0,
    inventory: { items: () => items, slots }, heldItem: slots[36], blockAt: p => block(p),
    pathfinder: { movements: {}, setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      goals.push(goal);
      bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
      queueMicrotask(() => bot.emit("goal_reached", goal));
    } },
    setControlState(k, v) { if (v) controls.push(k); }, clearControlStates: noop, lookAt: noop,
    activateItem() { this.usingHeldItem = true; }, deactivateItem() { this.usingHeldItem = false; },
    async equip(item, where) {
      equips.push([item.name, !!this._shieldUseActive]);
      if (where === "hand") { this.heldItem = item; this.quickBarSlot = item.slot - 36; }
    },
    async consume() { this.food = 20; this.emit("health"); },
  });
  const ctx = { log: s => log.push(s), state: {}, gotoBudget: { count: 0, max: 2 },
    control: { generation: 1, exec: (_token, fn) => fn() }, token: { generation: 1 },
    snapshot: { dimension: "the_nether", armor: { hasGoldHelmet: true } } };
  return { bot, ctx, log, goals, equips, controls };
}

// Collect independent failures even when a previous attack on this front succeeded.
async function scenarios(run) {
  const original = Date.now, failures = [];
  try {
    await run(async (label, fn) => {
      const clock = { now: 1_000_000 };
      Date.now = () => clock.now;
      try { await fn(clock); }
      catch (e) { failures.push(label + " — " + (e.code === "ERR_ASSERTION" ? e.message : e.stack)); }
    });
  } finally { Date.now = original; }
  if (failures.length) assert.fail(failures.join("\n"));
}

function fear(api) {
  const { bot } = world(), adult = mob("piglin", 2);
  for (const [d, health, calm] of [[5, 20, false], [8, 20, false], [8.5, 20, true], [3, 0, true]]) {
    bot.entities = { 2: adult, 3: mob(zp, 2 + d, { id: 3, health }) };
    assert.equal(api.nearestCalmPiglin(bot), calm ? adult : null, "fear radius " + d);
  }
}
function offer(terrain, used = 0) {
  const gold = { name: "gold_ingot", type: 41, count: 9, slot: 36 };
  const w = world([gold]), { bot, ctx } = w;
  bot.entities[2] = mob("piglin", 1);
  ctx.gotoBudget = { count: used, max: 9 };
  bot.blockAt = p => {
    if (terrain === "lava" && p.x === 30 && p.y === 60) return block(p, "lava");
    if (terrain === "abyss" && p.x >= 30 || terrain === "edge" && p.x >= 31) return block(p, "air");
    return block(p);
  };
  const drop = { id: 4, name: "item", getDroppedItem: () => ({ ...gold, count: 1 }), position: origin().offset(6, 0, 0) };
  bot.toss = async () => { gold.count--; bot.entities[4] = drop; };
  return { ...w, state: ctx.state, gold, drop, step: () => barter.barterStep(bot, ctx) };
}
function reset(w, now) {
  const { state, log, bot, gold } = w;
  assert.equal(state._plannerBarter, null);
  assert.match(log.at(-1), /^\[nether-barter\] transaction reset .*banned=1/);
  assert.equal(gold.count, 8);
  for (const key of ["id:2", "cell:6,8"]) assert.equal(state.barterBannedPiglins[key], now + 120_000);
  assert.equal(barter.nearestCalmPiglin(bot, 18, state), null);
}
async function trade(check) {
  await check("fear", () => fear(barter));
  await check("adult, height and ban expiry", clock => {
    const { bot } = world(), adult = mob("piglin", 1), nearest = state => barter.nearestCalmPiglin(bot, 18, state);
    for (const patch of [{ name: zp }, { name: "piglin_brute" }, { isBaby: true }, { health: 0 },
      { position: origin().offset(1, 2.51, 0) }, { position: origin().offset(1, -3, 0) }]) {
      bot.entities[2] = { ...adult, ...patch }; assert.equal(nearest(), null);
    }
    bot.entities[2] = adult;
    const until = clock.now + 120_000;
    for (const key of ["id:2", "cell:6,8"]) assert.equal(nearest({ barterBannedPiglins: { [key]: until } }), null);
    clock.now = until; assert.equal(nearest({ barterBannedPiglins: { "id:2": until } }), adult);
  });
  await check("offer: three refusals, no new window", async clock => {
    const w = offer("abyss", 2);
    await w.step();
    const tx = w.state._plannerBarter;
    for (const ms of [2000, 5000, 9000, 11500]) {
      clock.now = tx.offeredAt + ms;
      await w.step();
      assert.equal(tx.hardDeadline, tx.offeredAt + 12000);
      assert.ok(tx.timeoutAt <= tx.hardDeadline);
      if (ms < 9000) assert.equal(w.state._plannerBarter, tx);
      if (ms === 9000) reset(w, clock.now);
    }
    assert.ok(!w.state._plannerBarter && !w.state._plannerBarterWorldIngot);
    assert.ok(w.state._plannerPiglinScout);
  });
  await check("loose ingot: refusals >= 3", async clock => {
    const w = offer("abyss");
    w.bot.entities[4] = w.drop;
    const deadline = clock.now + 12000;
    for (const n of [1, 2]) {
      await w.step();
      assert.equal(w.state._plannerBarterWorldIngot.refusals, n);
      assert.equal(w.state._plannerBarterWorldIngot.hardDeadline, deadline);
      clock.now += 500;
    }
    await w.step();
    assert.equal(w.state._plannerBarterWorldIngot, null);
    assert.equal(w.state.barterBannedPiglins["id:2"], clock.now + 120000);
    assert.equal(w.gold.count, 9);
  });
  for (const [terrain, used, attempts] of [["dry", 1, 1], ["dry", 2, 0], ["lava", 0, 0], ["abyss", 0, 0], ["edge", 0, 0]]) {
    await check("12s pickup " + terrain + "/" + used, async clock => {
      const w = offer(terrain, used);
      await w.step();
      const tx = w.state._plannerBarter;
      assert.equal(tx.phase, "offered");
      // Reconnect twice to exercise all four timestamps without three pickup refusals.
      for (const ms of [2000, 5000, 9000, 11500]) {
        clock.now = tx.offeredAt + ms;
        if (ms === 5000 || ms === 9000) w.ctx.token.generation = ++w.ctx.control.generation;
        await w.step();
        assert.equal(w.state._plannerBarter, tx);
        assert.equal(tx.hardDeadline, tx.offeredAt + 12000);
        assert.ok(tx.timeoutAt <= tx.hardDeadline);
      }
      assert.equal(w.goals.length, 0);
      clock.now = tx.offeredAt + 12000;
      await w.step(); reset(w, clock.now);
      assert.equal(w.goals.length, attempts);
      assert.equal(w.ctx.gotoBudget.count, used + attempts);
      assert.ok(!w.controls.includes("forward"));
    });
  }
  await check("two loot goals plus ingot in one tick", async clock => {
    const w = offer("dry");
    await w.step(); clock.now += 12000;
    for (const id of [5, 6]) w.bot.entities[id] = { id, name: "item", item: { name: "obsidian" },
      position: origin().offset(id === 5 ? 2 : 5, 0, 0) };
    await w.step();
    assert.ok(w.goals.length <= 2, "goto calls=" + w.goals.length + ", budget.count=" + w.ctx.gotoBudget.count);
  });
  await check("same unreachable ingot, second eligible piglin", async clock => {
    const w = offer("dry");
    w.drop.position = origin().offset(7, 0, 0); // visible within 9m but outside the 6m recovery radius
    await w.step(); clock.now += 12000; await w.step(); reset(w, clock.now);
    assert.equal(w.goals.length, 0);
    w.bot.entities[3] = mob("piglin", -2, { id: 3 });
    assert.equal(barter.nearestCalmPiglin(w.bot, 18, w.state).id, 3);
    const windows = [], messages = [];
    for (let i = 0; i < 7; i++) {
      clock.now += 1000;
      const out = await w.step();
      messages.push(out.reason || out.status);
      const rec = w.state._plannerBarterWorldIngot;
      if (rec?.refusals === 1) windows.push(rec.hardDeadline);
    }
    assert.deepEqual(windows, [], "renewed deadlines " + windows + " for drop #4: " + messages.join(" / "));
  });
}

function combat() {
  const w = world([{ name: "stone_sword", slot: 36, count: 1 }, { name: "iron_sword", slot: 37, count: 1 },
    { name: "cooked_porkchop", slot: 38, count: 3 }]);
  w.bot.inventory.slots[45] = { name: "shield", slot: 45 };
  w.reflex = new CombatReflex({ bot: w.bot, log: noop, cfg: { combat: { enabled: true, autoEngageHostiles: false } } });
  return w;
}
async function burn(d, age, status, keep, install) {
  const { bot, reflex: r, equips } = combat(), now = Date.now(), stops = [];
  if (install) install(r);
  Object.assign(bot, { _shieldUseActive: true, usingHeldItem: true });
  Object.assign(r, { _blocking: true, _shieldUpAt: now - age, _blockSince: now - age });
  bot.entity.metadata[0] = 1;
  bot.entity.onFire = true;
  bot.findBlock = () => block(origin().offset(0, 0, 2), "fire");
  bot.blockAt = p => block(p, p.z === 34 && p.y === 60 ? "fire" : undefined);
  r._retreatSafe = () => false; // isolate burn-clear, without a timed movement
  const stop = r._stopBlock.bind(r);
  r._stopBlock = reason => { stops.push(reason); return stop(reason); };
  if (status !== "absent") bot.entities[2] = mob(zp, d, { angry: status === "angry" || status === "dead",
    health: status === "dead" ? 0 : 20, kind: "Hostile mobs" });
  if (status === "hurt") bot._lastMobHurt = { name: zp, id: 2, at: now - 1000 };
  assert.equal(r._blazeLosPressure(), false);
  assert.equal(r._burning(), true);
  const hold = r._shieldMeleeHold();
  if (d <= 6.5 && keep) assert.equal(hold?.e, bot.entities[2]);
  assert.equal(await r._burnTick(now), true);
  assert.equal(stops.includes("burn-clear"), !keep, "burn-clear guard");
  assert.equal(r._blocking, keep);
  assert.equal(bot._shieldUseActive, keep);
  assert.equal(bot.quickBarSlot, 0);
  assert.deepEqual(equips, []);
  assert.equal(bot._combatReflexShieldInterrupts.slot, null);
}
async function defense(check) {
  for (const args of [[4.5, 800, "angry", true], [6.5, 800, "hurt", true], [6.5, 800, "angry", true],
    [8, 100, "angry", true], [8, 350, "angry", false], [4, 800, "peaceful", false],
    [4, 800, "dead", false], [7, 800, "absent", false]]) {
    await check("burn " + args, () => burn(...args));
  }
  await check("gear refresh under ZP shield", async clock => {
    const { bot, reflex: r, equips } = combat();
    bot.entities[2] = mob(zp, 6.5, { angry: true });
    await r._startBlock();
    assert.equal(r._blocking, true);
    assert.equal(r._shieldMeleeHold()?.e, bot.entities[2]);
    clock.now += 100;
    await r._tick();
    assert.equal(bot.quickBarSlot, 0, "slotChange while blocking: " + JSON.stringify(equips));
    assert.equal(bot._combatReflexShieldInterrupts.slot, null);
  });
  for (const args of [[14, 17, "", true], [17, 17, "", true], [18, 17, "", false], [14, 18, "", false],
    [17, 17, zp, false], [14, 17, "skeleton", false], [17, 17, "blaze", false],
    [17, 17, "ghast", false], [14, 17, "fire", false], [17, 17, "lava", false]]) {
    await check("food " + args, async () => {
      const [hp, food, hazard, eat] = args, { bot, reflex: r, equips } = combat();
      Object.assign(bot, { health: hp, food });
      if (["fire", "lava"].includes(hazard)) {
        bot.blockAt = p => block(p, p.y === 60 ? hazard : undefined);
        r._fireExitStep = async () => false;
        assert.equal(r._burning(), true);
      } else if (hazard) {
        const e = bot.entities[2] = mob(hazard, 8, { angry: true, kind: "Hostile mobs" });
        if (hazard === "ghast") {
          e.position = origin().offset(7, 3, 0);
          assert.ok(r._isHostile(e), "live hostile ghast");
        }
        assert.ok(e.position.distanceTo(bot.entity.position) <= 8 && r._botHasLos(e.position));
      }
      const pending = [], attempt = r._tryEat.bind(r);
      r._tryEat = (...a) => { const p = attempt(...a); pending.push(p); return p; };
      await r._tick(); await Promise.all(pending);
      if (eat) assert.equal(pending.length, 1);
      assert.equal(r._eatRun || 0, Number(eat), "meals started, equipped " + JSON.stringify(equips));
      assert.equal(equips.some(([name]) => name === "cooked_porkchop"), eat);
    });
  }
}

function mine(result) {
  const pick = { name: "stone_pickaxe", slot: 37, count: 1, maxDurability: 131, durabilityUsed: 7 };
  const w = world([{ ...pick, slot: 36, name: "iron_pickaxe" }, pick]), { bot, controls } = w;
  const digs = [], air = new Set();
  bot.blockAt = p => {
    const q = p.floored();
    if (air.has(q.toString())) return result === "unknown" ? null : block(q, "air");
    if (q.x === 24 && q.z === 32 && (q.y === 60 || q.y === 61)) return block(q, "air");
    return block(q, "blackstone");
  };
  bot.dig = async b => {
    digs.push([b.position.y, bot.heldItem.name]);
    if (result === "all" || result === "unknown" || result === "partial" && digs.length === 1) air.add(b.position.toString());
  };
  bot.setControlState = (key, on) => {
    if (on) controls.push(key);
    if (key === "forward" && on) bot.entity.position = origin().offset(1, 0, 0);
  };
  return { ...w, digs };
}
const east = { dx: 1, dz: 0 };
async function carve(api, result, expected) {
  const { bot, equips, controls, digs } = mine(result);
  const dc = await api.directCarveStep(bot, {}, {}, { mode: "biome", preferredDir: east, log: noop, stepWait: 0 });
  assert.deepEqual(digs, [[60, "stone_pickaxe"], [61, "stone_pickaxe"]]);
  assert.ok(!equips.some(([name]) => name === "iron_pickaxe"));
  assert.equal(dc.dug, expected, "verified blocks");
  assert.equal(dc.acted, expected > 0);
  assert.equal(dc.stepped, expected === 2);
  assert.equal(controls.includes("forward"), expected === 2);
}
async function march(success) {
  const { bot, ctx, log, controls, digs } = mine(success ? "all" : "none");
  const course = ctx.state._plannerScoutCourse = { slot: 0, ring: 0, biomeExitDir: { ...east } };
  const history = [];
  for (let i = 1; i <= (success ? 1 : 4); i++) {
    const n = digs.length;
    const out = await scoutStep(bot, ctx, { label: "biome-exit", preferredDir: course.biomeExitDir });
    const ban = course.biomeExitBannedDirs?.get("1,0");
    history.push([digs.length - n, course.biomeMarchCarveStalls, ban ? ban - Date.now() : 0]);
    if (success) assert.equal(out.status, "acted");
  }
  assert.ok(log.some(s => (success ? /\bmode=carve\b(?!-)/ : /\bmode=carve-fail\b/).test(s)), log.join("\n"));
  assert.ok(digs.every(([, name]) => name === "stone_pickaxe") && ctx.gotoBudget.count <= 2);
  if (success) return assert.equal(history[0][0], 2);
  assert.ok(!log.some(s => /\bmode=carve(\s|$)/.test(s)) && !controls.includes("forward"));
  assert.equal(history[3][2], 180000);
  assert.ok(course.biomeExitDir && (course.biomeExitDir.dx !== 1 || course.biomeExitDir.dz !== 0));
  assert.deepEqual(history.slice(0, 3), [[2, 1, 0], [2, 2, 0], [2, 3, 0]], "digs, stalls, ban TTL: " + JSON.stringify(history));
}
async function terrain(check) {
  for (const [result, dug] of [["none", 0], ["partial", 1], ["all", 2], ["unknown", 0]])
    await check("dig " + result, () => carve(direct, result, dug));
  for (const result of ["none", "all"]) await check("uphill three-block cut " + result, async () => {
    const { bot, controls, digs } = mine(result), at = bot.blockAt;
    // Non-carveable step at y=60. Two blocks ahead and the ceiling above us must clear.
    bot.blockAt = p => p.y === 60 && (p.x !== 24 || p.z !== 32) ? block(p, "obsidian") : at(p);
    const out = await direct.directCarveStep(bot, {}, {}, { preferredDir: east, log: noop, stepWait: 0 });
    assert.equal(out.dir.dy, 1);
    assert.ok(digs.length <= 2, "dig attempts=" + digs.length);
    assert.ok(out.dug <= 2);
    assert.ok(!controls.includes("forward"), "stepping under solid ceiling");
  });
  await check("combat yield", async () => {
    const { bot, digs } = mine("all");
    bot.entities[2] = mob("magma_cube", 5);
    assert.equal((await direct.directCarveStep(bot, {}, {})).reason, "combat-yield");
    assert.equal(digs.length, 0);
  });
  for (const success of [false, true]) await check("biome-exit success=" + success, () => march(success));
  await check("biome-exit after two path timeouts", async clock => {
    const { bot, ctx, digs, log } = mine("none");
    const course = ctx.state._plannerScoutCourse = { slot: 0, ring: 0, biomeExitDir: { ...east },
      pfTimeoutStreak: [clock.now - 2000, clock.now - 1000] };
    const out = await scoutStep(bot, ctx, { label: "biome-exit" });
    const trace = [out.message, "digs=" + digs.length, "stalls=" + course.biomeMarchCarveStalls, ...log].join(" / ");
    assert.ok(digs.length > 0 && digs.length <= 2 && !out.carved, trace);
    assert.ok(log.some(s => /\bmode=carve-fail\b/.test(s)) && course.biomeMarchCarveStalls === 1, trace);
  });
  await check("fallback goto cap", async () => {
    const { bot, ctx } = world(), times = [];
    const scoutGoto = async (_, c, t, ms) => { times.push(ms); c.gotoBudget.count++; return { ok: false }; };
    for (const timeoutMs of [6500, 1250, 6500]) {
      await cave.runRockWallFallback(bot, ctx, {}, origin(), [origin().offset(3, 0, 0).floored()],
        { scoutGoto, timeoutMs, budgetOk: ctx.gotoBudget.count < 2 });
    }
    assert.deepEqual(times, [3000, 1250]);
    assert.equal(ctx.gotoBudget.count, 2);
  });
  const cells = Array.from({ length: 64 }, (_, i) => origin().offset(2 + i, 0, 0).floored());
  const lowCells = [...cells.slice(0, 12).map(c => c.offset(0, -14, 0)), new Vec3(27, 44, 32)];
  for (const [name, scan] of [
    ["BFS", b => scoutDryBfs(b, origin(), null, 512)],
    ["gold", b => cave.liveGoldNear(b, origin())],
    ["fallback", b => cave.selectExpandedFallback(b, origin(), cells, {})],
    ["nested gold", b => cave.selectExpandedFallback(b, origin().offset(0, -14, 0), lowCells, {})],
    ["spire", b => cave.isSpireCell(b, origin())],
    ["trail", b => cave.noteSafeTrail(b, {}, origin())],
  ]) await check("40ms " + name, clock => {
    const { bot } = world(), start = clock.now;
    const floor = name === "nested gold" ? 46 : 60;
    bot.blockAt = p => { clock.now++; return block(p, p.y < floor ? "netherrack" : "air"); };
    scan(bot);
    assert.ok(clock.now > start && clock.now - start <= 40, name + " elapsed=" + (clock.now - start));
  });
}

// Resolve imports from the original module location. Only this in-memory copy changes.
function moduleUrl(file, text, overrides = {}) {
  const resolved = text.replace(/(from\s+["'])([^"']+)/g, (_, prefix, spec) =>
    prefix + (overrides[spec] || (spec.startsWith(".") ? new URL(spec, new URL(file, src)).href : import.meta.resolve(spec))));
  return "data:text/javascript;base64," + Buffer.from(resolved).toString("base64");
}
async function mutants(check) {
  for (const [file, from, to, probe, marker] of [
    [nether + "barter.js", "dist(p, e.position) <= 8.0", "dist(p, e.position) < 8.0", fear, "fear radius 8"],
    ["combat/magma-burn.js", "warming && d <= 8.0", "warming && d < 8.0",
      api => burn(8, 100, "angry", true, api.installMagmaBurn), "burn-clear guard"],
    [nether + "direct-carve.js", 'if (!after || after.boundingBox === "empty" || AIR_RE.test(nameOf(after))) count', "count",
      api => carve(api, "none", 0), "verified blocks"],
  ]) await check(file, async () => {
    const base = read(file), changed = base.replace(from, to);
    assert.notEqual(changed, base);
    await probe(await import(moduleUrl(file, base)));
    const mutant = await import(moduleUrl(file, changed));
    await assert.rejects(async () => probe(mutant), e => e.code === "ERR_ASSERTION" && e.message.startsWith(marker));
  });
}

function dag() {
  const graph = new Map(), active = new Set(), done = new Set(), cycles = [];
  for (const dir of [nether, "combat/"]) {
    for (const name of readdirSync(new URL(dir, src)).filter(n => n.endsWith(".js"))) {
      const file = dir + name, body = read(file);
      const deps = [...body.matchAll(/\b(?:from\s*|import\s*)["'](\.[^"']+)["']/g)]
        .map(m => new URL(m[1], new URL(file, src)).href.slice(src.href.length));
      graph.set(file, deps);
      if (dir === "combat/") {
        assert.doesNotMatch(body, /^(?:let|var)\s/m, file);
        assert.doesNotMatch(body, /["'][^"']*combat-reflex(?:\.js)?["']/, file);
      }
    }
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
async function audit() {
  const git = (...args) => execFileSync("git", ["diff", ...args], {
    cwd: new URL("../../", src), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  const stat = git("--numstat", "4563c43", "8a73316", "--", "agent/src/");
  const diff = git("4563c43", "8a73316");
  const frozen = ["progression", "selftest", "insurance"].map(n => ":(glob)agent/src/**/" + n + ".js");
  assert.equal(git("875ed33", "8a73316", "--", ...frozen), "");
  assert.equal(git("4563c43", "8a73316", "--", ...frozen, "agent/test/"), "");
  const limits = { [nether + "barter.js"]: 470, [nether + "direct-carve.js"]: 180,
    [nether + "cavern-escape.js"]: 200, [nether + "travel.js"]: 550, "combat-reflex.js": 1500,
    "combat/magma-burn.js": 1500, "combat/shield-eat.js": 1500 };
  const expected = Object.keys(limits).map(f => "agent/src/" + f).sort();
  assert.deepEqual(stat.trim().split("\n").map(l => l.split("\t")[2]).sort(), expected);
  assert.deepEqual([...diff.matchAll(/^diff --git a\/(\S+) b\//gm)].map(m => m[1]).sort(), expected);
  for (const [file, max] of Object.entries(limits)) assert.ok(read(file).trimEnd().split("\n").length <= max, file);
  assert.doesNotMatch(diff, /-67,\s*43,\s*-56|-66\.50,\s*43,\s*-55\.54/);
  const dc = read(nether + "direct-carve.js");
  assert.doesNotMatch(dc, /pathfinder|goals|scoutGoto/);
  assert.deepEqual([...dc.matchAll(/\bfrom "([^"]+)"/g)].map(m => m[1]),
    ["vec3", "../../planner/snapshot.js", "./tunnel-recovery.js", "./gold-route.js", "../../core/equip.js"]);
  const facade = read("combat-reflex.js");
  for (const method of ["constructor", "start", "stop", "_pickBestThreat", "_tickImpl"])
    assert.ok(facade.includes("  " + (method === "_tickImpl" ? "async " : "") + method + "("), method);
  assert.deepEqual([...facade.matchAll(/^install(\w+)\(CombatReflex\.prototype\);/gm)].map(m => m[1]),
    ["ShieldEat", "Threats", "Movement", "MagmaBurn", "Melee"]);
  // Recover the three old combat sources from full-context hunks, including the old installers.
  const baseline = {};
  const old = git("-U2000", "4563c43", "8a73316", "--", ...expected.filter(f => f.startsWith("agent/src/combat")));
  for (const hunk of old.split(/^diff --git a\/agent\/src\//m).slice(1)) {
    const file = hunk.split(" ")[0];
    const lines = hunk.split(/^@@ .*@@.*\n/m)[1].split("\n");
    baseline[file] = lines.filter(l => /^[ -]/.test(l)).map(l => l.slice(1)).join("\n");
  }
  const overrides = {};
  for (const f of ["combat/magma-burn.js", "combat/shield-eat.js"]) overrides["./" + f] = moduleUrl(f, baseline[f]);
  const prior = await import(moduleUrl("combat-reflex.js", baseline["combat-reflex.js"], overrides));
  const names = C => Object.getOwnPropertyNames(C.prototype);
  const hash = C => createHash("sha256").update(JSON.stringify(names(C))).digest("hex");
  assert.equal(names(CombatReflex).length, 165);
  assert.deepEqual(names(CombatReflex), names(prior.CombatReflex));
  assert.equal(hash(CombatReflex), hash(prior.CombatReflex));
  console.log("prototype sha256", hash(CombatReflex));
  dag();
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 500 && self.endsWith("\n") && self.trimEnd() + "\n" === self);
  assert.doesNotMatch(self, /setTimeout\s*\(|\bHE[A]D\b|server\/speedrun[1]|git\s+diff\s+[0-9a-f]{7}\s+--/);
  assert.match(self, /describe\([\s\S]+before\([\s\S]+process\.on\("warning"[\s\S]+after\([\s\S]+removeListener\("warning"/);
  for (const [, args] of self.matchAll(/\bgit\(([^)\n]+)\)/g))
    assert.match(args, /"(?:4563c43|875ed33)", "8a73316"/);
}

describe("m2s-15 cross-model adversarial QA", () => {
  const warnings = [], onWarning = w => warnings.push(w.message);
  before(() => { process.on("warning", onWarning); });
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.removeListener("warning", onWarning);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] barter deadline, pickup safety, bans and fear", () => scenarios(trade));
  it("[QA-2] burn-clear, hotbar and quiet food", () => scenarios(defense));
  it("[QA-3] verified digs, march rotation and bounded scans", () => scenarios(terrain));
  it("[QA-4] three independent live baseline / mutant pairs", () => scenarios(mutants));
  it("[QA-5] pinned scope, prototype order, DAG and hygiene", audit);
});
