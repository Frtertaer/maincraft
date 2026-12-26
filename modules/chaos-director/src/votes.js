/**
 * Голосование чата «выбери пытку».
 *
 * - Варианты — воздействия каталога; голос «!N» в чате; один зритель — один голос, повторный голос заменяет
 *   прежний (передумать можно до конца).
 * - Платный голос (донат с «!N») весит 1 + floor(ценность / voteValue), не больше maxWeight: голоса можно купить,
 *   но не бесконечно.
 * - Ничья решается в пользу более мягкой пытки (меньше класс опасности, затем дешевле) — анти-фрустрация.
 * - Если не проголосовал никто, выбирает режиссёр (сидированный генератор, детерминированно).
 */
export class Vote {
  /**
   * @param {object} o
   * @param {string} o.id
   * @param {Array<{effect: string, args?: object}>} o.options
   * @param {number} o.startAt с
   * @param {number} o.endAt с
   * @param {object} o.catalog
   * @param {number} [o.voteValue] ₽ за дополнительный вес платного голоса
   * @param {number} [o.maxWeight]
   */
  constructor({ id, options, startAt, endAt, catalog, voteValue = 100, maxWeight = 10 }) {
    if (!options?.length) throw new Error("Vote: нет вариантов");
    this.id = id;
    this.options = options;
    this.startAt = startAt;
    this.endAt = endAt;
    this.catalog = catalog;
    this.voteValue = voteValue;
    this.maxWeight = maxWeight;
    this.ballots = new Map(); // зритель → {option, weight}
    this.cast = 0;
    this.rejected = 0;
  }

  open(t) {
    return t >= this.startAt && t < this.endAt;
  }

  /**
   * Голос зрителя.
   * @param {string} user
   * @param {number} n номер варианта, с 1
   * @param {number} t
   * @param {number} [value] ценность платного голоса, ₽
   * @returns {boolean} принят ли голос
   */
  vote(user, n, t, value = 0) {
    if (!this.open(t) || !Number.isInteger(n) || n < 1 || n > this.options.length) {
      this.rejected++;
      return false;
    }
    const prev = this.ballots.get(user);
    const paid = Math.min(this.maxWeight, 1 + Math.floor(Math.max(0, value) / this.voteValue));
    // платный вес не сгорает, если зритель потом передумал бесплатным голосом
    const weight = Math.max(paid, prev?.weight ?? 1);
    this.ballots.set(user, { option: n - 1, weight });
    this.cast++;
    return true;
  }

  tally() {
    const t = new Array(this.options.length).fill(0);
    for (const b of this.ballots.values()) t[b.option] += b.weight;
    return t;
  }

  /** Победитель: индекс варианта. rng нужен, только если голосов нет. */
  winner(rng) {
    const t = this.tally();
    const total = t.reduce((a, b) => a + b, 0);
    if (total === 0) return rng.int(0, this.options.length - 1);
    let best = 0;
    for (let i = 1; i < t.length; i++) {
      if (t[i] > t[best] || (t[i] === t[best] && this.milder(i, best))) best = i;
    }
    return best;
  }

  milder(i, j) {
    const a = this.catalog[this.options[i].effect];
    const b = this.catalog[this.options[j].effect];
    if (a.danger !== b.danger) return a.danger < b.danger;
    if (a.price !== b.price) return a.price < b.price;
    return i < j;
  }

  snapshot(t) {
    return {
      id: this.id,
      options: this.options.map((o, i) => ({ n: i + 1, effect: o.effect, title: this.catalog[o.effect].title })),
      tally: this.tally(),
      voters: this.ballots.size,
      left: +Math.max(0, this.endAt - t).toFixed(1),
    };
  }
}
