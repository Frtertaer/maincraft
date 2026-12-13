/**
 * Соединение show-сервиса с мостом плагина Paper: клиент роли operator (одна сессия на весь сервис), мир, режим
 * сервера и команды наверх. operator — потому что через сервис режим переключает консоль владельца (её токен
 * сервиса тоже роли operator; токен сайта роли app режим не меняет ни здесь, ни наверху).
 * Токен — готовый (SHOW_BRIDGE_TOKEN) или выпущенный здесь из секрета моста; выпущенный обновляется заранее, до
 * истечения, и уходит в следующее подключение или resume. У готового роль берётся из него самого: с токеном роли app
 * сервис работает, но control.mode наверху получит forbidden.
 */
import { BridgeClient } from "../../bridge/src/client.js";
import { issueToken } from "../../bridge/src/token.js";
import { ROLES } from "../../bridge/src/protocol.js";

/** Роль из токена моста без проверки подписи (её проверяет плагин): base64url(JSON {role, …}) + "." + подпись. */
export function tokenRole(token) {
  try {
    const role = JSON.parse(Buffer.from(String(token).split(".")[0], "base64url").toString("utf8"))?.role;
    return typeof role === "string" && ROLES[role] ? role : null;
  } catch {
    return null;
  }
}

const WANT = ["world", "bot", "warden", "director", "persona", "chaos", "telemetry", "mode"];

export class Upstream {
  /**
   * @param {object} o
   * @param {string} o.url
   * @param {string|null} [o.token] готовый токен (роль operator; app — без смены режима)
   * @param {string|null} [o.secret] секрет моста: выпускать токен самим
   * @param {number} [o.tokenTtlSec]
   * @param {(msg: object) => void} o.onMessage
   * @param {(state: string, info?: object) => void} [o.onState]
   * @param {() => number} [o.now]
   * @param {object} [o.timers]
   * @param {typeof WebSocket} [o.WebSocketImpl]
   */
  constructor({ url, token = null, secret = null, tokenTtlSec = 12 * 3600, onMessage, onState, now = () => Date.now(), timers = globalThis, WebSocketImpl }) {
    if (!token && !secret) throw new Error("Upstream: нужен token или secret");
    this.url = url;
    this.secret = secret;
    this.tokenTtlSec = tokenTtlSec;
    this.now = now;
    this.timers = timers;
    this.onStateCb = onState;
    this.since = now();
    this.mode = null; // {mode, label, since, source} сервера наверху
    this.tokenExp = null;
    this.refreshTimer = null;
    this.role = token ? tokenRole(token) : "operator";
    if (!this.role) throw new Error("Upstream: токен моста испорчен или с незнакомой ролью");
    this.client = new BridgeClient({
      url,
      token: token ?? this.mint(),
      role: this.role,
      want: WANT,
      now,
      timers,
      ...(WebSocketImpl ? { WebSocketImpl } : {}),
      onMessage: (msg) => {
        if (msg.t === "welcome" && (msg.d?.mode === "clean" || msg.d?.mode === "show")) this.mode = { mode: msg.d.mode, label: null, since: null, source: "welcome" };
        if (msg.t === "mode.state" && (msg.d?.mode === "clean" || msg.d?.mode === "show")) this.mode = { ...msg.d };
        onMessage(msg);
      },
      onState: (state, info) => {
        this.since = now();
        this.onStateCb?.(state, info);
      },
    });
  }

  /** Новый токен роли operator из секрета моста; null, если сервис работает с готовым токеном. */
  mint() {
    if (!this.secret) return null;
    const nowSec = Math.floor(this.now() / 1000);
    this.tokenExp = nowSec + this.tokenTtlSec;
    return issueToken(this.secret, { role: "operator", exp: this.tokenExp, sub: "show-service" }, nowSec);
  }

  start() {
    this.client.start();
    if (this.secret) {
      // обновлять на середине срока: следующий connect или resume уйдёт уже с новым токеном
      const every = Math.max(60, Math.floor(this.tokenTtlSec / 2)) * 1000;
      const refresh = () => {
        this.client.token = this.mint();
        this.refreshTimer = this.timers.setTimeout(refresh, every);
      };
      this.refreshTimer = this.timers.setTimeout(refresh, every);
    }
  }

  stop() {
    if (this.refreshTimer) this.timers.clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.client.stop();
  }

  get state() {
    return this.client.state;
  }

  get world() {
    return this.client.world;
  }

  get open() {
    return this.client.state === "open";
  }

  /**
   * Команда наверх. Без связи — сразу отказ upstream_down (очередь неподтверждённых команд клиента — для
   * переподключений, а не для простоя: пользователь сайта должен сразу узнать, что сервер недоступен).
   * requestId — свой (очередь донатов узнаёт по нему chaos.event плагина на свои команды); нет — выдаст клиент.
   */
  async control(t, d, { timeoutMs, requestId } = {}) {
    if (!this.open) return { ok: false, reason: "upstream_down" };
    const ack = await this.client.control(t, d, { ...(timeoutMs ? { timeoutMs } : {}), ...(requestId ? { requestId } : {}) });
    const { requestId: _drop, ...rest } = ack ?? {};
    return rest;
  }

  /** Состояние для /health и /state: без адреса токена и секрета. */
  status() {
    const s = this.client.stats;
    return {
      state: this.client.state,
      role: this.role,
      since: this.since,
      rttMs: s.rttMs,
      reconnects: s.reconnects,
      resumed: s.resumed,
      messages: s.messages,
      tokenExp: this.tokenExp,
    };
  }
}
