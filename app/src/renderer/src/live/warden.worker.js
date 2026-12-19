/**
 * Warden Simulator & Trainer (M5): матч для показа и обучение CEM вне главного потока. Оценку эпизодов ведёт
 * пул вложенных воркеров (warden-eval.worker.js); если вложенные воркеры недоступны — по одному здесь же,
 * с уступкой потока между эпизодами (команда «стоп» и кадры матча не ждут конца поколения).
 *
 * Главный поток → воркер:
 *   {match: {seed, weights: "shipped"|"default"|"trained", speed}} {matchSpeed: n} {matchStop: true}
 *   {train: {iterations, popSize, seedsPerIter, maxReplay, init: "shipped"|"default", valSeeds}} {trainStop: true}
 * Воркер → главный поток:
 *   {pool: {workers, nested}}
 *   {matchStart: {seed, tier, difficulty, sx, sz, shrieker, totems, weights}, view, slice}
 *   {matchFrame: {view, events, slice|null}} {matchEnd: result}
 *   {trainRow: row} {trainProgress: {phase, done, total}} {trainDone: {history, best, weights}}
 *   {valDone: {seeds, trained, shipped}} {trainError: string} {error: string}
 */
import { Match, weightsParams, trainSession, summarizeRuns, validationSeeds, evaluateJob, SHIPPED_META } from "./warden-core.js";

const SHOW_MS = 50;
const post = (msg, transfer = []) => self.postMessage(msg, transfer);

// ---------------------------------------------------------------- пул оценки

class Pool {
  constructor(workers) {
    this.workers = workers;
    this.run = 0;
  }

  /** Раздать эпизоды освободившимся воркерам; результаты по порядку jobs. */
  map(jobs, onProgress, cancelled) {
    const run = ++this.run;
    return new Promise((resolve, reject) => {
      const results = new Array(jobs.length);
      let next = 0;
      let done = 0;
      let failed = false;
      const feed = (w) => {
        if (failed) return;
        if (cancelled()) {
          failed = true;
          reject(new Error("остановлено"));
          return;
        }
        if (next < jobs.length) {
          const i = next++;
          w.postMessage({ job: { run, i, seed: jobs[i].seed, params: jobs[i].params } });
        }
      };
      for (const w of this.workers) {
        w.onmessage = ({ data }) => {
          const res = data?.result;
          if (!res || res.run !== run || failed) return; // хвост отменённого прогона
          results[res.i] = res.r;
          done++;
          onProgress(done, jobs.length);
          if (done === jobs.length) resolve(results);
          else feed(w);
        };
        w.onerror = (e) => {
          if (failed) return;
          failed = true;
          reject(new Error(`воркер оценки: ${e.message || "ошибка"}`));
        };
      }
      if (!jobs.length) resolve(results);
      else for (const w of this.workers) feed(w);
    });
  }
}

let pool = null;
let poolTried = false;

function getPool() {
  if (poolTried) return pool;
  poolTried = true;
  const n = Math.max(1, Math.min(4, (self.navigator?.hardwareConcurrency ?? 2) - 1));
  try {
    const workers = [];
    for (let i = 0; i < n; i++) workers.push(new Worker(new URL("./warden-eval.worker.js", import.meta.url), { type: "module" }));
    pool = new Pool(workers);
  } catch {
    pool = null;
  }
  post({ pool: { workers: pool ? pool.workers.length : 1, nested: Boolean(pool) } });
  return pool;
}

const yieldThread = () => new Promise((r) => setTimeout(r, 0));

async function inline(jobs, onProgress, cancelled) {
  const out = [];
  for (let i = 0; i < jobs.length; i++) {
    if (cancelled()) throw new Error("остановлено");
    out.push(evaluateJob(jobs[i]));
    onProgress(i + 1, jobs.length);
    await yieldThread();
  }
  return out;
}

// ---------------------------------------------------------------- матч

let match = null;
let matchTimer = null;
let matchSpeed = 1;
let trained = null;

const clampSpeed = (n) => Math.max(1, Math.min(16, Math.round(Number(n) || 1)));

function stopMatch() {
  clearInterval(matchTimer);
  matchTimer = null;
  match = null;
}

function startMatch(o) {
  stopMatch();
  const which = o.weights === "trained" && !trained ? "shipped" : o.weights ?? "shipped";
  match = new Match({ seed: o.seed || "val0", params: weightsParams(which, trained) });
  matchSpeed = clampSpeed(o.speed);
  const slice = match.slice();
  post({ matchStart: { ...match.info(), weights: which }, view: match.view(), slice }, slice ? [slice.cells.buffer] : []);
  matchTimer = setInterval(() => {
    if (!match) return;
    const events = match.step(matchSpeed);
    const slice2 = match.slice();
    post({ matchFrame: { view: match.view(), events, slice: slice2 } }, slice2 ? [slice2.cells.buffer] : []);
    if (match.done) {
      clearInterval(matchTimer);
      matchTimer = null;
      post({ matchEnd: match.result() });
    }
  }, SHOW_MS);
}

// ---------------------------------------------------------------- обучение

let training = null;

async function startTrain(o) {
  const token = { cancelled: false };
  training = token;
  const cancelled = () => token.cancelled;
  const p = getPool();
  const evaluate = (phase) => (jobs) =>
    (p ? p.map(jobs, (d, t) => post({ trainProgress: { phase, done: d, total: t } }), cancelled) : inline(jobs, (d, t) => post({ trainProgress: { phase, done: d, total: t } }), cancelled));
  const iterations = Math.max(1, Math.min(20, o.iterations | 0));
  const popSize = Math.max(4, Math.min(24, o.popSize | 0));
  const seedsPerIter = Math.max(1, Math.min(24, o.seedsPerIter | 0));
  const maxReplay = Math.max(0, Math.min(12, o.maxReplay | 0));
  try {
    let gen = 0;
    const out = await trainSession({
      iterations,
      popSize,
      seedsPerIter,
      maxReplay,
      init: weightsParams(o.init === "shipped" ? "shipped" : "default"),
      evaluate: (jobs) => evaluate(`поколение ${++gen} из ${iterations}`)(jobs),
      onRow: (row) => post({ trainRow: row }),
    });
    trained = out.best.params;
    post({ trainDone: { history: out.history, best: { score: out.best.score, winrate: out.best.winrate, iteration: out.best.iteration ?? null }, weights: out.weights } });
    const n = Math.max(0, Math.min(200, o.valSeeds | 0));
    if (n > 0) {
      const seeds = validationSeeds(n);
      const shipped = weightsParams("shipped");
      const jobs = [...seeds.map((seed) => ({ seed, params: trained })), ...seeds.map((seed) => ({ seed, params: shipped }))];
      const res = await evaluate(`проверка на ${n} сидах val`)(jobs);
      post({ valDone: { seeds: n, trained: summarizeRuns(res.slice(0, n)), shipped: summarizeRuns(res.slice(n)), shippedMeta: SHIPPED_META } });
    }
  } catch (e) {
    post({ trainError: String(e?.message ?? e) });
  } finally {
    training = null;
  }
}

self.onmessage = ({ data }) => {
  try {
    if (data.match) startMatch(data.match);
    if (data.matchSpeed != null) matchSpeed = clampSpeed(data.matchSpeed);
    if (data.matchStop) stopMatch();
    if (data.train) {
      if (training) post({ trainError: "обучение уже идёт" });
      else void startTrain(data.train);
    }
    if (data.trainStop && training) training.cancelled = true;
    if (data.pool) getPool();
  } catch (e) {
    post({ error: String(e?.message ?? e) });
  }
};
