import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";
import * as barter from "../src/stages/nether/barter.js";
import { pickTunnelGoldTarget } from "../src/stages/nether/gold-route.js";
import { createNetherExpeditionStage } from "../src/stages/nether/expedition.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src);
const read = url => readFileSync(url, "utf8");
const lines = code => code.split("\n").length - 1;
const barterSrc = read(new URL("barter.js", nether));
const travel = read(new URL("travel.js", nether)), bioSrc = read(new URL("biome-exit.js", nether)), dcSrc = read(new URL("direct-carve.js", nether));

function collect(run) {
  const errors = [];
  return run(async (label, fn) => {
    try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); }
  }).then(() => { if (errors.length) assert.fail(errors.join("\n")); });
}
function mob(name, x, y, z, extra = {}) {
  return { id: 2, name, type: "mob", position: new Vec3(x, y, z), height: 1.8, isValid: true, health: 20, metadata: {}, ...extra };
}
function scenario(opts = {}) {
  const at = opts.at ?? new Vec3(6, 50, 0), biome = opts.biome ?? (() => "nether_wastes");
  const base = opts.terrain ?? ((x, y) => y <= 49 ? "netherrack" : "air");
  const ores = (opts.ores ?? []).map(p => ({ x: p.x, y: p.y ?? 50, z: p.z }));
  const oreset = new Set(ores.map(p => p.x + "," + p.y + "," + p.z));
  const terrain = (x, y, z) => oreset.has(x + "," + y + "," + z) ? "nether_gold_ore" : base(x, y, z);
  const actions = [], goals = [], tosses = [], equips = [], digs = [], controls = [];
  const items = opts.items ?? [{ name: "iron_pickaxe", type: 1, slot: 0, count: 1, maxDurability: 250, durabilityUsed: 7 }, { name: "stone_pickaxe", type: 2, slot: 3, count: 1, maxDurability: 131, durabilityUsed: 5 }];
  if (opts.gold) items.push({ name: "gold_ingot", type: 266, slot: 1, count: opts.gold });
  if (opts.nuggets) items.push({ name: "gold_nugget", type: 264, slot: 2, count: opts.nuggets });
  const entities = opts.entities ?? {};
  const bot = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: at.clone ? at.clone() : new Vec3(at.x, at.y, at.z), height: 1.8, onGround: true, metadata: [0] },
    game: { dimension: "the_nether" }, entities, health: 20, food: 20, heldItem: items[0],
    inventory: { items: () => items, slots: [] }, registry: { blocksByName: {}, biomes: {} },
    world: { getColumnAt: p => ({ getBiome: () => biome(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }) },
    blockAt(pos) {
      const x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z));
      const name = terrain(x, y, z);
      if (name == null) return null;
      return { position: new Vec3(x, y, z), name, biome: biome(x, y, z), boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire)$/.test(name) ? "empty" : "block", waterlogged: false };
    },
    async toss(type, meta, count) { const it = items.find(i => i.name === "gold_ingot"); if (it) it.count -= count; tosses.push({ type, meta, count }); },
    async equip(item, where) { equips.push([item.name, where]); this.heldItem = item; },
    async dig(block) { digs.push({ x: block.position.x, y: block.position.y, z: block.position.z }); },
    lookAt: async () => {}, clearControlStates: () => {},
    setControlState: (k, on) => controls.push([k, on]),
    pathfinder: { movements: { canDig: true }, setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      goals.push({ x: goal.x, y: goal.y, z: goal.z });
      if (opts.stationary !== true) bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
      queueMicrotask(() => bot.emit("goal_reached", goal));
    } },
  });
  const distOf = p => Math.hypot(p.x + 0.5 - bot.entity.position.x, p.y - bot.entity.position.y, p.z + 0.5 - bot.entity.position.z);
  bot.findBlocks = (o = {}) => {
    let list = ores.filter(p => (o.maxDistance == null || distOf(p) <= o.maxDistance) && (!o.matching || o.matching(bot.blockAt(new Vec3(p.x, p.y, p.z)))));
    list.sort((a, b) => distOf(a) - distOf(b));
    if (typeof o.useExtraInfo === "function") list = list.filter(p => o.useExtraInfo(bot.blockAt(new Vec3(p.x, p.y, p.z))));
    return list.slice(0, o.count ?? list.length).map(p => new Vec3(p.x, p.y, p.z));
  };
  bot.findBlock = (o = {}) => {
    let list = ores.filter(p => (o.maxDistance == null || distOf(p) <= o.maxDistance) && (!o.matching || o.matching(bot.blockAt(new Vec3(p.x, p.y, p.z)))));
    list.sort((a, b) => distOf(a) - distOf(b));
    if (typeof o.useExtraInfo === "function") list = list.filter(p => o.useExtraInfo(bot.blockAt(new Vec3(p.x, p.y, p.z))));
    return list.length ? bot.blockAt(new Vec3(list[0].x, list[0].y, list[0].z)) : null;
  };
  const state = opts.state ?? {};
  const exact = { gold_ingot: opts.gold ?? 0, gold_nugget: opts.nuggets ?? 0, ender_pearl: 0, ...(opts.exact || {}) };
  const snapshot = opts.snapshot ?? { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact } };
  const ctx = {
    state, snapshot, mcData: opts.mcData, log: () => {}, gotoBudget: opts.gotoBudget ?? { count: 0, max: 2 },
    control: opts.control, token: opts.token,
    executeAction: async (b, action) => {
      actions.push(action);
      if (action?.type === "dig") digs.push({ x: action.x, y: action.y, z: action.z });
      return opts.onAction ? await opts.onAction(action, bot) : { ok: true };
    },
  };
  return { bot, ctx, state, items, actions, goals, tosses, equips, digs, controls, entities, snapshot };
}
async function loadBarter(edit) {
  assert.equal(barterSrc.split(edit[0]).length, 2, "unique mutant site " + edit[0]);
  const code = barterSrc.replace(edit[0], edit[1]).replace(/from "([^"]+)"/g, (_, spec) => 'from "' + (spec.startsWith(".") ? new URL(spec, nether).href : import.meta.resolve(spec)) + '"');
  return import("data:text/javascript;base64," + Buffer.from(code + "\n//# sourceURL=qa25-barter.js").toString("base64"));
}
const P_X = 0, P_Y = 50, P_Z = 0;

async function eastRetreat(api) {
  const w = scenario({ at: new Vec3(6, 50, 0), entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
  const r = await api.barterStep(w.bot, w.ctx);
  assert.equal(r.status, "acted", "retreat status " + r.status + " " + (r.reason || r.message));
  assert.equal(r.reason, "gold-piglin-retreat", "retreat reason " + r.reason + " " + r.message);
  const g = w.actions.filter(a => a.type === "goto")[0];
  assert.ok(g && Math.hypot(g.x - P_X, g.y - P_Y, g.z - P_Z) > 16, "target beyond 16m " + JSON.stringify(g));
  assert.equal(w.ctx.gotoBudget.count, 1, "goto budget <= 2 and spent once");
  assert.equal(w.digs.length, 0, "no digs");
  assert.equal(w.actions.some(a => a.type === "dig"), false, "no dig actions");
  assert.equal(w.items.find(i => i.name === "iron_pickaxe").durabilityUsed, 7, "iron pickaxe untouched");
  const rec = w.state._plannerPiglinScout?._lastTraderPos;
  assert.ok(rec && rec.x === P_X && rec.z === P_Z, "calm trader remembered " + JSON.stringify(rec));
}
async function southRetreat() {
  const w = scenario({ at: new Vec3(0, 50, -6), entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
  const r = await barter.barterStep(w.bot, w.ctx);
  assert.equal(r.status, "acted", "south retreat status " + r.status + " " + (r.reason || r.message));
  assert.equal(r.reason, "gold-piglin-retreat", "south retreat reason");
  const g = w.actions.filter(a => a.type === "goto")[0];
  assert.ok(g && Math.hypot(g.x - P_X, g.y - P_Y, g.z - P_Z) > 16, "south target beyond 16m " + JSON.stringify(g));
  const rec = w.state._plannerPiglinScout?._lastTraderPos;
  assert.ok(rec && rec.x === P_X && rec.z === P_Z, "south calm trader remembered");
}
async function batchRestock(api) {
  const w = scenario({
    at: new Vec3(6, 50, 0), gold: 3, entities: { 2: mob("piglin", 3, 50, 0) },
    state: { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } } },
  });
  const r = await api.barterStep(w.bot, w.ctx);
  assert.equal(w.state._plannerPiglinScout._barterGoldRestock.active, true, "equiv=3 must stay in restock");
  assert.equal(w.tosses.length, 0, "no single-ingot offer during restock, result=" + r.status + " " + (r.milestone || r.reason || r.message));
}
async function westReturn(api) {
  const w = scenario({ at: new Vec3(4, 50, 0), gold: 4, state: { _plannerPiglinScout: { slot: 0, ring: 0, _lastTraderPos: { x: -20, y: 50, z: 0, at: Date.now(), emptyChecks: 0 } } } });
  const r = await api.barterStep(w.bot, w.ctx);
  assert.equal(r.status, "acted", "return scout status " + r.status + " " + (r.reason || r.message));
  const g = w.goals[0];
  assert.ok(g && g.x < 4, "must move west toward trader, got " + JSON.stringify(g));
}

describe("m2s-25 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });

  it("[QA-1] goldPiglinGuardStep retreat safety and trader memory", () => collect(async check => {
    await check("1a east retreat", () => eastRetreat(barter));
    await check("1a south retreat", () => southRetreat());
    await check("1a lava ring blocked", async () => {
      const ring = (x, y, z) => y <= 49 ? "netherrack" : (x === 6 && z === 0 && y <= 51) ? "air" : "lava";
      const w = scenario({ at: new Vec3(6, 50, 0), terrain: ring, entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "blocked", "lava ring status " + r.status + " " + (r.reason || r.message));
      assert.equal(r.reason, "gold-piglin-guard", "lava ring reason " + r.reason);
      assert.equal(w.ctx.gotoBudget.count, 0, "lava ring goto budget untouched");
      assert.equal(w.actions.filter(a => a.type === "goto").length, 0, "lava ring zero goto");
    });
    for (const [label, mobj, extraState] of [
      ["1b brute", mob("piglin_brute", 2, 50, 0), {}],
      ["1b angry", mob("piglin", 2, 50, 0, { angry: true }), {}],
      ["1b banned", mob("piglin", 2, 50, 0), { barterBannedPiglins: { "id:2": Date.now() + 120000 } }],
    ]) {
      await check(label, async () => {
        const w = scenario({ at: new Vec3(6, 50, 0), entities: { 2: mobj }, state: extraState });
        const r = await barter.barterStep(w.bot, w.ctx);
        assert.equal(r.status, "acted", label + " retreat status " + r.status + " " + (r.reason || r.message));
        assert.equal(r.reason, "gold-piglin-retreat", label + " retreat reason " + r.reason);
        assert.equal(w.state._plannerPiglinScout?._lastTraderPos ?? null, null, label + " must not be recorded as trader: " + JSON.stringify(w.state._plannerPiglinScout?._lastTraderPos));
      });
    }
    await check("1c 90-degree flank retreat", async () => {
      const wall = (x, y, z) => y <= 49 ? "netherrack" : (x === 6 && z >= -30 && z <= 10) ? (y <= 51 ? "basalt" : "air") : "air";
      const w = scenario({ at: new Vec3(5, 50, 0), terrain: wall, entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "flank must retreat, got " + r.status + " " + (r.reason || r.message));
      const g = w.actions.filter(a => a.type === "goto")[0];
      assert.ok(g, "flank goto missing");
      assert.ok(g.z > 0.5, "flank target must be north z>0, got " + JSON.stringify(g));
      assert.ok(Math.hypot(g.x - P_X, g.y - P_Y, g.z - P_Z) > 5.5, "flank target must be >5.5m, got " + JSON.stringify(g));
    });
    await check("1c dy=+1 step retreat", async () => {
      const step = (x, y, z) => {
        if (y <= 49) return "netherrack";
        if (x >= 7 && Math.abs(z) <= 1) return y === 50 ? "basalt" : "air";
        if (x >= 4 && x <= 6 && Math.abs(z) <= 1 && (y === 50 || y === 51)) return "air";
        return "basalt";
      };
      const w = scenario({ at: new Vec3(5, 50, 0), terrain: step, entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "step retreat must act, got " + r.status + " " + (r.reason || r.message));
      const g = w.actions.filter(a => a.type === "goto")[0];
      assert.ok(g && g.y === 51, "step retreat must target y=51, got " + JSON.stringify(g));
    });
    await check("1d canDig leak", async () => {
      const w = scenario({ at: new Vec3(6, 50, 0), entities: { 2: mob("piglin", 2, 50, 0) } });
      w.bot.pathfinder = { movements: {} };
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "canDig retreat status " + r.status + " " + (r.reason || r.message));
      assert.equal(w.bot.pathfinder.movements.canDig, undefined, "movements.canDig must not leak false");
    });
    await check("1e one-block bridge over lava rejected", async () => {
      const bridge = (x, y, z) => {
        if (x >= 5 && z === 0) return y <= 47 ? "basalt" : (y === 48 || y === 49) ? "basalt" : "air";
        if (x >= 5 && Math.abs(z) === 1) return y >= 31 && y <= 60 ? "lava" : "air";
        return y <= 49 ? "netherrack" : "basalt";
      };
      const w = scenario({ at: new Vec3(5, 50, 0), terrain: bridge, entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "blocked", "1-block bridge must be rejected, got " + r.status + " " + (r.reason || r.message));
      assert.equal(r.reason, "gold-piglin-guard", "bridge reason " + r.reason);
      assert.equal(w.actions.filter(a => a.type === "goto").length, 0, "must not walk onto lava bridge");
    });
  }));

  it("[QA-2] restock batch, 18..32m guard deadlock and ore filters", () => collect(async check => {
    const mcData = { itemsByName: { gold_ingot: { id: 266, name: "gold_ingot" } } };
    await check("2a craft from 9 nuggets without retreat", async () => {
      const w = scenario({ at: new Vec3(6, 50, 0), nuggets: 9, mcData, entities: { 2: mob("piglin", 3, 50, 0) } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "nugget craft status " + r.status + " " + (r.reason || r.message));
      assert.match(r.message, /crafted gold_ingot from 9 nuggets/);
      assert.equal(w.actions.some(a => a.type === "goto"), false, "craft must not retreat first");
      assert.equal(w.tosses.length, 0, "craft consumes the beat");
      assert.equal(w.state._plannerPiglinScout?._barterGoldRestock ?? null, null, "craft path must not start restock");
    });
    await check("2a restock creation targetIngots 4", async () => {
      const w = scenario({ at: new Vec3(6, 50, 0), gold: 0, nuggets: 0 });
      await barter.barterStep(w.bot, w.ctx);
      const rs = w.state._plannerPiglinScout?._barterGoldRestock;
      assert.ok(rs && rs.active === true && rs.targetIngots === 4 && Number.isFinite(Number(rs.startedAt)), "restock not armed: " + JSON.stringify(rs));
    });
    await check("2a equiv=3 stays restocking", () => batchRestock(barter));
    await check("2a equiv=4 completes restock and offers", async () => {
      const w = scenario({
        at: new Vec3(6, 50, 0), gold: 4, entities: { 2: mob("piglin", 3, 50, 0) },
        state: { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } } },
      });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(w.state._plannerPiglinScout._barterGoldRestock.active, false, "equiv=4 must finish restock");
      assert.equal(r.milestone, "BARTER_OFFER", "equiv=4 must proceed to offer: " + r.status + " " + (r.reason || r.message));
      assert.equal(w.tosses.length, 1, "one offer after restock");
    });
    await check("2a 90s timeout with equiv>=1 finishes restock", async () => {
      const w = scenario({
        at: new Vec3(6, 50, 0), gold: 1, entities: { 2: mob("piglin", 3, 50, 0) },
        state: { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now() - 91000, targetIngots: 4 } } },
      });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(w.state._plannerPiglinScout._barterGoldRestock.active, false, "90s+equiv1 must finish restock");
      assert.equal(r.milestone, "BARTER_OFFER", "90s timeout must offer: " + r.status + " " + (r.reason || r.message));
      assert.equal(w.tosses.length, 1, "offer after 90s restock timeout");
    });
    await check("2a single ingot offers immediately without restock", async () => {
      const w = scenario({ at: new Vec3(6, 50, 0), gold: 1, entities: { 2: mob("piglin", 3, 50, 0) } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.milestone, "BARTER_OFFER", "gold=1 must offer at once: " + r.status + " " + (r.reason || r.message));
      assert.equal(w.tosses.length, 1, "immediate single offer");
    });
    await check("2b 18..32m guard falls through to scoutStep(gold)", async () => {
      const w = scenario({
        at: new Vec3(18, 50, 0), ores: [{ x: 10, y: 50, z: 0 }], entities: { 2: mob("piglin", P_X, P_Y, P_Z) },
        state: { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } } },
      });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "18..32m guard deadlocked: " + r.status + " " + (r.reason || r.message));
      assert.equal(w.actions.some(a => a.type === "dig"), false, "must not dig ore within 17m of piglin");
      assert.equal(w.actions.some(a => a.type === "dig" && a.x <= 17), false, "no dig on piglin-near ore");
      assert.ok(!w.state._oreFailBan?.["10,50,0"] && !w.state.memory?.unreachableIronOres?.["10,50,0"], "near ore must not be 300s-banned");
      assert.ok(w.goals.length >= 1, "scoutStep(gold) must issue a scout move");
    });
    await check("2c findPiglinSafeGoldOre count truncation", async () => {
      const unsafe = [];
      for (let x = 13; x <= 17 && unsafe.length < 40; x++) for (let z = -5; z <= 5 && unsafe.length < 40; z++) {
        if (Math.hypot(x, z) > 17 || Math.hypot(x + 0.5 - 20, z + 0.5) >= 8.5) continue;
        unsafe.push({ x, y: 50, z });
      }
      assert.equal(unsafe.length, 40, "synthetic unsafe ore count");
      const w = scenario({
        at: new Vec3(20, 50, 0), ores: [...unsafe, { x: 28, y: 50, z: 0 }], entities: { 2: mob("piglin", P_X, P_Y, P_Z) },
        state: { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } } },
      });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "truncated findBlocks lost safe ore: " + r.status + " " + (r.reason || r.message));
      const dig = w.actions.find(a => a.type === "dig");
      assert.ok(dig && dig.x === 28 && dig.y === 50 && dig.z === 0, "must dig safe ore at x=28, got " + JSON.stringify(dig));
      assert.equal(w.actions.some(a => a.type === "dig" && a.x <= 17), false, "must not dig piglin-near ore");
      assert.ok(!w.state._oreFailBan?.["10,50,0"] && !w.state.memory?.unreachableIronOres?.["10,50,0"], "no ban on piglin-near ore");
    });
    await check("2d pickTunnelGoldTarget rejects committed ore within 17m", () => {
      const now = Date.now();
      const w = scenario({ at: new Vec3(20, 50, 0), ores: [{ x: 10, y: 50, z: 0 }, { x: 30, y: 50, z: 0 }], entities: { 2: mob("piglin", P_X, P_Y, P_Z) } });
      const state = { _plannerPiglinScout: { _barterGoldRestock: { active: true } } };
      const ctx = { state, log: () => {} };
      const course = { committedGoldTarget: { x: 10, y: 50, z: 0, at: now, stalls: 0 } };
      const out = pickTunnelGoldTarget(w.bot, ctx, now, course);
      assert.ok(out && out.x === 30 && out.y === 50 && out.z === 0, "must pick safe ore x=30, got " + JSON.stringify(out));
      assert.ok(!course.goldTunnelBans?.["10,50,0"] && !state._oreFailBan?.["10,50,0"], "must not ban committed ore");
    });
  }));

  it("[QA-3] remembered trader return, cleanup and basalt_deltas reroute", () => collect(async check => {
    await check("3a return west in nether_wastes", () => westReturn(barter));
    await check("3a return +z symmetry", async () => {
      const w = scenario({ at: new Vec3(4, 50, 0), gold: 4, state: { _plannerPiglinScout: { slot: 0, ring: 0, _lastTraderPos: { x: 4, y: 50, z: 20, at: Date.now(), emptyChecks: 0 } } } });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "acted", "south return status " + r.status + " " + (r.reason || r.message));
      const g = w.goals[0];
      assert.ok(g && g.z > 0, "must move +z toward trader, got " + JSON.stringify(g));
    });
    await check("3a two empty checks within 8m clear memory", async () => {
      const trader = { x: 6, y: 50, z: 0, at: Date.now(), emptyChecks: 0 };
      const w = scenario({ at: new Vec3(4, 50, 0), gold: 4, stationary: true, state: { _plannerPiglinScout: { slot: 0, ring: 0, _lastTraderPos: trader } } });
      await barter.barterStep(w.bot, w.ctx);
      assert.equal(w.state._plannerPiglinScout._lastTraderPos.emptyChecks, 1, "first near empty check counts");
      await barter.barterStep(w.bot, w.ctx);
      assert.equal(w.state._plannerPiglinScout._lastTraderPos ?? null, null, "second near empty check clears memory");
    });
    await check("3a TTL 600s clears memory", async () => {
      const w = scenario({ at: new Vec3(4, 50, 0), gold: 4, stationary: true, state: { _plannerPiglinScout: { slot: 0, ring: 0, _lastTraderPos: { x: -20, y: 50, z: 0, at: Date.now() - 700000, emptyChecks: 0 } } } });
      await barter.barterStep(w.bot, w.ctx);
      assert.equal(w.state._plannerPiglinScout._lastTraderPos ?? null, null, "expired trader memory cleared");
    });
    await check("3a >96m clears memory", async () => {
      const w = scenario({ at: new Vec3(4, 50, 0), gold: 4, stationary: true, state: { _plannerPiglinScout: { slot: 0, ring: 0, _lastTraderPos: { x: -120, y: 50, z: 0, at: Date.now(), emptyChecks: 0 } } } });
      await barter.barterStep(w.bot, w.ctx);
      assert.equal(w.state._plannerPiglinScout._lastTraderPos ?? null, null, "far trader memory cleared");
    });
    const memCourses = () => ({
      _plannerBarter: { piglinId: 2, startedAt: Date.now() },
      _plannerPiglinScout: { slot: 0, ring: 0, _lastTraderPos: { x: -20, y: 50, z: 0, at: Date.now(), emptyChecks: 0 }, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } },
      _plannerGoldScout: { slot: 0, ring: 0, _lastTraderPos: { x: -20, y: 50, z: 0, at: Date.now(), emptyChecks: 0 }, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } },
    });
    const completeSnap = () => ({
      dimension: "the_nether", hp: 20, food: 20, fireResistance: { bottles: 1, effectTicks: 0 },
      armor: { hasGoldHelmet: true, points: 11, shieldOffhand: true, slots: { torso: { name: "iron_chestplate" }, legs: { name: "iron_leggings" } } },
      inventory: { exact: { ender_pearl: 12, gold_ingot: 4 }, foodPoints: 16 },
    });
    const clean = state => {
      for (const key of ["_plannerPiglinScout", "_plannerGoldScout"]) {
        assert.equal(state[key]._lastTraderPos ?? null, null, key + " trader memory cleared");
        assert.equal(state[key]._barterGoldRestock ?? null, null, key + " restock cleared");
      }
    };
    await check("3a barterStep barterComplete cleanup", async () => {
      const snap = completeSnap(), state = memCourses();
      assert.equal(barter.barterComplete(snap), true, "snapshot must be barter-complete");
      const w = scenario({ at: new Vec3(4, 50, 0), snapshot: snap, state });
      const r = await barter.barterStep(w.bot, w.ctx);
      assert.equal(r.status, "done", "barterComplete status " + r.status);
      assert.equal(state._plannerBarter, null, "tx cleared");
      clean(state);
    });
    await check("3a expedition barterComplete cleanup", async () => {
      const snap = completeSnap(), state = memCourses();
      state.fortressContact = { x: 24, y: 50, z: 0 };
      state.plannerMetrics = {};
      const w = scenario({ at: new Vec3(4, 50, 0), snapshot: snap, state });
      const out = await createNetherExpeditionStage().step(w.bot, w.ctx);
      assert.ok(out && typeof out === "object", "expedition step result");
      assert.equal(state._plannerBarter, null, "expedition clears tx");
      clean(state);
    });
    for (const [label, trader] of [["3b west", { x: -20, y: 50, z: 0 }], ["3b south", { x: 4, y: 50, z: 20 }]]) {
      await check(label, async () => {
        const course = { slot: 0, ring: 0, _lastPiglinBiomePos: null, biomeExitMacroHeading: { dx: 1, dz: 0 }, _lastTraderPos: { ...trader, at: Date.now(), emptyChecks: 0 } };
        const w = scenario({ at: new Vec3(4, 50, 0), gold: 4, biome: () => "basalt_deltas", state: { _plannerPiglinScout: course } });
        const r = await barter.barterStep(w.bot, w.ctx);
        assert.equal(r.status, "acted", label + " basalt exit status " + r.status + " " + (r.reason || r.message));
        const g = w.goals[0];
        assert.ok(g, label + " basalt exit goto missing");
        if (trader.x < 4) assert.ok(g.x < 4, label + " must head west toward trader, got " + JSON.stringify(g));
        else assert.ok(g.z > 0, label + " must head +z toward trader, got " + JSON.stringify(g));
      });
    }
  }));

  it("[QA-4] three independent in-memory mutants", async () => {
    await eastRetreat(barter);
    const noGuard = await loadBarter(["async function goldPiglinGuardStep(bot, ctx, state, budget) {", "async function goldPiglinGuardStep(bot, ctx, state, budget) { return blocked('qa-mutant-disabled', { phase: 'barter', reason: 'gold-piglin-guard' });"]);
    await assert.rejects(eastRetreat(noGuard), { code: "ERR_ASSERTION" });
    await batchRestock(barter);
    const noRestock = await loadBarter(["const restock = barterCourse(state)?._barterGoldRestock;", "const restock = null;"]);
    await assert.rejects(batchRestock(noRestock), { code: "ERR_ASSERTION" });
    await westReturn(barter);
    const noTraderDir = await loadBarter(["function traderDirection(course, me, now) {", "function traderDirection(course, me, now) { return null;"]);
    await assert.rejects(westReturn(noTraderDir), { code: "ERR_ASSERTION" });
  });

  it("[QA-5] pinned audit, DAG, prototype and hygiene", async () => {
    pinned(); dag(); hygiene(); await pins();
  });
});

function gitDiff(from, to, args = [], paths = []) {
  assert.ok(from === "a69ff09" || from === "875ed33", "pinned from");
  assert.equal(to, "93bba9d", "pinned to");
  assert.ok(args.every(s => s === "--numstat"), "only numstat allowed");
  return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const num = gitDiff("a69ff09", "93bba9d", ["--numstat"], ["agent/src/"]).trim().split("\n");
  assert.deepEqual(num.map(s => s.split("\t")[2]), ["agent/src/stages/nether/barter.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js"]);
  const sizes = { barter: 377, expedition: 214, "gold-route": 199, travel: 496, "biome-exit": 148, "direct-carve": 180, "cavern-escape": 196, "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348 };
  for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name + ".js", nether))), n, name);
  assert.ok(lines(read(new URL("expedition.js", nether))) <= 220, "expedition <= 220");
  assert.ok(lines(read(new URL("gold-route.js", nether))) <= 200, "gold-route <= 200");
  const paths = ["agent/src/stages/nether/equipment.js", "agent/src/stages/nether/travel.js", "agent/src/stages/nether/biome-exit.js",
    "agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/gold-scan.js",
    "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/nether-survival.js",
    ":(glob)agent/src/**/combat*", ":(glob)agent/src/**/combat/**", ":(glob)agent/src/**/goal-planner.js",
    ":(glob)agent/src/**/snapshot.js", ":(glob)agent/src/**/nether-fortress.js", ":(glob)agent/src/**/nether-blaze-farm.js",
    ":(glob)agent/src/**/nether-roof.js", ":(glob)agent/src/**/core/**", ":(glob)agent/src/**/actions.js",
    ":(glob)agent/src/**/portal*", ":(glob)agent/src/**/overworld/**", "agent/test/"];
  assert.equal(gitDiff("a69ff09", "93bba9d", [], paths), "", "untouched pinned paths");
  const cores = ["progression", "selftest", "insurance"].map(n => ":(glob)agent/src/**/" + n + ".js");
  assert.equal(gitDiff("875ed33", "93bba9d", [], cores), "", "frozen cores from 875ed33");
  assert.equal(gitDiff("a69ff09", "93bba9d", [], cores), "", "frozen cores from a69ff09");
  const added = gitDiff("a69ff09", "93bba9d").split("\n").filter(s => /^\+[^+]/.test(s));
  assert.doesNotMatch(added.join("\n").replace(/\s+/g, ""), /-(?:62|67|59|50|39|64|84)\b|4,54,-67/);
  assert.doesNotMatch(added.join("\n"), /\bwest\b|(?:\bdx|\.x)\s*(?:===?|<=?)\s*(?:-1|0)\b/i);
}
function dag() {
  const imports = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
  const files = new Set(readdirSync(nether).filter(f => f.endsWith(".js")).map(f => new URL(f, nether).href)), visited = new Set(), stack = [], cycles = [];
  const visit = file => { if (stack.includes(file)) return cycles.push([...stack, file]); if (visited.has(file)) return; stack.push(file); for (const spec of imports(read(new URL(file)))) { if (!spec.startsWith(".")) continue; const next = new URL(spec, file).href; if (files.has(next)) visit(next); } stack.pop(); visited.add(file); };
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href));
  assert.deepEqual(cycles, [], "nether DAG cycles");
  assert.deepEqual(imports(bioSrc), ["vec3", "../../planner/snapshot.js"]);
  assert.doesNotMatch(dcSrc, /pathfinder|goals|scoutGoto/);
  assert.ok((travel.match(/Date\.now\(\)\s*\+\s*40\b/g) || []).length >= 2, "40ms BFS deadline kept in travel.js");
  assert.equal(lines(read(new URL("combat-reflex.js", src))), 1386);
}
async function pins() {
  const { CombatReflex } = await import(new URL("combat-reflex.js", src));
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
}
function hygiene() {
  const self = read(new URL(import.meta.url));
  assert.ok(lines(self) <= 500 && self.endsWith("\n"), "test size and clean EOF");
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s), "forbidden literal " + s);
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.doesNotMatch(self, /\.(?:skip|todo|only)\s*\(/);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
}
