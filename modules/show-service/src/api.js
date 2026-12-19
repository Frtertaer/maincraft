/**
 * REST API show-сервиса (/api/v1/…), полное описание — docs/WEB_API.md.
 *
 * Токены — те же HMAC-токены, что у моста, но подписанные SHOW_API_SECRET: роль overlay или tool читает, app
 * (сайт) управляет шоу, operator (консоль владельца) — то же и режим clean ↔ show. Заголовок
 * `Authorization: Bearer <токен>`; cookie не используются, поэтому CORS открыт по умолчанию (чужой сайт не получит
 * токен сам). Тело — JSON до 16 КБ.
 *
 *   GET  /api/v1/health            без токена: жив ли сервис, мост плагина, режим
 *   GET  /api/v1/state[?world=1]    режим, HUD стримера, Варден, Директор, телеметрия, сущности
 *   GET  /api/v1/events?after=&limit=&types=   последние события (хаос, донаты, режим, личности, связь)
 *   POST /api/v1/mode   {mode}                       роль operator → ack сервера
 *   POST /api/v1/chaos  {effect, params, source, amount?}  роль app или operator → ack сервера (только в SHOW MODE)
 *   POST /api/v1/donations/webhook[/boosty]          подпись X-Maincraft-Signature вместо токена: донат(ы) в очередь
 *   POST /api/v1/donations/emulate {user, amount, …} роль app или operator, только с SHOW_DONATIONS_EMULATOR=1: донат без денег
 *   GET  /api/v1/moderation[?journal=N]              роль operator или moderator: очередь текстов (сырой текст — только
 *                                                     здесь), журнал решений, стоп-лист
 *   POST /api/v1/moderation/approve|remove {id}       выпустить текст сейчас / снять одной кнопкой
 *   POST /api/v1/moderation/block {donor | id}        донатер в стоп-лист (по имени или по тексту в очереди)
 *   POST /api/v1/moderation/unblock {donor | key}     убрать из стоп-листа
 * Действия ограничены по токену: управление игрой (mode, chaos, emulate) — 2 в секунду, модерация — своё ведро,
 * 10 в секунду (снять пачку текстов во время рейда). Сверх — 429.
 */
import { verifyToken } from "../../bridge/src/token.js";
import { MODES } from "../../bridge/src/protocol.js";
import { verifyWebhook, parseWebhook, SIGNATURE_HEADER } from "../../donations/src/webhook.js";
import { emulatedId } from "../../donations/src/emulator.js";
import { API_PREFIX, SERVICE_NAME, SERVICE_VERSION } from "./config.js";
import { chaosForUpstream } from "./chaos-source.js";

const MAX_BODY = 16 * 1024;
/** Вебхук донатов: общее ведро запросов (сервис за прокси — адрес клиента у всех один). */
const WEBHOOK_PER_SEC = 20;
const WEBHOOK_BURST = 40;
/** Кто меняет режим: только консоль владельца. */
const MODE_ROLES = Object.freeze(["operator"]);
/** Кто управляет шоу (воздействия, эмулятор донатов): сайт и консоль владельца. */
const CONTROL_ROLES = Object.freeze(["app", "operator"]);
/** Кто видит очередь текстов зрителей и решает по ней: консоль владельца и модератор (не сайт и не оверлей). */
const MODERATION_ROLES = Object.freeze(["operator", "moderator"]);
const MODERATION_ACTIONS = Object.freeze(["approve", "remove", "block", "unblock"]);
/** Действий модератора в секунду на токен (отдельно от управления игрой). */
const MODERATION_PER_SEC = 10;

/** Отказ команды → HTTP-статус: тело всегда ack как есть. */
export function statusForAck(ack) {
  if (ack.ok) return 200;
  switch (ack.reason) {
    case "bad_mode":
    case "bad_request":
    case "bad_source":
      return 400;
    case "forbidden":
      return 403;
    case "clean_mode":
      return 409;
    case "rate_limited":
      return 429;
    case "upstream_down":
      return 503;
    case "timeout":
      return 504;
    default:
      return 422; // сервер разобрал команду и отказал: нет места, нет Вардена, неизвестное воздействие…
  }
}

function send(res, status, body, cors) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...cors,
  });
  res.end(text);
}

/** Тело как есть (байты): вебхук подписывает именно их. */
function readRaw(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) over = true;
      else chunks.push(c);
    });
    req.on("end", () => resolve(over ? { error: "too_big" } : { buf: Buffer.concat(chunks) }));
    req.on("error", () => resolve({ error: "aborted" }));
  });
}

/** Тело JSON-объектом: {value} или {error: too_big | bad_json | aborted}. */
async function readBody(req) {
  const raw = await readRaw(req);
  if (raw.error) return raw;
  const text = raw.buf.toString("utf8");
  if (!text) return { value: {} };
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? { value: v } : { error: "bad_json" };
  } catch {
    return { error: "bad_json" };
  }
}

/**
 * @param {object} o
 * @param {object} o.cfg конфиг сервиса
 * @param {import("../../bridge/src/hub.js").BridgeHub} o.hub хаб для оверлея и сайта (режим, клиенты)
 * @param {import("./upstream.js").Upstream} o.upstream
 * @param {import("./events.js").EventLog} o.events
 * @param {Record<string, object>} o.last последнее сообщение каждого типа сверху
 * @param {() => number} o.now
 * @param {number} o.startedAt
 * @param {() => object} [o.extra] дополнительные поля /state (очередь донатов, Директор сервиса)
 * @param {import("./donation-host.js").DonationHost|null} [o.donations] очередь донатов (SHOW_DONATIONS=1)
 * @param {(token: string) => object} [o.verify] проверка токена (сервис передаёт свою: долгие токены оверлея, отзыв)
 */
export function apiHandler({ cfg, hub, upstream, events, last, now, startedAt, extra = () => ({}), donations = null, verify = (token) => verifyToken(cfg.apiSecret, token, Math.floor(now() / 1000)) }) {
  const buckets = new Map(); // токен (sub или роль) → {tokens, at}
  const stats = { requests: 0, unauthorized: 0, controls: 0, rateLimited: 0, webhooks: 0, moderation: 0 };
  const hook = { tokens: WEBHOOK_BURST, at: now() };

  const corsFor = (req) => {
    const origin = req.headers.origin;
    if (!origin) return {};
    const allowAll = cfg.cors.includes("*");
    if (!allowAll && !cfg.cors.includes(origin)) return {};
    return {
      "access-control-allow-origin": allowAll ? "*" : origin,
      "access-control-allow-headers": "authorization, content-type, x-maincraft-signature",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-max-age": "600",
      ...(allowAll ? {} : { vary: "origin" }),
    };
  };

  /** Токен из Authorization: Bearer; roles — какие роли пускать (null — любая с верной подписью). */
  const auth = (req, roles) => {
    const h = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    if (!m) return { ok: false, status: 401, reason: "no_token" };
    const v = verify(m[1]);
    if (!v.ok) return { ok: false, status: 401, reason: v.reason };
    if (roles && !roles.includes(v.role)) return { ok: false, status: 403, reason: "forbidden" };
    return { ok: true, role: v.role, key: `${v.role}:${v.sub ?? ""}` };
  };

  const allow = (key, perSec = cfg.restControlPerSec) => {
    const t = now();
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { tokens: perSec, at: t }));
    b.tokens = Math.min(perSec, b.tokens + ((t - b.at) / 1000) * perSec);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };

  // ok — вся цепочка жива (сервис и мост плагина); сам ответ 200, пока жив процесс: перезапуск сервиса плагин не вернёт
  const health = () => ({
    ok: upstream.status().state === "open",
    live: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    uptimeS: Math.round((now() - startedAt) / 1000),
    upstream: upstream.status().state,
    mode: hub.modeState(),
    clients: hub.clients.size,
  });

  const state = (withWorld) => {
    const world = upstream.world;
    const entities = world.ready ? [...world.entities.values()] : [];
    return {
      mode: hub.modeState(),
      upstream: upstream.status(),
      bot: last["bot.status"] ?? null,
      warden: last["warden.state"] ?? null,
      director: last["director.state"] ?? null,
      telemetry: last["telemetry.server"] ?? null,
      world: { ready: world.ready, tick: world.tick, count: entities.length, ...(withWorld ? { entities } : {}) },
      events: { last: events.nextId - 1 },
      clients: hub.clients.size,
      ...extra(),
    };
  };

  async function control(req, res, cors, kind) {
    // режим меняет только консоль владельца (operator); воздействия — и сайт (app)
    const a = auth(req, kind === "mode" ? MODE_ROLES : CONTROL_ROLES);
    if (!a.ok) {
      stats.unauthorized++;
      return send(res, a.status, { ok: false, reason: a.reason }, cors);
    }
    const body = await readBody(req);
    if (body.error) return send(res, body.error === "too_big" ? 413 : 400, { ok: false, reason: body.error }, cors);
    const b = body.value;
    if (kind === "chaos" && (typeof b.effect !== "string" || !b.effect)) return send(res, 400, { ok: false, reason: "bad_request" }, cors);
    const chaos = kind === "chaos" ? chaosForUpstream(b) : null;
    if (chaos && !chaos.ok) return send(res, 400, chaos, cors);
    if (!allow(a.key)) {
      stats.rateLimited++;
      return send(res, 429, { ok: false, reason: "rate_limited" }, cors);
    }
    let ack;
    if (kind === "mode") {
      if (!MODES.includes(b.mode)) ack = { ok: false, reason: "bad_mode" };
      else ack = await upstream.control("control.mode", { mode: b.mode });
    } else {
      // режим проверяется и здесь: в CLEAN RUN команда мира не уходит наверх вовсе
      if (!hub.isShow()) ack = { ok: false, reason: "clean_mode" };
      else ack = await upstream.control("control.chaos", chaos.d);
    }
    stats.controls++;
    send(res, statusForAck(ack), ack, cors);
  }

  const hookAllow = () => {
    const t = now();
    hook.tokens = Math.min(WEBHOOK_BURST, hook.tokens + ((t - hook.at) / 1000) * WEBHOOK_PER_SEC);
    hook.at = t;
    if (hook.tokens < 1) return false;
    hook.tokens -= 1;
    return true;
  };

  /** Вебхук: подпись по байтам тела, потом разбор; ответ — сколько принято (обработка — сразу, в очереди). */
  async function webhook(req, res, cors, preset) {
    const via = preset === "boosty" ? "boosty" : "webhook";
    if (!donations?.cfg.webhookSecret) return send(res, 404, { ok: false, reason: "webhook_off" }, cors);
    stats.webhooks++;
    if (!hookAllow()) {
      stats.rateLimited++;
      donations.rejected(via, "rate_limited");
      return send(res, 429, { ok: false, reason: "rate_limited" }, cors);
    }
    const raw = await readRaw(req);
    if (raw.error) return send(res, raw.error === "too_big" ? 413 : 400, { ok: false, reason: raw.error }, cors);
    const v = verifyWebhook(donations.cfg.webhookSecret, req.headers[SIGNATURE_HEADER], raw.buf, Math.floor(now() / 1000));
    if (!v.ok) {
      donations.rejected(via, v.reason);
      return send(res, 401, { ok: false, reason: v.reason }, cors);
    }
    let payload;
    try {
      payload = JSON.parse(raw.buf.toString("utf8"));
    } catch {
      donations.rejected(via, "bad_json");
      return send(res, 400, { ok: false, reason: "bad_json" }, cors);
    }
    const { events: list, errors } = parseWebhook(payload, { preset, now: now(), rates: donations.cfg.rates });
    if (!list.length) {
      donations.rejected(via, errors[0]?.reason ?? "empty");
      return send(res, 400, { ok: false, reason: "bad_request", errors }, cors);
    }
    const r = donations.accept(list, via);
    send(res, 200, { ok: true, ...r, errors }, cors);
  }

  /** Эмулятор: донат без денег от владельца (роль app или operator). id можно не давать. */
  async function emulate(req, res, cors) {
    if (!donations?.cfg.emulator) return send(res, 404, { ok: false, reason: "emulator_off" }, cors);
    const a = auth(req, CONTROL_ROLES);
    if (!a.ok) {
      stats.unauthorized++;
      return send(res, a.status, { ok: false, reason: a.reason }, cors);
    }
    const body = await readBody(req);
    if (body.error) return send(res, body.error === "too_big" ? 413 : 400, { ok: false, reason: body.error }, cors);
    if (!allow(a.key)) {
      stats.rateLimited++;
      return send(res, 429, { ok: false, reason: "rate_limited" }, cors);
    }
    const b = body.value;
    const withIds = (e) => (e && typeof e === "object" && !Array.isArray(e) && e.id == null ? { ...e, id: emulatedId() } : e);
    const payload = Array.isArray(b.events) ? { events: b.events.map(withIds) } : withIds(b);
    const { events: list, errors } = parseWebhook(payload, { preset: "emulator", now: now(), rates: donations.cfg.rates });
    if (!list.length) return send(res, 400, { ok: false, reason: "bad_request", errors }, cors);
    const r = donations.accept(list, "emulator");
    send(res, 200, { ok: true, ...r, ids: list.map((e) => `${e.source}:${e.id}`), errors }, cors);
  }

  /** Модерация текстов зрителей: очередь и действия (только с очередью донатов). */
  async function moderation(req, res, cors, action) {
    if (!donations) return send(res, 404, { ok: false, reason: "moderation_off" }, cors);
    const a = auth(req, MODERATION_ROLES);
    if (!a.ok) {
      stats.unauthorized++;
      return send(res, a.status, { ok: false, reason: a.reason }, cors);
    }
    if (!action) {
      const url = new URL(req.url, "http://x");
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("journal") ?? 50) || 50));
      return send(res, 200, donations.moderationView(limit), cors);
    }
    const body = await readBody(req);
    if (body.error) return send(res, body.error === "too_big" ? 413 : 400, { ok: false, reason: body.error }, cors);
    // своё ведро: модератор во время рейда снимает тексты пачкой, а управление игрой остаётся 2/с
    if (!allow(`moderation:${a.key}`, MODERATION_PER_SEC)) {
      stats.rateLimited++;
      return send(res, 429, { ok: false, reason: "rate_limited" }, cors);
    }
    stats.moderation++;
    const r = donations.moderate(action, body.value, a.key);
    send(res, r.ok ? 200 : r.reason === "not_found" ? 404 : 400, r, cors);
  }

  const handler = (req, res, url) => {
    if (!url.pathname.startsWith(API_PREFIX + "/")) return false;
    const path = url.pathname.slice(API_PREFIX.length);
    if (path === "/bridge") return false; // WebSocket: обрабатывает WsServer (на обычный GET — 426)
    stats.requests++;
    const cors = corsFor(req);
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return true;
    }
    if (req.method === "GET" && path === "/health") {
      send(res, 200, health(), cors);
      return true;
    }
    if (req.method === "GET" && (path === "/state" || path === "/events")) {
      const a = auth(req, null);
      if (!a.ok) {
        stats.unauthorized++;
        send(res, a.status, { ok: false, reason: a.reason }, cors);
        return true;
      }
      if (path === "/state") send(res, 200, state(url.searchParams.get("world") === "1"), cors);
      else {
        const after = Number(url.searchParams.get("after") ?? 0);
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 100) || 100));
        const typesRaw = url.searchParams.get("types");
        const types = typesRaw ? new Set(typesRaw.split(",").map((s) => s.trim()).filter(Boolean)) : null;
        send(res, 200, events.since(Number.isFinite(after) ? after : 0, { limit, types }), cors);
      }
      return true;
    }
    if (req.method === "POST" && (path === "/donations/webhook" || path === "/donations/webhook/boosty" || path === "/donations/emulate")) {
      const run = path === "/donations/emulate" ? emulate(req, res, cors) : webhook(req, res, cors, path.endsWith("/boosty") ? "boosty" : "generic");
      run.catch(() => {
        if (!res.headersSent) send(res, 500, { ok: false, reason: "service_error" }, cors);
      });
      return true;
    }
    if ((req.method === "GET" && path === "/moderation") || (req.method === "POST" && path.startsWith("/moderation/") && MODERATION_ACTIONS.includes(path.slice("/moderation/".length)))) {
      moderation(req, res, cors, req.method === "GET" ? null : path.slice("/moderation/".length)).catch(() => {
        if (!res.headersSent) send(res, 500, { ok: false, reason: "service_error" }, cors);
      });
      return true;
    }
    if (req.method === "POST" && (path === "/mode" || path === "/chaos")) {
      control(req, res, cors, path.slice(1)).catch(() => {
        if (!res.headersSent) send(res, 500, { ok: false, reason: "service_error" }, cors);
      });
      return true;
    }
    send(res, 404, { ok: false, reason: "not_found" }, cors);
    return true;
  };
  handler.stats = stats;
  handler.health = health;
  return handler;
}
