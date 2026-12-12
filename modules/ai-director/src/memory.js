/**
 * Сенсорная память микро-мозгов и общая карта памяти (Memory Map) ИИ-Директора (Система B).
 *
 * Мозг моба не знает, где игрок: он видит его (дальность follow_range вида × senseBoost личности, линия
 * видимости от глаз до глаз или до корпуса) или слышит шум (шаги, бег, лук, удар, установка блока, взрыв —
 * в радиусе шума × senseBoost). Память хранит последнюю точку, скорость и направление взгляда игрока,
 * уверенность падает экспоненциально: зрение τ = 100 тиков, слух 40, донесение отряда 80.
 *
 * Memory Map — общая для всех мобов сетка 4×4 блока: «жар» (где игрока видели и слышали, затухает за
 * минуту) и «опасность» (где гибли мобы, затухает за несколько минут). Мозги ищут игрока по жару,
 * макро-директор обходит опасные клетки при выборе места появления.
 */
import { FOLLOW_RANGE, eyeHeight } from "./mobs.js";

export const SENSE = Object.freeze({
  sightTau: 100,
  hearTau: 40,
  sharedTau: 80,
  /** Задержка донесения внутри отряда, тиков. */
  shareDelay: 10,
  /** Порог уверенности «цель известна». */
  knownMin: 0.05,
});

/** Высота глаз игрока для проверки видимости. */
const PLAYER_EYE = 1.62;

export class SensoryMemory {
  constructor() {
    this.tick = -1e9;
    this.tau = SENSE.sightTau;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vx = 0;
    this.vz = 0;
    this.facing = 0;
    this.source = null;
    this.seen = false;
    this.seenTicks = 0;
    this.lastSeenTick = -1e9;
    this.lostAt = -1e9;
  }

  confidence(now) {
    return Math.exp(-(now - this.tick) / this.tau);
  }

  known(now) {
    return this.confidence(now) >= SENSE.knownMin;
  }

  /** Увидел игрока в момент now. */
  sight(now, x, y, z, vx, vz, facing) {
    this.tick = now;
    this.tau = SENSE.sightTau;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = vx;
    this.vz = vz;
    this.facing = facing;
    this.source = "sight";
    this.seen = true;
    this.seenTicks++;
    this.lastSeenTick = now;
  }

  /** Услышал шум в точке (x, z): высота и скорость неизвестны, берём прежние. */
  sound(now, x, z) {
    if (now - this.tick < 2 && this.source === "sight") return false;
    this.tick = now;
    this.tau = SENSE.hearTau;
    this.x = x;
    this.z = z;
    this.vx = 0;
    this.vz = 0;
    this.source = "hearing";
    return true;
  }

  /** Донесение (отряд, зов стаи): берётся, если свежее собственной памяти. */
  adopt(other, now, tau = SENSE.sharedTau) {
    if (other.tick <= this.tick) return false;
    this.tick = other.tick;
    this.tau = tau;
    this.x = other.x;
    this.y = other.y;
    this.z = other.z;
    this.vx = other.vx;
    this.vz = other.vz;
    this.facing = other.facing;
    this.source = "shared";
    return true;
  }

  copyFrom(o) {
    this.tick = o.tick;
    this.tau = o.tau;
    this.x = o.x;
    this.y = o.y;
    this.z = o.z;
    this.vx = o.vx;
    this.vz = o.vz;
    this.facing = o.facing;
    this.source = o.source;
    this.lastSeenTick = o.lastSeenTick;
  }
}

/**
 * Органы чувств моба за один тик: зрение, иначе слух. Возвращает "sight" | "hearing" | null.
 * @param {SensoryMemory} mem
 * @param {object} mob моб мира (x, y, z, kind)
 * @param {object} bot игрок (x, y, z, vx, vz, facing, alive) — читается только здесь
 * @param {import("./grid.js").Grid} grid
 * @param {number} now
 * @param {number} boost множитель дальности чувств (PersonaState.senseBoost)
 * @param {object[]} noises шумы тика {x, z, radius}
 */
export function sense(mem, mob, bot, grid, now, boost, noises) {
  const wasSeen = mem.seen;
  mem.seen = false;
  if (bot.alive) {
    const range = FOLLOW_RANGE[mob.kind] * boost;
    const dx = bot.x - mob.x;
    const dz = bot.z - mob.z;
    const d2 = dx * dx + dz * dz + (bot.y - mob.y) * (bot.y - mob.y);
    if (d2 <= range * range) {
      const ey = mob.y + eyeHeight(mob.kind);
      if (grid.los(mob.x, ey, mob.z, bot.x, bot.y + PLAYER_EYE, bot.z) || grid.los(mob.x, ey, mob.z, bot.x, bot.y + 0.9, bot.z)) {
        mem.sight(now, bot.x, bot.y, bot.z, bot.vx, bot.vz, bot.facing);
        return "sight";
      }
    }
  }
  mem.seenTicks = 0;
  if (wasSeen) mem.lostAt = now;
  for (const n of noises) {
    const r = n.radius * boost;
    const dx = n.x - mob.x;
    const dz = n.z - mob.z;
    if (dx * dx + dz * dz <= r * r) {
      if (mem.sound(now, n.x, n.z)) return "hearing";
    }
  }
  return null;
}

/** Общая карта памяти: жар (игрока видели/слышали) и опасность (гибель мобов) в клетках 4×4. */
export class MemoryMap {
  constructor(w, d, cell = 4) {
    this.cell = cell;
    this.cw = Math.ceil(w / cell);
    this.cd = Math.ceil(d / cell);
    this.heat = new Float32Array(this.cw * this.cd);
    this.danger = new Float32Array(this.cw * this.cd);
  }

  index(x, z) {
    const cx = Math.min(this.cw - 1, Math.max(0, Math.floor(x / this.cell)));
    const cz = Math.min(this.cd - 1, Math.max(0, Math.floor(z / this.cell)));
    return cz * this.cw + cx;
  }

  noteSighting(x, z, weight = 1) {
    this.heat[this.index(x, z)] += weight;
  }

  noteDanger(x, z, amount = 1) {
    this.danger[this.index(x, z)] += amount;
  }

  dangerAt(x, z) {
    return this.danger[this.index(x, z)];
  }

  heatAt(x, z) {
    return this.heat[this.index(x, z)];
  }

  /** Затухание за dt секунд: жар ×0.95/с (полураспад ≈ 14 с), опасность ×0.99/с (≈ 70 с). */
  decay(dt) {
    const kh = Math.pow(0.95, dt);
    const kd = Math.pow(0.99, dt);
    for (let i = 0; i < this.heat.length; i++) {
      this.heat[i] *= kh;
      this.danger[i] *= kd;
    }
  }

  /** Самая «горячая» клетка (центр в блоках) или null, если жара нет. */
  hottest() {
    let best = -1;
    let bv = 0.05;
    for (let i = 0; i < this.heat.length; i++) {
      if (this.heat[i] > bv) {
        bv = this.heat[i];
        best = i;
      }
    }
    if (best < 0) return null;
    const cx = best % this.cw;
    const cz = (best - cx) / this.cw;
    return { x: (cx + 0.5) * this.cell, z: (cz + 0.5) * this.cell, heat: bv };
  }

  toJSON() {
    return { cell: this.cell, cw: this.cw, cd: this.cd, heat: [...this.heat].map((v) => +v.toFixed(3)), danger: [...this.danger].map((v) => +v.toFixed(3)) };
  }
}
