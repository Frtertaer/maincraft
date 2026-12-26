/**
 * Срез рельефа от плагина Paper (control.director op "terrain", TerrainSlice.java) → карта Директора 2.5D.
 *
 * Срез — прямоугольник w × d столбцов с углом (x0, z0) в блоках мира: класс клетки (пол, вода, лава, стена,
 * неизвестно) и уровень пола, связанный со стримером обходом «как ходит моб». Карта Директора плоская: столб высоты
 * h над полом. Здесь пол клетки сравнивается с самым низким полом соседей (3 × 3): ровное место и склон по блоку —
 * h 0–1 (ступень), край обрыва и столб стримера — h ≥ 2 (стена для пешего, паук перелезает до 6). Стены и
 * незагруженные чанки — SOLID. Высота сущности над «местной землёй» (тот же минимум соседей) и есть её y для
 * Директора: стример на столбе в 3 блока — y 3, ближний бой его не достаёт.
 *
 * Координаты карты: клетка (gx, gz) = блок (x0 + gx, z0 + gz); x карты = x мира − x0 (дробная часть сохраняется).
 * Модуль без зависимостей от Node: работает и в браузере (atob).
 */
import { Grid, SOLID, WATER, LAVA } from "../src/grid.js";

export const CELL = Object.freeze({ floor: 0, water: 1, lava: 2, wall: 3, unknown: 4 });
export const SLICE_LIMITS = Object.freeze({ minSide: 8, maxSide: 128 });
const NO_FLOOR = -32768;

function fromBase64(s) {
  const bin = globalThis.atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const isInt = (v) => Number.isInteger(v) && Math.abs(v) <= 30_000_000;

/**
 * Проверка и разбор data из ack среза.
 * @returns {{x0: number, z0: number, w: number, d: number, refY: number, reached: number, cls: Uint8Array, dy: Int8Array}}
 */
export function decodeSlice(data) {
  if (!data || typeof data !== "object") throw new Error("срез: нет данных");
  const { x0, z0, w, d, y } = data;
  if (![x0, z0, w, d, y].every(isInt)) throw new Error("срез: x0, z0, w, d, y — целые");
  if (w < SLICE_LIMITS.minSide || d < SLICE_LIMITS.minSide || w > SLICE_LIMITS.maxSide || d > SLICE_LIMITS.maxSide) throw new Error(`срез: размер ${w}×${d}`);
  if (typeof data.cls !== "string" || typeof data.dy !== "string") throw new Error("срез: cls и dy — base64");
  const cls = fromBase64(data.cls);
  const dyRaw = fromBase64(data.dy);
  if (cls.length !== w * d || dyRaw.length !== w * d) throw new Error(`срез: ${cls.length}/${dyRaw.length} клеток вместо ${w * d}`);
  for (let i = 0; i < cls.length; i++) if (cls[i] > CELL.unknown) throw new Error(`срез: класс ${cls[i]}`);
  return { x0, z0, w, d, refY: y, reached: Number.isInteger(data.reached) ? data.reached : -1, cls, dy: new Int8Array(dyRaw.buffer, dyRaw.byteOffset, dyRaw.length) };
}

export class LiveTerrain {
  /** @param {ReturnType<typeof decodeSlice>} slice */
  constructor(slice) {
    this.x0 = slice.x0;
    this.z0 = slice.z0;
    this.w = slice.w;
    this.d = slice.d;
    this.grid = new Grid(slice.w, slice.d);
    this.floor = new Int16Array(slice.w * slice.d);
    this.ground = new Int16Array(slice.w * slice.d);
    this.updates = 0;
    this.unchanged = 0; // освежения без изменений: версия карты не росла, поля путей не строились заново
    this.load(slice);
  }

  static fromData(data) {
    return new LiveTerrain(decodeSlice(data));
  }

  /** Тот же прямоугольник мира: срез можно залить в эту же карту (версия карты растёт). */
  sameArea(slice) {
    return slice.x0 === this.x0 && slice.z0 === this.z0 && slice.w === this.w && slice.d === this.d;
  }

  /** Залить срез того же прямоугольника. @returns {boolean} изменилась ли карта */
  update(slice) {
    if (!this.sameArea(slice)) throw new Error("LiveTerrain.update: другой прямоугольник");
    const changed = this.load(slice);
    this.updates++;
    if (!changed) this.unchanged++;
    return changed;
  }

  /**
   * Залить срез в карту. Версия карты (ключ кеша полей путей и цен клеток) растёт, только если клетки карты
   * изменились: срез освежается раз в refreshMs и без изменений, и тогда поля путей не строятся заново.
   * @returns {boolean} изменилась ли карта
   */
  load(slice) {
    const { w, d } = this;
    const g = this.grid;
    const floor = this.floor;
    this.refY = slice.refY;
    this.reached = 0;
    for (let i = 0; i < w * d; i++) {
      const c = slice.cls[i];
      floor[i] = c === CELL.wall || c === CELL.unknown ? NO_FLOOR : slice.refY + slice.dy[i];
      if (floor[i] !== NO_FLOOR) this.reached++;
    }
    let changed = false;
    for (let cz = 0; cz < d; cz++) {
      for (let cx = 0; cx < w; cx++) {
        const i = cz * w + cx;
        let h = SOLID;
        let liquid = 0;
        if (floor[i] === NO_FLOOR) this.ground[i] = NO_FLOOR;
        else {
          let low = floor[i];
          for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              const x = cx + dx;
              const z = cz + dz;
              if (x < 0 || z < 0 || x >= w || z >= d) continue;
              const f = floor[z * w + x];
              if (f !== NO_FLOOR && f < low) low = f;
            }
          }
          this.ground[i] = low;
          h = Math.min(SOLID - 1, floor[i] - low);
          const c = slice.cls[i];
          liquid = c === CELL.water ? WATER : c === CELL.lava ? LAVA : 0;
        }
        // живые мобы блоки не ломают: всё, что есть, — местность (fixed = h)
        if (g.h[i] !== h || g.fixed[i] !== h || g.liquid[i] !== liquid || g.window[i] !== 0) {
          g.h[i] = h;
          g.fixed[i] = h;
          g.liquid[i] = liquid;
          g.window[i] = 0;
          changed = true;
        }
      }
    }
    if (changed) g.version++;
    return changed;
  }

  /** Клетка карты под точкой мира (x, z) или −1. */
  cellAt(x, z) {
    return this.grid.cellAt(x - this.x0, z - this.z0);
  }

  inside(x, z, margin = 0) {
    return x >= this.x0 + margin && z >= this.z0 + margin && x < this.x0 + this.w - margin && z < this.z0 + this.d - margin;
  }

  /** Центр среза в блоках мира. */
  center() {
    return { x: this.x0 + this.w / 2, z: this.z0 + this.d / 2 };
  }

  /** Абсолютный пол клетки или null (стена, неизвестно). */
  floorOf(i) {
    return i < 0 || this.floor[i] === NO_FLOOR ? null : this.floor[i];
  }

  /** Местная земля под точкой мира: самый низкий пол клеток 3 × 3 вокруг; вне карты или в стене — уровень стримера. */
  groundAt(x, z) {
    const i = this.cellAt(x, z);
    if (i < 0 || this.ground[i] === NO_FLOOR) return this.refY;
    return this.ground[i];
  }

  /** Высота над местной землёй (y Директора), не меньше 0. */
  relY(x, y, z) {
    return Math.max(0, y - this.groundAt(x, z));
  }

  /** Обратно: точка карты (x, z) и высота над местной землёй → абсолютный y мира. */
  absY(mx, mz, ry = 0) {
    return this.groundAt(this.x0 + mx, this.z0 + mz) + (ry || 0);
  }
}
