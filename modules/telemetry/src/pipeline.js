/**
 * Примитивы рендер-пайплайна 20 Гц → 60 Гц:
 *  - RafBatcher — копит обновления и применяет их один раз за кадр (а не на каждое сообщение);
 *  - снапшоты сущностей в Float32Array (передаются из Web Worker как transferable, без JSON);
 *  - Interpolator — плавная картинка на 60 Гц между двумя последними тиками 20 Гц, без аллокаций в кадре.
 */

/**
 * Батчер обновлений: put(key, value) — побеждает последнее значение по ключу (статусы),
 * append(item) — накопление по порядку (ленты событий). apply(keyed, list) вызывается раз за кадр.
 *
 * maxList ограничивает память, когда кадры не идут (окно свёрнуто, вкладка скрыта — rAF стоит):
 * хранятся как минимум последние maxList элементов (не больше 2·maxList), старые отбрасываются
 * пачкой, поэтому append остаётся O(1) в среднем. Ставьте его равным тому, что UI всё равно держит.
 */
export class RafBatcher {
  constructor(apply, { schedule = (cb) => requestAnimationFrame(cb), maxList = Infinity } = {}) {
    if (!(maxList >= 1)) throw new RangeError("maxList должен быть ≥ 1");
    this.apply = apply;
    this.schedule = schedule;
    this.maxList = maxList;
    this.dropped = 0;
    this.keyed = new Map();
    this.spareKeyed = new Map();
    this.list = [];
    this.spareList = [];
    this.pending = false;
    this.flushes = 0;
    this.items = 0;
    this.run = () => this.flush();
  }

  put(key, value) {
    this.keyed.set(key, value);
    this.items++;
    this.arm();
  }

  append(item) {
    this.list.push(item);
    this.items++;
    if (this.list.length >= this.maxList * 2) {
      const drop = this.list.length - this.maxList;
      this.list.splice(0, drop);
      this.dropped += drop;
    }
    this.arm();
  }

  arm() {
    if (this.pending) return;
    this.pending = true;
    this.schedule(this.run);
  }

  flush() {
    this.pending = false;
    if (!this.keyed.size && !this.list.length) return;
    // Меняем буферы местами: обработчик получает стабильные коллекции, новые события копятся в запасные.
    const keyed = this.keyed;
    const list = this.list;
    this.keyed = this.spareKeyed;
    this.list = this.spareList;
    this.flushes++;
    try {
      this.apply(keyed, list);
    } finally {
      keyed.clear();
      list.length = 0;
      this.spareKeyed = keyed;
      this.spareList = list;
    }
  }
}

/** Поля сущности в снапшоте. */
export const SNAPSHOT_STRIDE = 8;
const F_ID = 0;
const F_TYPE = 1;
const F_X = 2;
const F_Y = 3;
const F_Z = 4;
const F_YAW = 5;
const F_HP = 6;
const F_FLAGS = 7;
const HEADER = 2;

/**
 * Упаковать сущности тика: [tick, count, (id, type, x, y, z, yaw, hp, flags) × count].
 * @param {number} tick
 * @param {Array<{id:number,type:number,x:number,y:number,z:number,yaw:number,hp:number,flags:number}>} entities
 * @param {Float32Array} [out] переиспользуемый буфер достаточного размера
 */
export function encodeSnapshot(tick, entities, out) {
  const need = HEADER + entities.length * SNAPSHOT_STRIDE;
  const buf = out && out.length >= need ? out : new Float32Array(need);
  buf[0] = tick;
  buf[1] = entities.length;
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    const o = HEADER + i * SNAPSHOT_STRIDE;
    buf[o + F_ID] = e.id;
    buf[o + F_TYPE] = e.type ?? 0;
    buf[o + F_X] = e.x;
    buf[o + F_Y] = e.y;
    buf[o + F_Z] = e.z;
    buf[o + F_YAW] = e.yaw ?? 0;
    buf[o + F_HP] = e.hp ?? 0;
    buf[o + F_FLAGS] = e.flags ?? 0;
  }
  return buf;
}

export function decodeSnapshot(buf) {
  const count = buf[1];
  const entities = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = HEADER + i * SNAPSHOT_STRIDE;
    entities[i] = {
      id: buf[o + F_ID],
      type: buf[o + F_TYPE],
      x: buf[o + F_X],
      y: buf[o + F_Y],
      z: buf[o + F_Z],
      yaw: buf[o + F_YAW],
      hp: buf[o + F_HP],
      flags: buf[o + F_FLAGS],
    };
  }
  return { tick: buf[0], entities };
}

/**
 * Интерполятор: хранит два последних снапшота и выдаёт состояние «тик − 1 + alpha».
 * sample() пишет результат в переиспользуемый Float32Array той же раскладки — без аллокаций в кадре.
 */
export class Interpolator {
  constructor(maxEntities = 256) {
    this.prev = new Float32Array(HEADER + maxEntities * SNAPSHOT_STRIDE);
    this.curr = new Float32Array(HEADER + maxEntities * SNAPSHOT_STRIDE);
    this.out = new Float32Array(HEADER + maxEntities * SNAPSHOT_STRIDE);
    this.prevIndex = new Map();
    this.currIndex = new Map();
    this.hasPrev = false;
    this.hasCurr = false;
    this.maxEntities = maxEntities;
  }

  push(snapshot) {
    const count = Math.min(snapshot[1], this.maxEntities);
    // curr → prev (меняем местами массивы и индексы, данные не копируем лишний раз)
    const t = this.prev;
    this.prev = this.curr;
    this.curr = t;
    const ti = this.prevIndex;
    this.prevIndex = this.currIndex;
    this.currIndex = ti;
    this.hasPrev = this.hasCurr;
    const n = HEADER + count * SNAPSHOT_STRIDE;
    this.curr.set(snapshot.subarray(0, n));
    this.curr[1] = count;
    this.currIndex.clear();
    for (let i = 0; i < count; i++) this.currIndex.set(this.curr[HEADER + i * SNAPSHOT_STRIDE + F_ID], i);
    this.hasCurr = true;
  }

  /** Забыть историю: следующий снапшот показывается как есть, без интерполяции (новая сцена, телепорт). */
  reset() {
    this.hasPrev = false;
    this.hasCurr = false;
  }

  /** alpha ∈ [0, 1]: доля пути от предыдущего тика к текущему. */
  sample(alpha) {
    const out = this.out;
    if (!this.hasCurr) {
      out[1] = 0;
      return out;
    }
    const count = this.curr[1];
    out[0] = this.curr[0] - 1 + alpha;
    out[1] = count;
    const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    for (let i = 0; i < count; i++) {
      const o = HEADER + i * SNAPSHOT_STRIDE;
      for (let f = 0; f < SNAPSHOT_STRIDE; f++) out[o + f] = this.curr[o + f];
      if (!this.hasPrev) continue;
      const j = this.prevIndex.get(this.curr[o + F_ID]);
      if (j === undefined) continue;
      const p = HEADER + j * SNAPSHOT_STRIDE;
      out[o + F_X] = this.prev[p + F_X] + (this.curr[o + F_X] - this.prev[p + F_X]) * a;
      out[o + F_Y] = this.prev[p + F_Y] + (this.curr[o + F_Y] - this.prev[p + F_Y]) * a;
      out[o + F_Z] = this.prev[p + F_Z] + (this.curr[o + F_Z] - this.prev[p + F_Z]) * a;
      out[o + F_YAW] = lerpAngle(this.prev[p + F_YAW], this.curr[o + F_YAW], a);
    }
    return out;
  }
}

/** Интерполяция угла (радианы) по кратчайшей дуге. */
export function lerpAngle(a, b, t) {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  else if (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}
