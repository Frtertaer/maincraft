import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root);
const nether = new URL("stages/nether/", src), read = url => readFileSync(url, "utf8");
const compass = read(new URL("biome-exit.js", nether)), travel = read(new URL("travel.js", nether));
const T = 1_800_000_000_000, Y = 72, basalt = "basalt_deltas", valley = "soul_sand_valley";
const dirs = [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]].map(([dx,dz]) => ({ dx, dz }));
const [E, SE, S, SW, W, NW, N, NE] = dirs, key = d => [d.dx, d.dz].join(",");
const pos = (x = 0, z = 0) => new Vec3(x, Y, z);
const along = (p, d, n) => p.offset(n * d.dx, 0, n * d.dz);
const lines = code => code.split("\n").length - 1;

function edit(code, from, to) {
  assert.equal(code.split(from).length, 2, "unique edit site " + from);
  return code.replace(from, to);
}
function load(code, name) {
  const resolved = code.replace(/from "([^"]+)"/g, (_, spec) =>
    'from "' + (spec.startsWith(".") ? new URL(spec, nether).href : import.meta.resolve(spec)) + '"');
  return import("data:text/javascript;base64," + Buffer.from(resolved + "\n//# sourceURL=" + name).toString("base64"));
}
const loadCompass = code => load(code + "\nexport { nearDrySafe };", "qa20-compass.js");
function loadTravel() {
  // Isolate only time, action I/O and the carve result. Keep both scout paths, BFS and locks live.
  let code = edit(travel, "import { executeAction }", "import { executeAction as realAction }");
  code = edit(code, "directCarveReady, directCarveStep,", "directCarveReady, directCarveStep as realCarve,");
  return load(code + `
    let now;
    const Date = { now: () => now };
    export const clock = t => now = t;
    const executeAction = async (bot, action) => bot.action(action);
    const directCarveStep = async (bot, state, course, opts) => bot.carve(opts);
  `, "qa20-travel.js");
}
let api, route;
function world(heading = E, mod = api) {
  const c = { slot: 0, ring: 0, biomeExitMacroHeading: heading, biomeExitBannedDirs: new Map() };
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: pos(), yaw: 0 }, game: { dimension: "the_nether" }, entities: {}, health: 20,
    inventory: { items: () => [], slots: [] }, pathfinder: { movements: { canDig: true } }
  });
  const logs = [], terrain = new Map(), gotos = [], log = msg => logs.push(msg);
  const w = { bot, c, logs, gotos, biome: () => basalt, at: p => bot.entity.position = p,
    put: (p, name) => terrain.set(p.toString(), name),
    ensure: (ms = 0, biome = basalt) => mod.ensureBiomeExitCourse(bot, {}, c, biome, { now: T + ms, log }),
    ban: (d, cause = "hazard", ms = 0) => mod.banBiomeExitDir(c, d, T + ms, { cause, me: bot.entity.position, log }),
    manual: (...ds) => ds.forEach(d => c.biomeExitBannedDirs.set(key(d), T + 180_000)),
    step(ms = 1000) {
      route.clock(T + ms);
      return route.scoutStep(bot, { state: { c }, gotoBudget: { count: 0, max: 2 }, log },
        { label: "biome-exit", key: "c", radius: 5 });
    }
  };
  bot.world = { getColumnAt: () => ({ getBiome: p => w.biome(p) }) };
  bot.blockAt = p => {
    const name = terrain.get(p.toString()) ?? (p.y < Y || p.y >= Y + 3 ? "basalt" : "air");
    return { position: p, name, biome: w.biome(p), boundingBox: /^(air|lava)$/.test(name) ? "empty" : "block" };
  };
  bot.action = a => {
    gotos.push(a);
    if (w.move === "fail") return { ok: false };
    if (w.move !== "zero") w.at(new Vec3(a.x, a.y, a.z));
    return { ok: true };
  };
  return w;
}
// Keep independent failures visible together even when another branch rejects the patch.
async function collect(run) {
  const errors = [];
  await run(async (label, fn) => {
    try { await fn(); } catch (e) {
      if (!(e instanceof assert.AssertionError)) throw e;
      errors.push(label + " | " + e.message);
    }
  });
  if (errors.length) assert.fail(errors.join("\n"));
}
function strip(w, p, d, min, max) {
  w.biome = q => {
    const x = q.x - p.x, z = q.z - p.z, r = x * d.dx + z * d.dz;
    return r >= min && r <= max && Math.abs(x * d.dz - z * d.dx) <= 3 ? "nether_wastes" : basalt;
  };
}
function release(mod, d, longitudinal = false, min = 52, dry = false) {
  const w = world(d, mod), { c, bot } = w, k = key(d);
  const dest = longitudinal ? along(pos(), d, -12) : pos(-4 * d.dz, 4 * d.dx);
  strip(w, dest, d, min, 59);
  w.ban(d);
  const bans = c.biomeExitBannedDirs, meta = c.biomeExitBanMeta;
  assert.ok(bans instanceof Map && meta instanceof Map);
  assert.deepEqual(meta.get(k), { x: 0, z: 0, at: T, cause: "hazard" });
  for (const [ms, p] of [[0,pos()], [1,along(pos(), d, -3)], [2,pos(dest.x * 0.999, dest.z * 0.999)]]) {
    w.at(p);
    assert.notDeepEqual(w.ensure(ms), d);
    assert.equal(bans.get(k), T + 180_000);
  }
  w.at(dest);
  const first = along(dest, d, 1);
  w.put(first, "lava");
  assert.ok(!mod.dirSafe(bot, dest, d) && !mod.nearDrySafe(bot, dest, d));
  w.ensure(10_000);
  assert.equal(bans.get(k), T + 180_000);
  const cached = c._farBiomeCache;
  assert.equal(cached.dir, null);
  assert.ok(cached.at <= T + 10_000 && T + 10_001 - cached.at < 10_000);
  w.put(first, dry ? "basalt" : "air");
  if (dry) w.put(along(dest, d, 3), "bedrock");
  assert.equal(mod.dirSafe(bot, dest, d), !dry);
  assert.ok(mod.nearDrySafe(bot, dest, d));
  assert.equal(bot.world.getColumnAt(dest).getBiome(along(dest, d, 56)), "nether_wastes");
  const pick = w.ensure(10_001);
  assert.ok(!bans.has(k) && !meta.has(k), "spatial release");
  assert.notEqual(c._farBiomeCache, cached);
  assert.deepEqual(c._farBiomeHint, d, "immediate far ray at 56m");
  assert.deepEqual(pick, d, "resume released heading");
  w.ensure(20_000);
  assert.ok(w.logs.at(-1).endsWith(" far=" + k), w.logs.at(-1));
}
function guards() {
  const w = world();
  for (const d of dirs) w.ban(d, "bridge");
  w.at(pos(0, 10));
  assert.equal(w.ensure(179_999), null);
  assert.deepEqual([w.c.biomeExitBannedDirs.size, w.c.biomeExitBanMeta.size], [8,8]);
  w.ensure(180_000);
  assert.deepEqual([w.c.biomeExitBannedDirs.size, w.c.biomeExitBanMeta.size], [0,0]);
  const a = world(SE);
  a.ban(SE, "bridge");
  for (const z of [4,5,6]) {
    a.at(pos(0,z));
    a.ensure(z);
    assert.equal(a.c.biomeExitBannedDirs.has(key(SE)), z < 6);
    assert.equal(a.c.biomeExitBanMeta.has(key(SE)), z < 6);
  }
  const b = world();
  b.manual(E);
  b.ban(N, "carveStalls");
  b.at(pos(10,10));
  b.ensure(1);
  assert.deepEqual([...b.c.biomeExitBannedDirs.keys()], [key(E),key(N)]);
  assert.equal(b.c.biomeExitBanMeta.size, 0);
}
function replaceBan() {
  const w = world();
  w.ban(E, "hazard");
  w.ban(E, "carveStalls", 100);
  w.at(pos(0,10));
  w.ensure(101);
  assert.equal(w.c.biomeExitBannedDirs.get(key(E)), T + 180_100, "old hazard metadata lifted carveStalls");
}
async function carve(w, pf, mode, ms = 1000) {
  const { c, bot } = w;
  Object.assign(c, { biomeMarchBestProj: 0, biomeMarchNoProgressTicks: 1, _biomeMarchAt: T + ms,
    biomeExitOrigin: { ...bot.entity.position }, biomeMarchOriginKey: undefined,
    pfTimeoutStreak: pf ? [T + ms - 100, T + ms - 50] : [] });
  bot.carve = ({ preferredDir }) => {
    if (mode === "hazard") return { acted: false, reason: "direct-carve-no-safe-dir" };
    const dir = mode === "bridge" ? (preferredDir.dx ? N : E) : preferredDir;
    if (mode === "step") w.at(along(bot.entity.position, dir, 1));
    return { acted: true, dug: 1, stepped: mode === "step", dir };
  };
  return w.step(ms);
}
async function spire(pf, shift) {
  const w = world(S), { c } = w;
  c.biomeExitDir = E;
  assert.equal((await carve(w, pf, "bridge")).reason, "direct-carve");
  assert.equal(c.biomeExitBanMeta.get(key(E)).cause, "bridge");
  assert.deepEqual(c.biomeExitDir, S);
  w.at(pos(0, shift));
  assert.equal((await carve(w, pf, "bridge", 3000)).reason, "biome-exit-spire-escape");
  assert.ok(w.logs.some(l => l.endsWith("cause=bridge bans=2/8")));
  assert.equal(w.gotos.length, 1);
  assert.deepEqual([...c.biomeExitBannedDirs].filter(([,until]) => until > T + 3000).map(([k]) => k), [key(E), key(S)]);
}

function rear(mod) {
  const w = world(E, mod), { c } = w;
  w.ensure();
  w.at(pos(50));
  w.ensure(100);
  assert.equal(c.biomeExitMaxMacroProj, 50);
  w.manual(E, SE, NE, S, N);
  for (const z of [-1,1]) w.put(pos(49,z), "lava");
  assert.deepEqual(w.ensure(200), W);
  const ttl = c.biomeExitDirLockedUntil - (T + 200);
  assert.ok(ttl > 0 && ttl <= 15_000, "rear lock TTL " + ttl);
  assert.equal(c.biomeExitMaxMacroProj, 50);
  return w;
}
function flank(dry) {
  const w = rear(api);
  w.at(pos(37));
  w.c.biomeExitBannedDirs.delete(key(S));
  if (dry) {
    w.put(pos(37,1), "basalt");
    w.put(pos(37,3), "bedrock");
    assert.ok(!api.dirSafe(w.bot, pos(37), S) && api.nearDrySafe(w.bot, pos(37), S));
  }
  assert.deepEqual(w.ensure(300), S);
  assert.equal(w.c._biomeExitTier, dry ? "tier2" : "tier1");
  assert.equal(w.c.biomeExitMaxMacroProj, 50);
}
function diagonal() {
  const w = world(SE);
  w.ensure();
  w.at(pos(30,30));
  w.ensure(100);
  w.manual(E, SE, S, SW, NE);
  w.at(pos(22,22));
  const d = w.ensure(200);
  assert.ok(d && d.dx + d.dz < 0);
  assert.ok(Math.abs(w.c.biomeExitMaxMacroProj - 30 * Math.SQRT2) < 1e-9);
  w.at(pos(21,21));
  assert.equal(w.ensure(300), null);
}
async function travelCap(open) {
  const w = rear(api), { c } = w;
  w.at(pos(38));
  if (open) c.biomeExitBannedDirs.delete(key(S));
  const result = await w.step();
  if (open) {
    assert.deepEqual(c.biomeExitDir, S, "replace rear lock on the same tick");
    assert.ok(w.bot.entity.position.z > 0);
  } else {
    assert.equal(result.reason, "biome-exit-dry-escape");
    assert.deepEqual([c.biomeExitDir, c.biomeExitDirLockedUntil], [null, 0]);
  }
}
async function renewal() {
  const w = rear(api), { c } = w;
  for (const ms of [1000,2000]) assert.equal((await w.step(ms)).status, "acted");
  const ttl = c.biomeExitDirLockedUntil - (T + 2000);
  assert.ok(w.gotos.length === 2 && w.bot.entity.position.x < 49 && c.biomeExitDir.dx < 0);
  assert.ok(ttl <= 15_000, "rear TTL after progress " + ttl);
}
async function crossing() {
  const w = rear(api), { c } = w;
  w.at(pos(39));
  c.biomeExitBannedDirs.delete(key(S));
  assert.ok(api.dirSafe(w.bot, pos(39), S));
  await w.step();
  const x = w.bot.entity.position.x, a = w.gotos[0];
  assert.ok(x >= 38 && !(c.biomeExitDir?.dx < 0 && x <= 38 && c.biomeExitDirLockedUntil > T + 1000),
    "from x=39 with open flank, end x=" + x + ", range=" + a?.range + ", lock ms=" + (c.biomeExitDirLockedUntil - T - 1000));
}
async function landing() {
  const w = rear(api), { c } = w;
  w.at(pos(39));
  c.biomeExitBannedDirs.delete(key(S));
  assert.equal((await carve(w, true, "step")).reason, "direct-carve");
  const x = w.bot.entity.position.x;
  assert.ok(x > 38 || (x === 38 && (c.biomeExitDir?.dx >= 0 || c.biomeExitDirLockedUntil <= T + 1000)),
    "post-carve x=" + x + ", rear lock remaining " + (c.biomeExitDirLockedUntil - T - 1000));
}
function reset(rotate) {
  const w = world(), { c } = w;
  w.ensure();
  w.at(pos(50));
  w.ensure(1000);
  w.ban(E, "bridge", 20_000);
  assert.deepEqual([c.biomeExitMaxMacroProj, c.biomeExitBanMeta.size], [50,1]);
  if (rotate) {
    w.ensure(151_000);
    assert.ok(w.logs.some(l => l.includes("macro-rotate")));
  } else api.resetBiomeExitCourse(c);
  assert.deepEqual([c.biomeExitMaxMacroProj, c.biomeExitBanMeta.size, c.biomeExitDetourActiveUntil], [null,0,0]);
  if (!rotate) return;
  const { dx, dz } = c.biomeExitMacroHeading, o = c.biomeExitMacroOrigin;
  w.ensure(151_001);
  assert.equal(c.biomeExitMaxMacroProj, ((50 - o.x) * dx - o.z * dz) / Math.hypot(dx, dz));
}

function timing(mod, kind, end, reason) {
  const w = world(E, mod), { c } = w;
  w.ensure();
  if (kind === "deep") {
    w.at(pos(12));
    w.ensure(100_000);
    assert.equal(c.biomeExitHeadingProgressAt, T + 100_000);
  }
  const banAt = kind === "deep" ? 110_000 : 50_000;
  if (kind === "manual") w.manual(E);
  else if (kind !== "none") w.ban(kind === "other" ? N : E, kind === "bridge" ? "bridge" : "hazard", banAt);
  const tick = ms => {
    c.biomeExitDetourActiveUntil = T + ms + (kind === "expired" ? 0 : 10_000);
    w.ensure(ms);
  };
  if (kind === "invalid") c.biomeExitBanMeta.get(key(E)).cause = "carveStalls";
  const rotations = () => w.logs.filter(l => l.includes("macro-rotate"));
  for (const ms of end >= 195_000 ? [160_000,185_000,194_999] : [149_999]) {
    tick(ms);
    assert.equal(rotations().length, 0, "premature stall at " + ms);
    assert.deepEqual([c.biomeExitMacroHeading, c.biomeExitHeadingStartedAt], [E,T]);
  }
  tick(end);
  assert.equal(rotations().length, 1, "rotation at " + end);
  assert.ok(rotations()[0].includes("reason=" + reason + " "), rotations()[0]);
}
function preserve() {
  for (const flankOnly of [false,true]) {
    const w = world();
    w.ensure();
    w.ban(E, "hazard", 1);
    w.manual(NE, N);
    if (flankOnly) w.manual(SE);
    for (const [ms, biome] of [[1000,basalt],[2000,valley],[30_000,basalt],[95_000,valley]]) {
      w.at(pos(0, ms / 40_000));
      assert.deepEqual(w.ensure(ms, biome), flankOnly ? S : SE);
      assert.deepEqual([w.c.biomeExitMacroHeading, w.c.biomeExitHeadingStartedAt], [E,T]);
    }
  }
}
async function detour(d, mode, pf) {
  const w = world(), { c, bot } = w;
  w.at(pos(0.5,0.5));
  w.ensure();
  w.ban(E, "hazard", 1);
  c.biomeExitDir = d;
  c.biomeExitDetourActiveUntil = T;
  w.move = mode;
  const result = pf == null ? await w.step() : await carve(w, pf, mode);
  assert.equal(result.status, ["zero","fail"].includes(mode) ? "blocked" : "acted");
  assert.equal(w.gotos.length, pf == null ? 1 : 0);
  if (mode === "zero") assert.equal(Object.keys(c.zeroMoveBans).length, 1);
  const dx = bot.entity.position.x - 0.5, dz = bot.entity.position.z - 0.5;
  const progress = mode === "walk" || mode === "step";
  if (progress) assert.ok(dx * d.dx + dz * d.dz > 0);
  else assert.deepEqual([dx,dz], [0,0]);
  if (progress && d !== W) assert.ok(c.biomeExitDetourActiveUntil > T + 1000);
  else assert.equal(c.biomeExitDetourActiveUntil, T, "spurious detour dx=" + dx + " dz=" + dz);
  assert.deepEqual([c.biomeExitMacroHeading, c.biomeExitHeadingStartedAt], [E,T]);
}
function telemetry(kind) {
  const w = world();
  strip(w, pos(), E, 40, 43);
  w.ensure();
  w.ensure(9999);
  assert.deepEqual(w.logs, ["[nether-route] biome-exit biome=basalt_deltas dir=1,0 dist=0 proj=0 noProg=0 mode=walk far=1,0"]);
  if (kind === "unloaded") w.bot.world.getColumnAt = p => Math.hypot(p.x,p.z) <= 32 ? {} : null;
  else if (kind === "near") w.at(pos(12));
  else w.biome = () => basalt;
  w.ensure(10_000);
  assert.equal(w.c._farBiomeHint, null);
  assert.equal(w.logs.length, 2);
  assert.match(w.logs[1], / mode=walk far=none$/);
}

function diff(from, to, options = [], paths = []) {
  assert.ok(["d1b00ae", "875ed33"].includes(from) && to === "54794c8");
  assert.ok(options.every(s => s === "--numstat"));
  return execFileSync("git", ["diff", ...options, from, to, "--", ...paths],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const stat = diff("d1b00ae", "54794c8", ["--numstat"], ["agent/src/"]);
  assert.deepEqual(stat.trim().split("\n"), [
    "27\t27\tagent/src/stages/nether/biome-exit.js", "8\t8\tagent/src/stages/nether/travel.js"
  ]);
  const cores = ["progression","selftest","insurance"].map(name => ":(glob)agent/src/**/" + name + ".js");
  assert.equal(diff("d1b00ae", "54794c8", [], ["agent/test/", ...cores]), "");
  assert.equal(diff("875ed33", "54794c8", [], cores), "");
  const added = diff("d1b00ae", "54794c8").split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:48|56|162)\b|\b96\b|-62,48,-74|4,54,-67|-19,50,-105/);
  assert.doesNotMatch(added, /\bwest\b|(?:\bdx|\.x)\s*(?:===?|<=?)\s*(?:-1|0)\b/i);
  assert.deepEqual([lines(compass),lines(travel)], [148,496]);
  assert.ok(lines(compass) <= 160);
  assert.match(travel, /const bfsDeadline = Date\.now\(\) \+ 40,/);
  assert.match(travel, /const deadline = Date\.now\(\) \+ 40, gb0/);
}
function dag() {
  const imports = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
  assert.deepEqual(imports(compass), ["vec3", "../../planner/snapshot.js"]);
  assert.doesNotMatch(compass, /pathfinder|goals|scoutGoto/i);
  const files = new Set(readdirSync(nether).filter(f => f.endsWith(".js")).map(f => new URL(f, nether).href));
  const visited = new Set(), stack = [], cycles = [];
  function visit(file) {
    if (stack.includes(file)) return cycles.push([...stack, file]);
    if (visited.has(file)) return;
    stack.push(file);
    for (const spec of imports(read(new URL(file)))) {
      const next = new URL(spec, file).href;
      if (spec.startsWith(".") && files.has(next)) visit(next);
    }
    stack.pop();
    visited.add(file);
  }
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href));
  assert.deepEqual(cycles, []);
}
async function pins() {
  const locate = name => [nether, src, new URL("stages/", src), new URL("combat/", src)]
    .map(dir => new URL(name + ".js", dir)).find(existsSync);
  const sizes = { barter: 377, expedition: 214, "direct-carve": 180, "cavern-escape": 196, "gold-route": 199,
    "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348, "combat-reflex": 1386 };
  for (const [name,n] of Object.entries(sizes)) assert.equal(lines(read(locate(name))), n, name);
  const { CombatReflex } = await import(locate("combat-reflex"));
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"),
    "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
}
function hygiene() {
  const self = read(new URL(import.meta.url));
  assert.ok(lines(self) <= 500 && self.endsWith("\n"));
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s));
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
}

describe("m2s-20 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  before(async () => { api = await loadCompass(compass); route = await loadTravel(); });
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] local ban geometry, safe re-entry, cache, exceptions and spire escape", () => collect(async check => {
    for (const d of [E,N]) {
      for (const dist of [false,true]) await check(key(d) + (dist ? " 12m" : " 4m"), () => release(api, d, dist));
      await check(key(d) + " narrow biome at 56m", () => release(api, d, false, 56));
      await check(key(d) + " nearDrySafe", () => release(api, d, false, 52, true));
    }
    await check("diagonal, manual, TTL and 8/8", guards);
    await check("renewal with different cause", replaceBan);
    await check("travel hazard", async () => {
      const w = world();
      w.c.biomeExitDir = E;
      assert.equal((await carve(w, true, "hazard")).reason, "biome-exit-dir-ban");
      assert.deepEqual(w.c.biomeExitBanMeta.get(key(E)), { x: 0, z: 0, cause: "hazard", at: T + 1000 });
    });
    for (const pf of [true,false]) for (const r of [0,4]) await check("spire pf=" + pf + " r=" + r, () => spire(pf,r));
  }));
  it("[QA-2] rear TTL, 12m cap, high-water mark, flank, rotation and reset", () => collect(async check => {
    await check("initial TTL", () => rear(api));
    await check("diagonal", diagonal);
    for (const flag of [false,true]) {
      await check("flank dry=" + flag, () => flank(flag));
      await check("travel open=" + flag, () => travelCap(flag));
      await check(flag ? "rotate" : "reset", () => reset(flag));
    }
    await check("renewal", renewal);
    await check("crossing", crossing);
    await check("landing at 12m", landing);
  }));
  it("[QA-3] compass, stall and deep deadlines, detour eligibility and far telemetry", () => collect(async check => {
    for (const k of ["none","expired","manual","other","invalid"]) await check(k, () => timing(api, k, 155_000, "stall"));
    await check("static threshold", () => timing(api, "none", 150_000, "stall"));
    await check("hazard", () => timing(api, "hazard", 200_000, "stall"));
    await check("bridge", () => timing(api, "bridge", 195_000, "stall"));
    for (const t of [210_000,215_000]) await check("deep " + t, () => timing(api, "deep", t, "deep"));
    await check("both overdue after interruption", () => timing(api, "hazard", 215_000, "deep"));
    await check("temporary flank", preserve);
    for (const k of ["empty","unloaded","near"]) await check("far " + k, () => telemetry(k));
    for (const d of [S,SE,W]) await check("walk " + key(d), () => detour(d, "walk"));
    for (const k of ["zero","fail"]) await check(k, () => detour(S, k));
    for (const pf of [false,true]) for (const [d,k] of [[S,"step"],[W,"step"],[S,"dig"]]) {
      await check("carve pf=" + pf + " " + k + " " + key(d), () => detour(d, k, pf));
    }
  }));
  it("[QA-4] three independent live passes and assertion-specific mutant failures", async () => {
    const controls = [
      [mod => release(mod, E), "mAct < 8 && meta.size", "false && meta.size", /spatial release/],
      [rear, "REAR_LOCK_MS = 15_000", "REAR_LOCK_MS = 90_000", /rear lock TTL 90000/],
      [mod => timing(mod, "hazard", 200_000, "stall"), "STALL_EXTRA_MS = 45_000", "STALL_EXTRA_MS = 0", /premature stall at 160000/]
    ];
    for (const [probe, from, to, message] of controls) {
      probe(api);
      const mutant = await loadCompass(edit(compass, from, to));
      assert.throws(() => probe(mutant), { code: "ERR_ASSERTION", message });
    }
  });
  it("[QA-5] fixed ranges, line pins, dependency graph, prototype and hygiene", async () => {
    pinned();
    dag();
    await pins();
    hygiene();
  });
});
