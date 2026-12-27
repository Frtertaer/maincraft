// m2b5 independent adversarial QA for commit f929f5a (aquifer dry niche + zone-ban escape).
// Strictly additive: no src/ edits, synthetic 3D flooded-cavern worlds, live equipment.js calls.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ironTunnelBandStep, mineOreStep, guardedDig } from "../src/stages/nether/equipment.js";

const AIR_RE = /^(air|cave_air|void_air)$/;
const T0 = 1_000_000;
const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");

function item(name, extra = {}) {
  return { name, count: 1, slot: -1, ...extra };
}

function makeWorld(defaultName = "air") {
  const map = new Map();
  const mk = (name, x, y, z, extra = {}) => ({
    name,
    boundingBox: AIR_RE.test(name) ? "empty" : "block",
    skyLight: 0,
    position: { x, y, z },
    getProperties: extra.getProperties,
    _properties: extra._properties,
    stateProperties: extra.stateProperties,
  });
  const world = {
    map,
    set(x, y, z, name, extra = {}) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      map.set(`${x},${y},${z}`, name === null ? null : mk(name, x, y, z, extra));
      return world;
    },
    get(x, y, z) {
      const k = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
      if (map.has(k)) return map.get(k);
      return defaultName === null ? null : mk(defaultName, Math.floor(x), Math.floor(y), Math.floor(z));
    },
    blockAt(p) { return world.get(p.x, p.y, p.z); },
  };
  return world;
}
function fillBox(world, x0, x1, y0, y1, z0, z1, name) {
  for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) world.set(x, y, z, name);
}

function makeBot(world, pos, items, opts = {}) {
  const bot = new EventEmitter();
  bot.entity = { position: { ...pos }, eyeHeight: opts.eyeHeight ?? 1.62, isValid: true };
  bot.entities = {};
  bot.heldItem = opts.heldItem !== undefined ? opts.heldItem : (items.find((it) => it.name === "stone_pickaxe") || null);
  const slots = opts.slots || new Array(46).fill(null);
  bot.inventory = {
    slots,
    items() { return items.filter((it) => (it.count ?? 1) > 0); },
    count(name) { return items.reduce((n, it) => n + (it.name === name ? (it.count || 0) : 0), 0); },
    remove() { return 0; },
  };
  bot.blockAt = (p) => world.blockAt(p);
  bot.registry = { blocksByName: {}, itemsByName: { raw_iron: { stackSize: 64 }, iron_ingot: { stackSize: 64 }, coal: { stackSize: 64 } } };
  bot.health = 20;
  bot.canHarvest = () => true;
  bot.__digs = [];
  bot.dig = async (block) => {
    bot.__digs.push({ x: block.position.x, y: block.position.y, z: block.position.z, held: bot.heldItem?.name, lock: bot._toolLock === true });
    if (bot.heldItem?.durabilityUsed != null) bot.heldItem.durabilityUsed += 1;
    world.set(block.position.x, block.position.y, block.position.z, "air");
    if (opts.onDig) await opts.onDig(block);
  };
  return bot;
}
function makeCtx(state, now, opts = {}) {
  const actions = [];
  const gotoBudget = opts.gotoBudget || { count: 0, max: 2 };
  const ctx = {
    state, now, log: () => {}, control: null, token: null,
    mcData: { blocksByName: {}, itemsByName: {} },
    gotoBudget,
    executeAction: async (bot, action) => {
      actions.push(action);
      if (action.type === "goto") gotoBudget.count += 1;
      if (action.type === "equip") {
        if (opts.hijackEquip) { bot.heldItem = opts.hijackEquip; return { ok: true }; }
        const found = bot.inventory.items().find((it) => it.name === action.item);
        if (!found) return { ok: false, message: "no item" };
        bot.heldItem = found;
        return { ok: true };
      }
      if (action.type === "goto") {
        bot.entity.position = { x: action.x + 0.5, y: action.y, z: action.z + 0.5 };
        return { ok: true };
      }
      return { ok: true };
    },
  };
  ctx.actions = actions;
  return ctx;
}
function baseMemory() {
  return {
    dirIndex: 0, distance: 0, rotations: 0, targetY: 16, visited: {}, caveBlocked: {}, visitedCaves: {},
    caveCooldownUntil: 0, lastCaveSeek: null, trail: [], lastDirIndex: null, junkDrop: null, hazardCells: {},
    surfaceBans: {}, surfaceRelocateCooldownUntil: 0, bypassCooldownUntil: 0,
  };
}

function aquiferMemory(center, now, over = {}) {
  return {
    center: { x: center.x, y: center.y, z: center.z, at: now - 5000 },
    radius: 16, until: 0, lowAir: 0, banned: 0, relocations: 0, escalatedAt: 0,
    x: center.x, y: center.y, z: center.z, escapeY: center.y + 10,
    oldCells: {}, bannedSeen: {}, ...over,
  };
}

function arena(cx, cy, cz, opts = {}) {
  const world = makeWorld("air");
  fillBox(world, cx - 7, cx + 7, cy - 5, cy + 11, cz - 7, cz + 7, "stone");
  world.set(cx, cy, cz, "water");
  world.set(cx, cy + 1, cz, "water");
  for (const [dx, dz] of [[-1, 0], [0, 1], [0, -1]]) {
    world.set(cx + dx, cy, cz + dz, "water");
    world.set(cx + dx, cy + 1, cz + dz, "water");
  }
  fillBox(world, cx + 1, cx + 1, cy - 1, cy + 2, cz - 1, cz + 1, "stone");
  if (opts.overheadWater) world.set(cx, cy + 2, cz, "water");
  return world;
}

function dryRoom(cx, cy, cz) {
  const world = makeWorld("air");
  fillBox(world, cx - 3, cx + 3, cy - 3, cy + 4, cz - 3, cz + 3, "stone");
  world.set(cx, cy, cz, "air");
  world.set(cx, cy + 1, cz, "air");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    world.set(cx + dx, cy, cz + dz, "water");
    world.set(cx + dx, cy + 1, cz + dz, "water");
  }
  return world;
}

function stonePick(uses = 131) { return item("stone_pickaxe", { maxDurability: 131, durabilityUsed: 131 - uses }); }
function ironPick() { return item("iron_pickaxe", { maxDurability: 250, durabilityUsed: 0 }); }
test("[QA-1] y=15 flooded aquifer dry niche carves with stone_pickaxe, tool lock, reach, zero iron wear", async () => {
  const cx = 0, cy = 15, cz = 0;
  const world = arena(cx, cy, cz);
  const stone = stonePick(5);
  const iron = ironPick();
  const bot = makeBot(world, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [stone, iron]);
  const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: cx, y: cy, z: cz }, T0, { lowAir: 2 }) } } };
  const res = await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
  const e = state.memory.ironTunnel._aquiferEscalate;
  assert.equal(e.escalatedAt, T0 + 1000, "lowAir=3 escalated this tick");
  assert.equal(e.until - e.escalatedAt, 300000, "zone TTL is 300000ms");
  assert.equal(res.status, "acted");
  assert.equal(res.reason, "aquifer-escape");
  assert.match(String(res.message), /aquifer dry niche .* dug=[1-9]/, `niche must carve: ${JSON.stringify(res)}`);
  assert.ok(bot.__digs.length >= 1, `dug>=1, got ${bot.__digs.length}`);
  const eye = { x: cx + 0.5, y: cy + 1.62, z: cz + 0.5 };
  for (const d of bot.__digs) {
    assert.equal(d.held, "stone_pickaxe", "only stone_pickaxe may carve the niche");
    assert.equal(d.lock, true, "bot._toolLock held during dig");
    assert.equal(d.x, cx + 1, `niche x=${d.x}`);
    assert.equal(d.z, cz, `niche z=${d.z}`);
    assert.ok([cy, cy + 1].includes(d.y), `niche y=${d.y}`);
    const dist = Math.hypot(d.x + 0.5 - eye.x, d.y + 0.5 - eye.y, d.z + 0.5 - eye.z);
    assert.ok(dist <= 4.2, `niche cell within MINE_REACH: ${dist.toFixed(2)}`);
  }
  assert.equal(iron.durabilityUsed, 0, "iron_pickaxe must stay unused");
  assert.equal(stone.durabilityUsed, 126 + bot.__digs.length, "only the stone pick wears");
  assert.ok(AIR_RE.test(world.get(cx + 1, cy, cz)?.name || ""), "niche foot is air");
  assert.ok(AIR_RE.test(world.get(cx + 1, cy + 1, cz)?.name || ""), "niche head is air");
  assert.equal(res.phase, "nether_prep");
});
test("[QA-2] hostile niche traps: fluid/waterlogged/bubble/gravel/null/out-of-reach/tool-swap never dig", async () => {
  const cx = 0, cy = 15, cz = 0;
  const traps = [];
  for (const fluid of ["water", "lava", "flowing_water", "flowing_lava"]) {
    traps.push([`${fluid}-behind`, (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 2, y, cz, fluid); }]);
    traps.push([`${fluid}-side`, (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 1, y, cz + 1, fluid); }]);
    traps.push([`${fluid}-top`, (w) => w.set(cx + 1, cy + 2, cz, fluid)]);
    traps.push([`${fluid}-floor`, (w) => w.set(cx + 1, cy - 1, cz, fluid)]);
  }
  for (const extra of [{ getProperties: () => ({ waterlogged: true }) }, { _properties: { waterlogged: true } }, { stateProperties: { waterlogged: true } }]) {
    traps.push(["waterlogged-side", (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 1, y, cz + 1, "stone", extra); }]);
  }
  traps.push(["bubble-side", (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 1, y, cz + 1, "bubble_column"); }]);
  traps.push(["gravel-wall", (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 1, y, cz, "gravel"); }]);
  traps.push(["sand-wall", (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 1, y, cz, "sand"); }]);
  traps.push(["gravel-above", (w) => w.set(cx + 1, cy + 3, cz, "gravel")]);
  traps.push(["null-behind", (w) => { for (let y = cy; y <= cy + 2; y += 1) w.set(cx + 2, y, cz, null); }]);
  traps.push(["null-ceiling", (w) => w.set(cx + 1, cy + 2, cz, null)]);
  for (const [label, trap] of traps) {
    const world = arena(cx, cy, cz, { overheadWater: true });
    trap(world);
    const iron = ironPick();
    const bot = makeBot(world, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [stonePick(), iron]);
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: cx, y: cy, z: cz }, T0, { lowAir: 3, escalatedAt: T0, until: T0 + 300000 }) } } };
    const res = await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    assert.equal(bot.__digs.length, 0, `${label}: must not dig (${JSON.stringify(bot.__digs)}); ${res?.reason}`);
    assert.equal(iron.durabilityUsed, 0, `${label}: iron wear stays 0`);
  }
  const reachWorld = makeWorld("air");
  fillBox(reachWorld, -7, 7, 10, 20, -7, 7, "stone");
  const reachBot = makeBot(reachWorld, { x: 0.5, y: 15, z: 0.5 }, [stonePick(), ironPick()]);
  const reachCell = { x: 5, y: 15, z: 0 };
  const reachDist = Math.hypot(5.5 - 0.5, 15.5 - 16.62, 0.5 - 0.5);
  assert.ok(reachDist > 4.2, `out-of-reach distance ${reachDist}`);
  const reachRes = await guardedDig(reachBot, makeCtx({}, T0 + 1000), reachCell, { noApproach: true, timeoutMs: 100 });
  assert.equal(reachRes.ok, false);
  assert.equal(reachRes.reason, "approach-failed");
  assert.equal(reachBot.__digs.length, 0, "no dig beyond MINE_REACH");
  const brokenWorld = arena(cx, cy, cz, { overheadWater: true });
  const broken = stonePick(0);
  const ironA = ironPick();
  const brokenBot = makeBot(brokenWorld, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [broken, ironA], { heldItem: broken });
  const brokenState = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: cx, y: cy, z: cz }, T0, { lowAir: 3, escalatedAt: T0, until: T0 + 300000 }) } } };
  await ironTunnelBandStep(brokenBot, makeCtx(brokenState, T0 + 1000));
  assert.equal(brokenBot.__digs.filter((d) => d.held === "iron_pickaxe").length, 0, "broken stone pick must not fall back to iron");
  assert.equal(ironA.durabilityUsed, 0, "iron wear stays 0 (broken stone)");
  assert.equal(brokenWorld.get(cx + 1, cy, cz)?.name, "stone", "broken pick must not carve the wall");
  const swapWorld = arena(cx, cy, cz, { overheadWater: true });
  const ironB = ironPick();
  const swapBot = makeBot(swapWorld, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [stonePick(), ironB], { heldItem: null });
  const swapState = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: cx, y: cy, z: cz }, T0, { lowAir: 3, escalatedAt: T0, until: T0 + 300000 }) } } };
  const swapCtx = makeCtx(swapState, T0 + 1000, { hijackEquip: ironB });
  await ironTunnelBandStep(swapBot, swapCtx);
  assert.ok(swapCtx.actions.some((a) => a.type === "equip"), "equip hijack path exercised");
  assert.equal(swapBot.__digs.filter((d) => d.held === "iron_pickaxe").length, 0, "hijacked iron never digs");
  assert.equal(ironB.durabilityUsed, 0, "iron wear stays 0 (swap)");
  assert.equal(swapWorld.get(cx + 1, cy, cz)?.name, "stone", "no niche dug through swapped tool");
  assert.equal(swapWorld.get(cx + 1, cy + 1, cz)?.name, "stone", "no niche head dug through swapped tool");
});
test("[QA-3] escalation thresholds 3/4/2, 16m/300s zone ban and hazard-banned trigger", async () => {
  {
    const world = makeWorld("air");
    fillBox(world, -5, 5, 10, 25, -5, 5, "stone");
    for (let x = -1; x <= 1; x += 1) for (let y = 15; y <= 17; y += 1) for (let z = -1; z <= 1; z += 1) world.set(x, y, z, "water");
    const bot = makeBot(world, { x: 0.5, y: 15.5, z: 0.5 }, []);
    const state = { memory: { ironTunnel: baseMemory() } };
    for (let tick = 1; tick <= 2; tick += 1) {
      await ironTunnelBandStep(bot, makeCtx(state, T0 + tick * 1000));
      const e = state.memory.ironTunnel._aquiferEscalate;
      assert.equal(e.lowAir, tick);
      assert.ok(!e.escalatedAt, `no escalation before 3 low-air ticks (tick ${tick})`);
    }
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 3000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.equal(e.lowAir, 3);
    assert.equal(e.escalatedAt, T0 + 3000, "exact threshold 3");
    assert.equal(e.until - e.escalatedAt, 300000);
  }
  {
    const world = makeWorld("air");
    fillBox(world, -5, 5, 10, 25, -5, 5, "stone");
    world.set(0, 15, 0, "air");
    world.set(0, 16, 0, "air");
    world.set(-1, 15, 0, null);
    world.set(-1, 16, 0, null);
    const bot = makeBot(world, { x: 0.5, y: 15, z: 0.5 }, [stonePick()]);
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { banned: 0 }) } } };
    state._waterHazardCols = { "0,-1": T0, "1,0": T0, "0,1": T0 };
    await ironTunnelBandStep(bot, makeCtx(state, T0));
    let e = state.memory.ironTunnel._aquiferEscalate;
    assert.equal(e.banned, 3, "3 banned cells counted");
    assert.ok(!e.escalatedAt, "no escalation at 3 banned");
    state._waterHazardCols["-1,0"] = T0 + 1000;
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(e.banned >= 4, `banned threshold reached: ${e.banned}`);
    assert.equal(e.escalatedAt, T0 + 1000, "escalated on the 4th banned beat");
    assert.equal(e.until - e.escalatedAt, 300000);
  }
  {
    const world = makeWorld("air");
    fillBox(world, -5, 5, 10, 25, -5, 5, "stone");
    world.set(0, 15, 0, "air");
    world.set(0, 16, 0, "air");
    const bot = makeBot(world, { x: 0.5, y: 15, z: 0.5 }, [stonePick()]);
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 0, banned: 0, relocations: 0 }) } } };
    for (let beat = 1; beat <= 2; beat += 1) {
      const now = T0 + beat * 1000;
      state._forceTunnelRelocate = true;
      state.memory._forceTunnelRelocate = true;
      await ironTunnelBandStep(bot, makeCtx(state, now));
      const e = state.memory.ironTunnel._aquiferEscalate;
      assert.equal(e.relocations, beat, `relocations ${beat}`);
      if (beat === 1) assert.ok(!e.escalatedAt, "no escalation at 1 relocation");
      else {
        assert.equal(e.escalatedAt, T0 + 2000, "escalation on 2nd relocation");
        assert.equal(e.until - e.escalatedAt, 300000);
      }
    }
  }
  {
    const cx = 162, cy = 15, cz = 99;
    const world = makeWorld("air");
    fillBox(world, cx - 4, cx + 4, cy - 2, cy + 6, cz - 4, cz + 4, "stone");
    for (let dy = 0; dy <= 3; dy += 1) world.set(cx, cy + dy, cz, "air");
    const bot = makeBot(world, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [stonePick()]);
    const state = { memory: { ironTunnel: baseMemory() } };
    const m = state.memory.ironTunnel;
    m._aquiferEscalate = aquiferMemory({ x: cx, y: cy, z: cz }, T0, {});
    state._waterHazardCols = {};
    state._waterHazardCols[`${cx + 1},${cz}`] = T0;
    state._waterHazardCols[`${cx - 1},${cz}`] = T0;
    state._waterHazardCols[`${cx},${cz - 1}`] = T0;
    state._waterHazardCols[`${cx},${cz + 1}`] = T0;
    const visitedKeys = [
      `${cx + 1},${cy + 1},${cz}`, `${cx - 1},${cy + 1},${cz}`,
      `${cx},${cy + 1},${cz - 1}`, `${cx},${cy + 1},${cz + 1}`,
      `${cx + 8},${cy},${cz}`, `${cx + 16},${cy},${cz}`, `${cx + 17},${cy},${cz}`,
    ];
    for (const key of visitedKeys) m.visited[`cell:${key}`] = 1;
    m.trail.push({ x: cx + 15, y: cy, z: cz });
    await ironTunnelBandStep(bot, makeCtx(state, T0));
    let e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(e.escalatedAt, "escalated on banned trigger beat");
    assert.equal(e.radius, 16);
    assert.equal(e.until - e.escalatedAt, 300000);
    assert.ok(e.oldCells[`${cx + 16},${cy},${cz}`], "16m cell captured");
    assert.ok(!e.oldCells[`${cx + 17},${cy},${cz}`], "17m cell not captured");
    assert.ok(e.oldCells[`${cx + 15},${cy},${cz}`], "trail inside zone captured");
    for (const key of visitedKeys.slice(0, 4)) assert.ok(e.oldCells[key], `ascent cell ${key} captured`);
    const res2 = await ironTunnelBandStep(bot, makeCtx(state, T0 + 200000));
    e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(e?.escalatedAt, "zone TTL 300000 still active after 200000ms");
    assert.match(String(res2?.message), /aquifer-banned ascent cell/);
    assert.equal(bot.__digs.length, 0, "old tunnel cells inside 16m are hard-blocked");
  }

  {
    const world = makeWorld("air");
    fillBox(world, -5, 5, 10, 25, -5, 5, "stone");
    world.set(0, 15, 0, "air");
    world.set(0, 16, 0, "air");
    const bot = makeBot(world, { x: 0.5, y: 15, z: 0.5 }, [stonePick()]);
    const state = { memory: { ironTunnel: baseMemory() } };
    const m = state.memory.ironTunnel;
    const cells = [[1, 15, 0], [0, 15, 1], [-1, 15, 0], [0, 15, -1]];
    cells.forEach(([x, y, z], i) => { m.hazardCells[`${x},${y},${z}`] = T0 + i * 1000; });
    for (let i = 0; i < 4; i += 1) await ironTunnelBandStep(bot, makeCtx(state, T0 + 2000 + i * 1000));
    assert.ok(m._aquiferEscalate?.escalatedAt, "4 hazard-banned cells must escalate");
  }
});
test("[QA-4] real aquifer exit: no return to old shaft, gotoBudget<=2, stale cooldowns cleared, zero iron wear", async () => {
  const cx = 162, cy = 15, cz = 99;
  const world = arena(cx, cy, cz);
  const iron = ironPick();
  const bot = makeBot(world, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [stonePick(), iron]);
  const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: cx, y: cy, z: cz }, T0, { lowAir: 2 }) } } };
  const m = state.memory.ironTunnel;
  m.moveFailures = { N: 2 };
  m.ascentMoveFailures = { dead: { until: T0 + 999999 } };
  m.surfaceRelocateCooldownUntil = T0 + 999999;
  m.bypassCooldownUntil = T0 + 999999;
  m.floodEscapeCooldownUntil = T0 + 999999;
  m.ascentEscapeUntil = T0 + 999999;
  state.memory.routeStrategyHint = { action: "change-strategy-or-level" };
  state._forceTunnelRelocate = true;
  state.memory._forceTunnelRelocate = true;
  const ctx1 = makeCtx(state, T0 + 1000);
  const res1 = await ironTunnelBandStep(bot, ctx1);
  const e = state.memory.ironTunnel._aquiferEscalate;
  assert.equal(e.escalatedAt, T0 + 1000, "low-air=3 triggers on first beat");
  assert.equal(e.until - e.escalatedAt, 300000);
  assert.equal(res1.reason, "aquifer-escape");
  assert.ok(bot.__digs.length >= 1, "escape acts on first beat");
  assert.deepEqual(m.moveFailures, {});
  assert.deepEqual(m.ascentMoveFailures, {});
  assert.equal(m.surfaceRelocateCooldownUntil, 0);
  assert.equal(m.bypassCooldownUntil, 0);
  assert.equal(m.floodEscapeCooldownUntil, 0);
  assert.equal(m.ascentEscapeUntil, 0);
  assert.equal(state.memory.routeStrategyHint, undefined);
  assert.ok(!state._forceTunnelRelocate && !state.memory._forceTunnelRelocate);

  let seenAscent = false;
  let returnedOld = false;
  let maxGoto = ctx1.gotoBudget.count;
  for (let tick = 2; tick <= 25; tick += 1) {
    const ctx = makeCtx(state, T0 + tick * 1000);
    await ironTunnelBandStep(bot, ctx);
    maxGoto = Math.max(maxGoto, ctx.gotoBudget.count);
    const p = bot.entity.position;
    const y = Math.floor(p.y);
    if (y >= cy + 5) seenAscent = true;
    if (seenAscent && y <= cy + 1 && Math.hypot(p.x - (cx + 0.5), p.z - (cz + 0.5)) <= 3) returnedOld = true;
  }
  const finalPos = bot.entity.position;
  const finalY = Math.floor(finalPos.y);
  const finalDist = Math.hypot(finalPos.x - (cx + 0.5), finalPos.z - (cz + 0.5));
  const feetBlock = world.get(Math.floor(finalPos.x), Math.floor(finalPos.y), Math.floor(finalPos.z));
  const dry = !!feetBlock && !/^(water|flowing_water)$/.test(feetBlock.name);
  assert.equal(returnedOld, false, `returned to old aquifer shaft/trail y=${cy} within 3m`);
  assert.ok(finalY - cy >= 10 || (finalDist >= 18 && dry), `must exit aquifer: y=${finalY} dist=${finalDist.toFixed(1)} dry=${dry}`);
  assert.ok(maxGoto <= 2, `gotoBudget ${maxGoto} > 2 per beat`);
  assert.equal(iron.durabilityUsed, 0, "iron_pickaxe wear 0");
});
test("[QA-5] no false zone ban and honest aquifer reset rules", async () => {
  {
    const world = dryRoom(0, 15, 0);
    const bot = makeBot(world, { x: 0.5, y: 15, z: 0.5 }, [stonePick()]);
    const state = { memory: { ironTunnel: baseMemory() } };
    state._waterHazardCols = { "0,-1": T0, "1,0": T0 };
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(!e?.escalatedAt, "2 water-banned cells must not escalate");
    assert.ok(!e?.until, "no 300s zone TTL set");
  }
  {
    const world = dryRoom(0, 15, 0);
    const bot = makeBot(world, { x: 0.5, y: 15, z: 0.5 }, [stonePick()]);
    const state = { memory: { ironTunnel: baseMemory() } };
    state._forceTunnelRelocate = true;
    state.memory._forceTunnelRelocate = true;
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(!e?.escalatedAt, "1 ordinary relocation without aquifer must not escalate");
    assert.ok(!e?.until, "no 300s zone TTL set");
  }
  {
    const world = makeWorld(null);
    world.set(18, 20, 0, "air");
    world.set(18, 21, 0, "air");
    const bot = makeBot(world, { x: 18.5, y: 20.5, z: 0.5 }, [stonePick()]);
    const e0 = aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 2, banned: 1, relocations: 1 });
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e0 } } };
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    assert.equal(state.memory.ironTunnel._aquiferEscalate, undefined, "dry >=18m resets aquifer state");
  }
  {
    const world = makeWorld(null);
    world.set(10, 20, 0, "air");
    world.set(10, 21, 0, "air");
    const bot = makeBot(world, { x: 10.5, y: 20.5, z: 0.5 }, [stonePick()]);
    const e0 = aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 2, banned: 0, relocations: 1 });
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e0 } } };
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(e, "dry <18m keeps the aquifer counters");
    assert.equal(e.lowAir, 2);
    assert.equal(e.relocations, 1);
    assert.ok(!e.escalatedAt, "counters kept, no early escalation");
  }
  {
    const world = makeWorld(null);
    for (let y = 15; y <= 19; y += 1) world.set(0, y, 0, "water");
    world.set(0, 20, 0, "air");
    world.set(0, 21, 0, "air");
    const bot = makeBot(world, { x: 0.5, y: 20, z: 0.5 }, [stonePick()]);
    const e0 = aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 2, banned: 0, relocations: 1 });
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e0 } } };
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(e, "swim-up dry pocket in same aquifer must not reset state");
    assert.equal(e.lowAir, 2);
    assert.equal(e.relocations, 1);
    assert.ok(!e.escalatedAt);
  }
  {
    const world = makeWorld(null);
    world.set(0, 15, 0, "water");
    world.set(0, 16, 0, "water");
    const bot = makeBot(world, { x: 0.5, y: 15.5, z: 0.5 }, []);
    const e0 = aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 1, banned: 1, relocations: 1 });
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e0 } } };
    await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.equal(e.lowAir, 2, "wet tick increments lowAir rather than resetting");
    assert.equal(e.relocations, 1, "relocations kept on wet tick");
    assert.ok(e.banned >= 1 && !e.escalatedAt);
  }
  {
    const world = makeWorld("air");
    fillBox(world, -3, 4, 10, 25, -3, 3, "stone");
    world.set(0, 19, 0, "air");
    world.set(0, 20, 0, "air");
    world.set(1, 19, 0, "iron_ore");
    const rawIron = { name: "raw_iron", count: 0, slot: -1 };
    const bot = makeBot(world, { x: 0.5, y: 19, z: 0.5 }, [stonePick(), rawIron], { onDig: () => { rawIron.count += 1; } });
    const e0 = aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 2, banned: 3, relocations: 1, escalatedAt: T0, until: T0 + 300000 });
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e0 } } };
    const ore = { name: "iron_ore", position: { x: 1, y: 19, z: 0 } };
    const res = await mineOreStep(bot, makeCtx(state, T0 + 1000), ore, "iron-ore");
    assert.equal(res.status, "acted");
    assert.equal(res.reason, "mine-iron-ore");
    assert.ok(bot.__digs.length >= 1 && rawIron.count >= 1, "ore mined and banked");
    assert.equal(state.memory.ironTunnel._aquiferEscalate, undefined, "dry iron_ore mining resets aquifer state");
  }
});
test("[QA-6] wet-gravel gravity niche boundary, listener hygiene and no hardcoded coordinates", async () => {
  const warnings = [];
  const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
  try {
    process.on("warning", onWarn);
    const cx = 0, cy = 15, cz = 0;
    const world = makeWorld("air");
    fillBox(world, -5, 5, 10, 25, -5, 5, "stone");
    world.set(cx, cy, cz, "air");
    world.set(cx, cy + 1, cz, "air");
    world.set(cx, cy + 2, cz, "gravel");
    world.set(cx + 1, cy, cz, "stone");
    world.set(cx + 1, cy + 1, cz, "stone");
    world.set(cx + 2, cy, cz, "water");
    world.set(cx + 2, cy + 1, cz, "water");
    world.set(cx - 1, cy, cz, "stone");
    world.set(cx - 1, cy + 1, cz, "stone");
    world.set(cx - 2, cy + 1, cz, "stone", { getProperties: () => ({ waterlogged: true }) });
    world.set(cx, cy, cz + 1, "gravel");
    world.set(cx, cy + 1, cz + 1, "gravel");
    world.set(cx, cy, cz + 2, "water");
    world.set(cx, cy, cz - 1, "stone");
    world.set(cx, cy + 1, cz - 1, "stone");
    world.set(cx, cy + 2, cz - 1, "water");
    const bot = makeBot(world, { x: cx + 0.5, y: cy, z: cz + 0.5 }, [stonePick(), ironPick()]);
    const before = bot.listenerCount("blockUpdate") + bot.listenerCount("move");
    const state = { memory: { ironTunnel: baseMemory() } };
    const res = await ironTunnelBandStep(bot, makeCtx(state, T0 + 1000));
    const after = bot.listenerCount("blockUpdate") + bot.listenerCount("move");
    assert.equal(bot.__digs.length, 0, "wet-gravel gravity boundary refuses all niches");
    assert.equal(after, before, "no listener leak on bot");
    assert.equal(res.reason, "gravity-collapse");
    assert.equal(world.get(cx + 2, cy, cz)?.name, "water");
    assert.equal(world.get(cx, cy + 2, cz - 1)?.name, "water");
    const diff = spawnSync("git", ["diff", "070168c", "f929f5a", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(diff.status, 0);
    const added = diff.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    assert.equal(added.filter((l) => /162\s*,\s*15\s*,\s*99|99\s*,\s*15\s*,\s*162/.test(l)).length, 0);
    assert.equal(added.filter((l) => /\b\d+,\d+,\d+\b/.test(l)).length, 0);
  } finally {
    process.removeListener("warning", onWarn);
  }
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0);
});

