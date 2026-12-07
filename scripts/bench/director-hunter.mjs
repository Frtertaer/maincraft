#!/usr/bin/env node
/**
 * Бенчмарк ИИ-Директора (M3.6): оффлайн-симулятор «Охотник против бота» (modules/ai-director/sim/hunter.js).
 *
 * 1. Адаптация. 8 стратегий бота × N сидов hunt<k> (по умолчанию 30) = 240 сценариев. Сценарий — серия из 10 сессий
 *    по 3 минуты одного «сервера»: матрица анти-сыра и память немезид переходят из сессии в сессию. На каждый сценарий
 *    две группы: обучение и контроль (та же серия, но матрица не учится и контрмеры берутся из априорного
 *    распределения). Метрики:
 *    - награда испытаний контрмер;
 *    - cheese-эффективность бота по сессиям: нанесённый урон / (1 + полученный);
 *    - парные знаковые тесты «обучение против контроля» на одних и тех же сидах;
 *    - таблица контрмер: успешность — по контрольной группе (несмещённая оценка), выбор — по обучаемой.
 * 2. Различие сидов. Тот же мир, тот же бот, другой сид личностей Системы A (pa:<сид> и pb:<сид>), одна сессия.
 *    - Мобы, совпавшие в двух прогонах (ключ личности и вид), сравниваются попарно: сдвиг черты → сдвиг доли действий
 *      (Спирмен по парам).
 *    - Абляция: без модуляции весов (все мобы нейтральны) замена сида личностей не меняет итог Системы B, хеши равны.
 *    - Связь «черта → действие» по всем мобам считается внутри вида, чтобы не смешивать виды.
 * 3. Тик Директора при 30 мобах. Бот бессмертен, сцена пополняется до 30 мобов вне бюджета. Это отдельный проход
 *    без конкуренции за ядра, по одному прогону за раз.
 *    - Холодный замер: каждый прогон в свежем воркере без прогрева (первые 3 минуты нового процесса).
 *    - Тёплый замер: те же прогоны в одном воркере после прогрева.
 *    - Сборка мусора не вызывается принудительно: после gc() первые выделения памяти дороже (на тик с 30 новыми мобами
 *      4–6 мс вместо 0.7), а живой сервер её перед сессией не вызывает. Паузы GC сопоставляются с медленными тиками.
 * 4. Воспроизводимость: хеш итогов прохода 1; часть сценариев повторяется в другом пуле и в обратном порядке.
 *
 * Пороги (код выхода 1 при нарушении) заданы по сидам разработки dev1…8 до прогона на hunt<k>:
 *   - награда испытаний в сессиях 2+ у обучения выше, чем у контроля: знаковый тест по стратегиям с приёмами, p < 0.001;
 *   - cheese-эффективность бота в сессиях 4+ у обучения ниже: знаковый тест, p < 0.01;
 *   - сид личностей: пары агрессия → атака+погоня, трусость → отступление, хитрость → фланг+засада — z ≥ 3
 *     в предсказанную сторону; абляция — хеши равны во всех парах; повтор прогона — тот же хеш;
 *   - тик Директора при 30 мобах: P99 < 2 мс, и холодный, и тёплый;
 *   - 0 падений; повтор сценариев даёт те же хеши.
 *
 *   node scripts/bench/director-hunter.mjs [--seeds 30] [--prefix hunt] [--sessions 10] [--workers N]
 *       [--timing 2] [--json docs/bench/director-hunter.json]
 *
 * --timing K: K сидов на стратегию в замере времени (0 — без замера).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { availableParallelism, cpus } from "node:os";
import { createHash } from "node:crypto";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { PerformanceObserver } from "node:perf_hooks";
import { STRATEGIES } from "../../modules/ai-director/sim/bot.js";
import { BRAIN_ACTIONS as ACTIONS } from "../../modules/ai-director/src/brain.js";
import { SESSION_TICKS } from "../../modules/ai-director/sim/hunter.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = fileURLToPath(import.meta.url);

/** Стратегии с приёмом («сыром»): на них проверяется адаптация. */
const CHEESE_STRATEGIES = STRATEGIES.filter((s) => s !== "fight");
/** Приём, который должна распознать каждая стратегия (mixed чередует несколько). */
const OWN_TACTIC = { pillar: "pillar", moat_water: "moat_water", moat_lava: "moat_lava", doorway: "doorway", kite: "kite", shield: "shield" };
/** Пары «черта → действия» по формулам modulate.js Системы A; primary — проверяются порогом. */
const TRAIT_LINKS = [
  { trait: "aggression", actions: ["attack", "chase"], sign: 1, primary: true },
  { trait: "cowardice", actions: ["retreat"], sign: 1, primary: true },
  { trait: "cunning", actions: ["flank", "ambush"], sign: 1, primary: true },
  { trait: "teamwork", actions: ["call"], sign: 1, primary: false },
  { trait: "curiosity", actions: ["investigate"], sign: 1, primary: false },
  { trait: "sadism", actions: ["harass"], sign: 1, primary: false },
];
const THRESHOLDS = Object.freeze({ rewardP: 0.001, lateEffP: 0.01, traitZ: 3, tickP99Ms: 2, minMeanAlive: 29 });
const SLOW_MS = 2;
const STRESS_MOBS = 30;
const MIN_DECISIONS = 20; // моб входит в анализ личностей, если принял не меньше решений
const BIG_GAP = 0.25; // «заметная» разница черты в паре
const EARLY = 2; // сессии 1–2 — «рано», последние 3 — «поздно»
const LATE = 3;

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const round = (v, d = 3) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const sum = (xs) => xs.reduce((s, x) => s + x, 0);

// ------------------------------------------------------------------ воркер

async function workerMain() {
  const { runScenario, runSession } = await import("../../modules/ai-director/sim/hunter.js");
  /** Итог сессии без состояния Системы A и без замеров: то, что решает Система B. */
  const systemB = ({ personas, mobLog, tickMs, tickAt, engineMs, ...rest }) => rest;
  const jobs = {
    scenario({ strategy, seed, learn, sessions }) {
      const s = runScenario({ strategy, seed, learn, sessions });
      return {
        strategy,
        seed,
        learn,
        hash: sha(JSON.stringify(s)),
        sessions: s.sessions.map((x) => ({
          eff: x.efficiency,
          dealt: x.dealt,
          taken: x.taken,
          died: x.died,
          kills: x.kills,
          spawned: x.mobs.spawned,
          trials: x.director.trials.map((t) => [t.tactic, t.counter, t.reward, t.outcome, t.damage]),
          cheese: x.director.cheese,
          promotions: x.director.promotions,
          nemesisReturned: x.director.nemesisReturned,
        })),
        matrix: learn ? s.matrix.cells : null,
      };
    },
    swap({ strategy, seed }) {
      const run = (personaSeed, modulate, logMobs = false) => runSession({ strategy, seed, personaSeed, modulate, logMobs });
      const a = run(`pa:${seed}`, true, true);
      const a2 = run(`pa:${seed}`, true);
      const b = run(`pb:${seed}`, true, true);
      const na = run(`pa:${seed}`, false);
      const nb = run(`pb:${seed}`, false);
      const h = (r) => sha(JSON.stringify(systemB(r)));
      const slim = (r) => r.mobLog.filter((m) => m.traits).map((m) => [m.personaKey, m.kind, m.counts, m.traits]);
      return { strategy, seed, ha: h(a), ha2: h(a2), hb: h(b), hna: h(na), hnb: h(nb), a: slim(a), b: slim(b) };
    },
    async timing({ runs, warmup, repeat = 0 }) {
      if (warmup) for (const strategy of STRATEGIES) runSession({ strategy, seed: "warm", stressMobs: STRESS_MOBS, ticks: 600 });
      const out = [];
      // repeat: первые прогоны ещё раз — прогоны детерминированы, совпадение медленных тиков значило бы тяжёлую работу
      for (const { strategy, seed } of [...runs, ...runs.slice(0, repeat)]) {
        const gcs = [];
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) gcs.push([e.startTime, e.duration]);
        });
        obs.observe({ entryTypes: ["gc"] });
        const r = runSession({ strategy, seed, timing: true, stressMobs: STRESS_MOBS });
        await new Promise((res) => setTimeout(res, 50)); // записи GC приходят асинхронно
        obs.disconnect();
        const slow = [];
        for (let i = 0; i < r.tickMs.length; i++) {
          const ms = r.tickMs[i];
          if (ms <= SLOW_MS) continue;
          const a = r.tickAt[i];
          slow.push({ strategy, seed, tick: i + 1, ms: round(ms, 3), gc: gcs.some(([s, d]) => s < a + ms && s + d > a) });
        }
        out.push({ strategy, seed, tickMs: r.tickMs, slow, gcCount: gcs.length, gcMs: sum(gcs.map((g) => g[1])), engineMs: r.engineMs, meanAlive: r.mobs.meanAlive, maxAlive: r.mobs.maxAlive });
      }
      return out;
    },
  };
  parentPort.on("message", async (job) => {
    let r;
    try {
      r = await jobs[job.type](job);
    } catch (e) {
      r = { crash: String(e?.stack ?? e) };
    }
    parentPort.postMessage({ id: job.id, r });
  });
}

// ------------------------------------------------------------------ пул

/** Пул воркеров (этот же файл): результаты в порядке заданий; fresh — новый воркер на каждое задание. */
class Pool {
  constructor({ size, fresh = false }) {
    this.fresh = fresh;
    this.idle = [];
    this.queue = [];
    this.pending = new Map();
    this.workers = new Set();
    this.nextId = 0;
    this.closed = false;
    this.done = 0;
    for (let i = 0; i < Math.max(1, size); i++) this.idle.push(this.spawn());
  }

  spawn() {
    const w = new Worker(SELF);
    w.jobId = -1;
    w.on("message", ({ id, r }) => this.finish(w, id, r));
    w.on("error", (e) => {
      this.workers.delete(w);
      const id = w.jobId;
      if (this.pending.has(id)) this.finish(null, id, { crash: `worker: ${String(e?.stack ?? e)}` });
      if (!this.closed) {
        this.idle.push(this.spawn());
        this.pump();
      }
    });
    this.workers.add(w);
    return w;
  }

  run(jobs, onProgress = null) {
    this.onProgress = onProgress;
    this.done = 0;
    this.total = jobs.length;
    return Promise.all(jobs.map((job) => new Promise((res) => {
      this.queue.push({ job, res });
      this.pump();
    })));
  }

  pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop();
      const t = this.queue.shift();
      const id = this.nextId++;
      this.pending.set(id, t);
      w.jobId = id;
      w.postMessage({ ...t.job, id });
    }
  }

  finish(w, id, r) {
    const t = this.pending.get(id);
    if (!t) return;
    this.pending.delete(id);
    if (w) {
      w.jobId = -1;
      if (this.fresh) {
        this.workers.delete(w);
        w.removeAllListeners("message");
        w.removeAllListeners("error");
        w.terminate();
        if (!this.closed) this.idle.push(this.spawn());
      } else this.idle.push(w);
    }
    this.done++;
    if (this.onProgress) this.onProgress(this.done, this.total);
    t.res(r);
    this.pump();
  }

  close() {
    this.closed = true;
    return Promise.all([...this.workers].map((w) => w.terminate()));
  }
}

// ------------------------------------------------------------------ статистика

/** Дополнительная функция ошибок, относительная погрешность < 1.2e-7 (Numerical Recipes, erfcc). */
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Двусторонний p нормального распределения. */
const normalP = (z) => erfc(Math.abs(z) / Math.SQRT2);

/** Точный двусторонний знаковый тест: w «за», l «против» (ничьи отброшены). */
export function signTest(w, l) {
  const n = w + l;
  if (!n) return 1;
  const k = Math.min(w, l);
  const terms = [];
  let logC = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    terms.push(logC - n * Math.LN2);
  }
  const m = Math.max(...terms);
  return Math.min(1, 2 * Math.exp(m) * sum(terms.map((t) => Math.exp(t - m))));
}

function ranks(a) {
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const r = new Array(a.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}

function pearson(x, y) {
  const n = x.length;
  const mx = sum(x) / n;
  const my = sum(y) / n;
  let sxy = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sx += (x[i] - mx) ** 2;
    sy += (y[i] - my) ** 2;
  }
  return sx > 0 && sy > 0 ? sxy / Math.sqrt(sx * sy) : 0;
}

const spearman = (x, y) => pearson(ranks(x), ranks(y));
/** z Фишера для коэффициента корреляции по n наблюдениям. */
const fisherZ = (rho, n) => Math.atanh(Math.max(-0.999999, Math.min(0.999999, rho))) * Math.sqrt(Math.max(0, n - 3));

function quantiles(sorted) {
  const q = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
  return { p50: q(0.5), p99: q(0.99), p999: q(0.999), max: sorted.length ? sorted[sorted.length - 1] : null };
}

// ------------------------------------------------------------------ анализ: адаптация

const share = (counts, actions) => {
  const n = sum(counts);
  return n ? sum(actions.map((a) => counts[ACTIONS.indexOf(a)])) / n : 0;
};

/** Сводка группы (обучение или контроль) по сессиям. */
function armSummary(rs, S) {
  const at = (f) => Array.from({ length: S }, (_, i) => round(mean(rs.map((r) => f(r.sessions[i]))), 3));
  const rewards = Array.from({ length: S }, (_, i) => rs.flatMap((r) => r.sessions[i].trials.map((t) => t[2])));
  const outcomes = {};
  for (const r of rs) for (const s of r.sessions) for (const t of s.trials) outcomes[t[3]] = (outcomes[t[3]] ?? 0) + 1;
  return {
    eff: at((s) => s.eff),
    dealt: at((s) => s.dealt),
    taken: at((s) => s.taken),
    kills: at((s) => s.kills),
    trials: at((s) => s.trials.length),
    reward: rewards.map((xs) => round(mean(xs), 3)),
    trialsTotal: sum(rewards.map((xs) => xs.length)),
    outcomes,
    botDeaths: sum(rs.map((r) => r.sessions.filter((s) => s.died).length)),
    promotions: sum(rs.map((r) => sum(r.sessions.map((s) => s.promotions)))),
    nemesisReturned: sum(rs.map((r) => sum(r.sessions.map((s) => s.nemesisReturned)))),
  };
}

/** Парные тесты одной группы пар сценариев (тот же сид: обучение против контроля). */
function pairedTests(pairs, S) {
  const rew = (r) => r.sessions.slice(1).flatMap((s) => s.trials.map((t) => t[2]));
  const late = (r) => mean(r.sessions.slice(3).map((s) => s.eff));
  let rw = 0;
  let rl = 0;
  let rt = 0;
  const rd = [];
  let ew = 0;
  let el = 0;
  let et = 0;
  const er = [];
  let identical = 0;
  for (const { L, C } of pairs) {
    // хеш включает флаг группы, поэтому одинаковость — по итогам сессий (без приёмов группы обязаны совпасть)
    if (JSON.stringify(L.sessions) === JSON.stringify(C.sessions)) identical++;
    const a = rew(L);
    const b = rew(C);
    if (a.length && b.length) {
      const d = mean(a) - mean(b);
      rd.push(d);
      if (d > 0) rw++;
      else if (d < 0) rl++;
      else rt++;
    }
    if (S >= 4) {
      const x = late(L);
      const y = late(C);
      if (x < y) ew++;
      else if (x > y) el++;
      else et++;
      if (y > 0) er.push(x / y);
    }
  }
  const effRatio = Array.from({ length: S }, (_, i) => {
    const l = mean(pairs.map((p) => p.L.sessions[i].eff));
    const c = mean(pairs.map((p) => p.C.sessions[i].eff));
    return c ? round(l / c, 3) : null;
  });
  return {
    pairs: pairs.length,
    identical,
    reward: { learnBetter: rw, controlBetter: rl, ties: rt, p: signTest(rw, rl), meanDiff: round(mean(rd), 3) },
    lateEff: { sessions: `4–${S}`, learnLower: ew, controlLower: el, ties: et, p: signTest(ew, el), medianRatio: round(er.sort((a, b) => a - b)[er.length >> 1] ?? null, 3) },
    effRatio,
  };
}

function adaptation(results, S) {
  const pairs = new Map();
  for (const r of results) {
    if (r.crash) continue;
    const k = `${r.strategy}|${r.seed}`;
    if (!pairs.has(k)) pairs.set(k, {});
    pairs.get(k)[r.learn ? "L" : "C"] = r;
  }
  const all = [...pairs.values()].filter((p) => p.L && p.C);
  const byStrategy = {};
  for (const st of STRATEGIES) {
    const ps = all.filter((p) => p.L.strategy === st);
    if (!ps.length) continue;
    const det = {};
    for (const p of ps) for (const r of [p.L, p.C]) for (const s of r.sessions) for (const [t, n] of Object.entries(s.cheese)) det[t] = (det[t] ?? 0) + n;
    const own = OWN_TACTIC[st];
    const sessionsTotal = ps.length * 2 * S;
    const ownDetected = own ? sum(ps.map((p) => [p.L, p.C].map((r) => r.sessions.filter((s) => (s.cheese[own] ?? 0) > 0).length).reduce((a, b) => a + b, 0))) : null;
    byStrategy[st] = {
      learn: armSummary(ps.map((p) => p.L), S),
      control: armSummary(ps.map((p) => p.C), S),
      ...pairedTests(ps, S),
      // время с активным приёмом, с (детектор раз в 10 тиков = 0.5 с), обе группы вместе
      detectedSec: Object.fromEntries(Object.entries(det).sort((a, b) => b[1] - a[1]).map(([t, n]) => [t, n / 2])),
      ownTacticDetectedSessions: own ? `${ownDetected}/${sessionsTotal}` : null,
    };
  }
  const cheesePairs = all.filter((p) => CHEESE_STRATEGIES.includes(p.L.strategy));
  return {
    pooled: {
      strategies: CHEESE_STRATEGIES,
      learn: armSummary(cheesePairs.map((p) => p.L), S),
      control: armSummary(cheesePairs.map((p) => p.C), S),
      ...pairedTests(cheesePairs, S),
    },
    byStrategy,
  };
}

/** Таблица контрмер: успешность по контролю (выбор там не зависит от наград), доли выбора у обучения рано и поздно. */
function counterTable(results, S) {
  const cell = (o, tactic, counter) => ((o[tactic] ??= {})[counter] ??= { n: 0, rewardSum: 0, success: 0 });
  const control = {};
  const choice = { learn: {}, control: {} };
  for (const r of results) {
    if (r.crash) continue;
    r.sessions.forEach((s, i) => {
      const block = i < EARLY ? "early" : i >= S - LATE ? "late" : null;
      for (const [tactic, counter, reward] of s.trials) {
        if (!r.learn) {
          const c = cell(control, tactic, counter);
          c.n++;
          c.rewardSum += reward;
          if (reward >= 0.5) c.success++;
        }
        if (block) {
          const o = ((choice[r.learn ? "learn" : "control"][tactic] ??= { early: {}, late: {} })[block]);
          o[counter] = (o[counter] ?? 0) + 1;
        }
      }
    });
  }
  const out = {};
  for (const tactic of Object.keys(control).sort()) {
    const rows = Object.entries(control[tactic])
      .map(([counter, c]) => ({ counter, trials: c.n, meanReward: round(c.rewardSum / c.n, 3), success: round(c.success / c.n, 3) }))
      .sort((a, b) => b.meanReward - a.meanReward);
    const top = rows.filter((r) => r.trials >= 10).slice(0, 3).map((r) => r.counter);
    const shareTop = (o) => {
      const n = sum(Object.values(o ?? {}));
      return n && top.length ? round(sum(top.map((c) => o[c] ?? 0)) / n, 3) : null;
    };
    out[tactic] = {
      byControl: rows,
      top3: top,
      top3Share: {
        learnEarly: shareTop(choice.learn[tactic]?.early),
        learnLate: shareTop(choice.learn[tactic]?.late),
        controlEarly: shareTop(choice.control[tactic]?.early),
        controlLate: shareTop(choice.control[tactic]?.late),
      },
    };
  }
  return out;
}

/**
 * Итоговые матрицы обучаемой группы: средние апостериорные по сценариям, где приём испытывался (в остальных строка
 * приёма осталась априорной Beta(1, 1) и только размывала бы среднее к 0.5).
 */
function matrixSummary(results) {
  const acc = {};
  for (const r of results) {
    if (r.crash || !r.matrix) continue;
    for (const [tactic, row] of Object.entries(r.matrix)) {
      if (!sum(Object.values(row).map((c) => c[2]))) continue;
      const t = (acc[tactic] ??= { scenarios: 0, cells: {} });
      t.scenarios++;
      for (const [counter, [a, b, k]] of Object.entries(row)) {
        const c = (t.cells[counter] ??= { mean: 0, trials: 0 });
        c.mean += a / (a + b);
        c.trials += k;
      }
    }
  }
  const out = {};
  for (const [tactic, t] of Object.entries(acc).sort()) {
    out[tactic] = {
      scenarios: t.scenarios,
      counters: Object.entries(t.cells)
        .map(([counter, c]) => ({ counter, posteriorMean: round(c.mean / t.scenarios, 3), trials: c.trials }))
        .sort((a, b) => b.posteriorMean - a.posteriorMean),
    };
  }
  return out;
}

// ------------------------------------------------------------------ анализ: различие сидов

function seedDifference(swaps) {
  const ok = swaps.filter((s) => !s.crash);
  const pairs = [];
  const mobs = [];
  let mobsTotal = 0;
  for (const s of ok) {
    const B = new Map(s.b.map((m) => [`${m[0]}|${m[1]}`, m]));
    mobsTotal += s.a.length + s.b.length;
    for (const m of [...s.a, ...s.b]) if (sum(m[2]) >= MIN_DECISIONS) mobs.push(m);
    for (const a of s.a) {
      const b = B.get(`${a[0]}|${a[1]}`);
      if (b && sum(a[2]) >= MIN_DECISIONS && sum(b[2]) >= MIN_DECISIONS) pairs.push([a, b]);
    }
  }
  const links = TRAIT_LINKS.map(({ trait, actions, sign, primary }) => {
    const dx = pairs.map(([a, b]) => a[3][trait] - b[3][trait]);
    const dy = pairs.map(([a, b]) => share(a[2], actions) - share(b[2], actions));
    const rho = spearman(dx, dy);
    const z = sign * fisherZ(rho, pairs.length);
    let agree = 0;
    let disagree = 0;
    dx.forEach((x, i) => {
      if (Math.abs(x) < BIG_GAP || dy[i] === 0) return;
      if (Math.sign(x) * sign === Math.sign(dy[i])) agree++;
      else disagree++;
    });
    // по всем мобам внутри вида (Фишер, веса n − 3)
    const byKind = new Map();
    for (const m of mobs) {
      if (!byKind.has(m[1])) byKind.set(m[1], []);
      byKind.get(m[1]).push(m);
    }
    let num = 0;
    let den = 0;
    for (const ms of byKind.values()) {
      if (ms.length < 30) continue;
      const r = spearman(ms.map((m) => m[3][trait]), ms.map((m) => share(m[2], actions)));
      num += (ms.length - 3) * Math.atanh(Math.max(-0.999999, Math.min(0.999999, r)));
      den += ms.length - 3;
    }
    const wz = den ? (sign * num) / Math.sqrt(den) : 0;
    return {
      trait,
      actions: actions.join("+"),
      expected: sign > 0 ? "+" : "−",
      primary,
      matched: { pairs: pairs.length, rho: round(rho, 3), z: round(z, 2), p: normalP(z), bigGap: { agree, disagree, p: signTest(agree, disagree) } },
      withinKind: { mobs: mobs.length, rho: den ? round(Math.tanh(num / den), 3) : null, z: round(wz, 2), p: normalP(wz) },
    };
  });
  const traits = ["aggression", "cunning", "cowardice", "vengefulness", "curiosity", "thrill", "sadism", "teamwork"];
  const meanAbsDelta = Object.fromEntries(traits.map((t) => [t, round(mean(pairs.map(([a, b]) => Math.abs(a[3][t] - b[3][t]))), 3)]));
  return {
    runs: ok.length,
    crashes: swaps.length - ok.length,
    ablation: {
      note: "модуляция выключена: сиды pa и pb дают одинаковый итог Системы B",
      identical: ok.filter((s) => s.hna === s.hnb).length,
      of: ok.length,
    },
    modulatedDiffer: ok.filter((s) => s.ha !== s.hb).length,
    deterministic: ok.filter((s) => s.ha === s.ha2).length,
    mobsPerRun: round(mobsTotal / Math.max(1, 2 * ok.length), 1),
    matchedPairs: pairs.length,
    meanAbsTraitDelta: meanAbsDelta,
    links,
  };
}

// ------------------------------------------------------------------ анализ: время тика

function timingStats(runs) {
  const total = sum(runs.map((r) => r.tickMs.length));
  const all = new Float64Array(total);
  const kinds = { macro: [], detect: [], other: [] };
  let o = 0;
  for (const r of runs) {
    r.tickMs.forEach((ms, i) => {
      all[o++] = ms;
      const t = i + 1;
      (t % 20 === 0 ? kinds.macro : t % 10 === 0 ? kinds.detect : kinds.other).push(ms);
    });
  }
  all.sort();
  const q = quantiles(all);
  const slow = runs.flatMap((r) => r.slow);
  const engine = Float64Array.from(runs.flatMap((r) => r.engineMs)).sort();
  const eq = quantiles(engine);
  const r4 = (v) => round(v, 4);
  return {
    runs: runs.length,
    ticks: total,
    mobs: { minMeanAlive: Math.min(...runs.map((r) => r.meanAlive)), maxAlive: Math.max(...runs.map((r) => r.maxAlive)) },
    msPerTick: { p50: r4(q.p50), p99: r4(q.p99), p999: r4(q.p999), max: r4(q.max), mean: r4(sum(all) / Math.max(1, total)) },
    over2ms: {
      count: slow.length,
      share: round(slow.length / Math.max(1, total), 6),
      withGc: slow.filter((s) => s.gc).length,
      inFirst10Ticks: slow.filter((s) => s.tick <= 10).length,
      worst: slow.sort((a, b) => b.ms - a.ms).slice(0, 10),
    },
    byTickKind: Object.fromEntries(
      Object.entries(kinds).map(([k, v]) => {
        const a = Float64Array.from(v).sort();
        const kq = quantiles(a);
        return [k, { ticks: a.length, p50: r4(kq.p50), p99: r4(kq.p99), max: r4(kq.max) }];
      }),
    ),
    perRunP99: runs.map((r) => {
      const a = Float64Array.from(r.tickMs).sort();
      return { strategy: r.strategy, seed: r.seed, p99: r4(quantiles(a).p99), gcCount: r.gcCount, gcMs: round(r.gcMs, 2) };
    }),
    systemAUpdateMs: { note: "обновление Системы A раз в 5 тиков, вне тика Директора", n: engine.length, p50: r4(eq.p50), p99: r4(eq.p99), max: r4(eq.max) },
  };
}

// ------------------------------------------------------------------ main

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : def;
  };
  const nTiming = Number(opt("timing", "2"));
  const N = Number(opt("seeds", "30"));
  const prefix = opt("prefix", "hunt");
  const S = Number(opt("sessions", "10"));
  const workers = Number(opt("workers", String(availableParallelism())));
  const jsonOut = resolve(ROOT, opt("json", "docs/bench/director-hunter.json"));
  const seeds = Array.from({ length: N }, (_, k) => `${prefix}${k}`);
  const progress = (label) => {
    let last = -1;
    return (done, total) => {
      const p = Math.floor((10 * done) / total);
      if (p !== last) {
        last = p;
        process.stdout.write(`  ${label}: ${done}/${total}\n`);
      }
    };
  };

  // 1. адаптация
  const t0 = performance.now();
  const jobs = [];
  for (const strategy of STRATEGIES) for (const seed of seeds) for (const learn of [true, false]) jobs.push({ type: "scenario", strategy, seed, learn, sessions: S });
  console.log(`Сценариев ${STRATEGIES.length * N} (${STRATEGIES.length} стратегий × ${N} сидов ${prefix}0…${prefix}${N - 1}), ${S} сессий, 2 группы, ${workers} воркеров`);
  let pool = new Pool({ size: workers });
  const results = await pool.run(jobs, progress("сценарии"));
  const mainSec = (performance.now() - t0) / 1000;

  // 2. различие сидов
  const t1 = performance.now();
  const swaps = await pool.run(STRATEGIES.flatMap((strategy) => seeds.map((seed) => ({ type: "swap", strategy, seed }))), progress("сиды личностей"));
  const swapSec = (performance.now() - t1) / 1000;
  await pool.close();

  // 4. воспроизводимость: другой пул, обратный порядок
  const t2 = performance.now();
  const reproJobs = STRATEGIES.flatMap((strategy) => [true, false].map((learn) => ({ type: "scenario", strategy, seed: seeds[0], learn, sessions: S }))).reverse();
  pool = new Pool({ size: Math.min(2, workers) });
  const repro = await pool.run(reproJobs);
  await pool.close();
  const reproSec = (performance.now() - t2) / 1000;
  const mainHash = new Map(results.filter((r) => !r.crash).map((r) => [`${r.strategy}|${r.seed}|${r.learn}`, r.hash]));
  const reproEqual = repro.filter((r) => !r.crash && mainHash.get(`${r.strategy}|${r.seed}|${r.learn}`) === r.hash).length;

  // 3. время тика: по одному прогону за раз
  let timing = null;
  if (nTiming > 0) {
    const t3 = performance.now();
    const runs = STRATEGIES.flatMap((strategy) => seeds.slice(0, nTiming).map((seed) => ({ strategy, seed })));
    pool = new Pool({ size: 1, fresh: true });
    const cold = (await pool.run(runs.map((r) => ({ type: "timing", runs: [r], warmup: false })))).flatMap((x) => (x.crash ? [] : x));
    await pool.close();
    pool = new Pool({ size: 1 });
    const REPEAT = Math.min(4, runs.length);
    const [warmOut] = await pool.run([{ type: "timing", runs, warmup: true, repeat: REPEAT }]);
    await pool.close();
    const warmAll = warmOut.crash ? [] : warmOut;
    const warm = warmAll.slice(0, runs.length);
    const again = warmAll.slice(runs.length);
    const slowSet = (r) => new Set(r.slow.map((x) => x.tick));
    const repeatCheck = again.map((r, i) => {
      const a = slowSet(warm[i]);
      const b = slowSet(r);
      return { strategy: r.strategy, seed: r.seed, slowFirst: a.size, slowSecond: b.size, common: [...a].filter((t) => b.has(t)).length };
    });
    timing = {
      stressMobs: STRESS_MOBS,
      seconds: round((performance.now() - t3) / 1000, 1),
      cold: { note: "каждый прогон — в свежем воркере без прогрева", ...timingStats(cold) },
      warm: { note: "те же прогоны в одном воркере после прогрева (по 600 тиков на стратегию)", ...timingStats(warm) },
      repeat: { note: "тёплые прогоны повторены: номера тиков > 2 мс в двух одинаковых прогонах", runs: repeatCheck },
      crashes: runs.length - cold.length + (warmOut.crash ? 1 : 0),
    };
  }

  // анализ
  const crashes = [...results, ...swaps, ...repro].filter((r) => r.crash);
  const adapt = adaptation(results, S);
  const counters = counterTable(results, S);
  const matrix = matrixSummary(results);
  const seedsDiff = seedDifference(swaps);
  const hash = sha(results.map((r) => r.hash ?? "crash").join(","));

  const problems = [];
  if (crashes.length) problems.push(`падений ${crashes.length}`);
  const pr = adapt.pooled;
  if (!(pr.reward.learnBetter > pr.reward.controlBetter && pr.reward.p < THRESHOLDS.rewardP)) problems.push(`награда испытаний: ${pr.reward.learnBetter}:${pr.reward.controlBetter}, p ${pr.reward.p.toExponential(2)}`);
  if (!(pr.lateEff.learnLower > pr.lateEff.controlLower && pr.lateEff.p < THRESHOLDS.lateEffP)) problems.push(`cheese-эффективность в поздних сессиях: ${pr.lateEff.learnLower}:${pr.lateEff.controlLower}, p ${pr.lateEff.p.toExponential(2)}`);
  for (const l of seedsDiff.links.filter((x) => x.primary)) if (!(l.matched.z >= THRESHOLDS.traitZ)) problems.push(`сид личностей: ${l.trait} → ${l.actions} z ${l.matched.z}`);
  if (seedsDiff.ablation.identical !== seedsDiff.ablation.of) problems.push(`абляция: равны ${seedsDiff.ablation.identical}/${seedsDiff.ablation.of}`);
  if (seedsDiff.deterministic !== seedsDiff.runs) problems.push(`повтор прогона: совпали ${seedsDiff.deterministic}/${seedsDiff.runs}`);
  if (reproEqual !== reproJobs.length) problems.push(`воспроизводимость: совпали ${reproEqual}/${reproJobs.length}`);
  if (timing) {
    for (const k of ["cold", "warm"]) {
      const t = timing[k];
      if (!(t.msPerTick.p99 < THRESHOLDS.tickP99Ms)) problems.push(`тик (${k}): P99 ${t.msPerTick.p99} мс`);
      if (!(t.mobs.minMeanAlive >= THRESHOLDS.minMeanAlive)) problems.push(`тик (${k}): в среднем живых ${t.mobs.minMeanAlive} < ${THRESHOLDS.minMeanAlive}`);
    }
    if (timing.crashes) problems.push(`замер времени: падений ${timing.crashes}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    pass: problems.length === 0,
    problems,
    thresholds: THRESHOLDS,
    node: process.version,
    cpu: cpus()[0]?.model ?? "unknown",
    workers,
    seeds: { prefix, count: N, personaSeeds: "pa:<сид>, pb:<сид>" },
    scenarios: STRATEGIES.length * N,
    sessions: S,
    sessionTicks: SESSION_TICKS,
    seconds: { adaptation: round(mainSec, 1), seedDifference: round(swapSec, 1), reproducibility: round(reproSec, 1), timing: timing?.seconds ?? null },
    hash,
    reproducibility: { rerun: reproJobs.length, equal: reproEqual },
    crashes: crashes.map((c) => c.crash.split("\n")[0]),
    adaptation: adapt,
    counters,
    matrix,
    seedDifference: seedsDiff,
    timing,
  };
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");

  // сводка
  const f = (xs) => xs.map((x) => (x == null ? "—" : x.toFixed(2))).join(" ");
  console.log(`\nАдаптация (${mainSec.toFixed(0)} с), стратегии с приёмами, пар ${pr.pairs}:`);
  console.log(`  награда испытаний, сессии 1…${S}: обучение ${f(pr.learn.reward)}`);
  console.log(`                                 контроль ${f(pr.control.reward)}`);
  console.log(`  обучение лучше в ${pr.reward.learnBetter} парах, хуже в ${pr.reward.controlBetter}, p ${pr.reward.p.toExponential(2)}`);
  console.log(`  cheese-эффективность бота: обучение ${f(pr.learn.eff)}`);
  console.log(`                             контроль ${f(pr.control.eff)}`);
  console.log(`  отношение обучение/контроль: ${f(pr.effRatio)}`);
  console.log(`  сессии 4–${S}: у обучения ниже в ${pr.lateEff.learnLower} парах, выше в ${pr.lateEff.controlLower}, p ${pr.lateEff.p.toExponential(2)}`);
  for (const [st, v] of Object.entries(adapt.byStrategy)) {
    console.log(`  ${st.padEnd(10)} награда ${v.reward.learnBetter}:${v.reward.controlBetter} (p ${v.reward.p.toExponential(1)}), поздняя эффективность ${v.lateEff.learnLower}:${v.lateEff.controlLower} (p ${v.lateEff.p.toExponential(1)}), испытаний ${v.learn.trialsTotal}/${v.control.trialsTotal}, смертей бота ${v.learn.botDeaths}/${v.control.botDeaths}, свой приём распознан ${v.ownTacticDetectedSessions ?? "—"}, одинаковых пар ${v.identical}`);
  }
  console.log("Контрмеры (успешность по контролю; доля выбора тройки лучших у обучения: рано → поздно):");
  for (const [t, v] of Object.entries(counters)) {
    const best = v.byControl.filter((r) => r.trials >= 10).slice(0, 4);
    console.log(`  ${t.padEnd(10)} ${best.map((r) => `${r.counter} ${r.meanReward} (n ${r.trials})`).join(", ")}; тройка ${v.top3Share.learnEarly} → ${v.top3Share.learnLate} (контроль ${v.top3Share.controlEarly} → ${v.top3Share.controlLate})`);
  }
  console.log("Итоговые матрицы обучения (средняя апостериорная, сценариев с приёмом):");
  for (const [t, v] of Object.entries(matrix)) console.log(`  ${t.padEnd(10)} ${v.counters.slice(0, 3).map((c) => `${c.counter} ${c.posteriorMean}`).join(", ")} (${v.scenarios})`);
  const sd = seedsDiff;
  console.log(`Различие сидов (${swapSec.toFixed(0)} с): пар мобов ${sd.matchedPairs}, абляция равна ${sd.ablation.identical}/${sd.ablation.of}, с модуляцией различны ${sd.modulatedDiffer}/${sd.runs}, повтор ${sd.deterministic}/${sd.runs}`);
  for (const l of sd.links) console.log(`  ${l.primary ? "*" : " "} ${l.trait.padEnd(11)} → ${l.actions.padEnd(14)} пары: rho ${l.matched.rho}, z ${l.matched.z}; внутри вида: rho ${l.withinKind.rho}, z ${l.withinKind.z}`);
  if (timing) {
    for (const k of ["cold", "warm"]) {
      const t = timing[k];
      const m = t.msPerTick;
      console.log(`Тик Директора, 30 мобов, ${k === "cold" ? "холодный" : "тёплый"}: ${t.runs} прогонов, ${t.ticks} тиков, живых в среднем ≥ ${t.mobs.minMeanAlive}`);
      console.log(`  p50 ${m.p50} | p99 ${m.p99} | p999 ${m.p999} | max ${m.max} мс; > 2 мс: ${t.over2ms.count} (в первых 10 тиках ${t.over2ms.inFirst10Ticks}, с GC ${t.over2ms.withGc}); Система A p99 ${t.systemAUpdateMs.p99} мс`);
    }
    console.log(`  повтор тёплых прогонов, тики > 2 мс (первый/второй/общие): ${timing.repeat.runs.map((r) => `${r.slowFirst}/${r.slowSecond}/${r.common}`).join(", ")}`);
  }
  console.log(`Воспроизводимость: ${reproEqual}/${reproJobs.length}, хеш ${hash}`);
  console.log(report.pass ? "PASS" : `FAIL: ${problems.join("; ")}`);
  console.log(`Отчёт: ${relative(ROOT, jsonOut)}`);
  process.exitCode = report.pass ? 0 : 1;
}

if (!isMainThread) await workerMain();
else if (process.argv[1] && resolve(process.argv[1]) === SELF) await main();
