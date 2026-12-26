#!/usr/bin/env node
/**
 * Адаптер в контуре: бой с Варденом через WardenAdapter и SimBot (мок Mineflayer поверх симулятора) на новых
 * сидах "val<k>". Проверяет весь путь живого бота без сервера: снимок мира через blockAt/stateId, наблюдение
 * из сущностей и метаданных, двоичные клавиши вместо точного ввода, взгляд с шагом 0.15°, предметы 1.21.1,
 * equip, установка и копание через API Mineflayer; Варден виден с задержкой (пинг) lag тиков.
 * Для сравнения тот же сид играется контроллером напрямую в симуляторе.
 *
 * Пороги (код выхода 1 при нарушении): побед ≥ 98% при каждой задержке, 0 ошибок адаптера.
 *
 *   node scripts/bench/warden-adapter.mjs [--engine js|wasm] [--n 500] [--prefix val] [--lags 0,2] [--weights PATH|none]
 *       [--workers N] [--json docs/bench/warden-adapter[-wasm].json]
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { availableParallelism, cpus } from "node:os";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "../..");

if (!isMainThread) {
  const { runAdapterEpisode } = await import("../../modules/warden-killer/adapter/simbot.js");
  const { runEpisode } = await import("../../modules/warden-killer/src/sim.js");
  const { engineOf } = await import("../../modules/warden-killer/src/engines.js");
  const { jobs, params, engine } = workerData;
  const { Controller } = engineOf(engine);
  for (const { seed, lag } of jobs) {
    let r;
    try {
      const a = await runAdapterEpisode({ seed, params, lag, adapter: { Controller } });
      const d = runEpisode({ seed, makeController: (first) => new Controller(first, params) });
      r = {
        seed,
        lag,
        tier: a.tier,
        outcome: a.outcome,
        killTick: a.killTick,
        damageTaken: a.damageTaken,
        arrowsShot: a.arrowsShot,
        plan: a.plan?.type ?? "none",
        errors: a.adapter.errors,
        lastError: a.adapter.lastError,
        calls: a.calls,
        direct: { outcome: d.outcome, killTick: d.killTick },
      };
    } catch (e) {
      r = { seed, lag, outcome: "crash", crash: String(e?.stack ?? e), errors: 1, calls: {}, direct: {} };
    }
    parentPort.postMessage(r);
  }
  process.exit(0);
}

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const N = Number(opt("n", "500"));
const PREFIX = opt("prefix", "val");
const LAGS = opt("lags", "0,2").split(",").map(Number);
const WORKERS = Number(opt("workers", String(Math.max(1, Math.min(4, availableParallelism())))));
const ENGINE = opt("engine", "js");
const JSON_OUT = resolve(ROOT, opt("json", `docs/bench/warden-adapter${ENGINE === "js" ? "" : `-${ENGINE}`}.json`));
const weightsArg = opt("weights", null);

const { loadWeights, DEFAULT_WEIGHTS_URL } = await import("../../modules/warden-killer/src/weights.js");
const { TPS } = await import("../../modules/warden-killer/src/mechanics.js");
let params = {};
let weightsFile = null;
if (weightsArg !== "none") {
  const w = loadWeights(weightsArg ? resolve(weightsArg) : DEFAULT_WEIGHTS_URL);
  if (w) {
    params = w.params;
    weightsFile = relative(ROOT, weightsArg ? resolve(weightsArg) : fileURLToPath(DEFAULT_WEIGHTS_URL));
  }
}
console.log(`Движок: ${ENGINE}. Параметры: ${weightsFile ?? "по умолчанию"}`);

const jobs = [];
for (const lag of LAGS) for (let k = 0; k < N; k++) jobs.push({ seed: `${PREFIX}${k}`, lag });
const t0 = performance.now();
const results = [];
await Promise.all(
  Array.from({ length: WORKERS }, (_, w) => {
    const mine = jobs.filter((_, i) => i % WORKERS === w);
    return new Promise((res, rej) => {
      const wk = new Worker(SELF, { workerData: { jobs: mine, params, engine: ENGINE } });
      wk.on("message", (r) => results.push(r));
      wk.on("error", rej);
      wk.on("exit", res);
    });
  }),
);
const seconds = (performance.now() - t0) / 1000;

const q = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
const mean = (xs) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null);
const problems = [];
const byLag = LAGS.map((lag) => {
  const rs = results.filter((r) => r.lag === lag).sort((a, b) => a.seed.localeCompare(b.seed, "en", { numeric: true }));
  const outcomes = {};
  for (const r of rs) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  const wins = rs.filter((r) => r.outcome === "win");
  const kills = wins.map((r) => r.killTick).sort((a, b) => a - b);
  const both = wins.filter((r) => r.direct.outcome === "win");
  const delta = both.map((r) => r.killTick - r.direct.killTick).sort((a, b) => a - b);
  const errors = rs.reduce((s, r) => s + (r.errors ?? 0), 0);
  const extraPlaces = rs.reduce((s, r) => s + (r.calls.extraPlaces ?? 0), 0);
  const winrate = rs.length ? wins.length / rs.length : 0;
  if (winrate < 0.98) problems.push(`задержка ${lag}: побед ${(winrate * 100).toFixed(2)}% < 98%`);
  if (errors > 0) problems.push(`задержка ${lag}: ошибок адаптера ${errors}`);
  return {
    lag,
    pingMs: (lag * 1000) / TPS,
    episodes: rs.length,
    outcomes,
    wins: wins.length,
    winrate: +winrate.toFixed(4),
    adapterErrors: errors,
    extraPlaces,
    killTicks: { p50: q(kills, 0.5), p90: q(kills, 0.9), max: kills.at(-1) ?? null },
    direct: { wins: rs.filter((r) => r.direct.outcome === "win").length, killP50: q(both.map((r) => r.direct.killTick).sort((a, b) => a - b), 0.5) },
    killDeltaVsDirect: { p10: q(delta, 0.1), p50: q(delta, 0.5), p90: q(delta, 0.9) },
    meanDamageTaken: mean(rs.map((r) => r.damageTaken ?? 0)),
    perEpisodeCalls: {
      activateItem: mean(rs.map((r) => r.calls.activate ?? 0)),
      placeBlock: mean(rs.map((r) => r.calls.place ?? 0)),
      dig: mean(rs.map((r) => r.calls.dig ?? 0)),
      stopDigging: mean(rs.map((r) => r.calls.stopDigging ?? 0)),
      equip: mean(rs.map((r) => r.calls.equip ?? 0)),
    },
    failures: rs
      .filter((r) => r.outcome !== "win" || r.errors)
      .map((r) => ({ seed: r.seed, tier: r.tier, outcome: r.outcome, plan: r.plan, direct: r.direct.outcome, error: r.crash ?? r.lastError ?? null })),
  };
});

for (const s of byLag) {
  console.log(`Задержка Вардена ${s.lag} тиков (пинг ${s.pingMs} мс): ${s.episodes} эпизодов`);
  console.log(`  исходы ${JSON.stringify(s.outcomes)}, побед ${(s.winrate * 100).toFixed(2)}%, ошибок адаптера ${s.adapterErrors}`);
  console.log(`  убийство p50 ${s.killTicks.p50} p90 ${s.killTicks.p90} тиков; напрямую p50 ${s.direct.killP50}; разница p10/p50/p90 ${s.killDeltaVsDirect.p10}/${s.killDeltaVsDirect.p50}/${s.killDeltaVsDirect.p90}`);
  console.log(`  вызовы за эпизод: ${JSON.stringify(s.perEpisodeCalls)}`);
  for (const f of s.failures) console.log(`  ✗ ${f.seed} ${f.tier} ${f.outcome} (план ${f.plan}, напрямую ${f.direct})${f.error ? `: ${f.error.split("\n")[0]}` : ""}`);
}
const pass = problems.length === 0;
console.log(pass ? "PASS" : `FAIL: ${problems.join("; ")}`);
console.log(`${seconds.toFixed(1)} с, воркеров ${WORKERS}`);

mkdirSync(dirname(JSON_OUT), { recursive: true });
writeFileSync(
  JSON_OUT,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      pass,
      problems,
      engine: ENGINE,
      seeds: { prefix: PREFIX, from: 0, to: N - 1 },
      weights: weightsFile,
      cpu: cpus()[0]?.model ?? null,
      workers: WORKERS,
      node: process.version,
      seconds: +seconds.toFixed(1),
      lags: byLag,
    },
    null,
    2,
  ) + "\n",
);
console.log(`Отчёт: ${relative(ROOT, JSON_OUT)}`);
process.exit(pass ? 0 : 1);
