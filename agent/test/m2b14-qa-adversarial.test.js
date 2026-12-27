import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isLavaSource } from "../src/actions.js";
import { chooseLavaMoldSite, createMoldState, executeLavaMoldStep, moldLakeAnchorKey, MOLD_POOL_BAN_MS } from "../src/stages/overworld/lava-mold.js";
const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const ST = (n) => registry.blocksByName[n].defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = fs.readFileSync(new URL("../src/stages/overworld/lava-mold.js", import.meta.url), "utf8");
const I = new Function("Vec3", "liveExecuteAction", "isLavaSource", SRC.replace(/^import .*$/gm, "").replace(/\bexport\s+/g, "") +
  `\nreturn { moldRecoverDryFooting, moldLocalFootingSafe, moldLavaEdgeUnsafe, moldProtectedAuxCell, moldGeometry, moldCellAt, moldShoreStances, moldShorePlan, moldLavaVisibleFrom, moldActiveProgress, moldGoto, moldInLavaContact, moldFrameUV, POUR_SET, INTERIOR_SET, WATER_CHANNEL };`
)(Vec3, async () => ({ ok: false }), isLavaSource);
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const EYE = (x, y, z) => new Vec3(x + 0.5, y + 1.62, z + 0.5);
function makeWorld({ min = 0, max = 31, groundY = null } = {}) {
  const aw = new World(null, null);
  const world = aw.sync;
  const lo = Math.floor(min / 16), hi = Math.floor(max / 16);
  for (let cx = lo; cx <= hi; cx += 1) for (let cz = lo; cz <= hi; cz += 1) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    if (groundY != null) for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId({ x, y: groundY, z }, ST("stone"));
    aw.setLoadedColumn(cx, cz, chunk);
  }
  return world;
}
function setB(world, x, y, z, name, id) {
  world.setBlockStateId(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), id != null ? id : name == null ? 0 : ST(name));
}
function makeBot(world, pos, { kit = {}, health = 20, place = "ok", toolLock = false } = {}) {
  const counts = new Map(Object.entries({ bucket: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64, iron_pickaxe: 1, ...kit }));
  const ev = { placements: [], placeAttempts: [], gotos: [], equips: [], digs: [], sleeps: [], sleepLocks: [], visited: [], lockCycles: 0, looks: 0 };
  const ironPick = { name: "iron_pickaxe", count: 1, durabilityUsed: 0, slot: 41 };
  let lockVal = !!toolLock;
  const bot = {
    entity: { position: new Vec3(...pos), height: 1.8, width: 0.6, eyeHeight: 1.62, isInLava: false },
    world, registry, health, food: 20, held: null, controls: { forward: false, jump: false },
    pathfinder: { goal: null, calls: [], setGoal(g) { this.calls.push(g); this.goal = g; } },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    blockAt: (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    setControlState(k, v) { bot.controls[k] = !!v; },
    lookAt: async (pt) => { bot._lookAt = pt; ev.looks += 1; },
    inventory: { items() { return [...counts.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, slot: name === "iron_pickaxe" ? 41 : 40, metadata: 0 })); } },
    equip: async (it) => { const nm = it?.name || it; ev.equips.push(nm); if (nm === "iron_pickaxe") ironPick.durabilityUsed += 1; bot.held = nm; },
    dig: async (b) => { ev.digs.push(b); if (bot.held === "iron_pickaxe") ironPick.durabilityUsed += 1; return true; },
    placeBlock: async (ref, faceVec) => {
      ev.placeAttempts.push({ lock: bot._toolLock, held: bot.held });
      if (place === "throw") throw new Error("server refused place");
      const target = ref.position.plus(faceVec);
      ev.placements.push({ x: target.x, y: target.y, z: target.z, lock: bot._toolLock, held: bot.held });
      setB(world, target.x, target.y, target.z, bot.held || "cobblestone");
      counts.set(bot.held, (counts.get(bot.held) || 0) - 1); if ((counts.get(bot.held) || 0) <= 0) bot.held = null;
    },
  };
  Object.defineProperty(bot, "_toolLock", { get() { return lockVal; }, set(v) { if (v && !lockVal) ev.lockCycles += 1; lockVal = !!v; } });
  Object.defineProperty(bot, "heldItem", { get() { return bot.held && (counts.get(bot.held) || 0) > 0 ? { name: bot.held, count: counts.get(bot.held) } : null; } });
  return { bot, world, ev, ironPick };
}
function makeCtx(bot, ev, { state = {}, maxGoto = 2, teleport = false, action = null } = {}) {
  const visit = (x, y, z) => ev.visited.push([Math.floor(x), Math.floor(y), Math.floor(z)]);
  return {
    state, log: () => {}, gotoBudget: { count: 0, max: maxGoto },
    moldSleep: async (ms) => {
      ev.sleeps.push(ms); ev.sleepLocks.push(bot._toolLock);
      if (teleport && bot.controls.forward && bot._lookAt) {
        bot.entity.position.set(bot._lookAt.x, bot.entity.position.y, bot._lookAt.z);
        visit(bot.entity.position.x, bot.entity.position.y, bot.entity.position.z);
      }
    },
    executeAction: async (b, a) => {
      ev.gotos.push({ ...a, lock: b._toolLock });
      if (action) return action(b, a);
      if (teleport) { b.entity.position.set(a.x, a.y, a.z); visit(a.x, a.y, a.z); }
      return { ok: true };
    },
  };
}
async function visCount(bot, eye, sources) { let n = 0; for (const s of sources) if ((await I.moldLavaVisibleFrom(bot, eye, s, 4.2)).ok) n += 1; return n; }
async function runEscalation({ progress = "none", mode = "timeout" }) {
  const world = makeWorld({ min: 0, max: 31, groundY: 63 });
  const mold = createMoldState({ ox: 8, oy: 64, oz: 8, axis: "x", front: 1 }, { key: "qa", sources: [{ x: 9, y: 63, z: 8 }] });
  mold.steps = [{ t: "prep" }]; mold.grade = { v: 1, digs: [{ x: 9, y: 63, z: 8 }], fills: [], cost: 0, naturalWall: 0 };
  if (progress === "obsidian") setB(world, 9, 64, 8, "obsidian");
  if (progress === "wall") for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 4; v += 1) setB(world, 8 + u, 64 + v, 7, "stone");
  const { bot, ev } = makeBot(world, [24.5, 64, 24.5]); const state = { _lavaMold: mold };
  const action = mode === "timeout" ? async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }) : async () => ({ ok: false, reason: "wet-stance", message: "wet goal rejected" });
  return { state, run: async () => { const ctx = makeCtx(bot, ev, { state, action }); const res = await executeLavaMoldStep(bot, ctx, {}); return { res, budget: ctx.gotoBudget.count, idle: state._lavaMoldIdle?.n, wet: state._lavaMoldWet?.n, site: !!state._lavaMold }; } };
}
describe("m2b14-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] dry footing recovery: 4.2m safe stance, protected aux block ban, single locked scaffold and throw-safety", async () => {
  {
    const w = makeWorld({ min: 0, max: 7 });
    for (let x = 1; x <= 4; x += 1) setB(w, x, 64, 0, "stone");
    setB(w, 1, 64, 1, "stone"); setB(w, 1, 65, 1, "water");
    setB(w, 2, 64, 2, "stone"); setB(w, 2, 65, 2, "lava");
    const mold = createMoldState({ ox: 0, oy: 63, oz: 0, axis: "x", front: 1 }, { key: "qa", sources: [] });
    const { bot, ev, ironPick } = makeBot(w, [0.5, 65, 0.5]);
    const ctx = makeCtx(bot, ev, { state: { _lavaMold: mold }, teleport: true });
    const geom = I.moldGeometry(mold);
    assert.equal(I.moldLocalFootingSafe(bot, { x: 0, y: 65, z: 0 }), false, "lost dry footing");
    assert.equal(I.moldLocalFootingSafe(bot, { x: 1, y: 65, z: 0 }), true, "near dry cell in +-2");
    assert.equal(I.moldProtectedAuxCell(geom, { x: 1, y: 65, z: 0 }), true, "+-2 dry cell is protected POUR_SET");
    assert.equal(I.moldProtectedAuxCell(geom, { x: 2, y: 65, z: 0 }), true, "+-2 dry cell is protected INTERIOR_SET");
    assert.equal(I.moldProtectedAuxCell(geom, { x: 4, y: 65, z: 0 }), false, "4.2m stance is external dry cell");
    assert.equal(I.moldLocalFootingSafe(bot, { x: 1, y: 65, z: 1 }), false, "near water footing rejected");
    assert.equal(I.moldLocalFootingSafe(bot, { x: 2, y: 65, z: 2 }), false, "near lava footing rejected");
    const res = await executeLavaMoldStep(bot, ctx, {});
    assert.equal(res?.ok, true, JSON.stringify(res));
    assert.equal(res?.deferred, true);
    assert.match(String(res?.message || ""), /recovered dry footing to 4,65,0/);
    assert.equal(/evacuated/.test(String(res?.message || "")), false);
    assert.ok(ctx.gotoBudget.count <= 2 && ctx.gotoBudget.count === 1, `gotoBudget <= 2: ${ctx.gotoBudget.count}`);
    assert.equal(ev.gotos.length, 1);
    assert.equal(ev.gotos[0].lock, true, "_toolLock held for recovery goto");
    assert.equal(bot._toolLock, false, "_toolLock restored");
    const p = bot.entity.position;
    assert.ok(Math.abs(p.x - 4.5) < 1e-6 && Math.abs(p.y - 65) < 1e-6 && Math.abs(p.z - 0.5) < 1e-6);
    assert.equal(I.moldLocalFootingSafe(bot, { x: 4, y: 65, z: 0 }), true, "landed on dry footing");
    assert.equal(I.moldLavaEdgeUnsafe(bot, 4, 65, 0), false, "landed off lava edge");
    assert.equal(/water|lava/.test(bot.blockAt(new Vec3(4, 65, 0))?.name || ""), false, "no fluid at feet");
    assert.equal(ev.placements.length, 0, "goto recovery needs no scaffold");
    assert.equal(ev.digs.length, 0, "no dig during recovery");
    assert.equal(ironPick.durabilityUsed, 0, "iron_pickaxe wear === 0");
    for (const [x, y, z] of ev.visited) {
      const names = [bot.blockAt(new Vec3(x, y, z))?.name, bot.blockAt(new Vec3(x, y - 1, z))?.name].join(" ");
      assert.equal(/water|flowing_water|lava|flowing_lava/.test(names), false, `dry trace at ${x},${y},${z}`);
    }
  }
  {
    const w = makeWorld({ min: 0, max: 7 });
    const mold = { v: 2, ox: 0, oy: 64, oz: 0, axis: "x", front: 1 };
    const geom = I.moldGeometry(mold);
    const { bot, ev, ironPick } = makeBot(w, [1.5, 66, 0.5]);
    const ctx = makeCtx(bot, ev, { action: async () => ({ ok: false, message: "pathfinder timeout", reason: "pathfinder_timeout" }) });
    const cells = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [-1, 0]) cells.push({ x: 1 + dx, y: 66 + dy, z: dz });
    const uvKeys = cells.map((c) => { const uv = I.moldFrameUV(geom, c); return `${uv.u},${uv.v}`; });
    assert.ok(uvKeys.some((k) => I.POUR_SET.has(k) && I.WATER_CHANNEL.has(k)), "candidate slots include POUR_SET");
    assert.ok(uvKeys.some((k) => I.INTERIOR_SET.has(k) && I.WATER_CHANNEL.has(k)), "candidate slots include INTERIOR_SET");
    assert.ok(uvKeys.every((k) => I.WATER_CHANNEL.has(k)), "all 8 scaffold slots are in WATER_CHANNEL");
    assert.ok(cells.filter((c) => I.moldProtectedAuxCell(geom, c)).length >= 4, "w=0 protected aux slots present");
    const rec = await I.moldRecoverDryFooting(bot, ctx, mold, {}, { moved: false });
    assert.equal(rec.moved, false);
    assert.equal(ev.placeAttempts.length, 0, "0 placeBlock attempts in POUR_SET/INTERIOR_SET/WATER_CHANNEL");
    assert.equal(ev.placements.length, 0);
    assert.equal(bot._toolLock, false);
    assert.equal(ironPick.durabilityUsed, 0);
  }
  {
    const w = makeWorld({ min: 0, max: 7 });
    for (const [x, z] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) setB(w, x, 64, z, "lava");
    const mold = { v: 2, ox: 100, oy: 100, oz: 100, axis: "x", front: 1 };
    const { bot, ev, ironPick } = makeBot(w, [0.5, 64, 0.5]);
    const ctx = makeCtx(bot, ev, { action: async () => ({ ok: false, message: "pathfinder timeout", reason: "pathfinder_timeout" }) });
    assert.equal(I.moldLavaEdgeUnsafe(bot, 1, 63, 0), true, "dy=-1 scaffold slot is lava-edge unsafe");
    assert.equal(I.moldLavaEdgeUnsafe(bot, 1, 64, 0), true, "dy=0 scaffold slot is lava-edge unsafe");
    const rec = await I.moldRecoverDryFooting(bot, ctx, mold, {}, { moved: false });
    assert.equal(rec.moved, false);
    assert.equal(ev.placeAttempts.length, 0, "lava-unsafe slots never place");
    assert.equal(ev.placements.length, 0);
    assert.equal(bot._toolLock, false);
    assert.equal(ironPick.durabilityUsed, 0);
  }
  {
    const w = makeWorld({ min: 0, max: 7 });
    setB(w, 5, 62, 0, "stone");
    const mold = { v: 2, ox: 0, oy: 64, oz: 0, axis: "x", front: 1 };
    const { bot, ev, ironPick } = makeBot(w, [4.5, 64, 0.5]);
    const ctx = makeCtx(bot, ev, { teleport: true, action: async () => ({ ok: false, message: "pathfinder timeout", reason: "pathfinder_timeout" }) });
    const rec = await I.moldRecoverDryFooting(bot, ctx, mold, {}, { moved: false });
    assert.equal(rec.moved, true, JSON.stringify(rec));
    assert.match(String(rec.message || ""), /placed dry footing at 5,63,0/);
    assert.equal(ev.placements.length, 1, "single scaffold block");
    assert.equal(ev.placements[0].lock, true, "_toolLock held during placeBlock");
    assert.equal(ev.placements[0].held, "cobblestone");
    assert.equal(ev.placements[0].x, 5);
    assert.equal(ev.placements[0].y, 63);
    assert.equal(bot._toolLock, false, "_toolLock restored after placement");
    assert.ok(ctx.gotoBudget.count <= 2);
    assert.equal(bot.blockAt(new Vec3(5, 63, 0))?.name, "cobblestone");
    assert.equal(ironPick.durabilityUsed, 0, "iron_pickaxe wear === 0");
    assert.equal(ev.digs.length, 0);
  }
  {
    const w = makeWorld({ min: 0, max: 7 });
    setB(w, 5, 62, 0, "stone");
    const mold = { v: 2, ox: 0, oy: 64, oz: 0, axis: "x", front: 1 };
    const { bot, ev, ironPick } = makeBot(w, [4.5, 64, 0.5], { place: "throw", toolLock: true });
    const ctx = makeCtx(bot, ev, { teleport: true, action: async () => ({ ok: false, message: "pathfinder timeout", reason: "pathfinder_timeout" }) });
    const rec = await I.moldRecoverDryFooting(bot, ctx, mold, {}, { moved: false });
    assert.equal(rec.moved, false);
    assert.equal(ev.placeAttempts.length, 1, "one attempted placement then throw");
    assert.equal(ev.placeAttempts[0].lock, true, "lock held during failing placeBlock");
    assert.equal(bot._toolLock, true, "pre-existing _toolLock restored on placeBlock error");
    assert.equal(bot.blockAt(new Vec3(5, 63, 0))?.name, "air");
    assert.equal(ironPick.durabilityUsed, 0);
  }
});
test("[QA-2] moldActiveProgress truth table and deterministic 2->3 timeout / 3->4 wet-route escalation", async () => {
  const w = makeWorld({ min: 0, max: 15 });
  const { bot } = makeBot(w, [0.5, 64, 0.5]);
  const mold = { v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1 };
  assert.equal(I.moldActiveProgress(bot, mold), false, "no obsidian and no 4x5 wall is no progress");
  setB(w, 9, 65, 8, "obsidian");
  assert.equal(I.moldActiveProgress(bot, mold), false, "obsidian in INTERIOR_SET (not ring) is not progress");
  setB(w, 9, 65, 8, null);
  setB(w, 9, 64, 8, "obsidian");
  assert.equal(I.moldActiveProgress(bot, mold), true, "one ring obsidian is progress");
  setB(w, 9, 64, 8, null);
  for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 4; v += 1) setB(w, 8 + u, 64 + v, 7, "stone");
  assert.equal(I.moldActiveProgress(bot, mold), true, "full 4x5 back wall is progress");
  setB(w, 11, 68, 7, null);
  assert.equal(I.moldActiveProgress(bot, mold), false, "19/20 wall without obsidian is no progress");
  const noneTimeout = await runEscalation({ progress: "none", mode: "timeout" });
  let r = await noneTimeout.run();
  assert.equal(r.res?.deferred, true);
  assert.equal(noneTimeout.state._moldSiteBans?.["8,64,8"], undefined, "timeout strike 1 preserved");
  assert.equal(r.idle, 1);
  r = await noneTimeout.run();
  assert.match(String(r.res?.message || ""), /2 idle beats at site 8,64,8.*site banned/);
  assert.ok(Number(noneTimeout.state._moldSiteBans?.["8,64,8"]) > Date.now(), "2nd timeout bans without progress");
  assert.equal(noneTimeout.state._lavaMold, undefined);
  const noneWet = await runEscalation({ progress: "none", mode: "wet" });
  for (let i = 1; i <= 2; i += 1) {
    r = await noneWet.run();
    assert.equal(r.res?.deferred, true);
    assert.equal(noneWet.state._moldSiteBans?.["8,64,8"], undefined, `wet strike ${i} preserved`);
    assert.equal(r.wet, i);
  }
  r = await noneWet.run();
  assert.match(String(r.res?.message || ""), /3 wet-route beats at site 8,64,8.*site banned/);
  assert.ok(Number(noneWet.state._moldSiteBans?.["8,64,8"]) > Date.now(), "3rd wet-route bans without progress");
  assert.equal(noneWet.state._lavaMold, undefined);
  const wallTimeout = await runEscalation({ progress: "wall", mode: "timeout" });
  for (let i = 1; i <= 2; i += 1) {
    r = await wallTimeout.run();
    assert.equal(r.res?.deferred, true, `wall timeout ${i} deferred`);
    assert.equal(wallTimeout.state._moldSiteBans?.["8,64,8"], undefined, `wall timeout ${i} preserved`);
    assert.equal(r.idle, i);
    assert.equal(r.site, true);
  }
  r = await wallTimeout.run();
  assert.match(String(r.res?.message || ""), /3 idle beats at site 8,64,8.*site banned/);
  assert.ok(Number(wallTimeout.state._moldSiteBans?.["8,64,8"]) > Date.now(), "3rd timeout bans with 4x5 wall");
  assert.equal(wallTimeout.state._lavaMold, undefined);
  const obsWet = await runEscalation({ progress: "obsidian", mode: "wet" });
  for (let i = 1; i <= 3; i += 1) {
    r = await obsWet.run();
    assert.equal(r.res?.deferred, true, `obsidian wet ${i} deferred`);
    assert.equal(obsWet.state._moldSiteBans?.["8,64,8"], undefined, `obsidian wet ${i} preserved`);
    assert.equal(r.wet, i);
    assert.equal(r.site, true);
  }
  r = await obsWet.run();
  assert.match(String(r.res?.message || ""), /4 wet-route beats at site 8,64,8.*site banned/);
  assert.ok(Number(obsWet.state._moldSiteBans?.["8,64,8"]) > Date.now(), "4th wet-route bans with obsidian progress");
  assert.equal(obsWet.state._lavaMold, undefined);
});
test("[QA-3] moldShorePlan multi-stance union, coordinate dedup, phantom/edge/flow/canopy rejection and 3x no-site ban", async () => {
  {
    const w = makeWorld({ min: 0, max: 31 });
    const offs = [[2, 0], [0, 2], [-2, 0], [0, -2], [-2, 2]];
    const sources = [];
    for (const [sx, sz] of [[4, 4], [24, 24]]) {
      setB(w, sx, 63, sz, "stone");
      for (const [dx, dz] of offs) { setB(w, sx + dx, 64, sz + dz, "lava"); sources.push({ x: sx + dx, y: 64, z: sz + dz }); }
    }
    const { bot } = makeBot(w, [4.5, 64, 4.5]);
    const pool = { key: "qa", pos: { x: 14, y: 64, z: 14 }, sources, count: sources.length };
    const stances = I.moldShoreStances(bot, pool);
    assert.equal(stances.length, 2, "two dry stances");
    const plan = await I.moldShorePlan(bot, pool, {});
    assert.equal(plan.wanted, 10);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.ok(plan.reachable >= 10, `union reachable ${plan.reachable}`);
    const perStance = [];
    for (const st of stances) perStance.push(await visCount(bot, EYE(st.x, st.y, st.z), sources));
    assert.deepEqual([...perStance].sort((a, b) => a - b), [5, 5], `each stance sees 5: ${perStance}`);
    assert.ok(perStance.every((n) => n < 10), "no single stance sees all 10");
    const diag = {};
    await chooseLavaMoldSite(bot, { state: {}, log: () => {} }, pool, { diagnostics: diag, extended: false });
    assert.ok(diag.tested > 0, `chooseLavaMoldSite reached site checks: tested=${diag.tested}`);
  }
  {
    const w = makeWorld({ min: 0, max: 31 });
    const vis6 = [[1, 4], [2, 3], [2, 5], [3, 2], [4, 6], [6, 6]];
    const sources = [];
    for (const [x, z] of vis6) { setB(w, x, 64, z, "lava"); sources.push({ x, y: 64, z }); }
    setB(w, 4, 63, 4, "stone"); setB(w, 5, 63, 4, "stone");
    for (let x = 20; x <= 23; x += 1) { setB(w, x, 64, 20, "lava"); sources.push({ x, y: 64, z: 20 }); }
    for (let x = 19; x <= 24; x += 1) for (let z = 19; z <= 21; z += 1) for (let y = 64; y <= 65; y += 1) {
      if (y === 64 && z === 20 && x >= 20 && x <= 23) continue;
      setB(w, x, y, z, "stone");
    }
    const { bot } = makeBot(w, [4.5, 64, 4.5]);
    const pool = { key: "qa", pos: { x: 4, y: 64, z: 4 }, sources, count: 10 };
    const plan = await I.moldShorePlan(bot, pool, {});
    assert.equal(plan.wanted, 10);
    assert.equal(plan.ok, false, JSON.stringify(plan));
    assert.equal(plan.reachable, 6, "two stances seeing the same 6 dedup to 6, not 12");
    for (const [sx, sz] of [[4, 4], [5, 4]]) {
      assert.ok(plan.stances.some((s) => s.x === sx && s.y === 64 && s.z === sz), `dry stance ${sx},${sz} enumerated`);
      assert.equal(await visCount(bot, EYE(sx, 64, sz), sources), 6, `stance ${sx},${sz} sees the same 6 sources`);
    }
    assert.equal(await visCount(bot, EYE(4, 64, 4), sources.slice(6)), 0, "4 caged hidden sources invisible");
    const lakeKey = moldLakeAnchorKey(sources);
    assert.notEqual(lakeKey, pool.key);
    const state = { _lavaMoldNoSite: { key: lakeKey, fails: 0, approach: true } };
    const ctx = { state, log: () => {}, gotoBudget: { count: 0, max: 2 }, executeAction: async () => ({ ok: false, message: "no" }) };
    let last = null, before = 0;
    for (let i = 0; i < 3; i += 1) {
      ctx.gotoBudget = { count: 0, max: 2 };
      before = Date.now();
      const res = await executeLavaMoldStep(bot, ctx, { pool, sleep: async () => {} });
      assert.equal(res.ok, true, res.message);
      assert.equal(res.declined, true, res.message);
      assert.equal(ctx.gotoBudget.count, 0);
      if (i < 2) {
        assert.equal(res.banned, undefined, `search ${i + 1} plain decline`);
        assert.equal(state._moldNoSiteFails[lakeKey], i + 1);
        assert.equal(state._lavaMold, undefined);
      } else last = res;
    }
    assert.equal(last.banned, true);
    assert.equal(last.banMs, MOLD_POOL_BAN_MS);
    assert.match(String(last.message || ""), /banned after 3 searches/);
    assert.equal(state._moldNoSiteFails[lakeKey], 3);
    const banKey = Number(state._portalPoolBans?.[pool.key]);
    const banAnchor = Number(state._portalPoolBans?.[lakeKey]);
    assert.ok(banKey > before + 240000 && banKey <= before + 320000, `poolKey ban ~300s: ${banKey - before}`);
    assert.ok(banAnchor > before + 240000 && banAnchor <= before + 320000, `anchor ban ~300s: ${banAnchor - before}`);
    assert.equal(state._lavaMoldNoSite, undefined);
  }
  {
    const w = makeWorld({ min: 0, max: 15, groundY: 40 });
    setB(w, 0, 60, 0, "lava"); setB(w, 4, 62, 0, "stone"); setB(w, 4, 62, 1, "stone");
    const { bot } = makeBot(w, [0.5, 61, 0.5]);
    const sources = [{ x: 0, y: 60, z: 0 }];
    const pool = { key: "qa", pos: { x: 0, y: 60, z: 0 }, sources, count: 1 };
    const stances = I.moldShoreStances(bot, pool);
    assert.ok(stances.some((s) => s.x === 4 && s.y === 63 && s.z === 0), "phantom dy=+3 hypot=4.0 stance enumerated");
    assert.ok(stances.some((s) => s.x === 4 && s.y === 63 && s.z === 1), "phantom dy=+3 hypot=4.12 stance enumerated");
    const plan = await I.moldShorePlan(bot, pool, {});
    assert.equal(plan.ok, false);
    assert.equal(plan.reachable, 0, "phantom dy=+3 3D distances over 4.2 cannot count");
  }
  {
    const w = makeWorld({ min: 0, max: 15 });
    const sVis = { x: 8, y: 64, z: 8 }, sEdge = { x: 6, y: 64, z: 9 };
    setB(w, 8, 64, 8, "lava"); setB(w, 6, 64, 9, "lava");
    setB(w, 9, 63, 8, "stone"); setB(w, 10, 63, 8, "stone");
    const { bot } = makeBot(w, [10.5, 64, 8.5]);
    assert.equal(I.moldLocalFootingSafe(bot, { x: 9, y: 64, z: 8 }), true, "near lip is dry footing");
    assert.equal(I.moldLavaEdgeUnsafe(bot, 9, 64, 8), true, "near lip is edge unsafe");
    const pool = { key: "qa", pos: { x: 8, y: 64, z: 8 }, sources: [sVis, sEdge], count: 2 };
    const stances = I.moldShoreStances(bot, pool);
    assert.equal(stances.some((s) => s.x === 9 && s.y === 64 && s.z === 8), false, "edge stance excluded");
    assert.ok(stances.some((s) => s.x === 10 && s.y === 64 && s.z === 8), "safe setback stance kept");
    const plan = await I.moldShorePlan(bot, pool, {});
    assert.equal(plan.ok, false);
    assert.equal(plan.reachable, 1, "lava-edge stance does not add hidden source");
    assert.equal(plan.wanted, 2);
    assert.equal((await I.moldLavaVisibleFrom(bot, EYE(10, 64, 8), sVis, 4.2)).ok, true);
    assert.equal((await I.moldLavaVisibleFrom(bot, EYE(10, 64, 8), sEdge, 4.2)).ok, false);
  }
  {
    const w = makeWorld({ min: 0, max: 15 });
    const flow = ST("lava") + 1;
    setB(w, 6, 64, 8, "lava");
    setB(w, 8, 64, 8, null, flow); setB(w, 8, 65, 8, null, flow);
    setB(w, 10, 64, 10, "lava"); setB(w, 10, 63, 8, "stone");
    const fb = w.getBlock(new Vec3(8, 64, 8));
    assert.equal(fb?.name, "lava");
    assert.ok(Number(fb?.getProperties?.().level ?? 0) > 0, "flowing lava level > 0");
    const { bot } = makeBot(w, [10.5, 64, 8.5]);
    const hidden = { x: 6, y: 64, z: 8 }, visible = { x: 10, y: 64, z: 10 };
    const pool = { key: "qa", pos: { x: 10, y: 64, z: 8 }, sources: [hidden, visible], count: 2 };
    const plan = await I.moldShorePlan(bot, pool, {});
    assert.equal(plan.ok, false);
    assert.equal(plan.reachable, 1, "source behind nearer flowing lava not counted");
    assert.equal(plan.wanted, 2);
    assert.equal((await I.moldLavaVisibleFrom(bot, EYE(10, 64, 8), hidden, 4.2)).ok, false);
    assert.equal((await I.moldLavaVisibleFrom(bot, EYE(10, 64, 8), visible, 4.2)).ok, true);
  }
  {
    const w = makeWorld({ min: 0, max: 15 });
    const hidden = { x: 2, y: 64, z: 8 }, visible = { x: 4, y: 64, z: 10 };
    setB(w, 2, 64, 8, "lava"); setB(w, 3, 65, 8, "stone");
    setB(w, 4, 64, 10, "lava"); setB(w, 4, 63, 8, "stone");
    const { bot } = makeBot(w, [4.5, 64, 8.5]);
    const pool = { key: "qa", pos: { x: 4, y: 64, z: 8 }, sources: [hidden, visible], count: 2 };
    const plan = await I.moldShorePlan(bot, pool, {});
    assert.equal(plan.ok, false);
    assert.equal(plan.reachable, 1, "source under solid canopy not counted");
    assert.equal(plan.wanted, 2);
    assert.equal((await I.moldLavaVisibleFrom(bot, EYE(4, 64, 8), hidden, 4.2)).ok, false);
    assert.equal((await I.moldLavaVisibleFrom(bot, EYE(4, 64, 8), visible, 4.2)).ok, true);
  }
});
test("[QA-4] evacuation priority over recovery, gotoBudget<=2 across double recovery, edge setGoal(null), dry trace", async () => {
  const cases = [
    { name: "lava-contact", setup: (w) => { setB(w, 8, 63, 8, "lava"); return [8.5, 63, 8.5]; }, health: 20, state: () => ({}), expectedHealth: 20 },
    { name: "hp<=14", setup: (w) => { setB(w, 8, 62, 8, null); return [8.5, 63, 8.5]; }, health: 14, state: () => ({}), expectedHealth: 14 },
    { name: "drop>=4 pending", setup: (w) => { setB(w, 8, 62, 8, null); return [8.5, 63, 8.5]; }, health: 16, state: () => ({ _lavaMoldHpStart: 20 }), expectedHealth: 16 },
  ];
  for (const c of cases) {
    const w = makeWorld({ min: 0, max: 15, groundY: 62 });
    const start = c.setup(w);
    const { bot, ev, ironPick } = makeBot(w, start, { health: c.health });
    const state = c.state();
    const ctx = makeCtx(bot, ev, { state, teleport: true });
    const res = await executeLavaMoldStep(bot, ctx, {});
    assert.equal(res?.ok, true, `${c.name}: ${JSON.stringify(res)}`);
    assert.match(String(res?.message || ""), /evacuated to dry stance/, c.name);
    assert.equal(/recovered dry footing/.test(String(res?.message || "")), false, `${c.name}: evacuation wins over recovery`);
    assert.equal(bot.health, c.expectedHealth);
    if (c.name === "drop>=4 pending") assert.equal(state._lavaMoldHpStart, undefined, "pending hp marker consumed");
    assert.equal(I.moldInLavaContact(bot), false, `${c.name}: no lava contact`);
    const p = bot.entity.position;
    assert.ok(Math.hypot(p.x - start[0], p.z - start[2]) >= 0.5, `${c.name}: moved off the bad cell`);
    assert.equal(I.moldLavaEdgeUnsafe(bot, p.x, p.y, p.z), false, `${c.name}: evac stance not at a lava edge`);
    assert.equal(/water|lava/.test(bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)))?.name || ""), false);
    assert.ok(ev.sleeps.length >= 1 && ev.sleepLocks.every((v) => v === true), `${c.name}: _toolLock held during evacuation`);
    assert.equal(bot._toolLock, false, `${c.name}: _toolLock restored`);
    assert.ok(ctx.gotoBudget.count <= 2, `${c.name}: gotoBudget <= 2`);
    assert.equal(ev.digs.length, 0);
    assert.equal(ev.equips.filter((n) => n === "iron_pickaxe").length, 0);
    assert.equal(ironPick.durabilityUsed, 0);
  }
  {
    const w = makeWorld({ min: 0, max: 15 });
    setB(w, 9, 62, 8, "stone");
    const { bot, ev, ironPick } = makeBot(w, [8.5, 63, 8.5]);
    bot.entity.isInLava = true;
    const ctx = makeCtx(bot, ev, { state: {}, teleport: true });
    assert.equal(I.moldLocalFootingSafe(bot, { x: 9, y: 63, z: 8 }), true, "recovery stance exists");
    const res = await executeLavaMoldStep(bot, ctx, {});
    assert.equal(res?.ok, false, JSON.stringify(res));
    assert.equal(res?.reason, "lava-contact");
    assert.match(String(res?.why || ""), /no safe dry stance/i);
    assert.equal(/recovered dry footing/.test(String(res?.why || res?.message || "")), false, "failed evac does not fall through to recovery");
    assert.deepEqual([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], [8.5, 63, 8.5]);
    assert.equal(ctx.gotoBudget.count, 0);
    assert.equal(bot._toolLock, false);
    assert.equal(ironPick.durabilityUsed, 0);
  }
  {
    const w = makeWorld({ min: 0, max: 15, groundY: 62 });
    setB(w, 9, 63, 8, "stone");
    setB(w, 8, 63, 12, "lava"); setB(w, 12, 63, 8, "water");
    const { bot, ev, ironPick } = makeBot(w, [8.5, 64, 8.5], { kit: { cobblestone: 0 } });
    const mold = createMoldState({ ox: 8, oy: 64, oz: 8, axis: "x", front: 1 }, { key: "qa", sources: [{ x: 9, y: 62, z: 8 }] });
    mold.steps = [{ t: "prep" }];
    mold.grade = { v: 1, digs: [{ x: 9, y: 63, z: 8 }], fills: [], cost: 0, naturalWall: 0 };
    const state = { _lavaMold: mold };
    const ctx = makeCtx(bot, ev, { state, teleport: true, action: async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }) });
    assert.equal(I.moldLocalFootingSafe(bot, { x: 8, y: 63, z: 12 }), false, "lava hazard exists");
    assert.equal(I.moldLocalFootingSafe(bot, { x: 12, y: 63, z: 8 }), false, "water hazard exists");
    const res = await executeLavaMoldStep(bot, ctx, {});
    assert.equal(res?.ok, true, JSON.stringify(res));
    assert.equal(res?.deferred, true);
    assert.match(String(res?.message || ""), /goto budget spent/);
    assert.equal(ev.gotos.length, 2, "at most 2 gotos in one beat");
    assert.equal(ctx.gotoBudget.count, 2, "gotoBudget strictly <= 2");
    assert.ok(ctx.gotoBudget.count <= 2);
    assert.equal(ev.lockCycles, 2, "recovery invoked at beat start and before deferred return");
    assert.equal(bot._toolLock, false, "_toolLock restored");
    assert.equal(ironPick.durabilityUsed, 0, "iron_pickaxe wear === 0");
    assert.equal(ev.digs.length, 0);
    assert.equal(ev.equips.filter((n) => n === "iron_pickaxe").length, 0);
    assert.equal(ev.placements.length, 0, "no scaffold item => no placement");
    assert.ok(ev.sleeps.length >= 12, `manual recovery pulses on both calls: ${ev.sleeps.length}`);
    assert.ok(ev.visited.length > 0);
    for (const [x, y, z] of ev.visited) {
      const names = [bot.blockAt(new Vec3(x, y, z))?.name, bot.blockAt(new Vec3(x, y - 1, z))?.name, bot.blockAt(new Vec3(x, y - 2, z))?.name].join(" ");
      assert.equal(/water|flowing_water|lava|flowing_lava/.test(names), false, `no water/lava visit at ${x},${y},${z}`);
    }
  }
  {
    const w = makeWorld({ min: 0, max: 15, groundY: 62 });
    setB(w, 8, 63, 8, "lava");
    for (const [name, action] of [
      ["timeout", async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" })],
      ["superseded", async () => { throw new Error("goal superseded"); }],
    ]) {
      const { bot } = makeBot(w, [7.5, 63, 7.5]);
      bot.controls.forward = true; bot.controls.jump = true; bot.pathfinder.goal = { active: true };
      const ctx = { state: {}, gotoBudget: { count: 0, max: 2 }, executeAction: action };
      const stance = { x: 5.5, y: 63, z: 5.5, kind: "shore", shoreKey: "5,63,5", srcKey: "8,63,8", range: 0.5, tol: 0.6 };
      assert.equal(I.moldLavaEdgeUnsafe(bot, 7.5, 63, 7.5), true, `${name}: bot is at a lava edge`);
      const r = await I.moldGoto(bot, ctx, stance, { moved: false });
      assert.equal(r.ok, false, name);
      assert.equal(r.reason, "lava-edge", name);
      assert.equal(r.timeout, name === "timeout", name);
      assert.deepEqual(bot.pathfinder.calls, [null], `${name}: setGoal(null) called`);
      assert.equal(bot.pathfinder.goal, null, `${name}: goal cleared`);
      assert.equal(bot.controls.forward, false, `${name}: forward reset`);
      assert.equal(bot.controls.jump, false, `${name}: jump reset`);
      assert.equal(ctx.gotoBudget.count, 1, `${name}: one goto`);
    }
  }
});
test("[QA-5] immutable git audit 36e885e..6119e6f, frozen/portal/test invariants, hygiene and warnings", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const srcNames = git("diff", "--name-only", "36e885e", "6119e6f", "--", "agent/src/").trim().split("\n").filter(Boolean);
  assert.deepEqual(srcNames, ["agent/src/stages/overworld/lava-mold.js"], "36e885e..6119e6f touches only lava-mold.js");
  const num = git("diff", "--numstat", "36e885e", "6119e6f", "--", "agent/src/stages/overworld/lava-mold.js").trim().split("\t").map(Number);
  assert.ok(num[0] > 0 && num[0] - num[1] <= 55, `lava-mold net <= +55: +${num[0]}/-${num[1]} net=${num[0] - num[1]}`);
  assert.equal(git("diff", "--numstat", "36e885e", "6119e6f", "--", "agent/src/").trim().split("\n").filter(Boolean).length, 1, "all other agent/src files = 0");
  assert.equal(git("diff", "--numstat", "36e885e", "6119e6f", "--", "agent/src/stages/overworld/portal.js").trim(), "", "portal.js = 0");
  assert.equal(git("diff", "--name-only", "36e885e", "6119e6f", "--", "agent/test/").trim(), "", "agent/test/ unchanged in 36e885e..6119e6f");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "6119e6f", "--", ...frozen).trim(), "", "frozen 875ed33..6119e6f = 0");
  assert.equal(git("diff", "36e885e", "6119e6f", "--", ...frozen).trim(), "", "frozen 36e885e..6119e6f = 0");
  const commitSrc = git("show", "--name-only", "--format=", "6119e6f").trim().split("\n").filter((f) => f.startsWith("agent/src/"));
  assert.deepEqual(commitSrc, ["agent/src/stages/overworld/lava-mold.js"], "6119e6f touches only lava-mold src");
  const added = git("diff", "36e885e", "6119e6f", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals in 36e885e..6119e6f");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added x/y/z coordinate literals");
  assert.equal(git("diff", "--check", "36e885e", "6119e6f").trim(), "", "git diff --check clean for immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  assert.equal(self.includes("git(\"diff\", \"6119e6f\")"), false, "no one-arg floating git diff in test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
