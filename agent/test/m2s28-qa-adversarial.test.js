import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Vec3 } from "vec3";
import { barterStep, nearestCalmPiglin } from "../src/stages/nether/barter.js";
import { directCarveStep } from "../src/stages/nether/direct-carve.js";

const root = new URL("../../", import.meta.url);
const src = new URL("../src/", import.meta.url);
const NON_SOLID = /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/;
const T0 = 1_900_000_000_000;
const lines = s => s.split("\n").length - 1;
const read = f => readFileSync(new URL(f, src), "utf8");

async function at(now, fn) { const real = Date.now; Date.now = () => now; try { return await fn(); } finally { Date.now = real; } }

async function collect(run) {
  const errors = [];
  await run(async (label, fn) => {
    try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); }
  });
  if (errors.length) assert.fail(errors.join("\n"));
}

function gridBot({ x = 0.5, y = 48, z = 0.5, cells = {}, piglins = [], extraItems = [], onDig = null }) {
  const map = new Map(Object.entries(cells)), dug = [], pickNames = [];
  const pick = { name: "stone_pickaxe", count: 1, slot: 0, type: 1, maxDurability: 131, durabilityUsed: 1 };
  const items = [pick, ...extraItems];
  const nameAt = (bx, by, bz) => map.get(`${bx},${by},${bz}`) ?? (by < 47 ? "netherrack" : "air");
  const bot = Object.assign(new EventEmitter(), {
    username: "qa", health: 20, food: 20, quickBarSlot: 0,
    entity: { id: 1, name: "player", type: "player", position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8, yaw: 0, pitch: 0, eyeHeight: 1.62, isValid: true },
    entities: {}, game: { dimension: "the_nether" },
    inventory: { slots: [pick], items: () => items },
    heldItem: pick,
    pathfinder: { movements: {}, goal: null, setGoal(g) { this.goal = g; } },
    blockAt(pos) {
      const bx = Math.floor(Number(pos.x)), by = Math.floor(Number(pos.y)), bz = Math.floor(Number(pos.z));
      const n = nameAt(bx, by, bz);
      return { position: new Vec3(bx, by, bz), name: n, boundingBox: NON_SOLID.test(n) ? "empty" : "block" };
    },
    setControlState() {}, clearControlStates() {}, lookAt: async (p) => { if (p && Number.isFinite(Number(p.y))) bot.entity.position = new Vec3(Number(p.x), Math.round(Number(p.y) - 1.62), Number(p.z)); }, look: async () => {},
    equip: async (item) => { bot.heldItem = item; return true; },
    dig: async (blk) => {
      const bx = Math.floor(blk.position.x), by = Math.floor(blk.position.y), bz = Math.floor(blk.position.z), k = `${bx},${by},${bz}`;
      dug.push(k); pickNames.push(bot.heldItem?.name); map.set(k, "air"); onDig?.(bx, by, bz, map); return true;
    },
    stopDigging() {}, findBlock: () => null, findBlocks: () => [], attack: async () => {}, consume: async () => {}, placeBlock: async () => {}, toss: async () => {},
    activateItem() {}, deactivateItem() {},
  });
  bot.entities[1] = bot.entity;
  for (const p of piglins) bot.entities[p.id] = p;
  return { bot, map, dug, pickNames, items };
}

const piglinAt = (id, x, y, z) => ({ id, name: "piglin", type: "mob", health: 20, isValid: true, position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0) });
const netherSnap = (exact = {}) => ({ dimension: "the_nether", armor: { hasGoldHelmet: true }, inventory: { exact }, fireResistance: {} });
async function runStep(bot, state, o = {}) {
  const ctx = { snapshot: o.snapshot || netherSnap(), state, log: () => {}, executeAction: o.executeAction || (async () => ({ ok: true })), gotoBudget: o.gotoBudget || { count: 0, max: 2 } };
  if (o.planner) ctx.planner = o.planner;
  return await barterStep(bot, ctx);
}

const nBase = () => ({
  "0,47,0": "basalt", "0,48,-1": "basalt", "0,49,-1": "basalt", "0,47,-1": "basalt",
  "0,48,-2": "basalt", "0,49,-2": "basalt", "0,48,-3": "basalt",
  "0,48,1": "lava", "0,49,1": "lava", "0,47,1": "lava",
  "1,48,0": "obsidian", "1,49,0": "obsidian", "1,47,0": "obsidian",
  "-1,48,0": "lava", "-1,49,0": "lava", "-1,47,0": "lava",
  "1,48,-1": "basalt", "1,49,-1": "basalt", "1,47,-1": "basalt",
  "-1,48,-1": "basalt", "-1,49,-1": "basalt", "-1,47,-1": "basalt",
});
const eBase = () => ({
  "0,47,0": "basalt", "1,48,0": "basalt", "1,49,0": "basalt", "1,47,0": "basalt", "2,48,0": "basalt", "2,49,0": "basalt", "2,47,0": "basalt", "3,48,0": "basalt",
  "1,48,1": "basalt", "1,49,1": "basalt", "1,48,-1": "basalt", "1,49,-1": "basalt", "1,47,1": "basalt", "1,47,-1": "basalt",
  "0,48,-1": "lava", "0,49,-1": "lava", "0,47,-1": "lava", "0,48,1": "lava", "0,49,1": "lava", "0,47,1": "lava",
  "-1,48,0": "lava", "-1,49,0": "lava", "-1,47,0": "lava",
});
const a1aCells = () => ({
  ...nBase(), "0,48,-2": "lava", "0,49,-2": "lava",
  "1,48,0": "nether_gold_ore", "1,49,0": "nether_gold_ore", "-1,48,0": "nether_gold_ore", "-1,49,0": "nether_gold_ore",
  "0,48,1": "basalt", "0,49,1": "basalt", "0,47,1": "basalt", "0,48,2": "basalt", "0,49,2": "basalt", "0,48,3": "basalt",
  "1,48,1": "basalt", "-1,48,1": "basalt", "1,49,1": "basalt", "-1,49,1": "basalt", "1,47,1": "basalt", "-1,47,1": "basalt",
});
const a1bCells = () => ({
  ...nBase(), "1,48,0": "lava", "1,49,0": "lava", "1,47,0": "lava",
  "0,48,1": "basalt", "0,49,1": "basalt", "0,47,1": "basalt", "0,48,2": "basalt", "0,49,2": "basalt", "0,48,3": "basalt",
  "1,48,1": "basalt", "-1,48,1": "basalt", "1,49,1": "basalt", "-1,49,1": "basalt", "1,47,1": "basalt", "-1,47,1": "basalt",
});
function corridorN() {
  const o = {};
  for (let z = 0; z >= -15; z--) { o[`0,47,${z}`] = "basalt"; o[`1,47,${z}`] = "obsidian"; o[`-1,47,${z}`] = "obsidian"; }
  for (let z = 0; z >= -14; z--) { o[`1,48,${z}`] = "obsidian"; o[`1,49,${z}`] = "obsidian"; o[`-1,48,${z}`] = "obsidian"; o[`-1,49,${z}`] = "obsidian"; }
  return o;
}
function a3aCells() {
  const o = {
    "0,47,0": "basalt", "0,47,-1": "basalt", "0,47,-2": "basalt", "0,48,-3": "basalt", "0,49,-3": "basalt", "0,47,-3": "basalt",
    "-1,48,-1": "basalt", "-1,49,-1": "basalt", "-1,47,-1": "basalt", "1,48,-2": "basalt", "1,49,-2": "basalt", "1,47,-2": "basalt",
    "-1,48,-2": "basalt", "-1,49,-2": "basalt", "-1,47,-2": "basalt", "1,48,-1": "basalt", "1,49,-1": "basalt", "1,47,-1": "basalt",
    "-1,48,0": "obsidian", "-1,49,0": "obsidian", "-1,47,0": "obsidian",
    "0,48,-4": "basalt", "0,48,-5": "basalt", "1,47,-3": "basalt", "-1,47,-3": "basalt",
  };
  for (let x = 1; x <= 14; x++) {
    o[`${x},47,0`] = "basalt"; o[`${x},48,1`] = "basalt"; o[`${x},49,1`] = "basalt"; o[`${x},47,1`] = "basalt";
    o[`${x},48,-1`] = "basalt"; o[`${x},49,-1`] = "basalt"; o[`${x},47,-1`] = "basalt";
  }
  return o;
}
function a3bCells() {
  const o = {
    "0,47,0": "basalt", "0,48,-1": "basalt", "0,49,-1": "basalt", "0,47,-1": "basalt", "0,48,-2": "basalt", "0,48,-3": "basalt",
    "1,47,-1": "basalt", "-1,47,-1": "basalt", "1,48,0": "air", "1,49,0": "air", "1,47,0": "basalt",
    "2,48,0": "basalt", "2,49,0": "basalt", "2,47,0": "basalt", "3,48,0": "basalt", "4,48,0": "basalt",
    "1,48,-1": "nether_gold_ore", "1,49,-1": "nether_gold_ore", "1,48,1": "obsidian", "1,49,1": "obsidian", "1,47,1": "basalt",
    "2,47,1": "basalt", "2,47,-1": "basalt", "0,48,1": "obsidian", "0,49,1": "obsidian", "0,47,1": "basalt",
    "2,48,1": "basalt", "2,49,1": "basalt", "2,48,-1": "basalt", "2,49,-1": "basalt",
    "3,48,1": "basalt", "3,49,1": "basalt", "3,48,-1": "basalt", "3,49,-1": "basalt",
  };
  for (let x = -1; x >= -14; x--) {
    o[`${x},47,0`] = "basalt";
    o[`${x},48,1`] = "basalt"; o[`${x},49,1`] = "basalt"; o[`${x},47,1`] = "basalt";
    o[`${x},48,-1`] = "basalt"; o[`${x},49,-1`] = "basalt"; o[`${x},47,-1`] = "basalt";
  }
  return o;
}
function a4aCells() {
  const o = {
    "0,47,0": "basalt", "0,48,-5": "basalt", "0,49,-5": "basalt", "0,50,-5": "basalt", "0,47,-5": "basalt",
    "1,48,0": "basalt", "1,49,0": "basalt", "1,47,0": "basalt", "1,47,1": "basalt", "2,48,0": "basalt", "3,48,0": "basalt",
    "-1,48,0": "obsidian", "-1,49,0": "obsidian", "-1,47,0": "basalt", "0,48,1": "obsidian", "0,49,1": "obsidian", "0,47,1": "basalt",
  };
  for (let z = -1; z >= -4; z--) {
    o[`0,47,${z}`] = "basalt";
    o[`1,48,${z}`] = "basalt"; o[`1,49,${z}`] = "basalt"; o[`1,47,${z}`] = "basalt";
    o[`-1,48,${z}`] = "basalt"; o[`-1,49,${z}`] = "basalt"; o[`-1,47,${z}`] = "basalt";
  }
  return o;
}

describe("m2s-28 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => { await new Promise(setImmediate); process.removeListener("warning", listen); assert.deepEqual(warnings, []); });

  it("[QA-1] carve retreat base, gold-aggro controls and attacks 1a/1b", async () => collect(async check => {
    await check("1-base N carve + noteBarterCarve", async () => {
      const iron = { name: "iron_pickaxe", count: 1, slot: 1, type: 1, maxDurability: 250, durabilityUsed: 0 };
      const { bot, dug, pickNames, items } = gridBot({ cells: nBase(), piglins: [piglinAt(2, 0.5, 48, 10.5)], extraItems: [iron] });
      const planner = { _migratedHolds: 2, _migratedHoldAnchor: { x: 0, y: 48, z: 0 } };
      const budget = { count: 0, max: 2 };
      let actions = 0;
      await at(T0, async () => {
        const state = {};
        const res = await runStep(bot, state, { planner, gotoBudget: budget, executeAction: async () => { actions += 1; return { ok: true }; } });
        assert.equal(res.status, "acted");
        assert.equal(res.reason, "gold-piglin-retreat");
        assert.ok(Number(res.carved) >= 1, "carved count " + res.carved);
        assert.deepEqual(dug, ["0,48,-1", "0,49,-1"]);
        assert.ok(pickNames.length === 2 && pickNames.every(n => n === "stone_pickaxe"), "stone pick only " + JSON.stringify(pickNames));
        assert.equal(items[1].durabilityUsed, 0, "iron pickaxe untouched");
        assert.equal(budget.count, 0, "carve path spends 0 gotoBudget");
        assert.equal(actions, 0, "carve path issues 0 goto");
        const tr = state._plannerPiglinScout._lastTraderPos;
        assert.ok(tr && tr.z === 10.5, "calm trader saved " + JSON.stringify(tr));
        assert.equal(planner._migratedHolds, 0, "noteBarterCarve resets holds");
        assert.equal(planner._migratedHoldAnchor, null, "noteBarterCarve clears anchor");
      });
    });
    await check("1-base symmetric E carve", async () => {
      const { bot, dug } = gridBot({ cells: eBase(), piglins: [piglinAt(3, -5.5, 48, -5.5)] });
      await at(T0, async () => {
        const res = await runStep(bot, {});
        assert.equal(res.status, "acted");
        assert.equal(res.reason, "gold-piglin-retreat");
        assert.ok(Number(res.carved) >= 1);
        assert.deepEqual(dug, ["1,48,0", "1,49,0"]);
      });
    });
    await check("1-base gold aggro ban controls for all 6 blocks", async () => {
      await at(T0, async () => {
        for (const g of ["nether_gold_ore", "gilded_blackstone", "gold_block", "raw_gold_block", "gold_ore", "deepslate_gold_ore"]) {
          const all = {
            "0,47,0": "basalt", "0,48,-1": g, "0,49,-1": g, "0,47,-1": "basalt", "0,48,1": g, "0,49,1": g, "0,47,1": "basalt",
            "1,48,0": g, "1,49,0": g, "1,47,0": "basalt", "-1,48,0": g, "-1,49,0": g, "-1,47,0": "basalt",
            "1,48,-1": "basalt", "-1,48,-1": "basalt", "1,47,-1": "basalt", "-1,47,-1": "basalt",
          };
          const w = gridBot({ cells: all, piglins: [piglinAt(2, 0.5, 48, 10.5)] });
          const r = await runStep(w.bot, {});
          assert.ok(r.status === "blocked" && r.reason === "gold-piglin-guard" && w.dug.length === 0, g + " only-gold wall must stay unbroken: " + r.status + "/" + r.reason + " dug=" + JSON.stringify(w.dug));
          const mixed = {
            "0,47,0": "basalt", "0,48,-1": g, "0,49,-1": g, "0,47,-1": "basalt",
            "1,48,0": "basalt", "1,49,0": "basalt", "1,47,0": "basalt", "2,48,0": "basalt", "3,48,0": "basalt",
            "1,48,1": "basalt", "1,49,1": "basalt", "1,48,-1": "basalt", "1,49,-1": "basalt", "1,47,1": "basalt", "1,47,-1": "basalt",
            "0,48,1": "lava", "0,49,1": "lava", "0,47,1": "basalt", "-1,48,0": "lava", "-1,49,0": "lava", "-1,47,0": "basalt",
          };
          const m = gridBot({ cells: mixed, piglins: [piglinAt(2, 0.5, 48, 10.5)] });
          const rm = await runStep(m.bot, {});
          assert.ok(rm.status === "acted" && m.dug.every(k => k.endsWith(",0") && k.startsWith("1,")), g + " N gold wall must never be dug: " + rm.status + " dug=" + JSON.stringify(m.dug));
        }
      });
    });
    await check("1-base ceiling gold and live-swap gold controls", async () => {
      await at(T0, async () => {
        const ceiling = {
          "0,47,0": "basalt", "0,48,-1": "soul_soil", "0,47,-1": "soul_soil",
          "1,48,-1": "basalt", "-1,48,-1": "basalt", "0,49,-2": "basalt", "0,49,-3": "basalt",
          "1,48,0": "lava", "1,49,0": "lava", "-1,48,0": "lava", "-1,49,0": "lava", "0,48,1": "lava", "0,49,1": "lava", "0,50,0": "nether_gold_ore",
        };
        const runCeil = async (forbid) => {
          const w = gridBot({ cells: ceiling });
          const res = await directCarveStep(w.bot, {}, {}, { mode: "biome", preferredDir: { dx: 0, dz: -1 }, forbidGoldOre: forbid, me: w.bot.entity.position, log: () => {}, now: T0 });
          return { res, dug: w.dug };
        };
        const off = await runCeil(true), on = await runCeil(false);
        assert.ok(off.dug.length === 0 && off.res.acted === false, "ceiling nether_gold_ore must be rejected under forbidGoldOre: " + JSON.stringify(off.dug));
        assert.ok(on.dug.includes("0,50,0"), "control: without forbidGoldOre the ceiling gold is carved: " + JSON.stringify(on.dug));
        const runSwap = async (forbid) => {
          let swapped = false;
          const w = gridBot({ cells: nBase(), onDig: (x, y, z, map) => { if (!swapped && x === 0 && y === 48 && z === -1) { swapped = true; map.set("0,49,-1", "nether_gold_ore"); } } });
          const res = await directCarveStep(w.bot, {}, {}, { mode: "biome", preferredDir: { dx: 0, dz: -1 }, forbidGoldOre: forbid, me: w.bot.entity.position, log: () => {}, now: T0 });
          return { res, dug: w.dug };
        };
        const swapOff = await runSwap(true), swapOn = await runSwap(false);
        assert.deepEqual(swapOff.dug, ["0,48,-1"], "live-swap to nether_gold_ore must stop before digging gold: " + JSON.stringify(swapOff.dug));
        assert.ok(swapOn.dug.includes("0,49,-1"), "control: without forbidGoldOre live-swapped gold is dug");
      });
    });
    await check("1a neighborsLava behind wallDir must not carve toward piglin", async () => {
      const { bot, dug } = gridBot({ cells: a1aCells(), piglins: [piglinAt(2, 0.5, 48, 10.5)] });
      await at(T0, async () => {
        const res = await runStep(bot, {});
        assert.ok(res.status === "blocked" && String(res.reason).includes("gold-piglin-guard") && dug.filter(k => Number(k.split(",")[2]) > 0).length === 0, "1a lava behind N must forbid S carve toward piglin: status=" + res.status + " reason=" + res.reason + " dug=" + JSON.stringify(dug));
      });
    });
    await check("1b biomeExitBannedDirs must not divert carve toward piglin", async () => {
      const { bot, dug } = gridBot({ cells: a1bCells(), piglins: [piglinAt(2, 0.5, 48, 10.5)] });
      await at(T0, async () => {
        const course = { slot: 0, ring: 0, biomeExitBannedDirs: new Map([["0,-1", T0 + 120_000]]) };
        const res = await runStep(bot, { _plannerPiglinScout: course });
        assert.ok(res.status === "blocked" && String(res.reason).includes("gold-piglin-guard") && dug.filter(k => Number(k.split(",")[2]) > 0).length === 0, "1b biome ban on N must forbid S carve toward piglin: status=" + res.status + " reason=" + res.reason + " dug=" + JSON.stringify(dug));
      });
    });
  }));

  it("[QA-2] visited retreat cell must be skipped, not terminate the ray", async () => collect(async check => {
    await check("2 visited s=4 still reaches s>=5", async () => {
      const { bot } = gridBot({ cells: corridorN(), piglins: [piglinAt(4, 0.5, 48, 15.5)] });
      await at(T0, async () => {
        const course = { slot: 0, ring: 0, _piglinRetreatVisited: { "0,48,-4": T0 + 45_000 } };
        const gotos = [];
        const res = await runStep(bot, { _plannerPiglinScout: course }, { executeAction: async (b, action) => { if (action.type === "goto") gotos.push(action); return { ok: true }; } });
        assert.ok(res.status === "acted" && res.reason === "gold-piglin-retreat" && gotos.length === 1 && gotos[0].z < -4.5, "2 visited s=4 must skip not break: status=" + res.status + "/" + res.reason + " gotos=" + JSON.stringify(gotos.map(g => [g.x, g.z])));
      });
    });
  }));

  it("[QA-3] stale me/wallDir after partial goto failure (3a/3b)", async () => collect(async check => {
    await check("3a wall 3 blocks away then partial shift must recompute and carve", async () => {
      const { bot, dug } = gridBot({ cells: a3aCells(), piglins: [piglinAt(5, 0.5, 48, 10.5)] });
      await at(T0, async () => {
        const res = await runStep(bot, {}, { executeAction: async () => { bot.entity.position = new Vec3(0.5, 48, -1.5); return { ok: false, message: "no route" }; } });
        assert.ok(res.status === "acted" && res.reason === "gold-piglin-retreat" && dug.includes("0,48,-3") && dug.includes("0,49,-3"), "3a must recompute wallDir from curMe and carve N: status=" + res.status + "/" + res.reason + " dug=" + JSON.stringify(dug));
      });
    });
    await check("3b partial shift onto E must carve curMe E not old-me N", async () => {
      const { bot, dug } = gridBot({ cells: a3bCells(), piglins: [piglinAt(6, 0.5, 48, 10.5)] });
      await at(T0, async () => {
        const res = await runStep(bot, {}, { executeAction: async () => { bot.entity.position = new Vec3(1.5, 48, 0.5); return { ok: false, message: "no route" }; } });
        assert.ok(res.status === "acted" && res.reason === "gold-piglin-retreat" && dug.length === 2 && dug.every(k => k.startsWith("2,") && k.endsWith(",0")), "3b must carve curMe E cells (2,48..49,0), not stale N: status=" + res.status + "/" + res.reason + " dug=" + JSON.stringify(dug));
      });
    });
  }));

  it("[QA-4] carve retreat oscillation and empty goto loop (4a/4b)", async () => collect(async check => {
    await check("4a streak must not reset while gap<=16", async () => {
      const { bot, dug } = gridBot({ cells: a4aCells(), piglins: [piglinAt(7, 0.5, 49, 4.5)] });
      await at(T0, async () => {
        const course = { slot: 0, ring: 0, _piglinRetreatStreak: 1 };
        let actions = 0;
        const res = await runStep(bot, { _plannerPiglinScout: course }, { executeAction: async () => { actions += 1; return { ok: true }; } });
        assert.ok(res.status === "acted" && Number(res.carved) >= 1 && Number(course._piglinRetreatStreak) >= 1 && actions === 0, "4a carve inside 16m must keep streak>=1 (tunnel continues): status=" + res.status + " carved=" + res.carved + " streak=" + course._piglinRetreatStreak + " dug=" + JSON.stringify(dug) + " actions=" + actions);
      });
    });
    await check("4b zero-movement ok goto must mark target visited and keep streak", async () => {
      const { bot } = gridBot({ cells: corridorN(), piglins: [piglinAt(8, 0.5, 48, 15.5)] });
      await at(T0, async () => {
        const course = { slot: 0, ring: 0, _piglinRetreatStreak: 2 };
        const state = { _plannerPiglinScout: course };
        const gotos = [];
        const ex = async (b, action) => { if (action.type === "goto") gotos.push(action); return { ok: true }; };
        const res = await runStep(bot, state, { executeAction: ex });
        const visited = course._piglinRetreatVisited || {};
        const streak1 = Number(course._piglinRetreatStreak || 0);
        await runStep(bot, state, { executeAction: ex });
        const keys = gotos.map(g => `${g.x},${g.y},${g.z}`);
        const dup = new Set(keys).size < keys.length;
        assert.ok(res.status === "acted" && !!visited["0,48,-14"] && streak1 >= 2 && !dup && gotos.length >= 1, "4b zero-move ok goto must mark target visited, keep streak and avoid repeating target: status=" + res.status + " visitedTarget=" + !!visited["0,48,-14"] + " streak=" + streak1 + " gotos=" + JSON.stringify(keys));
      });
    });
  }));

  it("[QA-5] piglin approach fails poison _lastTraderPos and self-approach reset (5a/5b)", async () => collect(async check => {
    await check("5a banPiglin must clear _lastTraderPos", async () => {
      const { bot } = gridBot({ cells: { "0,47,0": "basalt" }, piglins: [piglinAt(7, 0.5, 48, 6.5)] });
      await at(T0, async () => {
        const course = { slot: 0, ring: 0 };
        const state = { _plannerPiglinScout: course };
        const fail = async () => ({ ok: false, message: "no route" });
        for (let i = 0; i < 3; i += 1) await runStep(bot, state, { snapshot: netherSnap({ gold_ingot: 1 }), executeAction: fail });
        const banned = !!state.barterBannedPiglins && Number(state.barterBannedPiglins["id:7"]) > T0;
        const calm = nearestCalmPiglin(bot, 18, state);
        assert.ok(banned && calm === null && course._lastTraderPos === null, "5a 3rd fail bans piglin and must clear _lastTraderPos so 4th tick does not route back: banned=" + banned + " calm=" + (calm && calm.id) + " lastTrader=" + JSON.stringify(course._lastTraderPos));
      });
    });
    await check("5b piglin self-approach must not clear approach fails", async () => {
      const pig = piglinAt(9, 0.5, 48, 10.5);
      const { bot } = gridBot({ cells: { "0,47,0": "basalt" }, piglins: [pig] });
      await at(T0, async () => {
        const course = { slot: 0, ring: 0 };
        const state = { _plannerPiglinScout: course };
        let moveNext = false;
        const exec = async (b, action) => {
          if (action.type === "goto" && moveNext) { moveNext = false; pig.position = new Vec3(pig.position.x, pig.position.y, pig.position.z - 2); }
          return { ok: false, message: "goal superseded" };
        };
        for (let i = 0; i < 3; i += 1) { moveNext = true; await runStep(bot, state, { snapshot: netherSnap({ gold_ingot: 1 }), executeAction: exec }); }
        const banned = !!state.barterBannedPiglins && Number(state.barterBannedPiglins["id:9"]) > T0;
        const fails = Number(course._piglinApproachFails?.["id:9"]?.fails || 0);
        assert.ok(banned && fails >= 3, "5b stationary bot with self-approaching piglin must accumulate fails and ban on 3rd: banned=" + banned + " fails=" + fails + " pigZ=" + pig.position.z);
      });
    });
  }));

  it("[QA-6] pinned diff, frozen cores and source hygiene", async () => {
    function gitDiff(from, to, args = [], paths = []) {
      assert.ok((from === "de230fc" || from === "875ed33") && to === "58fe55f", "pinned pair");
      assert.ok(args.length === 0 || args.every(s => s === "--numstat"), "only numstat args");
      return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    }
    const num = gitDiff("de230fc", "58fe55f", ["--numstat"]).trim().split("\n");
    assert.deepEqual(num.map(s => s.split("\t")[2]), ["agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/barter.js", "agent/src/stages/nether/direct-carve.js"]);
    assert.deepEqual(num.map(s => s.split("\t").slice(0, 2).join("/")), ["100/0", "19/19", "7/7"]);
    assert.equal(gitDiff("875ed33", "58fe55f", [], ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"]), "", "frozen cores unchanged from 875ed33");
    assert.equal(lines(read("stages/nether/barter-retreat.js")), 100);
    assert.equal(lines(read("stages/nether/barter.js")), 377);
    assert.equal(lines(read("stages/nether/direct-carve.js")), 180);
    const self = readFileSync(new URL(import.meta.url), "utf8");
    assert.ok(lines(self) <= 500 && self.endsWith("\n"), "test <=500 lines and clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n|\r/);
    for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s), "forbidden literal " + s);
    assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
    assert.doesNotMatch(self, /\.(?:skip|todo|only)\s*\(/);
    assert.match(self, /new EventEmitter\(\)/);
    assert.match(self, /before\(\(\) => process\.on\("warning"/);
    assert.match(self, /process\.removeListener\("warning"/);
  });
});
