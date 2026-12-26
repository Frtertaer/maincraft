/**
 * Живое подключение к DonationAlerts (сеть, вне Системы B): OAuth → WebSocket Centrifugo v2 → подписка на канал
 * донатов. Разбор донатов — чистая функция parseDonationAlerts (src/adapters/donationalerts.js); здесь только протокол.
 * WebSocket, fetch и таймеры передаются снаружи: в приложении — настоящие, в тестах — моки.
 *
 * Протокол — как у официального клиента centrifuge-js 2.8:
 * - ответы и донаты, готовые вместе, сервер кладёт в один кадр, по JSON в строке;
 * - раз в 25 с тишины клиент шлёт ping; за 5 с не пришло ничего — соединение мертво (сменилась сеть, пропал сервер):
 *   сокет об этом не узнает, а донаты молча перестали бы приходить;
 * - отказ приходит полем error, снятая сервером подписка — сообщением типа 3.
 *
 * Один объект — одно подключение: после конца он не переподключается сам. Переподключение с паузой и счётчиками —
 * DonationAlertsLive (modules/donations/src/da-live.js).
 */
import { DA_API, DA_SOCKET, parseDonationAlerts } from "../src/adapters/donationalerts.js";

/** Методы Centrifugo v2; подключение — без метода. */
const SUBSCRIBE = 1;
const PING = 7;
/** Тип сообщения: сервер снял подписку. */
const UNSUBSCRIBED = 3;

export const DA_PING = Object.freeze({ pingEveryMs: 25_000, pongWaitMs: 5_000 });

/**
 * Живое подключение к DonationAlerts.
 * @param {object} o
 * @param {string} o.token OAuth-токен стримера (scope oauth-user-show oauth-donation-subscribe)
 * @param {Function} o.WebSocket конструктор WebSocket (globalThis.WebSocket в Node 22 и браузере)
 * @param {Function} o.fetch fetch
 * @param {(e: object) => void} o.onEvent ViewerEvent
 * @param {(s: string, info?: object) => void} [o.onStatus] "connecting" | "subscribed" | "closed" (конец после
 *   подписки: {reason}) | "error" (донат не обработан: {message})
 * @param {object} [o.params] переопределение DA_PING
 * @param {object} [o.timers]
 */
export class DonationAlertsClient {
  constructor({ token, WebSocket, fetch, onEvent, onStatus = () => {}, api = DA_API, socketUrl = DA_SOCKET, rates, params = {}, timers = globalThis }) {
    if (!token) throw new Error("DonationAlerts: нет токена");
    Object.assign(this, { token, WS: WebSocket, fetch, onEvent, onStatus, api, socketUrl, rates, timers });
    this.p = { ...DA_PING, ...params };
    this.ws = null;
    this.channel = null;
    this.phase = "idle"; // idle | connecting | subscribing | subscribed | ended
    this.waiting = null; // {resolve, reject} того, кто ждёт connect()
    this.abort = new AbortController();
    this.timer = null;
    this.lastId = 0;
    this.received = 0;
  }

  async request(path, init = {}) {
    const headers = { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...(init.headers ?? {}) };
    const fail = (why) => new Error(`DonationAlerts ${path}: ${why}`);
    let r;
    try {
      r = await this.fetch(`${this.api}${path}`, { ...init, headers, signal: this.abort.signal });
    } catch (e) {
      throw fail(e?.cause?.code ?? "нет связи");
    }
    if (!r.ok) throw fail(`HTTP ${r.status}`);
    return r.json().catch(() => {
      throw fail("ответ не JSON");
    });
  }

  /** Подключиться и подписаться. Промис выполняется после подписки на канал донатов. */
  async connect() {
    this.onStatus("connecting");
    this.phase = "connecting";
    const user = (await this.request("/user/oauth"))?.data;
    if (this.phase === "ended") throw new Error("DonationAlerts: подключение закрыто"); // пока API думал, подключение отменили
    if (user?.id == null || typeof user.socket_connection_token !== "string") throw new Error("DonationAlerts /user/oauth: нет id или токена сокета");
    this.channel = `$alerts:donation_${user.id}`;
    const ws = new this.WS(this.socketUrl);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      ws.onopen = () => this.send({ params: { token: user.socket_connection_token } });
      ws.onerror = () => this.end("ошибка сокета");
      ws.onclose = (e) => this.end(`сокет закрыт${this.waiting ? " до подписки" : ""}${typeof e?.code === "number" ? ` (код ${e.code})` : ""}`);
      ws.onmessage = (m) => this.frame(typeof m.data === "string" ? m.data : String(m.data));
    });
  }

  send(command) {
    this.lastId++;
    this.ws.send(JSON.stringify({ ...command, id: this.lastId }));
  }

  frame(text) {
    for (const line of text.split("\n")) {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // перевод строки в конце кадра
      }
      if (this.phase === "ended") return;
      this.message(msg);
    }
    if (this.phase === "subscribed") this.watch();
  }

  message(msg) {
    if (msg?.error && this.waiting) return this.end(`отказ Centrifugo (код ${msg.error.code})`);
    if (this.phase === "connecting" && msg?.id === 1 && msg.result?.client) {
      this.phase = "subscribing";
      this.subscribe(msg.result.client).catch((e) => this.end(e));
    } else if (this.phase === "subscribing" && msg?.id === 2) {
      this.phase = "subscribed";
      this.onStatus("subscribed", { channel: this.channel });
      this.waiting.resolve(this);
      this.waiting = null;
    } else if (this.channel && msg?.result?.channel === this.channel) {
      if (msg.result.type === UNSUBSCRIBED) return this.end("сервер снял подписку");
      this.donations(msg);
    }
  }

  async subscribe(client) {
    const r = await this.request("/centrifuge/subscribe", { method: "POST", body: JSON.stringify({ channels: [this.channel], client }) });
    if (this.phase === "ended") return;
    const channel = r?.channels?.find?.((c) => c.channel === this.channel);
    if (!channel) throw new Error("DonationAlerts: нет токена канала");
    this.send({ params: { channel: this.channel, token: channel.token }, method: SUBSCRIBE });
  }

  donations(msg) {
    try {
      for (const e of parseDonationAlerts(msg, { rates: this.rates })) {
        this.received++;
        this.onEvent(e);
      }
    } catch (err) {
      this.onStatus("error", { message: String(err?.message ?? err) });
    }
  }

  /** Тишина — спросить сервер; молчит и после этого — соединение мертво. */
  watch() {
    this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.send({ method: PING });
      this.timer = this.timers.setTimeout(() => this.end("сервер не отвечает"), this.p.pongWaitMs);
    }, this.p.pingEveryMs);
  }

  /** Конец подключения: до подписки — отказ connect(), после — onStatus("closed"). */
  end(why) {
    if (this.phase === "ended") return;
    const { waiting } = this;
    this.close();
    const reason = why instanceof Error ? why.message : `DonationAlerts: ${why}`;
    if (waiting) waiting.reject(new Error(reason));
    else this.onStatus("closed", { reason });
  }

  /** Закрыть молча: этого хотел владелец объекта. */
  close() {
    this.phase = "ended";
    this.waiting = null;
    this.timers.clearTimeout(this.timer);
    this.abort.abort();
    this.ws?.close();
  }
}
