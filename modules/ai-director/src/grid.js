/**
 * Мир Директора в 2.5D: клетки 1×1 блок с высотой столба, жидкостью и окнами. Линия видимости — в 3D по столбам,
 * пути — поля расстояний (алгоритм Дейкстры на корзинах, 8 соседей, цены 10/14 с множителями местности).
 *
 * h[i] — высота столба над полом: 0 — пол, 1..254 — блоки (нижние fixed[i] из них — постройка, остальные
 * поставлены и ломаются), SOLID = 255 — неразрушимая местность (скала, стволы деревьев).
 * liquid[i] — 0 нет, 1 вода, 2 лава. window[i] — стена с проёмом на высоте [1, 2): сквозь проём видно и летят
 * снаряды, пройти нельзя (паук перелезает стену вместе с окном).
 */
export const SOLID = 255;
export const WATER = 1;
export const LAVA = 2;
export const UNREACHABLE = 0xffff;

/** Профили передвижения для полей расстояний. */
export const PROFILES = Object.freeze({
  walker: { water: 4, step: 2, climb: false, swim: false, avoidWater: false },
  swimmer: { water: 1, step: 2, climb: false, swim: true, avoidWater: false },
  climber: { water: 4, step: 1, climb: true, swim: false, avoidWater: false, wide: true },
  ender: { water: 0, step: 2, climb: false, swim: false, avoidWater: true },
});

const DIRS = [
  [1, 0, 10],
  [-1, 0, 10],
  [0, 1, 10],
  [0, -1, 10],
  [1, 1, 14],
  [1, -1, 14],
  [-1, 1, 14],
  [-1, -1, 14],
];

export class Grid {
  constructor(w, d) {
    this.w = w;
    this.d = d;
    this.n = w * d;
    this.h = new Uint8Array(this.n);
    this.fixed = new Uint8Array(this.n);
    this.liquid = new Uint8Array(this.n);
    this.window = new Uint8Array(this.n);
    /** Освещённость клетки на уровне глаз, 0–15 (как уровень света Minecraft); по умолчанию день. */
    this.light = new Uint8Array(this.n).fill(15);
    this.version = 0;
  }

  idx(cx, cz) {
    return cz * this.w + cx;
  }

  inside(cx, cz) {
    return cx >= 0 && cz >= 0 && cx < this.w && cz < this.d;
  }

  cellAt(x, z) {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    return this.inside(cx, cz) ? this.idx(cx, cz) : -1;
  }

  heightAt(x, z) {
    const i = this.cellAt(x, z);
    return i < 0 ? SOLID : this.h[i];
  }

  /** Можно ли стоять в клетке на полу (без лавы, окна и столба выше ступени). */
  standable(i) {
    return i >= 0 && this.h[i] === 0 && this.liquid[i] !== LAVA && !this.window[i];
  }

  /** Сломаемых блоков сверху в клетке. */
  breakable(i) {
    const h = this.h[i];
    return h === SOLID ? 0 : h - this.fixed[i];
  }

  setTerrain(cx, cz, h) {
    const i = this.idx(cx, cz);
    this.h[i] = h;
    this.fixed[i] = h;
    this.version++;
  }

  /** Постройка (стены хижины): блоки ломаются, но считаются частью карты. */
  setStructure(cx, cz, h, { window = false } = {}) {
    const i = this.idx(cx, cz);
    this.h[i] = h;
    this.fixed[i] = 0;
    this.window[i] = window ? 1 : 0;
    this.version++;
  }

  setLiquid(cx, cz, kind) {
    this.liquid[this.idx(cx, cz)] = kind;
    this.version++;
  }

  /** Поставить блок на столб; в жидкость — засыпать её (мост). */
  placeBlock(i) {
    if (i < 0 || this.h[i] >= SOLID - 1 || this.window[i]) return false;
    if (this.liquid[i]) this.liquid[i] = 0;
    else this.h[i]++;
    this.version++;
    return true;
  }

  /** Сломать верхний блок (не местность). */
  breakBlock(i) {
    if (i < 0 || this.breakable(i) <= 0) return false;
    this.h[i]--;
    if (this.h[i] === 0) this.window[i] = 0;
    this.version++;
    return true;
  }

  /** Разрушить все ломаемые блоки столба выше пола (взрыв). Возвращает число блоков. */
  clearStack(i, upTo = SOLID) {
    if (i < 0) return 0;
    const b = this.breakable(i);
    if (b <= 0) return 0;
    const keep = Math.max(this.fixed[i], Math.min(this.h[i], this.h[i] - Math.min(b, upTo)));
    const removed = this.h[i] - keep;
    this.h[i] = keep;
    if (keep === 0) this.window[i] = 0;
    if (removed) this.version++;
    return removed;
  }

  /**
   * Линия видимости и пролёт снаряда по отрезку (ax, ay, az) → (bx, by, bz): проход по всем клеткам отрезка (DDA),
   * включая начальную и конечную. В клетке со столбом высоты h отрезок должен идти не ниже h. Окно — проём
   * в стене на высоте [1, 2): сквозь него видно и летят снаряды; ниже и выше проёма — стена.
   */
  los(ax, ay, az, bx, by, bz) {
    let cx = Math.floor(ax);
    let cz = Math.floor(az);
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const stepX = dx > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const tDx = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDz = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    let tMaxX = dx !== 0 ? (dx > 0 ? cx + 1 - ax : ax - cx) * tDx : Infinity;
    let tMaxZ = dz !== 0 ? (dz > 0 ? cz + 1 - az : az - cz) * tDz : Infinity;
    let t0 = 0;
    for (let guard = 0; guard < 1024; guard++) {
      if (!this.inside(cx, cz)) return false;
      const t1 = Math.min(tMaxX, tMaxZ, 1);
      const i = cz * this.w + cx;
      const h = this.h[i];
      if (h > 0) {
        const y0 = ay + dy * t0;
        const y1 = ay + dy * t1;
        const lo = y0 < y1 ? y0 : y1;
        if (lo < h) {
          if (!this.window[i]) return false;
          const hi = y0 < y1 ? y1 : y0;
          if (lo < 1 || hi >= 2) return false;
        }
      }
      if (t1 >= 1) return true;
      t0 = t1;
      if (tMaxX < tMaxZ) {
        cx += stepX;
        tMaxX += tDx;
      } else {
        cz += stepZ;
        tMaxZ += tDz;
      }
    }
    return false;
  }

  /**
   * Сколько преград между точками (для слуха): клетки отрезка, где столб выше отрезка, без начальной и конечной
   * (звук идёт и сквозь стены, но каждая глушит). Окно в стене глушит вполовину. Не больше cap.
   */
  occlusion(ax, ay, az, bx, by, bz, cap = 4) {
    let cx = Math.floor(ax);
    let cz = Math.floor(az);
    const ex = Math.floor(bx);
    const ez = Math.floor(bz);
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const stepX = dx > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const tDx = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDz = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    let tMaxX = dx !== 0 ? (dx > 0 ? cx + 1 - ax : ax - cx) * tDx : Infinity;
    let tMaxZ = dz !== 0 ? (dz > 0 ? cz + 1 - az : az - cz) * tDz : Infinity;
    let t0 = 0;
    let n = 0;
    let last = -1;
    for (let guard = 0; guard < 1024; guard++) {
      if (!this.inside(cx, cz)) return cap;
      const t1 = Math.min(tMaxX, tMaxZ, 1);
      const i = cz * this.w + cx;
      if (!(cx === ex && cz === ez) && guard > 0 && i !== last) {
        const h = this.h[i];
        if (h > 0) {
          const y0 = ay + dy * t0;
          const y1 = ay + dy * t1;
          if ((y0 < y1 ? y0 : y1) < h) {
            n += this.window[i] ? 0.5 : 1;
            if (n >= cap) return cap;
          }
        }
      }
      last = i;
      if (t1 >= 1) return n;
      t0 = t1;
      if (tMaxX < tMaxZ) {
        cx += stepX;
        tMaxX += tDx;
      } else {
        cz += stepZ;
        tMaxZ += tDz;
      }
    }
    return n;
  }

  /** Освещённость под точкой (x, z): 0–15; вне карты — 15. */
  lightAt(x, z) {
    const i = this.cellAt(x, z);
    return i < 0 ? 15 : this.light[i];
  }

  /** Стена для сужения прохода: столб от 2 блоков, окно, край карты. */
  wallAt(cx, cz) {
    if (!this.inside(cx, cz)) return true;
    const i = cz * this.w + cx;
    return this.h[i] >= 2 || this.window[i] === 1;
  }

  /** Проход шириной в 1 блок (дверь, щель): стены с двух противоположных сторон. Широкие мобы (паук) не пролезают. */
  narrow(i) {
    const cx = i % this.w;
    const cz = (i - cx) / this.w;
    return (this.wallAt(cx - 1, cz) && this.wallAt(cx + 1, cz)) || (this.wallAt(cx, cz - 1) && this.wallAt(cx, cz + 1));
  }

  /** Достижима ли клетка j из клетки i по полю f. */
  static reachable(field, i) {
    return i >= 0 && field[i] !== UNREACHABLE;
  }
}

/**
 * Поле расстояний до целей (×10 за блок) для профиля передвижения. Дейкстра на корзинах: цены рёбер ≤ 14·4.
 * @param {Grid} g
 * @param {number[]} goals индексы клеток-целей (могут быть непроходимыми: цель — стоять рядом с ними)
 * @param {object} profile PROFILES.*
 * @param {Uint16Array|null} [out] массив для результата (переиспользование), длины g.n
 * @returns {Uint16Array}
 */
export function flowField(g, goals, profile, out = null) {
  const w = g.w;
  const dd = g.d;
  const cost = costArray(g, profile);
  const dist = out && out.length === g.n ? out.fill(UNREACHABLE) : new Uint16Array(g.n).fill(UNREACHABLE);
  const B = 64;
  const buckets = Array.from({ length: B }, () => []);
  let pending = 0;
  for (const i of goals) {
    if (i < 0) continue;
    dist[i] = 0;
    buckets[0].push(i);
    pending++;
  }
  let cur = 0;
  while (pending > 0) {
    const bucket = buckets[cur % B];
    if (!bucket.length) {
      cur++;
      continue;
    }
    const i = bucket.pop();
    pending--;
    const di = dist[i];
    if (di !== cur) continue;
    const cx = i % w;
    const cz = (i - cx) / w;
    for (let k = 0; k < 8; k++) {
      const ox = DX[k];
      const oz = DZ[k];
      const nx = cx + ox;
      const nz = cz + oz;
      if (nx < 0 || nz < 0 || nx >= w || nz >= dd) continue;
      const j = i + oz * w + ox;
      const c = cost[j];
      if (c === 0) continue;
      if (k >= 4 && (cost[i + ox] === 0 || cost[i + oz * w] === 0)) continue;
      const nd = di + DW[k] * c;
      if (nd < dist[j] && nd < UNREACHABLE) {
        dist[j] = nd;
        buckets[nd % B].push(j);
        pending++;
      }
    }
  }
  return dist;
}

const DX = Int8Array.from(DIRS, (d) => d[0]);
const DZ = Int8Array.from(DIRS, (d) => d[1]);
const DW = Uint8Array.from(DIRS, (d) => d[2]);
const COSTS = new WeakMap(); // Grid → Map(профиль → {version, arr})

/** Цены клеток профиля (moveCost для всех клеток), кеш по версии сетки. */
export function costArray(g, profile) {
  let m = COSTS.get(g);
  if (!m) {
    m = new Map();
    COSTS.set(g, m);
  }
  let e = m.get(profile);
  if (!e || e.version !== g.version) {
    const arr = e && e.arr.length === g.n ? e.arr : new Uint8Array(g.n);
    for (let i = 0; i < g.n; i++) arr[i] = moveCost(g, i, profile);
    e = { version: g.version, arr };
    m.set(profile, e);
  }
  return e.arr;
}

/** Множитель цены клетки для профиля, 0 — непроходима. */
export function moveCost(g, i, p) {
  if (g.window[i]) return p.climb ? 3 : 0;
  const liq = g.liquid[i];
  if (liq === LAVA) return 0;
  const h = g.h[i];
  if (h === SOLID) return 0;
  if (h > 0) {
    if (p.climb && h <= 6) return 3;
    if (h === 1) return p.step;
    return 0;
  }
  if (p.wide && g.narrow(i)) return 0;
  if (liq === WATER) {
    if (p.avoidWater) return 0;
    return p.water;
  }
  return 1;
}

/** Кеш полей: ключ — профиль, цель и версия сетки; LRU. */
export class FlowCache {
  constructor(grid, size = 24) {
    this.grid = grid;
    this.size = size;
    this.map = new Map();
    this.builds = 0;
  }

  get(profileName, goals) {
    const key = `${profileName}|${goals.join(",")}|${this.grid.version}`;
    let f = this.map.get(key);
    if (f) {
      this.map.delete(key);
      this.map.set(key, f);
      return f;
    }
    f = flowField(this.grid, goals, PROFILES[profileName]);
    this.builds++;
    this.map.set(key, f);
    while (this.map.size > this.size) this.map.delete(this.map.keys().next().value);
    return f;
  }
}

/**
 * Направление шага по полю: к соседней клетке с наименьшим расстоянием (диагональ — только без среза угла).
 * @returns {{x: number, z: number} | null} единичный вектор или null (тупик / цель достигнута)
 */
export function stepAlong(g, field, x, z, profile) {
  const i = g.cellAt(x, z);
  if (i < 0) return null;
  const cx = i % g.w;
  const cz = (i - cx) / g.w;
  let best = field[i];
  let bx = 0;
  let bz = 0;
  for (const [ox, oz] of DIRS) {
    const nx = cx + ox;
    const nz = cz + oz;
    if (!g.inside(nx, nz)) continue;
    const j = g.idx(nx, nz);
    if (field[j] >= best) continue;
    if (moveCost(g, j, profile) === 0) continue;
    if (ox !== 0 && oz !== 0 && (moveCost(g, g.idx(cx + ox, cz), profile) === 0 || moveCost(g, g.idx(cx, cz + oz), profile) === 0)) continue;
    best = field[j];
    bx = nx + 0.5 - x;
    bz = nz + 0.5 - z;
  }
  const len = Math.hypot(bx, bz);
  if (len < 1e-6) return null;
  return { x: bx / len, z: bz / len };
}
