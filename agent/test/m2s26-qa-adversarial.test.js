import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";
import * as travel from "../src/stages/nether/travel.js";
import * as biomeExit from "../src/stages/nether/biome-exit.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src);
const read = url => readFileSync(url, "utf8"), lines = code => code.split("\n").length - 1;
const travelSrc = read(new URL("travel.js", nether)), bioSrc = read(new URL("biome-exit.js", nether)), dcSrc = read(new URL("direct-carve.js", nether));
const BASE = 1_900_000_000_000, Y = 47, DELTA = "basalt_deltas";

function collect(run) {
  const errors = [];
  return run(async (label, fn) => {
    try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); }
  }).then(() => { if (errors.length) assert.fail(errors.join("\n")); });
}
function course(bans = [], extra = {}) {
  return { slot: 0, ring: 0, biomeExitBannedDirs: new Map(bans.map(k => [k, BASE + 180000])), biomeExitBanMeta: new Map(), ...extra };
}
function world(tile, o = {}) {
  const at = o.at || [0, Y, 0], items = o.items || [
    { name: "iron_pickaxe", type: 1, slot: 0, count: 1, maxDurability: 250, durabilityUsed: 7 },
    { name: "stone_pickaxe", type: 2, slot: 3, count: 1, maxDurability: 131, durabilityUsed: 5 },
  ];
  const mined = new Set(), digs = [], gotos = [], equips = [], controls = [];
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(at[0] + 0.5, at[1], at[2] + 0.5), height: 1.8, onGround: true, metadata: [0] },
    game: { dimension: "the_nether" }, entities: {}, health: 20, food: 20, heldItem: items[1],
    inventory: { items: () => items, slots: [] }, registry: { blocksByName: {}, biomes: {} },
    world: { getColumnAt: () => ({ getBiome: () => DELTA }) },
    blockAt(pos) {
      const x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z));
      const name = mined.has(x + "," + y + "," + z) ? "air" : tile(x, y, z);
      if (name == null) return null;
      const solid = !/^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/.test(name);
      return { position: new Vec3(x, y, z), name, biome: DELTA, boundingBox: solid ? "block" : "empty", diggable: solid, waterlogged: false };
    },
    async dig(block) { const p = block.position; digs.push({ x: p.x, y: p.y, z: p.z }); mined.add(p.x + "," + p.y + "," + p.z); if (!bot._dug || p.y < bot._dug.y) bot._dug = { x: p.x, y: p.y, z: p.z }; },
    async equip(item) { equips.push(item.name); bot.heldItem = item; },
    lookAt: async () => {}, clearControlStates: () => {},
    setControlState(k, on) { controls.push([k, on]); if (k === "forward" && on === true && bot._dug) bot.entity.position = new Vec3(bot._dug.x + 0.5, bot._dug.y, bot._dug.z + 0.5); },
    pathfinder: { movements: { canDig: true }, goal: null, setGoal(goal) {
      if (!goal) { this.goal = null; return; }
      this.goal = goal;
      const rec = { x: goal.x, y: goal.y, z: goal.z, lock: bot._cliffSneakLock === true };
      gotos.push(rec);
      if (o.onGoal && o.onGoal(rec, bot) === "fail") { if (o.onFail) o.onFail(rec, bot); queueMicrotask(() => bot.emit("path_update", { status: "noPath" })); }
      else queueMicrotask(() => { bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5); bot.emit("goal_reached", goal); });
    } },
  });
  bot.findBlocks = () => []; bot.findBlock = () => null;
  const state = o.state || {}; if (o.course) state._plannerScoutCourse = o.course;
  const ctx = { state, snapshot: { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact: {} } }, log: () => {}, gotoBudget: o.gotoBudget || { count: 0, max: 2 } };
  return { bot, ctx, state, items, digs, gotos, equips, controls, course: o.course };
}
const step = (api, w, opts = {}) => api.scoutStep(w.bot, w.ctx, { label: "biome-exit", ...opts });
async function withClock(start, fn) {
  const real = Date.now; let now = start; Date.now = () => now;
  try { return await fn({ add: ms => { now += ms; } }); }
  finally { Date.now = real; }
}

async function xRetreat(api) {
  const tile = (x, y, z) => {
    if (y === 47 || y === 48) return (x === 4 && z === 1) ? "basalt" : "air";
    if (y === 46 && z === 0 && x >= 0 && x <= 4) return "basalt";
    if (y === 45 && x === 0 && z === 0) return "basalt";
    return "air";
  };
  const w = world(tile, { course: course(["1,0", "0,1", "0,-1", "1,1", "-1,-1"], { safeTrail: [{ x: 6, y: 47, z: 0, at: Date.now() - 1000 }] }) });
  const r = await step(api, w);
  assert.equal(r.status, "acted", "x retreat status " + r.status + " " + (r.reason || r.message));
  assert.equal(r.reason, "biome-exit-dry-escape", "x retreat reason " + r.reason);
  assert.equal(w.gotos.length, 1, "one Tier-2 goto");
  assert.deepEqual([w.gotos[0].x, w.gotos[0].y, w.gotos[0].z], [4, 47, 0], "x retreat target " + JSON.stringify(w.gotos[0]));
  assert.equal(w.gotos[0].lock, true, "x retreat cliffSneakLock true");
  assert.ok(w.ctx.gotoBudget.count <= 2, "goto budget <= 2");
  assert.ok(w.gotos.every(g => g.y > 44) && w.bot.entity.position.y > 44, "no descent <= 44");
  return w;
}
async function zRetreat(api) {
  const tile = (x, y, z) => {
    if (y === 47 || y === 48) return (x === 1 && z === 4) ? "basalt" : "air";
    if (y === 46 && x === 0 && z >= 0 && z <= 4) return "basalt";
    if (y === 45 && x === 0 && z === 0) return "basalt";
    return "air";
  };
  const w = world(tile, { course: course(["0,1", "1,0", "-1,0", "1,1", "-1,-1"], { safeTrail: [{ x: 0, y: 47, z: 6, at: Date.now() - 1000 }] }) });
  const r = await step(api, w);
  assert.equal(r.status, "acted", "z retreat status " + r.status + " " + (r.reason || r.message));
  assert.equal(r.reason, "biome-exit-dry-escape", "z retreat reason " + r.reason);
  assert.equal(w.gotos.length, 1, "one Tier-2 goto");
  assert.deepEqual([w.gotos[0].x, w.gotos[0].y, w.gotos[0].z], [0, 47, 4], "z retreat target " + JSON.stringify(w.gotos[0]));
  assert.equal(w.gotos[0].lock, true, "z retreat cliffSneakLock true");
  assert.ok(w.ctx.gotoBudget.count <= 2, "goto budget <= 2");
  assert.ok(w.gotos.every(g => g.y > 44) && w.bot.entity.position.y > 44, "no descent <= 44");
  return w;
}
async function carveTunnel(api) {
  const tile = (x, y, z) => {
    if ((y === 47 || y === 48) && ((x >= -3 && x <= -1 && z === 0) || (x === -1 && Math.abs(z) === 1))) return "basalt";
    if (y === 46 && z === 0 && x >= -3 && x <= -1) return "basalt";
    return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
  };
  const w = world(tile, { course: course(["-1,0", "1,0", "0,1", "0,-1", "1,-1"]) });
  const t0 = Date.now(), r = await step(api, w), elapsed = Date.now() - t0;
  assert.equal(r.status, "acted", "carve status " + r.status + " " + (r.message || r.reason));
  assert.ok(Number(r.carved) >= 1, "carve carved >= 1, got " + r.carved);
  assert.ok(w.equips.length >= 1 && w.equips.every(n => n === "stone_pickaxe"), "stone pickaxe only " + JSON.stringify(w.equips));
  assert.equal(w.items.find(i => i.name === "iron_pickaxe").durabilityUsed, 7, "iron pickaxe untouched");
  const trail = w.course.safeSolidTrail || w.course.safeTrail || [];
  assert.ok(trail.some(t => Math.floor(Number(t.x)) === -1 && Math.floor(Number(t.z)) === 0 && (t.y === 47 || t.y === 48)), "tunnel cell recorded in safeTrail " + JSON.stringify(trail));
  assert.ok(elapsed <= 40, "carve escape <= 40ms, took " + elapsed);
  return w;
}
function ttlCase(api) {
  const T0 = BASE, c = { biomeExitRecentUnbans: new Map([["1,0", { x: 0, z: 0, at: T0 }]]) };
  api.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0, { cause: "bridge", me: { x: 0, y: 47, z: 0 } });
  assert.equal(c.biomeExitBannedDirs.get("1,0"), T0 + 180000, "initial 180s ban");
  assert.equal(Number(c.biomeExitHeadingBans || 0), 0, "local ban not counted");
  api.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0 + 30000, { cause: "bridge", me: { x: 0, y: 47, z: 0 } });
  assert.equal(c.biomeExitBannedDirs.get("1,0"), T0 + 180000, "repeat local bridge ban must not extend TTL");
}
function clearCase(api) {
  const T0 = BASE, later = T0 + 30000, c = {
    biomeExitBannedDirs: new Map([["1,0", T0 + 180000], ["0,1", T0 + 180000], ["-1,0", T0 + 180000]]),
    biomeExitBanMeta: new Map([["1,0", { x: 0, z: 0, cause: "bridge", at: T0 }], ["0,1", { x: 6, z: 0, cause: "bridge", at: T0 }], ["-1,0", { x: 0, z: 0, cause: "hazard", at: T0 }]]),
  };
  const cleared = api.clearStaleBridgeBans(c, { x: 10, y: 47, z: 0 }, later, 6);
  assert.equal(cleared, 1, "cleared count");
  assert.equal(c.biomeExitBannedDirs.has("1,0"), false, "10m bridge cleared");
  assert.equal(c.biomeExitBannedDirs.has("0,1"), true, "4m bridge kept");
  assert.equal(c.biomeExitBannedDirs.has("-1,0"), true, "hazard kept");
}

describe("m2s-26 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });

  it("[QA-1] dryLedgeCell lava/open-ledge and L-corner spireTrapped", () => collect(async check => {
    await check("1-base X retreat", () => xRetreat(travel));
    await check("1-base Z retreat", () => zRetreat(travel));
    await check("1-base isolated pillar", async () => {
      const tile = (x, y, z) => (x === 0 && z === 0 && (y === 46 || y === 45)) ? "basalt" : "air";
      const w = world(tile, { course: course(["1,0", "1,1", "0,1", "0,-1", "-1,1"]) });
      const r = await step(travel, w);
      assert.equal(r.status, "blocked", "pillar status " + r.status + " " + (r.reason || r.message));
      assert.match(String(r.message), /dry escape unavailable/, "pillar blocked message");
      assert.equal(w.gotos.length, 0, "pillar zero goto");
    });
    await check("1a lava at floor level y-1 rejected", async () => {
      const tile = (x, y, z) => {
        if (y === 47 || y === 48) return (x === 3 && y === 47 && z === 1) ? "basalt" : "air";
        if (x === 3 && y === 46 && z === -1) return "lava";
        if (y === 46 && z === 0 && x >= 0 && x <= 3) return "basalt";
        return (x === 3 && y === 45 && z === 0) ? "basalt" : "air";
      };
      const w = world(tile, { course: course(["1,0", "0,1", "0,-1", "1,1", "-1,-1"]) });
      const r = await step(travel, w);
      const hits = w.gotos.filter(g => g.x === 3 && g.y === 47 && g.z === 0);
      assert.equal(hits.length, 0, "1a dryLedgeCell must reject lava at y-1; got " + JSON.stringify(w.gotos) + " status " + r.status + " " + (r.message || r.reason));
    });
    await check("1b open 2-block dry ledge accepted", async () => {
      const tile = (x, y, z) => ((y === 46 || y === 45) && ((x >= 1 && x <= 6 && z >= 0 && z <= 1) || (x === 0 && z === 0))) ? "basalt" : "air";
      const w = world(tile, { course: course(["1,0", "1,1", "0,1", "-1,0", "-1,1"], { safeTrail: [{ x: 6, y: 47, z: 0, at: Date.now() - 5000 }] }) });
      const r = await step(travel, w);
      assert.equal(r.status, "acted", "1b must accept open 2-block dry ledge: " + r.status + " " + (r.message || r.reason));
      assert.equal(r.reason, "biome-exit-dry-escape", "1b reason " + r.reason);
      const lg = w.gotos[w.gotos.length - 1];
      assert.ok(lg && lg.lock === true, "1b Tier-2 lock true " + JSON.stringify(w.gotos));
      assert.ok(lg && lg.x >= 2.5, "1b target x >= 2.5, got " + JSON.stringify(lg));
    });
    await check("2 L-corner sides=2 carves wall", async () => {
      const tile = (x, y, z) => {
        if ((y === 47 || y === 48) && ((x === 1 && z === 0) || (x === 0 && z === 1))) return "basalt";
        if (y === 46 && x >= 0 && x <= 3 && z >= 0 && z <= 3) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      const w = world(tile, { course: course(["1,0", "0,1", "1,1", "-1,1", "1,-1"]) });
      const r = await step(travel, w);
      assert.equal(r.status, "acted", "2 L-corner must carve: " + r.status + " " + (r.message || r.reason));
      assert.ok(Number(r.carved) >= 1, "2 carved >= 1, got " + r.carved);
      assert.ok(w.digs.length >= 1 && w.digs.some(d => d.x === 1 || d.z === 1), "2 dug wall blocks " + JSON.stringify(w.digs));
      assert.ok(w.equips.length >= 1 && w.equips.every(n => n === "stone_pickaxe"), "2 stone pickaxe only " + JSON.stringify(w.equips));
      assert.equal(w.items.find(i => i.name === "iron_pickaxe").durabilityUsed, 7, "2 iron untouched");
    });
  }));

  it("[QA-2] deadline after await scoutGoto, visited set, trail shadow, carveWallDir", () => collect(async check => {
    await check("3a Tier-1 55ms timeout keeps Tier-2/3 alive", async () => {
      const tile = (x, y, z) => {
        if (y === 47 || y === 48) return ((x >= 1 && x <= 4 && Math.abs(z) === 1) || (x === 5 && z === 0)) ? "basalt" : "air";
        if (y === 46 && ((x >= 1 && x <= 8 && z >= -3 && z <= 3) || (x === 0 && z === 0))) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      await withClock(BASE, async clock => {
        let used = 0;
        const w = world(tile, {
          course: course(["1,0", "1,1", "1,-1", "0,1", "0,-1"]),
          onGoal: () => (used++ === 0 ? "fail" : "ok"),
          onFail: () => clock.add(55),
        });
        const r = await step(travel, w);
        assert.equal(r.status, "acted", "3a must continue after 55ms Tier-1 timeout: " + r.status + " " + (r.message || r.reason));
        assert.ok(w.ctx.gotoBudget.count <= 2, "3a budget <= 2, got " + w.ctx.gotoBudget.count);
      });
    });
    await check("3b second Tier-2 candidate works after 55ms", async () => {
      const tile = (x, y, z) => {
        if (y === 47 || y === 48) return ((x === 5 && z === 1) || (x === 1 && z === 5)) ? "basalt" : "air";
        if (y === 46 && ((x >= 0 && x <= 5 && z === 0) || (x === 0 && z >= 0 && z <= 5))) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      await withClock(BASE, async clock => {
        let used = 0;
        const w = world(tile, {
          course: course(["1,0", "0,1", "1,1", "-1,1", "-1,-1"]),
          onGoal: () => (used++ === 0 ? "fail" : "ok"),
          onFail: () => clock.add(55),
        });
        const r = await step(travel, w);
        assert.equal(r.status, "acted", "3b second Tier-2 candidate must act: " + r.status + " " + (r.message || r.reason));
        const lg = w.gotos[w.gotos.length - 1];
        assert.ok(lg && lg.z >= 5 && lg.x === 0, "3b second candidate (0,47,5), got " + JSON.stringify(lg));
      });
    });
    await check("3b Tier-3 after two 55ms Tier-2 failures", async () => {
      const tile = (x, y, z) => {
        if (y === 47 || y === 48) return ((x === -1 && z === 0) || (x === 5 && z === 1) || (x === 1 && z === 5)) ? "basalt" : "air";
        if (y === 46 && ((x >= 0 && x <= 5 && z === 0) || (x === 0 && z >= 0 && z <= 5) || (x >= -3 && x <= -1 && z === 0) || (x === -1 && Math.abs(z) === 1))) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      await withClock(BASE, async clock => {
        const w = world(tile, {
          course: course(["1,0", "0,1", "-1,0", "-1,1", "-1,-1"]),
          onGoal: () => "fail",
          onFail: () => clock.add(55),
        });
        const r = await step(travel, w);
        assert.equal(r.status, "acted", "3b Tier-3 must act after Tier-2 timeouts: " + r.status + " " + (r.message || r.reason));
        assert.ok(Number(r.carved) >= 1, "3b carved >= 1, got " + r.carved);
        assert.ok(w.digs.length >= 1 && w.digs.every(d => d.x === -1), "3b digs only west wall " + JSON.stringify(w.digs));
      });
    });
    await check("4a failed Tier-2 candidate stays banned", async () => {
      const tile = (x, y, z) => {
        if (y === 47 || y === 48) return ((x === 5 && z === 1) || (x === 1 && z === 4)) ? "basalt" : "air";
        if (y === 46 && ((x >= 0 && x <= 5 && z === 0) || (x === 0 && z >= 0 && z <= 4))) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      const w = world(tile, { course: course(["1,0", "0,1", "1,1", "-1,1", "-1,-1"]), gotoBudget: { count: 0, max: 1 }, onGoal: rec => (rec.x === 5 && rec.z === 0 ? "fail" : "ok") });
      const r1 = await step(travel, w);
      assert.equal(r1.status, "blocked", "4a tick1 blocked sanity: " + r1.status + " " + (r1.message || r1.reason));
      w.ctx.gotoBudget = { count: 0, max: 1 };
      const r2 = await step(travel, w);
      assert.equal(r2.status, "acted", "4a tick2 must skip failed (5,47,0): " + r2.status + " " + (r2.message || r2.reason));
      const last = w.gotos[w.gotos.length - 1];
      assert.ok(last && last.x === 0 && last.z >= 4, "4a tick2 must target B (0,47,4), got " + JSON.stringify(last));
    });
    await check("4b empty safeSolidTrail shadows safeTrail", async () => {
      const tile = (x, y, z) => {
        if (y === 47 || y === 48) return ((x === -3 && z === 1) || (x === 4 && z === 1)) ? "basalt" : "air";
        if (y === 46 && z === 0 && x >= -3 && x <= 4) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      const w = world(tile, { course: course(["-1,0", "1,0", "1,1", "-1,1", "1,-1"], { safeSolidTrail: [], safeTrail: [{ x: -6, y: 47, z: 0, at: Date.now() - 5000 }] }) });
      const r = await step(travel, w);
      assert.equal(r.status, "acted", "4b status " + r.status + " " + (r.message || r.reason));
      assert.ok(w.gotos.length >= 1, "4b goto issued");
      assert.ok(w.gotos[0].x < 0, "4b must pick west ledge (-3,47,0) via safeTrail, got " + JSON.stringify(w.gotos[0]));
    });
    await check("5a carveWallDir skips lava on y0", async () => {
      const tile = (x, y, z) => {
        if (x === 1 && y === 47 && z === 0) return "lava";
        if ((x === 1 && y === 48 && z === 0) || (x === -1 && (y === 47 || y === 48) && z === 0)) return "basalt";
        if (y === 46 && ((x >= -3 && x <= 0 && z === 0) || (x === -1 && Math.abs(z) === 1))) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      const w = world(tile, { course: course(["-1,0", "-1,1", "-1,-1", "0,1", "0,-1"]) });
      const r = await step(travel, w);
      assert.equal(r.status, "acted", "5a status " + r.status + " " + (r.message || r.reason));
      assert.ok(w.digs.length >= 1 && w.digs.every(d => d.x === -1), "5a digs only clean -X wall " + JSON.stringify(w.digs));
    });
    await check("5b carveWallDir skips hazard-banned +X", async () => {
      const tile = (x, y, z) => {
        if ((y === 47 || y === 48) && Math.abs(x) === 1 && z === 0) return "basalt";
        if (y === 47 && x === -1 && Math.abs(z) === 1) return "basalt";
        if (y === 46 && x >= -3 && x <= 0 && z === 0) return "basalt";
        return (y === 45 && x === 0 && z === 0) ? "basalt" : "air";
      };
      const c = course(["-1,0", "0,1", "0,-1", "1,0", "1,1"]);
      c.biomeExitBanMeta.set("1,0", { x: 0, z: 0, cause: "hazard", at: BASE });
      const w = world(tile, { course: c });
      const r = await step(travel, w);
      assert.equal(r.status, "acted", "5b status " + r.status + " " + (r.message || r.reason));
      assert.ok(w.digs.length >= 1 && w.digs.every(d => d.x === -1), "5b digs only clean -X wall " + JSON.stringify(w.digs));
    });
  }));

  it("[QA-3] ban TTL, stale clear, hazard preservation, safeTrail record", () => collect(async check => {
    await check("3a repeated local bridge ban TTL", () => ttlCase(biomeExit));
    await check("3a clearStaleBridgeBans", () => clearCase(biomeExit));
    await check("3a Tier-3 carve records safeTrail <=40ms", () => carveTunnel(travel));
    await check("6a hazard ban not downgraded to bridge", () => {
      const T0 = BASE, c = {};
      biomeExit.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0, { cause: "hazard", me: { x: 0, y: 47, z: 0 } });
      biomeExit.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0 + 20000, { cause: "bridge", me: { x: 2, y: 47, z: 0 } });
      const cleared = biomeExit.clearStaleBridgeBans(c, { x: 12, y: 47, z: 0 }, T0 + 30000, 6);
      const meta = c.biomeExitBanMeta.get("1,0");
      assert.ok(meta && meta.cause === "hazard", "6a meta cause must stay hazard, got " + JSON.stringify(meta));
      assert.equal(cleared, 0, "6a hazard ban must not be cleared as stale bridge");
      assert.ok(Number(c.biomeExitBannedDirs.get("1,0")) > T0 + 30000, "6a hazard ban still active");
    });
    await check("6b repeat active bridge ban does not inflate headingBans", () => {
      const T0 = BASE, me = { x: 0, y: 47, z: 0 }, c = {};
      biomeExit.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0, { cause: "bridge", me });
      assert.equal(c.biomeExitHeadingBans, 1, "first bridge ban counts once");
      assert.equal(c.biomeExitBannedDirs.get("1,0"), T0 + 180000, "TTL T0+180s");
      biomeExit.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0 + 15000, { cause: "bridge", me });
      biomeExit.banBiomeExitDir(c, { dx: 1, dz: 0 }, T0 + 30000, { cause: "bridge", me });
      assert.equal(c.biomeExitHeadingBans, 1, "6b headingBans must stay 1, got " + c.biomeExitHeadingBans);
      assert.equal(c.biomeExitBannedDirs.get("1,0"), T0 + 180000, "6b TTL not extended");
    });
  }));

  it("[QA-4] three independent in-memory mutants", async () => {
    await xRetreat(travel);
    const noTier2 = await mutant("travel", [["function spireTrapped(bot, me, deadline = Infinity) {", "function spireTrapped(bot, me, deadline = Infinity) { return false;"]]);
    await assert.rejects(xRetreat(noTier2), { code: "ERR_ASSERTION" });
    await carveTunnel(travel);
    const noTier3 = await mutant("travel", [["function carveWallDir(bot, me) {", "function carveWallDir(bot, me) { return null;"]]);
    await assert.rejects(carveTunnel(noTier3), { code: "ERR_ASSERTION" });
    ttlCase(biomeExit); clearCase(biomeExit);
    const oldBans = await mutant("biome-exit", [
      ["const prevUntil = Number(bans.get(key) || 0), nextUntil = cause === \"bridge\" && prevUntil > now ? Math.min(prevUntil, now + DIR_BAN_MS) : now + DIR_BAN_MS; bans.set(key, nextUntil);", "const prevUntil = Number(bans.get(key) || 0); bans.set(key, now + DIR_BAN_MS);"],
      ["export function clearStaleBridgeBans(course, me, now = Date.now(), minDist = 6) {", "export function clearStaleBridgeBans(course, me, now = Date.now(), minDist = 6) { return 0;"],
    ]);
    await assert.rejects(async () => ttlCase(oldBans), { code: "ERR_ASSERTION" });
    await assert.rejects(async () => clearCase(oldBans), { code: "ERR_ASSERTION" });
  });

  it("[QA-5] pinned audit, DAG, prototype and hygiene", async () => { pinned(); dag(); hygiene(); await pins(); });
});

const urlOf = (file, code) => "data:text/javascript;base64," + Buffer.from(code.replace(/from "([^"]+)"/g, (_, spec) => 'from "' + (spec.startsWith(".") ? new URL(spec, file).href : import.meta.resolve(spec)) + '"') + "\n//# sourceURL=" + file.pathname.split("/").pop()).toString("base64");
async function mutant(name, edits) {
  let code = read(new URL(name + ".js", nether));
  for (const [from, to] of edits) { assert.equal(code.split(from).length, 2, "unique mutant site " + from); code = code.replace(from, () => to); }
  return import(urlOf(new URL(name + ".js", nether), code));
}
function gitDiff(from, to, args = [], paths = []) {
  assert.ok((from === "88c924f" || from === "875ed33") && to === "18ca23c", "pinned pair");
  assert.ok(args.every(s => s === "--numstat"), "only numstat allowed");
  return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const num = gitDiff("88c924f", "18ca23c", ["--numstat"], ["agent/src/"]).trim().split("\n");
  assert.deepEqual(num.map(s => s.split("\t")[2]), ["agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/travel.js"]);
  assert.deepEqual(num.map(s => s.split("\t").slice(0, 2).join("/")), ["2/2", "17/17"]);
  const sizes = { travel: 496, "biome-exit": 148, "cavern-escape": 196, barter: 377, expedition: 214, "gold-route": 199, "direct-carve": 180, "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348 };
  for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name + ".js", nether))), n, name);
  assert.ok(lines(read(new URL("biome-exit.js", nether))) <= 160, "biome-exit <= 160");
  const paths = ["agent/src/stages/nether/equipment.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/barter.js",
    "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/direct-carve.js",
    "agent/src/stages/nether/gold-scan.js", "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js",
    "agent/src/stages/nether/nether-survival.js", ":(glob)agent/src/**/combat*", ":(glob)agent/src/**/combat/**",
    ":(glob)agent/src/**/goal-planner.js", ":(glob)agent/src/**/snapshot.js", ":(glob)agent/src/**/nether-fortress.js",
    ":(glob)agent/src/**/nether-blaze-farm.js", ":(glob)agent/src/**/nether-roof.js", ":(glob)agent/src/**/core/**",
    ":(glob)agent/src/**/actions.js", ":(glob)agent/src/**/portal*", ":(glob)agent/src/**/overworld/**",
    ":(glob)agent/src/**/stages/overworld/**", "agent/test/"];
  assert.equal(gitDiff("88c924f", "18ca23c", [], paths), "", "untouched pinned paths");
  const cores = ["progression", "selftest", "insurance"].map(n => ":(glob)agent/src/**/" + n + ".js");
  assert.equal(gitDiff("875ed33", "18ca23c", [], cores), "", "frozen cores from 875ed33");
  assert.equal(gitDiff("88c924f", "18ca23c", [], cores), "", "frozen cores from 88c924f");
  const added = gitDiff("88c924f", "18ca23c").split("\n").filter(s => /^\+[^+]/.test(s));
  assert.doesNotMatch(added.join("\n").replace(/\s+/g, ""), /-(?:48|40|57|59|44|71|39|65|62|64|84)\b|4,54,-67/);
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
  assert.ok((travelSrc.match(/Date\.now\(\)\s*\+\s*40\b/g) || []).length >= 2, "40ms BFS deadline kept in travel.js");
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
