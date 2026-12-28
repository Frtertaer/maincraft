// m2s-2-qa isolated adversarial suite for pinned range 889bf38..dfcc618 (TEMP_SAME_FAMILY_QA)
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setImmediate as flush } from "node:timers/promises";
import zlib from "node:zlib";
import { Vec3 } from "vec3";
const requireFromTest = createRequire(import.meta.url);
const WorldF = requireFromTest("prismarine-world"), ChunkF = requireFromTest("prismarine-chunk"), RegistryF = requireFromTest("prismarine-registry"), NBT = requireFromTest("prismarine-nbt");
const registry = RegistryF("1.21.1"), Chunk = ChunkF(registry), World = WorldF(registry);
const rootUrl = new URL("../../", import.meta.url), rootDir = fileURLToPath(rootUrl), netherRel = "agent/src/stages/nether/", netherDir = path.join(rootDir, netherRel), travelPath = path.join(netherDir, "travel.js"), tunnelPath = path.join(netherDir, "tunnel-escape.js");
const readText = (f) => readFileSync(f, "utf8");
const eq = assert.deepStrictEqual;
const ok = (v, m) => assert.ok(v, m);
const K = (x, y, z) => `${x},${y},${z}`;
const V = (x, y, z) => new Vec3(x, y, z);
const countLines = (s) => s.split("\n").length - (s.endsWith("\n") ? 1 : 0);
const git = (...args) => execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const PB = (name) => ({ name, boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|nether_portal|water|flowing_water)$/.test(name) ? "empty" : "block" });
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|nether_portal)$/;
const HAZ_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|gravel|sand|red_sand|suspicious_gravel|suspicious_sand|nether_portal|bedrock|barrier)$/;
async function loadLive(file, mutate = null, expose = "") {
  const src = readText(file);
  const source = (mutate ? mutate(src) : src) + (expose ? `\n${expose}` : "");
  const url = new URL(`${pathToFileURL(file).href}?qa_m2s2=${Date.now()}_${Math.floor(Math.random() * 1e6)}`).href;
  const hook = registerHooks({ load(id, context, next) { if (id !== url) return next(id, context); return { format: "module", source, shortCircuit: true }; } });
  try { return await import(url); } finally { hook.deregister(); }
}
async function matrix(cases) {
  const errs = [];
  for (const [label, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errs.push(`${label} -> ${e.message || e}`); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
const TR = await import(pathToFileURL(travelPath).href);
const TE = await import(pathToFileURL(tunnelPath).href);
function pick(name, slot, opts = {}) {
  if (opts.nbtDamage != null) return { name, slot, count: 1, nbt: { type: "compound", value: { Damage: { type: "int", value: opts.nbtDamage } } } };
  const max = name === "iron_pickaxe" ? 250 : 131;
  return { name, slot, count: 1, maxDurability: max, durabilityUsed: max - (opts.uses ?? max), used: 0 };
}
function mkBot(opts = {}) {
  const { blocks = new Map(), pos = [0.5, 64, 0.5], dim = "minecraft:the_nether", def = (x, y, z) => PB(y < 64 ? "stone" : "air"), items = [], held = null, equipMode = "ok", digMode = "ok", onDig = null, onGoal = null, findBlocks = () => [] } = opts;
  const bot = new EventEmitter();
  const st = { digs: [], equips: [], goals: [], ironHits: 0, wrongLock: 0 };
  const at = (x, y, z) => (blocks.has(K(x, y, z)) ? blocks.get(K(x, y, z)) : def(x, y, z));
  Object.assign(bot, {
    entity: { position: V(...pos), velocity: V(0, 0, 0), onGround: true, eyeHeight: 1.62, yaw: 0, pitch: 0 },
    game: { dimension: dim }, health: 20, food: 20, quickBarSlot: 0, heldItem: held, entities: {}, qa: st,
    inventory: { slots: [], items: () => items },
    blockAt(p) { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return { ...at(x, y, z), position: V(x, y, z) }; },
    findBlock: () => null, findBlocks: (o) => findBlocks(o),
    setControlState() {}, clearControlStates() {}, stopDigging() {}, async look() {}, async lookAt() {}, activateItem() {}, deactivateItem() {}, async attack() {},
    async equip(it) { st.equips.push(it); if (equipMode === "throw") throw new Error("equip boom"); if (equipMode === "silent") return true; bot.heldItem = it; return true; },
    async dig(block) {
      const p = [Math.floor(block.position.x), Math.floor(block.position.y), Math.floor(block.position.z)], h = bot.heldItem;
      st.digs.push({ p, held: h?.name || null, lock: bot._toolLock === true });
      if (h?.name === "iron_pickaxe") st.ironHits += 1;
      if (bot._toolLock !== true) st.wrongLock += 1;
      if (digMode === "throw") throw new Error("dig boom");
      if (onDig) onDig(p, bot, st);
      if (h && h.maxDurability != null) h.durabilityUsed = (h.durabilityUsed || 0) + 1;
      blocks.set(K(p[0], p[1], p[2]), PB("air"));
      return true;
    },
    pathfinder: {
      movements: { canDig: true }, goal: null,
      setGoal(goal) {
        this.goal = goal;
        if (!goal) return;
        st.goals.push(goal);
        queueMicrotask(() => { if (onGoal) onGoal(goal, bot, st); bot.emit("goal_reached", goal); });
      },
    },
  });
  return bot;
}
const rockDef = (x, y, z) => PB(y <= 65 ? "stone" : "air");
function corridorWorld(xs) {
  const m = new Map();
  for (const x of xs) { m.set(K(x, 64, 0), PB("air")); m.set(K(x, 65, 0), PB("air")); }
  return m;
}
function tunnelCellWorld(mut = null) {
  const m = new Map();
  m.set(K(1, 64, 0), PB("netherrack")); m.set(K(1, 65, 0), PB("netherrack")); m.set(K(1, 67, 0), PB("lava"));
  if (mut) mut(m);
  return m;
}
async function qa1a(api = TR) {
  const errs = [];
  const cases = [
    ["near d3=3.00", { radius: 3, stone: [[28, 64, 11], [29, 64, 10], [29, 64, 12], [30, 64, 11], [30, 64, 10], [30, 64, 12], [28, 64, 12]] }, (g) => {
      const range = Math.sqrt(g.rangeSq);
      ok(range <= 1.2 + 1e-9, `near GoalNear range must be <=1.2, got ${range}`);
      ok(g.rangeSq <= 1.44 + 1e-9, `near GoalNear rangeSq must be <=1.44, got ${g.rangeSq}`);
      eq([g.x, g.z], [28, 10], "near GoalNear target cell");
    }],
    ["far d3>=4.0", { radius: 5, stone: [] }, (g) => {
      const range = Math.sqrt(g.rangeSq);
      ok(Math.abs(range - 3) < 1e-9, `far GoalNear range must stay 3, got ${range}`);
      eq([g.x, g.z], [30, 11], "far GoalNear target cell");
    }],
  ];
  for (const [label, cfg, check] of cases) {
    try {
      const blocks = new Map();
      for (const [x, y, z] of cfg.stone) blocks.set(K(x, y, z), PB("stone"));
      const bot = mkBot({ blocks, pos: [25.5, 64, 10.5] });
      const ctx = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
      await api.scoutStep(bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: cfg.radius, timeoutMs: 6500 });
      const goals = bot.qa.goals;
      eq(goals.length, 1, `${label}: one real GoalNear`);
      ok(typeof goals[0].isEnd === "function" && Number.isFinite(goals[0].rangeSq), `${label}: real pathfinder GoalNear`);
      check(goals[0]);
    } catch (e) { errs.push(`${label} -> ${e.message || e}`); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa1b(api = TR) {
  const errs = [];
  for (const start of [0, 1]) {
    try {
      const blocks = corridorWorld([0, -1, -2, -3]);
      blocks.set(K(1, 64, 0), PB("netherrack")); blocks.set(K(1, 65, 0), PB("netherrack"));
      const bot = mkBot({ blocks, pos: [0.5, 64, 0.5], def: rockDef, items: [pick("iron_pickaxe", 1, { uses: 250 }), pick("stone_pickaxe", 2, { uses: 131 }), pick("stone_pickaxe", 3, { uses: 37 })], onGoal: (g, b) => { b.entity.position = b.entity.position.offset(-0.2, 0, 0); } });
      const state = {}, budget = { count: start, used: start, max: 2 }, ctx = { state, gotoBudget: budget, log: () => {} };
      const r = await api.scoutStep(bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: 18, timeoutMs: 6500 });
      const course = state._plannerScoutCourse;
      eq(r.reason, "tunnel-escape", `start=${start}: escalated to tunnelEscapeStep (${r.status}/${r.reason})`);
      ok(course.stuck >= 1, `start=${start}: stuck incremented (${course.stuck})`);
      ok(Number(course.zeroMoveBans?.["-3,64,0"]) > Date.now(), `start=${start}: zeroMove ban recorded`);
      ok(course.tunnelActive === true, `start=${start}: tunnel activated`);
      ok(budget.count <= 2 && budget.used <= 2, `start=${start}: gotoBudget per tick <=2 (count=${budget.count} used=${budget.used})`);
      ok(bot.qa.digs.length >= 1 && bot.qa.digs.every((d) => d.held === "stone_pickaxe"), `start=${start}: tunnel carved with stone pick`);
    } catch (e) { errs.push(`budget start=${start} -> ${e.message || e}`); }
  }
  try {
    const altMod = await loadLive(travelPath, null, "export { scoutBfsAlt };");
    const blocks = corridorWorld([0, -1, -2, -3]);
    const bot = mkBot({ blocks, def: rockDef });
    const cells = [{ x: 0, y: 64, z: 0 }, { x: -1, y: 64, z: 0 }, { x: -2, y: 64, z: 0 }, { x: -3, y: 64, z: 0 }], me = { x: 0.5, y: 64, z: 0.5 };
    eq(altMod.scoutBfsAlt(cells, bot, me, 4, false, null), { x: -2.5, y: 64, z: 0.5 }, "scoutBfsAlt picks far cell");
    eq(altMod.scoutBfsAlt(cells, bot, me, 4, false, { "-3,64,0": Date.now() + 45000 }), null, "scoutBfsAlt skips banned cell");
  } catch (e) { errs.push(`scoutBfsAlt ban -> ${e.message || e}`); }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa1c(api = TR, te = TE) {
  const errs = [];
  try {
    const blocks = corridorWorld([0, -1, -2, -3, -4, -5]);
    const bot = mkBot({ blocks, pos: [0.5, 64, 0.5], def: rockDef, items: [pick("stone_pickaxe", 2, { uses: 37 })], onGoal: (g, b) => { b.entity.position = V(Math.floor(g.x) + 0.5, g.y, Math.floor(g.z) + 0.5); } });
    const state = {}, ctx = { state, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
    const r = await api.scoutStep(bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: 18, timeoutMs: 6500, forcedRelocate: false });
    const course = state._plannerScoutCourse;
    eq(r.status, "acted", "side detour acted");
    ok(r.reason !== "tunnel-escape", "side detour must not tunnel: " + r.reason);
    eq(bot.qa.digs.length, 0, "side detour 0 digs");
    ok(course.tunnelActive !== true, "side detour tunnelActive not true");
    ok(course.tunnelOrigin === undefined, "side detour tunnelOrigin unset");
  } catch (e) { errs.push(`nether side detour -> ${e.message || e}`); }
  try {
    const blocks = new Map();
    const bot = mkBot({ blocks, pos: [0.5, 64, 0.5], dim: "minecraft:overworld", onGoal: (g, b) => { b.entity.position = V(Math.floor(g.x) + 0.5, g.y, Math.floor(g.z) + 0.5); } });
    const state = {}, ctx = { state, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
    let tunnelGotos = 0;
    const r = await api.scoutStep(bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: 18, timeoutMs: 6500, forcedRelocate: true });
    const course2 = { slot: 0, ring: 0, tunnelActive: true };
    const out = await te.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 0, y: 64, z: 0 }], exhausted: true }, course: course2, forcedRelocate: true, scoutGoto: async () => { tunnelGotos += 1; return { ok: true }; } });
    eq(out, null, "overworld tunnelEscapeStep null");
    eq(course2.tunnelActive, false, "overworld tunnelActive reset");
    eq(tunnelGotos, 0, "overworld 0 tunnel gotos");
    eq(bot.qa.digs.length, 0, "overworld 0 digs");
    ok(r.status === "acted" || r.status === "blocked", "overworld scout returned");
    const course = state._plannerScoutCourse;
    ok(course.tunnelActive !== true && course.tunnelOrigin === undefined, "overworld no tunnel activation");
  } catch (e) { errs.push(`overworld -> ${e.message || e}`); }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa2a(api = TE) {
  const errs = [];
  const me = { x: 0.5, y: 64, z: 0.5 }, cells = [{ x: 0, y: 64, z: 0 }];
  try {
    const bot = mkBot({ blocks: tunnelCellWorld(), pos: [0.5, 64, 0.5], def: () => PB("stone") });
    eq(api.findTunnelFrontier(bot, me, cells, { course: {}, now: 1000 }).length, 1, "baseline frontier 1");
  } catch (e) { errs.push(`baseline -> ${e.message || e}`); }
  const hazards = {
    aheadLava: (m) => m.set(K(2, 64, 0), PB("lava")), aboveLava: (m) => m.set(K(1, 66, 0), PB("lava")),
    aboveFire: (m) => m.set(K(1, 66, 0), PB("fire")), aboveGravel: (m) => m.set(K(1, 66, 0), PB("gravel")),
    aboveSand: (m) => m.set(K(1, 66, 0), PB("sand")), floorAir: (m) => { m.set(K(1, 63, 0), PB("air")); m.set(K(1, 62, 0), PB("air")); },
    floorLava: (m) => m.set(K(1, 63, 0), PB("lava")), floorMagma: (m) => m.set(K(1, 63, 0), PB("magma_block")),
    sideLava: (m) => m.set(K(1, 64, 1), PB("lava")), sidePortal: (m) => m.set(K(1, 65, -1), PB("nether_portal")),
    wallObsidian: (m) => m.set(K(1, 64, 0), PB("obsidian")), wallBedrock: (m) => m.set(K(1, 65, 0), PB("bedrock")),
    wallCrying: (m) => m.set(K(1, 64, 0), PB("crying_obsidian")), wallPortal: (m) => m.set(K(1, 65, 0), PB("nether_portal")),
  };
  for (const [label, mut] of Object.entries(hazards)) {
    try {
      const bot = mkBot({ blocks: tunnelCellWorld(mut), pos: [0.5, 64, 0.5], def: () => PB("stone") });
      eq(api.findTunnelFrontier(bot, me, cells, { course: {}, now: 1000 }).length, 0, `${label}: frontier must be 0`);
      let gotos = 0;
      const out = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} }, { me, bfs: { cells, exhausted: true }, course: {}, forcedRelocate: true, scoutGoto: async () => { gotos += 1; return { ok: true }; } });
      eq(out, null, `${label}: tunnelEscapeStep null`);
      eq(bot.qa.digs.length, 0, `${label}: 0 digs`);
      eq(gotos, 0, `${label}: 0 gotos`);
    } catch (e) { errs.push(`${label} -> ${e.message || e}`); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa2b(api = TE) {
  const errs = [];
  for (const [label, make] of [["lavaAtHead", (blocks, iron) => (p, b) => { blocks.set(K(1, 65, 1), PB("lava")); }], ["heldIronAtHead", (blocks, iron) => (p, b) => { b.heldItem = iron; }]]) {
    try {
      const blocks = tunnelCellWorld(), iron = pick("iron_pickaxe", 1, { uses: 250 }), stone37 = pick("stone_pickaxe", 3, { uses: 37 });
      const bot = mkBot({ blocks, pos: [0.5, 64, 0.5], items: [iron, pick("stone_pickaxe", 2, { uses: 131 }), stone37], onDig: make(blocks, iron) });
      let gotos = 0;
      const r = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 2, used: 2, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 0, y: 64, z: 0 }], exhausted: true }, course: {}, forcedRelocate: true, scoutGoto: async () => { gotos += 1; return { ok: true }; } });
      eq(bot.qa.digs.length, 1, `${label}: only first block dug`);
      eq(bot.qa.digs[0].p, [1, 64, 0], `${label}: dug feet block`);
      eq(bot.qa.digs[0].held, "stone_pickaxe", `${label}: stone pick held`);
      eq(bot.qa.digs[0].lock, true, `${label}: toolLock true during dig`);
      eq(bot.qa.ironHits, 0, `${label}: 0 iron hits`);
      eq(iron.durabilityUsed, 0, `${label}: 0 iron wear`);
      ok(!Object.prototype.hasOwnProperty.call(bot, "_toolLock"), `${label}: _toolLock prop absent restored`);
      eq(r.reason, "tunnel-escape", `${label}: tunnel result`);
      eq(gotos, 0, `${label}: no tunnel step goto`);
    } catch (e) { errs.push(`${label} -> ${e.message || e}`); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa2c(api = TE) {
  const errs = [];
  const modes = [["brokenNbt", { nbtDamage: 131 }, "ok", "ok", 0], ["silentEquip", { nbtDamage: 37 }, "silent", "ok", 0], ["equipThrow", { nbtDamage: 37 }, "throw", "ok", 0], ["digThrow", { nbtDamage: 37 }, "ok", "throw", 1]];
  for (const [label, stoneOpts, equipMode, digMode, expectDigs] of modes) {
    for (const lockInit of ["absent", false, true]) {
      try {
        const blocks = tunnelCellWorld(), iron = pick("iron_pickaxe", 1, { uses: 250 }), stone = pick("stone_pickaxe", 2, stoneOpts);
        const bot = mkBot({ blocks, pos: [0.5, 64, 0.5], items: [iron, stone], held: iron, equipMode, digMode });
        if (lockInit !== "absent") bot._toolLock = lockInit;
        const r = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 2, used: 2, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 0, y: 64, z: 0 }], exhausted: true }, course: {}, forcedRelocate: true, scoutGoto: async () => ({ ok: true }) });
        eq(bot.qa.ironHits, 0, `${label}/${lockInit}: 0 iron hits`);
        eq(iron.durabilityUsed, 0, `${label}/${lockInit}: 0 iron wear`);
        eq(iron.used, 0, `${label}/${lockInit}: iron used 0`);
        eq(bot.qa.digs.length, expectDigs, `${label}/${lockInit}: digs ${expectDigs}`);
        if (expectDigs) { eq(bot.qa.digs[0].held, "stone_pickaxe", `${label}/${lockInit}: held stone`); eq(bot.qa.digs[0].lock, true, `${label}/${lockInit}: lock true during dig`); }
        if (lockInit === "absent") ok(!Object.prototype.hasOwnProperty.call(bot, "_toolLock"), `${label}/absent: prop absent restored`);
        else { ok(Object.prototype.hasOwnProperty.call(bot, "_toolLock"), `${label}/${lockInit}: prop restored`); eq(bot._toolLock, lockInit, `${label}/${lockInit}: lock restored`); }
        if (label === "brokenNbt") eq(r.reason, "tunnel-no-pick", "brokenNbt blocked no-pick");
      } catch (e) { errs.push(`${label}/${lockInit} -> ${e.message || e}`); }
    }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa2d(api = TE) {
  const errs = [];
  const ctx0 = () => ({ state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} });
  try {
    const blocks = new Map();
    blocks.set(K(0, 64, 1), PB("netherrack")); blocks.set(K(0, 65, 1), PB("netherrack"));
    blocks.set(K(4, 64, 1), PB("netherrack")); blocks.set(K(4, 65, 1), PB("netherrack"));
    const bot = mkBot({ blocks, pos: [2.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 37 })] });
    const me = { x: 2.5, y: 64, z: 0.5 }, bfs = { cells: [{ x: 0, y: 64, z: 0 }, { x: 4, y: 64, z: 0 }], exhausted: true }, course = {}, calls = [];
    const scoutGoto = async (b, c, target) => { calls.push(target); return { ok: false, message: "no path" }; };
    const r1 = await api.tunnelEscapeStep(bot, ctx0(), { me, bfs, course, forcedRelocate: true, scoutGoto });
    eq(r1.reason, "tunnel-approach", "approach fail reason");
    eq(calls.length, 1, "approach fail one goto");
    const ax1 = Math.floor(calls[0].x), banKey = `${ax1},64,0|*`;
    ok(Number(course.tunnelBans?.[banKey]) > Date.now(), `anchor banned in tunnelBans (${banKey})`);
    const r2 = await api.tunnelEscapeStep(bot, ctx0(), { me, bfs, course, forcedRelocate: true, scoutGoto });
    eq(calls.length, 2, "second tick one approach goto");
    ok(Math.floor(calls[1].x) !== ax1, "next tick chooses alternative anchor/vector");
    eq(r2.status, "blocked", "second tick blocked");
  } catch (e) { errs.push(`approach ban -> ${e.message || e}`); }
  try {
    const bot = mkBot({ blocks: tunnelCellWorld(), pos: [0.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 37 })], digMode: "throw" });
    const course = {};
    const r = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 2, used: 2, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 0, y: 64, z: 0 }], exhausted: true }, course, forcedRelocate: true, scoutGoto: async () => ({ ok: true }) });
    eq(r.reason, "tunnel-dig", "zero carve blocked");
    ok(Number(course.tunnelBans?.["0,64,0|1,0|0"]) > Date.now(), "zero-carve edge banned");
  } catch (e) { errs.push(`zero-carve ban -> ${e.message || e}`); }
  try {
    const bot = mkBot({ blocks: tunnelCellWorld(), pos: [0.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 37 })] });
    const c1 = { tunnelActive: true, tunnelOrigin: { x: 0.5, y: 64, z: 0.5 } }; let gotos = 0;
    const o1 = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 0, y: 64, z: 0 }], exhausted: false }, course: c1, forcedRelocate: true, scoutGoto: async () => { gotos += 1; return { ok: true }; } });
    eq([o1, c1.tunnelActive, gotos, bot.qa.digs.length], [null, false, 0, 0], "escaped(!exhausted) resets tunnelActive, 0 digs/gotos");
    const c2 = { tunnelActive: true, tunnelOrigin: { x: 0.5, y: 64, z: 0.5 } };
    const o2 = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} }, { me: { x: 22.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 22, y: 64, z: 0 }], exhausted: true }, course: c2, forcedRelocate: true, scoutGoto: async () => ({ ok: true }) });
    eq([o2, c2.tunnelActive, bot.qa.digs.length], [null, false, 0], "escaped(dist>=22) resets tunnelActive, 0 digs");
    const c3 = {};
    const o3 = await api.tunnelEscapeStep(bot, { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 0, y: 64, z: 0 }], exhausted: false }, course: c3, forcedRelocate: true, scoutGoto: async () => ({ ok: true }) });
    eq([o3, c3.tunnelActive, c3.tunnelOrigin, bot.qa.digs.length], [null, undefined, undefined, 0], "open nether no tunnel activation");
  } catch (e) { errs.push(`escapedPocket -> ${e.message || e}`); }
  try {
    const bot = mkBot({ blocks: new Map(), pos: [0.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 37 })], onGoal: (g, b) => { b.entity.position = V(Math.floor(g.x) + 0.5, g.y, Math.floor(g.z) + 0.5); } });
    const course = { slot: 0, ring: 0, tunnelActive: true, tunnelOrigin: { x: 0.5, y: 64, z: 0.5 } };
    const ctx = { state: { _plannerScoutCourse: course }, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
    const r = await TR.scoutStep(bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: 18, timeoutMs: 6500 });
    eq(r.status, "acted", "open nether scout acted");
    eq(course.tunnelActive, false, "open nether scoutStep must reset tunnelActive after escape (!bfs.exhausted)");
  } catch (e) { errs.push(`open-nether tunnelActive reset -> ${e.message || e}`); }
  try {
    const blocks = new Map();
    blocks.set(K(1, 64, 0), PB("netherrack")); blocks.set(K(1, 65, 0), PB("netherrack"));
    blocks.set(K(-1, 64, 0), PB("netherrack")); blocks.set(K(-1, 65, 0), PB("netherrack"));
    const me = { x: 0.5, y: 64, z: 0.5 }, cells = [{ x: 0, y: 64, z: 0 }];
    const mk = (findBlocks) => mkBot({ blocks, pos: [0.5, 64, 0.5], findBlocks });
    const without = api.chooseTunnelVector(mk(() => []), me, cells, { tunnelDir: { dx: -1, dz: 0, dy: 0 } }, 1000);
    eq([without?.dx, without?.dz], [-1, 0], "persisted -x vector without gold");
    const withGold = api.chooseTunnelVector(mk(() => [V(20, 64, 0.5)]), me, cells, { tunnelDir: { dx: -1, dz: 0, dy: 0 } }, 1000);
    eq([withGold?.dx, withGold?.dz], [1, 0], "visible nether_gold_ore steers +x");
  } catch (e) { errs.push(`gold bonus -> ${e.message || e}`); }
  if (errs.length) assert.fail(errs.join("\n"));
}
function stateIdFor(entry) {
  const name = String(entry?.Name || "").replace(/^minecraft:/, ""), def = registry.blocksByName[name], props = entry?.Properties || {};
  if (!def) return 0;
  if (name === "lava" || name === "water") return def.minStateId + Number(props.level || 0);
  if (name === "nether_portal") return def.minStateId + (props.axis === "z" ? 1 : 0);
  return def.defaultState;
}
async function parseRegion(file, asyncWorld, golds) {
  const buf = readFileSync(file), loc = buf.subarray(0, 4096);
  for (let i = 0; i < 1024; i += 1) {
    const entry = loc.readUInt32BE(i * 4), off = (entry >>> 8) * 4096;
    if (!off) continue;
    const len = buf.readUInt32BE(off), comp = buf[off + 4];
    if (len <= 0 || off + 4 + len > buf.length || (comp !== 1 && comp !== 2)) continue;
    let raw;
    try { raw = comp === 2 ? zlib.inflateSync(buf.subarray(off + 5, off + 4 + len)) : zlib.gunzipSync(buf.subarray(off + 5, off + 4 + len)); } catch { continue; }
    let json;
    try { json = NBT.simplify((await NBT.parse(raw)).parsed); } catch { continue; }
    if (!Number.isFinite(json.xPos) || !Number.isFinite(json.zPos) || json.Status !== "minecraft:full") continue;
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (const section of json.sections || []) {
      const states = section.block_states;
      if (!states || !Array.isArray(states.palette)) continue;
      const ids = states.palette.map(stateIdFor), y0 = Number(section.Y) * 16;
      const goldIdx = states.palette.findIndex((p) => String(p?.Name || "").replace(/^minecraft:/, "") === "nether_gold_ore");
      if (!states.data) {
        const sid = ids[0] ?? 0;
        if (goldIdx === 0) for (let y = 0; y < 16; y += 1) for (let z = 0; z < 16; z += 1) for (let x = 0; x < 16; x += 1) golds.push([json.xPos * 16 + x, y0 + y, json.zPos * 16 + z]);
        if (sid !== 0) for (let y = 0; y < 16; y += 1) for (let z = 0; z < 16; z += 1) for (let x = 0; x < 16; x += 1) chunk.setBlockStateId({ x, y: y0 + y, z }, sid);
        continue;
      }
      const bits = Math.max(4, Math.ceil(Math.log2(Math.max(1, states.palette.length)))), perLong = Math.floor(64 / bits), mask = (1 << bits) - 1;
      let k = 0;
      for (let y = 0; y < 16; y += 1) for (let z = 0; z < 16; z += 1) for (let x = 0; x < 16; x += 1) {
        const li = Math.floor(k / perLong), shift = (k % perLong) * bits, word = states.data[li], hi = word[0] >>> 0, lo = word[1] >>> 0;
        let pidx;
        if (shift < 32) pidx = shift + bits <= 32 ? (lo >>> shift) & mask : ((lo >>> shift) | ((hi << (32 - shift)) >>> 0)) & mask;
        else pidx = (hi >>> (shift - 32)) & mask;
        if (goldIdx >= 0 && pidx === goldIdx) golds.push([json.xPos * 16 + x, y0 + y, json.zPos * 16 + z]);
        const sid = ids[pidx] ?? 0;
        if (sid !== 0) chunk.setBlockStateId({ x, y: y0 + y, z }, sid);
        k += 1;
      }
    }
    asyncWorld.setLoadedColumn(json.xPos, json.zPos, chunk);
  }
}
async function qa3Run() {
  const regionDir = path.join(rootDir, "checkpoints/dev_nether_entry/speedrun1_nether/DIM-1/region");
  const regionFiles = [path.join(regionDir, "r.0.0.mca"), path.join(regionDir, "r.0.-1.mca")];
  for (const f of regionFiles) ok(existsSync(f), `missing region ${f}`);
  const asyncWorld = new World(null, null), golds = [];
  for (const f of regionFiles) await parseRegion(f, asyncWorld, golds);
  const world = asyncWorld.sync;
  const gb = (x, y, z) => { try { return world.getBlock(V(x, y, z)); } catch { return null; } };
  const solidSafe = (b) => !!b && b.boundingBox === "block" && !HAZ_RE.test(b.name || "");
  const openSafe = (b) => !(b && b.boundingBox === "block") && !(b && HAZ_RE.test(b.name || ""));
  const standAt = (x, y, z) => solidSafe(gb(x, y - 1, z)) && openSafe(gb(x, y, z)) && openSafe(gb(x, y + 1, z));
  const pocket = (() => {
    const sx = 25, sy = 42, sz = 9, seen = new Set([K(sx, sy, sz)]), q = [{ x: sx, y: sy, z: sz }], out = new Map();
    let qi = 0;
    while (qi < q.length) {
      const c = q[qi++]; out.set(K(c.x, c.y, c.z), c);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, -1, 1]) {
        const nx = c.x + dx, ny = c.y + dy, nz = c.z + dz, key = K(nx, ny, nz);
        if (seen.has(key) || !standAt(nx, ny, nz)) continue;
        if (dy === 1 && !openSafe(gb(c.x, c.y + 2, c.z))) continue;
        seen.add(key); q.push({ x: nx, y: ny, z: nz });
      }
    }
    return out;
  })();
  eq(pocket.size, 54, "dev_nether_entry start pocket is 54 cells");
  const iron = pick("iron_pickaxe", 1, { uses: 250 }), s131 = pick("stone_pickaxe", 2, { uses: 131 }), s37 = pick("stone_pickaxe", 3, { uses: 37 });
  const bot = new EventEmitter(), digs = [];
  let ironHits = 0, wrongLock = 0;
  Object.assign(bot, {
    entity: { position: V(25.3, 42, 9.64), velocity: V(0, 0, 0), onGround: true, eyeHeight: 1.62, yaw: 0, pitch: 0 },
    game: { dimension: "minecraft:the_nether" }, health: 20, food: 20, quickBarSlot: 0, heldItem: iron, entities: {},
    inventory: { slots: [], items: () => [iron, s131, s37] },
    blockAt(p) { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return gb(x, y, z) || { name: "air", boundingBox: "empty", position: V(x, y, z) }; },
    findBlock: () => null,
    findBlocks({ matching, maxDistance = 32, count = 4 }) {
      const p = bot.entity.position;
      return golds.map(([x, y, z]) => ({ x, y, z, d: Math.hypot(x - p.x, y - p.y, z - p.z) }))
        .filter((g) => g.d <= maxDistance && matching({ name: "nether_gold_ore", position: V(g.x, g.y, g.z) }))
        .sort((a, b) => a.d - b.d).slice(0, count).map((g) => V(g.x, g.y, g.z));
    },
    setControlState() {}, clearControlStates() {}, stopDigging() {}, async look() {}, async lookAt() {}, activateItem() {}, deactivateItem() {}, async attack() {},
    async equip(it) { bot.heldItem = it; return true; },
    async dig(block) {
      const x = Math.floor(block.position.x), y = Math.floor(block.position.y), z = Math.floor(block.position.z), h = bot.heldItem;
      digs.push({ p: [x, y, z], held: h?.name || null, lock: bot._toolLock === true });
      if (h?.name === "iron_pickaxe") ironHits += 1;
      if (bot._toolLock !== true) wrongLock += 1;
      if (h) h.durabilityUsed = (h.durabilityUsed || 0) + 1;
      const col = world.getColumn(Math.floor(x / 16), Math.floor(z / 16));
      if (col) col.setBlockStateId({ x: x & 15, y, z: z & 15 }, 0);
      return true;
    },
    pathfinder: {
      movements: { canDig: true }, goal: null,
      setGoal(goal) {
        this.goal = goal;
        if (!goal) return;
        const prev = bot.entity.position, sx = Math.floor(prev.x), sy = Math.floor(prev.y), sz = Math.floor(prev.z);
        const gx = Math.floor(goal.x), gy = Math.floor(goal.y), gz = Math.floor(goal.z), rSq = goal.rangeSq ?? 1;
        const d2 = (x, y, z) => (gx - x) ** 2 + (gy - y) ** 2 + (gz - z) ** 2;
        const done = () => queueMicrotask(() => bot.emit("goal_reached", goal));
        if (d2(sx, sy, sz) <= rSq) { done(); return; }
        const seen = new Set([K(sx, sy, sz)]), prevMap = new Map(), q = [{ x: sx, y: sy, z: sz }];
        let qi = 0, end = null;
        while (qi < q.length && q.length < 800 && !end) {
          const c = q[qi++];
          if (d2(c.x, c.y, c.z) <= rSq) { end = c; break; }
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, -1, 1]) {
            const nx = c.x + dx, ny = c.y + dy, nz = c.z + dz, key = K(nx, ny, nz);
            if (seen.has(key) || !standAt(nx, ny, nz)) continue;
            if (dy === 1 && !openSafe(gb(c.x, c.y + 2, c.z))) continue;
            seen.add(key); prevMap.set(key, c); q.push({ x: nx, y: ny, z: nz });
          }
        }
        if (!end) { queueMicrotask(() => bot.emit("path_update", { status: "noPath", path: [] })); return; }
        const pathArr = [];
        for (let cur = end; cur && !(cur.x === sx && cur.y === sy && cur.z === sz); cur = prevMap.get(K(cur.x, cur.y, cur.z))) pathArr.unshift(cur);
        const dest = pathArr.slice(0, 14).pop();
        queueMicrotask(() => { if (dest) bot.entity.position = V(dest.x + 0.5, dest.y, dest.z + 0.5); bot.emit("goal_reached", goal); });
      },
    },
  });
  const state = {}, ctx = { state, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
  let maxBudget = 0, maxHd = 0, hazards = 0;
  for (let tick = 0; tick < 30; tick += 1) {
    ctx.gotoBudget = { count: 0, used: 0, max: 2 };
    await TR.scoutStep(bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: 18, timeoutMs: 6500, forcedRelocate: tick === 0 });
    const p = bot.entity.position;
    maxBudget = Math.max(maxBudget, ctx.gotoBudget.count, ctx.gotoBudget.used);
    maxHd = Math.max(maxHd, Math.hypot(p.x - 25.3, p.z - 9.64));
    for (const dy of [-1, 0, 1]) { const b = gb(Math.floor(p.x), Math.floor(p.y) + dy, Math.floor(p.z)); if (HOT_RE.test(b?.name || "")) hazards += 1; }
  }
  const p = bot.entity.position, finalHd = Math.hypot(p.x - 25.3, p.z - 9.64), finalCell = K(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
  eq(ironHits, 0, "QA-3: 0 iron pickaxe hits");
  eq(iron.durabilityUsed, 0, "QA-3: 0 iron pickaxe wear");
  eq(wrongLock, 0, "QA-3: every dig under _toolLock true");
  ok(digs.length > 0 && digs.every((d) => d.held === "stone_pickaxe" && d.lock === true), "QA-3: all digs stone_pickaxe under lock");
  ok(maxBudget <= 2, `QA-3: gotoBudget per tick <= 2, got ${maxBudget}`);
  eq(hazards, 0, "QA-3: 0 lava/fire/magma/portal contacts");
  ok(finalHd > 20 && maxHd > 20 && !pocket.has(finalCell), `QA-3: escape 54-cell pocket within 30 ticks: maxHd=${maxHd.toFixed(1)} finalHd=${finalHd.toFixed(1)} final=${finalCell} pocket=${pocket.size}`);
}
describe("m2s2-qa adversarial checks", () => {
  const warnings = [], onWarn = (w) => warnings.push(String(w?.message || w));
  before(() => process.on("warning", onWarn));
  after(() => { process.off("warning", onWarn); eq(warnings, []); });
  test("[QA-1] real GoalNear range, zero-move escalation, zeroMoveBans and side-detour/overworld preservation", async () => {
    await matrix({ "QA-1a": () => qa1a(TR), "QA-1b": () => qa1b(TR), "QA-1c": () => qa1c(TR, TE) });
  });
  test("[QA-2] tunnel-escape hazard matrix, dynamic inter-block threat, tool/lock restore, bans and escapedPocket", async () => {
    await matrix({ "QA-2a": () => qa2a(TE), "QA-2b": () => qa2b(TE), "QA-2c": () => qa2c(TE), "QA-2d": () => qa2d(TE) });
  });
  test("[QA-3] real dev_nether_entry DIM-1 multi-step escape (in-memory regions, faithful findBlocks)", async () => {
    await qa3Run();
  });
  test("[QA-4] negative controls: baselines pass, three in-memory live mutants fail", async () => {
    await matrix({ baseline: () => matrix({ a: () => qa1a(TR), b: () => qa2a(TE), c: () => qa2b(TE) }) });
    const trSrc = readText(travelPath), teSrc = readText(tunnelPath);
    const rangeAnchor = "const range = Number.isFinite(askRange) ? askRange : d3 < 3.5 ? Math.min(1.2, Math.max(0.8, d3 - 1.5)) : 3;";
    ok(trSrc.includes(rangeAnchor), "range mutant anchor");
    const mutRange = await loadLive(travelPath, (s) => s.replace(rangeAnchor, "const range = Number.isFinite(askRange) ? askRange : 3;"));
    await assert.rejects(qa1a(mutRange), /GoalNear range|rangeSq|range must/i);
    const aboveAnchor = 'if (!above || isAboveHazard(above)) return { ok: false, reason: "above" };';
    ok(teSrc.includes(aboveAnchor), "above mutant anchor");
    const mutAbove = await loadLive(tunnelPath, (s) => s.replace(aboveAnchor, 'if (!above) return { ok: false, reason: "above" };'));
    await assert.rejects(qa2a(mutAbove), /frontier must be 0|above|hazard/i);
    const revalAnchor = "if (!validateTunnelColumn(bot, cand, { needCarve: false }).ok) break;";
    ok(teSrc.includes(revalAnchor), "revalidation mutant anchor");
    const mutReval = await loadLive(tunnelPath, (s) => s.replace(revalAnchor, "/* qa mutant: revalidation disabled */"));
    await assert.rejects(qa2b(mutReval), /only first block|only first|dug/i);
  });
  test("[QA-5] pinned 889bf38..dfcc618 audit, DAG, frozen cores, seed literals and hygiene", async () => {
    eq(git("rev-list", "--reverse", "889bf38..dfcc618").trim().split("\n").map((h) => h.slice(0, 7)), ["dfcc618"], "single pinned commit");
    const src = "agent/src/", tunnelRel = netherRel + "tunnel-escape.js", travelRel = netherRel + "travel.js";
    const stat = git("diff", "--numstat", "889bf38", "dfcc618", "--", src).trim().split("\n").map((l) => l.split("\t"));
    eq(stat.map(([, , p]) => p).sort(), [tunnelRel, travelRel].sort(), "exactly 2 changed src files");
    const byPath = Object.fromEntries(stat.map(([a, d, p]) => [p, [Number(a), Number(d)]]));
    eq(byPath[tunnelRel], [319, 0], "tunnel-escape +319/-0");
    eq(byPath[travelRel], [52, 11], "travel +52/-11");
    ok(byPath[travelRel][0] - byPath[travelRel][1] <= 60, "travel net <= +60");
    ok(countLines(readText(tunnelPath)) <= 350, "tunnel-escape <= 350 lines");
    eq(countLines(readText(tunnelPath)), 319, "tunnel-escape 319 lines");
    eq(git("diff", "--name-only", "889bf38", "dfcc618").trim().split("\n").sort(), [tunnelRel, travelRel].sort(), "commit touches only the 2 files");
    eq(git("diff", "889bf38", "dfcc618", "--", "agent/test/", "agent/src/actions.js", "agent/src/planner/", "agent/src/core/",
      "agent/src/stages/overworld/speedrun-cast.js", "agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/portal/",
      "agent/src/stages/nether/economy-turbo.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js"), "", "0 diff in all other src/test paths");
    const frozen = ["progression", "selftest", "insurance"].map((n) => src + n + ".js");
    for (const rev of ["875ed33", "889bf38"]) eq(git("diff", rev, "dfcc618", "--", ...frozen), "", "frozen cores vs " + rev);
    const tree = git("ls-tree", "-r", "--name-only", "dfcc618", "--", netherRel).trim().split("\n").filter((f) => f.endsWith(".js"));
    ok(tree.includes(tunnelRel) && tree.includes(travelRel), "pinned nether tree includes new module");
    const relEdges = (s) => [...new Set([...s.matchAll(/\bfrom\s*["'](\.[^"']+)["']/g)].map((m) => m[1]))];
    const contents = Object.fromEntries(tree.map((rel) => [path.join(rootDir, rel), git("show", `dfcc618:${rel}`)]));
    const graph = Object.fromEntries(Object.entries(contents).map(([f, s]) => [f, relEdges(s).map((spec) => path.resolve(path.dirname(f), spec))]));
    const cycles = [], painted = {};
    const visit = (u, stack) => { painted[u] = 1; for (const v of graph[u] || []) { if (painted[v] === 1) cycles.push([...stack, v]); else if (!painted[v] && contents[v] != null) visit(v, [...stack, v]); } painted[u] = 2; };
    for (const f of Object.keys(contents)) if (!painted[f]) visit(f, [f]);
    eq(cycles.map((c) => c.map((x) => path.basename(x)).join(">")), [], "nether import DAG acyclic");
    eq(relEdges(contents[tunnelPath]).filter((s) => /travel/.test(s)), [], "tunnel-escape never imports travel.js");
    const castSrc = readText(path.join(rootDir, "agent/src/stages/overworld/speedrun-cast.js"));
    ok(castSrc.split("\n")[699].startsWith("export async function coolStarterPadStep("), "coolStarterPadStep at :700");
    eq(castSrc.match(/^import .*$/gm), ['import { Vec3 } from "vec3";'], "cast Vec3-only import");
    const castApi = await import(pathToFileURL(path.join(rootDir, "agent/src/stages/overworld/speedrun-cast.js")).href);
    eq(Object.keys(castApi).length, 18, "cast 18 exports");
    ok(Object.isFrozen(castApi.SPEEDRUN_MOLD_PLAN) && castApi.SPEEDRUN_MOLD_PLAN.frame.length > 0 && castApi.SPEEDRUN_MOLD_PLAN.phases.length > 0, "frozen plan");
    eq(countLines(readText(path.join(rootDir, "agent/src/stages/nether/economy-turbo.js"))), 350, "economy-turbo 350 lines");
    const added = git("diff", "-U0", "889bf38", "dfcc618", "--", src).split("\n").filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1));
    const delta = added.join("\n");
    for (const seed of ["25.3", "9.64", "28,35,-12", "-14.5", "19,41,10", "23.73", "42,9", "24,43", "-17,5"]) ok(!delta.includes(seed), "no seed literal " + seed);
    for (const line of added) ok(!/\b[xyz]\s*[:=]\s*-?\d/.test(line), "no added absolute coordinate field: " + line.slice(0, 90));
    const triples = [...delta.matchAll(/(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d+(?:\.\d+)?/g)].map((m) => m[0]);
    eq(triples.filter((t) => t.split(",").some((n) => Math.abs(Number(n)) > 1)), [], "no absolute coordinate triples");
    const self = readText(fileURLToPath(import.meta.url));
    ok(countLines(self) <= 550, "test file <= 550 lines: " + countLines(self));
    ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/, "no trailing whitespace or real timers");
    eq(self.split("\n").filter((l) => /^process\.(on|off)\(/.test(l)), [], "no top-level process listener");
    ok(self.includes('before(() => process.on("warning", onWarn));'), "describe-scoped before listener");
    ok(self.includes('after(() => { process.off("warning", onWarn); eq(warnings, []); });'), "describe-scoped after listener");
    eq(process.listeners("warning").filter((fn) => fn === onWarn).length, 1, "single describe-scoped warning listener");
    await flush();
    eq(warnings, [], "0 warnings");
  });
});
