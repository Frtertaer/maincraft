/**
 * Utility AI микро-мозга: действие — набор соображений (вход 0..1 → кривая отклика 0..1), оценка действия —
 * произведение соображений с поправкой на их число (компенсация Дейва Марка: без неё действия с большим
 * числом соображений всегда проигрывали бы). Итог умножается на вес действия из PersonaState (личность,
 * эмоции, намерение) и на бонус инерции текущего действия. Выбор — максимум или, если передан генератор
 * случайных чисел, случайный (с весом оценки) среди почти равных лучшему: оценка не ниже (1 − margin) × максимум.
 * Так одинаковые мобы в одинаковой обстановке ведут себя не по шаблону, а случайность остаётся воспроизводимой
 * (генератор с сидом).
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);

/** Кривые отклика: функции [0, 1] → [0, 1]. */
export const CURVES = Object.freeze({
  /** m·x + b */
  linear: (m = 1, b = 0) => (x) => clamp01(m * x + b),
  /** x^k (k < 1 — выпуклая, k > 1 — вогнутая) */
  power: (k = 2) => (x) => clamp01(Math.pow(clamp01(x), k)),
  /** логистическая с крутизной k и серединой x0 */
  logistic: (k = 10, x0 = 0.5) => (x) => clamp01(1 / (1 + Math.exp(-k * (x - x0)))),
  /** 1 − x */
  inverse: () => (x) => clamp01(1 - x),
  /** колокол с центром c и полушириной w */
  bell: (c = 0.5, w = 0.25) => (x) => clamp01(Math.exp(-((x - c) * (x - c)) / (2 * w * w))),
  /** ступень: 1 при x ≥ t, иначе lo */
  step: (t = 0.5, lo = 0) => (x) => (x >= t ? 1 : lo),
  identity: () => (x) => clamp01(x),
});

/**
 * Соображение: имя, вход (ctx → число), нормировка входа [lo, hi] → [0, 1] и кривая.
 * @param {string} name
 * @param {(ctx: object) => number} input
 * @param {(x: number) => number} [curve]
 * @param {[number, number]} [range]
 */
export function consideration(name, input, curve = CURVES.identity(), range = [0, 1]) {
  const [lo, hi] = range;
  const span = hi - lo || 1;
  return Object.freeze({ name, input, curve, lo, span });
}

/** Действие Utility AI: имя, соображения и множитель масштаба (базовая важность). */
export function utilityAction(name, considerations, scale = 1) {
  return Object.freeze({ name, considerations: Object.freeze(considerations), scale });
}

/** Оценка действия в [0, scale]: произведение откликов с компенсацией за число соображений. */
export function scoreAction(action, ctx) {
  const cs = action.considerations;
  const n = cs.length;
  if (n === 0) return action.scale;
  const mod = 1 - 1 / n;
  let s = 1;
  for (let i = 0; i < n; i++) {
    const c = cs[i];
    let v = c.curve(clamp01((c.input(ctx) - c.lo) / c.span));
    v = clamp01(v + (1 - v) * mod * v);
    s *= v;
    if (s === 0) break;
  }
  return s * action.scale;
}

export class UtilityReasoner {
  /**
   * @param {object[]} actions utilityAction(...)
   * @param {object} [o]
   * @param {number} [o.inertia] бонус текущему действию (множитель 1 + inertia)
   */
  constructor(actions, { inertia = 0.1 } = {}) {
    this.actions = actions;
    this.inertia = inertia;
    this.scores = new Float64Array(actions.length);
  }

  /**
   * Выбор действия.
   * @param {object} ctx контекст для соображений
   * @param {object} weights множители действий (PersonaState.weights)
   * @param {string|null} current текущее действие
   * @param {import("../../core/src/rng.js").Rng|null} [rng] генератор для выбора среди лучших (нет — максимум)
   * @param {number} [margin] доля от максимума: кандидаты с оценкой ≥ (1 − margin) × максимум
   * @returns {string} имя выбранного действия
   */
  choose(ctx, weights, current, rng = null, margin = 0) {
    let best = 0;
    let bv = -1;
    for (let i = 0; i < this.actions.length; i++) {
      const a = this.actions[i];
      let s = scoreAction(a, ctx) * (weights?.[a.name] ?? 1);
      if (a.name === current) s *= 1 + this.inertia;
      this.scores[i] = s;
      if (s > bv) {
        bv = s;
        best = i;
      }
    }
    if (rng && margin > 0 && bv > 0) {
      const floor = bv * (1 - margin);
      let total = 0;
      let n = 0;
      for (let i = 0; i < this.actions.length; i++) {
        if (this.scores[i] >= floor) {
          total += this.scores[i];
          n++;
        }
      }
      if (n > 1) {
        let r = rng.float() * total;
        for (let i = 0; i < this.actions.length; i++) {
          if (this.scores[i] < floor) continue;
          r -= this.scores[i];
          if (r <= 0) return this.actions[i].name;
        }
      }
    }
    return this.actions[best].name;
  }

  /** Оценки последнего выбора по именам (для отладки и тестов). */
  lastScores() {
    const o = {};
    this.actions.forEach((a, i) => (o[a.name] = this.scores[i]));
    return o;
  }
}
