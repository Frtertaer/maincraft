#!/usr/bin/env node
/**
 * Обучение тактики боя с Варденом (Система B, без LLM): CEM по исходам эпизодов симулятора на обучающих сидах
 * "train<k>" с повтором поражений, затем отбор модели на отложенных сидах "select<k>": параметры по умолчанию,
 * итоговое среднее распределения и лучший кандидат обучения. Побеждает меньше падений, затем больше побед,
 * затем выше средняя оценка эпизода. Валидационные сиды "val<k>" здесь не используются
 * (их играет только scripts/bench/warden-validate.mjs).
 *
 * Пишет веса (modules/warden-killer/weights/warden-tactics.json) и отчёт (docs/bench/warden-training.json).
 *
 *   node scripts/bench/warden-train.mjs [--iterations 10] [--pop 12] [--seeds 16] [--replay 8] [--select 300]
 *       [--workers N] [--seed warden-v1] [--out PATH] [--json PATH]
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { availableParallelism, cpus } from "node:os";
import { EvalPool } from "../../modules/warden-killer/src/evalpool.js";
import { train, episodeScore, TRAIN_PREFIX } from "../../modules/warden-killer/src/learn.js";
import { DEFAULT_PARAMS } from "../../modules/warden-killer/src/controller.js";
import { makeWeights, WEIGHTS_FORMAT } from "../../modules/warden-killer/src/weights.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const SELECT_PREFIX = "select";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

/** Сводка серии эпизодов одной политики. */
export function summarizeRuns(results) {
  const n = results.length;
  const wins = results.filter((r) => r.outcome === "win");
  const crashes = results.filter((r) => r.outcome === "crash").length;
  const kills = wins.map((r) => r.killTick).sort((a, b) => a - b);
  const q = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
  const mean = (f) => (n ? results.reduce((s, r) => s + f(r), 0) / n : 0);
  const outcomes = {};
  for (const r of results) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  return {
    episodes: n,
    outcomes,
    wins: wins.length,
    winrate: n ? wins.length / n : 0,
    crashes,
    meanScore: +mean(episodeScore).toFixed(3),
    killTicks: { p50: q(kills, 0.5), p90: q(kills, 0.9), max: kills.length ? kills[kills.length - 1] : null },
    meanDamageTaken: +mean((r) => r.damageTaken ?? 0).toFixed(3),
    meanArrowsShot: +mean((r) => r.arrowsShot ?? 0).toFixed(2),
    meanSnowballs: +mean((r) => r.snowballs ?? 0).toFixed(2),
    meanBlocksPlaced: +mean((r) => r.blocksPlaced ?? 0).toFixed(2),
  };
}

/** Порядок отбора: меньше падений, больше побед, выше средняя оценка; при равенстве — раньше в списке. */
export function selectModel(cands) {
  return [...cands].sort((a, b) => a.stats.crashes - b.stats.crashes || b.stats.wins - a.stats.wins || b.stats.meanScore - a.stats.meanScore || a.order - b.order)[0];
}

async function main() {
  const iterations = Number(opt("iterations", "10"));
  const popSize = Number(opt("pop", "12"));
  const seedsPerIter = Number(opt("seeds", "16"));
  const maxReplay = Number(opt("replay", "8"));
  const nSelect = Number(opt("select", "300"));
  const workers = Number(opt("workers", String(availableParallelism())));
  const seed = opt("seed", "warden-v1");
  const out = resolve(ROOT, opt("out", "modules/warden-killer/weights/warden-tactics.json"));
  const jsonOut = resolve(ROOT, opt("json", "docs/bench/warden-training.json"));

  const t0 = performance.now();
  const pool = new EvalPool({ size: workers, timeoutMs: 180000 });
  let episodes = 0;
  const evaluate = async (jobs) => {
    episodes += jobs.length;
    return pool.run(jobs);
  };
  console.log(`CEM: ${iterations} итераций × ${popSize} кандидатов × (${seedsPerIter} новых + до ${maxReplay} повторных сидов), воркеров ${workers}`);
  const res = await train({
    evaluate,
    iterations,
    popSize,
    seedsPerIter,
    maxReplay,
    seed,
    log: (row) =>
      console.log(
        `  итерация ${row.iteration}: сидов ${row.seeds} (повтор ${row.replayed}), среднее: оценка ${row.meanScore} побед ${(row.meanWinrate * 100).toFixed(1)}%, лучший: ${row.bestScore} / ${(row.bestWinrate * 100).toFixed(1)}%, σ ${row.sigma}, пул поражений ${row.replayPool}`,
      ),
  });
  const trainSec = (performance.now() - t0) / 1000;

  const cands = [
    { name: "defaults", params: { ...DEFAULT_PARAMS } },
    { name: "mean", params: res.params },
    { name: "best", params: res.best.params },
  ];
  const uniq = [];
  for (const c of cands) if (!uniq.some((u) => JSON.stringify(u.params) === JSON.stringify(c.params))) uniq.push(c);
  console.log(`Отбор на ${nSelect} отложенных сидах "${SELECT_PREFIX}<k>": ${uniq.map((c) => c.name).join(", ")}`);
  const t1 = performance.now();
  uniq.forEach((c, i) => (c.order = i));
  for (const c of uniq) {
    const jobs = Array.from({ length: nSelect }, (_, k) => ({ seed: `${SELECT_PREFIX}${k}`, params: c.params }));
    const rs = await evaluate(jobs);
    c.stats = summarizeRuns(rs);
    c.failures = rs.filter((r) => r.outcome !== "win").map((r) => ({ seed: r.seed, outcome: r.outcome, tier: r.tier, plan: r.plan?.type ?? null, error: r.error ?? null }));
    console.log(`  ${c.name}: побед ${c.stats.wins}/${nSelect}, падений ${c.stats.crashes}, оценка ${c.stats.meanScore}, убийство p50 ${c.stats.killTicks.p50} p90 ${c.stats.killTicks.p90} тиков, урон ${c.stats.meanDamageTaken}`);
  }
  await pool.close();
  const chosen = selectModel(uniq);
  const selectSec = (performance.now() - t1) / 1000;
  console.log(`Выбрано: ${chosen.name}`);

  const meta = {
    createdBy: "scripts/bench/warden-train.mjs",
    generatedAt: new Date().toISOString(),
    model: chosen.name,
    training: { method: "CEM (diagonal Gaussian, decaying noise, common random numbers, failure replay)", seed, iterations, popSize, seedsPerIter, maxReplay, trainSeedPrefix: TRAIN_PREFIX },
    selection: { seedPrefix: SELECT_PREFIX, episodes: nSelect, stats: chosen.stats },
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(makeWeights(chosen.params, meta), null, 2) + "\n");
  const report = {
    generatedAt: meta.generatedAt,
    format: WEIGHTS_FORMAT,
    weightsFile: relative(ROOT, out),
    cpu: cpus()[0]?.model ?? "unknown",
    workers,
    node: process.version,
    episodes,
    seconds: { training: +trainSec.toFixed(1), selection: +selectSec.toFixed(1) },
    training: { ...meta.training, history: res.history, finalReplayPool: res.replay, best: { iteration: res.best.iteration, score: res.best.score, winrate: res.best.winrate } },
    selection: uniq.map((c) => ({ name: c.name, params: c.params, stats: c.stats, failures: c.failures })),
    chosen: chosen.name,
  };
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
  console.log(`Веса: ${report.weightsFile}; отчёт: ${relative(ROOT, jsonOut)}; эпизодов ${episodes}, ${(trainSec + selectSec).toFixed(1)} с`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
