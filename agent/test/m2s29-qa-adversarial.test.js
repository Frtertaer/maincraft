import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import * as travel from "../src/stages/nether/travel.js";
import * as biomeExit from "../src/stages/nether/biome-exit.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src);
const read = u => readFileSync(u, "utf8"), lines = s => s.split("\n").length - 1;
const BASE = 1_900_000_000_000, DELTA = "basalt_deltas";
const travelFile = new URL("travel.js", nether), bioFile = new URL("biome-exit.js", nether);
const travelSrc = read(travelFile), bioSrc = read(bioFile), dcSrc = read(new URL("direct-carve.js", nether));
const KEYS8 = ["1,0", "-1,0", "0,1", "0,-1", "1,1", "-1,1", "1,-1", "-1,-1"];

async function at(now, fn) { const real = Date.now; Date.now = () => now; try { return await fn(); } finally { Date.now = real; } }
function collect(run) {
  const errors = [];
  return run(async (label, fn) => { try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); } }).then(() => { if (errors.length) assert.fail(errors.join("\n")); });
}
function course(bans = [], extra = {}) {
  const c = { slot: 0, ring: 0, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map(), ...extra };
  for (const b of bans) c.biomeExitBannedDirs.set(typeof b === "string" ? b : b.k, BASE + 180000);
  for (const b of bans) if (typeof b === "object") c.biomeExitBanMeta.set(b.k, { cause: b.cause || "bridge", x: b.x ?? 0, z: b.z ?? 0, at: BASE });
  return c;
}
const active = c => { let n = 0; for (const u of c.biomeExitBannedDirs.values()) if (Number(u) > BASE) n += 1; return n; };
function world(tile, o = {}) {
  const atp = o.at || [0, 48, 0], items = o.items || [
    { name: "iron_pickaxe", type: 1, slot: 0, count: 1, maxDurability: 250, durabilityUsed: 7 },
    { name: "stone_pickaxe", type: 2, slot: 3, count: 1, maxDurability: 131, durabilityUsed: 5 },
  ];
  const pick = items.find(i => i.name === "stone_pickaxe") || items[0], mined = new Set(), digs = [], equips = [];
  const [fx, fy, fz] = atp;
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(fx + 0.5, fy, fz + 0.5), height: 1.8, onGround: true, metadata: [0] },
    game: { dimension: "the_nether" }, entities: {}, health: 20, food: 20, heldItem: pick,
    inventory: { items: () => items, slots: [] }, registry: { blocksByName: {}, biomes: {} },
    world: { getColumnAt: () => ({ getBiome: () => DELTA }) },
    blockAt(pos) {
      const x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z)), k = x + "," + y + "," + z;
      const name = mined.has(k) ? "air" : tile(x, y, z);
      if (name == null) return null;
      const solid = !/^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/.test(name);
      return { position: new Vec3(x, y, z), name, biome: DELTA, boundingBox: solid ? "block" : "empty", diggable: solid, waterlogged: false };
    },
    async dig(block) { const p = block.position; digs.push({ x: p.x, y: p.y, z: p.z }); mined.add(p.x + "," + p.y + "," + p.z); if (!bot._dug || p.y < bot._dug.y) bot._dug = { x: p.x, y: p.y, z: p.z }; },
    async equip(item) { equips.push(item.name); bot.heldItem = item; },
    lookAt: async () => {}, clearControlStates: () => {},
    setControlState(k, on) { if (k === "forward" && on === true && bot._dug) { bot.entity.position = new Vec3(bot._dug.x + 0.5, bot._dug.y, bot._dug.z + 0.5); bot._dug = null; } },
    pathfinder: { movements: { canDig: true }, goal: null, setGoal(goal) { if (!goal) { this.goal = null; return; } this.goal = goal; queueMicrotask(() => { bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5); bot.emit("goal_reached", goal); }); } },
  });
  bot.findBlocks = () => []; bot.findBlock = () => null;
  const state = o.state || {}; if (o.course) state._plannerScoutCourse = o.course;
  const ctx = { state, planner: o.planner, snapshot: { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact: {} } }, log: () => {}, gotoBudget: o.gotoBudget || { count: 0, max: 2 } };
  return { bot, ctx, state, items, digs, equips, course: o.course };
}
const step = (w, opts = {}) => travel.scoutStep(w.bot, w.ctx, { label: "biome-exit", ...opts });
const dugKeys = w => w.digs.map(d => `${d.x},${d.y},${d.z}`);
const farBans = () => KEYS8.map((k, i) => ({ k, cause: i % 2 ? "hazard" : "bridge", x: 20, z: 20 }));

const baseTile = (dx, dz) => (x, y, z) => {
  if (x === 0 && z === 0) return y === 47 ? "basalt" : "air";
  if (x === dx && z === dz && (y === 48 || y === 49)) return "basalt";
  if (((x === 1 && z === 0) || (x === -1 && z === 0) || (x === 0 && z === 1) || (x === 0 && z === -1)) && (y === 48 || y === 49)) return "obsidian";
  return "basalt";
};
const deadTile = (x, y, z) => {
  if (x === 0 && z === 0 && y === 47) return "basalt";
  if ((x === 1 || x === -1) && (y === 47 || y === 48 || y === 49) && z >= -1 && z <= 1) return "basalt";
  if (x === 0 && z === 1 && (y === 47 || y === 48 || y === 49)) return "basalt";
  if (x === 0 && z === -3 && (y === 48 || y === 49)) return "basalt";
  return "air";
};
const tile2a = (x, y, z) => {
  if (x === 0 && z === 0 && y === 47) return "basalt";
  if (x === 1 && (y === 48 || y === 49) && z === 0) return "basalt";
  if (x === 1 && y === 31 && z === 0) return "lava";
  if ((x === -1 || x === -2 || x === -3) && (y === 47 || y === 48 || y === 49) && z === 0) return "basalt";
  if (x === -1 && y === 47 && (z === 1 || z === -1)) return "basalt";
  if (x === 0 && (y === 47 || y === 48 || y === 49) && (z === 1 || z === -1)) return "lava";
  return null;
};
const tile2b = (x, y, z) => {
  if (x === 0 && z === 0 && y === 47) return "basalt";
  if (x === 1 && (y === 47 || y === 48 || y === 49) && z === 0) return "basalt";
  if (x === 2 && y >= 45 && y <= 49 && z === 0) return y === 45 ? "lava" : "air";
  if (x === 1 && y === 47 && (z === 1 || z === -1)) return "basalt";
  if ((x === -1 || x === -2 || x === -3) && (y === 47 || y === 48 || y === 49) && z === 0) return "basalt";
  if (x === -1 && y === 47 && (z === 1 || z === -1)) return "basalt";
  if (x === 0 && (y === 47 || y === 48 || y === 49) && (z === 1 || z === -1)) return "lava";
  return null;
};
const tile3 = (x, y, z) => {
  if ((x === -11 || x === -9) && (y === 47 || y === 48) && z === -1) return "basalt";
  if (x === -10 && (y === 47 || y === 48 || y === 49) && (z === 0 || z === -2)) return "lava";
  if (x === -10 && z === -1 && y === 47) return "basalt";
  return "air";
};
const embedTile = (x, y, z) => (x === 0 && z === 0 ? (y === 47 ? "basalt" : "air") : "basalt");
const localBans = () => [
  { k: "1,0", cause: "bridge", x: 0, z: 0 }, { k: "-1,0", cause: "hazard", x: -2, z: 0 },
  { k: "0,1", cause: "hazard", x: 0, z: 2 }, { k: "0,-1", cause: "hazard", x: 0, z: -2 },
  { k: "1,1", cause: "hazard", x: 1, z: 1 }, { k: "1,-1", cause: "hazard", x: 1, z: -1 },
  { k: "-1,1", cause: "hazard", x: -1, z: 1 }, { k: "-1,-1", cause: "hazard", x: -1, z: -1 },
];

describe("m2s-29 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => { await new Promise(setImmediate); process.removeListener("warning", listen); assert.deepEqual(warnings, []); });

  it("[QA-1] base symmetric carve, lava guard, controls and attacks 1a/1b", async () => collect(async check => {
    await check("1-base symmetric N/E carve over 2 ticks, holds/wear/budget", async () => {
      for (const [i, [name, dx, dz]] of [["E", 1, 0], ["N", 0, -1]].entries()) {
        const c = course(farBans()), w = world(baseTile(dx, dz), { course: c, planner: { _migratedHolds: 2, _migratedHoldAnchor: { x: 0, y: 48, z: 0 } } });
        const r = await at(BASE + i, () => step(w));
        assert.equal(r.status, "acted", name + " status " + r.status + "/" + r.reason + " " + (r.message || ""));
        assert.ok(Number(r.carved) >= 1, name + " carved " + r.carved + " digs " + JSON.stringify(dugKeys(w)));
        const want = dx ? ["1,48,0", "1,49,0"] : ["0,48,-1", "0,49,-1"];
        assert.deepEqual(dugKeys(w).slice().sort(), want.slice().sort(), name + " symmetric carved cells " + JSON.stringify(dugKeys(w)));
        assert.equal(w.ctx.planner._migratedHolds, 0, name + " noteVerifiedCarve resets holds");
        assert.equal(w.ctx.planner._migratedHoldAnchor, null, name + " noteVerifiedCarve clears anchor");
        assert.equal(w.items[0].durabilityUsed, 7, name + " iron pickaxe untouched");
        assert.ok(w.equips.length >= 1 && w.equips.every(n => n === "stone_pickaxe"), name + " stone pickaxe only " + JSON.stringify(w.equips));
        assert.equal(w.ctx.gotoBudget.count, 0, name + " goto budget untouched");
      }
    });
    await check("1-base 6-neighbor lava guard skips lava-backed wall", async () => {
      const tile = (x, y, z) => {
        if (y === 47 && Math.abs(x) <= 3 && Math.abs(z) <= 3) return "basalt";
        if (x === 0 && z === 0) return "air";
        if (x === 1 && (y === 48 || y === 49) && z === 0) return "basalt";
        if (x === 2 && y === 48 && z === 0) return "lava";
        if (x === 0 && (y === 48 || y === 49) && (z === -1 || z === -2)) return "basalt";
        if (((x === -1 && z === 0) || (x === 0 && z === 1)) && (y === 48 || y === 49)) return "obsidian";
        return "air";
      };
      const w = world(tile, { course: course(KEYS8.map(k => ({ k, cause: "bridge", x: 20, z: 20 }))) });
      const r = await at(BASE, () => step(w)), keys = dugKeys(w);
      assert.equal(r.status, "acted", "lava-guard status " + r.status + "/" + r.reason + " " + (r.message || ""));
      assert.ok(!keys.includes("1,48,0") && !keys.includes("1,49,0"), "lava-backed E wall must be skipped " + JSON.stringify(keys));
      assert.ok(keys.includes("0,48,-1") && keys.includes("0,49,-1"), "safe N wall must be carved " + JSON.stringify(keys));
    });
    await check("1-base active combat-yield digs 0", async () => {
      const w = world(baseTile(1, 0), { course: course(farBans()) });
      w.bot._combatReflex = { _blocking: true };
      const r = await at(BASE, () => step(w));
      assert.equal(w.digs.length, 0, "active combat-yield must not dig " + JSON.stringify(dugKeys(w)));
      assert.equal(r.status, "blocked", "combat-yield status " + r.status + "/" + r.reason);
    });
    await check("1-base only iron_pickaxe digs 0", async () => {
      const ironOnly = [{ name: "iron_pickaxe", type: 1, slot: 0, count: 1, maxDurability: 250, durabilityUsed: 7 }];
      const w = world(baseTile(1, 0), { course: course(farBans()), items: ironOnly });
      const r = await at(BASE, () => step(w));
      assert.equal(w.digs.length, 0, "iron-only must not dig " + JSON.stringify(dugKeys(w)));
      assert.equal(w.items[0].durabilityUsed, 7, "iron pickaxe untouched");
      assert.equal(r.status, "blocked", "iron-only status " + r.status + "/" + r.reason);
    });
    await check("1a sides===3 dead zone must carve (travel.js:175,176,182)", async () => {
      const bans = ["1,0", "1,1", "0,1", "-1,1", "-1,0", "-1,-1", "1,-1"].map(k => ({ k, cause: "bridge", x: 0, z: 0 }));
      const c = course(bans), w = world(deadTile, { course: c });
      const r = await at(BASE, () => step(w));
      assert.equal(r.status, "acted", "1a status " + r.status + "/" + r.reason + " msg=" + (r.message || "") + " digs " + JSON.stringify(dugKeys(w)));
      assert.ok(Number(r.carved) >= 1, "1a carved " + r.carved + " digs " + JSON.stringify(dugKeys(w)));
    });
    await check("1b far hazard cleanup then same-tick carve (travel.js:192)", async () => {
      const bans = ["1,0", "1,1", "0,1", "-1,1", "-1,-1", "0,-1", "1,-1"].map(k => ({ k, cause: "bridge", x: 0, z: 0 }));
      bans.push({ k: "-1,0", cause: "hazard", x: -20, z: 0 });
      const c = course(bans), w = world(deadTile, { course: c });
      const r = await at(BASE, () => step(w));
      assert.equal(c.biomeExitBannedDirs.has("-1,0"), false, "1b clearFarHazardBans must unban -1,0; active=" + active(c));
      assert.equal(r.status, "acted", "1b status " + r.status + "/" + r.reason + " msg=" + (r.message || "") + " digs " + JSON.stringify(dugKeys(w)));
      assert.ok(Number(r.carved) >= 1, "1b carved " + r.carved + " digs " + JSON.stringify(dugKeys(w)));
    });
  }));

  it("[QA-2] local <10m hazard shield attacks 2a/2b and negative-coord attack 3", async () => collect(async check => {
    await check("2a fl=air cliff must not leak local hazard -1,0 (travel.js:175,186,192)", async () => {
      const c = course(localBans()), w = world(tile2a, { course: c });
      const r = await at(BASE, () => step(w));
      assert.equal(w.digs.length, 0, "2a local hazard -1,0 carved: " + JSON.stringify(dugKeys(w)));
      assert.equal(c.biomeExitBannedDirs.has("-1,0"), true, "2a -1,0 must stay banned");
      assert.ok(!(c.biomeExitDir && c.biomeExitDir.dx === -1 && c.biomeExitDir.dz === 0), "2a biomeExitDir must not lock to -1,0: " + JSON.stringify(c.biomeExitDir));
      assert.equal(r.status, "blocked", "2a status " + r.status + "/" + r.reason + " digs " + JSON.stringify(dugKeys(w)));
      assert.equal(r.reason, "biome-exit-all-banned", "2a reason " + r.reason);
    });
    await check("2b dirCliff +2 must not leak local hazard -1,0 (travel.js:186,192)", async () => {
      const c = course(localBans()), w = world(tile2b, { course: c });
      const r = await at(BASE, () => step(w));
      assert.equal(w.digs.length, 0, "2b local hazard -1,0 carved: " + JSON.stringify(dugKeys(w)));
      assert.ok(!(c.biomeExitDir && c.biomeExitDir.dx === -1 && c.biomeExitDir.dz === 0), "2b biomeExitDir must not lock to -1,0: " + JSON.stringify(c.biomeExitDir));
      assert.equal(r.status, "blocked", "2b status " + r.status + "/" + r.reason + " digs " + JSON.stringify(dugKeys(w)));
      assert.equal(r.reason, "biome-exit-all-banned", "2b reason " + r.reason);
    });
    await check("3 negative-coord floor inflation must not carve (travel.js:175, biome-exit.js:148)", async () => {
      const bans = [{ k: "-1,0", cause: "hazard", x: 0, z: 0 }, { k: "1,0", cause: "hazard", x: 0, z: 0 }, ...["0,1", "0,-1", "1,1", "1,-1", "-1,1", "-1,-1"].map(k => ({ k, cause: "hazard", x: -9, z: 0 }))];
      const c = course(bans), w = world(tile3, { course: c, at: [-10, 47, -1] });
      w.bot.entity.position = new Vec3(-9.1, 47, -0.1);
      const me = { x: -9.1, y: 47, z: -0.1 };
      assert.equal(biomeExit.clearFarHazardBans(c, me, BASE, 10), 0, "3 clearFarHazardBans must clear 0 at 9.10m");
      assert.equal(biomeExit.unbanSingleDir(c, { dx: -1, dz: 0 }, BASE, me, 10), false, "3 unbanSingleDir must refuse 9.10m hazard");
      assert.equal(c.biomeExitBannedDirs.has("-1,0"), true, "3 -1,0 ban must remain");
      const r = await at(BASE, () => step(w));
      assert.equal(w.digs.length, 0, "3 floor-inflated hazard carved: " + JSON.stringify(dugKeys(w)));
      assert.equal(r.status, "blocked", "3 status " + r.status + "/" + r.reason);
      assert.equal(r.reason, "biome-exit-all-banned", "3 reason " + r.reason);
    });
  }));

  it("[QA-3] ban-clear contracts and attacks 4, 5a, 5b", async () => collect(async check => {
    await check("3-base clearStaleBridgeBans / clearFarHazardBans contracts", async () => {
      const me = { x: 0, y: 48, z: 0 };
      const c = course([
        { k: "1,0", cause: "bridge", x: 20, z: 0 }, { k: "-1,0", cause: "bridge", x: 2, z: 0 },
        { k: "0,1", cause: "hazard", x: 20, z: 0 }, { k: "0,-1", cause: "hazard", x: 2, z: 0 }, { k: "1,1", cause: "hazard", x: 20, z: 0 },
      ]);
      assert.equal(biomeExit.clearStaleBridgeBans(c, me, BASE, 6), 1, "3-base stale clears only far bridge");
      assert.equal(c.biomeExitBannedDirs.has("1,0"), false, "3-base far bridge cleared");
      assert.equal(c.biomeExitBannedDirs.has("-1,0"), true, "3-base near bridge kept");
      assert.equal(c.biomeExitBannedDirs.has("0,1"), true, "3-base hazard never cleared by stale bridge");
      const c2 = course([
        { k: "1,0", cause: "hazard", x: 20, z: 0 }, { k: "-1,0", cause: "hazard", x: 2, z: 0 },
        { k: "0,1", cause: "bridge", x: 20, z: 0 },
      ]);
      c2.biomeExitBanMeta.set("0,-1", { cause: "hazard", at: BASE }); c2.biomeExitBannedDirs.set("0,-1", BASE + 180000);
      c2.biomeExitRecentUnbans = new Map();
      assert.equal(biomeExit.clearFarHazardBans(c2, me, BASE, 10), 1, "3-base far clears only far hazard");
      assert.equal(c2.biomeExitBannedDirs.has("1,0"), false, "3-base far hazard cleared");
      assert.equal(c2.biomeExitBannedDirs.has("-1,0"), true, "3-base <10m hazard kept");
      assert.equal(c2.biomeExitBannedDirs.has("0,1"), true, "3-base bridge never cleared by far hazard");
      assert.equal(c2.biomeExitBannedDirs.has("0,-1"), true, "3-base hazard without x/z kept");
      assert.equal(c2.biomeExitRecentUnbans.size, 0, "3-base clearFarHazardBans must not write recentUnbans");
    });
    await check("4 carveStalls 8/8 carve must unban and never lock banned dir (travel.js:175,192)", async () => {
      const bans = KEYS8.map(k => ({ k, cause: "carveStalls", x: 0, z: 0 }));
      const c = course(bans), w = world(embedTile, { course: c });
      const r = await at(BASE, () => step(w)), a = active(c), d = c.biomeExitDir;
      const locked = !!d && Number(c.biomeExitBannedDirs.get(`${d.dx},${d.dz}`)) > BASE;
      if (w.digs.length > 0 || Number(r.carved) > 0) {
        assert.ok(a < 8 && !locked, "4 carved without clean unban: status=" + r.status + "/" + r.reason + " activeBans=" + a + " biomeExitDir=" + JSON.stringify(d) + " lockedToBanned=" + locked + " digs=" + JSON.stringify(dugKeys(w)));
      } else {
        assert.equal(r.status, "blocked", "4 honest blocked expected: " + r.status + "/" + r.reason);
        assert.equal(r.reason, "biome-exit-all-banned", "4 blocked reason " + r.reason);
      }
    });
    await check("5a far-bridge label piglin preserves phase and resets state (travel.js:192)", async () => {
      const mod = await instrument(travelFile, "export { noBiomeDirStep };");
      const c = course(KEYS8.map(k => ({ k, cause: "bridge", x: 50, z: 50 })), { _bridgeCluster: { x: 0, z: 0, count: 2, at: BASE }, _dryEscapeFails: 3 });
      const w = world(embedTile, { course: c });
      const r = await at(BASE, () => mod.noBiomeDirStep(w.bot, w.ctx, c, { x: 0.5, y: 48, z: 0.5 }, BASE, "piglin"));
      assert.equal(r.status, "acted", "5a status " + r.status + "/" + r.reason + " " + (r.message || ""));
      assert.equal(r.phase, "piglin", "5a label piglin phase must stay piglin, not hardcoded barter: " + r.phase);
      assert.equal(c._bridgeCluster, null, "5a _bridgeCluster reset to null");
      assert.equal(c._dryEscapeFails, 0, "5a _dryEscapeFails reset to 0");
    });
    await check("5b unloaded b1/fl null boundary must not be dug (travel.js:175)", async () => {
      for (const mode of ["b1null", "flnull"]) {
        const tile = (x, y, z) => {
          if (x === 0 && z === 0 && y === 47) return "basalt";
          if (x === 1 && y === 48 && z === 0) return "basalt";
          if (mode === "b1null" && x === 1 && y === 49 && z === 0) return null;
          if (mode === "flnull" && x === 1 && y === 47 && z === 0) return null;
          if (x === 0 && (y === 47 || y === 48 || y === 49) && (z === 1 || z === -1)) return "lava";
          return null;
        };
        const c = course(KEYS8.map(k => ({ k, cause: k === "1,0" ? "bridge" : "hazard", x: 0, z: 0 })), {});
        const w = world(tile, { course: c });
        const r = await at(BASE, () => step(w));
        assert.equal(w.digs.length, 0, "5b " + mode + " unloaded boundary dug: " + JSON.stringify(dugKeys(w)));
        assert.equal(r.status, "blocked", "5b " + mode + " status " + r.status + "/" + r.reason);
        assert.equal(r.reason, "biome-exit-all-banned", "5b " + mode + " reason " + r.reason);
      }
    });
  }));

  it("[QA-4] three independent in-memory mutants (baseline PASS -> mutant FAIL)", async () => collect(async check => {
    const me = { x: 0, y: 48, z: 0 };
    const hazardProbe = api => {
      const c = course([{ k: "1,0", cause: "hazard", x: 20, z: 0 }]);
      assert.equal(api.clearFarHazardBans(c, me, BASE, 10), 1, "baseline clears far hazard");
      assert.equal(c.biomeExitBannedDirs.has("1,0"), false, "far hazard ban deleted");
    };
    const wallTile = (x, y, z) => {
      if (x === 0 && z === 0 && y === 47) return "basalt";
      if (x === 1 && (y === 48 || y === 49) && z === 0) return "basalt";
      if (x === 1 && z === 0 && y === 47) return "basalt";
      if (x === 2 && z === 0 && y === 48) return "lava";
      return "air";
    };
    const wallProbe = api => {
      const w = world(wallTile), wd = api.carveWallDir(w.bot, { x: 0.5, y: 48, z: 0.5 }, { slot: 0, ring: 0 }, BASE, null);
      assert.equal(wd, null, "lava-behind wall must be skipped: " + JSON.stringify(wd));
    };
    const embedProbe = async api => {
      const c = course(KEYS8.map(k => ({ k, cause: "bridge", x: 0, z: 0 })));
      const w = world(embedTile, { course: c });
      const r = await at(BASE, () => api.scoutStep(w.bot, w.ctx, { label: "biome-exit" }));
      assert.equal(r.status, "acted", "baseline embedded carve status " + r.status + "/" + r.reason);
      assert.ok(Number(r.carved) >= 1 && active(c) < 8, "baseline embedded carve+unban: carved=" + r.carved + " active=" + active(c));
    };
    await check("4a clearFarHazardBans -> return 0", async () => {
      hazardProbe(biomeExit);
      const mut = await instrument(bioFile, "", [["export function clearFarHazardBans(course, me, now = Date.now(), minDist = 10) {", "export function clearFarHazardBans(course, me, now = Date.now(), minDist = 10) { return 0;"]]);
      await assert.rejects(async () => hazardProbe(mut), { code: "ERR_ASSERTION" });
    });
    await check("4b carveWallDir hotNear lava check disabled", async () => {
      const hotLine = "if (hotNear(x0 + dx, y0, z0 + dz) || hotNear(x0 + dx, y0 + 1, z0 + dz)) continue;";
      wallProbe(await instrument(travelFile, "export { carveWallDir };"));
      const mut = await instrument(travelFile, "export { carveWallDir };", [[hotLine, "/* hotNear disabled */"]]);
      await assert.rejects(async () => wallProbe(mut), { code: "ERR_ASSERTION" });
    });
    await check("4c noBiomeDirStep old 8/8 early blocked guard", async () => {
      const guard = "async function noBiomeDirStep(bot, ctx, course, me, now, label) { const curMe0 = posOf(bot?.entity?.position) || me;";
      await embedProbe(travel);
      const mut = await instrument(travelFile, "", [[guard, guard + ' if (biomeActiveBans(course, now) >= 8) return blocked(`${label} biome-exit-all-banned`, { phase: label, reason: "biome-exit-all-banned" });']]);
      await assert.rejects(async () => embedProbe(mut), { code: "ERR_ASSERTION" });
    });
  }));

  it("[QA-5] pinned diff audit, prototype pin, DAG and hygiene", async () => {
    const num = gitDiff("55060ce", "773b674", ["--numstat"], ["agent/src/"]).trim().split("\n");
    assert.deepEqual(num.map(s => s.split("\t")[2]), ["agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/travel.js"]);
    assert.deepEqual(num.map(s => s.split("\t").slice(0, 2).join("/")), ["1/1", "6/6"]);
    assert.equal(lines(travelSrc), 496, "travel.js 496 lines");
    assert.equal(lines(bioSrc), 148, "biome-exit.js 148 lines");
    const bioAdded = gitDiff("55060ce", "773b674", [], ["agent/src/stages/nether/biome-exit.js"]).split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
    assert.doesNotMatch(bioAdded, /\bimport\b/, "biome-exit adds 0 imports");
    assert.doesNotMatch(bioSrc, /^(?:let|var)\s/m, "biome-exit 0 top-level let/var");
    assert.equal(lines(dcSrc), 180, "direct-carve.js 180 lines");
    assert.equal((dcSrc.match(/^import\s/gm) || []).length, 5, "direct-carve 5 imports");
    assert.doesNotMatch(dcSrc, /pathfinder|goals|scoutGoto/, "direct-carve 0 pathfinder");
    const sizes = { "cavern-escape": 196, barter: 377, "barter-retreat": 100, expedition: 214, "gold-route": 199, "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348 };
    for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name + ".js", nether))), n, name + " line count");
    assert.equal(lines(read(new URL("planner/goal-planner.js", src))), 2561, "goal-planner 2561");
    assert.equal(lines(read(new URL("planner/magma-standoff.js", src))), 106, "magma-standoff 106");
    assert.equal(lines(read(new URL("combat-reflex.js", src))), 1386, "combat-reflex 1386");
    const untouched = ["agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/barter.js", "agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/gold-scan.js", "agent/src/stages/nether/nether-survival.js", "agent/src/stages/nether/equipment.js", ":(glob)agent/src/**/tunnel-*", ":(glob)agent/src/**/combat*", ":(glob)agent/src/**/combat/**", ":(glob)agent/src/**/goal-planner.js", ":(glob)agent/src/**/magma-standoff.js", "agent/test/"];
    assert.equal(gitDiff("55060ce", "773b674", [], untouched), "", "untouched pinned paths");
    const cores = ["progression", "selftest", "insurance"].map(n => ":(glob)agent/src/**/" + n + ".js");
    assert.equal(gitDiff("875ed33", "773b674", [], cores), "", "frozen cores from 875ed33");
    assert.equal(gitDiff("55060ce", "773b674", [], cores), "", "frozen cores from 55060ce");
    const added = gitDiff("55060ce", "773b674", [], ["agent/src/"]).split("\n").filter(s => /^\+[^+]/.test(s)).map(s => s.slice(1)).join("\n");
    assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:40|39|72|73|74|75|31|55|51|52|44|30|68|57|76)\b|4,54,-67/, "no seed coords added");
    const names = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(names.length, 165, "CombatReflex prototype 165");
    assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
    dag();
    hygiene();
  });
});

function dag() {
  const importsOf = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
  const files = new Set(readdirSync(nether).filter(f => f.endsWith(".js")).map(f => new URL(f, nether).href)), visited = new Set(), stack = [], cycles = [];
  const visit = file => { if (stack.includes(file)) return cycles.push([...stack, file]); if (visited.has(file)) return; stack.push(file); for (const spec of importsOf(read(new URL(file)))) { if (!spec.startsWith(".")) continue; const next = new URL(spec, file).href; if (files.has(next)) visit(next); } stack.pop(); visited.add(file); };
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href), "DAG visited travel.js");
  assert.deepEqual(cycles, [], "nether DAG cycles");
  assert.deepEqual(importsOf(bioSrc), ["vec3", "../../planner/snapshot.js"], "biome-exit imports unchanged");
}
function gitDiff(from, to, args = [], paths = []) {
  assert.ok((from === "55060ce" || from === "875ed33") && to === "773b674", "pinned pair");
  assert.ok(args.every(s => s === "--numstat"), "only numstat allowed");
  return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
const urlOf = (file, code) => "data:text/javascript;base64," + Buffer.from(code.replace(/from "([^"]+)"/g, (_, spec) => 'from "' + (spec.startsWith(".") ? new URL(spec, file).href : import.meta.resolve(spec)) + '"') + "\n//# sourceURL=" + file.pathname.split("/").pop()).toString("base64");
async function instrument(file, extraExports = "", edits = []) {
  let code = read(file);
  for (const [from, to] of edits) { assert.equal(code.split(from).length, 2, "unique mutant site " + from.slice(0, 60)); code = code.replace(from, () => to); }
  if (extraExports) code += "\n" + extraExports;
  return import(urlOf(file, code));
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
