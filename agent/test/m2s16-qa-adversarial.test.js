import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import * as carve from "../src/stages/nether/direct-carve.js";
import * as exit from "../src/stages/nether/biome-exit.js";
import { scoutStep } from "../src/stages/nether/travel.js";

const src = new URL("../src/", import.meta.url), nether = new URL("stages/nether/", src);
const read = file => readFileSync(file, "utf8"), noop = () => {};
const east = { dx: 1, dz: 0 }, west = { dx: -1, dz: 0 }, base = 1_800_000_000_000;
const delta = "basalt_deltas", wastes = "nether_wastes", biome = "biome-exit";
const key = ({ x, y, z }) => [x, y, z].join(",");
const cube = (x, y = 0, z = 0) => ({ name: "magma_cube", health: 4, isValid: true, position: new Vec3(x + .5, 60 + y, z + .5) });
const wall = (x, y, z) => (y === 60 || y === 61) && x === 1 && !z ? "basalt" : null;

// One supporting layer excludes unrelated downhill alternatives. Digs change the live world.
function world(rock = wall, biomeName = delta) {
  const pick = { name: "stone_pickaxe", slot: 36, count: 1, maxDurability: 131, durabilityUsed: 20 };
  const mined = new Set(), position = new Vec3(.5, 60, .5);
  return Object.assign(new EventEmitter(), {
    entity: { position, id: 1 }, game: { dimension: "the_nether" }, entities: {}, health: 20, food: 20,
    inventory: { items: () => [pick], slots: [] }, digs: [], equips: 0, stops: 0, steps: 0, logs: [],
    biomeName, rock, mined, _combatReflex: { _blocking: false },
    blockAt(p) {
      const q = p.floored(), { x, y, z } = q;
      const name = mined.has(key(q)) ? "air" : this.rock(x, y, z) || (y === 59 ? "basalt" : "air");
      return { name, position: q, boundingBox: name === "air" ? "empty" : "block", biome: { name: this.biomeName } };
    },
    equip(item) { this.equips++; this.heldItem = item; },
    dig(b) { this.digs.push(b.position); return this.onDig ? this.onDig(b) : mined.add(key(b.position)); },
    stopDigging() { this.stops++; },
    lookAt(p) { this.aim = p; },
    setControlState(k, on) {
      if (k === "forward" && on) {
        this.steps++;
        this.entity.position = this.aim.offset(0, -1.62, 0);
      }
    },
    clearControlStates: noop
  });
}
const direct = (b, opts = {}, api = carve) => api.directCarveStep(b, {}, {}, { log: noop, stepWait: 0, ...opts });
function scout(b, course, label = biome, pf = true, preferredDir = null) {
  if (pf) course.pfTimeoutStreak = [Date.now() - 500, Date.now() - 100];
  const ctx = { state: { course }, log: line => b.logs.push(line), gotoBudget: { count: 0, max: 0 } };
  return scoutStep(b, ctx, { label, key: "course", preferredDir });
}
async function clock(fn) {
  const original = Date.now;
  let now = base;
  Date.now = () => now;
  try { return await fn(ms => { now += ms; }); } finally { Date.now = original; }
}
// Run every independent probe even if an earlier assertion already rejected the build.
async function probes(cases) {
  const failures = [];
  for (const [label, probe] of cases) {
    try { await probe(); } catch (e) {
      failures.push(label + " — " + e.message + " " + e.stack.split("\n").find(l => l.includes(".test.js:")));
    }
  }
  if (failures.length) assert.fail(failures.join("\n"));
}
function yielded(b, r) {
  assert.deepEqual([r.reason, b.digs.length, b.equips, b.steps], ["combat-yield", 0, 0, 0]);
}
async function isolation(api) {
  for (const [e, barrier] of [
    [cube(-4.5), x => x === -2],
    [cube(0, 4.5), (x, y) => y === 63],
    [cube(0, -4.5), (x, y) => y === 59]
  ]) {
    const b = world((x, y, z) => barrier(x, y) ? "basalt" : wall(x, y, z));
    b.entities = { e };
    assert.equal(b.blockAt(e.position.offset(0, .6, 0)).name, "air");
    assert.equal(api.combatYieldActive(b), false, "solid LOS barrier");
    assert.equal((await direct(b, {}, api)).dug, 2);
    assert.equal(b.digs.length, 2);
  }
}
async function mixed() {
  for (const d of [5, 6]) for (const reversed of [true, false]) {
    const b = world((x, y, z) => x === 2 ? "basalt" : null);
    const hidden = cube(3), open = cube(-d);
    b.entities = reversed ? { open, hidden } : { hidden, open };
    const s = carve.combatYieldState(b);
    assert.equal(s.cube, open);
    assert.deepEqual([carve.combatYieldActive(b), s.visibleCombat, s.deadzone], [true, d === 5, d === 6]);
    yielded(b, await direct(b));
    b.entities = { hidden };
    b.blockAt = () => null;
    assert.equal(carve.combatYieldActive(b), true);
  }
}
// Low sill on +X leaves the eye ray clear. No forward walk or jump route exists.
const pocket = (x, y, z) => y === 62 || (Math.abs(x) + Math.abs(z) === 1 &&
  (y === 60 || (y === 61 && x !== 1))) ? "basalt" : z === 2 && y === 61 ? "obsidian" : null;
function deadzone(pf, hp, d, stop = "") {
  return clock(async advance => {
    const b = world(pocket), c = { biomeExitDir: east, biomeMarchBestProj: 0, biomeMarchNoProgressTicks: 1 };
    b.health = hp;
    if (stop === "post-reset") {
      b.onDig = () => { throw Error("refused"); };
      await scout(b, c);
      assert.equal(c.combatYieldStreak, 0);
      b.onDig = null; b.digs.length = b.equips = 0;
    }
    b.entities = { e: cube(d) };
    yielded(b, await scout(b, c, biome, pf));
    assert.equal(c.combatYieldStreak, 1);
    advance(1000);
    if (stop === "damage" || stop === "post-reset") b.health = 18;
    if (stop === "block") b._combatReflex._blocking = true;
    if (stop === "contact") b.entities.e = cube(hp === 15 ? 7.5 : 5);
    const r = await scout(b, c, biome, pf);
    if (stop) {
      yielded(b, r);
      const streak = c.combatYieldStreak;
      if (stop === "contact") {
        advance(1000);
        b.entities.e = cube(d);
        const next = await scout(b, c, biome, pf);
        assert.deepEqual([streak <= 1, next.reason, b.digs.length], [true, "combat-yield", 0], "combat streak " + streak);
      } else assert.ok(streak <= 1);
      return;
    }
    assert.equal(r.reason, "direct-carve");
    assert.equal(c.biomeExitBannedDirs?.get("1,0"), Date.now() + 180_000);
    assert.ok(c.biomeExitDir && c.biomeExitDir.dx * d <= 0);
    assert.ok(b.digs.length > 0 && b.digs.every(p => p.x * d <= 0));
    assert.equal(c.combatYieldStreak, 0);
  });
}
async function surrounded() {
  const b = world((x, y, z) => y === 60 && !z && Math.abs(x) === 1 ? "basalt" : null);
  const a = cube(5.8, 0, 1.2), other = cube(-5.8, 0, -1.2);
  for (const e of [a, other]) {
    b.entities = { e };
    assert.equal(carve.combatYieldState(b).deadzone, true);
  }
  b.entities = { a, other };
  yielded(b, await direct(b, { ignoreDeadzoneYield: true }));
}
async function fractional() {
  const b = world((x, y, z) => wall(-z, y, x));
  b.entities = { e: cube(6, 0, -.25) };
  assert.equal(carve.combatYieldState(b).deadzone, true);
  // Only -Z can be dug. Its dot product with the actual displacement is +0.25.
  yielded(b, await direct(b, { ignoreDeadzoneYield: true }));
}
async function freshCourse() {
  const b = world(pocket);
  b.entities = { e: cube(6) };
  assert.equal(carve.combatYieldState(b).deadzone, true);
  yielded(b, await scout(b, { biomeExitDir: east }, biome, false));
}
function radii() {
  for (const [hp, reach] of [[20, 5.5], [15, 8]]) {
    const b = world(() => null);
    b.health = hp;
    for (const d of [reach, reach + .1, hp === 20 ? 6.5 : 8.5, hp === 20 ? 6.51 : 8.51]) {
      b.entities = { e: cube(d) };
      const s = carve.combatYieldState(b), active = d <= (hp === 20 ? 6.5 : 8.5);
      assert.deepEqual([s.active, s.visibleCombat, s.deadzone], [active, d <= reach, active && d > reach]);
    }
  }
}
async function goldFacingCube() {
  const b = world((x, y, z) => x === 1 && y === 60 && !z ? "nether_gold_ore" : null);
  b.entities = { e: cube(6) };
  assert.equal(carve.combatYieldState(b).deadzone, true);
  yielded(b, await direct(b, { mode: "gold", target: new Vec3(1, 60, 0), ignoreDeadzoneYield: true }));
}

const ensure = (b, c, api = exit) => api.ensureBiomeExitCourse(b, {}, c, b.biomeName, { log: noop });
function march() {
  return clock(async advance => {
    const b = world((x, y) => x % 2 && [60, 61].includes(y) ? "basalt" : null);
    const c = { biomeExitDir: west }, start = { x: .5, y: 60, z: .5 };
    for (let i = 0; i <= 35; i++) {
      if (i) advance(3000);
      b.entity.position = new Vec3(.5 - i * 2, 60, .5);
      assert.deepEqual(ensure(b, c), west);
      assert.deepEqual(c.biomeExitOrigin, start);
      assert.equal((await scout(b, c)).reason, "direct-carve");
      assert.deepEqual(c.biomeExitDir, west);
      assert.equal(c.biomeMarchBestProj, 2 * i);
      assert.equal(c.biomeExitDirLockedUntil, Date.now() + 90_000, "sliding lock");
    }
    b.biomeName = "soul_sand_valley";
    ensure(b, c);
    assert.deepEqual(c.biomeExitOrigin, { ...b.entity.position });
    assert.equal(c.biomeMarchBestProj, null);
    assert.deepEqual(c.biomeExitMacroOrigin, start);
    exit.banBiomeExitDir(c, west);
    assert.deepEqual(c._biomeExitPrevDir, west);
    for (const name of ["crimson_forest", wastes]) {
      b.biomeName = name;
      const copy = { ...c };
      assert.ok(exit.isPiglinBiome(exit.detectNetherBiome(b)));
      exit.resetBiomeExitCourse(copy);
      assert.deepEqual([copy.biomeExitMacroOrigin, copy._biomeExitPrevDir, copy.biomeExitOrigin], [null, null, null]);
    }
  });
}
function idle() {
  return clock(async advance => {
    const b = world(), c = { biomeExitDir: west };
    b._combatReflex._blocking = true;
    ensure(b, c);
    for (let i = 0; i < 3; i++) {
      advance(30_000);
      yielded(b, await scout(b, c));
      assert.equal(c.biomeExitDirLockedUntil, base + 90_000);
    }
    assert.ok(c.biomeExitDirLockedUntil <= Date.now());
    ensure(b, c);
    assert.equal(c.biomeExitDirLockedUntil, Date.now() + 90_000);
  });
}
function rotation(api) {
  const b = world(), c = { biomeExitDir: west };
  ensure(b, c, api);
  b.entity.position.x -= 70;
  b.biomeName = "soul_sand_valley";
  ensure(b, c, api);
  // Competing origins would favour a U-turn without the previous-heading penalty.
  c.portalPos = { x: -110, z: .5 }; c.macroEscapeOrigin = { x: -105, z: .5 };
  api.banBiomeExitDir(c, west);
  const d = ensure(b, c, api);
  assert.ok(d && d.dx <= 0 && Math.abs(d.dz) === 1 && Math.hypot(-70 + d.dx, d.dz) > 70, "forward flank");
  for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) if (dx || dz) api.banBiomeExitDir(c, { dx, dz });
  assert.equal(c.biomeExitBannedDirs.size, 8);
  assert.equal(ensure(b, c, api), null);
  assert.equal(c.biomeExitDir, null);
}
async function allBanned() {
  const b = world(), c = {};
  for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) if (dx || dz) exit.banBiomeExitDir(c, { dx, dz });
  assert.equal(ensure(b, c), null);
  await scout(b, c);
  assert.deepEqual([b.digs.length, b.steps], [0, 0], "PF carved in a banned direction");
}
function piglin(name) {
  return clock(async advance => {
    const b = world((x, y) => x > 0 && [60, 61].includes(y) ? "basalt" : null, name), c = {};
    for (let i = 0; i < 5; i++) {
      advance(6000);
      const r = await scout(b, c, "piglin");
      assert.equal(r.reason, "direct-carve");
      assert.deepEqual(b.digs.slice(-2).map(p => p.x), [i + 1, i + 1]);
      if (name === wastes) assert.deepEqual(c.piglinMarchDir, east);
      else assert.equal(c.piglinMarchDir, undefined);
    }
    const logs = b.logs.filter(l => l.includes("direct-carve dir="));
    assert.equal(logs.length, 5);
    assert.ok(logs.every(l => l.endsWith(name === wastes ? "mode=piglin" : "mode=biome")));
  });
}
function flank(c, pig) {
  const d = pig ? c.piglinMarchDir : c.biomeExitDir;
  assert.equal(pig ? c.piglinMarchBans?.["1,0"] : c.biomeExitBannedDirs?.get("1,0"), Date.now() + 180_000, "missing 180s ban");
  assert.ok(d && d.dx >= 0 && Math.abs(d.dz) === 1, JSON.stringify(d));
}
function refusals(deadEnd) {
  return clock(async () => {
    const b = world(deadEnd ? () => null : wall, wastes), c = { piglinMarchDir: east };
    b.onDig = () => { throw Error("refused"); };
    for (let i = 1; i <= (deadEnd ? 1 : 4); i++) {
      assert.equal((await scout(b, c, "piglin")).reason, "piglin-carve-fail");
      if (!deadEnd && i < 4) assert.deepEqual(c.piglinMarchDir, east);
    }
    flank(c, true);
    if (!deadEnd) {
      const next = c.piglinMarchDir;
      await scout(b, c, "piglin");
      assert.deepEqual(c.piglinMarchDir, next, "first refusal on fresh flank");
    }
  });
}
async function piglinReverse() {
  const b = world((x, y, z) => Math.abs(x) + Math.abs(z) === 1 && [60, 61].includes(y)
    ? x === 1 ? "nether_bricks" : "basalt" : null, wastes);
  const c = { piglinMarchDir: east };
  await scout(b, c, "piglin");
  assert.ok(!b.digs.some(p => p.x < 0), "reversed into -X despite two diggable flanks");
}

async function hardness(api) {
  for (const name of ["gilded_blackstone", "nether_bricks", "obsidian", "crying_obsidian", "ancient_debris", "bedrock"]) {
    for (const feet of [name, "basalt"]) {
      const b = world((x, y, z) => wall(x, y, z) && (y === 60 ? feet : name));
      const r = await direct(b, {}, api);
      assert.deepEqual([r.reason, b.digs.length, b.steps], ["hard-block", 0, 0], "preflight " + feet + "/" + name);
    }
  }
}
async function upstairs() {
  for (const roof of ["basalt", "nether_bricks"]) {
    const b = world((x, y, z) => {
      if (y === 62 && !x && !z) return roof;
      if (x === 1 && y === 61 && !z) return "basalt";
      if (x >= 1 && y === 60) return "stone";
    });
    const r = await direct(b);
    if (roof === "basalt") assert.deepEqual([r.dir?.dy, r.dug], [1, 2]);
    else assert.deepEqual([r.reason, b.digs.length, b.steps], ["hard-block", 0, 0]);
  }
}
function hardBan(label, pf, name, fresh = false) {
  return clock(async () => {
    const b = world((x, y, z) => Math.abs(x) + Math.abs(z) === 1 && [60, 61, 62].includes(y) ? "nether_bricks" : null, name);
    const c = fresh ? { biomeExitDir: east } : { biomeExitDir: east, biomeMarchBestProj: 0, biomeMarchNoProgressTicks: 1 };
    const r = await scout(b, c, label, pf);
    assert.equal(b.digs.length, 0, r.reason + " dug " + b.digs.map(p => b.rock(p.x, p.y, p.z) + "@" + key(p)));
    flank(c, name === wastes);
    assert.match(r.message, /hard-block/);
  });
}
const timers = () => process.getActiveResourcesInfo().filter(t => t === "Timeout").length;
async function hanging(gold) {
  const b = world(gold ? (x, y, z) => wall(x, y, z) && y === 60 ? "nether_gold_ore" : null : wall);
  b.onDig = () => new Promise(() => {});
  const start = performance.now();
  const r = await direct(b, gold ? { mode: "gold", target: new Vec3(1, 60, 0) } : {});
  const ms = Math.round(performance.now() - start);
  assert.deepEqual([b.digs.length, b.stops, r.dug, r.stepped, ms >= 2100 && ms <= 2800],
    [1, 1, 0, false, true], (gold ? "gold" : "carve") + " elapsed " + ms + " ms");
  assert.equal(b._toolLock, undefined);
}
function budget(gold) {
  return clock(async advance => {
    const b = world((x, y, z) => wall(x, y, z) && (gold && y === 60 ? "nether_gold_ore" : "basalt"));
    b.onDig = block => { advance(2500); if (!gold) b.mined.add(key(block.position)); };
    const before = timers();
    const r = await direct(b, gold ? { mode: "gold", target: new Vec3(1, 60, 0) } : {});
    assert.equal(timers(), before);
    assert.deepEqual([b.digs.length, r.dug, r.stepped, b.stops], [1, gold ? 0 : 1, false, 0]);
  });
}

async function mutation(file, needle, replacement, check, message) {
  const url = new URL(file, nether), code = read(url);
  assert.equal(code.split(needle).length, 2);
  const load = text => import("data:text/javascript;base64," + Buffer.from(text.replace(/from "([^"]+)"/g,
    (_, id) => 'from "' + (id.startsWith(".") ? new URL(id, url).href : import.meta.resolve(id)) + '"')).toString("base64"));
  await check(await load(code));
  const mutant = await load(code.replace(needle, replacement));
  await assert.rejects(async () => check(mutant), e => e.code === "ERR_ASSERTION" && e.message.includes(message));
}
const statics = code => [...code.matchAll(/\b(?:from\s*|import\s*)["']([^"']+)["']/g)].map(m => m[1]);
function graph() {
  const files = dir => readdirSync(dir).filter(f => f.endsWith(".js"));
  const combat = new URL("combat/", src);
  for (const f of files(combat)) {
    const code = read(new URL(f, combat));
    assert.doesNotMatch(code, /^(?:export\s+)?(?:let|var)\s|["'][^"'\n]*combat-reflex(?:\.js)?["']/m, f);
  }
  const graph = new Map(), visited = new Set(), cycles = [];
  for (const f of files(nether)) {
    const url = new URL(f, nether), code = read(url), deps = statics(code);
    graph.set(url.href, deps.filter(id => id.startsWith(".")).map(id => new URL(id, url).href));
    if (f === "direct-carve.js" || f === "biome-exit.js") {
      const expected = ["vec3", "../../planner/snapshot.js"];
      if (f === "direct-carve.js") expected.push("./tunnel-recovery.js", "./gold-route.js", "../../core/equip.js");
      assert.deepEqual(deps, expected);
      assert.doesNotMatch(code, /pathfinder|goals|scoutGoto/);
    }
  }
  function visit(id, path) {
    if (path.includes(id)) return cycles.push([...path, id]);
    if (visited.has(id) || !graph.has(id)) return;
    visited.add(id);
    for (const next of graph.get(id)) visit(next, [...path, id]);
  }
  for (const id of graph.keys()) visit(id, []);
  assert.deepEqual(cycles, []);
}
function git(...args) {
  const cwd = new URL("../../", import.meta.url);
  try { return execFileSync("git", args, { cwd, encoding: "utf8" }); }
  catch (e) { if (e.code !== "EPERM") throw e; }
  // Some sandboxes allow regular file descriptors but no socket pairs for child stdout.
  const path = tmpdir() + "/m2s16-diff-" + process.pid;
  const fd = openSync(path, "wx", 0o600);
  try {
    execFileSync("git", args, { cwd, stdio: ["ignore", fd, "inherit"] });
    return read(path);
  } finally { closeSync(fd); unlinkSync(path); }
}
function pinned() {
  const stat = git("diff", "--numstat", "5eeaa16", "a20713c", "--", "agent/src/");
  const files = ["combat-reflex.js", ...["biome-exit", "direct-carve", "travel"].map(f => "stages/nether/" + f + ".js")];
  assert.deepEqual(stat.trim().split("\n").map(line => line.split("\t")[2]), files.map(f => "agent/src/" + f));
  const frozen = ["progression", "selftest", "insurance"].map(f => ":(glob)**/" + f + ".js");
  assert.equal(git("diff", "875ed33", "a20713c", "--", ...frozen), "");
  assert.equal(git("diff", "5eeaa16", "a20713c", "--", ...frozen, "agent/test/"), "");
  const patch = git("diff", "5eeaa16", "a20713c");
  assert.doesNotMatch(patch.replace(/\s/g, ""), /-55,49,-56|-54\.3,49,-55\.7|7,48,-100|14,55,-8/);
  const combat = git("diff", "5eeaa16", "a20713c", "--", "agent/src/combat-reflex.js");
  const changed = combat.split("\n").filter(l => /^[+-][^+-]/.test(l));
  assert.equal(changed.length, 4);
  for (const [i, addition] of [[0, ", visibleHostileWithin"], [2, " && !visibleHostileWithin(this, 8.0)"]]) {
    assert.equal(changed[i + 1], "+" + changed[i].slice(1).replace(i ? "!this._burning()" : "installShieldEat", "$&" + addition));
  }
  for (const [i, f] of files.entries()) {
    const n = read(new URL(f, src)).split("\n").length - 1;
    assert.equal(n, [1386, 148, 180, 496][i]);
    assert.ok(n <= [1500, 160, 180, 550][i]);
  }
}
function facade() {
  const code = read(new URL("combat-reflex.js", src));
  assert.deepEqual([...code.matchAll(/^install(\w+)\(CombatReflex\.prototype\);$/gm)].map(m => m[1]),
    ["ShieldEat", "Threats", "Movement", "MagmaBurn", "Melee"]);
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  const digest = s => createHash("sha256").update(s).digest("hex");
  assert.equal(digest(JSON.stringify(names)), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
}
async function eatGuard() {
  for (const enemy of [false, true]) {
    const b = world(() => null, wastes), eats = [];
    b.health = b.food = 17;
    b.canSeeEntity = () => true;
    if (enemy) b.entities[2] = { id: 2, position: b.entity.position.offset(7, 0, 0), name: "ghast", isValid: true, type: "mob" };
    const reflex = new CombatReflex({ bot: b, log: noop, cfg: { combat: { enabled: true, eatBelowHealth: 12, eatBelowFood: 12 } } });
    reflex._tryEat = force => eats.push(force);
    reflex._eatLockActive = () => eats.length > 0;
    reflex._pickBestThreat = () => null;
    await reflex._tick();
    assert.deepEqual(eats, enemy ? [] : [false]);
  }
}
function hygiene() {
  const code = read(new URL(import.meta.url));
  assert.ok(code.endsWith("\n") && !/\s\n$/.test(code) && code.split("\n").length - 1 <= 500);
  assert.doesNotMatch(code, /setTimeout\s*\(|H[E]AD|server\/speedrun1|git\s+diff\s+/);
  const calls = code.split("\n").filter(l => /git\("diff"/.test(l));
  assert.equal(calls.length, 5);
  for (const l of calls) assert.match(l, /git\("diff", (?:"--numstat", )?"(?:875ed33|5eeaa16)", "a20713c"/);
}

describe("m2s-16 CROSS_MODEL_QA", () => {
  const warnings = [], listen = w => warnings.push(w.stack);
  before(() => { process.on("warning", listen); });
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] 3D isolation, uninterrupted deadzone and multi-cube safety", async () => {
    const cases = [["LOS", () => isolation(carve)], ["mixed", mixed], ["surrounded", surrounded], ["gold toward cube", goldFacingCube],
      ["radii", radii], ["fractional", fractional], ["fresh", () => clock(freshCourse)]];
    for (const pf of [false, true]) for (const [hp, d] of [[20, 6], [15, 8.3]]) {
      for (const stop of ["", "contact", "block", ...(hp === 20 ? ["damage"] : [])]) {
        cases.push([JSON.stringify({ pf, hp, stop }), () => deadzone(pf, hp, d, stop)]);
      }
    }
    cases.push(["20 to 18 after clear tick", () => deadzone(true, 20, 6, "post-reset")]);
    await probes(cases);
  });
  it("[QA-2] sliding lock, global origin, bans and actual march headings", () => probes([
    ["105 s", march], ["idle", idle], ["rotation", () => rotation(exit)], ["8 bans", allBanned], ["wastes", () => piglin(wastes)],
    ["basalt", () => piglin(delta)], ["dead end", () => refusals(true)], ["refusals", () => refusals(false)], ["reverse", piglinReverse]
  ]));
  it("[QA-3] preflight, immediate rotation, real timeout and shared dig budget", async () => {
    await probes([["hard", () => hardness(carve)], ["up", upstairs], ["biome", () => hardBan(biome, false, delta)],
      ["biome PF", () => hardBan(biome, true, delta)], ["piglin", () => hardBan("piglin", true, wastes)],
      ["piglin in basalt", () => hardBan("piglin", true, delta)], ["budget", () => budget(false)], ["gold budget", () => budget(true)],
      ["fresh", () => hardBan(biome, false, delta, true)], ["timeouts", async () => {
        const results = await Promise.allSettled([hanging(false), hanging(true)]);
        const errors = results.filter(r => r.status === "rejected").map(r => r.reason.message);
        if (errors.length) assert.fail(errors.join("\n"));
      }]]);
  });
  it("[QA-4] three independent baselines pass and their in-memory mutants fail", () => probes([
    ["LOS", () => mutation("direct-carve.js", "|| isolatedCube(bot, me, e)", "|| false", isolation, "solid LOS barrier")],
    ["rotation", () => mutation("biome-exit.js", "score -= 60", "score -= 0", rotation, "forward flank")],
    ["preflight", () => mutation("direct-carve.js", read(new URL("direct-carve.js", nether)).match(/^const HARD_RE = .*$/m)[0], "const HARD_RE = /a^/;", hardness, "preflight")]
  ]));
  it("[QA-5] fixed ranges, guards, ordered API, module graph and hygiene", () => probes([
    ["pinned", pinned], ["facade", facade], ["ghast", eatGuard], ["DAG", graph], ["self", hygiene]
  ]));
});
