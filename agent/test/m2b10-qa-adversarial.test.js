// m2b10 independent adversarial QA for commit e0fe466 (lava-mold.js).
// Read-only against agent/src; synthetic worlds and the real engine source.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { Vec3 } from "vec3";
import {
  executeLavaMoldStep,
  MOLD_LAVA_EDGE_BAN_MS,
  MOLD_INTERIOR_UV,
  MOLD_RING_UV,
} from "../src/stages/overworld/lava-mold.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const telemetry = { maxGotosPerBeat: 0, ironWear: 0, digs: 0, equips: 0, placements: [] };

const SRC = fs.readFileSync(new URL("../src/stages/overworld/lava-mold.js", import.meta.url), "utf8");
const INTERNAL = new Function(
  "Vec3",
  "liveExecuteAction",
  "isLavaSource",
  SRC.replace(/^import .*$/gm, "").replace(/\bexport\s+/g, "") +
    `\nreturn { moldLavaEdgeUnsafe, moldLocalPathSafe, moldManualLocalStep, moldLavaEvacuate, moldInLavaContact, moldDryShoreStands, moldGoto, moldEvacCellSafe, moldProtectedAuxCell, moldCellAt, MOLD_LAVA_EDGE_BAN_MS };`
)(Vec3, async () => ({ ok: false, message: "no live action" }), () => false);

const AIR = { name: "air", boundingBox: "empty" };
const STONE = { name: "stone", boundingBox: "block" };
const LAVA = { name: "lava", boundingBox: "empty" };
const FLOW = { name: "minecraft:flowing_lava", boundingBox: "empty" };
const WATER = { name: "water", boundingBox: "empty" };
const K = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;

function platformMap(gy, x0, x1, z0, z1) {
  const map = new Map();
  for (let x = x0; x <= x1; x += 1) for (let z = z0; z <= z1; z += 1) map.set(K(x, gy, z), STONE);
  return map;
}

function makeBot({ map, pos = [0.5, 64, 0.5], health = 20 }) {
  const ev = { controls: [], looks: 0, sleeps: [], gotos: [], locks: [], equips: [], digs: [], placements: [] };
  const ironPick = { name: "iron_pickaxe", count: 1, durabilityUsed: 0 };
  const bot = {
    entity: { position: new Vec3(...pos), isInLava: false },
    health,
    food: 20,
    _toolLock: false,
    controls: { forward: false, jump: false },
    pathfinder: { goal: null, calls: [], setGoal(g) { this.calls.push(g); this.goal = g; } },
    setControlState(k, v) { this.controls[k] = !!v; ev.controls.push([k, !!v]); },
    lookAt: async (pt) => { bot._lookAt = pt; ev.looks += 1; },
    blockAt: (p) => map.get(K(p.x, p.y, p.z)) || AIR,
    findBlocks: () => [],
    findBlock: () => null,
    inventory: { slots: [ironPick], items() { return this.slots; }, count(n) { return n === "iron_pickaxe" ? 1 : 0; } },
    equip: async (it) => {
      const nm = it?.name || it;
      ev.equips.push(nm);
      telemetry.equips += 1;
      if (nm === "iron_pickaxe") ironPick.durabilityUsed += 1;
      telemetry.ironWear = Math.max(telemetry.ironWear, ironPick.durabilityUsed);
      return true;
    },
    dig: async (b) => { ev.digs.push(b); telemetry.digs += 1; return true; },
    placeBlock: async () => { ev.placements.push(1); telemetry.placements.push(1); return true; },
  };
  return { bot, map, ev, ironPick };
}

function evacCtx(bot, ev, { inSleep = false, gotoMove = true } = {}) {
  return {
    state: {},
    log: () => {},
    gotoBudget: { count: 0, max: 2 },
    moldSleep: async (ms) => {
      ev.sleeps.push(ms);
      ev.locks.push({ k: "sleep", lock: bot._toolLock });
      if (inSleep && bot.controls.forward && bot._lookAt) {
        bot.entity.position.set(Number(bot._lookAt.x), Number(bot.entity.position.y), Number(bot._lookAt.z));
      }
    },
    executeAction: async (b, a) => {
      ev.gotos.push(a);
      ev.locks.push({ k: "goto", lock: b._toolLock });
      if (!gotoMove) return { ok: false, message: "blocked" };
      b.entity.position.set(a.x, a.y, a.z);
      return { ok: true };
    },
  };
}

describe("m2b10-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] edge proximity guard rejects open lava dy 0/+1, cliffs over lava, blocks transitions and bans edge stands 65s", async () => {
  const map = platformMap(63, -6, 8, -6, 8);
  const { bot } = makeBot({ map });
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, 0, 64, 0), false, "dry interior cell is edge-safe");
  map.set(K(1, 64, 0), LAVA);
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, 0, 64, 0), true, "open lava at dy=0 rejected");
  map.delete(K(1, 64, 0));
  map.set(K(1, 65, 0), FLOW);
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, 0, 64, 0), true, "flowing_lava at dy=+1 rejected");
  map.delete(K(1, 65, 0));
  for (const y of [63, 62, 61]) map.delete(K(1, y, 0));
  map.set(K(1, 60, 0), LAVA);
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, 0, 64, 0), true, "cliff drop over lava rejected");
  for (const y of [63, 62, 61]) map.set(K(1, y, 0), STONE);
  map.delete(K(1, 60, 0));
  map.set(K(3, 64, 0), LAVA);
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, 0, 64, 0), false, "lava 3 blocks away is outside proximity radius");

  const w2 = platformMap(63, -6, 8, -6, 8);
  const c2 = makeBot({ map: w2 });
  const dest = { x: 3.5, y: 64, z: 0.5 };
  assert.equal(INTERNAL.moldLocalPathSafe(c2.bot, dest), true, "clean transition path accepted");
  w2.set(K(1, 64, 1), LAVA);
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(c2.bot, 3, 64, 0), false, "destination itself is edge-safe");
  assert.equal(INTERNAL.moldLocalPathSafe(c2.bot, dest), false, "intermediate cell near lava rejected");
  const mres = await INTERNAL.moldManualLocalStep(
    c2.bot,
    { moldSleep: async (ms) => { c2.ev.sleeps.push(ms); } },
    dest
  );
  assert.equal(mres.ok, false, "manual local step refuses edge-hugging route");
  assert.match(String(mres.why), /local step unsafe/);
  assert.equal(c2.ev.controls.length, 0, "no movement controls issued on unsafe route");
  assert.equal(c2.ev.looks, 0, "no look issued on unsafe route");
  assert.equal(c2.ev.sleeps.length, 0, "no pulse issued on unsafe route");

  const w3 = platformMap(63, -6, 8, -6, 8);
  const c3 = makeBot({ map: w3 });
  w3.set(K(1, 65, 1), FLOW);
  assert.equal(INTERNAL.moldLocalPathSafe(c3.bot, dest), false, "dy+1 flowing_lava intermediate rejected");

  const w4 = platformMap(63, -6, 8, -6, 8);
  w4.set(K(1, 64, 0), LAVA);
  const c4 = makeBot({ map: w4, pos: [0.5, 64, 0.5] });
  const state4 = {};
  const t0 = Date.now();
  const stands = INTERNAL.moldDryShoreStands(c4.bot, [{ x: 1, y: 64, z: 0 }], state4);
  assert.equal(stands.some((s) => s.x === 0 && s.y === 64 && s.z === 0), false, "active edge stand excluded from shore stands");
  assert.ok(stands.length > 0, "safe dry shore stands still offered");
  assert.ok(stands.every((s) => !INTERNAL.moldLavaEdgeUnsafe(c4.bot, s.x, s.y, s.z)), "every offered shore stand is edge-safe");
  const until4 = Number(state4._lavaScoopBan?.["stand:0,64,0"]);
  assert.ok(until4 > t0 + 63000 && until4 <= t0 + 66000, `active edge stand banned ~65s: ${until4 - t0}`);

  const w5 = platformMap(63, -6, 8, -6, 8);
  w5.set(K(2, 64, 0), LAVA);
  const c5 = makeBot({ map: w5, pos: [0.5, 64, 0.5] });
  const state5 = {};
  let goto5 = 0;
  const r5 = await INTERNAL.moldGoto(
    c5.bot,
    { state: state5, gotoBudget: { count: 0, max: 2 }, executeAction: async () => { goto5 += 1; return { ok: true }; } },
    { x: 1.5, y: 64, z: 0.5, kind: "shore", shoreKey: "1,64,0", range: 0.5, tol: 0.6 },
    { moved: false }
  );
  assert.equal(r5.reason, "lava-edge", "edge shore destination rejected");
  assert.equal(goto5, 0, "no pathfinder goto issued to an edge shore");
  const until5 = Number(state5._lavaScoopBan?.["stand:1,64,0"]);
  assert.ok(until5 > Date.now() + 63000 && until5 <= Date.now() + 66000, "edge shore stance banned ~65s");

  const state6 = {};
  const r6 = await INTERNAL.moldGoto(
    c5.bot,
    { state: state6, gotoBudget: { count: 0, max: 2 }, executeAction: async () => { goto5 += 1; return { ok: true }; } },
    { x: 1.5, y: 64, z: 0.5, kind: "evac", range: 0.5, tol: 0.6 },
    { moved: false }
  );
  assert.equal(r6.reason, "lava-edge", "edge evac destination rejected");
  const until6 = Number(state6._lavaScoopBan?.["workstand:1,64,0"]);
  assert.ok(until6 > Date.now() + 63000 && until6 <= Date.now() + 66000, "edge non-shore stand banned ~65s");
  assert.equal(MOLD_LAVA_EDGE_BAN_MS, 65000, "exported edge ban TTL is 65s");
});

test("[QA-2] #19K at 107,62,186: timeout/superseded/no-path clear goal and forward/jump, return lava-edge", async () => {
  const modes = [
    ["timeout", async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" })],
    ["superseded", async () => { throw new Error("goal superseded"); }],
    ["no-path", async () => { throw new Error("no path"); }],
  ];
  for (const [name, action] of modes) {
    const map = platformMap(61, 100, 115, 180, 195);
    map.set(K(107, 62, 187), LAVA);
    const { bot } = makeBot({ map, pos: [107.5, 62, 186.5] });
    assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, 107.5, 62, 186.5), true, `${name}: edge detected at 107,62,186`);
    const state = {};
    const actions = [];
    const ctx = { state, gotoBudget: { count: 0, max: 2 }, executeAction: async (b, a) => { actions.push(a); return action(b, a); } };
    bot.controls.forward = true;
    bot.controls.jump = true;
    bot.pathfinder.goal = { active: true };
    const stance = { x: 103.5, y: 62, z: 186.5, kind: "shore", shoreKey: "103,62,186", srcKey: "107,61,186", range: 0.5, tol: 0.6 };
    const res = await INTERNAL.moldGoto(bot, ctx, stance, { moved: false });
    assert.equal(res.ok, false, `${name}: goto refused`);
    assert.equal(res.deferred, true, `${name}: deferred result`);
    assert.equal(res.reason, "lava-edge", `${name}: lava-edge reason`);
    assert.equal(res.timeout, name === "timeout", `${name}: timeout flag`);
    assert.deepEqual(bot.pathfinder.calls, [null], `${name}: pathfinder.setGoal(null) called`);
    assert.equal(bot.pathfinder.goal, null, `${name}: goal cleared`);
    assert.equal(bot.controls.forward, false, `${name}: forward control reset`);
    assert.equal(bot.controls.jump, false, `${name}: jump control reset`);
    assert.equal(actions.length, 1, `${name}: single goto attempt`);
    assert.equal(actions[0].type, "goto");
    const until = Number(state._lavaScoopBan?.["stand:103,62,186"]);
    assert.ok(until > Date.now() + 63000 && until <= Date.now() + 66000, `${name}: edge stand banned ~65s`);
  }

  const map2 = platformMap(61, 100, 115, 180, 195);
  const { bot: b2 } = makeBot({ map: map2, pos: [107.5, 62, 186.5] });
  b2.entity.isInLava = true;
  b2.controls.forward = true;
  b2.controls.jump = true;
  b2.pathfinder.goal = { active: true };
  const st2 = {};
  const r2 = await INTERNAL.moldGoto(
    b2,
    { state: st2, gotoBudget: { count: 0, max: 2 }, executeAction: async () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }) },
    { x: 103.5, y: 62, z: 186.5, kind: "shore", shoreKey: "103,62,186", srcKey: "107,61,186", range: 0.5, tol: 0.6 },
    { moved: false }
  );
  assert.equal(r2.reason, "lava-edge", "in-lava timeout returns lava-edge");
  assert.deepEqual(b2.pathfinder.calls, [null], "in-lava timeout clears pathfinder goal");
  assert.equal(b2.controls.forward, false, "in-lava timeout resets forward");
  assert.equal(b2.controls.jump, false, "in-lava timeout resets jump");
});

test("[QA-3] moldLavaEvacuate: lava contact, hp<=14 and drop>=4 move to a safe dry stance, hold _toolLock, no re-entry", async () => {
  {
    const map = platformMap(63, -8, 8, -8, 8);
    map.set(K(0, 64, 0), LAVA);
    const { bot, ev, ironPick } = makeBot({ map, pos: [0.5, 64, 0.5] });
    const ctx = evacCtx(bot, ev, { inSleep: true });
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(res?.ok, true, `contact evac ok: ${res?.message}`);
    assert.match(String(res?.message || ""), /evacuated/i, "contact evac message");
    const p = bot.entity.position;
    assert.equal(INTERNAL.moldInLavaContact(bot), false, "escaped lava contact");
    assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, p.x, p.y, p.z), false, "evac stance is not a lava edge");
    assert.equal(INTERNAL.moldEvacCellSafe(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), true, "evac stance is safe dry scout cell");
    assert.notEqual(K(p.x, p.y, p.z), "0,64,0", "did not stay in the lava cell");
    assert.ok(ev.sleeps.length >= 1, "manual evacuation pulsed forward");
    assert.ok(ev.locks.length >= 1 && ev.locks.every((l) => l.lock === true), "_toolLock held during evacuation");
    assert.equal(ev.gotos.length, 0, "manual evacuation needed no pathfinder goto");
    assert.equal(bot._toolLock, false, "_toolLock restored after evacuation");
    assert.equal(ironPick.durabilityUsed, 0, "no iron pickaxe wear during evacuation");
    assert.equal(ev.digs.length, 0, "no dig during evacuation");
    assert.equal(ev.equips.length, 0, "no equip during evacuation");
    telemetry.maxGotosPerBeat = Math.max(telemetry.maxGotosPerBeat, ctx.gotoBudget.count);

    map.set(K(0, 64, 0), WATER);
    bot.entity.isInLava = false;
    const res2 = await INTERNAL.moldLavaEvacuate(bot, evacCtx(bot, ev, { inSleep: true }), { moved: false });
    assert.equal(res2?.ok, true, "post-douse evacuation remains possible");
    const p2 = bot.entity.position;
    assert.equal(INTERNAL.moldInLavaContact(bot), false, "no re-entry after 0.8s douse");
    assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, p2.x, p2.y, p2.z), false, "post-douse stance not at a lava edge");
    assert.equal(INTERNAL.moldEvacCellSafe(bot, Math.floor(p2.x), Math.floor(p2.y), Math.floor(p2.z)), true, "post-douse stance still dry and non-adjacent");
  }
  {
    const map = platformMap(63, -8, 8, -8, 8);
    map.set(K(0, 64, 0), LAVA);
    const { bot, ev, ironPick } = makeBot({ map, pos: [0.5, 64, 0.5] });
    bot._toolLock = true;
    const ctx = evacCtx(bot, ev, { inSleep: false, gotoMove: true });
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(res?.ok, true, `goto-fallback evac ok: ${res?.message}`);
    assert.match(String(res?.message || ""), /evacuated/i, "goto fallback evac message");
    assert.equal(ev.gotos.length, 1, "one goto fallback issued");
    assert.equal(ev.locks.find((l) => l.k === "goto")?.lock, true, "_toolLock held during goto fallback");
    assert.equal(ctx.gotoBudget.count, 1, "goto fallback spent one goto");
    assert.ok(ctx.gotoBudget.count <= 2, "evac stays within per-beat goto budget");
    assert.equal(bot._toolLock, true, "pre-existing _toolLock restored");
    assert.equal(ironPick.durabilityUsed, 0, "goto evac leaves iron pickaxe unworn");
    telemetry.maxGotosPerBeat = Math.max(telemetry.maxGotosPerBeat, ctx.gotoBudget.count);
  }
  {
    const map = platformMap(63, -8, 8, -8, 8);
    const { bot, ev, ironPick } = makeBot({ map, pos: [0.5, 64, 0.5], health: 14 });
    const ctx = evacCtx(bot, ev, { inSleep: true });
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(res?.ok, true, `low-hp evac ok: ${res?.message}`);
    assert.match(String(res?.message || ""), /evacuated/i, "hp<=14 triggers evacuation without lava contact");
    assert.equal(bot.health, 14, "health unchanged");
    const p = bot.entity.position;
    assert.notEqual(K(p.x, p.y, p.z), "0,64,0", "hp<=14 evacuated away from the starting cell");
    assert.equal(INTERNAL.moldEvacCellSafe(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), true, "hp<=14 destination safe dry");
    assert.equal(INTERNAL.moldInLavaContact(bot), false, "no lava contact after low-hp evac");
    assert.equal(ironPick.durabilityUsed, 0, "low-hp evac leaves iron pickaxe unworn");
  }
  {
    const map = platformMap(63, -8, 20, -8, 25);
    const { bot, ev } = makeBot({ map, pos: [0.5, 64, 0.5] });
    const mold = {
      v: 2, ox: 10, oy: 64, oz: 10, axis: "x", front: 1, pool: { key: "qa", sources: [], count: 0 },
      steps: [{ t: "prep" }, { t: "build", what: "stair" }, { t: "build", what: "wall" }, { t: "cast", u: 1, v: 0, cool: { u: 1, v: 1 } }, { t: "clean" }, { t: "ready" }, { t: "light" }],
      i: 4, sub: 0, wet: 0, pit: 0, scooped: [], placed: [], fireTries: 0, lit: false,
    };
    const orig = bot.blockAt;
    let dropped = false;
    bot.blockAt = (p) => {
      if (!dropped && Math.floor(p.x) === 11 && Math.floor(p.y) === 65 && Math.floor(p.z) === 10 && bot.health === 20) {
        dropped = true;
        bot.health = 16;
      }
      return orig(p);
    };
    const state = { _lavaMold: mold };
    const ctx = {
      state, log: () => {}, gotoBudget: { count: 0, max: 2 }, moldSleep: async () => {},
      executeAction: async (b, a) => { ev.gotos.push(a); b.entity.position.set(a.x, a.y, a.z); return { ok: true }; },
    };
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(dropped, true, "mid-step health drop simulated");
    assert.equal(bot.health, 16, "hp dropped by 4 during step");
    assert.match(String(res?.message || ""), /evacuated/i, "post-step drop>=4 evacuates");
    assert.equal(INTERNAL.moldInLavaContact(bot), false, "post-step evac ends without lava contact");
    assert.equal(ev.gotos.length, 1, "post-step evac moved away");
  }
  {
    const map = platformMap(63, -10, 30, -10, 30);
    map.set(K(9, 64, 13), LAVA);
    const { bot, ev } = makeBot({ map, pos: [0.5, 64, 0.5] });
    const mold = {
      v: 2, ox: 10, oy: 64, oz: 10, axis: "x", front: 1, pool: { key: "qa", sources: [], count: 0 },
      steps: [{ t: "cast", u: 1, v: 0, cool: { u: 1, v: 1 }, support: { u: 0, v: 0 } }],
      i: 0, sub: 0, wet: 0, pit: 0, scooped: [], placed: [], fireTries: 0, lit: false,
    };
    const state = { _lavaMold: mold };
    const ctx = {
      state, log: () => {}, gotoBudget: { count: 0, max: 2 }, moldSleep: async () => {},
      executeAction: async (b, a) => { ev.gotos.push(a); b.entity.position.set(a.x, a.y, a.z); if (b.health === 20) b.health = 16; return { ok: true }; },
    };
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(bot.health, 16, "early-return step took 4 damage");
    const p = bot.entity.position;
    const msg = String(res?.message || "");
    assert.match(msg, /evacuated/i, `drop>=4 during an early-return pending step must evacuate, got: ${msg}`);
    assert.equal(INTERNAL.moldLavaEdgeUnsafe(bot, p.x, p.y, p.z), false, "bot must not be left at a lava edge after damage");
  }
});

test("[QA-4] trace and budget: path/manual guards block hazards, gotoBudget<=2, iron_pickaxe wear 0", async () => {
  const w = platformMap(63, -8, 12, -8, 12);
  const c = makeBot({ map: w, pos: [0.5, 64, 0.5] });
  const dest = { x: 3.5, y: 64, z: 0.5 };
  assert.equal(INTERNAL.moldLocalPathSafe(c.bot, dest), true, "clean path accepted");
  w.set(K(1, 64, 1), LAVA);
  assert.equal(INTERNAL.moldLavaEdgeUnsafe(c.bot, 3, 64, 0), false, "destination safe while intermediate is not");
  assert.equal(INTERNAL.moldLocalPathSafe(c.bot, dest), false, "lava-adjacent intermediate blocked");
  const m1 = await INTERNAL.moldManualLocalStep(c.bot, { moldSleep: async (ms) => { c.ev.sleeps.push(ms); } }, dest);
  assert.equal(m1.ok, false, "manual step blocked");
  assert.match(String(m1.why), /unsafe/);
  assert.equal(c.ev.controls.length, 0, "blocked manual step issues no controls");
  assert.equal(c.ev.looks, 0, "blocked manual step issues no look");
  assert.equal(c.ev.sleeps.length, 0, "blocked manual step issues no pulse");

  const w2 = platformMap(63, -8, 12, -8, 12);
  w2.set(K(1, 65, 1), FLOW);
  const c2 = makeBot({ map: w2, pos: [0.5, 64, 0.5] });
  assert.equal(INTERNAL.moldLocalPathSafe(c2.bot, dest), false, "dy+1 flowing_lava intermediate blocked");

  const w3 = platformMap(63, -8, 12, -8, 12);
  for (const y of [63, 62]) w3.delete(K(1, y, 1));
  w3.set(K(1, 61, 1), LAVA);
  const c3 = makeBot({ map: w3, pos: [0.5, 64, 0.5] });
  assert.equal(INTERNAL.moldLocalPathSafe(c3.bot, dest), false, "cliff-over-lava intermediate blocked");

  const w4 = platformMap(63, -8, 12, -8, 12);
  const c4 = makeBot({ map: w4, pos: [0.5, 64, 0.5] });
  const ctx4 = {
    moldSleep: async (ms) => {
      c4.ev.sleeps.push(ms);
      if (c4.bot.controls.forward && c4.bot._lookAt) {
        c4.bot.entity.position.set(c4.bot._lookAt.x, c4.bot.entity.position.y, c4.bot._lookAt.z);
      }
    },
  };
  const m4 = await INTERNAL.moldManualLocalStep(c4.bot, ctx4, dest);
  assert.equal(m4.ok, true, "clean manual step accepted");
  assert.ok(Math.abs(c4.bot.entity.position.x - 3.5) < 0.05, "clean manual step moved to stance");

  const w5 = platformMap(63, -8, 12, -8, 12);
  const c5 = makeBot({ map: w5, pos: [0.5, 64, 0.5] });
  let actionCalls = 0;
  const gctx = {
    state: {},
    gotoBudget: { count: 0, max: 2 },
    executeAction: async () => { actionCalls += 1; return { ok: false, message: "blocked route" }; },
  };
  const far = { x: 5.5, y: 64, z: 0.5, kind: "work", range: 0.75, tol: 0.8 };
  const r1 = await INTERNAL.moldGoto(c5.bot, gctx, far, { moved: false });
  assert.equal(r1.ok, false, "first blocked goto refused");
  assert.equal(gctx.gotoBudget.count, 1, "first goto spends 1");
  const r2 = await INTERNAL.moldGoto(c5.bot, gctx, far, { moved: false });
  assert.equal(r2.ok, false, "second blocked goto refused");
  assert.equal(gctx.gotoBudget.count, 2, "second goto spends 2");
  const r3 = await INTERNAL.moldGoto(c5.bot, gctx, far, { moved: false });
  assert.equal(r3.reason, "goto-budget", "third goto in the same beat is refused by budget");
  assert.equal(gctx.gotoBudget.count, 2, "budget never exceeds 2 in a beat");
  assert.equal(actionCalls, 2, "no action issued after budget exhaustion");
  telemetry.maxGotosPerBeat = Math.max(telemetry.maxGotosPerBeat, gctx.gotoBudget.count);

  const w6 = platformMap(63, -8, 8, -8, 8);
  w6.set(K(0, 64, 0), LAVA);
  const c6 = makeBot({ map: w6, pos: [0.5, 64, 0.5] });
  const ctx6 = evacCtx(c6.bot, c6.ev, { inSleep: false, gotoMove: true });
  const r6 = await executeLavaMoldStep(c6.bot, ctx6, { sleep: async () => {} });
  assert.equal(r6?.ok, true, `evac step ok: ${r6?.message}`);
  assert.ok(ctx6.gotoBudget.count <= 2, "evac remains within gotoBudget<=2");
  assert.equal(c6.ironPick.durabilityUsed, 0, "iron_pickaxe wear === 0");
  assert.equal(c6.ev.digs.length, 0, "no dig during evac");
  assert.equal(c6.ev.equips.length, 0, "no equip during evac");
  telemetry.maxGotosPerBeat = Math.max(telemetry.maxGotosPerBeat, ctx6.gotoBudget.count);
});

test("[QA-5] invariants and hygiene: warnings 0, protected aux 0, frozen/coord/commit checks, m2m-mold intact", () => {
  const geom = { ox: 0, oy: 0, oz: 0, axis: "x", front: 1 };
  const protectedKeys = new Set([...MOLD_RING_UV, ...MOLD_INTERIOR_UV].map(([u, v]) => `${u},${v}`));
  for (const [u, v] of [...MOLD_RING_UV, ...MOLD_INTERIOR_UV]) {
    assert.equal(INTERNAL.moldProtectedAuxCell(geom, INTERNAL.moldCellAt(geom, u, v, 0)), true, `w=0 cell ${u},${v} protected`);
    assert.equal(INTERNAL.moldProtectedAuxCell(geom, INTERNAL.moldCellAt(geom, u, v, 1)), false, `w=1 cell ${u},${v} not protected`);
  }
  assert.equal(
    telemetry.placements.filter((p) => protectedKeys.has(`${p.x},${p.y},${p.z}`)).length,
    0,
    "0 aux blocks placed in POUR_SET/INTERIOR_SET/WATER_CHANNEL"
  );
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const only = git("diff", "--name-only", "5e2e675", "e0fe466", "--", "agent/src/").trim().split("\n");
  assert.deepEqual(only, ["agent/src/stages/overworld/lava-mold.js"], "5e2e675..e0fe466 touches only lava-mold.js");
  const num = git("diff", "--numstat", "5e2e675", "e0fe466", "--", "agent/src/stages/overworld/lava-mold.js").trim().split("\t").map(Number);
  assert.equal(num[0], 54, "lava-mold added lines");
  assert.equal(num[1], 9, "lava-mold deleted lines");
  assert.ok(num[0] - num[1] <= 45, `lava-mold net <= +45: ${num[0] - num[1]}`);
  assert.equal(git("diff", "--name-only", "5e2e675", "e0fe466", "--", "agent/src/stages/overworld/portal.js").trim(), "", "portal.js = 0 lines in 5e2e675..e0fe466");
  assert.equal(git("diff", "--name-only", "5e2e675", "e0fe466", "--", "agent/test/").trim(), "", "e0fe466 did not modify existing tests");
  assert.equal(git("diff", "--name-only", "5e2e675", "e0fe466", "--", "agent/test/m2m-mold.test.js").trim(), "", "m2m-mold test unchanged by e0fe466");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "e0fe466", "--", ...frozen).trim(), "", "frozen 875ed33..e0fe466 = 0");
  assert.equal(git("diff", "e0fe466", "HEAD", "--", "agent/src/").trim(), "", "agent/src untouched vs e0fe466");
  const commitSrc = git("show", "--name-only", "--format=", "e0fe466").trim().split("\n").filter((f) => f.startsWith("agent/src/"));
  assert.deepEqual(commitSrc, ["agent/src/stages/overworld/lava-mold.js"], "e0fe466 touches only lava-mold src");
  const diffSrc = git("diff", "5e2e675", "e0fe466", "--", "agent/src/");
  const added = diffSrc.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 hardcoded x,y,z literals in 5e2e675..e0fe466");
  assert.equal(added.filter((l) => /\b(placeBlock|moldPlaceSolid|moldPlaceScoopScaffold|setBlockStateId)\b/.test(l)).length, 0, "0 placement primitives added by m2b10");
  assert.equal(git("diff", "--check", "5e2e675", "e0fe466").trim(), "", "git diff --check clean for e0fe466 range");
  assert.ok(telemetry.maxGotosPerBeat <= 2, `gotoBudget <= 2 per beat: ${telemetry.maxGotosPerBeat}`);
  assert.equal(telemetry.ironWear, 0, "iron_pickaxe wear === 0 telemetry");
  assert.equal(telemetry.digs, 0, "0 digs telemetry");
  assert.equal(telemetry.equips, 0, "0 equips telemetry");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning must be 0: ${warnings.join(",")}`);
}); });
