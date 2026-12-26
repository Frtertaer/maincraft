/**
 * Паритет симулятора и тактики Вардена: rust/crates/warden против modules/warden-killer, до последнего бита.
 *
 *   RUST_PARITY_ARENAS — случайных арен (60)
 *   RUST_PARITY_FIGHTS — боёв со случайными действиями (60) и столько же — под управлением тактики
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../modules/core/src/rng.js";
import { generateArena } from "../../modules/warden-killer/src/arena.js";
import { rustJson, skip } from "../rust-parity/binary.mjs";
import { fightJs, firstDifference, playJs, randomPlayer, sha256, tacticFight } from "../rust-parity/warden-driver.mjs";

const ARENAS = Number(process.env.RUST_PARITY_ARENAS || 60);
const FIGHTS = Number(process.env.RUST_PARITY_FIGHTS || 60);
const TIERS = ["T0", "T1", "T2"];
const DIFFICULTIES = ["easy", "normal", "hard"];

/** Арена модуля на JS в том же виде, в каком её печатает Rust. */
function arena({ seed, options }) {
  const { world, bot, warden, shrieker, meta } = generateArena(seed, options);
  return { blocks: sha256(world.cells), size: [world.sx, world.sy, world.sz], bot, warden, shrieker, meta };
}

/** Размеры пещеры: каждый задан или оставлен генератору. */
function randomOptions(rng) {
  const options = {};
  if (rng.chance(0.5)) options.innerX = rng.int(40, 80);
  if (rng.chance(0.5)) options.innerZ = rng.int(40, 80);
  if (rng.chance(0.5)) options.ceilMin = rng.int(8, 24);
  if (rng.chance(0.5)) options.ceilMax = (options.ceilMin ?? 20) + rng.int(0, 16);
  return options;
}

test("арены: сиды обучения и проверки и случайные размеры — блок в блок", { skip }, () => {
  const rng = new Rng("parity:arenas");
  const cases = [
    ...Array.from({ length: 40 }, (_, i) => ({ seed: `val${i}`, options: {} })),
    ...Array.from({ length: 20 }, (_, i) => ({ seed: `train${i}`, options: {} })),
    ...Array.from({ length: ARENAS }, (_, i) => ({ seed: `арена ${i}`, options: randomOptions(rng) })),
  ];
  const got = rustJson("arena", cases);
  for (const [i, c] of cases.entries()) assert.deepEqual(got[i], arena(c), JSON.stringify(c));
});

/** Бои play(setup, {trace}) на JS повторяет Rust в режиме mode: каждый тик и итог совпадают. */
function compareFights(mode, setups, play) {
  const fights = setups.map((setup) => play(setup));
  const got = rustJson(
    mode,
    fights.map((f) => f.input),
  );
  for (const [i, { input, result }] of fights.entries()) {
    if (got[i].digest !== result.digest) {
      const { states } = play(setups[i], { trace: true });
      assert.fail(`${JSON.stringify(setups[i])}: ${firstDifference(mode, input, states)}`);
    }
    assert.deepEqual(got[i], result, JSON.stringify(setups[i]));
  }
  return fights.map((f) => f.result);
}

test("бой по случайным действиям: каждый тик совпадает с JS", { skip }, () => {
  const setups = Array.from({ length: FIGHTS }, (_, i) => ({
    seed: `случайный бой ${i}`,
    tier: i % 4 ? TIERS[i % 3] : undefined,
    difficulty: i % 5 ? DIFFICULTIES[i % 3] : undefined,
    maxTicks: 1500,
    triggered: i % 3 !== 0,
  }));
  const results = compareFights("episode", setups, (setup, options) => playJs(setup, randomPlayer(new Rng(setup.seed)), options));
  const sum = (f) => results.reduce((n, r) => n + f(r), 0);
  // бои не пустые: бот и бьёт, и строит, и получает
  assert.ok(sum((r) => r.arrowsHit) > 0 && sum((r) => r.blocksPlaced) > 0 && sum((r) => r.blocksBroken) > 0);
  assert.deepEqual([...new Set(results.flatMap((r) => Object.keys(r.damageBySource)))].sort(), ["fall", "mob_attack", "sonic_boom"]);
});

/** Сиды, на которых тактике приходится делать то, что в других боях бывает редко. */
const RARE = [
  ["dev116", "advances"],
  ["dev71", "lineRejected"],
  ["dx472", "arrowCalls"],
  ["dx477", "lureExtends"],
  ["dy599", "trips"],
  ["dy599", "refreshes"],
  ["dy3083", "rejected"],
];

test("бой, который ведёт тактика: каждое действие и каждый тик совпадают с JS", { skip }, () => {
  const setup = { maxTicks: 12000, triggered: true, params: {} };
  const seeds = [...new Set(RARE.map(([seed]) => seed))];
  const rare = compareFights(
    "fight",
    seeds.map((seed) => ({ ...setup, seed })),
    fightJs,
  );
  for (const [seed, event] of RARE) assert.ok(rare[seeds.indexOf(seed)].plan[event] > 0, `${seed}: ${event}`);

  const setups = Array.from({ length: FIGHTS }, (_, i) => tacticFight(i));
  const results = compareFights("fight", setups, fightJs);
  assert.ok(results.filter((r) => r.outcome === "win").length > 0.9 * FIGHTS);
  assert.deepEqual([...new Set(results.map((r) => r.plan.type))].sort(), ["pillar", "tunnel"]);
});
