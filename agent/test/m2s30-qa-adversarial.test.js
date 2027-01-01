import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import * as barter from "../src/stages/nether/barter.js";
import * as biomeExit from "../src/stages/nether/biome-exit.js";
import { isSpireCell } from "../src/stages/nether/cavern-escape.js";
import { combatYieldState } from "../src/stages/nether/direct-carve.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src);
const read = (u) => readFileSync(u, "utf8"), lines = (s) => s.split("\n").length - 1;
const BASE = 1_900_000_000_000, DELTA = "basalt_deltas";
const travelFile = new URL("travel.js", nether), barterFile = new URL("barter.js", nether);
const travelSrc = read(travelFile), barterSrc = read(barterFile);

async function at(now, fn) { const real = Date.now; Date.now = () => now; try { return await fn(); } finally { Date.now = real; } }
function collect(run) {
  const errors = [];
  return run(async (label, fn) => { try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); } }).then(() => { if (errors.length) assert.fail(errors.join("\n")); });
}
const actionsUrl = (() => {
  const real = new URL("actions.js", src).href;
  const shim = `import { executeAction as real } from ${JSON.stringify(real)};export const executeAction = async (bot, action, mcData) => { if (Array.isArray(globalThis.__QA_ACTIONS)) globalThis.__QA_ACTIONS.push(action); return real(bot, action, mcData); };`;
  return "data:text/javascript;base64," + Buffer.from(shim).toString("base64");
})();
function urlOf(file, code) {
  const body = code.replace(/from "([^"]+)"/g, (_, spec) => 'from "' + (spec === "../../actions.js" ? actionsUrl : spec.startsWith(".") ? new URL(spec, file).href : import.meta.resolve(spec)) + '"');
  return "data:text/javascript;base64," + Buffer.from(body + "\n//# sourceURL=" + file.pathname.split("/").pop()).toString("base64");
}
async function instrument(file, extra = "", edits = []) {
  let code = read(file);
  for (const [from, to] of edits) { assert.equal(code.split(from).length, 2, "unique mutant site " + from.slice(0, 50)); code = code.replace(from, () => to); }
  if (extra) code += "\n" + extra;
  return import(urlOf(file, code));
}
async function withRec(fn) { const prev = globalThis.__QA_ACTIONS, list = []; globalThis.__QA_ACTIONS = list; try { return { out: await fn(), actions: list }; } finally { globalThis.__QA_ACTIONS = prev; } }

function tw(o = {}) {
  const atp = o.at || [0, 48, 0], tile = o.tile, mined = new Set(), digs = [], goals = [], equips = [];
  const items = o.items || [
    { name: "stone_pickaxe", type: 2, slot: 0, count: 1, maxDurability: 131, durabilityUsed: 0 },
    { name: "iron_pickaxe", type: 1, slot: 1, count: 1, maxDurability: 250, durabilityUsed: 0 },
  ];
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(atp[0] + 0.5, atp[1], atp[2] + 0.5), height: 1.8, onGround: true, metadata: [0] },
    game: { dimension: "the_nether" }, entities: {}, health: 20, food: 20, heldItem: items[0],
    inventory: { items: () => items, slots: [] }, registry: { blocksByName: {}, biomes: {} },
    world: { getColumnAt: () => ({ getBiome: () => DELTA }) },
    blockAt(pos) {
      const x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z)), k = `${x},${y},${z}`;
      const name = mined.has(k) ? "air" : tile(x, y, z);
      if (name == null) return null;
      const solid = !/^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/.test(name);
      return { position: new Vec3(x, y, z), name, biome: DELTA, boundingBox: solid ? "block" : "empty", diggable: true, waterlogged: false };
    },
    async dig(block) { const p = block.position; digs.push({ x: p.x, y: p.y, z: p.z }); mined.add(`${p.x},${p.y},${p.z}`); },
    async equip(item) { equips.push(item?.name); bot.heldItem = item; },
    lookAt: async () => {}, clearControlStates: () => {}, setControlState: () => {},
    pathfinder: { movements: { canDig: true }, goal: null, setGoal(goal) {
      if (!goal) { this.goal = null; return; }
      this.goal = goal; goals.push({ x: Number(goal.x), y: Number(goal.y), z: Number(goal.z), canDig: bot.pathfinder.movements.canDig });
      queueMicrotask(() => { bot.entity.position = new Vec3(Number(goal.x), Number(goal.y), Number(goal.z)); bot.emit("goal_reached", goal); });
    } },
  });
  bot.findBlock = () => null; bot.findBlocks = () => [];
  const state = o.state || {}, course = o.course || null; if (course) state._plannerScoutCourse = course;
  const ctx = { state, snapshot: { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact: {} } }, log: () => {}, gotoBudget: o.gotoBudget || { count: 0, max: 2 } };
  return { bot, ctx, state, course, goals, digs, equips };
}

const snap = (exact = {}, extra = {}) => ({ dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact }, fireResistance: {}, ...extra });
const noExact = { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, fireResistance: {} };
const pig = (id, x, y, z, extra = {}) => ({ id, name: "piglin", type: "mob", position: new Vec3(x, y, z), height: 1.8, health: 20, isValid: true, metadata: {}, ...extra });
const dropAt = (id, x, y, z) => ({ id, name: "item", type: "object", position: new Vec3(x, y, z), isValid: true, health: 1, getDroppedItem: () => ({ name: "gold_ingot", count: 1 }) });
const magma = (id, x, y, z) => ({ id, name: "magma_cube", type: "mob", position: new Vec3(x, y, z), height: 0.5, health: 16, isValid: true, metadata: {} });
const zombie = (id, x, y, z) => ({ id, name: "zombified_piglin", type: "mob", position: new Vec3(x, y, z), height: 1.8, health: 20, isValid: true, metadata: {} });

function bw(o = {}) {
  const atp = o.at || [6, 50, 0], [bx, by, bz] = atp, terrain = o.terrain || ((x, y, z) => y <= 49 ? "netherrack" : "air");
  const map = new Map(Object.entries(o.cells || {})), items = o.items || [], digs = [], equips = [], goals = [], actions = [];
  const bot = Object.assign(new EventEmitter(), {
    username: "qa", health: 20, food: 20, quickBarSlot: 0,
    entity: { id: 1, name: "player", type: "player", position: new Vec3(bx + 0.5, by, bz + 0.5), velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8, yaw: 0, pitch: 0, eyeHeight: 1.62, isValid: true },
    entities: {}, game: { dimension: "the_nether" }, inventory: { items: () => items, slots: [] },
    heldItem: o.heldItem || items[0] || null,
    pathfinder: { movements: o.movements || { canDig: true }, goal: null, setGoal(goal) {
      if (!goal) { this.goal = null; return; }
      this.goal = goal; goals.push({ x: Number(goal.x), y: Number(goal.y), z: Number(goal.z), canDig: bot.pathfinder.movements?.canDig });
      queueMicrotask(() => { bot.entity.position = new Vec3(Number(goal.x), Number(goal.y), Number(goal.z)); bot.emit("goal_reached", goal); });
    } },
    blockAt(pos) {
      const x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z)), k = `${x},${y},${z}`;
      const name = map.has(k) ? map.get(k) : terrain(x, y, z);
      if (name == null) return null;
      return { position: new Vec3(x, y, z), name, boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/.test(name) ? "empty" : "block", waterlogged: false };
    },
    async equip(item, where) { if (o.equipReject) throw new Error("equip refused"); equips.push(item?.name); bot.heldItem = item; return true; },
    async dig(blk) { const p = blk.position; digs.push({ x: p.x, y: p.y, z: p.z, held: bot.heldItem?.name, lock: bot._toolLock }); map.set(`${p.x},${p.y},${p.z}`, "air"); return true; },
    async toss(type, meta, count) { const it = items.find((i) => i.name === "gold_ingot"); if (it) it.count -= count; return true; },
    lookAt: async () => {}, look: async () => {}, clearControlStates: () => {}, setControlState: () => {}, stopDigging() {}, activateItem() {}, deactivateItem() {}, consume: async () => {}, placeBlock: async () => {},
  });
  bot.entities[1] = bot.entity;
  for (const e of o.entities || []) bot.entities[e.id] = e;
  bot.findBlock = o.findBlock || (() => null); bot.findBlocks = o.findBlocks || (() => []);
  const state = o.state || {};
  const ctx = { state, snapshot: o.snapshot || snap(), log: o.log || (() => {}), gotoBudget: o.gotoBudget || { count: 0, max: 2 } };
  if (o.mcData) ctx.mcData = o.mcData;
  ctx.executeAction = async (b, action) => { actions.push(action); return o.onAction ? o.onAction(action, bot) : { ok: true }; };
  return { bot, ctx, state, map, items, actions, digs, equips, goals, calls: o.calls || {} };
}
const calmWorld = (log = () => {}) => bw({ at: [0, 48, 0], terrain: (x, y, z) => y <= 47 ? "basalt" : "air", entities: [pig(10, 1.5, 48, 1.5), dropAt(50, 0.5, 48, 1.5)], snapshot: snap({ ender_pearl: 0 }), log });

async function probeForward(api) {
  const tile = (x, y, z) => { if (y === 47) return (x >= -9 && x <= 9 && z >= -5 && z <= 5) ? "basalt" : null; return y >= 48 ? (z === 0 ? "air" : null) : null; };
  const w = tw({ tile }), c = { slot: 0, ring: 0, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map() };
  const r = await at(BASE, () => api.biomeDryEscape(w.bot, w.ctx, c, { x: 0.5, y: 48, z: 0.5 }, BASE, "biome-exit"));
  assert.equal(r.status, "acted", "1-base dry escape status " + r.status + "/" + r.reason + " " + (r.message || ""));
  assert.equal(r.reason, "biome-exit-dry-escape", "1-base reason " + r.reason);
  assert.ok(w.goals.length >= 1 && w.goals.every((g) => g.x < 0), "1-base forward preference must goto x<0: " + JSON.stringify(w.goals));
  assert.equal(w.digs.length, 0, "1-base forward dry cell needs no carve: " + JSON.stringify(w.digs));
}
async function probe3BaseWait(api) {
  const w = calmWorld();
  w.state._plannerBarter = { piglinId: 10, offeredAt: BASE, startedAt: BASE, hardDeadline: BASE + 12000, timeoutAt: BASE + 7000, worldIngotPasses: 3 };
  const r = await at(BASE + 1800, () => api.barterStep(w.bot, w.ctx));
  assert.equal(r.status, "waiting", "3-base calm t=+1800 must wait: " + r.status + "/" + r.reason);
  assert.notEqual(r.reason, "pickup-timeout", "3-base calm t=+1800 must not reset");
  assert.equal(w.state.barterBannedPiglins?.["id:10"] ?? 0, 0, "3-base calm t=+1800 must not ban");
  assert.equal(w.state.barterBannedPiglins?.["cell:0,0"] ?? 0, 0, "3-base cell ban must stay clear");
}
async function probe2Base(api) {
  const w = bw({ items: [{ name: "gold_nugget", type: 264, slot: 2, count: 22 }], snapshot: snap({ gold_ingot: 0, gold_nugget: 0 }), mcData: { itemsByName: { gold_ingot: { id: 266, name: "gold_ingot" } } }, entities: [pig(10, 16.5, 50, 0.5)], onAction: (a) => a.type === "craft" ? { ok: true, count: 1, message: "crafted" } : { ok: true } });
  const r = await at(BASE, () => api.barterStep(w.bot, w.ctx));
  assert.equal(r.status, "acted", "2-base craft status " + r.status + "/" + r.reason + " " + (r.message || ""));
  assert.equal(r.reason, "craft-barter-ingot", "2-base craft reason " + r.reason);
  assert.ok(Number(r.crafted) >= 1, "2-base crafted " + r.crafted);
  assert.equal(w.actions.filter((a) => a.type === "craft").length, 1, "2-base one craft action " + JSON.stringify(w.actions));
  assert.equal(w.actions.filter((a) => a.type === "dig").length + w.digs.length, 0, "2-base must not dig any block");
  assert.equal(w.actions.filter((a) => a.type === "place").length + w.equips.length, 0, "2-base no place/equip");
}

describe("m2s-30 cross-model adversarial QA", () => {
  const warnings = [], listen = (w) => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => { await new Promise(setImmediate); process.removeListener("warning", listen); assert.deepEqual(warnings, []); });

  it("[QA-1] travel.js base, attacks 1a/1b/1c", async () => collect(async (check) => {
    const tApi = await instrument(travelFile, "export { biomeDryEscape, biomeSpireEscape, noBiomeDirStep, carveWallDir, scoutLedgeTrapped };"), me = { x: 0.5, y: 48, z: 0.5 };
    await check("1-base 1-block spire needle escape still works", async () => {
      const tile = (x, y, z) => { if (y === 47) { if (x === 0 && z === 0) return "basalt"; if (x <= -1 && x >= -3 && z === 0) return "basalt"; if (x <= -4 && x >= -12 && z >= -8 && z <= 8) return "basalt"; return null; } return y >= 48 ? "air" : null; };
      const w = tw({ tile }), c = { slot: 0, ring: 0, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map() };
      assert.equal(isSpireCell(w.bot, w.bot.entity.position, false), true, "needle must be a spire cell");
      const r = await at(BASE, () => tApi.biomeDryEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.equal(r.status, "acted", "1-base spire escape status " + r.status + "/" + r.reason + " " + (r.message || ""));
      assert.equal(r.reason, "biome-exit-dry-escape", "1-base spire reason " + r.reason);
      assert.ok(w.goals.length >= 1 && w.goals[0].x < 0, "1-base spire escape must goto dry forward cell " + JSON.stringify(w.goals));
    });
    await check("1-base forward vs backward equal safeDryCell prefers forward x<0", () => probeForward(tApi));
    const tile1a = (x, y, z) => {
      if (y === 47) { if (x >= -3 && x <= 8 && z === 0) return "basalt"; if (x === 0 && z === 1) return "basalt"; if (x >= 1 && x <= 8 && z >= 1 && z <= 4) return "basalt"; if (x >= 2 && x <= 8 && z >= -2 && z <= -1) return "basalt"; return null; }
      if (y < 47) return null;
      if (x === -1 && (y === 48 || y === 49) && z === 0) return "basalt";
      if (x === 1 && (y === 48 || y === 49) && z === 0) return "basalt";
      return "air";
    };
    const mk1a = () => ({ slot: 0, ring: 0, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitDir: null, biomeExitBannedDirs: new Map([["-1,0", BASE + 180000], ["0,1", BASE + 180000], ["0,-1", BASE + 180000]]), biomeExitBanMeta: new Map([["-1,0", { cause: "bridge", x: 0, z: 0, at: BASE }], ["0,1", { cause: "hazard", x: 20, z: 20, at: BASE }], ["0,-1", { cause: "hazard", x: 20, z: -20, at: BASE }]]), _biomeExitBanCause: "bridge", _bridgeCluster: { x: 0.5, z: 0.5, count: 1, at: BASE } });
    const tile1b = (x, y, z) => {
      if (y === 47) { if (x === 0 && z >= -3 && z <= 0) return "basalt"; if (x >= 1 && x <= 9 && z >= -4 && z <= 4) return "basalt"; if ((x === -1 || x === -2) && z === 0) return "basalt"; return null; }
      if (y < 47) return null;
      if (x === 0 && z === -4 && (y === 48 || y === 49)) return "lava";
      if (x === -1 && z === 0 && (y === 48 || y === 49)) return "basalt";
      return "air";
    };
    await check("1a(i) flat corridor spire escape must not goto backward East (travel.js:192)", async () => {
      const w = tw({ tile: tile1a }), c = mk1a();
      assert.equal(isSpireCell(w.bot, w.bot.entity.position, false), false, "1a flat corridor must not be spire");
      assert.equal(tApi.scoutLedgeTrapped(w.bot, w.bot.entity.position), false, "1a flat corridor must not be ledge trapped");
      await at(BASE, () => tApi.biomeSpireEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.equal(w.goals.filter((g) => g.x > 1).length, 0, "1a spire escape must not throw bot backward East " + JSON.stringify(w.goals));
    });
    await check("1a(i) flat corridor spire escape must suppress or carve West (travel.js:192)", async () => {
      const w = tw({ tile: tile1a }), c = mk1a();
      const r = await at(BASE, () => tApi.biomeSpireEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.ok(w.digs.some((d) => d.x === -1) || r == null || r.reason !== "biome-exit-spire-escape", "1a false-positive spire escape without West carve: " + (r && r.status) + "/" + (r && r.reason) + " digs=" + JSON.stringify(w.digs));
    });
    await check("1a(ii) biomeDryEscape fwdDryCarve must carve West wall and never goto East (travel.js:180)", async () => {
      const w = tw({ tile: tile1a }), c = mk1a();
      const r = await at(BASE, () => tApi.biomeDryEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.ok(w.digs.some((d) => d.x === -1), "1a biomeDryEscape fwdDryCarve must carve West wall: digs=" + JSON.stringify(w.digs) + " res=" + r.status + "/" + r.reason);
      assert.ok(Number(r.carved) >= 1, "1a carved>=1 " + r.carved + " res=" + r.status + "/" + r.reason + " digs=" + JSON.stringify(w.digs));
      assert.equal(w.goals.filter((g) => g.x > 1).length, 0, "1a no backward target.x>1 goto " + JSON.stringify(w.goals));
    });
    await check("1b(i) unsafe lava-adjacent front cell must not goto backward East (travel.js:182)", async () => {
      const w = tw({ tile: tile1b }), c = { slot: 0, ring: 0, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map() };
      await at(BASE, () => tApi.biomeDryEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.equal(w.goals.filter((g) => g.x > 1).length, 0, "1b must not goto backward East " + JSON.stringify(w.goals));
    });
    await check("1b(ii) unsafe lava-adjacent front cell must carve West wall (travel.js:182)", async () => {
      const w = tw({ tile: tile1b }), c = { slot: 0, ring: 0, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map() };
      const r = await at(BASE, () => tApi.biomeDryEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.ok(w.digs.some((d) => d.x === -1), "1b must carve West wall: digs=" + JSON.stringify(w.digs) + " res=" + r.status + "/" + r.reason);
      assert.ok(Number(r.carved) >= 1, "1b carved>=1 " + r.carved + " res=" + r.status + "/" + r.reason);
    });
    await check("1c open dry flat must not false-positive biome-exit-spire-escape (travel.js:192)", async () => {
      const tile = (x, y, z) => { if (y === 47) return (x >= -8 && x <= 8 && z >= -8 && z <= 8) ? "basalt" : null; return y >= 48 ? "air" : null; };
      const w = tw({ tile }), c = { slot: 0, ring: 0, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitDir: { dx: -1, dz: 0 }, biomeExitBannedDirs: new Map([["-1,0", BASE + 180000]]), biomeExitBanMeta: new Map([["-1,0", { cause: "bridge", x: 0, z: 0, at: BASE }]]), _biomeExitBanCause: "bridge", _bridgeCluster: { x: 0.5, z: 0.5, count: 1, at: BASE } };
      assert.equal(biomeExit.dirSafe(w.bot, me, { dx: -1, dz: -1 }) && biomeExit.dirSafe(w.bot, me, { dx: 0, dz: -1 }), true, "1c NW/N dry corridor must be dirSafe");
      const r = await at(BASE, () => tApi.biomeSpireEscape(w.bot, w.ctx, c, me, BASE, "biome-exit"));
      assert.ok(r == null || r.reason !== "biome-exit-spire-escape", "1c false-positive biome-exit-spire-escape: status=" + (r && r.status) + " reason=" + (r && r.reason));
      assert.equal(w.goals.filter((g) => g.x > 1).length, 0, "1c no backward goto " + JSON.stringify(w.goals));
    });
  }));

  it("[QA-2] barter.js nugget craft base + attacks 2a/2b", async () => collect(async (check) => {
    await check("2-base 22 nuggets craft before gold-piglin-guard; 8 nuggets no craft; failure 15s cooldown", async () => {
      await probe2Base(barter);
      const w8 = bw({ items: [{ name: "gold_nugget", type: 264, slot: 2, count: 8 }], snapshot: snap({ gold_ingot: 0, gold_nugget: 0 }), entities: [pig(10, 16.5, 50, 0.5)] });
      const r8 = await at(BASE, () => barter.barterStep(w8.bot, w8.ctx));
      assert.equal(w8.actions.filter((a) => a.type === "craft").length, 0, "8 nuggets must not call craft: " + JSON.stringify(w8.actions));
      assert.notEqual(r8.reason, "craft-barter-ingot", "8 nuggets must not craft an ingot: " + r8.status + "/" + r8.reason);
      assert.equal(w8.state._plannerPiglinScout?._nuggetCraftCooldownUntil ?? 0, 0, "8 nuggets must not burn craft cooldown");
      const wf = bw({ items: [{ name: "gold_nugget", type: 264, slot: 2, count: 22 }, { name: "crafting_table", type: 58, slot: 3, count: 1 }], snapshot: snap({ gold_ingot: 0, gold_nugget: 0 }), entities: [pig(10, 16.5, 50, 0.5)], onAction: (a) => a.type === "place" ? { ok: false, message: "refused" } : a.type === "craft" ? { ok: false, message: "no craft" } : { ok: true } });
      await at(BASE, () => barter.barterStep(wf.bot, wf.ctx));
      const cd = wf.state._plannerPiglinScout._nuggetCraftCooldownUntil;
      assert.equal(cd, BASE + 15000, "craft failure must write 15s cooldown: " + cd);
      const before = wf.actions.length;
      await at(BASE + 1000, () => barter.barterStep(wf.bot, wf.ctx));
      assert.equal(wf.state._plannerPiglinScout._nuggetCraftCooldownUntil, cd, "cooldown must stay stable on 2nd tick");
      assert.equal(wf.actions.slice(before).filter((a) => a.type === "place" || a.type === "craft").length, 0, "2nd tick must not retry craft/place: " + JSON.stringify(wf.actions.slice(before).map((a) => a.type)));
    });
    const mk2a = () => bw({ items: [{ name: "gold_nugget", type: 264, slot: 2, count: 22 }, { name: "crafting_table", type: 58, slot: 3, count: 1 }], snapshot: snap({ gold_ingot: 0, gold_nugget: 0 }), entities: [magma(70, 10.0, 50, 0.5), pig(10, 16.5, 50, 0.5)], onAction: (a) => a.type === "place" ? { ok: false, message: "refused" } : { ok: true } });
    await check("2a combat magma_cube must not place/dig/equip (barter.js:296-306)", async () => {
      const w = mk2a();
      assert.equal(combatYieldState(w.bot).active, true, "2a combatYieldState(bot).active must be true");
      await at(BASE, () => barter.barterStep(w.bot, w.ctx));
      const places = w.actions.filter((a) => a.type === "place").length, digs = w.actions.filter((a) => a.type === "dig").length + w.digs.length;
      assert.equal(places, 0, "2a combat barter must not place crafting_table: places=" + places + " actions=" + JSON.stringify(w.actions.map((a) => a.type)));
      assert.equal(digs, 0, "2a combat barter must not dig: " + digs);
      assert.equal(w.equips.length, 0, "2a combat barter must not equip: " + JSON.stringify(w.equips));
    });
    await check("2a combat magma_cube must not burn craft cooldown / must block safely (barter.js:296-306)", async () => {
      const w = mk2a();
      const r = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
      assert.equal(w.state._plannerPiglinScout?._nuggetCraftCooldownUntil ?? 0, 0, "2a combat must not burn 15s craft cooldown: " + (w.state._plannerPiglinScout?._nuggetCraftCooldownUntil ?? 0));
      assert.ok(r.status === "blocked" || r.status === "waiting", "2a combat safe path must block/wait: " + r.status + "/" + r.reason);
    });
    async function run2b(reject) {
      const calls = { ironDigs: 0 }, her = { name: "iron_pickaxe", type: 1, slot: 9, count: 1, maxDurability: 250, durabilityUsed: 0 };
      const items = [{ name: "gold_nugget", type: 264, slot: 2, count: 22 }, { name: "crafting_table", type: 58, slot: 3, count: 1 }, { name: "stone_pickaxe", type: 2, slot: 4, count: 1, maxDurability: 131, durabilityUsed: 3 }];
      let w; const onAction = (a, bot) => {
        if (a.type === "place") { w.map.set(`${a.x},${a.y},${a.z}`, "crafting_table"); w.ctx.mcData = { itemsByName: { gold_ingot: { id: 266, name: "gold_ingot" } } }; return { ok: true, message: "placed" }; }
        if (a.type === "craft") return { ok: true, count: 1, message: "crafted" };
        if (a.type === "dig") { if (bot.heldItem?.name === "iron_pickaxe") calls.ironDigs += 1; return { ok: true, message: "dug" }; }
        return { ok: true };
      };
      w = bw({ items, snapshot: noExact, heldItem: her, equipReject: reject, onAction, calls });
      w.bot._toolLock = false;
      const r = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
      return { w, r, calls };
    }
    await check("2b(i) rejected equip must never dig with iron_pickaxe (barter.js:176)", async () => {
      const { w, r, calls } = await run2b(true);
      assert.equal(r.reason, "craft-barter-ingot", "2b(i) flow status " + r.status + "/" + r.reason + " " + (r.message || ""));
      const ironDigs = w.digs.filter((d) => d.held === "iron_pickaxe").length + calls.ironDigs;
      assert.equal(ironDigs, 0, "2b(i) bot.dig/executeAction dig must never run with iron_pickaxe: digs=" + JSON.stringify(w.digs) + " actionIronDigs=" + calls.ironDigs);
    });
    await check("2b(ii) reclaim dig must run with _toolLock true and restore after (barter.js:176)", async () => {
      const { w, r } = await run2b(false);
      assert.equal(r.reason, "craft-barter-ingot", "2b(ii) flow status " + r.status + "/" + r.reason + " " + (r.message || ""));
      assert.ok(w.digs.length === 1 && w.digs[0].held === "stone_pickaxe", "2b(ii) dig must use stone_pickaxe: " + JSON.stringify(w.digs));
      assert.equal(w.digs[0].lock, true, "2b(ii) bot._toolLock must be true during bot.dig: " + JSON.stringify(w.digs));
      assert.equal(w.bot._toolLock, false, "2b(ii) _toolLock must be restored to previous false after finally: " + w.bot._toolLock);
    });
  }));

  it("[QA-3] barter.js pickup-timeout base + attacks 3a/3b", async () => collect(async (check) => {
    const bApi = await instrument(barterFile, "export { isPiglinBanned };");
    await check("3-base pickup-timeout windows, reclaim, spooked fast-cancel and 2nd full ban", async () => {
      const logs = [], w = calmWorld((m) => logs.push(m));
      w.state._plannerBarter = { piglinId: 10, offeredAt: BASE, startedAt: BASE, hardDeadline: BASE + 12000, timeoutAt: BASE + 7000, worldIngotPasses: 3 };
      const rA = await at(BASE + 1800, () => bApi.barterStep(w.bot, w.ctx));
      assert.equal(rA.status, "waiting", "3-base t=+1800 waiting: " + rA.status + "/" + rA.reason);
      assert.notEqual(rA.reason, "pickup-timeout", "3-base t=+1800 no reset");
      const rB = await at(BASE + 4500, () => bApi.barterStep(w.bot, w.ctx));
      assert.equal(rB.status, "waiting", "3-base t=+4500 waiting: " + rB.status + "/" + rB.reason);
      assert.notEqual(rB.reason, "pickup-timeout", "3-base t=+4500 no reset");
      assert.equal((w.state.barterBannedPiglins?.["id:10"] ?? 0) + (w.state.barterBannedPiglins?.["cell:0,0"] ?? 0), 0, "3-base no ban before verifyUntil");
      logs.length = 0; w.bot.pathfinder.movements.canDig = true;
      const rec = await withRec(() => at(BASE + 6500, () => bApi.barterStep(w.bot, w.ctx)));
      const rC = rec.out, acts = rec.actions;
      assert.equal(rC.status, "waiting", "3-base t=+6500 reset waiting: " + rC.status + "/" + rC.reason);
      assert.equal(rC.reason, "pickup-timeout", "3-base t=+6500 pickup-timeout: " + rC.status + "/" + rC.reason);
      assert.equal(w.state.barterBannedPiglins["id:10"], BASE + 6500 + 120000, "3-base t=+6500 piglin ban 120s");
      assert.equal(w.state._barterBanShortRelease["id:10"], BASE + 6500 + 18000, "3-base t=+6500 short release 18s");
      assert.ok(logs.some((l) => /reason=pickup-timeout/.test(l) && /banTtlMs=18000/.test(l)), "3-base log banTtlMs=18000: " + logs.join(" | "));
      const g = acts.find((a) => a.type === "goto" && a.range === 0.6);
      assert.ok(g && g.allowWet === false, "3-base reclaim goto allowWet:false: " + JSON.stringify(acts));
      const pg = w.goals.find((x) => x.canDig === false);
      assert.ok(pg, "3-base reclaim goto runs canDig=false: " + JSON.stringify(w.goals));
      assert.equal(w.bot.pathfinder.movements.canDig, true, "3-base canDig restored after reclaim: " + w.bot.pathfinder.movements.canDig);
      const logs2 = [], w2 = calmWorld((m) => logs2.push(m));
      w2.bot.entities[90] = zombie(90, 2.5, 48, 1.5);
      w2.state._plannerBarter = { piglinId: 10, offeredAt: BASE, startedAt: BASE, hardDeadline: BASE + 12000, timeoutAt: BASE + 7000, worldIngotPasses: 2 };
      const rS = await at(BASE + 1800, () => bApi.barterStep(w2.bot, w2.ctx));
      assert.equal(rS.reason, "pickup-timeout", "3-base spooked fast cancel at 3rd pass: " + rS.status + "/" + rS.reason);
      assert.ok(logs2.some((l) => /banTtlMs=120000/.test(l)), "3-base spooked full ban 120000 log: " + logs2.join(" | "));
      assert.equal(w2.state.barterBannedPiglins["id:10"], BASE + 1800 + 120000, "3-base spooked full 120s ban");
      assert.ok(!w2.state._barterBanShortRelease?.["id:10"], "3-base spooked no short release");
      const now2 = BASE + 130000; logs.length = 0;
      w.state._plannerBarter = { piglinId: 10, offeredAt: now2 - 6000, startedAt: now2 - 6000, hardDeadline: now2 + 6000, timeoutAt: now2 + 1000, worldIngotPasses: 3 };
      const r2 = await at(now2, () => bApi.barterStep(w.bot, w.ctx));
      assert.equal(r2.reason, "pickup-timeout", "3-base 2nd timeout same piglin: " + r2.status + "/" + r2.reason);
      assert.ok(logs.some((l) => /banTtlMs=120000/.test(l)), "3-base 2nd timeout log banTtlMs=120000: " + logs.join(" | "));
      assert.equal(w.state.barterBannedPiglins["id:10"], now2 + 120000, "3-base 2nd timeout full 120s ban");
      assert.ok(!w.state._barterBanShortRelease?.["id:10"], "3-base 2nd timeout no short release");
    });
    await check("3a(i) past verifyUntil with passes<3 must reset pickup-timeout, not waiting with past pause (barter.js:287)", async () => {
      const w = calmWorld();
      w.state._plannerBarter = { offeredAt: BASE, startedAt: BASE, hardDeadline: BASE + 12000, timeoutAt: BASE + 7000, piglinId: 10, worldIngotPasses: 0 };
      const r = await at(BASE + 6500, () => bApi.barterStep(w.bot, w.ctx));
      assert.equal(r.reason, "pickup-timeout", "3a(i) must reset pickup-timeout at now>=verifyUntil: got " + r.status + "/" + r.reason + " pauseUntil=" + r.pauseUntil);
      assert.ok(!(r.status === "waiting" && Number.isFinite(Number(r.pauseUntil)) && Number(r.pauseUntil) <= BASE + 6500), "3a(i) must not return waiting with past pauseUntil=" + r.pauseUntil);
    });
    await check("3a(ii) missing hardDeadline must not make verifyUntil NaN", async () => {
      const w = calmWorld();
      w.state._plannerBarter = { offeredAt: BASE, startedAt: BASE, timeoutAt: BASE + 7000, piglinId: 10, worldIngotPasses: 3 };
      const r = await at(BASE + 6500, () => bApi.barterStep(w.bot, w.ctx));
      assert.equal(r.reason, "pickup-timeout", "3a(ii) missing hardDeadline must still reset pickup-timeout: got " + r.status + "/" + r.reason + " pauseUntil=" + r.pauseUntil);
      assert.ok(!Number.isNaN(Number(r.pauseUntil ?? 0)), "3a(ii) pauseUntil must not be NaN: " + r.pauseUntil);
    });
    let b3;
    await check("3b setup piglin A short timeout then piglin B first timeout in same cell:0,0", async () => {
      const logsB = [], wB = calmWorld((m) => logsB.push(m));
      wB.state._plannerBarter = { piglinId: 10, offeredAt: BASE - 6000, startedAt: BASE - 6000, hardDeadline: BASE + 6000, timeoutAt: BASE + 1000, worldIngotPasses: 3 };
      const rA = await at(BASE, () => bApi.barterStep(wB.bot, wB.ctx));
      assert.equal(rA.reason, "pickup-timeout", "3b piglin A first timeout: " + rA.status + "/" + rA.reason);
      assert.ok(logsB.some((l) => /piglin=10/.test(l) && /banTtlMs=18000/.test(l)), "3b A short ban log: " + logsB.join(" | "));
      wB.bot.entities[20] = pig(20, 2.5, 48, 2.5); wB.bot.entities[60] = dropAt(60, 0.5, 48, 1.5);
      const nowB = BASE + 25000; logsB.length = 0;
      wB.state._plannerBarter = { piglinId: 20, offeredAt: nowB - 6000, startedAt: nowB - 6000, hardDeadline: nowB + 6000, timeoutAt: nowB + 1000, worldIngotPasses: 3 };
      const rB = await at(nowB, () => bApi.barterStep(wB.bot, wB.ctx)), pigB = wB.bot.entities[20];
      assert.equal(rB.reason, "pickup-timeout", "3b piglin B first timeout: " + rB.status + "/" + rB.reason);
      b3 = { wB, pigB, nowB, logsB };
    });
    await check("3b Piglin B must get 18s short ban, not 120s full (cell:0,0 pollution, barter.js:42,161)", () => {
      const bannedB = bApi.isPiglinBanned(b3.wB.state, b3.pigB, b3.nowB + 19000);
      assert.equal(bannedB, false, "3b Piglin B must get 18s short ban not 120s full (cell:0,0 used pollution): banned=" + bannedB + " bans=" + JSON.stringify(b3.wB.state.barterBannedPiglins));
    });
    await check("3b Piglin B timeout log must say banTtlMs=18000 (barter.js:42,161)", () => {
      assert.ok(b3.logsB.some((l) => /banTtlMs=18000/.test(l)), "3b Piglin B log must say banTtlMs=18000: " + b3.logsB.join(" | "));
    });
  }));

  it("[QA-4] three in-memory mutants (baseline PASS -> mutant FAIL)", async () => collect(async (check) => {
    await check("4a biomeDryEscape frontOf priority removed", async () => {
      const base = await instrument(travelFile, "export { biomeDryEscape };");
      await probeForward(base);
      const mut = await instrument(travelFile, "export { biomeDryEscape };", [["frontOf(b.c.x + 0.5, b.c.z + 0.5) - frontOf(a.c.x + 0.5, a.c.z + 0.5) || a.d - b.d", "a.d - b.d"]]);
      await assert.rejects(() => probeForward(mut), { code: "ERR_ASSERTION" });
    });
    await check("4b barter pickup gate removed", async () => {
      await probe3BaseWait(barter);
      const mut = await instrument(barterFile, "", [[" && (!pickupCalm || now >= verifyUntil)", ""]]);
      await assert.rejects(() => probe3BaseWait(mut), { code: "ERR_ASSERTION" });
    });
    await check("4c barter early nugget craft disabled", async () => {
      await probe2Base(barter);
      const from = "if (craftGold === 0 && nuggetCount >= 9 && now >= Number(craftCourse?._nuggetCraftCooldownUntil || 0)) {";
      const mut = await instrument(barterFile, "", [[from, "if (false && craftGold === 0 && nuggetCount >= 9 && now >= Number(craftCourse?._nuggetCraftCooldownUntil || 0)) {"]]);
      await assert.rejects(() => probe2Base(mut), { code: "ERR_ASSERTION" });
    });
  }));

  it("[QA-5] pinned diff audit, prototype pin, DAG and hygiene", async () => {
    const num = gitDiff("c635194", "9054c7d", ["--numstat"], ["agent/src/"]).trim().split("\n").map((s) => s.split("\t"));
    assert.deepEqual(num.map((r) => r[2]), ["agent/src/stages/nether/barter.js", "agent/src/stages/nether/travel.js"], "only barter.js and travel.js changed");
    assert.deepEqual(num.map((r) => `${r[0]}/${r[1]}`), ["39/39", "6/6"], "barter 39/39 travel 6/6");
    assert.equal(lines(travelSrc), 496, "travel.js 496 lines");
    assert.equal(lines(barterSrc), 377, "barter.js 377 lines");
    const sizes = { "barter-retreat.js": 100, "biome-exit.js": 148, "direct-carve.js": 180, "cavern-escape.js": 196, "expedition.js": 214, "gold-route.js": 199, "nether-survival.js": 348 };
    for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name, nether))), n, name + " lines");
    assert.equal(lines(read(new URL("planner/goal-planner.js", src))), 2561, "goal-planner 2561");
    assert.equal(lines(read(new URL("planner/magma-standoff.js", src))), 106, "magma-standoff 106");
    assert.equal(lines(read(new URL("combat-reflex.js", src))), 1386, "combat-reflex 1386");
    const dcSrc = read(new URL("direct-carve.js", nether));
    assert.equal((dcSrc.match(/^import\s/gm) || []).length, 5, "direct-carve 5 imports");
    assert.doesNotMatch(dcSrc, /pathfinder|goals|scoutGoto/, "direct-carve 0 pathfinder");
    const untouched = ["agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/nether-survival.js", "agent/src/planner/goal-planner.js", "agent/src/planner/magma-standoff.js", "agent/src/combat-reflex.js", ":(glob)agent/src/combat/**", ":(glob)agent/src/**/combat*", "agent/test/"];
    assert.equal(gitDiff("c635194", "9054c7d", [], untouched), "", "untouched pinned paths changed");
    const cores = ["progression", "selftest", "insurance"].map((n) => ":(glob)agent/src/**/" + n + ".js");
    assert.equal(gitDiff("875ed33", "9054c7d", [], cores), "", "frozen cores unchanged from 875ed33");
    assert.equal(gitDiff("c635194", "9054c7d", [], cores), "", "frozen cores unchanged from c635194");
    const added = gitDiff("c635194", "9054c7d", [], ["agent/src/"]).split("\n").filter((s) => /^\+[^+]/.test(s)).map((s) => s.slice(1)).join("\n");
    assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:50|51|52|42|32|54|45|63|56|66|62|77|88|75|78|67|80|81|72|70|69)\b|1338|4,54,-67/, "no seed coordinates added");
    const names = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(names.length, 165, "CombatReflex prototype 165");
    assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea", "CombatReflex prototype sha256");
    dag();
    hygiene();
  });
});

function dag() {
  const importsOf = (code) => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);
  const files = new Set(readdirSync(nether).filter((f) => f.endsWith(".js")).map((f) => new URL(f, nether).href)), visited = new Set(), stack = [], cycles = [];
  const visit = (file) => { if (stack.includes(file)) return cycles.push([...stack, file]); if (visited.has(file)) return; stack.push(file); for (const spec of importsOf(read(new URL(file)))) { if (!spec.startsWith(".")) continue; const next = new URL(spec, file).href; if (files.has(next)) visit(next); } stack.pop(); visited.add(file); };
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href), "DAG visited travel.js");
  assert.ok(visited.has(new URL("barter.js", nether).href), "DAG visited barter.js");
  assert.deepEqual(cycles, [], "nether DAG cycles");
}
function gitDiff(from, to, args = [], paths = []) {
  assert.ok(((from === "c635194" || from === "875ed33") && to === "9054c7d"), "pinned pair");
  assert.ok(args.length === 0 || args.every((s) => s === "--numstat"), "only numstat allowed");
  return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function hygiene() {
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500 && self.endsWith("\n"), "test <= 500 lines and clean EOF");
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s), "forbidden literal " + s);
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.doesNotMatch(self, /\.(?:skip|todo|only)\s*\(/);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
  assert.match(self, /new EventEmitter\(\)/);
}
