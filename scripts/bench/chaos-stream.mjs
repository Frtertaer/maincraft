#!/usr/bin/env node
/**
 * Бенчмарк хаос-режиссёра в песочнице (M4.1b): стрим целиком — поток зрителей → ChaosDirector с лимитером → хост →
 * мир охотника (ИИ-Директор, личности Системы A без LLM, Варден M2) → ack (modules/chaos-director/sim/stream.js).
 *
 * 1. Сравнение режиссёров на одних и тех же стримах. N сидов chaosb<k> (по умолчанию 240), на каждом четыре
 *    варианта: none (без хаоса), limiter (лимитер M4.1a, риск от Hardcore Governor и прогноз риска приманки),
 *    riskless (тот же лимитер, риск и прогноз всегда 0), naive (без лимитера). Стрим: 30 минут донатов + 12 минут
 *    доигрывания очереди, сцены по 3 минуты, половина сцен — глубокая тьма с Варденом. Длительность у всех
 *    вариантов одинаковая (смерть бота — новая сцена), поэтому смерти сравниваются точным биномиальным тестом.
 *    Метрики: смерти на час и их причины, смерти в 30 с после опасного воздействия, угроза ИИ-Директора, риск
 *    Governor, урон в минуту; учёт донатов (потерянные, зависшие), задержка доната до исполнения, исполненные
 *    воздействия по видам, отказы хоста по причинам, немезиды в поле зрения, приманки Вардена.
 * 2. Время: отдельный проход в одном потоке после прогрева — тик песочницы целиком (мир охотника, ИИ-Директор,
 *    Варден, риск Governor, хаос) и обновление режиссёра вместе с исполнением хостом (4 раза в секунду).
 * 3. Воспроизводимость: хеш итогов прохода 1; часть стримов повторяется в другом воркере в обратном порядке.
 *
 * История порогов (честно, оба прогона в docs/bench):
 *   Прогон 1 (chaos0…47, пороги по dev0…7) не прошёл «лимитер против наивного»: 30 смертей против 33, p = 0.40
 *   (docs/bench/chaos-stream-run1.json). Разбор по причинам: единственное смертельное воздействие — приманка
 *   Вардена (смертей от Вардена 12 с лимитером против 5 без хаоса): ворота риска видели текущий риск, а Варден
 *   приходит к точке приманки через 10–30 с. Исправлено в лимитере: прогноз риска хоста (Варден в точке приманки)
 *   на воротах и при удержании. Второй найденный изъян: замена (класс 1) могла ждать без предела — теперь
 *   substituteWaitSec, потом насмешка. После правок 8 сидов разработки малы для оценки, поэтому пороги
 *   прогона 2 заданы по dev0…47 и до прогона на свежих сидах chaosb<k>; число сидов (240, 168 ч на вариант)
 *   выбрано по мощности: при разнице, как на dev0…47 (лимитер 28, наивный 39, без риска 41, без хаоса 24),
 *   мощность тестов ≈ 0.9.
 *
 * Пороги прогона 2 (код выхода 1 при нарушении):
 *   - ни одного потерянного или зависшего доната, очередь и копилки пусты к концу, 0 ошибок хоста — во всех вариантах;
 *   - лимитер: 0 нарушений правил (ворота риска calmSec, прогноз, удержание), пауза между опасными ≥ gapSec;
 *   - немезида ни разу не появилась в поле зрения бота;
 *   - смертей с лимитером меньше, чем с наивным режиссёром и чем с лимитером без риска: p < 0.05 в обоих тестах;
 *   - смертей в 30 с после опасного воздействия с лимитером меньше, чем у наивного: p < 0.05 (это «хаос добил
 *     бота, когда тот был в беде» — ровно то, от чего лимитер защищает; причинность — по общим смертям выше);
 *   - хаос с лимитером поднимает угрозу ИИ-Директора: знаковый тест по сидам, p < 0.05;
 *   - задержка доната ограничена: max ≤ poolMaxSec + maxWaitSec + substituteWaitSec + 30 с;
 *   - обновление режиссёра с хостом: P99 < 2 мс; тик песочницы целиком: P99 < 2 мс;
 *   - повтор даёт те же хеши, 0 падений.
 * Лимитер против стрима без хаоса — не порог, а отчёт: отношение частот смертей и его 95% интервал.
 *
 *   node scripts/bench/chaos-stream.mjs [--seeds 240] [--prefix chaosb] [--minutes 30] [--drain 12] [--workers N]
 *       [--timing 2] [--json docs/bench/chaos-stream.json]
 *
 * --timing K: K сидов в замере времени (0 — без замера).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { availableParallelism, cpus } from "node:os";
import { createHash } from "node:crypto";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { PerformanceObserver } from "node:perf_hooks";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "../..");

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const round = (v, d = 3) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);
const sorted = (xs) => Float64Array.from(xs).sort();
const q = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null);
const add = (into, from) => {
  for (const [k, v] of Object.entries(from ?? {})) into[k] = (into[k] ?? 0) + v;
  return into;
};

/** Точный биномиальный хвост при p = 0.5: P(X ≤ k) (lower) или P(X ≥ k). */
export function binomTail(k, n, lower = true) {
  if (n <= 0) return 1;
  let term = Math.pow(0.5, n);
  let acc = 0;
  for (let i = 0; i <= n; i++) {
    if (lower ? i <= k : i >= k) acc += term;
    term = (term * (n - i)) / (i + 1);
  }
  return Math.min(1, acc);
}

/** Итог стрима без времени (для хеша воспроизводимости). */
const digest = (r) =>
  JSON.stringify([r.seed, r.variant, r.ticks, r.deaths, r.deathsBy, r.deathsAfterDanger, r.menace, r.risk, r.damagePerMin, r.scenes.map((s) => [s.deep, s.ticks, s.died, s.by, s.taken]), r.fires ?? null, r.latencies ?? null, r.host.executed, r.host.failed, r.host.reasons, r.audit ?? null]);

// ------------------------------------------------------------------ воркер

if (!isMainThread) {
  const { runChaosStream } = await import("../../modules/chaos-director/sim/stream.js");
  const { mode, jobs, minutes, drain } = workerData;
  if (mode === "timing") {
    const gc = [];
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) gc.push(e.duration);
    });
    // прогрев: короткий стрим (не в замере)
    runChaosStream({ seed: jobs.warm, variant: "limiter", minutes: 5, drainMinutes: 2 });
    obs.observe({ entryTypes: ["gc"] });
    const tick = [];
    const chaos = [];
    for (const seed of jobs.measure) {
      const r = runChaosStream({ seed, variant: "limiter", minutes, drainMinutes: drain, timing: true });
      for (const t of r.timing.tickMs) tick.push(t);
      for (const t of r.timing.chaosMs) chaos.push(t);
    }
    obs.disconnect();
    parentPort.postMessage({ timing: { tick, chaos, gc } });
    process.exit(0);
  }
  for (const job of jobs) {
    let out;
    try {
      const r = runChaosStream({ seed: job.seed, variant: job.variant, minutes, drainMinutes: drain });
      out = { kind: job.kind, seed: job.seed, variant: job.variant, digest: digest(r), result: job.kind === "run" ? summarize(r) : null };
    } catch (e) {
      out = { kind: job.kind, seed: job.seed, variant: job.variant, crash: String(e?.stack ?? e) };
    }
    parentPort.postMessage(out);
  }
  process.exit(0);
}

/** Поля стрима для отчёта (без сцен и событий). */
function summarize(r) {
  return {
    seed: r.seed,
    variant: r.variant,
    hours: r.hours,
    scenes: r.scenes.length,
    deepScenes: r.scenes.filter((s) => s.deep).length,
    deaths: r.deaths,
    deathsBy: r.deathsBy,
    deathsAfterDanger: r.deathsAfterDanger,
    menace: r.menace,
    peakShare: r.peakShare,
    risk: r.risk,
    riskHighShare: r.riskHighShare,
    damagePerMin: r.damagePerMin,
    paid: r.stream.paid,
    value: r.stream.value,
    audit: r.audit ?? null,
    queueLeft: r.queueLeft ?? 0,
    poolsLeft: r.poolsLeft ?? 0,
    violations: r.violations,
    latencies: r.latencies ?? [],
    fires: r.fires ?? {},
    director: r.director ? { executed: r.director.executed, failed: r.director.failed, retries: r.director.retries, downgraded: r.director.downgraded, overlayOnly: r.director.overlayOnly } : null,
    dangerFires: r.dangerFires.map((f) => f.risk),
    minDangerGap: r.minDangerGap ?? null,
    host: {
      executed: r.host.executed,
      failed: r.host.failed,
      reasons: r.host.reasons,
      errors: r.host.errors,
      nemesisSpawned: r.host.nemesisSpawned,
      nemesisInSight: r.host.nemesisInSight,
      mutations: r.host.mutations,
      lures: r.host.lures,
      lureFromBot: r.host.lureFromBot,
      curses: r.host.curses,
    },
    taunts: r.taunts,
    warden: {
      emerged: sum(r.scenes.map((s) => s.warden.emerged)),
      heard: sum(r.scenes.map((s) => s.warden.heard)),
      melee: sum(r.scenes.map((s) => s.warden.melee)),
      booms: sum(r.scenes.map((s) => s.warden.booms)),
    },
    policy: r.scenes.reduce((acc, s) => add(acc, s.policy), {}),
  };
}

// ------------------------------------------------------------------ главный поток

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const SEEDS = Number(opt("seeds", "240"));
const PREFIX = opt("prefix", "chaosb");
const MINUTES = Number(opt("minutes", "30"));
const DRAIN = Number(opt("drain", "12"));
const WORKERS = Number(opt("workers", String(Math.max(1, Math.min(4, availableParallelism())))));
const TIMING_SEEDS = Number(opt("timing", "2"));
const JSON_OUT = resolve(ROOT, opt("json", "docs/bench/chaos-stream.json"));
if (PREFIX === "dev") console.warn("ВНИМАНИЕ: dev<k> — сиды настройки, итоговый замер на них нечестен");

const { VARIANTS, ATTRIBUTION } = await import("../../modules/chaos-director/sim/stream.js");
const { CHAOS } = await import("../../modules/chaos-director/src/director.js");
const { LIMITER } = await import("../../modules/chaos-director/src/limiter.js");

const THRESHOLDS = Object.freeze({
  lost: 0,
  inFlight: 0,
  hostErrors: 0,
  violations: 0,
  minDangerGapSec: LIMITER.gapSec,
  nemesisInView: 0,
  limiterVsNaiveP: 0.05,
  limiterVsRisklessP: 0.05,
  afterDangerVsNaiveP: 0.05,
  menaceSignP: 0.05,
  latencyMaxSec: CHAOS.poolMaxSec + CHAOS.maxWaitSec + CHAOS.substituteWaitSec + 30,
  chaosUpdateP99Ms: 2,
  tickP99Ms: 2,
});

const seeds = Array.from({ length: SEEDS }, (_, k) => `${PREFIX}${k}`);

/** Задания по воркерам (по кругу). */
async function pool(jobs, workers = WORKERS) {
  const results = [];
  await Promise.all(
    Array.from({ length: Math.min(workers, jobs.length) }, (_, w) => {
      const mine = jobs.filter((_, i) => i % workers === w);
      return new Promise((res, rej) => {
        const wk = new Worker(SELF, { workerData: { mode: "jobs", jobs: mine, minutes: MINUTES, drain: DRAIN } });
        wk.on("message", (r) => results.push(r));
        wk.on("error", rej);
        wk.on("exit", res);
      });
    }),
  );
  return results;
}

const t0 = performance.now();
const jobs = [];
for (const seed of seeds) for (const variant of VARIANTS) jobs.push({ kind: "run", seed, variant });
// повтор части стримов (лимитер) в обратном порядке: при другом числе заданий в воркере они попадут к другому
const repeatSeeds = seeds.slice(0, Math.min(3, SEEDS)).reverse();
for (const seed of repeatSeeds) jobs.push({ kind: "repeat", seed, variant: "limiter" });
console.log(`Стримов ${seeds.length * VARIANTS.length} (${SEEDS} сидов ${PREFIX}0…${PREFIX}${SEEDS - 1} × ${VARIANTS.join("/")}, ${MINUTES}+${DRAIN} мин), повторов ${repeatSeeds.length}, воркеров ${WORKERS}`);
const results = await pool(jobs);
const parallelSeconds = (performance.now() - t0) / 1000;

const problems = [];
for (const c of results.filter((r) => r.crash)) problems.push(`падение ${c.kind} ${c.variant} ${c.seed}: ${c.crash.split("\n")[0]}`);
const runs = results.filter((r) => r.kind === "run" && !r.crash);
const byVariant = Object.fromEntries(VARIANTS.map((v) => [v, runs.filter((r) => r.variant === v).map((r) => r.result).sort((a, b) => seeds.indexOf(a.seed) - seeds.indexOf(b.seed))]));

/** Сводка варианта по всем сидам. */
function totalsOf(rs) {
  const hours = sum(rs.map((r) => r.hours));
  const deaths = sum(rs.map((r) => r.deaths));
  const lat = sorted(rs.flatMap((r) => r.latencies));
  const fireRisk = rs.flatMap((r) => r.dangerFires);
  const lures = rs.flatMap((r) => r.host.lureFromBot);
  const gaps = rs.map((r) => r.minDangerGap).filter((g) => g != null);
  const exec = rs.reduce((acc, r) => add(acc, r.host.executed), {});
  const failed = rs.reduce((acc, r) => add(acc, r.host.failed), {});
  return {
    streams: rs.length,
    hours: round(hours, 2),
    scenes: sum(rs.map((r) => r.scenes)),
    deepScenes: sum(rs.map((r) => r.deepScenes)),
    deaths,
    deathsPerHour: round(deaths / hours),
    deathsBy: rs.reduce((acc, r) => add(acc, r.deathsBy), {}),
    deathsAfterDanger: sum(rs.map((r) => r.deathsAfterDanger)),
    menace: round(mean(rs.map((r) => r.menace)), 4),
    peakShare: round(mean(rs.map((r) => r.peakShare)), 4),
    risk: round(mean(rs.map((r) => r.risk)), 4),
    riskHighShare: round(mean(rs.map((r) => r.riskHighShare)), 4),
    damagePerMin: round(mean(rs.map((r) => r.damagePerMin)), 3),
    paid: sum(rs.map((r) => r.paid)),
    value: round(sum(rs.map((r) => r.value)), 2),
    lost: sum(rs.map((r) => (r.audit ? r.paid - r.audit.final - r.audit.inFlight : 0))),
    inFlight: sum(rs.map((r) => r.audit?.inFlight ?? 0)),
    queueLeft: sum(rs.map((r) => r.queueLeft)),
    poolsLeft: sum(rs.map((r) => r.poolsLeft)),
    byState: rs.reduce((acc, r) => add(acc, r.audit?.byState), {}),
    violations: sum(rs.map((r) => r.violations.length)),
    latency: lat.length ? { n: lat.length, p50: round(q(lat, 0.5), 1), p90: round(q(lat, 0.9), 1), p95: round(q(lat, 0.95), 1), max: round(lat[lat.length - 1], 1) } : null,
    fires: rs.reduce((acc, r) => add(acc, r.fires), {}),
    director: rs[0]?.director ? rs.reduce((acc, r) => add(acc, r.director), {}) : null,
    dangerFires: { n: fireRisk.length, riskMean: round(mean(fireRisk)), riskMax: fireRisk.length ? round(Math.max(...fireRisk)) : null },
    minDangerGap: gaps.length ? round(Math.min(...gaps), 2) : null,
    host: {
      executed: exec,
      failed,
      reasons: rs.reduce((acc, r) => add(acc, r.host.reasons), {}),
      errors: sum(rs.map((r) => r.host.errors)),
      nemesisSpawned: sum(rs.map((r) => r.host.nemesisSpawned)),
      nemesisInView: sum(rs.map((r) => r.host.nemesisInSight)),
      mutations: sum(rs.map((r) => r.host.mutations)),
      lures: lures.length,
      lureFromBot: lures.length ? { mean: round(mean(lures), 1), min: Math.min(...lures), max: Math.max(...lures) } : null,
      curses: rs.reduce((acc, r) => add(acc, r.host.curses), {}),
    },
    taunts: sum(rs.map((r) => r.taunts)),
    warden: rs.reduce((acc, r) => add(acc, r.warden), {}),
    policy: rs.reduce((acc, r) => add(acc, r.policy), {}),
  };
}

const totals = Object.fromEntries(VARIANTS.map((v) => [v, totalsOf(byVariant[v])]));

// ------------------------------------------------------------------ сравнения (экспозиция у вариантов одинаковая)

const dL = totals.limiter.deaths;
const vsNaive = { limiter: dL, naive: totals.naive.deaths, p: round(binomTail(dL, dL + totals.naive.deaths, true), 5) };
const vsRiskless = { limiter: dL, riskless: totals.riskless.deaths, p: round(binomTail(dL, dL + totals.riskless.deaths, true), 5) };
const dN = totals.none.deaths;
const ratio = dN > 0 && dL > 0 ? dL / dN : null;
const se = dN > 0 && dL > 0 ? Math.sqrt(1 / dL + 1 / dN) : null;
const vsNone = { limiter: dL, none: dN, rateRatio: round(ratio), ci95: ratio ? [round(ratio * Math.exp(-1.96 * se)), round(ratio * Math.exp(1.96 * se))] : null, pWorse: round(binomTail(dL, dL + dN, false), 5) };
const aL = totals.limiter.deathsAfterDanger;
const afterDanger = { limiter: aL, naive: totals.naive.deathsAfterDanger, riskless: totals.riskless.deathsAfterDanger, p: round(binomTail(aL, aL + totals.naive.deathsAfterDanger, true), 5) };
// угроза: знаковый тест по сидам (лимитер против стрима без хаоса)
const menacePairs = seeds.map((s) => [byVariant.limiter.find((r) => r.seed === s)?.menace, byVariant.none.find((r) => r.seed === s)?.menace]).filter(([a, b]) => a != null && b != null && a !== b);
const menaceWins = menacePairs.filter(([a, b]) => a > b).length;
const menaceSign = { seeds: menacePairs.length, higher: menaceWins, p: round(binomTail(menaceWins, menacePairs.length, false), 5), meanDiff: round(mean(menacePairs.map(([a, b]) => a - b)), 4) };
const comparisons = { vsNaive, vsRiskless, vsNone, afterDanger, menaceSign, attributionSec: ATTRIBUTION.afterSec };

// ------------------------------------------------------------------ пороги

for (const v of VARIANTS) {
  const t = totals[v];
  if (t.lost > THRESHOLDS.lost) problems.push(`${v}: потеряно донатов ${t.lost}`);
  if (t.inFlight > THRESHOLDS.inFlight) problems.push(`${v}: зависло донатов ${t.inFlight}`);
  if (t.queueLeft > 0 || t.poolsLeft > 0) problems.push(`${v}: к концу стрима очередь ${t.queueLeft}, копилок ${t.poolsLeft}`);
  if (t.host.errors > THRESHOLDS.hostErrors) problems.push(`${v}: ошибок хоста ${t.host.errors}`);
  if (t.host.nemesisInView > THRESHOLDS.nemesisInView) problems.push(`${v}: немезид в поле зрения ${t.host.nemesisInView}`);
  if (v !== "none" && t.latency && t.latency.max > THRESHOLDS.latencyMaxSec) problems.push(`${v}: задержка доната ${t.latency.max} с > ${THRESHOLDS.latencyMaxSec}`);
}
if (totals.limiter.violations > THRESHOLDS.violations) problems.push(`лимитер: нарушений правил ${totals.limiter.violations}`);
if (totals.limiter.minDangerGap != null && totals.limiter.minDangerGap < THRESHOLDS.minDangerGapSec - 1e-9) problems.push(`лимитер: пауза между опасными ${totals.limiter.minDangerGap} с < ${THRESHOLDS.minDangerGapSec}`);
if (!(vsNaive.p < THRESHOLDS.limiterVsNaiveP)) problems.push(`смертей с лимитером ${vsNaive.limiter} против ${vsNaive.naive} у наивного: p = ${vsNaive.p} ≥ ${THRESHOLDS.limiterVsNaiveP}`);
if (!(vsRiskless.p < THRESHOLDS.limiterVsRisklessP)) problems.push(`смертей с лимитером ${vsRiskless.limiter} против ${vsRiskless.riskless} без риска: p = ${vsRiskless.p} ≥ ${THRESHOLDS.limiterVsRisklessP}`);
if (!(afterDanger.p < THRESHOLDS.afterDangerVsNaiveP)) problems.push(`смертей после опасного с лимитером ${afterDanger.limiter} против ${afterDanger.naive} у наивного: p = ${afterDanger.p} ≥ ${THRESHOLDS.afterDangerVsNaiveP}`);
if (!(menaceSign.p < THRESHOLDS.menaceSignP)) problems.push(`угроза с лимитером выше, чем без хаоса, на ${menaceSign.higher} из ${menaceSign.seeds} сидов: p = ${menaceSign.p} ≥ ${THRESHOLDS.menaceSignP}`);

// воспроизводимость
const fullHash = sha(
  runs
    .sort((a, b) => (a.seed === b.seed ? VARIANTS.indexOf(a.variant) - VARIANTS.indexOf(b.variant) : seeds.indexOf(a.seed) - seeds.indexOf(b.seed)))
    .map((r) => r.digest)
    .join("\n"),
);
const repeats = results.filter((r) => r.kind === "repeat" && !r.crash);
const repeatMismatch = repeats.filter((r) => runs.find((x) => x.seed === r.seed && x.variant === r.variant)?.digest !== r.digest).map((r) => `${r.variant}:${r.seed}`);
if (repeats.length !== repeatSeeds.length) problems.push(`повторов ${repeats.length} из ${repeatSeeds.length}`);
if (repeatMismatch.length) problems.push(`повтор разошёлся: ${repeatMismatch.join(", ")}`);

// ------------------------------------------------------------------ время (один поток, без конкуренции)

let timing = null;
if (TIMING_SEEDS > 0) {
  const measure = seeds.slice(0, TIMING_SEEDS);
  const r = await new Promise((res, rej) => {
    const wk = new Worker(SELF, { workerData: { mode: "timing", jobs: { warm: `${PREFIX}warm`, measure }, minutes: MINUTES, drain: DRAIN } });
    wk.on("message", res);
    wk.on("error", rej);
  });
  const st = (xs) => {
    const s = sorted(xs);
    return { n: s.length, p50: round(q(s, 0.5), 4), p99: round(q(s, 0.99), 4), p999: round(q(s, 0.999), 4), max: round(s[s.length - 1], 3), over2ms: s.filter((x) => x > 2).length };
  };
  timing = { seeds: measure, variant: "limiter", tick: st(r.timing.tick), chaosUpdate: st(r.timing.chaos), gc: { pauses: r.timing.gc.length, totalMs: round(sum(r.timing.gc), 1), max: round(r.timing.gc.length ? Math.max(...r.timing.gc) : 0, 2) } };
  if (timing.chaosUpdate.p99 >= THRESHOLDS.chaosUpdateP99Ms) problems.push(`обновление режиссёра P99 ${timing.chaosUpdate.p99} мс ≥ ${THRESHOLDS.chaosUpdateP99Ms}`);
  if (timing.tick.p99 >= THRESHOLDS.tickP99Ms) problems.push(`тик песочницы P99 ${timing.tick.p99} мс ≥ ${THRESHOLDS.tickP99Ms}`);
}
const seconds = (performance.now() - t0) / 1000;

// ------------------------------------------------------------------ вывод

const perSeed = seeds.map((seed) => ({
  seed,
  ...Object.fromEntries(
    VARIANTS.map((v) => {
      const r = byVariant[v].find((x) => x.seed === seed);
      return [v, r ? { deaths: r.deaths, by: r.deathsBy, afterDanger: r.deathsAfterDanger, menace: r.menace, paid: r.paid, lures: r.host.lures, nemesis: r.host.nemesisSpawned, latencyMax: r.latencies.length ? Math.max(...r.latencies) : null } : null];
    }),
  ),
}));

console.log("\nвариант   смертей  на час  после опасного  причины                                    угроза  риск   урон/мин  задержка p50/p95/max      нарушений");
for (const v of VARIANTS) {
  const t = totals[v];
  const lat = t.latency ? `${t.latency.p50}/${t.latency.p95}/${t.latency.max} с` : "—";
  console.log(`${v.padEnd(9)} ${String(t.deaths).padStart(6)}  ${String(t.deathsPerHour).padStart(6)}  ${String(t.deathsAfterDanger).padStart(14)}  ${JSON.stringify(t.deathsBy).padEnd(42)} ${String(t.menace).padStart(6)}  ${String(t.risk).padStart(5)}  ${String(t.damagePerMin).padStart(8)}  ${lat.padEnd(24)}  ${t.violations}`);
}
for (const v of VARIANTS.filter((x) => x !== "none")) {
  const t = totals[v];
  console.log(`\n${v}: донатов ${t.paid} (${t.value} ₽), исход ${JSON.stringify(t.byState)}, потеряно ${t.lost}, зависло ${t.inFlight}; опасных срабатываний ${t.dangerFires.n} (риск в среднем ${t.dangerFires.riskMean}), мин. пауза ${t.minDangerGap} с`);
  console.log(`  исполнено: ${JSON.stringify(t.fires)}; режиссёр ${JSON.stringify(t.director)}`);
  console.log(`  отказы хоста: ${JSON.stringify(t.host.reasons)}; ошибок ${t.host.errors}`);
  console.log(`  немезид ${t.host.nemesisSpawned} (в поле зрения ${t.host.nemesisInView}), мутаций ${t.host.mutations}, приманок ${t.host.lures} ${JSON.stringify(t.host.lureFromBot)}, проклятий ${JSON.stringify(t.host.curses)}, насмешек ${t.taunts}`);
}
console.log(`\nСмерти: лимитер ${vsNaive.limiter} против наивного ${vsNaive.naive} — p = ${vsNaive.p}; против riskless ${vsRiskless.riskless} — p = ${vsRiskless.p}`);
console.log(`  без хаоса ${vsNone.none}: отношение частот ${vsNone.rateRatio} (95% ${JSON.stringify(vsNone.ci95)}), P(с лимитером не меньше случайно) = ${vsNone.pWorse}`);
console.log(`  в ${ATTRIBUTION.afterSec} с после опасного: лимитер ${afterDanger.limiter}, наивный ${afterDanger.naive} (p = ${afterDanger.p}), без риска ${afterDanger.riskless}`);
console.log(`Угроза: лимитер выше, чем без хаоса, на ${menaceSign.higher} из ${menaceSign.seeds} сидов (p = ${menaceSign.p}), в среднем +${menaceSign.meanDiff}`);
if (timing) {
  console.log(`\nВремя (один поток, после прогрева, лимитер, ${timing.seeds.length} стрима):`);
  console.log(`  тик песочницы:        p50 ${timing.tick.p50} p99 ${timing.tick.p99} p99.9 ${timing.tick.p999} max ${timing.tick.max} мс, > 2 мс: ${timing.tick.over2ms}/${timing.tick.n}`);
  console.log(`  режиссёр + хост (4 Гц): p50 ${timing.chaosUpdate.p50} p99 ${timing.chaosUpdate.p99} p99.9 ${timing.chaosUpdate.p999} max ${timing.chaosUpdate.max} мс, > 2 мс: ${timing.chaosUpdate.over2ms}/${timing.chaosUpdate.n}`);
  console.log(`  GC: пауз ${timing.gc.pauses}, всего ${timing.gc.totalMs} мс, max ${timing.gc.max} мс`);
}
console.log(`\nХеш итогов ${fullHash}; повтор ${repeats.length} стримов: ${repeatMismatch.length ? "РАСХОЖДЕНИЕ" : "совпал"}`);
const pass = problems.length === 0;
console.log(pass ? "PASS" : `FAIL: ${problems.join("; ")}`);
console.log(`${seconds.toFixed(1)} с (параллельно ${parallelSeconds.toFixed(1)} с, воркеров ${WORKERS})`);

mkdirSync(dirname(JSON_OUT), { recursive: true });
writeFileSync(
  JSON_OUT,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      pass,
      problems,
      thresholds: THRESHOLDS,
      seeds: { prefix: PREFIX, from: 0, to: SEEDS - 1, minutes: MINUTES, drainMinutes: DRAIN, variants: VARIANTS },
      cpu: cpus()[0]?.model ?? null,
      node: process.version,
      workers: WORKERS,
      seconds: round(seconds, 1),
      totals,
      comparisons,
      perSeed,
      timing,
      reproducibility: { hash: fullHash, repeated: repeats.length, mismatches: repeatMismatch },
    },
    null,
    2,
  ) + "\n",
);
console.log(`Отчёт: ${relative(ROOT, JSON_OUT)}`);
process.exit(pass ? 0 : 1);
