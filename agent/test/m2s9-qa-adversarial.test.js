import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import * as recovery from "../src/stages/nether/tunnel-recovery.js";
import * as gold from "../src/stages/nether/gold-route.js";
import * as escape from "../src/stages/nether/tunnel-escape.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { CombatReflex } from "../src/combat-reflex.js";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const nether = "minecraft:the_nether", home = new Vec3(0.5, 46, 0.5);
const BASE = "796f259", TIP = "3f1e784", FROZEN = "875ed33";
const lines = s => s.split("\n").length - Number(s.endsWith("\n"));
const srcUrl = file => new URL("../src/" + file, import.meta.url);
const readSrc = file => readFileSync(srcUrl(file), "utf8");
const blockOf = (name, position) => ({ name, position,
  boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|nether_portal|water|flowing_water)$/.test(name) ? "empty" : "block",
  type: /^(lava|flowing_lava)$/.test(name) ? 2 : /^(air|cave_air|void_air)$/.test(name) ? 0 : 1 });
function git(...args) {
  if (args[0] === "diff") {
    const dash = args.indexOf("--"), refs = args.slice(1, dash === -1 ? args.length : dash).filter(a => !a.startsWith("-"));
    assert.ok(refs.length === 2 && [[BASE, TIP], [FROZEN, TIP]].some(([a, b]) => refs[0] === a && refs[1] === b), "unpinned diff: " + args.join(" "));
  }
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const relEdges = code => [...code.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)["'](\.[^"']+)["']/g)].map(m => m[1]);
function asDataUrl(baseHref, code, overrides = {}) {
  const dir = baseHref.slice(0, baseHref.lastIndexOf("/") + 1);
  const out = code.replace(/\bfrom\s+(["'])([^"']+)\1/g, (_, q, spec) => "from " + JSON.stringify(overrides[spec] ?? (spec.startsWith(".") ? new URL(spec, dir).href : import.meta.resolve(spec))));
  return "data:text/javascript;base64," + Buffer.from(out).toString("base64");
}
const linked = (file, source, overrides) => asDataUrl(srcUrl(file).href, source, overrides);
const flatBlockAt = (p) => { const q = p.floored(), d = q.minus(home.floored()), solid = d.y < 0; return { position: q, name: solid ? "netherrack" : "air", boundingBox: solid ? "block" : "empty", type: solid ? 1 : 0 }; };
function combatArena({
  x = 2.8, dy = 0, vy = 0, hp = 11, food = 17, block = null, blocking = false,
  hand = "iron_sword", shielded = true, extra = [], itemsExtra = [], consumeGate = null,
} = {}, Fight = CombatReflex) {
  const events = [], goals = [], controls = {}, looks = [];
  const cube = { id: 7, name: "magma_cube", type: "mob", kind: "Hostile mobs", isValid: true, health: 16,
    position: home.offset(x, dy, 0), velocity: new Vec3(0, vy, 0) };
  const items = [{ name: "iron_sword", count: 1, slot: 36 }, { name: "cooked_beef", count: 1, slot: 44 }, ...itemsExtra];
  const slots = []; for (const it of items) slots[it.slot] = it;
  if (shielded) slots[45] = { name: "shield", count: 1, slot: 45 };
  const held = items.find(i => i.name === hand) || items[0];
  const bot = {
    game: { dimension: nether }, health: hp, food, entities: { 7: cube },
    entity: { id: 1, position: home.clone(), onGround: true, height: 1.8, metadata: [0] },
    inventory: { items: () => items, slots }, heldItem: held,
    _shieldUseActive: blocking, usingHeldItem: blocking, _eating: false, blockAt: block || flatBlockAt,
    pathfinder: { setGoal(g) { if (g) goals.push(new Vec3(g.x, g.y, g.z)); } },
    clearControlStates() { for (const k in controls) controls[k] = false; },
    setControlState(k, v) { controls[k] = v; if (v && /^(forward|back|left|right|jump)$/.test(k)) events.push(k); },
    async lookAt(p) { looks.push(p); }, async look() {},
    async equip(item, where) { events.push(`equip ${item.name} ${where}`); if (where === "hand") { this.quickBarSlot = item.slot - 36; this.heldItem = item; } },
    activateItem(off) { events.push(off ? "raise" : "use"); this.usingHeldItem = true; },
    deactivateItem() { events.push("release"); this.usingHeldItem = false; },
    async attack(e) { events.push(`hit ${e.id} ${this.heldItem?.name}`); },
    async consume() { events.push("consume"); this.food = 20; if (consumeGate) await consumeGate; },
  };
  let slot = (held.slot ?? 36) - 36;
  Object.defineProperty(bot, "quickBarSlot", { get: () => slot, set(n) { if (slot !== n) events.push("slotChange"); slot = n; } });
  for (const ex of extra) bot.entities[ex.id] = { isValid: true, type: "mob", ...ex };
  const fight = new Fight({ bot, cfg: { combat: { enabled: true } }, log() {} });
  fight.setMode("auto"); fight._blocking = blocking;
  if (blocking) fight._shieldUpAt = fight._blockSince = Date.now() - 1500;
  return { bot, cube, fight, events, goals, controls, looks };
}
async function q1a(Fight = CombatReflex) {
  for (const [hp, food] of [[11, 17], [15, 17]]) {
    let release; const gate = new Promise(r => { release = r; });
    const a = combatArena({ x: 2.8, hp, food, blocking: true, hand: "iron_sword", consumeGate: gate }, Fight);
    const p = a.fight._magmaCloseCounter(a.cube, 2.8, Date.now());
    await new Promise(r => setImmediate(r));
    const i0 = a.events.indexOf("consume");
    assert.ok(i0 >= 0, `QA-1a hp=${hp} _tryEat did not start [${a.events}]`);
    assert.ok(a.events.slice(0, i0).includes("equip cooked_beef hand"), `QA-1a hp=${hp} food equip`);
    assert.ok(a.events.slice(0, i0).includes("release"), `QA-1a hp=${hp} shield dropped under bite`);
    assert.equal(a.fight._eatLockActive(), true, `QA-1a hp=${hp} eatLock active`);
    assert.equal(a.fight._blocking, false, `QA-1a hp=${hp} shield lowered for bite`);
    assert.equal(a.fight._criticalEatInterrupt({ e: a.cube, d: 2.8, name: "magma_cube" }), false, `QA-1a hp=${hp} no interrupt`);
    await a.fight._tick();
    const during = a.events.slice(i0 + 1);
    assert.deepEqual(during.filter(e => /^equip iron_sword|^slotChange$|^release$|^hit /.test(e)), [], `QA-1a hp=${hp} swap/block change during bite [${during}]`);
    assert.equal(a.fight._eatLockActive(), true, `QA-1a hp=${hp} lock held through tick`);
    release(); await p;
    assert.equal(a.events.filter(e => e === "consume").length, 1, `QA-1a hp=${hp} single consume`);
  }
}
async function q1b(Fight = CombatReflex) {
  const a = combatArena({ x: 2.0, hp: 10, food: 17, blocking: true, hand: "iron_sword" }, Fight);
  try { await a.fight._magmaCubeTactic(a.cube, 2.0, 10, Date.now()); } finally { clearTimeout(a.fight._magmaSneakOff); }
  assert.equal(a.events.includes("consume"), false, `QA-1b no bite before spacing [${a.events}]`);
  assert.ok(a.goals.length >= 1, "QA-1b retreat goal before eat");
  const cell = a.goals[a.goals.length - 1], d1 = Math.hypot(cell.x + 0.5 - a.cube.position.x, cell.z + 0.5 - a.cube.position.z);
  assert.ok(d1 >= 2.6, `QA-1b safe spacing distance ${d1}`);
  assert.equal(a.bot.blockAt(cell.offset(0, -1, 0)).boundingBox, "block", "QA-1b dry solid step");
  assert.equal(a.bot.blockAt(cell.offset(0, 0, 0)).boundingBox, "empty", "QA-1b clear feet");
  a.bot.entity.position = cell.offset(0.5, 0, 0.5);
  try { await a.fight._magmaCubeTactic(a.cube, d1, 10, Date.now()); } finally { clearTimeout(a.fight._magmaSneakOff); }
  assert.equal(a.events.filter(e => e === "consume").length, 1, `QA-1b bite after spacing [${a.events}]`);
}
async function q1c(Fight = CombatReflex) {
  const pit = (p) => {
    const q = p.floored(), d = q.minus(home.floored());
    if (!d.x && !d.z && d.y < 0) return { position: q, name: "netherrack", boundingBox: "block", type: 1 };
    return d.y < 0 ? { position: q, name: "lava", boundingBox: "empty", type: 2 } : { position: q, name: "air", boundingBox: "empty", type: 0 };
  };
  for (const hp of [3, 8]) {
    const a = combatArena({ x: 1.9, hp, food: 17, blocking: true, hand: "iron_sword", block: pit }, Fight);
    await a.fight._magmaCloseCounter(a.cube, 1.9, Date.now());
    assert.equal(a.goals.length, 0, `QA-1c hp=${hp} no unsafe retreat cell`);
    assert.ok(a.events.includes("consume"), `QA-1c hp=${hp} emergency bite [${a.events}]`);
    assert.equal(a.events.filter(e => e === "consume").length, 1, `QA-1c hp=${hp} consume once`);
  }
}
async function q1d(Fight = CombatReflex) {
  for (const name of ["zombie", "piglin", "wither_skeleton"]) for (const withCube of [false, true]) {
    const extra = [{ id: 9, name, kind: "Hostile mobs", health: 20, position: home.offset(-2.8, 0, 0) }];
    const a = combatArena({ x: 2.8, hp: 11, food: 17, blocking: true, hand: "iron_sword", extra }, Fight);
    if (!withCube) delete a.bot.entities[7];
    const tag = `${name}${withCube ? "+cube" : ""}`;
    assert.equal(await a.fight._tryEat(true), false, `QA-1d ${tag} _tryEat blocked`);
    await a.fight._magmaCloseCounter(a.cube, 2.8, Date.now());
    assert.equal(a.events.includes("consume"), false, `QA-1d ${tag} magmaPreCounter blocked [${a.events}]`);
    assert.equal(a.events.includes("equip cooked_beef hand"), false, `QA-1d ${tag} no food equip`);
  }
  const trio = ["zombie", "piglin", "wither_skeleton"].map((name, i) => ({ id: 10 + i, name, kind: "Hostile mobs", health: 20, position: home.offset(-2.8 - i * 0.1, 0, 0) }));
  const m = combatArena({ x: 2.8, hp: 11, food: 17, blocking: true, hand: "iron_sword", extra: trio }, Fight);
  assert.equal(await m.fight._tryEat(true), false, "QA-1d mixed trio _tryEat blocked");
  await m.fight._magmaCloseCounter(m.cube, 2.8, Date.now());
  assert.equal(m.events.includes("consume"), false, "QA-1d mixed trio no consume");
}
function coverBlockAt(p) {
  const q = p.floored(), dx = q.x, dy = q.y - 46, dz = q.z;
  const floor = !(dx === 2 && dz === 2) && dx >= -5 && dx <= 5 && dz >= -4 && dz <= 5;
  let name = "air";
  if (dy === -1) name = floor ? "netherrack" : "lava";
  else if (dy <= -2 && dy >= -9) name = floor ? "netherrack" : "air";
  if (dx === -3 && dz === -1 && (dy === 0 || dy === 1)) name = "netherrack";
  if (dx === -2 && dz === -1 && dy === 2) name = "netherrack";
  if (dx === -2 && dz === -2 && (dy === 0 || dy === 1)) name = "netherrack";
  const solid = name === "netherrack", hot = name === "lava";
  return { position: q, name, boundingBox: solid ? "block" : "empty", type: solid ? 1 : hot ? 2 : 0 };
}
async function q2a(Fight = CombatReflex) {
  for (const d of [2.2, 3.0, 4.2]) {
    const a = combatArena({ x: d, hp: 10, food: 20, blocking: true, hand: "iron_sword", block: coverBlockAt }, Fight);
    a.fight._shieldUpAt = a.fight._blockSince = Date.now() - 3251;
    a.fight._lastHurtAt = Date.now() - 200;
    try { await a.fight._magmaCubeTactic(a.cube, d, 10, Date.now()); } finally { clearTimeout(a.fight._magmaSneakOff); }
    assert.ok(a.fight._lastShieldPierceAt > 0, `QA-2a d=${d} shield pierce registered`);
    assert.ok(a.goals.length >= 1, `QA-2a d=${d} must not freeze under shield`);
    const g = a.goals[a.goals.length - 1], dist = Math.hypot(g.x + 0.5 - a.cube.position.x, g.z + 0.5 - a.cube.position.z);
    assert.ok(dist > d && dist >= 2.6, `QA-2a d=${d} retreat grows distance ${dist}`);
    assert.equal(coverBlockAt(new Vec3(g.x, g.y + 2, g.z)).name, "netherrack", `QA-2a d=${d} under rock roof`);
    assert.equal(coverBlockAt(new Vec3(g.x - 1, g.y, g.z)).name, "netherrack", `QA-2a d=${d} against rock wall`);
    assert.notDeepEqual([g.x, g.y, g.z], [0, 46, 2], `QA-2a d=${d} avoids open cliff cell`);
    assert.equal(coverBlockAt(new Vec3(2, 45, 2)).name, "lava", "QA-2a cliff lava nearby");
  }
}
function pitBlock(kind) {
  return (p) => {
    const q = p.floored(), d = q.minus(home.floored()), air = { position: q, name: "air", boundingBox: "empty", type: 0 };
    if (!d.x && !d.z) return d.y < 0 ? { position: q, name: "netherrack", boundingBox: "block", type: 1 } : air;
    if (kind === "lava") return d.y < 0 ? { position: q, name: "lava", boundingBox: "empty", type: 2 } : air;
    if (kind === "deep") return d.y <= -8 ? { position: q, name: "netherrack", boundingBox: "block", type: 1 } : air;
    if (d.y === -1 && Math.abs(d.x) + Math.abs(d.z) <= 1) return { position: q, name: "netherrack", boundingBox: "block", type: 1 };
    return air;
  };
}
async function q2b(Fight = CombatReflex) {
  for (const kind of ["lava", "deep", "spur"]) {
    const a = combatArena({ x: 2.2, hp: 16, food: 20, blocking: true, hand: "iron_sword", block: pitBlock(kind) }, Fight);
    try { await a.fight._magmaCubeTactic(a.cube, 2.2, 16, Date.now()); } finally { clearTimeout(a.fight._magmaSneakOff); }
    assert.equal(a.goals.length, 0, `QA-2b ${kind} zero steps into void/lava`);
    assert.equal(a.controls.sneak, true, `QA-2b ${kind} safe sneak held`);
    assert.deepEqual(a.events.filter(e => /^(forward|back|left|right|jump)$/.test(e)), [], `QA-2b ${kind} no move into pit`);
  }
}
async function q2c(Fight = CombatReflex) {
  for (const d of [2.0, 2.35]) {
    const pick = { name: "iron_pickaxe", count: 1, slot: 37, maxDurability: 251, durabilityUsed: 5 };
    const a = combatArena({ x: d, hp: 10, food: 20, blocking: true, hand: "iron_pickaxe", itemsExtra: [pick] }, Fight);
    try { await a.fight._magmaCubeTactic(a.cube, d, 10, Date.now()); } finally { clearTimeout(a.fight._magmaSneakOff); }
    assert.deepEqual(a.events.filter(e => /^equip |^slotChange$|^hit |^release$/.test(e)), [], `QA-2c d=${d} no mid-block swap/hit [${a.events}]`);
    assert.equal(pick.durabilityUsed, 5, `QA-2c d=${d} iron_pickaxe durability untouched`);
    assert.equal(a.bot.heldItem.name, "iron_pickaxe", `QA-2c d=${d} pickaxe stays in hand`);
    assert.ok(a.fight._blocking && a.bot._shieldUseActive, `QA-2c d=${d} block remains raised`);
  }
  const extra = [{ id: 9, name: "wither_skeleton", kind: "Hostile mobs", health: 20, position: home.offset(-2.0, 0, 0) }];
  const w = combatArena({ x: 20, hp: 16, food: 20, blocking: true, hand: "iron_sword", extra }, Fight);
  delete w.bot.entities[7];
  const wres = await w.fight._witherSkeletonTactic(w.bot.entities[9], 2.0, 16, Date.now());
  assert.equal(wres, true, "QA-2c wither_skeleton tactic active");
  assert.ok(w.events.includes("hit 9 iron_sword"), `QA-2c wither branch swing [${w.events}]`);
}
function q3a(api = recovery) {
  const t = Date.now(), course = {}, A = { x: 0.5, y: 64, z: 0.5 }, B = { x: 8.5, y: 64, z: 0.5 };
  const C = { x: 1.5, y: 64, z: 7.5 }, D = { x: 6.5, y: 64, z: 13.5 };
  api.recordClusterFail(course, A, null, { dx: 1, dz: 0 }, t); assert.equal(course.macroStall?.fails, 1, "QA-3a fail 1");
  api.recoverApproach(course, { x: 0, y: 64, z: 0 }, [], A, B, { message: "pathfinder timeout" });
  assert.equal(api.macroStallFails(course, t), 2, "QA-3a fail 2 tunnel-approach");
  assert.equal(course.clusterFails?.length, 1, "QA-3a short clusterFails reset at >=4m");
  assert.ok(Math.abs((course.clusterFails?.[0]?.x ?? 0) - B.x) < 1e-6, "QA-3a clusterFails tracks B");
  const bot = { entity: { position: C }, inventory: { items: () => [] } };
  course.shelfProgress = { x: C.x, y: C.y, z: C.z, at: t, steps: 1, lastGold: 0 };
  gold.recordScoutMove(bot, course, 2, { ok: false, message: "no path" }, false, C, t + 1000);
  assert.equal(api.macroStallFails(course, t + 1000), 3, "QA-3a fail 3 gold-scout");
  api.recordClusterFail(course, D, null, { dx: 1, dz: 0 }, t + 2000);
  assert.ok(api.macroStallFails(course, t + 2000) >= 4, "QA-3a ping-pong 6..10m r<=16m keeps fails >=4");
  assert.equal(course.macroStall?.ax, A.x, "QA-3a macro anchor retained");
  assert.ok(course.clusterFails?.length === 1 && Math.abs(course.clusterFails[0].x - D.x) < 1e-6, "QA-3a clusterFails separate reset");
  const c1 = {}; for (let i = 0; i < 4; i++) api.recordMacroStall(c1, A, "cluster", t + i);
  assert.ok(api.macroStallFails(c1, t + 3) >= 4, "QA-3a seed fail count 4");
  assert.equal(api.macroStallFails(c1, t + 240_000), 4, "QA-3a 240s boundary kept"); assert.equal(api.macroStallFails(c1, t + 240_001), 0, "QA-3a old events expire >240s");
  const c18 = {}; for (let i = 0; i < 4; i++) api.recordMacroStall(c18, A, "cluster", t + i);
  assert.equal(api.recordMacroStall(c18, { x: A.x + 18, y: A.y, z: A.z }, "cluster", t + 10), 1, "QA-3a 18m displacement clears old fails"); assert.equal(c18.macroStall?.ax, A.x + 18, "QA-3a new macro anchor after 18m");
  const cExp = {}; api.recordMacroStall(cExp, A, "cluster", t);
  assert.equal(api.recordMacroStall(cExp, A, "cluster", t + 240_001), 1, "QA-3a stale events expire on new record"); assert.equal(cExp.macroStall?.at, t + 240_001, "QA-3a stale window reset");
  const c2 = {}, p6 = { x: A.x + 6, y: A.y, z: A.z }; api.recordMacroStall(c2, A, "cluster", t);
  for (let i = 0; i < 3; i++) assert.equal(api.noteMacroCarve(c2, p6, 1, t + i), false, "QA-3a carve <4 keeps");
  assert.equal(api.noteMacroCarve(c2, p6, 1, t + 4), true, "QA-3a 4 carves >=6m clears"); assert.equal(c2.macroStall, null, "QA-3a macroStall cleared by carve progress");
  const c3 = {}, p5 = { x: A.x + 5.9, y: A.y, z: A.z }; api.recordMacroStall(c3, A, "cluster", t);
  for (let i = 0; i < 4; i++) assert.equal(api.noteMacroCarve(c3, p5, 1, t + i), false, "QA-3a carve <6m keeps");
  assert.ok(c3.macroStall, "QA-3a short carve progress keeps macroStall");
  const c4 = {}; api.recordMacroStall(c4, A, "cluster", t); c4.shelfProgress = { x: A.x, y: A.y, z: A.z, at: t, steps: 1, lastGold: 0 };
  gold.updateShelfProgress(c4, A, 0, t + 1); assert.ok(c4.macroStall, "QA-3a no gold growth keeps");
  gold.updateShelfProgress(c4, A, 1, t + 2); assert.equal(c4.macroStall, null, "QA-3a gold growth clears");
  const c5 = {}; api.recordMacroStall(c5, A, "cluster", t); c5.shelfProgress = { x: A.x, y: A.y, z: A.z, at: t, steps: 1, lastGold: 0 };
  const gbot = { entity: { position: A }, inventory: { items: () => [{ name: "gold_nugget", count: 1, slot: 0 }] } };
  gold.recordGoldTunnel(c5, { x: 1, y: 64, z: 0 }, A, gbot, { reason: "tunnel-escape" }, t + 3); assert.equal(c5.macroStall, null, "QA-3a recordGoldTunnel gold growth clears");
  const c6 = {}; api.recordMacroStall(c6, A, "cluster", t); c6.shelfProgress = { x: 10, y: 64, z: 10, at: t, steps: 1, lastGold: 0 };
  const nbot = { entity: { position: p6 }, inventory: { items: () => [] } };
  for (let i = 0; i < 4; i++) gold.recordGoldTunnel(c6, { x: 20, y: 64, z: 20 }, A, nbot, { carved: 1, reason: "tunnel-escape" }, t + i);
  assert.equal(c6.macroStall, null, "QA-3a recordGoldTunnel 4 carves >=6m clears");
}
function q3b(api = recovery) {
  const me = { x: 0.5, y: 60, z: 0.5 };
  const openBot = { blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    return q.x === 0 && q.z === 0 && q.y === 59 ? blockOf("basalt", q) : q.y === 59 ? blockOf("lava", q) : blockOf("air", q);
  } };
  assert.equal(api.isOpenCavernExposed(openBot, me), true, "QA-3b open basalt column over lava exposed");
  const corridorBot = { blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    if (q.y === 59) return blockOf("basalt", q);
    if (Math.abs(q.z) === 1 && (q.y === 60 || q.y === 61)) return blockOf("basalt", q);
    if (q.y === 62 && Math.abs(q.z) <= 2) return blockOf("basalt", q);
    return blockOf("air", q);
  } };
  assert.equal(api.isOpenCavernExposed(corridorBot, me), false, "QA-3b closed rock corridor not exposed");
}
function cavernWorld() {
  const edits = new Map(), digs = [], goals = [], me = { x: 0.5, y: 60, z: 0.5 };
  const put = (x, y, z, name) => edits.set(`${x},${y},${z}`, name);
  for (let x = 0; x <= 4; x++) put(x, 59, 0, "netherrack");
  put(5, 59, 0, "netherrack"); put(5, 59, -1, "netherrack"); put(5, 59, 1, "netherrack");
  put(5, 60, 0, "basalt"); put(5, 61, 0, "basalt");
  for (let x = 6; x <= 8; x++) { put(x, 59, 0, "netherrack"); put(x, 59, -1, "netherrack"); put(x, 59, 1, "netherrack"); }
  put(6, 60, 0, "nether_gold_ore");
  const stonePick = { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 7, slot: 36 };
  const ironPick = { name: "iron_pickaxe", count: 1, maxDurability: 251, durabilityUsed: 5, slot: 37 };
  const items = [stonePick, ironPick], bot = new EventEmitter();
  bot.game = { dimension: nether }; bot.entity = { position: new Vec3(me.x, me.y, me.z), yaw: 0, height: 1.8, onGround: true };
  bot.entities = {}; bot.inventory = { items: () => items, slots: [] }; bot.heldItem = null;
  bot._lastPlaceAt = 0; bot._lastBlockPlaceAt = 0; bot._lastAttackAt = 0; bot._lastBotAttackAt = 0; bot._lastConsumeAt = 0;
  bot.pathfinder = { goal: null, movements: { canDig: true }, setGoal(goal) {
    this.goal = goal; if (!goal) return;
    goals.push({ x: goal.x, y: goal.y, z: goal.z });
    queueMicrotask(() => { if (this.goal !== goal) return; bot.entity.position = new Vec3(goal.x, goal.y, goal.z); bot.emit("goal_reached", goal); });
  } };
  bot.blockAt = (p) => {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, key = `${q.x},${q.y},${q.z}`;
    return blockOf(edits.has(key) ? edits.get(key) : (q.y === 59 ? "lava" : "air"), q);
  };
  bot.findBlocks = () => [{ x: 6, y: 60, z: 0 }];
  bot.dig = async (blk) => {
    const p = blk.position, orig = edits.get(`${p.x},${p.y},${p.z}`);
    digs.push({ x: p.x, y: p.y, z: p.z, tool: bot.heldItem?.name, orig });
    if (Number.isFinite(bot.heldItem?.durabilityUsed)) bot.heldItem.durabilityUsed++;
    edits.set(`${p.x},${p.y},${p.z}`, "air");
  };
  bot.equip = async (item) => { bot.heldItem = item; };
  bot.lookAt = async () => {}; bot.clearControlStates = () => {}; bot.setControlState = () => {};
  return { bot, digs, stonePick, ironPick, goals, me };
}
async function q3c(scoutFn = scoutStep) {
  for (const trigger of ["macro", "stalled"]) {
    const w = cavernWorld(), now = Date.now(), course = { slot: 0, ring: 0, goldScoutTimeouts: 0,
      shelfProgress: { x: 0.5, y: 60, z: 0.5, at: now - 1000, steps: 1, lastGold: 0 }, scoutBearingBans: {}, bannedTunnelDirs: {} };
    if (trigger === "macro") course.macroStall = { ax: 0.5, ay: 60, az: 0.5, fails: 4, at: now, lastProgressAt: now, carves: 0, kind: "cluster" };
    else course.goldScoutTimeouts = 2;
    const state = { _plannerGoldScout: course };
    assert.equal(recovery.isOpenCavernExposed(w.bot, w.bot.entity.position), true, `QA-3c ${trigger} exposed`);
    assert.ok(recovery.isRockWallCell(w.bot, { x: 4.5, y: 60, z: 0.5 }), `QA-3c ${trigger} rock wall cell`);
    assert.equal(recovery.abyssExposure(w.bot, { nx: 4, ny: 60, nz: 0, dx: 1, dz: 0 }).abyssExposure, 0, `QA-3c ${trigger} safe rock wall abyss 0`);
    const ctx = { state, gotoBudget: { count: 0, max: 2 }, log: () => {} }, start = Date.now();
    const res = await scoutFn(w.bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 18, timeoutMs: 2000 });
    const end = Date.now();
    assert.equal(res?.reason, "tunnel-escape", `QA-3c ${trigger} tunnelEscapeStep launched [${JSON.stringify(res)}]`);
    assert.ok(res.carved >= 1 && res.stepped === true, `QA-3c ${trigger} carved/stepped`);
    for (const slot of [1, 2, 3, 4, 5, 6, 7]) {
      const until = course.scoutBearingBans[slot];
      assert.ok(until >= start + 180_000 && until <= end + 180_000, `QA-3c ${trigger} bearing ban slot ${slot}`);
    }
    assert.equal(course.scoutBearingBans[0], undefined, `QA-3c ${trigger} dry east bearing kept`);
    for (const dir of ["-1,0", "0,1", "0,-1"]) {
      const until = course.bannedTunnelDirs[dir];
      assert.ok(until >= start + 180_000 && until <= end + 180_000, `QA-3c ${trigger} tunnel dir ban ${dir}`);
    }
    assert.equal(course.bannedTunnelDirs["1,0"], undefined, `QA-3c ${trigger} dry east dir kept`);
    assert.ok(ctx.gotoBudget.count <= 2, `QA-3c ${trigger} goto budget <=2 (${ctx.gotoBudget.count})`);
    assert.ok(w.goals.length >= 1 && w.goals.every(g => w.bot.blockAt(new Vec3(g.x, g.y - 1, g.z)).name !== "lava"), `QA-3c ${trigger} dry goals only [${JSON.stringify(w.goals)}]`);
    assert.ok(w.digs.length === 2 && w.digs.every(dg => dg.x === 5 && dg.z === 0 && dg.orig === "basalt" && dg.tool === "stone_pickaxe"), `QA-3c ${trigger} rock wall gold tunnel digs [${JSON.stringify(w.digs)}]`);
    assert.equal(w.ironPick.durabilityUsed, 5, `QA-3c ${trigger} iron_pickaxe untouched`);
    assert.equal(w.stonePick.durabilityUsed, 9, `QA-3c ${trigger} stone pick used`);
    assert.equal(w.bot.blockAt(new Vec3(6, 60, 0)).name, "nether_gold_ore", `QA-3c ${trigger} gold vein behind wall`);
  }
}
async function q3d() {
  const me = new Vec3(0.5, 60, 0.5), goals = [], bot = new EventEmitter();
  bot.game = { dimension: nether }; bot.entity = { position: me.clone(), yaw: 0, height: 1.8, onGround: true };
  bot.entities = {}; bot.inventory = { items: () => [], slots: [] }; bot.heldItem = null;
  bot.pathfinder = { goal: null, movements: { canDig: true }, setGoal(goal) {
    this.goal = goal; if (!goal) return;
    goals.push({ x: goal.x, y: goal.y, z: goal.z });
    queueMicrotask(() => { if (this.goal !== goal) return; bot.entity.position = new Vec3(goal.x, goal.y, goal.z); bot.emit("goal_reached", goal); });
  } };
  bot.blockAt = (p) => { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; return blockOf(q.y < 60 ? "netherrack" : "air", q); };
  bot.findBlocks = () => []; bot.dig = async () => {}; bot.equip = async (item) => { bot.heldItem = item; };
  bot.lookAt = async () => {}; bot.clearControlStates = () => {}; bot.setControlState = () => {};
  const now = Date.now(), course = { slot: 0, ring: 0, tunnelActive: true, tunnelOrigin: { x: me.x, y: me.y, z: me.z },
    tunnelDir: { dx: 1, dz: 0, dy: 0 }, macroEscapeOrigin: { x: 0, y: 60, z: 0 }, everTunneled: true };
  const state = { _plannerGoldScout: course };
  assert.equal(recovery.isOpenCavernExposed(bot, me), false, "QA-3d fresh shelf not exposed");
  assert.equal(recovery.macroStallFails(course, now), 0, "QA-3d no macroStall");
  assert.equal(gold.isShelfStalled(course, now), false, "QA-3d no shelf stall");
  const res = await scoutStep(bot, { state, gotoBudget: { count: 0, max: 2 }, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 8, timeoutMs: 2000 });
  assert.equal(res?.status, "acted", "QA-3d fresh safe shelf acts");
  assert.deepEqual([course.tunnelActive, course.tunnelOrigin, course.tunnelDir, course.macroEscapeOrigin, course.everTunneled], [false, null, null, null, false], "QA-3d old tunnel reset preserved");
  assert.equal(course.bannedTunnelDirs, undefined, "QA-3d no cavern dir bans");
  const c2 = { tunnelActive: true, tunnelOrigin: { x: 0.5, y: 60, z: 0.5 } }, w = cavernWorld(); let gotos = 0;
  const o = await escape.tunnelEscapeStep(w.bot, { state: {}, gotoBudget: { count: 0, max: 2 }, log: () => {} },
    { me: { x: 0.5, y: 60, z: 0.5 }, bfs: { cells: [{ x: 0, y: 60, z: 0 }], exhausted: false }, course: c2, forcedRelocate: true, scoutGoto: async () => { gotos += 1; return { ok: true }; } });
  assert.deepEqual([o, c2.tunnelActive, gotos, w.digs.length], [null, false, 0, 0], "QA-3d m2s2 QA-2d escaped reset");
  const c3 = { tunnelDir: { dx: 0, dz: 1, dy: 0 }, tunnelActive: true }, p = { x: 10, y: 64, z: 10 }; let escalated = false;
  for (const dir of [{ dx: 1, dz: 0, dy: 0 }, { dx: 0, dz: 1, dy: 0 }, { dx: -1, dz: 0, dy: 0 }]) escalated = recovery.recordClusterFail(c3, p, null, dir, now);
  assert.equal(escalated, true, "QA-3d short clusterFails escalate"); assert.equal(c3.tunnelDir, null, "QA-3d cluster resets dir"); assert.equal(c3.tunnelActive, false, "QA-3d cluster resets active"); assert.deepEqual(c3.clusterFails, [], "QA-3d cluster fails cleared");
}
async function contract(ref) {
  const repoRoot = new URL("../../", import.meta.url), facade = "agent/src/combat-reflex.js", hrefOf = f => new URL(f, repoRoot).href;
  const files = git("ls-tree", "-r", "--name-only", ref, "--", "agent/src/combat/").trim().split("\n").filter(f => f.endsWith(".js"));
  const all = [facade, ...files], sources = new Map(), graph = new Map();
  for (const f of all) {
    const href = hrefOf(f), code = git("show", ref + ":" + f); sources.set(href, code);
    if (f !== facade) assert.doesNotMatch(code, /^(?:export\s+)?(?:let|var)\s/m, "QA-5 top-level var " + f);
    const deps = [];
    for (const spec of relEdges(code)) {
      const target = new URL(spec, new URL(f, repoRoot)).href;
      if (f !== facade) assert.notEqual(target, hrefOf(facade), "QA-5 module->facade " + f);
      if (all.some(x => hrefOf(x) === target)) deps.push([spec, target]);
    }
    graph.set(href, deps);
  }
  const urls = new Map(), visit = (href, stack = []) => {
    assert.ok(!stack.includes(href), "QA-5 combat cycle " + [...stack, href].join(" -> "));
    if (urls.has(href)) return urls.get(href);
    const overrides = {}; for (const [spec, dep] of graph.get(href) || []) overrides[spec] = visit(dep, [...stack, href]);
    const url = asDataUrl(href, sources.get(href), overrides); urls.set(href, url); return url;
  };
  const facadeHref = hrefOf(facade), code = sources.get(facadeHref), installs = /^install(\w+)\(CombatReflex\.prototype\);$/gm;
  const anchors = [...code.matchAll(installs)].map(m => m[1]);
  assert.deepEqual(anchors, ["ShieldEat", "Threats", "Movement", "MagmaBurn", "Melee"], "QA-5 five facade anchors");
  const { CombatReflex: Pinned } = await import(visit(facadeHref)), api = Object.getOwnPropertyNames(Pinned.prototype);
  assert.equal(api.length, 165, "QA-5 CombatReflex prototype 165");
  const imports = {}; for (const [spec, dep] of graph.get(facadeHref) || []) imports[spec] = urls.get(dep);
  const { CombatReflex: Bare } = await import(asDataUrl(facadeHref, code.replace(installs, ""), imports));
  const checked = new Proxy(Bare.prototype, { defineProperty(obj, key, desc) { assert.ok(!Object.hasOwn(obj, key), "QA-5 collision " + String(key)); return Reflect.defineProperty(obj, key, desc); } });
  for (const anchor of anchors) {
    const spec = code.match(new RegExp('import \\{ install' + anchor + ' \\} from "([^"]+)"'))?.[1];
    assert.ok(spec && imports[spec], "QA-5 anchor import " + anchor);
    (await import(imports[spec]))["install" + anchor](checked);
  }
  assert.deepEqual(Object.getOwnPropertyNames(checked), api, "QA-5 replay installs 165/165 order");
  return api;
}
function graphCycles(ref, dirs) {
  const repoRoot = new URL("../../", import.meta.url), files = [];
  for (const dir of dirs) files.push(...git("ls-tree", "-r", "--name-only", ref, "--", dir).trim().split("\n").filter(f => f.endsWith(".js")));
  const set = new Set(files), graph = new Map();
  for (const f of files) {
    const code = git("show", ref + ":" + f), base = new URL(f, repoRoot);
    graph.set(f, relEdges(code).map(spec => new URL(spec, base).href).filter(u => u.startsWith(repoRoot.href)).map(u => u.slice(repoRoot.href.length)).filter(t => set.has(t)));
  }
  const cycles = [], state = new Map();
  const visit = (f, stack = []) => {
    if (state.get(f) === 1) { cycles.push([...stack, f]); return; }
    if (state.get(f) === 2) return;
    state.set(f, 1);
    for (const t of graph.get(f) || []) visit(t, [...stack, f]);
    state.set(f, 2);
  };
  for (const f of files) if (!state.get(f)) visit(f, []);
  return cycles;
}
async function mutant(file, repls, install) {
  let code = readSrc(file);
  for (const [from, to] of repls) { assert.equal(code.split(from).length, 2, `QA-4 anchor ${file}: ${from.slice(0, 50)}`); code = code.replace(from, to); }
  const mod = await import(linked(file, code));
  if (!install) return mod;
  class Mut extends CombatReflex {}
  mod[install](Mut.prototype);
  return Mut;
}
async function audit() {
  for (const [a, b] of [[BASE, TIP], [FROZEN, TIP]]) git("merge-base", "--is-ancestor", a, b);
  const stat = git("diff", "--numstat", BASE, TIP, "--", "agent/src/");
  const rows = stat.trimEnd().split("\n").map(r => r.split("\t"));
  const want = ["agent/src/combat-reflex.js", "agent/src/combat/magma-burn.js", "agent/src/combat/shield-eat.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/travel.js", "agent/src/stages/nether/tunnel-recovery.js"].sort();
  assert.deepEqual(rows.map(r => r[2]).sort(), want, "QA-5 exactly six changed src files");
  const by = Object.fromEntries(rows.map(r => [r[2], [+r[0], +r[1]]]));
  for (const [f, max] of [["agent/src/combat/magma-burn.js", 1500], ["agent/src/combat/shield-eat.js", 1500], ["agent/src/combat-reflex.js", 1500], ["agent/src/stages/nether/tunnel-recovery.js", 240], ["agent/src/stages/nether/gold-route.js", 220]]) {
    const pinned = lines(git("show", TIP + ":" + f));
    assert.ok(pinned <= max, `QA-5 ${f} <= ${max} lines (${pinned})`);
    assert.equal(lines(readFileSync(ROOT + f, "utf8")), pinned, `QA-5 ${f} live matches pin`);
  }
  assert.ok(by["agent/src/stages/nether/travel.js"][0] - by["agent/src/stages/nether/travel.js"][1] <= 45, "QA-5 travel net <= +45");
  const tePath = "agent/src/stages/nether/tunnel-escape.js";
  assert.equal(lines(git("show", TIP + ":" + tePath)), 319, "QA-5 tunnel-escape 319 exact"); assert.equal(lines(readFileSync(ROOT + tePath, "utf8")), 319, "QA-5 tunnel-escape live 319");
  assert.equal(lines(git("show", TIP + ":agent/src/stages/nether/nether-survival.js")), 348, "QA-5 nether-survival 348");
  const frozen = ["progression.js", "selftest.js", "insurance.js"].map(f => "agent/src/" + f);
  assert.equal(git("diff", BASE, TIP, "--", ...frozen), "", "QA-5 frozen cores vs BASE");
  assert.equal(git("diff", FROZEN, TIP, "--", ...frozen), "", "QA-5 frozen cores vs FROZEN");
  const untouched = ["agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/nether-survival.js", "agent/src/stages/nether/expedition.js", "agent/src/planner/goal-planner.js", "agent/src/core", "agent/src/actions.js", "agent/src/portal.js", "agent/src/portal", "agent/src/stages/overworld", "agent/test"];
  assert.equal(git("diff", BASE, TIP, "--", ...untouched), "", "QA-5 untouched scopes diff empty");
  const baseApi = await contract(BASE), tipApi = await contract(TIP);
  assert.deepEqual(tipApi, baseApi, "QA-5 CombatReflex API 165/165 same order"); assert.deepEqual(Object.getOwnPropertyNames(CombatReflex.prototype), tipApi, "QA-5 live CombatReflex matches pin");
  assert.deepEqual(graphCycles(TIP, ["agent/src/combat", "agent/src/stages/nether"]), [], "QA-5 combat+nether DAG cycles");
  for (const f of ["tunnel-recovery.js", "gold-route.js"]) {
    const code = git("show", TIP + ":agent/src/stages/nether/" + f);
    for (const spec of relEdges(code)) assert.ok(!["travel.js", "expedition.js", "tunnel-escape.js", "nether-survival.js", "equipment.js", "combat-reflex.js"].includes(spec.split("/").pop()), `QA-5 forbidden import ${f} -> ${spec}`);
  }
  const patch = git("diff", "-U0", BASE, TIP, "--", "agent/src/");
  const added = patch.split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  for (const triple of ["34,50,0", "31,50,-2", "22,47,-2", "28,47,-4", "11,47,-17", "13,37,-13", "48,47,-11"]) assert.ok(!added.includes(triple), "QA-5 seed coordinate " + triple);
  assert.doesNotMatch(added, /-?\b\d+\s*,\s*(?:y\s*:\s*)?\d{2,3}\s*,\s*(?:z\s*:\s*)?-?\d+\b/, "QA-5 coordinate triple");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500, "QA-5 test lines <= 500"); assert.equal(self, self.trimEnd() + "\n", "QA-5 clean EOF");
  assert.doesNotMatch(self, /[ \t]+$/m, "QA-5 trailing spaces");
  assert.doesNotMatch(self, new RegExp(["\\bHE[A]D\\b", "server/" + "speedrun1", "setTime" + "out\\s*\\("].join("|")), "QA-5 forbidden literal");
  const diffs = [...self.matchAll(/git\("diff", ([^\n]*)\)/g)];
  assert.equal(diffs.length, 5, "QA-5 pinned diff call count");
  for (const [, args] of diffs) assert.match(args, /^(?:(?:"--numstat"|"-U0"), )?(?:BASE|FROZEN), TIP, "--"/, "QA-5 floating diff " + args);
  assert.equal(process.listeners("warning").filter(fn => fn === onWarn).length, 1, "QA-5 warning listener");
  const describeAt = self.indexOf('describe("m2s-9-qa isolated adversarial QA"');
  const beforeAt = self.indexOf('before(() => process.on("warning", onWarn));');
  const afterAt = self.indexOf('process.off("warning", onWarn);');
  assert.ok(describeAt > 0 && beforeAt > describeAt && afterAt > beforeAt, "QA-5 describe-scoped warning listener");
}
const warnings = [], onWarn = w => warnings.push(w.message);
describe("m2s-9-qa isolated adversarial QA", () => {
  before(() => process.on("warning", onWarn));
  after(async () => { await new Promise(resolve => setImmediate(resolve)); process.off("warning", onWarn); assert.deepEqual(warnings, []); });
  it("[QA-1] magma-only eat window, spacing, emergency bite and non-magma block", async () => { await q1a(); await q1b(); await q1c(); await q1d(); });
  it("[QA-2] pierce cover retreat, pit/lava hold and block combat invariants", async () => { await q2a(); await q2b(); await q2c(); });
  it("[QA-3] macro stall ping-pong, cavern exposure, escape tunnel and compatibility", async () => { q3a(); q3b(); await q3c(); await q3d(); });
  it("[QA-4] three independent live baseline-pass / in-memory-mutant-fail branches", async () => {
    await q1a(); await q1c();
    const mutShield = await mutant("combat/shield-eat.js",
      [["const magmaSafeEat = !!magmaInfo?.only && food < 20 && magmaInfo.hasFood && magmaNormal && magmaNearOk && !this._incomingProjectile(12);", "const magmaSafeEat = false;"]], "installShieldEat");
    await assert.rejects(q1a(mutShield), err => /QA-1a/.test(err.message), "QA-4a mutant breaks QA-1a");
    await assert.rejects(q1c(mutShield), err => /QA-1c/.test(err.message), "QA-4a mutant breaks QA-1c");
    await q2a();
    const mutRetreat = await mutant("combat/magma-burn.js",
      [["const step = pickSafeCombatStep(bot, target, jump, { pierce, lowHp: Number(bot.health) <= 12 });", "const step = null;"]], "installMagmaBurn");
    await assert.rejects(q2a(mutRetreat), err => /QA-2a/.test(err.message), "QA-4b mutant disables retreat");
    await q2b();
    const mutSafety = await mutant("combat/magma-burn.js",
      [["if (!cells.has(key)) cells.set(key, safeCombatCell(bot, p.offset(x, 0, z)));", "if (!cells.has(key)) cells.set(key, 1);"],
        ["if (!solid) continue;", "if (false) continue;"]], "installMagmaBurn");
    await assert.rejects(q2b(mutSafety), err => /QA-2b/.test(err.message), "QA-4b mutant breaks cliff/void safety");
    q3a();
    const mutRec = await mutant("stages/nether/tunnel-recovery.js",
      [[`export function macroStallFails(course, now = Date.now()) { const m = course?.macroStall; return !m || typeof m !== "object" || now - Number(m.at || 0) > MACRO_WINDOW_MS ? 0 : Number(m.fails || 0); }`, "export function macroStallFails() { return 0; }"]], null);
    assert.throws(() => q3a(mutRec), err => /QA-3a/.test(err.message), "QA-4c mutant disables macroStall escalation");
    await q3c();
    const mutTravel = await mutant("stages/nether/travel.js",
      [["const cavernEscape = macroFails >= 4 || (exposedNow && (goldRoute.isShelfStalled(course, escNow) || macroFails >= 2));", "const cavernEscape = false;"]], null);
    await assert.rejects(q3c(mutTravel.scoutStep), err => /QA-3c/.test(err.message), "QA-4c mutant disables cavern escape");
    q3b();
    const mutExposed = await mutant("stages/nether/tunnel-recovery.js",
      [["return total > 0 && open / total >= 0.6 && walls <= 1;", "return false;"]], null);
    assert.throws(() => q3b(mutExposed), err => /QA-3b/.test(err.message), "QA-4c mutant breaks open-cavern detector");
  });
  it("[QA-5] pinned audit, frozen cores, 165 API, DAG, seeds and hygiene", audit);
});
