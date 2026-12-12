/**
 * Клиент моста для приложения, оверлея и инструментов (браузер и Node 22: глобальный WebSocket).
 *
 * - hello с токеном, ролью и каналами; при переподключении — resume {sessionId, lastSeq}.
 * - Мир: keyframe по частям, затем delta (WorldState). Без resume мир сбрасывается и ждёт keyframe.
 * - ping каждые 5 с; ни одного сообщения 15 с — соединение считается мёртвым.
 * - Переподключение с паузой 0.5 → 1 → 2 → 4 → 8 с (после welcome снова 0.5). 4401 и 4400 — не переподключаться:
 *   токен или протокол сами не исправятся.
 * - Сокет не открылся за 10 с или упал с error без close — тоже разрыв с переподключением. WebSocket в Node 22
 *   (undici) при отказе соединения шлёт только error и остаётся в CONNECTING: без этого клиент, запущенный раньше
 *   сервера, навсегда остался бы в «connecting».
 * - control(t, d) → Promise ack. Неподтверждённые команды после переподключения уходят снова с тем же requestId:
 *   сервер не исполнит их дважды.
 *
 * Таймеры и время передаются снаружи, чтобы тесты шли без реального ожидания.
 */
import { PROTO, VERSION, LIMITS, CLOSE, decode, unpack, WorldState } from "./protocol.js";

export class BridgeClient {
  /**
   * @param {object} o
   * @param {string} o.url ws:// или wss://
   * @param {string} o.token
   * @param {string} [o.role]
   * @param {string[]} [o.want] каналы
   * @param {typeof WebSocket} [o.WebSocketImpl]
   * @param {() => number} [o.now]
   * @param {{setTimeout: Function, clearTimeout: Function}} [o.timers]
   * @param {(msg: object) => void} [o.onMessage] каждое сообщение после разбора батча
   * @param {(state: string, info?: object) => void} [o.onState]
   */
  constructor({ url, token, role, want, WebSocketImpl = globalThis.WebSocket, now = () => Date.now(), timers = globalThis, limits = {}, onMessage, onState }) {
    if (!WebSocketImpl) throw new Error("BridgeClient: нет WebSocket");
    this.url = url;
    this.token = token;
    this.role = role;
    this.want = want;
    this.WS = WebSocketImpl;
    this.now = now;
    this.timers = timers;
    this.limits = { ...LIMITS, ...limits };
    this.onMessage = onMessage;
    this.onState = onState;
    this.state = "idle";
    this.ws = null;
    this.sessionId = null;
    this.lastSeq = 0;
    this.welcome = null;
    this.world = new WorldState();
    this.backoff = this.limits.backoffMinMs;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.connectTimer = null;
    this.lastHeard = 0;
    this.pending = new Map(); // requestId → {t, d, resolve, timer}
    this.requestSeq = 0;
    this.pingSeq = 0;
    this.stopped = true;
    this.stats = { connects: 0, welcomes: 0, resumed: 0, reconnects: 0, messages: 0, frames: 0, keyframes: 0, deltas: 0, seqBackwards: 0, errors: 0, rttMs: null, acks: 0, resent: 0 };
  }

  setState(state, info) {
    this.state = state;
    this.onState?.(state, info);
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(CLOSE.normal, "клиент закрыт");
      } catch {
        /* уже закрыт */
      }
    }
    for (const [, p] of this.pending) {
      this.timers.clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "stopped" });
    }
    this.pending.clear();
    this.setState("stopped");
  }

  clearTimers() {
    if (this.reconnectTimer) this.timers.clearTimeout(this.reconnectTimer);
    if (this.pingTimer) this.timers.clearTimeout(this.pingTimer);
    if (this.connectTimer) this.timers.clearTimeout(this.connectTimer);
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.connectTimer = null;
  }

  connect() {
    if (this.stopped) return;
    this.stats.connects++;
    this.setState("connecting");
    let ws;
    try {
      ws = new this.WS(this.url);
    } catch (e) {
      this.ws = null;
      this.closed(1006, String(e?.message ?? e).slice(0, 120));
      return;
    }
    this.ws = ws;
    this.connectTimer = this.timers.setTimeout(() => {
      this.connectTimer = null;
      if (this.ws === ws && ws.readyState !== 1) this.dropSocket(ws, 1006, "connect_timeout");
    }, this.limits.connectTimeoutMs);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.connectTimer) this.timers.clearTimeout(this.connectTimer);
      this.connectTimer = null;
      this.lastHeard = this.now();
      const hello = { proto: PROTO, token: this.token };
      if (this.role) hello.role = this.role;
      if (this.want) hello.want = this.want;
      if (this.sessionId) hello.resume = { sessionId: this.sessionId, lastSeq: this.lastSeq };
      this.raw("hello", hello);
      this.schedulePing();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.receive(typeof ev.data === "string" ? ev.data : String(ev.data));
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.closed(ev?.code ?? 1006, ev?.reason ?? "");
    };
    ws.onerror = () => {
      // браузер после error всегда шлёт close (он и разорвёт соединение); undici при отказе — нет
      this.timers.setTimeout(() => {
        if (this.ws === ws && ws.readyState !== 1) this.dropSocket(ws, 1006, "network_error");
      }, 0);
    };
  }

  /** Бросить сокет, который не открылся или упал без close: поздние события его уже не касаются. */
  dropSocket(ws, code, reason) {
    if (this.ws !== ws) return;
    this.ws = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onopen = () => {
      try {
        ws.close(CLOSE.normal);
      } catch {
        /* уже закрыт */
      }
    };
    try {
      ws.close(CLOSE.normal);
    } catch {
      /* CONNECTING у части реализаций не закрывается — onopen выше закроет, если всё же откроется */
    }
    this.closed(code, reason);
  }

  raw(t, d) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify({ v: VERSION, t, d }));
    return true;
  }

  schedulePing() {
    if (this.pingTimer) this.timers.clearTimeout(this.pingTimer);
    this.pingTimer = this.timers.setTimeout(() => {
      this.pingTimer = null;
      if (!this.ws) return;
      if (this.now() - this.lastHeard > this.limits.timeoutMs) {
        // соединение молчит: закрываем сами, onclose запустит переподключение
        const ws = this.ws;
        this.ws = null;
        try {
          ws.close(CLOSE.timeout, "тишина");
        } catch {
          /* уже закрыт */
        }
        this.closed(CLOSE.timeout, "timeout");
        return;
      }
      this.raw("ping", { id: ++this.pingSeq, ts: this.now() });
      this.schedulePing();
    }, this.limits.pingEveryMs);
  }

  receive(text) {
    this.lastHeard = this.now();
    this.stats.frames++;
    let m;
    try {
      m = decode(text);
    } catch {
      this.stats.errors++;
      return;
    }
    for (const msg of unpack(m)) this.handle(msg);
  }

  handle(msg) {
    this.stats.messages++;
    if (Number.isInteger(msg.seq)) {
      if (msg.seq < this.lastSeq && msg.t !== "welcome") this.stats.seqBackwards++;
      if (msg.seq > this.lastSeq) this.lastSeq = msg.seq;
    }
    switch (msg.t) {
      case "welcome": {
        const d = msg.d;
        this.welcome = d;
        this.stats.welcomes++;
        if (d.resumed) this.stats.resumed++;
        else {
          this.world = new WorldState();
          this.lastSeq = msg.seq ?? 0;
        }
        this.sessionId = d.sessionId;
        this.backoff = this.limits.backoffMinMs;
        this.setState("open", d);
        // неподтверждённые команды — снова, с тем же requestId
        for (const [requestId, p] of this.pending) {
          if (this.raw(p.t, { ...p.d, requestId })) this.stats.resent++;
        }
        break;
      }
      case "world.keyframe":
        if (this.world.applyKeyframe(msg.d, msg.tick)) this.stats.keyframes++;
        break;
      case "world.delta":
        if (this.world.applyDelta(msg.d, msg.tick)) this.stats.deltas++;
        break;
      case "control.ack": {
        const p = this.pending.get(msg.d.requestId);
        if (p) {
          this.pending.delete(msg.d.requestId);
          this.timers.clearTimeout(p.timer);
          this.stats.acks++;
          p.resolve(msg.d);
        }
        break;
      }
      case "pong":
        if (typeof msg.d.ts === "number") this.stats.rttMs = this.now() - msg.d.ts;
        break;
      case "error":
        this.stats.errors++;
        break;
      default:
        break;
    }
    this.onMessage?.(msg);
  }

  closed(code, reason) {
    this.clearTimers();
    if (this.stopped) return;
    if (code === CLOSE.unauthorized || code === CLOSE.protocol) {
      this.stopped = true;
      for (const [, p] of this.pending) {
        this.timers.clearTimeout(p.timer);
        p.resolve({ ok: false, reason: code === CLOSE.unauthorized ? "unauthorized" : "protocol" });
      }
      this.pending.clear();
      this.setState(code === CLOSE.unauthorized ? "unauthorized" : "protocol_error", { code, reason });
      return;
    }
    const delay = this.backoff;
    this.backoff = Math.min(this.limits.backoffMaxMs, this.backoff * 2);
    this.stats.reconnects++;
    this.setState("reconnecting", { code, reason, delay });
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  /**
   * Команда control.* (роль app). Ответ — ack сервера, «timeout» если его не было timeoutMs.
   * @returns {Promise<{requestId: string, ok: boolean, reason: string|null}>}
   */
  control(t, d = {}, { timeoutMs = this.limits.controlTimeoutMs * 2, requestId } = {}) {
    const id = requestId ?? `${this.role ?? "c"}-${this.now().toString(36)}-${++this.requestSeq}`;
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => {
        if (this.pending.delete(id)) resolve({ requestId: id, ok: false, reason: "timeout" });
      }, timeoutMs);
      this.pending.set(id, { t, d, resolve, timer });
      if (this.state === "open") this.raw(t, { ...d, requestId: id });
    });
  }
}
