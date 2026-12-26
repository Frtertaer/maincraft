#!/usr/bin/env node
/**
 * Валидация тактики боя с Варденом на новых сидах "val<k>" (в разработке и обучении не участвовали).
 *
 * 1. Основной прогон: N эпизодов (по умолчанию 500) в пуле воркеров со сторожем (зависание → падение "timeout").
 *    Исходы, доля побед, падения, время убийства, ресурсы, урон — всего, по уровням экипировки, сложности и плану.
 * 2. Замер времени тика контроллера в отдельном проходе без конкуренции за CPU, как у живого бота: каждый эпизод —
 *    первый бой в свежем воркере после прогрева JIT, полная сборка мусора перед боем (процесс перезапускается
 *    с --expose-gc), паузы GC сопоставляются с медленными тиками (PerformanceObserver "gc").
 *
 * Пороги (код выхода 1 при нарушении): побед ≥ 98%, 0 падений, P99 тика контроллера ≤ 2 мс.
 *
 *   node scripts/bench/warden-validate.mjs [--engine js|wasm] [--n 500] [--prefix val] [--weights PATH|none]
 *       [--workers N] [--timing 60] [--json docs/bench/warden-validation[-wasm].json]
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { availableParallelism, cpus } from "node:os";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = fileURLToPath(import.meta.url);

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

// сборка мусора перед эпизодом в проходе замера — как у адаптера перед боем: нужен --expose-gc
if (typeof globalThis.gc !== "function" && Number(opt("timing", "60")) > 0 && !process.env.WARDEN_VALIDATE_CHILD) {
  const r = spawnSync(process.execPath, ["--expose-gc", SELF, ...args], { stdio: "inherit", env: { ...process.env, WARDEN_VALIDATE_CHILD: "1" } });
  process.exit(r.status ?? 1);
}

const { EvalPool, TIMING_PHASES } = await import("../../modules/warden-killer/src/evalpool.js");
const { DEFAULT_PARAMS } = await import("../../modules/warden-killer/src/controller.js");
const { loadWeights, DEFAULT_WEIGHTS_URL } = await import("../../modules/warden-killer/src/weights.js");
const { TPS } = await import("../../modules/warden-killer/src/mechanics.js");

const SLOW_MS = 2;

function quantiles(sorted, ps) {
  const out = {};
  for (const [k, p] of ps) out[k] = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
  return out;
}

const round = (v, d = 3) => (v == null ? null : +v.toFixed(d));

/** Сводка серии эпизодов: исходы, время убийства, ресурсы, урон. */
export function outcomeStats(results) {
  const n = results.length;
  const outcomes = {};
  for (const r of results) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  const wins = results.filter((r) => r.outcome === "win");
  const kills = wins.map((r) => r.killTick).sort((a, b) => a - b);
  const kq = quantiles(kills, [
    ["p50", 0.5],
    ["p90", 0.9],
    ["p99", 0.99],
  ]);
  const sum = (f, rs = results) => rs.reduce((s, r) => s + (f(r) ?? 0), 0);
  const mean = (f, rs = results) => (rs.length ? sum(f, rs) / rs.length : 0);
  const totals = (field) => {
    const o = {};
    for (const r of results) for (const [k, v] of Object.entries(r[field] ?? {})) if (v > 0) o[k] = (o[k] ?? 0) + v;
    return o;
  };
  const shot = sum((r) => r.arrowsShot);
  return {
    episodes: n,
    outcomes,
    wins: wins.length,
    winrate: n ? round(wins.length / n, 4) : 0,
    crashes: outcomes.crash ?? 0,
    killTime: {
      ticks: { ...kq, max: kills.length ? kills[kills.length - 1] : null, mean: kills.length ? round(mean((r) => r.killTick, wins), 1) : null },
      seconds: { p50: round(kq.p50 / TPS, 1), p90: round(kq.p90 / TPS, 1), p99: round(kq.p99 / TPS, 1), max: kills.length ? round(kills[kills.length - 1] / TPS, 1) : null },
    },
    damage: {
      meanTaken: round(mean((r) => r.damageTaken)),
      maxTaken: round(Math.max(0, ...results.map((r) => r.damageTaken ?? 0))),
      minLowestHp: round(Math.min(20, ...results.map((r) => r.lowestHp ?? 20))),
      episodesWithDamage: results.filter((r) => (r.damageTaken ?? 0) > 0).length,
      meanSonicBooms: round(mean((r) => r.boomsTaken)),
      meanMelee: round(mean((r) => r.meleeTaken)),
      totemsUsed: sum((r) => r.totemsUsed),
      bySource: totals("damageBySource"),
    },
    resources: {
      meanArrowsShot: round(mean((r) => r.arrowsShot), 2),
      arrowHitRate: shot ? round(sum((r) => r.arrowsHit) / shot) : null,
      meanSnowballs: round(mean((r) => r.snowballs), 2),
      meanBlocksPlaced: round(mean((r) => r.blocksPlaced), 2),
      meanBlocksBroken: round(mean((r) => r.blocksBroken), 2),
      meanEaten: round(mean((r) => r.eaten), 2),
      itemsUsedTotal: totals("itemsUsed"),
      itemsGainedTotal: totals("itemsGained"),
      blocksPlacedTotal: totals("blocksPlacedByItem"),
      eatenTotal: totals("eatenByItem"),
    },
  };
}

function groupBy(results, key) {
  const g = {};
  for (const r of results) (g[key(r)] ??= []).push(r);
  const out = {};
  for (const [k, rs] of Object.entries(g).sort()) {
    const s = outcomeStats(rs);
    out[k] = { episodes: s.episodes, wins: s.wins, winrate: s.winrate, killP50: s.killTime.ticks.p50, killP90: s.killTime.ticks.p90, meanDamageTaken: s.damage.meanTaken };
  }
  return out;
}

/** Сводка замера тиков: все тики, медленные (> 2 мс) с паузами GC, по фазам. */
export function timingStats(results) {
  let total = 0;
  for (const r of results) total += r.tickTimes?.length ?? 0;
  const all = new Float64Array(total);
  const byPhase = TIMING_PHASES.map(() => []);
  let o = 0;
  for (const r of results) {
    if (!r.tickTimes) continue;
    for (let i = 0; i < r.tickTimes.length; i++) {
      all[o++] = r.tickTimes[i];
      byPhase[r.tickPhases[i]].push(r.tickTimes[i]);
    }
  }
  all.sort();
  const qs = [
    ["p50", 0.5],
    ["p99", 0.99],
    ["p999", 0.999],
  ];
  const q = quantiles(all, qs);
  const slow = results.flatMap((r) => r.slowTicks ?? []);
  const phases = {};
  TIMING_PHASES.forEach((name, i) => {
    const a = Float64Array.from(byPhase[i]).sort();
    if (!a.length) return;
    const pq = quantiles(a, qs);
    phases[name] = { ticks: a.length, p50: round(pq.p50, 4), p99: round(pq.p99, 4), max: round(a[a.length - 1], 4), over2ms: a.filter((x) => x > SLOW_MS).length };
  });
  return {
    episodes: results.length,
    ticks: total,
    msPerTick: { p50: round(q.p50, 4), p99: round(q.p99, 4), p999: round(q.p999, 4), max: round(all[all.length - 1] ?? 0, 4), mean: round(all.reduce((s, x) => s + x, 0) / Math.max(1, total), 4) },
    over2ms: { count: slow.length, share: round(slow.length / Math.max(1, total), 6), withGc: slow.filter((s) => s.gc).length, worst: slow.sort((a, b) => b.ms - a.ms).slice(0, 10) },
    phases,
  };
}

async function main() {
  const N = Number(opt("n", "500"));
  const prefix = opt("prefix", "val");
  const workers = Number(opt("workers", String(availableParallelism())));
  const nTiming = Number(opt("timing", "60"));
  const weightsArg = opt("weights", null);
  const engine = opt("engine", "js");
  const jsonOut = resolve(ROOT, opt("json", `docs/bench/warden-validation${engine === "js" ? "" : `-${engine}`}.json`));

  let params = { ...DEFAULT_PARAMS };
  let weightsInfo = { source: "defaults (DEFAULT_PARAMS)" };
  if (weightsArg !== "none") {
    const path = weightsArg ? resolve(ROOT, weightsArg) : fileURLToPath(DEFAULT_WEIGHTS_URL);
    const w = loadWeights(path);
    if (w) {
      params = w.params;
      weightsInfo = { source: relative(ROOT, path), model: w.meta.model ?? null, generatedAt: w.meta.generatedAt ?? null, ignoredKeys: w.ignored };
    } else weightsInfo = { source: `defaults (нет файла ${relative(ROOT, path)})` };
  }
  console.log(`Движок: ${engine}. Параметры: ${weightsInfo.source}`);

  const t0 = performance.now();
  const pool = new EvalPool({ engine, size: workers, timeoutMs: 180000 });
  const results = await pool.run(Array.from({ length: N }, (_, k) => ({ seed: `${prefix}${k}`, params })));
  await pool.close();
  const mainSec = (performance.now() - t0) / 1000;
  const stats = outcomeStats(results);
  const failures = results
    .filter((r) => r.outcome !== "win")
    .map((r) => ({ seed: r.seed, outcome: r.outcome, tier: r.tier, difficulty: r.difficulty, ticks: r.ticks, wardenHp: r.wardenHp, plan: r.plan, error: r.error ?? null }));
  console.log(`Эпизодов ${N} (${prefix}0…${prefix}${N - 1}), ${workers} воркеров, ${mainSec.toFixed(1)} с`);
  console.log(`  исходы ${JSON.stringify(stats.outcomes)}, побед ${(stats.winrate * 100).toFixed(2)}%, падений ${stats.crashes}`);
  console.log(`  убийство: p50 ${stats.killTime.seconds.p50} с, p90 ${stats.killTime.seconds.p90} с, max ${stats.killTime.seconds.max} с`);
  console.log(`  урон: средний ${stats.damage.meanTaken}, эпизодов с уроном ${stats.damage.episodesWithDamage}, минимум HP ${stats.damage.minLowestHp}, тотемов ${stats.damage.totemsUsed}`);
  console.log(`  ресурсы: стрел ${stats.resources.meanArrowsShot} (попаданий ${(stats.resources.arrowHitRate * 100).toFixed(1)}%), снежков ${stats.resources.meanSnowballs}, блоков ${stats.resources.meanBlocksPlaced}`);
  for (const f of failures) console.log(`  ✗ ${f.seed} ${f.tier} ${f.difficulty} ${f.outcome} t=${f.ticks} wardenHp=${f.wardenHp} plan=${f.plan?.type ?? "-"} ${f.error ?? ""}`);

  let timing = null;
  if (nTiming > 0) {
    const t1 = performance.now();
    const tp = new EvalPool({ engine, size: 1, timing: true, fresh: true, timeoutMs: 180000 });
    const tr = await tp.run(Array.from({ length: Math.min(nTiming, N) }, (_, k) => ({ seed: `${prefix}${k}`, params })));
    await tp.close();
    timing = { gcExposed: typeof globalThis.gc === "function", seconds: round((performance.now() - t1) / 1000, 1), ...timingStats(tr) };
    const m = timing.msPerTick;
    console.log(`Тик контроллера (${timing.episodes} эпизодов — каждый первый в свежем воркере, ${timing.ticks} тиков, gc ${timing.gcExposed ? "да" : "нет"}):`);
    console.log(`  p50 ${m.p50} | p99 ${m.p99} | p999 ${m.p999} | max ${m.max} мс; > 2 мс: ${timing.over2ms.count} (с GC ${timing.over2ms.withGc})`);
    for (const [k, v] of Object.entries(timing.phases)) console.log(`  ${k.padEnd(8)} тиков ${String(v.ticks).padStart(6)}  p50 ${v.p50}  p99 ${v.p99}  max ${v.max}  > 2 мс: ${v.over2ms}`);
  }

  const problems = [];
  if (stats.winrate < 0.98) problems.push(`побед ${(stats.winrate * 100).toFixed(2)}% < 98%`);
  if (stats.crashes > 0) problems.push(`падений ${stats.crashes}`);
  if (timing && timing.msPerTick.p99 > SLOW_MS) problems.push(`P99 тика ${timing.msPerTick.p99} мс > 2 мс`);
  const report = {
    generatedAt: new Date().toISOString(),
    pass: problems.length === 0,
    problems,
    engine,
    seeds: { prefix, count: N },
    weights: weightsInfo,
    params,
    cpu: cpus()[0]?.model ?? "unknown",
    workers,
    node: process.version,
    seconds: round(mainSec, 1),
    ...stats,
    byTier: groupBy(results, (r) => r.tier),
    byDifficulty: groupBy(results, (r) => r.difficulty),
    byPlan: groupBy(results, (r) => r.plan?.type ?? "none"),
    failures,
    timing,
  };
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
  console.log(report.pass ? "PASS" : `FAIL: ${problems.join("; ")}`);
  console.log(`Отчёт: ${relative(ROOT, jsonOut)}`);
  process.exitCode = report.pass ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) await main();
