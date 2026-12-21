// m2b36-qa adversarial suite for pinned author range b722239..bf1f90d (TEMP_SAME_FAMILY_QA)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import Block from "prismarine-block";
import { Vec3 } from "vec3";

const portalUrl = new URL("../src/stages/overworld/portal.js?m2b36-qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== portalUrl.href) return mod;
  return { ...mod, source: mod.source + `
    export { pitEscapeStep, pitTrapped, findDryPitRim, PIT_BLOCKS, seekLavaStep, portalCourse, spendGotoBudget };
  ` };
} });
const P = await import(portalUrl).finally(() => hook.deregister());

const registry = Registry("1.21.1"), B = Block(registry);
const v = (x, y, z) => new Vec3(x, y, z);
const eq = assert.deepEqual;
const FX = 41, FY = 71, FZ = -17;
const GX = 12, GY = 66, GZ = 7;
const blockCache = new Map();
function mk(name, wet = false) {
  const k = `${name}:${wet ? 1 : 0}`;
  if (!blockCache.has(k)) {
    const def = registry.blocksByName[name];
    const b = B.fromStateId(wet ? def.minStateId : def.defaultState, 0);
    b.skyLight = /^(air|cave_air|void_air)$/.test(name) ? 15 : 0;
    blockCache.set(k, b);
  }
  return blockCache.get(k);
}
const air = mk("air"), stone = mk("stone");

function wellLayout(wells, wy) {
  return (x, y, z) => {
    if (y >= wy + 3) return air;
    if (y <= wy - 2) return stone;
    for (const [wx, wz] of wells) {
      const dx = x - wx, dz = z - wz;
      if (dx === 0 && dz === 0) return y <= wy - 1 ? stone : air;
      if (dx === 1 && dz === 0) return y <= wy + 1 ? air : stone;
    }
    return stone;
  };
}

function tallPitLayout(wx, wy, wz) {
  return (x, y, z) => {
    if (y >= wy + 6) return air;
    const dx = x - wx, dz = z - wz;
    if (dx === 0 && dz === 0) return y <= wy - 1 ? stone : air;
    if (Math.max(Math.abs(dx), Math.abs(dz)) === 1 && y <= wy + 5) return stone;
    return y <= wy + 2 ? stone : air;
  };
}

function scene(opts = {}) {
  const start = opts.start ?? v(0.5, FY, 0.5);
  const bot = new EventEmitter(), state = opts.state ?? { memory: {} }, memory = opts.memory ?? {};
  const budget = opts.budget ?? { count: 0, used: 0, max: 2 };
  const iron = opts.iron ?? { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 };
  const used0 = Number(iron.used) || 0, dmg0 = Number(iron.durabilityUsed) || 0;
  const items = typeof opts.items === "function" ? opts.items(iron) : opts.items ?? [iron, { name: "cobblestone", count: 8 }];
  for (let i = 0; i < items.length; i += 1) if (items[i] && items[i].slot == null) items[i].slot = 9 + i;
  const cells = new Map(), key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const base = opts.base ?? ((x, y, z) => y <= Math.floor(start.y) - 1 ? stone : air);
  const read = p => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), k = key(x, y, z);
    return cells.has(k) ? cells.get(k) : base(x, y, z);
  };
  const moves = [], places = [], digs = [], unexpected = [], entries = [], controls = [], equipCalls = [], stops = [];
  let jump = false;
  const held = opts.heldItem !== undefined ? opts.heldItem : (items.includes(iron) ? iron : null);
  const world = new EventEmitter();
  world.getColumn = () => null;
  Object.assign(bot, {
    registry, world, entities: {}, players: {}, health: 20, food: 20, heldItem: held, _toolLock: !!opts.toolLock,
    entity: { position: start.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    inventory: { slots: [], items: () => items.filter(it => it && (it.count == null || it.count > 0)) },
    time: { timeOfDay: 6000 }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    blockAt: read, findBlocks: () => [],
    dig: async b => { digs.push([b?.position?.x, b?.position?.y, b?.position?.z]); },
    clearControlStates() { controls.push(["clear"]); },
    setControlState(name, val) { controls.push([name, val]); if (name === "jump") jump = val === true; },
    async equip(it) { equipCalls.push(it?.name || it); if (it) bot.heldItem = it; },
    pathfinder: { movements: { canDig: true }, setGoal(goal) { stops.push([goal, bot.listenerCount("path_update")]); } },
  });
  const a = { bot, state, memory, budget, iron, items, moves, places, digs, unexpected, entries, controls, equipCalls,
    stops, read, key, start, used0, dmg0, toolLock0: bot._toolLock, cells, jumpState: () => jump };
  a.set = (x, y, z, b) => { cells.set(key(x, y, z), typeof b === "string" ? mk(b) : b); };
  const ctx = a.ctx = { bot, state, memory, mcData: registry, gotoBudget: budget, log() {} };
  a.course = P.portalCourse(state, start);
  const isWet = b => {
    if (!b) return true;
    return /^(water|flowing_water|lava|flowing_lava|bubble_column)$/.test(String(b.name).replace(/^minecraft:/, "")) ||
      b.waterlogged === true || b.isWaterlogged === true || b.getProperties?.()?.waterlogged === true;
  };
  const enterCell = p => { for (const dy of [-1, 0, 1]) if (isWet(read(v(p.x, p.y + dy, p.z)))) entries.push(key(p)); };
  function defaultGoto(cmd) {
    const from = bot.entity.position.floored(), to = v(Math.floor(cmd.x), Math.floor(cmd.y), Math.floor(cmd.z));
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, path = [];
    if (dx || dy || dz) {
      if (Math.abs(dx) > 1 || Math.abs(dz) > 1 || Math.abs(dy) > 1) return { ok: false, message: "unexpected leap mock" };
      path.push(to);
      bot.emit("path_update", { status: "success", path });
      if (!path.length) return { ok: false, message: "unsafe path" };
      for (const node of path) enterCell(node);
      const last = path[path.length - 1];
      if ([-1, 0, 1].some(off => isWet(read(v(last.x, last.y + off, last.z))))) return { ok: false, message: "wet landing" };
      bot.entity.position = v(last.x, last.y, last.z);
    }
    return { ok: true, message: "arrived" };
  }
  function doPlace(cmd) {
    const heldName = String(bot.heldItem?.name || "").replace(/^minecraft:/, "");
    const want = String(cmd.item || "").replace(/^minecraft:/, "");
    const target = read(v(cmd.x, cmd.y, cmd.z)), ref = read(v(cmd.x, cmd.y - 1, cmd.z));
    if (heldName !== want) return { ok: false, message: "held mismatch " + heldName };
    if (!ref || ref.boundingBox !== "block" || isWet(ref) || !target || !/^(air|cave_air|void_air)$/.test(target.name)) {
      return { ok: false, message: "bad placement" };
    }
    a.set(cmd.x, cmd.y, cmd.z, want);
    if (bot.heldItem && bot.heldItem.count != null) bot.heldItem.count -= 1;
    bot.entity.position = v(bot.entity.position.x, bot.entity.position.y + 1, bot.entity.position.z);
    return { ok: true, message: "placed" };
  }
  a.defaultGoto = defaultGoto;
  ctx.executeAction = (_, cmd) => {
    if (cmd.type === "goto") {
      moves.push({ ...cmd, canDig: bot.pathfinder.movements.canDig, listeners: bot.listenerCount("path_update"), from: bot.entity.position.clone() });
      return Promise.resolve(a.gotoHook ? a.gotoHook(cmd) : defaultGoto(cmd));
    }
    if (cmd.type === "place") {
      places.push({ x: cmd.x, y: cmd.y, z: cmd.z, item: cmd.item, lock: bot._toolLock, held: bot.heldItem?.name });
      if (a.throwPlace) throw new Error("place boom");
      if (a.rejectPlace) return Promise.reject(new Error("place boom"));
      if (a.failPlace) return Promise.resolve({ ok: true, message: "no rise" });
      return Promise.resolve(doPlace(cmd));
    }
    unexpected.push(cmd.type);
    return Promise.resolve({ ok: false, message: "unexpected " + cmd.type });
  };
  a.verify = () => {
    eq([bot.listenerCount("path_update"), bot.pathfinder.movements.canDig], [0, true]);
    eq([Number(iron.used) || 0, Number(iron.durabilityUsed) || 0], [used0, dmg0]);
    eq([bot._toolLock, entries, unexpected, digs, jumpsClean(a.controls)], [a.toolLock0, [], [], [], []]);
    assert.ok(Number(budget.count ?? budget.used ?? 0) <= Number(budget.max ?? 2));
    assert.ok(Number(budget.used ?? budget.count ?? 0) <= Number(budget.max ?? 2));
    assert.ok(stops.every(([goal]) => goal === null));
  };
  return a;
}

function jumpsClean(controls) {
  let j = false;
  for (const [name, val] of controls) if (name === "jump") j = val === true;
  return j ? ["jump still true"] : [];
}

async function runTimers(t, action, step = 50, limit = 200) {
  const promise = action();
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < limit && !done; i += 1) {
    await flush();
    if (!done) t.mock.timers.tick(step);
  }
  assert.ok(done, "virtual timeout");
  return await promise;
}

function suite(title, run) {
  test(title, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const errors = [], warnings = [];
    const watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
    process.on("warning", watch);
    t.after(() => process.off("warning", watch));
    async function check(label, probe) {
      const scenes = [];
      const make = (...args) => { const a = scene(...args); scenes.push(a); return a; };
      try { await probe(make); }
      catch (e) {
        errors.push(label + " → " + e.message + " " + String(e.stack || "").split("\n").find(s => s.includes(import.meta.filename)));
      } finally {
        for (const a of scenes) {
          try { a.verify(); } catch (e) { errors.push(label + " verify → " + e.message); }
          a.bot.emit("end");
        }
      }
    }
    await run(check, t);
    await flush();
    eq(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

suite("[QA-1] ΔY=+3 well geometry: multi-beat pillar and safe rim exit", async (check, t) => {
  const wx = FX, wy = FY, wz = FZ, base = wellLayout([[wx, wz]], wy);
  const start = v(wx + 0.5, wy, wz + 0.5);
  const items = iron => [iron, { name: "cobblestone", count: 8 }];
  await check("two beats pillar-up then safe scoutGoto exit", async make => {
    const a = make({ start, base, items });
    a.state._portalScoutStuck = 4; a.course.scoutNoPath = 2;
    const r1 = await runTimers(t, () => P.seekLavaStep(a.bot, a.ctx, { gotoBudget: a.budget }));
    eq([r1.status, r1.reason], ["acted", "pit-escape-pillar"]);
    eq([a.moves.length, a.places.length, a.equipCalls.includes("cobblestone"), a.bot._toolLock], [0, 1, true, false]);
    eq([a.bot.entity.position.y, a.bot.blockAt(v(wx, wy, wz)).name], [wy + 1, "cobblestone"]);
    eq(a.controls.filter(([n, vv]) => n === "jump" && vv === true).length > 0, true);
    eq(a.places[0].lock, true);
    eq([a.places[0].x, a.places[0].y, a.places[0].z, a.places[0].item], [wx, wy, wz, "cobblestone"]);
    for (const bad of ["sand", "red_sand", "gravel", "concrete_powder", "iron_pickaxe"]) eq(P.PIT_BLOCKS.includes(bad), false, bad);
    for (const good of ["cobblestone", "cobbled_deepslate", "blackstone"]) eq(P.PIT_BLOCKS.includes(good), true, good);
    const r2 = await runTimers(t, () => P.seekLavaStep(a.bot, a.ctx, { gotoBudget: a.budget }));
    eq([r2.status, r2.reason], ["acted", "pit-escape-exit"]);
    eq([Math.floor(a.bot.entity.position.x), Math.floor(a.bot.entity.position.y), Math.floor(a.bot.entity.position.z)], [wx - 1, wy + 3, wz]);
    eq([P.skyExit(a.bot, a.bot.entity.position), a.moves.length, a.moves[0].canDig, a.moves[0].listeners], [true, 1, false, 1]);
    eq([a.places.length, a.bot._toolLock, a.budget.count, a.budget.used], [2, false, 1, 1]);
    eq([a.state._portalScoutStuck, a.course.scoutNoPath], [0, 0]);
    eq([a.bot.blockAt(v(wx - 1, wy + 2, wz)).name, a.bot.blockAt(v(wx - 1, wy + 3, wz)).name, a.bot.blockAt(v(wx - 1, wy + 4, wz)).name],
      ["stone", "air", "air"]);
    eq([a.iron.used, a.iron.durabilityUsed], [0, 0]);
  });
  await check("failed scoutGoto after pillar must not report rim exit", async make => {
    const a = make({ start, base, items });
    a.state._portalScoutStuck = 4; a.course.scoutNoPath = 2;
    const r1 = await runTimers(t, () => P.seekLavaStep(a.bot, a.ctx, { gotoBudget: a.budget }));
    eq(r1.reason, "pit-escape-pillar");
    a.gotoHook = () => ({ ok: false, message: "no path" });
    const r2 = await runTimers(t, () => P.seekLavaStep(a.bot, a.ctx, { gotoBudget: a.budget }));
    assert.equal(r2?.reason, "pit-escape-pillar", "failed goto after pillar falsely reported pit-escape-exit");
    eq([Math.floor(a.bot.entity.position.x), Math.floor(a.bot.entity.position.y), Math.floor(a.bot.entity.position.z)], [wx, wy + 2, wz]);
    eq([a.state._portalScoutStuck, a.course.scoutNoPath], [4, 2]);
    eq([a.moves.length, a.budget.count, a.places.length], [1, 1, 2]);
  });
});

suite("[QA-2] safety matrix, inventory refusal and _toolLock finally", async (check, t) => {
  const wx = FX, wy = FY, wz = FZ, base = wellLayout([[wx, wz]], wy), start = v(wx + 0.5, wy, wz + 0.5);
  const cobble = iron => [iron, { name: "cobblestone", count: 8 }];
  const hazards = [
    ["water", mk("water")], ["lava", mk("lava")], ["null", null],
    ["flag", { name: "oak_slab", boundingBox: "block", isWaterlogged: true }],
    ["props", { name: "oak_slab", boundingBox: "block", getProperties: () => ({ waterlogged: true }) }],
  ];
  async function expectNoPit(label, setup, opts = {}) {
    await check(label, async make => {
      const a = make({ start, base: opts.base ?? base, items: opts.items ?? cobble, ...opts.scene });
      setup(a);
      const res = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
      eq(res, null);
      eq([a.places.length, a.digs.length, a.moves.length, a.unexpected.length, a.entries.length], [0, 0, 0, 0, 0]);
      eq([Number(a.iron.used) || 0, Number(a.iron.durabilityUsed) || 0], [0, 0]);
    });
  }
  for (const [hn, hb] of hazards) {
    for (let y = wy - 1; y <= wy + 3; y += 1) await expectNoPit(`center dy=${y - wy} ${hn}`, a => a.set(wx, y, wz, hb));
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (let dy = 0; dy <= 2; dy += 1) {
        await expectNoPit(`cardinal ${dx},${dz} dy=${dy} ${hn}`, a => a.set(wx + dx, wy + dy, wz + dz, hb));
      }
    }
  }
  for (const [label, b] of [["solid roof", stone], ["leaves roof", mk("oak_leaves")]]) {
    await expectNoPit(`${label} at feet.y+2`, a => a.set(wx, wy + 2, wz, b));
  }
  const tall = tallPitLayout(wx, wy, wz);
  await check("tall pit has open rim before intermediate poison", async make => {
    const a = make({ start, base: tall, items: cobble });
    const feet = { x: wx, y: wy, z: wz };
    eq(P.pitTrapped(a.bot, feet), true);
    assert.ok(P.findDryPitRim(a.bot, feet), "tall pit fixture has no rim");
  });
  for (const [hn, hb] of hazards) {
    await expectNoPit(`r=2 intermediate r=1 ${hn}`, a => {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) a.set(wx + dx, wy + 3, wz + dz, hb);
    }, { base: tall });
  }
  await check("empty inventory refuses without place/dig/goto", async make => {
    const a = make({ start, base, items: () => [], heldItem: null });
    const res = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq(res, null);
    eq([a.places.length, a.digs.length, a.moves.length, a.equipCalls.length, a.bot.heldItem], [0, 0, 0, 0, null]);
    eq(a.course.pitFail.n, 1);
  });
  await check("sand/red_sand/gravel/concrete_powder plus iron_pickaxe refuses", async make => {
    const extra = [["sand", 16], ["red_sand", 16], ["gravel", 16], ["concrete_powder", 16]];
    const a = make({ start, base, items: iron => [iron, ...extra.map(([name, count]) => ({ name, count }))] });
    const res = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq(res, null);
    eq([a.places.length, a.digs.length, a.moves.length, a.equipCalls.length], [0, 0, 0, 0]);
    eq([a.bot.heldItem, a.iron.used, a.iron.durabilityUsed], [a.iron, 0, 0]);
    eq(a.course.pitFail.n, 1);
  });
  for (const mode of ["throw", "reject"]) for (const lock0 of [false, true]) {
    await check(`place ${mode} restores _toolLock (had=${lock0})`, async make => {
      const a = make({ start, base, items: cobble, toolLock: lock0 });
      if (mode === "throw") a.throwPlace = true; else a.rejectPlace = true;
      if (mode === "throw") {
        await assert.rejects(runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget)), /place boom/);
        eq(a.course.pitFail?.n ?? 0, 0);
      } else {
        const res = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
        eq(res, null);
        eq(a.course.pitFail.n, 1);
      }
      eq([a.places.length, a.places[0].lock, a.bot._toolLock, a.jumpState()], [1, true, lock0, false]);
    });
  }
});

suite("[QA-3] zero intervention on flat, open exits and underground cells", async (check, t) => {
  const gs = v(GX + 0.5, GY, GZ + 0.5), flat = (x, y, z) => y <= GY - 1 ? stone : air;
  const addWalls = (a, dirs) => { for (const [dx, dz] of dirs) for (let h = 0; h <= 1; h += 1) a.set(GX + dx, GY + h, GZ + dz, "stone"); };
  async function quiet(label, opts, setup, underground = false) {
    await check(label, async make => {
      const a = make(opts);
      setup?.(a);
      const feet = { x: GX, y: GY, z: GZ };
      eq(P.skyExit(a.bot, feet), !underground);
      eq(P.needsSurfaceAscent(a.bot, feet), underground);
      eq(P.pitTrapped(a.bot, feet), false);
      const res = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
      eq(res, null);
      eq([a.places.length, a.moves.length, a.digs.length, a.unexpected.length, a.entries.length], [0, 0, 0, 0, 0]);
    });
  }
  await quiet("flat open surface", { start: gs, base: flat });
  await quiet("dry skyExit exit dy=+1", { start: gs, base: flat }, a => {
    addWalls(a, [[-1, 0], [0, -1], [0, 1]]);
    a.set(GX + 1, GY - 1, GZ, "air");
    a.set(GX + 1, GY, GZ, "stone");
  });
  await quiet("dry skyExit exit dy=0", { start: gs, base: flat }, a => addWalls(a, [[-1, 0], [0, -1], [0, 1]]));
  await quiet("dry skyExit exit dy=-1", { start: gs, base: flat }, a => {
    addWalls(a, [[-1, 0], [0, -1], [0, 1]]);
    a.set(GX + 1, GY - 1, GZ, "air");
  });
  await quiet("free dry diagonal skyExit exit", { start: gs, base: flat }, a => addWalls(a, [[-1, 0], [0, -1]]));
  const underBase = (x, y, z) => x === GX && z === GZ && (y === GY || y === GY + 1) ? air : stone;
  await quiet("underground skyExit=false cell", { start: gs, base: underBase }, null, true);
});

suite("[QA-4] relocate flags, per-state pitFail cap 3 and bot isolation", async (check, t) => {
  const wx = FX, wy = FY, wz = FZ, base = wellLayout([[wx, wz]], wy), start = v(wx + 0.5, wy, wz + 0.5);
  const items = iron => [iron, { name: "cobblestone", count: 8 }];
  await check("relocate flags consumed in pit without empty relocations", async make => {
    const state = { memory: {}, _forceTunnelRelocate: true };
    state.memory._forceTunnelRelocate = true;
    const memory = { _forceTunnelRelocate: true };
    const a = make({ start, base, state, memory, items });
    a.course.scoutNoPath = 5;
    const r1 = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([r1.status, r1.reason], ["acted", "pit-escape-pillar"]);
    eq([state._forceTunnelRelocate, state.memory._forceTunnelRelocate, memory._forceTunnelRelocate, a.course.scoutNoPath], [false, false, false, 0]);
    const r2 = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([r2.status, r2.reason], ["acted", "pit-escape-exit"]);
    eq([a.places.length, a.moves.length, a.budget.count], [2, 1, 1]);
    eq([state._forceTunnelRelocate, state.memory._forceTunnelRelocate, memory._forceTunnelRelocate], [false, false, false]);
  });
  await check("relocate flags untouched when not trapped", async make => {
    const state = { memory: {}, _forceTunnelRelocate: true };
    state.memory._forceTunnelRelocate = true;
    const memory = { _forceTunnelRelocate: true };
    const flat = (x, y, z) => y <= wy - 1 ? stone : air;
    const a = make({ start: v(wx + 0.5, wy, wz + 0.5), base: flat, state, memory });
    a.course.scoutNoPath = 3;
    const r = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq(r, null);
    eq([state._forceTunnelRelocate, state.memory._forceTunnelRelocate, memory._forceTunnelRelocate, a.course.scoutNoPath], [true, true, true, 3]);
  });
  await check("place without rise fails three times then caps", async make => {
    const a = make({ start, base, items });
    a.failPlace = true;
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget)));
    eq(results, [null, null, null, null]);
    eq([a.places.length, a.moves.length], [3, 0]);
    eq(a.course.pitFail, { key: `${wx},${wy},${wz}`, n: 3 });
    assert.ok(results.every(r => !r || r.status !== "acted"));
  });
  await check("y growth resets pitFail and permits pillar and exit", async make => {
    const a = make({ start, base, items });
    a.failPlace = true;
    for (let i = 0; i < 3; i += 1) await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq(a.course.pitFail.n, 3);
    a.set(wx, wy, wz, "cobblestone");
    a.bot.entity.position = v(wx + 0.5, wy + 1, wz + 0.5);
    a.failPlace = false;
    const r = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([r.status, r.reason], ["acted", "pit-escape-exit"]);
    eq([a.places.length, a.moves.length, a.course.pitFail.n, a.budget.count], [4, 1, 0, 1]);
  });
  await check("moving to another trapped cell resets pitFail", async make => {
    const base2 = wellLayout([[wx, wz], [wx + 5, wz]], wy);
    const a = make({ start, base: base2, items });
    a.failPlace = true;
    for (let i = 0; i < 3; i += 1) await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq(a.course.pitFail.n, 3);
    a.failPlace = false;
    a.bot.entity.position = v(wx + 5 + 0.5, wy, wz + 0.5);
    const r1 = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    const r2 = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([r1.reason, r2.reason], ["pit-escape-pillar", "pit-escape-exit"]);
    eq([a.places.length, a.moves.length, a.course.pitFail.n], [5, 1, 0]);
    eq([Math.floor(a.bot.entity.position.x), Math.floor(a.bot.entity.position.y)], [wx + 5 - 1, wy + 3]);
  });
  await check("failed bot A does not block trapped bot B", async make => {
    const a = make({ start, base, items });
    a.failPlace = true;
    for (let i = 0; i < 3; i += 1) await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq(a.course.pitFail.n, 3);
    const b = make({ start, base, items });
    const rb1 = await runTimers(t, () => P.pitEscapeStep(b.bot, b.ctx, b.course, b.budget));
    const rb2 = await runTimers(t, () => P.pitEscapeStep(b.bot, b.ctx, b.course, b.budget));
    eq([rb1.reason, rb2.reason], ["pit-escape-pillar", "pit-escape-exit"]);
    assert.notEqual(a.course, b.course);
    assert.notEqual(a.state, b.state);
    eq([a.course.pitFail.n, b.places.length, b.moves.length], [3, 2, 1]);
    const rA = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([rA, a.places.length], [null, 3]);
  });
});

suite("[QA-5] shared gotoBudget<=2 and pinned audit b722239..bf1f90d", async (check, t) => {
  const wx = FX, wy = FY, wz = FZ, base = wellLayout([[wx, wz]], wy);
  const items = iron => [iron, { name: "cobblestone", count: 8 }];
  const midStart = v(wx + 0.5, wy + 1, wz + 0.5);
  await check("one pre-spent goto leaves one safe exit goto within cap 2", async make => {
    const a = make({ start: midStart, base, budget: { used: 1, max: 2 }, items });
    a.set(wx, wy, wz, "cobblestone");
    const r = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([r.status, r.reason], ["acted", "pit-escape-exit"]);
    eq([a.moves.length, a.moves[0].canDig, a.places.length], [1, false, 1]);
    eq([a.budget.count, a.budget.used], [2, 2]);
    assert.ok(a.budget.count <= 2 && a.budget.used <= 2);
    eq([Math.floor(a.bot.entity.position.x), Math.floor(a.bot.entity.position.y)], [wx - 1, wy + 3]);
  });
  await check("spent goto budget never launches scoutGoto after pillar", async make => {
    const a = make({ start: midStart, base, budget: { used: 2, max: 2 }, items });
    a.set(wx, wy, wz, "cobblestone");
    const r = await runTimers(t, () => P.pitEscapeStep(a.bot, a.ctx, a.course, a.budget));
    eq([r.status, r.reason], ["acted", "pit-escape-pillar"]);
    eq([a.moves.length, a.places.length, a.budget.used], [0, 1, 2]);
    eq([Math.floor(a.bot.entity.position.x), Math.floor(a.bot.entity.position.y)], [wx, wy + 2]);
  });
  await check("immutable audit of b722239..bf1f90d", async () => {
    const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
    const baseRev = "b722239", author = "bf1f90d", src = "agent/src/";
    const portalPath = src + "stages/overworld/portal.js", turbo = src + "stages/nether/economy-turbo.js";
    const stats = git("diff", "--numstat", baseRev, author, "--", src);
    eq(stats, "42\t0\t" + portalPath + "\n");
    eq(git("diff", "--numstat", baseRev, author), stats);
    const [plus, minus] = stats.split("\t").map(Number);
    eq([plus, minus, plus - minus], [42, 0, 42]);
    assert.ok(plus - minus <= 42);
    eq(git("diff", "--numstat", baseRev, author, "--", src, ":(exclude)" + portalPath), "");
    eq(git("diff", baseRev, author, "--", "agent/test/"), "");
    for (const rev of [baseRev, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
    for (const rev of ["875ed33", baseRev]) eq(git("diff", rev, author, "--", ...frozen), "");
    const rows = git("diff", "-U0", baseRev, author, "--", portalPath).split("\n");
    const added = rows.filter(l => /^\+(?!\+\+)/.test(l)), removed = rows.filter(l => /^-(?!--)/.test(l));
    eq([added.length, removed.length], [42, 0]);
    const ranges = rows.filter(l => /^@@ /.test(l)).map(h => {
      const m = h.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      return [Number(m[1]), Number(m[2])];
    });
    eq(ranges, [[4142, 40], [7157, 2]]);
    for (const name of ["skyExit", "scoutPathUnsafe", "scoutGoto", "nearestDryScoutCell"]) {
      eq(added.filter(l => new RegExp("function\\s+" + name + "\\b").test(l)), []);
    }
    eq(added.filter(line => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(line)), []);
    eq(git("diff", "--check", baseRev, author), "");
    const self = readFileSync(import.meta.filename, "utf8");
    assert.ok(self.split("\n").length - 1 <= 500 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.ok(!self.includes(["H", "E", "A", "D"].join("")));
  });
});
