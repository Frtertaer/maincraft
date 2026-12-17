/**
 * Сенсорная память микро-мозгов и общая карта памяти (Memory Map) ИИ-Директора (Система B).
 *
 * Мозг моба не знает, где игрок: он видит, слышит или чувствует его. Уверенность — число 0..1, которое копится
 * с каждой проверкой чувств и гаснет без подтверждения (зрение τ = 100 тиков, слух 40, донесение отряда 80).
 *
 * Зрение (visibility): дальность follow_range вида × senseBoost личности, линия видимости от глаз до глаз или до
 * корпуса и конус взгляда: широкий вблизи (полуугол ≈ 132° до 3 блоков), узкий вдали (≈ 31° от 16 блоков),
 * на краю конуса (периферия) набор втрое медленнее. Скорость набора падает с расстоянием, в темноте (свет 0 —
 * ×0.2), у крадущегося игрока (×0.45), у невидимого (×0.15) и у неподвижного (×0.8). «Вижу» (бой разрешён) —
 * уверенность ≥ 0.55; ниже — «что-то мелькнуло»: моб идёт проверить. «Глаза на затылке»: ближе 1.5 блока моб
 * замечает игрока при любом повороте головы, но не сквозь стену.
 *
 * Слух: шум (шаг, бег, лук, удар, блок, взрыв) слышен в радиусе шума × senseBoost; каждая стена между ними
 * вдвое уменьшает радиус (окно — на четверть), разница высот больше 2 блоков — ещё меньше. Слух не даёт
 * больше 0.5 уверенности и ошибается в месте: на 15% расстояния и на блок за каждую стену.
 *
 * Осязание: удар игрока по мобу — полная уверенность и точка (стрела — направление и примерная точка).
 *
 * Атаковать можно только при подтверждении: уверенность ≥ 0.55 от своего зрения или осязания. Донесение
 * отряда (чужие глаза) ведёт моба к точке, но не разрешает удар.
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
  /** Порог «вижу» (и «чувствую»): бой разрешён. */
  seenMin: 0.55,
  /** Набор уверенности зрения в секунду при видимости 1 (близко, в центре конуса, светло, цель движется). */
  sightGain: 5,
  /** Полуугол конуса вблизи (до nearDist) и вдали (от farDist), радианы. */
  coneNear: 2.3,
  coneFar: 0.55,
  nearDist: 3,
  farDist: 16,
  /** Периферия: множитель набора на краю конуса (в центральной половине — 1). */
  periphery: 0.35,
  /** «Глаза на затылке»: радиус, в котором конус не нужен. */
  backRadius: 1.5,
  /** Множители видимости. */
  darkMin: 0.2,
  lightFull: 12,
  sneak: 0.45,
  invisible: 0.15,
  still: 0.8,
  /** Слух: потолок уверенности, приглушение стенами и высотой, ошибка места. */
  hearMax: 0.5,
  wallMuffle: 0.5,
  heightMuffle: 0.2,
  hearError: 0.15,
  /** Осязание стрелой: уверенность и ошибка места (доля расстояния до стрелка). */
  arrowTouch: 0.7,
  arrowError: 0.2,
  /** Донесение: доля уверенности источника (чужие глаза). */
  shareFactor: 0.8,
  /** С какой уверенности начинается набор зрения, если до того цель только слышали или знали от отряда. */
  primeMax: 0.3,
});

/** Высота глаз игрока для проверки видимости. */
const PLAYER_EYE = 1.62;

/** Детерминированный шум 0..1 от пары целых (ошибка слуха без генератора случайных чисел). */
export function hash01(a, b) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Угол между направлениями a и b (радианы), 0..π. */
export function angleBetween(a, b) {
  let d = Math.abs(a - b) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d;
}

/** Полуугол конуса зрения на расстоянии d. */
export function coneHalf(d) {
  if (d <= SENSE.nearDist) return SENSE.coneNear;
  if (d >= SENSE.farDist) return SENSE.coneFar;
  const t = (d - SENSE.nearDist) / (SENSE.farDist - SENSE.nearDist);
  return SENSE.coneNear + (SENSE.coneFar - SENSE.coneNear) * t;
}

export class SensoryMemory {
  constructor() {
    this.tick = -1e9;
    this.tau = SENSE.sightTau;
    this.level = 0;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vx = 0;
    this.vz = 0;
    this.facing = 0;
    this.source = null;
    /** Цель подтверждена зрением на последней проверке (уверенность ≥ seenMin). */
    this.seen = false;
    /** Цель мелькнула на последней проверке, но уверенности не хватает. */
    this.glimpse = false;
    this.seenTicks = 0;
    this.lastSeenTick = -1e9;
    this.lostAt = -1e9;
    this.touchTick = -1e9;
  }

  confidence(now) {
    return this.level * Math.exp(-(now - this.tick) / this.tau);
  }

  known(now) {
    return this.confidence(now) >= SENSE.knownMin;
  }

  /** Подтверждено своими глазами или осязанием: можно бить. */
  confirmed(now) {
    return (this.source === "sight" || this.source === "touch") && this.confidence(now) >= SENSE.seenMin;
  }

  /** Увидел игрока с полной уверенностью (прямо перед глазами). */
  sight(now, x, y, z, vx, vz, facing) {
    this.glance(now, 1, x, y, z, vx, vz, facing);
  }

  /** Проверка зрения: к угасшей уверенности прибавляется gain; точка — где цель сейчас. */
  glance(now, gain, x, y, z, vx, vz, facing) {
    // слух и чужое донесение подсказывают, куда смотреть, но подтвердить цель могут только свои глаза
    const c = this.source === "hearing" || this.source === "shared" ? Math.min(this.confidence(now), SENSE.primeMax) : this.confidence(now);
    this.level = Math.min(1, c + gain);
    this.tick = now;
    this.tau = SENSE.sightTau;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = vx;
    this.vz = vz;
    this.facing = facing;
    this.source = "sight";
    if (this.level >= SENSE.seenMin) {
      this.seen = true;
      this.glimpse = false;
      this.seenTicks++;
      this.lastSeenTick = now;
    } else this.glimpse = true;
  }

  /**
   * Услышал шум: точка (с ошибкой) и уверенность level ≤ hearMax. Берётся, если не слабее того, что моб уже знает
   * (свежее зрение важнее шума). Скорость неизвестна, высота — у источника.
   */
  sound(now, x, z, level = SENSE.hearMax, y = this.y) {
    const c = this.confidence(now);
    if (c > level * 1.25 || (this.source === "sight" && now - this.tick < 2)) return false;
    this.level = level;
    this.tick = now;
    this.tau = SENSE.hearTau;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = 0;
    this.vz = 0;
    this.source = "hearing";
    return true;
  }

  /** Осязание: удар или толчок — уверенность level (1 — точно) и точка. */
  touch(now, x, y, z, level = 1) {
    if (this.confidence(now) > level && this.source !== "hearing" && this.source !== "shared") return false;
    this.level = level;
    this.tick = now;
    this.tau = SENSE.sightTau;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = 0;
    this.vz = 0;
    this.source = "touch";
    this.touchTick = now;
    return true;
  }

  /** Донесение (отряд, зов стаи): берётся, если свежее и увереннее собственной памяти. */
  adopt(other, now, tau = SENSE.sharedTau, factor = SENSE.shareFactor) {
    if (other.tick <= this.tick) return false;
    const level = (other.level ?? 1) * factor;
    const theirs = level * Math.exp(-(now - other.tick) / tau);
    if (theirs < SENSE.knownMin || theirs <= this.confidence(now)) return false;
    this.level = level;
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
    this.level = o.level ?? 1;
    this.x = o.x;
    this.y = o.y;
    this.z = o.z;
    this.vx = o.vx;
    this.vz = o.vz;
    this.facing = o.facing;
    this.source = o.source;
    this.lastSeenTick = o.lastSeenTick;
  }

  /** Сдвиг координат (живой Директор переехал на новый срез): точка остаётся той же точкой мира. */
  shift(dx, dz) {
    this.x += dx;
    this.z += dz;
  }
}

/**
 * Видимость игрока для моба на одну проверку: 0 — не видно (дальше дальности, вне конуса, за стеной), иначе
 * 0..1 — во сколько раз медленнее набирается уверенность, чем при идеальных условиях.
 * @param {object} mob {x, y, z, kind, facing}
 * @param {object} bot {x, y, z, vx, vz, sneaking, invisible, light}
 * @param {import("./grid.js").Grid} grid
 * @param {number} boost PersonaState.senseBoost
 */
export function visibility(mob, bot, grid, boost = 1) {
  const range = FOLLOW_RANGE[mob.kind] * boost;
  const dx = bot.x - mob.x;
  const dz = bot.z - mob.z;
  const dy = bot.y - mob.y;
  const d = Math.sqrt(dx * dx + dz * dz + dy * dy);
  if (d > range) return 0;
  const back = d <= SENSE.backRadius;
  let cone = 1;
  if (!back) {
    const half = coneHalf(d);
    const a = angleBetween(Math.atan2(dz, dx), mob.facing ?? 0);
    if (a > half) return 0;
    if (a > half * 0.5) cone = 1 - (1 - SENSE.periphery) * ((a - half * 0.5) / (half * 0.5));
  }
  const ey = mob.y + eyeHeight(mob.kind);
  if (!grid.los(mob.x, ey, mob.z, bot.x, bot.y + PLAYER_EYE, bot.z) && !grid.los(mob.x, ey, mob.z, bot.x, bot.y + 0.9, bot.z)) return 0;
  if (back) return 1;
  const fd = d <= 4 ? 1 : Math.max(0.15, 1 - (0.85 * (d - 4)) / Math.max(1, range - 4));
  const light = bot.light ?? grid.lightAt(bot.x, bot.z);
  const fl = SENSE.darkMin + (1 - SENSE.darkMin) * Math.min(1, light / SENSE.lightFull);
  let fs = 1;
  if (bot.sneaking) fs *= SENSE.sneak;
  if (bot.invisible) fs *= SENSE.invisible;
  if (Math.abs(bot.vx ?? 0) + Math.abs(bot.vz ?? 0) < 0.03) fs *= SENSE.still;
  return cone * fd * fl * fs;
}

/**
 * Насколько моб слышит шум: {level, error} или null. Радиус шума × boost, глушат стены и высота.
 * @param {object} n шум {x, y?, z, radius}
 */
export function audibility(mob, n, grid, boost = 1) {
  const r0 = n.radius * boost;
  const dx = n.x - mob.x;
  const dz = n.z - mob.z;
  const d2 = dx * dx + dz * dz;
  if (d2 > r0 * r0) return null;
  const ny = n.y ?? mob.y;
  const dy = Math.abs(ny - mob.y);
  const walls = grid.occlusion(mob.x, mob.y + 1, mob.z, n.x, ny + 1, n.z, 4);
  const r = (r0 * Math.pow(SENSE.wallMuffle, walls)) / (1 + SENSE.heightMuffle * Math.max(0, dy - 2));
  const d = Math.sqrt(d2);
  if (d > r) return null;
  return { level: SENSE.hearMax * (0.3 + 0.7 * (1 - d / r)), error: d * SENSE.hearError + walls, walls };
}

/**
 * Органы чувств моба за одну проверку (раз в dt тиков): зрение с конусом и накоплением, иначе слух (самый
 * сильный шум). Возвращает "sight" (подтверждено) | "glimpse" (мелькнуло) | "hearing" | null.
 * @param {SensoryMemory} mem
 * @param {object} mob моб мира (id, x, y, z, kind, facing)
 * @param {object} bot игрок (x, y, z, vx, vz, facing, alive, sneaking, invisible, light) — читается только здесь
 * @param {import("./grid.js").Grid} grid
 * @param {number} now
 * @param {number} boost множитель дальности чувств (PersonaState.senseBoost)
 * @param {object[]} noises шумы {x, y?, z, radius}
 * @param {number} [dt] тиков с прошлой проверки (набор уверенности не зависит от частоты проверок)
 * @param {object} [cost] счётчик лучей {rays}
 */
export function sense(mem, mob, bot, grid, now, boost, noises, dt = 1, cost = null) {
  const wasSeen = mem.seen;
  mem.seen = false;
  mem.glimpse = false;
  if (bot.alive) {
    if (cost) cost.rays += 2;
    const v = visibility(mob, bot, grid, boost);
    if (v > 0) mem.glance(now, Math.min(1, (SENSE.sightGain / 20) * dt * v), bot.x, bot.y, bot.z, bot.vx, bot.vz, bot.facing);
  }
  if (mem.seen) return "sight";
  mem.seenTicks = 0;
  if (wasSeen) mem.lostAt = now;
  if (mem.glimpse) return "glimpse";
  let best = null;
  let bl = 0;
  for (const n of noises) {
    if (cost && Math.abs(n.x - mob.x) <= n.radius * boost && Math.abs(n.z - mob.z) <= n.radius * boost) cost.rays++;
    const a = audibility(mob, n, grid, boost);
    if (a && a.level > bl) {
      bl = a.level;
      best = { n, a };
    }
  }
  if (!best) return null;
  const u = hash01(mob.id ?? 0, now);
  const w = hash01((mob.id ?? 0) + 7919, now);
  const ang = u * 2 * Math.PI;
  const err = best.a.error * w;
  const ok = mem.sound(now, best.n.x + Math.cos(ang) * err, best.n.z + Math.sin(ang) * err, bl, best.n.y ?? mem.y);
  return ok ? "hearing" : null;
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

  /**
   * Перенос карты на новую сетку того же размера клеток, сдвинутую на (dx, dz) блоков: точка мира остаётся
   * в своей клетке (с точностью до клетки), то, что вышло за край, забывается.
   */
  shifted(w, d, dx, dz) {
    const out = new MemoryMap(w, d, this.cell);
    const ox = Math.round(dx / this.cell);
    const oz = Math.round(dz / this.cell);
    for (let cz = 0; cz < this.cd; cz++) {
      const nz = cz + oz;
      if (nz < 0 || nz >= out.cd) continue;
      for (let cx = 0; cx < this.cw; cx++) {
        const nx = cx + ox;
        if (nx < 0 || nx >= out.cw) continue;
        out.heat[nz * out.cw + nx] = this.heat[cz * this.cw + cx];
        out.danger[nz * out.cw + nx] = this.danger[cz * this.cw + cx];
      }
    }
    return out;
  }

  toJSON() {
    return { cell: this.cell, cw: this.cw, cd: this.cd, heat: [...this.heat].map((v) => +v.toFixed(3)), danger: [...this.danger].map((v) => +v.toFixed(3)) };
  }
}
