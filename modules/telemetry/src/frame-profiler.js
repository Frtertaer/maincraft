/**
 * Frame-Pacing Telemetry & Stutter Profiler.
 *
 * Две независимые величины на каждый кадр:
 *  - interval — время между соседними кадрами (rAF timestamp): то, что видит зритель (пейсинг, фризы);
 *  - work — сколько миллисекунд занял сам кадр (update + render): то, что контролирует код (бюджет 16.67 мс).
 * Интервал на 60 Гц всегда «дрожит» на доли миллисекунды из-за vsync, поэтому бюджет проверяется по work,
 * а пропуски vsync и фризы — по interval: пропуск — дольше 1.5 периода, фриз — дольше 33.3 мс (двух периодов).
 */
import { NumberRing } from "../../core/src/ring-buffer.js";
import { summarize } from "../../core/src/stats.js";

export const FRAME_BUDGET_MS = 1000 / 60; // 16.67
export const FREEZE_MS = 1000 / 30; // 33.3
/**
 * Погрешность метки кадра. Один пропущенный vsync — это ровно 33.33 мс, а браузер округляет метки (Chromium — до
 * 0.1 мс): без допуска тот же пропуск оказывался то 33.3, то 33.4 мс и считался фризом через раз.
 */
const TS_ERROR_MS = 1;
/** Сколько фризов помнить вместе со временем: для разбора причины хватает первых. */
const FREEZE_LOG = 32;

export class FrameProfiler {
  /**
   * @param {object} [opts]
   * @param {number} [opts.capacity] сколько последних кадров хранить
   * @param {() => number} [opts.now] источник времени (performance.now)
   * @param {number} [opts.targetHz]
   */
  constructor({ capacity = 7200, now = () => performance.now(), targetHz = 60 } = {}) {
    this.now = now;
    this.periodMs = 1000 / targetHz;
    this.intervals = new NumberRing(capacity);
    this.work = new NumberRing(capacity);
    this.reset();
  }

  reset() {
    this.intervals.clear();
    this.work.clear();
    this.lastFrameTs = null;
    this.frameStart = null;
    this.frames = 0;
    this.startedAt = null;
    this.lastTs = null;
    this.overBudget = 0; // work > 16.67
    this.overFreeze = 0; // work > 33.3
    this.dropped = 0; // interval > 1.5 периода (пропущен vsync)
    this.freezes = 0; // interval > 33.3 (с погрешностью метки): пропущено два vsync подряд и больше
    this.freezeLog = []; // первые фризы со временем: {kind: "interval" | "work", at — начало, ms — длительность}
    this.worstIntervalMs = 0;
    this.worstWorkMs = 0;
    this.gaps = 0; // разрывов (markGap)
    this.gapFrom = null;
    this.gapMs = 0; // время, выпавшее на разрывы (не входит в FPS)
  }

  logFreeze(kind, at, ms) {
    if (this.freezeLog.length < FREEZE_LOG) this.freezeLog.push({ kind, at, ms });
  }

  /**
   * Разрыв в потоке кадров, который не является статтером (вкладка/источник OBS был скрыт, rAF стоял):
   * следующий интервал не учитывается.
   */
  markGap() {
    if (this.lastFrameTs === null) return;
    this.gapFrom = this.lastFrameTs;
    this.lastFrameTs = null;
    this.gaps++;
  }

  /** Вызывать в начале кадра с timestamp из requestAnimationFrame. */
  beginFrame(ts = this.now()) {
    if (this.startedAt === null) this.startedAt = ts;
    if (this.gapFrom !== null) {
      this.gapMs += ts - this.gapFrom;
      this.gapFrom = null;
    }
    if (this.lastFrameTs !== null) {
      const dt = ts - this.lastFrameTs;
      this.intervals.push(dt);
      if (dt > this.periodMs * 1.5) this.dropped++;
      if (dt > FREEZE_MS + TS_ERROR_MS) {
        this.freezes++;
        this.logFreeze("interval", this.lastFrameTs, dt);
      }
      if (dt > this.worstIntervalMs) this.worstIntervalMs = dt;
    }
    this.lastFrameTs = ts;
    this.frameStart = this.now();
  }

  /** Вызывать в конце кадра (после рендера). */
  endFrame() {
    if (this.frameStart === null) return;
    const w = this.now() - this.frameStart;
    this.work.push(w);
    if (w > FRAME_BUDGET_MS) this.overBudget++;
    if (w > FREEZE_MS) {
      this.overFreeze++;
      this.logFreeze("work", this.frameStart, w);
    }
    if (w > this.worstWorkMs) this.worstWorkMs = w;
    this.frames++;
    this.lastTs = this.lastFrameTs;
    this.frameStart = null;
  }

  /** Сводка по хранящимся кадрам. */
  summary() {
    const interval = summarize(this.intervals.copyTo());
    const work = summarize(this.work.copyTo());
    const elapsed = this.lastTs !== null && this.startedAt !== null ? this.lastTs - this.startedAt - this.gapMs : 0;
    return {
      frames: this.frames,
      elapsedMs: elapsed,
      fps: elapsed > 0 ? ((this.frames - 1 - this.gaps) * 1000) / elapsed : 0,
      gaps: this.gaps,
      interval: pick(interval),
      work: pick(work),
      overBudget: this.overBudget,
      overFreeze: this.overFreeze,
      dropped: this.dropped,
      freezes: this.freezes,
      worstIntervalMs: round(this.worstIntervalMs),
      worstWorkMs: round(this.worstWorkMs),
    };
  }

  /**
   * Проверка порогов. По умолчанию: P99 work ≤ 16.67 мс, ни одного кадра (ни по work, ни по interval) > 33.3 мс,
   * одиночных пропусков vsync — не больше 1 % кадров (P99 интервала — один период).
   * Возвращает список нарушений (пустой — всё в норме).
   */
  check({ p99WorkMs = FRAME_BUDGET_MS, maxFreezes = 0, maxDropped = 0.01, minFps = 0 } = {}) {
    const s = this.summary();
    const problems = [];
    if (s.work.p99 > p99WorkMs) problems.push(`P99 work ${s.work.p99} мс > ${round(p99WorkMs)} мс`);
    if (s.freezes + s.overFreeze > maxFreezes) problems.push(`кадров > 33.3 мс: interval ${s.freezes}, work ${s.overFreeze}`);
    if (s.dropped > maxDropped * s.frames) problems.push(`пропусков vsync ${s.dropped} из ${s.frames} кадров (> ${round(maxDropped * 100)} %)`);
    if (minFps && s.fps < minFps) problems.push(`FPS ${round(s.fps)} < ${minFps}`);
    return problems;
  }
}

/**
 * Монитор задержек event loop: таймер с периодом periodMs, задержка = фактический − ожидаемый интервал.
 * Работает в браузере, Web Worker и Node (setTimeout).
 */
export class EventLoopMonitor {
  constructor({ periodMs = 50, capacity = 2400, now = () => performance.now(), timers = globalThis } = {}) {
    this.periodMs = periodMs;
    this.now = now;
    this.timers = timers;
    this.lags = new NumberRing(capacity);
    this.handle = null;
    this.maxLagMs = 0;
    this.expected = 0;
  }

  start() {
    if (this.handle !== null) return;
    this.expected = this.now() + this.periodMs;
    const tick = () => {
      const t = this.now();
      const lag = Math.max(0, t - this.expected);
      this.lags.push(lag);
      if (lag > this.maxLagMs) this.maxLagMs = lag;
      this.expected = t + this.periodMs;
      this.handle = this.timers.setTimeout(tick, this.periodMs);
    };
    this.handle = this.timers.setTimeout(tick, this.periodMs);
  }

  stop() {
    if (this.handle !== null) this.timers.clearTimeout(this.handle);
    this.handle = null;
  }

  summary() {
    const s = summarize(this.lags.copyTo());
    return { samples: s.count, p50: round(s.p50), p95: round(s.p95), p99: round(s.p99), max: round(this.maxLagMs) };
  }
}

function pick(s) {
  return { p50: round(s.p50), p95: round(s.p95), p99: round(s.p99), max: round(s.max), mean: round(s.mean) };
}

function round(x) {
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : x;
}
