// m2s-1-qa independent adversarial suite for pinned author range 7063dd3..18b9a61 (TEMP_SAME_FAMILY_QA)
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";

const eq = assert.deepStrictEqual, ok = (v, m) => assert.ok(v, m), warnings = [], ledger = [];
const warn = (w) => warnings.push(String(w?.message || w));
let warningAttached = false;
if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", warn); warningAttached = true; }
after(() => { if (warningAttached) process.off("warning", warn); eq(warnings, []); });
const root = new URL("../../", import.meta.url);
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const show = (rev, path) => git("show", rev + ":" + path);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
let serial = 0;
async function load(path, source = read(path), expose = "") {
  const url = new URL(path + "?qa_s1=" + ++serial, root).href;
  const hook = registerHooks({ load(id, context, next) { if (id !== url) return next(id, context); return { format: "module", source: source + (expose ? "\n" + expose : ""), shortCircuit: true }; } });
  try { return await import(url); } finally { hook.deregister(); }
}
async function matrix(cases) {
  const errors = [];
  for (const [label, run] of Object.entries(cases)) { try { await run(); } catch (e) { errors.push(label + " → " + (e.message || e)); } }
  if (errors.length) assert.fail(errors.join("\n"));
}
async function quiet(fn) { const orig = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = orig; } }
const V = (x, y, z) => new Vec3(x, y, z), K = (x, y, z) => `${x},${y},${z}`;
const addLedger = (o) => ledger.push({ spent: 0, gotos: 0, max: 0, count: 0, used: 0, hazard: 0, iron: [0, 0], ...o });
const combatPath = "agent/src/combat-reflex.js", CR = await load(combatPath);
const mat = (name, slot) => ({ name, slot, count: 1, durabilityUsed: 0, used: 0 });
// ---- QA-1 combat-reflex harness ----
function combatScene({ wall = false, hurt = false, spawn, Cls = CR.CombatReflex } = {}) {
  const bot = new EventEmitter(), slots = Array(46).fill(null), p = V(0.5, 64, 0.5), goals = [], iron = mat("iron_pickaxe", 44);
  slots[43] = mat("iron_sword", 43); slots[44] = iron; slots[45] = mat("shield", 45);
  Object.assign(bot, {
    entity: { id: 100, type: "player", position: p, velocity: V(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:the_nether" }, inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
    quickBarSlot: 7, heldItem: slots[43], _toolLock: false, _shieldUseActive: false, usingHeldItem: false, health: 20, food: 20, oxygenLevel: 20,
    blockAt(pos) { const position = pos.floored(), solid = position.y === 63 || (wall && position.z === -1 && position.y <= p.y + 3); return { position, name: solid ? "stone" : "air", boundingBox: solid ? "block" : "empty" }; },
    pathfinder: { setGoal(g) { goals.push(g); this.goal = g; }, async goto() {} }, setControlState() {}, clearControlStates() {}, stopDigging() {}, async look() {}, async lookAt() {},
    activateItem() { bot.usingHeldItem = true; bot._shieldUseActive = true; }, deactivateItem() { bot.usingHeldItem = false; bot._shieldUseActive = false; },
    async equip(it) { bot.heldItem = it; return true; }, async attack() {}, async consume() {},
  });
  bot.entities = { 100: bot.entity };
  const e = spawn ? (bot.entities[101] = { id: 101, name: spawn[0], kind: "Hostile mobs", type: "mob", position: p.offset(0, spawn[2] || 0, -spawn[1]), velocity: V(0, 0, 0), hp: 20, isValid: true, height: 1.95 }) : null;
  if (hurt && e) { bot._lastHurtAt = Date.now(); bot._lastMobHurt = { id: e.id, at: Date.now() }; }
  const c = new Cls({ bot, log: () => {} });
  c._lastEquipAt = Date.now(); bot._phaseMove = "gold-scout";
  return { c, bot, p, e, goals, iron };
}
async function combatCheck(api, label, setup, interrupt) {
  const f = combatScene({ ...setup, Cls: api.CombatReflex }), before = f.goals.length;
  await f.c._tickImpl();
  const nulls = f.goals.slice(before).filter((g) => g === null).length, [name] = setup.spawn;
  if (interrupt) {
    ok(nulls >= 1, `${label}: expected setGoal(null), got ${nulls}`); eq(f.bot._phaseMove, null, `${label}: _phaseMove cleared`);
    eq(f.bot._combatInterruptTarget, name, `${label}: interrupt target`); ok(Number(f.bot._combatInterruptUntil) > 0, `${label}: interrupt window set`);
  } else {
    eq(nulls, 0, `${label}: unexpected setGoal(null) ${nulls}`); eq(f.bot._phaseMove, "gold-scout", `${label}: _phaseMove preserved`);
    eq(Number(f.bot._combatInterruptUntil) || 0, 0, `${label}: no interrupt window`);
  }
  addLedger({ label, gotos: nulls, hazard: 0, iron: [f.iron.used || 0, f.iron.durabilityUsed || 0] });
  return f;
}
async function qa1NonContact(api = CR) {
  const errs = [];
  for (const [label, setup] of [
    ["4.6 noLOS", { wall: true, spawn: ["magma_cube", 4.6] }], ["4.6 LOS", { wall: false, spawn: ["magma_cube", 4.6] }],
    ["dy-3 noLOS", { wall: true, spawn: ["magma_cube", 2.6, -3] }], ["dy-3 air", { wall: false, spawn: ["magma_cube", 2.6, -3] }],
  ]) { try { await combatCheck(api, "noncontact " + label, setup, false); } catch (e) { errs.push(label + " → " + (e.message || e)); } }
  for (const [label, hd, expect] of [["3.4 noLOS", 3.4, null], ["2.6 noLOS", 2.6, "magma_cube"]]) {
    try {
      const t = combatScene({ wall: true, spawn: ["magma_cube", hd], Cls: api.CombatReflex }).c._pickBestThreat();
      if (expect) eq(t?.name, expect, `pick ${label}: contact magma must be selected`);
      else ok(t?.name !== "magma_cube", `pick ${label}: non-contact magma must not be selected`);
      addLedger({ label: "pick " + label, hazard: 0 });
    } catch (e) { errs.push(label + " → " + (e.message || e)); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
// ---- QA-2 equipment harness ----
const eqPath = "agent/src/stages/nether/equipment.js", eqExpose = "export { hostileNearOre, goldOreSafeStand, approachExposedGoldOre };";
const EQ = await load(eqPath, read(eqPath), eqExpose);
const EMPTY_RE = /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|water|flowing_water|bubble_column|nether_portal)$/;
const HAZARD_RE = /^(lava|flowing_lava|fire|soul_fire|nether_portal)$/;
const PB = (name) => ({ name, boundingBox: EMPTY_RE.test(name) ? "empty" : "block" });
function blockBot(cells, pos, eyeHeight = 1.62) {
  return { entity: { position: V(...pos), eyeHeight }, inventory: { items: () => [] },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return { ...(cells.get(K(x, y, z)) || PB("air")), position: V(x, y, z) }; } };
}
function goldOreBot(oreX, entX) {
  const cells = new Map([[K(oreX, 64, 0), PB("nether_gold_ore")], [K(oreX, 63, 0), PB("stone")]]), bot = blockBot(cells, [0, 64, 0]);
  bot.findBlocks = () => [V(oreX, 64, 0)]; bot.findBlock = () => null;
  bot.entities = { 900: { id: 900, name: "magma_cube", isValid: true, position: V(entX, 64, 0) } };
  return bot;
}
async function qa2Hostile(api = EQ) {
  const b1 = goldOreBot(26, 4), b2 = goldOreBot(15, 12);
  eq(api.hostileNearOre(b1, { position: V(26, 64, 0) }), false, "4m bot / 22m ore must not count as hostileNearOre");
  eq(api.hostileNearOre(b2, { position: V(15, 64, 0) }), true, "3m ore / 15m bot must count as hostileNearOre");
  const r1 = api.findSafeGoldOre(b1, 32, {}), r2 = api.findSafeGoldOre(b2, 32, {});
  eq(r1?.position?.x, 26, "far-from-ore hostile must not reject ore"); eq(r2, null, "hostile near ore must reject ore");
  addLedger({ label: "qa2 hostileNearOre" });
}
function qa2Stand(api = EQ) {
  const cases = [
    ["valid", [["stone", 5, 63, 5]], true], ["foot lava", [["stone", 5, 63, 5], ["lava", 5, 64, 5]], false], ["head fire", [["stone", 5, 63, 5], ["fire", 5, 65, 5]], false],
    ["foot water", [["stone", 5, 63, 5], ["water", 5, 64, 5]], false], ["foot portal", [["stone", 5, 63, 5], ["nether_portal", 5, 64, 5]], false],
    ["floor magma", [["magma_block", 5, 63, 5]], false], ["floor portal", [["nether_portal", 5, 63, 5]], false], ["floor gravel", [["gravel", 5, 63, 5]], false], ["cliff no floor", [], false],
  ];
  for (const [label, entries, expect] of cases) eq(api.goldOreSafeStand(blockBot(new Map(entries.map(([name, x, y, z]) => [K(x, y, z), PB(name)])), [0, 64, 0]), { x: 5, y: 64, z: 5 }), expect, `goldOreSafeStand ${label}`);
  addLedger({ label: "qa2 goldOreSafeStand" });
}
function approachEnv({ botPos = [0.5, 64, 0.5], mode = "ok", budget = { count: 0, used: 0, max: 2 }, state = {} } = {}) {
  const cells = new Map(), bot = blockBot(cells, botPos), iron = { name: "iron_pickaxe", slot: 1, count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 };
  bot.inventory = { items: () => [iron] }; bot.pathfinder = { movements: { canDig: true } };
  bot.blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return { ...(cells.get(K(x, y, z)) || (y === 63 ? PB("stone") : PB("air"))), position: V(x, y, z) }; };
  const calls = [], gotos = [], hazards = [];
  const ctx = { state, gotoBudget: budget, log: () => {}, async executeAction(b, action) {
    const a1 = b.blockAt(V(action.x, action.y, action.z)), a2 = b.blockAt(V(action.x, action.y + 1, action.z));
    if (HAZARD_RE.test(a1.name) || HAZARD_RE.test(a2.name)) hazards.push([a1.name, a2.name]);
    calls.push({ canDig: b.pathfinder.movements.canDig, allowWet: action.allowWet, type: action.type }); gotos.push(action);
    if (mode === "throw") throw new Error("goto boom");
    if (mode === "ok") b.entity.position = V(action.x, action.y, action.z);
    return mode === "fail" ? { ok: false, message: "no path" } : { ok: true, message: "arrived" };
  } };
  return { bot, ctx, calls, gotos, hazards, state, budget, iron };
}
const oreObj = (x, y, z) => ({ position: V(x, y, z), name: "nether_gold_ore" });
async function approachRun(api, opts = {}, coords = [23, 64, 0]) {
  const env = approachEnv(opts);
  return { env, r: await api.approachExposedGoldOre(env.bot, env.ctx, oreObj(...coords)) };
}
async function qa2ApproachOk(api = EQ) {
  const st = { _forceTunnelRelocate: true, memory: { _forceTunnelRelocate: true } };
  const { env, r } = await approachRun(api, { state: st });
  ok(r, "approach returned stage result"); eq(r.status, "acted", "approach acted"); eq(r.reason, "gold-ore-approach", "approach reason"); eq(env.gotos.length, 1, "approach one goto");
  eq([env.calls[0].canDig, env.calls[0].allowWet], [false, false], "approach goto canDig/allowWet false"); eq(env.bot.pathfinder.movements, { canDig: true }, "approach canDig restored");
  eq([env.budget.count, env.budget.used], [1, 1], "approach budget spent 1"); eq([st._forceTunnelRelocate, st.memory._forceTunnelRelocate], [false, false], "approach clears force flags");
  eq([env.state._oreFailBan, st.memory.unreachableIronOres], [undefined, undefined], "approach success no 5-min ban/blacklist"); eq([env.iron.used, env.iron.durabilityUsed], [0, 0], "approach iron wear 0"); eq(env.hazards, [], "approach destination dry");
  addLedger({ label: "approach ok", gotos: 1, max: 2, count: env.budget.count, used: env.budget.used, hazard: env.hazards.length, iron: [env.iron.used, env.iron.durabilityUsed] });
  const near = await approachRun(api, { botPos: [20.5, 64, 0.5] });
  eq(near.r, null, "<=6.4m approach returns null so caller mines"); eq(near.env.gotos.length, 0, "<=6.4m no goto"); addLedger({ label: "approach near" });
}
async function qa2Budget(api = EQ) {
  for (const spent of [0, 1, 2]) {
    const budget = { count: spent, used: spent, max: 2 }, { env, r } = await approachRun(api, { budget }), g = env.gotos.length;
    eq(g, spent < 2 ? 1 : 0, `approach budget ${spent}: gotos ${g}`); ok(Math.max(spent + g, budget.count, budget.used) <= 2, `approach budget ${spent}: over 2`);
    eq(env.bot.pathfinder.movements, { canDig: true }, `approach budget ${spent}: canDig restored`);
    if (spent < 2) { eq(r.status, "acted", `approach budget ${spent}: acted`); eq([env.calls[0].canDig, env.calls[0].allowWet], [false, false], `approach budget ${spent}: flags`); }
    else { eq([r.status, r.reason], ["blocked", "gold-shortage"], "approach budget 2: blocked"); eq(env.state._oreFailBan, undefined, "approach budget 2: first fail not banned"); }
    addLedger({ label: `approach budget ${spent}`, spent, gotos: g, max: 2, count: budget.count, used: budget.used, hazard: env.hazards.length, iron: [env.iron.used, env.iron.durabilityUsed] });
  }
}
async function qa2Throw(api = EQ) {
  const { env, r } = await approachRun(api, { mode: "throw", state: { memory: { _forceTunnelRelocate: true } } });
  eq(r.status, "blocked", "approach throw blocked"); eq(env.gotos.length, 1, "approach throw one goto");
  eq([env.calls[0].canDig, env.calls[0].allowWet], [false, false], "approach throw flags false during"); eq(env.bot.pathfinder.movements, { canDig: true }, "approach throw canDig restored in finally");
  eq(env.state._oreFailBan, undefined, "approach throw first fail not banned"); eq([env.iron.used, env.iron.durabilityUsed], [0, 0], "approach throw iron wear 0");
  addLedger({ label: "approach throw", gotos: 1, max: 2, count: env.budget.count, used: env.budget.used, hazard: env.hazards.length, iron: [env.iron.used, env.iron.durabilityUsed] });
}
async function qa2Fails(api = EQ) {
  const env = approachEnv({ mode: "zero" }), oreA = oreObj(23, 64, 0), oreB = oreObj(0, 64, 23);
  const beat = async (ore, label) => {
    const budget = env.ctx.gotoBudget, spent = Number(budget.count) || 0, g0 = env.gotos.length;
    const r = await api.approachExposedGoldOre(env.bot, env.ctx, ore);
    addLedger({ label, spent, gotos: env.gotos.length - g0, max: 2, count: budget.count, used: budget.used, hazard: env.hazards.length, iron: [env.iron.used, env.iron.durabilityUsed] });
    return r;
  };
  const r1 = await beat(oreA, "fails A1");
  eq(r1.status, "blocked", "first 0-progress fail blocked"); ok(!/blacklisted/.test(String(r1.message)), "first 0-progress fail must not blacklist");
  eq([env.state._oreFailBan, env.state.memory?.unreachableIronOres, env.state._goldOreApproach?.n], [undefined, undefined, 1], "first fail state");
  const rB1 = await beat(oreB, "fails B1");
  ok(!/blacklisted/.test(String(rB1.message)), "vein B first fail must not blacklist"); eq([env.state._oreFailBan, env.state._goldOreApproach?.key, env.state._goldOreApproach?.n], [undefined, "0,64,23", 1], "per-vein counter isolated");
  env.ctx.gotoBudget = { count: 0, used: 0, max: 2 };
  const rB2 = await beat(oreB, "fails B2");
  ok(/blacklisted/.test(String(rB2.message)), "second vein B fail blacklists"); ok(Number(env.state._oreFailBan?.["0,64,23"]) > Date.now() + 60000, "vein B fail-cell ban set");
  ok(Number(env.state.memory?.unreachableIronOres?.["0,64,23"]) > Date.now() + 120000, "vein B 5-min vein blacklist set"); eq([Number(env.state._oreFailBan?.["23,64,0"]) || 0, Number(env.state.memory?.unreachableIronOres?.["23,64,0"]) || 0], [0, 0], "vein A stays unbanned");
}
// ---- QA-3 travel harness ----
const travelPath = "agent/src/stages/nether/travel.js", trExpose = "export { carveScoutWall };";
const TR = await load(travelPath, read(travelPath), trExpose);
function travelBot({ pos = [100.5, 64, 100.5], mode = "ok", blocks = null } = {}) {
  const bot = new EventEmitter(), goals = [], cells = blocks || new Map(), iron = { name: "iron_pickaxe", slot: 1, count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 };
  Object.assign(bot, {
    entity: { position: V(...pos), velocity: V(0, 0, 0), onGround: true, eyeHeight: 1.62, yaw: 0 }, game: { dimension: "minecraft:the_nether" },
    health: 20, food: 20, quickBarSlot: 0, heldItem: null, _toolLock: false, inventory: { slots: [], items: () => [iron] },
    blockAt(p) { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), name = cells.get(K(x, y, z)) || "air"; return { position: V(x, y, z), name, boundingBox: name !== "air" && !EMPTY_RE.test(name) ? "block" : "empty" }; },
    findBlock: () => null, setControlState() {}, clearControlStates() {}, stopDigging() {}, async look() {}, async lookAt() {}, activateItem() {}, deactivateItem() {}, async equip() { return true; }, async dig() { return true; }, async attack() {},
    pathfinder: { movements: { canDig: true }, goal: null, setGoal(goal) {
      const at = goal ? bot.blockAt(V(Math.floor(goal.x), Math.floor(goal.y), Math.floor(goal.z))) : null;
      goals.push({ goal, canDig: this.movements.canDig, hazard: goal && HAZARD_RE.test(at?.name || "") ? 1 : 0 }); this.goal = goal;
      if (!goal) return; if (mode === "throw") throw new Error("setGoal boom");
      queueMicrotask(() => { if (mode === "fail") { bot.emit("path_update", { status: "noPath", path: [] }); return; } if (mode === "stuck") { bot.emit("goal_reached", goal); return; } bot.entity.position = V(goal.x, goal.y, goal.z); bot.emit("goal_reached", goal); });
    } },
  });
  return { bot, goals, iron };
}
async function scoutRun(api, { state = {}, budget, mode = "ok", blocks = null, forcedRelocate = false, snapshot = null } = {}) {
  const f = travelBot({ mode, blocks }), start = f.bot.entity.position.clone(), before = f.goals.length, ctx = { state, gotoBudget: budget, snapshot, log: () => {} };
  const r = await api.scoutStep(f.bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 14, timeoutMs: 6500, forcedRelocate, snapshot });
  const gotos = f.goals.slice(before).filter((g) => g.goal);
  return { ...f, start, ctx, r, gotos, hazards: gotos.reduce((s, g) => s + g.hazard, 0) };
}
async function qa3Flags(api = TR) {
  const errs = [];
  for (const [label, init] of [
    ["state+memory", () => ({ _forceTunnelRelocate: true, memory: { _forceTunnelRelocate: true }, netherPortalPos: { x: 90.5, y: 64, z: 100.5 } })],
    ["memory-only", () => ({ memory: { _forceTunnelRelocate: true }, netherPortalPos: { x: 90.5, y: 64, z: 100.5 } })],
  ]) {
    try {
      const st = init(), f = await scoutRun(api, { state: st }), t = f.gotos[0]?.goal, me = f.start, portal = st.netherPortalPos;
      eq(f.r.status, "acted", `${label}: acted ${JSON.stringify(f.r)}`); eq([st._forceTunnelRelocate, st.memory._forceTunnelRelocate], [false, false], `${label}: both flags consumed`);
      eq(f.gotos.length, 1, `${label}: one goto`); eq(f.gotos[0].canDig, false, `${label}: canDig false during goto`); eq(f.bot.pathfinder.movements.canDig, true, `${label}: canDig restored`); eq(f.hazards, 0, `${label}: no hazard target`);
      ok(Math.hypot(t.x - portal.x, t.z - portal.z) > Math.hypot(me.x - portal.x, me.z - portal.z) + 1, `${label}: course moves away from portal`);
      addLedger({ label: "scout flags " + label, gotos: 1, hazard: f.hazards, iron: [f.iron.used || 0, f.iron.durabilityUsed || 0] });
    } catch (e) { errs.push(label + " → " + (e.message || e)); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa3NullPortal(api = TR) {
  const st = { _forceTunnelRelocate: true }, f = await scoutRun(api, { state: st, snapshot: null });
  eq(f.r.status, "acted", "portal=null scout acted"); eq(st._forceTunnelRelocate, false, "portal=null flag consumed");
  eq(f.gotos.length, 1, "portal=null one goto"); eq(f.bot.pathfinder.movements.canDig, true, "portal=null canDig restored");
  addLedger({ label: "scout null portal", gotos: 1, hazard: f.hazards, iron: [f.iron.used || 0, f.iron.durabilityUsed || 0] });
}
async function qa3PortalCells(api = TR) {
  const errs = [];
  for (const [label, build] of [
    ["air portal raw", () => { const m = new Map(); m.set("115,64,101", "nether_portal"); return m; }],
    ["floor portal neighbor", () => { const m = new Map(); for (let x = 70; x <= 140; x++) for (let z = 70; z <= 140; z++) m.set(K(x, 63, z), "stone"); m.set("114,64,101", "nether_portal"); return m; }],
  ]) {
    try {
      const f = await scoutRun(api, { state: {}, blocks: build() }), t = f.gotos[0]?.goal, at = f.bot.blockAt(V(Math.floor(t.x), Math.floor(t.y), Math.floor(t.z)));
      eq(f.gotos.length, 1, `${label}: one goto`); ok(at.name !== "nether_portal", `${label}: target must not be nether_portal (${t.x},${t.y},${t.z})`); eq(f.hazards, 0, `${label}: no hazard target`);
      if (label === "air portal raw") ok(!(t.x === 115 && t.z === 101), `${label}: spin rotates past raw portal`);
      addLedger({ label: "scout portal " + label, gotos: 1, hazard: f.hazards, iron: [f.iron.used || 0, f.iron.durabilityUsed || 0] });
    } catch (e) { errs.push(label + " → " + (e.message || e)); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
async function qa3Budget(api = TR) {
  for (const spent of [0, 1, 2]) {
    const budget = { count: spent, used: spent, max: 2 }, st = { _forceTunnelRelocate: true }, f = await scoutRun(api, { state: st, budget }), g = f.gotos.length;
    eq(g, spent < 2 ? 1 : 0, `scout budget ${spent}: gotos ${g}`); ok(Math.max(spent + g, budget.count, budget.used) <= 2, `scout budget ${spent}: over 2`);
    eq(f.bot.pathfinder.movements.canDig, true, `scout budget ${spent}: canDig restored`); eq(st._forceTunnelRelocate, false, `scout budget ${spent}: flag consumed`);
    if (spent < 2) { eq(f.gotos[0].canDig, false, `scout budget ${spent}: canDig false during`); eq(f.r.status, "acted", `scout budget ${spent}: acted`); }
    else eq([f.r.status, f.r.reason], ["blocked", "gold-scout"], "scout budget 2 blocked");
    addLedger({ label: `scout budget ${spent}`, spent, gotos: g, max: 2, count: budget.count, used: budget.used, hazard: f.hazards, iron: [f.iron.used || 0, f.iron.durabilityUsed || 0] });
  }
}
async function qa3AntiRepeat(api = TR) {
  const f = travelBot({ mode: "fail" }), ctx = { state: { _forceTunnelRelocate: true }, log: () => {} }, targets = [];
  for (let i = 0; i < 3; i++) {
    const b0 = f.goals.length, r = await quiet(() => api.scoutStep(f.bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 14, timeoutMs: 6500 })), gs = f.goals.slice(b0).filter((g) => g.goal);
    eq(r.status, "blocked", `scout fail ${i} blocked`); eq(gs.length, 1, `scout fail ${i} one goto`); targets.push(`${gs[0].goal.x},${gs[0].goal.y},${gs[0].goal.z}`);
    eq(f.bot.pathfinder.movements.canDig, true, `scout fail ${i} canDig restored`); addLedger({ label: `scout fail ${i}`, gotos: 1, hazard: gs[0].hazard });
  }
  eq(new Set(targets).size, 3, "stuck scout rotates to 3 distinct sectors"); eq(ctx.state._forceTunnelRelocate, false, "stuck scout consumed force flag");
  eq(ctx.state._plannerGoldScout.stuck, 3, "stuck counter increments"); ok(ctx.state._plannerGoldScout.slot >= 4, "course slot advances");
}
function pickItem(slot, uses, name = "stone_pickaxe") { const max = name === "iron_pickaxe" ? 250 : 131; return { name, slot, count: 1, maxDurability: max, durabilityUsed: max - uses, used: 0 }; }
function carveBot({ cells, order = [131, 80, 37], onlyIron = false, broken = false, prevLock = false, throwDig = false, equip = "ok", held } = {}) {
  const iron = pickItem(9, 250, "iron_pickaxe"), stones = onlyIron ? [] : broken ? [pickItem(10, 0)] : order.map((u, i) => pickItem(10 + i, u)), inv = [iron, ...stones], digs = [], equips = [];
  const bot = {
    _toolLock: prevLock, heldItem: held === undefined ? iron : held, inventory: { items: () => inv },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return { ...(cells.get(K(x, y, z)) || PB("air")), position: V(x, y, z) }; },
    async equip(it) { equips.push(it?.name); if (equip === "throw") throw new Error("equip boom"); if (equip === "silent") return true; bot.heldItem = it; return true; },
    async dig(b) { const h = bot.heldItem; digs.push({ pos: [b.position.x, b.position.y, b.position.z], held: h?.name, uses: h ? h.maxDurability - h.durabilityUsed : null, lock: bot._toolLock }); if (throwDig) throw new Error("dig boom"); if (h) { h.used += 1; h.durabilityUsed += 1; } cells.delete(K(Math.floor(b.position.x), Math.floor(b.position.y), Math.floor(b.position.z))); return true; },
  };
  return { bot, digs, equips, iron };
}
function carveWorld(mut = null) {
  const cells = new Map();
  for (let x = 0; x <= 20; x++) for (let z = 0; z <= 20; z++) cells.set(K(x, 63, z), PB("stone"));
  cells.set(K(11, 64, 10), PB("netherrack")); cells.set(K(11, 65, 10), PB("netherrack")); cells.set(K(12, 63, 10), PB("stone"));
  if (mut) mut(cells); return cells;
}
const carveMe = { x: 10.5, y: 64, z: 10.5 }, carveTarget = { x: 24.5, y: 64, z: 10.5 };
async function carveCase(api, mut, opts = {}) { const cells = carveWorld(mut), f = carveBot({ cells, ...opts }); return { ...f, cells, r: await api.carveScoutWall(f.bot, carveMe, carveTarget) }; }
async function qa3Safe(api = TR, prevLock = false, throwDig = false) {
  const f = await carveCase(api, null, { prevLock, throwDig }), tag = `carve safe(${prevLock}/${throwDig})`;
  ok(f.digs.length >= 1, `${tag}: expected dig`); eq(f.digs[0].held, "stone_pickaxe", `${tag}: stone pickaxe held`); eq(f.digs[0].uses, 37, `${tag}: most worn 37-use pick`);
  ok(f.digs.every((d) => d.held === "stone_pickaxe" && d.lock === true), `${tag}: every dig locked stone`); eq(f.bot._toolLock, prevLock, `${tag}: prevLock restored`);
  eq([f.iron.used, f.iron.durabilityUsed], [0, 0], `${tag}: iron wear 0`); ok(f.equips.includes("stone_pickaxe"), `${tag}: equip stone`);
  addLedger({ label: tag, hazard: 0, iron: [f.iron.used, f.iron.durabilityUsed] });
  return f;
}
async function qa3Breach(api = TR) {
  const f = await carveCase(api, null, {});
  eq(f.r, 2, "safe 2-block wall must carve both cells"); eq([f.cells.has(K(11, 64, 10)), f.cells.has(K(11, 65, 10))], [false, false], "both wall cells removed");
  addLedger({ label: "carve breach", iron: [f.iron.used, f.iron.durabilityUsed] });
}
async function qa3Hazard(api, label, mut) {
  const f = await carveCase(api, mut, {});
  eq(f.digs.length, 0, `${label}: must dig 0 blocks`); eq(f.equips.length, 0, `${label}: must not equip`); eq(f.bot._toolLock, false, `${label}: lock untouched`); eq([f.iron.used, f.iron.durabilityUsed], [0, 0], `${label}: iron wear 0`);
  addLedger({ label: "carve " + label, iron: [f.iron.used, f.iron.durabilityUsed] });
}
async function qa3Refuse(api, opts, label) {
  const f = await carveCase(api, null, opts);
  eq(f.digs.length, 0, `${label}: must not call bot.dig`); eq(f.bot._toolLock, opts.prevLock ?? false, `${label}: prevLock restored`); eq([f.iron.used, f.iron.durabilityUsed], [0, 0], `${label}: iron wear 0`);
  addLedger({ label: "carve " + label, iron: [f.iron.used, f.iron.durabilityUsed] });
  return f;
}
// ==== TESTS ====
test("[QA-1] non-contact magma_cube stays passive; contact/freshHurt/blaze/Nether melees interrupt", () => matrix({
  nonContact: () => qa1NonContact(CR), contact: () => combatCheck(CR, "contact 2.6", { spawn: ["magma_cube", 2.6] }, true), freshHurt: () => combatCheck(CR, "4.6 freshHurt", { spawn: ["magma_cube", 4.6], hurt: true }, true),
  blaze: () => combatCheck(CR, "blaze 5.5 LOS", { spawn: ["blaze", 5.5] }, true), piglinBrute: () => combatCheck(CR, "piglin_brute 3.5", { spawn: ["piglin_brute", 3.5] }, true),
  hoglin: () => combatCheck(CR, "hoglin 3.5", { spawn: ["hoglin", 3.5] }, true), zoglin: () => combatCheck(CR, "zoglin 3.5", { spawn: ["zoglin", 3.5] }, true),
  piglin: () => combatCheck(CR, "piglin 3.5", { spawn: ["piglin", 3.5] }, true), wither: () => combatCheck(CR, "wither_skeleton 3.5", { spawn: ["wither_skeleton", 3.5] }, true),
}));
test("[QA-2] hostileNearOre origin, approachExposedGoldOre budget/canDig/allowWet, safe stand and fail isolation", () => matrix({
  hostile: () => qa2Hostile(EQ), stand: () => qa2Stand(EQ), approachOk: () => qa2ApproachOk(EQ), budget: () => qa2Budget(EQ), throwRestore: () => qa2Throw(EQ), failsIsolation: () => qa2Fails(EQ),
}));
test("[QA-3] expedition/_forceTunnelRelocate via scoutStep, portal avoidance and carveScoutWall prevalidation/tooling", () => matrix({
  flags: () => qa3Flags(TR), nullPortal: () => qa3NullPortal(TR), portalCells: () => qa3PortalCells(TR), budget: () => qa3Budget(TR), antiRepeat: () => qa3AntiRepeat(TR),
  safeF: () => qa3Safe(TR, false, false), safeT: () => qa3Safe(TR, true, false), digThrowF: () => qa3Safe(TR, false, true), digThrowT: () => qa3Safe(TR, true, true), breach: () => qa3Breach(TR),
  onlyIron: () => qa3Refuse(TR, { onlyIron: true }, "onlyIron"), stone0: () => qa3Refuse(TR, { broken: true }, "stone0"), equipThrow: () => qa3Refuse(TR, { equip: "throw", prevLock: true }, "equipThrow"),
  equipSilentIron: () => qa3Refuse(TR, { equip: "silent" }, "equipSilentHeldIron"), equipSilentNull: () => qa3Refuse(TR, { equip: "silent", held: null }, "equipSilentHeldNull"),
  lavaFoot: () => qa3Hazard(TR, "lavaFoot", (c) => c.set(K(11, 64, 11), PB("lava"))), fireFoot: () => qa3Hazard(TR, "fireFoot", (c) => c.set(K(11, 64, 11), PB("fire"))),
  gravelAbove: () => qa3Hazard(TR, "gravelAbove", (c) => c.set(K(11, 66, 10), PB("gravel"))), gravelFootSide: () => qa3Hazard(TR, "gravelFootSide", (c) => c.set(K(11, 64, 11), PB("gravel"))),
  lavaBeyondFoot: () => qa3Hazard(TR, "lavaBeyondFoot", (c) => c.set(K(12, 64, 10), PB("lava"))), lavaBeyondFloor: () => qa3Hazard(TR, "lavaBeyondFloor", (c) => c.set(K(12, 63, 10), PB("lava"))),
  dropBeyondFloor: () => qa3Hazard(TR, "dropBeyondFloor", (c) => c.delete(K(12, 63, 10))), lavaHeadSide: () => qa3Hazard(TR, "lavaHeadSide", (c) => c.set(K(11, 65, 11), PB("lava"))),
}));
test("[QA-4] in-memory regressions must break the same passing behavioural assertions", async () => {
  await qa1NonContact(CR);
  const cSrc = read(combatPath), skipAnchor = 'const magmaSkipInterrupt = tName === "magma_cube" && !magmaFreshHurt && !(dist <= 3.15 && targetDy <= 2.5);', meleeAnchor = 'const activeMelee = magmaContact || (eName === "piglin" && this._isHostile(e)) || hurtByThis;';
  ok(cSrc.includes(skipAnchor) && cSrc.includes(meleeAnchor), "combat mutant anchors");
  const mutSkip = await load(combatPath, cSrc.replace(skipAnchor, "const magmaSkipInterrupt = false;"));
  await assert.rejects(qa1NonContact(mutSkip), /unexpected setGoal|setGoal|null|preserved|phase/i);
  const mutMelee = await load(combatPath, cSrc.replace(meleeAnchor, 'const activeMelee = eName === "magma_cube" || (eName === "piglin" && this._isHostile(e)) || hurtByThis;'));
  await assert.rejects(qa1NonContact(mutMelee), /pick|magma_cube|selected/i);
  await qa2Hostile(EQ);
  const eqSrc = read(eqPath), fromAnchor = "const from = p || me;";
  ok(eqSrc.includes(fromAnchor), "hostile mutant anchor");
  const mutOrigin = await load(eqPath, eqSrc.replace(fromAnchor, "const from = me || p;"), eqExpose);
  await assert.rejects(qa2Hostile(mutOrigin), /far-from-ore|hostile near ore|must/i);
  await qa2ApproachOk(EQ);
  const apAnchor = "async function approachExposedGoldOre(bot, ctx, ore) {";
  ok(eqSrc.includes(apAnchor), "approach mutant anchor");
  const mutApproach = await load(eqPath, eqSrc.replace(apAnchor, apAnchor + " return null;"), eqExpose);
  await assert.rejects(qa2ApproachOk(mutApproach), /approach returned|acted|gold-ore-approach/i);
  await qa3Flags(TR);
  const trSrc = read(travelPath), clearBlock = 'if (forced || state._forceTunnelRelocate === true) { state._forceTunnelRelocate = false; if (state.memory && typeof state.memory === "object") state.memory._forceTunnelRelocate = false; }';
  ok(trSrc.includes(clearBlock), "travel clear mutant anchor");
  const mutClear = await load(travelPath, trSrc.replaceAll(clearBlock, "void 0;"), trExpose);
  await assert.rejects(qa3Flags(mutClear), /flags consumed|consumed|false/i);
  await qa3Safe(TR, false, false);
  const carveAnchor = "async function carveScoutWall(bot, me, target) {";
  ok(trSrc.includes(carveAnchor), "carve mutant anchor");
  const mutCarve = await load(travelPath, trSrc.replace(carveAnchor, carveAnchor + " return 0;"), trExpose);
  await assert.rejects(qa3Safe(mutCarve, false, false), /expected dig|stone_pickaxe|most worn|locked/i);
});
test("[QA-5] immutable git audit 7063dd3..18b9a61, protected functions, invariants and hygiene", async () => {
  const base = "7063dd3", author = "18b9a61", src = "agent/src/", ow = src + "stages/overworld/", nether = src + "stages/nether/";
  const cr = src + "combat-reflex.js", eqf = nether + "equipment.js", ex = nether + "expedition.js", tr = nether + "travel.js";
  const stat = git("diff", "--numstat", base, author, "--", src).trim().split("\n").map((l) => l.split("\t")), byPath = Object.fromEntries(stat.map(([a, d, p]) => [p, [Number(a), Number(d)]]));
  eq(Object.keys(byPath).sort(), [cr, eqf, ex, tr].sort(), "exactly 4 changed src files");
  eq(byPath[cr], [5, 2], "combat numstat"); eq(byPath[eqf], [37, 3], "equipment numstat"); eq(byPath[ex], [2, 1], "expedition numstat"); eq(byPath[tr], [40, 15], "travel numstat");
  ok(5 - 2 <= 25 && 37 - 3 <= 35 && 2 - 1 <= 25 && 40 - 15 <= 25, "net limits <= +25/+35/+25/+25");
  eq(git("diff", "--name-only", base, author).trim().split("\n").sort(), [cr, eqf, ex, tr].sort(), "commit touches only 4 files");
  eq(git("diff", base, author, "--", ow + "portal.js", ow + "speedrun-cast.js", ow + "lava-mold.js", ow + "shoreline.js", nether + "economy-turbo.js", src + "clear-run.js", src + "planner/goal-planner.js", src + "stepctl.js", src + "fire-utils.js", "agent/test/"), "", "0 diff protected/tests");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "", "frozen vs " + rev);
  const port = ow + "portal.js", names = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
  const funcs = async (rev) => (await load(port, show(rev, port), "export const audited = {" + names.join(",") + "};")).audited, pBefore = await funcs(base), pAfter = await funcs(author);
  for (const n of names) { eq(typeof pBefore[n], "function", n + " exists"); eq(Function.prototype.toString.call(pBefore[n]), Function.prototype.toString.call(pAfter[n]), n + " unchanged"); }
  const castPath = ow + "speedrun-cast.js", castSrc = show(author, castPath), castApi = await load(castPath, castSrc);
  eq(castSrc, show(base, castPath), "speedrun-cast unchanged"); eq(castSrc.split("\n")[699].startsWith("export async function coolStarterPadStep("), true, "coolStarterPadStep at :700"); eq(Object.keys(castApi).length, 18, "speedrun-cast 18 exports"); eq(castSrc.match(/^import .*$/gm), ['import { Vec3 } from "vec3";'], "Vec3-only imports");
  const plan = castApi.SPEEDRUN_MOLD_PLAN, baseCast = await load(castPath, show(base, castPath));
  ok([plan, plan.frame, ...plan.frame, plan.phases, ...plan.phases].every(Object.isFrozen) && plan.frame.length > 0 && plan.phases.length > 0, "SPEEDRUN_MOLD_PLAN frozen"); eq(JSON.stringify(plan), JSON.stringify(baseCast.SPEEDRUN_MOLD_PLAN), "SPEEDRUN_MOLD_PLAN unchanged");
  const econ = nether + "economy-turbo.js"; eq([lines(show(base, econ)), lines(show(author, econ))], [350, 350], "economy-turbo 350/350");
  ok(git("show", author, ex).includes("forcedRelocate, snapshot"), "expedition passes forcedRelocate+snapshot to gold scout");
  const full = git("diff", "-U0", base, author, "--", src), added = full.split("\n").filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1)), removed = full.split("\n").filter((l) => /^-(?!-)/.test(l));
  eq([added.length, removed.length], [84, 21], "author diff +84/-21");
  const delta = added.join("\n"); assert.doesNotMatch(delta, /\b[xyz]\s*[:=]\s*-?\d/i);
  for (const seed of ["19,41,10", "23,43,9", "28,35,-12", "27,47,-17", "14.31,39.95,11.59"]) ok(!delta.includes(seed), "no seed coord " + seed);
  const triples = [...delta.matchAll(/(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d+(?:\.\d+)?/g)].map((m) => m[0]);
  eq(triples.filter((t) => t.split(",").some((n) => Math.abs(Number(n)) > 1)), [], "no added absolute coordinate triples");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  ok(lines(self) <= 550, "test file <= 550 lines: " + lines(self)); assert.match(self, /\S\n$/, "clean EOF"); assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/, "no trailing whitespace or real timers");
  eq(warnings, [], "0 warnings"); ok(ledger.length > 0, "ledger populated");
  for (const b of ledger) {
    ok((b.spent || 0) + (b.gotos || 0) <= 2 && (b.max || 0) <= 2 && (b.count || 0) <= 2 && (b.used || 0) <= 2, "budget ledger " + JSON.stringify(b));
    eq([b.hazard || 0, b.iron?.[0] || 0, b.iron?.[1] || 0], [0, 0, 0], "hazard/iron ledger " + JSON.stringify(b));
  }
});
