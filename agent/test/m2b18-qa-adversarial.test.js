// m2b18 independent adversarial QA for commit f1b4244 (equipment.js step-budget guard + craft/tunnel stalls).
// Strictly additive: real engine exports, synthetic prismarine world (1.21.1), no src edits, no real timers.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { collectSnapshot } from "../src/planner/snapshot.js";
import {
  ARMOR_SOFT_BAILOUT_BEATS,
  ARMOR_SOFT_BAILOUT_MS,
  digTunnelTarget,
  ensureStonePickaxeSupply,
  equipmentStep,
} from "../src/stages/nether/equipment.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const ST = (n) => registry.blocksByName[n].defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const EMPTY_RE = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column)$/;
const T0 = 2_000_000_000_000;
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
function makeBot(fx, { position = [0.5, 44, 0.5], inventory = [], armor = {}, offhand = null, held = null } = {}) {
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
  bot.entities = {}; bot.players = {}; bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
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
  bot.dig = async (b) => {
    bot.digs.push({ name: b?.name, held: bot.heldItem?.name });
    bot.wear += 1;
    if (bot.heldItem && bot.heldItem.durabilityUsed != null) bot.heldItem.durabilityUsed += 1;
  };
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { movements: { canDig: false }, setGoal() {}, goto: async () => {}, stop() {} };
  bot.registry = registry; bot.world = { raycast: () => null };
  return bot;
}
function makeCtx(bot, state, { onAction = null, now = T0 } = {}) {
  const actions = [];
  const ctx = {
    bot, state, now, control: null, token: null, mcData: { itemsByName: {}, blocksByName: {} },
    snapshot: collectSnapshot(bot, state), log: () => {}, gotoBudget: { count: 0, max: 2 },
    executeAction: async (b, action) => {
      actions.push({ ...action });
      if (onAction) { const r = await onAction(b, action); if (r) return r; }
      return { ok: true, message: `${action.type} ok` };
    },
  };
  ctx.actions = actions;
  ctx.refreshSnapshot = () => collectSnapshot(bot, state);
  return ctx;
}

// Controlled clock: the engine calls the global performance.now()/Date.now() each budget check.
const realPerf = performance.now.bind(performance), realDate = Date.now;
const clock = { now: T0 };
function useClock() { performance.now = () => clock.now; Date.now = () => clock.now; }
function restoreClock() { performance.now = realPerf; Date.now = realDate; }

// Overworld iron-smelt fixture (no iron/coal ore in the world -> smelt path). Floor supports turbo placement.
function smeltFixture({ cobble = 24, extraFurnace = true, pick = true, temporary = false } = {}) {
  const fx = worldFixture();
  for (let x = -3; x <= 7; x += 1) for (let z = -3; z <= 7; z += 1) fx.set(x, 43, z, "stone");
  fx.set(2, 44, 0, "furnace");
  const inv = [item("raw_iron", 8), item("coal", 1), item("cooked_beef", 2)];
  if (pick) inv.push(item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 }));
  if (cobble > 0) inv.push(item("cobblestone", cobble));
  if (extraFurnace) inv.push(item("furnace", 1));
  const bot = makeBot(fx, { inventory: inv, armor: {}, offhand: item("shield") });
  const state = temporary ? { _plannerTemporaryFurnace: { x: 2, y: 44, z: 0 } } : {};
  return { bot, state };
}
const smelts = (ctx) => ctx.actions.filter((a) => a.type === "smelt");

describe("m2b18-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] slow unhandled turbo >3s arms 120s backoff, defers smelt >5s, clamps timeoutMs and skips reclaim >75s", async () => {
  try {
    useClock();
    // 1A: batch 8, turbo fallback burns 12s (unhandled) -> backoff + immediate defer, no single-furnace smelt on top.
    clock.now = T0;
    let { bot, state } = smeltFixture({ cobble: 24, extraFurnace: true });
    let ctx = makeCtx(bot, state, {
      onAction: async (b, a) => { if (a.type === "place") { clock.now += 12000; return { ok: true, message: "placed" }; } return null; },
    });
    const beat1 = await equipmentStep(bot, ctx);
    assert.equal(beat1.reason, "smelt-iron-deferred", `1A beat1 defers on the 12s turbo: ${JSON.stringify(beat1)}`);
    assert.equal(smelts(ctx).length, 0, "1A no 80s single-furnace smelt stacked on a 12s turbo");
    assert.ok(ctx.actions.some((a) => a.type === "place"), "1A turbo fallback was actually attempted");
    const armed = Number(state._turboSmeltBackoffUntil);
    assert.ok(armed - clock.now >= 119000 && armed - clock.now <= 121000, `1A slow unhandled turbo arms ~120s backoff: ${armed - clock.now}`);
    // next beat +2s: inside the backoff, turbo is skipped and the single furnace runs once.
    ctx.actions.length = 0; clock.now += 2000;
    const beat2 = await equipmentStep(bot, ctx);
    assert.equal(beat2.reason, "smelt-iron", `1A beat2 resumes with the single furnace: ${JSON.stringify(beat2)}`);
    assert.equal(smelts(ctx).length, 1, "1A exactly one smelt action on the backoff beat");
    assert.equal(smelts(ctx)[0].count, 8, `1A batch stays the whole 8: ${smelts(ctx)[0].count}`);
    assert.equal(smelts(ctx)[0].timeoutMs, 90000, `1A elapsed~0 clamps to 90000: ${smelts(ctx)[0].timeoutMs}`);
    assert.equal(ctx.actions.some((a) => a.type === "place"), false, "1A turbo is skipped for the whole 120s backoff");
    // after 120s the turbo is available again.
    ctx.actions.length = 0; clock.now += 121000;
    const beat3 = await equipmentStep(bot, ctx);
    assert.ok(ctx.actions.some((a) => a.type === "place"), "1A turbo becomes available after 120s");
    assert.equal(beat3.reason, "smelt-iron-deferred", "1A a second slow unhandled turbo defers again (no runaway)");

    // 1B: elapsed 4s, batch 8 -> timeoutMs = min(103000, 90000-4000) = 86000, not 103000.
    clock.now = T0;
    ({ bot, state } = smeltFixture({ cobble: 0, extraFurnace: false }));
    let scanned = false;
    bot.findBlocks = () => { if (!scanned) { scanned = true; clock.now += 4000; } return []; };
    ctx = makeCtx(bot, state);
    const beatB = await equipmentStep(bot, ctx);
    assert.equal(beatB.reason, "smelt-iron", `1B smelt still runs at 4s elapsed: ${JSON.stringify(beatB)}`);
    assert.equal(smelts(ctx).length, 1, "1B one smelt action");
    assert.equal(smelts(ctx)[0].count, 8, "1B batch 8");
    assert.equal(smelts(ctx)[0].timeoutMs, 86000, `1B timeoutMs is clamped to 86000: ${smelts(ctx)[0].timeoutMs}`);
    assert.ok(smelts(ctx)[0].timeoutMs < 103000, "1B never the raw 103000ms");

    // 1B reclaim: a smelt finishing past 75s performs zero furnace digs; before 75s it reclaims once.
    const reclaim = async (advance) => {
      clock.now = T0;
      const f = smeltFixture({ cobble: 0, extraFurnace: false, temporary: true });
      const c = makeCtx(f.bot, f.state, {
        onAction: async (b, a) => { if (a.type === "smelt") { clock.now += advance; return { ok: true, message: "smelted" }; } return null; },
      });
      const out = await equipmentStep(f.bot, c);
      return { out, digs: c.actions.filter((a) => a.type === "dig") };
    };
    const late = await reclaim(80000);
    assert.equal(late.out.reason, "smelt-iron", "1B late smelt still reports success");
    assert.equal(late.digs.length, 0, "1B no furnace dug after 75s (danger zone)");
    const early = await reclaim(1000);
    assert.equal(early.digs.length, 1, "1B reclaim still runs before 75s (guard is not a blanket skip)");
    assert.deepEqual([early.digs[0].x, early.digs[0].y, early.digs[0].z], [2, 44, 0], "1B reclaim digs the actual furnace cell");
  } finally {
    restoreClock();
  }
});

test("[QA-2] every long loop is budget-guarded, equipmentStep resets a poisoned clock, tool lock and iron pick survive", async () => {
  const SRC = fs.readFileSync(new URL("../src/stages/nether/equipment.js", import.meta.url), "utf8");
  const budgetGuards = (SRC.match(/!equipBudgetLeft\(ctx\)/g) || []).length;
  assert.equal(budgetGuards, 9, `2A all nine long-loop/post-loop guards consult equipBudgetLeft: ${budgetGuards}`);
  for (const fn of ["mineIronOreVeinStep", "driveIronHeightRelocation", "relocateIronColumnDown", "relocateIronTunnelCorridor", "relocateIronTunnelBypass", "driveIronTunnelBranch", "driveIronTunnel", "ascendIronBandStep"]) {
    const start = SRC.indexOf(`function ${fn}(`);
    assert.ok(start > 0, `2A ${fn} exists`);
    const slice = SRC.slice(start, start + 4000);
    assert.match(slice, /!equipBudgetLeft\(ctx\)/, `2A ${fn} exits on the step budget`);
  }
  assert.match(SRC, /export async function equipmentStep\(bot, ctx\) \{[\s\S]{0,800}?equipStepReset\(ctx\);[\s\S]{0,200}?equipmentDeficits\(/, "2A equipmentStep resets the step clock before any deficit work");

  // Tool-lock invariant the loops rely on: a refusal/throw restores bot._toolLock and never touches the iron pick.
  const tierFixture = () => {
    const fx = worldFixture();
    fx.set(0, 21, 0, "gold_ore");
    const stone = item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 0 });
    const iron = item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 });
    const bot = makeBot(fx, { position: [0.5, 19, 0.5], inventory: [stone, iron], held: iron });
    return { bot, iron };
  };
  {
    const { bot, iron } = tierFixture();
    bot._toolLock = true;
    const out = await digTunnelTarget(bot, makeCtx(bot, {}), { x: 0, y: 20, z: 0 }, {});
    assert.equal(out.reason, "no-dig", `2A tier-2 rotation is a clean refusal: ${JSON.stringify(out)}`);
    assert.equal(bot._toolLock, true, "2A _toolLock restored on the rotation path");
    assert.equal(iron.durabilityUsed, 0, "2A iron_pickaxe wear === 0");
    assert.equal(bot.digs.length, 0, "2A no block cut");
  }
  {
    const { bot, iron } = tierFixture();
    bot._toolLock = true;
    const thrown = await digTunnelTarget(bot, makeCtx(bot, {}, { onAction: () => { throw new Error("equip boom"); } }), { x: 0, y: 20, z: 0 }, {});
    assert.equal(thrown.reason, "stone-pick-missing", `2A throw turns away cleanly: ${JSON.stringify(thrown)}`);
    assert.equal(bot._toolLock, true, "2A _toolLock restored in finally on an exception");
    assert.equal(iron.durabilityUsed, 0, "2A exception never spends the iron pick");
  }

  // 2B stale-clock: a beat that ended at elapsed 30s+40s later must not defer the next smelt or instantly abort.
  try {
    useClock();
    clock.now = T0;
    const { bot, state } = smeltFixture({ cobble: 0, pick: false });
    const ctx = makeCtx(bot, state);
    ctx._equipStepStart = clock.now - 40000; // poisoned timestamp from a previous long beat
    const out = await equipmentStep(bot, ctx);
    assert.equal(out.reason, "smelt-iron", `2B poisoned 40s clock does not force a defer: ${JSON.stringify(out)}`);
    assert.equal(smelts(ctx).length, 1, "2B smelt proceeds in the same beat");
    assert.equal(ctx._equipStepStart, clock.now, `2B equipStepReset re-stamps the clock: ${ctx._equipStepStart} vs ${clock.now}`);
  } finally {
    restoreClock();
  }
});

// Craft fixture: a reachable world crafting_table, wood already split into planks/sticks, mcData empty so
// craftAtConfirmedTable falls back to a single bounded "craft" action (no real timers).
function craftFixture({ cobble = 8 } = {}) {
  const fx = worldFixture();
  fx.set(1, 44, 0, "crafting_table");
  const inv = [item("oak_planks", 8), item("stick", 4), item("crafting_table", 1), item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 })];
  if (cobble > 0) inv.push(item("cobblestone", cobble));
  const bot = makeBot(fx, { inventory: inv });
  return { bot };
}
const pickCrafts = (ctx) => ctx.actions.filter((a) => a.type === "craft" && a.item === "stone_pickaxe");
const addPick = (bot) => {
  const slots = bot.inventory.slots;
  for (let i = 9; i < 45; i += 1) if (!slots[i]) { slots[i] = item("stone_pickaxe", 1, { slot: i, maxDurability: 131, durabilityUsed: 0 }); return; }
};

test("[QA-3] stone_pickaxe retry is exactly one retry, bounded on failure/materials/budget, iron pick untouched", async () => {
  try {
    useClock();
    // 3A: first craft reports #19S "did not increase inventory" (ok:false); exactly one retry lands the pick.
    clock.now = T0;
    let { bot } = craftFixture();
    let n = 0;
    let ctx = makeCtx(bot, {}, {
      onAction: async (b, a) => {
        if (a.type !== "craft" || a.item !== "stone_pickaxe") return null;
        n += 1;
        if (n <= 2) return { ok: false, message: "craft stone_pickaxe did not increase inventory at confirmed crafting_table" };
        addPick(b);
        return { ok: true, message: "crafted" };
      },
    });
    let out = await ensureStonePickaxeSupply(bot, ctx);
    assert.equal(out?.status, "acted", `3A retry succeeds: ${JSON.stringify(out)}`);
    assert.equal(out?.reason, "craft-pickaxe", "3A reports the crafted pickaxe");
    assert.equal(pickCrafts(ctx).length, 3, `3A exactly one retry after the failed first visit: ${pickCrafts(ctx).length}`);
    assert.equal(bot.inventory.items().filter((i) => i.name === "stone_pickaxe").length, 1, "3A one pick entered the bag");
    assert.equal(bot.inventory.items().find((i) => i.name === "iron_pickaxe").durabilityUsed, 0, "3A iron_pickaxe wear === 0");

    // 3B fail: both visits fail -> bounded work, blocked, never an iron fallback.
    clock.now = T0;
    ({ bot } = craftFixture());
    ctx = makeCtx(bot, {}, { onAction: async (b, a) => (a.type === "craft" && a.item === "stone_pickaxe" ? { ok: false, message: "did not increase inventory" } : null) });
    out = await ensureStonePickaxeSupply(bot, ctx);
    assert.equal(out?.status, "blocked", "3B two failed visits end blocked");
    assert.equal(out?.reason, "craft-pickaxe-failed", "3B blocked for the right reason");
    assert.ok(pickCrafts(ctx).length >= 2 && pickCrafts(ctx).length <= 4, `3B retry stays bounded (<=2 visits x 2 actions): ${pickCrafts(ctx).length}`);
    assert.equal(bot.inventory.items().filter((i) => i.name === "stone_pickaxe").length, 0, "3B no phantom pick");
    assert.equal(bot.inventory.items().find((i) => i.name === "iron_pickaxe").durabilityUsed, 0, "3B never falls back to the iron pick");

    // 3B materials: no cobble -> no craft attempt at all.
    clock.now = T0;
    ({ bot } = craftFixture({ cobble: 0 }));
    ctx = makeCtx(bot, {});
    out = await ensureStonePickaxeSupply(bot, ctx);
    assert.equal(out, null, "3B without materials there is no craft visit");
    assert.equal(ctx.actions.filter((a) => a.type === "craft").length, 0, "3B 0 craft actions without materials");

    // 3B budget: first visit burns 21s -> equipBudgetLeft is false -> the retry is suppressed.
    clock.now = T0;
    ({ bot } = craftFixture());
    ctx = makeCtx(bot, {}, {
      onAction: async (b, a) => {
        if (a.type !== "craft" || a.item !== "stone_pickaxe") return null;
        if (clock.now === T0) clock.now += 21000;
        return { ok: false, message: "did not increase inventory" };
      },
    });
    ctx._equipStepStart = clock.now;
    out = await ensureStonePickaxeSupply(bot, ctx);
    assert.equal(out?.status, "blocked", "3B without budget the visit ends blocked");
    assert.equal(pickCrafts(ctx).length, 2, `3B no retry once 20s is spent: ${pickCrafts(ctx).length}`);
    assert.ok(clock.now - ctx._equipStepStart >= 20000, "3B the budget was genuinely exceeded");
  } finally {
    restoreClock();
  }
});

test("[QA-4] leg limit 40 + heading re-arm + same-beat water dead-end relocate, and full m2b16 contract", async () => {
  const SRC = fs.readFileSync(new URL("../src/stages/nether/equipment.js", import.meta.url), "utf8");
  // 4A structural invariants of the tunnel-dead-end change (require a full tunnel world to drive behaviorally).
  assert.match(SRC, /const IRON_TUNNEL_LEG_MAX_CELLS = 40;/, "4A straight-leg cap is 40, not 52");
  assert.match(SRC, /if \(\(Number\(memory\.legCells\) \|\| 0\) >= IRON_TUNNEL_LEG_MAX_CELLS\) return "leg-limit";/, "4A branch rotation fires at the 40-cell limit");
  assert.match(SRC, /function resetIronTunnelLeg\(memory\) \{[\s\S]{0,200}?memory\.headingBiased = false;/, "4A resetIronTunnelLeg re-arms the heading bias");
  assert.match(SRC, /function biasIronTunnelHeading[\s\S]{0,80}?if \(memory\.headingBiased === true\) return;/, "4A bias is one-shot until reset");
  assert.match(SRC, /if \(hazardDeadEnd && !options\.corridorRetreatDone\) \{[\s\S]{0,500}?relocateIronTunnelDeadEnd\(bot, ctx, \{ x: me\.x, y: me\.y, z: me\.z \}, memory, \{/, "4A same-beat dead-end relocation sits in the hazard branch");
  assert.match(SRC, /!deadEndFailures\.some\(\(failure\) => failure\?\.reason === "water-banned"\)/, "4A water-banned directions are honored (no blind re-probe)");
  assert.match(SRC, /reason: "water-banned"/, "4A water columns surface as water-banned");
  assert.match(SRC, /const IRON_SURFACE_GOTO_ATTEMPTS = 2;/, "4A surface relocation goto budget <= 2");
  assert.match(SRC, /function gotoBudgetLeft\(ctx\)[\s\S]{0,160}?: 2;/, "4A goto budget defaults to 2");

  // 4B m2b16 contract preserved under the new guard.
  assert.equal(ARMOR_SOFT_BAILOUT_BEATS, 20, "4B armor soft-bailout stays 20 beats");
  assert.equal(ARMOR_SOFT_BAILOUT_MS, 210000, "4B armor soft-bailout stays 210s");
  try {
    useClock();
    clock.now = T0;
    // 8-beat / 45s batch gate: raw 5 against a 6-ore start holds for 7 beats, then smelts on beat 8.
    const fx = worldFixture();
    fx.set(2, 44, 0, "furnace");
    const inv = [item("iron_ingot", 1), item("coal", 1), item("cooked_beef", 2), item("raw_iron", 5)];
    const bot = makeBot(fx, { position: [0.5, 44, 0.5], inventory: inv, armor: { torso: item("iron_chestplate") }, offhand: item("shield") });
    const state = {};
    const ctx = makeCtx(bot, state);
    for (let beat = 1; beat <= 7; beat += 1) {
      clock.now += 1000; ctx.now = clock.now; ctx.snapshot = collectSnapshot(bot, state);
      const out = await equipmentStep(bot, ctx);
      assert.equal(out.reason, "iron-pick-missing", `4B beat ${beat}: batching holds the smelt: ${JSON.stringify(out)}`);
      assert.equal(smelts(ctx).length, 0, `4B beat ${beat}: no premature smelt`);
      assert.equal(state._ironBankWait?.beats, beat, `4B beat ${beat}: wait counter ${beat}`);
      assert.equal(state._ironBankWait?.start, 6, `4B beat ${beat}: start threshold 6`);
    }
    clock.now += 1000; ctx.now = clock.now; ctx.snapshot = collectSnapshot(bot, state);
    const beat8 = await equipmentStep(bot, ctx);
    assert.equal(beat8.reason, "smelt-iron", `4B beat 8 starts the banked smelt: ${JSON.stringify(beat8)}`);
    assert.equal(smelts(ctx).length, 1, "4B beat 8: one smelt");
    assert.equal(smelts(ctx)[0].count, 5, "4B beat 8: the whole 5-ore bank");
    // The 45s time branch also opens the gate.
    const t = (() => {
      const f2 = worldFixture();
      f2.set(2, 44, 0, "furnace");
      const b2 = makeBot(f2, { position: [0.5, 44, 0.5], inventory: [item("iron_ingot", 1), item("coal", 1), item("cooked_beef", 2), item("raw_iron", 5)], armor: { torso: item("iron_chestplate") }, offhand: item("shield") });
      const st = {};
      const c = makeCtx(b2, st);
      c.now = T0; c.snapshot = collectSnapshot(b2, st);
      return { b2, st, c };
    })();
    await equipmentStep(t.b2, t.c);
    assert.equal(t.st._ironBankWait?.start, 6, "4B time branch: start threshold 6");
    t.st._ironBankWait = { raw: 5, start: 6, since: T0 - 46000, beats: 1 };
    t.c.actions.length = 0; t.c.now = T0; t.c.snapshot = collectSnapshot(t.b2, t.st);
    const timed = await equipmentStep(t.b2, t.c);
    assert.equal(timed.reason, "smelt-iron", `4B >=45s branch also smelts: ${JSON.stringify(timed)}`);
    assert.equal(smelts(t.c).length, 1, "4B >=45s: one smelt");
  } finally {
    restoreClock();
  }
});

test("[QA-5] immutable git audit 9000e77..f1b4244, frozen/test invariants, hygiene and warnings", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "9000e77", "f1b4244", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  const byPath = Object.fromEntries(rows.map(([add, del, path]) => [path, { add: Number(add), del: Number(del) }]));
  assert.deepEqual(Object.keys(byPath), ["agent/src/stages/nether/equipment.js"], "9000e77..f1b4244 touches only equipment.js in agent/src");
  const eq = byPath["agent/src/stages/nether/equipment.js"];
  assert.ok(eq.add > 0 && eq.add - eq.del <= 50, `equipment.js net <= +50: +${eq.add}/-${eq.del}`);
  assert.equal(rows.length, 1, "all other agent/src files = 0 diff in the immutable range");
  assert.equal(git("diff", "--numstat", "9000e77", "f1b4244", "--", "agent/src/stages/nether/economy-turbo.js").trim(), "", "economy-turbo.js = 0 diff");
  const econLines = fs.readFileSync(new URL("../src/stages/nether/economy-turbo.js", import.meta.url), "utf8").split("\n").length - 1;
  assert.ok(econLines <= 350, `economy-turbo.js ${econLines} lines <= 350`);
  assert.equal(git("diff", "--name-only", "9000e77", "f1b4244", "--", "agent/test/").trim(), "", "agent/test/ unchanged in 9000e77..f1b4244");
  const commitFiles = git("show", "--name-only", "--format=", "f1b4244").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/stages/nether/equipment.js"], "f1b4244 touches only equipment.js src");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "f1b4244", "--", ...frozen).trim(), "", "frozen 875ed33..f1b4244 = 0");
  assert.equal(git("diff", "9000e77", "f1b4244", "--", ...frozen).trim(), "", "frozen 9000e77..f1b4244 = 0");
  const added = git("diff", "9000e77", "f1b4244", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added coordinate literals");
  assert.equal(git("diff", "--check", "9000e77", "f1b4244").trim(), "", "git diff --check clean in the immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  assert.equal(/git\(\s*"diff"\s*,\s*"f1b4244"\s*\)/.test(self), false, "no one-arg floating git diff in test");
  const HEAD_TOKEN = "HE" + "AD";
  assert.equal(self.includes(`"${HEAD_TOKEN}"`), false, "no floating HEAD reference in test");
  assert.equal(/setTimeout\s*\(/.test(self), false, "no real setTimeout in the test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
