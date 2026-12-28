import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import { installShieldEat } from "../src/combat/shield-eat.js";
import { installThreats } from "../src/combat/threats.js";
import { installMovement } from "../src/combat/movement.js";
import { installMagmaBurn } from "../src/combat/magma-burn.js";
import { installMelee } from "../src/combat/melee.js";

const rootUrl = new URL("../../", import.meta.url);
const rootDir = fileURLToPath(rootUrl);
const combatDir = path.join(rootDir, "agent/src/combat");
const facadeRel = "agent/src/combat-reflex.js";
const combatRels = ["common.js", "shield-eat.js", "threats.js", "movement.js", "magma-burn.js", "melee.js"].map(f => "agent/src/combat/" + f);
const liveRels = [facadeRel, ...combatRels];
const liveAbs = liveRels.map(rel => path.join(rootDir, rel));
const facadeAbs = path.join(rootDir, facadeRel);
const relOf = abs => path.relative(rootDir, abs).split(path.sep).join("/");
const readRel = rel => readFileSync(path.join(rootDir, rel), "utf8");
const countLines = source => source.endsWith("\n") ? source.slice(0, -1).split("\n").length : source.split("\n").length;
const eq = assert.deepStrictEqual;
const ok = assert.ok;
const warnings = [];
const onWarn = w => warnings.push(String(w?.message || w));
const BASE = "bbb5a29";
const TIP = "ade99b0";
const FROZEN = "875ed33";
const git = (...args) => execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let cachedBaseFacade = null;
const baseFacadeSource = () => cachedBaseFacade ?? (cachedBaseFacade = git("show", `${BASE}:${facadeRel}`));

const PACK_NEW = `    const packInfo = !this._inNether() ? this._surfacePackInfo(7) : null;\n    if (packInfo?.packed && (hp <= 16 || packInfo.threats.length >= 3) && await this._surfacePackEscape(packInfo, now)) { bot._combatReflexUntil = now + 400; return; }`;
const SLOT_FRESH = `const slotFresh = Number.isFinite(slotAt) && slotAt > 0 && slotAt <= now + 100 && now - slotAt <= 2500;`;
const ANCHORS = [
  ["m2s1-activeMelee", `const activeMelee = magmaContact || (eName === "piglin" && this._isHostile(e)) || hurtByThis;`],
  ["m2s1-magmaSkipInterrupt", `const magmaSkipInterrupt = tName === "magma_cube" && !magmaFreshHurt && !(dist <= 3.15 && targetDy <= 2.5);`],
  ["m2s1c-eatLockActive", `if (!this._eatLockActive()) deactivateShieldUse(this.bot)`],
  ["m2b69-PACK_NEW", PACK_NEW],
  ["m2b44-EXPLODER-guard", `if (!isBossMobName(tName) && now - this._hitWatchAt > 10000 && this._stats.hits === this._hitWatchHits && !(EXPLODER.has(tName) && dist <= 12)) {`],
  ["selftest-slotFresh", SLOT_FRESH],
  ["selftest-coverFoe", "coverFoe"],
  ["selftest-netherHoldGround", "_netherHoldGround"],
  ["selftest-hp16", "hp <= 16"],
];
const anchorMissing = source => ANCHORS.filter(([, text]) => !source.includes(text)).map(([name]) => name);

const classKeysFromSource = source => [...source.matchAll(/^  (?:async )?([A-Za-z_$][\w$]*)\s*\(/gm)].map(m => m[1]);
const installerMap = { shieldEat: installShieldEat, threats: installThreats, movement: installMovement, magmaBurn: installMagmaBurn, melee: installMelee };
function collectInstallerKeys(map = installerMap) {
  const out = {};
  for (const [name, fn] of Object.entries(map)) {
    const proto = {};
    fn(proto);
    ok(Object.values(proto).every(v => typeof v === "function"), `non-function installer key in ${name}`);
    out[name] = Object.keys(proto);
  }
  return out;
}
function keyIssues(classKeys, installerKeys) {
  const issues = [];
  const names = Object.keys(installerKeys);
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const shared = installerKeys[names[i]].filter(k => installerKeys[names[j]].includes(k));
      if (shared.length) issues.push(`collision:${names[i]}:${names[j]}:${shared.join(",")}`);
    }
  }
  const classSet = new Set(classKeys);
  for (const name of names) {
    const shared = installerKeys[name].filter(k => classSet.has(k));
    if (shared.length) issues.push(`collision:class:${name}:${shared.join(",")}`);
  }
  return issues;
}
function auditPrototype(mod, facadeSource, installers) {
  const classKeys = classKeysFromSource(facadeSource);
  const internals = collectInstallerKeys(installers);
  const issues = keyIssues(classKeys, internals);
  const union = [...new Set([...classKeys, ...Object.values(internals).flat()])].sort();
  const actual = Object.getOwnPropertyNames(mod.CombatReflex.prototype).sort();
  if (JSON.stringify(union) !== JSON.stringify(actual)) issues.push(`union_mismatch:${union.length}/${actual.length}`);
  return { classKeys, installers: internals, issues, union, actual };
}

function mkBot() {
  const hist = [];
  const bot = {
    game: { dimension: "minecraft:overworld" },
    entity: {
      position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onFire: false, onGround: true, metadata: [0], velocity: new Vec3(0, 0, 0),
    },
    entities: {},
    inventory: { slots: {}, items: () => [] },
    quickBarSlot: 0,
    heldItem: { name: "iron_sword", count: 1 },
    health: 20, food: 20, foodSaturation: 5,
    pathfinder: { setGoal(g) { hist.push(["goal", g]); }, setMovements(m) { this.movements = m; }, movements: {} },
    setControlState(k, v) { hist.push(["ctrl", k, v]); },
    look() {},
    lookAt: async () => {},
    equip: async () => {},
    attack: async e => { hist.push(["attack", e?.id]); },
    blockAt: () => null,
    _attackBan: new Map(),
    _hist: hist,
  };
  return bot;
}
const runtimeCfg = { combat: { enabled: true, jumpCrit: false, sprintHit: false, autoEngageHostiles: true } };
const mkReflex = bot => new CombatReflex({ bot, cfg: runtimeCfg, log: () => {} });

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
function buildGraph(overrides = new Map()) {
  const graph = new Map();
  const broken = [];
  const contents = new Map();
  const queue = [...liveAbs];
  while (queue.length) {
    const file = queue.shift();
    if (contents.has(file)) continue;
    const source = overrides.has(file) ? overrides.get(file) : readFileSync(file, "utf8");
    contents.set(file, source);
    const deps = [];
    for (const spec of relativeEdges(source)) {
      const dep = path.resolve(path.dirname(file), spec);
      deps.push(dep);
      if (!existsSync(dep)) broken.push([relOf(file), relOf(dep)]);
      else if (!contents.has(dep)) queue.push(dep);
    }
    graph.set(file, deps);
  }
  const state = new Map();
  const cycles = [];
  const visit = (u, stack) => {
    state.set(u, 1);
    for (const v of graph.get(u) || []) {
      if (!graph.has(v)) continue;
      if (state.get(v) === 1) cycles.push([...stack, v]);
      else if (!state.get(v)) visit(v, [...stack, v]);
    }
    state.set(u, 2);
  };
  for (const file of graph.keys()) if (!state.has(file)) visit(file, [file]);
  const moduleFacade = liveAbs.filter(file => path.dirname(file) === combatDir && (graph.get(file) || []).includes(facadeAbs)).map(relOf);
  return { graph, broken, cycles, moduleFacade };
}
function dagIssues(overrides = new Map()) {
  const g = buildGraph(overrides);
  return [
    ...g.cycles.map(c => "cycle:" + c.map(relOf).join(">")),
    ...g.moduleFacade.map(f => "module->facade:" + f),
    ...g.broken.map(([f, d]) => `broken:${f}:${d}`),
  ];
}

let variantSeq = 0;
const targetRelSet = new Set(liveRels);
function rewriteTargetSpecifiers(source, file, tag) {
  return source.replace(/(\b(?:from|import)\s*)(["'])(\.\.?\/[^"']+)\2/g, (m, pre, quote, spec) => {
    const target = relOf(path.resolve(path.dirname(file), spec));
    return targetRelSet.has(target) ? `${pre}${quote}${spec}?${tag}${quote}` : m;
  });
}
async function loadVariant(relPath, mutate = s => s) {
  const tag = `qa-r3a-${++variantSeq}`;
  const url = new URL(relPath + `?${tag}`, rootUrl).href;
  const hook = registerHooks({
    load(id, context, next) {
      const u = new URL(id);
      if (!u.searchParams.has(tag)) return next(id, context);
      u.search = "";
      const file = fileURLToPath(u);
      const rel = relOf(file);
      let source = readFileSync(file, "utf8");
      source = rewriteTargetSpecifiers(source, file, tag);
      if (rel === relPath) source = mutate(source);
      return { format: "module", source, shortCircuit: true };
    },
  });
  try { return await import(url); } finally { hook.deregister(); }
}
const rep = (source, from, to) => {
  if (!source.includes(from)) throw new Error(`mutant anchor missing: ${from.slice(0, 64)}`);
  return source.replace(from, to);
};

describe("m2r-core-3a-qa adversarial audit bbb5a29..ade99b0", () => {
  before(() => process.on("warning", onWarn));
  after(async () => {
    process.off("warning", onWarn);
    await flush();
    eq(warnings, []);
    eq(process.listeners("warning").filter(fn => fn === onWarn).length, 0);
  });

  test("[QA-1] live runtime across 5 installers, zero collisions and two-instance isolation", async () => {
    const facadeSrc = readRel(facadeRel);
    const classKeys = classKeysFromSource(facadeSrc);
    const installers = collectInstallerKeys();
    eq(keyIssues(classKeys, installers), []);
    const names = Object.keys(installers);
    for (let i = 0; i < names.length; i += 1) {
      for (let j = i + 1; j < names.length; j += 1) {
        eq(installers[names[i]].filter(k => installers[names[j]].includes(k)), [], `installer collision ${names[i]}/${names[j]}`);
      }
    }
    ok(names.every(name => installers[name].length > 0));
    const union = new Set([...classKeys, ...Object.values(installers).flat()]);
    eq([...union].sort(), Object.getOwnPropertyNames(CombatReflex.prototype).sort());
    eq(union.size, 165);
    for (const rel of combatRels) assert.doesNotMatch(readRel(rel), /^(?:let|var)\s+/m, `module-level mutable state in ${rel}`);

    const botA = mkBot();
    const botB = mkBot();
    botA.entities[50] = { id: 50, name: "zombie", kind: "Hostile mobs", position: new Vec3(5.5, 64, 0.5), isValid: true };
    botA.entities[60] = { id: 60, name: "piglin", kind: "Hostile mobs", position: new Vec3(3.5, 64, 0.5), isValid: true };
    botB.entities[51] = { id: 51, name: "magma_cube", kind: "Hostile mobs", position: new Vec3(5.5, 64, 0.5), isValid: true };
    const crA = mkReflex(botA);
    const crB = mkReflex(botB);
    eq([crA.bot, crB.bot], [botA, botB]);
    ok(crA._stats !== crB._stats && crA._aggroPiglins !== crB._aggroPiglins && crA._phantomTrack !== crB._phantomTrack && crA._rangedDrowned !== crB._rangedDrowned);

    botA.game.dimension = "minecraft:the_nether";
    eq([crA._inNether(), crB._inNether()], [true, false]);
    botA.game.dimension = "minecraft:overworld";
    eq([crA._inNether(), crB._inNether()], [false, false]);

    botA._eating = true;
    eq([crA._eatLockActive(), crB._eatLockActive()], [true, false]);
    crA._clearEatLock();
    eq([crA._eatLockActive(), crB._eatLockActive()], [false, false]);
    crA._resetShieldReadiness("qa-iso");
    eq([crA._shieldDropReason, crB._shieldDropReason], ["qa-iso", "none"]);
    ok(crA._shieldCooldownActive() === false && crB._shieldCooldownActive() === false);
    ok(crA._shieldReady(Date.now()) === false && crA._isInWater() === false);

    eq(crA._mobName({ name: "Zombie Brute" }), "zombie_brute");
    ok(crA._isHostile(botA.entities[50]) === true);
    eq([crA._pickBestThreat({})?.id, crB._pickBestThreat({})?.id], [60, 51]);
    ok(crA._noteAggroPiglin(botA.entities[60]) === true);
    eq([crA._aggroPiglinBox().size, crB._aggroPiglinBox().size], [1, 0]);
    ok(crA._aggroPiglinBox() !== crB._aggroPiglinBox());

    crA._lastHurtAt = Date.now();
    crA._lastCombatHurtLogAt = 0;
    ok(crA._logCombatHurt() === true);
    ok(crA._lastLoggedHurtAt > 0);
    eq([crB._lastHurtAt, crB._lastLoggedHurtAt, crB._lastCombatHurtLogAt], [0, 0, 0]);

    eq([crA._nearbyMagmaCount(), crB._nearbyMagmaCount()], [0, 1]);
    botA.entity.onFire = true;
    eq([crA._burning(), crB._burning()], [true, false]);
    botA.entity.onFire = false;
    eq([crA._burning(), crB._burning()], [false, false]);
    ok(crA._blazeLosPressure() === false);

    const targetPos = new Vec3(4.5, 64, 0.5);
    eq([crA._retreatDirs(targetPos).length, crB._retreatDirs(targetPos).length], [3, 3]);
    crA._faceThreat(new Vec3(5.5, 64, 0.5), "zombie");
    eq([crA._lastYawOwner, crB._lastYawOwner], ["zombie", "none"]);
    ok(botA.entity.yaw !== 0 && botB.entity.yaw === 0);
    crA._strafeAround(botA.entities[50]);
    eq([crA._strafeDir, crB._strafeDir], [-1, 1]);

    await crA._meleeHit({ id: 50, name: "zombie", position: new Vec3(2, 64, 0.5), isValid: true, height: 1.6, hp: 20 }, { plain: true });
    eq([crA._stats.hits, crB._stats.hits], [1, 0]);
    ok(botA._hist.some(([kind, id]) => kind === "attack" && id === 50));

    crA._blocking = true;
    crA._stopBlock();
    eq([crA._blocking, crB._blocking], [false, false]);
    eq([crA._shieldDropReason, crB._shieldDropReason], ["stopBlock", "none"]);
    ok(crA._lastShieldStopAt > 0 && crB._lastShieldStopAt === 0);

    delete botA.entities[60];
    const bEngaged = crB._engagedUntil;
    const t0 = Date.now();
    await crA._tick();
    ok(crA._engagedUntil > t0, "tick should engage A");
    eq(crB._engagedUntil, bEngaged, "A tick must not mutate B");
    eq([crA._stats.hits, crB._stats.hits], [1, 0]);
    await crB._tick();
    ok(crB._engagedUntil > t0);
    eq(crA._stats.hits, 1);

    eq(
      [crA._stats.hits, crB._stats.hits, crA._aggroPiglinBox().size, crB._aggroPiglinBox().size, crA._lastYawOwner, crB._lastYawOwner, crA._strafeDir, crB._strafeDir, crA._lastLoggedHurtAt > 0, crB._lastLoggedHurtAt > 0],
      [1, 0, 0, 0, "zombie", "none", -1, 1, true, false]
    );
  });

  test("[QA-2] export contract, 165 prototype methods vs bbb5a29 and 5 current-source anchors", async () => {
    const mod = await import("../src/combat-reflex.js");
    eq(Object.keys(mod), ["CombatReflex"]);
    ok(typeof mod.CombatReflex === "function");
    const baselineNames = classKeysFromSource(baseFacadeSource());
    const liveNames = Object.getOwnPropertyNames(mod.CombatReflex.prototype);
    eq(baselineNames.length, 165);
    eq(liveNames.length, 165);
    eq([...liveNames].sort(), [...baselineNames].sort());
    ok(liveNames.every(name => typeof mod.CombatReflex.prototype[name] === "function"));
    const audit = auditPrototype(mod, readRel(facadeRel), installerMap);
    eq(audit.issues, []);
    eq(audit.actual, [...liveNames].sort());
    eq(anchorMissing(readRel(facadeRel)), []);
    for (const [name, text] of ANCHORS) {
      if (!["selftest-coverFoe", "selftest-netherHoldGround", "selftest-hp16"].includes(name)) {
        eq(readRel(facadeRel).split(text).length - 1, 1, `anchor must be unique: ${text.slice(0, 40)}`);
      }
    }
  });

  test("[QA-3] strict DAG, <=1500 line limits on 7 files and relative imports resolve", () => {
    eq(readdirSync(combatDir).sort(), ["common.js", "magma-burn.js", "melee.js", "movement.js", "shield-eat.js", "threats.js"]);
    for (const rel of liveRels) {
      const n = countLines(readRel(rel));
      ok(n > 0 && n <= 1500, `${rel} lines=${n}`);
    }
    const g = buildGraph();
    eq(g.cycles, []);
    eq(g.moduleFacade, []);
    eq(g.broken, []);
    eq(dagIssues(), []);
  });

  test("[QA-4] negative control: 3 in-memory mutations must fail baseline invariants", async () => {
    const facadeSrc = readRel(facadeRel);
    eq(auditPrototype({ CombatReflex }, facadeSrc, installerMap).issues, []);
    eq(dagIssues(), []);
    eq(anchorMissing(facadeSrc), []);

    const commonAbs = path.join(rootDir, "agent/src/combat/common.js");
    const cycleIssues = dagIssues(new Map([[commonAbs, readRel("agent/src/combat/common.js") + '\nimport "../combat-reflex.js";\n']]));
    ok(cycleIssues.some(s => s.startsWith("cycle:")), "cycle mutant not detected");
    ok(cycleIssues.some(s => s.startsWith("module->facade:")), "module->facade mutant not detected");

    const missingMelee = await loadVariant(facadeRel, s => rep(s, "installMelee(CombatReflex.prototype);", "/* m2r-core-3a-qa: installMelee disabled */"));
    const mutantProto = auditPrototype(missingMelee, facadeSrc, installerMap);
    ok(mutantProto.issues.length > 0, "disabled installMelee must trip prototype audit");
    ok(!Object.getOwnPropertyNames(missingMelee.CombatReflex.prototype).includes("_meleeHit"));
    eq(Object.getOwnPropertyNames(missingMelee.CombatReflex.prototype).length, 164);

    const collidingThreats = await loadVariant("agent/src/combat/threats.js", s => rep(s, "  _mobName(entity) {", "  _meleeHit() { return false; },\n  _mobName(entity) {"));
    const colliders = { ...installerMap, threats: collidingThreats.installThreats };
    const colliderKeys = collectInstallerKeys(colliders);
    ok(keyIssues(classKeysFromSource(facadeSrc), colliderKeys).some(s => s.startsWith("collision:")), "collision mutant not detected");
    eq(colliderKeys.threats.filter(k => colliderKeys.melee.includes(k)), ["_meleeHit"]);

    const mutantAnchorSrc = rep(facadeSrc, SLOT_FRESH, "const slotFresh = true;");
    ok(anchorMissing(mutantAnchorSrc).includes("selftest-slotFresh"), "anchor mutant not detected");
  });

  test("[QA-5] immutable git audit bbb5a29..ade99b0, frozen cores, untouched tree and hygiene", async () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    const rows = git("diff", "--numstat", BASE, TIP, "--", "agent/src/").trim().split("\n").filter(Boolean).map(line => line.split("\t"));
    eq(rows.length, 7);
    eq(rows.map(row => row[2]).sort(), [...liveRels].sort());
    const frozenRels = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"];
    eq(git("diff", "--name-only", FROZEN, TIP, "--", ...frozenRels), "");
    eq(git("diff", "--name-only", BASE, TIP, "--", ...frozenRels), "");
    const untouched = [
      "agent/src/stages/nether/travel.js",
      "agent/src/stages/nether/tunnel-escape.js",
      "agent/src/actions.js",
      "agent/src/core",
      "agent/src/nether-safety.js",
      "agent/src/stages/overworld/portal.js",
      "agent/src/stages/overworld/portal",
      "agent/src/stages/overworld/speedrun-cast.js",
      "agent/src/stages/nether/economy-turbo.js",
      "agent/src/stages/nether/equipment.js",
      "agent/src/stages/overworld/lava-mold.js",
      "agent/src/clear-run.js",
      "agent/src/runharness.js",
      "agent/src/planner/goal-planner.js",
      "agent/test",
    ];
    eq(git("diff", "--name-only", BASE, TIP, "--", ...untouched), "");
    eq(git("diff", "--name-only", TIP, "--", "agent/src/"), "");

    const added = git("diff", "-U0", BASE, TIP, "--", "agent/src/").split("\n").filter(line => /^\+[^+]/.test(line)).map(line => line.slice(1));
    const baseNorm = baseFacadeSource().replace(/\s+/g, "");
    const coordRe = /(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/g;
    const novelCoords = [];
    for (const line of added) {
      for (const match of line.match(coordRe) || []) {
        if (!baseNorm.includes(match.replace(/\s+/g, ""))) novelCoords.push(match);
      }
    }
    eq(novelCoords, []);
    eq(added.filter(line => /\b[xyz]\s*[:=]\s*-?\d/.test(line)), []);

    const castRel = "agent/src/stages/overworld/speedrun-cast.js";
    const castLive = readRel(castRel);
    eq(castLive, git("show", `${TIP}:${castRel}`));
    assert.match(castLive.split("\n")[699], /^export async function coolStarterPadStep\(/);
    eq(castLive.match(/^import\b.*$/gm), ['import { Vec3 } from "vec3";']);
    const castApi = await import("../src/stages/overworld/speedrun-cast.js");
    eq(Object.keys(castApi).length, 18);
    const frozenTree = obj => {
      ok(Object.isFrozen(obj));
      for (const value of Object.values(obj)) if (value && typeof value === "object") frozenTree(value);
    };
    ok(castApi.SPEEDRUN_MOLD_PLAN.frame.length && castApi.SPEEDRUN_MOLD_PLAN.phases.length);
    frozenTree(castApi.SPEEDRUN_MOLD_PLAN);
    const econRel = "agent/src/stages/nether/economy-turbo.js";
    eq([BASE, TIP].map(rev => countLines(git("show", `${rev}:${econRel}`))), [350, 350]);

    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    ok(countLines(self) <= 550, `test lines=${countLines(self)}`);
    ok(self.endsWith("\n") && !self.endsWith("\n\n"));
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /^\s*process\.on\(/m);
    eq((self.match(/process\.on\("warning"/g) || []).length, 1);
    eq((self.match(/process\.off\("warning"/g) || []).length, 1);
    eq(process.listeners("warning").filter(fn => fn === onWarn).length, 1);
  });
});
