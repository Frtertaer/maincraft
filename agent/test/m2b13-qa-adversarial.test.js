import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isLavaSource } from "../src/actions.js";
import {
  chooseLavaMoldSite,
  createMoldState,
  executeLavaMoldStep,
  findAccessibleLavaPools,
  moldGeometry,
  moldCellAt,
  MOLD_INTERIOR_UV,
  MOLD_POOL_BAN_MS,
  MOLD_RING_UV,
} from "../src/stages/overworld/lava-mold.js";
import { createOverworldPortalStage } from "../src/stages/overworld/portal.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const pWorld = req("prismarine-world");
const pChunk = req("prismarine-chunk");
const pReg = req("prismarine-registry");
const registry = pReg("1.21.1");
const Chunk = pChunk(registry);
const World = pWorld(registry);
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = fs.readFileSync(new URL("../src/stages/overworld/lava-mold.js", import.meta.url), "utf8");
const I = new Function(
  "Vec3",
  "liveExecuteAction",
  "isLavaSource",
  SRC.replace(/^import .*$/gm, "").replace(/\bexport\s+/g, "") +
    `\nreturn { moldShoreStances, moldShorePlan, moldDryShoreStands, moldSourceHasStand, moldAimFluidSource, moldLavaVisibleFrom, moldLavaRayBlocked, moldFluidRayReaches, moldLavaEdgeUnsafe, moldLocalFootingSafe, moldGoto, moldLavaEvacuate, moldInLavaContact, moldEvacCellSafe, moldLakeAnchorKey, moldProtectedAuxCell, moldCoolAndScoop, moldCenter, POUR_SET, INTERIOR_SET, WATER_CHANNEL };`
)(Vec3, async () => ({ ok: false }), isLavaSource);
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const telemetry = { placements: [], equips: [], digs: [] };
const ST = (n) => registry.blocksByName[n].defaultState;
const keyOf = (s) => `${Math.round(s.x / 8)},${Math.round(s.z / 8)}`;

function makeWorld({ cx = 0, cz = 0, groundY = 63, sky = false } = {}) {
  const aw = new World(null, null);
  const world = aw.sync;
  const chunk = new Chunk({ minY: -64, worldHeight: 384 });
  const stone = ST("stone");
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId({ x, y: groundY, z }, stone);
  if (sky) {
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 60; y <= 120; y += 1) chunk.setSkyLight({ x, y, z }, 15);
  }
  aw.setLoadedColumn(cx, cz, chunk);
  return world;
}
function setB(world, x, y, z, name) {
  world.setBlockStateId(new Vec3(x, y, z), name == null ? 0 : ST(name));
}
function setState(world, x, y, z, id) {
  world.setBlockStateId(new Vec3(x, y, z), id);
}
function makeBot(world, pos, kit = {}) {
  const counts = new Map(Object.entries({ bucket: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64, stone_pickaxe: 1, ...kit }));
  const controls = { forward: false, jump: false };
  const goals = [];
  const lava = [];
  const bot = {
    entity: { position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true, isInLava: false },
    world, registry, health: 20, food: 20, oxygenLevel: 20, held: null,
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    entities: {}, players: {}, time: { timeOfDay: 6000, age: 1 },
    controls,
    pathfinder: { goal: null, calls: goals, setGoal(g) { this.calls.push(g); this.goal = g; }, goto: async () => {} },
    blockAt: (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    findBlocks(opts = {}) {
      const me = bot.entity.position.floored();
      const max = Number(opts.maxDistance ?? 48);
      const out = [];
      for (const c of lava) {
        const p = new Vec3(c.x, c.y, c.z);
        if (p.distanceTo(me) > max) continue;
        const b = bot.blockAt(p);
        if (!b || !opts.matching || !opts.matching(b)) continue;
        out.push(p);
      }
      out.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
      return out.slice(0, opts.count || 64);
    },
    findBlock(opts = {}) { return this.findBlocks({ ...opts, count: 1 })[0] || null; },
    setControlState(name, val) { controls[name] = !!val; },
    clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; },
    lookAt: async (pt) => { bot._lookAt = pt; },
    equip: async (it) => { bot.held = it?.name || it; telemetry.equips.push(bot.held); return true; },
    dig: async () => { telemetry.digs.push(1); return true; },
    placeBlock: async () => { telemetry.placements.push(1); return true; },
    activateItem: async () => {
      if (bot.held !== "bucket") return;
      const p = bot.entity.position;
      let best = null;
      let bestD = Infinity;
      for (let dx = -4; dx <= 4; dx += 1) {
        for (let dz = -4; dz <= 4; dz += 1) {
          for (let dy = -2; dy <= 2; dy += 1) {
            const x = Math.floor(p.x) + dx, y = Math.floor(p.y) + dy, z = Math.floor(p.z) + dz;
            const b = bot.blockAt(new Vec3(x, y, z));
            if (!b || b.name !== "water") continue;
            const lvl = Number(b.getProperties?.().level ?? b.stateProperties?.level ?? 0);
            if (lvl !== 0) continue;
            const d = Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y, z + 0.5 - p.z);
            if (d <= 4.5 && d < bestD) { bestD = d; best = { x, y, z }; }
          }
        }
      }
      if (!best) return;
      setState(world, best.x, best.y, best.z, 0);
      counts.set("bucket", (counts.get("bucket") || 0) - 1);
      counts.set("water_bucket", (counts.get("water_bucket") || 0) + 1);
      bot.held = "water_bucket";
    },
  };
  bot.inventory = {
    items() {
      return [...counts.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({
        name, count, type: registry.itemsByName[name]?.id ?? 0, metadata: 0, nbt: null, slot: 40, durabilityUsed: 0,
      }));
    },
    count(name) { return counts.get(name) || 0; },
    remove(name, n) { const have = counts.get(name) || 0; const take = Math.min(have, n); counts.set(name, have - take); return take; },
  };
  Object.defineProperty(bot, "heldItem", {
    get() {
      return bot.held && (counts.get(bot.held) || 0) > 0 ? { name: bot.held, count: counts.get(bot.held), type: 0, slot: 40, metadata: 0 } : null;
    },
  });
  bot.__lava = lava;
  bot.__counts = counts;
  bot.__goals = goals;
  return bot;
}

describe("m2b13-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] safe setback/elevated shore selection and hostile dy=+3 3D reach rejection", async () => {
  const w = makeWorld({ groundY: 63 });
  const sources = [];
  for (let x = 8; x < 12; x += 1) for (let z = 12; z < 14; z += 1) {
    setB(w, x, 64, z, "lava");
    sources.push({ x, y: 64, z });
  }
  setB(w, 6, 64, 12, "stone");
  setB(w, 6, 65, 14, "stone");
  const bot = makeBot(w, [8.5, 64, 10.5]);
  const pool = { key: "10,13", pos: { x: 10, y: 64, z: 12 }, sources, count: sources.length };
  const stances = I.moldShoreStances(bot, pool);
  assert.ok(stances.length > 0);
  assert.equal(I.moldLavaEdgeUnsafe(bot, 7, 64, 12), true, "near lip dx=1 is unsafe");
  assert.equal(stances.some((s) => s.x === 7 && s.y === 64 && s.z === 12), false, "unsafe near lip excluded");
  assert.ok(stances.some((s) => s.x === 6 && s.y === 65 && s.z === 12), "elevated dy=+1 stance selected");
  assert.ok(stances.some((s) => s.x === 6 && s.y === 66 && s.z === 14), "elevated dy=+2 stance selected");
  const plan = await I.moldShorePlan(bot, pool, {});
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.reachable, plan.wanted);
  const eye = new Vec3(plan.stance.x + 0.5, plan.stance.y + 1.62, plan.stance.z + 0.5);
  for (const s of sources) {
    const vis = await I.moldLavaVisibleFrom(bot, eye, s, 4.2);
    assert.equal(vis.ok, true, `source ${s.x},${s.z} reachable from safe stance`);
    assert.ok(vis.distance <= 4.5 + 1e-6, "aim distance stays inside legal 4.5m bucket reach");
  }
  const diag = {};
  const site = await chooseLavaMoldSite(bot, { state: {}, log: () => {} }, pool, { diagnostics: diag });
  assert.ok(site, "chooseLavaMoldSite finds a setback/elevated site");
  assert.ok(diag.tested > 0, "tested must not be 0");
  assert.equal(site.reachable, plan.wanted);

  const wp = makeWorld({ groundY: 40 });
  setB(wp, 0, 60, 0, "lava");
  setB(wp, 4, 62, 0, "stone");
  setB(wp, 4, 62, 1, "stone");
  const bp = makeBot(wp, [0.5, 61, 0.5]);
  const src = { x: 0, y: 60, z: 0, key: "0,60,0" };
  const ppool = { key: "0,60", pos: { x: 0, y: 60, z: 0 }, sources: [src], count: 1 };
  const pst = I.moldShoreStances(bp, ppool);
  assert.ok(pst.some((s) => s.x === 4 && s.y === 63 && s.z === 0), "phantom dy=+3 hypot=4.0 stance enumerated");
  assert.ok(pst.some((s) => s.x === 4 && s.y === 63 && s.z === 1), "phantom dy=+3 hypot=4.12 stance enumerated");
  const pplan = await I.moldShorePlan(bp, ppool, {});
  assert.equal(pplan.ok, false);
  assert.equal(pplan.reachable, 0, "phantom dy=+3 3D distances (5.7m+) cannot count as visible");
  const dry = I.moldDryShoreStands(bp, [src]);
  assert.equal(I.moldSourceHasStand(null, src, dry), false, "phantom stand is not a legal 4.0m pair");
  const psite = await chooseLavaMoldSite(bp, { state: {} }, ppool, { diagnostics: {}, maxSiteTests: 200 });
  assert.equal(psite, null, "phantom stand yields no legal site");
});

test("[QA-2] top-face raycast brow/roof and fluid order", async () => {
  let w = makeWorld({ groundY: 40 });
  setB(w, 0, 59, 0, "stone");
  setB(w, 0, 60, 0, "lava");
  setB(w, 1, 60, 0, "stone");
  setB(w, 3, 60, 0, "stone");
  let bot = makeBot(w, [3.5, 61, 0.5]);
  let eye = new Vec3(3.5, 62.62, 0.5);
  const src = { x: 0, y: 60, z: 0 };
  assert.equal(I.moldLavaRayBlocked(bot, eye, src, 60.5), true, "brow blocks y+0.5 ray");
  assert.equal(I.moldLavaRayBlocked(bot, eye, src, 60.9), false, "top-face y+0.9 ray clears brow");
  const aimA = await I.moldAimFluidSource(bot, src, { reach: 4.5, aim: false });
  assert.equal(aimA.ok, true, JSON.stringify(aimA));
  assert.equal(aimA.aimY, 60.9, "top-face y+0.9 chosen over blocked y+0.5");
  const visA = await I.moldLavaVisibleFrom(bot, eye, src, 4.2);
  assert.equal(visA.ok, true);
  assert.equal(visA.aimY, 60.9);

  w = makeWorld({ groundY: 40 });
  setB(w, 0, 59, 0, "stone");
  setB(w, 0, 60, 0, "lava");
  setB(w, 1, 61, 0, "stone");
  setB(w, 3, 60, 0, "stone");
  bot = makeBot(w, [3.5, 61, 0.5]);
  eye = new Vec3(3.5, 62.62, 0.5);
  assert.equal(I.moldLavaRayBlocked(bot, eye, src, 60.5), true);
  assert.equal(I.moldLavaRayBlocked(bot, eye, src, 60.9), true);
  const aimB = await I.moldAimFluidSource(bot, src, { reach: 4.5, aim: false });
  assert.equal(aimB.ok, false, "solid roof blocks both rays");
  assert.match(String(aimB.why), /blocked/);
  assert.equal((await I.moldLavaVisibleFrom(bot, eye, src, 4.2)).ok, false);

  const fluidCase = async (midState) => {
    const wf = makeWorld({ groundY: 40 });
    setB(wf, 0, 61, 0, "stone");
    setB(wf, 0, 62, 0, "lava");
    setB(wf, 4, 60, 0, "stone");
    if (midState != null) setState(wf, 2, 62, 0, midState);
    const bf = makeBot(wf, [4.5, 61, 0.5]);
    return await I.moldAimFluidSource(bf, { x: 0, y: 62, z: 0 }, { reach: 4.5, aim: false });
  };
  const waterMid = await fluidCase(ST("water"));
  assert.equal(waterMid.ok, false, "closer water source intercepts the scoop ray");
  assert.match(String(waterMid.why), /another fluid source blocks/);
  const lavaMid = await fluidCase(ST("lava"));
  assert.equal(lavaMid.ok, false, "closer other lava source intercepts the scoop ray");
  assert.match(String(lavaMid.why), /another fluid source blocks/);
  const flowMid = await fluidCase(ST("lava") + 1);
  assert.equal(flowMid.ok, false, "closer flowing lava must not be shot through to a farther source");
});

test("[QA-3] drifting pool.key, stable lake anchor, 3x no-site ban, reset and portal.js joint", async () => {
  const OX = 105;
  const OZ = 182;
  const near = [[1, 4], [1, 5], [2, 3], [2, 4], [2, 5], [3, 3], [3, 4], [3, 5], [3, 6]].map(([x, z]) => ({ x: OX + x, y: 63, z: OZ + z }));
  const far = [[0, 3], [0, 5], [0, 6]].map(([x, z]) => ({ x: OX + x, y: 63, z: OZ + z }));
  const all = [...near, ...far];
  const w = makeWorld({ cx: 6, cz: 11, groundY: 10, sky: true });
  for (let z = OZ + 4; z <= OZ + 6; z += 1) setB(w, OX + 4, 63, z, "stone");
  for (const s of all) setB(w, s.x, s.y, s.z, "lava");
  const bot = makeBot(w, [OX + 4 + 0.5, 64, OZ + 5 + 0.5]);
  bot.__lava.push(...all);
  const state = {};
  const logs = [];
  const ctx = {
    state, log: (l) => logs.push(String(l)), executeAction: async () => ({ ok: false, message: "no" }),
    gotoBudget: { count: 0, max: 2 }, mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName },
  };
  const opts = (pool) => ({ pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
  const sets = [
    { key: "13,23", sources: all.slice() },
    { key: "13,24", sources: all.filter((_, i) => i !== 0) },
    { key: "14,23", sources: all.filter((_, i) => i !== 0 && i !== 1) },
  ];
  const anchors = sets.map((st) => I.moldLakeAnchorKey(st.sources));
  assert.equal(anchors[0], anchors[1], "anchor stays stable after first scoop");
  assert.equal(anchors[1], anchors[2], "anchor stays stable after second scoop");
  assert.equal(anchors[0], "13,23");
  assert.notEqual(sets[2].key, anchors[0], "third pool key drifts away from anchor");
  let third;
  for (let i = 0; i < 3; i += 1) {
    if (i === 1) setB(w, near[0].x, near[0].y, near[0].z, null);
    if (i === 2) setB(w, near[1].x, near[1].y, near[1].z, null);
    ctx.gotoBudget = { count: 0, max: 2 };
    const pool = { key: sets[i].key, pos: sets[i].sources[0], sources: sets[i].sources, count: sets[i].sources.length };
    const before = Date.now();
    const res = await executeLavaMoldStep(bot, ctx, opts(pool));
    assert.equal(res.ok, true, res.message);
    assert.equal(res.declined, true, res.message);
    assert.equal(ctx.gotoBudget.count, 0);
    if (i < 2) {
      assert.equal(res.banned, undefined, `search ${i + 1} plain decline`);
      assert.equal(state._moldNoSiteFails[anchors[0]], i + 1);
    } else {
      third = { res, before, pool };
    }
  }
  assert.equal(third.res.banned, true);
  assert.equal(third.res.banMs, MOLD_POOL_BAN_MS);
  assert.match(third.res.message, /banned after 3 searches/);
  assert.equal(state._moldNoSiteFails[anchors[0]], 3);
  const banKey = state._portalPoolBans?.[sets[2].key] || 0;
  const banAnchor = state._portalPoolBans?.[anchors[0]] || 0;
  assert.ok(banKey > third.before + 240000 && banKey <= third.before + 320000, "pool key banned with ~300s TTL");
  assert.ok(banAnchor > third.before + 240000 && banAnchor <= third.before + 320000, "anchor banned with ~300s TTL");
  assert.equal(state._lavaMold, undefined);
  assert.equal(state._lavaMoldIdle, undefined);
  assert.equal(state._lavaMoldNoSite, undefined);

  const finalSources = sets[2].sources;
  bot.__lava.length = 0;
  bot.__lava.push(...finalSources);
  const platform = { x: OX + 4 + 0.5, y: 64, z: OZ + 6 + 0.5 };
  bot.entity.position = new Vec3(platform.x, platform.y, platform.z);
  for (const [k, v] of Object.entries({ bucket: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64, stone_pickaxe: 1, iron_pickaxe: 1, oak_log: 3, stick: 4, crafting_table: 1, cooked_beef: 4 })) bot.__counts.set(k, v);
  const target = finalSources.find((s) => keyOf(s) === "14,24");
  assert.ok(target, "source with drifted key 14,24 exists");
  const fresh = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  assert.ok(fresh.some((p) => p.key === "14,24"), `fresh pool key 14,24 visible: ${fresh.map((p) => p.key)}`);
  assert.equal(Number(state._portalPoolBans?.["14,24"]) > Date.now(), false, "drifted key 14,24 is not in bans");
  const stage = createOverworldPortalStage();
  const stepCtx = {
    state, log: (l) => logs.push(String(l)), executeAction: async () => ({ ok: false, message: "no" }),
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName }, gotoBudget: { count: 0, max: 2 },
  };
  const stepRes = await stage.step(bot, stepCtx);
  const choice = state._portalPoolChoice;
  const sameLake = !!choice && finalSources.some((s) => s.x === choice.x && s.z === choice.z);
  assert.equal(sameLake, false, `portal re-selected the banned lake under drifted key ${choice ? keyOf(choice) : "none"} (${stepRes?.reason}: ${stepRes?.message})`);

  {
    const ws = makeWorld({ groundY: 63 });
    const srcs = [];
    for (let x = 8; x < 12; x += 1) for (let z = 12; z < 14; z += 1) {
      setB(ws, x, 64, z, "lava");
      srcs.push({ x, y: 64, z });
    }
    const bs = makeBot(ws, [8.5, 64, 10.5]);
    const akey = I.moldLakeAnchorKey(srcs);
    const st = { _moldNoSiteFails: { [akey]: 2, keep: 2 } };
    const site = await chooseLavaMoldSite(bs, { state: st, log: () => {} }, { key: "10,13", pos: { x: 10, y: 64, z: 12 }, sources: srcs, count: srcs.length }, { diagnostics: {}, maxSiteTests: 800 });
    assert.ok(site, "site chosen for reset check");
    assert.equal(akey in st._moldNoSiteFails, false, "successful site selection resets failBook");
    assert.equal(st._moldNoSiteFails.keep, 2);
  }
  {
    const wp = makeWorld({ groundY: 63 });
    setB(wp, 9, 64, 9, "obsidian");
    setB(wp, 9, 65, 9, "water");
    const srcs = [{ x: 107, y: 63, z: 187 }, { x: 107, y: 63, z: 185 }];
    const akey = I.moldLakeAnchorKey(srcs);
    const mold = createMoldState({ ox: 8, oy: 64, oz: 9, axis: "x", front: 1 }, { key: "9,9", sources: srcs });
    mold.sub = 2;
    const bp = makeBot(wp, [7.5, 64, 11.5], { bucket: 1, water_bucket: 0 });
    const st = { _moldNoSiteFails: { [akey]: 2, keep: 2 } };
    const cctx = { state: st, log: () => {}, moldSleep: async () => {}, gotoBudget: { count: 0, max: 2 } };
    const pour = mold.steps.find((s) => s.t === "cast" && s.u === 1 && s.v === 0);
    const res = await I.moldCoolAndScoop(bp, cctx, mold, pour, { sleep: async () => {}, capConvertMs: 0 }, { moved: false });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.done, true);
    assert.equal(akey in st._moldNoSiteFails, false, "obsidian conversion resets failBook");
    assert.equal(st._moldNoSiteFails.keep, 2);
    assert.equal(mold.sub, 0);
  }
});

test("[QA-4] m2b10 non-weakening: edge safety, goto timeout, evacuation and aux invariants", async () => {
  const w = makeWorld({ groundY: 63 });
  const sources = [];
  for (let x = 8; x < 12; x += 1) for (let z = 12; z < 14; z += 1) {
    setB(w, x, 64, z, "lava");
    sources.push({ x, y: 64, z });
  }
  setState(w, 5, 65, 14, ST("lava") + 1);
  setB(w, 14, 63, 12, null);
  setB(w, 14, 62, 12, null);
  setB(w, 14, 61, 12, "lava");
  const bot = makeBot(w, [8.5, 64, 10.5]);
  const pool = { key: "10,13", pos: { x: 10, y: 64, z: 12 }, sources, count: sources.length };
  assert.equal(I.moldLavaEdgeUnsafe(bot, 7, 64, 12), true, "open lava dy=0 rejected");
  assert.equal(I.moldLavaEdgeUnsafe(bot, 6, 64, 14), true, "flowing_lava dy=+1 rejected");
  assert.equal(I.moldLavaEdgeUnsafe(bot, 13, 64, 12), true, "cliff over lava rejected");
  const stances = I.moldShoreStances(bot, pool);
  const dry = I.moldDryShoreStands(bot, sources);
  assert.ok(stances.length > 0 && dry.length > 0);
  for (const s of stances) assert.equal(I.moldLavaEdgeUnsafe(bot, s.x, s.y, s.z), false, `shore stance unsafe ${s.x},${s.y},${s.z}`);
  for (const s of dry) assert.equal(I.moldLavaEdgeUnsafe(bot, s.x, s.y, s.z), false, `dry stance unsafe ${s.x},${s.y},${s.z}`);
  assert.equal(stances.some((s) => s.x === 7 && s.y === 64 && s.z === 12), false);
  assert.equal(stances.some((s) => s.x === 6 && s.y === 64 && s.z === 14), false);
  assert.equal(stances.some((s) => s.x === 13 && s.y === 64 && s.z === 12), false);

  setB(w, 1, 64, 0, "lava");
  for (const [name, action] of [
    ["timeout", async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" })],
    ["superseded", async () => { throw new Error("goal superseded"); }],
  ]) {
    const gbot = makeBot(w, [0.5, 64, 0.5]);
    gbot.controls.forward = true;
    gbot.controls.jump = true;
    gbot.pathfinder.goal = { active: true };
    const gctx = { state: {}, gotoBudget: { count: 0, max: 2 }, executeAction: action };
    const res = await I.moldGoto(gbot, gctx, { x: 3.5, y: 64, z: 0.5, kind: "shore", shoreKey: "3,64,0", srcKey: "1,64,0", range: 0.5, tol: 0.6 }, { moved: false });
    assert.equal(res.ok, false, name);
    assert.equal(res.reason, "lava-edge", name);
    assert.deepEqual(gbot.__goals, [null], `${name}: setGoal(null)`);
    assert.equal(gbot.controls.forward, false, `${name}: forward cleared`);
    assert.equal(gbot.controls.jump, false, `${name}: jump cleared`);
    assert.equal(gctx.gotoBudget.count, 1, `${name}: one goto`);
  }

  setB(w, 0, 64, 0, "lava");
  const evacCtx = (b) => ({
    state: {}, gotoBudget: { count: 0, max: 2 },
    moldSleep: async () => { if (b.controls.forward && b._lookAt) b.entity.position.set(b._lookAt.x, b.entity.position.y, b._lookAt.z); },
  });
  const e1 = makeBot(w, [0.5, 64, 0.5]);
  const c1 = evacCtx(e1);
  const r1 = await executeLavaMoldStep(e1, c1, { sleep: async () => {} });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.match(String(r1.message), /evacuated/i, "lava contact evacuates");
  assert.equal(I.moldInLavaContact(e1), false, "escaped lava contact");
  assert.equal(I.moldLavaEdgeUnsafe(e1, e1.entity.position.x, e1.entity.position.y, e1.entity.position.z), false, "evac stance edge-safe");
  assert.ok(c1.gotoBudget.count <= 2);
  const e2 = makeBot(w, [3.5, 64, 3.5]);
  e2.health = 14;
  const c2 = evacCtx(e2);
  const r2 = await executeLavaMoldStep(e2, c2, { sleep: async () => {} });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.match(String(r2.message), /evacuated/i, "hp<=14 evacuates");
  assert.equal(e2.health, 14);
  assert.ok(c2.gotoBudget.count <= 2);
  const e3 = makeBot(w, [5.5, 64, 5.5]);
  e3.health = 16;
  const c3 = evacCtx(e3);
  c3.state._lavaMoldHpStart = 20;
  const r3 = await executeLavaMoldStep(e3, c3, { sleep: async () => {} });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.match(String(r3.message), /evacuated/i, "drop>=4 evacuates");
  assert.ok(c3.gotoBudget.count <= 2);
  assert.equal(telemetry.equips.filter((n) => n === "iron_pickaxe").length, 0, "iron_pickaxe wear === 0");
  assert.equal(telemetry.digs.length, 0, "iron_pickaxe never digs");

  const geom = moldGeometry({ ox: 0, oy: 0, oz: 0, axis: "x", front: 1 });
  for (const [u, v] of [...MOLD_RING_UV, ...MOLD_INTERIOR_UV]) {
    assert.equal(I.moldProtectedAuxCell(geom, moldCellAt(geom, u, v, 0)), true, `protected w=0 ${u},${v}`);
    assert.equal(I.moldProtectedAuxCell(geom, moldCellAt(geom, u, v, 1)), false, `unprotected w=1 ${u},${v}`);
    assert.ok(I.WATER_CHANNEL.has(`${u},${v}`));
    const inRing = MOLD_RING_UV.some(([ru, rv]) => ru === u && rv === v);
    const inInt = MOLD_INTERIOR_UV.some(([iu, iv]) => iu === u && iv === v);
    assert.equal(I.POUR_SET.has(`${u},${v}`), inRing);
    assert.equal(I.INTERIOR_SET.has(`${u},${v}`), inInt);
  }
  assert.equal(telemetry.placements.length, 0, "0 aux blocks placed in POUR_SET/INTERIOR_SET/WATER_CHANNEL");
});

test("[QA-5] immutable git audit a12bf8e..05d0819 and hygiene", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const only = git("diff", "--name-only", "a12bf8e", "05d0819", "--", "agent/src/").trim().split("\n").filter(Boolean);
  assert.deepEqual(only, ["agent/src/stages/overworld/lava-mold.js"], "a12bf8e..05d0819 touches only lava-mold.js");
  const num = git("diff", "--numstat", "a12bf8e", "05d0819", "--", "agent/src/stages/overworld/lava-mold.js").trim().split("\t").map(Number);
  assert.ok(num[0] > 0 && num[0] - num[1] <= 55, `lava-mold net <= +55: ${num[0] - num[1]}`);
  const allNum = git("diff", "--numstat", "a12bf8e", "05d0819", "--", "agent/src/").trim().split("\n").filter(Boolean);
  assert.equal(allNum.length, 1, "other agent/src files = 0");
  assert.equal(git("diff", "--numstat", "a12bf8e", "05d0819", "--", "agent/src/stages/overworld/portal.js").trim(), "", "portal.js = 0");
  assert.equal(git("diff", "--name-only", "a12bf8e", "05d0819", "--", "agent/test/").trim(), "", "agent/test/ = 0 in commit range");
  assert.equal(git("diff", "--name-only", "a12bf8e", "05d0819", "--", "agent/test/m2m-mold.test.js").trim(), "");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "05d0819", "--", ...frozen).trim(), "", "frozen 875ed33..05d0819 = 0");
  assert.equal(git("diff", "a12bf8e", "05d0819", "--", ...frozen).trim(), "", "frozen a12bf8e..05d0819 = 0");
  const commitSrc = git("show", "--name-only", "--format=", "05d0819").trim().split("\n").filter((f) => f.startsWith("agent/src/"));
  assert.deepEqual(commitSrc, ["agent/src/stages/overworld/lava-mold.js"]);
  const added = git("diff", "a12bf8e", "05d0819", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added x/y/z coordinate assignments");
  assert.equal(git("diff", "--check", "a12bf8e", "05d0819").trim(), "");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
