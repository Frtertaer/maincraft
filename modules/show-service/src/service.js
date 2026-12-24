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
// ---------------------------------------------------------------- части сервиса (R1.g: startShowService по шагам)

/** Токены сервиса: оверлею можно жить дольше 24 ч (SHOW_OVERLAY_TOKEN_MAX_DAYS), любой токен с jti отзывается. */
function serviceTokens(cfg, now, log) {
  const tokensCfg = cfg.tokens ?? { overlayMaxDays: 0, revoked: [], revokedFile: null, revokedPollMs: 2000 };
  const revocation = new RevocationList({ ids: tokensCfg.revoked, file: tokensCfg.revokedFile, log });
  revocation.refresh();
  const verify = (token) =>
    verifyToken(cfg.apiSecret, token, Math.floor(now() / 1000), {
      longTtlSec: tokensCfg.overlayMaxDays * 86400,
      revoked: (jti) => revocation.has(jti),
    });
  return { tokensCfg, revocation, verify };
}

/**
 * Хаб для оверлеев и сайта. Команды снизу уходят наверх через upstream(); со своим Директором (director() не null)
 * сервис — единственный, кто командует мобами Директора.
 */
function serviceHub({ verify, now, labels, upstream, director }) {
  const hub = new BridgeHub({
    verify,
    now,
    tickRate: 20,
    welcomeExtra: () => (labels ? { labels } : {}),
    controls: {
      "control.mode": (d) => (MODES.includes(d.mode) ? upstream().control("control.mode", { mode: d.mode }) : { ok: false, reason: "bad_mode" }),
      // источник обязателен и только из списка (chaos-source.js): незнакомый — bad_source, не «site»
      "control.chaos": (d) => {
        const c = chaosForUpstream(d);
        return c.ok ? upstream().control("control.chaos", c.d) : c;
      },
      "control.director": (d) => {
        if (director()) return { ok: false, reason: "service_director" };
        const { requestId: _r, ...rest } = d;
        return upstream().control("control.director", rest);
      },
    },
  });
  // пока плагин не ответил, сервис считает режим CLEAN RUN: ничего не уходит наверх до welcome
  hub.initMode("clean", "startup");
  return hub;
}

/** Мир сверху вниз не чаще раза за оборот цикла событий: keyframe и delta строит хаб сервиса. */
function worldFlusher(hub, upstream) {
  let dirty = false;
  let queued = false;
  function flush() {
    queued = false;
    if (dirty && upstream().world.ready) {
      dirty = false;
      hub.tick++;
      hub.world(upstream().world.entities.values());
    }
    hub.flush();
  }
  return {
    flush,
    soon() {
      if (queued) return;
      queued = true;
      setImmediate(flush);
    },
    markDirty() {
      dirty = true;
    },
  };
}

/** Обработчики сообщений и состояния моста сверху: зеркало режима, мир, пересылка вниз, журнал. */
function upstreamHandlers({ hub, events, last, log, flusher, director, donations }) {
  const mirrorMode = (mode, source) => {
    if (!MODES.includes(mode)) return;
    const r = hub.setMode(mode, source);
    if (r.data?.changed) {
      events.push("mode.state", hub.modeState());
      log(`режим плагина: ${hub.modeState().label} (${source})`);
      donations()?.onMode();
    }
  };
  const onMessage = (msg) => {
    director()?.onUpstream(msg);
    switch (msg.t) {
      case "welcome":
        mirrorMode(msg.d?.mode, "welcome");
        break;
      case "mode.state":
        mirrorMode(msg.d?.mode, typeof msg.d?.source === "string" ? msg.d.source : "upstream");
        break;
      case "world.keyframe":
      case "world.delta":
        flusher.markDirty();
        break;
      default:
        // ответ плагина на команду очереди донатов: вниз уходит её собственное событие с id заказа
        if (msg.t === "chaos.event" && donations()?.owns(msg.d)) break;
        if (FORWARD.has(msg.t) && msg.d && typeof msg.d === "object") {
          last[msg.t] = msg.d;
          hub.publish(msg.t, msg.d);
          if (LOGGED.has(msg.t)) events.push(msg.t, msg.d);
        }
        break;
    }
    flusher.soon();
  };
  const onState = (state, info) => {
    events.push("service.link", { state, code: typeof info?.code === "number" ? info.code : null });
    log(`мост плагина: ${state}${typeof info?.code === "number" ? ` (код ${info.code})` : ""}`);
  };
  return { onMessage, onState };
}

/** Всё, кроме пути WS и /health, — 404 (426 «только WebSocket» имеет смысл лишь на самом пути моста). */
function notFound(req, res, url) {
  if (url.pathname === BRIDGE_PATH || url.pathname === "/health") return false;
  res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
  res.end(req.method === "HEAD" ? undefined : '{"ok":false,"reason":"not_found"}');
  return true;
}

/** Очередь донатов с модерацией, журналом на диске и классификатором (SHOW_DONATIONS=1), иначе null. */
function donationQueue({ cfg, upstream, hub, publish, last, log, now, WebSocketImpl }) {
  if (!cfg.donations?.enabled) return null;
  const m = cfg.donations.moderation ?? {};
  const store = new ModerationStore({ blocklistFile: m.blocklistFile ?? null, journalFile: m.journalFile ?? null, log });
  const classifier = m.llm ? new LlmClassifier({ llm: m.llm }) : null;
  const ledger = cfg.donations.ledgerFile ? new DonationLedger({ file: cfg.donations.ledgerFile, now, log }) : null;
  return new DonationHost({ upstream, mode: () => hub.mode, publish, cfg: cfg.donations, last, log, now, classifier, store, ledger, ...(WebSocketImpl ? { WebSocketImpl } : {}) });
}

/** Строки журнала о настройках донатов и модерации при старте. */
function logDonationSetup(donations, c, labels, log) {
  log(`донаты: очередь включена; в игру — ${c.triggerGameplay ? "да (только SHOW MODE)" : "нет"}, текст в мире — ${c.showTextInWorld ? "да" : "нет"}; вебхук ${c.webhookSecret ? "есть" : "нет"}, DonationAlerts ${c.da ? "есть" : "нет"}, эмулятор ${c.emulator ? "есть" : "нет"}`);
  const ms = donations.moderator.status();
  log(`модерация: площадки ${ms.platforms.join("+") || "без профиля (ядро)"}${ms.adult ? ", 18+" : ""}; задержка текста ${ms.ttsDelaySec} с; классификатор ${ms.classifier.enabled ? `есть (ошибка → ${ms.classifier.onError})` : "нет (только правила)"}; стоп-лист ${ms.blocked}${labels?.ai ? "; на оверлее пометка «ИИ»" : ""}`);
}

/** Файл отзыва: дописанный jti закрывает соединения с этим токеном без перезапуска сервиса. Таймер или null. */
function revocationPoll({ tokensCfg, revocation, hub, events, log, flushSoon }) {
  if (!tokensCfg.revokedFile) return null;
  const timer = setInterval(() => {
    const added = revocation.refresh();
    if (!added.length) return;
    const closed = hub.revoke(added);
    events.push("service.tokens", { revoked: added.length, closed });
    if (closed) log(`отзыв токенов: закрыто соединений ${closed}`);
    flushSoon();
  }, tokensCfg.revokedPollMs);
  timer.unref?.();
  return timer;
}

/**
 * @param {object} cfg конфиг (config.js)
 * @param {object} [o]
 * @param {(line: string) => void} [o.log]
 * @param {() => number} [o.now]
 * @param {typeof WebSocket} [o.WebSocketImpl]
 * @returns {Promise<{url: string, httpUrl: string, port: number, hub: BridgeHub, upstream: Upstream, events: EventLog, publish: Function, close: () => Promise<void>}>}
 */
export async function startShowService(cfg, { log = () => {}, now = () => Date.now(), WebSocketImpl } = {}) {
  const startedAt = now();
  const events = new EventLog(cfg.eventsKeep, now);
  const last = {};
  let upstream = null;
  let director = null;
  let donations = null;

  const { tokensCfg, revocation, verify } = serviceTokens(cfg, now, log);
  // пометки оверлея по профилю площадки (Kick: «ИИ» — реплики мобов пишет нейросеть); в welcome каждому клиенту
  const labels = cfg.labels && Object.keys(cfg.labels).length ? { ...cfg.labels } : null;
  const hub = serviceHub({ verify, now, labels, upstream: () => upstream, director: () => director });
  const flusher = worldFlusher(hub, () => upstream);
  const handlers = upstreamHandlers({ hub, events, last, log, flusher, director: () => director, donations: () => donations });
  upstream = new Upstream({ ...cfg.upstream, now, WebSocketImpl, ...handlers });

  /** Публикация самого сервиса (донаты, Директор сервиса): вниз всем и в журнал событий. */
  const publish = (t, d, { log: toLog = true } = {}) => {
    hub.publish(t, d);
    if (toLog) events.push(t, d);
    flusher.soon();
  };

  let extraState = () => ({});
  donations = donationQueue({ cfg, upstream, hub, publish, last, log, now, WebSocketImpl });
  const api = apiHandler({
    cfg,
    hub,
    upstream,
    events,
    last,
    now,
    startedAt,
    donations,
    verify,
    extra: () => ({
      ...(director ? { directorHost: director.status() } : {}),
      donations: donations ? donations.status() : { enabled: false },
      tokens: { overlayMaxDays: tokensCfg.overlayMaxDays, revoked: revocation.status(), closedByRevocation: hub.stats.revoked ?? 0 },
      ...extraState(),
    }),
  });
  const statics = staticHandler(cfg.staticRoot);
  const ws = new WsServer({
    host: cfg.http.host,
    port: cfg.http.port,
    path: BRIDGE_PATH,
    maxMessage: hub.limits.maxFrameBytes,
    allowOrigins: cfg.wsOrigins,
    health: () => ({ ok: true, proto: PROTO, service: SERVICE_NAME, upstream: upstream.state, mode: hub.mode, clients: hub.clients.size }),
    onRequest: (req, res, url) => api(req, res, url) || statics(req, res, url) || notFound(req, res, url),
    onConnection: (conn) => {
      const client = hub.open(conn);
      conn.onmessage = (text) => {
        hub.message(client, text);
        flusher.soon(); // ack и ответы на ping — без ожидания таймера
      };
      conn.onclose = () => hub.closed(client);
    },
  });
  const addr = await ws.listen();
  const pump = setInterval(() => {
    hub.sweep();
    flusher.flush();
  }, 100);
  const revokePoll = revocationPoll({ tokensCfg, revocation, hub, events, log, flushSoon: flusher.soon });
  if (cfg.director?.enabled) {
    director = new DirectorHost({ upstream, mode: () => hub.mode, publish, cfg: cfg.director, log, now });
    director.start();
  }
  if (donations) {
    donations.start();
    logDonationSetup(donations, cfg.donations, labels, log);
  }
  upstream.start();
  const httpUrl = `http://${addr.host.includes(":") ? `[${addr.host}]` : addr.host}:${addr.port}`;
  log(`show-сервис: ${httpUrl} (оверлей: ${httpUrl}/overlay?token=…, REST: ${httpUrl}/api/v1/health)`);

  return {
    url: addr.url,
    httpUrl,
    port: addr.port,
    hub,
    upstream,
    events,
    api,
    publish,
    director,
    donations,
    /** Доп. поля /api/v1/state от частей сервиса (очередь донатов, Директор). */
    setExtraState(fn) {
      extraState = fn;
    },
    async close() {
      clearInterval(pump);
      if (revokePoll) clearInterval(revokePoll);
      director?.stop();
      donations?.stop();
      upstream.stop();
      await ws.close();
    },
  };
}

export { chaosForUpstream };
