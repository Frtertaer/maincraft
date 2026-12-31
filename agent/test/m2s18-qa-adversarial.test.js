import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Vec3 } from "vec3";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root);
const nether = new URL("stages/nether/", src), read = url => readFileSync(url, "utf8");
const compass = read(new URL("biome-exit.js", nether)), travel = read(new URL("travel.js", nether));
const T = 1_800_000_000_000, Y = 72, basalt = "basalt_deltas";
const dirs = [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]].map(([dx,dz]) => ({ dx, dz }));
const [east, se, south, sw, west, nw, north, ne] = dirs;
const key = d => [d.dx, d.dz].join(","), pos = (x = 0, z = 0) => new Vec3(x, Y, z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const bans = list => new Map(list.map(d => [key(d), T + 180_000]));
const emitter = position => Object.assign(new EventEmitter(), {
  entity: { position, yaw: 0 }, game: { dimension: "the_nether" }, entities: {}, health: 20,
  inventory: { items: () => [], slots: [] }, pathfinder: { movements: { canDig: true } }
});
const block = (p, name, biome = basalt) => ({
  position: p, name, biome, boundingBox: ["air", "lava"].includes(name) ? "empty" : "block"
});

// Only expose private probes and resolve imports. Keep all navigation decisions in the live modules.
function loadModule(source, name) {
  const resolved = source.replace(/from "([^"]+)"/g, (_, spec) =>
    'from "' + (spec.startsWith(".") ? new URL(spec, nether).href : import.meta.resolve(spec)) + '"');
  return import("data:text/javascript;base64," + Buffer.from(resolved + "\n//# sourceURL=" + name).toString("base64"));
}
function mutate(source, from, to) {
  assert.equal(source.split(from).length, 2, "unique edit site " + from);
  return source.replace(from, to);
}
const loadCompass = code => loadModule(code + "\nexport { farPiglinBiomeRay, piglinBiomeDir, nearDrySafe };", "qa-compass.js");
const api = await loadCompass(compass);
function world(points = []) {
  const bot = emitter(pos()), terrain = new Map(), columns = [], reads = [], logs = [], c = {};
  const piglin = p => points.some(([x,z]) => x === p.x && z === p.z);
  bot.world = { getColumnAt(p) {
    columns.push(p);
    if (!piglin(p)) return null;
    return { getBiome: () => "nether_wastes" };
  } };
  bot.blockAt = p => {
    reads.push(p);
    return block(p, terrain.get(p.toString()) ?? (p.y < Y ? "basalt" : "air"), piglin(p) ? "nether_wastes" : basalt);
  };
  const ensure = (mod = api, offset = 0, biome = basalt) =>
    mod.ensureBiomeExitCourse(bot, {}, c, biome, { now: T + offset, log: msg => logs.push(msg) });
  return { bot, terrain, columns, reads, logs, c, ensure };
}
function loadedRay(mod, d, r) {
  const { bot, columns, reads, c, ensure } = world([[d.dx * r, d.dz * r]]);
  assert.equal(mod.piglinBiomeDir(bot, pos(), 88, c, T), null);
  assert.ok(reads.length && reads.every(p => distance(p, pos()) <= 32));
  const result = ensure(mod);
  assert.deepEqual(c._farBiomeHint, d, "loaded far ray");
  assert.deepEqual(result, d);
  assert.deepEqual(c.biomeExitMacroHeading, d);
  assert.ok(columns.some(p => p.x === d.dx * r && p.z === d.dz * r));
  assert.ok(reads.every(p => distance(p, pos()) <= 32), "no distant block reads");
}
function checkRays() {
  for (const d of [east, north, west, south]) for (const r of [40, 52, 64, 76, 88]) loadedRay(api, d, r);
  const a = world([[32, 0]]);
  assert.deepEqual(api.piglinBiomeDir(a.bot, pos(), 88, a.c, T), east);
  const b = world();
  assert.equal(api.farPiglinBiomeRay(b.bot, pos(), b.c, T), null);
  assert.equal(b.columns.length, 40);
  delete b.bot.world.getColumnAt;
  assert.equal(api.farPiglinBiomeRay(b.bot, pos(), {}, T), null);
  assert.equal(b.reads.length, 0);
  const w = world([[52, 0], [60, 0]]);
  w.ensure();
  const first = w.columns.length;
  w.bot.entity.position = pos(7);
  w.ensure(api, 9999);
  assert.equal(w.columns.length, first);
  w.bot.entity.position = pos(8);
  w.ensure(api, 9999);
  const second = w.columns.length;
  assert.ok(second > first);
  w.ensure(api, 20_000);
  assert.ok(w.columns.length > second);
}
function checkCone() {
  for (const tier2 of [false, true]) {
    const w = world();
    w.c.biomeExitMacroHeading = east;
    w.c.biomeExitBannedDirs = bans([east]);
    if (tier2) for (const d of [se, ne]) {
      w.terrain.set(pos(2, 2 * d.dz).toString(), "lava");
      assert.ok(!api.dirSafe(w.bot, pos(), d) && api.nearDrySafe(w.bot, pos(), d));
    }
    assert.ok(api.dirSafe(w.bot, pos(), south));
    assert.ok([key(ne), key(se)].includes(key(w.ensure())));
    assert.equal(w.c._biomeExitTier, tier2 ? "tier2" : "tier1");
  }
  const mixed = world();
  mixed.c.biomeExitMacroHeading = east;
  mixed.c.biomeExitBannedDirs = bans([east]);
  mixed.terrain.set(pos(2, 2).toString(), "lava");
  assert.deepEqual(mixed.ensure(), ne, "tier 1 beats tier 2 within the cone");
  const w = world();
  w.c.biomeExitMacroHeading = east;
  w.c.biomeExitBannedDirs = bans([east, ne, se]);
  assert.equal(w.ensure().dx, 0);
  w.c.biomeExitBannedDirs = bans([east, ne, se, north, south]);
  assert.equal(w.ensure().dx, -1);
  w.c.biomeExitBannedDirs.delete(key(east));
  assert.deepEqual(w.ensure(), east, "release locked rear reserve");
}
function rejectedRay(cause, cached) {
  const w = world([[52, 0], [-64, 0]]), { c } = w;
  if (cached) assert.deepEqual(w.ensure(), east);
  if (cause === "ban") api.banBiomeExitDir(c, east, T);
  if (cause === "exhausted") c.biomeExitExhaustedHeadings = { "1,0": T + 600_000 };
  if (cause === "lava") w.terrain.set(pos(1).toString(), "lava");
  if (cause === "8/8") c.biomeExitBannedDirs = bans(dirs);
  const pick = w.ensure(api, 1), expected = cause === "8/8" ? null : west;
  assert.deepEqual([c._farBiomeHint, pick], [expected, expected]);
  if (expected) assert.deepEqual(c.biomeExitMacroHeading, expected);
}
// Collect independent counterexamples even if the first scenario already rejects the patch.
async function probe(failures, label, check) {
  try { await check(); } catch (e) {
    if (!(e instanceof assert.AssertionError)) throw e;
    failures.push(label + " | " + e.message);
  }
}
function checkFailures(failures) { if (failures.length) assert.fail(failures.join("\n")); }
function heading(mod = api) {
  const w = world();
  w.c.biomeExitMacroHeading = east;
  assert.deepEqual(w.ensure(mod), east);
  assert.equal(w.c.biomeExitHeadingStartedAt, T);
  return w;
}
function rotation(w, reason, ms, count = 1, mod = api) {
  const { c, logs, bot } = w;
  Object.assign(c, { biomeMarchCarveStalls: 3, biomeMarchNoProgressTicks: 5, biomeMarchBestProj: 19 });
  const d = w.ensure(mod, ms);
  assert.ok(d && d.dx <= 0, "macro rotated away from east");
  assert.deepEqual(c.biomeExitMacroHeading, d);
  assert.deepEqual(c.biomeExitOrigin, { ...bot.entity.position });
  assert.deepEqual([c.biomeMarchCarveStalls, c.biomeMarchNoProgressTicks, c.biomeMarchBestProj,
    c.biomeExitHeadingBans, c.biomeExitHeadingProgressAt, c.biomeExitHeadingStartedAt], [0,0,null,0,T+ms,T+ms]);
  if (count) assert.equal(c.biomeExitExhaustedHeadings["1,0"], T + ms + 600_000);
  assert.deepEqual(logs.filter(l => l.includes("macro-rotate")), [
    "[nether-route] biome-exit macro-rotate from=1,0 to=" + key(d) + " reason=" + reason + " exhausted=" + count + "/8"
  ]);
  return d;
}
function stall(mod) {
  const w = heading(mod);
  w.bot.entity.position = pos(15);
  w.ensure(mod, 100_000);
  assert.equal(w.c.biomeExitHeadingProgressAt, T + 100_000);
  assert.deepEqual(w.ensure(mod, 155_000), east);
  const d = rotation(w, "stall", 255_000, 1, mod);
  assert.ok(d.dx / Math.hypot(d.dx, d.dz) <= -0.5);
}
function macroChecks() {
  stall(api);
  const deep = heading();
  deep.bot.entity.position = pos(11);
  deep.ensure(api, 90_000);
  assert.equal(deep.c.biomeExitHeadingProgressAt, T);
  deep.bot.entity.position = pos(12);
  assert.deepEqual(deep.ensure(api, 105_000), east);
  assert.equal(deep.c.biomeExitHeadingProgressAt, T + 105_000);
  rotation(deep, "deep", 215_000);
  const many = heading();
  for (const d of [east, se, ne, sw, nw, north]) api.banBiomeExitDir(many.c, d, T + 30_000);
  for (const t of [30_000, 59_999]) {
    many.ensure(api, t);
    assert.deepEqual(many.c.biomeExitMacroHeading, east);
    assert.equal(many.c.biomeExitHeadingBans, 6);
  }
  rotation(many, "bans", 65_000);
  const w = heading(), { c } = w;
  c.biomeExitExhaustedHeadings = { "-1,0": T + 600_000, "0,1": T + 150_000, "1,1": T + 1 };
  assert.deepEqual(w.ensure(api, 149_999), east);
  assert.equal(rotation(w, "stall", 150_000, 2).dx, 0, "avoid both neighbours of exhausted west");
  const memory = { "-1,0": T + 600_000, "1,0": T + 750_000 };
  assert.deepEqual(c.biomeExitExhaustedHeadings, memory);
  w.ensure(api, 151_000, "soul_sand_valley");
  assert.deepEqual(c.biomeExitExhaustedHeadings, memory);
  api.resetBiomeExitCourse(c);
  assert.deepEqual(c.biomeExitExhaustedHeadings, {});
  for (const field of ["MacroHeading","MacroOrigin","Dir","Origin","HeadingBestProj"]) assert.equal(c["biomeExit"+field], null);
  for (const field of ["HeadingStartedAt","HeadingProgressAt","HeadingBans"]) assert.equal(c["biomeExit"+field], 0);
  assert.deepEqual([c._farBiomeCache, c._farBiomeHint], [null, null]);
  const all = heading();
  all.c.biomeExitExhaustedHeadings = Object.fromEntries(dirs.map(d => [key(d), T + 600_000]));
  rotation(all, "stall", 150_000, 0);
  assert.deepEqual(all.c.biomeExitExhaustedHeadings, {});
  const stop = heading();
  for (const d of dirs) api.banBiomeExitDir(stop.c, d, T + 299_000);
  assert.equal(stop.ensure(api, 300_000), null);
  assert.deepEqual(stop.c.biomeExitMacroHeading, east);
  assert.ok(!stop.logs.some(l => l.includes("macro-rotate")));
}

// Substitute only the initiating carve result and action I/O. Run both real scoutStep paths,
// the cluster tracker, dry BFS, terrain filters, goto budget and course updates unchanged.
function loadTravel(code) {
  code = mutate(code, "import { executeAction }", "import { executeAction as realAction }");
  code = mutate(code, "directCarveReady, directCarveStep,", "directCarveReady, directCarveStep as realCarve,");
  code = mutate(code, "const deadline = Date.now() + 40, gb0", "bot.dry++; const deadline = Date.now() + 40, gb0");
  return loadModule(code + [
    "let time = 0; const Date = { now: () => time };",
    "export const clock = value => time = value;",
    "const executeAction = (bot, action) => bot.action(action);",
    "const directCarveStep = (bot, state, course, opts) => bot.trigger(opts);",
    "export { biomeSpireEscape };"
  ].join("\n"), "qa-travel.js");
}
const route = await loadTravel(travel);
function arena(mod, terrain = "dry") {
  let now = T;
  const start = pos(0.5, 0.5), bot = emitter(start), gotos = [], carves = [], logs = [];
  const c = { biomeExitDir: west, biomeExitMacroHeading: south, slot: 0, ring: 0 };
  const ctx = { state: { course: c }, gotoBudget: { count: 0, max: 4 }, log: msg => logs.push(msg) };
  bot.dry = 0;
  bot.world = { getColumnAt: p => terrain === "unloaded" && Math.hypot(p.x, p.z) >= 3 ? null : {} };
  bot.blockAt = p => {
    if (terrain === "slow") mod.clock(++now);
    const r = Math.hypot(p.x, p.z), floor = p.y < Y;
    let name = floor || p.y >= Y + 3 ? "basalt" : "air";
    if (r >= 3 && floor && (terrain === "abyss" || (terrain === "needle" && !(p.x === 3 && !p.z)))) name = "air";
    if (terrain === "lava" && r >= 3 && p.y === Y) name = "lava";
    return block(p, name);
  };
  bot.action = async action => {
    gotos.push({ action, from: bot.entity.position, digging: bot.pathfinder.movements.canDig });
    if (terrain === "refuse") return { ok: false };
    bot.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true };
  };
  async function step(pf, cause, ms = 0) {
    mod.clock(now = T + ms);
    c.pfTimeoutStreak = pf ? [now - 100, now - 50] : [];
    Object.assign(c, { biomeMarchBestProj: 0, biomeMarchNoProgressTicks: 1, _biomeMarchAt: now,
      biomeExitOrigin: { ...bot.entity.position }, biomeMarchOriginKey: undefined });
    bot.trigger = async ({ preferredDir: d, mode }) => {
      carves.push({ mode, pf: c.pfTimeoutStreak.length, dry: bot.dry });
      if (cause === "hazard") return { acted: false, reason: "direct-carve-no-safe-dir" };
      const dir = cause === "neutral" ? d : d.dx === 0 ? east : { dx: -d.dx, dz: 0 };
      if (cause === "step") bot.entity.position = bot.entity.position.offset(dir.dx, 0, dir.dz);
      return { acted: true, dug: 1, stepped: cause === "step", dir };
    };
    return mod.scoutStep(bot, ctx, { label: "biome-exit", key: "course", radius: 5 });
  }
  async function escape() {
    mod.clock(now = T);
    c._bridgeCluster = { x: start.x, z: start.z, count: 1, at: T };
    c._biomeExitBanCause = "bridge";
    return mod.biomeSpireEscape(bot, ctx, c, start, T, "biome-exit");
  }
  return { c, ctx, bot, gotos, carves, logs, step, escape, elapsed: () => now - T };
}
async function firstBan(mod, pf) {
  const w = arena(mod);
  await w.step(pf, "bridge");
  assert.deepEqual([...w.c.biomeExitBannedDirs], [["-1,0", T + 180_000]]);
  assert.equal(w.c._bridgeCluster?.count, 1);
  assert.deepEqual([w.bot.dry, w.gotos.length], [0,0]);
  assert.ok(w.logs.some(l => l.includes("cause=bridge bans=1/8")));
  return w;
}
async function cascade(mod, pf, cause) {
  const w = await firstBan(mod, pf), { bot, c, gotos, ctx, carves } = w;
  if (cause === "bridge") {
    const saved = { ...c._bridgeCluster };
    await w.step(pf, "neutral", 1000);
    assert.deepEqual(c._bridgeCluster, saved);
    bot.entity.position = bot.entity.position.offset(6, 0, 0);
  }
  const result = await w.step(pf, cause, 60_000);
  assert.equal(result.reason, "biome-exit-spire-escape", "second local ban triggers escape");
  assert.equal(result.status, "acted");
  assert.equal(c._biomeExitBanCause, cause === "step" ? "bridge" : cause);
  assert.equal([...c.biomeExitBannedDirs.values()].filter(t => t > T + 60_000).length, 2);
  assert.equal(c._bridgeCluster, null);
  assert.equal(carves.length, cause === "bridge" ? 3 : 2);
  assert.ok(carves.every(e => e.mode === "biome" && e.pf === (pf ? 2 : 0) && e.dry === 0));
  assert.deepEqual([bot.dry, gotos.length, ctx.gotoBudget.count], [1,1,1]);
  const { action, from, digging } = gotos[0];
  assert.deepEqual([action.type, action.allowWet, digging, action.y], ["goto", false, false, Y]);
  assert.ok(distance(action, from) >= 3, "dry target " + distance(action, from) + "m from post-carve position");
  assert.ok(distance(bot.entity.position, from) >= 3);
  return { ...w, result };
}
async function afterHazard(pf) {
  const w = await cascade(route, pf, "hazard");
  route.clock(T + 61_000);
  w.ctx.gotoBudget = { count: 0, max: 2 };
  const stale = w.c.pfTimeoutStreak.length;
  const next = await route.scoutStep(w.bot, w.ctx, { label: "biome-exit", key: "course", radius: 5 });
  assert.deepEqual([stale, w.carves.length, w.c.biomeExitBannedDirs.size, next.status], [0, 2, 2, "acted"],
    "fresh dry corridor after escape, stale timeouts=" + stale + ", carves=" + w.carves.length +
    ", bans=" + w.c.biomeExitBannedDirs.size + ", next=" + next.reason);
}
async function clusterLimits() {
  for (const [meters, ms] of [[8, 1000], [0, 65_000]]) {
    const w = await firstBan(route, true);
    w.bot.entity.position = w.bot.entity.position.offset(meters, 0, 0);
    await w.step(true, "bridge", ms);
    assert.deepEqual(w.c._bridgeCluster, { x: 0.5 + meters, z: 0.5, at: T + ms, count: 1 });
    assert.deepEqual([w.bot.dry, w.gotos.length], [0,0]);
    api.resetBiomeExitCourse(w.c);
    assert.equal(w.c._bridgeCluster, null);
  }
  const w = await firstBan(route, false);
  for (const d of dirs) if (key(d) !== key(w.c.biomeExitDir) && d !== west) api.banBiomeExitDir(w.c, d, T);
  assert.equal(w.c.biomeExitBannedDirs.size, 7);
  await w.step(false, "bridge", 1000);
  assert.equal(w.c.biomeExitBannedDirs.size, 8);
  assert.equal((await w.step(false, "bridge", 2000)).reason, "biome-exit-all-banned");
  assert.deepEqual([w.bot.dry, w.gotos.length, w.carves.length], [0,0,2]);
}
async function crossesBoundary(pf) {
  const w = await firstBan(route, pf);
  w.bot.entity.position = w.bot.entity.position.offset(6, 0, 0);
  await w.step(pf, "step", 1000);
  // The bridge step took the bot from 6 m to 7 m before the second ban was issued.
  assert.deepEqual([w.bot.dry, w.gotos.length, w.c._bridgeCluster?.count], [0, 0, 1],
    "ban at 7m triggered " + w.bot.dry + " escapes and " + w.gotos.length + " gotos");
  assert.equal(w.c._bridgeCluster.x, 7.5);
}
async function dryGuard(kind) {
  const w = arena(route, kind), cap = kind === "spent" || kind === "refuse" ? 2 : 0;
  if (kind === "needle") {
    const bfs = route.scoutDryBfs(w.bot, w.bot.entity.position, pos(3), 256);
    assert.ok(bfs.reached, "needle is reachable, but must be rejected as a destination");
  }
  if (kind === "spent") w.ctx.gotoBudget.count = 2;
  assert.equal(await w.escape(), null, kind);
  assert.deepEqual([w.bot.dry, w.gotos.length, w.ctx.gotoBudget.count, w.carves.length],
    [1, kind === "refuse" ? 2 : 0, cap, 0], kind);
  if (kind === "slow") assert.ok(w.elapsed() >= 40 && w.elapsed() <= 50, "1ms per block, took " + w.elapsed());
}

const imports = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
function checkDag() {
  assert.deepEqual(imports(compass), ["vec3", "../../planner/snapshot.js"]);
  assert.doesNotMatch(compass, /pathfinder|goals|scoutGoto/i);
  const files = readdirSync(nether).filter(f => f.endsWith(".js"));
  const seen = new Set(), cycles = [], stack = [];
  function visit(file) {
    if (stack.includes(file)) return cycles.push([...stack, file]);
    if (seen.has(file)) return;
    stack.push(file);
    for (const spec of imports(read(new URL(file, nether)))) {
      if (!spec.startsWith(".")) continue;
      const url = new URL(spec, nether).href;
      const next = files.find(f => new URL(f, nether).href === url);
      if (next) visit(next);
    }
    stack.pop();
    seen.add(file);
  }
  assert.ok(files.includes("biome-exit.js") && files.includes("travel.js"));
  files.forEach(visit);
  assert.deepEqual(cycles, []);
}
function diff(...args) {
  const refs = args.filter(a => !a.startsWith("-")).slice(0, 2);
  assert.ok(["dbe6cc1", "875ed33"].includes(refs[0]) && refs[1] === "9500ee0");
  return execFileSync("git", ["diff", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const stats = diff("--numstat", "dbe6cc1", "9500ee0", "--", "agent/src/");
  assert.deepEqual(stats.trim().split("\n").map(row => row.split("\t")[2]),
    ["agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/travel.js"]);
  const frozen = ["progression","selftest","insurance"].map(f => ":(glob)agent/src/**/" + f + ".js");
  assert.equal(diff("dbe6cc1", "9500ee0", "--", "agent/test/", ...frozen), "");
  assert.equal(diff("875ed33", "9500ee0", "--", ...frozen), "");
  const added = diff("dbe6cc1", "9500ee0").split("\n").filter(l => /^\+[^+]/.test(l)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-19,50,-105|13,49,-91|4,54,-67|-(?:56|67|23)\b/);
  assert.doesNotMatch(added, /\bwest\b|(?:\.?\bdx|\.x)\s*(?:===?|<=?)\s*-(?:1|0)\b/i);
  assert.equal(compass.split("\n").length - 1, 148);
  assert.ok(compass.split("\n").length - 1 <= 160);
  assert.equal(travel.split("\n").length - 1, 496);
}
function locate(name) {
  const file = [nether, src, new URL("stages/", src), new URL("combat/", src)]
    .map(base => new URL(name + ".js", base)).find(existsSync);
  assert.ok(file, name);
  return file;
}
async function frozenPins() {
  const pins = { "direct-carve": 180, barter: 377, "cavern-escape": 196, "gold-route": 199,
    "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348, "combat-reflex": 1386 };
  for (const [name, lines] of Object.entries(pins)) {
    const output = execFileSync("wc", ["-l", fileURLToPath(locate(name))], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    assert.equal(Number(output.trim().split(/\s+/)[0]), lines, name);
  }
  const { CombatReflex } = await import(locate("combat-reflex"));
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"),
    "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
}
function hygiene() {
  const self = read(new URL(import.meta.url));
  assert.ok(self.split("\n").length - 1 <= 500 && self.endsWith("\n"));
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const forbidden of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(forbidden));
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
}

describe("m2s-18 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] loaded rays, cache, hazard and ban revalidation, cone tiers", async () => {
    const failures = [];
    await probe(failures, "rays", checkRays);
    await probe(failures, "cone", checkCone);
    for (const cached of [false, true]) for (const cause of ["ban", "exhausted", "lava", "8/8"]) {
      await probe(failures, (cached ? "cached " : "fresh ") + cause, () => rejectedRay(cause, cached));
    }
    checkFailures(failures);
  });
  it("[QA-2] rotation thresholds, progress, expired and exhausted sectors, stop and reset", macroChecks);
  it("[QA-3] pre-stop bridge and hazard clusters, dry retreat and hard bounds", async () => {
    const failures = [];
    for (const pf of [false, true]) for (const cause of ["bridge", "hazard", "step"]) {
      await probe(failures, (pf ? "timeout " : "escalate ") + cause,
        () => cause === "hazard" ? afterHazard(pf) : cascade(route, pf, cause));
    }
    await probe(failures, "cluster limits", clusterLimits);
    for (const pf of [false, true]) await probe(failures, pf ? "timeout 7m" : "escalate 7m", () => crossesBoundary(pf));
    await probe(failures, "literal action flag", async () => {
      const { result } = await cascade(route, false, "bridge");
      assert.equal(result.acted, true, "status=" + result.status + ", acted=" + result.acted);
    });
    for (const kind of ["unloaded","abyss","needle","lava","spent","refuse","slow"]) {
      await probe(failures, kind, () => dryGuard(kind));
    }
    checkFailures(failures);
  });
  it("[QA-4] three independent live passes and assertion-specific mutant failures", async () => {
    loadedRay(api, north, 64);
    const blind = await loadCompass(mutate(compass, "const farHint = farPiglinBiomeRay(bot, me, course, now)", "const farHint = null"));
    assert.throws(() => loadedRay(blind, north, 64), { code: "ERR_ASSERTION", message: /loaded far ray/ });
    stall(api);
    const fixed = await loadCompass(mutate(compass, "if (macro && !farHint &&", "if (false && macro && !farHint &&"));
    assert.throws(() => stall(fixed), { code: "ERR_ASSERTION", message: /macro rotated away/ });
    await cascade(route, true, "bridge");
    const stuck = await loadTravel(mutate(travel, "if (cl.count < 2 ||", "if (true || cl.count < 2 ||"));
    await assert.rejects(cascade(stuck, true, "bridge"), { code: "ERR_ASSERTION", message: /second local ban/ });
  });
  it("[QA-5] fixed ranges, line pins, dependency graph, prototype and test hygiene", async () => {
    pinned();
    checkDag();
    hygiene();
    await frozenPins();
  });
});
