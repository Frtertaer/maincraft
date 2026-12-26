// Cycle B. Exercise the live stages with a deterministic block map and real action dispatch.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import { executeAction } from "../src/actions.js";
import * as S from "../src/stages/overworld/shoreline.js";

const eq = assert.deepStrictEqual, ok = assert.ok, warnings = [], ledger = [];
const warn = w => warnings.push(w.message);
if (process.listenerCount("warning") < process.getMaxListeners()) process.on("warning", warn);
after(() => { process.off("warning", warn); eq(warnings, []); });

const base = "13473bc", author = "a1ce464", src = "agent/src/";
const ow = src + "stages/overworld/", nether = src + "stages/nether/";
const shore = ow + "shoreline.js", portal = ow + "portal.js", equipment = nether + "equipment.js";
const root = new URL("../../", import.meta.url);
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const show = (rev, path) => git("show", rev + ":" + path);
const read = path => readFileSync(new URL(path, root), "utf8");
let serial = 0;
async function load(path, source = read(path), expose = "") {
  const url = new URL(path + "?qa72=" + ++serial, root).href;
  const hook = registerHooks({ load(id, context, next) {
    if (id !== url) return next(id, context);
    return { format: "module", source: source + "\n" + expose, shortCircuit: true };
  } });
  try { return await import(url); } finally { hook.deregister(); }
}
const scout = "export { seekLavaStep, footingSafe };", craft = "export { relocateForCraft };";
const P = await load(portal, undefined, scout), E = await load(equipment, undefined, craft);

// A broken case must not hide the rest of the matrix.
async function matrix(cases) {
  const errors = [];
  for (const [label, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errors.push(label + " → " + e.stack); }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

const X = -83, Z = 37, Y = 63;
const pos = (x = 0, z = 0, dy = 0) => new Vec3(X + x, Y + dy, Z + z);
const center = (x = 0, z = 0) => pos(x + 0.5, z + 0.5);
const xyz = p => [p.x, p.y, p.z];
const stone = "stone_pickaxe", sword = "iron_sword", cobble = "cobblestone";
const fluid = n => /^(flowing_)?(water|lava)$/.test(n);
function setup(width = 0, ironDamage = 23) {
  const cells = new Map(), world = new WorldSync(), slots = Array(46).fill(null);
  const key = ({ x, y, z }) => (x * 1024 + y) * 1024 + z;
  const put = (p, name) => cells.set(key(p), name);
  const item = (slot, name, count = 1, durabilityUsed = 0) =>
    slots[slot] = { slot, name, count, used: 0, durabilityUsed, maxDurability: name === stone ? 131 : 250 };
  const iron = item(36, "iron_pickaxe", 1, ironDamage), stack = item(40, cobble, 64);
  item(37, stone, 1, 8); item(38, stone, 1, 107); item(39, sword); item(45, "shield");
  const beacon = { ...center(88), key: "qa-lake", count: 16, fails: 0, lateralStreak: 0 };
  const course = { origin: center() }, state = { _portalLavaBeacon: beacon, _portalLavaCourse: course };
  const water = S.waterState(course, beacon.key), bot = new EventEmitter();
  const f = { bot, course, beacon, state, water, slots, iron, stack, put, item, events: [], logs: [],
    goals: [], digs: [], places: [], wet: [], crafts: [], reads: new Set(), drops: 0 };
  world.getBlock = p => {
    const position = p.floored(), { x, y, z } = position;
    const wet = x > X && x <= X + width && y === Y - 1;
    const name = cells.get(key(position)) ?? (f.tunnel ? "bedrock" : wet ? "water" : y < Y ? "stone" : "air");
    if (f.arrived && y === Y - 1) f.reads.add(z);
    const solid = name !== "air" && !fluid(name);
    return { name, position, boundingBox: solid ? "block" : "empty", waterlogged: name === "stone_brick_stairs",
      shapes: solid ? [[0,0,0,1,1,1]] : [], skyLight: solid ? 0 : 15 };
  };
  function dry(p) {
    for (const dy of [-1, 0, 1]) {
      const b = bot.blockAt(p.offset(0, dy, 0));
      if (fluid(b.name)) f.wet.push([b.name, xyz(b.position)]);
    }
  }
  Object.assign(bot, {
    world, blockAt: world.getBlock, health: 20, food: 20, entities: {}, _toolLock: false, quickBarSlot: 3,
    entity: { position: center(), onGround: true, eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) },
    game: { dimension: "minecraft:overworld" }, time: { timeOfDay: 5000 },
    inventory: { slots, items: () => slots.filter(i => i?.count && i.slot !== 45) },
    findBlocks: () => [], findBlock: () => null, async lookAt() {}, clearControlStates() {}, setControlState() {},
    deactivateItem() { f.drops++; bot.usingHeldItem = false; },
    async equip(i) {
      f.events.push([i.name, bot._toolLock]);
      if (i.slot - 36 !== bot.quickBarSlot && (bot.usingHeldItem || bot._combatReflex?._blocking)) f.drops++;
      bot.quickBarSlot = i.slot - 36;
    },
    async placeBlock(ref, face) {
      const p = ref.position.plus(face);
      f.places.push([xyz(p), bot.heldItem?.name]);
      if (f.placeError) { f.onError?.(); throw Error(f.placeError); }
      if (bot.heldItem !== stack || stack.count <= 0 || bot.blockAt(p).name !== "water") throw Error("invalid placement");
      stack.count--; put(p, cobble); f.afterPlace?.();
    },
    async dig({ position }) {
      const hand = bot.heldItem;
      f.digs.push([xyz(position), hand.slot, bot._toolLock]);
      if (f.throwDig) throw Error("dig interrupted");
      hand.used++; hand.durabilityUsed++; put(position, "air");
    },
    pathfinder: { movements: { canDig: true }, setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      const to = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
      f.goals.push({ to, canDig: this.movements.canDig, slot: bot.quickBarSlot, best: water.bestBeaconDist });
      if (f.throwAt === f.goals.length) throw Error("route interrupted");
      queueMicrotask(() => {
        if (f.noPath >= f.goals.length) return bot.emit("path_update", { status: "noPath", path: [] });
        const from = bot.entity.position, steps = Math.max(1, Math.ceil(from.distanceTo(to) * 2));
        for (let j = 1; j <= steps; j++) dry(from.plus(to.minus(from).scaled(j / steps)));
        bot.entity.position = to; f.arrived = true; bot.emit("goal_reached", goal);
      });
    } },
  });
  Object.defineProperty(bot, "heldItem", { get: () => slots[36 + bot.quickBarSlot] });
  f.ctx = { state, log: line => f.logs.push(line), async executeAction(b, action) {
    if (action.type !== "craft") return executeAction(b, action);
    f.crafts.push([action.item, action.count]);
    if (action.item !== stone || action.count !== 1 || stack.count < 3 || !(slots[10]?.count >= 2)) return { ok: false };
    stack.count -= 3; slots[10].count -= 2; item(41, stone);
    f.afterCraft?.();
    return { ok: true };
  } };
  f.shield = mode => {
    bot._combatReflex = { _blocking: mode === "blocking" };
    bot.usingHeldItem = mode === "using";
  };
  f.beat = async (run, spent = 0) => {
    const budget = f.ctx.gotoBudget = { count: spent, used: spent, max: 2 };
    const before = f.goals.length, lock = bot._toolLock;
    f.arrived = false; f.reads.clear(); dry(bot.entity.position);
    try { return await run(budget); } finally {
      dry(bot.entity.position);
      const actual = f.goals.length - before;
      ledger.push({ spent, actual, count: budget.count, used: budget.used, wet: f.wet.length, iron: [iron.used, iron.durabilityUsed - ironDamage] });
      eq([bot._toolLock, bot.pathfinder.movements.canDig], [lock, true], "restore lock and movements");
      eq([f.wet, iron.used, iron.durabilityUsed], [[], 0, ironDamage], "dry and zero iron wear");
      eq(f.goals.slice(before).map(g => g.canDig), Array(actual).fill(false), "scout or craft goto canDig");
      ok(Math.max(spent + actual, budget.count, budget.used) <= 2, "goto budget: " + spent + " spent + " + actual + " real goals");
    }
  };
  f.seek = (spent = 0, api = P) => f.beat(gotoBudget => {
    state._portalLavaScan ??= { pos: bot.entity.position.clone(), at: Date.now() };
    return api.seekLavaStep(bot, f.ctx, { gotoBudget });
  }, spent);
  f.cross = (api = S) => f.beat(() => api.bridgeStep(bot, f.ctx, course, bot.entity.position, beacon));
  return f;
}

async function startBridge(width = 25) {
  const f = setup(width), r = await f.cross(), b = f.water.bridge;
  eq([r.placed, f.stack.count, b.waterWidth, b.placedCount, b.placed], [true, 63, width, 1, 1]);
  eq([xyz(b.start), xyz(b.lastConfirmedBlock), xyz(b.farBank)], [xyz(pos()), xyz(pos(1)), xyz(pos(width + 1))]);
  return f;
}
async function notAcross(api, x, z, width = 25) {
  const f = await startBridge(width);
  if (z) for (let i = 0; i <= x + 1; i++) f.put(pos(i, z, -1), "stone");
  f.bot.entity.position = z ? pos(x, z + 0.5) : center(x, z);
  const r = await f.cross(api);
  assert.notEqual(r.reason, "far-bank", "false far-bank at " + [x, z] + " width=" + width);
  eq([!!r.done, f.water.bridge?.placedCount, f.stack.count], [false, 1, 63]);
}
async function crossing(width) {
  const f = await startBridge(width);
  for (let i = 1; i <= width; i++) {
    f.bot.entity.position = center(i);
    const r = await f.cross();
    if (i < width) eq([!!r.done, r.placed, f.water.bridge?.placedCount], [false, true, i + 1]);
    else eq([r.ok, r.done, r.reason, f.water.bridge, f.stack.count], [true, true, "far-bank", null, 64 - width]);
  }
  const bank = await startBridge(width);
  bank.bot.entity.position = center(width + 1);
  eq((await bank.cross()).reason, "far-bank");
  eq(bank.water.bridge, null);
}
test("[QA-1] flank distance, launch bank, side spur, narrow stream and sector exhaustion", () => matrix({
  distance() {
    for (const bestDist of [null, undefined]) {
      const { bot, course, beacon, water } = setup();
      Object.assign(water, { bestDist, flankMeters: 29 });
      const hop = () => S.flankHop(bot, course, center(), beacon, { dryCell: (x, z) => new Vec3(x, Y, z) });
      const first = hop();
      ok(Number.isFinite(first.d) && first.d > 0);
      eq([water.bestDist, water.flankMeters], [first.d, first.step]);
      for (let n = 2; n <= 4; n++) eq([hop().d, water.flankMeters], [first.d, first.step * n]);
      eq(water.stalled, true);
    }
  },
  launch: () => notAcross(S, 0, 0), behind: () => notAcross(S, -1, 0),
  spur: () => notAcross(S, 1, 2), early: () => notAcross(S, 23, 3),
  streamLaunch: () => notAcross(S, 0, 0, 1),
  wide: () => crossing(25), stream: () => crossing(1),
  async lostBank() {
    const f = await startBridge(1);
    f.bot.entity.position = center(1);
    f.put(pos(2, 0, -1), "lava");
    assert.notEqual((await f.cross()).reason, "far-bank");
    eq(f.water.bridge?.placedCount, 1);
  },
  async sectors() {
    const f = setup(25), { bot, course, beacon, water } = f;
    Object.assign(water, { side: -1, locked: true, visitedSide: 1, sideSwitched: true });
    const flank = allow => S.flankHop(bot, course, center(), beacon, {
      dryCell: (x, z) => x <= X + 1 && allow(z - Z) ? new Vec3(X, Y, z) : null,
    });
    eq(flank(() => true).side, -1);
    for (let n = 0; n < 4; n++) eq(flank(dz => dz > 0), null, "skip visited side even after retries");
    eq(flank(() => false), null);
    eq((await f.cross()).placed, true, "exhausted banks allow crossing");
    eq(flank(dz => dz < 0).side, -1, "new viable shore remains accessible");
  },
}));

function kept(f) {
  eq(f.state._portalLavaBeacon?.key, f.beacon.key);
  eq(Object.keys(f.state._portalLavaBeaconBans || {}), []);
}
async function lateral(firstDescent = false) {
  const f = setup(40);
  if (firstDescent) {
    f.course.shoreHandoff = f.beacon.key;
    f.bot.entity.position = center(0, -9);
  }
  const start = f.bot.entity.position;
  Object.assign(f.beacon, { fails: 2, lateralStreak: 3 });
  Object.assign(f.water, { bestBeaconDist: null, stagnantMeters: 11 });
  await f.seek();
  const moved = start.distanceTo(f.bot.entity.position);
  eq(f.goals.length, 1);
  eq(f.goals[0].best, Infinity);
  ok(moved >= 3 && start.distanceTo(f.beacon) - f.bot.entity.position.distanceTo(f.beacon) < 2);
  eq(f.logs.some(l => l.includes("shoreline descent")), firstDescent);
  eq(f.water.stagnantMeters, 11 + moved);
  eq(f.water.bestBeaconDist, f.bot.entity.position.distanceTo(f.beacon));
  eq([f.beacon.fails, f.beacon.lateralStreak], [2, 3], "first lateral hop is not a 2m approach");
}
async function longShore() {
  const f = setup(40), { water, beacon, course } = f;
  Object.assign(beacon, { fails: 2, lateralStreak: 3 });
  water.bestBeaconDist = 88;
  // A viable crossing farther along this bank is outside the initial launch search.
  for (let x = 24; x <= 40; x++) f.put(pos(x, 32, -1), "stone");
  let thresholds = 0, flips = 0;
  const trail = [];
  for (let i = 0; i < 32; i++) {
    if (i === 1) course.shoreHandoff = beacon.key;
    const before = f.bot.entity.position, side = water.side, m = water.stagnantMeters || 0;
    const logs = f.logs.length;
    await f.seek();
    const after = f.bot.entity.position, step = before.distanceTo(after);
    kept(f);
    if (thresholds >= 2 && (after.distanceTo(beacon) <= 86 || after.z - Z > 18 || water.bridge)) return;
    if (thresholds < 2) {
      ok(step >= 3 && before.distanceTo(beacon) - after.distanceTo(beacon) < 2);
      eq(f.logs.slice(logs).some(l => l.includes("shoreline descent")), i > 0);
      eq([beacon.fails, beacon.lateralStreak, water.bestBeaconDist], [2, 3, 88]);
      if (m + step < 48) eq(water.stagnantMeters, m + step);
      else {
        thresholds++;
        ok(f.reads.size > 5, "must search surrounding waterline after the hop");
        eq(water.stagnantMeters, 0);
        if (thresholds === 1) eq([water.side, water.visitedSide], [-side, side]);
      }
    } else trail.push(String(after));
    if (side && side !== water.side) flips++;
    ok(flips <= 1, "only one side switch");
  }
  eq([thresholds, flips], [2, 1]);
  for (let period = 1; period * 3 <= trail.length; period++) {
    const last = trail.slice(-period);
    assert.notDeepEqual(trail.slice(-3 * period), [...last, ...last, ...last], "shore loop after both banks: " + last);
  }
}
async function active() {
  const f = await startBridge();
  f.bot.entity.position = center(1); f.bot.quickBarSlot = 3;
  f.events.length = f.places.length = 0;
  return f;
}
function noSwap(f) {
  eq([f.bot.quickBarSlot, f.bot.heldItem?.name, f.drops, f.events], [3, sword, 0, []], "shielded slot change");
}
async function deferred(mode, api = P) {
  const f = await active();
  if (mode === "unsafe") f.put(pos(1, 0, -1), "stone_brick_stairs");
  eq(P.footingSafe(f.bot), mode !== "unsafe");
  f.shield(mode);
  const r = await f.seek(mode === "spent" ? 2 : 0, api);
  eq([f.places.length, f.stack.count], [0, 63], "unauthorized placement");
  eq([f.goals.length, f.course.beaconWater?.bridge?.placedCount, r.status], [0, 1, "waiting"]);
  if (["blocking", "using"].includes(mode)) noSwap(f);
  kept(f);
}
async function guardedWalk(bridge, mode, api = P) {
  const f = bridge ? await active() : setup();
  const raise = () => { f.bot.quickBarSlot = 3; f.shield(mode); f.events.length = 0; };
  // The reflex can reclaim the hand after the awaited placement and before the walk.
  if (bridge) f.afterPlace = raise;
  else raise();
  await f.seek(1, api);
  eq(f.places.length, Number(bridge));
  eq(f.goals.length, 1);
  noSwap(f);
  eq([f.goals[0].canDig, f.goals[0].slot], [false, 3]);
}
async function failures(z, spent, concurrent = false) {
  const f = await active();
  f.put(pos(1, z, -1), "stone");
  if (concurrent) f.onError = () => { f.ctx.gotoBudget.used = f.ctx.gotoBudget.count = 2; };
  for (let i = 1; i <= 3; i++) {
    f.bot.entity.position = center(1, z); // pushed onto dry lip next to the last block
    f.placeError = "rejected horizontal face #" + i;
    const prior = f.goals.length;
    await f.seek(spent);
    eq([f.places.length, f.stack.count], [i, 63]);
    ok(f.logs.some(l => l.includes("[bridge] place-failed") && l.includes(f.placeError)), "preserve err.message");
    kept(f);
    const bridge = f.course.beaconWater?.bridge;
    if (i === 3) { eq(bridge ?? null, null, "must close bridge by third failure"); break; }
    eq([bridge?.placed, bridge?.consecutiveFails], [1, i]);
    if (concurrent) { eq(f.goals.length, prior); return; }
    eq(f.goals.slice(prior).map(g => [g.to, g.canDig]), [[center(1), false]], "return to lastConfirmedBlock");
    eq(f.bot.entity.position, center(1));
  }
}
test("[QA-2] flank and descent, launch search, bridge guards, recovery and shielded walks", () => matrix({
  flank: () => lateral(), descent: () => lateral(true), bothBanks: longShore,
  async launch() {
    const f = setup(40);
    Object.assign(f.water, { bestBeaconDist: 88, stagnantMeters: 44 });
    for (let x = 23; x <= 40; x++) f.put(pos(x, -12, -1), "stone");
    await f.seek();
    eq(f.goals.length, 2);
    eq(f.goals[1].to, center(0, -12));
    ok(!f.water.sideSwitched); kept(f);
  },
  spent: () => deferred("spent"), unsafe: () => deferred("unsafe"),
  blocking: () => deferred("blocking"), using: () => deferred("using"),
  async shieldDuringAim() {
    const f = await active();
    f.bot.lookAt = async () => f.shield("using");
    await f.seek(1);
    eq(f.bot.usingHeldItem, true);
    eq([f.places.length, f.stack.count, f.course.beaconWater?.bridge?.placedCount], [0, 63, 1], "shield raised before click");
  },
  dryWalk: () => guardedWalk(false, "blocking"), bridgeWalk: () => guardedWalk(true, "using"),
  recovery: () => failures(1, 0), lastGoto: () => failures(1, 1), noGotoLeft: () => failures(1, 1, true),
  oppositeLip: () => failures(-1, 1),
}));

function tunnel(neighbors = false) {
  const f = setup();
  f.tunnel = true; f.noPath = Infinity; f.bot.quickBarSlot = 0;
  for (const x of neighbors ? [0, 1, -1, 4] : [0]) {
    for (const y of [0, 1]) f.put(pos(x, 0, y), "air");
  }
  if (!neighbors) for (const y of [0, 1]) f.put(pos(1, 0, y), "stone");
  return f;
}
async function relocate(f, api = E, spent = 0) {
  return f.beat(() => api.relocateForCraft(f.bot, f.ctx, { dirIndex: 0 }), spent);
}
async function neighbor(api, throwAt = 0) {
  const f = tunnel(true);
  f.noPath = 1; f.throwAt = throwAt;
  const r = await relocate(f, api);
  eq([r.ok, f.goals.length, f.bot.entity.position], [true, 2, center(1)]);
}
async function trap(spent) {
  const f = tunnel(true);
  const r = await relocate(f, E, spent);
  eq([r.ok, f.goals.map(g => g.to)], [false, [center(4), center(1)].slice(0, 2 - spent)]);
  eq(f.ctx.gotoBudget.count, spent + f.goals.length, "shared budget records real attempts");
}
async function abort(which) {
  const f = tunnel(true);
  f.ctx.token = {};
  let calls = 0;
  f.ctx.control = { async exec(token, run) {
    if (++calls === which) throw Error("cancelled route");
    return run();
  } };
  await assert.rejects(relocate(f), /cancelled route/);
  eq([calls, f.bot.pathfinder.movements.canDig, f.bot._toolLock], [which, true, false]);
}
async function niche(mode = "dry") {
  const f = tunnel();
  if (mode === "iron") f.slots[37] = f.slots[38] = null;
  if (mode === "throw") f.throwDig = true;
  if (mode === "ceiling") f.put(pos(1, 0, 2), "gravel");
  if (fluid(mode) || mode === "gravel") f.put(pos(2, 0, 1), mode);
  if (mode.endsWith("-foot")) f.put(pos(2), mode.split("-")[0]);
  const r = await relocate(f);
  eq(f.goals.length, 1);
  const cuts = [1, 0].map(y => [xyz(pos(1, 0, y)), 38, true]);
  eq(f.digs, mode === "dry" ? cuts : mode === "throw" ? cuts.slice(0, 1) : [], "niche strikes with " + mode);
  eq(r.ok, mode === "dry");
  if (r.ok) {
    eq([f.slots[37].used, f.slots[38].used], [0, 2]);
    ok(f.events.length && f.events.every(([name, lock]) => name === stone && lock));
  }
}
async function nicheAbort() {
  const f = tunnel();
  let locked;
  f.ctx.log = () => { locked = f.bot._toolLock; throw Error("niche interrupted"); };
  await assert.rejects(relocate(f), /niche interrupted/);
  eq([locked, f.bot._toolLock, f.bot.pathfinder.movements.canDig], [true, false, true]);
}
async function pick(mode, kind) {
  const f = setup(0, ["craft", "reserve"].includes(kind) ? 242 : 23);
  f.shield(mode);
  if (mode === "midCraft") f.afterCraft = () => f.shield("using");
  if (kind === "reserve") {
    f.item(37, stone, 1, 50); f.item(38, stone, 1, 52); // 81 + 79 uses
    f.item(10, "stick", 2);
  }
  if (kind === "craft") {
    f.slots[37] = f.slots[38] = null;
    f.item(10, "stick", 2);
    f.put(pos(-1), "crafting_table");
    f.bot.findBlock = ({ matching }) => matching(f.bot.blockAt(pos(-1))) ? f.bot.blockAt(pos(-1)) : null;
  }
  const minUses = kind === "short" ? 300 : kind === "reserve" ? 160 : 96;
  const r = await f.beat(() => E.ensurePortalPickaxe(f.bot, f.ctx, { minUses, require: true }));
  if (kind === "craft") {
    eq([r?.reason, f.crafts, f.slots[41]?.name, f.stack.count], ["craft-pickaxe", [[stone, 1]], stone, 61]);
  } else eq([r, f.crafts], [null, []]);
  if (mode) noSwap(f);
  else eq(f.bot.heldItem.name, stone);
}
test("[QA-3] dry relocation budget, cancellation, stone-only niche and pick supply under shield", () => matrix({
  neighbor: () => neighbor(E), throwPrimary: () => neighbor(E, 1),
  noPath: () => trap(0), last: () => trap(1), exhausted: () => trap(2),
  cancelPrimary: () => abort(1), cancelNeighbor: () => abort(2), nicheAbort,
  ...Object.fromEntries(["dry", "throw", "water", "lava", "water-foot", "lava-foot", "gravel", "ceiling", "iron"].map(m => [m, () => niche(m)])),
  raisedDuringCraft: () => pick("midCraft", "craft"),
  ...Object.fromEntries(["", "blocking", "using"].flatMap(m =>
    ["enough", "short", "reserve", "craft"].map(k => [k + "/" + m, () => pick(m, k)]))),
}));

test("[QA-4] in-memory regressions must break the same passing behavioral assertions", () => matrix({
  async farBank() {
    await notAcross(S, 0, 0);
    const refusal = /if \(!plan\) \{[\s\S]*?return \{ ok: false, reason: "no-narrow-strip" \};\s*\}/;
    const old = show(base, shore).match(refusal)[0];
    const mutant = await load(shore, read(shore).replace(refusal, () => old));
    await assert.rejects(notAcross(mutant, 0, 0), /false far-bank/);
  },
  async portalGuard() {
    await deferred("spent");
    await deferred("using");
    const mutant = await load(portal, read(portal).replace("budgetLeft() < 1 || shieldUp || !footingSafe(bot)", "!footingSafe(bot)"), scout);
    for (const mode of ["spent", "using"]) await assert.rejects(deferred(mode, mutant), /unauthorized placement/);
  },
  async relocation() {
    await neighbor(E);
    const text = read(equipment).replace(/async function relocateForCraft\b[\s\S]*?\n\}/,
      fn => fn.replace("withoutPathDigging(", "((bot, move) => move())("));
    await assert.rejects(neighbor(await load(equipment, text, craft)), /craft goto canDig/);
  },
}));

test("[QA-5] pinned author diff, protected functions, navigation, wear and hygiene", async () => {
  const stat = git("diff", "--numstat", base, author, "--", src).trim().split("\n").map(l => l.split("\t"));
  eq(stat, [["18","7",equipment], ["48","12",portal], ["47","14",shore]]);
  eq(stat.map(([a, d]) => a - d), [11, 36, 33]);
  ok(stat.every(([a, d, path]) => a - d <= (path === equipment ? 20 : 45)));
  eq(git("diff", "--name-only", base, author).trim().split("\n"), [equipment, portal, shore]);
  const cast = ow + "speedrun-cast.js", econ = nether + "economy-turbo.js";
  eq(git("diff", base, author, "--", cast, econ, nether + "expedition.js", ow + "lava-mold.js",
    ...["combat-reflex", "clear-run", "planner/goal-planner", "stepctl", "fire-utils"].map(n => src + n + ".js"), "agent/test/"), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "");
  const names = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe",
    "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
  const functions = async rev => (await load(portal, show(rev, portal), "export const audited = {" + names.join() + "};")).audited;
  const before = await functions(base), after = await functions(author);
  for (const name of names) {
    eq(typeof before[name], "function");
    eq(Function.prototype.toString.call(before[name]), Function.prototype.toString.call(after[name]), name);
  }
  const lines = s => s.split("\n").length - 1;
  eq([lines(show(base, econ)), lines(show(author, econ))], [350, 350]);
  const source = show(author, cast), api = await load(cast, source);
  eq(source, show(base, cast));
  eq([lines(source), Object.keys(api).length], [823, 18]);
  eq(source.match(/^import .*$/gm), ['import { Vec3 } from "vec3";']);
  assert.match(source.split("\n")[699], /^export async function coolStarterPadStep\(/);
  const plan = api.SPEEDRUN_MOLD_PLAN;
  ok([plan, plan.frame, ...plan.frame, plan.phases, ...plan.phases].every(Object.isFrozen));
  const added = git("diff", "-U0", base, author, "--", src).split("\n").filter(l => /^\+(?!\+)/.test(l));
  eq(added.length, 113);
  const delta = added.join("\n");
  assert.doesNotMatch(delta, /\b[xyz]\s*[:=]\s*-?\d/i);
  const triples = [...delta.matchAll(/(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d+(?:\.\d+)?/g)];
  // Relative unit steps are legal. Detect absolute coordinates even outside the known seed list.
  eq(triples.map(m => m[0]).filter(t => t.split(",").some(n => Math.abs(Number(n)) > 1)), []);
  const self = readFileSync(new URL(import.meta.url), "utf8");
  ok(lines(self) <= 550);
  assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
  eq(warnings, []);
  ok(ledger.length > 0);
  for (const b of ledger) eq([b.wet, ...b.iron], [0, 0, 0]);
  eq(ledger.filter(b => Math.max(b.spent + b.actual, b.count, b.used) > 2), [], "over-budget beats");
});
