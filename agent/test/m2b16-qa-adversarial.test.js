// m2b16 independent adversarial QA for commit dee9069 (equipment.js + goal-planner.js).
// Strictly additive: real engine exports, synthetic prismarine world (1.21.1), no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { collectSnapshot } from "../src/planner/snapshot.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import { createNetherExpeditionStage } from "../src/stages/nether/expedition.js";
import {
  ARMOR_SOFT_BAILOUT_BEATS,
  ARMOR_SOFT_BAILOUT_MS,
  ARMOR_SOFT_BYPASS_TTL_MS,
  digTunnelTarget,
  equipmentDeficits,
  equipmentStep,
  guardedDig,
  portalSupplyDeficits,
} from "../src/stages/nether/equipment.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const ST = (n) => registry.blocksByName[n].defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const T0 = 2_000_000_000_000;
const EMPTY_RE = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column)$/;
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");

function item(name, count = 1, extra = {}) {
  return { name, count, type: 1, slot: -1, metadata: 0, nbt: null, enchants: [], durabilityUsed: 0, ...extra };
}
function newWorld() {
  const aw = new World(null, null);
  for (let cx = -1; cx <= 1; cx += 1) for (let cz = -1; cz <= 1; cz += 1) {
    aw.setLoadedColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  }
  return aw.sync;
}
function blockObject(world, x, y, z) {
  const pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
  let id;
  try { id = world.getBlockStateId(pos); } catch { return null; }
  const b = registry.blocksByStateId[id] || registry.blocksByStateId[0];
  return { name: b.name, boundingBox: EMPTY_RE.test(b.name) ? "empty" : "block", position: pos, skyLight: 0 };
}
function worldFixture() {
  const world = newWorld(), placed = [];
  const set = (x, y, z, name) => {
    const pos = [Math.floor(x), Math.floor(y), Math.floor(z)];
    world.setBlockStateId(new Vec3(...pos), ST(name));
    placed.push({ x: pos[0], y: pos[1], z: pos[2], name });
    return set;
  };
  const obj = (e) => ({ name: e.name, boundingBox: EMPTY_RE.test(e.name) ? "empty" : "block", position: new Vec3(e.x, e.y, e.z), skyLight: 0 });
  return { world, placed, set, obj };
}
function distance(bot, p) {
  const me = bot.entity.position;
  return Math.hypot(p.x + 0.5 - me.x, p.y + 0.5 - me.y, p.z + 0.5 - me.z);
}
function makeBot(fx, { position = [0.5, 19, 0.5], inventory = [], armor = {}, offhand = null, held = null, dimension = "minecraft:overworld", dig = true } = {}) {
  const bot = new EventEmitter();
  const slots = new Array(46).fill(null);
  let s = 9;
  for (const it of inventory) {
    while (s < 45 && slots[s]) s += 1;
    if (s >= 45) break;
    slots[s] = { ...it, slot: s };
    s += 1;
  }
  const armorSlot = { head: 5, torso: 6, legs: 7, feet: 8 };
  for (const [part, it] of Object.entries(armor)) if (it) slots[armorSlot[part]] = { ...it, slot: armorSlot[part] };
  if (offhand) slots[45] = { ...offhand, slot: 45 };
  bot.username = "qa";
  bot.entity = { id: 0, position: new Vec3(...position), velocity: new Vec3(0, 0, 0), effects: {}, isValid: true, yaw: 0, pitch: 0, eyeHeight: 1.62, height: 1.8, width: 0.6 };
  bot.entities = {}; bot.players = {}; bot.game = { dimension, minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 };
  bot.inventory = { slots, items() { return slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); } };
  bot.heldItem = held; bot.digs = []; bot.wear = 0;
  bot.blockAt = (p) => blockObject(fx.world, p.x, p.y, p.z);
  bot.findBlock = (o = {}) => {
    const max = Number(o.maxDistance ?? 16);
    let best = null, bestD = Infinity;
    for (const e of fx.placed) {
      const b = fx.obj(e);
      if (o.matching && !o.matching(b)) continue;
      const d = distance(bot, e);
      if (d <= max && d < bestD) { bestD = d; best = b; }
    }
    return best;
  };
  bot.findBlocks = (o = {}) => {
    const max = Number(o.maxDistance ?? 16), out = [];
    for (const e of fx.placed) {
      const b = fx.obj(e);
      if (o.matching && !o.matching(b)) continue;
      if (distance(bot, e) > max) continue;
      out.push(b.position);
      if (out.length >= (o.count || 64)) break;
    }
    return out;
  };
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  if (dig) bot.dig = async (b) => {
    bot.digs.push({ name: b?.name, held: bot.heldItem?.name });
    bot.wear += 1;
    if (bot.heldItem && bot.heldItem.durabilityUsed != null) bot.heldItem.durabilityUsed += 1;
  };
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { movements: { canDig: false }, setGoal() {}, goto: async () => {}, stop() {} };
  bot.registry = registry; bot.world = { raycast: () => null };
  return bot;
}
function makeCtx(bot, state, now = T0, { onAction = null } = {}) {
  const actions = [], logs = [];
  const ctx = {
    bot, state, now, control: null, token: null, mcData: { itemsByName: {}, blocksByName: {} },
    snapshot: collectSnapshot(bot, state), log: (line) => logs.push(String(line)),
    executeAction: async (b, action) => {
      actions.push(action);
      if (onAction) { const r = await onAction(b, action); if (r) return r; }
      if (action.type === "equip") {
        const it = b.inventory.items().find((entry) => entry.name === action.item);
        if (it) b.heldItem = it;
        return { ok: true, message: "equipped" };
      }
      return { ok: true, message: `${action.type} ok` };
    },
  };
  ctx.actions = actions; ctx.logs = logs;
  ctx.refreshSnapshot = () => collectSnapshot(bot, state);
  return ctx;
}
function setCount(bot, name, count) {
  for (const it of bot.inventory.items()) if (it.name === name) { it.count = count; return true; }
  return false;
}

describe("m2b16-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] tunnel tier-2 ores rotate without iron wear, stoneOnly blocks iron fallback, lock restored", async () => {
  for (const ore of ["gold_ore", "deepslate_gold_ore", "redstone_ore", "diamond_ore"]) {
    const fx = worldFixture();
    fx.set(0, 21, 0, ore);
    const stone = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
    const bot = makeBot(fx, { position: [0.5, 19, 0.5], inventory: [stone, iron], held: iron });
    bot._toolLock = true;
    const ctx = makeCtx(bot, {}, T0);
    const out = await digTunnelTarget(bot, ctx, { x: 0, y: 20, z: 0 }, {});
    assert.equal(out.ok, false, `1A ${ore}: not a successful dig: ${JSON.stringify(out)}`);
    assert.equal(out.reason, "no-dig", `1A ${ore}: rotated, not waiting: ${JSON.stringify(out)}`);
    assert.match(String(out.message), /iron-tier/, `1A ${ore}: explains the tier rotation: ${out.message}`);
    assert.equal(bot.digs.length, 0, `1A ${ore}: no block was cut`);
    assert.equal(bot.wear, 0, `1A ${ore}: zero dig attempts`);
    assert.equal(iron.durabilityUsed, 0, `1A ${ore}: iron_pickaxe wear stays 0`);
    assert.equal(String(out.message).includes("needs the stone_pickaxe in hand"), false, `1A ${ore}: no held-tool error`);
    assert.equal(bot._toolLock, true, `1A ${ore}: _toolLock restored`);
  }
  {
    const fx = worldFixture();
    fx.set(0, 21, 0, "gold_ore");
    const stone = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
    const bot = makeBot(fx, { position: [0.5, 19, 0.5], inventory: [stone, iron], held: iron });
    bot._toolLock = true;
    const ctx = makeCtx(bot, {}, T0, { onAction: () => { throw new Error("equip boom"); } });
    const out = await digTunnelTarget(bot, ctx, { x: 0, y: 20, z: 0 }, {});
    assert.equal(out.reason, "stone-pick-missing", `1A throw: tunnel turns away cleanly: ${JSON.stringify(out)}`);
    assert.equal(bot._toolLock, true, "1A throw: _toolLock restored in finally");
    assert.equal(iron.durabilityUsed, 0, "1A throw: iron_pickaxe never cut");
    assert.equal(bot.wear, 0, "1A throw: no dig attempt");
  }
  {
    const fx = worldFixture();
    fx.set(0, 20, 0, "stone");
    const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
    const bot = makeBot(fx, { position: [0.5, 19, 0.5], inventory: [iron], held: iron });
    const ctx = makeCtx(bot, {}, T0);
    const out = await guardedDig(bot, ctx, { x: 0, y: 20, z: 0 }, { stoneOnly: true });
    assert.equal(out.ok, false, `1B: blocked without stone pick: ${JSON.stringify(out)}`);
    assert.equal(out.reason, "stone-pick-missing", `1B: stoneOnly refuses the iron fallback: ${JSON.stringify(out)}`);
    assert.equal(bot.digs.length, 0, "1B: no dig executed");
    assert.equal(iron.durabilityUsed, 0, "1B: iron_pickaxe wear stays 0");
  }
});

function ironBankFixture(raw, now = T0) {
  const fx = worldFixture();
  fx.set(2, 44, 0, "furnace");
  const inv = [item("iron_ingot", 1), item("coal", 1), item("cooked_beef", 2)];
  if (raw > 0) inv.push(item("raw_iron", raw));
  const bot = makeBot(fx, { position: [0.5, 44, 0.5], inventory: inv, armor: { torso: item("iron_chestplate") }, offhand: item("shield") });
  const state = {};
  const ctx = makeCtx(bot, state, now);
  return { bot, ctx, state };
}
const smelts = (ctx) => ctx.actions.filter((a) => a.type === "smelt");

test("[QA-2] smelt starvation 5<6 holds 7 beats, starts on beat 8 or 45s, resets on progress, raw=0 is inert", async () => {
  const a = ironBankFixture(5);
  for (let beat = 1; beat <= 7; beat += 1) {
    a.ctx.snapshot = collectSnapshot(a.bot, a.state);
    const out = await equipmentStep(a.bot, a.ctx);
    assert.ok(out && typeof out === "object", `2A beat ${beat}: a stage result`);
    assert.equal(out.reason, "iron-pick-missing", `2A beat ${beat}: batching returned control to the miner: ${JSON.stringify(out)}`);
    assert.equal(smelts(a.ctx).length, 0, `2A beat ${beat}: no premature smelt`);
    assert.equal(a.state._ironBankWait?.beats, beat, `2A beat ${beat}: bank wait beat counter ${JSON.stringify(a.state._ironBankWait)}`);
    assert.equal(a.state._ironBankWait?.raw, 5, `2A beat ${beat}: raw banked 5`);
    assert.equal(a.state._ironBankWait?.start, 6, `2A beat ${beat}: minStart 6`);
  }
  a.ctx.snapshot = collectSnapshot(a.bot, a.state);
  const beat8 = await equipmentStep(a.bot, a.ctx);
  assert.equal(beat8.reason, "smelt-iron", `2A beat 8: smelt stage returned: ${JSON.stringify(beat8)}`);
  assert.equal(smelts(a.ctx).length, 1, "2A beat 8: the accumulated bank starts the smelt");
  assert.equal(smelts(a.ctx)[0].input, "raw_iron", "2A beat 8: raw_iron input");
  assert.equal(smelts(a.ctx)[0].count, 5, "2A beat 8: the whole 5-ore bank is smelted");

  const t = ironBankFixture(5);
  t.state._ironBankWait = { raw: 5, start: 6, since: T0 - 46000, beats: 1 };
  t.ctx.snapshot = collectSnapshot(t.bot, t.state);
  const timed = await equipmentStep(t.bot, t.ctx);
  assert.equal(timed.reason, "smelt-iron", `2A 46s: time branch starts the smelt: ${JSON.stringify(timed)}`);
  assert.equal(smelts(t.ctx).length, 1, "2A 46s: the time branch (>=45s) also starts the smelt");

  const r = ironBankFixture(4);
  for (let i = 0; i < 3; i += 1) { r.ctx.snapshot = collectSnapshot(r.bot, r.state); await equipmentStep(r.bot, r.ctx); }
  assert.equal(r.state._ironBankWait?.beats, 3, "2B: baseline counter reached 3 on raw_iron=4");
  assert.equal(smelts(r.ctx).length, 0, "2B: no smelt during the 4-ore wait");
  setCount(r.bot, "raw_iron", 5);
  r.ctx.now = T0 + 5000;
  r.ctx.snapshot = collectSnapshot(r.bot, r.state);
  await equipmentStep(r.bot, r.ctx);
  assert.equal(r.state._ironBankWait?.raw, 5, "2B: progress is recorded");
  assert.equal(r.state._ironBankWait?.beats, 1, "2B: growth resets the beat counter");
  assert.equal(smelts(r.ctx).length, 0, "2B: growth never forces an early smelt");

  const z = ironBankFixture(0);
  z.ctx.snapshot = collectSnapshot(z.bot, z.state);
  await equipmentStep(z.bot, z.ctx);
  assert.equal(z.state._ironBankWait, undefined, "2B: raw_iron=0 never arms a bank wait");
  assert.equal(smelts(z.ctx).length, 0, "2B: raw_iron=0 never starts an empty smelt");
});

function coreInventory({ pick = true, buckets = true, food = 2 } = {}) {
  const inv = [item("diamond_helmet")];
  inv.push(pick ? item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }) : item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }));
  if (buckets) inv.push(item("bucket"), item("water_bucket"));
  inv.push(item("cooked_beef", food));
  return inv;
}
function coreBot({ inv = coreInventory(), armor = { torso: item("iron_chestplate") }, offhand = item("shield") } = {}) {
  const fx = worldFixture();
  const bot = makeBot(fx, { position: [0.5, 64, 0.5], inventory: inv, armor, offhand });
  return { fx, bot };
}

test("[QA-3] armor-soft-bailout never fires without a full core (shield/bucket/iron pick/armor/food)", async () => {
  const cases = [
    { label: "3a no shield", opts: { offhand: null } },
    { label: "3b no bucket/water_bucket", opts: { inv: coreInventory({ buckets: false }) } },
    { label: "3c no iron_pickaxe (stone only)", opts: { inv: coreInventory({ pick: false }) } },
    { label: "3d only boots (armor<6)", opts: { armor: { feet: item("iron_boots") } } },
    { label: "3d naked (armor<6, strong<1)", opts: { armor: {} } },
    { label: "3d food<16", opts: { inv: coreInventory({ food: 1 }) } },
  ];
  for (const c of cases) {
    const { bot } = coreBot(c.opts);
    const state = { memory: {} };
    state._armorBailoutTiming = { beats: 30, since: T0 - 400000 };
    const ctx = makeCtx(bot, state, T0);
    const out = await equipmentStep(bot, ctx);
    assert.notEqual(out.reason, "armor-soft-bailout", `${c.label}: bailout refused`);
    assert.equal(out.reason, "equip-armor", `${c.label}: the normal equipment path continued: ${JSON.stringify(out)}`);
    assert.equal(state.memory.armorSoftBypass, undefined, `${c.label}: no armorSoftBypass written`);
    assert.equal(state._armorSoftBypassUntil, undefined, `${c.label}: no state bypass deadline`);
    assert.equal(state._armorBailoutTiming.beats, 30, `${c.label}: counter is not advanced at the gate`);
    assert.ok(equipmentDeficits(ctx.snapshot, { bot, state }).missing.includes("armor"), `${c.label}: armor stays required`);
  }
});

function richInventory({ ironPick = true, bucket = true } = {}) {
  const inv = [
    item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }),
    item("bucket"), item("water_bucket"),
    item("cooked_beef", 2), item("crafting_table"), item("cobblestone", 64),
    item("oak_log", 2), item("stick", 4), item("flint_and_steel"),
  ];
  if (ironPick) inv.push(item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }));
  if (!bucket) {
    const idx = inv.findIndex((i) => i.name === "bucket");
    if (idx >= 0) inv.splice(idx, 1);
    const widx = inv.findIndex((i) => i.name === "water_bucket");
    if (widx >= 0) inv.splice(widx, 1);
  }
  return inv;
}
function richBot({ inv = richInventory(), armor = { torso: item("iron_chestplate") }, offhand = item("shield") } = {}) {
  const fx = worldFixture();
  const bot = makeBot(fx, { position: [0.5, 64, 0.5], inventory: inv, armor, offhand });
  return { fx, bot };
}

test("[QA-4] valid soft-bailout at 20 beats/210s, planner seam, core recheck under active bypass, 30m TTL", async () => {
  assert.equal(ARMOR_SOFT_BAILOUT_BEATS, 20, "threshold beats");
  assert.equal(ARMOR_SOFT_BAILOUT_MS, 210000, "threshold ms");
  assert.equal(ARMOR_SOFT_BYPASS_TTL_MS, 1800000, "bypass TTL is 30m");

  {
    const { bot } = richBot({ inv: [...richInventory(), item("diamond_helmet")] });
    const state = { memory: {} };
    state._armorBailoutTiming = { beats: 5, since: T0 - 1000 };
    const ctx = makeCtx(bot, state, T0);
    const out = await equipmentStep(bot, ctx);
    assert.equal(state.memory.armorSoftBypass, undefined, "4A <20 beats: no bypass");
    assert.equal(state._armorBailoutTiming.beats, 6, "4A <20 beats: counter advanced to 6");
    assert.equal(out.reason, "equip-armor", "4A <20 beats: normal equipment path continues");
  }
  let bypassState = null, bypassBot = null, bypassCtx = null;
  {
    const { bot } = richBot();
    const state = { memory: {} };
    state._armorBailoutTiming = { beats: 19, since: T0 - 1000 };
    const ctx = makeCtx(bot, state, T0);
    const out = await equipmentStep(bot, ctx);
    assert.equal(out.reason, "armor-soft-bailout", `4A beat 20: soft-bailout fires: ${JSON.stringify(out)}`);
    assert.ok(state.memory.armorSoftBypass && state.memory.armorSoftBypass.until > Date.now(), "4A beat 20: armorSoftBypass with a live deadline");
    assert.ok(state.memory.armorSoftBypass.until - Date.now() > ARMOR_SOFT_BYPASS_TTL_MS - 5000, "4A beat 20: TTL ~30m");
    assert.equal(state._armorSoftBypassUntil, state.memory.armorSoftBypass.until, "4A beat 20: state mirrors the deadline");
    assert.equal(bot._armorSoftBypassUntil, state.memory.armorSoftBypass.until, "4A beat 20: bot mirrors the deadline");
    assert.ok(ctx.logs.some((l) => l.includes("[supply-armor] soft-bailout")), "4A beat 20: log line written");
    bypassState = state; bypassBot = bot; bypassCtx = ctx;
  }
  {
    const { bot } = richBot();
    const state = { memory: {} };
    state._armorBailoutTiming = { beats: 1, since: T0 - 215000 };
    const ctx = makeCtx(bot, state, T0);
    const out = await equipmentStep(bot, ctx);
    assert.equal(out.reason, "armor-soft-bailout", "4A >=210s: time threshold also triggers");
    assert.ok(state.memory.armorSoftBypass?.until > Date.now(), "4A >=210s: bypass armed by elapsed time");
  }
  {
    const snap = bypassCtx.snapshot;
    assert.equal(equipmentDeficits(snap, { bot: bypassBot, state: bypassState }).missing.includes("armor"), false, "4A active bypass drops the secondary armor deficit");
    const supply = portalSupplyDeficits(bypassBot, snap, { state: bypassState });
    assert.equal(supply.missing.includes("armor"), false, "4A active bypass drops armor from portal supply");
    assert.equal(createNetherExpeditionStage().estimate(snap).goal, "enter_nether", "4A planner seam advances to enter_nether");
    const plain = richBot();
    const plainSnap = collectSnapshot(plain.bot, {});
    assert.equal(equipmentDeficits(plainSnap).coreReady, false, "4A without bypass armor is still core-missing");
    assert.equal(createNetherExpeditionStage().estimate(plainSnap).goal, "armor_shield_food", "4A without bypass the stage stays on armor_shield_food");
  }
  {
    const { bot } = richBot();
    const state = { memory: { armorSoftBypass: { until: Date.now() + 60000 } } };
    let captured = null;
    const mod = {
      id: "qa.capture", goals: ["armor_shield_food"], canRun: () => true, isDone: () => false,
      estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
      step: async (_b, ctx) => { captured = { snap: ctx.snapshot, refreshed: ctx.refreshSnapshot() }; return { status: "acted", message: "captured", reason: "capture" }; },
    };
    const planner = createUtilityPlanner({ progressionStep: async () => ({ ok: true }), modules: [mod], detectPhase: () => "diamond", log: () => {} });
    planner.attach({ bot, mcData: { itemsByName: {}, blocksByName: {} }, state, generation: 1 });
    await planner.step();
    assert.ok(captured, "4A goal-planner: module runs");
    assert.equal(captured.snap._armorSoftBypassUntil, state.memory.armorSoftBypass.until, "4A goal-planner forwards the bypass deadline into the snapshot");
    assert.equal(captured.refreshed._armorSoftBypassUntil, state.memory.armorSoftBypass.until, "4A goal-planner forwards it through refreshSnapshot too");
  }
  {
    const { bot } = richBot();
    const state = { memory: { armorSoftBypass: { until: Date.now() - 1000 } } };
    let captured = null;
    const mod = {
      id: "qa.capture", goals: ["armor_shield_food"], canRun: () => true, isDone: () => false,
      estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
      step: async (_b, ctx) => { captured = { snap: ctx.snapshot }; return { status: "acted", message: "captured", reason: "capture" }; },
    };
    const planner = createUtilityPlanner({ progressionStep: async () => ({ ok: true }), modules: [mod], detectPhase: () => "diamond", log: () => {} });
    planner.attach({ bot, mcData: { itemsByName: {}, blocksByName: {} }, state, generation: 1 });
    await planner.step();
    assert.equal(captured.snap._armorSoftBypassUntil, undefined, "4A goal-planner drops an expired bypass");
  }
  {
    const until = Date.now() + 60000;
    const active = (bot, state) => { const s = collectSnapshot(bot, state); s._armorSoftBypassUntil = until; return s; };
    const full = richBot();
    const st = { memory: { armorSoftBypass: { until } } };
    const base = active(full.bot, st);
    assert.equal(equipmentDeficits(base, { bot: full.bot, state: st }).missing.includes("armor"), false, "4B baseline: bypass hides armor");
    assert.equal(portalSupplyDeficits(full.bot, base, { state: st }).missing.includes("armor"), false, "4B baseline: portal supply hides armor");

    const lostChest = richBot({ armor: {} });
    const sChest = active(lostChest.bot, st);
    assert.ok(equipmentDeficits(sChest, { bot: lostChest.bot, state: st }).missing.includes("armor"), "4B lost chestplate: equipmentDeficits demands armor again");
    assert.ok(portalSupplyDeficits(lostChest.bot, sChest, { state: st }).missing.includes("armor"), "4B lost chestplate: portal supply demands armor again");

    const lostShield = richBot({ offhand: null });
    const sShield = active(lostShield.bot, st);
    assert.ok(equipmentDeficits(sShield, { bot: lostShield.bot, state: st }).missing.includes("shield"), "4B lost shield: shield deficit");
    assert.ok(portalSupplyDeficits(lostShield.bot, sShield, { state: st }).missing.includes("shield"), "4B lost shield: portal shield deficit");
    assert.ok(equipmentDeficits(sShield, { bot: lostShield.bot, state: st }).missing.includes("armor"), "4B lost shield: core gate re-arms armor");

    const lostBucket = richBot({ inv: richInventory({ bucket: false }) });
    const sBucket = active(lostBucket.bot, st);
    const bucketSupply = portalSupplyDeficits(lostBucket.bot, sBucket, { state: st }).missing;
    assert.ok(bucketSupply.includes("bucket") && bucketSupply.includes("water_bucket"), "4B lost buckets: portal deficits return");
    assert.ok(equipmentDeficits(sBucket, { bot: lostBucket.bot, state: st }).missing.includes("armor"), "4B lost buckets: core gate re-arms armor");

    const lostPick = richBot({ inv: richInventory({ ironPick: false }) });
    const sPick = active(lostPick.bot, st);
    const pickSupply = portalSupplyDeficits(lostPick.bot, sPick, { state: st }).missing;
    assert.ok(pickSupply.includes("iron_pickaxe"), "4B lost iron pickaxe: portal deficit returns");
    assert.ok(equipmentDeficits(sPick, { bot: lostPick.bot, state: st }).missing.includes("armor"), "4B lost iron pickaxe: core gate re-arms armor");

    const expiredUntil = Date.now() - 1000;
    const expiredState = { memory: { armorSoftBypass: { until: expiredUntil } } };
    const expiredBot = richBot();
    const sExpired = collectSnapshot(expiredBot.bot, expiredState);
    sExpired._armorSoftBypassUntil = expiredUntil;
    assert.ok(equipmentDeficits(sExpired, { bot: expiredBot.bot, state: expiredState }).missing.includes("armor"), "4B expired TTL: equipmentDeficits demands armor");
    assert.ok(portalSupplyDeficits(expiredBot.bot, sExpired, { state: expiredState }).missing.includes("armor"), "4B expired TTL: portal supply demands armor");
  }
});

test("[QA-5] immutable git audit f8d7153..dee9069, frozen/test invariants, hygiene", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "f8d7153", "dee9069", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  const byPath = Object.fromEntries(rows.map(([add, del, path]) => [path, { add: Number(add), del: Number(del) }]));
  assert.deepEqual(Object.keys(byPath).sort(), ["agent/src/planner/goal-planner.js", "agent/src/stages/nether/equipment.js"], "f8d7153..dee9069 touches only equipment.js + goal-planner.js");
  assert.ok(byPath["agent/src/stages/nether/equipment.js"].add - byPath["agent/src/stages/nether/equipment.js"].del <= 45, "equipment.js net <= +45");
  assert.ok(byPath["agent/src/planner/goal-planner.js"].add - byPath["agent/src/planner/goal-planner.js"].del <= 25, "goal-planner.js net <= +25");
  assert.equal(git("diff", "--numstat", "f8d7153", "dee9069", "--", "agent/src/stages/nether/economy-turbo.js").trim(), "", "economy-turbo.js = 0 diff");
  const econLines = fs.readFileSync(new URL("../src/stages/nether/economy-turbo.js", import.meta.url), "utf8").split("\n").length - 1;
  assert.ok(econLines <= 350, `economy-turbo.js ${econLines} lines <= 350`);
  assert.equal(git("diff", "--name-only", "f8d7153", "dee9069", "--", "agent/test/").trim(), "", "agent/test/ unchanged in f8d7153..dee9069");
  const commitFiles = git("show", "--name-only", "--format=", "dee9069").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/planner/goal-planner.js", "agent/src/stages/nether/equipment.js"], "dee9069 touches only the two audited files");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "dee9069", "--", ...frozen).trim(), "", "frozen 875ed33..dee9069 = 0");
  assert.equal(git("diff", "f8d7153", "dee9069", "--", ...frozen).trim(), "", "frozen f8d7153..dee9069 = 0");
  const added = git("diff", "f8d7153", "dee9069", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added coordinate literals");
  assert.equal(git("diff", "--check", "f8d7153", "dee9069").trim(), "", "git diff --check clean in the immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  assert.equal(/git\(\s*"diff"\s*,\s*"dee9069"\s*\)/.test(self), false, "no one-arg floating git diff in test");
  const HEAD_TOKEN = "HE" + "AD";
  assert.equal(self.includes(`"${HEAD_TOKEN}"`), false, "no floating HEAD reference in test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
