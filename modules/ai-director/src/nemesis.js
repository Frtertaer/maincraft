/**
 * Nemesis Memory: мобы, которые заслужили место в памяти сервера, — немезиды игрока (Система B).
 *
 * Кандидат — любой моб Директора. Повышение до немезиды: моб нанёс игроку ≥ 4 урона и выжил, убил игрока
 * или нанёс ≥ 2 урона в успешной контрмере против сырного приёма. Не чаще раза в 30 с (повышение — событие
 * для стрима). Немезида хранит ключ личности (тот же характер в Системе A), уровень, урон, убийства,
 * встречи, поражения, приёмы игрока против неё и контрмеру, которая сработала.
 *
 * Возвращение: в фазах давления и пика Директор может вернуть живую в памяти, но не присутствующую
 * немезиду. Уровень даёт +25% здоровья и +2 брони за уровень (до 3) — плагин задаёт атрибуты моба;
 * цена в бюджете растёт на 50% за уровень. Поражение немезиды снижает уровень, после трёх поражений
 * подряд она уходит из памяти. Память сохраняется в JSON между сессиями (стримами).
 */
export const NEMESIS = Object.freeze({
  promoteDamage: 4,
  counterDamage: 2,
  minGapTicks: 600,
  maxLevel: 3,
  maxDefeats: 3,
});

export class NemesisMemory {
  /**
   * @param {object} [o]
   * @param {number} [o.max] сколько немезид помнить
   */
  constructor({ max = 12 } = {}) {
    this.max = max;
    this.records = new Map(); // id → запись
    this.tracked = new Map(); // mobId → {kind, personaKey, damage, nemesisId, counterHit}
    this.alive = new Map(); // nemesisId → mobId
    this.nextId = 1;
    this.lastPromotion = -1e9;
  }

  /** Новый моб в поле зрения памяти. */
  track(mobId, { kind, personaKey, name = null, nemesisId = null }) {
    this.tracked.set(mobId, { kind, personaKey: String(personaKey), name, damage: 0, counterHit: 0, nemesisId });
    if (nemesisId && this.records.has(nemesisId)) {
      this.alive.set(nemesisId, mobId);
      const r = this.records.get(nemesisId);
      r.encounters++;
    }
  }

  /** Урон игроку от моба (в контрмере — с флагом counter). */
  onDamage(mobId, amount, { counter = false } = {}) {
    const t = this.tracked.get(mobId);
    if (!t) return;
    t.damage += amount;
    if (counter) t.counterHit += amount;
    if (t.nemesisId) this.records.get(t.nemesisId).damage += amount;
  }

  /** Моб убил игрока. */
  onKill(mobId, now) {
    const t = this.tracked.get(mobId);
    if (!t) return null;
    t.killed = true;
    if (t.nemesisId) {
      this.records.get(t.nemesisId).kills++;
      return null;
    }
    return this.promote(mobId, now, "kill", true);
  }

  /** Контрмера сработала: участник отряда с уроном ≥ 2 — кандидат. */
  onCounterSuccess(mobId, tactic, counter) {
    const t = this.tracked.get(mobId);
    if (!t) return;
    t.counterWin = { tactic, counter };
    if (t.nemesisId) {
      const r = this.records.get(t.nemesisId);
      r.tactics[tactic] = (r.tactics[tactic] ?? 0) + 1;
      r.counter = counter;
    }
  }

  /** Гибель моба: поражение немезиды. */
  onMobDied(mobId) {
    const t = this.tracked.get(mobId);
    this.tracked.delete(mobId);
    if (!t?.nemesisId) return null;
    const r = this.records.get(t.nemesisId);
    this.alive.delete(t.nemesisId);
    if (!r) return null;
    r.defeats++;
    r.streak = (r.streak ?? 0) + 1;
    r.level = Math.max(1, r.level - 1);
    if (r.streak >= NEMESIS.maxDefeats) {
      this.records.delete(t.nemesisId);
      return { retired: t.nemesisId };
    }
    return { defeated: t.nemesisId };
  }

  /** Моб ушёл со сцены живым (конец сессии, передышка): немезида растёт в уровне. */
  onMobLeft(mobId) {
    const t = this.tracked.get(mobId);
    this.tracked.delete(mobId);
    if (!t?.nemesisId) return;
    const r = this.records.get(t.nemesisId);
    this.alive.delete(t.nemesisId);
    if (r && t.damage > 0) {
      r.level = Math.min(NEMESIS.maxLevel, r.level + 1);
      r.streak = 0;
    }
  }

  /** Проверка повышений (раз в секунду): возвращает [{mobId, record}]. */
  maybePromote(now) {
    const out = [];
    if (now - this.lastPromotion < NEMESIS.minGapTicks) return out;
    let best = null;
    for (const [mobId, t] of this.tracked) {
      if (t.nemesisId) continue;
      const score = t.damage + (t.counterWin && t.counterHit >= NEMESIS.counterDamage ? 2 : 0);
      if (t.damage >= NEMESIS.promoteDamage || (t.counterWin && t.counterHit >= NEMESIS.counterDamage)) {
        if (!best || score > best.score) best = { mobId, score, reason: t.counterWin ? "counter" : "damage" };
      }
    }
    if (best) {
      const r = this.promote(best.mobId, now, best.reason, false);
      if (r) out.push({ mobId: best.mobId, record: r });
    }
    return out;
  }

  promote(mobId, now, reason, force) {
    const t = this.tracked.get(mobId);
    if (!t || t.nemesisId) return null;
    if (!force && now - this.lastPromotion < NEMESIS.minGapTicks) return null;
    if (this.records.size >= this.max) {
      // вытесняется самая слабая немезида не на сцене
      let weakest = null;
      for (const r of this.records.values()) {
        if (this.alive.has(r.id)) continue;
        if (!weakest || r.damage + 10 * r.kills < weakest.damage + 10 * weakest.kills) weakest = r;
      }
      if (!weakest) return null;
      this.records.delete(weakest.id);
    }
    const id = `N${this.nextId++}`;
    const r = {
      id,
      kind: t.kind,
      personaKey: t.personaKey,
      name: t.name,
      level: 1,
      damage: +t.damage.toFixed(3),
      kills: t.killed ? 1 : 0,
      encounters: 1,
      defeats: 0,
      streak: 0,
      reason,
      tactics: {},
      counter: t.counterWin?.counter ?? null,
      born: now,
    };
    if (t.counterWin) r.tactics[t.counterWin.tactic] = 1;
    this.records.set(id, r);
    this.alive.set(id, mobId);
    t.nemesisId = id;
    this.lastPromotion = now;
    return r;
  }

  /** Немезиды, которых можно вернуть (в памяти, но не на сцене), сильнейшие первыми. */
  returnable() {
    return [...this.records.values()]
      .filter((r) => !this.alive.has(r.id))
      .sort((a, b) => b.level - a.level || b.damage - a.damage || a.id.localeCompare(b.id));
  }

  /** Атрибуты возвращённой немезиды для плагина: множитель здоровья и бонус брони. */
  static boost(level) {
    const l = Math.min(NEMESIS.maxLevel, Math.max(1, level));
    return { hpMul: 1 + 0.25 * l, armorBonus: 2 * l, costMul: 1 + 0.5 * l };
  }

  /** С чем немезида возвращается на сцену: та же личность, здоровье и броня по уровню. */
  static spawnOpts(r) {
    const { hpMul, armorBonus } = NemesisMemory.boost(r.level);
    return { hpMul, armorBonus, tag: r.id, personaKey: r.personaKey };
  }

  nemesisOf(mobId) {
    return this.tracked.get(mobId)?.nemesisId ?? null;
  }

  record(id) {
    return this.records.get(id) ?? null;
  }

  /** Конец сессии: живые на сцене немезиды растут в уровне, кандидаты забываются. */
  endSession() {
    for (const mobId of [...this.tracked.keys()]) this.onMobLeft(mobId);
    this.tracked.clear();
    this.alive.clear();
    this.lastPromotion = -1e9;
  }

  toJSON() {
    return { version: 1, nextId: this.nextId, max: this.max, records: [...this.records.values()].map((r) => ({ ...r, tactics: { ...r.tactics } })) };
  }

  static fromJSON(json) {
    if (!json || json.version !== 1) throw new Error("NemesisMemory: неизвестный формат");
    const m = new NemesisMemory({ max: json.max });
    m.nextId = json.nextId ?? 1;
    for (const r of json.records ?? []) {
      if (typeof r.id !== "string" || typeof r.kind !== "string") continue;
      m.records.set(r.id, { ...r, tactics: { ...(r.tactics ?? {}) } });
    }
    return m;
  }
}
