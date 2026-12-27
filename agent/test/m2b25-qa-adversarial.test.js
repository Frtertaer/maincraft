// Independent #19Y repros. Only movement, action delivery and the clock are simulated.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { setImmediate as drain } from "node:timers/promises";
import { inspect, isDeepStrictEqual } from "node:util";
import { Vec3 } from "vec3";
import { ascendToSurface, createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import { pillarPlan } from "../src/stages/overworld/ascent.js";
import { guardedDig, pickaxeForBlock } from "../src/stages/nether/equipment.js";
import { UtilityGoalPlanner } from "../src/planner/goal-planner.js";
import { MotionControl } from "../src/planner/control.js";

const req = createRequire(import.meta.url);
const registry = req("prismarine-registry")("1.21.1");
const World = req("prismarine-world")(registry), Chunk = req("prismarine-chunk")(registry);
const Block = req("prismarine-block")(registry);
const source = path => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
const portal = source("stages/overworld/portal.js");
const warnings = [];
const warn = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };

// Report every independent observation even if the first variant is broken.
function cases(run, virtual = true) {
  return async t => {
    const errors = [];
    function check(label, actual, expected) {
      if (!isDeepStrictEqual(actual, expected)) errors.push(label + " got " + inspect(actual) + " expected " + inspect(expected));
    }
    if (virtual) t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
    async function settle(promise) {
      let done = false;
      promise.then(() => { done = true; }, () => { done = true; });
      for (let i = 0; !done && i < 1200; i++) {
        await drain();
        if (!done) t.mock.timers.tick(20);
      }
      assert.ok(done, "virtual clock exceeded ascent budget");
      return await promise;
    }
    await run(check, settle, t);
    await drain();
    check("listener warnings", warnings, []);
    assert.equal(errors.length, 0, errors.join("\n"));
  };
}

const iron = "iron_pickaxe", stone = "stone_pickaxe";
const item = (name, count = 1) => ({ name, count, type: registry.itemsByName[name].id,
  maxDurability: registry.itemsByName[name].maxDurability, durabilityUsed: 0 });
const axes = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const faces = [...axes.map(([x, z]) => [x, 0, z]), [0, 1, 0], [0, -1, 0]];
const wet = b => /^(water|bubble_column|flowing_water|lava)$/.test(b?.name) || b?.getProperties().waterlogged === true;
const xyz = p => [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];
function scene(y, bag = [item(stone), item(iron)]) {
  const world = new World(null, null).sync;
  for (const x of [-1, 0]) for (const z of [-1, 0]) world.setColumn(x, z, new Chunk({ minY: -64, worldHeight: 384 }));
  const cell = (x, dy, z = 0) => new Vec3(x, y + dy, z);
  const missing = new Set(), flow = new Set();
  function set(x, dy, z, name = "stone") {
    const p = cell(x, dy, z), key = String(p);
    missing.delete(key); flow.delete(key);
    if (name === null) return missing.add(key);
    // 1.21 stores flowing water as a level. Also expose the legacy name to the bot.
    if (name === "flowing_water") flow.add(key);
    const id = flow.has(key) ? Block.fromProperties("water", { level: "4" }, 0).stateId
      : ["oak_slab", "glow_lichen"].includes(name) ? Block.fromProperties(name, { waterlogged: "true" }, 0).stateId
      : registry.blocksByName[name].defaultState;
    world.setBlockStateId(p, id);
  }
  const blockAt = p => {
    const key = String(p.floored());
    if (missing.has(key)) return null;
    const b = world.getBlock(p);
    if (flow.has(key)) b.name = "flowing_water";
    return b;
  };
  set(0, -1, 0);
  const slots = Array(46).fill(null);
  bag.forEach((it, i) => { it.slot = 9 + i; slots[it.slot] = it; });
  const a = { cell, set, bag, digs: [], equips: [], moves: [], places: [], unsafe: [], trace: [], steps: 0 };
  const bot = a.bot = {
    registry, world, blockAt, entities: {}, game: { dimension: "overworld", minY: -64, height: 384 },
    entity: { position: new Vec3(.5, y, .5), onGround: true, height: 1.8, width: .6, eyeHeight: 1.62 },
    inventory: { items: () => bag, slots }, heldItem: bag[0], _toolLock: false, health: 20, food: 20, oxygenLevel: 20,
    findBlocks: () => [], findBlock: () => null, lookAt: async () => {}, setControlState() {}, clearControlStates() {},
    pathfinder: { movements: { canDig: true }, setGoal(g) { if (g === null) a.steps++; } },
    async equip(it) { a.equips.push(it.name); bot.heldItem = it; },
  };
  const entity = a.e = bot.entity;
  const state = a.state = { memory: {}, _portalAscentDir: 0 };
  function strike(b) {
    const p = b.position, held = bot.heldItem;
    a.trace.push("dig");
    a.digs.push([...xyz(p), held?.name]);
    const neighbors = faces.map(v => blockAt(p.offset(...v)));
    if (!bot._toolLock || wet(b) || neighbors.some(n => !n || wet(n)) || /gravel|sand/.test(b.name)
      || entity.isInWater || entity.waterDepth > 0 || [0, 1].some(h => wet(blockAt(entity.position.offset(0, h, 0)))))
      a.unsafe.push("unsafe cut " + p);
    if (held) held.durabilityUsed++;
    set(p.x, p.y - y, p.z, "air");
    return { ok: true };
  }
  a.direct = () => { bot.dig = async b => { strike(b); a.afterCut?.(b); }; };
  a.ctx = { state, mcData: registry, log: s => { if (s.includes("dry bypass armed")) a.trace.push("armed"); },
    async executeAction(_, act) {
      const p = new Vec3(act.x, act.y, act.z);
      if (act.type === "equip") { await bot.equip(bag.find(it => it.name === act.item)); return { ok: true }; }
      if (["dig", "mine"].includes(act.type)) return strike(blockAt(p));
      if (act.type === "place") a.places.push(xyz(p));
      if (act.type !== "goto") return { ok: false };
      a.trace.push("goto"); a.moves.push(xyz(p));
      const [floor, foot, head] = [-1, 0, 1].map(h => blockAt(p.offset(0, h, 0)));
      if (bot.pathfinder.movements.canDig || act.allowWet || floor?.boundingBox !== "block"
        || [floor, foot, head].some(b => !b || wet(b)) || [foot, head].some(b => b?.boundingBox === "block"))
        a.unsafe.push("unsafe goto " + p);
      if (a.refuse) return { ok: false };
      entity.position = p;
      a.arrived?.();
      return { ok: true };
    } };
  a.wear = () => bag.find(i => i.name === iron).durabilityUsed;
  a.ascend = async (n = 1) => {
    const budget = a.ctx.gotoBudget = { count: 0, max: 2 }, before = a.moves.length;
    const r = await ascendToSurface(bot, a.ctx, n, { gotoBudget: budget });
    assert.ok(budget.count <= 2 && a.moves.length - before <= budget.count, "shared goto budget");
    return r;
  };
  return a;
}

function corridor(y, bag) {
  const a = scene(y, bag);
  for (const x of [1, 2]) for (const dy of [-1, 0, 1, 2, 3]) a.set(x, dy, 0);
  a.set(0, 2, 0);
  return a;
}

describe("m2b25-qa", () => { before(() => process.on("warning", warn)); after(() => process.off("warning", warn));
test("[QA-1] dry roof detection before stair/pillar, wet origins, aquifers, descent and reverse", cases(async (check, settle) => {
  for (const [y, x, dy, z, name] of [
    [55, 0, 4, 0, "water"], [55, 0, 4, 0, "oak_slab"], [55, 0, 9, 0, "water"],
    [56, 1, 8, 0, "flowing_water"], [57, 1, 2, 1, "bubble_column"], [58, 2, 3, 0, "oak_slab"],
    [59, 1, 4, 0, "water"], [60, 0, 4, 0, "bubble_column"],
  ]) {
    const a = corridor(y, [item(stone), item(iron), item("cobblestone", 16)]);
    a.set(x, dy, z, name);
    a.set(x, dy + 1, z, "gravel");
    // Three other exits have a blind face, falling ceiling or missing support.
    for (const [u, v] of axes.slice(1)) for (const k of [1, 2]) a.set(u * k, -1, v * k);
    a.set(0, 1, 1, null); a.set(-1, 2, 0, "gravel"); a.set(0, -1, -1, null);
    const r = await settle(a.ascend());
    const label = [y, x, dy, z, name].join("/");
    check(label + " first operation", a.trace[0], "armed");
    check(label + " lateral", [r.escaped, r.rise, a.moves], [2, 0, [[1, y, 0], [2, y, 0]]]);
    check(label + " cuts", a.digs, [1, 2].flatMap(k => [[k, y, 0, stone], [k, y + 1, 0, stone]]));
    check(label + " safety", [a.unsafe, a.places, a.wear()], [[], [], 0]);
  }
  // Below the arming threshold, an open lake would permit a wet pillar.
  const cap = scene(54, [item(stone), item(iron), item("cobblestone", 12)]);
  cap.set(0, 3, 0, "water");
  cap.bot.world.setSkyLight(cap.cell(0, 4), 15);
  const read = (x, y, z) => { const block = cap.bot.blockAt(new Vec3(x, y, z)); return { name: block.name, block }; };
  assert.ok(pillarPlan(read, cap.e.position, 8, { allowWater: true }) >= 4);
  await settle(cap.ascend());
  check("no dry pillar through water", cap.places, []);
  assert.ok(/pillarPlan\(read, feet, ASCENT_PILLAR_MAX, \{ hasPick, allowWater: !dryStart \}/.test(portal));

  for (const legacy of [false, true]) for (const x of [0, 17]) {
    const a = corridor(55);
    a.set(0, 4, 0, "water");
    const memory = legacy ? a.state.memory : (a.state.memory.ironTunnel = {});
    memory._aquiferEscalate = { center: { x, y: 54, z: 0 }, radius: 16, escapeY: 56, until: Date.now() + 300000 };
    const r = await settle(a.ascend());
    const enters = ([bx, by, bz]) => Math.hypot(x - bx, bz) <= 16 && by < 56;
    check("m2b5 legacy=" + legacy + " center=" + x, [...a.moves, ...a.digs].filter(enters), []);
    if (!x) check("inside ban", r.blockedBy, "banned");
  }
  for (const legacy of [false, true]) {
    const a = scene(55);
    a.set(0, -2, 0); a.set(0, 4, 0, "water");
    const memory = legacy ? a.state.memory : (a.state.memory.ironTunnel = {});
    memory._aquiferEscalate = { center: { x: 0, y: 54, z: 0 }, radius: 16, escapeY: 55, until: Date.now() + 300000 };
    const r = await settle(a.ascend());
    check("ban just below escapeY", [r.blockedBy, a.digs, a.moves], ["banned", [], []]);
  }
  const shaft = scene(55);
  shaft.set(0, 4, 0, "water");
  for (let h = -2; h >= -5; h--) shaft.set(0, h, 0);
  for (const down of [2, 3, 3]) {
    await settle(shaft.ascend(8));
    check("step-down cap", [shaft.state._portalAscentDryBypass?.down, shaft.e.position.y, shaft.digs.length,
      shaft.moves.length, shaft.unsafe, shaft.wear()], [down, 55 - down, down, down, [], 0]);
  }
  const rev = corridor(55);
  for (const h of [0, 1]) rev.set(1, h, 0, "air");
  rev.set(0, 4, 0, "water");
  rev.state._portalAscentMemory = { lastEdge: { from: "1,55,0", to: "0,55,0", y: 55, sig: stone + "|" + iron + ":1|" + stone + ":1" } };
  await settle(rev.ascend());
  check("no immediate reverse", [rev.moves, rev.digs], [[], []]);

  for (const [y, name] of [[59, "water"], [61, "bubble_column"], [62, "glow_lichen"]]) {
    for (const active of [false, true]) {
      const a = corridor(y);
      a.set(0, 0, 0, name);
      a.e.isInWater = true;
      if (active) a.state._portalAscentDryBypass = { active, dir: 0 };
      await settle(a.ascend());
      check([y, name, active] + " wet start", [a.trace.includes("armed"), a.digs, a.wear()], [false, [], 0]);
    }
  }
  const trapped = scene(59);
  trapped.set(0, 0, 0, "water"); trapped.e.isInWater = true;
  await settle(trapped.ascend());
  check("no early underwater activation", [!!trapped.state._portalAscentDryBypass, trapped.digs], [false, []]);
  await settle(trapped.ascend(8));
  check("late fallback cannot start m2b22 from water", [!!trapped.state._portalAscentDryBypass, trapped.digs], [false, []]);
  const edge = corridor(59);
  edge.set(0, 0, -1, "water"); edge.e.position.z = .24; edge.e.waterDepth = .3;
  edge.state._portalAscentDryBypass = { active: true, dir: 0 };
  await settle(edge.ascend());
  check("partial immersion with only depth reported", [edge.digs, edge.moves], [[], []]);
}));

function lake() {
  const a = scene(61);
  a.set(0, 0, 0, "water"); a.set(0, 1, 0, "water");
  a.e.isInWater = true;
  return a;
}
const stalled = r => [r.moved, r.exhausted, r.maneuversExhausted, r.escalated, r.blockedBy];
const stop = [false, true, true, false, "water"];
test("[QA-2] #19Y m2b12 bans, local controls, landing, site isolation and real planner backoff", cases(async (check, settle, t) => {
  const first = lake(), start = Date.now();
  first.refuse = true;
  for (const x of [4, 5]) {
    first.set(x, 0, 0);
    first.e.position.y = x === 4 ? 61 : 62;
    const r = await settle(first.ascend());
    check("rejected shore " + x, stalled(r), stop);
    check("refusals", first.state._portalAscentMemory.blockedStreak, x - 3);
    check("60s target ban", first.state._portalWaterCeilingBans[x + ",0"], start + 60000);
  }
  check("m2b12 destinations", [first.moves, first.steps, first.state._portalWaterCeilingBans["0,0"]],
    [[[4, 62, 0], [5, 62, 0]], 0, start + 60000]);
  const fresh = lake();
  fresh.set(4, 0, 0);
  fresh.arrived = () => { fresh.e.isInWater = false; };
  const success = await settle(fresh.ascend());
  check("independent first success", [success.escaped, fresh.moves, fresh.state._portalAscentMemory.blockedStreak,
    fresh.state._portalWaterCeilingBans["4,0"], first.state._portalAscentMemory.blockedStreak], [4, [[4, 62, 0]], 0, undefined, 2]);
  assert.notEqual(fresh.state._portalWaterCeilingBans, first.state._portalWaterCeilingBans);
  for (const kind of ["edge", "glow_lichen"]) {
    const a = lake();
    a.set(4, 0, 0); a.set(3, 1, 0, "water");
    a.arrived = () => {
      if (kind === "edge") a.e.position.x = 4.24; // center on shore, trailing edge submerged
      else { a.e.isInWater = false; a.set(4, 1, 0, kind); }
    };
    const r = await settle(a.ascend());
    check("m2b12 actual landing " + kind, [a.moves, stalled(r), a.digs], [[[4, 62, 0]], stop, []]);
  }
  const retry = () => {
    const a = lake();
    a.e.position.y = 62;
    Object.assign(a.state, structuredClone(first.state));
    return a;
  };
  const drift = retry();
  drift.e.position.x += 8;
  drift.set(8, 1, 0, "water"); drift.set(11, 0, 0);
  drift.arrived = () => { drift.e.isInWater = false; };
  await settle(drift.ascend());
  check("first exit at a different site after 8m drift", drift.moves, [[11, 62, 0]]);

  const local = portal.slice(portal.indexOf("stepped = await controlStepToCell"), portal.indexOf("return finish(local"));
  assert.ok(Number(local.match(/timeoutMs:\s*(\d+)/)?.[1]) <= 1400);
  for (const mode of ["dry", "stuck", "water", "glow_lichen", "oak_slab", "edge", "abort", "deadline"]) {
    const a = retry(), { bot, e, state } = a;
    a.set(1, 0, 0); state._portalWaterCeilingBans["1,0"] = Date.now() + 60000;
    a.set(0, 0, 1, "oak_slab"); a.set(-1, 0, 0, "magma_block");
    a.set(0, 0, -1); a.set(6, 0, 0);
    const control = a.ctx.control = new MotionControl(), token = a.ctx.token = control.acquire("shore");
    const presses = [], keys = {};
    let aim;
    bot.lookAt = async p => { aim = p; };
    bot.setControlState = (key, on) => {
      keys[key] = on;
      if (key !== "forward" || !on) return;
      presses.push(Date.now());
      if (mode === "abort") return control.release(token);
      if (mode === "stuck" || mode === "deadline") return;
      e.position = aim.offset(0, -.5, mode === "edge" ? .26 : 0);
      e.isInWater = mode === "edge" || mode === "water";
      if (mode === "edge") e.waterDepth = .3; // body still overlaps the flooded column
      if (mode === "oak_slab") a.set(0, 0, -1, mode);
      if (["water", "glow_lichen"].includes(mode)) a.set(0, 1, -1, mode);
    };
    if (mode === "deadline") {
      const setGoal = bot.pathfinder.setGoal;
      bot.pathfinder.setGoal = g => { setGoal(g); t.mock.timers.tick(19980); };
    }
    const p = settle(a.ascend(mode === "dry" ? 1 : 3));
    if (mode === "abort") await assert.rejects(p, { code: "CONTROL_OWNERSHIP" });
    else {
      const r = await p;
      if (mode === "dry") check("confirmed shore", [r.escaped, xyz(e.position), state._portalAscentMemory.blockedStreak], [1, [0, 62, -1], 0]);
      else {
        check(mode + " must stop", stalled(r), stop);
        check(mode + " ban", state._portalWaterCeilingBans["0,-1"], state._portalWaterCeilingBans["0,0"]);
      }
    }
    check(mode + " single local step", [a.steps, aim && xyz(aim), a.moves, Object.values(keys).some(Boolean)], [1, [0, 62, -1], [], false]);
    check(mode + " no excavation", [a.digs, a.trace.includes("armed"), !!state._portalAscentDryBypass], [[], false, false]);
    if (mode === "stuck") check("timeout", presses.length > 1 && presses.at(-1) - presses[0] < 1400, true);
    else check(mode + " stop controls", presses.length, 1);
  }
  const dead = retry(), stage = createOverworldPortalStage(), planner = new UtilityGoalPlanner();
  const mem = dead.state._portalAscentMemory, plan = [mem.plan, mem.planIndex];
  check("no shore", stalled(await settle(dead.ascend())), stop);
  for (let i = 1; i <= 3; i++) {
    dead.e.position.y = 61 + i % 2;
    const r = await settle(stage.step(dead.bot, dead.ctx)), now = Date.now();
    check("stage refusal " + i, [r.status, r.reason, r.ascentExhausted, r.ascentEscalated],
      ["blocked", "surface-ascent-blocked", true, false]);
    planner._noteResult(stage, r, now, dead.ctx);
    const key = planner._routeKey(stage, r);
    check("route streak " + i, planner._routeFailures.get(key), i);
    check("cooldown " + i, planner._routeCooldowns.get(key), i >= 2 ? now + 5000 : undefined);
    check("unchanged plan " + i, [mem.plan, mem.planIndex, mem.noProgress, mem.blockedStreak], [...plan, i + 3, i + 3]);
    t.mock.timers.tick(100);
  }
  check("no way out", [dead.moves, dead.steps, dead.digs, dead.wear()], [[], 0, [], 0]);
  const expired = retry();
  expired.set(1, 0, 0);
  expired.state._portalWaterCeilingBans["1,0"] = Date.now() + 60000;
  t.mock.timers.tick(59999);
  check("still banned", stalled(await settle(expired.ascend())), stop);
  check("no early controls", expired.steps, 0);
  t.mock.timers.tick(1);
  expired.bot.setControlState = (key, on) => {
    if (key === "forward" && on) { expired.e.position.x = 1.5; expired.e.isInWater = false; }
  };
  const released = await settle(expired.ascend());
  check("expired ban", [expired.steps, released.escaped], [1, 1]);
}));

test("[QA-3] inert require and the actual governor branch through combat off and burrow", cases(async check => {
  const src = source("clear-run.js");
  assert.match(src, /if \(isMainModule\) \{\s*main\(\)\.catch/);
  assert.equal(src.replace(/^\s*\/\/.*$/gm, "").match(/\bmain\(\)/g).length, 2);
  const resources = () => [process.eventNames().map(k => [k, process.rawListeners(k)]),
    process.getActiveResourcesInfo().filter(s => /Timeout|Immediate/.test(s))];
  const before = resources();
  const { shouldBlockShelterInWater: block } = req("../src/clear-run.js");
  check("import listeners and timers", resources(), before);
  await drain();
  check("settled import", resources(), before);
  // Execute the unmodified risk/foe predicates and shelter arm with spies. Never start main.
  const slice = (from, to) => {
    const i = src.indexOf(from), j = src.indexOf(to, i);
    assert.ok(i >= 0 && j > i);
    return src.slice(i, j);
  };
  const branch = slice("if (!utilityNightPlannerWork && !leaveHole", "if (connectionDead) continue");
  assert.match(branch, /!shouldBlockShelterInWater\(bot\).*?\) \{[\s\S]+combat\.setMode\("off"\)[\s\S]+burrowForNight\(bot,/);
  const AsyncFunction = (async () => {}).constructor;
  const govern = new AsyncFunction("bot", "shouldBlockShelterInWater", "gov", "nightWork", "executeAction", [
    "const state = {}, night = true, tod = 14000, utilityNightPlannerWork = false, calls = [];",
    "const sheetFrame = () => false, starvedDay = () => false, log = () => {}, mcData = {};",
    "const combat = { setMode: mode => calls.push(mode) }, burrowForNight = () => calls.push('burrow');",
    "const runStep = (_, fn) => fn(), connLost = () => new Promise(() => {});",
    slice("const netherOrEnd = () =>", "// Half a heart in daylight"),
    "do {", branch, "} } while (false); return calls;",
  ].join("\n"));
  for (const [kind, dy, fraction] of [
    ["dry", 0, 0], ["low dry", 0, 0], ["roof dry", 2, 0], ["isInWater", 0, 0], ["waterDepth", 0, 0], ["low wet", 0, 0],
    ...["water", "flowing_water", "bubble_column", "glow_lichen"].flatMap(n => [[n, 0, 0], [n, 1, 0], [n, 2, .5]]),
  ]) {
    const a = scene(61), { bot, e } = a, dry = kind.endsWith("dry");
    e.position.y += fraction;
    if (kind.startsWith("low")) bot.oxygenLevel = 13;
    if (kind === "roof dry") a.set(0, 2, 0, "water"); // actual eyes at 62.62, water begins at 63
    if (kind === "isInWater") e.isInWater = true;
    else if (kind === "waterDepth") e.waterDepth = .05;
    else if (!dry) a.set(0, dy, 0, kind === "low wet" ? "water" : kind);
    bot.entities.foe = { name: "drowned", position: e.position.offset(17.9, 0, 0) };
    const label = kind + " dy=" + dy;
    check(label + " predicate", block(bot), !dry);
    for (const level of ["high", "hurt", "night"]) {
      bot.health = level === "hurt" ? 6 : 20;
      check(label + " " + level, await govern(bot, block, { risk: { level } }, level !== "night"), dry ? ["off", "burrow"] : []);
    }
  }
  const bite = scene(62, [item("bread")]);
  bite.bot.food = 5;
  check("pushed into water while eating", await govern(bite.bot, block, {}, false, async () => {
    bite.e.isInWater = true; bite.set(0, 0, 0, "water"); return { ok: true };
  }), []);
}, false));

test("[QA-4] no reserved pick on cheap blocks, recursive raycast blockers, tool swaps and ascent", cases(async (check, settle) => {
  const cheap = ["stone", "cobblestone", "andesite", "diorite", "granite", "deepslate", "iron_ore", "coal_ore", "gravel", "dirt"];
  const strict = { stoneOnly: true }, skip = { skipPickaxeRecraft: true };
  for (const broken of [false, true]) {
    const bag = [item(iron)];
    if (broken) bag.push({ ...item(stone), durabilityUsed: 131 });
    const a = scene(48, bag);
    a.direct();
    for (const name of cheap) {
      check(name + " iron excluded", pickaxeForBlock(bag, name), null);
      check(name + " all expensive tiers excluded", pickaxeForBlock([...bag, item("diamond_pickaxe"), item("netherite_pickaxe")], { name }), null);
      check(name + " working stone", pickaxeForBlock([...bag, item(stone)], name)?.name, stone);
      for (const opts of [{}, strict, skip, { ...skip, ...strict }]) {
        a.set(1, 1, 0, name);
        if (broken) bag[1].durabilityUsed = 131;
        a.bot.heldItem = bag[0];
        const before = a.digs.length;
        const r = await settle(guardedDig(a.bot, a.ctx, a.cell(1, 1), opts));
        check(name + " broken=" + broken + " " + JSON.stringify(opts),
          [r.ok, r.dug, a.digs.length - before, a.wear(), a.bot._toolLock], [false, 0, 0, 0, false]);
      }
    }
    for (const name of ["gold_ore", "diamond_ore"]) {
      a.set(1, 1, 0, name);
      check(name + " normal selection", pickaxeForBlock(bag, name), bag[0]);
      const n = a.digs.length;
      const r = await settle(guardedDig(a.bot, a.ctx, a.cell(1, 1), strict));
      check(name + " iron refusal", [r.reason, r.dug, a.digs.length - n, a.wear()], ["no-dig", 0, 0, 0]);
    }
    check("no iron equips", a.equips.includes(iron), false);
  }
  for (const target of ["stone", "iron_ore"]) for (const blocker of ["andesite", "gold_ore", "diamond_ore", "replace"]) {
    const a = scene(46), { bot } = a, label = target + " behind " + blocker;
    const lock = bot._toolLock = target === "iron_ore";
    a.direct();
    a.set(1, 1, 0, blocker === "replace" ? "stone" : blocker);
    a.set(2, 1, 0, target);
    const eye = a.e.position.offset(0, 1.62, 0);
    assert.deepEqual(xyz(bot.world.raycast(eye, new Vec3(1, 0, 0), 4).position), [1, 47, 0]);
    // Server refreshes the exposed target while the recursive cut is pending.
    if (blocker === "replace") a.afterCut = () => a.set(2, 1, 0, "gold_ore");
    const r = await settle(guardedDig(bot, a.ctx, a.cell(2, 1), strict));
    const hits = blocker === "andesite" ? [1, 2] : blocker === "replace" ? [1] : [];
    check(label + " ordered cuts", [r.ok, a.digs], [hits.length === 2, hits.map(x => [x, 47, 0, stone])]);
    check(label + " hand", [a.equips.includes(iron), a.wear(), bot._toolLock, a.unsafe], [false, 0, lock, []]);
  }
  // The raycast sees plain stone but the live blocker read already sees gold.
  const changed = scene(48);
  changed.direct(); changed.set(1, 1, 0); changed.set(2, 1, 0);
  const ray = changed.bot.world.raycast.bind(changed.bot.world);
  changed.bot.world.raycast = (...args) => {
    const hit = ray(...args);
    if (args[2] === 4.5 && hit?.position.x === 1) changed.set(1, 1, 0, "gold_ore");
    return hit;
  };
  const rejected = await settle(guardedDig(changed.bot, changed.ctx, changed.cell(2, 1), strict));
  check("live iron blocker", [rejected.reason, changed.digs, changed.equips, changed.wear()], ["no-dig", [], [], 0]);
  for (const target of ["stone", "iron_ore"]) {
    const a = scene(48);
    a.direct(); a.set(1, 1, 0); a.set(2, 1, 0, target);
    a.afterCut = () => { a.bag.shift(); a.bot.heldItem = null; };
    const r = await settle(guardedDig(a.bot, a.ctx, a.cell(2, 1), strict));
    check("last stone lost behind blocker " + target, [r.ok, a.digs, a.equips, a.wear(), a.bot._toolLock],
      [false, [[1, 49, 0, stone]], [], 0, false]);
  }
  for (const direct of [true, false]) {
    const a = scene(48, [item(iron), item(stone)]), exec = a.ctx.executeAction;
    if (direct) a.direct();
    a.set(1, 1, 0);
    a.ctx.executeAction = async (bot, act) => act.type === "equip" ? { ok: false } : exec(bot, act);
    const r = await settle(guardedDig(a.bot, a.ctx, a.cell(1, 1), strict));
    check("equip refused, direct=" + direct, [r.ok, a.digs, a.wear(), a.bot._toolLock], [false, [], 0, false]);
  }
  for (const lock of [true, false]) for (const event of ["hand", "throw"]) {
    const a = scene(48);
    a.direct(); a.set(1, 1, 0); a.bot._toolLock = lock;
    if (event === "hand") a.bot.lookAt = async () => { a.bot.heldItem = a.bag[1]; };
    else a.bot.dig = async () => { throw Error("cancelled"); };
    const r = await settle(guardedDig(a.bot, a.ctx, a.cell(1, 1), strict));
    check(event + " lock=" + lock, [a.wear(), a.bot._toolLock, r.ok], [0, lock, false]);
  }
  const calls = portal.match(/await digAscentCell\([^\n;]+/g);
  assert.equal(calls.length, 8);
  assert.ok(calls.every(line => /guard, within(?:, \{ stoneOnly: true \})?\)$/.test(line)));
  const wrapper = portal.slice(portal.indexOf("async function digAscentCell"), portal.indexOf("function chooseEscape"));
  assert.match(wrapper, /await guardedDig\(bot, ctx, cell, \{[^}]+stoneOnly: true/);
  for (const name of ["stone", "dirt", "gold_ore", "diamond_ore"]) for (const direct of [false, true]) {
    const a = corridor(53, [item(iron)]);
    a.set(0, 2, 0, name);
    a.bot._toolLock = direct;
    if (direct) a.direct();
    const r = await settle(a.ascend());
    check(name + " ascent direct=" + direct, [a.digs, a.equips, a.wear(), a.bot._toolLock, r.recovery?.reason],
      [[], [], 0, direct, name.endsWith("_ore") ? "no-dig" : "stone-pick-missing"]);
  }
}));

test("[QA-5] immutable 3424f3b..d295e2d limits, frozen files, coordinates and hygiene", async () => {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const base = "3424f3b", author = "d295e2d";
  const limits = { "agent/src/clear-run.js": 15, "agent/src/stages/nether/equipment.js": 15,
    "agent/src/stages/overworld/portal.js": 55 };
  const rows = git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map(row => row.split("\t"));
  assert.deepEqual(rows.map(r => r[2]).sort(), Object.keys(limits).sort());
  let total = 0;
  for (const [added, deleted, file] of rows) {
    const net = Number(added) - Number(deleted);
    assert.ok(net <= limits[file], file + " net " + net);
    total += net;
  }
  assert.ok(total <= 70);
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => "agent/src/" + n + ".js");
  for (const from of ["875ed33", base]) assert.equal(git("diff", from, author, "--", ...frozen), "");
  const economy = "agent/src/stages/nether/economy-turbo.js";
  assert.equal(git("diff", "--name-only", base, author, "--", "agent/test/", economy, "agent/src/combat-reflex.js",
    "agent/src/stages/overworld/lava-mold.js", "agent/src/planner/goal-planner.js", "agent/src/stages/overworld/shoreline.js",
    "agent/src/stepctl.js", "agent/src/fire-utils.js"), "");
  assert.ok(git("show", author + ":" + economy).split("\n").length - 1 <= 350);
  const added = git("diff", "-U0", base, author, "--", "agent/src/").split("\n").filter(l => /^\+(?!\+\+)/.test(l));
  assert.deepEqual(added.filter(l => /\b-?\d+,-?\d+,-?\d+\b|\b[xyz]\s*[:=]\s*-?\d/.test(l)), []);
  assert.deepEqual(added.filter(l => /(?:Vec3\(|["'\x60])\s*-?\d+(\.\d+)?(?:,\s*-?\d+(\.\d+)?){2}/.test(l)), []);
  assert.equal(git("diff", "--check", base, author), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 550 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
  assert.ok(!self.includes("HE" + "AD") && !/\bsetTimeout\s*\(/.test(self));
  await drain();
  assert.deepEqual(warnings, []);
}); });
