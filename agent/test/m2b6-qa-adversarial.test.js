// m2b6 independent adversarial QA for commit 5e1332f (equipment.js + lava-mold.js).
// Strictly additive: live engine calls, synthetic worlds, no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { Vec3 } from "vec3";
import { executeLavaMoldStep, moldGeometry, MOLD_RING_UV, MOLD_INTERIOR_UV } from "../src/stages/overworld/lava-mold.js";
import { equipmentStep, ironTunnelBandStep, mineOreStep, findSafeIronOre, findSafeCoalOre, computeIronAndFuelPlan } from "../src/stages/nether/equipment.js";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";

const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const PROTECTED = new Set([...MOLD_RING_UV, ...MOLD_INTERIOR_UV].map(([u, v]) => `${u},${v}`));
const T0 = 2_000_000_000_000;
const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");

function item(name, count = 1, extra = {}) { return { name, count, type: 1, slot: -1, metadata: 0, nbt: null, enchants: [], durabilityUsed: 0, ...extra }; }
function makeWorld(defaultName = "air") {
  const blocks = new Map();
  const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const mk = (name, x, y, z) => ({ name, boundingBox: AIR_RE.test(name) || FLUID_RE.test(name) || /^(fire|soul_fire)$/.test(name) ? "empty" : "block", position: new Vec3(x, y, z), skyLight: 0 });
  const world = {
    blocks,
    set(x, y, z, name) { x = Math.floor(x); y = Math.floor(y); z = Math.floor(z); blocks.set(key(x, y, z), name === null ? null : mk(name, x, y, z)); return world; },
    get(x, y, z) { x = Math.floor(x); y = Math.floor(y); z = Math.floor(z); const k = key(x, y, z); if (blocks.has(k)) return blocks.get(k); return defaultName === null ? null : mk(defaultName, x, y, z); },
    blockAt(p) { return world.get(p.x, p.y, p.z); },
    fill(x0, x1, y0, y1, z0, z1, name) { for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) world.set(x, y, z, name); return world; },
    raycast(from, dir, range) {
      const len = Math.hypot(Number(dir.x), Number(dir.y), Number(dir.z));
      if (!(len > 0)) return null;
      const dx = Number(dir.x) / len, dy = Number(dir.y) / len, dz = Number(dir.z) / len;
      let prev = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
      for (let t = 0.02; t <= range + 1e-9; t += 0.02) {
        const x = from.x + dx * t, y = from.y + dy * t, z = from.z + dz * t;
        const cur = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
        if (cur.x === prev.x && cur.y === prev.y && cur.z === prev.z) continue;
        const b = world.get(cur.x, cur.y, cur.z);
        if (b?.boundingBox === "block") {
          let face = 1;
          if (cur.y < prev.y) face = 1; else if (cur.y > prev.y) face = 0;
          else if (cur.z < prev.z) face = 3; else if (cur.z > prev.z) face = 2;
          else if (cur.x < prev.x) face = 5; else if (cur.x > prev.x) face = 4;
          return { position: new Vec3(cur.x, cur.y, cur.z), face, intersect: new Vec3(x, y, z) };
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
  if (!opts.noDig) bot.dig = async (block) => { const p = block.position; world.set(p.x, p.y, p.z, "air"); if (opts.onDig) await opts.onDig(block); };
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
        bot.entity.position.set(Number(action.x) + 0.5, Number(action.y), Number(action.z) + 0.5);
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
function baseMemory() { return { dirIndex: 0, lastDirIndex: null, distance: 0, rotations: 0, targetY: 16, visited: {}, caveBlocked: {}, visitedCaves: {}, caveCooldownUntil: 0, lastCaveSeek: null, trail: [], junkDrop: null, hazardCells: {}, surfaceBans: {}, surfaceRelocateCooldownUntil: 0, bypassCooldownUntil: 0, moveFailures: {} }; }
function aquiferMemory(center, now, over = {}) { return { center: { x: center.x, y: center.y, z: center.z, at: now - 5000 }, radius: 16, until: 0, lowAir: 0, banned: 0, relocations: 0, escalatedAt: 0, x: center.x, y: center.y, z: center.z, escapeY: center.y + 10, oldCells: {}, bannedSeen: {}, ...over }; }

function makeMoldBot(world, pos, items = []) {
  const bot = new EventEmitter();
  const p = { x: pos[0], y: pos[1], z: pos[2] };
  const controls = { forward: false, jump: false };
  const lookDir = { x: 0, y: 0, z: 1 };
  const stats = { hazards: [], sleeps: [] };
  const solid = (b) => !!b && b.boundingBox === "block" && !FLUID_RE.test(b.name) && !HOT_RE.test(b.name);
  bot.entity = { position: p, eyeHeight: 1.62, isValid: true }; bot.entities = {}; bot.health = 20;
  bot.inventory = { slots: [], items: () => items }; bot.heldItem = null;
  bot.blockAt = (v) => world.blockAt(v);
  bot.world = { raycast: (from, dir, range) => world.raycast(from, dir, range) };
  bot.lookAt = async (point) => { const dx = Number(point.x) - p.x, dz = Number(point.z) - p.z; const h = Math.hypot(dx, dz) || 1; lookDir.x = dx / h; lookDir.z = dz / h; };
  bot.look = async (yaw) => { lookDir.x = -Math.sin(yaw); lookDir.z = -Math.cos(yaw); };
  bot.setControlState = (k, v) => { if (k in controls) controls[k] = !!v; };
  bot.clearControlStates = () => { controls.forward = false; controls.jump = false; };
  bot.dig = async (block) => { world.set(block.position.x, block.position.y, block.position.z, "air"); };
  bot.placeBlock = async () => {}; bot.equip = async () => true; bot.setQuickBarSlot = async () => {};
  bot.__mold = { controls, stats, lookDir, advance(ms) {
    stats.sleeps.push(Number(ms) || 0);
    if (!controls.forward) return;
    let dist = 4.317 * (Number(ms) || 0) / 1000;
    while (dist > 1e-6) {
      const step = Math.min(0.05, dist); dist -= step;
      const nx = p.x + lookDir.x * step, nz = p.z + lookDir.z * step;
      const fy = Math.floor(p.y + 1e-6), cx = Math.floor(nx), cz = Math.floor(nz);
      const foot = world.get(cx, fy, cz), head = world.get(cx, fy + 1, cz);
      if (solid(foot) || solid(head)) { if (controls.jump && solid(foot) && !solid(head) && !solid(world.get(cx, fy + 2, cz))) p.y = fy + 1; else break; }
      const floor = world.get(cx, fy - 1, cz);
      if (!solid(floor)) {
        let drop = 0; while (drop < 6 && !solid(world.get(cx, fy - 1 - drop, cz))) drop += 1;
        if (drop >= 2) stats.hazards.push({ type: "pit", x: cx, y: fy, z: cz });
        if (drop >= 6) break;
        p.x = nx; p.z = nz; p.y = fy - drop; continue;
      }
      for (const nm of [foot?.name, head?.name]) {
        const type = FLUID_RE.test(nm || "") ? (/lava/.test(nm) ? "lava" : "water") : HOT_RE.test(nm || "") ? "hot" : null;
        if (type) stats.hazards.push({ type, x: cx, y: fy, z: cz });
      }
      p.x = nx; p.z = nz;
    }
  } };
  return bot;
}
function moldState(ox, oy, oz, sources = []) {
  return { _lavaMold: {
    v: 2, ox, oy, oz, axis: "x", front: 1,
    pool: { key: "qa-pool", sources: sources.map((s) => ({ x: s.x, y: s.y, z: s.z })), count: sources.length },
    steps: [{ t: "prep" }, { t: "build", what: "stair" }, { t: "build", what: "wall" }, { t: "clean" }, { t: "ready" }, { t: "light" }],
    i: 2, sub: 0, wet: 0, pit: 0, scooped: [], placed: [], fireTries: 0, lit: false,
  } };
}
function moldCtx(state, executeAction, opts = {}) {
  const actions = [];
  const ctx = { state, log: () => {}, gotoBudget: { count: 0, max: 2 }, executeAction: async (bot, action) => { actions.push(action); return await executeAction(bot, action); }, moldSleep: opts.moldSleep };
  ctx.actions = actions; return ctx;
}
function moldUV(geom, x, y, z) { const dx = Math.floor(x) - geom.ox, dy = Math.floor(y) - geom.oy, dz = Math.floor(z) - geom.oz; return geom.axis === "z" ? { u: dz, v: dy, w: dx * geom.front } : { u: dx, v: dy, w: dz * geom.front }; }
function baseMoldWorld(targetU) {
  const world = makeWorld("air");
  world.fill(-4, 7, 19, 19, 0, 2, "stone");
  for (let u = 0; u < targetU; u += 1) world.set(u, 20, -1, "stone");
  world.set(targetU, 20, -2, "stone");
  return world;
}
async function runMoldBeat(world, botPos, state, hook) {
  const bot = makeMoldBot(world, botPos);
  const ctx = moldCtx(state, hook, { moldSleep: bot.__mold.advance });
  const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
  return { res, bot, ctx };
}

describe("m2b6-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] fast direct step <=4m rejects lava/water/pit/wall and clean stand is reached fast", async () => {
  const traps = [
    ["lava", (w) => w.set(2, 20, 0, "lava")],
    ["water", (w) => w.set(2, 20, 0, "water")],
    ["pit", (w) => { w.set(2, 19, 0, "air"); w.set(2, 18, 0, "air"); w.set(2, 17, 0, "stone"); }],
    ["wall", (w) => { w.set(2, 20, 0, "stone"); w.set(2, 21, 0, "stone"); }],
  ];
  const crossed = [];
  for (const [label, trap] of traps) {
    const world = baseMoldWorld(0); trap(world);
    const state = moldState(0, 20, 0);
    const { res, bot, ctx } = await runMoldBeat(world, [4.5, 20, 0.5], state, async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }));
    const hazards = [...new Set(bot.__mold.stats.hazards.map((h) => h.type))];
    if (label === "wall") {
      assert.equal(hazards.length, 0, "wall trap must not put the body into the wall");
      assert.ok(bot.entity.position.x > 2.1, `body stopped before the two-block wall (x=${bot.entity.position.x})`);
      assert.ok(ctx.actions.filter((a) => a.type === "goto").length >= 2, "wall fallback must try A*/alt stand");
    } else if (hazards.length) crossed.push(`${label}:${hazards.join(",")}`);
    assert.notEqual(res?.ok, undefined, `${label}: real engine returned`);
  }
  assert.equal(crossed.length, 0, `direct <=4m step traversed hazard traps: ${crossed.join(" | ")}`);
  const world = baseMoldWorld(0), state = moldState(0, 20, 0);
  const { bot, ctx } = await runMoldBeat(world, [4.5, 20, 0.5], state, async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }));
  const p = bot.entity.position;
  assert.equal(bot.__mold.stats.hazards.length, 0, "clean direct step crosses no hazard");
  assert.ok(Math.hypot(p.x - 0.5, p.z - 0.5) <= 0.36 && Math.abs(p.y - 20) <= 0.01, `clean direct step reaches stance: ${p.x},${p.y},${p.z}`);
  assert.equal(ctx.actions.filter((a) => a.type === "goto").length, 1, "clean direct step issues no second pathfinder goto");
  assert.ok(bot.__mold.stats.sleeps.reduce((a, b) => a + b, 0) <= 900, "manual step bounded to <=2 pulses");
});

test("[QA-2] 25s work-stand TTL, timeout cap <=4500ms, protected skip, all-banned bounded bounce", async () => {
  const realNow = Date.now; let now = T0; Date.now = () => now;
  try {
    const world = baseMoldWorld(3); world.fill(16, 16, 19, 19, 0, 0, "stone");
    const state = moldState(0, 20, 0); state._lavaMold.entry = { x: 16.5, y: 20, z: 0.5, tol: 1.0 };
    const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
    const bot = makeMoldBot(world, [16.5, 20, 0.5], [iron]);
    let calls = 0;
    const ctx = moldCtx(state, async (_b, action) => {
      calls += 1;
      if (calls === 1) return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
      bot.entity.position.x = action.x; bot.entity.position.y = action.y; bot.entity.position.z = action.z;
      return { ok: true, message: "went" };
    }, { moldSleep: bot.__mold.advance });
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    const gotos = ctx.actions.filter((a) => a.type === "goto");
    assert.ok(gotos.length <= 2 && ctx.gotoBudget.count <= 2, `gotoBudget <=2: gotos=${gotos.length} budget=${ctx.gotoBudget.count}`);
    assert.ok(gotos.every((g) => Number(g.timeoutMs) <= 4500), `timeouts capped <=4500ms: ${gotos.map((g) => g.timeoutMs)}`);
    assert.equal(gotos[0].timeoutMs, 4500, "far work-stand uses the 4500ms cap");
    const firstCell = [Math.floor(gotos[0].x), Math.floor(gotos[0].y), Math.floor(gotos[0].z)].join(",");
    const bans = state._lavaScoopBan || {};
    assert.equal(Number(bans[`workstand:${firstCell}`]), T0 + 25000, `first stand 25s TTL ban: ${JSON.stringify(bans)}`);
    assert.equal(gotos.length, 2, "second dry stand switch attempted");
    const geom = moldGeometry(state._lavaMold);
    const alt = { x: Math.floor(gotos[1].x), y: Math.floor(gotos[1].y), z: Math.floor(gotos[1].z) };
    const uv = moldUV(geom, alt.x, alt.y, alt.z);
    assert.equal(uv.w === 0 && PROTECTED.has(`${uv.u},${uv.v}`), false, `alt stand is outside POUR/INTERIOR/WATER_CHANNEL: ${JSON.stringify(uv)}`);
    assert.ok(!FLUID_RE.test(world.get(alt.x, alt.y - 1, alt.z).name) && !FLUID_RE.test(world.get(alt.x, alt.y, alt.z).name) && !FLUID_RE.test(world.get(alt.x, alt.y + 1, alt.z).name), "alt stand has no water/lava under or at feet");
    assert.equal(state._moldSiteBans?.["0,20,0"], undefined, "site is not banned on the first timeout");
    assert.ok(state._lavaMold, "site preserved for the retry");
    assert.equal(iron.durabilityUsed, 0, "iron_pickaxe wear 0");
    assert.notEqual(res?.ok, false, `beat did not fail: ${res?.message}`);
    // 2B: every candidate stand banned -> bounded beat, no 1st-strike site ban; after 25,001ms available.
    const stateB = moldState(0, 20, 0); stateB._lavaScoopBan = {};
    for (let u = -2; u <= 5; u += 1) for (let w = 0; w <= 2; w += 1) stateB._lavaScoopBan[`workstand:${u},20,${w}`] = now + 25000;
    const botB = makeMoldBot(world, [16.5, 20, 0.5]);
    let bGotos = 0;
    const ctxB = moldCtx(stateB, async (_b, action) => { bGotos += 1; botB.entity.position.x = action.x; botB.entity.position.y = action.y; botB.entity.position.z = action.z; return { ok: true, message: "went" }; }, { moldSleep: botB.__mold.advance });
    const resB = await executeLavaMoldStep(botB, ctxB, { sleep: async () => {} });
    assert.equal(ctxB.actions.length, 0, "all-banned beat performs no unbounded goto loop");
    assert.ok(stateB._lavaMold, "site not deleted/banned on first all-banned strike");
    assert.equal(stateB._moldSiteBans?.["0,20,0"], undefined, "site not banned after one refusal beat");
    assert.notEqual(resB?.ok, false, `refusal beat stays retryable: ${resB?.message}`);
    now += 25001;
    const resB2 = await executeLavaMoldStep(botB, ctxB, { sleep: async () => {} });
    assert.equal(bGotos, 1, `after 25,001ms a stand is selectable again (gotos=${bGotos})`);
    assert.notEqual(resB2?.ok, false, `post-expiry beat did not fail: ${resB2?.message}`);
  } finally { Date.now = realNow; }
});

test("[QA-3] _oreRouteBan 3 failures/8m/90s filters iron+coal+heading and forced relocate leaves sector", async () => {
  const realNow = Date.now; let now = T0; Date.now = () => now;
  try {
    const world = makeWorld("air").fill(-20, 20, 19, 19, -8, 12, "stone");
    for (const [x, z] of [[0, 7], [7, 7], [7, 0]]) world.set(x, 20, z, "iron_ore");
    const pick = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const bot = makeEquipBot(world, [0.5, 20, 0.5], [pick], { noDig: true });
    const state = { memory: { ironTunnel: baseMemory() } };
    const attempts = [[0, 7], [7, 7], [7, 0]];
    for (let i = 0; i < attempts.length; i += 1) {
      const [x, z] = attempts[i];
      const res = await mineOreStep(bot, equipCtx(state, now, { gotoFail: true }), { name: "iron_ore", position: new Vec3(x, 20, z) }, "iron-ore");
      assert.equal(res.status, "blocked", `failure ${i + 1} blocked: ${res.status}:${res.message}`);
      if (i < 2) { assert.equal(state._oreRouteBan, undefined, `no sector ban before 3rd failure (${i + 1})`); assert.equal(state._oreRouteFail?.n, i + 1, `failure counter ${i + 1}`); }
    }
    const ban = state._oreRouteBan;
    assert.ok(ban && ban.radius === 8 && ban.until - now === 90000, `3rd failure sets 8m/90s sector ban: ${JSON.stringify(ban)}`);
    assert.equal(state._oreRouteFail, null, "failure streak consumed by the ban");
    world.set(2, 20, 0, "iron_ore"); world.set(-3, 20, 0, "iron_ore"); world.set(2, 20, 1, "coal_ore"); world.set(-3, 20, 1, "coal_ore");
    const ironFar = findSafeIronOre(bot, 32, state);
    assert.ok(ironFar?.position && Math.hypot(ironFar.position.x - ban.x, ironFar.position.z - ban.z) >= 9, `findSafeIronOre filters the 8m sector: ${JSON.stringify(ironFar?.position)}`);
    world.set(-3, 20, 0, "air");
    assert.equal(findSafeIronOre(bot, 32, state), null, "only in-sector iron ore is rejected");
    const coalFar = findSafeCoalOre(bot, 32, state);
    assert.ok(coalFar?.position && Math.hypot(coalFar.position.x - ban.x, coalFar.position.z - ban.z) >= 9, `findSafeCoalOre filters the 8m sector: ${JSON.stringify(coalFar?.position)}`);
    for (const [x, z] of [[0, 7], [7, 7], [7, 0]]) world.set(x, 20, z, "air");
    world.set(-3, 20, 0, "iron_ore");
    // chooseLoadedOreHeading through the real ironTunnelBandStep heading bias
    const stateH = { memory: { ironTunnel: { ...baseMemory(), headingBiased: false, caveCooldownUntil: now + 1e9 } }, _oreRouteBan: { ...ban } };
    const ctxH = equipCtx(stateH, now, { gotoFail: true });
    await ironTunnelBandStep(bot, ctxH);
    assert.equal(stateH.memory.ironTunnel.headingSource, "loaded-veins", "heading uses loaded ore");
    assert.ok(ctxH.logs.some((l) => /heading biased W /.test(l)), `heading ignores banned near-east ore and picks W: ${ctxH.logs.join(" | ")}`);
    // forced relocate away from the banned east sector
    for (const [x, z] of [[2, 0], [-3, 0], [2, 1], [-3, 1]]) world.set(x, 20, z, "air");
    const bot2 = makeEquipBot(world, [0.5, 20, 0.5], [pick], { noDig: true });
    const stateF = { memory: { ironTunnel: { ...baseMemory(), headingBiased: true, caveCooldownUntil: now + 1e9, dirIndex: 1, lastDirIndex: 1 } }, _oreRouteBan: { ...ban } };
    stateF._forceTunnelRelocate = true;
    const startDist = Math.hypot(0.5 - ban.x, 0.5 - ban.z);
    const ctxF = equipCtx(stateF, now);
    await ironTunnelBandStep(bot2, ctxF);
    const firstGoto = ctxF.actions.find((a) => a.type === "goto");
    assert.ok(firstGoto && Number(firstGoto.x) < 0.5, `forced relocate heads west away from ban: ${JSON.stringify(firstGoto)}`);
    const endDist = Math.hypot(bot2.entity.position.x - ban.x, bot2.entity.position.z - ban.z);
    assert.ok(endDist > startDist, `forced relocate grows distance from cluster: ${startDist.toFixed(2)} -> ${endDist.toFixed(2)}`);
    // honest 90s expiry
    now += 90001; world.set(-3, 20, 0, "air"); world.set(2, 20, 0, "iron_ore");
    const after = findSafeIronOre(bot, 32, state);
    assert.ok(after?.position, "in-sector ore is selectable again after 90,001ms");
    assert.equal(state._oreRouteBan, undefined, "expired route ban is removed");
  } finally { Date.now = realNow; }
});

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
function armorGatherBot(world, rawIron, extraOpts = {}) {
  return makeEquipBot(world, [0.5, 44, 0.5], [
    item("raw_iron", rawIron), item("coal", 2),
    item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }),
    item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }),
    item("cooked_beef", 2),
  ], { offhand: item("shield"), ...extraOpts });
}

test("[QA-4] fullTripGather at y=44 mines the 14th raw_iron and smelts when none is available", async () => {
  // 4A: 13 raw_iron at y=44, 2 coal, an accessible dry iron_ore nearby -> mine before any smelt.
  {
    const world = makeWorld("stone");
    world.set(0, 44, 0, "air"); world.set(0, 45, 0, "air"); world.set(1, 44, 0, "air"); world.set(1, 45, 0, "air"); world.set(2, 45, 0, "air");
    world.set(2, 44, 0, "iron_ore");
    let bot; bot = armorGatherBot(world, 13, { onDig: () => addInv(bot, "raw_iron", 1) });
    const run = await runEquipStep(bot, {});
    assert.equal(run.result.status, "acted", `4A acted: ${run.result.status}:${run.result.reason}:${run.result.message}`);
    assert.equal(run.result.reason, "mine-iron-ore", `4A mines the 14th ore instead of smelting: ${run.result.reason}:${run.result.message}`);
    assert.equal(run.actions.some((a) => a.type === "smelt"), false, "no furnace batch starts at 13 raw while the 14th ore is reachable");
    assert.equal(world.get(2, 44, 0).name, "air", "the nearby iron_ore was mined");
    assert.equal(countInv(bot, "raw_iron"), 14, "the 14th raw_iron reached the bag");
    assert.equal(bot.listenerCount("entityEffect") + bot.listenerCount("entityEffectEnd"), 0, "tracker detached after the step");
    assert.equal(bot.inventory.items().find((it) => it.name === "iron_pickaxe").durabilityUsed, 0, "iron_pickaxe wear 0");
  }
  // 4B-1: 13 raw_iron at y=44 and NO reachable ore -> smelt must start (no hang waiting for 14).
  {
    const world = makeWorld("stone"); world.set(0, 44, 0, "air"); world.set(0, 45, 0, "air"); world.set(1, 44, 2, "furnace");
    const bot = armorGatherBot(world, 13);
    const run = await runEquipStep(bot, {});
    const smelt = run.actions.find((a) => a.type === "smelt");
    assert.equal(run.result.reason, "smelt-iron", `4B-1 smelts without a 14th ore: ${run.result.reason}:${run.result.message}`);
    assert.ok(smelt && smelt.fuel === "coal" && smelt.count === 8, `4B-1 legal coal batch runs: ${JSON.stringify(smelt)}`);
    assert.equal(countInv(bot, "raw_iron"), 5, "progress is real: 8 raw smelted, 5 remain");
  }
  // 4B-2: 12 raw_iron at y=44, the only ore is inside _oreRouteBan -> smelt progresses.
  {
    const world = makeWorld("stone"); world.set(0, 44, 0, "air"); world.set(0, 45, 0, "air"); world.set(1, 44, 2, "furnace"); world.set(2, 44, 0, "iron_ore");
    const bot = armorGatherBot(world, 12);
    assert.ok(findSafeIronOre(bot, 32, {})?.position, "the ore is visible without the route ban");
    const state = { _oreRouteBan: { x: 2, y: 44, z: 0, radius: 8, until: Date.now() + 90000 } };
    assert.equal(findSafeIronOre(bot, 32, state), null, "the route ban filters the only ore");
    const run = await runEquipStep(bot, state);
    assert.equal(run.result.reason, "smelt-iron", `4B-2 smelts when the only ore is route-banned: ${run.result.reason}:${run.result.message}`);
    assert.ok(run.actions.some((a) => a.type === "smelt" && a.fuel === "coal" && a.count === 8), "4B-2 batch is emitted when no ore is selectable");
    assert.equal(run.actions.some((a) => a.type === "mine" && a.x === 2 && a.y === 44 && a.z === 0), false, "no attempt on the banned ore");
  }
});

test("[QA-5] aquifer escape has no down-relocate, goes dry outward, skips old bans/water, holds budget<=2", async () => {
  const cx = 0, cy = 15, cz = 0;
  const world = makeWorld("air");
  world.fill(-3, 7, 15, 15, -3, 5, "stone"); world.fill(-3, 7, 18, 18, -3, 5, "stone");
  world.set(2, 18, 0, "gravel"); world.set(2, 16, 1, "water"); world.set(2, 17, 1, "water");
  const stone = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
  const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
  const bot = makeEquipBot(world, [2.5, 16, 0.5], [stone, iron]);
  const e = aquiferMemory({ x: cx, y: cy, z: cz }, T0, { escalatedAt: T0, until: T0 + 300000, oldCells: { "3,16,0": 1 } });
  const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e } } };
  const ctx = equipCtx(state, T0 + 1000);
  const res = await ironTunnelBandStep(bot, ctx);
  assert.equal(res.status, "acted", `QA-5 outward acted: ${JSON.stringify(res)}`);
  assert.equal(res.reason, "aquifer-escape");
  const m = /aquifer dry outward (\w+) to (-?\d+),(-?\d+),(-?\d+)/.exec(String(res.message || ""));
  assert.ok(m, `dry outward selected: ${res.message}`);
  const cell = { x: Number(m[2]), y: Number(m[3]), z: Number(m[4]) };
  assert.equal(cell.y, 16, "no down-relocate to the old y=15 aquifer floor");
  assert.equal(e.oldCells[`${cell.x},${cell.y},${cell.z}`], undefined, "outward cell is not an old aquifer-banned cell");
  assert.equal(cell.x, 1, "east old-ban cell skipped, west dry cell selected");
  assert.equal(cell.z, 0, "south water cell skipped");
  assert.equal(world.get(cell.x, cell.y, cell.z).name, "air", "foot cell is dry air");
  assert.equal(FLUID_RE.test(world.get(cell.x, cell.y - 1, cell.z).name), false, "floor is dry");
  assert.ok(ctx.gotoBudget.count <= 2, `gotoBudget<=2 in the escape beat: ${ctx.gotoBudget.count}`);
  assert.equal(ctx.actions.some((a) => /relocated iron band/.test(String(a.message || ""))), false, "no down/back relocate action");
  assert.equal(iron.durabilityUsed, 0, "iron_pickaxe wear 0");
  // aquifer-banned ascent contract: return the ascent refusal, do not fall through to outward.
  const world2 = makeWorld("air");
  world2.fill(-3, 7, 15, 15, -3, 5, "stone"); world2.fill(-3, 7, 18, 18, -3, 5, "stone"); world2.set(2, 18, 0, "air");
  const bot2 = makeEquipBot(world2, [2.5, 16, 0.5], [stone]);
  const e2 = aquiferMemory({ x: cx, y: cy, z: cz }, T0, { escalatedAt: T0, until: T0 + 300000, oldCells: { "2,17,-1": 1, "3,17,0": 1, "2,17,1": 1, "1,17,0": 1 } });
  const state2 = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: e2 } } };
  const ctx2 = equipCtx(state2, T0 + 1000);
  const res2 = await ironTunnelBandStep(bot2, ctx2);
  assert.match(String(res2?.message || ""), /aquifer-banned ascent cell/, `aquifer-banned ascent contract returned: ${res2?.message}`);
  assert.equal(res2.reason, "aquifer-escape");
  assert.equal(ctx2.actions.length, 0, "no outward move after an aquifer-banned ascent refusal");
  assert.equal(bot2.entity.position.x, 2.5, "bot did not move on the aquifer-banned contract");
  assert.equal(e2.oldCells[`${Math.floor(bot2.entity.position.x)},16,${Math.floor(bot2.entity.position.z)}`], undefined, "no old cell entered");
  assert.equal(stone.durabilityUsed, 0, "no dig on the contract refusal");
});

test("[QA-6] thresholds 3/4/2, shoreish rule, listener/warning hygiene, no hardcoded source coords", async () => {
  // LOWAIR=3
  {
    const world = makeWorld("air").fill(-5, 5, 10, 25, -5, 5, "stone"); world.fill(-1, 1, 15, 17, -1, 1, "water");
    const bot = makeEquipBot(world, [0.5, 15.5, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 })]);
    bot.setControlState = undefined; bot.look = undefined;
    const state = { memory: { ironTunnel: baseMemory() } };
    for (let tick = 1; tick <= 2; tick += 1) {
      await ironTunnelBandStep(bot, equipCtx(state, T0 + tick * 1000));
      const e = state.memory.ironTunnel._aquiferEscalate;
      assert.equal(e.lowAir, tick, `LOWAIR count ${tick}`);
      assert.ok(!e.escalatedAt, `no escalation before 3 low-air ticks (tick ${tick})`);
    }
    await ironTunnelBandStep(bot, equipCtx(state, T0 + 3000));
    const e = state.memory.ironTunnel._aquiferEscalate;
    assert.equal(e.lowAir, 3, "LOWAIR=3"); assert.equal(e.escalatedAt, T0 + 3000, "escalates exactly on the 3rd low-air beat"); assert.equal(e.until - e.escalatedAt, 300000, "zone TTL 300000");
  }
  // BANNED=4
  {
    const world = makeWorld("air").fill(-5, 5, 10, 25, -5, 5, "stone"); world.set(0, 15, 0, "air"); world.set(0, 16, 0, "air");
    const bot = makeEquipBot(world, [0.5, 15, 0.5], []);
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { banned: 0 }) } } };
    state._waterHazardCols = { "0,-1": T0, "1,0": T0, "0,1": T0 };
    await ironTunnelBandStep(bot, equipCtx(state, T0));
    let e = state.memory.ironTunnel._aquiferEscalate;
    assert.equal(e.banned, 3, "3 banned cells counted"); assert.ok(!e.escalatedAt, "no escalation at 3 banned cells");
    state._waterHazardCols["-1,0"] = T0 + 1000;
    await ironTunnelBandStep(bot, equipCtx(state, T0 + 1000));
    e = state.memory.ironTunnel._aquiferEscalate;
    assert.ok(e.banned >= 4, `BANNED=4 threshold reached: ${e.banned}`); assert.equal(e.escalatedAt, T0 + 1000, "escalates on the 4th banned cell beat"); assert.equal(e.until - e.escalatedAt, 300000);
  }
  // RELOCATE=2
  {
    const world = makeWorld("air").fill(-5, 5, 10, 25, -5, 5, "stone"); world.set(0, 15, 0, "air"); world.set(0, 16, 0, "air");
    const bot = makeEquipBot(world, [0.5, 15, 0.5], [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 })]);
    const state = { memory: { ironTunnel: { ...baseMemory(), _aquiferEscalate: aquiferMemory({ x: 0, y: 15, z: 0 }, T0, { lowAir: 0, banned: 0, relocations: 0 }) } } };
    for (let beat = 1; beat <= 2; beat += 1) {
      state._forceTunnelRelocate = true; state.memory._forceTunnelRelocate = true;
      await ironTunnelBandStep(bot, equipCtx(state, T0 + beat * 1000));
      const e = state.memory.ironTunnel._aquiferEscalate;
      assert.equal(e.relocations, beat, `RELOCATE count ${beat}`);
      if (beat === 1) assert.ok(!e.escalatedAt, "no escalation at 1 relocation");
      else { assert.equal(e.escalatedAt, T0 + 2000, "RELOCATE=2 escalation"); assert.equal(e.until - e.escalatedAt, 300000); }
    }
  }
  // shore/shoreish m2m6 rule: a shoreish work stand is not TTL-banned; 2-attempt rule remains in source.
  {
    const world = baseMoldWorld(3);
    const state = moldState(0, 20, 0, [{ x: 2, y: 19, z: 1 }]);
    const bot = makeMoldBot(world, [9.5, 20, 0.5]);
    const beforeListeners = bot.listenerCount("blockUpdate") + bot.listenerCount("move");
    const ctx = moldCtx(state, async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }), { moldSleep: bot.__mold.advance });
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(bot.listenerCount("blockUpdate") + bot.listenerCount("move"), beforeListeners, "no bot listener leak");
    assert.equal(state._lavaScoopBan?.["workstand:3,20,0"], undefined, "shoreish stance is not workstand-banned on timeout");
    assert.ok(state._lavaMold, "shoreish timeout keeps the site");
    assert.ok(ctx.actions.filter((a) => a.type === "goto").every((a) => Number(a.timeoutMs) <= 4500), "shoreish goto timeout capped <=4500");
    assert.notEqual(res?.ok, false, `shoreish timeout beat returned: ${res?.message}`);
    const src = fs.readFileSync(new URL("../src/stages/overworld/lava-mold.js", import.meta.url), "utf8");
    assert.match(src, /if \(n >= 2\) \{/, "m2m6 two-attempt shore rule remains");
  }
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning must be 0: ${warnings.join(",")}`);
  const diff = spawnSync("git", ["diff", "6def877", "5e1332f", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(diff.status, 0, "git diff 6def877 5e1332f readable");
  const added = diff.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b\d+,\d+,\d+\b/.test(l)).length, 0, "no hardcoded coordinates in the m2b6 src diff");
  const dirty = spawnSync("git", ["diff", "--name-only", "5e1332f", "9f7ac79", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(dirty.stdout.trim(), "", "agent/src is unchanged vs 5e1332f");
}); });
