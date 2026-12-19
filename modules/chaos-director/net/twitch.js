/**
 * Живое подключение к Twitch EventSub по WebSocket (сеть, вне Системы B): session_welcome → подписки Helix →
 * уведомления; session_reconnect, повторы уведомлений и отзывы подписок. Разбор — parseTwitch (src/adapters/twitch.js).
 */
import { TWITCH_SOCKET, TWITCH_HELIX, TWITCH_SUBSCRIPTIONS, parseTwitch } from "../src/adapters/twitch.js";

/**
 * Живое подключение к Twitch EventSub.
 * @param {object} o
 * @param {string} o.token токен пользователя (scope bits:read, channel:read:subscriptions, user:read:chat)
 * @param {string} o.clientId Client-Id приложения Twitch
 * @param {string} o.broadcasterId id канала
 * @param {string} [o.userId] id пользователя, читающего чат (по умолчанию — сам канал)
 * @param {Function} o.WebSocket
 * @param {Function} o.fetch
 * @param {(e: object) => void} o.onEvent
 * @param {(s: string, info?: object) => void} [o.onStatus]
 */
export class TwitchEventSubClient {
  constructor({ token, clientId, broadcasterId, userId = broadcasterId, WebSocket, fetch, onEvent, onStatus = () => {}, socketUrl = TWITCH_SOCKET, helix = TWITCH_HELIX, rates }) {
    if (!token || !clientId || !broadcasterId) throw new Error("Twitch: нужны token, clientId и broadcasterId");
    Object.assign(this, { token, clientId, broadcasterId, userId, WS: WebSocket, fetch, onEvent, onStatus, socketUrl, helix, rates });
    this.ws = null;
    this.sessionId = null;
    this.seen = new Set(); // id сообщений: Twitch может повторить уведомление
    this.received = 0;
  }

  async subscribe(sessionId) {
    const made = [];
    for (const s of TWITCH_SUBSCRIPTIONS) {
      const condition = {};
      for (const k of s.condition) condition[k] = k === "user_id" ? this.userId : this.broadcasterId;
      const r = await this.fetch(`${this.helix}/eventsub/subscriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Client-Id": this.clientId, "Content-Type": "application/json" },
        body: JSON.stringify({ type: s.type, version: s.version, condition, transport: { method: "websocket", session_id: sessionId } }),
      });
      if (!r.ok) throw new Error(`Twitch ${s.type}: HTTP ${r.status}`);
      made.push(s.type);
    }
    return made;
  }

  /** Подключиться; промис выполняется после создания подписок. */
  connect(url = this.socketUrl) {
    this.onStatus("connecting", { url });
    const ws = new this.WS(url);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      let ready = false;
      ws.onerror = (e) => {
        this.onStatus("error", { message: String(e?.message ?? e) });
        if (!ready) reject(new Error("Twitch: ошибка сокета"));
      };
      ws.onclose = () => this.onStatus("closed");
      ws.onmessage = async (m) => {
        let msg;
        try {
          msg = JSON.parse(typeof m.data === "string" ? m.data : String(m.data));
        } catch {
          return;
        }
        const kind = msg.metadata?.message_type;
        try {
          if (kind === "session_welcome") {
            const first = !this.sessionId;
            this.sessionId = msg.payload.session.id;
            // после session_reconnect подписки переносятся Twitch сами
            if (first) await this.subscribe(this.sessionId);
            ready = true;
            this.onStatus("subscribed", { session: this.sessionId });
            resolve(this);
          } else if (kind === "session_reconnect") {
            const next = msg.payload.session.reconnect_url;
            this.onStatus("reconnect", { url: next });
            const old = this.ws;
            this.connect(next).then(() => old.close(), (err) => this.onStatus("error", { message: String(err?.message ?? err) }));
          } else if (kind === "notification") {
            const id = msg.metadata.message_id;
            if (this.seen.has(id)) return;
            this.seen.add(id);
            if (this.seen.size > 10000) this.seen.delete(this.seen.values().next().value);
            for (const e of parseTwitch(msg, { rates: this.rates })) {
              this.received++;
              this.onEvent(e);
            }
          } else if (kind === "revocation") {
            this.onStatus("revoked", { type: msg.payload?.subscription?.type, status: msg.payload?.subscription?.status });
          }
        } catch (err) {
          this.onStatus("error", { message: String(err?.message ?? err) });
          if (!ready) reject(err);
        }
      };
    });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}
