// m2b45-qa independent adversarial suite for pinned author range bf87e46..e9a53bd (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import BlockFactory from "prismarine-block";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [], noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron], [true, true, 0, [0, 0]]); };
function suite(name, run) {
  test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); });
}

const PURL = new URL("../src/stages/overworld/portal.js?m2b45qa", import.meta.url), SURL = new URL("../src/stages/overworld/speedrun-cast.js?m2b45qa", import.meta.url);
const NPURL = new URL("../src/stages/overworld/portal.js?m2b45qa-neg", import.meta.url), NSURL = new URL("../src/stages/overworld/speedrun-cast.js?m2b45qa-neg", import.meta.url);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id === PURL.href) return { ...mod, source: mod.source + `\nexport { runLavaMold, footingSafe };` };
  if (id === SURL.href) return { ...mod, source: mod.source + `\nexport { speedrunGoto };` };
  if (id === NPURL.href) return { ...mod, source: rep(String(mod.source), "if (!bot?.entity?.onGround && AIR_RE.test(belowName) && !below?.waterlogged) {", "if (false) {") + `\nexport { footingSafe };` };
  if (id === NSURL.href) { let s = String(mod.source); s = rep(s, "{ get: () => value, set() {}, configurable: true, enumerable: desc ? desc.enumerable : true }", "{ value, writable: true, configurable: true, enumerable: desc ? desc.enumerable : true }"); s = rep(s, "if (rawSources < 14 || sources.length < 10)", "if (false)"); s = rep(s, "if (sc.stalls >= 3) return await escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, res);", "if (false) return await escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, res);"); return { ...mod, source: s }; }
  return mod;
} });
const P = await import(PURL), S = await import(SURL), NP = await import(NPURL), NS = await import(NSURL); hook.deregister();

const B = (name, { bb, wl = false, sky = 15, level = 0 } = {}) => ({ name, boundingBox: bb ?? (/^(air|cave_air|void_air|short_grass|tall_grass|water|lava|flowing_lava|fire|soul_fire|nether_portal)$/.test(name) ? "empty" : "block"), waterlogged: wl, skyLight: sky, getProperties: () => ({ level }) });
const AIR = B("air"), STONE = B("stone"), GRASS = B("grass_block"), LAVA = B("lava"), WATER = B("water"), OBS = B("obsidian"), COBBLE = B("cobblestone"), NETHER = B("nether_portal", { bb: "empty" }), BEDROCK = B("bedrock");
const WL_SLAB = B("oak_slab", { wl: true }), MAGMA = B("magma_block"), FIRE = B("fire"), SHORT = B("short_grass");
const fluidOrHot = (b) => !!b && (b.waterlogged || /^(water|flowing_water|lava|flowing_lava|bubble_column|fire|soul_fire|magma_block)$/.test(String(b.name)));
const sneakZero = (log) => log.every((x) => x === false);

const SITE = { ox: 137, oy: 72, oz: -53, ux: 1, uz: 0, wx: 0, wz: 1 }, LAKE_Y = SITE.oy - 1, PL = S.SPEEDRUN_MOLD_PLAN;
const scell = ([u, vv, w]) => ({ x: SITE.ox + u, y: SITE.oy + vv, z: SITE.oz + w });
const setOf = (arr) => new Set(arr.map((c) => { const p = scell(c); return kk(p.x, p.y, p.z); }));
const FRAME = setOf(PL.frame), INT = setOf(PL.interior), MOLD = setOf(PL.mold), LIP = setOf(PL.lip), PLAT = new Set();
for (let u = 0; u <= 4; u += 1) for (const w of [1, 2]) PLAT.add(kk(SITE.ox + u, SITE.oy, SITE.oz + w));
const TERR = new Set([kk(SITE.ox, SITE.oy + 1, SITE.oz + 1), kk(SITE.ox + 3, SITE.oy + 1, SITE.oz + 1)]);
const DOCK = new Set([kk(SITE.ox + 4, SITE.oy, SITE.oz), kk(SITE.ox + 5, SITE.oy, SITE.oz)]);
const BLOCKERS = new Set([kk(SITE.ox + 1, SITE.oy + 3, SITE.oz + 1), kk(SITE.ox + 1, SITE.oy, SITE.oz - 1)]), PUDDLE = new Set([kk(SITE.ox - 1, SITE.oy + 1, SITE.oz)]);
const LAKE = new Set(); for (let du = -8; du <= 11; du += 1) for (let dw = -10; dw <= 0; dw += 1) LAKE.add(kk(SITE.ox + du, LAKE_Y, SITE.oz + dw));
LAKE.delete(kk(SITE.ox + 4, LAKE_Y, SITE.oz));
const SRCS = [...LAKE].map((k) => { const [x, y, z] = k.split(",").map(Number); return { x, y, z }; });

function worldOf(blocks, x, y, z) {
  const k = kk(x, y, z);
  if (blocks && blocks.has(k)) return blocks.get(k);
  if (FRAME.has(k) || INT.has(k)) return AIR;
  if (MOLD.has(k) || LIP.has(k)) return STONE;
  if (PLAT.has(k) || TERR.has(k) || DOCK.has(k)) return GRASS;
  if (BLOCKERS.has(k)) return BEDROCK;
  if (PUDDLE.has(k)) return WATER;
  return y === LAKE_Y && LAKE.has(k) ? LAVA : AIR;
}

function lakeScene({ waterBuckets = 1, digThrows = false, placeThrows = false, activateThrows = false, iron = null, stonePick = true } = {}) {
  const blocks = new Map(), events = [], sneakLog = [], equipLog = [], gotoLog = [], logs = [], wet = [];
  const ironPick = iron || { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
  const items = [ironPick, ...(stonePick ? [{ name: "stone_pickaxe", count: 1, maxDurability: 131, used: 0, durabilityUsed: 0 }] : []), { name: "water_bucket", count: waterBuckets }, { name: "bucket", count: 1 }, { name: "flint_and_steel", count: 1 }, { name: "cobblestone", count: 64 }];
  const item = (n) => items.find((i) => i.name === n && i.count > 0);
  const addItem = (n) => { let it = items.find((i) => i.name === n) || item(n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; };
  const takeItem = (n) => { const it = items.find((i) => i.name === n && i.count > 0) || addItem(n); it.count -= 1; return it; };
  const bot = new EventEmitter();
  Object.assign(bot, { registry: { blocksByName: {} }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 }, health: 20, food: 20, entity: { position: v(SITE.ox + 1.5, SITE.oy + 1, SITE.oz + 2.5), velocity: v(0, 0, 0), height: 1.8, onGround: true, effects: {} }, inventory: { items: () => items, slots: [] }, findBlocks: () => [], findBlock: () => null, heldItem: ironPick, pathfinder: { movements: { canDig: true }, setGoal() {} }, clearControlStates: () => {}, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), o = Object.create(worldOf(blocks, x, y, z)); o.position = v(x, y, z); return o; } });
  bot._sneak = false; bot.setControlState = (n, on) => { if (n === "sneak") { sneakLog.push(on); bot._sneak = !!on; } };
  let aim = null; bot.lookAt = async (pt) => { aim = pt; }; bot.equip = async (it) => { equipLog.push(it?.name); bot.heldItem = it; return true; };
  const heldName = () => bot.heldItem?.name;
  const targetFromAim = () => {
    if (!aim) throw new Error("no aim");
    const fx = Math.floor(aim.x), fy = Math.floor(aim.y), fz = Math.floor(aim.z), near = (q) => Math.abs(q - Math.round(q)) < 1e-6;
    const solid = (b) => b.boundingBox === "block", open = (b) => b.boundingBox === "empty" && b.name !== "obsidian" && b.name !== "nether_portal";
    const tryAxis = (ax, p) => { const c1 = { x: fx, y: fy, z: fz }, c2 = { x: fx, y: fy, z: fz }; if (ax === "x") { c1.x = p; c2.x = p - 1; } else if (ax === "y") { c1.y = p; c2.y = p + 1; } else { c1.z = p; c2.z = p - 1; } const b1 = worldOf(blocks, c1.x, c1.y, c1.z), b2 = worldOf(blocks, c2.x, c2.y, c2.z); if (solid(b1) && open(b2)) return c2; if (solid(b2) && open(b1)) return c1; return null; };
    for (const [ax, q] of [["x", aim.x], ["y", aim.y], ["z", aim.z]]) if (near(q)) { const r = tryAxis(ax, Math.round(q)); if (r) return r; }
    return { x: fx, y: fy, z: fz };
  };
  const waterCells = new Set(), pourFirst = { done: false };
  bot.activateItem = async () => {
    if (activateThrows) throw new Error("activate reject");
    const held = heldName(), t = targetFromAim(), k = kk(t.x, t.y, t.z), cur = worldOf(blocks, t.x, t.y, t.z);
    if (held === "water_bucket") { blocks.set(k, WATER); waterCells.add(k); takeItem("water_bucket"); addItem("bucket"); bot.heldItem = item("bucket"); events.push({ type: "water_place", cell: k }); }
    else if (held === "bucket") {
      if (cur.name === "water") { blocks.set(k, AIR); waterCells.delete(k); takeItem("bucket"); addItem("water_bucket"); bot.heldItem = item("water_bucket"); events.push({ type: "water_scoop", cell: k }); }
      else if (cur.name === "lava") { blocks.set(k, AIR); takeItem("bucket"); addItem("lava_bucket"); bot.heldItem = item("lava_bucket"); events.push({ type: "lava_scoop", cell: k }); }
      else throw new Error(`bucket at non-fluid ${cur.name} ${k}`);
    } else if (held === "lava_bucket") {
      const res = cur.name === "water" || waterCells.size > 0 ? (pourFirst.done ? "obsidian" : ((pourFirst.done = true), "cobblestone")) : "obsidian";
      blocks.set(k, res === "obsidian" ? OBS : COBBLE); takeItem("lava_bucket"); addItem("bucket"); bot.heldItem = item("bucket"); events.push({ type: "lava_place", cell: k, res });
    } else if (held === "flint_and_steel") { for (const c of INT) { const [x, y, z] = c.split(",").map(Number); blocks.set(c, NETHER); } events.push({ type: "ignite", cell: k }); }
    else throw new Error(`unexpected activate ${held}`);
    return true;
  };
  bot.placeBlock = async (ref, face) => { if (placeThrows) throw new Error("placeBlock threw"); const p = ref.position.offset(face.x, face.y, face.z), x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); blocks.set(kk(x, y, z), COBBLE); events.push({ type: "place", cell: kk(x, y, z) }); return true; };
  bot.dig = async (b) => {
    const x = Math.floor(b.position.x), y = Math.floor(b.position.y), z = Math.floor(b.position.z), k = kk(x, y, z);
    events.push({ type: "dig", cell: k, tool: heldName(), lock: !!bot._toolLock });
    if (digThrows) throw new Error("dig reject");
    if (bot.heldItem?.used !== undefined) { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; }
    blocks.set(k, AIR);
    const bp = bot.entity.position; if (Math.floor(bp.x) === x && Math.floor(bp.z) === z && Math.floor(bp.y) - 1 === y) bot.entity.position = v(bp.x, bp.y - 1, bp.z);
    return true;
  };
  const state = {}, budget = { count: 0, used: 0, max: 2 };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") { logs.push(`UNEXPECTED ${cmd.type}`); return { ok: false, message: "unexpected" }; }
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    if (fluidOrHot(worldOf(blocks, tx, ty, tz)) || fluidOrHot(worldOf(blocks, tx, ty + 1, tz))) wet.push(kk(tx, ty, tz));
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  const pool = { key: "m2b45-lake", pos: { x: SITE.ox + 1.5, y: LAKE_Y, z: SITE.oz - 1.5 }, shore: { x: SITE.ox + 1.5, y: SITE.oy + 1, z: SITE.oz + 2.5 }, count: SRCS.length, accessible: SRCS.length, sources: SRCS };
  return { bot, items, state, ctx, pool, budget, blocks, events, sneakLog, equipLog, gotoLog, logs, wet, ironPick, worldAt: (x, y, z) => worldOf(blocks, x, y, z), reset: () => { budget.count = 0; budget.used = 0; } };
}

async function runPipeline(sc, { max = 70, stopOnIgnite = true } = {}) {
  const results = []; let lit = false, stuck = null, maxCount = 0;
  for (let i = 0; i < max; i += 1) {
    sc.reset(); const ev0 = sc.events.length;
    const res = await P.runLavaMold(sc.bot, sc.ctx, sc.pool, { active: false, gotoBudget: sc.budget });
    results.push(res); maxCount = Math.max(maxCount, sc.budget.count);
    eq([sc.budget.max <= 2, sc.budget.count <= 2], [true, true], `gotoBudget beat ${i}`);
    const bp = sc.bot.entity.position, fx = Math.floor(bp.x), fy = Math.floor(bp.y), fz = Math.floor(bp.z);
    for (const yy of [fy, fy + 1]) if (fluidOrHot(sc.worldAt(fx, yy, fz))) throw new Error(`feet/head fluid at ${fx},${yy},${fz} beat ${i}`);
    const aux = [...INT].filter((k) => { const [x, y, z] = k.split(",").map(Number), b = sc.worldAt(x, y, z); return !["air", "nether_portal", "water", "flowing_water"].includes(b.name); });
    if (aux.length) throw new Error(`aux block in interior ${aux[0]} beat ${i}`);
    if (sc.ironPick.used !== 0 || sc.ironPick.durabilityUsed !== 0) throw new Error("iron_pickaxe touched");
    if (sc.wet.length) throw new Error(`wet goto ${sc.wet.join(",")}`);
    if (res?.reason === "cast-lit-unverified") throw new Error(`handleMoldOutcome rejected the lit portal: ${res.message}`);
    if (res?.reason === "cast-kit-missing" || /casting kit missing: water_bucket/.test(String(res?.message || ""))) { stuck = res; break; }
    if (res?.fallback === true && !sc.events.slice(ev0).some((e) => e.type === "ignite")) { stuck = res; break; }
    if (stopOnIgnite && sc.events.slice(ev0).some((e) => e.type === "ignite")) { lit = true; break; }
  }
  return { results, lit, stuck, maxCount };
}

suite("[QA-1] SPEEDRUN_MOLD_PLAN geometry, two-phase water, cobblestone, full runLavaMold -> handleMoldOutcome -> PORTAL_LIT", async (check) => {
  await check("(a) frozen plan shape, collisions, pourRef solids and all work faces reachable <= 4.0 from w=+1/+2", () => {
    eq([PL.frame.length, PL.interior.length, PL.mold.length, PL.lip.length, PL.phases.length, PL.phases.map((p) => p.cells.length), Object.keys(PL.pourRef).length], [10, 6, 17, 2, 2, [5, 5], 10]);
    eq([Object.isFrozen(PL), Object.isFrozen(PL.frame), Object.isFrozen(PL.frame[0]), Object.isFrozen(PL.phases[0]), Object.isFrozen(PL.pourRef), Object.isFrozen(PL.mold)], [true, true, true, true, true, true]);
    const sK = (c) => c.join(","), f = new Set(PL.frame.map(sK)), it = new Set(PL.interior.map(sK)), mo = new Set(PL.mold.map(sK)), li = new Set(PL.lip.map(sK));
    eq([[...mo].filter((c) => it.has(c) || f.has(c)), [...li].filter((c) => it.has(c) || f.has(c)), [...it].filter((c) => f.has(c))], [[], [], []]);
    const phaseCells = PL.phases.flatMap((p) => p.cells.map(sK));
    eq([phaseCells.length, phaseCells.every((c) => f.has(c)), new Set(phaseCells).size], [10, true, 10]);
    for (const [cell, [ref]] of Object.entries(PL.pourRef)) assert.ok(f.has(sK(ref)) || mo.has(sK(ref)), `pourRef ${cell} ref not solid`);
    eq(PL.phases.map((p) => p.water), [[1, 4, -1], [2, 4, -1]]);
    eq([S.SPEEDRUN_REACH, /4\.2/.test(readFileSync(new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url), "utf8"))], [4.0, false]);
    const stands = [], wd = ([du, dv, dw]) => ({ x: du * SITE.ux + dw * SITE.wx, y: dv, z: du * SITE.uz + dw * SITE.wz });
    for (let u = 0; u < 4; u += 1) for (const w of [1, 2]) stands.push({ x: u + 0.5, y: 2.62, z: w + 0.5 });
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), chk = (label, p) => { const d = Math.min(...stands.map((s) => dist(s, p))); assert.ok(d <= 4.0 + 1e-9, `${label} reach ${d}`); };
    for (const [cell, [ref, dir]] of Object.entries(PL.pourRef)) { const d = wd(dir); chk(`pour ${cell}`, { x: ref[0] + 0.5 + d.x * 0.5, y: ref[1] + 0.5 + d.y * 0.5, z: ref[2] + 0.5 + d.z * 0.5 }); }
    chk("light", { x: 1.5, y: 1.0, z: 0.5 });
    for (const c of [...PL.lip, ...PL.frame, ...PL.interior]) chk(`point ${c}`, { x: c[0] + 0.5, y: c[1] + 0.5, z: c[2] + 0.5 });
    const solids = new Set(); for (let u = 0; u <= 4; u += 1) for (const w of [1, 2]) solids.add(`${u},0,${w}`);
    for (const c of PL.mold) {
      const opts = [];
      for (const [dx, dy, dz] of [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) if (solids.has(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`)) opts.push({ x: c[0] + 0.5 + dx * 0.5, y: c[1] + 0.5 + dy * 0.5, z: c[2] + 0.5 + dz * 0.5 });
      assert.ok(opts.length > 0, `mold ${c} has no existing solid support face`);
      const best = Math.min(...opts.map((p) => Math.min(...stands.map((s) => dist(s, p)))));
      assert.ok(best <= 4.0 + 1e-9, `mold ${c} support face reach ${best}`); solids.add(c.join(","));
    }
  });
  await check("(b) standard kit (1 water_bucket) runLavaMold cast must complete and light the portal", async () => {
    const sc = lakeScene({ waterBuckets: 1 }); sc.reset();
    const cool = await S.coolStarterPadStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s)); sc.reset();
    assert.ok(cool?.ok && cool.acted && cool.cooled, `cool unexpected ${JSON.stringify(cool)}`);
    assert.ok(sneakZero(sc.sneakLog), `sneak=true after cool: ${sc.sneakLog}`); eq(sc.bot._sneak, false);
    const wb0 = sc.items.find((i) => i.name === "water_bucket")?.count || 0, site = S.planSpeedrunSite(sc.bot, sc.state, sc.pool);
    assert.ok(site && site.key === `${SITE.ox},${SITE.oy},${SITE.oz},x` && site.needed === 10, `plan ${JSON.stringify(site)}`);
    const run = await runPipeline(sc, { max: 12 });
    assert.ok(run.lit, `standard kit stalled before PORTAL_LIT: ${run.stuck?.reason || ""} ${run.stuck?.message || ""}`);
    eq(sc.items.find((i) => i.name === "water_bucket")?.count || 0, wb0, "water_bucket lost");
  });
  await check("(c) spare water_bucket isolates the gate: 2-phase water, stone_pickaxe cobble/lip, 10/10 obsidian, 6/6 portal, handleMoldOutcome lit", async () => {
    const sc = lakeScene({ waterBuckets: 2 }); sc.reset();
    const cool = await S.coolStarterPadStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s)); sc.reset();
    assert.ok(cool?.ok && cool.acted && cool.cooled, "coolStarterPadStep failed");
    const ev0 = sc.events.length, wb0 = sc.items.find((i) => i.name === "water_bucket")?.count || 0, site = S.planSpeedrunSite(sc.bot, sc.state, sc.pool);
    assert.ok(site && site.key === `${SITE.ox},${SITE.oy},${SITE.oz},x`, "planSpeedrunSite null/wrong");
    const run = await runPipeline(sc);
    assert.ok(run.lit, `pipeline did not light: ${run.stuck?.reason || ""} ${run.stuck?.message || ""} beats=${run.results.length}`);
    const evs = sc.events.slice(ev0), wc0 = kk(SITE.ox + 1, SITE.oy + 4, SITE.oz - 1), wc1 = kk(SITE.ox + 2, SITE.oy + 4, SITE.oz - 1), wEv = evs.filter((e) => e.type.startsWith("water"));
    eq(wEv.map((e) => [e.type, e.cell]), [["water_place", wc0], ["water_scoop", wc0], ["water_place", wc1], ["water_scoop", wc1]]);
    assert.ok(evs.findIndex((e) => e.type === "water_scoop" && e.cell === wc0) < evs.findIndex((e) => e.type === "water_place" && e.cell === wc1), "transfer before scoop");
    eq(sc.items.find((i) => i.name === "water_bucket")?.count || 0, wb0, "water_bucket lost");
    const cobbleCell = kk(SITE.ox + 1, SITE.oy, SITE.oz), cobblePours = evs.filter((e) => e.type === "lava_place" && e.res === "cobblestone");
    eq([cobblePours.length, cobblePours[0]?.cell], [1, cobbleCell]);
    const digs = evs.filter((e) => e.type === "dig"), cobbleDig = digs.filter((e) => e.cell === cobbleCell), lipDigs = digs.filter((e) => [...LIP].includes(e.cell));
    eq(digs.filter((e) => e.tool === "iron_pickaxe").length, 0);
    eq([cobbleDig.length, cobbleDig.every((e) => e.tool === "stone_pickaxe" && e.lock === true)], [1, true]);
    eq([lipDigs.length, lipDigs.every((e) => e.tool === "stone_pickaxe" && e.lock === true), [...LIP].every((k) => sc.worldAt(...k.split(",").map(Number)).name === "air")], [2, true, true]);
    eq([[...FRAME].filter((k) => sc.worldAt(...k.split(",").map(Number)).name === "obsidian").length, [...INT].filter((k) => sc.worldAt(...k.split(",").map(Number)).name === "nether_portal").length], [10, 6]);
    const pPortal = { x: SITE.ox + 1, y: SITE.oy + 1, z: SITE.oz };
    assert.ok((sc.state.sites?.portal || []).some((p) => p.x === pPortal.x && p.y === pPortal.y && p.z === pPortal.z), "enterAfterLight siteRecord missing portal");
    const last = run.results[run.results.length - 1];
    assert.ok(["portal-entry-supply", "cast-lava-portal"].includes(last?.reason) || /portal lit|entered the_nether|PORTAL_LIT/.test(String(last?.message)), `join result ${last?.reason} ${last?.message}`);
    eq([sc.wet, sneakZero(sc.sneakLog), sc.bot._sneak, sc.bot._toolLock || false], [[], true, false, false]);
    noteRun({ max: sc.budget.max, count: run.maxCount, wet: sc.wet.length, iron: [sc.ironPick.used, sc.ironPick.durabilityUsed] });
  });
  await check("(d) an existing state._lavaMold i=2 is not overridden by the speedrun-cast branch", async () => {
    const sc = lakeScene({ waterBuckets: 1 }); sc.state._lavaMold = { i: 2 }; let calls = 0;
    sc.ctx.castPortalLavaMold = () => { calls += 1; return { ok: true, message: "legacy-mold" }; }; sc.reset();
    const res = await P.runLavaMold(sc.bot, sc.ctx, sc.pool, { active: false, gotoBudget: sc.budget });
    eq([calls, own(sc.state, "_speedrunCast"), sc.state._lavaMold?.i], [1, false, 2]);
    assert.ok(!String(res?.reason || "").startsWith("speedrun-"), `speedrun branch ran: ${res?.reason}`);
    eq([sc.budget.count <= 2, sc.wet, sc.ironPick.used, sc.ironPick.durabilityUsed, sneakZero(sc.sneakLog), sc.bot._sneak], [true, [], 0, 0, true, false]);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: [sc.ironPick.used, sc.ironPick.durabilityUsed] });
  });
});

suite("[QA-2] pre-build BFS gate, sneak/_toolLock finally on throw, reach boundary, deterministic fallback/escalation", async (check) => {
  const minPlan = (ox, oy, oz, srcs) => {
    const lakeY = oy - 1, loc = (u, vv, w) => ({ x: ox + u, y: oy + vv, z: oz + w }), fS = new Set(), iS = new Set(), mS = new Set();
    for (const c of PL.frame) { const p = loc(...c); fS.add(kk(p.x, p.y, p.z)); }
    for (const c of PL.interior) { const p = loc(...c); iS.add(kk(p.x, p.y, p.z)); }
    for (const c of PL.mold) { const p = loc(...c); mS.add(kk(p.x, p.y, p.z)); }
    const sMap = new Map(srcs.map((s) => [kk(s.x, s.y, s.z), LAVA])), blocker = kk(Math.floor(loc(0, 3, 1).x), Math.floor(loc(0, 3, 1).y), Math.floor(loc(0, 3, 1).z));
    const blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), k = kk(x, y, z); if (sMap.has(k)) return sMap.get(k); if (fS.has(k)) return OBS; if (iS.has(k)) return AIR; if (mS.has(k)) return STONE; if (k === blocker) return BEDROCK; return AIR; };
    const bot = { entity: { position: v(ox + 1.5, oy + 1, oz + 2.5) }, blockAt }, bfs = new Map();
    for (let u = 0; u < 4; u += 1) bfs.set(kk(ox + u, oy + 1, oz + 2), 0);
    return { bot, bfs, lakeY, pool: { key: "m2b45-reach", pos: { x: ox + 1.5, y: lakeY, z: oz - 1.5 }, shore: { x: ox + 1.5, y: oy + 1, z: oz + 2.5 }, count: srcs.length, sources: srcs } };
  };
  await check("(a) reach boundary: <=4.0 accepted, just-over-4.0 (4.002m) rejected; no 4.2 drift", () => {
    const ox = 211, oy = 84, oz = 37, lakeY = oy - 1, far = [...Array(12)].map((_, i) => ({ x: ox + 20 + i, y: lakeY, z: oz - 8 })), lakeTouch = { x: ox, y: lakeY, z: oz - 1 }, acceptSrc = { x: ox + 4, y: lakeY, z: oz }, rejectSrc = { x: ox + 7, y: oy + 2, z: oz + 2 };
    const dAccept = Math.hypot(1, 3.12, 2), dReject = Math.hypot(4, 0.12, 0);
    assert.ok(dAccept <= 4.0 && dAccept > 3.8, `accept d=${dAccept}`); assert.ok(dReject > 4.0 && dReject < 4.01, `reject d=${dReject}`);
    const A = minPlan(ox, oy, oz, [lakeTouch, acceptSrc, ...far]), siteA = S.planSpeedrunSite(A.bot, {}, A.pool, { bfsMap: A.bfs });
    eq([S.SPEEDRUN_REACH, siteA?.key, siteA?.needed, siteA?.scoopStands?.length > 0], [4.0, `${ox},${oy},${oz},x`, 0, true]);
    const R = minPlan(ox, oy, oz, [lakeTouch, rejectSrc, ...far]); eq(S.planSpeedrunSite(R.bot, {}, R.pool, { bfsMap: R.bfs }), null);
  });
  await check("(b) covered/cramped y=lakeY+1 stand rejected by BFS; reachable rim y=lakeY+2 accepted and forces sneak", async () => {
    const ox = 300, oy = 71, oz = 80, lakeY = oy, far = [...Array(14)].map((_, i) => ({ x: ox + 20 + i, y: lakeY, z: oz + 20 }));
    const sMap = new Map(far.map((s) => [kk(s.x, s.y, s.z), LAVA])), floor = new Set(), roof = new Set();
    for (let u = 0; u < 4; u += 1) { floor.add(kk(ox + u, lakeY, oz + 2)); roof.add(kk(ox + u, lakeY + 2, oz + 2)); }
    const blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), k = kk(x, y, z); if (sMap.has(k)) return LAVA; if (floor.has(k) || roof.has(k)) return STONE; return AIR; };
    const bot = { entity: { position: v(ox + 1.5, lakeY + 1, oz + 2.5), onGround: true }, blockAt }, bfs = S.speedrunBfsReachable(bot, bot.entity.position, 420);
    eq(bfs.size, 0);
    eq(S.planSpeedrunSite(bot, {}, { key: "m2b45-covered", pos: { x: ox, y: lakeY, z: oz }, shore: { x: ox, y: lakeY + 1, z: oz }, count: far.length, sources: far }), null);
    const sc = lakeScene({ waterBuckets: 1 }); sc.reset();
    const site = S.planSpeedrunSite(sc.bot, sc.state, sc.pool);
    assert.ok(site && site.key === `${SITE.ox},${SITE.oy},${SITE.oz},x`, "rim y=lakeY+2 site not accepted");
    const cool = await S.coolStarterPadStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s)); sc.reset();
    assert.ok(cool?.ok, `rim cool failed: ${cool?.message}`);
    eq([sneakZero(sc.sneakLog), sc.sneakLog.length >= 2, sc.sneakLog.every((x) => typeof x === "boolean"), sc.bot._sneak], [true, true, true, false]);
  });
  await check("(c) BFS maxNodes=420 cap and |dy|<=1 step bound on flat/2-block step worlds", () => {
    const flat = (x, y, z) => (y <= 0 ? STONE : AIR), botF = { entity: { position: v(0.5, 1, 0.5), onGround: true }, blockAt: (p) => flat(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }, bf = S.speedrunBfsReachable(botF, botF.entity.position, 420);
    eq(bf.size, 420);
    assert.ok([...bf.keys()].every((k) => { const y = Number(k.split(",")[1]); return y >= 0 && y <= 2; }), "BFS left |dy|<=1");
    const step = (x, y, z) => (y <= (x >= 2 ? 2 : 0) ? STONE : AIR), botS = { entity: { position: v(0.5, 1, 0.5), onGround: true }, blockAt: (p) => step(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }, bs = S.speedrunBfsReachable(botS, botS.entity.position, 420);
    eq([...bs.keys()].filter((k) => Number(k.split(",")[0]) >= 2).length, 0);
  });
  await check("(d) throw/reject injections: sneak always false and bot._toolLock always released", async () => {
    const c = lakeScene({ waterBuckets: 1, activateThrows: true }); c.reset();
    const cool = await S.coolStarterPadStep(c.bot, c.state, c.pool, c.ctx, null, (s) => c.logs.push(s)); c.reset();
    eq([cool?.ok || false, sneakZero(c.sneakLog), c.bot._sneak, c.bot._toolLock || false, c.ironPick.used, c.ironPick.durabilityUsed], [false, true, false, false, 0, 0]);
    const scP = lakeScene({ waterBuckets: 1, placeThrows: true }), missing = scell([2, 1, 1]); scP.blocks.set(kk(missing.x, missing.y, missing.z), AIR);
    const siteP = S.planSpeedrunSite(scP.bot, scP.state, scP.pool); assert.ok(siteP, "site plan for place throw null");
    scP.state._speedrunCast = { poolKey: scP.pool.key, site: siteP, siteKey: siteP.key, stage: "build", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1 }; scP.reset();
    const resP = await S.executeSpeedrunCastStep(scP.bot, scP.state, scP.pool, scP.ctx, null, (s) => scP.logs.push(s));
    eq([resP?.acted === true, sneakZero(scP.sneakLog), scP.bot._sneak, scP.bot._toolLock || false, scP.events.some((e) => e.type === "place")], [false, true, false, false, false]);
    assert.match(String(resP?.message), /placeBlock threw/);
    const scD = lakeScene({ waterBuckets: 1, digThrows: true }), siteD = S.planSpeedrunSite(scD.bot, scD.state, scD.pool); assert.ok(siteD, "site plan for dig throw null");
    const c0 = scell([1, 0, 0]), wc0 = scell([1, 4, -1]); scD.blocks.set(kk(c0.x, c0.y, c0.z), COBBLE); scD.blocks.set(kk(wc0.x, wc0.y, wc0.z), WATER); scD.bot.entity.position = v(SITE.ox + 3.5, SITE.oy + 2, SITE.oz + 1.5);
    scD.state._speedrunCast = { poolKey: scD.pool.key, site: siteD, siteKey: siteD.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1 }; scD.reset();
    const resD = await S.executeSpeedrunCastStep(scD.bot, scD.state, scD.pool, scD.ctx, null, (s) => scD.logs.push(s)), dEv = scD.events.filter((e) => e.type === "dig");
    eq([resD?.acted === true, resD?.fallback === true, scD.bot._toolLock || false, dEv.length, dEv[0]?.tool, dEv[0]?.lock, scD.ironPick.used, scD.ironPick.durabilityUsed], [false, false, false, 1, "stone_pickaxe", true, 0, 0]);
  });
  await check("(e) fast fallback rawSources<14 / no water_bucket writes zero state keys", async () => {
    const mkBot = (inv) => ({ entity: { position: v(10.5, 64, 20.5), onGround: true }, blockAt: () => AIR, inventory: { items: () => inv, slots: [] }, placeBlock: async () => {}, activateItem: async () => {}, equip: async () => {}, lookAt: async () => {} });
    const st1 = {}, p13 = { key: "m2b45-13", pos: { x: 10, y: 63, z: 20 }, count: 13, sources: [...Array(13)].map((_, i) => ({ x: 20 + i, y: 63, z: 30 })) };
    const r1 = await S.executeSpeedrunCastStep(mkBot([{ name: "water_bucket", count: 1 }]), st1, p13, { sleep: async () => {} }, null, null);
    eq([r1.fallback, r1.reason, Object.keys(st1).length], [true, "speedrun-lake", 0]);
    const srcs = [...Array(14)].map((_, i) => ({ x: 20 + i, y: 63, z: 30 })), lavaMap = new Map(srcs.map((s) => [kk(s.x, s.y, s.z), LAVA])), b2 = mkBot([{ name: "cobblestone", count: 64 }]);
    b2.blockAt = (p) => lavaMap.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR;
    const st2 = {}, r2 = await S.executeSpeedrunCastStep(b2, st2, { key: "m2b45-14", pos: { x: 20, y: 63, z: 30 }, count: 14, sources: srcs }, { sleep: async () => {} }, null, null);
    eq([r2.fallback, /water_bucket/.test(String(r2.message)), Object.keys(st2).length], [true, true, 0]);
  });
  await check("(f) stalls>=3 escalation scoops water, bans site 90s (isolated), resets cast; runLavaMold sets pool fallback 90s and falls into lava-mold", async () => {
    const sc = lakeScene({ waterBuckets: 0, digThrows: true }), site = S.planSpeedrunSite(sc.bot, sc.state, sc.pool); assert.ok(site, "site plan for escalation null");
    const c0 = scell([1, 0, 0]), wc0 = scell([1, 4, -1]); sc.blocks.set(kk(c0.x, c0.y, c0.z), COBBLE); sc.blocks.set(kk(wc0.x, wc0.y, wc0.z), WATER);
    sc.state._speedrunCast = { poolKey: sc.pool.key, site, siteKey: site.key, stage: "cast", stalls: 2, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1 }; sc.reset();
    const res = await S.executeSpeedrunCastStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s)), banTtl = Number(sc.state._speedrunBannedSites?.[site.key] || 0) - Date.now();
    eq([res.fallback, sc.state._speedrunCast, sc.worldAt(wc0.x, wc0.y, wc0.z).name, sc.events.some((e) => e.type === "water_scoop" && e.cell === kk(wc0.x, wc0.y, wc0.z)), sc.items.find((i) => i.name === "water_bucket")?.count || 0, banTtl > 88000 && banTtl <= 90000], [true, null, "air", true, 1, true]);
    eq([sneakZero(sc.sneakLog), sc.bot._sneak, sc.bot._toolLock || false], [true, false, false]);
    assert.ok(S.planSpeedrunSite(sc.bot, {}, sc.pool), "stateB sees banned site");
    const sc2 = lakeScene({ waterBuckets: 1, digThrows: true }), site2 = S.planSpeedrunSite(sc2.bot, sc2.state, sc2.pool); assert.ok(site2, "site2 plan null");
    sc2.blocks.set(kk(c0.x, c0.y, c0.z), COBBLE); sc2.blocks.set(kk(wc0.x, wc0.y, wc0.z), WATER);
    sc2.state._speedrunCast = { poolKey: sc2.pool.key, site: site2, siteKey: site2.key, stage: "cast", stalls: 2, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1 }; sc2.state._portalPoolBans = { [sc2.pool.key]: Date.now() + 60000 }; sc2.reset();
    const t0 = Date.now(), res2 = await P.runLavaMold(sc2.bot, sc2.ctx, sc2.pool, { active: false, gotoBudget: sc2.budget }), ttl = Number(sc2.state._speedrunFallbackForPool?.[sc2.pool.key] || 0) - Date.now();
    eq([res2?.reason, sc2.state._speedrunCast, ttl > 88000 && ttl <= 90000, Number(sc2.state._portalPoolBans?.[sc2.pool.key] || 0) > t0, Number(sc2.state._speedrunBannedSites?.[site2.key] || 0) > t0, sc2.budget.count <= 2], ["cast-lava-portal-resite", null, true, true, true, true]);
    noteRun({ max: sc2.budget.max, count: sc2.budget.count, wet: sc2.wet.length, iron: [sc2.ironPick.used, sc2.ironPick.durabilityUsed] });
  });
});

const req = createRequire(import.meta.url), mcData = req("minecraft-data")("1.21.1"), { Movements } = req("mineflayer-pathfinder"), Move = req("mineflayer-pathfinder/lib/move"), BlockOf = BlockFactory(mcData), REAL = {};
for (const n of ["air", "stone", "grass_block", "water", "lava"]) REAL[n] = BlockOf.fromStateId(mcData.blocksByName[n].defaultState, 0);
const realAt = (base, x, y, z) => { const o = Object.create(base); o.position = v(x, y, z); return o; };
class ProtoMovements { constructor(o = {}) { this.canDig = o.canDig ?? true; this.allow1by1towers = true; this.allowParkour = true; this.allowSprinting = true; this.maxDropDown = o.maxDropDown ?? 4; this.scafoldingBlocks = o.scafoldingBlocks ?? [3, 4]; } getMoveDiagonal() { return [[1, 1]]; } }
class ProtoPathfinder { constructor(m0) { this.movements = m0; this.goals = []; } setMovements(mm) { this.movements = mm; } setGoal(g) { this.goals.push(g); } }
function pBot(pf) { const bot = new EventEmitter(); Object.assign(bot, { pathfinder: pf, health: 20, game: { dimension: "minecraft:overworld" }, entity: { position: v(0, 64, 0), velocity: v(0, 0, 0), height: 1.8, onGround: true }, entities: {}, heldItem: { name: "iron_pickaxe", count: 1, used: 0, durabilityUsed: 0 }, inventory: { items: () => [], slots: [] }, dig: async () => {}, setControlState: () => {}, clearControlStates: () => {} }); return bot; }
function tuneFragile(bot) { const m = bot.pathfinder?.movements; if (!m) return; const fragile = (bot.health ?? 20) <= 6, inNether = /nether/i.test(String(bot.game?.dimension || "")); m.maxDropDown = fragile ? 1 : inNether ? 2 : 4; m.allowParkour = !fragile && !inNether; m.allow1by1towers = !fragile && !inNether; m.liquidCost = inNether ? 10000 : 1000; }
function mkReal(world, { maxDropDown = 4, scafoldingBlocks = null } = {}) {
  const inv = [{ type: mcData.itemsByName.cobblestone.id, count: 128, name: "cobblestone" }], bot = new EventEmitter();
  Object.assign(bot, { registry: mcData, game: { minY: -64, dimension: "minecraft:overworld" }, entities: {}, players: {}, health: 20, food: 20, heldItem: { name: "iron_pickaxe", used: 0, durabilityUsed: 0 }, inventory: { items: () => inv, slots: [] }, entity: { position: v(0, 64, 0), velocity: v(0, 0, 0), height: 1.8, onGround: true }, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return realAt(world?.get(x, y, z) || REAL.air, x, y, z); }, dig: async () => {}, setControlState: () => {}, clearControlStates: () => {} });
  const m = new Movements(bot); m.bot = bot; if (maxDropDown !== 4) m.maxDropDown = maxDropDown; if (scafoldingBlocks) m.scafoldingBlocks = scafoldingBlocks;
  const pf = { movements: m, goals: [], setMovements(nm) { this.movements = nm; }, setGoal(g) { this.goals.push(g); } }; bot.pathfinder = pf; return { bot, m, pf, inv };
}
const worldFn = (solid) => ({ get: (x, y, z) => (solid(x, y, z) ? REAL.stone : REAL.air) });
const geo = { flat: worldFn((x, y) => y <= 63), drop1: worldFn((x, y) => y <= (x === 1 ? 62 : 63)), drop2: worldFn((x, y) => y <= (x === 1 ? 61 : 63)), gap: worldFn((x, y, z) => y <= 63 && !(x === 1 && y === 63)) };
function neighborsFor(m, world) { m.bot.blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return realAt(world?.get(x, y, z) || REAL.air, x, y, z); }; return m.getNeighbors(new Move(0, 64, 0, m.countScaffoldingItems(), 0)); }
const dataPropOK = (o, k, want) => { const d = Object.getOwnPropertyDescriptor(o, k); return !!d && d.get === undefined && d.writable === true && o[k] === want; };

suite("[QA-3] withSafeSpeedrunMovements on real Movements + strict tuneFragile, overlapping hops, freeze/seal, speedrunGoto", async (check) => {
  await check("(a) real Movements: strict tuneFragile locked, maxDropDown 0/1/4 preserved, 0/1/2/gap moves safe, restore exact", async () => {
    const ref = mkReal(geo.flat), orig = ref.m.scafoldingBlocks, origCopy = orig.slice(), m = ref.m, during = {};
    const res = await S.withSafeSpeedrunMovements(ref.bot, async () => {
      tuneFragile(ref.bot); m.scafoldingBlocks = [4, 3];
      Object.assign(during, { drop: m.maxDropDown, frozen: Object.isFrozen(m.scafoldingBlocks), len: m.scafoldingBlocks.length, count: m.countScaffoldingItems(), diag: m.getMoveDiagonal(), canDig: m.canDig, parkour: m.allowParkour, towers: m.allow1by1towers, sprint: m.allowSprinting });
      for (const key of ["flat", "drop1", "drop2", "gap"]) {
        const ns = neighborsFor(m, geo[key]), dy = ns.filter((n) => n.y === 63), bridges = ns.filter((n) => n.toPlace.length > 0);
        if (key === "flat") during.flat = { dry: ns.filter((n) => [geo.flat.get(n.x, n.y - 1, n.z), geo.flat.get(n.x, n.y, n.z)].some((b) => /water|lava/.test(b?.name || ""))).length, drop: ns.filter((n) => n.y < 64).length, bridge: bridges.length };
        if (key === "drop1") during.drop1 = { steps: dy.length, toPlace: dy[0]?.toPlace.length, toBreak: dy[0]?.toBreak.length, diag: ns.some((n) => n.x !== 0 && n.z !== 0) };
        if (key === "drop2") during.drop2 = { drops: ns.filter((n) => n.y < 64).length };
        if (key === "gap") during.gap = { toPlace: bridges.length };
      }
      return { ok: true, message: "arrived" };
    });
    eq(res, { ok: true, message: "arrived" });
    eq(during, { drop: 2, frozen: true, len: 0, count: 0, diag: undefined, canDig: false, parkour: false, towers: false, sprint: false, flat: { dry: 0, drop: 0, bridge: 0 }, drop1: { steps: 1, toPlace: 0, toBreak: 0, diag: false }, drop2: { drops: 0 }, gap: { toPlace: 0 } });
    eq([dataPropOK(m, "scafoldingBlocks", orig), dataPropOK(m, "maxDropDown", 4), orig.slice(), m.getMoveDiagonal === Movements.prototype.getMoveDiagonal], [true, true, origCopy, true]);
    for (const drop of [0, 1]) { const r = mkReal(geo.flat, { maxDropDown: drop }); let seen = null; await S.withSafeSpeedrunMovements(r.bot, async () => { seen = r.m.maxDropDown; return { ok: true }; }); eq([seen, r.m.maxDropDown], [drop, drop]); }
  });
  await check("(b) overlapping hops ref-count 2->1->0 and botA/botB isolation", async () => {
    const m0 = new ProtoMovements({ maxDropDown: 4 }), pf = new ProtoPathfinder(m0), bot = pBot(pf), mk = () => { const c = {}; c.p = new Promise((r) => { c.res = r; }); return c; }, c1 = mk(), c2 = mk();
    const go = (c) => S.withSafeSpeedrunMovements(bot, async () => { tuneFragile(bot); m0.scafoldingBlocks = [4]; c.snap = { drop: m0.maxDropDown, park: m0.allowParkour, scaff: [Object.isFrozen(m0.scafoldingBlocks), m0.scafoldingBlocks.length], diag: m0.getMoveDiagonal() }; return c.p; });
    const p1 = go(c1); await settle(); const p2 = go(c2); await settle();
    eq([c1.snap, c2.snap], [{ drop: 2, park: false, scaff: [true, 0], diag: undefined }, { drop: 2, park: false, scaff: [true, 0], diag: undefined }]);
    c1.res({ ok: true, message: "h1" }); eq((await p1).ok, true);
    eq([m0.canDig, m0.maxDropDown, Object.isFrozen(m0.scafoldingBlocks), m0.scafoldingBlocks.length, own(m0, "getMoveDiagonal")], [false, 2, true, 0, true]);
    c2.res({ ok: true, message: "h2" }); eq((await p2).ok, true);
    eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.allowSprinting, m0.maxDropDown, m0.scafoldingBlocks.slice(), own(m0, "getMoveDiagonal"), m0.getMoveDiagonal === ProtoMovements.prototype.getMoveDiagonal, dataPropOK(m0, "maxDropDown", 4)], [true, true, true, true, 4, [3, 4], false, true, true]);
    const a0 = new ProtoMovements({ maxDropDown: 4 }), b0 = new ProtoMovements({ maxDropDown: 2, scafoldingBlocks: [9] }), ab = pBot(new ProtoPathfinder(a0)), bb = pBot(new ProtoPathfinder(b0));
    const [ra, rb] = await Promise.all([
      S.withSafeSpeedrunMovements(ab, async () => { tuneFragile(ab); return { ok: true, drop: a0.maxDropDown, scaff: [Object.isFrozen(a0.scafoldingBlocks), a0.scafoldingBlocks.length] }; }),
      S.withSafeSpeedrunMovements(bb, async () => { tuneFragile(bb); return { ok: true, drop: b0.maxDropDown, scaff: [Object.isFrozen(b0.scafoldingBlocks), b0.scafoldingBlocks.length] }; }),
    ]);
    eq([ra, rb, a0.maxDropDown, a0.scafoldingBlocks.slice(), b0.maxDropDown, b0.scafoldingBlocks.slice()], [{ ok: true, drop: 2, scaff: [true, 0] }, { ok: true, drop: 2, scaff: [true, 0] }, 4, [3, 4], 2, [9]]);
  });
  await check("(c) freeze/seal/minimal mocks and dynamic pf.setMovements(frozen canDig=true) fail closed", async () => {
    const proto = { canDig: true, allowParkour: true, maxDropDown: 4 };
    for (const [label, m] of [["frozen-own", Object.freeze({ canDig: true, allowParkour: true, maxDropDown: 4 })], ["frozen-proto", Object.freeze(Object.create(proto))], ["sealed", Object.seal({ canDig: true, allowParkour: true, maxDropDown: 4 })]]) {
      let runs = 0; const res = await S.withSafeSpeedrunMovements(pBot({ movements: m, setGoal() {} }), async () => { runs += 1; return { ok: true }; });
      eq([label, res.ok, res.reason, runs], [label, false, "unsafe-route", 0]);
    }
    for (const m of [Object.freeze({ canDig: false, allowParkour: false, maxDropDown: 2 }), Object.seal({ canDig: false, allowParkour: false })]) {
      let runs = 0; const res = await S.withSafeSpeedrunMovements(pBot({ movements: m, setGoal() {} }), async () => { runs += 1; return { ok: true }; });
      eq([res.ok, runs], [true, 1]);
    }
    const pm = { canDig: true }, pf = { movements: pm }, bot = pBot(pf); let keys = null;
    await S.withSafeSpeedrunMovements(bot, async () => { keys = [Object.keys(pm), Object.keys(pf)]; return { ok: true }; });
    eq([keys, Object.keys(pm), Object.keys(pf), dataPropOK(pm, "canDig", true)], [[["canDig"], ["movements"]], ["canDig"], ["movements"], true]);
    const m2 = new ProtoMovements(), pf2 = new ProtoPathfinder(m2), b2 = pBot(pf2); let err = null;
    await S.withSafeSpeedrunMovements(b2, async () => { try { pf2.setMovements(Object.freeze({ canDig: true })); } catch (e) { err = e; } return { ok: true }; });
    eq([err?.reason, pf2.movements === m2, pf2.movements.canDig], ["unsafe-route", true, true]);
  });
  await check("(d) speedrunGoto budget clamp <=2, airborne 1-block jump, and unsafe path rejection matrix", async () => {
    const mkW = (fn, onGround = false) => { const bot = new EventEmitter(); bot.entity = { position: v(0, 64, 0), onGround }; bot.pathfinder = { setGoal() {} }; bot.clear = []; bot.setControlState = (n, on) => bot.clear.push([n, on]); bot.blockAt = (p) => realAt(fn(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); return bot; };
    const validFn = (x, y, z) => ((x === 0 && y === 62 && z === 0) || (x === 1 && y === 63 && z === 0) ? REAL.grass_block : REAL.air), b = mkW(validFn), budget = { count: 0, used: 0, max: 2 }, seen = [];
    const call = (ctx, bot2 = b) => S.speedrunGoto(bot2, { x: 1, y: 64, z: 0 }, null, ctx);
    const ok1 = await call({ gotoBudget: budget, executeAction: async (_, a) => { seen.push(a); return { ok: true, message: "arrived" }; } }), ok2 = await call({ gotoBudget: budget, executeAction: async () => ({ ok: true }) }), no3 = await call({ gotoBudget: budget, executeAction: async () => ({ ok: true }) });
    eq([ok1.ok, ok2.ok, no3.reason, budget.count, budget.max, seen[0]?.type, seen[0]?.range, seen[0]?.timeoutMs], [true, true, "goto-budget", 2, 2, "goto", 0.6, 4500]);
    const b5 = mkW(validFn), bud5 = { count: 0, max: 5 };
    await call({ gotoBudget: bud5, executeAction: async () => ({ ok: true }) }, b5); await call({ gotoBudget: bud5, executeAction: async () => ({ ok: true }) }, b5);
    eq([bud5.count, (await call({ gotoBudget: bud5, executeAction: async () => ({ ok: true }) }, b5)).reason], [2, "goto-budget"]);
    const pathRun = async (fn, path, onGround = false) => { const bot = mkW(fn, onGround); const res = await S.speedrunGoto(bot, { x: 1, y: 64, z: 0 }, null, { gotoBudget: { count: 0, max: 2 }, executeAction: async () => { bot.emit("path_update", { path }); return { ok: true, message: "arrived" }; } }); return { res, bot, len: path.length }; };
    const good = await pathRun(validFn, [{ x: 1, y: 64, z: 0 }]); eq([good.res.ok, good.len, good.bot.clear], [true, 1, []]);
    const cases = [["toBreak", validFn, [{ x: 1, y: 64, z: 0, toBreak: [v(1, 64, 0)] }]], ["toPlace", validFn, [{ x: 1, y: 64, z: 0, toPlace: [v(1, 64, 0)] }]], ["diagonal", validFn, [{ x: 1, y: 64, z: 1 }]], ["leap", validFn, [{ x: 2, y: 64, z: 0 }]], ["leap-y", validFn, [{ x: 0, y: 66, z: 0 }]], ["wet-feet", (x, y, z) => ((x === 1 && y === 64 && z === 0) ? REAL.water : validFn(x, y, z)), [{ x: 1, y: 64, z: 0 }]], ["hot-floor", (x, y, z) => ((x === 1 && y === 63 && z === 0) ? REAL.lava : validFn(x, y, z)), [{ x: 1, y: 64, z: 0 }]], ["airborne-lava2", (x, y, z) => ((x === 0 && y === 62 && z === 0) ? REAL.lava : validFn(x, y, z)), [{ x: 1, y: 64, z: 0 }]], ["airborne-water2", (x, y, z) => ((x === 0 && y === 62 && z === 0) ? REAL.water : validFn(x, y, z)), [{ x: 1, y: 64, z: 0 }]], ["airborne-air2", (x, y, z) => ((x === 0 && y === 62 && z === 0) ? REAL.air : validFn(x, y, z)), [{ x: 1, y: 64, z: 0 }]]];
    for (const [label, fn, path] of cases) { const r = await pathRun(fn, path); eq([label, r.res.ok, r.res.reason, r.len], [label, false, "unsafe-route", 0]); assert.ok(r.res.unsafeEdge, `${label} unsafeEdge missing`); eq([label, r.bot.clear.some((c) => c[0] === "forward" && c[1] === false), r.bot.clear.some((c) => c[0] === "jump" && c[1] === false)], [label, true, true]); }
    const gr = await pathRun((x, y, z) => ((x === 0 && y === 62 && z === 0) ? REAL.grass_block : REAL.air), [{ x: 1, y: 64, z: 0 }], true); eq([gr.res.ok, gr.res.reason], [false, "unsafe-route"]);
  });
});

const footBot = (w, onGround = true) => ({ entity: { position: v(40.5, 70, -12.5), onGround }, blockAt: (p) => w(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) });
const footWorld = ({ feet = AIR, head = AIR, below = AIR, below2p = AIR } = {}) => (x, y, z) => {
  if (z !== -13 || x !== 40) return AIR;
  return y === 70 ? feet : y === 71 ? head : y === 69 ? below : y === 68 ? below2p : AIR;
};

suite("[QA-4] airborne footingSafe matrix and negative controls (in-memory, no disk writes)", async (check) => {
  await check("(a) footingSafe matrix: PASS grounded and airborne 1-block jump; REJECT all wet/hot/airborne holes", () => {
    const cases = [["airborne jump pass", { onGround: false, below: AIR, below2p: GRASS }, true], ["grounded stone pass", { onGround: true, below: STONE }, true], ["grounded air below2 solid reject", { onGround: true, below: AIR, below2p: GRASS }, false],
      ...[[AIR, "air"], [null, "null"], [WATER, "water"], [LAVA, "lava"], [MAGMA, "magma"], [FIRE, "fire"], [WL_SLAB, "waterlogged"]].map(([b, n]) => [`airborne below2=${n}`, { onGround: false, below: AIR, below2p: b }, false]),
      ...[[WATER, "water"], [LAVA, "lava"], [MAGMA, "magma"], [FIRE, "fire"], [WL_SLAB, "waterlogged"], [SHORT, "short_grass-over-air"]].map(([b, n]) => [`below=${n}`, { onGround: true, below: b, below2p: AIR }, false]),
      ...[[WATER, "water"], [LAVA, "lava"], [FIRE, "fire"], [WL_SLAB, "waterlogged"]].flatMap(([b, n]) => [[`feet=${n}`, { onGround: true, below: STONE, feet: b }, false], [`head=${n}`, { onGround: true, below: STONE, head: b }, false]])];
    for (const [label, spec, want] of cases) eq([label, P.footingSafe(footBot(footWorld(spec), spec.onGround))], [label, want]);
  });
  await check("(b) negative control: disabling the airborne branch flips a 1-block jump to false", () => {
    const w = footWorld({ below: AIR, below2p: GRASS }); eq([P.footingSafe(footBot(w, false)), NP.footingSafe(footBot(w, false))], [true, false]);
  });
  await check("(c) negative control: writable locked accessors let strict tuneFragile raise maxDropDown=4/allowParkour=true", async () => {
    const m0 = new ProtoMovements({ maxDropDown: 4 }), bot = pBot(new ProtoPathfinder(m0)); let during = null;
    const res = await NS.withSafeSpeedrunMovements(bot, async () => { tuneFragile(bot); m0.scafoldingBlocks = [4, 3]; during = { drop: m0.maxDropDown, park: m0.allowParkour, scaff: [Object.isFrozen(m0.scafoldingBlocks), m0.scafoldingBlocks.length] }; return { ok: true }; });
    eq([res.ok, during], [true, { drop: 4, park: true, scaff: [false, 2] }]);
  });
  await check("(d) negative control: disabling rawSources<14 and stalls>=3 escalation makes the main guards fail", async () => {
    const mkBot = (inv) => ({ entity: { position: v(10.5, 64, 20.5), onGround: true }, blockAt: () => AIR, inventory: { items: () => inv, slots: [] }, placeBlock: async () => {}, activateItem: async () => {}, equip: async () => {}, lookAt: async () => {} });
    const p13 = { key: "m2b45-13", pos: { x: 10, y: 63, z: 20 }, count: 13, sources: [...Array(13)].map((_, i) => ({ x: 20 + i, y: 63, z: 30 })) }, stMain = {}, rMain = await S.executeSpeedrunCastStep(mkBot([{ name: "water_bucket", count: 1 }]), stMain, p13, { sleep: async () => {} }, null, null), stNeg = {}, rNeg = await NS.executeSpeedrunCastStep(mkBot([{ name: "water_bucket", count: 1 }]), stNeg, p13, { sleep: async () => {} }, null, null);
    eq([rMain.reason, rMain.fallback, Object.keys(stMain).length, rNeg.reason !== "speedrun-lake", own(stNeg, "_speedrunCast")], ["speedrun-lake", true, 0, true, true]);
    const sc = lakeScene({ waterBuckets: 1, digThrows: true }), site = S.planSpeedrunSite(sc.bot, sc.state, sc.pool); assert.ok(site, "site plan null");
    const c0 = scell([1, 0, 0]), wc0 = scell([1, 4, -1]); sc.blocks.set(kk(c0.x, c0.y, c0.z), COBBLE); sc.blocks.set(kk(wc0.x, wc0.y, wc0.z), WATER);
    const baseCast = () => ({ poolKey: sc.pool.key, site, siteKey: site.key, stage: "cast", stalls: 2, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1 });
    sc.state._speedrunCast = baseCast(); sc.reset();
    const rMain3 = await S.executeSpeedrunCastStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s));
    eq([rMain3.fallback, sc.state._speedrunCast, Number(sc.state._speedrunBannedSites?.[site.key] || 0) > Date.now()], [true, null, true]);
    sc.state._speedrunCast = baseCast(); sc.state._speedrunBannedSites = {}; sc.reset();
    const rNeg3 = await NS.executeSpeedrunCastStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s));
    eq([rNeg3.fallback === true, sc.state._speedrunCast !== null && sc.state._speedrunCast !== undefined, Number(sc.state._speedrunBannedSites?.[site.key] || 0) > Date.now()], [false, true, false]);
  });
});

suite("[QA-5] immutable git audit bf87e46..e9a53bd, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "bf87e46", author = "e9a53bd", portal = "agent/src/stages/overworld/portal.js", scPath = "agent/src/stages/overworld/speedrun-cast.js";
  await check("(a) numstat, frozen/untouched files, protected portal functions, no seed coords / castPortal", () => {
    const rows = git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["29", "3", portal], ["480", "0", scPath]]); assert.ok(29 - 3 <= 35);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim().split("\n"), [portal, scPath]); eq(git("diff", base, author, "--", "agent/test/"), "");
    const sr = git("show", `${author}:${scPath}`), lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
    assert.ok(lines(sr) <= 480); eq(lines(sr), 480);
    eq(sr.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    assert.doesNotMatch(sr, /lava-mold\.js|portal\.js|progression\.js|castPortalLavaMold|#20S/i);
    const untouched = ["agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"];
    for (const f of untouched) eq(git("diff", base, author, "--", f), "", f);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => `agent/src/${n}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const oldP = git("show", `${base}:${portal}`), newP = git("show", `${author}:${portal}`), fn = (src, name) => { const m = src.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n}\\n`)); assert.ok(m, `protected ${name} missing`); return m[0]; };
    for (const name of ["handleMoldOutcome", "enterAfterLight", "castKitStatus", "castWithinBudget", "moldSnapshot", "banPool", "prepareCastKit", "ensureMoldPad", "stepOffDanger"]) eq(fn(oldP, name), fn(newP, name), name);
    const hunks = git("diff", "-U0", base, author, "--", portal).split("\n").filter((l) => l.startsWith("@@"));
    eq(hunks.map((h) => h.match(/^@@ [^@]+ @@/)[0]), ["@@ -45,0 +46 @@", "@@ -1284,3 +1285,11 @@", "@@ -3862,0 +3872,17 @@"]);
    const added = git("diff", "-U0", base, author, "--", portal).split("\n").filter((l) => /^\+(?!\+\+)/.test(l));
    eq(added.filter((l) => /\b[xyz]\s*[:=]\s*-?\d/.test(l) || /castPortalLavaMold/.test(l)), []); eq(git("diff", "--check", base, author, "--", "agent/src/"), "");
  });
  await check("(b) scene invariants ledger, budget/wet/iron, warnings, file hygiene", async () => {
    assert.ok(ledger.length >= 3, `ledger entries ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = self.endsWith("\n") ? self.slice(0, -1).split("\n").length : self.split("\n").length;
    assert.ok(n <= 550, `lines ${n} <= 550`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
  });
});
