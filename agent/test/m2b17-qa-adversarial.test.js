// m2b17 independent adversarial QA for commit cc531cd (lava-mold.js #19R/wall-build timeout churn).
// Strictly additive: real engine exports, synthetic prismarine world (1.21.1), no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isLavaSource } from "../src/actions.js";
import { createMoldState, executeLavaMoldStep } from "../src/stages/overworld/lava-mold.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const ST = (n) => registry.blocksByName[n].defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = fs.readFileSync(new URL("../src/stages/overworld/lava-mold.js", import.meta.url), "utf8");
const I = new Function(
  "Vec3",
  "liveExecuteAction",
  "isLavaSource",
  SRC.replace(/^import .*$/gm, "").replace(/\bexport\s+/g, "") +
    `\nreturn { moldScoopSource, moldGoto, moldStopLavaGoal, moldStandNearScore, moldFindBuildStance, moldPrepStanceFor, moldBuildStair, moldActiveProgress, moldScoopBans, moldBanWorkStand, moldBanWorkApproach, moldWorkStandBanned, moldDryShoreStands, moldLavaEdgeUnsafe, moldFluidRayReaches, moldLavaVisibleFrom, moldLocalPathSafe, moldManualLocalStep, moldLocalFootingSafe, moldGeometry, moldCellAt, moldStanceCandidates, moldWallFrontStances, moldStanceNear, moldProtectedAuxCell, POUR_SET, INTERIOR_SET, WATER_CHANNEL };`
)(Vec3, async () => ({ ok: false }), isLavaSource);
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");

function makeWorld({ min = 0, max = 15, groundY = null } = {}) {
  const aw = new World(null, null);
  const lo = Math.floor(min / 16), hi = Math.floor(max / 16);
  for (let cx = lo; cx <= hi; cx += 1) for (let cz = lo; cz <= hi; cz += 1) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    if (groundY != null) {
      for (let lx = 0; lx < 16; lx += 1) for (let lz = 0; lz < 16; lz += 1) chunk.setBlockStateId({ x: lx, y: groundY, z: lz }, ST("stone"));
    }
    aw.setLoadedColumn(cx, cz, chunk);
  }
  return aw.sync;
}
function setB(w, x, y, z, name, id) {
  w.setBlockStateId(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), id != null ? id : name == null ? 0 : ST(name));
}
function makeBot(world, pos) {
  const ev = { gotos: [], goals: [], control: [], sleeps: [], placements: [], digs: [], equips: [], lat: 0 };
  const controls = { forward: false, jump: false, sprint: false };
  const counts = new Map(Object.entries({ bucket: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64, iron_pickaxe: 1 }));
  const ironPick = { name: "iron_pickaxe", count: 1, durabilityUsed: 0, slot: 41 };
  const bot = {
    entity: { position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, isInLava: false },
    world, registry, health: 20, food: 20, held: null, controls,
    time: { timeOfDay: 6000, age: 1 }, entities: {}, players: {},
    pathfinder: { goal: null, calls: ev.goals, setGoal(g) { ev.goals.push(g); this.goal = g; } },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    blockAt: (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    setControlState(k, v) { controls[k] = !!v; ev.control.push([k, !!v]); },
    clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; },
    lookAt: async (pt) => { bot._lookAt = pt; ev.lat += 1; },
    look: async () => {},
    equip: async (it) => { const nm = it?.name || it; ev.equips.push(nm); if (nm === "iron_pickaxe") ironPick.durabilityUsed += 1; bot.held = nm; return true; },
    dig: async () => { ev.digs.push(1); if (bot.held === "iron_pickaxe") ironPick.durabilityUsed += 1; return true; },
    placeBlock: async (ref, fv) => { const t = ref.position.plus(fv); ev.placements.push({ x: t.x, y: t.y, z: t.z }); setB(world, t.x, t.y, t.z, bot.held || "cobblestone"); },
    activateItem: async () => {},
    inventory: { items() { return [...counts.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, slot: name === "iron_pickaxe" ? 41 : 40, metadata: 0 })); } },
  };
  Object.defineProperty(bot, "heldItem", { get() { return bot.held && (counts.get(bot.held) || 0) > 0 ? { name: bot.held, count: counts.get(bot.held) } : null; } });
  return { bot, ev, ironPick };
}
function makeCtx(bot, ev, { state = {}, action = null, teleport = false } = {}) {
  return {
    state, log: () => {}, gotoBudget: { count: 0, max: 2 },
    moldSleep: async (ms) => {
      ev.sleeps.push(ms);
      if (teleport && bot.controls.forward && bot._lookAt) bot.entity.position.set(bot._lookAt.x, bot._lookAt.y - 1.2, bot._lookAt.z);
    },
    executeAction: async (b, a) => {
      ev.gotos.push({ ...a });
      if (action) return action(b, a);
      b.entity.position.set(a.x, a.y, a.z);
      return { ok: true };
    },
  };
}
function cellBanned(state, key) {
  const bans = I.moldScoopBans(state), now = Date.now();
  return Object.entries(bans).some(([k, until]) => Number(until) > now
    && (k === `workstand:${key}` || k === `workblock:${key}` || k === `stand:${key}` || k.endsWith(`>${key}`)));
}

describe("m2b17-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] #19R scoop shore timeout: near*0.5+|dy|*3 rank, stop goal, immediate ban, rotate to flat stand", async () => {
  {
    const w = makeWorld();
    const src = { x: 8, y: 60, z: 8 };
    setB(w, 8, 60, 8, "lava");
    setB(w, 11, 59, 8, "stone");
    setB(w, 6, 61, 8, "stone");
    setB(w, 9, 59, 11, "stone");
    setB(w, 9, 61, 10, "stone");
    const { bot, ev } = makeBot(w, [4.5, 60, 8.5]);
    const mold = { v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1, pool: { key: "qa", sources: [src] }, scooped: [] };
    const state = { _lavaMold: mold };
    const ctx = makeCtx(bot, ev, { state, action: async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }) });
    const stands = I.moldDryShoreStands(bot, [src], state);
    const st = (x, y, z) => stands.find((s) => s.x === x && s.y === y && s.z === z);
    const flat = st(11, 60, 8), sloped = st(6, 62, 8), blocked = st(9, 60, 11);
    assert.ok(flat && sloped && blocked, `three dry shore stands enumerated: ${stands.map((s) => `${s.x},${s.y},${s.z}`)}`);
    assert.equal(I.moldLavaEdgeUnsafe(bot, flat.x, flat.y, flat.z), false, "1A flat stand off the lava edge");
    assert.equal(I.moldLavaEdgeUnsafe(bot, sloped.x, sloped.y, sloped.z), false, "1A sloped stand off the lava edge");
    assert.equal((await I.moldLavaVisibleFrom(bot, flat.eye, src, 4.0)).ok, true, "1A flat stand passes m2b13 ray");
    assert.equal((await I.moldLavaVisibleFrom(bot, sloped.eye, src, 4.0)).ok, true, "1A sloped stand passes m2b13 ray");
    assert.equal((await I.moldLavaVisibleFrom(bot, blocked.eye, src, 4.0)).ok, false, "1A blocked stand excluded by ray");
    const near = (s) => Math.hypot(bot.entity.position.x - (s.x + 0.5), bot.entity.position.z - (s.z + 0.5));
    const dy = (s) => Math.abs(bot.entity.position.y - s.y);
    const rank = (s) => near(s) * 0.5 + dy(s) * 3;
    assert.ok(near(flat) > near(sloped) && dy(flat) < dy(sloped), `flat is farther horizontally but level: near ${near(flat)} vs ${near(sloped)}, dy ${dy(flat)} vs ${dy(sloped)}`);
    assert.ok(rank(flat) < rank(sloped), `near*0.5+|dy|*3 prefers flat: ${rank(flat).toFixed(2)} < ${rank(sloped).toFixed(2)}`);
    assert.ok(rank(blocked) < rank(flat), "blocked stand outranks flat in rank but must be rejected by m2b13");
    await I.moldScoopSource(bot, ctx, mold, {}, { moved: false });
    assert.ok(ev.gotos.length >= 1, "1A scoop attempted a goto");
    assert.deepEqual([ev.gotos[0].x, ev.gotos[0].y, ev.gotos[0].z], [11.5, 60, 8.5], `1A chooser picks flat dry stand, not sloped/blocked: ${JSON.stringify(ev.gotos[0])}`);
  }
  {
    const w = makeWorld();
    const src = { x: 8, y: 60, z: 8 };
    setB(w, 8, 60, 8, "lava");
    setB(w, 11, 59, 8, "stone");
    setB(w, 6, 61, 8, "stone");
    for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 4; v += 1) setB(w, 8 + u, 64 + v, 7, "stone");
    for (let u = 0; u <= 3; u += 1) setB(w, 8 + u, 63, 8, "stone");
    const mold = {
      v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1, pool: { key: "qa", sources: [src], count: 1 },
      steps: [{ t: "cast", u: 1, v: 0, cool: { u: 1, v: 1 } }], i: 0, sub: 0, wet: 0, pit: 0,
      scooped: [], placed: [], fireTries: 0, lit: false, scoopFails: {},
    };
    const { bot, ev } = makeBot(w, [8.5, 64, 8.5]);
    const state = { _lavaMold: mold };
    assert.equal(I.moldActiveProgress(bot, mold), true, "1B ready 4x5 back wall counts as progress");
    const timeout = async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
    bot.controls.forward = true; bot.controls.jump = true; bot.pathfinder.goal = { active: true };
    const r1 = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    assert.equal(r1.ok, true, `1B beat1 result: ${JSON.stringify(r1)}`);
    assert.ok(ev.gotos.length >= 1, "1B beat1 attempted shore goto");
    const first = ev.gotos[0];
    assert.equal(first.y, 62, `1B first ranked shore stance is the sloped y=62 stand: ${JSON.stringify(first)}`);
    assert.ok(ev.goals.includes(null), `1B moldStopLavaGoal must call setGoal(null) on timeout: goals=${JSON.stringify(ev.goals)}`);
    assert.equal(bot.controls.forward, false, "1B timeout resets forward control");
    assert.equal(bot.controls.jump, false, "1B timeout resets jump control");
    assert.ok(cellBanned(state, "6,62,8"), `1B failed shore stance is banned immediately: ${JSON.stringify(I.moldScoopBans(state))}`);
    assert.equal(state._moldSiteBans?.["8,64,8"], undefined, "1B ready pad is not banned prematurely");
    assert.ok(state._lavaMold, "1B ready pad state preserved");
    ev.gotos.length = 0;
    const r2 = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    assert.equal(r2.ok, true, `1B beat2 result: ${JSON.stringify(r2)}`);
    assert.ok(ev.gotos.length >= 1, "1B beat2 attempted shore goto");
    const second = ev.gotos[0];
    assert.notEqual(`${second.x},${second.y},${second.z}`, `${first.x},${first.y},${first.z}`, `1B next beat must rotate to alternative dry stand, not repeat sloped stance: ${JSON.stringify(second)}`);
    assert.deepEqual([second.x, second.y, second.z], [11.5, 60, 8.5], "1B next beat picks the flat dry shore stand");
    assert.equal(state._moldSiteBans?.["8,64,8"], undefined, "1B ready pad still not banned after second beat");
  }
});

test("[QA-2] local stair/terrace stance priority, workstand 25s + workblock 60s bans and stair rotation", async () => {
  {
    const w = makeWorld();
    const mold = { v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1, pool: { key: "qa", sources: [] } };
    for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 3; v += 1) setB(w, 8 + u, 64 + v, 7, "stone");
    setB(w, 10, 68, 7, "stone");
    setB(w, 9, 64, 10, "stone");
    setB(w, 11, 67, 8, "stone");
    const { bot, ev } = makeBot(w, [9.5, 65, 10.5]);
    const found = await I.moldFindBuildStance(bot, mold, { x: 9, y: 68, z: 7 }, {});
    assert.ok(found, "2A v=4 back-wall stance found");
    assert.equal(found.stance.kind, "wallstair", `2A local stair step wins over high slope: ${found.stance.kind}`);
    assert.ok(found.stance.feetV > 0, `2A local stair has feetV > 0: ${found.stance.feetV}`);
    const farSt = I.moldWallFrontStances(bot, mold).find((s) => s.kind === "wallterrace" && s.feetV === 4);
    assert.ok(farSt, "2A high slope stance present");
    assert.equal(I.moldStandNearScore(bot, farSt), 0, "2A high slope stance gets no local bonus");
    assert.ok(I.moldStandNearScore(bot, found.stance) < I.moldStandNearScore(bot, farSt), "2A local stair strictly outscores high slope");
    setB(w, 8, 64, 10, "stone");
    setB(w, 11, 68, 8, "stone");
    const localSt = { id: "stair:l", kind: "stair", feetV: 1, x: 8.5, y: 65, z: 10.5, eye: new Vec3(8.5, 66.62, 10.5), cell: { x: 8, y: 65, z: 10 } };
    const highSt = { id: "surface:h", kind: "surface", x: 11.5, y: 69, z: 8.5, eye: new Vec3(11.5, 70.62, 8.5), cell: { x: 11, y: 69, z: 8 } };
    assert.equal(I.moldLocalPathSafe(bot, localSt), true, "2A local stair path safe");
    const best = I.moldPrepStanceFor(bot, [highSt, localSt], { x: 9, y: 68, z: 8 }, {}, null, false);
    assert.ok(best && best.id === "stair:l", `2A prep picks local stair over high slope: ${best?.id}`);
    const geom = I.moldGeometry(mold);
    for (const set of [I.POUR_SET, I.INTERIOR_SET, I.WATER_CHANNEL]) {
      for (const key of set) {
        const [u, v] = key.split(",").map(Number);
        assert.equal(I.moldProtectedAuxCell(geom, I.moldCellAt(geom, u, v, 0)), true, `2A w=0 aux cell ${key} protected`);
      }
    }
    const protSt = { id: "aux", kind: "surface", x: 9.5, y: 65, z: 8.5, eye: new Vec3(9.5, 66.62, 8.5), cell: { x: 9, y: 65, z: 8 } };
    setB(w, 9, 64, 8, "stone");
    assert.equal(I.moldProtectedAuxCell(geom, protSt.cell), true, "2A frame-plane stance is protected aux");
    const guarded = I.moldPrepStanceFor(bot, [protSt, localSt], { x: 9, y: 68, z: 8 }, {}, geom, true);
    assert.ok(guarded && guarded.id === "stair:l", `2A excludeProtected skips aux stance: ${guarded?.id}`);
    assert.equal(ev.placements.length, 0, "2A 0 aux blocks placed in POUR_SET/INTERIOR_SET/WATER_CHANNEL");
  }
  const stairWorld = (botPos, foot) => {
    const w = makeWorld();
    const mold = createMoldState({ ox: 8, oy: 64, oz: 8, axis: "x", front: 1 }, { key: "qa", sources: [] });
    mold.steps = [{ t: "build", what: "stair" }]; mold.i = 0;
    for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 2; v += 1) setB(w, 8 + u, 64 + v, 7, "stone");
    for (let x = 8; x <= 11; x += 1) setB(w, x, 64, 10, "stone");
    for (let x = 9; x <= 11; x += 1) setB(w, x, 65, 10, "stone");
    setB(w, 7, 63, 10, "stone");
    setB(w, ...foot, "stone");
    const { bot, ev, ironPick } = makeBot(w, botPos);
    return { bot, ev, ironPick, state: { _lavaMold: mold } };
  };
  {
    const { bot, ev, state } = stairWorld([9.5, 63, 8.5], [9, 62, 8]);
    const timeout = async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
    bot.controls.forward = true; bot.controls.jump = true; bot.pathfinder.goal = { active: true };
    const before = Date.now();
    const r1 = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    const after = Date.now();
    assert.equal(r1.ok, true, `2B beat1 result: ${JSON.stringify(r1)}`);
    assert.ok(ev.gotos.length >= 1, "2B beat1 goto attempted");
    assert.deepEqual([ev.gotos[0].x, ev.gotos[0].y, ev.gotos[0].z], [9.5, 66, 10.5], `2B beat1 picks stair u=1: ${JSON.stringify(ev.gotos[0])}`);
    assert.deepEqual(ev.goals, [null], `2B moldStopLavaGoal setGoal(null): ${JSON.stringify(ev.goals)}`);
    assert.equal(bot.controls.forward, false, "2B forward reset");
    assert.equal(bot.controls.jump, false, "2B jump reset");
    const bans = I.moldScoopBans(state);
    const ws = Number(bans["workstand:9,66,10"]);
    assert.ok(ws >= before + 24000 && ws <= after + 26000, `2B workstand ~25s: ${ws - before}`);
    for (const y of [65, 66, 67]) {
      const wb = Number(bans[`workblock:9,${y},10`]);
      assert.ok(wb >= before + 59000 && wb <= after + 61000, `2B workblock:9,${y},10 ~60s: ${wb - before}`);
    }
    assert.equal(I.moldWorkStandBanned(state, { cell: { x: 9, y: 66, z: 10 } }), true, "2B stance banned");
    ev.gotos.length = 0; ev.goals.length = 0;
    bot.controls.forward = true; bot.controls.jump = true;
    const r2 = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    assert.equal(r2.ok, true, `2B beat2 result: ${JSON.stringify(r2)}`);
    assert.ok(ev.gotos.length >= 1, "2B beat2 goto attempted");
    assert.notEqual(`${ev.gotos[0].x},${ev.gotos[0].y},${ev.gotos[0].z}`, "9.5,66,10.5", `2B rotates off banned stair stance: ${JSON.stringify(ev.gotos[0])}`);
    assert.deepEqual([ev.gotos[0].x, ev.gotos[0].y, ev.gotos[0].z], [8.5, 65, 10.5], "2B rotates to alternative stair stance u=0");
    assert.equal(cellBanned(state, "9,66,10"), true, "2B banned stair cell stays banned");
  }
  {
    const { bot, ev, state } = stairWorld([24.5, 63, 24.5], [24, 62, 24]);
    const timeout = async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
    const r1 = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    assert.equal(r1.ok, true, `2B far beat1 result: ${JSON.stringify(r1)}`);
    assert.ok(ev.gotos.length >= 1, "2B far beat1 goto attempted");
    const poked = `${ev.gotos[0].x},${ev.gotos[0].y},${ev.gotos[0].z}`;
    const entryKey = "7,64,10";
    assert.equal(cellBanned(state, entryKey), true, `2B far timeout bans the entry workStand: ${poked}`);
    ev.gotos.length = 0;
    const r2 = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    assert.equal(r2.ok, true, `2B far beat2 result: ${JSON.stringify(r2)}`);
    assert.ok(ev.gotos.length >= 1, "2B far beat2 goto attempted");
    assert.notEqual(`${ev.gotos[0].x},${ev.gotos[0].y},${ev.gotos[0].z}`, poked, `2B next beat must not re-poke the banned cell ${poked}: ${JSON.stringify(ev.gotos[0])}`);
  }
});

test("[QA-3] manual local step timeout safety (flat<=4, dy<=2) vs m2b7/m2b10 hazards", async () => {
  {
    const w = makeWorld();
    setB(w, 0, 63, 0, "stone");
    setB(w, 1, 64, 0, "stone");
    setB(w, 2, 65, 0, "stone");
    const { bot, ev, ironPick } = makeBot(w, [0.5, 64, 0.5]);
    const state = { _lavaMold: { v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1, pool: { key: "qa", sources: [] } } };
    const stance = { x: 2.5, y: 66, z: 0.5, kind: "corridor", tol: 0.4 };
    bot.controls.forward = true; bot.controls.jump = true; bot.pathfinder.goal = { active: true };
    assert.equal(I.moldLocalFootingSafe(bot, stance), true, "3A dry destination footing");
    assert.equal(I.moldLocalPathSafe(bot, stance), true, "3A dry local path flat=2 dy=2");
    const ctx = makeCtx(bot, ev, { state, action: async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }), teleport: true });
    const r = await I.moldGoto(bot, ctx, stance, { moved: false });
    assert.equal(r.ok, true, `3A manual step allowed: ${JSON.stringify(r)}`);
    assert.equal(r.moved, true, "3A moved");
    assert.equal(r.manual, true, "3A manual local step");
    assert.ok(ctx.gotoBudget.count <= 2 && ctx.gotoBudget.count === 1, `3A gotoBudget <= 2: ${ctx.gotoBudget.count}`);
    assert.equal(bot.controls.forward, false, "3A forward control reset");
    assert.equal(bot.controls.jump, false, "3A jump control reset");
    assert.ok(ev.sleeps.length >= 1 && ev.sleeps.length <= 2, `3A 1..2 pulses: ${ev.sleeps.length}`);
    assert.ok(ev.control.some(([k, v]) => k === "forward" && v === true), "3A moved under manual control");
    assert.equal(ironPick.durabilityUsed, 0, "3A iron_pickaxe wear === 0");
    assert.equal(ev.digs.length, 0, "3A no dig");
    assert.equal(ev.equips.filter((n) => n === "iron_pickaxe").length, 0, "3A iron_pickaxe never equipped");
    assert.deepEqual([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], [2.5, 66, 0.5], "3A reached dry stance");
  }
  const cases = [
    { name: "lava dy=0 mid", setup: (w) => { setB(w, 0, 63, 0, "stone"); setB(w, 4, 63, 0, "stone"); setB(w, 2, 64, 0, "lava"); for (let x of [1, 3]) setB(w, x, 63, 0, "stone"); }, target: { x: 4.5, y: 64, z: 0.5 } },
    { name: "flowing_lava dy=+1 mid", setup: (w) => { for (let x = 0; x <= 4; x += 1) setB(w, x, 63, 0, "stone"); setB(w, 2, 65, 0, null, ST("lava") + 1); }, target: { x: 4.5, y: 64, z: 0.5 } },
    { name: "drop >= 2 mid", setup: (w) => { setB(w, 0, 63, 0, "stone"); setB(w, 4, 63, 0, "stone"); setB(w, 1, 63, 0, "stone"); setB(w, 3, 63, 0, "stone"); setB(w, 2, 61, 0, "stone"); }, target: { x: 4.5, y: 64, z: 0.5 } },
    { name: "pit over lava", setup: (w) => { setB(w, 0, 63, 0, "stone"); setB(w, 4, 63, 0, "stone"); setB(w, 1, 63, 0, "stone"); setB(w, 3, 63, 0, "stone"); setB(w, 2, 61, 0, "lava"); }, target: { x: 4.5, y: 64, z: 0.5 } },
    { name: "water mid", setup: (w) => { for (let x = 0; x <= 4; x += 1) setB(w, x, 63, 0, "stone"); setB(w, 2, 64, 0, "water"); }, target: { x: 4.5, y: 64, z: 0.5 } },
    { name: "flat > 4", setup: (w) => { for (let x = 0; x <= 5; x += 1) setB(w, x, 63, 0, "stone"); }, target: { x: 5.5, y: 64, z: 0.5 }, safePath: true },
    { name: "|dy| > 2", setup: (w) => { setB(w, 0, 63, 0, "stone"); setB(w, 2, 66, 0, "stone"); }, target: { x: 2.5, y: 67, z: 0.5 } },
  ];
  for (const c of cases) {
    const w = makeWorld();
    c.setup(w);
    const { bot, ev } = makeBot(w, [0.5, 64, 0.5]);
    const state = { _lavaMold: { v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1, pool: { key: "qa", sources: [] } } };
    const stance = { ...c.target, kind: "corridor", tol: 0.4 };
    bot.controls.forward = true; bot.controls.jump = true; bot.pathfinder.goal = { active: true };
    if (c.safePath) assert.equal(I.moldLocalPathSafe(bot, stance), true, `3B ${c.name}: path itself dry but flat>4`);
    const ctx = makeCtx(bot, ev, { state, action: async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }), teleport: true });
    const r = await I.moldGoto(bot, ctx, stance, { moved: false });
    assert.equal(r.ok, false, `3B ${c.name}: local step blocked: ${JSON.stringify(r)}`);
    assert.equal(r.blocked, true, `3B ${c.name}: blocked verdict`);
    assert.equal(r.timeout, true, `3B ${c.name}: timeout flagged`);
    assert.equal(ev.sleeps.length, 0, `3B ${c.name}: 0 movement pulses into hazard`);
    assert.equal(ev.control.filter(([k, v]) => v === true).length, 0, `3B ${c.name}: no forward/jump/sprint pulse`);
    assert.ok(ev.goals.includes(null), `3B ${c.name}: setGoal(null) called: ${JSON.stringify(ev.goals)}`);
    assert.equal(bot.controls.forward, false, `3B ${c.name}: forward false`);
    assert.equal(bot.controls.jump, false, `3B ${c.name}: jump false`);
    assert.deepEqual([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], [0.5, 64, 0.5], `3B ${c.name}: bot never entered hazard`);
    const feet = [bot.blockAt(new Vec3(0, 63, 0)), bot.blockAt(new Vec3(0, 64, 0)), bot.blockAt(new Vec3(0, 65, 0))].map((b) => b?.name || "").join(" ");
    assert.equal(/water|flowing_water|lava|flowing_lava/.test(feet), false, `3B ${c.name}: bot cell stays dry (${feet})`);
  }
});

const STAND_FLOORS = [[11, 59, 8], [11, 59, 7], [11, 59, 9], [10, 59, 11], [9, 59, 11]];
function castRunner(progress) {
  const w = makeWorld(), src = { x: 8, y: 60, z: 8 };
  setB(w, 8, 60, 8, "lava");
  for (const [x, y, z] of STAND_FLOORS) setB(w, x, y, z, "stone");
  setB(w, 0, 59, 0, "stone");
  for (let u = 0; u <= 3; u += 1) setB(w, 8 + u, 63, 8, "stone");
  if (progress === "wall") for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 4; v += 1) setB(w, 8 + u, 64 + v, 7, "stone");
  if (progress === "obsidian") setB(w, 8, 65, 8, "obsidian");
  const mold = {
    v: 2, ox: 8, oy: 64, oz: 8, axis: "x", front: 1, pool: { key: "qa", sources: [src], count: 1 },
    steps: [{ t: "cast", u: 1, v: 0, cool: { u: 1, v: 1 } }], i: 0, sub: 0, wet: 0, pit: 0,
    scooped: [], placed: [], fireTries: 0, lit: false, scoopFails: {},
  };
  const { bot, ev } = makeBot(w, [0.5, 60, 0.5]);
  const state = { _lavaMold: mold };
  const timeout = async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
  const beat = async () => {
    ev.gotos.length = 0;
    const res = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
    return { res, goto: ev.gotos[0], idle: state._lavaMoldIdle?.n, churn: state._moldStanceChurn, banned: Number(state._moldSiteBans?.["8,64,8"]) > Date.now(), site: !!state._lavaMold };
  };
  return { bot, state, beat };
}

test("[QA-4] stanceChurn <=6 guard vs m2b14 escalation, no-progress/prep strictness and evac priority", async () => {
  for (const progress of ["wall", "obsidian"]) {
    const r = castRunner(progress);
    assert.equal(I.moldActiveProgress(r.bot, r.state._lavaMold), true, `4A ${progress}: active progress true`);
    for (let i = 1; i <= 6; i += 1) {
      const b = await r.beat();
      assert.equal(b.banned, false, `4A ${progress} beat ${i}: progressed form protected`);
      assert.match(String(b.res.message || ""), /rotating a local stance/, `4A ${progress} beat ${i}: rotation message`);
      assert.equal(b.churn?.n, i, `4A ${progress} beat ${i}: churn counter ${b.churn?.n}`);
    }
    const b7 = await r.beat();
    assert.equal(b7.churn, undefined, `4A ${progress} beat 7: churn exhausted after exactly 6 rotations`);
    assert.equal(b7.idle, 1, `4A ${progress} beat 7: falls through to m2b14 idle escalation (idle=1)`);
    assert.equal(b7.banned, false, `4A ${progress} beat 7: first idle strike preserves site`);
    const b8 = await r.beat();
    assert.equal(b8.churn, undefined, `4A ${progress} beat 8: churn stays exhausted, no infinite re-arm: ${JSON.stringify(b8.churn)}`);
    const b9 = await r.beat();
    assert.equal(b9.banned, true, `4A ${progress}: m2b14 escalation bans the stuck site (no endless loop)`);
    assert.equal(b9.site, false, `4A ${progress}: mold dropped after site ban`);
  }
  {
    const r = castRunner("none");
    assert.equal(I.moldActiveProgress(r.bot, r.state._lavaMold), false, "4B no progress");
    const b1 = await r.beat();
    assert.equal(b1.churn, undefined, `4B no-progress non-prep must not get stanceChurn leniency: ${JSON.stringify(b1.churn)}`);
    assert.equal(b1.idle, 1, "4B no-progress timeout strike 1: idle=1");
    assert.equal(b1.banned, false, "4B strike 1 preserves site");
    const b2 = await r.beat();
    assert.equal(b2.banned, true, "4B 2nd timeout bans the stuck site (m2b14 QA-2 threshold 2)");
    assert.equal(b2.site, false, "4B mold dropped after site ban");
  }
  {
    const w = makeWorld({ min: 0, max: 31, groundY: 63 });
    const mold = createMoldState({ ox: 8, oy: 64, oz: 8, axis: "x", front: 1 }, { key: "qa", sources: [{ x: 9, y: 63, z: 8 }] });
    mold.steps = [{ t: "prep" }];
    mold.grade = { v: 1, digs: [{ x: 9, y: 63, z: 8 }], fills: [], cost: 0, naturalWall: 0 };
    const { bot, ev } = makeBot(w, [24.5, 64, 24.5]);
    const state = { _lavaMold: mold };
    const timeout = async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
    const beat = async () => {
      const res = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout }), {});
      return { res, idle: state._lavaMoldIdle?.n, churn: state._moldStanceChurn, banned: Number(state._moldSiteBans?.["8,64,8"]) > Date.now() };
    };
    const p1 = await beat();
    assert.equal(p1.churn, undefined, "4B prep step never arms stanceChurn");
    assert.equal(p1.idle, 1, "4B prep timeout strike 1: idle=1");
    assert.equal(p1.banned, false, "4B prep strike 1 preserved");
    const p2 = await beat();
    assert.equal(p2.banned, true, "4B prep 2nd timeout bans without progress (m2b14 QA-2 threshold 2)");
  }
  {
    const evacCases = [
      { name: "lava-contact", lava: true, health: 20, state: () => ({}), expectedHealth: 20 },
      { name: "hp<=14", lava: false, health: 14, state: () => ({}), expectedHealth: 14 },
      { name: "drop>=4", lava: false, health: 16, state: () => ({ _lavaMoldHpStart: 20 }), expectedHealth: 16 },
    ];
    for (const c of evacCases) {
      const w = makeWorld({ min: 0, max: 15, groundY: 62 });
      if (c.lava) setB(w, 8, 63, 8, "lava");
      const mold = createMoldState({ ox: 8, oy: 64, oz: 8, axis: "x", front: 1 }, { key: "qa", sources: [] });
      const { bot, ev } = makeBot(w, [8.5, 63, 8.5]);
      bot.health = c.health;
      const state = { _lavaMold: mold, ...c.state() };
      const timeout = async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
      const res = await executeLavaMoldStep(bot, makeCtx(bot, ev, { state, action: timeout, teleport: true }), {});
      assert.equal(res.ok, true, `4B ${c.name}: evacuation result ${JSON.stringify(res)}`);
      assert.match(String(res.message || ""), /evacuated to dry stance/, `4B ${c.name}: moldLavaEvacuate has priority over churn`);
      assert.equal(bot.health, c.expectedHealth, `4B ${c.name}: health preserved`);
    }
  }
});

test("[QA-5] immutable git audit 20883e7..cc531cd, frozen/test invariants, hygiene and warnings", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "20883e7", "cc531cd", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  const byPath = Object.fromEntries(rows.map(([add, del, path]) => [path, { add: Number(add), del: Number(del) }]));
  assert.deepEqual(Object.keys(byPath), ["agent/src/stages/overworld/lava-mold.js"], "20883e7..cc531cd touches only lava-mold.js in agent/src");
  const lm = byPath["agent/src/stages/overworld/lava-mold.js"];
  assert.ok(lm.add > 0 && lm.add - lm.del <= 55, `lava-mold net <= +55: +${lm.add}/-${lm.del}`);
  assert.equal(rows.length, 1, "all other agent/src files = 0 diff");
  assert.equal(git("diff", "--name-only", "20883e7", "cc531cd", "--", "agent/test/").trim(), "", "agent/test/ unchanged in 20883e7..cc531cd");
  const commitFiles = git("show", "--name-only", "--format=", "cc531cd").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/stages/overworld/lava-mold.js"], "cc531cd touches only lava-mold.js src");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "cc531cd", "--", ...frozen).trim(), "", "frozen 875ed33..cc531cd = 0");
  assert.equal(git("diff", "20883e7", "cc531cd", "--", ...frozen).trim(), "", "frozen 20883e7..cc531cd = 0");
  const added = git("diff", "20883e7", "cc531cd", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals in 20883e7..cc531cd");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added x/y/z coordinate literals");
  assert.equal(git("diff", "--check", "20883e7", "cc531cd").trim(), "", "git diff --check clean for immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  assert.equal(/git\(\s*"diff"\s*,\s*"cc531cd"\s*\)/.test(self), false, "no one-arg floating git diff in test");
  const HEAD_TOKEN = "HE" + "AD";
  assert.equal(self.includes(`"${HEAD_TOKEN}"`), false, "no floating HEAD reference in test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
