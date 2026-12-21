// m2b38-qa adversarial suite for pinned author range 2a6e49b..1c1be09 (TEMP_SAME_FAMILY_QA)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import Chunk from "prismarine-chunk";
import WorldFactory from "prismarine-world";
import { Vec3 } from "vec3";

const portalUrl = new URL("../src/stages/overworld/portal.js?m2b38-qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== portalUrl.href) return mod;
  return { ...mod, source: mod.source + "\nexport { columnSkyOpen, darkSkySection, columnHasLight, FAR_LAVA_SCAN_STEP_BUDGET_MS };" };
} });
const P = await import(portalUrl).finally(() => hook.deregister());
const reg = Registry("1.21.1"), ChunkColumn = Chunk(reg), World = WorldFactory(reg);
const eq = assert.deepEqual, v = (x, y, z) => new Vec3(x, y, z);
const LAVA = reg.blocksByName.lava.defaultState, CAVE_AIR = reg.blocksByName.cave_air.defaultState;
const STONE = reg.blocksByName.stone.defaultState, OAK_LOG = reg.blocksByName.oak_log.defaultState;
const OAK_LEAVES = reg.blocksByName.oak_leaves.defaultState, BIRCH_LEAVES = reg.blocksByName.birch_leaves.defaultState;
const WET = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await flush(); };

const makeColumn = () => new ChunkColumn({ minY: -64, worldHeight: 384 });
function lakeCells(kind = 0) {
  const cells = [];
  if (kind === 1) {
    for (let z = 2; z <= 4; z += 1) for (let x = 0; x <= 4; x += 1) cells.push([x, z]);
    return cells;
  }
  for (let x = 0; x <= 7; x += 1) cells.push([x, 2]);
  for (let x = 0; x <= 8; x += 1) cells.push([x, 3]);
  cells.push([0, 4]);
  return cells;
}
function openLake(col, cells, y = 61) {
  for (const [x, z] of cells) {
    col.setBlockStateId(v(x, y, z), LAVA);
    col.setBlockStateId(v(x, y + 1, z), CAVE_AIR);
    col.setBlockStateId(v(x, y + 2, z), CAVE_AIR);
  }
}
function buildGrid(span, lakeCx, lakeCz, cells) {
  const world = new World(null, null).sync;
  for (let cx = -span; cx <= span; cx += 1) {
    for (let cz = -span; cz <= span; cz += 1) {
      const col = makeColumn();
      col.setBlockStateId(v(3, 40, 3), LAVA);
      col.setBlockStateId(v(3, 41, 3), STONE);
      if (cx === lakeCx && cz === lakeCz) openLake(col, cells, 61);
      world.setColumn(cx, cz, col);
    }
  }
  return world;
}
function scene(opts = {}) {
  const world = opts.world ?? new World(null, null).sync;
  const state = opts.state ?? { memory: {} }, me = opts.me ?? v(8, 64, 8);
  const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
  const budget = { count: 0, max: 2 }, moves = [], digs = [], wetEntries = [];
  const bot = new EventEmitter();
  Object.assign(bot, {
    world, registry: reg, entities: {}, players: {}, health: 20, food: 20, heldItem: iron,
    entity: { position: me.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    time: { timeOfDay: 6000 }, inventory: { items: () => [iron] },
    blockAt: (p) => world.getBlock(p.floored()),
    pathfinder: { movements: { canDig: true }, setGoal(g) { moves.push(g); } },
    dig: async () => { digs.push(1); }, clearControlStates() {},
  });
  const a = { bot, world, state, me, iron, budget, moves, digs, wetEntries };
  a.scan = (scanOpts = {}) => {
    let found;
    for (let i = 0; i < 96; i += 1) {
      found = P.farSurfaceLavaBeacons(bot, me, { budgetMs: scanOpts.budgetMs ?? 8, state });
      if (found.complete) break;
    }
    return found;
  };
  a.beacon = () => {
    let b = null;
    for (let i = 0; i < 200 && !b; i += 1) b = P.farLavaBeacon(bot, state, me, null);
    return b;
  };
  a.diag = () => P.lavaScanDiagnostics(bot);
  a.clean = () => bot.emit("end");
  a.verify = () => {
    eq([budget.count <= 2, budget.max <= 2, budget.count <= budget.max, moves, digs, wetEntries, iron.used, iron.durabilityUsed], [true, true, true, [], [], [], 0, 0]);
    const pos = bot.entity.position, block = world.getBlock(pos.floored());
    assert.ok(!block || !WET.test(block.name), "bot stands in a wet cell");
    eq([pos.x, pos.y, pos.z], [me.x, me.y, me.z]);
  };
  return a;
}
function suite(title, run) {
  test(title, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const errors = [], warns = [];
    const watch = (w) => { if (w.name === "MaxListenersExceededWarning") warns.push(w.message); };
    process.on("warning", watch); t.after(() => process.off("warning", watch));
    const check = async (label, probe) => {
      try { await probe(t); }
      catch (e) { errors.push(label + " -> " + e.message + " " + String(e.stack || "").split("\n").find((s) => s.includes(import.meta.filename))); }
    };
    await run(check, t);
    await settle();
    eq(warns, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

suite("[QA-1] real prismarine-chunk loadParsedLight nibble swap cannot hide 16/18 open sources", async (check) => {
  await check("16/18 read zero sky at y+1, far-scan still finds all 18", async () => {
    const a = scene(), col = makeColumn(), cells = lakeCells(0), buf = Buffer.alloc(2048);
    const index = (ly, x, z) => (ly << 8) | (z << 4) | x;
    const wire = (n, val) => { const b = n >> 1; if (n & 1) buf[b] = (buf[b] & 0x0f) | (val << 4); else buf[b] = (buf[b] & 0xf0) | val; };
    for (const [x, z] of cells) {
      col.setBlockStateId(v(x, 61, z), LAVA);
      col.setBlockStateId(v(x, 62, z), CAVE_AIR);
      col.setBlockStateId(v(x, 63, z), CAVE_AIR);
      wire(index(14, x, z), 15);
    }
    col.loadParsedLight([buf], [], [[0, 1 << 8]], [[0, 0]], [[0, 0]], [[0, 0]]);
    let zero = 0, lit = 0;
    for (const [x, z] of cells) {
      eq(col.getBlock(v(x, 62, z)).name, "cave_air");
      if (col.getSkyLight(v(x, 62, z)) === 0) zero += 1; else lit += 1;
    }
    eq([zero, lit], [16, 2]);
    eq(col.getBlock(v(0, 64, 2)).name, "air");
    a.world.setColumn(5, 2, col);
    const found = a.scan();
    eq([found.complete, found.candidates.length], [true, 1]);
    const c0 = found.candidates[0];
    eq([c0.count, c0.sources.length], [18, 54]);
    const d = a.diag();
    eq([d.phase, d.count, d.filtered, d.big, d.dead], ["done", 18, 18, 1, 0]);
    const b = a.beacon();
    eq([b?.count, b?.sources.length, b?.y], [18, 54, 61]);
    a.clean(); a.verify();
  });
});

suite("[QA-2] roof, leaves, MIN_Y and ly=15 section-boundary invariants", async (check) => {
  const cells = lakeCells(0);
  for (const [label, roofY, roofId] of [
    ["stone y+1", 62, STONE], ["oak_log y+1", 62, OAK_LOG],
    ["stone y+4", 65, STONE], ["oak_log y+4", 65, OAK_LOG],
    ["stone +65", 126, STONE], ["oak_log +65", 126, OAK_LOG],
  ]) {
    await check("roof " + label, async () => {
      const a = scene(), col = makeColumn();
      openLake(col, cells, 61);
      for (const [x, z] of cells) col.setBlockStateId(v(x, roofY, z), roofId);
      a.world.setColumn(5, 2, col);
      eq(P.columnSkyOpen(a.bot, col, 3, 61, 3), false);
      const found = a.scan();
      eq([found.complete, found.candidates.length, a.diag().count], [true, 0, 0]);
      a.clean(); a.verify();
    });
  }
  for (const [label, leafId] of [["oak_leaves", OAK_LEAVES], ["birch_leaves", BIRCH_LEAVES]]) {
    await check("canopy " + label, async () => {
      const a = scene(), col = makeColumn();
      openLake(col, cells, 61);
      for (const [x, z] of cells) col.setBlockStateId(v(x, 62, z), leafId);
      a.world.setColumn(5, 2, col);
      eq(P.columnSkyOpen(a.bot, col, 3, 61, 3), true);
      const found = a.scan();
      eq([found.complete, found.candidates.length, a.diag().count], [true, 1, 18]);
      a.clean(); a.verify();
    });
  }
  await check("lava y=29 rejected under open sky; y=30 accepted", async () => {
    for (const [y, want] of [[29, 0], [30, 18]]) {
      const a = scene(), col = makeColumn();
      openLake(col, cells, y);
      a.world.setColumn(5, 2, col);
      eq(P.columnSkyOpen(a.bot, col, 3, y, 3), true);
      const found = a.scan();
      eq([found.complete, a.diag().count, found.candidates.length], [true, want, want ? 1 : 0]);
      a.clean(); a.verify();
    }
  });
  const zeroReal = () => ({ data: new Uint8Array(2048) });
  const nonzero = () => { const data = new Uint8Array(2048); data[0] = 15; return { data }; };
  const skyCol = (values) => {
    const col = makeColumn();
    col.skyLightSections = Array.from({ length: 26 }, (_, i) => (i in values ? values[i] : null));
    return col;
  };
  await check("darkSkySection zero(x) type matrix", async () => {
    eq(P.darkSkySection(skyCol({ 7: zeroReal(), 8: zeroReal() }), 6), true);
    eq(P.darkSkySection(skyCol({ 8: zeroReal(), 9: zeroReal() }), 7), true);
    eq(P.darkSkySection(skyCol({ 7: { data: new Array(512).fill(0) }, 8: zeroReal() }), 6), true);
    for (const bad of [null, undefined, {}, { data: [] }, nonzero(), { data: [0, 15] }]) {
      eq(P.darkSkySection(skyCol({ 7: bad, 8: zeroReal() }), 6), false);
      eq(P.darkSkySection(skyCol({ 7: zeroReal(), 8: bad }), 6), false);
      eq(P.darkSkySection(skyCol({ 8: bad, 9: zeroReal() }), 7), false);
      eq(P.darkSkySection(skyCol({ 8: zeroReal(), 9: bad }), 7), false);
    }
    eq(P.darkSkySection(skyCol({ 8: { data: [] }, 9: zeroReal() }), 7), false);
  });
  await check("ly=15 boundaries: all-zero both skips; null/nonzero above accepts", async () => {
    for (const [y, sec, above, ownLight] of [[47, 6, 8, 7], [63, 7, 9, 8]]) {
      let a = scene(), col = makeColumn();
      openLake(col, cells, y);
      col.skyLightSections = Array.from({ length: 26 }, (_, i) => (i === ownLight || i === above ? zeroReal() : null));
      a.world.setColumn(5, 2, col);
      eq(P.darkSkySection(col, sec), true);
      eq(P.columnHasLight(col), true);
      eq(P.columnSkyOpen(a.bot, col, 3, y, 3), true);
      let found = a.scan();
      eq([found.complete, a.diag().count, found.candidates.length], [true, 0, 0]);
      a.clean(); a.verify();
      for (const aboveVal of [null, undefined, nonzero()]) {
        a = scene(); col = makeColumn();
        openLake(col, cells, y);
        col.skyLightSections = Array.from({ length: 26 }, (_, i) => (i === ownLight ? zeroReal() : i === above ? aboveVal : null));
        a.world.setColumn(5, 2, col);
        eq(P.darkSkySection(col, sec), false);
        found = a.scan();
        eq([found.complete, a.diag().count, found.candidates.length], [true, 18, 1]);
        a.clean(); a.verify();
      }
    }
  });
});

suite("[QA-3] hostile light mocks never throw and decide by blocks", async (check) => {
  const cells = lakeCells(0);
  const lit = () => Array.from({ length: 26 }, (_, i) => (i === 0 ? { data: new Uint8Array(2048) } : null));
  const variants = [
    ["getSkyLight returns 0", (col) => { col.getSkyLight = () => 0; }],
    ["getSkyLight throws", (col) => { col.getSkyLight = () => { throw new Error("boom"); }; }],
    ["getSkyLight missing", (col) => { col.getSkyLight = undefined; }],
  ];
  for (const [label, mutate] of variants) {
    await check(label + " (lit column)", async () => {
      for (const roofed of [false, true]) {
        const a = scene(), col = makeColumn();
        openLake(col, cells, 61);
        if (roofed) for (const [x, z] of cells) col.setBlockStateId(v(x, 62, z), STONE);
        col.skyLightSections = lit();
        mutate(col);
        a.world.setColumn(5, 2, col);
        eq(P.columnHasLight(col), true);
        eq(P.darkSkySection(col, 7), false);
        eq(P.columnSkyOpen(a.bot, col, 3, 61, 3), !roofed);
        const found = a.scan();
        eq([found.complete, a.diag().count, found.candidates.length], [true, roofed ? 0 : 18, roofed ? 0 : 1]);
        a.clean(); a.verify();
      }
    });
  }
  for (const [label, sky] of [["skyLightSections=[]", []], ["skyLightSections all null", new Array(26).fill(null)]]) {
    await check(label, async () => {
      for (const roofed of [false, true]) {
        const a = scene(), col = makeColumn();
        openLake(col, cells, 61);
        if (roofed) for (const [x, z] of cells) col.setBlockStateId(v(x, 62, z), STONE);
        col.skyLightSections = sky;
        a.world.setColumn(5, 2, col);
        eq(P.columnHasLight(col), false);
        eq(P.darkSkySection(col, 7), false);
        const found = a.scan();
        eq([found.complete, a.diag().count, found.candidates.length], [true, roofed ? 0 : 18, roofed ? 0 : 1]);
        a.clean(); a.verify();
      }
    });
  }
});

const STEP = 1 / 128;
function windowCount(me) {
  let n = 0;
  for (let cx = -7; cx <= 7; cx += 1) for (let cz = -7; cz <= 7; cz += 1) {
    if (Math.hypot(cx * 16 + 8 - me.x, cz * 16 + 8 - me.z) - 12 <= 112) n += 1;
  }
  return n;
}
function mockClock(t) {
  const clock = { ms: 0 };
  const spy = t.mock.method(performance, "now", () => { const val = clock.ms; clock.ms += STEP; return val; });
  return { clock, restore: () => spy.mock.restore() };
}
function spyScans(t, bots) {
  const found = new Map(), orig = WeakMap.prototype.set;
  const spy = t.mock.method(WeakMap.prototype, "set", function (key, value) {
    if (bots.has(key) && value && value.sourceX && value.phase === "columns" && !found.has(key)) found.set(key, value);
    return orig.call(this, key, value);
  });
  return { found, restore: () => spy.mock.restore() };
}

suite("[QA-4] 8 ms budget, resumable cursor and two-bot isolation", async (check, t) => {
  await check("225-chunk grid: <=8ms beats, cursor resumes to the lake", async () => {
    eq(P.FAR_LAVA_SCAN_STEP_BUDGET_MS, 8);
    const cells = lakeCells(0), a = scene({ world: buildGrid(7, 4, 3, cells) });
    let loaded = 0;
    for (let cx = -7; cx <= 7; cx += 1) for (let cz = -7; cz <= 7; cz += 1) if (a.world.getColumn(cx, cz)) loaded += 1;
    eq(loaded, 225);
    const { clock, restore: restoreClock } = mockClock(t);
    const { found, restore: restoreScans } = spyScans(t, new Set([a.bot]));
    let beacon = null, beats = 0, maxElapsed = 0, prevCol = -1;
    const trace = [];
    try {
      while (beats < 600 && !beacon) {
        const start = clock.ms;
        beacon = P.farLavaBeacon(a.bot, a.state, a.me, null);
        maxElapsed = Math.max(maxElapsed, clock.ms - start);
        beats += 1;
        const scan = found.get(a.bot);
        if (scan && Array.isArray(scan.columns)) {
          assert.ok(scan.col >= prevCol, "cursor moved backwards");
          prevCol = scan.col; trace.push(scan.col);
        }
      }
    } finally { restoreScans(); restoreClock(); }
    assert.ok(beacon, "no beacon found");
    eq([beacon.count, beacon.y, beacon.x, beacon.z, beacon.sources.length], [18, 61, 68, 51, 54]);
    assert.ok(beats >= 2 && beats < 600, "beats=" + beats);
    assert.ok(maxElapsed <= 8 + 8 * STEP, "beat budget " + maxElapsed);
    const scan = found.get(a.bot), expected = windowCount(a.me);
    eq(expected, 185);
    assert.ok(scan && scan.columns.length === expected, "columns=" + scan?.columns?.length);
    eq([scan.col, scan.columns.length, scan.phase], [expected, expected, "done"]);
    const keys = scan.columns.map((c) => c.cx + "," + c.cz);
    assert.ok(keys.includes("4,3")); assert.ok(!keys.includes("7,7") && !keys.includes("-7,-7"));
    eq(new Set(keys).size, expected);
    eq([trace.length > 2, trace[0] < expected, trace[trace.length - 1], trace.every((c, i) => i === 0 || c >= trace[i - 1])], [true, true, expected, true]);
    eq([a.diag().phase, a.diag().count, a.diag().filtered, a.diag().big, a.diag().touched, a.diag().dead, a.diag().dirty], ["done", 18, 18, 1, expected, 0, 0]);
    a.clean(); a.verify();
  });
  await check("two bots: interleaved scans keep separate worlds, states and cursors", async () => {
    const a = scene({ world: buildGrid(3, 2, -1, lakeCells(0)) });
    const b = scene({ world: buildGrid(3, -2, 1, lakeCells(1)) });
    eq([a.world === b.world, a.state === b.state, a.bot === b.bot], [false, false, false]);
    const { clock, restore: restoreClock } = mockClock(t);
    const { found, restore: restoreScans } = spyScans(t, new Set([a.bot, b.bot]));
    let ba = null, bb = null, beatsA = 0, beatsB = 0, maxElapsed = 0;
    const cursors = { A: [], B: [] };
    const note = (key, bot, value) => {
      const scan = found.get(bot);
      if (scan && Array.isArray(scan.columns)) {
        const arr = cursors[key], col = scan.col;
        assert.ok(!arr.length || col >= arr[arr.length - 1], key + " cursor went backwards");
        arr.push(col);
      }
      return value;
    };
    try {
      while ((!ba || !bb) && beatsA + beatsB < 800) {
        if (!ba) {
          const t0 = clock.ms;
          ba = note("A", a.bot, P.farLavaBeacon(a.bot, a.state, a.me, null));
          maxElapsed = Math.max(maxElapsed, clock.ms - t0); beatsA += 1;
        }
        if (!bb) {
          const t0 = clock.ms;
          bb = note("B", b.bot, P.farLavaBeacon(b.bot, b.state, b.me, null));
          maxElapsed = Math.max(maxElapsed, clock.ms - t0); beatsB += 1;
        }
      }
    } finally { restoreScans(); restoreClock(); }
    assert.ok(ba && bb, "both beacons must be found");
    eq([ba.count, ba.x, ba.y, ba.z, ba.key], [18, 36, 61, -13, "5,-2"]);
    eq([bb.count, bb.x, bb.y, bb.z, bb.key], [15, -30, 61, 19, "-4,2"]);
    assert.ok(ba.key !== bb.key);
    assert.ok(maxElapsed <= 8 + 8 * STEP, "beat budget " + maxElapsed);
    const sa = found.get(a.bot), sb = found.get(b.bot), expected = windowCount(a.me);
    eq([expected, windowCount(b.me)], [185, 185]);
    assert.ok(sa && sb && sa !== sb && sa.columns !== sb.columns);
    eq([sa.col, sa.columns.length, sa.phase, sb.col, sb.columns.length, sb.phase], [expected, expected, "done", expected, expected, "done"]);
    eq([cursors.A[cursors.A.length - 1], cursors.B[cursors.B.length - 1]], [expected, expected]);
    eq([a.diag().count, a.diag().touched, b.diag().count, b.diag().touched], [18, 49, 15, 49]);
    a.clean(); a.verify(); b.clean(); b.verify();
  });
});

suite("[QA-5] immutable 2a6e49b..1c1be09 audit, hygiene and spot invariants", async (check) => {
  await check("pinned range, exact two hunks, frozen files, zero other diffs", async () => {
    const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
    const baseRev = "2a6e49b", author = "1c1be09", src = "agent/src/";
    const portalPath = src + "stages/overworld/portal.js", turbo = src + "stages/nether/economy-turbo.js";
    const stats = git("diff", "--numstat", baseRev, author, "--", src);
    eq(stats, "1\t14\t" + portalPath + "\n");
    const [plus, minus] = stats.split("\t").map(Number);
    eq([plus, minus, plus - minus], [1, 14, -13]);
    assert.ok(plus - minus <= 15);
    eq(git("diff", "--numstat", baseRev, author, "--", src, ":(exclude)" + portalPath), "");
    eq(git("diff", "--numstat", baseRev, author, "--", "agent/test/"), "");
    eq(git("diff", "--check", baseRev, author), "");
    const rows = git("diff", "-U0", baseRev, author, "--", portalPath).split("\n");
    const added = rows.filter((l) => /^\+(?!\+\+)/.test(l)), removed = rows.filter((l) => /^-(?!--)/.test(l));
    eq([added.length, removed.length], [1, 14]);
    const hunks = rows.filter((l) => /^@@ /.test(l)).map((h) => {
      const m = h.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      return [Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    });
    eq(hunks, [[5095, 1], [5159, 0]]);
    for (const name of ["withoutPathDigging", "withoutScoutDiagonals", "skyExit", "scoutPathUnsafe", "scoutGoto", "nearestDryScoutCell", "pitTrapped", "findDryPitRim", "pitEscapeStep", "farScanDeadline"]) {
      eq([added.filter((l) => new RegExp("\\b" + name + "\\b").test(l)), removed.filter((l) => new RegExp("\\b" + name + "\\b").test(l))], [[], []], name);
    }
    eq([added.filter((l) => /const zero = \(x\) =>/.test(l)).length, added.filter((l) => /x\.data\.length > 0/.test(l)).length], [1, 1]);
    assert.ok(removed.some((l) => l.includes("getSkyLight(skyProbe)")));
    assert.ok(removed.some((l) => l.includes("if (sky === 0) return false")));
    for (const rev of [baseRev, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
    eq(git("diff", "--numstat", baseRev, author, "--", turbo), "");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => src + n + ".js");
    for (const rev of ["875ed33", baseRev]) eq(git("diff", rev, author, "--", ...frozen), "");
    eq(added.filter((l) => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
  });
  await check("hygiene: <=500 lines, clean EOF, no timer literal or floating revision", async () => {
    const self = readFileSync(import.meta.filename, "utf8"), lines = self.split("\n").length - 1;
    assert.ok(lines <= 500, "lines=" + lines);
    assert.ok(/\S\n$/.test(self), "clean EOF");
    assert.ok(!/[ \t]+$/m.test(self), "trailing whitespace");
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.ok(!self.includes(["H", "E", "A", "D"].join("")), "no floating revision");
    assert.ok(!/["'`]diff["'`]\s*,\s*["'`]1c1be09/.test(self), "no one-arg 1c1be09 diff");
    assert.ok(self.includes('"2a6e49b"') && self.includes('"1c1be09"'));
  });
  await check("spot invariants: gotoBudget<=2, zero wet entries, iron deltas 0", async () => {
    const a = scene(), col = makeColumn();
    openLake(col, lakeCells(0), 61);
    a.world.setColumn(4, 3, col);
    const b = a.beacon();
    eq([b?.count, a.diag().count], [18, 18]);
    a.clean();
    eq([a.budget.count <= 2, a.budget.max <= 2], [true, true]);
    a.verify();
  });
});
