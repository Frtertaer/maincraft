/**
 * Show-сервис (M9): один процесс на Linux-сервере без GUI между мостом плагина Paper и всем, что смотрит или
 * управляет через web, — оверлеем в OBS (Browser Source) и сайтом.
 *
 *   плагин Paper ──ws, роль app, одна сессия──▶ Upstream ──▶ хаб сервиса ──ws /api/v1/bridge──▶ оверлеи, сайт
 *                                                  │              └─ REST /api/v1/… , статика /overlay и /m/…
 *                                                  └─ команды наверх: control.mode, control.chaos, control.director
 *
 * Хаб сервиса — тот же BridgeHub, что у моста на Node (роли, resume, затор, keyframe, лимиты), но:
 * - токены подписаны SHOW_API_SECRET, а не секретом моста: токен оверлея не открывает плагин;
 * - режим хаба — зеркало режима плагина (welcome.mode и mode.state сверху). control.mode снизу уходит наверх
 *   обработчиком, своим setMode хаб его не решает;
 * - control.chaos и control.director в CLEAN RUN отсекаются ещё здесь (clean_mode), наверху — второй раз.
 * Мир сверху (WorldState клиента) отдаётся вниз как есть: keyframe и delta строит хаб сервиса.
 * Очередь донатов (SHOW_DONATIONS=1, donation-host.js) публикует donation.event и chaos.event своих заказов;
 * chaos.event плагина на её команды вниз не идут — вместо них идут её события с id заказа.
 */
import { BridgeHub } from "../../bridge/src/hub.js";
import { WsServer } from "../../bridge/src/ws-server.js";
import { verifyToken } from "../../bridge/src/token.js";
import { MODES, PROTO } from "../../bridge/src/protocol.js";
import { Upstream } from "./upstream.js";
import { EventLog } from "./events.js";
import { staticHandler } from "./static.js";
import { apiHandler } from "./api.js";
import { DirectorHost } from "./director-host.js";
import { DonationHost } from "./donation-host.js";
import { ModerationStore } from "./moderation-store.js";
import { DonationLedger } from "./donation-ledger.js";
import { LlmClassifier } from "../../moderation/src/classifier.js";
import { BRIDGE_PATH, SERVICE_NAME } from "./config.js";
import { chaosForUpstream } from "./chaos-source.js";
import { RevocationList } from "./revocation.js";

/** Сообщения сверху, которые сервис пересылает вниз как есть. */
const FORWARD = new Set(["bot.status", "warden.state", "director.state", "persona.update", "chaos.event", "telemetry.server"]);
/** Что попадает в журнал событий для REST. */
const LOGGED = new Set(["chaos.event", "persona.update"]);
const NO_TOKENS = Object.freeze({ overlayMaxDays: 0, revoked: [], revokedFile: null, revokedPollMs: 2000 });
/** Как часто хаб чистит затихших клиентов и отправляет накопленное, мс. */
const PUMP_MS = 100;

/** Всё, кроме пути WS и /health, — 404 (426 «только WebSocket» имеет смысл лишь на самом пути моста). */
function notFound(req, res, url) {
  if (url.pathname === BRIDGE_PATH || url.pathname === "/health") return false;
  res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
  res.end(req.method === "HEAD" ? undefined : '{"ok":false,"reason":"not_found"}');
  return true;
}

/**
 * Части сервиса и связи между ними: на каждую часть — свой метод make…. Конструктор только собирает (порт не занят,
 * таймеров нет), start() занимает порт и запускает, close() останавливает.
 */
class ShowService {
  constructor(cfg, { log = () => {}, now = () => Date.now(), WebSocketImpl } = {}) {
    this.cfg = cfg;
    this.log = log;
    this.now = now;
    this.WebSocketImpl = WebSocketImpl;
    this.startedAt = now();
    this.events = new EventLog(cfg.eventsKeep, now);
    this.last = {}; // последнее сообщение каждого типа сверху (для REST)
    this.worldDirty = false;
    this.flushQueued = false;
    this.timers = [];
    this.director = null; // создаётся в start(): ему нужен уже работающий сервис
    this.donations = null;
    // пометки оверлея по профилю площадки (Kick: «ИИ» — реплики мобов пишет нейросеть); в welcome каждому клиенту
    this.labels = cfg.labels && Object.keys(cfg.labels).length ? { ...cfg.labels } : null;

    // токены сервиса: оверлею можно жить дольше 24 ч (SHOW_OVERLAY_TOKEN_MAX_DAYS), любой токен с jti отзывается
    this.tokensCfg = cfg.tokens ?? NO_TOKENS;
    this.revocation = new RevocationList({ ids: this.tokensCfg.revoked, file: this.tokensCfg.revokedFile, log });
    this.revocation.refresh();

    this.hub = this.makeHub();
    this.upstream = this.makeUpstream();
    if (cfg.donations?.enabled) this.donations = this.makeDonations(cfg.donations);
    this.api = this.makeApi();
    this.ws = this.makeWs();
  }

  verify(token) {
    return verifyToken(this.cfg.apiSecret, token, Math.floor(this.now() / 1000), {
      longTtlSec: this.tokensCfg.overlayMaxDays * 86400,
      revoked: (jti) => this.revocation.has(jti),
    });
  }

  makeHub() {
    const hub = new BridgeHub({
      verify: (token) => this.verify(token),
      now: this.now,
      tickRate: 20,
      welcomeExtra: () => (this.labels ? { labels: this.labels } : {}),
      controls: {
        "control.mode": (d) => (MODES.includes(d.mode) ? this.upstream.control("control.mode", { mode: d.mode }) : { ok: false, reason: "bad_mode" }),
        // источник обязателен и только из списка (chaos-source.js): незнакомый — bad_source, не «site»
        "control.chaos": (d) => {
          const c = chaosForUpstream(d);
          return c.ok ? this.upstream.control("control.chaos", c.d) : c;
        },
        // со своим Директором (SHOW_DIRECTOR=1) сервис — единственный, кто командует мобами Директора
        "control.director": (d) => {
          if (this.director) return { ok: false, reason: "service_director" };
          const { requestId: _r, ...rest } = d;
          return this.upstream.control("control.director", rest);
        },
      },
    });
    // пока плагин не ответил, сервис считает режим CLEAN RUN: ничего не уходит наверх до welcome
    hub.initMode("clean", "startup");
    return hub;
  }

  makeUpstream() {
    return new Upstream({
      ...this.cfg.upstream,
      now: this.now,
      WebSocketImpl: this.WebSocketImpl,
      onMessage: (msg) => this.onUpstream(msg),
      onState: (state, info) => {
        const code = typeof info?.code === "number" ? info.code : null;
        this.events.push("service.link", { state, code });
        this.log(`мост плагина: ${state}${code === null ? "" : ` (код ${code})`}`);
      },
    });
  }

  makeDonations(cfg) {
    const m = cfg.moderation ?? {};
    return new DonationHost({
      upstream: this.upstream,
      mode: () => this.hub.mode,
      publish: (t, d, o) => this.publish(t, d, o),
      cfg,
      last: this.last,
      log: this.log,
      now: this.now,
      classifier: m.llm ? new LlmClassifier({ llm: m.llm }) : null,
      store: new ModerationStore({ blocklistFile: m.blocklistFile ?? null, journalFile: m.journalFile ?? null, log: this.log }),
      ledger: cfg.ledgerFile ? new DonationLedger({ file: cfg.ledgerFile, now: this.now, log: this.log }) : null,
      ...(this.WebSocketImpl ? { WebSocketImpl: this.WebSocketImpl } : {}),
    });
  }

  makeApi() {
    return apiHandler({
      cfg: this.cfg,
      hub: this.hub,
      upstream: this.upstream,
      events: this.events,
      last: this.last,
      now: this.now,
      startedAt: this.startedAt,
      donations: this.donations,
      verify: (token) => this.verify(token),
      extra: () => ({
        ...(this.director ? { directorHost: this.director.status() } : {}),
        donations: this.donations ? this.donations.status() : { enabled: false },
        tokens: { overlayMaxDays: this.tokensCfg.overlayMaxDays, revoked: this.revocation.status(), closedByRevocation: this.hub.stats.revoked ?? 0 },
      }),
    });
  }

  /** HTTP и WebSocket на одном порту: REST, статика, 404 и мост для оверлея и сайта. */
  makeWs() {
    const { cfg, hub, api } = this;
    const statics = staticHandler(cfg.staticRoot);
    return new WsServer({
      host: cfg.http.host,
      port: cfg.http.port,
      path: BRIDGE_PATH,
      maxMessage: hub.limits.maxFrameBytes,
      maxConnections: cfg.wsMax,
      allowOrigins: cfg.wsOrigins,
      health: () => ({ ok: true, proto: PROTO, service: SERVICE_NAME, upstream: this.upstream.state, mode: hub.mode, clients: hub.clients.size }),
      onRequest: (req, res, url) => api(req, res, url) || statics(req, res, url) || notFound(req, res, url),
      onConnection: (conn) => {
        const client = hub.open(conn);
        conn.onmessage = (text) => {
          hub.message(client, text);
          this.flushSoon(); // ack и ответы на ping — без ожидания таймера
        };
        conn.onclose = () => hub.closed(client);
      },
    });
  }

  // ---------------------------------------------------------------- сообщения сверху и рассылка вниз

  onUpstream(msg) {
    this.director?.onUpstream(msg);
    switch (msg.t) {
      case "welcome":
        this.mirrorMode(msg.d?.mode, "welcome");
        break;
      case "mode.state":
        this.mirrorMode(msg.d?.mode, typeof msg.d?.source === "string" ? msg.d.source : "upstream");
        break;
      case "world.keyframe":
      case "world.delta":
        this.worldDirty = true;
        break;
      default:
        this.forward(msg);
        break;
    }
    this.flushSoon();
  }

  /** Сообщение плагина вниз как есть. Ответ на команду очереди донатов не идёт: её событие с id заказа уже уходит. */
  forward(msg) {
    if (msg.t === "chaos.event" && this.donations?.owns(msg.d)) return;
    if (!FORWARD.has(msg.t) || !msg.d || typeof msg.d !== "object") return;
    this.last[msg.t] = msg.d;
    this.hub.publish(msg.t, msg.d);
    if (LOGGED.has(msg.t)) this.events.push(msg.t, msg.d);
  }

  mirrorMode(mode, source) {
    if (!MODES.includes(mode)) return;
    const r = this.hub.setMode(mode, source);
    if (!r.data?.changed) return;
    this.events.push("mode.state", this.hub.modeState());
    this.log(`режим плагина: ${this.hub.modeState().label} (${source})`);
    this.donations?.onMode();
  }

  /** Публикация самого сервиса (донаты, Директор сервиса): вниз всем и в журнал событий. */
  publish(t, d, { log: toLog = true } = {}) {
    this.hub.publish(t, d);
    if (toLog) this.events.push(t, d);
    this.flushSoon();
  }

  flushSoon() {
    if (this.flushQueued) return;
    this.flushQueued = true;
    setImmediate(() => this.flush());
  }

  flush() {
    this.flushQueued = false;
    if (this.worldDirty && this.upstream.world.ready) {
      this.worldDirty = false;
      this.hub.tick++;
      this.hub.world(this.upstream.world.entities.values());
    }
    this.hub.flush();
  }

  /** Файл отзыва: дописанный jti закрывает соединения с этим токеном без перезапуска сервиса. */
  pollRevoked() {
    const added = this.revocation.refresh();
    if (!added.length) return;
    const closed = this.hub.revoke(added);
    this.events.push("service.tokens", { revoked: added.length, closed });
    if (closed) this.log(`отзыв токенов: закрыто соединений ${closed}`);
    this.flushSoon();
  }

  // ---------------------------------------------------------------- запуск и остановка

  async start() {
    const addr = await this.ws.listen();
    this.timers.push(
      setInterval(() => {
        this.hub.sweep();
        this.flush();
      }, PUMP_MS),
    );
    if (this.tokensCfg.revokedFile) {
      const poll = setInterval(() => this.pollRevoked(), this.tokensCfg.revokedPollMs);
      poll.unref?.();
      this.timers.push(poll);
    }
    if (this.cfg.director?.enabled) this.startDirector();
    if (this.donations) {
      this.donations.start();
      this.logDonations();
    }
    this.upstream.start();
    return addr;
  }

  startDirector() {
    this.director = new DirectorHost({
      upstream: this.upstream,
      mode: () => this.hub.mode,
      publish: (t, d, o) => this.publish(t, d, o),
      cfg: this.cfg.director,
      log: this.log,
      now: this.now,
    });
    this.director.start();
  }

  logDonations() {
    const yes = (v) => (v ? "есть" : "нет");
    const c = this.cfg.donations;
    this.log(`донаты: очередь включена; в игру — ${c.triggerGameplay ? "да (только SHOW MODE)" : "нет"}, текст в мире — ${c.showTextInWorld ? "да" : "нет"}; вебхук ${yes(c.webhookSecret)}, DonationAlerts ${yes(c.da)}, эмулятор ${yes(c.emulator)}`);
    const ms = this.donations.moderator.status();
    const classifier = ms.classifier.enabled ? `есть (ошибка → ${ms.classifier.onError})` : "нет (только правила)";
    this.log(`модерация: площадки ${ms.platforms.join("+") || "без профиля (ядро)"}${ms.adult ? ", 18+" : ""}; задержка текста ${ms.ttsDelaySec} с; классификатор ${classifier}; стоп-лист ${ms.blocked}${this.labels?.ai ? "; на оверлее пометка «ИИ»" : ""}`);
  }

  async close() {
    for (const t of this.timers) clearInterval(t);
    this.director?.stop();
    this.donations?.stop();
    this.upstream.stop();
    await this.ws.close();
  }
}

/**
 * @param {object} cfg конфиг (config.js)
 * @param {object} [o]
 * @param {(line: string) => void} [o.log]
 * @param {() => number} [o.now]
 * @param {typeof WebSocket} [o.WebSocketImpl]
 * @returns {Promise<{url: string, httpUrl: string, port: number, hub: BridgeHub, upstream: Upstream, events: EventLog, api: Function, publish: Function, director: DirectorHost|null, donations: DonationHost|null, close: () => Promise<void>}>}
 */
export async function startShowService(cfg, o = {}) {
  const service = new ShowService(cfg, o);
  const addr = await service.start();
  const httpUrl = `http://${addr.host.includes(":") ? `[${addr.host}]` : addr.host}:${addr.port}`;
  service.log(`show-сервис: ${httpUrl} (оверлей: ${httpUrl}/overlay?token=…, REST: ${httpUrl}/api/v1/health)`);
  const { hub, upstream, events, api, director, donations } = service;
  return { url: addr.url, httpUrl, port: addr.port, hub, upstream, events, api, publish: (t, d, opts) => service.publish(t, d, opts), director, donations, close: () => service.close() };
}

export { chaosForUpstream };
