import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import { findAccessibleLavaPools } from "../src/stages/overworld/lava-mold.js";
import { createOverworldPortalStage } from "../src/stages/overworld/portal.js";

const root = new URL("../../", import.meta.url);
const ow = "agent/src/stages/overworld/";
const portal = ow + "portal.js";
const eq = assert.deepStrictEqual;
let serial = 0;

async function load(file, source) {
  const url = new URL(file + "?m2e-qa=" + ++serial, root).href;
  const hook = registerHooks({ load(id, context, next) {
    return id === url ? { format: "module", source, shortCircuit: true } : next(id, context);
  } });
  try { return await import(url); } finally { hook.deregister(); }
}

function livePortal(pattern, replacement) {
  let code = readFileSync(new URL(portal, root), "utf8");
  if (pattern) {
    assert.equal(code.split(pattern).length, 2, "expected exactly one substitution");
    code = code.replace(pattern, replacement);
  }
  return load(portal, code + "\nexport { lavaPoolNear, shoreUnderSky, poolMirrorUnderSky, poolMirrorAnyUnderSky };");
}

// Each 4x4 sheet shares a single cluster key. Two clear blocks below the
// roof leave the sources scoopable even when the sky test must reject them.
function lake(y, open, shaft, x = 8) {
  const sources = Array.from({ length: 16 }, (_, i) => new Vec3(x + Math.floor(i / 4), y, i % 4));
  const shore = new Vec3(x - 1, y + 1, 1);
  return { y, sources, shore, shaft, open };
}

function world(...lakes) {
  const floor = 62;
  const sources = lakes.flatMap(l => l.sources);
  const bot = {
    entity: { position: new Vec3(0, floor + 1, 0), onGround: true },
    game: { dimension: "overworld" },
    findBlocks({ matching, maxDistance, count }) {
      return sources.filter(p => p.distanceTo(bot.entity.position) <= maxDistance && matching(bot.blockAt(p)))
        .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count);
    },
    blockAt(position) {
      const { x, y, z } = position;
      const block = (name, skyLight = 0) => ({
        name, position, skyLight, boundingBox: ["air", "lava"].includes(name) ? "empty" : "block",
        stateProperties: name === "lava" ? { level: 0 } : {},
      });
      for (const l of lakes) {
        const i = l.sources.findIndex(p => p.x === x && p.z === z);
        if (y === l.y && i >= 0) return block("lava");
        if (y <= l.y) continue;
        const hole = i >= 0 ? l.open.includes(i) : l.clearShore || l.shaft && x === l.shore.x && z === l.shore.z;
        if (hole) return block("air", 15);
        if (l.y < floor && y >= floor) continue;
        if (y <= l.y + 2) return block("air");
        if (y === l.y + 3 || l.y < floor) return block("stone");
      }
      return y > floor ? block("air", 15) : block("stone");
    },
  };
  return bot;
}

const all = Array.from({ length: 16 }, (_, i) => i);
const cave = () => lake(28, [], true);
const partial = () => lake(62, [15], true);

function checkChoice(pool, state, expected, label) {
  const choice = state._portalPoolChoice;
  if (!expected) {
    assert.equal(choice, undefined, label);
    assert.equal(pool, null, label);
    return;
  }
  eq(pool, expected, label);
  const { pos, count, accessible, shore } = expected;
  assert.ok(choice, label);
  eq([choice.x, choice.y, choice.z, choice.count, choice.accessible, choice.shore],
    [pos.x, pos.y, pos.z, count, accessible, shore], label);
}

function scenario(api, l, accept, label) {
  const bot = world(l), state = {};
  const candidates = findAccessibleLavaPools(bot);
  assert.equal(candidates.length, 1, "the sky gate must see a real candidate");
  const [pool] = candidates;
  eq([pool.count, pool.sources.length], [16, 16]);
  assert.ok(pool.accessible >= 10);
  const s = pool.shore;
  if (l.shaft) eq([s.x, s.y, s.z], [l.shore.x, l.shore.y, l.shore.z]);
  const roof = bot.blockAt(new Vec3(s.x, s.y + 2, s.z));
  eq([roof.name, roof.skyLight], l.shaft ? ["air", 15] : ["stone", 0]);
  eq(pool.sources.filter(p => bot.blockAt(new Vec3(p.x, p.y + 3, p.z)).skyLight === 15).length, l.open.length);
  eq(api.shoreUnderSky(bot, s), l.shaft);
  eq(api.poolMirrorUnderSky(bot, pool), l.open.length >= 4);
  checkChoice(api.lavaPoolNear(bot, state), state, accept ? pool : null, label);
}

function rejectCave(api) { scenario(api, cave(), false, "QA-1a: cave chosen"); }
function acceptPartial(api) { scenario(api, partial(), true, "QA-1b: partial mirror rejected"); }

describe("m2e-qa adversarial pool selection", () => {
  const warnings = [], onWarn = w => warnings.push(w.message);
  before(() => process.on("warning", onWarn));
  after(() => process.off("warning", onWarn));

  test("[QA-1] real shores and mirrors, all four combinations", async () => {
    const api = await livePortal();
    rejectCave(api);
    acceptPartial(api);
    scenario(api, lake(62, all, false), true, "QA-1c: covered shore");
    scenario(api, lake(28, [], false), false, "QA-1d: sealed cave");
    scenario(api, lake(62, [15], false), false, "one opening also needs the shore");
    scenario(api, lake(62, all.slice(0, 4), false), true, "exact 4/16 threshold");
    scenario(api, lake(62, all.slice(0, 3), false), false, "3/16 below threshold");
  });

  test("[QA-2] missing sources, stride, unknown columns, canopy, null shore and bypass", async () => {
    // Only the discovery boundary is replaced so malformed pools can reach the real gate.
    const api = await livePortal("const pools = findAccessibleLavaPools(bot, { maxDistance, minSources });",
      "const pools = bot.candidates;");
    const pos = new Vec3(0, 62, 0), shore = pos.offset(-1, 1, 0);
    const sources = Array.from({ length: 32 }, (_, i) => pos.offset(i % 8, 0, Math.floor(i / 8)));
    const pool = { pos, shore, key: "test", sources, count: 32, accessible: 12 };
    const reads = [], open = new Set();
    let cover = "stone";
    const bot = {
      blockAt({ x, y, z }) {
        if (x === shore.x) return { name: "air", skyLight: 15 };
        const i = 8 * z + x;
        if (y === pos.y + 1) reads.push(i);
        if (open.has(i) || y > pos.y + 3) return { name: "air", skyLight: 15 };
        if (cover === null) return null;
        return { name: y === pos.y + 3 ? cover : "cave_air", skyLight: 0 };
      },
    };
    function select(candidate, expected, options, state = {}) {
      bot.candidates = [candidate];
      checkChoice(api.lavaPoolNear(bot, state, 48, options), state, expected ? candidate : null, "QA-2");
    }
    const without = { pos, shore, key: pool.key, count: pool.count, accessible: pool.accessible };
    for (const candidate of [without, { ...pool, sources: null }, { ...pool, sources: [] }]) {
      eq(api.poolMirrorAnyUnderSky(bot, candidate), false);
      select(candidate, false);
    }
    eq(reads, []);
    const even = all.map(i => 2 * i);
    eq(api.poolMirrorAnyUnderSky(bot, pool), false);
    eq(reads.splice(0), even, "32 sources, exactly 16 probes at stride 2");
    select(pool, false);
    open.add(30);
    reads.length = 0;
    eq(api.poolMirrorAnyUnderSky(bot, pool), true);
    eq(reads, even, "the last sampled source alone is sufficient");
    eq(api.poolMirrorUnderSky(bot, pool), false);
    select(pool, true);
    open.add(4);
    reads.length = 0;
    eq(api.poolMirrorAnyUnderSky(bot, pool), true);
    eq(reads, [0, 2, 4], "stop at the first positive sample");
    open.clear();
    cover = null;
    eq(api.poolMirrorAnyUnderSky(bot, pool), false);
    select(pool, false);
    const readBlock = bot.blockAt;
    bot.blockAt = null;
    eq(api.poolMirrorAnyUnderSky(bot, pool), false);
    select(pool, false);
    bot.blockAt = readBlock;
    cover = "oak_leaves";
    eq(api.poolMirrorAnyUnderSky(bot, pool), true);
    eq(api.poolMirrorUnderSky(bot, pool), true);
    select(pool, true);
    cover = "stone";
    const noShore = { ...pool, shore: null };
    open.add(30);
    select(noShore, false); // pos is still under stone
    open.add(0);
    eq(api.poolMirrorUnderSky(bot, noShore), false);
    select(noShore, true); // only the fallback to pos can admit this pool
    select(noShore, false, {}, { _portalPoolBans: { test: Infinity } });
    open.clear();
    select(noShore, false);
    reads.length = 0;
    select(noShore, true, { ignoreBans: true });
    select(noShore, true, { ignoreBans: true }, { _portalPoolBans: { test: Infinity } });
    eq(reads, [], "ignoreBans must short-circuit the mirror probes");
  });

  test("[QA-3] portal step skips the first, higher-capacity cave for the surface lake", async () => {
    // Horizontal ranges from the bot. Both lakes are inside the 48-block spherical scan.
    const near = cave(), far = lake(62, all, true, 18);
    far.clearShore = true;
    far.sources = Array.from({ length: 12 }, (_, i) => new Vec3(18 + Math.floor(i / 6), 62, i % 6 - 3));
    const bot = world(near, far), state = {};
    const pools = findAccessibleLavaPools(bot);
    eq(pools.map(p => [Math.hypot(p.pos.x, p.pos.z), p.pos.y, p.count]), [[8, 28, 16], [18, 62, 12]]);
    const api = await livePortal();
    const [first, second] = pools;
    eq(api.shoreUnderSky(bot, first.shore), true);
    eq(api.poolMirrorAnyUnderSky(bot, first), false);
    eq(api.poolMirrorUnderSky(bot, second), true);
    eq(api.lavaPoolNear(bot, {}, 48, { ignoreBans: true }), first);
    eq(api.lavaPoolNear(bot, {}), second);
    // Stop naturally at kit preparation after discovery, before any movement or casting.
    const items = [{ name: "flint_and_steel", count: 1 }, { name: "cobblestone", count: 64 },
      { name: "water_bucket", count: 1 }];
    bot.inventory = { items: () => items, slots: [] };
    const result = await createOverworldPortalStage().step(bot, { state });
    eq(result.reason, "cast-kit-missing");
    const choice = state._portalPoolChoice;
    eq([choice.x, choice.y, choice.z, choice.shore, choice.count, choice.accessible],
      [18, 62, 0, second.shore, 12, second.accessible]);
  });

  test("[QA-4] baseline passes, each single in-memory mutation breaks its own oracle", async () => {
    const baseline = await livePortal();
    rejectCave(baseline);
    acceptPartial(baseline);
    const old = await livePortal(
      "!poolMirrorUnderSky(bot, pool) && !(shoreUnderSky(bot, pool.shore || pool.pos) && poolMirrorAnyUnderSky(bot, pool))",
      "!shoreUnderSky(bot, pool.shore || pool.pos) && !poolMirrorUnderSky(bot, pool)");
    const disabled = await livePortal(/function poolMirrorAnyUnderSky\(bot, pool\) \{[\s\S]*?\n\}/,
      "function poolMirrorAnyUnderSky(bot, pool) { return false; }");
    assert.throws(() => rejectCave(old), { code: "ERR_ASSERTION", message: /QA-1a: cave chosen/ });
    assert.throws(() => acceptPartial(disabled), { code: "ERR_ASSERTION", message: /QA-1b: partial mirror rejected/ });
    acceptPartial(old);
    rejectCave(disabled);
  });

  test("[QA-5] pinned change, protected functions, frozen files and test hygiene", async () => {
    const base = "757e5cc", fix = "ed6fb49", src = "agent/src/";
    const git = (...args) => execFileSync("git", args, {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    const blob = (rev, path) => git("show", rev + ":" + path);
    const stat = git("diff", "--numstat", base, fix, "--", src).trim().split("\t");
    eq(stat, ["15", "1", portal]);
    assert.ok(Number(stat[0]) - Number(stat[1]) <= 25);
    eq(git("diff", "--name-only", base, fix), portal + "\n");
    const patch = git("diff", "-U0", base, fix, "--", portal);
    const additions = patch.split("\n").filter(l => /^\+(?!\+)/.test(l)).map(l => l.slice(1));
    eq(additions.length, 15);
    const delta = additions.join("\n");
    assert.doesNotMatch(delta, /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/i);
    eq([...new Set(delta.match(/\b\d+\b/g))].sort(), ["0", "1", "16"], "only loop and sampling constants");

    // Every protected declaration is in the suffix after the gate. Compare
    // the whole suffix byte for byte, including nested functions and comments.
    const old = blob(base, portal).split("\n"), next = blob(fix, portal).split("\n");
    eq(next.slice(0, 1223), old.slice(0, 1223));
    eq(next.slice(1237, 1274), old.slice(1223, 1260));
    const tail = next.slice(1275).join("\n");
    assert.equal(tail, old.slice(1261).join("\n"), "all code following the gate");
    for (const name of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements",
      "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"]) {
      const signature = new RegExp("^(?:export )?(?:async )?function " + name + "\\(", "gm");
      eq(tail.match(signature)?.length, 1, name);
    }

    const cast = ow + "speedrun-cast.js", economy = src + "stages/nether/economy-turbo.js";
    eq(git("diff", base, fix, "--", ow + "lava-mold.js", cast, economy, src + "actions.js",
      src + "clear-run.js", src + "runharness.js", src + "planner/goal-planner.js", "agent/test/"), "");
    const frozen = ["progression", "selftest", "insurance"].map(name => src + name + ".js");
    for (const rev of ["875ed33", base]) eq(git("diff", rev, fix, "--", ...frozen), "", rev);
    const lines = code => code.split("\n").length - 1;
    eq([base, fix].map(rev => lines(blob(rev, economy))), [350, 350]);
    const code = blob(base, cast); // identical at both pinned revisions
    assert.match(code.split("\n")[699], /^export async function coolStarterPadStep\(/);
    eq(code.match(/^import\b.*$/gm), ['import { Vec3 } from "vec3";']);
    const api = await load(cast, code);
    eq(Object.keys(api).length, 18);
    function checkFrozen(obj) {
      assert.ok(Object.isFrozen(obj));
      for (const value of Object.values(obj)) if (value && typeof value === "object") checkFrozen(value);
    }
    assert.ok(api.SPEEDRUN_MOLD_PLAN.frame.length && api.SPEEDRUN_MOLD_PLAN.phases.length);
    checkFrozen(api.SPEEDRUN_MOLD_PLAN);
    const self = readFileSync(new URL(import.meta.url), "utf8");
    assert.ok(lines(self) <= 450);
    assert.match(self, /\S\n$/);
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
    eq(process.listeners("warning").filter(fn => fn === onWarn).length, 1);
    await flush();
    eq(warnings, []);
  });
});
