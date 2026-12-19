/**
 * Память обид (Система A): кто ранил, кто убил союзника, какие приёмы применял, кто дразнил.
 *
 * Уровень обиды на обидчика: g = (1 − exp(−k·S)) · exp(−Δt/T), где S — сумма «весов» обид (урон/10,
 * убийство союзника 0.5, «сыр» 0.2, насмешка 0.3), k = 0.5 + мстительность, Δt — время с последней обиды,
 * T = 300·(0.5 + мстительность) с: мстительный злится сильнее и помнит дольше. Время — игровые секунды.
 */
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export const TACTICS = Object.freeze(["pillar", "moat", "doorway", "kite", "shield"]);

export const TACTIC_TITLES = Object.freeze({
  pillar: "столб",
  moat: "ров с водой или лавой",
  doorway: "застроенный проход",
  kite: "кайтинг луком",
  shield: "щит",
});

export class GrudgeMemory {
  constructor({ maxOffenders = 8 } = {}) {
    this.maxOffenders = maxOffenders;
    /** @type {Map<string, {sum: number, damage: number, hits: number, kills: number, insults: number, last: number, tactics: object}>} */
    this.offenders = new Map();
  }

  /** Запись события (тип из EVENT_TYPES) от обидчика e.by в момент t. */
  record(type, e, t) {
    const by = e?.by;
    if (by == null) return;
    let w = 0;
    let o = this.offenders.get(String(by));
    const ensure = () => {
      if (o) return o;
      o = { sum: 0, damage: 0, hits: 0, kills: 0, insults: 0, last: t, tactics: {} };
      this.offenders.set(String(by), o);
      this.evict();
      return o;
    };
    switch (type) {
      case "hurt":
        ensure();
        o.hits++;
        o.damage += Math.max(0, e.amount ?? 0);
        w = Math.max(0, e.amount ?? 0) / 10;
        break;
      case "ally_died":
        ensure();
        o.kills++;
        w = 0.5;
        break;
      case "cheese_detected":
        ensure();
        if (e.tactic) o.tactics[e.tactic] = (o.tactics[e.tactic] ?? 0) + 1;
        w = 0.2;
        break;
      case "taunted":
        ensure();
        o.insults++;
        w = 0.3;
        break;
      default:
        return;
    }
    o.sum += w;
    o.last = t;
  }

  /**
   * Обида «с рождения» (немезида от зрителя): сумма весов подбирается так, чтобы уровень в момент t при
   * мстительности v был не ниже level. Уже накопленная обида не уменьшается.
   */
  seed(by, level, t, v) {
    if (by == null) return;
    const l = clamp01(Number(level) || 0);
    if (l <= 0) return;
    const k = 0.5 + v;
    const sum = -Math.log(1 - Math.min(l, 0.999)) / k;
    let o = this.offenders.get(String(by));
    if (!o) {
      o = { sum: 0, damage: 0, hits: 0, kills: 0, insults: 0, last: t, tactics: {} };
      this.offenders.set(String(by), o);
      this.evict();
    }
    if (this.level(by, t, v) >= l) return;
    o.sum = sum;
    o.last = t;
  }

  /** Обида на by в момент t при мстительности v. */
  level(by, t, v) {
    const o = this.offenders.get(String(by));
    if (!o) return 0;
    const k = 0.5 + v;
    const span = 300 * (0.5 + v);
    return clamp01((1 - Math.exp(-k * o.sum)) * Math.exp(-Math.max(0, t - o.last) / span));
  }

  /** Главный обидчик: {id, level} или null. */
  top(t, v) {
    let best = null;
    let bl = 0;
    for (const id of this.offenders.keys()) {
      const l = this.level(id, t, v);
      if (l > bl) {
        bl = l;
        best = id;
      }
    }
    return best == null ? null : { id: best, level: bl };
  }

  /** Самый частый приём обидчика (для реплик «опять твой столб?»). */
  favoriteTactic(by) {
    const o = this.offenders.get(String(by));
    if (!o) return null;
    let best = null;
    let bc = 0;
    for (const [k, c] of Object.entries(o.tactics)) {
      if (c > bc) {
        bc = c;
        best = k;
      }
    }
    return best;
  }

  /** Самых старых обидчиков забываем первыми. */
  evict() {
    while (this.offenders.size > this.maxOffenders) {
      let oldest = null;
      let ot = Infinity;
      for (const [id, o] of this.offenders) {
        if (o.last < ot) {
          ot = o.last;
          oldest = id;
        }
      }
      this.offenders.delete(oldest);
    }
  }

  toJSON() {
    return Object.fromEntries([...this.offenders].map(([id, o]) => [id, { ...o, tactics: { ...o.tactics } }]));
  }

  static fromJSON(obj, opts) {
    const m = new GrudgeMemory(opts);
    for (const [id, o] of Object.entries(obj ?? {})) {
      m.offenders.set(id, {
        sum: +o.sum || 0,
        damage: +o.damage || 0,
        hits: +o.hits || 0,
        kills: +o.kills || 0,
        insults: +o.insults || 0,
        last: +o.last || 0,
        tactics: { ...(o.tactics ?? {}) },
      });
    }
    m.evict();
    return m;
  }
}
