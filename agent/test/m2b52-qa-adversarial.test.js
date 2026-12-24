// m2b52-qa independent adversarial suite for pinned author range 28369bb..380c610 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`, ok = (b, m) => assert.ok(b, m);
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [], noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron, o.sneak], [true, true, 0, [0, 0], 0]); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const DIRS = { cast: new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url) };
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadMod(tag, transform = (s) => s, tail = "") {
  const url = new URL(DIRS.cast.href + `?qa-m2b52-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: `${transform(String(mod.source))}${tail}` }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const S = await import(DIRS.cast);
const SI = await loadMod("int", (s) => s, "\nexport { standCells, scoopLavaStep, placePhaseWater, cleanStageStep, scoopWaterAt };");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), LAVA = B("lava"), WATER = B("water");
const withPos = (b, x, y, z) => Object.assign(Object.create(b), { position: v(x, y, z) });
const mkItems = ({ wb = 1, bucket = 1, fs = 1, cobble = 0, lavaBucket = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bucket }, { name: "lava_bucket", count: lavaBucket }, { name: "flint_and_steel", count: fs }, { name: "cobblestone", count: cobble }];

function mkSim({ blocks, items, start, state = {}, pool }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter();
  const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const events = [], gotoLog = [], wet = [], logs = [], ops = [], sneakTrue = [];
  const item = (n) => items.find((i) => i.name === n && i.count > 0), addItem = (n) => { let it = items.find((i) => i.name === n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; }, takeItem = (n) => { const it = item(n); if (!it) return false; it.count -= 1; return true; };
  Object.assign(bot, {
    registry: { blocksByName: {} }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 }, health: 20, food: 20,
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true, effects: {} },
    inventory: { items: () => items, slots: [] }, heldItem: items.find((i) => i.name === "iron_pickaxe") || null,
    findBlocks: () => [], findBlock: () => null, clearControlStates: () => {}, pathfinder: { movements: { canDig: true }, setGoal() {} },
    _sneak: false, _toolLock: false, usingItem: false, offhand: { name: "shield", count: 1 },
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = worldAt(x, y, z); return withPos(b, x, y, z); },
    lookAt: async (pt) => { bot._aim = pt; },
    equip: async (it) => { bot.heldItem = it; return true; },
  });
  const held = () => bot.heldItem?.name, near = (q) => Math.abs(q - Math.round(q)) < 1e-6;
  function targetFromAim() {
    const aim = bot._aim; if (!aim) throw new Error("no aim");
    const fx = Math.floor(aim.x), fy = Math.floor(aim.y), fz = Math.floor(aim.z);
    const solid = (b) => b.boundingBox === "block", open = (b) => b.boundingBox === "empty" && b.name !== "obsidian" && b.name !== "nether_portal";
    const tryAxis = (ax, p) => { const c1 = { x: fx, y: fy, z: fz }, c2 = { x: fx, y: fy, z: fz }; if (ax === "x") { c1.x = p; c2.x = p - 1; } else if (ax === "y") { c1.y = p; c2.y = p + 1; } else { c1.z = p; c2.z = p - 1; } const b1 = worldAt(c1.x, c1.y, c1.z), b2 = worldAt(c2.x, c2.y, c2.z); if (solid(b1) && open(b2)) return c2; if (solid(b2) && open(b1)) return c1; return null; };
    for (const [ax, q] of [["x", aim.x], ["y", aim.y], ["z", aim.z]]) if (near(q)) { const r = tryAxis(ax, Math.round(q)); if (r) return r; }
    return { x: fx, y: fy, z: fz };
  }
  function losClear(eye, pt) {
    const dx = pt.x - eye.x, dy = pt.y - eye.y, dz = pt.z - eye.z, len = Math.hypot(dx, dy, dz); if (!(len > 1e-6)) return true;
    let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z);
    const tx = Math.floor(pt.x), ty = Math.floor(pt.y), tz = Math.floor(pt.z), sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
    const dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
    let mx = sx ? (Math.floor(eye.x) + (sx > 0 ? 1 : 0) - eye.x) / dx : Infinity, my = sy ? (Math.floor(eye.y) + (sy > 0 ? 1 : 0) - eye.y) / dy : Infinity, mz = sz ? (Math.floor(eye.z) + (sz > 0 ? 1 : 0) - eye.z) / dz : Infinity;
    for (let g = 0; g < 64; g += 1) {
      if (x === tx && y === ty && z === tz) return true; const t = Math.min(mx, my, mz); if (t > 1) return true;
      if (mx === t) { x += sx; mx += dtx; } else if (my === t) { y += sy; my += dty; } else { z += sz; mz += dtz; }
      const b = worldAt(x, y, z); if (b.boundingBox === "block" && b.name !== "nether_portal") return false;
    }
    return true;
  }
  bot.activateItem = async () => {
    const h = held(), t = targetFromAim(), k = kk(t.x, t.y, t.z), cur = worldAt(t.x, t.y, t.z); ops.push("act");
    if (h === "water_bucket") { blocks.set(k, WATER); takeItem("water_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "water_place", cell: k }); }
    else if (h === "bucket") {
      if (cur.name === "water") { if (!losClear(v(bot.entity.position.x, bot.entity.position.y + 1.62, bot.entity.position.z), bot._aim)) throw new Error("no line of sight"); blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("water_bucket"); events.push({ type: "water_scoop", cell: k }); }
      else if (cur.name === "lava") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("lava_bucket"); events.push({ type: "lava_scoop", cell: k }); }
      else throw new Error(`bucket at ${cur.name} ${k}`);
    } else if (h === "lava_bucket") { blocks.set(k, LAVA); takeItem("lava_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "lava_place", cell: k }); }
    else throw new Error(`unexpected activate ${h}`);
    return true;
  };
  bot.deactivateItem = () => { ops.push("deact"); bot.usingItem = false; };
  bot.placeBlock = async (ref, face) => { const p = ref.position.offset(face.x, face.y, face.z); blocks.set(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), B("cobblestone")); return true; };
  bot.dig = async (b) => { const x = Math.floor(b.position.x), y = Math.floor(b.position.y), z = Math.floor(b.position.z), k = kk(x, y, z); events.push({ type: "dig", cell: k, tool: held(), lock: !!bot._toolLock }); if (bot.heldItem?.used !== undefined) { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; } blocks.set(k, AIR); return true; };
  const budget = { count: 0, used: 0, max: 2 };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: "unexpected " + cmd.type };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, pool, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item: (n) => items.find((i) => i.name === n) };
}
const setB = (m, x, y, z, b) => m.set(kk(x, y, z), b);

const blocks2A = () => {
  const m = new Map(); setB(m, 2, 2, -2, STONE);
  for (const [x, y, z] of [[2, -1, 2], [2, -1, 3], [2, -1, 4], [1, -1, 4], [0, -1, 4], [-1, -1, 4], [-1, -1, 3], [-1, -1, 2], [-1, -1, 1], [-1, -1, 0], [0, 0, 0], [1, 0, 0]]) setB(m, x, y, z, STONE);
  return m;
};
const SITE_A = { ox: 2, oy: 2, oz: -1, ux: 1, uz: 0, wx: 0, wz: 1 };
const sim2A = (MS) => { const sim = mkSim({ blocks: blocks2A(), items: mkItems({ wb: 1, bucket: 0 }), start: [2.5, 0, 3.5], pool: null }); const bfs = MS.speedrunBfsReachable(sim.bot, sim.bot.entity.position, 420); return { sim, bfs }; };
const stand2A = (MS, sim, bfs) => MS.standCells(sim.bot, bfs, { standBans: {} }, [{ x: 2, y: 2, z: -1 }], v(2.5, 2.5, -1), { rayIgnore: "2,2,-2", faceNormal: v(0, 0, 1) });

const blocks2B = () => { const m = new Map(); for (const [x, y, z] of [[3, -1, 3], [2, -1, 3], [1, -1, 3], [0, -1, 3], [-1, -1, 3], [-1, -1, 2], [-1, -1, 1]]) setB(m, x, y, z, STONE); setB(m, 0, 0, 1, STONE); setB(m, 0, 1, 2, STONE); setB(m, 0, 3, 0, LAVA); setB(m, -1, 3, 3, LAVA); return m; };

const mkCorridor = ({ len = 481, branch = false, watersEvery = 0, lava = null, site = null } = {}) => {
  const m = new Map(); for (let x = 0; x < len; x += 1) setB(m, x, -1, 0, STONE);
  if (branch) for (const z of [1, 2, 3]) setB(m, 475, -1, z, STONE);
  if (watersEvery > 0) for (let x = 1; x <= len - 1; x += watersEvery) setB(m, x, 2, 0, WATER);
  if (lava) setB(m, lava.x, lava.y, lava.z, LAVA);
  if (site) setB(m, site.ox + site.ux, site.oy + 4, site.oz - site.wz, WATER);
  return m;
};
const siteObj = (o) => Object.assign({ ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 0, axis: "x", needed: 10, blockedKeys: new Set() }, o);
const withCast = (sim, site, poolKey) => { sim.state._speedrunCast = { poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] }; return sim.state._speedrunCast; };
const mk3A = () => { const site = siteObj({ ox: 470, oy: 0, oz: 0, key: "qa-site-a" }), pool = { key: "qa-resume-a", pos: { x: 470, y: 0, z: 0 }, sources: [{ x: 475, y: 0, z: 5 }] }, sim = mkSim({ blocks: mkCorridor({ len: 481, branch: true, lava: { x: 475, y: 0, z: 5 }, site }), items: mkItems({ wb: 0, bucket: 1 }), start: [0.5, 0, 0.5], pool }); const sc = withCast(sim, site, "qa-resume-a"); return { site, pool, sim, sc }; };
const mk3B = () => { const site = siteObj({ ox: 1900, oy: 0, oz: 0, key: "qa-site-b" }), pool = { key: "qa-resume-b", pos: { x: 1900, y: 0, z: 0 }, sources: [{ x: 1905, y: 0, z: 5 }] }, sim = mkSim({ blocks: mkCorridor({ len: 2000, watersEvery: 10, lava: { x: 1905, y: 0, z: 5 }, site }), items: mkItems({ wb: 0, bucket: 1 }), start: [0.5, 0, 0.5], pool }); const sc = withCast(sim, site, "qa-resume-b"); return { site, pool, sim, sc }; };

suite("[QA-1] speedrunBfsReachable hops and truncated matrix", async (check) => {
  await check("(a) branched cyclic grid with negative coords: exact shortest hops (not long walk)", () => {
    const m = new Map(); for (let x = -3; x <= -1; x += 1) for (let z = -3; z <= -1; z += 1) setB(m, x, -1, z, STONE);
    const sim = mkSim({ blocks: m, items: [], start: [-2.5, 0, -2.5] });
    const bfs = S.speedrunBfsReachable(sim.bot, sim.bot.entity.position, 100);
    eq([bfs.size, bfs.truncated], [9, false]);
    for (let x = -3; x <= -1; x += 1) for (let z = -3; z <= -1; z += 1) {
      const node = bfs.get(kk(x, 0, z)); eq([node.x, node.y, node.z, node.hops], [x, 0, z, Math.abs(x + 3) + Math.abs(z + 3)]);
    }
  });
  await check("(b) exact boundary: 5-node component at maxNodes=5 must be truncated=false; 10 nodes cap5 => true; unsafe/invalid => empty,false", () => {
    const line = (xs) => { const m = new Map(); for (const x of xs) setB(m, x, -1, 0, STONE); return m; };
    const s5 = mkSim({ blocks: line([-3, -2, -1, 0, 1]), items: [], start: [-2.5, 0, 0.5] });
    const b5 = S.speedrunBfsReachable(s5.bot, s5.bot.entity.position, 5);
    eq([b5.size, [...b5.values()].map((n) => n.hops).sort((a, c) => a - c), b5.truncated], [5, [0, 1, 2, 3, 4], false]);
    const s10 = mkSim({ blocks: line([-3, -2, -1, 0, 1, 2, 3, 4, 5, 6]), items: [], start: [-2.5, 0, 0.5] });
    const b10 = S.speedrunBfsReachable(s10.bot, s10.bot.entity.position, 5);
    eq([b10.size, b10.truncated], [5, true]);
    const unsafe = mkSim({ blocks: new Map(), items: [], start: [10.5, 0, 10.5] });
    const bu = S.speedrunBfsReachable(unsafe.bot, unsafe.bot.entity.position, 5);
    eq([bu.size, bu.truncated], [0, false]);
    const inv = S.speedrunBfsReachable({ entity: null }, null, 5);
    eq([inv.size, inv.truncated], [0, false]);
  });
});

suite("[QA-2] hop-ranked standCells/scoopLavaStep/scoopWaterAt and preferY", async (check) => {
  await check("(a) 1-hop ground G beats 10-hop closer wall H; tie-breaks; current first; unsafe curKey never injected", async () => {
    const { sim, bfs } = sim2A(S);
    eq([bfs.get(kk(2, 0, 2))?.hops, bfs.get(kk(1, 1, 0))?.hops], [1, 10]);
    const stands = stand2A(SI, sim, bfs);
    const h = stands.find((s) => s.cell.key === kk(1, 1, 0));
    ok(h, "10-hop H stand missing");
    eq([stands[0].cell.key, stands[0].hops, h.hops], [kk(2, 0, 2), 1, 10]);
    ok(h.d < stands[0].d, "H must be closer by euclidean d than G");
    const ppSim = sim2A(SI).sim, pp = await SI.placePhaseWater(ppSim.bot, { standBans: {}, phaseWater: false }, SITE_A, { water: [0, 0, 0] }, ppSim.ctx, null, S.speedrunBfsReachable(ppSim.bot, ppSim.bot.entity.position, 420), () => {});
    eq([pp.acted, pp.reason, ppSim.gotoLog, ppSim.budget.count, ppSim.worldAt(2, 2, -1).name, ppSim.sneakTrue.length], [true, "speedrun-water", [{ x: 2.5, y: 0, z: 2.5 }], 1, "water", 0]);
    eq([ppSim.wet, ppSim.bot._toolLock, ppSim.item("iron_pickaxe").used, ppSim.item("iron_pickaxe").durabilityUsed, ppSim.ops.filter((o) => o === "act").length === ppSim.ops.filter((o) => o === "deact").length], [[], false, 0, 0, true]);
    noteRun({ max: ppSim.budget.max, count: ppSim.budget.count, wet: 0, iron: [0, 0], sneak: 0 });
    const tieSim = mkSim({ blocks: new Map(), items: [], start: [5.5, 0, 5.5] });
    const face = v(0.5, 0.5, 0.5), mapOf = (arr) => { const b = new Map(); for (const [k, hops] of arr) b.set(k, { hops }); return b; };
    const byY = SI.standCells(tieSim.bot, mapOf([[kk(0, 0, 1), 1], [kk(0, 2, 1), 1]]), { standBans: {} }, [], face);
    eq(byY.map((s) => s.cell.key), [kk(0, 0, 1), kk(0, 2, 1)]);
    const byD = SI.standCells(tieSim.bot, mapOf([[kk(2, 1, 1), 1], [kk(1, 1, 1), 1]]), { standBans: {} }, [], face);
    eq(byD.map((s) => s.cell.key), [kk(1, 1, 1), kk(2, 1, 1)]);
    const curSim = mkSim({ blocks: new Map(), items: [], start: [0.5, 0, 1.5] });
    const cur = SI.standCells(curSim.bot, mapOf([[kk(0, 0, 1), 9], [kk(1, 0, 1), 1]]), { standBans: {} }, [], face);
    eq([cur[0].cell.key, cur[0].current], [kk(0, 0, 1), true]);
    const um = new Map([[kk(10, 64, 10), STONE], [kk(10, 65, 10), WATER], [kk(14, 64, 10), STONE], [kk(13, 65, 10), LAVA]]);
    const items = [{ name: "bucket", count: 1 }], ops = [], ubot = new EventEmitter();
    const wAt = (x, y, z) => um.get(kk(x, y, z)) || AIR;
    Object.assign(ubot, { entity: { position: v(10.5, 65, 10.5), eyeHeight: 1.62 }, inventory: { items: () => items, slots: [] }, heldItem: null, _toolLock: false, getControlState: () => false, setControlState: (n, on) => ops.push(`ctl:${n}:${on}`), blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(wAt(x, y, z), x, y, z); }, lookAt: async () => {}, look: async () => {}, equip: async (it) => { ubot.heldItem = it; return true; }, activateItem: async () => { ops.push("act"); let b = items.find((i) => i.name === "bucket"); b.count -= 1; let lb = items.find((i) => i.name === "lava_bucket"); if (!lb) { lb = { name: "lava_bucket", count: 0 }; items.push(lb); } lb.count += 1; ubot.heldItem = lb; return true; }, deactivateItem: () => {} });
    eq(S.speedrunFootSafe(ubot, 10, 65, 10), false);
    const ubfs = S.speedrunBfsReachable(ubot, ubot.entity.position, 420);
    eq(ubfs.has(kk(10, 65, 10)), false);
    const ustands = SI.standCells(ubot, ubfs, { standBans: {} }, [{ x: 13, y: 66, z: 10 }], v(13.5, 66, 10.5));
    eq(ustands.some((s) => s.cell.key === kk(10, 65, 10)), false);
    const ur = await SI.scoopLavaStep(ubot, { standBans: {} }, { blockedKeys: new Set() }, { key: "qa-unsafe", sources: [{ x: 13, y: 65, z: 10 }] }, { sleep: async () => {} }, null, ubfs, () => {});
    eq(ur.acted === true, false);
  });
  await check("(b) scoopLavaStep: 1-hop stand beats closer 8-hop stand; gotoBudget<=1", async () => {
    const sim = mkSim({ blocks: blocks2B(), items: mkItems({ wb: 0, bucket: 1 }), start: [3.5, 0, 3.5], pool: { key: "qa-scoop", sources: [{ x: 0, y: 3, z: 0 }, { x: -1, y: 3, z: 3 }] } });
    const bfs = S.speedrunBfsReachable(sim.bot, sim.bot.entity.position, 420);
    eq([bfs.size, bfs.truncated, bfs.get(kk(2, 0, 3))?.hops, bfs.get(kk(0, 2, 2))?.hops], [9, false, 1, 8]);
    const r = await SI.scoopLavaStep(sim.bot, { standBans: {}, stalls: 0 }, { blockedKeys: new Set() }, sim.pool, sim.ctx, null, bfs, () => {});
    eq([r.acted, r.reason, sim.gotoLog, sim.budget.count, sim.events.filter((e) => e.type === "lava_scoop").map((e) => e.cell), sim.sneakTrue.length, sim.wet, sim.item("lava_bucket").count], [true, "speedrun-scoop", [{ x: 2.5, y: 0, z: 3.5 }], 1, [kk(-1, 3, 3)], 0, [], 1]);
    eq([sim.bot._toolLock, sim.item("iron_pickaxe").used, sim.item("iron_pickaxe").durabilityUsed], [false, 0, 0]);
    noteRun({ max: sim.budget.max, count: sim.budget.count, wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(c) scoopWaterAt: >6 occluded lower-hop stands do not hide a visible deeper-hop stand", async () => {
    const m = new Map(); setB(m, 0, 1, 0, WATER);
    for (let x = -2; x <= 3; x += 1) { setB(m, x, 1, 2, STONE); setB(m, x, 2, 2, STONE); setB(m, x, -1, 3, STONE); }
    setB(m, 2, -1, 1, STONE);
    const sim = mkSim({ blocks: m, items: mkItems({ wb: 0, bucket: 1 }), start: [10.5, 0, 0.5] });
    const bfs = new Map(); for (let i = 0; i < 6; i += 1) bfs.set(kk(-2 + i, 0, 3), { hops: i + 1 }); bfs.set(kk(2, 0, 1), { hops: 7 });
    const r = await SI.scoopWaterAt(sim.bot, { standBans: {} }, { x: 0, y: 1, z: 0 }, v(0.5, 1.5, 0.5), sim.ctx, null, bfs);
    eq([r.acted, r.reason, sim.gotoLog, sim.budget.count, sim.item("water_bucket").count, sim.worldAt(0, 1, 0).name, sim.sneakTrue.length, sim.wet], [true, "speedrun-water", [{ x: 2.5, y: 0, z: 1.5 }], 1, 1, "air", 0, []]);
    noteRun({ max: sim.budget.max, count: sim.budget.count, wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(d) cleanStageStep/digAtCell preferY picks lip-level stand, keeps 0-goto current priority and stone tool lock", async () => {
    const site = { ox: 20, oy: 30, oz: 20, ux: 1, uz: 0, wx: 0, wz: 1 };
    const lip = kk(21, 31, 21), mkB = () => { const m = new Map(); setB(m, 21, 31, 21, STONE); setB(m, 21, 29, 22, STONE); setB(m, 21, 30, 23, STONE); return m; };
    const bf = () => new Map([[kk(21, 30, 22), { hops: 1 }], [kk(21, 31, 23), { hops: 5 }]]);
    const s1 = mkSim({ blocks: mkB(), items: mkItems({ wb: 1, bucket: 0 }), start: [25.5, 31, 23.5] });
    const r1 = await SI.cleanStageStep(s1.bot, { standBans: {} }, site, s1.ctx, null, bf(), () => {});
    eq([r1.acted, r1.reason, s1.gotoLog, s1.budget.count, s1.events.filter((e) => e.type === "dig").map((e) => [e.cell, e.tool, e.lock]), s1.bot._toolLock, s1.item("iron_pickaxe").used, s1.item("iron_pickaxe").durabilityUsed, s1.sneakTrue.length, s1.wet], [true, "speedrun-dig", [{ x: 21.5, y: 31, z: 23.5 }], 1, [[lip, "stone_pickaxe", true]], false, 0, 0, 0, []]);
    const s2 = mkSim({ blocks: mkB(), items: mkItems({ wb: 1, bucket: 0 }), start: [21.5, 31, 23.5] });
    const r2 = await SI.cleanStageStep(s2.bot, { standBans: {} }, site, s2.ctx, null, bf(), () => {});
    eq([r2.acted, r2.reason, s2.gotoLog.length, s2.budget.count, s2.events.filter((e) => e.type === "dig").map((e) => [e.cell, e.tool, e.lock])], [true, "speedrun-dig", 0, 0, [[lip, "stone_pickaxe", true]]]);
    noteRun({ max: s1.budget.max, count: s1.budget.count, wet: 0, iron: [0, 0], sneak: 0 });
  });
});

suite("[QA-3] resuming: [900,1800] expansion + bfs propagation, descend loop, honest dead-end", async (check) => {
  await check("(a) 420-truncated plateau: expanded bfs propagated into scoopLavaStep, scoops lava at depth >420", async () => {
    const { pool, sim, sc } = mk3A();
    const b420 = S.speedrunBfsReachable(sim.bot, sim.bot.entity.position, 420), b900 = S.speedrunBfsReachable(sim.bot, sim.bot.entity.position, 900);
    eq([b420.size, b420.truncated, b420.has(kk(475, 0, 2)), b900.has(kk(475, 0, 2))], [420, true, false, true]);
    ok(b900.size > 450 && b900.size <= 900, `fixture plateau size ${b900.size}`);
    const logs = [], res = await S.executeSpeedrunCastStep(sim.bot, sim.state, pool, sim.ctx, null, (s) => logs.push(String(s)));
    eq([res.ok, res.acted, res.fallback, res.reason, sim.budget.count, sim.gotoLog, sim.item("lava_bucket").count, sim.events.filter((e) => e.type === "lava_scoop").map((e) => e.cell)], [true, true, false, "speedrun-scoop", 1, [{ x: 475.5, y: 0, z: 2.5 }], 1, [kk(475, 0, 5)]]);
    eq([sim.state._speedrunCast === sc, sc.site.key, sim.worldAt(471, 4, -1).name, sim.sneakTrue.length, sim.wet, sim.bot._toolLock, sim.item("iron_pickaxe").used, sim.item("iron_pickaxe").durabilityUsed, sim.ops.filter((o) => o === "act").length === sim.ops.filter((o) => o === "deact").length], [true, "qa-site-a", "water", 0, [], false, 0, 0, true]);
    ok(!logs.some((l) => /speedrun-resume-no-lava/.test(l)), `unexpected dead-end log: ${logs.join("\n")}`);
    noteRun({ max: sim.budget.max, count: sim.budget.count, wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(b) truncated even at 1800: two descend ticks preserve site+phase water, 3rd tick recovers water_bucket and falls back", async () => {
    const { pool, sim, sc } = mk3B();
    const b1800 = S.speedrunBfsReachable(sim.bot, sim.bot.entity.position, 1800);
    eq([b1800.size, b1800.truncated, b1800.has(kk(1900, 0, 0))], [1800, true, false]);
    const logs = [], results = [];
    for (let i = 0; i < 3; i += 1) {
      sim.budget.count = 0; sim.budget.used = 0;
      const res = await S.executeSpeedrunCastStep(sim.bot, sim.state, pool, sim.ctx, null, (s) => logs.push(String(s)));
      results.push({ res, budget: sim.budget.count, goto: sim.gotoLog.at(-1), stalls: sc.stalls, stateSame: sim.state._speedrunCast === sc, stateNull: sim.state._speedrunCast === null, water: sim.worldAt(1901, 4, -1).name, wb: sim.item("water_bucket").count });
    }
    eq([results[0].res.reason, results[0].res.acted, results[0].res.fallback, results[0].budget, results[0].goto, results[0].stalls, results[0].stateSame, results[0].stateNull, results[0].water], ["speedrun-resume-descend", true, false, 1, { x: 1799.5, y: 0, z: 0.5 }, 1, true, false, "water"]);
    eq([results[1].res.reason, results[1].res.acted, results[1].res.fallback, results[1].budget, results[1].goto, results[1].stalls, results[1].stateSame, results[1].stateNull, results[1].water], ["speedrun-resume-descend", true, false, 1, { x: 1900.5, y: 0, z: 0.5 }, 2, true, false, "water"]);
    eq([results[2].res.reason, results[2].res.acted, results[2].res.fallback, results[2].stalls, results[2].stateNull, results[2].wb], ["speedrun-resume-no-lava", false, true, 2, true, 1]);
    ok(logs.some((l) => /fallback reason=speedrun-resume-no-lava .*liveLava=1 bfsSize=1800 truncated=true/.test(l)), `missing fallback log: ${logs.join("\n")}`);
    eq([sim.sneakTrue.length, sim.wet, sim.bot._toolLock, sim.item("iron_pickaxe").used, sim.item("iron_pickaxe").durabilityUsed], [0, [], false, 0, 0]);
    noteRun({ max: sim.budget.max, count: Math.max(results[0].budget, results[1].budget, results[2].budget), wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(c) honest dead-end: untruncated small plateau or liveLava=0 falls back on tick 1 with zero descend ticks", async () => {
    const site1 = siteObj({ ox: 10, oy: 0, oz: 0, key: "qa-site-c1" }), m1 = new Map();
    for (let x = 0; x < 10; x += 1) setB(m1, x, -1, 0, STONE); setB(m1, 3, 2, 0, WATER); setB(m1, 15, 0, 5, LAVA);
    const s1 = mkSim({ blocks: m1, items: mkItems({ wb: 0, bucket: 1 }), start: [0.5, 0, 0.5], pool: { key: "qa-resume-c1", pos: { x: 10, y: 0, z: 0 }, sources: [{ x: 15, y: 0, z: 5 }] } });
    const sc1 = withCast(s1, site1, "qa-resume-c1"), logs1 = [];
    const bfs1 = S.speedrunBfsReachable(s1.bot, s1.bot.entity.position, 420);
    eq([bfs1.size, bfs1.truncated], [10, false]);
    const r1 = await S.executeSpeedrunCastStep(s1.bot, s1.state, s1.pool, s1.ctx, null, (s) => logs1.push(String(s)));
    eq([r1.reason, r1.acted, r1.fallback, sc1.stalls, s1.state._speedrunCast, s1.item("water_bucket").count, s1.budget.count, s1.gotoLog], ["speedrun-resume-no-lava", false, true, 0, null, 1, 0, []]);
    ok(logs1.some((l) => /liveLava=1 bfsSize=10 truncated=false/.test(l)), `missing case1 log: ${logs1.join("\n")}`);
    const site2 = siteObj({ ox: 1900, oy: 0, oz: 0, key: "qa-site-c2" }), pool2 = { key: "qa-resume-c2", pos: { x: 1900, y: 0, z: 0 }, sources: [] };
    const s2 = mkSim({ blocks: mkCorridor({ len: 2000, watersEvery: 10, site: site2 }), items: mkItems({ wb: 0, bucket: 1 }), start: [0.5, 0, 0.5], pool: pool2 });
    const sc2 = withCast(s2, site2, "qa-resume-c2"), logs2 = [];
    const bfs2 = S.speedrunBfsReachable(s2.bot, s2.bot.entity.position, 420);
    eq([bfs2.size, bfs2.truncated], [420, true]);
    const r2 = await S.executeSpeedrunCastStep(s2.bot, s2.state, pool2, s2.ctx, null, (s) => logs2.push(String(s)));
    eq([r2.reason, r2.acted, r2.fallback, sc2.stalls, s2.state._speedrunCast, s2.item("water_bucket").count, s2.budget.count, s2.gotoLog], ["speedrun-resume-no-lava", false, true, 0, null, 1, 0, []]);
    ok(logs2.some((l) => /liveLava=0 .*truncated=true/.test(l)), `missing case2 log: ${logs2.join("\n")}`);
    eq([s1.sneakTrue.length, s2.sneakTrue.length, s1.wet, s2.wet], [0, 0, [], []]);
    noteRun({ max: s1.budget.max, count: 0, wet: 0, iron: [0, 0], sneak: 0 });
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) revert standCells sort to d-only without hops => picks 10-hop H instead of 1-hop G", async () => {
    const anchor = "(Number(b.current) - Number(a.current)) || (a.hops - b.hops) || (Math.abs(a.y - cury) - Math.abs(b.y - cury)) || (a.d - b.d) || a.cell.key.localeCompare(b.cell.key)";
    const MS = await loadMod("neg-a", (s) => rep(s, anchor, "(Number(b.current) - Number(a.current)) || (a.d - b.d) || a.cell.key.localeCompare(b.cell.key)"), "\nexport { standCells, placePhaseWater };");
    const { sim, bfs } = sim2A(MS), stands = stand2A(MS, sim, bfs);
    eq([stands[0].cell.key, stands[0].hops], [kk(1, 1, 0), 10]);
    const pSim = sim2A(MS).sim, pBfs = MS.speedrunBfsReachable(pSim.bot, pSim.bot.entity.position, 420);
    const pp = await MS.placePhaseWater(pSim.bot, { standBans: {}, phaseWater: false }, SITE_A, { water: [0, 0, 0] }, pSim.ctx, null, pBfs, () => {});
    eq([pp.reason, pSim.gotoLog, pSim.budget.count], ["speedrun-water", [{ x: 1.5, y: 1, z: 0.5 }], 1]);
  });
  await check("(b) disable [900,1800] expansion => QA-3a no longer scoops depth>420 lava", async () => {
    const anchor = "for (const cap of [900, 1800]) { bfs = speedrunBfsReachable(bot, bot.entity.position, cap); if (lavaReachableFrom(bot, sc, free, bfs) || !bfs.truncated) break; }";
    const ME = await loadMod("neg-b", (s) => rep(s, anchor, "{ /* qa-neg-b: expansion disabled */ }"));
    const { pool, sim } = mk3A(), res = await ME.executeSpeedrunCastStep(sim.bot, sim.state, pool, sim.ctx);
    eq([res.reason !== "speedrun-scoop", sim.item("lava_bucket").count, sim.events.filter((e) => e.type === "lava_scoop").length, res.reason], [true, 0, 0, "speedrun-resume-descend"]);
  });
  await check("(c) disable bfs.truncated => QA-3b wipes site on tick 1 instead of descending", async () => {
    const MC = await loadMod("neg-c", (s) => rep(s, "out.truncated = head < queue.length;", "out.truncated = false;"));
    const { pool, sim, sc } = mk3B(), res = await MC.executeSpeedrunCastStep(sim.bot, sim.state, pool, sim.ctx);
    eq([res.reason, res.fallback, res.acted, sc.stalls, sim.state._speedrunCast, sim.item("water_bucket").count], ["speedrun-resume-no-lava", true, false, 0, null, 1]);
  });
});

suite("[QA-5] immutable git audit 28369bb..380c610, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "28369bb", author = "380c610";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", portal = "agent/src/stages/overworld/portal.js", equip = "agent/src/stages/nether/equipment.js", exp = "agent/src/stages/nether/expedition.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +24/-17 (net +7, 619 lines, 18 exports), MOLD_PLAN/anchors preserved, 0 diff protected+frozen, no seed coords/4.2", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["24", "17", cast]]);
    ok(24 - 17 === 7 && 24 - 17 <= 35, "net budget");
    const src = git("show", `${author}:${cast}`), n = lines(src); eq([n, n <= 647], [619, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18); for (const nm of names) ok(nm in S, `export missing ${nm}`);
    eq([S.SPEEDRUN_REACH, S.EYE_STAND, S.EYE_SNEAK], [4.0, 1.62, 1.27]);
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(git("show", `${base}:${cast}`)));
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN not frozen");
    for (const tok of ["if (rawSources < 14 || sources.length < 10)", "if (sc.stalls >= 3)", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "phase0SealCell", "const pts =", "slice(0, 3)"]) ok(src.includes(tok), `anchor missing: ${tok}`);
    const dFile = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dFile.filter((l) => /^\+(?!\+)/.test(l)), removed = dFile.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [24, 17]);
    const econ = "agent/src/stages/nether/economy-turbo.js";
    for (const f of [portal, equip, exp, "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|sneak\s*=\s*true|setControlState\("sneak", true\)|\b(?:103|105|107|108|109|110),6[0-5],18[6-9]\b|\b105,65,189\b/)
    eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    assert.ok(ledger.length >= 5, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak], [true, true, 0, [0, 0], 0]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"380c610"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
