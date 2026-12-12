/**
 * Живое подключение к DonationAlerts (сеть, вне Системы B): OAuth → WebSocket Centrifugo → подписка на канал донатов.
 * Разбор донатов — чистая функция parseDonationAlerts (src/adapters/donationalerts.js); здесь только протокол.
 * WebSocket и fetch передаются снаружи: в приложении — настоящие, в тестах — моки.
 *
 * Одно подключение — один объект: после закрытия сокета он не переподключается сам. Переподключение с паузой
 * и счётчиками — DonationAlertsLive (modules/donations/src/da-live.js).
 */
import { DA_API, DA_SOCKET, parseDonationAlerts } from "../src/adapters/donationalerts.js";

/**
 * Живое подключение к DonationAlerts.
 * @param {object} o
 * @param {string} o.token OAuth-токен стримера (scope oauth-user-show oauth-donation-subscribe)
 * @param {Function} o.WebSocket конструктор WebSocket (globalThis.WebSocket в Node 22 и браузере)
 * @param {Function} o.fetch fetch
 * @param {(e: object) => void} o.onEvent ViewerEvent
 * @param {(s: string, info?: object) => void} [o.onStatus] "connecting" | "subscribed" | "closed" | "error"
 */
export class DonationAlertsClient {
  constructor({ token, WebSocket, fetch, onEvent, onStatus = () => {}, api = DA_API, socketUrl = DA_SOCKET, rates }) {
    if (!token) throw new Error("DonationAlerts: нет токена");
    Object.assign(this, { token, WS: WebSocket, fetch, onEvent, onStatus, api, socketUrl, rates });
    this.ws = null;
    this.client = null;
    this.channel = null;
    this.received = 0;
  }

  async request(path, init = {}) {
    const r = await this.fetch(`${this.api}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    if (!r.ok) throw new Error(`DonationAlerts ${path}: HTTP ${r.status}`);
    return r.json();
  }

  /** Подключиться и подписаться. Промис выполняется после подписки на канал донатов. */
  async connect() {
    this.onStatus("connecting");
    const user = (await this.request("/user/oauth")).data;
    this.channel = `$alerts:donation_${user.id}`;
    const ws = new this.WS(this.socketUrl);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      let step = 0;
      ws.onopen = () => ws.send(JSON.stringify({ params: { token: user.socket_connection_token }, id: 1 }));
      ws.onerror = (e) => {
        this.onStatus("error", { message: String(e?.message ?? "ошибка сокета") });
        if (step < 2) reject(new Error("DonationAlerts: ошибка сокета"));
      };
      // сокет закрылся до подписки: промис обязан завершиться, иначе тот, кто ждёт connect(), ждёт вечно
      ws.onclose = (e) => {
        if (step < 2) reject(new Error(`DonationAlerts: сокет закрыт до подписки${typeof e?.code === "number" ? ` (код ${e.code})` : ""}`));
        this.onStatus("closed", { code: typeof e?.code === "number" ? e.code : null });
      };
      ws.onmessage = async (m) => {
        let msg;
        try {
          msg = JSON.parse(typeof m.data === "string" ? m.data : String(m.data));
        } catch {
          return;
        }
        try {
          if (step === 0 && msg.id === 1 && msg.result?.client) {
            step = 1;
            this.client = msg.result.client;
            const sub = await this.request("/centrifuge/subscribe", { method: "POST", body: JSON.stringify({ channels: [this.channel], client: this.client }) });
            const ch = sub.channels?.find((c) => c.channel === this.channel);
            if (!ch) throw new Error("DonationAlerts: нет токена канала");
            ws.send(JSON.stringify({ params: { channel: this.channel, token: ch.token }, method: 1, id: 2 }));
          } else if (step === 1 && msg.id === 2) {
            step = 2;
            this.onStatus("subscribed", { channel: this.channel });
            resolve(this);
          } else if (msg.result?.channel === this.channel) {
            for (const e of parseDonationAlerts(msg, { rates: this.rates })) {
              this.received++;
              this.onEvent(e);
            }
          }
        } catch (err) {
          this.onStatus("error", { message: String(err?.message ?? err) });
          if (step < 2) reject(err);
        }
      };
    });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}
