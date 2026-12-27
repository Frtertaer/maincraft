// #20H. Real 1.21.1 block states, Mineflayer digTime, virtual time and local controls.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import digging from "mineflayer/lib/plugins/digging.js";
import Block from "prismarine-block";
import Registry from "prismarine-registry";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import { STAGE_STATUS } from "../src/planner/stage.js";

// Expose the private functions on a test-only module instance. Keep their bodies intact.
const url = new URL("../src/planner/goal-planner.js?m2b34qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  return id === url.href ? { ...mod, source: mod.source +
    "\nexport { waterReachable, findDryEscapeCell, equipEmergencyDigTool };" } : mod;
} });
const P = await import(url).finally(() => hook.deregister());
const registry = Registry("1.21.1"), B = Block(registry), eq = assert.deepEqual;
const warnings = [], watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
const xyz = p => p && [p.x, p.y, p.z];

// Collect independent failures so an early counterexample cannot hide the other probes.
function suite(name, run) {
  test(name, async t => {
    const errors = [];
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    async function check(label, probe, y = 45) {
      const worlds = [];
      function make() { const a = scene(t, y); worlds.push(a); return a; }
      try { await probe(make(), make); }
      catch (e) { errors.push(label + " → " + e.message + " " + e.stack.split("\n").find(s => s.includes(import.meta.filename))); }
      finally {
        for (const a of worlds) {
          a.planner.fireTracker.detach();
          try { a.safe(); } catch (e) { errors.push(label + " safety → " + e.message); }
        }
      }
    }
    await run(check, t);
    await flush();
    eq(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

function scene(t, y) {
  const feet = new Vec3(80, y, 118), pos = feet.offset(0.5, 0.1, 0.5);
  const bot = new EventEmitter(), slots = Array(46).fill(null), cells = new Map(), keys = {};
  const digs = [], moves = [], jumps = [], equips = [], lava = [], gotoBudget = { count: 0, max: 2 };
  const a = { bot, feet, pos, digs, moves, jumps, equips, gotoBudget, fill: "granite", forwards: 0 };
  const key = p => (p.x * 512 + p.z) * 512 + p.y;
  function write(p, name, logged = false) {
    let b = null;
    if (name) {
      const d = registry.blocksByName[name];
      b = B.fromStateId(logged ? d.minStateId : d.defaultState, 0);
      b.position = p;
      if (logged) eq(b.getProperties().waterlogged, true);
    }
    cells.set(key(p), b);
    return b;
  }
  const put = a.put = (x, dy, z, ...args) => write(feet.offset(x, dy, z), ...args);
  const read = p => {
    const f = p.floored();
    return cells.has(key(f)) ? cells.get(key(f)) : write(f, a.fill);
  };
  a.column = (x, z, name, low = 0, high = 1) => {
    for (let dy = low; dy <= high; dy++) put(x, dy, z, name);
  };
  a.column(0, 0, "water");
  function tool(name, slot) {
    return slots[slot] = { name, slot, count: 1, type: registry.itemsByName[name].id, enchants: [], durabilityUsed: 7, used: 2 };
  }
  const iron = a.iron = tool("iron_pickaxe", 9), stone = a.stone = tool("stone_pickaxe", 10);
  const initial = [iron.used, iron.durabilityUsed];
  const contact = p => {
    for (const dy of [0, 1, 1.62]) if (read(p.offset(0, dy, 0))?.name === "lava") lava.push(xyz(p));
  };
  Object.assign(bot, {
    registry, entities: {}, health: 20, food: 20, oxygenLevel: 5, _toolLock: false, blockAt: read,
    entity: { position: pos, yaw: 0, height: 1.8, eyeHeight: 1.62, effects: {}, isInWater: true, onGround: false },
    game: { dimension: "minecraft:overworld", gameMode: "survival" }, time: { timeOfDay: 6000 },
    heldItem: stone, inventory: { slots, items: () => slots.filter(Boolean) }, getEquipmentDestSlot: () => 5,
    equip: async it => { equips.push(it.name); bot.heldItem = it; },
    look: async yaw => { bot.entity.yaw = yaw; }, lookAt: async () => {},
    pathfinder: { setGoal() {}, async goto(p) {
      gotoBudget.count++; moves.push(p);
      if (Number.isFinite(p?.x)) contact(new Vec3(p.x, p.y, p.z));
    } },
    setControlState(k, v) {
      keys[k] = v;
      if (k === "jump") jumps.push(v);
      if (k === "forward" && v) a.forwards++;
    },
    clearControlStates() { for (const k in keys) keys[k] = false; },
  });
  digging(bot);
  bot.dig = async b => {
    const tool = bot.heldItem;
    digs.push({ name: b.name, lock: bot._toolLock, tool: tool?.name });
    if (tool) { tool.used++; tool.durabilityUsed++; }
    if (a.onDig) return a.onDig(b);
    write(b.position, "air");
  };
  const planner = a.planner = new P.UtilityGoalPlanner();
  planner.attach({ bot, state: { phase: "diamond", memory: {} }, mcData: registry });
  a.plan = () => planner._waterDryCellPlan(bot, feet);
  a.niche = () => planner._waterNichePlan(bot, feet, Date.now(), Date.now());
  a.token = () => planner.control.acquire("m2b34qa");
  // Integrate small yaw-directed steps. Never move directly to a selected destination.
  function physics() {
    const clear = p => [0, 1, 1.79].every(h => read(p.offset(0, h, 0))?.boundingBox === "empty");
    const dy = keys.jump ? 0.06 : -0.06;
    if (clear(pos.offset(0, dy, 0))) pos.y += dy;
    else if (dy < 0) pos.y = Math.floor(pos.y);
    if (keys.forward) {
      const q = pos.offset(-Math.sin(bot.entity.yaw) * 0.05, 0, -Math.cos(bot.entity.yaw) * 0.05);
      if (clear(q)) pos.update(q);
    }
    contact(pos);
  }
  a.finish = async promise => {
    let done = false;
    promise.then(() => { done = true; }, () => { done = true; });
    for (let n = 0; !done && n < 500; n++) {
      await flush();
      if (!done) { if (a.mobile) physics(); t.mock.timers.tick(20); }
    }
    assert.ok(done, "virtual step exceeded 10s");
    return promise;
  };
  a.step = () => a.finish(planner._emergencyStep(bot, "low-air"));
  a.safe = () => {
    contact(pos);
    eq([iron.used - initial[0], iron.durabilityUsed - initial[1], equips.includes(iron.name), lava], [0, 0, false, []]);
    eq(gotoBudget.count, moves.length);
    assert.ok(gotoBudget.count <= gotoBudget.max && moves.length <= 2, "gotoBudget exceeded including prior/nested calls");
  };
  return a;
}

// Count discovered cells (including the origin), separately from uninstrumented timing.
function visits(search, target) {
  const add = Set.prototype.add;
  let seen;
  try {
    Set.prototype.add = function (k) {
      if (typeof k === "string" && /^-?\d+,-?\d+,-?\d+$/.test(k)) seen ??= this;
      return add.call(this, k);
    };
    const found = search();
    return { found, nodes: seen.size, queued: seen.has(xyz(target).join(",")) };
  } finally { Set.prototype.add = add; }
}

describe("m2b34-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
suite("[QA-1] #20H wall, two-cell passage, isolated updates and open-volume BFS", async (check, t) => {
  await check("sealed wall and remembered stair", async a => {
    a.column(2, 0, "air");
    a.planner._lastDrySafe = a.feet.offset(2, 0, 0);
    a.planner._lowAirSubmergedStreak = 2;
    eq(a.plan(), null);
    eq(P.findDryEscapeCell(a.bot, a.planner._lastDrySafe), null);
    const attempts = [];
    for (const name of ["_steerWaterLateral", "_steerEmergencyEscape"]) {
      const steer = a.planner[name].bind(a.planner);
      a.planner[name] = (...args) => { attempts.push(name); return steer(...args); };
    }
    await a.step();
    eq([attempts, a.forwards, a.moves, a.digs], [[], 0, [], []]);
  });
  await check("same coordinates, independent bots and reversible seal", (a, make) => {
    const b = make();
    for (const w of [a, b]) w.column(2, 0, "air");
    for (const open of [true, false, true]) {
      for (const w of [a, b]) {
        w.put(1, -1, 0, "water"); // keep the doorway itself off the dry stand list
        w.column(1, 0, (w === a) === open ? "air" : "stone");
      }
      t.mock.timers.tick(50);
      for (const w of [a, b]) eq(xyz(w.plan()), (w === a) === open ? xyz(w.feet.offset(2, 0, 0)) : null);
    }
  });
  for (const dy of [0, 1]) await check("obstructed body layer " + dy, a => {
    a.column(2, 0, "air");
    a.column(1, 0, "water");
    for (const name of ["granite", "lava", "fire", "magma_block", "oak_stairs", null]) {
      a.put(1, dy, 0, name, name === "oak_stairs");
      eq(a.plan(), null, String(name));
    }
    a.column(0, 1, "water"); a.column(1, 1, "water"); a.column(2, 1, "water");
    eq(xyz(a.plan()), xyz(a.feet.offset(2, 0, 0)), "six-connected detour");
  });
  for (const [x, dy] of [[4, 0], [5, 0], [6, -1]]) await check("open " + [x, dy], a => {
    a.fill = "water";
    a.column(x, 0, "air", dy, dy + 1);
    a.column(x, 0, "granite", dy + 2, dy + 4);
    a.put(x, dy - 1, 0, "granite");
    const target = a.feet.offset(x, dy, 0);
    // Independent witness path along the x axis, descending before the last step.
    for (let i = 0; i < x; i++) for (let j = i === x - 1 ? dy : 0; j <= 1; j++)
      eq(a.bot.blockAt(a.feet.offset(i, j, 0)).name, "water");
    const search = () => P.waterReachable(a.bot, a.feet, target);
    const { found, nodes, queued } = visits(search, target), plan = xyz(a.plan());
    const samples = Array.from({ length: 31 }, () => {
      const start = process.hrtime.bigint();
      search();
      return Number(process.hrtime.bigint() - start) / 1e6;
    });
    const ms = samples.sort((l, r) => l - r)[15];
    t.diagnostic(`dx=${x} dy=${dy} seen=${nodes} queued=${queued} found=${found} plan=${plan} median=${ms.toFixed(3)}ms`);
    eq({ found, plan, bounded: nodes <= 96, fast: ms < 1 }, { found: true, plan: xyz(target), bounded: true, fast: true });
  });
});

suite("[QA-2] shared lateral deadline, air reserve and nested movement budget", async (check, t) => {
  // A second distinct dry end is still eligible after the first one gets banned.
  for (const [label, spent, cap, distance, critical] of [
    ["partial", 2800, 4000, 4], ["full", 3500, 4000, 4], ["short step", 900, 1200, 4],
    ["last breath", 800, 4000, 4, true], ["near fallback", 3500, 4000, 2],
  ]) await check(label, async a => {
    const { planner: p, bot } = a;
    for (const sign of [-1, 1]) {
      for (let i = 1; i < distance; i++) a.column(sign * i, 0, "water");
      a.column(sign * distance, 0, "air");
    }
    p.lowAirBudgetMs = cap;
    p._lowAirSubmergedStreak = 2;
    if (critical) { bot.oxygenLevel = 1; bot.health = 2; }
    await bot.pathfinder.goto(a.feet);
    const t0 = Date.now(), calls = [], stops = [];
    for (const method of ["_steerWaterLateral", "_steerEmergencyEscape"]) {
      const steer = p[method].bind(p);
      p[method] = async (b, token, target, ms) => {
        calls.push([method, target.x, Date.now() - t0, ms]);
        if (calls.length === 1 && spent < 3500) {
          // Model an early wet return. Subsequent steering uses the real implementation.
          t.mock.timers.tick(Math.min(spent, ms));
          stops.push(Date.now() - t0);
          return { dry: false, close: false, moved: 0 };
        }
        try { return await steer(b, token, target, ms); }
        finally { stops.push(Date.now() - t0); }
      };
    }
    await a.step();
    t.diagnostic(label + " " + JSON.stringify({ calls, stops }));
    eq(a.gotoBudget.count, 1);
    eq(calls[0].slice(0, 3), ["_steerWaterLateral", a.feet.x - distance, 0]);
    const limit = Math.min(3500, cap);
    assert.ok(calls[0][3] > 0 && calls[0][3] <= limit);
    if (critical) {
      // Even allowing the planner's full HP credit, 1 air + 2 HP buys only 1750ms.
      const reserve = bot.oxygenLevel * 750 + bot.health * 500;
      assert.ok(calls.every(([, , at, ms]) => at + ms <= reserve) && Math.max(...stops) <= reserve,
        "lateral deadline exceeds oxygen + HP reserve " + reserve);
    } else {
      eq(calls.length, spent >= limit ? 1 : 2);
      if (spent < limit) {
        eq(calls[1].slice(0, 3), ["_steerWaterLateral", a.feet.x + distance, spent]);
        assert.ok(calls[1][3] > 0 && calls[1][3] <= limit - spent);
      }
      assert.ok(Math.max(...stops) <= limit);
    }
  });
});

function oneCut(a, name = "dirt") {
  a.put(1, 0, 0, "air");
  return a.put(1, 1, 0, name);
}
function wetSides(a) {
  for (const [x, z] of [[-1, 0], [0, -1], [0, 1]]) a.column(x, z, "water");
}
function softTime(a) {
  const real = a.bot.digTime;
  a.bot.digTime = b => b.name === "dirt" ? 1200 : b.name === "clay" ? 1600 : real(b);
}

suite("[QA-3] actual digTime, cheap dry niche, five neighbours, iron and interrupted locks", async (check, t) => {
  for (const ms of [14100, 2800, 600]) await check("floating granite " + ms, async a => {
    if (ms === 2800) a.bot.digTime = () => ms;
    if (ms === 600) a.bot.digTime = b => b.digTime(a.stone.type, false, false, false);
    eq(a.bot.digTime(a.bot.blockAt(a.feet.offset(1, 1, 0))), ms);
    a.planner._lowAirSubmergedStreak = 2;
    eq(a.niche(), null);
    await a.step();
    eq(a.digs, []);
  });
  await check("soft 1200 beats earlier 1600 and granite", a => {
    softTime(a);
    oneCut(a, "clay");
    a.put(-1, 0, 0, "air"); a.put(-1, 1, 0, "dirt");
    eq(xyz(a.niche()?.foot), xyz(a.feet.offset(-1, 0, 0)));
    eq(a.planner._waterDigCost(a.bot, [a.feet.offset(-1, 1, 0)], Date.now()), 1200);
    a.bot.oxygenLevel = 0; a.bot.health = 2;
    eq(a.niche(), null, "1000ms survival credit cannot pay for 1200ms");
  });
  for (const ms of [1500, 2000]) await check("already wet, grounded " + ms, a => {
    a.bot.entity.onGround = true; a.pos.y = a.feet.y;
    const block = oneCut(a, "sandstone");
    if (ms === 2000) a.bot.digTime = () => ms;
    eq(a.bot.digTime(block), ms);
    const cost = a.planner._waterDigCost(a.bot, [block.position], Date.now());
    eq([cost, xyz(a.niche()?.foot)], [ms, xyz(a.feet.offset(1, 0, 0))]);
  });
  await check("execute the soft niche", async a => {
    wetSides(a); oneCut(a); softTime(a); a.mobile = true;
    const result = await a.step();
    eq(a.digs, [{ name: "dirt", lock: true, tool: "stone_pickaxe" }]);
    eq([result.status, a.bot._toolLock, a.planner._headSubmerged()], ["acted", false, false]);
  });
  await check("time with the tool actually selected for dirt", async a => {
    const { bot } = a;
    bot.entity.onGround = true; a.pos.y = a.feet.y;
    const block = oneCut(a);
    const shovel = { ...a.stone, name: "stone_shovel", type: registry.itemsByName.stone_shovel.id };
    bot.inventory.slots[a.stone.slot] = shovel;
    bot.heldItem = a.iron;
    const before = bot.digTime(block), plan = a.niche();
    await P.equipEmergencyDigTool(bot, block);
    const after = bot.digTime(block);
    t.diagnostic(`dirt before=${before}ms after=${after}ms tool=${bot.heldItem.name}`);
    eq([before, after, bot.heldItem.name], [3750, 950, "stone_shovel"]);
    eq(xyz(plan?.foot), xyz(a.feet.offset(1, 0, 0)));
  });
  await check("gravity protection outranks speed", a => {
    oneCut(a, "gravel");
    const real = a.bot.digTime;
    a.bot.digTime = b => b.name === "gravel" ? 100 : real(b);
    eq(a.niche(), null);
  });
  for (const name of ["water", "lava", null, "oak_stairs", "glow_lichen"]) await check("neighbour " + name, a => {
    softTime(a); oneCut(a);
    const unsafe = [];
    for (const dy of [0, 1]) {
      for (const [dx, h, dz] of [[1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]]) {
        const loc = [1 + dx, dy + h, dz], prev = a.bot.blockAt(a.feet.offset(...loc)).name;
        eq(xyz(a.niche()?.foot), xyz(a.feet.offset(1, 0, 0)));
        a.put(...loc, name, name === "oak_stairs" || name === "glow_lichen");
        if (a.niche()) unsafe.push(loc);
        a.put(...loc, prev);
      }
    }
    assert.equal(unsafe.length, 0, "accepted unsafe offsets " + JSON.stringify(unsafe));
  });
  await check("logged wall reaches the drill", async a => {
    wetSides(a); softTime(a); oneCut(a);
    a.put(2, 1, 0, "glow_lichen", true);
    await a.finish(a.planner._waterEscape(a.bot, a.token(), Date.now(), Date.now() + 3500));
    eq(a.digs, []);
  });
  for (const broken of [false, true]) await check("iron held, broken=" + broken, async a => {
    wetSides(a); softTime(a);
    const b = oneCut(a);
    a.bot.heldItem = a.iron;
    if (broken) a.bot.equip = async () => { throw Error("stone pick just broke"); };
    else a.bot.inventory.slots[a.stone.slot] = null;
    await assert.rejects(P.equipEmergencyDigTool(a.bot, b), /iron_pickaxe/);
    await a.step();
    eq([a.digs, a.bot._toolLock], [[], false]);
  });
  await check("stone breaks between two niche cuts", async a => {
    wetSides(a); a.column(1, 0, "dirt");
    a.bot.digTime = b => b.name === "dirt" ? 800 : 14100;
    a.onDig = () => {
      a.put(1, 1, 0, "air");
      a.bot.inventory.slots[a.stone.slot] = null;
      a.bot.heldItem = a.iron;
    };
    await a.finish(a.planner._waterEscape(a.bot, a.token(), Date.now(), Date.now() + 3500));
    eq(a.digs, [{ name: "dirt", lock: true, tool: "stone_pickaxe" }]);
    eq(a.bot._toolLock, false);
  });
  for (const method of ["_digEmergencyCeiling", "_digEmergencyAirPocket", "_waterEscape", "_forcedWaterEvac"]) {
    for (const timeout of [false, true]) await check(method + (timeout ? " timeout" : " throw"), async a => {
      wetSides(a); softTime(a);
      if (method === "_digEmergencyCeiling") {
        a.put(0, 2, 0, "dirt"); a.put(0, 3, 0, "air");
      } else oneCut(a);
      a.bot._toolLock = timeout;
      a.onDig = () => { if (timeout) return new Promise(() => {}); throw Error("dig interrupted"); };
      const args = [a.bot, a.token(), Date.now()];
      if (method === "_forcedWaterEvac" || method === "_waterEscape") args.push(Date.now() + 3500);
      await a.finish(a.planner[method](...args));
      eq(a.digs.map(d => [d.name, d.lock]), [["dirt", true]]);
      eq(a.bot._toolLock, timeout);
      eq(a.forwards, 0, "no steering into a still solid niche after interrupted dig");
    });
  }
  await check("forced sky cap must also gate the dig", async a => {
    a.put(0, 3, 0, "air").skyLight = 15;
    eq(a.bot.digTime(a.bot.blockAt(a.feet.offset(0, 2, 0))), 14100);
    await a.finish(a.planner._forcedWaterEvac(a.bot, a.token(), Date.now(), Date.now() + 3500));
    eq(a.digs, []);
  }, 55);
});

suite("[QA-4] retreat below Y47, blocked propagation and eye-relative combat roof", async (check, t) => {
  for (const dy of [-1, -2, 0]) await check("dry return dy=" + dy, async a => {
    a.mobile = true;
    a.column(-1, 0, "water", dy, 1);
    a.column(-2, 0, "air", dy, dy + 1);
    a.put(0, 0, -1, "lava");
    const goal = a.feet.offset(-2, dy, 0);
    eq(a.bot.blockAt(a.feet.offset(0, 2, 0)).name, "granite");
    eq(xyz(a.plan()), xyz(goal));
    eq(xyz(P.findDryEscapeCell(a.bot, goal)), xyz(goal));
    const result = await a.step();
    eq([result.status, a.planner._headSubmerged(), xyz(a.pos.floored())], ["acted", false, xyz(goal)]);
    assert.ok(a.forwards && a.jumps.length && a.jumps.every(j => j === false));
    eq([a.digs, a.moves], [[], []]);
    assert.ok(a.planner.state.memory.ironTunnel.hazardCells[xyz(a.feet).join(",")]);
  });
  for (const dy of [-1, 0, 1]) await check("retreat jump dy=" + dy, async a => {
    a.column(1, 0, "water", -1, 2);
    a.column(2, 0, "air", dy, dy + 1);
    const target = P.findDryEscapeCell(a.bot);
    eq(xyz(target), xyz(a.feet.offset(2, dy, 0)));
    await a.finish(a.planner._steerEmergencyEscape(a.bot, a.token(), target, 120));
    eq(a.jumps, [dy > 0, false]);
  });
  for (const direct of [true, false]) await check(direct ? "raw emergency" : "public step", async a => {
    const result = direct ? await a.step() : await a.finish(a.planner.step({ phase: "diamond" }));
    t.diagnostic((direct ? "raw " : "public ") + JSON.stringify(result));
    eq([a.digs, a.moves, a.forwards], [[], [], 0]);
    eq([result.status, result.reason, result.ok], [STAGE_STATUS.BLOCKED, "low-air-escape", false]);
  });
  for (const y of [45.2, 45.8]) {
    for (const roof of ["granite", "cobblestone_slab", "oak_stairs", "water", "air", null]) {
      await check("feet=" + y + " roof=" + roof, a => {
        a.pos.y = y;
        const h = Math.floor(y + a.bot.entity.eyeHeight) - a.feet.y;
        a.column(0, 0, "water", 0, h);
        a.put(0, h + 1, 0, roof, /slab|stairs/.test(roof));
        const combat = new CombatReflex({ bot: a.bot });
        eq(combat._isSubmerged(), true);
        combat._swimUpOut();
        if (roof === null) {
          // Unknown terrain is neither confirmed air nor a confirmed collision.
          t.diagnostic("unloaded roof y=" + y + " jump=" + a.jumps.at(-1));
          eq(typeof a.jumps.at(-1), "boolean");
          a.put(0, h + 1, 0, "granite");
          combat._swimUpOut();
          eq(a.jumps.at(-1), false, "newly loaded solid roof");
        } else eq(a.jumps, [roof === "air" || roof === "water"]);
      });
    }
  }
});

suite("[QA-5] immutable bb1eb97..b640018, deletions, frozen files, coordinates and hygiene", async check => {
  await check("immutable deltas", () => {
    const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
    const base = "bb1eb97", author = "b640018", src = "agent/src/";
    const diff = (opts, ...paths) => git("diff", ...opts, base, author, "--", ...paths);
    const planner = src + "planner/goal-planner.js", combat = src + "combat-reflex.js";
    const expected = "2\t1\t" + combat + "\n87\t45\t" + planner + "\n";
    const stats = diff(["--numstat"], src);
    eq(stats, expected);
    eq(diff(["--numstat"]), expected);
    const net = stats.trim().split("\n").map(row => {
      const [plus, minus] = row.split("\t");
      return Number(plus) - Number(minus);
    });
    eq(net, [1, 42]);
    eq(net[0] + net[1], 43);
    assert.ok(net[0] <= 15 && net[1] <= 45 && net[0] + net[1] <= 55);
    const turbo = src + "stages/nether/economy-turbo.js";
    eq(diff([], "agent/test/", turbo, src + "clear-run.js", src + "stages/nether/equipment.js",
      ...["portal", "lava-mold", "shoreline"].map(n => src + "stages/overworld/" + n + ".js")), "");
    for (const rev of [base, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
    for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "");
    eq(diff(["--check"]), "");
    for (const [file, count] of [[combat, 1], [planner, 45]]) {
      const old = git("show", base + ":" + file).split("\n");
      let line, removed = 0;
      for (const row of diff(["-U0"], file).split("\n")) {
        if (row.startsWith("@@")) line = Number(row.match(/^@@ -(\d+)/)[1]);
        if (/^-(?!--)/.test(row)) { eq(row.slice(1), old[line++ - 1]); removed++; }
      }
      eq(removed, count);
    }
    const added = diff(["-U0"], src).split("\n").filter(l => /^\+(?!\+\+)/.test(l));
    eq(added.length, 89);
    eq(added.filter(l => /\b[xyz]\s*[:=]\s*[-+]?(?:\d|\.\d)|\b-?\d+,-?\d+,-?\d+\b/.test(l)), []);
    // Classify every spaced numeric triple too. Relative unit directions and a scalar
    // loop over vertical offsets must contain no world positions.
    for (const l of added.filter(s => /(?:[-+]?\d+(?:\.\d+)?\s*,\s*){2}[-+]?\d/.test(s))) {
      if (/^\+\s*for \(const dy of \[[-\d, ]+\]\) \{$/.test(l)) {
        eq(JSON.parse(l.match(/\[.*\]/)[0]), [0, 1, -1, -2]);
      } else {
        assert.match(l, /^\+\s*const dirs = \[.*\];$/);
        const dirs = JSON.parse(l.match(/\[.*\]/)[0]);
        eq(dirs, [0, 1, 2].flatMap(axis => [1, -1].map(s => [0, 1, 2].map(i => i === axis ? s : 0))));
      }
    }
  });
  await check("EOF, timers and one pre-spent goto", async a => {
    const self = readFileSync(import.meta.filename, "utf8");
    assert.ok(self.split("\n").length - 1 <= 550 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    await a.bot.pathfinder.goto(a.feet);
    await a.step();
    eq([a.gotoBudget.count, a.digs, a.forwards], [1, [], 0]);
  });
}); });
