/**
 * Последние события сервиса для REST (/api/v1/events): кольцо фиксированного размера с растущим id. Сайт опрашивает
 * с after=<последний id> и получает только новое; если after старше кольца, oldest показывает, что часть потеряна.
 */
import { pushCapped } from "../../core/src/ring-buffer.js";

export class EventLog {
  constructor(keep = 500, now = () => Date.now()) {
    this.keep = keep;
    this.now = now;
    this.items = [];
    this.nextId = 1;
  }

  push(t, d) {
    const e = { id: this.nextId++, at: this.now(), t, d };
    pushCapped(this.items, e, this.keep);
    return e;
  }

  /**
   * @param {number} after вернуть события с id > after
   * @param {{limit?: number, types?: Set<string>|null}} [o]
   */
  since(after = 0, { limit = 100, types = null } = {}) {
    const events = [];
    for (const e of this.items) {
      if (e.id <= after) continue;
      if (types && !types.has(e.t)) continue;
      events.push(e);
      if (events.length >= limit) break;
    }
    return { events, last: this.nextId - 1, oldest: this.items.length ? this.items[0].id : null };
  }
}
