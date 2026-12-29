import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Vec3 } from "vec3";
import { UtilityGoalPlanner } from "../src/planner/goal-planner.js";
import { CombatReflex } from "../src/combat-reflex.js";

const src = file => new URL("../src/" + file, import.meta.url);
const planner = "planner/goal-planner.js", magma = "combat/magma-burn.js";
const facade = "combat-reflex.js", shield = "combat/shield-eat.js";
const nether = "the_nether", home = new Vec3(-63.5, 46, 97.5);
const flat = () => "solid";
const sideShelf = (x, z) => x >= 0 && z >= 0 ? "solid" : "shaft";
const spur = (x, z) => !z && (x === 0 || x === -1) ? "solid" : "shaft";
const sword = "iron_sword", food = "cooked_beef";
const horizontal = (d, dy) => Math.sqrt(d * d - dy * dy);

function arena({ x, dy = 0, vy = 0, hp = 20, floor = flat, blocking = false,
  hand = "basalt", shielded = true, eating = false, Fight = CombatReflex }) {
  const events = [], goals = [], controls = {};
  const cube = { id: 7, name: "magma_cube", type: "mob", kind: "Hostile mobs", isValid: true,
    health: 16, position: home.offset(x, dy, 0), velocity: new Vec3(0, vy, 0) };
  const items = ["basalt", sword, food].map((name, i) => ({ name, count: 1, slot: [36, 41, 44][i] }));
  const slots = [];
  for (const item of items) slots[item.slot] = item;
  if (shielded) slots[45] = { name: "shield", count: 1, slot: 45 };
  const bot = {
    game: { dimension: nether }, health: hp, food: 13, entities: { 7: cube },
    entity: { id: 1, position: home.clone(), onGround: true, height: 1.8, metadata: [0] },
    inventory: { items: () => items, slots }, heldItem: items.find(i => i.name === hand),
    _shieldUseActive: blocking, usingHeldItem: blocking || eating, _eating: eating,
    blockAt(p) {
      const pos = p.floored(), delta = pos.minus(home.floored());
      const kind = floor(delta.x, delta.z);
      const full = delta.y <= -16 || (delta.y < 0 && kind === "solid");
      const lava = !full && delta.y < 0 && kind === "lava";
      return { position: pos, name: full ? "netherrack" : lava ? "lava" : "air",
        boundingBox: full ? "block" : "empty", type: full ? 1 : lava ? 2 : 0 };
    },
    pathfinder: { setGoal(g) { if (g) goals.push(new Vec3(g.x, g.y, g.z)); } },
    clearControlStates() { for (const key in controls) controls[key] = false; },
    setControlState(k, v) { controls[k] = v; if (v && /^(forward|back|left|right|jump)$/.test(k)) events.push(k); },
    async lookAt() {}, async look() {},
    async equip(item, where) {
      events.push(`equip ${item.name} ${where}`);
      if (where === "hand") { this.quickBarSlot = item.slot - 36; this.heldItem = item; }
    },
    activateItem(off) { events.push(off ? "raise" : "use"); this.usingHeldItem = true; },
    deactivateItem() { events.push("release"); this.usingHeldItem = false; },
    async attack(e) { events.push(`hit ${e.id} ${this.heldItem.name}`); },
    async consume() { events.push("consume"); this.food = 20; }
  };
  let slot = bot.heldItem.slot - 36;
  Object.defineProperty(bot, "quickBarSlot", {
    get: () => slot,
    set(next) { if (slot !== next) events.push("slotChange"); slot = next; }
  });
  const fight = new Fight({ bot, cfg: { combat: { enabled: true } }, log() {} });
  fight.setMode("auto");
  fight._blocking = blocking;
  if (blocking) fight._shieldUpAt = fight._blockSince = Date.now() - 1500;
  const distance = () => bot.entity.position.distanceTo(cube.position);
  const tactic = async () => {
    try { await fight._magmaCubeTactic(cube, distance(), bot.health, Date.now()); }
    finally { clearTimeout(fight._magmaSneakOff); }
  };
  return { bot, cube, fight, events, goals, controls, tactic, distance };
}

function reason(Planner, hp, d, dy = 0, dim = nether, state = {}) {
  const { bot, cube } = arena({ hp, x: horizontal(d, dy), dy });
  bot.game.dimension = dim;
  Object.assign(cube, state);
  return new Planner()._emergencyReason({ hp, dim }, bot);
}

function defense(Planner) {
  for (const [hp, d, dy] of [[10.8, 2.2, 0], [20, 5.2, 0], [14.5, 7.5, 0], [20, 5, -3.5], [15, 7, 4.5]]) {
    assert.equal(reason(Planner, hp, d, dy), "combat-defense", `QA-1a hp=${hp} d=${d} dy=${dy}`);
  }
}

async function continuous(Fight) {
  for (const [d, dy, vy] of [[1.7, 0, 0], [2.8, 0.9, 0], [2.8, 0, 0.25]]) {
    const a = arena({ x: horizontal(d, dy), dy, vy, blocking: true, Fight });
    await a.tactic();
    assert.deepEqual(a.events, [], `QA-2b d=${d} dy=${dy} vy=${vy}`);
    assert.ok(a.fight._blocking && a.bot._shieldUseActive && a.bot.heldItem.name === "basalt");
    assert.equal(a.goals.length, 1);
    await a.fight._tick();
    assert.deepEqual(a.events.filter(e => /^(equip|slotChange)/.test(e)), [], "QA-2b tick");
  }
}

async function holdRim(Fight) {
  for (const floor of [spur, () => "shaft", () => "lava"]) {
    const terrain = (x, z) => !x && !z ? "solid" : floor(x, z);
    const a = arena({ x: 1.2, dy: 0.9, floor: terrain, blocking: true, Fight });
    await a.tactic();
    assert.equal(a.goals.length, 0, "QA-3b unsafe step");
    assert.deepEqual(a.events, []);
    assert.equal(a.controls.sneak, true);
  }
}

async function foodSpacing(hp) {
  const a = arena({ x: 2, hp, shielded: false });
  a.fight._lastHitAt = Date.now();
  await a.tactic();
  if (hp === 10) {
    assert.ok(!a.events.includes("consume") && !a.events.includes(`equip ${food} hand`));
    assert.equal(a.goals.length, 1);
    const cell = a.goals[0];
    assert.equal(a.bot.blockAt(cell.offset(0, -1, 0)).boundingBox, "block");
    a.bot.entity.position = cell.offset(0.5, 0, 0.5);
    assert.ok(a.distance() >= 2.6);
    await a.tactic();
  }
  assert.equal(a.events.filter(e => e === "consume").length, 1, `hp=${hp} ${a.events}`);
}

async function lockedMeals() {
  const errors = [];
  for (const [hp, hurt, shielded] of [[10, false, true], [10, false, false], [6, false, false], [10, true, false]]) {
    const a = arena({ x: 1.8, hp, eating: true, hand: food, shielded });
    if (hurt) a.bot._lastHurtAt = Date.now() - 100;
    assert.ok(a.fight._eatLockActive());
    assert.equal(a.fight._shieldThreat()?.e, a.cube);
    assert.equal(a.fight._groundMeleeContact(), null);
    await a.fight._tick();
    const lock = a.fight._eatLockActive(), failure = a.bot._lastEatFailureReason?.reason;
    if (a.events.length || !lock || failure || !a.bot.usingHeldItem || a.bot.quickBarSlot !== 8)
      errors.push(`hp=${hp} hurt=${hurt} shield=${shielded} lock=${lock} ${failure ?? ""} [${a.events}]`);
  }
  assert.deepEqual(errors, [], "QA-3c interrupted meal at 1.8m");
}

// Resolve local imports relative to the original module even inside a data URL.
function moduleUrl(file, source, imports = {}) {
  const code = source.replace(/(\bfrom\s+["'])([^"']+)/g, (_, prefix, spec) =>
    prefix + (imports[spec] ?? (spec.startsWith(".") ? new URL(spec, src(file)).href : import.meta.resolve(spec))));
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
}

async function negative(file, original, replacement, probe, expected) {
  const live = readFileSync(src(file), "utf8");
  assert.equal(live.split(original).length, 2);
  await probe(file === planner ? UtilityGoalPlanner : CombatReflex);
  const mod = await import(moduleUrl(file, live.replace(original, replacement)));
  class Mutant extends CombatReflex {}
  if (file === magma) mod.installMagmaBurn(Mutant.prototype);
  await assert.rejects(async () => probe(file === planner ? mod.UtilityGoalPlanner : Mutant),
    err => err instanceof assert.AssertionError && err.message.startsWith(expected));
}

describe("m2s-7 isolated magma defense", () => {
  const warnings = [], record = w => warnings.push(w.message);
  before(() => process.on("warning", record));
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.off("warning", record);
    assert.deepEqual(warnings, []);
  });

  test("[QA-1] planner holds the expedition only inside the live Nether envelope", () => {
    defense(UtilityGoalPlanner);
    for (const args of [[20, 6.2], [20, 5, 4.2], [14.5, 9], [14.5, 7, -5.2], [10.8, 2.2, 0, "overworld"]])
      assert.equal(reason(UtilityGoalPlanner, ...args), null, String(args));
    for (const state of [{ dead: true }, { isValid: false }, { health: 0 }, { name: "slime" }])
      assert.equal(reason(UtilityGoalPlanner, 10.8, 2.2, 0, nether, state), null);
  });

  test("[QA-2] sword before block, uninterrupted contact, charged counter and immediate reblock", async () => {
    for (const x of [6, 6.5]) {
      const a = arena({ x });
      const start = a.fight._startBlock.bind(a.fight);
      a.fight._startBlock = () => { a.events.push("block " + a.bot.heldItem.name); return start(); };
      await a.fight._tick();
      assert.deepEqual(a.events.slice(0, 4), ["equip iron_sword hand", "slotChange", "block iron_sword", "raise"]);
      assert.ok(a.fight._blocking && a.bot._shieldUseActive);
      assert.ok(a.events.slice(4).every(e => e === "block iron_sword"));
    }
    await continuous(CombatReflex);
    const a = arena({ x: 1.7, hp: 9, blocking: true, hand: sword });
    await a.tactic();
    assert.deepEqual(a.events, ["release", "hit 7 iron_sword", "raise"]);
    assert.ok(a.fight._blocking && a.bot._shieldUseActive);
    await a.tactic();
    assert.equal(a.events.length, 3);
  });

  test("[QA-3] evade over a shelf, reject spurs, protect ordinary and emergency meals", async () => {
    for (const [x, dy, vy] of [[1.2, 0.9, 0], [2.4, 0, 0.25]]) {
      for (const floor of [sideShelf, flat]) {
        const a = arena({ x, dy, vy, floor, blocking: true });
        await a.tactic();
        assert.equal(a.goals.length, 1);
        const delta = a.goals[0].minus(home.floored());
        assert.ok(!delta.x && !delta.y && [1, 2].includes(Math.abs(delta.z)), String(delta));
        if (floor === sideShelf) assert.ok(delta.z > 0);
        assert.deepEqual(a.events, []);
      }
    }
    await holdRim(CombatReflex);
    await foodSpacing(10);
    await foodSpacing(6);
    await lockedMeals();
  });

  test("[QA-4] three live baselines pass and only the intended assertions kill their mutants", async () => {
    await negative(planner, "if (me && (snapshot.dim ?? bot.game?.dimension)", "if (false && (snapshot.dim ?? bot.game?.dimension)", defense, "QA-1a");
    await negative(magma, "if (self._blocking && (isSword", "if (false && (isSword", continuous, "QA-2b");
    await negative(magma, "return solid > 1 ?", "return solid > 0 ?", holdRim, "QA-3b");
  });

  test("[QA-5] pinned scope, combat API, dependency graph and suite hygiene", audit);
});

const base = "e61ed61", end = "c114745", frozen = "875ed33";
function git(...args) {
  if (args[0] === "diff") {
    const pair = args.slice(1, args.indexOf("--")).filter(s => !s.startsWith("-"));
    assert.ok([[base, end], [frozen, end]].some(p => JSON.stringify(p) === JSON.stringify(pair)));
  }
  return execFileSync("git", args, {
    cwd: new URL("../../", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  });
}
const pinned = (ref, file) => git("show", ref + ":agent/src/" + file);
const lines = s => s.split("\n").length - Number(s.endsWith("\n"));
const anchors = ["ShieldEat", "Threats", "Movement", "MagmaBurn", "Melee"];
const names = Object.getOwnPropertyNames;

async function contract(ref) {
  const files = git("ls-tree", "-r", "--name-only", ref, "--", "agent/src/combat/")
    .trim().split("\n").filter(f => f.endsWith(".js")).map(f => f.slice("agent/src/".length));
  const graph = new Map(), sources = new Map();
  for (const file of [facade, ...files]) {
    const code = pinned(ref, file);
    sources.set(file, code);
    if (ref === end) assert.ok(lines(code) <= 1500, file);
    if (file !== facade) assert.doesNotMatch(code, /^(?:export\s+)?(?:let|var)\s/m, file);
    const dependencies = [];
    for (const [, spec] of code.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)["'](\.[^"']+)["']/g)) {
      const path = new URL(spec, src(file)).pathname.slice(src("").pathname.length);
      assert.notEqual(path, facade, file);
      if (files.includes(path)) dependencies.push([spec, path]);
    }
    graph.set(file, dependencies);
  }
  const urls = new Map();
  function visit(file, stack = []) {
    assert.ok(!stack.includes(file), [...stack, file].join(" -> "));
    if (urls.has(file)) return urls.get(file);
    const imports = Object.fromEntries(graph.get(file).map(([spec, dep]) => [spec, visit(dep, [...stack, file])]));
    const url = moduleUrl(file, sources.get(file), imports);
    urls.set(file, url);
    return url;
  }
  const code = sources.get(facade);
  const installs = /^install(\w+)\(CombatReflex\.prototype\);$/gm;
  assert.deepEqual([...code.matchAll(installs)].map(m => m[1]), anchors);
  for (const file of files) visit(file);
  const { CombatReflex: Pinned } = await import(visit(facade));
  const api = names(Pinned.prototype);
  assert.equal(api.length, 165);
  for (const name of ["start", "stop", "_tick", "_tickImpl", "_pickBestThreat"])
    assert.equal(typeof Pinned.prototype[name], "function");
  // Replay installers on the bare class, rejecting even identical overwrites.
  const plain = code.replace(installs, "");
  const imports = Object.fromEntries(graph.get(facade).map(([spec, dep]) => [spec, urls.get(dep)]));
  const { CombatReflex: Bare } = await import(moduleUrl(facade, plain, imports));
  const checked = new Proxy(Bare.prototype, {
    defineProperty(obj, key, desc) {
      assert.ok(!Object.hasOwn(obj, key), "collision " + String(key));
      return Reflect.defineProperty(obj, key, desc);
    }
  });
  for (const anchor of anchors) {
    const spec = code.match(new RegExp('import \\{ install' + anchor + ' \\} from "([^"]+)"'))[1];
    (await import(imports[spec]))["install" + anchor](checked);
  }
  assert.deepEqual(names(checked), api);
  return api;
}

async function audit() {
  const stat = git("diff", "--numstat", base, end, "--", "agent/src/");
  const changed = stat.trim().split("\n").map(row => row.split("\t")[2]);
  assert.deepEqual(changed.sort(), [facade, magma, shield, planner].map(f => "agent/src/" + f).sort());
  assert.equal(git("diff", base, end, "--", "agent/test/"), "");
  for (const from of [base, frozen]) {
    const cores = ["progression.js", "selftest.js", "insurance.js"].map(f => "agent/src/" + f);
    assert.equal(git("diff", from, end, "--", ...cores), "");
  }
  for (const [file, count] of [["tunnel-escape.js", 319], ["gold-route.js", 193]])
    assert.equal(lines(pinned(end, "stages/nether/" + file)), count);
  const patch = git("diff", "-U0", base, end, "--", "agent/src/");
  assert.doesNotMatch(patch, /\b(?:x\s*[:=]?\s*)?18\b[\s,/:]+(?:(?:y\s*[:=]?\s*)?(?:34|46)[\s,/:]+)?(?:z\s*[:=]?\s*)?2\b/i);
  const api = await contract(end);
  assert.deepEqual(api, await contract(base));
  assert.deepEqual(names(CombatReflex.prototype), api);
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 480 && /[^\s]\n$/.test(self));
  assert.doesNotMatch(self, new RegExp(["HE" + "AD", "server/" + "speedrun1", "setTime" + "out\\s*\\("].join("|")));
  assert.equal(self.split("execFile" + "Sync(").length, 2);
}
