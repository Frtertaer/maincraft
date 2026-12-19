/**
 * Шина событий: синхронная доставка (publish) и отложенная очередь с ограничением (enqueue + flush),
 * чтобы события из сети/зрителей применялись один раз за тик или кадр, а не в момент прихода.
 */
export class EventBus {
  constructor({ maxQueue = 4096 } = {}) {
    this.handlers = new Map(); // тип → Set(handler); "*" — все события
    this.queue = [];
    this.maxQueue = maxQueue;
    this.dropped = 0;
  }

  on(type, handler) {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  publish(type, payload) {
    const direct = this.handlers.get(type);
    if (direct) for (const h of direct) h(payload, type);
    const prefix = type.includes(".") ? this.handlers.get(type.slice(0, type.indexOf(".")) + ".*") : null;
    if (prefix) for (const h of prefix) h(payload, type);
    const all = this.handlers.get("*");
    if (all) for (const h of all) h(payload, type);
  }

  /** Поставить событие в очередь; при переполнении вытесняется самое старое (и считается). */
  enqueue(type, payload) {
    if (this.queue.length >= this.maxQueue) {
      this.queue.shift();
      this.dropped++;
    }
    this.queue.push({ type, payload });
  }

  /** Доставить накопленные события (не больше limit за вызов). Возвращает число доставленных. */
  flush(limit = Infinity) {
    let n = 0;
    while (this.queue.length && n < limit) {
      const { type, payload } = this.queue.shift();
      this.publish(type, payload);
      n++;
    }
    return n;
  }
}
