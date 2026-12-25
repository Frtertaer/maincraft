/**
 * DonationAlerts вживую с переподключением: DonationAlertsClient (modules/chaos-director/net) делает одно
 * подключение по документированному порядку (OAuth → Centrifugo → подписка) и замечает, что оно мертво; здесь — жизнь
 * вокруг него: таймаут подключения, пауза перед повтором (1 с, 2 с, 4 с … до maxMs, с разбросом, чтобы не бить в API
 * одновременно со всеми), счётчики для /api/v1/state. Повтор доната после переподключения отсеет шина (source + id).
 *
 * Токен стримера (scope oauth-user-show oauth-donation-subscribe) не попадает ни в статус, ни в лог: ошибки
 * называют только путь API и HTTP-код.
 */
import { DonationAlertsClient } from "../../chaos-director/net/donationalerts.js";
import { DA_API, DA_SOCKET } from "../../chaos-director/src/adapters/donationalerts.js";

export const DA_LIVE = Object.freeze({ minMs: 1000, maxMs: 60_000, connectTimeoutMs: 15_000 });
const MAX_ERROR = 120;

export class DonationAlertsLive {
  /**
   * @param {object} o
   * @param {string} o.token
   * @param {(e: object) => void} o.onEvent ViewerEvent
   * @param {Function} [o.WebSocket]
   * @param {Function} [o.fetch]
   * @param {string} [o.api] для эмулятора: http://127.0.0.1:<порт>/api/v1
   * @param {string} [o.socketUrl] для эмулятора: ws://127.0.0.1:<порт>/connection/websocket
   * @param {object} [o.rates]
   * @param {object} [o.params] переопределение DA_LIVE и DA_PING (net/donationalerts.js)
   * @param {(line: string) => void} [o.log]
   * @param {() => number} [o.now]
   * @param {() => number} [o.random]
   * @param {object} [o.timers]
   */
  constructor({ token, onEvent, WebSocket = globalThis.WebSocket, fetch = globalThis.fetch, api = DA_API, socketUrl = DA_SOCKET, rates, params = {}, log = () => {}, now = () => Date.now(), random = Math.random, timers = globalThis }) {
    if (!token) throw new Error("DonationAlerts: нет токена");
    this.opts = { token, WebSocket, fetch, api, socketUrl, rates, params, timers };
    this.onEvent = onEvent;
    this.p = { ...DA_LIVE, ...params };
    this.log = log;
    this.now = now;
    this.random = random;
    this.timers = timers;
    this.client = null;
    this.running = false;
    this.timer = null;
    this.attempt = 0;
    this.state = "idle"; // idle | connecting | subscribed | retrying | stopped
    this.since = now();
    this.nextAt = null;
    this.lastError = null;
    this.stats = { connects: 0, subscribed: 0, reconnects: 0, received: 0, failures: 0 };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop() {
    this.running = false;
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
    const c = this.client;
    this.client = null;
    c?.close();
    this.setState("stopped");
  }

  setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.since = this.now();
  }

  async connect() {
    if (!this.running) return;
    this.timer = null;
    this.nextAt = null;
    this.stats.connects++;
    this.setState("connecting");
    const c = new DonationAlertsClient({
      ...this.opts,
      onEvent: (e) => {
        if (c !== this.client) return;
        this.stats.received++;
        this.onEvent(e);
      },
      onStatus: (s, info) => {
        if (s === "closed") this.lost(c, info.reason);
        else if (s === "error") this.log(`DonationAlerts: донат не обработан: ${info.message}`);
      },
    });
    this.client = c;
    let timeout = null;
    try {
      await Promise.race([
        c.connect(),
        new Promise((_, reject) => {
          timeout = this.timers.setTimeout(() => reject(new Error("DonationAlerts: таймаут подключения")), this.p.connectTimeoutMs);
        }),
      ]);
      if (c !== this.client) return; // остановлен или заменён, пока шло подключение
      this.attempt = 0;
      this.stats.subscribed++;
      this.lastError = null;
      this.setState("subscribed");
      this.log("DonationAlerts: подписка на донаты есть");
    } catch (e) {
      if (c !== this.client) return;
      this.lost(c, String(e?.message ?? e));
    } finally {
      if (timeout) this.timers.clearTimeout(timeout);
    }
  }

  /** Связь потеряна или не установлена: закрыть и назначить повтор. */
  lost(c, reason) {
    if (c !== this.client || !this.running) return;
    this.client = null;
    c.close();
    this.stats.failures++;
    this.lastError = reason.slice(0, MAX_ERROR);
    const delay = Math.min(this.p.maxMs, this.p.minMs * 2 ** Math.min(this.attempt, 16)) * (0.75 + 0.5 * this.random());
    this.attempt++;
    this.stats.reconnects++;
    this.nextAt = this.now() + delay;
    this.setState("retrying");
    this.log(`${this.lastError}; повтор через ${(delay / 1000).toFixed(1)} с`);
    this.timer = this.timers.setTimeout(() => this.connect(), delay);
  }

  status() {
    return {
      enabled: true,
      state: this.state,
      since: this.since,
      nextRetryInMs: this.nextAt === null ? null : Math.max(0, Math.round(this.nextAt - this.now())),
      lastError: this.lastError,
      ...this.stats,
    };
  }
}
