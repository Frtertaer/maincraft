import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeName } from "../src/planner/snapshot.js";
import { findRetreatBfsTarget, pruneOldRetreatVisited, retreatCarveDir } from "../src/stages/nether/barter-retreat.js";
import { barterStep } from "../src/stages/nether/barter.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { pickTunnelGoldTarget, clearCompromisedGoldTarget, goldBubbleBlocked, guardPiglinNear } from "../src/stages/nether/gold-route.js";
import { CombatReflex } from "../src/combat-reflex.js";

const TEST_PATH = fileURLToPath(import.meta.url);
const AGENT_DIR = path.resolve(path.dirname(TEST_PATH), "..");
const REPO_DIR = path.resolve(AGENT_DIR, "..");
const EMPTY_BOX_RE = /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|water|flowing_water|nether_portal)$/;

function makeBot({ pos = [0.5, 48, 0.5], blocks = {}, floor = null, entities = [], loadedR = null, items = [] } = {}) {
  const map = new Map(Object.entries(blocks));
  const key = (x, y, z) => `${x},${y},${z}`;
  const nameAt = (x, y, z) => map.has(key(x, y, z)) ? map.get(key(x, y, z)) : floor != null && y === 47 && Math.abs(x) <= 40 && Math.abs(z) <= 40 ? floor : "air";
  const bot = new EventEmitter();
  bot.entity = { position: new Vec3(...pos), yaw: 0, onGround: true, height: 1.8, width: 0.6 };
  bot.game = { dimension: "minecraft:the_nether" };
  bot.health = 20; bot.oxygenLevel = 20; bot.heldItem = null;
  bot.inventory = { items: () => items, slots: [] };
  bot.equip = async (item) => { bot.heldItem = item; };
  bot.digs = [];
  bot.dig = async (block) => { const p = block?.position; if (p) { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); bot.digs.push({ x, y, z }); map.set(key(x, y, z), "air"); } return true; };
  bot.blockAt = (v) => { const x = Math.floor(v.x), y = Math.floor(v.y), z = Math.floor(v.z), name = nameAt(x, y, z); return { name, boundingBox: EMPTY_BOX_RE.test(name) ? "empty" : "block", position: new Vec3(x, y, z), canHarvest: () => true }; };
  bot.world = { getColumnAt: (v) => loadedR == null || (Math.abs(Math.floor(v.x)) <= loadedR && Math.abs(Math.floor(v.z)) <= loadedR) ? {} : null };
  bot.findBlocks = ({ matching, maxDistance = 64, count = 1, useExtraInfo } = {}) => {
    const hits = [];
    for (const [k] of map) {
      const [x, y, z] = k.split(",").map(Number), p = new Vec3(x, y, z);
      if (p.distanceTo(bot.entity.position) > maxDistance) continue;
      const blk = bot.blockAt(p);
      const ok = typeof matching === "function" ? !!matching(blk) : typeof matching === "string" ? normalizeName(blk.name) === normalizeName(matching) : true;
      if (!ok || (typeof useExtraInfo === "function" && !useExtraInfo(blk))) continue;
      hits.push(p);
      if (hits.length >= count) break;
    }
    return hits;
  };
  bot.findBlock = (opts = {}) => { const hits = bot.findBlocks({ ...opts, count: 1 }); return hits[0] ? bot.blockAt(hits[0]) : null; };
  bot.pathfinder = {
    goal: null, movements: { canDig: true }, stop() {},
    setGoal(goal) { this.goal = goal; if (goal && Number.isFinite(goal.x)) { const tx = goal.x + 0.5, ty = Number.isFinite(goal.y) ? goal.y : bot.entity.position.y, tz = goal.z + 0.5; queueMicrotask(() => { bot.entity.position = new Vec3(tx, ty, tz); bot.emit("physicsTick"); bot.emit("goal_reached", goal); }); } }
  };
  bot.setControlState = () => {}; bot.clearControlStates = () => {}; bot.lookAt = async () => {}; bot.toss = async () => {};
  bot.entities = {};
  let nextId = 4000;
  for (const e of entities) { const id = e.id ?? nextId++; bot.entities[id] = { id, name: e.name ?? "piglin", displayName: e.name ?? "piglin", position: new Vec3(e.pos[0], e.pos[1], e.pos[2]), health: 20, isValid: true, dead: false, height: 1.9, ...e }; }
  return { bot, map, nameAt };
}

function netherSnap(exact = {}) {
  return { dimension: "minecraft:the_nether", armor: { hasGoldHelmet: true, points: 20, shieldOffhand: true }, inventory: { exact: { gold_ingot: 0, gold_nugget: 0, ender_pearl: 0, ...exact } } };
}

function evalVariant(relPath, mutate, exportNames) {
  const file = path.resolve(AGENT_DIR, relPath);
  let src = readFileSync(file, "utf8");
  const bindings = [];
  const specs = new Map();
  src = src.replace(/\bimport\s+\{([^}]+)\}\s+from\s+"([^"]+)";/g, (_, names, spec) => {
    for (const part of names.split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      bindings.push({ local: alias || orig, spec, orig });
    }
    return "";
  });
  src = src.replace(/\bexport\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/g, "");
  src = mutate(src);
  const params = bindings.map((b) => b.local);
  return (async () => {
    for (const b of bindings) {
      if (!specs.has(b.spec)) {
        const url = b.spec === "vec3" ? "vec3" : pathToFileURL(path.resolve(path.dirname(file), b.spec)).href;
        specs.set(b.spec, await import(url));
      }
    }
    const values = bindings.map((b) => specs.get(b.spec)[b.orig]);
    return new Function(...params, `${src}\nreturn { ${exportNames.join(", ")} };`)(...values);
  })();
}


describe("m2s-34 QA adversarial", () => {
  const seenWarnings = [];
  const onWarning = (w) => { if (w?.name !== "ExperimentalWarning") seenWarnings.push(w); };
  process.on("warning", onWarning);
  after(() => {
    process.off("warning", onWarning);
    assert.deepEqual(seenWarnings.map((w) => `${w?.name}:${w?.message}`), [], "zero runtime warnings");
  });

  test("[QA-1/1-base] barter-retreat BFS base, prune and carve ceiling", () => {
    const me = { x: 0.5, y: 48, z: 0.5 }, away = { dx: 1, dz: 0 };
    const blocks = {};
    for (const x of [0, 1, 2]) for (const y of [47, 46]) blocks[`${x},${y},0`] = "basalt";
    for (let z = -1; z >= -10; z--) for (const y of [47, 46]) blocks[`2,${y},${z}`] = "basalt";
    blocks["1,47,-1"] = "basalt";
    blocks["1,47,1"] = "basalt"; blocks["1,46,1"] = "basalt"; blocks["1,48,2"] = "lava";
    const target = findRetreatBfsTarget(makeBot({ blocks, entities: [{ pos: [-11.5, 48, 0.5] }] }).bot, me, away);
    assert.ok(target, "dry L exit found");
    assert.equal(target.y, 48);
    assert.ok(Math.hypot(target.x + 11.5, target.z - 0.5) > 16.5, "L exit gap > 16.5m");
    const targetKey = `${Math.floor(target.x)},${target.y},${Math.floor(target.z)}`;
    assert.notEqual(targetKey, "1,48,-1", "needle cell rejected");
    assert.notEqual(targetKey, "1,48,1", "feet-level lava branch rejected");
    const base = { "0,47,0": "basalt", "1,47,0": "basalt", "2,47,0": "basalt" };
    const pig7 = [{ pos: [-6.5, 48, 0.5] }];
    assert.equal(findRetreatBfsTarget(makeBot({ blocks: { ...base }, entities: pig7 }).bot, me, away), null, "needle with sup<2 and deep air rejected");
    assert.ok(findRetreatBfsTarget(makeBot({ blocks: { ...base, "2,46,0": "basalt" }, entities: pig7 }).bot, me, away), "deep support accepted");
    assert.equal(findRetreatBfsTarget(makeBot({ blocks: { ...base, "2,46,0": "basalt", "2,48,1": "lava" }, entities: pig7 }).bot, me, away), null, "feet-level lava neighbour rejected");
    const now = 5_000_000;
    const course = { _piglinRetreatVisited: { old: now + 25_000, fresh: now + 40_000, expired: now - 1 } };
    assert.equal(pruneOldRetreatVisited(course, now, 15_000), 1);
    assert.deepEqual(Object.keys(course._piglinRetreatVisited), ["fresh"]);
    const carveBlocks = { "1,48,0": "basalt", "1,49,0": "basalt", "1,47,0": "basalt", "1,50,0": "nether_gold_ore", "0,48,1": "lava", "0,48,-1": "lava" };
    assert.equal(retreatCarveDir(makeBot({ blocks: carveBlocks }).bot, me, away), null, "y0+2 nether_gold_ore ceiling rejected");
    carveBlocks["1,50,0"] = "air";
    assert.deepEqual(retreatCarveDir(makeBot({ blocks: carveBlocks }).bot, me, away), { dx: 1, dz: 0 });
  });

  test("[QA-1/1a] single-block down/up step blindness", () => {
    const me = { x: 0.5, y: 48, z: 0.5 }, away = { dx: 1, dz: 0 };
    const down = { "0,47,0": "basalt", "0,46,0": "basalt" };
    const up = { "0,47,0": "basalt", "0,49,0": "air", "0,50,0": "air" };
    for (let x = 1; x <= 11; x++) { down[`${x},46,0`] = "basalt"; down[`${x},45,0`] = "basalt"; up[`${x},48,0`] = "basalt"; up[`${x},47,0`] = "basalt"; }
    const pig = [{ pos: [-6.5, 48, 0.5] }];
    const downT = findRetreatBfsTarget(makeBot({ blocks: down, entities: pig }).bot, me, away);
    assert.ok(downT, "down-step corridor must be reachable");
    assert.equal(downT.y, 47);
    assert.ok(Math.hypot(downT.x + 6.5, downT.z - 0.5) >= 8.5);
    const upT = findRetreatBfsTarget(makeBot({ blocks: up, entities: pig }).bot, me, away);
    assert.ok(upT, "up-step corridor must be reachable");
    assert.equal(upT.y, 49);
    assert.ok(Math.hypot(upT.x + 6.5, upT.z - 0.5) >= 8.5);
  });

  test("[QA-1/1b] BFS lava shell under floor and floor side lava must reject", () => {
    const me = { x: 0.5, y: 48, z: 0.5 }, away = { dx: 1, dz: 0 };
    const pig = [{ pos: [-6.5, 48, 0.5] }];
    for (const variant of ["i", "ii"]) {
      const blocks = {};
      for (let x = 1; x <= 10; x++) {
        blocks[`${x},47,0`] = "basalt"; blocks[`${x},47,1`] = "basalt"; blocks[`${x},47,-1`] = "basalt";
        if (variant === "i") blocks[`${x},46,0`] = "lava";
        else { blocks[`${x},46,0`] = "basalt"; blocks[`${x},47,1`] = "lava"; }
      }
      assert.equal(findRetreatBfsTarget(makeBot({ blocks, entities: pig }).bot, me, away), null, `1b-${variant}: lava under floor / beside floor rejected`);
    }
  });

  test("[QA-1/1c] visited corridor cut and synthetic deadline decay", () => {
    const me = { x: 0.5, y: 48, z: 0.5 }, away = { dx: 1, dz: 0 };
    const blocks = {};
    for (const x of [0, 1, 2]) for (const y of [47, 46]) blocks[`${x},${y},0`] = "basalt";
    for (let z = -1; z >= -10; z--) for (const y of [47, 46]) blocks[`2,${y},${z}`] = "basalt";
    const now = Date.now();
    const cut = findRetreatBfsTarget(makeBot({ blocks, entities: [{ pos: [-15.5, 48, 0.5] }] }).bot, me, away, { visited: { "1,48,0": now + 30_000 }, now });
    assert.ok(cut, "BFS must pass through a visited intermediate cell");
    assert.notEqual(`${Math.floor(cut.x)},${cut.y},${Math.floor(cut.z)}`, "1,48,0");
    const stale = findRetreatBfsTarget(makeBot({ blocks, entities: [{ pos: [-15.5, 48, 0.5] }] }).bot, me, away, { visited: {}, now: 1_000_000, deadline: 1_000_015 });
    assert.ok(stale, "synthetic opts.now deadline must not decay against real clock");
  });

  test("[QA-2/2-base] restock gold-route falls through to scout; moving retreat resets holds", async () => {
    const first = makeBot({ blocks: { "8,48,0": "nether_gold_ore" }, floor: "basalt" });
    let digs = 0;
    const state = { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } } };
    const ctx = { snapshot: netherSnap(), state, log: () => {}, executeAction: async (b, action) => { if (action.type === "dig") { digs++; return { ok: false, message: "ore cell blacklisted" }; } return { ok: true }; } };
    const res = await barterStep(first.bot, ctx);
    assert.equal(res.status, "acted");
    assert.notEqual(res.reason, "gold-route");
    assert.equal(digs, 1);
    const blocks = {};
    for (let x = 0; x <= 17; x++) { blocks[`${x},47,0`] = "basalt"; blocks[`${x},46,0`] = "basalt"; }
    const w = makeBot({ blocks, entities: [{ id: 7, pos: [-8.5, 48, 0.5] }] });
    let gotos = 0;
    const ctx2 = { snapshot: netherSnap(), state: {}, log: () => {}, planner: { _migratedHolds: 3, _migratedHoldAnchor: { x: 0.5, y: 48, z: 0.5 } }, executeAction: async (b, action) => { if (action.type === "goto") { gotos++; b.entity.position = new Vec3(action.x, action.y, action.z); return { ok: true }; } if (action.type === "dig") return { ok: false }; return { ok: true }; } };
    const r2 = await barterStep(w.bot, ctx2);
    assert.equal(r2.reason, "gold-piglin-retreat");
    assert.equal(gotos, 1);
    assert.equal(ctx2.planner._migratedHolds, 0);
  });

  test("[QA-2/2a] first-tick gold-piglin-guard must not deny when piglin is 21m > 16m", async () => {
    const blocks = { "8,48,0": "nether_gold_ore", "8,47,0": "basalt" };
    for (let x = -20; x <= -1; x++) for (let y = 46; y <= 47; y++) blocks[`${x},${y},0`] = "basalt";
    const { bot } = makeBot({ blocks, entities: [{ id: 7, pos: [21.5, 48, 0.5] }] });
    let digCalls = 0;
    const ctx = { snapshot: netherSnap(), state: {}, log: () => {}, executeAction: async () => { digCalls++; return { ok: false }; } };
    const res = await barterStep(bot, ctx);
    assert.notEqual(res.reason, "gold-piglin-guard", "21m piglin is outside the 16m guard radius");
    assert.equal(res.status, "acted");
    assert.equal(digCalls, 0);
  });

  test("[QA-2/2b-i] active combat yields combat-yield with zero goto and zero dig", async () => {
    const blocks = {};
    for (let x = 1; x <= 14; x++) { blocks[`${x},47,0`] = "basalt"; blocks[`${x},46,0`] = "basalt"; }
    blocks["3,48,0"] = "nether_gold_ore";
    const { bot } = makeBot({ blocks, entities: [{ id: 7, pos: [-8.5, 48, 0.5] }] });
    bot._combatReflex = { _blocking: true };
    let gotos = 0, digs = 0;
    const ctx = { snapshot: netherSnap(), state: {}, log: () => {}, executeAction: async (b, action) => { if (action.type === "goto") gotos++; if (action.type === "dig") digs++; return { ok: false }; } };
    const res = await barterStep(bot, ctx);
    assert.equal(gotos, 0, "no goto leak during active combat");
    assert.equal(digs, 0, "no dig during active combat");
    assert.equal(res.reason, "combat-yield");
  });

  test("[QA-2/2b-ii] zero-move goto must keep planner holds", async () => {
    const blocks = {};
    for (let x = 0; x <= 14; x++) { blocks[`${x},47,0`] = "basalt"; blocks[`${x},46,0`] = "basalt"; }
    const { bot } = makeBot({ blocks, entities: [{ id: 7, pos: [-8.5, 48, 0.5] }] });
    bot._combatReflex = { _blocking: false };
    let gotos = 0;
    const ctx = { snapshot: netherSnap(), state: {}, log: () => {}, planner: { _migratedHolds: 2, _migratedHoldAnchor: { x: 0.5, y: 48, z: 0.5 } }, executeAction: async (b, action) => { if (action.type === "goto") { gotos++; return { ok: true }; } return { ok: false }; } };
    const res = await barterStep(bot, ctx);
    assert.equal(gotos, 1);
    assert.equal(res.reason, "gold-piglin-retreat");
    assert.equal(ctx.planner._migratedHolds, 2, "zero-move goto must keep holds");
  });

  test("[QA-3/3-base] compromised target clear, gold bubble bearing, rock pocket carve and combat yield", async () => {
    const nearBot = makeBot({ entities: [{ id: 5, pos: [12.5, 48, 0.5] }] }).bot;
    const course = { committedGoldTarget: { x: 0, y: 48, z: 0 } };
    assert.equal(clearCompromisedGoldTarget(nearBot, course), null);
    assert.equal(course.committedGoldTarget, null);
    const farBot = makeBot({ entities: [{ id: 5, pos: [20.5, 48, 0.5] }] }).bot;
    const kept = { committedGoldTarget: { x: 0, y: 48, z: 0 } };
    assert.deepEqual(clearCompromisedGoldTarget(farBot, kept), { x: 0, y: 48, z: 0 });
    assert.equal(goldBubbleBlocked(nearBot, { x: 0.5, y: 48, z: 0.5 }, { x: 5.5, y: 48, z: 0.5 }), true);
    assert.equal(goldBubbleBlocked(nearBot, { x: 0.5, y: 48, z: 0.5 }, { x: -15.5, y: 48, z: 0.5 }), false);
    assert.equal(guardPiglinNear(nearBot, { x: 0.5, y: 48, z: 0.5 }, 32), true);
    const bubbleWorld = makeBot({ floor: "basalt", entities: [{ id: 5, pos: [10.5, 48, 0.5] }] });
    const bubbleState = { _plannerGoldScout: { slot: 0, ring: 0 } };
    const bubbleRes = await scoutStep(bubbleWorld.bot, { state: bubbleState, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 16 });
    assert.equal(bubbleRes.status, "acted");
    assert.ok(Math.abs(bubbleWorld.bot.entity.position.x - 0.5) < 2, "must not walk east into the piglin bubble");
    assert.ok(bubbleWorld.bot.entity.position.z > 5, "flank/north bearing chosen");
    const pocket = { "2,47,0": "basalt", "3,47,0": "basalt" };
    for (const [x, z] of [[-1, 0], [0, 0], [1, 0], [0, 1], [0, -1], [-1, 1], [-1, -1], [1, 1], [1, -1]]) pocket[`${x},47,${z}`] = "basalt";
    for (const c of ["1,48,0", "1,49,0", "-1,48,0", "-1,49,0", "0,48,1", "0,49,1", "0,48,-1", "0,49,-1"]) pocket[c] = "basalt";
    const pick = { name: "stone_pickaxe", count: 1, durabilityUsed: 0, maxDurability: 131, slot: 0 };
    const w = makeBot({ blocks: { ...pocket }, items: [pick], loadedR: 0 });
    w.bot.heldItem = pick;
    const pctx = { state: { _plannerGoldScout: { slot: 0, ring: 0, bearing: 0 } }, log: () => {}, planner: { _migratedHolds: 2, _migratedHoldAnchor: { x: 0.5, y: 48, z: 0.5 } } };
    const carved = await scoutStep(w.bot, pctx, { key: "_plannerGoldScout", label: "gold", radius: 16, preferredDir: { dx: 1, dz: 0 } });
    assert.equal(carved.status, "acted");
    assert.equal(carved.reason, "direct-carve");
    assert.ok(carved.carved >= 1);
    assert.ok(w.bot.digs.length >= 1 && w.bot.digs.every((d) => d.x === 1));
    assert.equal(pctx.planner._migratedHolds, 0);
    const w2 = makeBot({ blocks: { ...pocket }, items: [pick], loadedR: 0 });
    w2.bot.heldItem = pick; w2.bot._combatReflex = { _blocking: true };
    const combatRes = await scoutStep(w2.bot, { state: { _plannerGoldScout: { slot: 0, ring: 0, bearing: 0 } }, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 16, preferredDir: { dx: 1, dz: 0 } });
    assert.equal(w2.bot.digs.length, 0, "active combat must dig zero blocks");
    assert.notEqual(combatRes.status, "acted");
  });

  test("[QA-3/3a] pickTunnelGoldTarget must never pick the piglin-bubble ore at 32..52m", () => {
    const { bot } = makeBot({ blocks: { "25,48,0": "nether_gold_ore", "-28,48,0": "nether_gold_ore" }, entities: [{ id: 9, pos: [35.5, 48, 0.5] }] });
    const course = { slot: 0, ring: 0 };
    const out = pickTunnelGoldTarget(bot, { state: {}, log: () => {} }, Date.now(), course);
    assert.ok(out, "a gold target is returned");
    assert.notEqual(`${Math.floor(out.x)},${Math.floor(out.y)},${Math.floor(out.z)}`, "25,48,0", "10.5m from piglin ore A rejected");
    assert.deepEqual({ x: out.x, y: out.y, z: out.z }, { x: -28, y: 48, z: 0 });
    const kept = clearCompromisedGoldTarget(bot, course);
    assert.ok(kept, "safe target B stays committed after compromise sweep");
    assert.deepEqual({ x: kept.x, y: kept.y, z: kept.z }, { x: -28, y: 48, z: 0 });
  });

  test("[QA-3/3b] empty-target pocket must scan safe directions instead of angle lock", async () => {
    const blocks = { "-2,47,0": "basalt", "-3,47,0": "basalt" };
    for (const [x, z] of [[-1, 0], [0, 0], [1, 0], [0, 1], [0, -1], [-1, 1], [-1, -1], [1, 1], [1, -1]]) blocks[`${x},47,${z}`] = "basalt";
    for (const c of ["1,48,0", "1,49,0", "0,48,-1", "0,49,-1", "0,48,1", "0,49,1"]) blocks[c] = "lava";
    blocks["-1,48,0"] = "basalt"; blocks["-1,49,0"] = "basalt";
    const pick = { name: "stone_pickaxe", count: 1, durabilityUsed: 0, maxDurability: 131, slot: 0 };
    const w = makeBot({ blocks, items: [pick], loadedR: 0 });
    w.bot.heldItem = pick;
    const state = { _plannerGoldScout: { slot: 0, ring: 0, bearing: 0 } };
    assert.equal(guardPiglinNear(w.bot, w.bot.entity.position, 20), false);
    const res = await scoutStep(w.bot, { state, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 16 });
    assert.equal(res.status, "acted", "must carve out of the rock pocket");
    assert.ok(Number(res.carved) >= 1);
    assert.ok(w.bot.digs.length >= 1 && w.bot.digs.every((d) => d.x === -1), "west basalt wall is carved");
  });

  test("[QA-4] in-memory mutants flip baseline PASS to mutant FAIL (3/3)", async () => {
    const me = { x: 0.5, y: 48, z: 0.5 }, away = { dx: 1, dz: 0 };
    const lBlocks = {};
    for (const x of [0, 1, 2]) for (const y of [47, 46]) lBlocks[`${x},${y},0`] = "basalt";
    for (let z = -1; z >= -10; z--) for (const y of [47, 46]) lBlocks[`2,${y},${z}`] = "basalt";
    const lBot = makeBot({ blocks: lBlocks, entities: [{ pos: [-11.5, 48, 0.5] }] }).bot;
    assert.ok(findRetreatBfsTarget(lBot, me, away), "baseline (a) passes");
    const mutRetreat = await evalVariant("src/stages/nether/barter-retreat.js", (src) => {
      const lines = src.split("\n");
      const start = lines.findIndex((l) => l.startsWith("function findRetreatBfsTarget("));
      const end = lines.findIndex((l, i) => i >= start && l.includes("return bestHigh || bestAny; }"));
      lines.splice(start, end - start + 1, "function findRetreatBfsTarget(bot, me, away, opts = {}) { return null; }");
      return lines.join("\n");
    }, ["findRetreatBfsTarget"]);
    assert.equal(mutRetreat.findRetreatBfsTarget(lBot, me, away), null, "mutant (a) fails the L-corridor BFS check");
    const makeBctx = () => {
      const w = makeBot({ blocks: { "8,48,0": "nether_gold_ore" }, floor: "basalt" });
      let digs = 0;
      const state = { _plannerPiglinScout: { slot: 0, ring: 0, _barterGoldRestock: { active: true, startedAt: Date.now(), targetIngots: 4 } } };
      return { w, ctx: { snapshot: netherSnap(), state, log: () => {}, executeAction: async (b, action) => { if (action.type === "dig") { digs++; return { ok: false, message: "ore cell blacklisted" }; } return { ok: true }; } } };
    };
    const base = makeBctx();
    assert.equal((await barterStep(base.w.bot, base.ctx)).status, "acted", "baseline (b) passes");
    const mutBarter = await evalVariant("src/stages/nether/barter.js", (src) => {
      const needle = 'if (mined && !mined.guardSkipped && mined.reason !== "gold-route") return mined;';
      return src.replace(needle, "if (mined && !mined.guardSkipped && true) return mined;");
    }, ["barterStep"]);
    const mut = makeBctx();
    const mutRes = await mutBarter.barterStep(mut.w.bot, mut.ctx);
    assert.notEqual(mutRes.status, "acted", "mutant (b) fails the gold-route fallthrough check");
    assert.equal(mutRes.reason, "gold-route");
    const nearBot = makeBot({ entities: [{ id: 5, pos: [12.5, 48, 0.5] }] }).bot;
    assert.equal(clearCompromisedGoldTarget(nearBot, { committedGoldTarget: { x: 0, y: 48, z: 0 } }), null, "baseline (c) passes");
    const mutRoute = await evalVariant("src/stages/nether/gold-route.js", (src) => {
      const needle = 'function clearCompromisedGoldTarget(bot, course) { if (!course || typeof course !== "object") return null; const rec = course.committedGoldTarget; if (rec && nearPiglin(bot, rec, 17)) course.committedGoldTarget = null; return course.committedGoldTarget; }';
      return src.replace(needle, "function clearCompromisedGoldTarget(bot, course) { return course?.committedGoldTarget || null; }");
    }, ["clearCompromisedGoldTarget"]);
    const c1 = { committedGoldTarget: { x: 0, y: 48, z: 0 } };
    assert.deepEqual(mutRoute.clearCompromisedGoldTarget(nearBot, c1), { x: 0, y: 48, z: 0 }, "mutant (c) fails the compromised-target cleanup check");
  });

  test("[QA-5] pinned git audit, pins, prototype digest, DAG and hygiene", () => {
    const git = (...args) => execFileSync("git", args, { cwd: REPO_DIR, encoding: "utf8" });
    const lineCount = (rel) => { const text = readFileSync(path.join(AGENT_DIR, rel), "utf8"); return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n").length; };
    const names = git("diff", "--numstat", "07322b0", "60f06e8").trim().split("\n").map((l) => l.split("\t")[2]).sort();
    assert.deepEqual(names, ["agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/barter.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/travel.js"].sort());
    const numstat = git("diff", "--numstat", "07322b0", "60f06e8", "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    assert.deepEqual(numstat, [["11", "11", "agent/src/stages/nether/barter-retreat.js"], ["11", "11", "agent/src/stages/nether/barter.js"], ["4", "4", "agent/src/stages/nether/gold-route.js"], ["4", "4", "agent/src/stages/nether/travel.js"]]);
    assert.equal(git("diff", "--numstat", "07322b0", "60f06e8", "--", "agent/test/"), "");
    assert.equal(git("diff", "--numstat", "07322b0", "60f06e8", "--", "agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/piglin-homing.js", "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-scan.js", "agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/nether-survival.js", "agent/src/stages/nether/equipment.js", "agent/src/planner/goal-planner.js", "agent/src/planner/magma-standoff.js", "agent/src/combat-reflex.js", "agent/src/combat"), "");
    assert.equal(git("diff", "--numstat", "875ed33", "60f06e8", "--", "agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"), "");
    assert.equal(git("diff", "--numstat", "07322b0", "60f06e8", "--", "agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"), "");
    assert.equal(lineCount("src/stages/nether/barter-retreat.js"), 100);
    assert.equal(lineCount("src/stages/nether/barter.js"), 377);
    assert.equal(lineCount("src/stages/nether/gold-route.js"), 199);
    assert.equal(lineCount("src/stages/nether/travel.js"), 496);
    assert.equal(lineCount("src/stages/nether/direct-carve.js"), 180);
    assert.equal(lineCount("src/stages/nether/piglin-homing.js"), 95);
    const retreatSrc = readFileSync(path.join(AGENT_DIR, "src/stages/nether/barter-retreat.js"), "utf8");
    const retreatImports = [...retreatSrc.matchAll(/^import\s+.*\s+from\s+"([^"]+)";?$/gm)].map((m) => m[1]);
    assert.deepEqual(retreatImports.sort(), ["../../planner/snapshot.js", "vec3"].sort());
    assert.equal(retreatSrc.split("\n").filter((l) => /^(?:let|var)\s/.test(l)).length, 0);
    assert.equal([...readFileSync(path.join(AGENT_DIR, "src/stages/nether/direct-carve.js"), "utf8").matchAll(/^import\s+/gm)].length, 5);
    assert.equal([...readFileSync(path.join(AGENT_DIR, "src/stages/nether/direct-carve.js"), "utf8").matchAll(/pathfinder/g)].length, 0);
    assert.equal([...readFileSync(path.join(AGENT_DIR, "src/stages/nether/piglin-homing.js"), "utf8").matchAll(/^import\s+/gm)].length, 1);
    const proto = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(proto.length, 165);
    assert.equal(createHash("sha256").update(JSON.stringify(proto)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
    const netherDir = path.join(AGENT_DIR, "src/stages/nether");
    const netherFiles = readdirSync(netherDir).filter((f) => f.endsWith(".js"));
    assert.equal(netherFiles.length, 16);
    const graph = new Map();
    for (const f of netherFiles) {
      const src = readFileSync(path.join(netherDir, f), "utf8");
      const deps = [...src.matchAll(/from\s+"(\.[^"]+)"/g)].map((m) => path.basename(m[1].endsWith(".js") ? m[1] : `${m[1]}.js`)).filter((d) => netherFiles.includes(d));
      graph.set(f, deps);
    }
    const color = new Map(), cycles = [];
    const dfs = (u, stack) => { color.set(u, 1); for (const v of graph.get(u) || []) { if (color.get(v) === 1) cycles.push([...stack, v].join(">")); else if (!color.get(v)) dfs(v, [...stack, v]); } color.set(u, 2); };
    for (const f of netherFiles) if (!color.get(f)) dfs(f, [f]);
    assert.deepEqual(cycles, []);
    const changed = ["agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/barter.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/travel.js"];
    const self = readFileSync(TEST_PATH, "utf8");
    const corpus = changed.map((rel) => readFileSync(path.join(REPO_DIR, rel), "utf8")).join("\n");
    const seedNeg = ["-60", "-59", "-64", "-65", "-47", "-54", "-81", "-82", "-100", "-67", "54"];
    for (const tok of seedNeg) assert.equal(new RegExp(`(?<![0-9A-Za-z_.])${tok.replace("-", "\\-")}(?![0-9A-Za-z_.])`).test(corpus), false, `seed token ${tok}`);
    for (const [a, b] of [[-60, -59], [-64, -65], [-47, -54], [-81, -82], [-100, 4], [54, -67]]) assert.equal(new RegExp(`${a}\\s*[,|]\\s*${b}`).test(corpus), false, "seed coordinate pair");
    const selfLines = (self.endsWith("\n") ? self.slice(0, -1) : self).split("\n");
    assert.ok(selfLines.length <= 500, `test file ${selfLines.length} lines <= 500`);
    assert.equal(self.endsWith("\n") && !self.endsWith("\n\n"), true, "clean EOF");
    assert.equal(/setTimeout\s*\(/.test(self), false);
    assert.equal(new RegExp("Mock" + "Timers|mock\\.timers").test(self), false);
    assert.equal(self.includes("H" + "EAD"), false);
    assert.equal(self.includes("server/" + "speedrun" + "1"), false);
    assert.equal(new RegExp("\\." + "(sk" + "ip|to" + "do|on" + "ly)\\s*\\(").test(self), false);
    assert.ok(self.includes('process.on("warning"'));
    assert.ok(self.includes('process.off("warning"'));
    assert.ok(self.includes('w?.name !== "ExperimentalWarning"'));
  });

  test("[QA-5] warning hygiene: no runtime warnings observed", () => {
    assert.deepEqual(seenWarnings.map((w) => `${w?.name}:${w?.message}`), []);
  });
});
