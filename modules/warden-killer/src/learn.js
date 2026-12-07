/**
 * Самообучение Системы B: подбор параметров тактики (PARAM_SPACE контроллера) методом перекрёстной
 * энтропии (CEM) по исходам эпизодов симулятора. Только математика и симулятор, без LLM.
 *
 * - Обучающие сиды "train<k>" не пересекаются с валидационными "val<k>" и служебными "warmup<k>".
 * - На итерации все кандидаты играют одни и те же сиды (общие случайные числа: сравнение без шума арен).
 * - Повтор поражений: сиды, где проиграла текущая политика (среднее распределения), попадают в пул
 *   и переигрываются следующими итерациями (до maxReplay за итерацию), пока не будут выиграны дважды подряд.
 * - Детерминизм: результат зависит только от seed обучения и настроек; порядок завершения эпизодов
 *   в пуле воркеров на него не влияет (оценки собираются по индексам).
 */
import { Rng } from "../../core/src/rng.js";
import { PARAM_SPACE, DEFAULT_PARAMS } from "./controller.js";

export const TRAIN_PREFIX = "train";
export const VALIDATION_PREFIX = "val";

/** Параметры, которые по смыслу целые (тики, счётчики). */
const INTEGER_PARAMS = new Set(["deadline", "distractGap", "lureDelay", "callGap", "drawTicks", "minRobust", "healAt", "eatFoodBelow"]);

/**
 * Оценка эпизода (больше — лучше). Победа: 600…1000 (быстрее, без урона, без тотемов, экономнее — выше),
 * поражение: 0…300 за урон Вардену (500 HP), падение: −1000. Любая победа выше любого поражения.
 */
export function episodeScore(r) {
  if (r.outcome === "win") {
    const used = r.itemsUsed ?? {};
    const spent = (used.arrow ?? 0) + 2 * (used.snowball ?? 0) + (r.blocksPlaced ?? 0);
    const penalty =
      0.45 * Math.min(1, r.killTick / 12000) +
      0.3 * Math.min(1, (r.damageTaken ?? 0) / 40) +
      0.15 * Math.min(1, (r.totemsUsed ?? 0) / 2) +
      0.1 * Math.min(1, spent / 300);
    return 600 + 400 * (1 - penalty);
  }
  if (r.outcome === "crash") return -1000;
  return 300 * Math.max(0, 1 - Math.max(0, r.wardenHp ?? 500) / 500);
}

/** Привести параметры к диапазонам PARAM_SPACE (и к целым, где нужно). */
export function clampParams(p, space = PARAM_SPACE) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(space)) {
    let v = Math.min(hi, Math.max(lo, p[k] ?? DEFAULT_PARAMS[k]));
    if (INTEGER_PARAMS.has(k)) v = Math.round(v);
    else v = Math.round(v * 1000) / 1000;
    out[k] = v;
  }
  return out;
}

/**
 * CEM с диагональной гауссианой в нормированных координатах [0, 1] на каждый параметр.
 * ask() — популяция (первый кандидат — текущее среднее), tell() — обновление по элите.
 */
export class CEM {
  /**
   * @param {object} [o]
   * @param {object} [o.space] пространство {имя: [lo, hi, default]}
   * @param {object} [o.init] стартовые параметры
   * @param {string|number} [o.seed]
   * @param {number} [o.popSize]
   * @param {number} [o.eliteFrac]
   * @param {number} [o.sigma0] начальное σ в долях диапазона
   * @param {number} [o.minSigma]
   * @param {number} [o.smoothing] доля нового среднего/σ при обновлении (остальное — старое)
   * @param {number} [o.noise] добавочный шум σ на первой итерации (затухает как 1/(1+итерация))
   */
  constructor({ space = PARAM_SPACE, init = DEFAULT_PARAMS, seed = "cem", popSize = 12, eliteFrac = 0.25, sigma0 = 0.2, minSigma = 0.05, smoothing = 0.7, noise = 0.12 } = {}) {
    this.space = space;
    this.keys = Object.keys(space);
    this.rng = new Rng(`cem:${seed}`);
    this.popSize = popSize;
    this.nElite = Math.max(2, Math.round(popSize * eliteFrac));
    this.minSigma = minSigma;
    this.smoothing = smoothing;
    this.noise = noise;
    this.mean = this.keys.map((k) => this.norm(k, init[k] ?? space[k][2]));
    this.sigma = this.keys.map(() => sigma0);
    this.iteration = 0;
  }

  norm(k, v) {
    const [lo, hi] = this.space[k];
    return hi > lo ? (v - lo) / (hi - lo) : 0;
  }

  denorm(k, u) {
    const [lo, hi] = this.space[k];
    return lo + Math.min(1, Math.max(0, u)) * (hi - lo);
  }

  toParams(u) {
    const p = {};
    this.keys.forEach((k, i) => (p[k] = this.denorm(k, u[i])));
    return clampParams(p, this.space);
  }

  /** Популяция параметров: [среднее, ...выборка из N(mean, σ²) с отражением от границ]. */
  ask() {
    const pop = [this.toParams(this.mean)];
    while (pop.length < this.popSize) {
      const u = this.mean.map((m, i) => {
        let x = m + this.sigma[i] * this.rng.gaussian();
        if (x < 0) x = -x;
        if (x > 1) x = 2 - x;
        return Math.min(1, Math.max(0, x));
      });
      pop.push(this.toParams(u));
    }
    return pop;
  }

  /** Обновить распределение по оценкам популяции (больше — лучше). Возвращает индексы элиты. */
  tell(pop, scores) {
    const order = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const elite = order.slice(0, this.nElite).map(([, i]) => i);
    const a = this.smoothing;
    this.keys.forEach((k, j) => {
      const xs = elite.map((i) => this.norm(k, pop[i][k]));
      const m = xs.reduce((s, x) => s + x, 0) / xs.length;
      const v = xs.reduce((s, x) => s + (x - m) * (x - m), 0) / xs.length;
      this.mean[j] = a * m + (1 - a) * this.mean[j];
      // затухающий шум (CEM с добавочным шумом, Szita & Lőrincz 2006): без него σ схлопывается по измерениям,
      // которые элита ещё не успела исследовать
      const sd = a * Math.sqrt(v) + (1 - a) * this.sigma[j];
      const z = this.noise / (1 + this.iteration);
      this.sigma[j] = Math.max(this.minSigma, Math.sqrt(sd * sd + z * z));
    });
    this.iteration++;
    return elite;
  }

  params() {
    return this.toParams(this.mean);
  }
}

/** Пул сидов для повтора поражений: сид уходит из пула после двух побед подряд. */
export class ReplayPool {
  constructor(maxSize = 64) {
    this.maxSize = maxSize;
    this.seeds = new Map(); // seed → побед подряд
  }

  add(seed) {
    if (!this.seeds.has(seed) && this.seeds.size < this.maxSize) this.seeds.set(seed, 0);
    else if (this.seeds.has(seed)) this.seeds.set(seed, 0);
  }

  record(seed, won) {
    if (!this.seeds.has(seed)) return;
    if (!won) this.seeds.set(seed, 0);
    else if (this.seeds.get(seed) + 1 >= 2) this.seeds.delete(seed);
    else this.seeds.set(seed, this.seeds.get(seed) + 1);
  }

  take(n) {
    return [...this.seeds.keys()].slice(0, n);
  }

  get size() {
    return this.seeds.size;
  }
}

/**
 * Обучение. evaluate(jobs) → Promise<results[]>, job = {seed, params}, results по порядку jobs
 * (обычно — пул воркеров evalpool.js). Возвращает {params, history, replay}.
 *
 * @param {object} o
 * @param {(jobs: {seed:string, params:object}[]) => Promise<object[]>} o.evaluate
 * @param {number} [o.iterations]
 * @param {number} [o.popSize]
 * @param {number} [o.seedsPerIter] новых обучающих сидов на итерацию
 * @param {number} [o.maxReplay] сидов из пула поражений на итерацию
 * @param {string} [o.seed]
 * @param {object} [o.init]
 * @param {(row: object) => void} [o.log]
 */
export async function train({ evaluate, iterations = 8, popSize = 12, seedsPerIter = 16, maxReplay = 8, seed = "warden-v1", init = DEFAULT_PARAMS, log = () => {} }) {
  const cem = new CEM({ seed, popSize, init });
  const replay = new ReplayPool();
  const history = [];
  let next = 0;
  let best = { params: cem.params(), score: -Infinity, winrate: 0 };
  for (let it = 0; it < iterations; it++) {
    const fresh = Array.from({ length: seedsPerIter }, () => `${TRAIN_PREFIX}${next++}`);
    const replayed = replay.take(maxReplay);
    const seeds = [...fresh, ...replayed];
    const pop = cem.ask();
    const jobs = [];
    for (const params of pop) for (const s of seeds) jobs.push({ seed: s, params });
    const results = await evaluate(jobs);
    const scores = [];
    const wins = [];
    for (let c = 0; c < pop.length; c++) {
      const rs = results.slice(c * seeds.length, (c + 1) * seeds.length);
      scores.push(rs.reduce((s, r) => s + episodeScore(r), 0) / rs.length);
      wins.push(rs.filter((r) => r.outcome === "win").length / rs.length);
    }
    const elite = cem.tell(pop, scores);
    const top = elite[0];
    // пул поражений — по текущей политике (среднее распределения, кандидат 0): трудные для неё сиды
    // переигрываются, пока она не выиграет их дважды подряд
    results.slice(0, seeds.length).forEach((r, k) => {
      const s = seeds[k];
      if (r.outcome !== "win") replay.add(s);
      replay.record(s, r.outcome === "win");
    });
    if (scores[top] > best.score) best = { params: pop[top], score: scores[top], winrate: wins[top], iteration: it };
    const row = {
      iteration: it,
      seeds: seeds.length,
      replayed: replayed.length,
      meanScore: +scores[0].toFixed(2),
      meanWinrate: +wins[0].toFixed(3),
      bestScore: +scores[top].toFixed(2),
      bestWinrate: +wins[top].toFixed(3),
      sigma: +(cem.sigma.reduce((s, x) => s + x, 0) / cem.sigma.length).toFixed(4),
      replayPool: replay.size,
    };
    history.push(row);
    log(row);
  }
  return { params: cem.params(), best, history, replay: replay.take(Infinity) };
}
