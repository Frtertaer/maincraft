import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const rootUrl = new URL("../../", import.meta.url);
const rootDir = fileURLToPath(rootUrl);
const owUrl = new URL("agent/src/stages/overworld/", rootUrl);
const owDir = fileURLToPath(owUrl);
const portalPath = path.join(owDir, "portal.js");
const portalDir = path.join(owDir, "portal");
const lavaScanPath = path.join(portalDir, "lava-scan.js");
const framePath = path.join(portalDir, "frame.js");
const commonPath = path.join(portalDir, "common.js");
const livePortalFiles = [portalPath, ...readdirSync(portalDir).sort().map(f => path.join(portalDir, f))];
const auditedPaths = [
  ...livePortalFiles,
  path.join(owDir, "lava-mold.js"), path.join(owDir, "speedrun-cast.js"),
  path.join(owDir, "shoreline.js"), path.join(owDir, "ascent.js"),
  fileURLToPath(new URL("agent/src/stages/nether/equipment.js", rootUrl)),
  fileURLToPath(new URL("agent/src/planner/goal-planner.js", rootUrl)),
];
const baseCommit = "1878864", tipCommit = "53acfd7";
const eq = assert.deepStrictEqual, ok = assert.ok;
const countLines = source => source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
const readText = file => readFileSync(file, "utf8");
const git = (...args) => execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const baselinePortal = () => git("show", `${baseCommit}:agent/src/stages/overworld/portal.js`);

function exportNames(source) {
  const names = [];
  for (const m of source.matchAll(/^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
  for (const m of source.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop().trim();
      if (name) names.push(name);
    }
  }
  return names;
}

function facadeIssues(source, expected) {
  const names = exportNames(source), dupes = names.filter((name, i) => names.indexOf(name) !== i), issues = [];
  if (dupes.length) issues.push("duplicate:" + [...new Set(dupes)].join(","));
  if (JSON.stringify([...names].sort()) !== JSON.stringify([...expected].sort())) issues.push("exports:" + names.length);
  return issues;
}

function extractFunction(source, name) {
  const head = new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b`, "m").exec(source);
  if (!head) return null;
  let i = head.index + head[0].length;
  while (i < source.length && source[i] !== "(") i += 1;
  let paren = 0;
  for (; i < source.length; i += 1) {
    if (source[i] === "(") paren += 1;
    else if (source[i] === ")") { paren -= 1; if (paren === 0) { i += 1; break; } }
  }
  while (i < source.length && source[i] !== "{") i += 1;
  let depth = 0;
  for (; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") { depth -= 1; if (depth === 0) { i += 1; break; } }
  }
  return source.slice(head.index, i).replace(/^export\s+/, "");
}

function relativeEdges(source) {
  const specs = [];
  const collect = line => {
    const m = line.match(/\bfrom\s*["']([^"']+)["']/) || line.match(/^import\s*["']([^"']+)["']/);
    if (m && m[1].startsWith(".")) specs.push(m[1]);
  };
  let pending = null;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (pending) {
      pending += " " + line;
      if (/from\s*["'][^"']+["']\s*;?$/.test(line)) { collect(pending); pending = null; }
      continue;
    }
    if (/^import\b/.test(line) && !/^import\s*\(/.test(line)) {
      if (/from\s*["'][^"']+["']/.test(line) || /^import\s*["'][^"']+["']/.test(line)) collect(line);
      else pending = line;
    } else if (/^export\b/.test(line) && /\bfrom\b/.test(line)) {
      if (/from\s*["'][^"']+["']/.test(line)) collect(line);
      else pending = line;
    }
  }
  return [...new Set(specs)];
}

function buildGraph(contents) {
  const graph = {}, broken = [], cycles = [], state = {};
  for (const [file, source] of Object.entries(contents)) {
    graph[file] = relativeEdges(source).map(spec => path.resolve(path.dirname(file), spec));
    for (const dep of graph[file]) if (!existsSync(dep)) broken.push([file, dep]);
  }
  const visit = (u, stack) => {
    state[u] = 1;
    for (const v of graph[u] || []) {
      if (state[v] === 1) cycles.push([...stack, v]);
      else if (!state[v]) visit(v, [...stack, v]);
    }
    state[u] = 2;
  };
  for (const file of Object.keys(contents)) if (!state[file]) visit(file, [file]);
  const moduleFacade = Object.keys(contents).filter(file => path.dirname(file) === portalDir && (graph[file] || []).includes(portalPath));
  return { cycles, moduleFacade, broken };
}

function dagIssues(contents) {
  const g = buildGraph(contents);
  return [...g.cycles.map(c => c.join(">")), ...g.moduleFacade.map(f => "facade:" + f), ...g.broken.map(([f, d]) => "broken:" + f + ":" + d)];
}

const SCANNER_SPEC = {
  lavaStateCache: "weakmap", transparentIdCache: "weakmap", skyProbe: "object", skyLocalTicks: "let",
  lavaScans: "weakmap", lavaStateScans: "weakmap", chunkRevisionState: "weakmap", LAVA_CLUSTER_OFFSETS: "array",
};

function scannerIssues(contents) {
  const issues = [], files = Object.keys(contents);
  for (const [name, kind] of Object.entries(SCANNER_SPEC)) {
    const re = new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${name}\\b`, "gm");
    const hits = files.map(file => [file, (contents[file].match(re) || []).length]).filter(([, n]) => n);
    if (hits.length !== 1 || hits[0][0] !== lavaScanPath || hits[0][1] !== 1) {
      issues.push(`${name}:${hits.map(([f, n]) => path.basename(f) + ":" + n).join(",") || "missing"}`);
      continue;
    }
    const src = contents[lavaScanPath];
    if (kind === "weakmap" && !new RegExp(`^(?:export\\s+)?const\\s+${name}\\s*=\\s*new\\s+WeakMap\\(\\)`, "m").test(src)) issues.push(name + ":weakmap");
    if (kind === "let" && !new RegExp(`^(?:export\\s+)?let\\s+${name}\\s*=\\s*0`, "m").test(src)) issues.push(name + ":let");
    if (kind === "object" && !/^export const skyProbe = \{ x: 0, y: 0, z: 0 \};/m.test(src)) issues.push("skyProbe:object");
    if (kind === "array" && !/^export const LAVA_CLUSTER_OFFSETS = \[\];/m.test(src)) issues.push("LAVA_CLUSTER_OFFSETS:array");
  }
  const cacheRe = /^(?:export\s+)?(?:const|let|var)\s+portalStateCache\b/gm;
  const cacheHits = files.map(file => [file, (contents[file].match(cacheRe) || []).length]).filter(([, n]) => n);
  if (cacheHits.length !== 1 || cacheHits[0][0] !== framePath || cacheHits[0][1] !== 1
    || !/^(?:export\s+)?const\s+portalStateCache\s*=\s*new\s+WeakMap\(\)/m.test(contents[framePath])) issues.push("portalStateCache:ownership");
  return issues;
}

function rewriteSpecifiers(source, baseUrl) {
  return source.replace(/(from\s*["'])(\.[^"']+)(["'])/g, (m, a, spec, c) => a + new URL(spec, baseUrl).href + c);
}

async function loadPortalVariant(source) {
  const dir = mkdtempSync(path.join(tmpdir(), "m2rcore2-qa-"));
  const file = path.join(dir, "portal.mjs");
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), path.join(dir, "node_modules"), "dir");
  writeFileSync(file, rewriteSpecifiers(source, new URL("portal.js", owUrl).href));
  try { return await import(pathToFileURL(file).href); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

function flatBot(extra = {}) {
  return {
    entity: { position: new Vec3(4.5, 64, 4.5), onGround: true, yaw: 0, pitch: 0 },
    health: 20, entities: {}, inventory: { items: () => [], slots: [] }, currentWindow: null,
    registry: {
      blocksByName: {
        nether_portal: { name: "nether_portal", minStateId: 100, maxStateId: 102 },
        lava: { name: "lava", minStateId: 10, maxStateId: 12, defaultState: 10 },
        air: { name: "air", minStateId: 0, maxStateId: 0 },
      },
      blocksByStateId: {},
    },
    world: { getColumn: () => null, on() {}, removeListener() {} },
    blockAt(p) {
      const y = Math.floor(p.y);
      if (y < 64) return { name: "stone", boundingBox: "block", position: p, waterlogged: false };
      return { name: "air", boundingBox: "empty", position: p, skyLight: 15, waterlogged: false };
    },
    ...extra,
  };
}

function lavaBot() {
  const section = { palette: [0, 10], get(cell) { return cell.x === 4 && cell.y === 15 && cell.z === 4 ? 10 : 0; } };
  const sections = Array(24).fill(null);
  sections[3] = section;
  const column = { minY: 0, worldHeight: 384, sections, getBlockStateId(p) { return p.x === 4 && p.y === 63 && p.z === 4 ? 10 : 0; } };
  return flatBot({ world: { getColumn(cx, cz) { return cx === 0 && cz === 0 ? column : null; }, on() {}, removeListener() {} } });
}

const HOOKS = "portalCourse, scoutPathUnsafe, scoutPathCellBad, pocketBanned, hopAreaBanned, scoutHopBanned, dryScoutCell, fanHop, beaconHop, banBeaconEverywhere, beaconProximityBan, beaconKeyBanned, beaconRelaxSince, keepBeaconSince, FAR_LAVA_SCAN_STEP_BUDGET_MS, shoreLakeWithin80, nearestDryScoutCell, scoutBearingTowards, spendGotoBudget, SCOUT_PROGRESS_MIN, SCOUT_GOTO_RANGE_FLAT, pitEscapeStep, pitTrapped, findDryPitRim, PIT_BLOCKS, columnSkyOpen, darkSkySection, columnHasLight, lavaPoolNear, banPool, handleMoldOutcome, runLavaMold, poolBanNear, scoutGoto, footingSafe, tryLavaCast, withSafeScoutMovements, scoutStartStraddleSafe, shoreUnderSky, poolMirrorUnderSky, poolMirrorAnyUnderSky, seekLavaStep".split(", ");

describe("m2r-core-2-qa offline adversarial checks", () => {
  const warnings = [], onWarn = w => warnings.push(w.message);
  before(() => process.on("warning", onWarn));
  after(() => process.off("warning", onWarn));

  test("[QA-1] six submodules, unified scanner state and local executeSpeedrunCastStep", async () => {
    const liveMap = Object.fromEntries(livePortalFiles.map(f => [f, readText(f)]));
    eq(scannerIssues(liveMap), []);
    const portal = await import(new URL("portal.js", owUrl));
    const lava = await import(new URL("portal/lava-scan.js", owUrl));
    const frame = await import(new URL("portal/frame.js", owUrl));
    const mold = await import(new URL("portal/mold.js", owUrl));
    for (const sub of ["common", "frame", "mold", "ascent", "scout-sweep", "lava-scan"]) {
      const mod = await import(new URL(`portal/${sub}.js`, owUrl));
      ok(Object.keys(mod).length > 0, sub);
    }
    eq(portal.lavaScanDiagnostics, lava.lavaScanDiagnostics);
    const me = { x: 4, y: 64, z: 4 };
    const botA = lavaBot();
    eq(portal.lavaScanDiagnostics(botA), null);
    let resA = portal.farSurfaceLavaBeacons(botA, me, {});
    for (let pass = 0; !resA.complete && pass < 4; pass += 1) resA = portal.farSurfaceLavaBeacons(botA, me, {});
    ok(resA && resA.complete === true);
    const diagA = portal.lavaScanDiagnostics(botA);
    ok(diagA && diagA.count === 1 && diagA.touched === 1, JSON.stringify(diagA));
    eq(portal.lavaScanDiagnostics(botA), lava.lavaScanDiagnostics(botA));
    ok(diagA.fidx >= 1 && diagA.phase === "done", JSON.stringify(diagA));
    ok(lava.lavaScans.get(botA) && lava.chunkRevisionState.get(botA));
    ok(Number.isInteger(lava.skyLocalTicks) && lava.skyLocalTicks > 0);
    const botB = lavaBot(), stateB = {};
    const resB = portal.farLavaBeacon(botB, stateB, me);
    ok(resB === null || typeof resB === "object");
    ok(lava.lavaScans.get(botB));
    eq(lava.lavaScans.get(botB), lava.lavaStateScans.get(stateB));
    ok(lava.chunkRevisionState.get(botB));
    const diagB = portal.lavaScanDiagnostics(botB);
    ok(diagB && diagB.count === 1 && diagB.touched === 1, JSON.stringify(diagB));
    ok(lava.skyLocalTicks > 0);

    const bot = flatBot();
    const frameEval = portal.evaluateFrameSite(bot, { x: 0, y: 64, z: 0 }, "x", { x: 0, y: 65, z: 0 });
    ok(frameEval.viable === true && frameEval.ringOpen > 0);
    const kit = portal.castKitStatus(bot);
    eq(kit.ready, false);
    ok(kit.missing.includes("water_bucket"));
    ok(frame.portalStateCache instanceof WeakMap);
    frame.portalPositions(bot);
    eq(frame.portalStateCache.get(bot.registry)?.size, 3);
    eq(portal.moldSnapshot(null), null);
    const liveMold = { _lavaMold: { i: 2, wet: [1], pit: [4], ox: 8 } };
    const snap = portal.moldSnapshot(mold.activeMold(liveMold));
    eq([snap.i, snap.wet, snap.pit, snap.ox], [2, 1, 1, 8]);
    const read = (x, y, z) => ({ name: y < 64 ? "stone" : "air", solid: y < 64, block: { skyLight: 15, waterlogged: false } });
    const dir = portal.chooseAscentTrajectoryDir(read, { x: 0, y: 64, z: 0 });
    eq([dir.dir, dir.dry, dir.wet], [0, 5, 0]);
    ok(portal.scoutThreatNeedsRetreat(bot, { inWater: true, dy: 0, d: 5, position: { x: 0, y: 64, z: 0 } }));
    eq(portal.scoutThreatNeedsRetreat(bot, { inWater: false, dy: 0, d: 5, position: { x: 0, y: 64, z: 0 } }), false);
    const course = { origin: { x: 4, y: 64, z: 4 }, sweep: {}, sweepFailed: {}, sweepDeferred: {}, sweepWater: {}, sweepWaterFails: {}, terrainBlocked: {}, boomerangs: {}, sweepTarget: null, cover: {} };
    eq(portal.baseSweepPending(course, Date.now()), true);
    const target = portal.sweepTargetFor(bot, course, { x: 4, y: 64, z: 4 });
    ok(target && Number.isInteger(target.bearing) && Number.isInteger(target.ring));
    eq(portal.skyExit(bot, { x: 4, y: 64, z: 4 }), true);
    eq(portal.needsSurfaceAscent(bot, { x: 4, y: 64, z: 4 }), false);
    eq(portal.skyExit(bot, { x: 4, y: 50, z: 4 }), false);
    eq(portal.needsSurfaceAscent(bot, { x: 4, y: 50, z: 4 }), true);
    const goalPlanner = readText(fileURLToPath(new URL("agent/src/planner/goal-planner.js", rootUrl)));
    assert.match(goalPlanner, /import \{ createOverworldPortalStage \} from "\.\.\/stages\/overworld\/portal\.js";/);
    const stage = portal.createOverworldPortalStage();
    eq(stage.id, "overworld.portal");
    eq(typeof stage.canRun, "function");
    const equipment = await import(new URL("agent/src/stages/nether/equipment.js", rootUrl));
    eq(await equipment.supplySkyOpen(bot), true);
    eq(typeof portal.skyExit, "function");
    eq(typeof portal.ascendToSurface, "function");

    const src = readText(portalPath);
    const importLine = 'import { executeSpeedrunCastStep } from "./speedrun-cast.js";';
    ok(src.includes(importLine));
    const stub = 'const executeSpeedrunCastStep = (...args) => { globalThis.__m2rcore2QaCalls = (globalThis.__m2rcore2QaCalls || 0) + 1; return { cooled: true, reason: "speedrun-cool", qaArgs: args.length }; };';
    delete globalThis.__m2rcore2QaCalls;
    const variant = await loadPortalVariant(src.replace(importLine, stub) + "\nexport { tryLavaCast };\n");
    try {
      const ctx = { state: { _speedrunCast: { site: { key: "qa-site", oy: 64, ox: 4, oz: 4 }, poolKey: "qa-pool", sources: [] } }, log: () => {} };
      const out = await variant.tryLavaCast(bot, ctx, { key: "qa-pool", pos: { x: 4, y: 63, z: 4 }, sources: [] });
      eq(globalThis.__m2rcore2QaCalls, 1);
      eq([out.cooled, out.reason, out.qaArgs], [true, "speedrun-cool", 6]);
    } finally { delete globalThis.__m2rcore2QaCalls; }
  });

  test("[QA-2] exact facade, 42 hook appends, anchor constants and 10 protected bodies", async () => {
    const basePortal = baselinePortal();
    const baseNames = exportNames(basePortal);
    eq(baseNames.length, 20);
    const portal = await import(new URL("portal.js", owUrl));
    const liveNames = Object.keys(portal).sort();
    eq(liveNames, [...baseNames].sort());
    for (const name of liveNames) eq(typeof portal[name], name === "PORTAL_ENTRY_BUDGET_MS" ? "number" : "function", name);
    eq(HOOKS.filter(name => name in portal), []);
    const liveSrc = readText(portalPath);
    const hooked = await loadPortalVariant(liveSrc + `\nexport { ${HOOKS.join(", ")} };\n`);
    for (const name of HOOKS) { ok(name in hooked, name); ok(hooked[name] !== undefined, name); }
    const anchorLines = [
      "const SCOUT_STEP_MIN = 14;",
      "const SCOUT_STEP_MAX = 18;",
      "const SCOUT_COMPACT_STEPS = [10, 9, 8];",
      "const SCOUT_COMPACT_TIMEOUT_MS = 3000;",
      "const SCOUT_TIMEOUT_MS = 4500, SCOUT_TERRAIN_TTL_MS = 180000, SCOUT_TERRAIN_FAIL_LIMIT = 2, SCOUT_RECENT_TIMEOUT_MS = 20000, SCOUT_GOTO_RANGE_FLAT = 2.5, SCOUT_GOTO_RANGE_HILL = 2.0;",
      "const SCOUT_APPROACH_MAX = 12;",
      "const SCOUT_APPROACH_HANDOFF = 20;",
      "const SCOUT_RETREAT_TIMEOUT_MS = 4500;",
      "const FAR_LAVA_FAIL_LIMIT = 3;",
      "const SCOUT_FLANK_SECTOR_LIMIT = 3;",
    ];
    const liveLines = new Set(liveSrc.split("\n"));
    for (const line of anchorLines) ok(liveLines.has(line), line);
    const anchorNames = ["SCOUT_STEP_MIN", "SCOUT_STEP_MAX", "SCOUT_COMPACT_STEPS", "SCOUT_COMPACT_TIMEOUT_MS", "SCOUT_TIMEOUT_MS", "SCOUT_TERRAIN_TTL_MS", "SCOUT_TERRAIN_FAIL_LIMIT", "SCOUT_RECENT_TIMEOUT_MS", "SCOUT_GOTO_RANGE_FLAT", "SCOUT_GOTO_RANGE_HILL", "SCOUT_APPROACH_MAX", "SCOUT_APPROACH_HANDOFF", "SCOUT_RETREAT_TIMEOUT_MS", "FAR_LAVA_FAIL_LIMIT", "SCOUT_FLANK_SECTOR_LIMIT"];
    const commonBlock = liveSrc.match(/^import\s*\{([\s\S]*?)\}\s*from\s*"\.\/portal\/common\.js";/m)[1];
    const imported = new Set(commonBlock.split(",").map(s => s.trim().split(/\s+as\s+/).pop()));
    eq(anchorNames.filter(name => imported.has(name)), []);
    const protectedNames = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
    const liveContents = Object.fromEntries(livePortalFiles.map(f => [f, readText(f)]));
    for (const name of protectedNames) {
      const expected = extractFunction(basePortal, name);
      ok(expected, name);
      eq((basePortal.match(new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b`, "gm")) || []).length, 1, name);
      const owners = livePortalFiles.filter(f => extractFunction(liveContents[f], name));
      eq(owners.length, 1, name);
      eq(extractFunction(liveContents[owners[0]], name), expected, name);
    }
  });

  test("[QA-3] line limits, strict acyclic graph and relative import resolution", async () => {
    ok(countLines(readText(portalPath)) <= 3600);
    const subs = readdirSync(portalDir).sort();
    eq(subs, ["ascent.js", "common.js", "frame.js", "lava-scan.js", "mold.js", "scout-sweep.js"]);
    for (const file of subs) ok(countLines(readText(path.join(portalDir, file))) <= 1500, file);
    const contents = Object.fromEntries(auditedPaths.map(f => [f, readText(f)]));
    eq(dagIssues(contents), []);
    for (const file of livePortalFiles) {
      for (const spec of relativeEdges(readText(file))) ok(existsSync(path.resolve(path.dirname(file), spec)), file + ":" + spec);
    }
  });

  test("[QA-4] three negative controls: baseline passes and each mutant fails", async () => {
    const live = Object.fromEntries(auditedPaths.map(f => [f, readText(f)]));
    const livePortalMap = Object.fromEntries(livePortalFiles.map(f => [f, readText(f)]));
    const expected = exportNames(baselinePortal());
    eq(dagIssues(live), []);
    const mutantCommon = live[commonPath] + '\nimport "../portal.js";\n';
    const dagMutant = dagIssues({ ...live, [commonPath]: mutantCommon });
    ok(dagMutant.some(x => x.includes("facade:")) && dagMutant.some(x => x.includes("portal.js")), JSON.stringify(dagMutant));
    eq(facadeIssues(livePortalMap[portalPath], expected), []);
    const exportBlock = livePortalMap[portalPath].match(/^export \{[^}]*\};/m)[0];
    const removed = livePortalMap[portalPath].replace(exportBlock, exportBlock.replace("moldSnapshot, ", ""));
    ok(removed !== livePortalMap[portalPath]);
    ok(facadeIssues(removed, expected).length > 0);
    const premature = livePortalMap[portalPath] + "\nexport { scoutGoto };\n";
    ok(facadeIssues(premature, expected).length > 0);
    eq(scannerIssues(livePortalMap), []);
    const dupeScanner = scannerIssues({ ...livePortalMap, [portalPath]: livePortalMap[portalPath] + "\nconst lavaScans = new WeakMap();\n" });
    ok(dupeScanner.length > 0 && dupeScanner.some(x => x.startsWith("lavaScans:")), JSON.stringify(dupeScanner));
  });

  test("[QA-5] pinned git audit, frozen paths, seed literals and hygiene", async () => {
    const owRel = "agent/src/stages/overworld/";
    eq(git("rev-list", "--reverse", `${baseCommit}..${tipCommit}`).trim().split("\n").map(h => h.slice(0, 7)), [tipCommit]);
    const expected = [
      ["138", "4855", "portal.js"], ["645", "0", "portal/ascent.js"], ["412", "0", "portal/common.js"],
      ["912", "0", "portal/frame.js"], ["1430", "0", "portal/lava-scan.js"], ["484", "0", "portal/mold.js"],
      ["886", "0", "portal/scout-sweep.js"],
    ].map(([a, d, f]) => [a, d, owRel + f].join("\t")).sort();
    eq(git("diff", "--numstat", baseCommit, tipCommit, "--", "agent/src/").trim().split("\n").sort(), expected);
    eq(git("diff", "--name-only", baseCommit, tipCommit).trim().split("\n").sort(), expected.map(line => line.split("\t")[2]).sort());
    const frozen = ["progression", "selftest", "insurance"].map(name => "agent/src/" + name + ".js");
    for (const rev of ["875ed33", baseCommit]) eq(git("diff", rev, tipCommit, "--", ...frozen), "");
    const untouched = [
      "agent/src/actions.js",
      ...readdirSync(path.join(rootDir, "agent/src/core")).filter(f => f.endsWith(".js")).map(f => "agent/src/core/" + f),
      "agent/src/nether-safety.js", owRel + "lava-mold.js", owRel + "speedrun-cast.js", owRel + "shoreline.js",
      "agent/src/stages/nether/economy-turbo.js", "agent/src/stages/nether/equipment.js",
      "agent/src/combat-reflex.js", "agent/src/stages/nether/travel.js",
      "agent/src/clear-run.js", "agent/src/runharness.js", "agent/src/planner/goal-planner.js", "agent/test/",
    ];
    eq(git("diff", baseCommit, tipCommit, "--", ...untouched), "");
    for (const file of livePortalFiles) {
      const rel = path.relative(rootDir, file).split(path.sep).join("/");
      eq(readText(file), git("show", `${tipCommit}:${rel}`));
    }
    const castRel = owRel + "speedrun-cast.js";
    const castLive = readText(path.join(rootDir, castRel));
    eq(castLive, git("show", `${tipCommit}:${castRel}`));
    assert.match(castLive.split("\n")[699], /^export async function coolStarterPadStep\(/);
    eq(castLive.match(/^import\b.*$/gm), ['import { Vec3 } from "vec3";']);
    const castApi = await import(new URL(castRel, rootUrl));
    eq(Object.keys(castApi).length, 18);
    const frozenTree = obj => {
      ok(Object.isFrozen(obj));
      for (const value of Object.values(obj)) if (value && typeof value === "object") frozenTree(value);
    };
    ok(castApi.SPEEDRUN_MOLD_PLAN.frame.length && castApi.SPEEDRUN_MOLD_PLAN.phases.length);
    frozenTree(castApi.SPEEDRUN_MOLD_PLAN);
    eq([baseCommit, tipCommit].map(rev => countLines(git("show", `${rev}:agent/src/stages/nether/economy-turbo.js`))), [350, 350]);
    const basePortal = baselinePortal();
    const norm = line => line.trim().replace(/^export\s+/, "");
    const baseLines = new Set(basePortal.split("\n").map(norm));
    const patch = git("diff", "-U0", baseCommit, tipCommit, "--", "agent/src/").split("\n");
    const added = patch.filter(line => /^\+(?!\+)/.test(line)).map(line => line.slice(1));
    const novel = added.filter(line => !baseLines.has(norm(line)));
    const delta = novel.join("\n").replace(/[ \t]/g, "");
    for (const seed of ["25.3,42,9.64", "24,42,9", "25,10", "26,10", "26,11", "19,41,10", "23.73,44,8.63",
      "24,43,8", "23,6", "25,8", "38,9", "34,46,-4", "23,43,9", "28,35,-12", "27,47,-17", "14.31,39.95,11.59"])
      ok(!delta.includes(seed), seed);
    for (const line of novel) ok(!/\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/i.test(line), line.slice(0, 120));
    const self = readText(fileURLToPath(import.meta.url));
    ok(countLines(self) <= 550);
    ok(self.endsWith("\n") && !self.endsWith("\n\n"));
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
    eq(process.listeners("warning").filter(fn => fn === onWarn).length, 1);
    await flush();
    eq(warnings, []);
  });
});
