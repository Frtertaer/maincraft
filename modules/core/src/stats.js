/**
 * Статистика для бенчмарков и отчётов: перцентили, Уэлфорд, доверительные интервалы,
 * критерии χ² и Колмогорова — Смирнова (для доказательства различий поведенческих профилей).
 */

/** Перцентиль p ∈ [0, 100] с линейной интерполяцией (тип 7, как в numpy по умолчанию). */
export function percentile(values, p) {
  const n = values.length;
  if (!n) return NaN;
  const sorted = isSorted(values) ? values : Float64Array.from(values).sort();
  if (n === 1) return sorted[0];
  const rank = (p / 100) * (n - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

function isSorted(values) {
  for (let i = 1; i < values.length; i++) if (values[i] < values[i - 1]) return false;
  return true;
}

export function summarize(values) {
  const n = values.length;
  if (!n) return { count: 0, min: NaN, max: NaN, mean: NaN, sd: NaN, p50: NaN, p95: NaN, p99: NaN };
  const sorted = Float64Array.from(values).sort();
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) sq += (sorted[i] - mean) ** 2;
  return {
    count: n,
    min: sorted[0],
    max: sorted[n - 1],
    mean,
    sd: n > 1 ? Math.sqrt(sq / (n - 1)) : 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
  };
}

/** Онлайн-среднее и дисперсия (Уэлфорд) без хранения выборки. */
export class RunningStats {
  constructor() {
    this.n = 0;
    this.mean = 0;
    this.m2 = 0;
    this.min = Infinity;
    this.max = -Infinity;
  }

  push(x) {
    this.n++;
    const d = x - this.mean;
    this.mean += d / this.n;
    this.m2 += d * (x - this.mean);
    if (x < this.min) this.min = x;
    if (x > this.max) this.max = x;
  }

  get variance() {
    return this.n > 1 ? this.m2 / (this.n - 1) : 0;
  }

  get sd() {
    return Math.sqrt(this.variance);
  }
}

/** Доверительный интервал Уилсона для доли успехов (95% при z = 1.96). */
export function wilson(successes, n, z = 1.959964) {
  if (n === 0) return { p: NaN, lo: NaN, hi: NaN };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

/** ln Γ(x), аппроксимация Ланцоша (g = 7). */
export function gammaln(x) {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - gammaln(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Регуляризованная верхняя неполная гамма-функция Q(a, x). */
export function gammaQ(a, x) {
  if (x <= 0) return 1;
  const lnPre = -x + a * Math.log(x) - gammaln(a);
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 0; n < 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return 1 - sum * Math.exp(lnPre);
  }
  // Цепная дробь (метод Лентца).
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(lnPre) * h;
}

export const chiSquarePValue = (stat, df) => gammaQ(df / 2, stat / 2);

/**
 * χ²-критерий однородности для двух векторов частот одной категориальной переменной.
 * Категории с нулевой суммой отбрасываются. Возвращает статистику, степени свободы и p-value.
 */
export function chiSquareHomogeneity(countsA, countsB) {
  if (countsA.length !== countsB.length) throw new RangeError("векторы частот разной длины");
  const na = countsA.reduce((s, x) => s + x, 0);
  const nb = countsB.reduce((s, x) => s + x, 0);
  const total = na + nb;
  let stat = 0;
  let k = 0;
  for (let i = 0; i < countsA.length; i++) {
    const col = countsA[i] + countsB[i];
    if (col === 0) continue;
    k++;
    const ea = (na * col) / total;
    const eb = (nb * col) / total;
    stat += (countsA[i] - ea) ** 2 / ea + (countsB[i] - eb) ** 2 / eb;
  }
  const df = Math.max(1, k - 1);
  return { stat, df, p: chiSquarePValue(stat, df) };
}

/** Двухвыборочный критерий Колмогорова — Смирнова (асимптотическое p-value). */
export function ksTwoSample(a, b) {
  const xa = Float64Array.from(a).sort();
  const xb = Float64Array.from(b).sort();
  const n = xa.length;
  const m = xb.length;
  if (!n || !m) return { d: NaN, p: NaN };
  let i = 0;
  let j = 0;
  let d = 0;
  while (i < n && j < m) {
    const v = Math.min(xa[i], xb[j]);
    while (i < n && xa[i] <= v) i++;
    while (j < m && xb[j] <= v) j++;
    d = Math.max(d, Math.abs(i / n - j / m));
  }
  const en = Math.sqrt((n * m) / (n + m));
  const lambda = (en + 0.12 + 0.11 / en) * d;
  return { d, p: kolmogorovQ(lambda) };
}

function kolmogorovQ(lambda) {
  if (lambda < 1e-6) return 1;
  let sum = 0;
  let sign = 1;
  for (let j = 1; j <= 100; j++) {
    const term = sign * Math.exp(-2 * j * j * lambda * lambda);
    sum += term;
    if (Math.abs(term) < 1e-12) break;
    sign = -sign;
  }
  return Math.min(1, Math.max(0, 2 * sum));
}

/** Гистограмма с фиксированными корзинами [lo, hi), значения вне диапазона — в крайние корзины. */
export class Histogram {
  constructor(lo, hi, bins) {
    this.lo = lo;
    this.hi = hi;
    this.bins = new Uint32Array(bins);
    this.count = 0;
  }

  push(x) {
    const k = this.bins.length;
    let i = Math.floor(((x - this.lo) / (this.hi - this.lo)) * k);
    if (i < 0) i = 0;
    else if (i >= k) i = k - 1;
    this.bins[i]++;
    this.count++;
  }
}
