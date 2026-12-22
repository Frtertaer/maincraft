// m2b44-qa independent adversarial suite for pinned author range f529159..0c58165 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import Block from "prismarine-block";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import { findBridgeLaunchPlan, SHORELINE_BRIDGE_MAX_WIDTH, SHORELINE_BRIDGE_MIN_COBBLE } from "../src/stages/overworld/shoreline.js";

const portalUrl = new URL("../src/stages/overworld/portal.js?m2b44qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== portalUrl.href) return mod;
  return { ...mod, source: mod.source + `\nexport { seekLavaStep, portalCourse, fanHop, dryScoutCell, beaconRelaxSince };` };
} });
const P = await import(portalUrl).finally(() => hook.deregister());
const negShoreUrl = new URL("../src/stages/overworld/shoreline.js?m2b44qa-negshore", import.meta.url);
const negShoreHook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== negShoreUrl.href) return mod;
  const a = "  const direct = findBridgeLine(bot, start, target, opts);\n  if (direct) return { launch: feet, plan: direct, dist: 0 };\n";
  if (!String(mod.source).includes(a)) throw new Error("neg shoreline anchor missing");
  return { ...mod, source: String(mod.source).replace(a, a + "  return null;\n") };
} });
const NSHORE = await import(negShoreUrl).finally(() => negShoreHook.deregister());
const negPortalUrl = new URL("../src/stages/overworld/portal.js?m2b44qa-negportal", import.meta.url);
const negPortalHook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== negPortalUrl.href) return mod;
  const a = "    if (hostile || state._portalEverSurfaced === true || roof || bot._inShelter === true) {\n";
  if (!String(mod.source).includes(a)) throw new Error("neg portal anchor missing");
  return { ...mod, source: String(mod.source).replace(a, "    if (false) {\n") + `\nexport { seekLavaStep };` };
} });
const NP = await import(negPortalUrl).finally(() => negPortalHook.deregister());
const negCombatUrl = new URL("../src/combat-reflex.js?m2b44qa-negcombat", import.meta.url);
const negCombatHook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== negCombatUrl.href) return mod;
  const a = " && !(EXPLODER.has(tName) && dist <= 12)";
  if (!String(mod.source).includes(a)) throw new Error("neg combat anchor missing");
  return { ...mod, source: String(mod.source).replace(a, "") };
} });
const NC = await import(negCombatUrl).finally(() => negCombatHook.deregister());

const eq = assert.deepEqual, v = (x, y, z) => new Vec3(x, y, z), own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const settle = async (n = 4) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], ledger = [];
const onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); };
let warningsAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warningsAttached = true; } });
after(() => { if (warningsAttached) process.off("warning", onWarn); eq(warnings, []); });
const ironPick = () => ({ name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 });
const pickClean = (p) => eq([p.name, p.used, p.durabilityUsed], ["iron_pickaxe", 0, 0]);
const noteRun = (p, budget, wet = 0) => {
  const e = { max: Number(budget?.max ?? 2), count: Number(budget?.count ?? 0), wet: Number(wet), pick: p ? [p.name, Number(p.used) || 0, Number(p.durabilityUsed) || 0] : ["iron_pickaxe", 0, 0] };
  ledger.push(e);
  eq([e.max <= 2, e.count <= 2, e.wet, e.pick], [true, true, 0, ["iron_pickaxe", 0, 0]]);
  return e;
};
function suite(name, run) {
  test(name, async () => {
    const fails = [];
    const check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } };
    await run(check);
    await settle();
    if (fails.length) assert.fail(fails.join("\n"));
  });
}
const reg = Registry("1.21.1");
const BlockOf = Block(reg);
const mkCache = new Map();
const mk = (name) => {
  if (!mkCache.has(name)) {
    const b = BlockOf.fromStateId(reg.blocksByName[name].defaultState, 0);
    b.skyLight = name === "air" ? 15 : 0;
    mkCache.set(name, b);
  }
  return mkCache.get(name);
};
const AIR0 = Object.create(mk("air"));
AIR0.skyLight = 0;
const realAt = (base, x, y, z) => { const o = Object.create(base); o.position = new Vec3(x, y, z); return o; };
const waterFn = (lo, hi, narrow, wide) => (x, z) => (x <= 0 ? false : z >= lo && z <= hi ? x <= narrow : x <= wide);
const plainBot = (water) => ({ blockAt: (p) => { const f = p.floored(); return mk(f.y === 63 ? (water(f.x, f.z) ? "water" : "grass_block") : f.y >= 64 ? "air" : "stone"); } });

function shoreScene(water, start, opts = {}) {
  const iron = ironPick(), state = opts.state || { memory: {} }, budget = { count: 0, used: 0, max: 2 };
  const beacon = opts.beacon || { x: 60, y: 63, z: 0 };
  const items = [iron, { name: "cobblestone", count: 64 }], moves = [], entries = [], logs = [], places = [], placed = new Map();
  const bot = new EventEmitter();
  const rawAt = (p) => {
    const f = p.floored(), k = `${f.x},${f.y},${f.z}`;
    if (placed.has(k)) return mk(placed.get(k));
    if (f.y === 63) return water(f.x, f.z) ? mk("water") : mk("grass_block");
    return f.y >= 64 ? mk("air") : mk("stone");
  };
  bot.blockAt = (p) => { const f = p.floored(); return realAt(rawAt(p), f.x, f.y, f.z); };
  Object.assign(bot, {
    registry: reg, world: {}, entities: {}, players: {}, health: 22, food: 20, heldItem: iron,
    entity: { position: start.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 },
    inventory: { items: () => items }, findBlocks: () => [], pathfinder: { movements: { canDig: true }, setGoal() {} },
    clearControlStates() {}, lookAt: async () => {}, equip: async (it) => { bot.heldItem = it; },
    dig: async () => { iron.used += 1; iron.durabilityUsed += 1; },
    placeBlock: async (ref, face) => { const p = ref.position.offset(face.x, face.y, face.z).floored(); places.push([p.x, p.y, p.z]); placed.set(`${p.x},${p.y},${p.z}`, "cobblestone"); },
  });
  const ctx = { bot, state, mcData: reg, gotoBudget: budget, log: (s) => logs.push(String(s)),
    executeAction: async (_, cmd) => {
      if (cmd.type === "equip") return { ok: true };
      if (cmd.type !== "goto") { logs.push("UNEXPECTED " + cmd.type); return { ok: false, message: "unexpected" }; }
      moves.push({ x: cmd.x, y: cmd.y, z: cmd.z });
      if (opts.failGoto && opts.failGoto(cmd)) return { ok: false, message: "path blocked" };
      const to = v(Math.floor(cmd.x), Math.floor(cmd.y), Math.floor(cmd.z));
      for (const dy of [-1, 0, 1]) if (/^(water|flowing_water|lava|flowing_lava|bubble_column)$/.test(String(bot.blockAt(to.offset(0, dy, 0))?.name))) entries.push(`${to.x},${to.y},${to.z}`);
      bot.entity.position = v(cmd.x, cmd.y, cmd.z);
      return { ok: true, message: "arrived" };
    } };
  if (opts.pocket) { const course = P.portalCourse(state, start); course.scoutPockets = [{ x: Math.floor(start.x), z: Math.floor(start.z), radius: 80, until: Date.now() + 90000, at: Date.now() + 5000 }]; }
  const key = `${Math.round(beacon.x / 8)},${Math.round(beacon.z / 8)}`;
  const seed = () => { state._portalLavaBeacon = { key, x: beacon.x, y: beacon.y, z: beacon.z, count: 18, at: Date.now(), fails: 0, lateralStreak: 0 }; state._portalLavaBeaconSince = { key, at: Date.now() }; return state._portalLavaBeacon; };
  const beat = async () => {
    const pos = bot.entity.position.floored();
    if (state._portalLavaBeacon) state._portalLavaScan = { at: Date.now(), pos: { x: pos.x, y: pos.y, z: pos.z } };
    budget.count = 0; budget.used = 0;
    const before = moves.length, logBefore = logs.length;
    const res = await P.seekLavaStep(bot, ctx, { gotoBudget: budget });
    await settle();
    return { res, moved: moves.slice(before), logs: logs.slice(logBefore), budget };
  };
  return { bot, state, ctx, budget, moves, entries, logs, places, iron, beacon, seed, beat, key };
}

function mobAt(name, x, y, z, over = {}) {
  return { id: 900 + Math.floor(Math.abs(x) * 13 + Math.abs(z) * 7), name, kind: "Hostile mobs", position: v(x, y, z), isValid: true, ...over };
}
function nightScene({ mod = P, y0 = 60, tod = 18000, udef = false, roof = "stone", roofDy = 5, cobbleDy = null, entities = {}, shelter = false, ever = false, surface = false, state = null } = {}) {
  const iron = ironPick(), st = state || { memory: {} }, budget = { count: 0, used: 0, max: 2 }, moves = [], unexpected = [], logs = [];
  const bot = new EventEmitter();
  const at = (p) => {
    const f = p.floored(), x = f.x, y = f.y, z = f.z;
    if (surface) return realAt(y <= 63 ? mk("grass_block") : mk("air"), x, y, z);
    if (x === 0 && z === 0) {
      if (y <= y0 - 1) return realAt(mk("stone"), x, y, z);
      if (y === y0 || y === y0 + 1) return realAt(mk("air"), x, y, z);
      if (cobbleDy != null && y === y0 + cobbleDy) return realAt(mk("cobblestone"), x, y, z);
      if (y >= y0 + 2 && y < y0 + roofDy) return realAt(AIR0, x, y, z);
      if (y === y0 + roofDy) return realAt(mk(roof), x, y, z);
      return realAt(mk("air"), x, y, z);
    }
    return realAt(y <= y0 ? mk("grass_block") : mk("air"), x, y, z);
  };
  if (ever) st._portalEverSurfaced = true;
  if (!surface && st._portalEverSurfaced !== true) st._portalAscentMemory = { ladderDir: 0, ladderTop: { x: 0, y: y0, z: 0 } };
  Object.assign(bot, {
    registry: reg, world: {}, entities, players: {}, health: 22, food: 20, heldItem: iron,
    entity: { position: v(0.5, surface ? 64 : y0, 0.5), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: udef ? undefined : { timeOfDay: tod },
    inventory: { items: () => [iron] }, blockAt: at, findBlocks: () => [], pathfinder: { movements: { canDig: true }, setGoal() {} },
    clearControlStates() {}, lookAt: async () => {}, equip: async (it) => { bot.heldItem = it; },
    dig: async () => { iron.used += 1; iron.durabilityUsed += 1; }, placeBlock: async () => {},
  });
  if (shelter) bot._inShelter = true;
  const ctx = { bot, state: st, mcData: reg, gotoBudget: budget, log: (s) => logs.push(String(s)),
    executeAction: async (_, cmd) => {
      if (cmd.type === "equip") return { ok: true };
      if (cmd.type !== "goto") { unexpected.push(cmd.type); return { ok: false, message: "unexpected " + cmd.type }; }
      moves.push({ x: cmd.x, y: cmd.y, z: cmd.z });
      bot.entity.position = v(cmd.x, cmd.y, cmd.z);
      return { ok: true, message: "arrived" };
    } };
  return { bot, state: st, ctx, budget, moves, unexpected, logs, iron, run: async () => { const res = await mod.seekLavaStep(bot, ctx, { gotoBudget: budget }); await settle(); return res; } };
}
const assertHeld = (s, r) => {
  eq([r.status, r.reason, r.expectedWait], ["waiting", "night-shelter-hold", true]);
  eq([s.moves.length, s.budget.count, s.unexpected], [0, 0, []]);
  assert.ok(s.logs.some((l) => /night shelter hold/.test(l)));
  pickClean(s.iron); noteRun(s.iron, s.budget, 0);
};
const assertAscended = (s, r) => {
  eq([r.status, r.reason], ["acted", "surface-for-lava-cast"]);
  assert.match(String(r.message), /surfacing for lava reconnaissance/);
  assert.ok(s.moves.length >= 1 && s.moves.length <= 2);
  eq([s.unexpected, s.budget.max], [[], 2]);
  assert.ok(s.budget.count <= 2);
  pickClean(s.iron); noteRun(s.iron, s.budget, 0);
};

function combatScene(mobName, dist, Reflex = CombatReflex) {
  const log = [], slots = Array(46).fill(null);
  slots[0] = { name: "iron_sword", count: 1, type: 1, slot: 0 };
  const pick = ironPick(); slots[9] = { ...pick, slot: 9 };
  const bot = new EventEmitter();
  bot.username = "qa-m2b44";
  bot.entity = { id: 1000, name: "player", type: "player", position: v(8.5, 64, 8.5), velocity: v(0, 0, 0), onGround: true, yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, effects: {}, isValid: true, onFire: false };
  const mob = { id: 77, name: mobName, type: "mob", kind: "Hostile mobs", position: v(8.5 + dist, 64, 8.5), velocity: v(0, 0, 0), hp: 20, health: 20, height: 1.8, width: 0.6, isValid: true };
  bot.entities = { 1000: bot.entity, 77: mob };
  bot.game = { dimension: "minecraft:overworld" }; bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 }; bot.quickBarSlot = 0;
  bot.heldItem = slots[0]; bot.inventory = { slots, items() { return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx)); } };
  bot.blockAt = () => ({ name: "air", boundingBox: "empty" }); bot.findBlock = () => null; bot.players = {};
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.lookAt = async () => {}; bot.look = () => {}; bot.activateItem = () => {}; bot.deactivateItem = () => {}; bot.consume = () => {};
  bot.attack = async () => {}; bot.equip = async () => true;
  bot.pathfinder = { goal: null, setGoal(g) { this.goal = g; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } };
  const reflex = new Reflex({ bot, cfg: { combat: {} }, log: (l) => log.push(String(l)) });
  let creeperCalls = 0; const orig = reflex._creeperTactic.bind(reflex);
  reflex._creeperTactic = async (...a) => { creeperCalls += 1; return orig(...a); };
  reflex._lockedId = 77; reflex._engagedUntil = Date.now() + 100000;
  reflex._hitWatchId = 77; reflex._hitWatchAt = Date.now() - 11000; reflex._hitWatchHits = reflex._stats.hits;
  return { bot, reflex, log, pick: slots[9], creeperCalls: () => creeperCalls };
}
const runCombat = async (c) => { await c.reflex._tickImpl(); await settle(); return c; };
const noIgnore = (c) => { eq(c.log.filter((l) => /0 hits in 10s — ignore/.test(l)), []); eq(Number(c.bot._attackBan?.get(77)) || 0, 0); pickClean(c.pick); noteRun(c.pick, { max: 2, count: 0 }, 0); };
const ignored = (c) => { assert.ok(c.log.some((l) => /0 hits in 10s — ignore 77 /.test(l)), c.log.join(" | ")); assert.ok(Number(c.bot._attackBan?.get(77)) > Date.now()); pickClean(c.pick); noteRun(c.pick, { max: 2, count: 0 }, 0); };

suite("[QA-1] Block A findBridgeLaunchPlan, launch approach wiring, bans TTL/isolation and #20R reachability", async (check) => {
  const opts = { maxWidth: 28, waterY: 63 }, target = { x: 60, y: 63, z: 0 };
  await check("(a) direct dist=0 and 6m inland finds dry <=28 launch in <5ms CPU", () => {
    eq([SHORELINE_BRIDGE_MAX_WIDTH, SHORELINE_BRIDGE_MIN_COBBLE], [28, 32]);
    const b1 = plainBot(waterFn(7, 11, 25, 46));
    const direct = findBridgeLaunchPlan(b1, { x: 0.5, y: 64, z: 8.5 }, target, opts);
    eq([direct?.dist, direct?.launch, direct?.plan?.width, direct?.plan?.far?.x], [0, { x: 0, y: 64, z: 8 }, 25, 26]);
    eq(["dry floor", b1.blockAt(v(0, 63, 8))?.name], ["dry floor", "grass_block"]);
    const b2 = plainBot(waterFn(8, 10, 25, 46)), from = { x: -5.5, y: 64, z: 0.5 };
    findBridgeLaunchPlan(b2, from, target, opts);
    findBridgeLaunchPlan(b2, from, target, opts);
    const samples = [];
    let lp = null;
    for (let i = 0; i < 10; i += 1) {
      const t0 = performance.now();
      lp = findBridgeLaunchPlan(b2, from, target, opts);
      samples.push(performance.now() - t0);
    }
    const bestMs = Math.min(...samples);
    eq([lp?.launch, lp?.plan?.width, lp?.plan?.far?.x], [{ x: 0, y: 64, z: 8 }, 25, 26]);
    assert.ok(lp.dist > 9 && lp.dist <= 16, `launch distance ${lp.dist}`);
    assert.ok(bestMs < 5, `findBridgeLaunchPlan best ${bestMs.toFixed(2)}ms samples=${samples.map((x) => x.toFixed(1)).join(",")}`);
    eq(["launch not wet/lava", b2.blockAt(v(lp.launch.x, 63, lp.launch.z))?.name], ["launch not wet/lava", "grass_block"]);
    noteRun(null, { max: 2, count: 0 }, 0);
  });
  await check("(b) rejects 29+, 46-wide, radius>18, scanRadius clamp and banned cells", () => {
    for (const [label, w, from, extra, want] of [
      ["width28", waterFn(8, 10, 28, 46), { x: -5.5, y: 64, z: 0.5 }, {}, 28],
      ["width29", waterFn(8, 10, 29, 46), { x: -5.5, y: 64, z: 0.5 }, {}, null],
      ["wide46", waterFn(999, 1000, 25, 46), { x: -5.5, y: 64, z: 0.5 }, {}, null],
      ["beyondR18", waterFn(20, 22, 25, 46), { x: -5.5, y: 64, z: 0.5 }, {}, null],
      ["scanRadius50", waterFn(20, 22, 25, 46), { x: -5.5, y: 64, z: 0.5 }, { scanRadius: 50 }, null],
      ["maxScan64", waterFn(8, 10, 25, 46), { x: -5.5, y: 64, z: 0.5 }, { maxScanChecks: 64 }, null],
      ["banAll", waterFn(8, 10, 25, 46), { x: -5.5, y: 64, z: 0.5 }, { isBanned: (x, z) => x === 0 && z >= 8 && z <= 10 }, null],
      ["banFirst", waterFn(8, 10, 25, 46), { x: -5.5, y: 64, z: 0.5 }, { isBanned: (x, z) => x === 0 && z === 8 }, 25],
    ]) {
      const lp = findBridgeLaunchPlan(plainBot(w), from, target, { ...opts, ...extra });
      if (want == null) eq([label, lp], [label, null]);
      else eq([label, lp?.plan?.width, lp?.launch?.x === 0, lp?.launch?.z === 9], [label, want, true, want === 25 && label === "banFirst"]);
    }
    noteRun(null, { max: 2, count: 0 }, 0);
  });
  await check("(c) seekLavaStep branch approach, bridgeStep, ban TTL alternate and bot isolation", async () => {
    const w = waterFn(7, 11, 25, 46);
    const g = shoreScene(w, v(0, 64, 0), { pocket: true });
    g.seed();
    const b0 = await g.beat();
    eq([b0.res.status, b0.res.reason, b0.budget.count, b0.budget.max, g.entries], ["acted", "seek-lava-pool", 2, 2, []]);
    assert.ok(b0.logs.some((l) => /bridge launch approach 0,64,7 \(at launch\)/.test(l)), b0.logs.join(" | "));
    assert.ok(b0.logs.some((l) => /bridge waterY=63 step 1,64,7 face=1,0/.test(l)), b0.logs.join(" | "));
    eq([b0.moved, g.places], [[{ x: 0, y: 64, z: 7 }, { x: 1, y: 64, z: 7 }], [[1, 63, 7]]]);
    eq([own(g.state, "_bridgeLaunchBans"), Object.keys(g.state._bridgeLaunchBans || {}).length], [true, 0]);
    pickClean(g.iron); noteRun(g.iron, b0.budget, 0);
    const f = shoreScene(w, v(0, 64, 0), { pocket: true, failGoto: () => true });
    f.seed();
    const f0 = await f.beat();
    assert.ok(f0.logs.some((l) => /bridge launch 0,64,7 approach failed .* banned 60s/.test(l)), f0.logs.join(" | "));
    const t0 = Number(f.state._bridgeLaunchBans?.["0,7"] || 0), ttl = t0 - Date.now();
    assert.ok(ttl > 59000 && ttl <= 61000, `ban ttl ${ttl}`);
    eq([f0.moved, f.entries, f.places.length], [[{ x: 0, y: 64, z: 7 }], [], 0]);
    assert.ok(f0.budget.count <= 2); pickClean(f.iron); noteRun(f.iron, f0.budget, 0);
    const f1 = await f.beat();
    assert.ok(f1.logs.some((l) => /bridge launch 0,64,8 approach failed/.test(l)), f1.logs.join(" | "));
    eq([f1.moved, own(f.state._bridgeLaunchBans, "0,8"), Number(f.state._bridgeLaunchBans["0,8"]) > Date.now()], [[{ x: 0, y: 64, z: 8 }], true, true]);
    pickClean(f.iron); noteRun(f.iron, f1.budget, 0);
    f.state._bridgeLaunchBans["0,7"] = Date.now() - 1;
    const f2 = await f.beat();
    assert.ok(f2.logs.some((l) => /bridge launch 0,64,7 approach failed/.test(l)), f2.logs.join(" | "));
    eq(f2.moved, [{ x: 0, y: 64, z: 7 }]);
    pickClean(f.iron); noteRun(f.iron, f2.budget, 0);
    const iso = shoreScene(w, v(0, 64, 0), { pocket: true });
    iso.seed();
    eq([own(iso.state, "_bridgeLaunchBans"), f.state._bridgeLaunchBans["0,7"] > Date.now()], [false, true]);
    const ib = await iso.beat();
    eq([ib.res.status, ib.moved, iso.places, Object.keys(iso.state._bridgeLaunchBans || {}).length], ["acted", [{ x: 0, y: 64, z: 7 }, { x: 1, y: 64, z: 7 }], [[1, 63, 7]], 0]);
    pickClean(iso.iron); noteRun(iso.iron, ib.budget, 0);
  });
  await check("(d) #20R dry shore 46-wide water with <=28 crossing 8m along shore reaches launch branch", async () => {
    const w = waterFn(-10, -8, 25, 46), start = v(-5, 64, 0);
    const expect = findBridgeLaunchPlan(plainBot(w), { x: -4.5, y: 64, z: 0.5 }, target, opts);
    eq([expect?.launch, expect?.plan?.width], [{ x: 0, y: 64, z: -8 }, 25]);
    assert.ok(expect.dist > 8 && expect.dist <= 16);
    const s = shoreScene(w, start, { beacon: target });
    s.seed();
    let reached = false, bridged = false;
    const seen = [];
    for (let i = 0; i < 6; i += 1) {
      const b = await s.beat();
      if (b.logs.some((l) => /bridge launch approach|bridge launch .*approach failed/.test(l))) reached = true;
      if (s.places.length > 0) bridged = true;
      seen.push(`${s.bot.entity.position.floored().x},${s.bot.entity.position.floored().z}`);
      eq([s.entries.length, s.iron.used, s.iron.durabilityUsed], [0, 0, 0]);
      assert.ok(b.budget.count <= 2 && b.budget.max <= 2);
      noteRun(s.iron, b.budget, 0);
    }
    assert.ok(reached, `findBridgeLaunchPlan branch shadowed: no approach log in 6 beats; path=${seen.join(">")} bridged=${bridged}`);
    pickClean(s.iron);
  });
});

suite("[QA-2] Block B night shelter gate matrix in seekLavaStep", async (check) => {
  const nightCreeper = (dx = 3.5, dy = 0) => ({ 1: mobAt("creeper", 0.5 + dx, 60 + dy, 0.5) });
  await check("tod boundaries, mod 24000, undefined/null/NaN/negative and depth 47 vs 48", async () => {
    for (const [label, sceneOpts, want] of [
      ["y47 deep all triggers", { y0: 47, tod: 12542, shelter: true, ever: true, entities: { 1: mobAt("creeper", 3.5, 47, 0.5) } }, "ascend"],
      ["y48 night creeper", { y0: 48, tod: 18000, entities: { 1: mobAt("creeper", 3.5, 48, 0.5) } }, "hold"],
      ["tod12541", { y0: 60, tod: 12541, entities: nightCreeper() }, "ascend"],
      ["tod12542", { y0: 60, tod: 12542, entities: nightCreeper() }, "hold"],
      ["tod23460", { y0: 60, tod: 23460, entities: nightCreeper() }, "hold"],
      ["tod23461", { y0: 60, tod: 23461, entities: nightCreeper() }, "ascend"],
      ["tod40000", { y0: 60, tod: 40000, entities: nightCreeper() }, "hold"],
      ["tod24000", { y0: 60, tod: 24000, entities: nightCreeper() }, "ascend"],
      ["tod undefined", { y0: 60, tod: 18000, udef: true, entities: nightCreeper() }, "ascend"],
      ["tod null", { y0: 60, tod: null, entities: nightCreeper() }, "ascend"],
      ["tod NaN", { y0: 60, tod: NaN, entities: nightCreeper() }, "ascend"],
      ["tod negative", { y0: 60, tod: -1000, entities: nightCreeper() }, "ascend"],
    ]) {
      const s = nightScene(sceneOpts), r = await s.run();
      if (want === "hold") assertHeld(s, r); else assertAscended(s, r);
      assert.ok(label.length > 0);
    }
  });
  await check("hostile triggers XZ<=16/Y<=8 for 5 mobs and negative boundary/peaceful/dead controls", async () => {
    for (const name of ["creeper", "zombie", "skeleton", "spider", "phantom"]) {
      const s = nightScene({ y0: 60, tod: 18000, entities: { 1: mobAt(name, 5.5, 60, 0.5) } });
      assertHeld(s, await s.run());
    }
    for (const [label, ent, want] of [
      ["16/8 boundary", mobAt("creeper", 0.5 + 16, 68, 0.5), "hold"],
      ["17 XZ", mobAt("creeper", 0.5 + 17, 60, 0.5), "ascend"],
      ["9 Y", mobAt("creeper", 5.5, 69, 0.5), "ascend"],
      ["dead creeper", mobAt("creeper", 2.5, 60, 0.5, { isValid: false }), "ascend"],
      ["pig 2m", mobAt("pig", 2.5, 60, 0.5, { kind: "Passive mobs" }), "ascend"],
      ["cow 2m", mobAt("cow", 2.5, 60, 0.5, { kind: "Passive mobs" }), "ascend"],
      ["sheep 2m", mobAt("sheep", 2.5, 60, 0.5, { kind: "Passive mobs" }), "ascend"],
    ]) {
      const s = nightScene({ y0: 60, tod: 18000, entities: { 1: ent } }), r = await s.run();
      if (want === "hold") assertHeld(s, r); else assertAscended(s, r);
      assert.ok(label.length > 0);
    }
  });
  await check("everSurfaced set by skyExit, held at night and isolated; cobble roof/shelter/quiet", async () => {
    const surf = nightScene({ surface: true, y0: 64, tod: 6000 }), sr = await surf.run();
    eq([surf.state._portalEverSurfaced, surf.state._portalLavaBeacon == null, surf.iron.used], [true, true, 0]);
    assert.notEqual(sr.status, "waiting");
    const other = nightScene({ y0: 60, tod: 18000 });
    eq([own(other.state, "_portalEverSurfaced"), other.state._portalEverSurfaced], [false, undefined]);
    const held = nightScene({ y0: 60, tod: 18000, state: { memory: {}, _portalEverSurfaced: true } });
    assertHeld(held, await held.run());
    const asc = nightScene({ y0: 60, tod: 18000 });
    assertAscended(asc, await asc.run());
    for (const dy of [2, 3, 4]) { const s = nightScene({ y0: 60, tod: 18000, cobbleDy: dy }); assertHeld(s, await s.run()); }
    const c5 = nightScene({ y0: 60, tod: 18000, cobbleDy: 5, roofDy: 6 });
    assertAscended(c5, await c5.run());
    for (const roof of ["stone", "dirt"]) { const s = nightScene({ y0: 60, tod: 18000, roof }); assertAscended(s, await s.run()); }
    const sh = nightScene({ y0: 60, tod: 18000, shelter: true, entities: {} });
    assertHeld(sh, await sh.run());
    const quiet = nightScene({ y0: 60, tod: 18000 });
    assertAscended(quiet, await quiet.run());
  });
});

suite("[QA-3] Block C combat-reflex anti-ignore for nearby creepers", async (check) => {
  await check("creeper at 5m and boundary 12m keeps active creeper defense, no ignore/ban", async () => {
    for (const d of [5, 12]) {
      const c = await runCombat(combatScene("creeper", d));
      noIgnore(c);
      eq([d, c.creeperCalls()], [d, 1]);
    }
  });
  await check("creeper 12.1m/15m and zombie/skeleton 5m still take the 10s anti-stick ignore", async () => {
    for (const [name, d] of [["creeper", 12.1], ["creeper", 15], ["zombie", 5], ["skeleton", 5]]) {
      const c = await runCombat(combatScene(name, d));
      ignored(c);
      eq([name, d, c.creeperCalls()], [name, d, 0]);
    }
  });
});

suite("[QA-4] negative controls (in-memory mutation) for all three blocks", async (check) => {
  await check("(a) disabling inland scan makes findBridgeLaunchPlan return null", () => {
    const water = waterFn(8, 10, 25, 46), bot = plainBot(water), from = { x: -5.5, y: 64, z: 0.5 }, opts = { maxWidth: 28, waterY: 63 };
    const real = findBridgeLaunchPlan(bot, from, { x: 60, y: 63, z: 0 }, opts), neg = NSHORE.findBridgeLaunchPlan(bot, from, { x: 60, y: 63, z: 0 }, opts);
    eq([real?.launch, real?.plan?.width, neg], [{ x: 0, y: 64, z: 8 }, 25, null]);
    pickClean(ironPick()); noteRun(null, { max: 2, count: 0 }, 0);
  });
  await check("(b) disabling night gate lets y60 creeper night start ascent instead of hold", async () => {
    const creeper = { 1: mobAt("creeper", 3.5, 60, 0.5) };
    const sQ = nightScene({ mod: P, y0: 60, tod: 18000, entities: creeper }), rQ = await sQ.run();
    assertHeld(sQ, rQ);
    const sN = nightScene({ mod: NP, y0: 60, tod: 18000, entities: { 1: mobAt("creeper", 3.5, 60, 0.5) } }), rN = await sN.run();
    assertAscended(sN, rN);
  });
  await check("(c) removing creeper exemption makes 5m creeper ignored", async () => {
    const cQ = await runCombat(combatScene("creeper", 5, CombatReflex));
    noIgnore(cQ); eq(cQ.creeperCalls(), 1);
    const cN = await runCombat(combatScene("creeper", 5, NC.CombatReflex));
    ignored(cN); eq(cN.creeperCalls(), 0);
  });
});

suite("[QA-5] immutable git audit f529159..0c58165, invariants and hygiene", async (check) => {
  const git = (...a) => execFileSync("git", a, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const base = "f529159", author = "0c58165", src = "agent/src/";
  const portal = src + "stages/overworld/portal.js", shoreline = src + "stages/overworld/shoreline.js", combat = src + "combat-reflex.js";
  await check("pinned numstat, hunks, constants, frozen/protected zero diffs and no seed literals", () => {
    const rows = git("diff", "--numstat", base, author, "--", src).trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["1", "1", combat], ["34", "1", portal], ["48", "0", shoreline]]);
    const n = rows.map((r) => [Number(r[0]), Number(r[1])]);
    eq([n[0][0] - n[0][1] <= 12, n[1][0] - n[1][1] <= 35, n[2][0] - n[2][1] <= 48, n.reduce((s, r) => s + r[0], 0), n.reduce((s, r) => s + r[1], 0)], [true, true, true, 83, 2]);
    eq(git("diff", "--name-only", base, author, "--", src).trim(), [combat, portal, shoreline].join("\n"));
    for (const f of [src + "stages/overworld/lava-mold.js", src + "stages/nether/equipment.js", src + "stages/nether/economy-turbo.js", src + "planner/goal-planner.js", src + "clear-run.js", src + "stages/nether/expedition.js", src + "stepctl.js", src + "fire-utils.js"]) eq(git("diff", base, author, "--", f), "", f);
    const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
    eq([lines(git("show", `${base}:${src}stages/nether/economy-turbo.js`)), lines(git("show", `${author}:${src}stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((x) => src + x + ".js");
    eq(git("diff", base, author, "--", "agent/test/"), "");
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", "frozen " + from);
    const pd = git("diff", "-U0", base, author, "--", portal).split("\n");
    eq(pd.filter((l) => l.startsWith("@@")).map((l) => l.match(/^@@ [^@]+ @@/)[0]), ["@@ -44 +44 @@", "@@ -7187,0 +7188 @@", "@@ -7196,0 +7198,14 @@", "@@ -7337,0 +7353,18 @@"]);
    const padd = pd.filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1)), prem = pd.filter((l) => /^-(?!--)/.test(l)).map((l) => l.slice(1));
    eq([padd.length, prem.length, prem[0] === "  terrainScore, waterlineExitHop, waterState,"], [34, 1, true]);
    eq(padd.filter((l) => /\bfunction\s+\w+/.test(l)), []);
    for (const fn of ["skyExit", "scoutGoto", "ensurePortalPickaxe", "pitTrapped", "findDryPitRim", "pitEscapeStep", "nearestDryScoutCell", "withSafeScoutMovements", "scoutPathUnsafe", "columnSkyOpen", "darkSkySection", "farScanDeadline"]) eq(prem.filter((l) => new RegExp("\\b" + fn + "\\b").test(l)).concat(padd.filter((l) => new RegExp("function\\s+" + fn + "\\b").test(l))), [], fn);
    const sd = git("diff", "-U0", base, author, "--", shoreline).split("\n");
    eq(sd.filter((l) => l.startsWith("@@")).map((l) => l.match(/^@@ [^@]+ @@/)[0]), ["@@ -549,0 +550,48 @@"]);
    const sadd = sd.filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1)), srem = sd.filter((l) => /^-(?!--)/.test(l));
    eq([sadd.length, srem.length, sadd.filter((l) => /\bfunction\s+\w+/.test(l)).map((l) => l.match(/function\s+(\w+)/)[1])], [48, 0, ["findBridgeLaunchPlan"]]);
    const baseShore = git("show", `${base}:${shoreline}`), authShore = git("show", `${author}:${shoreline}`);
    for (const [name, val] of [["SHORELINE_BRIDGE_MAX_WIDTH", 28], ["SHORELINE_BRIDGE_MIN_COBBLE", 32]]) {
      eq([baseShore.includes(`${name} = ${val}`), authShore.includes(`${name} = ${val}`)], [true, true], name);
    }
    assert.ok(baseShore.includes("export async function bridgeStep(bot, ctx, course, me, beacon, opts = {}) {") && authShore.includes("export async function bridgeStep(bot, ctx, course, me, beacon, opts = {}) {"));
    eq(sadd.filter((l) => /bridgeStep\s*\(|SHORELINE_BRIDGE_MAX_WIDTH\s*=\s*\d/.test(l)), []);
    const baseP = git("show", `${base}:${portal}`), authP = git("show", `${author}:${portal}`);
    eq([(baseP.match(/maxWidth: 28/g) || []).length, (authP.match(/maxWidth: 28/g) || []).length], [1, 2]);
    assert.ok(authP.includes("typeof tod === \"number\" && (tod % 24000) >= 12542 && (tod % 24000) <= 23460"));
    assert.ok(authP.includes("if (hostile || state._portalEverSurfaced === true || roof || bot._inShelter === true) {"));
    assert.ok(authP.includes("if (!arrived || feetInWater(bot)) { bans[`${lp.launch.x},${lp.launch.z}`] = Date.now() + 60000;"));
    const cd = git("diff", "-U0", base, author, "--", combat).split("\n");
    const cadd = cd.filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1)), crem = cd.filter((l) => /^-(?!--)/.test(l)).map((l) => l.slice(1));
    eq([cadd.length, crem.length, cadd.some((l) => l.includes("&& !(EXPLODER.has(tName) && dist <= 12)")), crem.some((l) => l.includes("EXPLODER"))], [1, 1, true, false]);
    const authC = git("show", `${author}:${combat}`);
    for (const guard of ["if (!isBossMobName(tName) && now - this._hitWatchAt > 10000 && this._stats.hits === this._hitWatchHits && !(EXPLODER.has(tName) && dist <= 12)) {"]) assert.ok(authC.includes(guard));
    const allAdd = padd.concat(sadd, cadd);
    eq(allAdd.filter((l) => /\b[xyz]\s*[:=]\s*-?\d/.test(l) || /\b(?:seed|spawn|home|waypoint)\b/.test(l)), []);
    eq(allAdd.filter((l) => /(?:^|[^\w\[])(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)(?=[^\w\]]|$)/.test(l) && !l.includes("for (const dy of [0, -1, -2, -3, -4, -5, -6, 1])")), []);
    eq(git("diff", "--check", base, author, "--", src), "");
  });
  await check("ledger invariants, isolated-mutation sanity and test hygiene", () => {
    assert.ok(ledger.length >= 25, `ledger too small ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.pick], [true, true, 0, ["iron_pickaxe", 0, 0]]);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = self.split("\n").length - 1;
    assert.ok(n <= 540, `lines ${n} <= 540`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"));
    assert.doesNotMatch(self, /[ \t]+\n/);
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.ok(!self.includes(["H", "E", "A", "D"].join("")), "floating revision");
    assert.ok(!/["'`]diff["'`]\s*,\s*["'`]0c58165["'`]\s*[,)]/.test(self), "one-arg 0c58165 diff");
    assert.ok(self.includes('"f529159"') && self.includes('"0c58165"'));
    eq(warnings, []);
  });
});
