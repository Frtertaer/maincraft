// Offline cross-model QA. Only the historical scope audit uses Git.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import pathfinding from "mineflayer-pathfinder";
import registryFor from "prismarine-registry";
import blocksFor from "prismarine-block";
import { setupMovements } from "../src/actions.js";
import * as safety from "../src/nether-safety.js";
import { CombatReflex } from "../src/combat-reflex.js";

const { goals, Movements, pathfinder } = pathfinding, eq = assert.deepStrictEqual, ok = assert.ok;
const root = new URL("../../", import.meta.url), src = "agent/src/", nether = src + "stages/nether/";
const travel = nether + "travel.js", combat = src + "combat-reflex.js", guard = src + "nether-safety.js";
const read = file => readFileSync(new URL(file, root), "utf8");
const warnings = [], warn = w => warnings.push(w.message);
if (process.listenerCount("warning") < process.getMaxListeners()) process.on("warning", warn);
after(() => { process.off("warning", warn); eq(warnings, []); });

let serial = 0;
async function load(file, source) {
  const url = new URL(file + "?m2s1cQA=" + ++serial, root).href;
  const hook = registerHooks({ load(id, ctx, next) {
    return id === url ? { format: "module", source, shortCircuit: true } : next(id, ctx);
  } });
  try { return await import(url); } finally { hook.deregister(); }
}
const scout = await load(travel, read(travel) + "\nexport { scoutCliffColumn, scoutBfsReachable, scoutBfsAlt };");
const ledger = [];
function invariant(f) {
  const { iron, hits, ctx, gotos } = f;
  ok(ctx.gotoBudget.count <= 2 && gotos.length <= 2, "goto budget exceeded");
  eq(hits, [], "hazard entry");
  eq([iron.used, iron.durabilityUsed], [0, 0], "iron wear " + f.digs.map(d => d.name));
}
async function matrix(cases) {
  const errors = [];
  for (const [label, run] of Object.entries(cases)) {
    const start = ledger.length;
    try { await run(); } catch (e) { errors.push(label + " → " + e.message); }
    for (const f of ledger.slice(start)) {
      f.label = label;
      try { invariant(f); } catch (e) { errors.push(label + " → " + e.message); }
    }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

const version = "1.21.1", registry = registryFor(version), Block = blocksFor(registry);
const X = -137, Y = 68, Z = 227, at = (x = 0, y = 0, z = 0) => new Vec3(X + x, Y + y, Z + z);
const heat = ["lava", "flowing_lava", "fire", "soul_fire", "magma_block"], bad = [...heat, "nether_portal"];
const item = (name, slot, damage = 0) => ({ name, slot, type: registry.itemsByName[name].id, count: 1,
  maxDurability: registry.itemsByName[name].maxDurability, durabilityUsed: damage, used: damage });
const stone = (left, slot = 12) => item("stone_pickaxe", slot, 131 - left);
function brokenNbt() {
  const pick = stone(0);
  delete pick.used; delete pick.durabilityUsed;
  pick.nbt = { type: "compound", value: { Damage: { type: "int", value: 131 } } };
  return pick;
}
function world(terrain = () => undefined, picks = [stone(131, 10), stone(80, 11), stone(37)]) {
  const p = at(0.5, 0, 0.5), iron = item("iron_pickaxe", 9), slots = Array(46).fill(null);
  for (const i of [iron, ...picks, item("shield", 45)]) slots[i.slot] = i;
  const bot = new EventEmitter(), ctx = { state: {}, gotoBudget: { count: 0, max: 2 } };
  const f = { bot, ctx, p, iron, picks, goals: [], gotos: [], digs: [], hits: [], looks: [], moves: [], attacks: 0, drops: 0 };
  const mined = new Set();
  function inspect(pos) {
    for (const dy of [-1, 0, 1]) {
      const b = bot.blockAt(pos.offset(0, dy, 0));
      if (bad.includes(b?.name)) f.hits.push([b.name, b.position]);
    }
  }
  Object.assign(bot, {
    version, registry, game: { dimension: "the_nether", minY: 0, height: 128 }, health: 20, food: 20, oxygenLevel: 20,
    entity: { id: 1, position: p, onGround: true, height: 1.8, eyeHeight: 1.62, velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, effects: {} },
    inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) }, heldItem: iron, _toolLock: false,
    findBlock: () => null, findBlocks: () => [], blockAt(pos) {
      const position = pos.floored(), { x, y, z } = position.minus(at());
      const cell = mined.has(String(position)) ? "air" : terrain(x, y, z);
      if (cell === null) return null;
      const name = cell ?? (y === -1 ? "basalt" : "air"), solid = !/^(air|lava|flowing_lava|fire|soul_fire|nether_portal)$/.test(name);
      return { position, name, type: registry.blocksByName[name]?.id, boundingBox: solid ? "block" : "empty",
        shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [] };
    },
    async dig(b) {
      const h = bot.heldItem;
      f.digs.push({ name: h?.name, slot: h?.slot, ...b.position, lock: bot._toolLock });
      if (h) { h.used = (h.used || 0) + 1; h.durabilityUsed = (h.durabilityUsed || 0) + 1; }
      mined.add(String(b.position));
    },
    async equip(i) { bot.heldItem = i; }, stopDigging() {}, clearControlStates() {},
    setControlState(k, v) {
      if (!v || !["forward", "back", "left", "right"].includes(k)) return;
      const a = bot.entity.yaw + { forward: 0, back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 }[k];
      f.moves.push(k); inspect(bot.entity.position.offset(-Math.sin(a), 0, -Math.cos(a)));
    },
    look(...args) { f.looks.push(args); }, async lookAt(...args) { f.looks.push(args); },
    activateItem() { bot._shieldUseActive = bot.usingHeldItem = true; },
    deactivateItem() { f.drops++; bot._shieldUseActive = bot.usingHeldItem = false; },
    async attack() { f.attacks++; },
    pathfinder: { movements: { canDig: true }, setMovements(m) { this.movements = m; },
      setGoal(g) { this.goal = g; bot.emit("goal_updated", g); }, bestHarvestTool: () => iron },
  });
  bot.entities = { 1: bot.entity };
  bot.on("goal_updated", g => {
    f.goals.push({ g, canDig: bot.pathfinder.movements.canDig });
    if (!g) return;
    if (Number.isFinite(g.x)) inspect(new Vec3(g.x, g.y, g.z));
    if (bot._phaseMove !== g) return;
    f.gotos.push(g);
    queueMicrotask(() => {
      if (f.noPath) return bot.emit("path_update", { status: "noPath", path: [] });
      bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
      inspect(bot.entity.position); bot.emit("goal_reached", g);
    });
  });
  ledger.push(f);
  return f;
}
function realFinder(f) {
  const { bot } = f, sample = bot.blockAt;
  bot.blockAt = pos => {
    const b = sample(pos);
    return b && Object.assign(Block.fromStateId(registry.blocksByName[b.name].minStateId, 0), { position: b.position });
  };
  pathfinder(bot);
  return bot.pathfinder;
}
function choose(api, tier = "iron", block = "basalt") {
  const { bot, picks } = world(undefined, [stone(131, 10), stone(37)]);
  const high = item(tier + "_pickaxe", 9);
  bot.inventory.slots[9] = high;
  let calls = 0;
  bot.pathfinder.bestHarvestTool = () => { calls++; return high; };
  api.tuneNetherMovements(bot);
  const select = () => bot.pathfinder.bestHarvestTool({ name: block });
  const first = select();
  api.tuneNetherMovements(bot);
  const expected = ["obsidian", "diamond_ore"].includes(block) ? high : picks[1];
  for (const got of [first, select()]) ok(got === expected, block + " selected " + got?.name + " slot " + got?.slot);
  ok(calls <= 2, "repeated tuning duplicated harvest queries");
}
async function chase(real, stop) {
  const f = world(), { bot } = f, pf = real ? realFinder(f) : bot.pathfinder;
  if (!real) pf.setMovements(new Movements(bot));
  const base = pf.movements, c = new CombatReflex({ bot, log() {} }), goal = new goals.GoalNear(X + 4, Y, Z, 1);
  c._chaseGoal(goal);
  const mv = pf.movements, during = [mv.canDig, base.canDig, pf.goal === goal];
  if (stop === "null") c._chaseGoal(null);
  if (stop === "external") pf.setGoal(null);
  if (stop === "phase") { bot._phaseMove = "gold-scout"; await c._tickImpl(); }
  if (stop === "stale") {
    const now = Date.now, later = now() + 1001;
    try { Date.now = () => later; await c._tickImpl(); } finally { Date.now = now; }
  }
  eq(during, [false, true, true], "chase canDig / base canDig / goal installed");
  ok(mv instanceof Movements && mv !== base && typeof mv.getMoveForward === "function");
  ok(mv.getNeighbors(Object.assign(at(), { remainingBlocks: 0 })).length >= 4);
  eq(mv.safeToBreak(bot.blockAt(at(0, -1))), false);
  ok(pf.movements === base && base.canDig, "original movements not restored");
  if (stop === "null") eq(pf.goal, null);
}
async function corridor(mode, prior) {
  const picks = { iron: [], broken: [stone(0)], nbt: [brokenNbt()] }[mode];
  const f = world((x, y, z) => x === 1 && !z && [0, 1].includes(y) ? "basalt" : undefined, picks);
  const { bot } = f, c = new CombatReflex({ bot });
  bot._toolLock = prior;
  if (mode.endsWith("fresh")) bot.heldItem = f.picks[0];
  if (mode.startsWith("silent")) bot.equip = async () => {};
  if (mode.startsWith("reject")) bot.equip = async () => { throw Error("swap refused"); };
  if (mode === "throw") bot.equip = () => { throw Error("sync failure"); };
  if (mode === "digThrow") bot.dig = () => { throw Error("dig failed"); };
  const dig = bot.dig;
  if (mode === "swap") bot.dig = async b => { await dig(b); if (!bot._toolLock) bot.heldItem = f.iron; };
  await c._takeCorridor({ ...at(1), dig: true }, f.p.offset(0, 0, -5));
  eq(bot._toolLock, prior, "tool lock leaked");
  if (["ok", "swap"].includes(mode)) eq(f.digs.map(d => [d.slot, d.y, d.lock]), [[12, Y, true], [12, Y + 1, true]]);
  else eq(f.digs.length, 0, "unauthorized dig");
}

// Execute clear-run's actual utility selection, post-spawn initialization and dispatch.
// No main(), connection, config, log writes, watchdog or server startup.
async function utility() {
  const file = src + "clear-run.js", s = read(file), old = process.env.CLEAR_PLANNER;
  const slice = (a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
  const code = [
    slice("import child_process", "const pathfinder ="),
    "export async function spawned(nb, probe) {",
    "const bot=nb, state={phase:'wood'}, cfg={combat:{enabled:true,mode:'auto'}}, log=()=>{};",
    "let combat, mcData, connectionGeneration=0;",
    slice("const useUtilityPlanner =", "let connectionGeneration"),
    "try {", slice("mcData = minecraftData(nb.version)", "nb._lavaReflex ="),
    "probe(); const phaseBefore=detectPhase(bot);",
    slice("const work = runStep(bot", "// pre-step anchor"),
    "const result=await work; probe(); return { result, utilityPlanner };",
    "} finally { combat?.stop(); utilityPlanner?.handleDisconnect(); } }",
  ].join("\n");
  const f = world(), { bot } = f, pf = realFinder(f), answers = [];
  const probe = () => { const pick = pf.bestHarvestTool(bot.blockAt(at(0, -1))); answers.push([pick?.name, pick?.slot]); };
  try {
    process.env.CLEAR_PLANNER = "utility";
    const { result, utilityPlanner } = await (await load(file, code)).spawned(bot, probe);
    eq([utilityPlanner.lastModuleId, utilityPlanner.legacyAdapter.calls], ["nether.expedition", 0]);
    ok(result.ok && f.gotos.length === 1, JSON.stringify(result));
    setupMovements(bot, registry); probe();
    eq(answers, Array(3).fill(["stone_pickaxe", 12]), "spawn / first utility scout / setup again");
  } finally { if (old === undefined) delete process.env.CLEAR_PLANNER; else process.env.CLEAR_PLANNER = old; }
}
async function tunnel(mode) {
  const f = world((x, y, z) => z || y < 0 || y > 1 || x < 0 || x > 4 ? "bedrock" : x === 1 ? "basalt" : "air",
    mode === "iron" ? [] : [stone(37)]);
  const { bot } = f, pf = realFinder(f);
  setupMovements(bot, registry); safety.tuneNetherMovements(bot);
  if (mode === "reject") bot.equip = async () => { throw Error("failed"); };
  if (mode === "silent") bot.equip = async () => {};
  pf.setGoal(new goals.GoalBlock(X + 3, Y, Z));
  bot.emit("physicsTick"); await flush();
  if (mode === "ok") eq(f.digs.map(d => d.slot), [12], "real A* did not dig through basalt with stone");
}
test("[QA-1] utility spawn, harvest, actual pathfinder digs, chase lifecycle and corridor", async () => {
  const cases = { utility,
    nullBlock() { const f = world(), pf = realFinder(f); safety.tuneNetherMovements(f.bot); pf.bestHarvestTool(null); },
    stoneOnly() {
      const f = world(), pf = realFinder(f); f.bot.inventory.slots[9] = null; f.bot.heldItem = f.picks[0];
      safety.tuneNetherMovements(f.bot);
      eq(pf.bestHarvestTool(f.bot.blockAt(at(0, -1)))?.slot, 12, "fresh stone selected before worn stone");
    },
    reconfigure() {
      const f = world(), pf = realFinder(f);
      safety.tuneNetherMovements(f.bot); setupMovements(f.bot, registry);
      eq(pf.bestHarvestTool(f.bot.blockAt(at(0, -1)))?.slot, 12);
    },
    dimensionChange() {
      const { bot, iron } = world();
      safety.tuneNetherMovements(bot); bot.game.dimension = "overworld"; safety.tuneNetherMovements(bot);
      ok(bot.pathfinder.bestHarvestTool({ name: "stone" }) === iron, "Nether guard leaked into Overworld");
    },
  };
  for (const tier of ["iron", "diamond", "netherite"]) for (const name of ["basalt", "blackstone", "netherrack",
    "stone", "cobblestone", "iron_ore", "nether_gold_ore", "dirt", "obsidian", "diamond_ore"])
    cases[tier + "/" + name] = () => choose(safety, tier, name);
  for (const [k, pick] of [["zero", stone(0)], ["NBT", brokenNbt()]]) cases[k] = () => {
    const { bot } = world(undefined, [pick]);
    safety.tuneNetherMovements(bot);
    eq(bot.pathfinder.bestHarvestTool({ name: "basalt" }), null);
  };
  for (const mode of ["iron", "ok", "silent", "reject"]) cases["physicsTick " + mode] = () => tunnel(mode);
  for (const real of [false, true]) for (const stop of ["null", "external", "phase", "stale"])
    cases[(real ? "pathfinder " : "writable ") + stop] = () => chase(real, stop);
  for (const mode of ["iron", "broken", "nbt", "ok", "swap", "silent", "reject", "throw", "silent-fresh", "reject-fresh", "digThrow"])
    cases["corridor " + mode] = () => corridor(mode, ["throw", "reject", "digThrow"].includes(mode));
  await matrix(cases);
});

function fight(dist = 2.5, hp = 20, terrain, Cls = CombatReflex) {
  const f = world(terrain), { bot, p } = f;
  bot.heldItem = bot.inventory.slots[43] = item("iron_sword", 43); bot.quickBarSlot = 7; bot.health = hp;
  const e = bot.entities[2] = { id: 2, name: "magma_cube", kind: "Hostile mobs", type: "mob", position: p.offset(0, 0, -dist),
    velocity: new Vec3(0, 0, 0), isValid: true, height: 1.8, onGround: true, hp: 20 };
  const c = new Cls({ bot, log() {} }); c._lastEquipAt = Date.now();
  return Object.assign(f, { c, e });
}
async function shield(f, age) {
  await f.c._startBlock(); ok(f.c._blocking && f.bot._shieldUseActive);
  f.c._blockSince = f.c._shieldUpAt = Date.now() - age;
}
async function swing(f, method) {
  const { c, e } = f;
  try {
    if (method === "edge") await c._magmaEdgeHold(e, 2.5, 20, Date.now());
    if (method === "counter") await c._magmaCloseCounter(e, 2.5, Date.now());
    if (method === "melee") await c._meleeHit(e, { plain: true });
    if (method === "stop") c._stopBlock();
  } finally { clearTimeout(c._magmaSneakOff); }
}
async function eat(Cls, method = "stop") {
  const f = fight(2.5, 20, undefined, Cls);
  await shield(f, 500); f.bot._eating = true; eq(f.c._eatLockActive(), true);
  await swing(f, method);
  eq(f.drops, 0, "consume-cancelled"); eq(f.attacks, 0);
}
function retreat(f) {
  const active = f.goals.filter(t => t.g);
  ok(active.length > 0, "no backoff goal");
  for (const { g, canDig } of active) {
    ok(g instanceof goals.GoalNear && !(g instanceof goals.GoalFollow), g.constructor.name);
    eq(canDig, false, "canDig during GoalNear");
    const q = new Vec3(g.x, g.y, g.z);
    eq(f.bot.blockAt(q.offset(0, -1, 0))?.boundingBox, "block");
    for (const dy of [0, 1]) eq(f.bot.blockAt(q.offset(0, dy, 0))?.boundingBox, "empty");
    ok(q.offset(0.5, 0, 0.5).distanceTo(f.e.position) >= 5.5);
  }
}
test("[QA-2] magma contact, live phase, eating, 250 ms, forced look and dry retreat", async () => {
  const cases = {
    async contact() {
      const f = fight(), { c, e } = f; await shield(f, 167);
      eq(c._shouldBlock(e, 2.5), true);
      let stops = 0; const stop = c._stopBlock.bind(c);
      c._stopBlock = () => { stops++; return stop(); };
      await c._tickImpl(); await flush();
      eq([stops, f.drops, f.attacks, c._blocking], [0, 0, 0, true]);
    },
    async phase() {
      const f = fight(4.6); f.bot._phaseMove = "gold-scout";
      await f.c._tickImpl();
      eq([f.goals.filter(t => t.g === null).length, f.bot._phaseMove], [0, "gold-scout"]);
    },
    async release() {
      const f = fight(); await shield(f, 500); eq(f.c._eatLockActive(), false);
      f.c._stopBlock(); eq([f.drops, f.c._blocking], [1, false]);
    },
    async biteDuringAim() {
      const f = fight(); await shield(f, 500);
      f.bot.lookAt = async () => { f.bot._eating = true; };
      await swing(f, "melee"); eq(f.c._eatLockActive(), true); eq(f.drops, 0);
    },
    facing() {
      const { c, p, bot, looks } = fight(), a = -153.6 * Math.PI / 180, q = p.offset(-4 * Math.sin(a), 0, -4 * Math.cos(a));
      c._faceThreat(q);
      const [[yaw, pitch, force]] = looks;
      ok(Math.abs(yaw - a) < 1e-8 && Math.abs(pitch - Math.atan2(-1.62, 4)) < 1e-8); eq(force, true);
      bot.look = () => { throw Error("lost"); }; c._faceThreat(q); bot.look = null; c._faceThreat(q);
    },
    async trapped() {
      const f = fight(2.5, 16, (x, y, z) => (x || z) && y === -1 ? "lava" : undefined);
      f.c._magmaCubeBackOff(f.e); await f.c._tickImpl();
      eq(f.goals.filter(t => t.g).length, 0); eq(f.moves, []);
    },
  };
  for (const m of ["stop", "melee", "edge", "counter"]) cases["eating " + m] = () => eat(CombatReflex, m);
  for (const m of ["melee", "edge", "counter"]) for (const age of [167, 249, 250, 500]) cases[m + age] = async () => {
    const now = Date.now, fixed = now();
    try {
      Date.now = () => fixed;
      const f = fight(); await shield(f, age); await swing(f, m);
      if (age < 250) eq([f.attacks, f.drops, f.c._blocking], [0, 0, true]);
      else eq(f.attacks, 1, "charged attack suppressed");
    } finally { Date.now = now; }
  };
  for (const [label, hp, d] of [["low", 16, 2.5], ["far", 20, 4.6], ["two", 20, 2.5], ["plugin", 16, 2.5]])
    cases[label] = async () => {
      const f = fight(d, hp);
      if (label === "two") f.bot.entities[3] = { ...f.e, id: 3, position: f.p.offset(5, 0, 0) };
      if (label === "plugin") realFinder(f);
      await f.c._tickImpl(); retreat(f);
    };
  for (const name of [...bad, "air"]) cases["veto " + name] = () => {
    const dy = ["air", "magma_block"].includes(name) ? -1 : 0;
    const f = fight(2.5, 16, (x, y, z) => x === 0 && z === 3 && y === dy ? name : undefined);
    f.c._magmaCubeBackOff(f.e); retreat(f);
  };
  await matrix(cases);
});

const column = terrain => scout.scoutCliffColumn(world(terrain).bot, X, Y, Z);
function bfs(f, target, locked = false, api = scout) {
  const r = api.scoutBfsReachable(f.bot, f.p, target, 256, locked);
  ok(r.cells.length > 0 && r.cells.length <= 256, "BFS cap");
  for (const { x, y, z } of r.cells) {
    if (locked) ok(y <= Y, "ledge ascent");
    for (const dy of [-1, 0, 1]) ok(!bad.includes(f.bot.blockAt(new Vec3(x, y + dy, z))?.name), "unsafe BFS cell");
  }
  return r;
}
function stepUp(api, locked, ceiling) {
  const f = world((x, y, z) => {
    if (z || x < 0 || x > 1) return "air";
    if ((x === 1 && y === 0) || (x === ceiling && y === 2)) return "basalt";
  });
  const result = bfs(f, at(1, 1), locked, api);
  eq(result.reached, !locked && ceiling == null, locked ? "locked climb" : "step clearance");
}
async function runScout(f, api = scout) {
  const result = await api.scoutStep(f.bot, f.ctx, { label: "gold", radius: 14 });
  eq(f.gotos.length, f.ctx.gotoBudget.count);
  ok(f.goals.every(t => !t.g || t.canDig === false)); eq(f.bot.pathfinder.movements.canDig, true);
  return result;
}
async function canyon(gap) {
  const f = world((x, y) => x === gap && y === -1 ? "lava" : undefined);
  const cells = bfs(f, at(14)).cells;
  ok(cells.every(c => c.x < X + gap));
  const result = await runScout(f), [g] = f.gotos;
  eq(result.status, "acted"); eq(f.gotos.length, 1);
  ok(cells.some(c => c.x === g.x && c.y === g.y && c.z === g.z), "unreachable goal x=" + g.x + " across lava x=" + (X + gap));
}
async function wall(mode, api = scout) {
  const [hazard, layer] = mode.split("/");
  const f = world((x, y, z) => {
    // Solid side walls extend above the vertical search window. The only
    // distant landing is straight ahead, even if the ray meets lava.
    if (y < 0 || y > 3) return;
    if (mode === "bypass" && z === -1 && x >= 0 && x <= 2) return "air";
    if (mode === "side" && !x && z < 0 && z >= -6) return "air";
    if (x === 2 && !z && y === Number(layer)) return hazard;
    if (z || x < 0 || (x === 1 && y <= 1)) return "blackstone";
  }, mode === "iron" ? [] : undefined);
  if (mode.startsWith("ow")) f.bot.game.dimension = "overworld";
  f.noPath = mode === "owFail";
  if (mode === "side" || mode === "bypass") {
    const r = bfs(f, at(14));
    if (mode === "bypass") eq(r.reached, true);
    else ok(scout.scoutBfsAlt(r.cells, f.bot, f.p, 6, false), "no side exit in fixture");
  }
  const result = await runScout(f, api);
  if (mode === "carve") {
    eq([f.gotos.length, f.ctx.gotoBudget.count], [0, 0], "premature goto");
    eq(f.digs.map(d => [d.x, d.y, d.z, d.slot]), [[X + 1, Y, Z, 12], [X + 1, Y + 1, Z, 12]], "immediate carve");
    eq(result.status, "acted");
  } else {
    eq(f.digs.length, 0, "unexpected carve");
    if (mode === "bypass" || mode === "ow") eq(f.gotos.length, 1);
    if (mode.startsWith("ow")) eq(f.looks.length, 0);
  }
  eq(f.bot._toolLock, false);
}
test("[QA-3] cliffs, headroom, bounded BFS, canyon, carve preflight and dimension", async () => {
  const cases = {
    step: () => eq(column((x, y) => y === 0 ? "basalt" : "air"), false),
    wall: () => eq(column((x, y) => [0, 1].includes(y) ? "basalt" : undefined), true),
    cliff: () => eq(column((x, y) => y === -4 ? "stone" : "air"), true),
    missing: () => eq(column(() => null), true),
    missingHead: () => eq(column((x, y) => y === 1 ? null : undefined), true),
    cap() {
      const f = world(), r = bfs(f, at(100));
      ok(!r.reached && !r.exhausted && r.cells.length >= 10);
    },
    ledge() {
      const f = world((x, y) => x < 0 && !y ? "basalt" : undefined);
      const r = bfs(f, at(-1, 1), true); eq(r.reached, false);
      const a = scout.scoutBfsAlt(r.cells, f.bot, f.p, 0, true);
      ok(a && a.y <= Y && f.p.distanceTo(a) >= 2 && f.p.distanceTo(a) <= 5);
    },
    up: () => stepUp(scout, false), lock: () => stepUp(scout, true),
    roofStart: () => stepUp(scout, false, 0), roofEnd: () => stepUp(scout, false, 1),
    nearGap: () => canyon(3), farGap: () => canyon(5),
  };
  for (const name of heat) for (const dy of [-1, 0, 1, 2]) cases[name + dy] = () =>
    eq(column((x, y) => y === dy ? name : undefined), true);
  for (const name of bad) for (const dy of [-1, 0, 1]) cases["barrier " + name + dy] = () => {
    const f = world((x, y) => x === 1 && y === dy ? name : undefined);
    const r = bfs(f, at(2)); eq(r.reached, false); ok(r.cells.every(c => c.x <= X));
  };
  for (const mode of ["carve", "iron", "lava/0", "lava/1", "gravel/0", "gravel/1", "bypass", "side", "ow", "owFail"])
    cases["wall " + mode] = () => wall(mode);
  await matrix(cases);
});

test("[QA-4] three live passing probes must each kill their specific in-memory mutant", () => matrix({
  async harvest() {
    choose(safety);
    const mutant = await load(guard, read(guard) + "\nguardNetherHarvestTool = () => false;");
    assert.throws(() => choose(mutant), /basalt selected iron_pickaxe/);
  },
  async eating() {
    await eat(CombatReflex);
    const mutant = await load(combat, read(combat).replace(/if\s*\(!this\._eatLockActive\(\)\)\s*deactivateShieldUse\(this\.bot\)/,
      "if (true) deactivateShieldUse(this.bot)"));
    await assert.rejects(eat(mutant.CombatReflex), /consume-cancelled/);
  },
  async ledge() {
    stepUp(scout, true);
    const mutant = await load(travel, read(travel).replace(/(function scoutBfsReachable\s*\([^)]*\)\s*\{)/,
      "$1 ledgeLock = false;") + "\nexport { scoutBfsReachable };");
    assert.throws(() => stepUp(mutant, true), /ledge ascent|locked climb/);
  },
}));

test("[QA-5] pinned Git audit, protected code, hygiene and measured safety", async t => {
  const base = "33a164b", end = "4fd059f", ow = src + "stages/overworld/";
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const blob = (rev, path) => git("cat-file", "blob", rev + ":" + path);
  const stats = git("diff", "--numstat", base, end, "--", src).trim().split("\n").map(row => row.split("\t"));
  eq(stats, [["70", "22", combat], ["26", "0", guard], ["50", "1", travel]]);
  stats.forEach(([a, d], i) => ok(+a - +d <= [50, 30, 50][i]));
  eq(git("diff", "--name-only", base, end).trim().split("\n"), [combat, guard, travel]);
  const portal = ow + "portal.js", cast = ow + "speedrun-cast.js", econ = nether + "economy-turbo.js";
  eq(git("diff", base, end, "--", nether + "equipment.js", nether + "expedition.js", portal, cast, ow + "lava-mold.js",
    ow + "shoreline.js", econ, src + "clear-run.js", src + "planner/goal-planner.js", src + "stepctl.js", src + "fire-utils.js", "agent/test/"), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, end, "--", ...frozen), "");
  const names = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe",
    "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
  const code = blob(end, portal);
  eq(code, blob(base, portal));
  for (const name of names) assert.match(code, new RegExp("\\bfunction\\s+" + name + "\\b"));
  const text = blob(end, cast), api = await load(cast, text);
  eq(text, blob(base, cast));
  assert.match(text.split("\n")[699], /^export async function coolStarterPadStep\(/);
  eq(Object.keys(api).length, 18); eq(text.match(/^import .*$/gm), ['import { Vec3 } from "vec3";']);
  const frozenTree = o => !o || typeof o !== "object" || Object.isFrozen(o) && Object.values(o).every(frozenTree);
  ok(api.SPEEDRUN_MOLD_PLAN.frame.length && api.SPEEDRUN_MOLD_PLAN.phases.length && frozenTree(api.SPEEDRUN_MOLD_PLAN));
  eq(api.SPEEDRUN_MOLD_PLAN, (await load(cast, blob(base, cast))).SPEEDRUN_MOLD_PLAN);
  eq([base, end].map(r => blob(r, econ).trimEnd().split("\n").length), [350, 350]);
  const lines = git("diff", "-U0", base, end, "--", src).split("\n");
  const added = lines.filter(l => /^\+(?!\+)/.test(l)).map(l => l.slice(1));
  eq([added.length, lines.filter(l => /^-(?!-)/.test(l)).length], [146, 23]);
  const delta = added.join("\n").replace(/\s+/g, "");
  for (const seed of ["23,43,9", "23.73,44,8.63", "24,39,25", "31,41,8", "30,41,9", "31,45,1", "23,41,22",
    "24,43,8", "34,46,-4", "19,41,10", "28,35,-12", "27,47,-17", "14.31,39.95,11.59"]) ok(!delta.includes(seed), seed);
  assert.doesNotMatch(added.join("\n"), /\b[xyz]\s*[:=]\s*-?\d/i);
  for (const m of delta.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g))
    ok(m.slice(1).every(n => Math.abs(+n) <= 1), "coordinate triple " + m[0]);
  const self = readFileSync(new URL(import.meta.url), "utf8");
  ok(self.split("\n").length - 1 <= 550); assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/); eq(warnings, []);
  t.diagnostic("Git, 10 portal functions, cast, frozen files, seed scan and EOF passed");
  const violations = [];
  for (const f of ledger) { try { invariant(f); } catch (e) { violations.push(f.label + " " + e.message.split("\n")[0]); } }
  t.diagnostic("scenes=" + ledger.length + " max goto=" + Math.max(0, ...ledger.map(f => f.gotos.length)) +
    " hazards=" + ledger.reduce((sum, f) => sum + f.hits.length, 0));
  eq(violations, []);
});
