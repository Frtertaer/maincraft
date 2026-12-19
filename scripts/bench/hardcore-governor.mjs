#!/usr/bin/env node
/**
 * Бенчмарк HardcoreGovernor (M4.3): оффлайн-сценарии песочницы опасностей (modules/hardcore-governor/sim) на сидах
 * gov<k>, на которых правила не настраивались (настройка — только dev<k>). 8 семейств × N сидов (по умолчанию 25 —
 * 200 сценариев): лавовое поле, обрыв, копка вниз, ночная осада, берег лавы под стрелком, голод, туннель с
 * криперами, мост над пустотой.
 *
 * 1. Наивный бот и тот же бот под Governor напрямую (снимок песочницы → review → шаг): смерти и причины, дошёл ли до
 *    цели, тотемы, минимум здоровья, спасения и вето, урон по видам.
 * 2. Адаптер в контуре: те же сценарии через GovernorAdapter и HazardSimBot (мок Mineflayer поверх песочницы:
 *    блоки по stateId, сущности и метаданные, предметы 1.21.1, двоичные клавиши, взгляд с шагом 0.15°, equip,
 *    activateItem, dig, установка блоков).
 * 3. Абляции: Governor без группы правил на тех же сидах — какое правило от чего спасает.
 * 4. Время: отдельный проход в одном потоке без конкуренции за ядра после прогрева — review на каждом тике и весь тик
 *    адаптера (снимок, review, применение); паузы сборки мусора считаются отдельно.
 * 5. Воспроизводимость: хеш итогов прохода 1; часть сценариев повторяется в другом воркере в обратном порядке.
 *
 * Пороги (код выхода 1 при нарушении) заданы до прогона на gov<k>, по dev0…59 (наивный бот там погибал в 86%):
 *   - под Governor 0 смертей — и напрямую, и через адаптер; 0 ошибок адаптера;
 *   - сценарии смертельны: без Governor гибнет ≥ 75%;
 *   - review: P99 < 2 мс; весь тик адаптера: P99 < 2 мс (тёплый замер, один поток);
 *   - повтор даёт те же хеши.
 * Тотемы и «почти смерти» (минимум здоровья < 2) — не порог, а честная доля в отчёте.
 *
 *   node scripts/bench/hardcore-governor.mjs [--seeds 25] [--prefix gov] [--workers N] [--no-adapter]
 *       [--no-ablations] [--timing 3] [--json docs/bench/hardcore-governor.json]
 *
 * --timing K: K сидов на семейство в замере времени (0 — без замера).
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

/** Группы правил для абляций (имена правил HardcoreGovernor: OVERRIDES и MERGES). */
const ABLATIONS = Object.freeze([
  { group: "clutch", disabled: ["clutch"], what: "клатч водой" },
  { group: "escapeLava", disabled: ["escapeLava"], what: "выход из лавы" },
  { group: "creeper", disabled: ["creeper"], what: "крипер: бегство, блок, столб выше" },
  { group: "bunker+breakaway", disabled: ["shelter", "breakaway", "leaveShelter"], what: "бункер при осаде и отрыв" },
  { group: "fortify+retreat", disabled: ["fortify", "retreat"], what: "столб заранее и отступление" },
  { group: "cover", disabled: ["cover"], what: "укрытие от стрелков" },
  { group: "edge", disabled: ["leaveEdge", "airSteer", "holdFort"], what: "отход от края и управление в воздухе" },
  { group: "food", disabled: ["heal", "routineEat"], what: "лечение и еда" },
  { group: "totem", disabled: ["totem"], what: "тотем во вторую руку" },
]);
const THRESHOLDS = Object.freeze({ governedDeaths: 0, adapterDeaths: 0, adapterErrors: 0, naiveDeathRate: 0.75, reviewP99Ms: 2, tickP99Ms: 2 });
const NEAR_DEATH_HP = 2;

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const round = (v, d = 3) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const q = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null);
const add = (into, from) => {
  for (const [k, v] of Object.entries(from ?? {})) into[k] = (into[k] ?? 0) + v;
  return into;
};

/** Итог прогона без времени (для хеша воспроизводимости). */
const digest = (r) => JSON.stringify([r.family, r.seed, r.died, r.cause, r.done, r.ticks, r.hp, r.minHp, r.totems, r.gov?.rescues, r.gov?.vetoes]);

// ------------------------------------------------------------------ воркер

if (!isMainThread) {
  const { runScenario } = await import("../../modules/hardcore-governor/sim/run.js");
  const { runViaAdapter } = await import("../../modules/hardcore-governor/adapter/simbot.js");
  const { mode, jobs } = workerData;
  if (mode === "timing") {
    // один поток: прогрев (не в замере), затем замер; паузы GC — наблюдателем
    const gc = [];
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) gc.push(e.duration);
    });
    const { warm, measure } = jobs;
    for (const { family, seed } of warm) {
      runScenario(family, seed, { governed: true });
      await runViaAdapter(family, seed);
    }
    obs.observe({ entryTypes: ["gc"] });
    const review = [];
    const tick = [];
    const adapterReview = [];
    let threats = 0;
    let threatMax = 0;
    let ticks = 0;
    for (const { family, seed } of measure) {
      const r = runScenario(family, seed, { governed: true, keepTimes: true });
      for (const t of r.times) review.push(t);
      const a = await runViaAdapter(family, seed, {
        keepTimes: true,
        onTick: (bot) => {
          const n = Object.keys(bot.entities).length - 1;
          threats += n;
          ticks++;
          if (n > threatMax) threatMax = n;
        },
      });
      for (const t of a.times) adapterReview.push(t);
      for (const t of a.tickTimes) tick.push(t);
    }
    obs.disconnect();
    parentPort.postMessage({ timing: { review, tick, adapterReview, gc, threatsMean: ticks ? threats / ticks : 0, threatMax } });
    process.exit(0);
  }
  for (const job of jobs) {
    const { kind, family, seed } = job;
    let out;
    try {
      if (kind === "pair") {
        const n = runScenario(family, seed, { governed: false });
        const g = runScenario(family, seed, { governed: true });
        out = { kind, family, seed, naive: strip(n), governed: strip(g), digest: digest(g) };
      } else if (kind === "adapter") {
        const a = await runViaAdapter(family, seed);
        out = { kind, family, seed, adapter: { ...strip(a), errors: a.adapter.errors, lastError: a.adapter.lastError } };
      } else if (kind === "ablation") {
        const g = runScenario(family, seed, { governed: true, disabled: job.disabled });
        out = { kind, family, seed, group: job.group, result: strip(g) };
      } else if (kind === "repeat") {
        const g = runScenario(family, seed, { governed: true });
        out = { kind, family, seed, digest: digest(g) };
      }
    } catch (e) {
      out = { kind, family, seed, group: job.group, crash: String(e?.stack ?? e) };
    }
    parentPort.postMessage(out);
  }
  process.exit(0);
}

/** Поля прогона для отчёта (без следа и сырых замеров). */
function strip(r) {
  return { died: r.died, cause: r.cause, done: r.done, ticks: r.ticks, hp: r.hp, minHp: r.minHp, totems: r.totems, damage: r.damage, rescues: r.gov?.rescues ?? null, vetoes: r.gov?.vetoes ?? null };
}

// ------------------------------------------------------------------ главный поток

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);
const SEEDS = Number(opt("seeds", "25"));
const PREFIX = opt("prefix", "gov");
const WORKERS = Number(opt("workers", String(Math.max(1, Math.min(4, availableParallelism())))));
const TIMING_SEEDS = Number(opt("timing", "3"));
const WITH_ADAPTER = !flag("no-adapter");
const WITH_ABLATIONS = !flag("no-ablations");
const JSON_OUT = resolve(ROOT, opt("json", "docs/bench/hardcore-governor.json"));
if (PREFIX === "dev") console.warn("ВНИМАНИЕ: dev<k> — сиды настройки, итоговый замер на них нечестен");

const { FAMILY_NAMES } = await import("../../modules/hardcore-governor/sim/scenarios.js");
const { OVERRIDES, MERGES } = await import("../../modules/hardcore-governor/src/governor.js");
for (const a of ABLATIONS) for (const d of a.disabled) if (!OVERRIDES.includes(d) && !MERGES.includes(d)) throw new Error(`нет правила ${d}`);

const scen = [];
for (const family of FAMILY_NAMES) for (let k = 0; k < SEEDS; k++) scen.push({ family, seed: `${PREFIX}${k}` });

/** Задания по воркерам (по кругу); results — по одному сообщению на задание. */
async function pool(jobs, workers = WORKERS) {
  const results = [];
  await Promise.all(
    Array.from({ length: Math.min(workers, jobs.length) }, (_, w) => {
      const mine = jobs.filter((_, i) => i % workers === w);
      return new Promise((res, rej) => {
        const wk = new Worker(SELF, { workerData: { mode: "jobs", jobs: mine } });
        wk.on("message", (r) => results.push(r));
        wk.on("error", rej);
        wk.on("exit", res);
      });
    }),
  );
  return results;
}

const t0 = performance.now();
const jobs = scen.map((s) => ({ kind: "pair", ...s }));
if (WITH_ADAPTER) for (const s of scen) jobs.push({ kind: "adapter", ...s });
if (WITH_ABLATIONS) for (const a of ABLATIONS) for (const s of scen) jobs.push({ kind: "ablation", group: a.group, disabled: a.disabled, ...s });
// повтор части сценариев в обратном порядке другим воркером
const repeatSet = scen.filter((_, i) => i % SEEDS < Math.min(3, SEEDS)).reverse();
for (const s of repeatSet) jobs.push({ kind: "repeat", ...s });
console.log(`Сценариев ${scen.length} (${FAMILY_NAMES.length} семейств × ${SEEDS} сидов ${PREFIX}0…${PREFIX}${SEEDS - 1}), заданий ${jobs.length}, воркеров ${WORKERS}`);
const results = await pool(jobs);
const parallelSeconds = (performance.now() - t0) / 1000;

const problems = [];
const crashes = results.filter((r) => r.crash);
for (const c of crashes) problems.push(`падение ${c.kind} ${c.family} ${c.seed}${c.group ? ` (${c.group})` : ""}: ${c.crash.split("\n")[0]}`);
const key = (r) => `${r.family}:${r.seed}`;
const pairs = new Map(results.filter((r) => r.kind === "pair" && !r.crash).map((r) => [key(r), r]));
const adapters = new Map(results.filter((r) => r.kind === "adapter" && !r.crash).map((r) => [key(r), r.adapter]));

// 1–2. по семействам
function famStats(rs, pick) {
  const xs = rs.map(pick).filter(Boolean);
  const causes = {};
  for (const x of xs) if (x.died) causes[x.cause] = (causes[x.cause] ?? 0) + 1;
  const mins = sorted(xs.map((x) => x.minHp));
  const dmg = {};
  for (const x of xs) add(dmg, x.damage);
  for (const k of Object.keys(dmg)) dmg[k] = round(dmg[k] / Math.max(1, xs.length), 2);
  return {
    runs: xs.length,
    deaths: xs.filter((x) => x.died).length,
    causes,
    done: xs.filter((x) => x.done).length,
    totems: xs.reduce((s, x) => s + (x.totems ?? 0), 0),
    nearDeaths: xs.filter((x) => !x.died && x.minHp < NEAR_DEATH_HP).length,
    minHp: { min: mins[0] ?? null, p10: q(mins, 0.1), p50: q(mins, 0.5) },
    meanTicks: round(mean(xs.map((x) => x.ticks)), 1),
    meanDamage: dmg,
  };
}
const perFamily = FAMILY_NAMES.map((family) => {
  const rs = scen.filter((s) => s.family === family).map((s) => ({ pair: pairs.get(key(s)), adapter: adapters.get(key(s)) }));
  const rescues = {};
  const vetoes = {};
  for (const r of rs) {
    add(rescues, r.pair?.governed.rescues);
    add(vetoes, r.pair?.governed.vetoes);
  }
  const top = (o, n) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
  return {
    family,
    naive: famStats(rs, (r) => r.pair?.naive),
    governed: { ...famStats(rs, (r) => r.pair?.governed), topRescues: top(rescues, 6), topVetoes: top(vetoes, 6) },
    adapter: WITH_ADAPTER ? { ...famStats(rs, (r) => r.adapter), errors: rs.reduce((s, r) => s + (r.adapter?.errors ?? 0), 0) } : null,
  };
});
const total = (side) => {
  const xs = perFamily.map((f) => f[side]).filter(Boolean);
  const runs = xs.reduce((s, x) => s + x.runs, 0);
  const deaths = xs.reduce((s, x) => s + x.deaths, 0);
  const causes = {};
  for (const x of xs) add(causes, x.causes);
  return {
    runs,
    deaths,
    deathRate: runs ? round(deaths / runs, 4) : null,
    causes,
    done: xs.reduce((s, x) => s + x.done, 0),
    totems: xs.reduce((s, x) => s + x.totems, 0),
    nearDeaths: xs.reduce((s, x) => s + x.nearDeaths, 0),
    minHp: Math.min(...xs.map((x) => x.minHp.min ?? Infinity)),
    errors: side === "adapter" ? xs.reduce((s, x) => s + x.errors, 0) : undefined,
  };
};
const totals = { naive: total("naive"), governed: total("governed"), adapter: WITH_ADAPTER ? total("adapter") : null };
if (WITH_ADAPTER) {
  let same = 0;
  let both = 0;
  for (const s of scen) {
    const p = pairs.get(key(s));
    const a = adapters.get(key(s));
    if (!p || !a) continue;
    both++;
    same += +(p.governed.done === a.done);
  }
  totals.adapter.doneAgreesWithDirect = both ? round(same / both, 4) : null;
}
if (totals.governed.deaths > THRESHOLDS.governedDeaths) problems.push(`под Governor смертей ${totals.governed.deaths} из ${totals.governed.runs}`);
if (totals.naive.deathRate < THRESHOLDS.naiveDeathRate) problems.push(`без Governor гибнет ${(totals.naive.deathRate * 100).toFixed(1)}% < ${THRESHOLDS.naiveDeathRate * 100}%`);
if (WITH_ADAPTER) {
  if (totals.adapter.deaths > THRESHOLDS.adapterDeaths) problems.push(`через адаптер смертей ${totals.adapter.deaths}`);
  if (totals.adapter.errors > THRESHOLDS.adapterErrors) problems.push(`ошибок адаптера ${totals.adapter.errors}`);
}
const failures = [];
for (const s of scen) {
  const p = pairs.get(key(s));
  const a = adapters.get(key(s));
  if (p?.governed.died) failures.push({ path: "direct", ...s, cause: p.governed.cause, tick: p.governed.ticks, rescues: p.governed.rescues });
  if (a?.died || a?.errors) failures.push({ path: "adapter", ...s, cause: a.cause, tick: a.ticks, errors: a.errors, error: a.lastError?.split("\n")[0] ?? null });
}

// 3. абляции
const ablations = WITH_ABLATIONS
  ? ABLATIONS.map((a) => {
      const rs = results.filter((r) => r.kind === "ablation" && r.group === a.group && !r.crash);
      const byFamily = {};
      const causes = {};
      for (const r of rs) {
        if (!r.result.died) continue;
        byFamily[r.family] = (byFamily[r.family] ?? 0) + 1;
        causes[r.result.cause] = (causes[r.result.cause] ?? 0) + 1;
      }
      return { group: a.group, what: a.what, disabled: a.disabled, runs: rs.length, deaths: rs.filter((r) => r.result.died).length, done: rs.filter((r) => r.result.done).length, totems: rs.reduce((s, r) => s + (r.result.totems ?? 0), 0), byFamily, causes };
    })
  : null;

// 5. воспроизводимость
const fullHash = sha(
  scen
    .map((s) => pairs.get(key(s))?.digest ?? "")
    .join("\n"),
);
const repeats = results.filter((r) => r.kind === "repeat" && !r.crash);
const repeatMismatch = repeats.filter((r) => pairs.get(key(r))?.digest !== r.digest).map((r) => key(r));
if (repeatMismatch.length) problems.push(`повтор разошёлся: ${repeatMismatch.join(", ")}`);

// 4. время — отдельно, один поток
let timing = null;
if (TIMING_SEEDS > 0) {
  const fams = FAMILY_NAMES;
  const warm = fams.map((family) => ({ family, seed: "warm0" }));
  const measure = [];
  for (const family of fams) for (let k = 0; k < Math.min(TIMING_SEEDS, SEEDS); k++) measure.push({ family, seed: `${PREFIX}${k}` });
  const tt = performance.now();
  const raw = await new Promise((res, rej) => {
    const wk = new Worker(SELF, { workerData: { mode: "timing", jobs: { warm, measure } } });
    wk.on("message", (m) => res(m.timing));
    wk.on("error", rej);
  });
  const sum = (xs) => {
    const s = sorted(xs);
    return {
      ticks: s.length,
      mean: round(mean(s), 4),
      p50: round(q(s, 0.5), 4),
      p99: round(q(s, 0.99), 4),
      p999: round(q(s, 0.999), 4),
      max: round(s.at(-1), 3),
      over2ms: s.filter((x) => x > 2).length,
    };
  };
  const gc = sorted(raw.gc);
  timing = {
    scenarios: measure.length,
    warmup: warm.length,
    seconds: round((performance.now() - tt) / 1000, 1),
    review: sum(raw.review),
    adapterReview: sum(raw.adapterReview),
    adapterTick: sum(raw.tick),
    entities: { mean: round(raw.threatsMean, 2), max: raw.threatMax },
    gc: { pauses: gc.length, totalMs: round(gc.reduce((s, x) => s + x, 0), 1), p50: round(q(gc, 0.5), 3), max: round(gc.at(-1) ?? 0, 3) },
  };
  if (timing.review.p99 >= THRESHOLDS.reviewP99Ms) problems.push(`review P99 ${timing.review.p99} мс ≥ ${THRESHOLDS.reviewP99Ms}`);
  if (timing.adapterTick.p99 >= THRESHOLDS.tickP99Ms) problems.push(`тик адаптера P99 ${timing.adapterTick.p99} мс ≥ ${THRESHOLDS.tickP99Ms}`);
}
const seconds = (performance.now() - t0) / 1000;

// ------------------------------------------------------------------ вывод

const pct = (x) => `${(x * 100).toFixed(1)}%`;
console.log(`\nВсего: без Governor гибнет ${totals.naive.deaths}/${totals.naive.runs} (${pct(totals.naive.deathRate)}), под Governor ${totals.governed.deaths}/${totals.governed.runs}` + (WITH_ADAPTER ? `, через адаптер ${totals.adapter.deaths}/${totals.adapter.runs} (ошибок ${totals.adapter.errors})` : ""));
console.log(`  дошли до цели: наивный ${totals.naive.done}, Governor ${totals.governed.done}` + (WITH_ADAPTER ? `, адаптер ${totals.adapter.done} (исход как напрямую: ${pct(totals.adapter.doneAgreesWithDirect)})` : ""));
console.log(`  тотемов под Governor ${totals.governed.totems}, почти смертей (мин. здоровье < ${NEAR_DEATH_HP}) ${totals.governed.nearDeaths}, мин. здоровье ${totals.governed.minHp}`);
for (const f of perFamily) {
  const a = f.adapter ? ` | адаптер ${f.adapter.deaths} смертей, ${f.adapter.done} дошли, ошибок ${f.adapter.errors}` : "";
  console.log(`${f.family.padEnd(18)} наивный ${String(f.naive.deaths).padStart(2)}/${f.naive.runs} ${JSON.stringify(f.naive.causes)} | Governor ${f.governed.deaths} смертей, ${f.governed.done} дошли, тотемов ${f.governed.totems}, мин. ${f.governed.minHp.min}${a}`);
}
if (ablations) {
  console.log("\nАбляции (смертей под Governor без группы правил):");
  for (const a of ablations) console.log(`  без ${a.group.padEnd(17)} ${String(a.deaths).padStart(3)}/${a.runs}  ${JSON.stringify(a.byFamily)}`);
}
if (timing) {
  console.log(`\nВремя (один поток, после прогрева, ${timing.scenarios} сценариев):`);
  console.log(`  review:      p50 ${timing.review.p50} p99 ${timing.review.p99} p99.9 ${timing.review.p999} max ${timing.review.max} мс, > 2 мс: ${timing.review.over2ms}/${timing.review.ticks}`);
  console.log(`  тик адаптера: p50 ${timing.adapterTick.p50} p99 ${timing.adapterTick.p99} p99.9 ${timing.adapterTick.p999} max ${timing.adapterTick.max} мс, > 2 мс: ${timing.adapterTick.over2ms}/${timing.adapterTick.ticks}`);
  console.log(`  GC: пауз ${timing.gc.pauses}, всего ${timing.gc.totalMs} мс, max ${timing.gc.max} мс; сущностей в среднем ${timing.entities.mean}, max ${timing.entities.max}`);
}
for (const f of failures) console.log(`  ✗ ${f.path} ${f.family} ${f.seed}: ${f.cause ?? f.error} на тике ${f.tick}`);
console.log(`\nХеш итогов ${fullHash}; повтор ${repeats.length} сценариев: ${repeatMismatch.length ? "РАСХОЖДЕНИЕ" : "совпал"}`);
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
      seeds: { prefix: PREFIX, from: 0, to: SEEDS - 1, perFamily: SEEDS, scenarios: scen.length },
      families: FAMILY_NAMES,
      cpu: cpus()[0]?.model ?? null,
      node: process.version,
      workers: WORKERS,
      seconds: round(seconds, 1),
      totals,
      perFamily,
      ablations,
      timing,
      reproducibility: { hash: fullHash, repeated: repeats.length, mismatches: repeatMismatch },
      failures,
    },
    null,
    2,
  ) + "\n",
);
console.log(`Отчёт: ${relative(ROOT, JSON_OUT)}`);
process.exit(pass ? 0 : 1);
