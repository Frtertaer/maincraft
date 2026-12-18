/**
 * Шина событий зрителей: адаптеры и симулятор кладут ViewerEvent, режиссёр забирает пачкой раз в обновление.
 *
 * Гарантии:
 * - повтор доставки (тот же source + id: переподключение Centrifugo, повтор уведомления EventSub, перекрытие
 *   страниц YouTube) отсеивается; память ключей ограничена (старые вытесняются первыми);
 * - платные события не теряются никогда: их очередь не ограничена;
 * - чат ограничен maxChat: при переполнении (рейд, спам) вытесняется самое старое сообщение чата, это считается;
 * - порядок выдачи — порядок прихода (платные и чат вперемешку, как пришли).
 */
import { normalize, isPaid } from "./events.js";

export class ViewerBus {
  constructor({ maxChat = 2000, dedupeKeys = 100_000, rates } = {}) {
    this.maxChat = maxChat;
    this.dedupeKeys = dedupeKeys;
    this.rates = rates;
    this.seen = new Set();
    this.paid = [];
    this.chat = [];
    this.seq = 0;
    this.stats = { received: 0, duplicates: 0, invalid: 0, paid: 0, chat: 0, chatDropped: 0, maxDepth: 0, value: 0 };
    this.errors = [];
  }

  /**
   * @param {object} e ViewerEvent или сырое событие той же формы (будет нормализовано)
   * @returns {"ok"|"duplicate"|"invalid"}
   */
  push(e) {
    this.stats.received++;
    let ev = e;
    if (!Object.isFrozen(e)) {
      try {
        ev = normalize(e, this.rates);
      } catch (err) {
        this.stats.invalid++;
        if (this.errors.length < 50) this.errors.push(String(err.message));
        return "invalid";
      }
    }
    const key = `${ev.source}:${ev.id}`;
    if (this.seen.has(key)) {
      this.stats.duplicates++;
      return "duplicate";
    }
    this.seen.add(key);
    if (this.seen.size > this.dedupeKeys) this.seen.delete(this.seen.values().next().value);
    const item = { seq: ++this.seq, ev };
    if (isPaid(ev)) {
      this.paid.push(item);
      this.stats.paid++;
      this.stats.value += ev.value;
    } else {
      this.chat.push(item);
      this.stats.chat++;
      if (this.chat.length > this.maxChat) {
        this.chat.shift();
        this.stats.chatDropped++;
      }
    }
    const depth = this.paid.length + this.chat.length;
    if (depth > this.stats.maxDepth) this.stats.maxDepth = depth;
    return "ok";
  }

  depth() {
    return this.paid.length + this.chat.length;
  }

  /** Ключи source:id, принятые до перезапуска (журнал донатов): их повтор — duplicate. */
  remember(keys) {
    for (const key of keys) {
      this.seen.add(key);
      if (this.seen.size > this.dedupeKeys) this.seen.delete(this.seen.values().next().value);
    }
  }

  /** События в порядке прихода (не больше limit). */
  drain(limit = Infinity) {
    const out = [];
    let i = 0;
    let j = 0;
    while (out.length < limit && (i < this.paid.length || j < this.chat.length)) {
      if (j >= this.chat.length || (i < this.paid.length && this.paid[i].seq < this.chat[j].seq)) out.push(this.paid[i++].ev);
      else out.push(this.chat[j++].ev);
    }
    this.paid.splice(0, i);
    this.chat.splice(0, j);
    return out;
  }
}
