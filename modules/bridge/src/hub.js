/**
 * Сервер протокола моста без транспорта: сессии, роли, каналы, resume, батчи по тику, keyframe, backpressure,
 * команды control.* с ограничением частоты, идемпотентностью и таймаутом. Таймеров нет: время — из now(),
 * таймауты проверяет sweep(). Транспорт (ws-server.js, тестовая заглушка, Paper-плагин на Java по той же схеме)
 * даёт соединение {send(text), close(code, reason), bufferedAmount}.
 *
 * Тик сервера: hub.tick = N; world(list) и publish(t, d) сколько нужно; flush() — по одному отправлению каждому
 * клиенту. Сообщения потока (каналы) получают seq при publish и хранятся в кольце канала (resume). Сообщения
 * одному клиенту (welcome, pong, error, control.ack, keyframe) несут seq последнего доставленного ему сообщения
 * потока: так seq у клиента не убывает, а resume не перескакивает через ещё не отправленное.
 */
import { RingBuffer } from "../../core/src/ring-buffer.js";
import {
  PROTO,
  VERSION,
  LIMITS,
  CLOSE,
  ProtocolError,
  channelOf,
  grantedChannels,
  canWrite,
  MODES,
  MODE_DEFAULT,
  GATED,
  modeLabel,
  envelope,
  encode,
  encodeBatch,
  decode,
  utf8Length,
  splitKeyframe,
  WorldTracker,
} from "./protocol.js";

const BATCH_OVERHEAD = 96;

export class BridgeHub {
  /**
   * @param {object} o
   * @param {(token: string) => {ok: boolean, role?: string, reason?: string}} o.verify проверка токена
   * @param {Record<string, (d: object, ctx: {role: string, sessionId: string}) => any>} [o.controls]
   *   обработчики control.*: результат {ok, reason, ...} или Promise с ним
   * @param {() => number} [o.now] мс
   * @param {string} [o.epoch] метка запуска сервера: resume только в пределах одного запуска
   * @param {number} [o.tickRate]
   * @param {Partial<typeof LIMITS>} [o.limits]
   */
  constructor({ verify, controls = {}, now = () => Date.now(), epoch = null, tickRate = 20, limits = {}, welcomeExtra = null }) {
    if (typeof verify !== "function") throw new TypeError("BridgeHub: нужен verify(token)");
    this.verify = verify;
    this.controls = controls;
    // дополнительные поля welcome (show-сервис: labels — пометки оверлея по профилю площадки); поля протокола
    // они не перекрывают
    this.welcomeExtra = typeof welcomeExtra === "function" ? welcomeExtra : () => ({});
    this.now = now;
    this.epoch = epoch ?? now().toString(36);
    this.tickRate = tickRate;
    this.limits = { ...LIMITS, ...limits };
    this.tick = 0;
    this.seq = 0; // последний выданный seq
    this.flushedSeq = 0; // последний seq, ушедший клиентам
    this.outbox = []; // {seq, ch, t, text} с прошлого flush
    this.rings = new Map(); // канал → {ring, evictedMax}
    this.world_ = new WorldTracker();
    this.kf = 0;
    this.lastKeyframeTick = -Infinity;
    this.clients = new Set();
    this.sessions = new Map(); // sessionId → session
    this.sessionSeq = 0;
    this.stats = {
      connections: 0,
      rejected: 0,
      published: 0,
      frames: 0,
      bytes: 0,
      keyframes: 0,
      skippedDeltas: 0,
      replayed: 0,
      resumes: 0,
      controls: 0,
      rateLimited: 0,
      duplicates: 0,
      timeouts: 0,
      errors: 0,
      cleanRefused: 0, // команды, отклонённые в clean
      modeChanges: 0,
    };
    this.mode_ = { mode: MODE_DEFAULT, since: now(), source: "default" };
    this.modeListener = null;
  }

  // ------------------------------------------------------------------ режим clean | show

  /** Режим при запуске (конфиг, окружение): без публикации и без слушателя. */
  initMode(mode, source = "config") {
    if (!MODES.includes(mode)) throw new TypeError(`режим: clean или show, а не ${mode}`);
    this.mode_ = { mode, since: this.now(), source };
  }

  /** Слушатель смены режима (mode, source): зовётся после публикации mode.state. */
  onMode(listener) {
    this.modeListener = listener;
  }

  get mode() {
    return this.mode_.mode;
  }

  isShow() {
    return this.mode_.mode === "show";
  }

  /** {mode, label, since, source} — то же, что в mode.state. */
  modeState() {
    return { mode: this.mode_.mode, label: modeLabel(this.mode_.mode), since: this.mode_.since, source: this.mode_.source };
  }

  /**
   * Сменить режим: публикует mode.state и зовёт слушателя (сервер при переходе в clean снимает всё внесённое
   * зрителями и Директором). Тот же режим — ok, changed: false. Неизвестный — {ok: false, reason: "bad_mode"}.
   */
  setMode(mode, source = "control") {
    if (!MODES.includes(mode)) return { ok: false, reason: "bad_mode" };
    const changed = mode !== this.mode_.mode;
    let error;
    if (changed) {
      this.mode_ = { mode, since: this.now(), source };
      this.stats.modeChanges++;
      this.publish("mode.state", this.modeState());
      if (this.modeListener) {
        try {
          this.modeListener(mode, source);
        } catch (e) {
          this.stats.errors++;
          error = String(e?.message ?? e); // режим сменён; ошибка уборки — в ack
        }
      }
    }
    return { ok: true, reason: null, data: { ...this.modeState(), changed }, ...(error !== undefined ? { error } : {}) };
  }

  // ------------------------------------------------------------------ транспорт

  /** Новое соединение: ждём hello. */
  open(conn) {
    const client = {
      conn,
      state: "hello",
      openedAt: this.now(),
      lastHeard: this.now(),
      role: null,
      jti: null, // номер токена, с которым вошёл клиент: по нему соединение закрывают при отзыве
      channels: new Set(),
      session: null,
      lastSeq: 0,
      needKeyframe: false,
      lagging: false,
      errors: 0,
    };
    this.clients.add(client);
    this.stats.connections++;
    return client;
  }

  /** Текст от клиента. */
  message(client, text) {
    if (client.state === "closed") return;
    client.lastHeard = this.now();
    let m;
    try {
      m = decode(text);
    } catch (e) {
      if (client.state === "hello") return this.drop(client, CLOSE.protocol, e.code ?? "bad_message");
      return this.error(client, e instanceof ProtocolError ? e.code : "bad_message");
    }
    if (client.state === "hello") return this.hello(client, m);
    switch (m.t) {
      case "ping":
        return this.direct(client, "pong", { id: m.d.id ?? null, ts: m.d.ts ?? null, serverTime: this.now() });
      case "control.chaos":
      case "control.director":
      case "control.bot":
      case "control.mode":
        return this.control(client, m.t, m.d);
      case "hello":
        return this.error(client, "already_hello");
      default:
        return this.error(client, "unknown_type");
    }
  }

  /** Соединение закрыто (любой стороной). */
  closed(client) {
    if (client.state === "closed") return;
    client.state = "closed";
    this.clients.delete(client);
    const s = client.session;
    if (s && s.client === client) {
      s.client = null;
      s.closedAt = this.now();
      s.needKeyframe = client.needKeyframe;
    }
  }

  drop(client, code, reason) {
    if (client.state === "hello") this.stats.rejected++;
    client.conn.close(code, reason);
    this.closed(client);
  }

  hello(client, m) {
    if (m.t !== "hello") return this.drop(client, CLOSE.protocol, "hello_expected");
    const d = m.d;
    if (d.proto !== PROTO) return this.drop(client, CLOSE.protocol, "bad_proto");
    const auth = this.verify(d.token);
    if (!auth?.ok) return this.drop(client, CLOSE.unauthorized, auth?.reason ?? "unauthorized");
    if (d.role !== undefined && d.role !== auth.role) return this.drop(client, CLOSE.unauthorized, "role_mismatch");
    client.role = auth.role;
    client.jti = typeof auth.jti === "string" ? auth.jti : null;
    client.channels = new Set(grantedChannels(auth.role, d.want));
    client.state = "ready";

    // resume: та же сессия этого запуска сервера
    let session = null;
    let resumed = false;
    const missed = [];
    const r = d.resume;
    if (r && typeof r.sessionId === "string") {
      const s = this.sessions.get(r.sessionId);
      const lastSeq = Number.isInteger(r.lastSeq) && r.lastSeq >= 0 && r.lastSeq <= this.flushedSeq ? r.lastSeq : null;
      if (s && s.role === auth.role && lastSeq !== null) {
        if (s.client && s.client !== client) {
          // старое соединение ещё числится живым — новое забирает сессию
          const old = s.client;
          this.closed(old);
          old.conn.close(CLOSE.normal, "сессия продолжена другим соединением");
        }
        session = s;
        resumed = true;
        this.stats.resumes++;
        client.lastSeq = lastSeq;
      }
    }
    if (!session) {
      session = {
        id: `${this.epoch}-${++this.sessionSeq}`,
        role: auth.role,
        client: null,
        closedAt: null,
        needKeyframe: false,
        recent: new Map(), // requestId → {done, result, at}
        bucket: { tokens: this.limits.controlPerSec, at: this.now() },
      };
      this.sessions.set(session.id, session);
    }
    session.client = client;
    session.closedAt = null;
    client.session = session;

    let replay = [];
    let worldCovered = true;
    if (resumed) {
      for (const ch of client.channels) {
        const ring = this.rings.get(ch);
        if (ring && ring.evictedMax > client.lastSeq) {
          if (ch === "world") worldCovered = false;
          else missed.push(ch);
          continue;
        }
        if (!ring) continue;
        for (let i = 0; i < ring.ring.size; i++) {
          const it = ring.ring.at(i);
          if (it.seq > client.lastSeq && it.seq <= this.flushedSeq) replay.push(it);
        }
      }
      replay.sort((a, b) => a.seq - b.seq);
    }
    client.needKeyframe = client.channels.has("world") && (!resumed || session.needKeyframe || !worldCovered);
    if (client.needKeyframe) replay = replay.filter((it) => it.ch !== "world");

    // tick у welcome — не позже первого досылаемого сообщения: в соединении и seq, и tick не убывают
    const welcomeTick = replay.length ? replay[0].tick : this.tick;
    this.direct(client, "welcome", {
      ...this.welcomeExtra(),
      sessionId: session.id,
      serverTime: this.now(),
      tickRate: this.tickRate,
      keyframeEvery: this.limits.keyframeEveryTicks,
      role: auth.role,
      mode: this.mode_.mode,
      channels: [...client.channels],
      resumed,
      missed,
    }, welcomeTick);
    if (replay.length) {
      this.send(client, replay);
      this.stats.replayed += replay.length;
    }
    if (resumed) client.lastSeq = Math.max(client.lastSeq, this.flushedSeq);
  }

  // ------------------------------------------------------------------ сообщения

  /** Сообщение только этому клиенту (сессия, ответы). */
  direct(client, t, d, tick = this.tick) {
    if (client.state !== "ready" && t !== "error") return;
    this.send(client, [{ seq: client.lastSeq, text: encode(envelope(t, d, client.lastSeq, tick, this.now())) }]);
  }

  error(client, code) {
    this.stats.errors++;
    client.errors++;
    if (client.errors > this.limits.maxErrors) return this.drop(client, CLOSE.protocol, "too_many_errors");
    this.direct(client, "error", { code });
  }

  /** Сообщение потока: seq, кольцо канала, отправка на ближайшем flush. */
  publish(t, d) {
    const ch = channelOf(t);
    if (!ch || ch === "control") throw new ProtocolError("bad_type", `publish: ${t} не сообщение потока`);
    const seq = ++this.seq;
    const text = encode(envelope(t, d, seq, this.tick, this.now()));
    if (utf8Length(text) > this.limits.maxFrameBytes - BATCH_OVERHEAD) throw new ProtocolError("too_big", `${t}: ${utf8Length(text)} байт`);
    let r = this.rings.get(ch);
    if (!r) {
      r = { ring: new RingBuffer(this.limits.resumeWindow), evictedMax: 0 };
      this.rings.set(ch, r);
    }
    if (r.ring.size === r.ring.capacity) r.evictedMax = r.ring.at(0).seq;
    const item = { seq, ch, t, text, tick: this.tick };
    r.ring.push(item);
    this.outbox.push(item);
    this.stats.published++;
    return seq;
  }

  /** Полный список сущностей тика: delta относительно прошлого тика (если есть изменения). */
  world(list) {
    const delta = this.world_.update(list);
    if (delta) this.publish("world.delta", delta);
    return delta;
  }

  /** Части keyframe текущего мира (seq — последний выданный: keyframe покрывает весь мир на этот момент). */
  keyframeItems() {
    const kf = ++this.kf;
    const seq = this.seq;
    return splitKeyframe(this.world_.list(), kf, this.limits.maxFrameBytes).map((d) => ({
      seq,
      text: encode(envelope("world.keyframe", d, seq, this.tick, this.now())),
    }));
  }

  /** Отправка накопленного за тик: одно сообщение или batch ≤ maxFrameBytes на клиента. */
  flush() {
    const periodic = this.tick - this.lastKeyframeTick >= this.limits.keyframeEveryTicks;
    if (periodic) this.lastKeyframeTick = this.tick;
    let kfItems = null;
    for (const client of this.clients) {
      if (client.state !== "ready") continue;
      const wantsWorld = client.channels.has("world");
      const congested = client.conn.bufferedAmount > this.limits.backpressureBytes;
      if (congested && wantsWorld) {
        client.needKeyframe = true;
        client.lagging = true; // пропуски из-за затора считаются отдельно от ожидания первого keyframe
      }
      const items = [];
      for (const it of this.outbox) {
        if (!client.channels.has(it.ch)) continue;
        if (it.t === "world.delta" && client.needKeyframe) {
          if (client.lagging) this.stats.skippedDeltas++;
          continue;
        }
        items.push(it);
      }
      if (wantsWorld && !congested && (client.needKeyframe || periodic)) {
        kfItems ??= this.keyframeItems();
        for (const it of kfItems) items.push(it);
        client.needKeyframe = false;
        client.lagging = false;
        this.stats.keyframes++;
      }
      client.lastSeq = this.seq;
      if (items.length) this.send(client, items);
    }
    this.flushedSeq = this.seq;
    this.outbox = [];
  }

  /**
   * Отправка сообщений {seq, text} по порядку: одно — как есть, несколько — batch, каждый кадр ≤ maxFrameBytes.
   * seq батча — наибольший seq в нём (seq у клиента не убывает).
   */
  send(client, items) {
    if (items.length === 1) return this.write(client, items[0].text);
    const limit = this.limits.maxFrameBytes - BATCH_OVERHEAD;
    let cur = [];
    let size = 0;
    let top = 0;
    const out = () => {
      if (cur.length === 1) this.write(client, cur[0]);
      else if (cur.length) this.write(client, encodeBatch(cur, top, this.tick, this.now()));
      cur = [];
      size = 0;
      top = 0;
    };
    for (const it of items) {
      const n = utf8Length(it.text) + 1;
      if (cur.length && size + n > limit) out();
      cur.push(it.text);
      size += n;
      if (it.seq > top) top = it.seq;
    }
    out();
  }

  write(client, text) {
    if (client.conn.send(text) === false) return;
    this.stats.frames++;
    this.stats.bytes += utf8Length(text);
  }

  // ------------------------------------------------------------------ control.*

  control(client, t, d) {
    const requestId = d.requestId;
    if (typeof requestId !== "string" || !requestId || requestId.length > this.limits.requestIdMax) return this.error(client, "bad_request");
    if (!canWrite(client.role, t)) return this.ack(client.session, requestId, { ok: false, reason: "forbidden" });
    const s = client.session;
    const prev = s.recent.get(requestId);
    if (prev) {
      this.stats.duplicates++;
      if (prev.done) this.ack(s, requestId, prev.result);
      return; // ещё исполняется — ack придёт, когда будет готов
    }
    // режим переключает сам хаб; в clean команды, меняющие мир, не доходят ни до лимита, ни до обработчиков.
    // Если у control.mode есть обработчик (хаб — прокси show-сервиса), режим решает вышестоящий сервер: команда
    // уходит обработчику, а свой режим хаб берёт из mode.state сверху (setMode с источником upstream).
    if (t === "control.mode" && !this.controls["control.mode"]) return this.settleNow(s, requestId, this.setMode(d.mode, "control"));
    if (GATED.includes(t) && !this.isShow()) {
      this.stats.cleanRefused++;
      return this.settleNow(s, requestId, { ok: false, reason: "clean_mode" });
    }
    if (t === "control.chaos") {
      const now = this.now();
      const b = s.bucket;
      b.tokens = Math.min(this.limits.controlPerSec, b.tokens + ((now - b.at) / 1000) * this.limits.controlPerSec);
      b.at = now;
      if (b.tokens < 1) {
        this.stats.rateLimited++;
        return this.ack(s, requestId, { ok: false, reason: "rate_limited" });
      }
      b.tokens -= 1;
    }
    const handler = this.controls[t];
    if (!handler) return this.ack(s, requestId, { ok: false, reason: "unsupported" });
    const entry = this.remember(s, requestId, t);
    this.stats.controls++;
    const finish = (res) => {
      if (entry.done) return;
      entry.done = true;
      entry.result = normalizeResult(res);
      this.ack(s, requestId, entry.result);
    };
    let res;
    try {
      res = handler(d, { role: client.role, sessionId: s.id });
    } catch (e) {
      return finish({ ok: false, reason: "host_error", error: String(e?.message ?? e) });
    }
    if (res && typeof res.then === "function") {
      res.then(finish, (e) => finish({ ok: false, reason: "host_error", error: String(e?.message ?? e) }));
    } else finish(res);
  }

  /** Запомнить requestId: повтор вернёт тот же ack и не исполнит команду снова. */
  remember(s, requestId, t) {
    const entry = { done: false, result: null, at: this.now(), t };
    s.recent.set(requestId, entry);
    if (s.recent.size > this.limits.recentRequests) s.recent.delete(s.recent.keys().next().value);
    return entry;
  }

  /** Итог, известный сразу (режим, отказ clean_mode): запомнить и подтвердить. */
  settleNow(s, requestId, res) {
    const entry = this.remember(s, requestId, "control");
    entry.done = true;
    entry.result = normalizeResult(res);
    this.ack(s, requestId, entry.result);
  }

  /** ack идёт текущему соединению сессии (после переподключения — новому). */
  ack(session, requestId, result) {
    const client = session?.client;
    if (!client || client.state !== "ready") return;
    this.direct(client, "control.ack", { requestId, ...result });
  }

  // ------------------------------------------------------------------ время

  /**
   * Отзыв токенов: закрыть соединения, вошедшие с этими jti (код unauthorized, причина revoked). Продолжить их
   * сессии нельзя: resume начинается с hello, а там токен проверяется заново. Возвращает число закрытых.
   */
  revoke(jtis) {
    const ids = new Set(jtis);
    let closed = 0;
    for (const c of [...this.clients]) {
      if (c.state === "ready" && c.jti !== null && ids.has(c.jti)) {
        this.drop(c, CLOSE.unauthorized, "revoked");
        closed++;
      }
    }
    this.stats.revoked = (this.stats.revoked ?? 0) + closed;
    return closed;
  }

  /** Таймауты: hello, молчание клиента, исполнение команд; старые сессии. */
  sweep() {
    const now = this.now();
    const L = this.limits;
    for (const c of [...this.clients]) {
      if (c.state === "hello" && now - c.openedAt > L.helloTimeoutMs) this.drop(c, CLOSE.timeout, "hello_timeout");
      else if (c.state === "ready" && now - c.lastHeard > L.timeoutMs) this.drop(c, CLOSE.timeout, "timeout");
    }
    for (const [id, s] of this.sessions) {
      for (const [rid, e] of s.recent) {
        if (!e.done && now - e.at > L.controlTimeoutMs) {
          e.done = true;
          e.result = { ok: false, reason: "timeout" };
          this.stats.timeouts++;
          this.ack(s, rid, e.result);
        }
      }
      if (!s.client && s.closedAt !== null && now - s.closedAt > L.timeoutMs * 4) this.sessions.delete(id);
    }
  }

  summary() {
    return {
      clients: this.clients.size,
      sessions: this.sessions.size,
      seq: this.seq,
      entities: this.world_.entities.size,
      mode: this.mode_.mode,
      ...this.stats,
    };
  }
}

function normalizeResult(res) {
  if (!res || typeof res !== "object") return { ok: Boolean(res), reason: null };
  const out = { ok: Boolean(res.ok), reason: res.ok ? null : String(res.reason ?? "failed") };
  for (const k of ["target", "data", "error"]) if (res[k] !== undefined) out[k] = res[k];
  return out;
}

export { VERSION };
