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
import { BRIDGE_PATH, SERVICE_NAME } from "./config.js";

/** Сообщения сверху, которые сервис пересылает вниз как есть. */
const FORWARD = new Set(["bot.status", "warden.state", "director.state", "persona.update", "chaos.event", "telemetry.server"]);
/** Что попадает в журнал событий для REST. */
const LOGGED = new Set(["chaos.event", "persona.update"]);
const CHAOS_SOURCES = new Set(["app", "site", "donation", "chat", "vote", "director"]);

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

  const hub = new BridgeHub({
    verify: (token) => verifyToken(cfg.apiSecret, token, Math.floor(now() / 1000)),
    now,
    tickRate: 20,
    controls: {
      "control.mode": (d) => (MODES.includes(d.mode) ? upstream.control("control.mode", { mode: d.mode }) : { ok: false, reason: "bad_mode" }),
      "control.chaos": (d) => upstream.control("control.chaos", chaosForUpstream(d)),
      // со своим Директором (SHOW_DIRECTOR=1) сервис — единственный, кто командует мобами Директора
      "control.director": (d) => {
        if (director) return { ok: false, reason: "service_director" };
        const { requestId: _r, ...rest } = d;
        return upstream.control("control.director", rest);
      },
    },
  });
  // пока плагин не ответил, сервис считает режим CLEAN RUN: ничего не уходит наверх до welcome
  hub.initMode("clean", "startup");

  let worldDirty = false;
  let flushQueued = false;
  const flushSoon = () => {
    if (flushQueued) return;
    flushQueued = true;
    setImmediate(flush);
  };
  function flush() {
    flushQueued = false;
    if (worldDirty && upstream.world.ready) {
      worldDirty = false;
      hub.tick++;
      hub.world(upstream.world.entities.values());
    }
    hub.flush();
  }

  const mirrorMode = (mode, source) => {
    if (!MODES.includes(mode)) return;
    const r = hub.setMode(mode, source);
    if (r.data?.changed) {
      events.push("mode.state", hub.modeState());
      log(`режим плагина: ${hub.modeState().label} (${source})`);
      donations?.onMode();
    }
  };

  upstream = new Upstream({
    ...cfg.upstream,
    now,
    WebSocketImpl,
    onMessage: (msg) => {
      director?.onUpstream(msg);
      switch (msg.t) {
        case "welcome":
          mirrorMode(msg.d?.mode, "welcome");
          break;
        case "mode.state":
          mirrorMode(msg.d?.mode, typeof msg.d?.source === "string" ? msg.d.source : "upstream");
          break;
        case "world.keyframe":
        case "world.delta":
          worldDirty = true;
          break;
        default:
          // ответ плагина на команду очереди донатов: вниз уходит её собственное событие с id заказа
          if (msg.t === "chaos.event" && donations?.owns(msg.d)) break;
          if (FORWARD.has(msg.t) && msg.d && typeof msg.d === "object") {
            last[msg.t] = msg.d;
            hub.publish(msg.t, msg.d);
            if (LOGGED.has(msg.t)) events.push(msg.t, msg.d);
          }
          break;
      }
      flushSoon();
    },
    onState: (state, info) => {
      events.push("service.link", { state, code: typeof info?.code === "number" ? info.code : null });
      log(`мост плагина: ${state}${typeof info?.code === "number" ? ` (код ${info.code})` : ""}`);
    },
  });

  /** Публикация самого сервиса (донаты, Директор сервиса): вниз всем и в журнал событий. */
  const publish = (t, d, { log: toLog = true } = {}) => {
    hub.publish(t, d);
    if (toLog) events.push(t, d);
    flushSoon();
  };

  // всё, кроме пути WS и /health, — 404 (426 «только WebSocket» имеет смысл лишь на самом пути моста)
  const notFound = (req, res, url) => {
    if (url.pathname === BRIDGE_PATH || url.pathname === "/health") return false;
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(req.method === "HEAD" ? undefined : '{"ok":false,"reason":"not_found"}');
    return true;
  };
  let extraState = () => ({});
  if (cfg.donations?.enabled) {
    donations = new DonationHost({ upstream, mode: () => hub.mode, publish, cfg: cfg.donations, last, log, now, ...(WebSocketImpl ? { WebSocketImpl } : {}) });
  }
  const api = apiHandler({
    cfg,
    hub,
    upstream,
    events,
    last,
    now,
    startedAt,
    donations,
    extra: () => ({ ...(director ? { directorHost: director.status() } : {}), donations: donations ? donations.status() : { enabled: false }, ...extraState() }),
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
        flushSoon(); // ack и ответы на ping — без ожидания таймера
      };
      conn.onclose = () => hub.closed(client);
    },
  });
  const addr = await ws.listen();
  const pump = setInterval(() => {
    hub.sweep();
    flush();
  }, 100);
  if (cfg.director?.enabled) {
    director = new DirectorHost({ upstream, mode: () => hub.mode, publish, cfg: cfg.director, log, now });
    director.start();
  }
  if (donations) {
    donations.start();
    const c = cfg.donations;
    log(`донаты: очередь включена; в игру — ${c.triggerGameplay ? "да (только SHOW MODE)" : "нет"}, текст в мире — ${c.showTextInWorld ? "да" : "нет"}; вебхук ${c.webhookSecret ? "есть" : "нет"}, DonationAlerts ${c.da ? "есть" : "нет"}, эмулятор ${c.emulator ? "есть" : "нет"}`);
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
      director?.stop();
      donations?.stop();
      upstream.stop();
      await ws.close();
    },
  };
}

/** control.chaos снизу → наверх: только поля протокола, источник из белого списка (по умолчанию site). */
export function chaosForUpstream(d) {
  const out = { effect: d.effect, params: d.params && typeof d.params === "object" && !Array.isArray(d.params) ? d.params : {}, source: CHAOS_SOURCES.has(d.source) ? d.source : "site" };
  if (typeof d.amount === "number" && Number.isFinite(d.amount) && d.amount >= 0) out.amount = d.amount;
  return out;
}
