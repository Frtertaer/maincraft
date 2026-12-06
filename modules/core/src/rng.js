/**
 * Детерминированный генератор случайных чисел (sfc32) с сидированием от строк и чисел.
 * Один и тот же seed даёт одну и ту же последовательность в Node и в браузере (V8):
 * используются только целочисленные операции Math.imul / >>> 0.
 */

/** cyrb128: 128-битный хеш строки → четыре uint32 для инициализации sfc32. */
export function hashSeed(...parts) {
  const str = parts.map((p) => String(p)).join("␟");
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class Rng {
  /** @param {string|number|number[]} seed строка, число или готовое состояние [a,b,c,d] */
  constructor(seed = 0) {
    const s = Array.isArray(seed) && seed.length === 4 ? seed : hashSeed(seed);
    this.a = s[0] >>> 0;
    this.b = s[1] >>> 0;
    this.c = s[2] >>> 0;
    this.d = s[3] >>> 0;
    this._spare = null;
    // Разогрев: первые выходы sfc32 коррелируют с сидом.
    for (let i = 0; i < 12; i++) this.nextU32();
  }

  nextU32() {
    let t = (this.a + this.b) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.d = (this.d + 1) | 0;
    t = (t + this.d) | 0;
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Равномерно [0, 1). */
  float() {
    return this.nextU32() / 4294967296;
  }

  /** Равномерно [lo, hi). */
  range(lo, hi) {
    return lo + (hi - lo) * this.float();
  }

  /** Целое из [lo, hi] включительно, без смещения по модулю. */
  int(lo, hi) {
    const span = hi - lo + 1;
    if (span <= 0) throw new RangeError(`int(${lo}, ${hi}): пустой диапазон`);
    const limit = 4294967296 - (4294967296 % span);
    let x;
    do x = this.nextU32();
    while (x >= limit);
    return lo + (x % span);
  }

  chance(p) {
    return this.float() < p;
  }

  pick(arr) {
    if (!arr.length) throw new RangeError("pick из пустого массива");
    return arr[this.int(0, arr.length - 1)];
  }

  /** Взвешенный выбор: weights[i] ≥ 0. Возвращает индекс. */
  weighted(weights) {
    let total = 0;
    for (const w of weights) total += w > 0 ? w : 0;
    if (total <= 0) return this.int(0, weights.length - 1);
    let r = this.float() * total;
    for (let i = 0; i < weights.length; i++) {
      const w = weights[i] > 0 ? weights[i] : 0;
      if (r < w) return i;
      r -= w;
    }
    return weights.length - 1;
  }

  /** Нормальное распределение (Бокс — Мюллер). */
  gaussian(mean = 0, sd = 1) {
    if (this._spare !== null) {
      const s = this._spare;
      this._spare = null;
      return mean + sd * s;
    }
    let u = 0;
    while (u === 0) u = this.float();
    const v = this.float();
    const r = Math.sqrt(-2 * Math.log(u));
    this._spare = r * Math.sin(2 * Math.PI * v);
    return mean + sd * r * Math.cos(2 * Math.PI * v);
  }

  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  /** Независимый поток, детерминированно производный от текущего состояния и метки. */
  fork(label = "") {
    return new Rng(hashSeed(this.a, this.b, this.c, this.d, label));
  }

  state() {
    return [this.a, this.b, this.c, this.d];
  }
}

/** Удобный конструктор: rngFor(seed, "warden", entityId) — поток для конкретной сущности. */
export function rngFor(...parts) {
  return new Rng(hashSeed(...parts));
}
