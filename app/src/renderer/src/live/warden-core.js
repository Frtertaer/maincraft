/**
 * Warden Simulator & Trainer приложения без Worker API: матч по тикам для показа, обучение CEM и проверка весов.
 * Всё — чистая математика modules/warden-killer (Система B), без LLM и без часов в решениях. Берут Web Worker
 * (warden.worker.js, warden-eval.worker.js) и Node-тесты (test/warden-core.test.ts).
 */
import { Episode, runEpisode } from "@modules/warden-killer/src/sim.js";
import { controllerFactory, DEFAULT_PARAMS } from "@modules/warden-killer/src/controller.js";
import { train, episodeScore, VALIDATION_PREFIX } from "@modules/warden-killer/src/learn.js";
import { parseWeights, makeWeights } from "@modules/warden-killer/src/weights-format.js";
import { AIR, WOOL, COBBLED, BRICKS, SCULK, SHRIEKER } from "@modules/warden-killer/src/voxel.js";
import { TPS } from "@modules/warden-killer/src/mechanics.js";
import shippedWeights from "@modules/warden-killer/weights/warden-tactics.json";

export { TPS, episodeScore };

/** Веса модуля (обучены scripts/bench/warden-train.mjs) и параметры контроллера по умолчанию. */
export function weightsParams(which, trained = null) {
  if (which === "trained" && trained) return trained;
  if (which === "default") return { ...DEFAULT_PARAMS };
  return parseWeights(shippedWeights).params;
}

export const SHIPPED_META = Object.freeze({
  createdBy: shippedWeights.createdBy ?? null,
  generatedAt: shippedWeights.generatedAt ?? null,
  training: shippedWeights.training ?? null,
});

/** Сводка эпизода без лишнего (уходит из воркера в главный поток): всё, что нужно episodeScore и таблицам. */
export function slim(r) {
  return {
    seed: r.seed,
    tier: r.tier,
    difficulty: r.difficulty,
    outcome: r.outcome,
    ticks: r.ticks,
    killTick: r.killTick,
    hp: r.hp,
    damageTaken: r.damageTaken,
    totemsUsed: r.totemsUsed,
    wardenHp: r.wardenHp,
    itemsUsed: r.itemsUsed,
    blocksPlaced: r.blocksPlaced,
    arrowsShot: r.arrowsShot,
    arrowsHit: r.arrowsHit,
    plan: r.plan ? r.plan.type : null,
  };
}

/** Один эпизод (для пула оценки). */
export function evaluateJob({ seed, params }) {
  return slim(runEpisode({ seed, makeController: controllerFactory(params) }));
}

/** Клетки среза карты: 0 воздух, 1 камень, 2 кирпич построек арены и блоки бота (булыжник, шерсть), 3 скалк и вопилка. */
function cellCode(b) {
  if (b === AIR) return 0;
  if (b === WOOL || b === COBBLED || b === BRICKS) return 2;
  if (b === SCULK || b === SHRIEKER) return 3;
  return 1;
}

/**
 * Матч для показа: эпизод с контроллером, шаги по тикам. Срез карты — на высоте головы бота: стены, постройки
 * арены и блоки, которые бот поставил; пересчитывается, когда мир изменился или бот сменил высоту.
 */
export class Match {
  constructor({ seed, params }) {
    this.ep = new Episode({ seed: String(seed), recordLog: true });
    this.ctl = controllerFactory(params)(this.ep.observe(), this.ep);
    this.logSeen = 0;
    this.sliceKey = "";
    this.lastHeard = -1;
    this.lastCharge = -1;
  }

  get done() {
    return this.ep.outcome != null;
  }

  info() {
    const ep = this.ep;
    return { seed: ep.seed, tier: ep.tier, difficulty: ep.difficulty, sx: ep.world.sx, sz: ep.world.sz, shrieker: ep.arena.shrieker, totems: ep.state.totems };
  }

  /** n тиков; события журнала эпизода за эти тики. */
  step(n) {
    const ep = this.ep;
    for (let i = 0; i < n && !ep.outcome; i++) ep.step(this.ctl.tick(ep.observe()) ?? {});
    const events = [];
    for (; this.logSeen < ep.eventLog.length; this.logSeen++) events.push(ep.eventLog[this.logSeen]);
    const w = ep.warden;
    if (w.lastHeardTick !== this.lastHeard && w.lastHeardTick >= 0) {
      this.lastHeard = w.lastHeardTick;
      events.push({ t: w.lastHeardTick, type: "heard" });
    }
    if (w.lastChargeTick !== this.lastCharge && w.lastChargeTick >= 0) {
      this.lastCharge = w.lastChargeTick;
      events.push({ t: w.lastChargeTick, type: "charge" });
    }
    return events;
  }

  /** Срез карты на высоте головы бота, если он изменился с прошлого раза; иначе null. */
  slice() {
    const ep = this.ep;
    const world = ep.world;
    const y = Math.floor(ep.body.y) + 1;
    const key = `${y}:${world.version}`;
    if (key === this.sliceKey) return null;
    this.sliceKey = key;
    const out = new Uint8Array(world.sx * world.sz);
    for (let z = 0; z < world.sz; z++) for (let x = 0; x < world.sx; x++) out[z * world.sx + x] = cellCode(world.get(x, y, z));
    return { y, cells: out };
  }

  view() {
    const ep = this.ep;
    const b = ep.body;
    const st = ep.state;
    const w = ep.warden;
    const ctl = this.ctl;
    const projectiles = [];
    for (const p of ep.projectiles) if (!p.done) projectiles.push([+p.x.toFixed(2), +p.z.toFixed(2), p.kind === "arrow" ? 0 : 1]);
    return {
      tick: ep.tick,
      sec: ep.tick / TPS,
      bot: { x: +b.x.toFixed(2), y: +b.y.toFixed(2), z: +b.z.toFixed(2), yaw: ep.yaw, hp: +st.health.toFixed(1), absorption: +st.absorption.toFixed(1), food: st.food, totems: st.totems },
      warden: { x: +w.x.toFixed(2), y: +w.y.toFixed(2), z: +w.z.toFixed(2), pose: w.pose, anger: Math.round(w.anger ?? 0), hp: Math.max(0, Math.round(w.health)), alive: !w.dead && !w.removed },
      projectiles,
      phase: ctl.phase ?? null,
      mode: ctl.mode ?? null,
      plan: ctl.plan ? ctl.plan.type : null,
      outcome: ep.outcome,
    };
  }

  result() {
    const ep = this.ep;
    return { outcome: ep.outcome, ticks: ep.tick, sec: +(ep.tick / TPS).toFixed(1), killSec: ep.outcome === "win" ? +(ep.outcomeTick / TPS).toFixed(1) : null, damageTaken: +Object.values(ep.state.stats.damageTaken).reduce((a, b) => a + b, 0).toFixed(1), totemsUsed: ep.state.stats.totemsUsed, wardenHp: Math.max(0, Math.round(ep.warden.health)), plan: this.ctl.plan ? this.ctl.plan.type : null };
  }
}

/** Сводка набора эпизодов: доля побед, время убийства, урон, тотемы, средняя оценка. */
export function summarizeRuns(results) {
  const n = results.length;
  const wins = results.filter((r) => r.outcome === "win");
  const kill = wins.map((r) => r.killTick / TPS).sort((a, b) => a - b);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const outcomes = {};
  for (const r of results) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  return {
    n,
    wins: wins.length,
    winrate: n ? wins.length / n : 0,
    outcomes,
    meanScore: n ? +(results.reduce((s, r) => s + episodeScore(r), 0) / n).toFixed(1) : null,
    killSecP50: kill.length ? +kill[Math.floor(kill.length / 2)].toFixed(1) : null,
    killSecMean: kill.length ? +mean(kill).toFixed(1) : null,
    damageMean: n ? +mean(results.map((r) => r.damageTaken ?? 0)).toFixed(2) : null,
    totemsUsed: results.reduce((s, r) => s + (r.totemsUsed ?? 0), 0),
  };
}

/**
 * Обучение CEM тем же train() и на тех же сидах (train0, train1, …), что CLI scripts/bench/warden-train.mjs.
 * evaluate(jobs) → Promise<results> — пул воркеров или по одному в этом потоке.
 */
export async function trainSession({ iterations, popSize, seedsPerIter, maxReplay, init, evaluate, onRow }) {
  const out = await train({ evaluate, iterations, popSize, seedsPerIter, maxReplay, seed: "app-cem", init, log: onRow });
  return {
    params: out.params,
    best: out.best,
    history: out.history,
    weights: makeWeights(out.best.params, { createdBy: "Maincraft app (Warden Trainer)", generatedAt: new Date().toISOString(), model: "best", training: { method: "CEM", seed: "app-cem", iterations, popSize, seedsPerIter, maxReplay, bestIteration: out.best.iteration, bestScore: +out.best.score.toFixed(2), bestWinrate: out.best.winrate } }),
  };
}

/** Сиды проверки: val0, val1, … — те же, что у scripts/bench/warden-validate.mjs. */
export function validationSeeds(n) {
  return Array.from({ length: n }, (_, i) => `${VALIDATION_PREFIX}${i}`);
}
