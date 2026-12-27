// m2b7 independent adversarial QA for commit 3dc2e0c (equipment.js + portal.js).
// Strictly additive: real engine calls, synthetic worlds, no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Vec3 } from "vec3";
import { equipmentStep, ironTunnelBandStep, mineOreStep, findSafeIronOre, computeIronAndFuelPlan, rotateSupplyClimb } from "../src/stages/nether/equipment.js";
import { findOpenSurfaceIron } from "../src/stages/nether/economy-turbo.js";
import { ascendToSurface, skyExit } from "../src/stages/overworld/portal.js";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";

const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const T0 = 2_000_000_000_000;
const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");

function item(name, count = 1, extra = {}) {
  return { name, count, type: 1, slot: -1, metadata: 0, nbt: null, enchants: [], durabilityUsed: 0, ...extra };
}
function makeWorld(defaultName = "air") {
  const blocks = new Map();
  const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const mk = (name, x, y, z, extra = {}) => ({ name, boundingBox: AIR_RE.test(name) || FLUID_RE.test(name) || /^(fire|soul_fire)$/.test(name) ? "empty" : "block", position: new Vec3(x, y, z), skyLight: Number(extra.skyLight) || 0 });
  const world = {
    blocks,
    set(x, y, z, name, extra = {}) { x = Math.floor(x); y = Math.floor(y); z = Math.floor(z); blocks.set(key(x, y, z), name === null ? null : mk(name, x, y, z, extra)); return world; },
    get(x, y, z) { x = Math.floor(x); y = Math.floor(y); z = Math.floor(z); const k = key(x, y, z); if (blocks.has(k)) return blocks.get(k); return defaultName === null ? null : mk(defaultName, x, y, z); },
    blockAt(p) { return world.get(p.x, p.y, p.z); },
    fill(x0, x1, y0, y1, z0, z1, name) { for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) world.set(x, y, z, name); return world; },
    raycast(from, dir, range) {
      const len = Math.hypot(Number(dir.x), Number(dir.y), Number(dir.z));
      if (!(len > 0)) return null;
      const dx = Number(dir.x) / len, dy = Number(dir.y) / len, dz = Number(dir.z) / len;
      let prev = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
      for (let t = 0.02; t <= range + 1e-9; t += 0.02) {
        const cur = { x: Math.floor(from.x + dx * t), y: Math.floor(from.y + dy * t), z: Math.floor(from.z + dz * t) };
        if (cur.x === prev.x && cur.y === prev.y && cur.z === prev.z) continue;
        const b = world.get(cur.x, cur.y, cur.z);
        if (b?.boundingBox === "block") {
          let face = 1;
          if (cur.y < prev.y) face = 1; else if (cur.y > prev.y) face = 0;
          else if (cur.z < prev.z) face = 3; else if (cur.z > prev.z) face = 2;
          else if (cur.x < prev.x) face = 5; else if (cur.x > prev.x) face = 4;
          return { position: new Vec3(cur.x, cur.y, cur.z), face, intersect: new Vec3(from.x + dx * t, from.y + dy * t, from.z + dz * t) };
        }
        prev = cur;
      }
      return null;
    },
  };
  return world;
}
function addInv(bot, name, n) {
  let slot = bot.inventory.slots.find((it) => it?.name === name);
  if (!slot) { const idx = bot.inventory.slots.findIndex((it, i) => i >= 9 && i < 45 && !it); slot = { ...item(name, 0), slot: idx }; bot.inventory.slots[idx] = slot; }
  slot.count += n;
}
function countInv(bot, name) { return bot.inventory.slots.reduce((sum, it) => sum + (it?.name === name ? Number(it.count) || 0 : 0), 0); }
function removeInv(bot, name, n) { let left = n; for (const it of bot.inventory.slots) { if (!it || it.name !== name || left <= 0) continue; const take = Math.min(left, Number(it.count) || 0); it.count -= take; left -= take; } return n - left; }
function makeEquipBot(world, pos, inventory = [], opts = {}) {
  const bot = new EventEmitter();
  const slots = new Array(46).fill(null);
  let s = 9;
  for (const it of inventory) { if (s >= 45) break; slots[s] = { ...it, slot: s }; s += 1; }
  if (opts.offhand) slots[45] = { ...opts.offhand, slot: 45 };
  bot.entity = { id: 1, position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.62, height: 1.8, width: 0.6, effects: {}, isValid: true };
  bot.entities = {}; bot.game = { dimension: opts.dimension || "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 }; bot.players = {};
  bot.inventory = { slots, items() { return slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); } };
  bot.heldItem = opts.held || null;
  bot.digs = [];
  const scan = (o = {}) => {
    const me = bot.entity.position, max = Number(o.maxDistance ?? 16), out = [];
    for (const b of world.blocks.values()) {
      if (!b || b.position.distanceTo(me) > max) continue;
      if (o.matching && !o.matching(b)) continue;
      if (o.useExtraInfo && !o.useExtraInfo(b)) continue;
      out.push(b);
      if (out.length >= (o.count || 64)) break;
    }
    return out;
  };
  bot.blockAt = (p) => world.blockAt(p);
  bot.findBlocks = (o = {}) => scan(o).map((b) => b.position);
  bot.findBlock = (o = {}) => scan(o)[0] || null;
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  if (!opts.noDig) bot.dig = async (block) => {
    const p = block.position;
    bot.digs.push({ x: p.x, y: p.y, z: p.z, held: bot.heldItem?.name });
    world.set(p.x, p.y, p.z, "air");
    if (bot.heldItem?.durabilityUsed != null) bot.heldItem.durabilityUsed += 1;
    if (opts.onDig) await opts.onDig(block);
  };
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { movements: { canDig: true }, setGoal() {}, goto() { return Promise.resolve(); }, stop() {} };
  bot.world = { raycast: (from, dir, range) => world.raycast(from, dir, range) };
  bot.registry = { blocksByName: {}, itemsByName: { raw_iron: { stackSize: 64 }, iron_ingot: { stackSize: 64 }, coal: { stackSize: 64 }, furnace: { stackSize: 64 } } };
  return bot;
}
function equipCtx(state, now, opts = {}) {
  const actions = [], logs = [];
  const ctx = {
    state, now, control: null, token: null, mcData: { itemsByName: {}, blocksByName: {} },
    gotoBudget: { count: 0, max: 2 }, log: (line) => logs.push(String(line)),
    executeAction: async (bot, action) => {
      actions.push(action);
      if (action.type === "goto") {
        ctx.gotoBudget.count += 1;
        if (opts.gotoFail) return { ok: false, message: "no route" };
        bot.entity.position.set(Number(action.x), Number(action.y), Number(action.z));
        return { ok: true, message: "went" };
      }
      if (action.type === "equip") { bot.heldItem = bot.inventory.items().find((it) => it.name === action.item) || bot.heldItem; return { ok: true, message: "equipped" }; }
      if ((action.type === "dig" || action.type === "mine") && typeof bot.dig === "function") { const b = bot.blockAt(new Vec3(action.x, action.y, action.z)); if (b) await bot.dig(b, true); return { ok: true, message: "dug" }; }
      return { ok: true, message: `${action.type} ok` };
    },
  };
  ctx.actions = actions; ctx.logs = logs;
  return ctx;
}
async function runEquipStep(bot, state, onAction = null) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("qa");
  const tracker = new FireResistanceTracker().attach(bot);
  const actions = [], logs = [];
  const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
  const ctx = {
    bot, state, control, token, fireTracker: tracker, snapshot,
    refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
    mcData: { itemsByName: { furnace: { id: 900 }, iron_chestplate: { id: 901 }, iron_leggings: { id: 902 }, shield: { id: 903 }, crafting_table: { id: 904 } }, blocksByName: {} },
    log: (line) => logs.push(String(line)), gotoBudget: { count: 0, max: 2 },
    executeAction: async (_b, action) => {
      actions.push(action);
      if (onAction) { const r = await onAction(action); if (r) return r; }
      if (action.type === "goto") { bot.entity.position.set(Number(action.x), Number(action.y), Number(action.z)); return { ok: true, message: "went" }; }
      if (action.type === "equip") { bot.heldItem = bot.inventory.items().find((it) => it.name === action.item) || bot.heldItem; return { ok: true, message: "equipped" }; }
      if (action.type === "smelt") { const n = Math.min(Number(action.count) || 0, countInv(bot, action.input)); removeInv(bot, action.input, n); addInv(bot, action.output, n); return { ok: true, message: `smelted ${action.input} -> ${action.output} x${n}` }; }
      return { ok: true, message: `${action.type} ok` };
    },
  };
  try { const result = await equipmentStep(bot, ctx); return { result, actions, logs, ctx }; }
  finally { tracker.detach(); control.release(token); }
}
function ironGatherBot(world, rawIron, opts = {}) {
  const bot = makeEquipBot(world, [0.5, 44, 0.5], [
    item("raw_iron", rawIron), item("coal", Number(opts.coal ?? 1)),
    item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }),
    item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }),
    item("cooked_beef", 2),
  ], { ...opts, onDig: () => addInv(bot, "raw_iron", 1) });
  return bot;
}
function openGatherWorld() {
  const world = makeWorld("stone");
  world.set(0, 44, 0, "air"); world.set(0, 45, 0, "air"); world.set(1, 44, 0, "air"); world.set(1, 45, 0, "air"); world.set(2, 45, 0, "air");
  world.set(2, 44, 0, "iron_ore");
  return world;
}
function baseTunnelMemory() { return { dirIndex: 0, lastDirIndex: null, distance: 0, rotations: 0, targetY: 16, visited: {}, caveBlocked: {}, visitedCaves: {}, caveCooldownUntil: 0, lastCaveSeek: null, trail: [], junkDrop: null, hazardCells: {}, surfaceBans: {}, surfaceRelocateCooldownUntil: 0, bypassCooldownUntil: 0 }; }

describe("m2b7-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] dryReachCells 512, direct stand priority, ironTunnelBandStep ban filters, sealed pocket rejection", async () => {
  // 1B: the open ore with a direct dry stand outranks the farther/detour ore.
  {
    const world = makeWorld("stone").fill(-8, 12, 20, 22, -4, 4, "air");
    world.set(2, 20, 0, "iron_ore"); world.set(6, 20, 0, "iron_ore");
    const bot = makeEquipBot(world, [0.5, 20, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 })]);
    const pick = findSafeIronOre(bot, 32, {});
    assert.equal(pick?.position?.x, 2, `1B direct dry stand ore chosen above the 6m detour: ${JSON.stringify(pick?.position)}`);
    world.set(2, 20, 0, "air");
    assert.equal(findSafeIronOre(bot, 32, {})?.position?.x, 6, "1B the farther ore is still usable when the direct one is gone");
  }
  // 1C: a 10m reachable ore in a big dry cave and a 12m tunnel is not truncated by the 512 BFS cap.
  {
    const cave = makeWorld("stone");
    cave.fill(-16, 16, 20, 24, -16, 16, "air");
    cave.set(10, 20, 0, "iron_ore");
    const caveBot = makeEquipBot(cave, [0.5, 20, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 })]);
    assert.equal(findSafeIronOre(caveBot, 32, {})?.position?.x, 10, "1C big dry cave 10m ore survives the BFS 512 cap");
    const tunnel = makeWorld("stone");
    for (let x = 0; x <= 12; x += 1) { tunnel.set(x, 20, 0, "air"); tunnel.set(x, 21, 0, "air"); }
    tunnel.set(10, 20, 0, "iron_ore");
    const tunnelBot = makeEquipBot(tunnel, [0.5, 20, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 })]);
    assert.equal(findSafeIronOre(tunnelBot, 32, {})?.position?.x, 10, "1C 12m dry tunnel ore survives the BFS 512 cap");
  }
  // 1D: ironTunnelBandStep filters findOpenSurfaceIron by blacklist, _oreFailBan, _oreRouteBan and oreAccessible.
  {
    const world = openGatherWorld();
    const makeState = (extra = {}) => ({ memory: { ironTunnel: { ...baseTunnelMemory(), descending: true, caveCooldownUntil: T0 + 1e9 } }, ...extra });
    const bot = makeEquipBot(world, [0.5, 44, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }), item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 })]);
    const freeCtx = equipCtx(makeState(), T0 + 1000);
    const open = findOpenSurfaceIron(bot, freeCtx);
    assert.equal(open?.position?.x, 2, "1D open surface iron is visible before any ban");
    assert.equal(findSafeIronOre(bot, 32, {})?.position?.x, 2, "1D clean open surface iron is oreAccessible");
    const banCases = [
      ["blacklist", (s) => { s.memory.unreachableIronOres = { "2,44,0": Date.now() + 300000 }; }],
      ["_oreFailBan", (s) => { s._oreFailBan = { "2,44,0": Date.now() + 170000 }; }],
      ["_oreRouteBan", (s) => { s._oreRouteBan = { x: 2, y: 44, z: 0, radius: 8, until: Date.now() + 90000 }; }],
    ];
    for (const [label, apply] of banCases) {
      const w = openGatherWorld();
      const b = makeEquipBot(w, [0.5, 44, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }), item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 })]);
      const s = makeState(); apply(s);
      const ctx = equipCtx(s, T0 + 3000);
      const res = await ironTunnelBandStep(b, ctx);
      assert.notEqual(res?.reason, "mine-iron-ore", `1D ${label} ore must not be selected`);
      assert.equal(ctx.actions.some((a) => a.type === "dig" && a.x === 2 && a.y === 44 && a.z === 0), false, `1D ${label} ore is never dug`);
      assert.equal(b.inventory.items().find((it) => it.name === "iron_pickaxe").durabilityUsed, 0, `1D ${label} iron wear 0`);
    }
  }
  // 1A: a sealed dry pocket behind a single 1-block wall has no route from the open corridor.
  {
    const world = makeWorld("stone").fill(-10, 12, 18, 24, -10, 10, "stone");
    for (let x = -2; x <= 3; x += 1) for (let y = 20; y <= 21; y += 1) for (let z = -2; z <= 2; z += 1) world.set(x, y, z, "air");
    world.set(5, 20, 0, "air"); world.set(5, 21, 0, "air");
    world.set(6, 20, 0, "iron_ore");
    const bot = makeEquipBot(world, [0.5, 20, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 })]);
    assert.equal(findSafeIronOre(bot, 32, {}), null, "1A sealed-pocket iron_ore behind a 1-block wall must be rejected by findSafeIronOre (no route)");
  }
});

test("[QA-2] fullTripGather to 16 raw_iron with 1 coal and anti-hunger smelt fallback", async () => {
  // 2A: 8..13 raw_iron + 1 coal + an accessible ore -> mine first, never an 8-piece early smelt.
  for (const raw of [8, 10, 13]) {
    let bot = null;
    const world = openGatherWorld();
    bot = ironGatherBot(world, raw);
    const run = await runEquipStep(bot, {});
    assert.equal(run.result.reason, "mine-iron-ore", `2A raw=${raw} mines the next ore instead of smelting: ${run.result.reason}:${run.result.message}`);
    assert.equal(run.actions.some((a) => a.type === "smelt"), false, `2A raw=${raw} no early smelt batch`);
    assert.equal(countInv(bot, "raw_iron"), raw + 1, `2A raw=${raw} raw_iron rose by one`);
    assert.equal(bot.inventory.items().find((it) => it.name === "iron_pickaxe").durabilityUsed, 0, `2A raw=${raw} iron_pickaxe wear 0`);
  }
  // 2B: no reachable ore / route-banned ore at 8..13 raw -> smelt the batch immediately (no 16th-ore hang).
  for (const raw of [8, 13]) {
    const world = makeWorld("stone"); world.set(0, 44, 0, "air"); world.set(0, 45, 0, "air"); world.set(1, 44, 2, "furnace");
    const bot = ironGatherBot(world, raw);
    const run = await runEquipStep(bot, {});
    const smelt = run.actions.find((a) => a.type === "smelt");
    assert.equal(run.result.reason, "smelt-iron", `2B raw=${raw} smelts when no ore is reachable: ${run.result.reason}:${run.result.message}`);
    assert.ok(smelt && smelt.fuel === "coal" && smelt.count === 8, `2B raw=${raw} legal coal batch: ${JSON.stringify(smelt)}`);
    assert.equal(run.actions.some((a) => a.type === "mine" || a.type === "dig"), false, `2B raw=${raw} no mine attempt without an ore`);
  }
  {
    const world = openGatherWorld();
    world.set(1, 44, 2, "furnace");
    const bot = ironGatherBot(world, 12);
    const state = { _oreRouteBan: { x: 2, y: 44, z: 0, radius: 8, until: Date.now() + 90000 } };
    assert.equal(findSafeIronOre(bot, 32, state), null, "2B the route ban filters the only ore");
    const run = await runEquipStep(bot, state);
    assert.equal(run.result.reason, "smelt-iron", `2B route-banned ore smelts instead of hanging: ${run.result.reason}:${run.result.message}`);
    assert.ok(run.actions.some((a) => a.type === "smelt" && a.fuel === "coal" && a.count === 8), "2B batch is emitted when ore is route-banned");
  }
});

test("[QA-3] first refusal books the whole 26-connected vein, isolated vein stays selectable, no churn/iron wear", async () => {
  const world = makeWorld("air");
  for (let x = -3; x <= 15; x += 1) for (let z = -3; z <= 3; z += 1) world.set(x, 19, z, "stone");
  world.fill(9, 15, 18, 25, -2, 3, "stone");
  const vein = [[12, 20, 0], [11, 20, 0], [11, 19, 0], [12, 21, 0], [10, 20, 0]];
  for (const [x, y, z] of vein) world.set(x, y, z, "iron_ore");
  world.set(2, 20, 0, "iron_ore");
  const ironPick = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
  const bot = makeEquipBot(world, [0.5, 20, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }), ironPick], { noDig: true });
  const state = {};
  const ore = { name: "iron_ore", position: new Vec3(12, 20, 0) };
  const ctx = equipCtx(state, T0);
  const res = await mineOreStep(bot, ctx, ore, "iron-ore");
  assert.equal(res.status, "blocked", `3 first refusal blocked: ${res.status}:${res.message}`);
  assert.equal(res.reason, "iron-ore-unreachable", `3 first refusal reason: ${res.reason}`);
  assert.equal(ctx.actions.length, 0, "3 unreachable vein issues no dig/goto action");
  const now = Date.now();
  const mem = state.memory?.unreachableIronOres || {};
  for (const [x, y, z] of vein) {
    const ttl = (Number(mem[`${x},${y},${z}`]) || 0) - now;
    assert.ok(ttl > 290000 && ttl <= 300500, `3 vein cell ${x},${y},${z} is blacklisted for 300000ms (got ${ttl})`);
  }
  assert.equal(vein.some(([x, y, z]) => Number(state._oreFailBan?.[`${x},${y},${z}`]) > now), true, `3 first failed vein cell banOreFailCell is recorded: ${JSON.stringify(state._oreFailBan)}`);
  assert.equal(state._oreRouteFail?.n, 1, `3 first refusal noteOreRouteFailure increments once: ${JSON.stringify(state._oreRouteFail)}`);
  const isolated = findSafeIronOre(bot, 32, state);
  assert.equal(isolated?.position?.x, 2, `3 isolated vein stays selectable: ${JSON.stringify(isolated?.position)}`);
  // A short series of refusals never re-selects booked cells or causes relocation churn.
  const blockedKeys = new Set(vein.map(([x, y, z]) => `${x},${y},${z}`));
  for (let i = 0; i < 4; i += 1) {
    const c = equipCtx(state, T0 + 1000 + i * 1000);
    const r = await mineOreStep(bot, c, { name: "iron_ore", position: new Vec3(12, 20, 0) }, "iron-ore");
    assert.equal(r.reason, "iron-ore-unreachable");
    assert.equal(c.actions.some((a) => /relocate-iron-band/.test(String(a.message || ""))), false, "3 no relocate-iron-band churn action");
    assert.equal(c.actions.filter((a) => a.type === "goto" && blockedKeys.has(`${a.x},${a.y},${a.z}`)).length, 0, "3 booked vein never gets a goto");
    assert.equal(ironPick.durabilityUsed, 0, "3 iron_pickaxe wear stays 0 across refusal series");
  }
  assert.equal(findSafeIronOre(bot, 32, state)?.position?.x, 2, "3 isolated vein remains selectable after the series");
});

test("[QA-4] flat non-ascending trail abandons to dry 1x2 stair on the same tick; rising trail is kept", async () => {
  // 4A: scenario #19F trail y=20 -> y=20 over >= 2 steps, budget max 2.
  {
    const world = makeWorld("stone");
    for (let x = 0; x <= 2; x += 1) { world.set(x, 19, 0, "stone"); world.set(x, 20, 0, "air"); world.set(x, 21, 0, "air"); }
    // dry 1x2 stair west from x=0: solid step at y=20, open y=21..23 and head above
    world.set(-1, 20, 0, "stone"); world.set(-1, 21, 0, "air"); world.set(-1, 22, 0, "air"); world.set(-1, 23, 0, "air");
    world.set(0, 22, 0, "air");
    world.set(-1, 24, 0, "stone"); world.set(0, 24, 0, "stone");
    const trail = [{ x: 0, y: 20, z: 0 }, { x: 1, y: 20, z: 0 }, { x: 2, y: 20, z: 0 }];
    const stone = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
    const bot = makeEquipBot(world, [2.5, 20, 0.5], [stone, iron], { held: stone });
    const gotoBudget = { max: 2, count: 0 };
    const actions = [];
    const state = {
      memory: { ironTunnel: { trail } },
      _portalAscentDir: 2,
      _portalAscentColumn: { x: -5, y: 20, z: 0 },
      _portalAscentMemory: { planIndex: 0, plan: "trail" },
    };
    const ctx = equipCtx(state, T0);
    ctx.gotoBudget = gotoBudget;
    ctx.executeAction = async (_b, action) => {
      actions.push(action);
      if (action.type === "goto") { bot.entity.position = new Vec3(Number(action.x), Number(action.y), Number(action.z)); return { ok: true, message: "went" }; }
      return { ok: true, message: `${action.type} ok` };
    };
    const res = await ascendToSurface(bot, ctx, 8, { gotoBudget });
    const mem = state._portalAscentMemory;
    assert.equal(mem.trailAbandoned, true, `4A flat multi-step trail sets trailAbandoned: ${JSON.stringify(mem)}`);
    assert.equal(mem.plan, "stair", `4A flat trail switches plan to stair: ${JSON.stringify(mem)}`);
    assert.ok(gotoBudget.count <= 2, `4A gotoBudget <= 2: ${gotoBudget.count}`);
    const stairGoto = actions.find((a) => a.type === "goto" && a.y >= 21);
    assert.ok(stairGoto, `4A same-tick dry 1x2 stair step after flat trail abandon: ${JSON.stringify(actions)} res=${JSON.stringify(res)}`);
    assert.equal(bot.digs.some((d) => d.held === "iron_pickaxe"), false, "4A iron_pickaxe is never used");
    assert.equal(iron.durabilityUsed, 0, "4A iron_pickaxe wear 0");
  }
  // 4B: a genuinely rising trail (delta y >= 1 per step) must not be abandoned.
  {
    const world = makeWorld("stone");
    world.set(2, 19, 0, "stone"); world.set(2, 20, 0, "air"); world.set(2, 21, 0, "air");
    world.set(1, 20, 0, "stone"); world.set(1, 21, 0, "air"); world.set(1, 22, 0, "air");
    world.set(0, 21, 0, "stone"); world.set(0, 22, 0, "air"); world.set(0, 23, 0, "air");
    const trail = [{ x: 0, y: 22, z: 0 }, { x: 1, y: 21, z: 0 }, { x: 2, y: 20, z: 0 }];
    const pick = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const bot = makeEquipBot(world, [2.5, 20, 0.5], [pick], { held: pick });
    const gotoBudget = { max: 2, count: 0 };
    const actions = [];
    const state = {
      memory: { ironTunnel: { trail } },
      _portalAscentDir: 0,
      _portalAscentColumn: { x: 5, y: 22, z: 0 },
      _portalAscentMemory: { planIndex: 0, plan: "trail" },
    };
    const ctx = equipCtx(state, T0);
    ctx.gotoBudget = gotoBudget;
    ctx.executeAction = async (_b, action) => {
      actions.push(action);
      if (action.type === "goto") { bot.entity.position = new Vec3(Number(action.x), Number(action.y), Number(action.z)); return { ok: true, message: "went" }; }
      return { ok: true, message: `${action.type} ok` };
    };
    const res = await ascendToSurface(bot, ctx, 1, { gotoBudget });
    assert.equal(state._portalAscentMemory.trailAbandoned, false, `4B rising trail is not abandoned: ${JSON.stringify(state._portalAscentMemory)}`);
    assert.equal(res.moved, true, `4B rising trail returns moved: ${JSON.stringify(res)}`);
    assert.match(String(res.message || ""), /returned 2 trail steps/, `4B two rising trail steps walked: ${res.message}`);
    assert.ok(gotoBudget.count <= 2, `4B gotoBudget <= 2: ${gotoBudget.count}`);
  }
});

test("[QA-5] m2b4 M2/M4 + water cap non-regression: resets, overhead gravel rejection, no water dig", async () => {
  // m2b4 M2: skyExit and rotateSupplyClimb clear every trail guard field.
  const poison = () => ({ planIndex: 2, plan: "stair", trailAbandoned: true, trailRollbacks: 3, trailLastIndex: 7, trailSeen: [1, 2], trailAnchorY: 10, stuckDigY: 12, stuckDigCount: 2, exhausted: true, noProgress: 5, blockedStreak: 3 });
  {
    const skyWorld = makeWorld("air"); skyWorld.set(0, 42, 0, "air", { skyLight: 15 });
    const skyBot = makeEquipBot(skyWorld, [0.5, 40, 0.5]);
    const skyState = { _portalAscentMemory: poison() };
    const skyRes = await ascendToSurface(skyBot, equipCtx(skyState, T0), 1);
    assert.equal(skyRes.ok, true, "5 skyExit ascent ok");
    const m = skyState._portalAscentMemory;
    assert.equal(m.trailAbandoned, false, "5 skyExit resets trailAbandoned");
    assert.equal(m.trailRollbacks, 0, "5 skyExit resets trailRollbacks");
    assert.equal(m.exhausted, false, "5 skyExit resets exhausted");
    assert.equal(m.plan, "trail", "5 next climb restarts on trail plan");
    const rotWorld = makeWorld("air");
    const rotBot = makeEquipBot(rotWorld, [0.5, 30, 0.5]);
    const rotState = { _portalAscentMemory: poison(), _supplyClimbDir: 0 };
    rotateSupplyClimb(rotState, rotBot);
    const rm = rotState._portalAscentMemory;
    assert.equal(rm.trailAbandoned, false, "5 rotateSupplyClimb resets trailAbandoned");
    assert.equal(rm.plan, "column", "5 rotateSupplyClimb starts the column plan");
    assert.equal(rm.planIndex, 1, "5 rotateSupplyClimb planIndex 1");
  }
  // m2b4 M4: a stone lid at feet.y+3 with gravel at feet.y+4..5 rejects the stair and never digs.
  {
    const world = makeWorld("air");
    world.set(0, 30, 0, "stone");
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      world.set(dx, 21, dz, "air"); world.set(dx, 22, dz, "air"); world.set(dx, 23, dz, "stone"); world.set(dx, 24, dz, "gravel"); world.set(dx, 25, dz, "gravel");
    }
    const pick = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const bot = makeEquipBot(world, [0.5, 20, 0.5], [pick], { held: pick });
    const state = {
      _portalAscentDir: 0, _portalAscentMemory: { planIndex: 2, plan: "stair" }, _portalAscentColumn: { x: 0, y: 20, z: 0 },
      _portalAscentDryEdge: { at: Date.now(), x: 0, z: 0, target: null },
    };
    const actions = [];
    const ctx = equipCtx(state, T0);
    ctx.executeAction = async (_b, action) => { actions.push(action); return { ok: false, message: "no action expected" }; };
    await ascendToSurface(bot, ctx, 1, { gotoBudget: { max: 0, count: 0 } });
    assert.equal(actions.length, 0, `5 M4 overhead-gravel stair performs no action: ${JSON.stringify(actions)}`);
    assert.equal(world.get(1, 24, 0)?.name, "gravel", "5 M4 gravel above cell(3) is never dug");
    assert.equal(state._portalAscentMemory.trailAbandoned === false || state._portalAscentMemory.trailAbandoned === undefined, true, "5 M4 does not abandon on a rejected stair");
  }
  // Flat trail -> stair transition still rejects gravel over the new stair's cell(3).
  {
    const world = makeWorld("stone");
    for (let x = 0; x <= 2; x += 1) { world.set(x, 19, 0, "stone"); world.set(x, 20, 0, "air"); world.set(x, 21, 0, "air"); }
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      world.set(dx, 20, dz, "stone"); world.set(dx, 21, dz, "air"); world.set(dx, 22, dz, "air");
      world.set(dx, 23, dz, "stone"); world.set(dx, 24, dz, "gravel"); world.set(dx, 25, dz, "gravel");
    }
    world.set(0, 22, 0, "air"); world.set(0, 23, 0, "stone"); world.set(0, 24, 0, "gravel"); world.set(0, 25, 0, "gravel");
    const trail = [{ x: 0, y: 20, z: 0 }, { x: 1, y: 20, z: 0 }, { x: 2, y: 20, z: 0 }];
    const pick = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const bot = makeEquipBot(world, [2.5, 20, 0.5], [pick], { held: pick });
    const gotoBudget = { max: 3, count: 0 };
    const actions = [];
    const state = { memory: { ironTunnel: { trail } }, _portalAscentDir: 2, _portalAscentColumn: { x: -5, y: 20, z: 0 }, _portalAscentMemory: { planIndex: 0, plan: "trail" } };
    const ctx = equipCtx(state, T0);
    ctx.gotoBudget = gotoBudget;
    ctx.executeAction = async (_b, action) => {
      actions.push(action);
      if (action.type === "goto") { bot.entity.position = new Vec3(Number(action.x), Number(action.y), Number(action.z)); return { ok: true, message: "went" }; }
      return { ok: true, message: `${action.type} ok` };
    };
    await ascendToSurface(bot, ctx, 2, { gotoBudget });
    assert.equal(bot.digs.some((d) => d.x === -1 && (d.y === 24 || d.y === 25)), false, "5 transition never digs overhead gravel");
    assert.equal(actions.some((a) => a.type === "goto" && a.y >= 21), false, "5 transition refuses a stair under gravel");
    assert.equal(state._portalAscentMemory.trailAbandoned, true, "5 flat trail still abandons to the stair plan");
  }
  // Water cap: a wet 1x2 stair face is never dug.
  {
    const world = makeWorld("stone");
    world.set(0, 20, 0, "air"); world.set(0, 21, 0, "air"); world.set(0, 19, 0, "stone"); world.set(0, 22, 0, "air"); world.set(0, 23, 0, "air");
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      world.set(dx, 20, dz, "water"); world.set(dx, 21, dz, "water"); world.set(dx, 22, dz, "air"); world.set(dx, 23, dz, "air"); world.set(dx, 24, dz, "air");
    }
    const pick = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const bot = makeEquipBot(world, [0.5, 20, 0.5], [pick], { held: pick });
    const state = { _portalAscentDir: 0, _portalAscentMemory: { planIndex: 2, plan: "stair" }, _portalAscentColumn: { x: 0, y: 20, z: 0 }, _portalAscentDryEdge: { at: Date.now(), x: 0, z: 0, target: null } };
    const actions = [];
    const ctx = equipCtx(state, T0);
    ctx.executeAction = async (_b, action) => { actions.push(action); return { ok: false, message: "no water action expected" }; };
    await ascendToSurface(bot, ctx, 1, { gotoBudget: { max: 0, count: 0 } });
    assert.equal(bot.digs.length, 0, `5 water protection never digs a wet face: ${JSON.stringify(bot.digs)}`);
    assert.equal(actions.length, 0, `5 water protection performs no action: ${JSON.stringify(actions)}`);
    assert.equal(world.get(1, 20, 0)?.name, "water", "5 water cell stays water");
  }
});

test("[QA-6] hygiene and contracts: warnings 0, listener leaks 0, no hardcoded coords in src diff, iron wear 0", async () => {
  // Zero listener leaks through a real equipmentStep beat.
  {
    let bot = null;
    const world = openGatherWorld();
    bot = ironGatherBot(world, 12);
    const before = bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0);
    const run = await runEquipStep(bot, {});
    const after = bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0);
    assert.equal(after, before, `6 no listener leak after equipmentStep (${before} -> ${after})`);
    assert.equal(bot.listenerCount("entityEffect") + bot.listenerCount("entityEffectEnd"), 0, "6 tracker listeners detached");
    assert.equal(run.result.reason, "mine-iron-ore", "6 QA-2 beat ran through the real engine");
    assert.equal(bot.inventory.items().find((it) => it.name === "iron_pickaxe").durabilityUsed, 0, "6 iron_pickaxe wear 0");
  }
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `6 MaxListenersExceededWarning must be 0: ${warnings.join(",")}`);
  const diff = spawnSync("git", ["diff", "e2a307d", "3dc2e0c", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(diff.status, 0, "6 git diff e2a307d 3dc2e0c readable");
  const added = diff.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b\d+,\d+,\d+\b/.test(l)).length, 0, "6 no hardcoded coordinates in the m2b7 src diff");
  const dirty = spawnSync("git", ["diff", "--name-only", "3dc2e0c", "532af34", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(dirty.stdout.trim(), "", "6 agent/src is unchanged vs 3dc2e0c");
}); });
