/**
 * Anti-Cheese Adaptation Matrix ИИ-Директора: распознавание «сырных» приёмов игрока и байесовский выбор
 * контрмер (Система B, без LLM).
 *
 * Распознавание — только по тому, что знают мобы и карта (сервер знает блоки):
 * - pillar — игрока видели на высоте ≥ 2 над полом на поставленных блоках;
 * - moat_water / moat_lava — сухой «остров» вокруг игрока замкнут жидкостью (ограниченный обход в ширину);
 * - doorway — игрок в комнате, выход из которой — только 1–2 узких прохода (дверь шириной в блок);
 * - kite — игрок держит дистанцию ≥ 4 от бойцов ближнего боя, уходит от них и стреляет;
 * - shield — большая доля атак мобов принята на щит.
 * Оценки сглаживаются, приём активен с гистерезисом (вкл. ≥ 0.6, выкл. < 0.35). Оценка меняется по свидетельствам:
 * нет свидетельств (игрока не видели, рядом нет бойцов, мобы не атакуют) — оценка медленно забывается, а не
 * обнуляется: привычка игрока не исчезает оттого, что Директор на секунду потерял его из виду.
 *
 * Матрица: для каждой пары (приём, контрмера) — апостериорное Beta(α, β) вероятности успеха. Выбор —
 * сэмплирование Томпсона с учётом цены отряда (θ − λ·цена/макс.цена) среди доступных контрмер.
 * Испытание контрмеры даёт награду r ∈ [0, 1] (урон боту отрядом контрмеры / 5, или 0.8, если игрок
 * бросил приём под давлением отряда): α += r, β += 1 − r. Сумма α + β ограничена (старые испытания
 * плавно забываются, матрица остаётся гибкой, если игрок научится защищаться). Сохраняется в JSON.
 */
import { MOBS } from "./mobs.js";
import { SOLID, WATER, LAVA } from "./grid.js";

export const TACTICS = Object.freeze(["pillar", "moat_water", "moat_lava", "doorway", "kite", "shield"]);

/** Контрмеры: состав отряда (виды мобов) и роль в поведении. Цена — сумма цен видов. */
export const COUNTERS = Object.freeze({
  ranged_focus: { kinds: ["skeleton", "skeleton"] },
  spider_climb: { kinds: ["spider", "spider"] },
  creeper_breach: { kinds: ["creeper"] },
  tower: { kinds: ["zombie", "zombie"] },
  breach_blocks: { kinds: ["zombie", "zombie"] },
  potion: { kinds: ["witch"] },
  siege: { kinds: ["zombie", "zombie", "zombie"] },
  teleport: { kinds: ["enderman"] },
  swim: { kinds: ["drowned", "drowned"] },
  bridge: { kinds: ["zombie", "zombie"] },
  fast_units: { kinds: ["vindicator", "spider"] },
  zigzag: { kinds: ["zombie", "zombie", "zombie"] },
  surround: { kinds: ["zombie", "zombie", "zombie", "zombie"] },
  axe_disable: { kinds: ["vindicator", "vindicator"] },
  sync_strike: { kinds: ["zombie", "zombie", "spider"] },
});

export const counterCost = (c) => COUNTERS[c].kinds.reduce((s, k) => s + MOBS[k].cost, 0);
const MAX_COST = Math.max(...Object.keys(COUNTERS).map(counterCost));

/** Какие контрмеры пробовать против какого приёма. */
export const TACTIC_COUNTERS = Object.freeze({
  pillar: ["ranged_focus", "spider_climb", "creeper_breach", "tower", "breach_blocks", "potion", "siege", "teleport"],
  moat_water: ["swim", "bridge", "ranged_focus", "teleport", "potion", "siege", "fast_units"],
  moat_lava: ["bridge", "ranged_focus", "teleport", "potion", "siege", "creeper_breach"],
  doorway: ["breach_blocks", "creeper_breach", "ranged_focus", "potion", "siege", "teleport", "sync_strike"],
  kite: ["fast_units", "zigzag", "surround", "ranged_focus", "teleport", "potion", "sync_strike"],
  shield: ["axe_disable", "surround", "sync_strike", "potion", "creeper_breach", "ranged_focus"],
});

// ---------------------------------------------------------------------------- Beta-сэмплирование

/** Гамма(k, 1) по Марсальи — Цангу (k ≥ 1; для k < 1 — с поправкой U^(1/k)). */
export function sampleGamma(rng, k) {
  if (k < 1) return sampleGamma(rng, k + 1) * Math.pow(Math.max(1e-12, rng.float()), 1 / k);
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x;
    let v;
    do {
      x = rng.gaussian();
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng.float();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(1e-300, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function sampleBeta(rng, a, b) {
  const x = sampleGamma(rng, a);
  const y = sampleGamma(rng, b);
  return x / (x + y);
}

// ---------------------------------------------------------------------------- матрица

export class AntiCheeseMatrix {
  /**
   * @param {object} [o]
   * @param {[number, number]} [o.prior] априорные α, β
   * @param {number} [o.costWeight] λ — штраф за цену отряда
   * @param {number} [o.maxCount] предел α + β (забывание)
   * @param {boolean} [o.learn] обновлять ли апостериорные (выкл. — контрольная группа без обучения)
   */
  constructor({ prior = [1, 1], costWeight = 0.15, maxCount = 40, learn = true } = {}) {
    this.prior = prior;
    this.costWeight = costWeight;
    this.maxCount = maxCount;
    this.learn = learn;
    this.cells = {};
    for (const t of TACTICS) {
      this.cells[t] = {};
      for (const c of TACTIC_COUNTERS[t]) this.cells[t][c] = [prior[0], prior[1], 0];
    }
    this.trials = 0;
  }

  /** [α, β, испытаний] */
  cell(tactic, counter) {
    return this.cells[tactic]?.[counter] ?? null;
  }

  mean(tactic, counter) {
    const c = this.cell(tactic, counter);
    return c ? c[0] / (c[0] + c[1]) : 0;
  }

  /**
   * Выбор контрмеры сэмплированием Томпсона: argmax θ − λ·цена/макс.цена.
   * @param {string} tactic
   * @param {import("../../core/src/rng.js").Rng} rng
   * @param {(counter: string) => boolean} [feasible] доступность (виды мобов, бюджет)
   * @returns {string|null}
   */
  choose(tactic, rng, feasible = () => true) {
    const row = this.cells[tactic];
    if (!row) return null;
    let best = null;
    let bv = -Infinity;
    for (const c of TACTIC_COUNTERS[tactic]) {
      const [a, b] = row[c];
      const theta = sampleBeta(rng, a, b);
      if (!feasible(c)) continue;
      const v = theta - (this.costWeight * counterCost(c)) / MAX_COST;
      if (v > bv) {
        bv = v;
        best = c;
      }
    }
    return best;
  }

  /** Итог испытания: награда r ∈ [0, 1]. */
  update(tactic, counter, reward) {
    const c = this.cell(tactic, counter);
    if (!c) return false;
    this.trials++;
    c[2]++;
    if (!this.learn) return false;
    const r = Math.min(1, Math.max(0, reward));
    c[0] += r;
    c[1] += 1 - r;
    const sum = c[0] + c[1];
    if (sum > this.maxCount) {
      const k = this.maxCount / sum;
      c[0] *= k;
      c[1] *= k;
    }
    return true;
  }

  /** Контрмеры приёма по убыванию средней вероятности успеха. */
  ranking(tactic) {
    return TACTIC_COUNTERS[tactic]
      .map((c) => ({ counter: c, mean: +this.mean(tactic, c).toFixed(4), trials: this.cells[tactic][c][2] }))
      .sort((a, b) => b.mean - a.mean || a.counter.localeCompare(b.counter));
  }

  toJSON() {
    const cells = {};
    for (const t of TACTICS) {
      cells[t] = {};
      for (const c of TACTIC_COUNTERS[t]) cells[t][c] = this.cells[t][c].map((v) => +v.toFixed(6));
    }
    return { version: 1, prior: this.prior, costWeight: this.costWeight, maxCount: this.maxCount, trials: this.trials, cells };
  }

  static fromJSON(json, { learn = true } = {}) {
    if (!json || json.version !== 1) throw new Error("AntiCheeseMatrix: неизвестный формат");
    const m = new AntiCheeseMatrix({ prior: json.prior, costWeight: json.costWeight, maxCount: json.maxCount, learn });
    m.trials = json.trials ?? 0;
    for (const t of TACTICS) {
      for (const c of TACTIC_COUNTERS[t]) {
        const v = json.cells?.[t]?.[c];
        if (Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && x >= 0)) m.cells[t][c] = [...v];
      }
    }
    return m;
  }
}

// ---------------------------------------------------------------------------- распознавание

/**
 * Обход в ширину по сухим проходимым клеткам (столб ≤ 1, без жидкости и окон) в квадрате радиуса R вокруг
 * клетки start. narrowStop — не проходить узкие клетки (проход в 1 блок со стенами по бокам).
 * Возвращает размер области, выход на границу квадрата, состав границы (стены / вода / лава) и число
 * узких проходимых клеток на границе области (выходы).
 */
function flood(grid, start, R, narrowStop) {
  const w = grid.w;
  const sx = start % w;
  const sz = (start - sx) / w;
  const side = 2 * R + 1;
  const seen = new Uint8Array(side * side);
  const key = (cx, cz) => (cz - sz + R) * side + (cx - sx + R);
  const queue = [start];
  seen[key(sx, sz)] = 1;
  let escaped = false;
  let walls = 0;
  let water = 0;
  let lava = 0;
  let exits = 0;
  for (let qi = 0; qi < queue.length; qi++) {
    const i = queue[qi];
    const cx = i % w;
    const cz = (i - cx) / w;
    if (Math.max(Math.abs(cx - sx), Math.abs(cz - sz)) >= R) {
      escaped = true;
      continue;
    }
    for (let k = 0; k < 4; k++) {
      const nx = cx + (k === 0 ? 1 : k === 1 ? -1 : 0);
      const nz = cz + (k === 2 ? 1 : k === 3 ? -1 : 0);
      if (!grid.inside(nx, nz)) {
        walls++;
        continue;
      }
      const kk = key(nx, nz);
      if (seen[kk]) continue;
      const j = nz * w + nx;
      const h = grid.h[j];
      const liq = grid.liquid[j];
      seen[kk] = 2;
      if (liq === WATER) water++;
      else if (liq === LAVA) lava++;
      else if (h === SOLID || h >= 2 || grid.window[j]) walls++;
      else if (narrowStop && grid.narrow(j)) exits++;
      else {
        seen[kk] = 1;
        queue.push(j);
      }
    }
  }
  return { size: queue.length, escaped, walls, water, lava, exits };
}

/**
 * Замкнутость позиции игрока: внешний обход (выход наружу, состав границы — для рва) и внутренний обход,
 * не проходящий узкие клетки (комната; её выходы — двери шириной в 1 блок).
 */
export function enclosure(grid, start, R = 8) {
  const outer = flood(grid, start, R, false);
  const inner = flood(grid, start, R, true);
  return { ...outer, inner: inner.size, innerEscaped: inner.escaped, exits: inner.exits, innerWalls: inner.walls };
}

/** Забывание оценки приёма без свидетельств за одно обновление (раз в 10 тиков: половина за ≈ 17 с). */
export const CHEESE_FORGET = 0.98;

export class CheeseDetector {
  /**
   * @param {import("./grid.js").Grid} grid
   * @param {object} [o]
   * @param {number} [o.window] окно наблюдения (тиков)
   * @param {number} [o.attackWindow] окно ударов мобов для щита (тиков): с M16 удар идёт только после
   *   предупреждения и бывает реже, поэтому три удара копятся дольше, чем окно наблюдения
   */
  constructor(grid, { window = 100, attackWindow = 300 } = {}) {
    this.grid = grid;
    this.window = window;
    this.attackWindow = attackWindow;
    this.scores = Object.fromEntries(TACTICS.map((t) => [t, 0]));
    this.active = null;
    this.activeSince = -1;
    this.samples = []; // {t, x, z, vx, vz, near}
    this.attacks = []; // {t, blocked}
    this.shots = []; // t
    this.encl = null;
    this.enclCell = -1;
    this.enclVersion = -1;
  }

  /** Новая карта со сдвигом координат (живой Директор переехал): история точек сдвигается, обход — заново. */
  rebase(grid, dx, dz) {
    this.grid = grid;
    for (const s of this.samples) {
      s.x += dx;
      s.z += dz;
    }
    this.encl = null;
    this.enclCell = -1;
    this.enclVersion = -1;
  }

  /** Попытка удара или выстрела моба: принята ли на щит. */
  noteAttack(now, blocked) {
    this.attacks.push({ t: now, blocked });
  }

  /** Свидетельство стрельбы игрока (попадание стрелой по мобу или услышанный выстрел). */
  noteShot(now) {
    this.shots.push(now);
  }

  /**
   * Пересчёт оценок (раз в 10 тиков).
   * @param {number} now
   * @param {object|null} intel общая свежая память об игроке {x, y, z, vx, vz, tick} или null
   * @param {number} nearestMelee расстояние от игрока (по памяти) до ближайшего бойца ближнего боя
   * @returns {string|null} активный приём
   */
  update(now, intel, nearestMelee) {
    const W = this.window;
    while (this.samples.length && this.samples[0].t < now - W) this.samples.shift();
    while (this.attacks.length && this.attacks[0].t < now - this.attackWindow) this.attacks.shift();
    while (this.shots.length && this.shots[0] < now - W) this.shots.shift();
    const raw = Object.fromEntries(TACTICS.map((t) => [t, 0]));
    const ev = Object.fromEntries(TACTICS.map((t) => [t, false]));
    const fresh = intel && now - intel.tick <= 40;
    if (fresh) for (const t of ["pillar", "moat_water", "moat_lava", "doorway"]) ev[t] = true;
    if (fresh) {
      this.samples.push({ t: now, x: intel.x, z: intel.z, vx: intel.vx, vz: intel.vz, near: nearestMelee });
      const g = this.grid;
      const cell = g.cellAt(intel.x, intel.z);
      if (cell >= 0) {
        // столб: стоит на высоте ≥ 2 на поставленных блоках
        const placed = g.breakable(cell);
        if (intel.y >= 2 && placed >= 1) raw.pillar = Math.min(1, 0.5 + 0.25 * (intel.y - 1));
        if (intel.y < 2) {
          if (cell !== this.enclCell || g.version !== this.enclVersion) {
            this.encl = enclosure(g, cell, 8);
            this.enclCell = cell;
            this.enclVersion = g.version;
          }
          const e = this.encl;
          const border = e.walls + e.water + e.lava;
          if (!e.escaped && border > 0) {
            if (e.water + e.lava >= 0.6 * border) {
              if (e.lava >= e.water) raw.moat_lava = 1;
              else raw.moat_water = 1;
            }
          }
          // вода не замыкает остров для пловцов и медленных пешеходов — ров с водой тоже узнаётся по доле
          if (e.escaped && e.water >= 12 && e.water >= 0.5 * border) raw.moat_water = Math.max(raw.moat_water, 0.8);
          // дверной проём: комната без выхода наружу, кроме 1–2 узких проходов, а снаружи проход есть
          if (e.escaped && !e.innerEscaped && e.inner >= 6 && e.exits >= 1 && e.exits <= 2 && e.innerWalls >= 8) raw.doorway = 1;
        }
      }
    }
    // кайт: дистанция до бойцов, уход от них и стрельба (свидетельство — бойцы ближнего боя в 20 блоках)
    if (this.samples.length >= 4) {
      let dist = 0;
      let away = 0;
      let n = 0;
      for (const s of this.samples) {
        if (!(s.near < 20)) continue;
        dist += s.near;
        away += Math.hypot(s.vx, s.vz);
        n++;
      }
      if (n >= 3) {
        const md = dist / n;
        const sp = away / n;
        ev.kite = true;
        raw.kite = Math.min(1, Math.max(0, (md - 4) / 4)) * Math.min(1, sp / 0.08) * (this.shots.length >= 2 ? 1 : 0.5);
      }
    }
    // щит
    if (this.attacks.length >= 3) {
      ev.shield = true;
      let b = 0;
      for (const a of this.attacks) if (a.blocked) b++;
      raw.shield = Math.min(1, (b / this.attacks.length) * 1.4);
    }
    for (const t of TACTICS) this.scores[t] = ev[t] ? this.scores[t] * 0.6 + raw[t] * 0.4 : this.scores[t] * CHEESE_FORGET;
    let best = null;
    let bv = 0;
    for (const t of TACTICS) {
      if (this.scores[t] > bv) {
        bv = this.scores[t];
        best = t;
      }
    }
    if (this.active && this.scores[this.active] < 0.35) {
      this.active = null;
      this.activeSince = -1;
    }
    if (best && bv >= 0.6 && best !== this.active && (!this.active || bv > this.scores[this.active] + 0.15)) {
      this.active = best;
      this.activeSince = now;
    }
    return this.active;
  }
}
