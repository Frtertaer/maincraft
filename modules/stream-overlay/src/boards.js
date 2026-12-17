/**
 * Чистая логика панелей хаоса на оверлее (без canvas): доска заказов зрителей с копилками и голосование.
 * Время — миллисекунды кадра (performance.now); speed — во сколько раз время источника быстрее реального
 * (песочница может идти ускоренно), обратные отсчёты идут в реальном времени показа.
 * Тестируется в Node.
 */

/** Причины ожидания и отказов (лимитер, режиссёр, хост песочницы или игры) для подписи строки. */
export const REASON_TITLES = Object.freeze({
  cooldown: "кулдаун",
  gap: "пауза между опасными",
  tokens: "лимит опасности",
  risk: "бот в опасности",
  projected: "прогноз риска",
  capacity: "предел мобов",
  vote_running: "идёт голосование",
  text_review: "проверка текста",
  wait: "долгое ожидание",
  no_spot: "нет места вне взгляда",
  no_warden: "Вардена нет",
  warden_far: "Варден далеко",
  warden_busy: "Варден занят",
  not_heard: "Варден не услышал",
  no_boss: "нет босса",
  no_mob: "рядом нет мобов",
  no_scene: "нет сцены",
  error: "ошибка хоста",
});

export const reasonTitle = (r) => (r ? (REASON_TITLES[r] ?? r) : "");

/** Порядок строк: что вот-вот сработает — сверху. */
const STATUS_RANK = Object.freeze({ executing: 0, telegraph: 1, hold: 2, voting: 3, retry: 4, downgraded: 5, deferred: 6, queued: 7 });

/**
 * Доска заказов хаоса. Заказ живёт от первого события до «done»; статусы между ними меняют строку: очередь,
 * ожидание с причиной, предупреждение с обратным отсчётом, удержание до затишья, голосование, повтор, замена.
 * Готовые уходят в ленту последних (recentMax штук на recentMs). Копилки — отдельные строки с прогрессом.
 * Инвариант: seen === active.size + finished — заказ не пропадает с экрана молча (lost === 0).
 * version растёт при любой смене того, что написано на панели (ключ кеша слоя).
 */
export class ChaosBoard {
  constructor({ maxRows = 5, recentMax = 2, recentMs = 9000 } = {}) {
    this.maxRows = maxRows;
    this.recentMax = recentMax;
    this.recentMs = recentMs;
    this.active = new Map(); // id → строка
    this.recent = []; // {id, title, text, counterplay, target, danger, at}
    this.pools = new Map(); // effect → {effect, title, value, price, contributors}
    this.finishedIds = new Set();
    this.seen = 0;
    this.finished = 0;
    this.duplicates = 0;
    this.applied = 0; // событий заказов пришло (включая повторы)
    this.version = 0;
  }

  get lost() {
    return this.seen - this.active.size - this.finished;
  }

  /**
   * Событие заказа (поле order события chaos).
   * @param {{id, status, effect, title, danger, donor, donors, value, text, counterplay, inSec, reason, from, target}} o
   */
  apply(o, now, speed = 1) {
    this.applied++;
    if (this.finishedIds.has(o.id)) {
      this.duplicates++;
      return;
    }
    let row = this.active.get(o.id);
    if (!row) {
      row = { id: o.id, n: orderNumber(o.id), title: o.title, effect: o.effect, danger: o.danger, donor: o.donor, donors: o.donors ?? 1, status: o.status, reason: null, from: null, text: "", fireAt: 0, telegraphMs: 0 };
      this.active.set(o.id, row);
      this.seen++;
    }
    row.status = o.status;
    row.title = o.title;
    row.effect = o.effect;
    row.danger = o.danger;
    row.donor = o.donor;
    row.donors = o.donors ?? row.donors;
    row.reason = o.reason ?? null;
    if (o.status === "telegraph") {
      row.telegraphMs = ((o.inSec ?? 0) * 1000) / speed;
      row.fireAt = now + row.telegraphMs;
      row.text = o.text ?? "";
    } else if (o.status === "downgraded") {
      row.from = o.from ?? null;
      row.text = "";
    } else if (o.status === "queued" || o.status === "deferred" || o.status === "retry") {
      row.text = "";
    }
    if (o.status === "done") {
      this.active.delete(o.id);
      this.finishedIds.add(o.id);
      this.finished++;
      this.recent.unshift({ id: o.id, title: o.title, text: o.text ?? "", counterplay: o.counterplay ?? "", target: o.target ?? null, danger: o.danger, at: now });
      if (this.recent.length > this.recentMax) this.recent.length = this.recentMax;
    }
    this.version++;
  }

  /** Событие копилки (поле pool): value / price, contributors; closed — копилка ушла в дань. */
  applyPool(p) {
    if (p.closed) {
      if (this.pools.delete(p.effect)) this.version++;
      return;
    }
    const cur = this.pools.get(p.effect);
    if (cur && cur.value === p.value && cur.price === p.price && cur.contributors === p.contributors) return;
    this.pools.set(p.effect, { effect: p.effect, title: p.title, value: p.value, price: p.price ?? cur?.price ?? 0, contributors: p.contributors ?? cur?.contributors ?? 0 });
    this.version++;
  }

  /** Сверка копилок со снимком режиссёра {effect: value}: копилки, которых там нет, закрылись (стали заказом). */
  syncPools(values) {
    for (const effect of [...this.pools.keys()]) {
      if (!(effect in values)) {
        this.pools.delete(effect);
        this.version++;
      }
    }
    for (const [effect, value] of Object.entries(values)) {
      const p = this.pools.get(effect);
      if (p && p.value !== value) {
        p.value = value;
        this.version++;
      }
    }
  }

  /** Убрать устаревшие строки ленты последних. */
  update(now) {
    const n = this.recent.length;
    while (this.recent.length && now - this.recent[this.recent.length - 1].at > this.recentMs) this.recent.pop();
    if (this.recent.length !== n) this.version++;
  }

  /** Строки для показа: активные по срочности, не больше maxRows; hidden — сколько не влезло. */
  rows() {
    const list = [...this.active.values()].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || (a.status === "telegraph" ? a.fireAt - b.fireAt : 0) || a.n - b.n);
    return { rows: list.slice(0, this.maxRows), hidden: Math.max(0, list.length - this.maxRows) };
  }

  /** Подпись статуса строки (без обратного отсчёта: он рисуется полосой поверх кешированного слоя). */
  static statusText(row) {
    switch (row.status) {
      case "queued":
        return "в очереди";
      case "deferred":
        return `ждёт: ${reasonTitle(row.reason)}`;
      case "telegraph":
        return "предупреждение";
      case "hold":
        return "ждёт затишья";
      case "executing":
        return "срабатывает";
      case "voting":
        return "голосование";
      case "retry":
        return `повтор: ${reasonTitle(row.reason)}`;
      case "downgraded":
        return `замена: ${reasonTitle(row.reason)}`;
      default:
        return row.status;
    }
  }
}

/** Номер заказа из id «o17» — для устойчивого порядка строк. */
function orderNumber(id) {
  const n = Number(String(id).replace(/^\D+/, ""));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Голосование «выбери пытку»: варианты, вес голосов (платные голоса весомее), обратный отсчёт, победитель
 * держится holdMs после конца. version — ключ кеша слоя.
 */
export class VoteBoard {
  constructor({ holdMs = 6000 } = {}) {
    this.holdMs = holdMs;
    this.cur = null; // {id, options:[{n, title}], tally, voters, endsAt, durationMs, winner, hideAt}
    this.started = 0;
    this.ended = 0;
    this.version = 0;
  }

  /** Событие голосования (поле vote): started / running / ended. */
  apply(v, now, speed = 1) {
    const leftMs = ((v.left ?? 0) * 1000) / speed;
    if (v.status === "started" || !this.cur || this.cur.id !== v.id) {
      if (v.status === "started") this.started++;
      this.cur = { id: v.id, options: v.options, tally: v.tally, voters: v.voters, endsAt: now + leftMs, durationMs: Math.max(leftMs, 1), winner: null, hideAt: Infinity };
    } else {
      this.cur.tally = v.tally;
      this.cur.voters = v.voters;
      this.cur.endsAt = now + leftMs;
    }
    if (v.status === "ended") {
      this.ended++;
      this.cur.winner = v.winner;
      this.cur.endsAt = now;
      this.cur.hideAt = now + this.holdMs;
    }
    this.version++;
  }

  update(now) {
    if (this.cur && now >= this.cur.hideAt) {
      this.cur = null;
      this.version++;
    }
  }

  /** Доля времени голосования, что осталась (0..1). */
  left(now) {
    const c = this.cur;
    if (!c || c.winner != null) return 0;
    return Math.max(0, Math.min(1, (c.endsAt - now) / c.durationMs));
  }
}
