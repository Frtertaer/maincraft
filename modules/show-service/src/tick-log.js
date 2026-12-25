/**
 * Журнал тиков Директора: части тика по времени и работа, из которой тик сложился, — чтобы долгий шаг сам говорил,
 * почему он долгий.
 *
 * Запись на тик: разбор мира, шаг Системы B и весь тик (performance.now, мс), ожидание процессора за шаг (cpu-wait.js:
 * ОС отдавала ядро другим; null — счётчика нет), мобов на сцене, начатых полей путей, посчитанных клеток, макро-тик.
 * Паузы сборщика мусора V8 сообщает отдельно и позже (PerformanceObserver) — они накладываются на шаг по времени.
 * Остаток, которого не объясняют ни ожидание, ни мусор, ни клетки, — не работа Директора: V8 пересобирал код или
 * гипервизор отдал ядро соседней машине.
 */
import { PerformanceObserver } from "node:perf_hooks";
import { percentile } from "../../core/src/stats.js";

export const TICK_LOG = Object.freeze({ keep: 1200, keepGc: 256 });

const r3 = (v) => +v.toFixed(3);

/** {p50, p99, max, n} или null, если замеров нет. */
export function summary(xs, digits = 3) {
  if (!xs.length) return null;
  return { p50: +percentile(xs, 50).toFixed(digits), p99: +percentile(xs, 99).toFixed(digits), max: +Math.max(...xs).toFixed(digits), n: xs.length };
}

/** Добавить в кольцо: старое сверх keep уходит. */
export function push(arr, v, keep = TICK_LOG.keep) {
  arr.push(v);
  if (arr.length > keep) arr.splice(0, arr.length - keep);
}

export class TickLog {
  /** @param {{keep?: number}} [o] сколько тиков помнить (1200 — минута) */
  constructor({ keep = TICK_LOG.keep } = {}) {
    this.keep = keep;
    /** @type {{at: number, observeMs: number, stepMs: number, loopMs: number, waitMs: number|null, tick: number, mobs: number, fields: number, cells: number, macro: boolean}[]} */
    this.ticks = [];
    this.gc = []; // {at, ms} — паузы сборщика по часам performance.now
    this.observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) push(this.gc, { at: e.startTime, ms: e.duration }, TICK_LOG.keepGc);
    });
    this.observer.observe({ entryTypes: ["gc"] });
  }

  close() {
    this.observer.disconnect();
  }

  /** @param {object} rec запись тика (at — начало шага по performance.now) */
  add(rec) {
    push(this.ticks, rec, this.keep);
  }

  /** Последние last записей (по умолчанию все). */
  last(last = this.ticks.length) {
    return last >= this.ticks.length ? this.ticks : this.ticks.slice(this.ticks.length - last);
  }

  /** Сводка поля времени: observeMs, stepMs, loopMs. */
  summary(field, last) {
    return summary(this.last(last).map((t) => t[field]));
  }

  /** Шаг без ожидания процессора; null — счётчика ожидания нет. */
  runSummary(last) {
    return summary(this.last(last).filter((t) => t.waitMs != null).map((t) => t.stepMs - t.waitMs));
  }

  /** Ожидание процессора: в скольких шагах ждали, самое долгое, всего замеров; null — счётчика нет. */
  waits(last) {
    const xs = this.last(last).filter((t) => t.waitMs != null).map((t) => t.waitMs);
    return xs.length ? { steps: xs.filter((w) => w > 0).length, maxMs: r3(Math.max(...xs)), n: xs.length } : null;
  }

  /** Пауза сборщика внутри шага, мс. */
  gcIn(t) {
    let ms = 0;
    for (const g of this.gc) ms += Math.max(0, Math.min(g.at + g.ms, t.at + t.stepMs) - Math.max(g.at, t.at));
    return ms;
  }

  /** Самые долгие шаги последних last тиков и из чего они сложились, от долгого к короткому. */
  slowest(n = 5, last) {
    return [...this.last(last)]
      .sort((a, b) => b.stepMs - a.stepMs)
      .slice(0, n)
      .map((t) => ({
        tick: t.tick,
        ms: r3(t.stepMs),
        waitMs: t.waitMs == null ? null : r3(t.waitMs),
        gcMs: r3(this.gcIn(t)),
        mobs: t.mobs,
        fields: t.fields,
        cells: t.cells,
        macro: t.macro,
      }));
  }
}
