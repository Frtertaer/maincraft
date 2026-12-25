// m2b67-qa independent adversarial suite for pinned author range 156423a..d199443 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import { junkDropDue } from "../src/stages/nether/economy-turbo.js";

const eq = assert.deepEqual, ok = (b, m) => assert.ok(b, m), kk = (x, y, z) => `${x},${y},${z}`;
const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); };
let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
function suite(name, run) {
  test(name, async () => {
    const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } };
    await run(check); await settle();
    if (fails.length) assert.fail(fails.join("\n"));
  });
}

const EURL = new URL("../src/stages/nether/equipment.js", import.meta.url);
const TAIL = "\nexport { portalSupplyRecoveryStep, ensureStonePickaxeStep, ensureFreeCraftSlot };\n";
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
async function loadEquip(tag, transform = (s) => s) {
  const body = `${transform(readFileSync(EURL, "utf8"))}${TAIL}`;
  const url = new URL(`${EURL.href}?qa-m2b67-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: body }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const E = await loadEquip("base");

const AIR = { name: "air", boundingBox: "empty", waterlogged: false, skyLight: 15, metadata: 0, stateProperties: {}, getProperties: () => ({}) };
const STONE = { name: "stone", boundingBox: "block", waterlogged: false, skyLight: 0, metadata: 0, stateProperties: {}, getProperties: () => ({}) };
const LOG = { name: "oak_log", boundingBox: "block", waterlogged: false, skyLight: 0, metadata: 0, stateProperties: {}, getProperties: () => ({}) };
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const pick = (uses, name = "stone_pickaxe") => { const max = name === "iron_pickaxe" ? 250 : 131; return { name, count: 1, maxDurability: max, durabilityUsed: max - uses, used: 0 }; };
const toFree = (arr, free) => { const out = arr.map((it) => ({ ...it })); while (out.length < 36 - free) out.push({ name: "string", count: 1 }); return out; };
const sup = (over = {}) => ({ ready: false, missing: ["wood"], hpBypassed: false, ironPickUses: 250, woodEquiv: 3, woodFloor: 8, craftingTables: 1, sticks: 4, ...over });

function mkEnv({ pos = [500, 70, -200], items = [], logs = [], gotoFails = false } = {}) {
  const slots = new Array(45).fill(null), list = items.map((it) => ({ type: it.name, ...it }));
  for (let i = 0; i < list.length && 9 + i < 45; i += 1) slots[9 + i] = list[i];
  const bot = new EventEmitter(), gotoLog = [], wet = [], ops = [], drops = [], collects = [];
  const ironNow = list.find((i) => i.name === "iron_pickaxe") || null;
  const iron0 = ironNow ? [ironNow.used || 0, ironNow.durabilityUsed || 0] : [0, 0];
  Object.assign(bot, {
    entity: { position: new Vec3(pos[0] + 0.5, pos[1], pos[2] + 0.5), velocity: new Vec3(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true, effects: {} },
    health: 20, food: 20, inventory: { items: () => list, slots }, heldItem: null, _toolLock: false, _sneak: false,
    getControlState: () => false, setControlState: (n, on) => { if (n === "sneak" && on) bot._sneak = true; },
    findBlocks: () => logs.map((l) => ({ x: l.x, y: l.y, z: l.z })), findBlock: () => null,
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); if (logs.some((l) => l.x === x && l.y === y && l.z === z)) return { ...LOG, position: new Vec3(x, y, z) }; return { ...(y >= pos[1] ? AIR : STONE), position: new Vec3(x, y, z) }; },
    look: async () => {}, lookAt: async () => {}, equip: async (it) => { bot.heldItem = it; return true; },
    tossStack: async (stack) => {
      drops.push({ name: stack.name, remaining: (stack.maxDurability || 131) - (stack.durabilityUsed || 0), count: stack.count });
      const si = slots.indexOf(stack); if (si >= 0) slots[si] = null;
      const li = list.indexOf(stack); if (li >= 0) list.splice(li, 1);
      ops.push(`tossStack:${stack.name}`);
    },
    toss: async (type, meta, count) => {
      const name = type, matching = list.filter((i) => i.name === name), total = matching.reduce((s, i) => s + i.count, 0);
      drops.push({ name, count }); let left = Math.max(0, total - count); ops.push(`toss:${name}:${count}`);
      for (const it of matching) {
        const put = Math.min(it.count, left); left -= put;
        if (put !== it.count) {
          it.count = put;
          if (put === 0) { const si = slots.indexOf(it); if (si >= 0) slots[si] = null; const li = list.indexOf(it); if (li >= 0) list.splice(li, 1); }
        }
      }
    },
    pathfinder: { movements: { canDig: true }, setGoal() {} }, registry: { materials: {}, blocks: {}, blocksByName: {}, itemsByName: {} },
  });
  const ctx = { state: {}, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: { count: 0, used: 0, max: 2 }, log: (s) => ops.push(`log:${s}`), sleep: async () => {}, snapshot: { hp: 20, inventory: { foodPoints: 20 } } };
  ctx.executeAction = async (b, cmd) => {
    if (cmd.type === "goto") {
      ctx.gotoBudget.count += 1; ctx.gotoBudget.used += 1;
      gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z, from: b.entity.position.clone(), allowWet: cmd.allowWet });
      const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
      for (const yy of [ty, ty + 1]) { const blk = { ...(yy >= pos[1] ? AIR : STONE), position: new Vec3(tx, yy, tz) }; if (blk.waterlogged || FLUID_RE.test(blk.name) || HOT_RE.test(blk.name)) wet.push(kk(tx, yy, tz)); }
      if (gotoFails) return { ok: false, message: "goto failed" };
      b.entity.position = new Vec3(cmd.x, cmd.y, cmd.z);
      return { ok: true, message: "arrived" };
    }
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type === "collect") {
      const freeNow = slots.slice(9, 45).filter((s) => !s).length;
      let res;
      if (freeNow < 1) res = { ok: false, message: `collected 0 ${cmd.block}` };
      else {
        for (const l of logs) { const li = slots.findIndex((s, i) => i >= 9 && i < 45 && !s); if (li >= 0) { const it = { type: "oak_log", name: "oak_log", count: 1 }; list.push(it); slots[li] = it; } }
        res = { ok: true, message: `collected ~${logs.length} ${cmd.block}` };
      }
      collects.push({ block: cmd.block, free: freeNow, ok: res.ok, message: res.message });
      ops.push(`collect:${cmd.block}:free=${freeNow}`);
      return res;
    }
    if (cmd.type === "craft") {
      ops.push(`craft:${cmd.item}x${cmd.count}`);
      if (cmd.item === "crafting_table") {
        const pl = list.find((i) => /_planks$/.test(i.name)); if (!pl || pl.count < 4) return { ok: false, message: "no planks" };
        pl.count -= 4; const li = slots.findIndex((s, i) => i >= 9 && i < 45 && !s);
        if (li >= 0) { const it = { type: "crafting_table", name: "crafting_table", count: 1 }; list.push(it); slots[li] = it; }
        return { ok: true, message: "crafted" };
      }
      if (cmd.item === "stone_pickaxe") {
        const n = Math.max(1, Number(cmd.count) || 1), cob = list.find((i) => i.name === "cobblestone"), stk = list.find((i) => i.name === "stick");
        if (!cob || cob.count < 3 * n || !stk || stk.count < 2 * n) return { ok: false, message: "missing mats" };
        cob.count -= 3 * n; stk.count -= 2 * n;
        for (let k = 0; k < n; k += 1) { const li = slots.findIndex((s, i) => i >= 9 && i < 45 && !s); if (li < 0) break; const it = { type: "stone_pickaxe", name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0, used: 0 }; list.push(it); slots[li] = it; }
        return { ok: true, message: "crafted" };
      }
      return { ok: false, message: `unsupported craft ${cmd.item}` };
    }
    if (cmd.type === "drop") return { ok: true };
    if (cmd.type === "eat") return { ok: false };
    return { ok: false, message: `unexpected ${cmd.type}` };
  };
  const snapshot = () => ({
    gotos: gotoLog.length, budget: ctx.gotoBudget.count, wet: wet.length,
    iron: ironNow ? [(ironNow.used || 0) - iron0[0], (ironNow.durabilityUsed || 0) - iron0[1]] : [0, 0],
    ironKept: list.some((i) => i.name === "iron_pickaxe"), ironDropped: drops.filter((d) => d.name === "iron_pickaxe").length,
    sneak: bot._sneak ? 1 : 0, listeners: bot.listenerCount("blockUpdate"),
  });
  return { bot, ctx, list, slots, gotoLog, wet, ops, drops, collects, freeNow: () => slots.slice(9, 45).filter((s) => !s).length, snapshot };
}
const ledger = [], record = (label, env) => { const s = env.snapshot(); ledger.push({ label, ...s }); return s; };

async function run1a(mod) {
  const env = mkEnv({ items: [pick(70), pick(70), { name: "cobblestone", count: 64 }, { name: "stick", count: 8 }] });
  const p1 = await mod.ensurePortalPickaxe(env.bot, env.ctx, { minUses: 120 });
  const p2 = await mod.ensureStonePickaxeStep(env.bot, env.ctx, 120);
  return { env, p1, p2, picks: env.list.filter((i) => i.name === "stone_pickaxe").length, crafts: env.ops.filter((o) => o.startsWith("craft:")).length };
}
async function run1b(a, b) {
  const env = mkEnv({ items: [pick(a), pick(b), { name: "cobblestone", count: 6 }, { name: "stick", count: 2 }] });
  const r = await E.ensureStonePickaxeStep(env.bot, env.ctx, 160);
  return { env, r, picks: env.list.filter((i) => i.name === "stone_pickaxe").map((p) => 131 - (p.durabilityUsed || 0)), crafts: env.ops.filter((o) => o.startsWith("craft:")) };
}
async function runFreeCraft(items) {
  const env = mkEnv({ items });
  const r = await E.ensureFreeCraftSlot(env.bot, env.ctx);
  return { env, r, free: env.freeNow(), stone: env.list.filter((i) => i.name === "stone_pickaxe").map((p) => 131 - (p.durabilityUsed || 0)).sort((a, b) => b - a), iron: env.list.some((i) => i.name === "iron_pickaxe"), drops: env.drops };
}
async function run2a() {
  const items = toFree([pick(41), pick(250, "iron_pickaxe"), { name: "oak_planks", count: 5 }, { name: "cobblestone", count: 384 }, { name: "granite", count: 64 }, { name: "andesite", count: 64 }, { name: "diorite", count: 64 }], 0);
  const env = mkEnv({ items, logs: [] });
  const r = await E.portalSupplyRecoveryStep(env.bot, env.ctx, sup({ woodEquiv: 5, woodFloor: 8, craftingTables: 0, sticks: 0, missing: ["wood", "crafting_table"] }), {});
  return { env, r };
}
async function run2b(mod) {
  const items = toFree([pick(41), pick(250, "iron_pickaxe"), { name: "oak_planks", count: 5 }, { name: "cobblestone", count: 384 }, { name: "granite", count: 64 }, { name: "andesite", count: 64 }, { name: "diorite", count: 64 }], 0);
  const env = mkEnv({ items, logs: [{ x: 503, y: 70, z: -200 }] });
  const p = env.bot.entity.position;
  env.ctx.state.memory = { ironTunnel: { junkDrop: { at: Date.now() - 1000, x: p.x, y: p.y, z: p.z, legacy: false } } };
  const due = junkDropDue(env.bot, env.ctx), free0 = env.freeNow();
  const r = await mod.portalSupplyRecoveryStep(env.bot, env.ctx, sup({ woodEquiv: 5, woodFloor: 8, craftingTables: 0, sticks: 0, missing: ["wood", "crafting_table"] }), {});
  const c0 = env.collects[0] || null;
  const good = due === false && free0 === 0 && !!c0 && c0.free >= 1 && c0.ok === true && r?.reason === "gather-pick-wood" && env.gotoLog.length <= 2 && env.ctx.gotoBudget.count <= 2 && env.wet.length === 0;
  return { env, r, due, free0, c0, good };
}
async function run3a(mod, kind) {
  const items = toFree([pick(41), pick(250, "iron_pickaxe"), { name: "oak_planks", count: 3 }], 2);
  const env = mkEnv({ items });
  if (kind === "tunnel") env.ctx.state._forceTunnelRelocate = true; else env.ctx.state._forceSupplyResolve = true;
  const start = env.bot.entity.position.clone();
  const r = await mod.portalSupplyRecoveryStep(env.bot, env.ctx, sup(), {});
  const flag = kind === "tunnel" ? env.ctx.state._forceTunnelRelocate : env.ctx.state._forceSupplyResolve;
  const promo = env.ctx.state._forceTunnelRelocate;
  const moved = Math.hypot(env.bot.entity.position.x - start.x, env.bot.entity.position.z - start.z);
  const allowWetOk = env.gotoLog.every((g) => g.allowWet === false);
  const good = r?.status === "acted" && r?.reason === "supply-wood-scout" && flag === false && promo === false && env.gotoLog.length === 1 && allowWetOk && moved >= 10 && env.ctx.gotoBudget.count <= 2 && env.wet.length === 0;
  return { env, r, good, moved, flag, promo };
}
const BASE_ITEMS = () => [
  { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 100, used: 0 }, pick(131),
  { name: "oak_planks", count: 5 }, { name: "stick", count: 4 }, { name: "cobblestone", count: 64 },
  { name: "water_bucket", count: 1 }, { name: "bucket", count: 1 }, { name: "flint_and_steel", count: 1, maxDurability: 64, durabilityUsed: 0 },
];
function mkSnap(list, { armorPts = 15, shield = true } = {}) {
  const cnt = (n) => list.reduce((s, i) => s + (i.name === n ? i.count || 0 : 0), 0);
  return {
    hp: 20, dimension: "minecraft:overworld",
    armor: { points: armorPts, shieldOffhand: shield, slots: { head: { name: "iron_helmet" }, torso: { name: "iron_chestplate" }, legs: { name: "iron_leggings" }, feet: { name: "iron_boots" } } },
    inventory: { foodPoints: 20, items: list, exact: { shield: cnt("shield"), water_bucket: cnt("water_bucket"), bucket: cnt("bucket"), iron_pickaxe: cnt("iron_pickaxe"), diamond_pickaxe: cnt("diamond_pickaxe"), netherite_pickaxe: cnt("netherite_pickaxe"), crafting_table: cnt("crafting_table"), stick: cnt("stick"), cobblestone: cnt("cobblestone") } },
  };
}

suite("[QA-1] pickaxe anti-overcraft, m2k6 preservation, reserve and iron_pickaxe protection", async (check) => {
  await check("(a) 2x70: ensurePortalPickaxe(120) and ensureStonePickaxeStep(120) return null, 0 crafts/mats", async () => {
    const t = await run1a(E);
    eq([t.p1, t.p2, t.picks, t.crafts], [null, null, 2, 0], "no overcraft at 70+70");
    eq([t.env.list.find((i) => i.name === "stick").count, t.env.list.find((i) => i.name === "cobblestone").count], [8, 64], "mats untouched");
  });
  await check("(b) m2k6: 20+20 and 10+8 craft exactly one new pick (cap not blocking)", async () => {
    for (const [a, b] of [[20, 20], [10, 8]]) {
      const t = await run1b(a, b);
      eq([t.r?.status, t.r?.reason], ["acted", "craft-pickaxe"], `${a}+${b} crafts`);
      eq(t.crafts.length, 1, `${a}+${b} one craft action`);
      ok(/stone_pickaxex1$/.test(t.crafts[0]), `${a}+${b} batch=1 (${t.crafts[0]})`);
      eq([t.picks.length, t.picks.includes(131)], [3, true], `${a}+${b} exactly one fresh 131-use pick`);
    }
  });
  await check("(c) ensureFreeCraftSlot 5 healthy + iron at 36/36 drops only most-worn 20-use pick", async () => {
    const t = await runFreeCraft(toFree([pick(40), pick(35), pick(30), pick(25), pick(20), pick(250, "iron_pickaxe")], 0));
    eq([t.r, t.free, t.stone], [true, 1, [40, 35, 30, 25]], "most-worn dropped, reserve kept");
    eq([t.iron, t.drops.length, t.drops[0]?.name, t.drops[0]?.remaining], [true, 1, "stone_pickaxe", 20], "only 20-use pick dropped; iron untouched");
  });
  await check("(d) ensureFreeCraftSlot 36/36 no junk with exactly 2 reserve stone picks + iron drops nothing", async () => {
    const t = await runFreeCraft(toFree([pick(40), pick(30), pick(250, "iron_pickaxe")], 0));
    eq([t.r, t.free, t.stone, t.iron, t.drops.length], [false, 0, [40, 30], true, 0], "2 reserves + iron preserved");
  });
});

suite("[QA-2] 36/36 surface bag: dropJunkIfNeeded entry and dropJunkInline before gatherSurfaceLogs", async (check) => {
  await check("(a) junkDropDue=true: entry hook drops junk, frees slots, budget<=2, 0 wet, iron intact", async () => {
    const t = await run2a();
    record("QA-2a", t.env);
    eq([t.r?.status, t.r?.reason], ["acted", "drop-junk"], "entry drop-junk");
    eq(t.env.list.find((i) => i.name === "cobblestone")?.count, 128, "cobble->128");
    for (const n of ["granite", "andesite", "diorite"]) ok(!t.env.list.some((i) => i.name === n), `${n} dropped`);
    ok(t.env.freeNow() >= 1, "slots freed");
    const s = t.env.snapshot();
    eq([s.gotos <= 2, s.budget <= 2, s.wet, s.iron, s.ironKept, s.ironDropped], [true, true, 0, [0, 0], true, 0], "invariants");
  });
  await check("(b) active cooldown junkDropDue=false: dropJunkInline must free slot BEFORE gather; no collected 0", async () => {
    const t = await run2b(E);
    record("QA-2b", t.env);
    eq([t.due, t.free0], [false, 0], "precondition: cooldown active + bag full");
    ok(t.c0, "collect reached");
    eq(t.c0.free >= 1, true, `free slot at collect (got ${t.c0.free})`);
    eq(t.c0.ok, true, `collect must succeed (${t.c0.message})`);
    eq(t.r?.reason, "gather-pick-wood", `gather result (got ${t.r?.reason})`);
    eq([t.env.gotoLog.length <= 2, t.env.ctx.gotoBudget.count <= 2, t.env.wet.length], [true, true, 0], "budget/wet");
  });
});

suite("[QA-3] surface forced relocate, strict gotoBudget<=2, portalSupplyDeficits and crafting_table unblock", async (check) => {
  await check("(a1) _forceTunnelRelocate consumed, rotation + single shift, allowWet=false, >=10m", async () => {
    const t = await run3a(E, "tunnel"); record("QA-3a-tunnel", t.env);
    ok(t.good, `forced relocate tunnel: ${JSON.stringify({ reason: t.r?.reason, flag: t.flag, promo: t.promo, gotos: t.env.gotoLog.length, moved: +t.moved.toFixed(1) })}`);
    eq([t.env.gotoLog.length, t.env.gotoLog.every((g) => g.allowWet === false), t.env.ctx.gotoBudget.count <= 2, t.env.wet.length], [1, true, true, 0], "budget/allowWet/wet");
    ok(t.moved >= 10, `shifted ${t.moved}`);
  });
  await check("(a2) _forceSupplyResolve consumed, rotation + single shift, allowWet=false, >=10m", async () => {
    const t = await run3a(E, "resolve"); record("QA-3a-resolve", t.env);
    ok(t.good, `forced relocate resolve: ${JSON.stringify({ reason: t.r?.reason, flag: t.flag, promo: t.promo, gotos: t.env.gotoLog.length, moved: +t.moved.toFixed(1) })}`);
    eq([t.env.gotoLog.length, t.env.gotoLog.every((g) => g.allowWet === false), t.env.ctx.gotoBudget.count <= 2, t.env.wet.length], [1, true, true, 0], "budget/allowWet/wet");
  });
  await check("(b1) forced relocate at gotoBudgetLeft===0: flag cleared, 0 additional goto, no hang", async () => {
    const env = mkEnv({ items: toFree([pick(41), pick(250, "iron_pickaxe"), { name: "oak_planks", count: 3 }], 6), logs: [{ x: 503, y: 70, z: -200 }] });
    env.ctx.gotoBudget = { count: 2, used: 2, max: 2 }; env.ctx.state._forceTunnelRelocate = true;
    const r = await E.portalSupplyRecoveryStep(env.bot, env.ctx, sup(), {});
    record("QA-3b-budget0", env);
    eq([env.ctx.state._forceTunnelRelocate, env.gotoLog.length, env.ctx.gotoBudget.count], [false, 0, 2], "flag cleared, 0 goto, budget intact");
    eq([r?.status, r?.reason], ["acted", "gather-pick-wood"], "gather proceeds without hang");
  });
  await check("(b2) shiftForSupplyScout failure: single shift attempt, no double call, flag cleared", async () => {
    const env = mkEnv({ items: toFree([pick(41), pick(250, "iron_pickaxe"), { name: "oak_planks", count: 3 }], 6), logs: [], gotoFails: true });
    env.ctx.state._forceTunnelRelocate = true;
    const r = await E.portalSupplyRecoveryStep(env.bot, env.ctx, sup(), {});
    record("QA-3b-shiftfail", env);
    eq(env.gotoLog.length, 1, "single shift attempt");
    eq([env.gotoLog[0].allowWet, env.ctx.state._forceTunnelRelocate, env.ctx.gotoBudget.count <= 2, env.wet.length], [false, false, true, 0], "allowWet/flag/budget/wet");
    eq([r?.status, r?.reason], ["waiting", "supply-wood"], "falls to waiting supply-wood");
  });
  await check("(c1) kitCoreReady=true, tables=0, planks=5: woodFloor=4 -> craft table 5->1 -> next tick 1/4 wood", async () => {
    const items = BASE_ITEMS(), env = mkEnv({ items });
    const supply = E.portalSupplyDeficits(env.bot, mkSnap(items), { state: env.ctx.state });
    eq([supply.woodFloor, supply.missing.includes("wood"), supply.missing.includes("crafting_table"), supply.kitReady], [4, false, true, false], "contract before table");
    const r = await E.portalSupplyRecoveryStep(env.bot, env.ctx, supply, {});
    record("QA-3c-table", env);
    eq([r?.status, r?.reason], ["acted", "craft-supply-table"], "table crafted");
    const planks = env.list.filter((i) => i.name === "oak_planks").reduce((s, i) => s + i.count, 0), tables = env.list.filter((i) => i.name === "crafting_table").reduce((s, i) => s + i.count, 0);
    eq([planks, tables], [1, 1], "5 planks -> 1 plank + 1 crafting_table");
    const sup2 = E.portalSupplyDeficits(env.bot, mkSnap(env.list), { state: env.ctx.state });
    eq([sup2.kitReady, sup2.woodFloor, sup2.missing.includes("wood"), sup2.planks], [true, 4, true, 1], "after table: 1/4 wood deficit");
  });
  await check("(c2) kitCoreReady=false, tables=0, planks=5: floor stays 8; gather/shift refusal falls into table craft", async () => {
    const items = BASE_ITEMS(), env = mkEnv({ items, logs: [], gotoFails: true });
    const supply = E.portalSupplyDeficits(env.bot, mkSnap(items, { armorPts: 5, shield: false }), { state: env.ctx.state });
    eq([supply.woodFloor, supply.missing.includes("wood")], [8, true], "kitCoreReady=false keeps base wood floor 8");
    const r = await E.portalSupplyRecoveryStep(env.bot, env.ctx, supply, {});
    record("QA-3c-fallthrough", env);
    eq(r?.reason, "craft-supply-table", "surface wood refusal must fall through to crafting_table branch");
    const planks = env.list.filter((i) => i.name === "oak_planks").reduce((s, i) => s + i.count, 0), tables = env.list.filter((i) => i.name === "crafting_table").reduce((s, i) => s + i.count, 0);
    eq([planks, tables], [1, 1], "crafting_table crafted from 5 planks");
  });
  await check("(c3) kitCoreReady=true, tables=0, planks=3 (<4): woodFloor=8", async () => {
    const items = BASE_ITEMS(); items.find((i) => i.name === "oak_planks").count = 3;
    const env = mkEnv({ items });
    const supply = E.portalSupplyDeficits(env.bot, mkSnap(items), { state: env.ctx.state });
    eq([supply.kitReady, supply.woodFloor, supply.missing.includes("wood")], [false, 8, true], "planks<4 keeps floor 8");
    eq(supply.missing.some((m) => ["armor", "shield", "iron_pickaxe", "flint_and_steel"].includes(m)), false, "core kit complete (kitCoreReady true)");
  });
});

suite("[QA-4] in-memory negative control for all 3 key fixes (baseline PASS -> mutant FAIL)", async (check) => {
  await check("(a) anti-overcraft mutant (revert ensurePortalPickaxe sum + ensureStonePickaxeStep healthy guard) breaks QA-1a", async () => {
    const base = await run1a(E);
    eq([base.p1, base.p2, base.picks, base.crafts], [null, null, 2, 0], "baseline QA-1a no overcraft");
    const M = await loadEquip("mutA", (s) => {
      let t = rep(s, `  const stoneSum = working.reduce((sum, item) => sum + (normalizeName(item?.name) === "stone_pickaxe" ? pickRemainingUses(item) : 0), 0);\n  const otherBest = working.reduce((best, item) => normalizeName(item?.name) === "stone_pickaxe" ? best : Math.max(best, pickRemainingUses(item)), 0);\n  const uses = Math.max(stoneSum, otherBest);`, `  const uses = working.reduce((best, item) => Math.max(best, pickRemainingUses(item)), 0);`);
      return rep(t, `  if (healthyCount >= STONE_PICK_CRAFT_BATCH && (bestStoneUses >= minUses || stoneUses >= minUses)) return null;\n`, "");
    });
    const m = await run1a(M);
    ok(m.picks > base.picks && m.crafts > 0, `mutant must overcraft: picks=${m.picks} crafts=${m.crafts}`);
  });
  await check("(b) mutant disabling dropJunkInline before gatherSurfaceLogs fails QA-2b", async () => {
    const base = await run2b(E);
    const M = await loadEquip("mutB", (s) => rep(s, `      if (inventoryFreeSlots(bot) <= 2) await dropJunkInline(bot, ctx).catch(() => false);\n`, `      // mutant: inline drop disabled\n`));
    const m = await run2b(M);
    ok(!m.good, `mutant must not free slots: free=${m.c0?.free} reason=${m.r?.reason}`);
    ok(base.good, `baseline QA-2b must free slots before collect (free=${base.c0?.free} collected0=${base.c0?.message} reason=${base.r?.reason})`);
  });
  await check("(c) mutant disabling forced _forceTunnelRelocate consumption fails QA-3a", async () => {
    const base = await run3a(E, "tunnel");
    ok(base.good, `baseline QA-3a must relocate: ${JSON.stringify({ reason: base.r?.reason, flag: base.flag, gotos: base.env.gotoLog.length })}`);
    const M = await loadEquip("mutC", (s) => rep(s, `      const forcedRelocate = forcedResolve || forcedTunnelRelocateRequested(ctx);`, `      const forcedRelocate = false;`));
    const m = await run3a(M, "tunnel");
    ok(!m.good, `mutant must leave flag/rotate broken: ${JSON.stringify({ reason: m.r?.reason, flag: m.flag, promo: m.promo, gotos: m.env.gotoLog.length })}`);
  });
});

suite("[QA-5] immutable git audit 156423a..d199443, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  const base = "156423a", author = "d199443", eqPath = "agent/src/stages/nether/equipment.js", cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  await check("(a) pinned 1 file +41/-10 (net +31<=45), 6-hunk anchors, 0 diff untouched/frozen/tests, economy 350, speedrun 817/18", async () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon", "branch");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["41", "10", eqPath]], "only equipment.js +41/-10");
    ok(41 - 10 === 31 && 31 <= 45, "net +31 <= +45");
    const dU0 = git("diff", "-U0", base, author, "--", eqPath).split("\n");
    const added = dU0.filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1));
    eq([added.length, dU0.filter((l) => /^-(?!-)/.test(l)).length], [41, 10], "hunk +41/-10");
    const authSrc = git("show", `${author}:${eqPath}`), addTxt = added.join("\n");
    for (const snip of [
      `const kitCoreReady =`,
      `const woodFloor = kitReady || (kitCoreReady && planks >= PORTAL_SUPPLY_READY_WOOD_UNITS) ? PORTAL_SUPPLY_READY_WOOD_UNITS : PORTAL_SUPPLY_MIN.woodUnits;`,
      `const stoneSum = working.reduce((sum, item) => sum + (normalizeName(item?.name) === "stone_pickaxe" ? pickRemainingUses(item) : 0), 0);`,
      `const uses = Math.max(stoneSum, otherBest);`,
      `const healthyCount = stonePicks.filter((entry) => pickRemainingUses(entry) >= 15).length;`,
      `if (healthyCount >= STONE_PICK_CRAFT_BATCH && (bestStoneUses >= minUses || stoneUses >= minUses)) return null;`,
      `const healthyPicks = inventoryItems(bot)`,
      `healthyPicks.slice(0, Math.max(0, healthyPicks.length - STONE_PICK_CRAFT_BATCH))`,
      `if (junkDropDue(bot, ctx)) {`,
      `if (dropped?.status === STAGE_STATUS.ACTED) return dropped;`,
      `if (inventoryFreeSlots(bot) <= 2) await dropJunkInline(bot, ctx).catch(() => false);`,
      `const forcedRelocate = forcedResolve || forcedTunnelRelocateRequested(ctx);`,
      `if (supply.craftingTables >= PORTAL_SUPPLY_MIN.craftingTables || countInventoryRegex(bot, /_planks$/) < 4) {`,
    ]) ok(authSrc.includes(snip) && addTxt.includes(snip), `m2b67 anchor ${snip.slice(0, 55)}`);
    for (const bad of ["127,61,130", "118,22,145", "133,40,118", "109,63,188", "109,61,189", "13,23", "14,24", "sneak = true", "waitForTicks"]) ok(!addTxt.includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(addTxt, /\b(?:[1-9]\d+|\d{3,})\s*,\s*\d+\s*,\s*\d+\b/);
    assert.doesNotMatch(addTxt, /\b\d+\s*,\s*\d+\b/);
    for (const f of [cast, "agent/src/stages/overworld/portal.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", `untouched ${f}`);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const csrc = git("show", `${author}:${cast}`), csrc0 = git("show", `${base}:${cast}`);
    eq(git("diff", base, author, "--", cast), "", "speedrun-cast 0 diff");
    eq([lines(csrc), lines(csrc) <= 840, lines(csrc0)], [817, true, 817], "speedrun-cast 817/817");
    eq(csrc.split("\n").filter((l) => /^\s*import\b/.test(l)), ['import { Vec3 } from "vec3";'], "Vec3-only");
    const S = await import(new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url));
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort(), "18 exports"); ok(names.length === 18, "18 exports count");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(csrc), planLit(csrc0), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]], "MOLD shape");
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN frozen");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}..${author}`);
  });
  await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], no iron drop, 0 sneak/listeners), 0 warnings, <=520 lines, clean EOF", async () => {
    ok(ledger.length >= 8, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.gotos <= 2, e.budget <= 2, e.wet, e.iron, e.ironKept, e.ironDropped, e.sneak, e.listeners], [true, true, 0, [0, 0], true, 0, 0, 0], e.label);
    await settle(); eq(warnings, [], "0 warnings");
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    ok(n <= 520, `wc ${n} <= 520`); ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"d199443"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
