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

/** Ответ с причиной отказа. */
const reject = (res, status, reason, cors, extra = {}) => send(res, status, { ok: false, reason, ...extra }, cors);
/** Ошибка чтения тела → 413 (слишком большое) или 400. */
const bodyError = (res, error, cors) => reject(res, error === "too_big" ? 413 : 400, error, cors);

/** CORS-заголовки для Origin запроса (пусто — без CORS). */
function corsHeaders(cfg, req) {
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
}

/** Токен из Authorization: Bearer; roles — какие роли пускать (null — любая с верной подписью). */
function authorize(verify, req, roles) {
  const h = req.headers.authorization ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return { ok: false, status: 401, reason: "no_token" };
  const v = verify(m[1]);
  if (!v.ok) return { ok: false, status: 401, reason: v.reason };
  if (roles && !roles.includes(v.role)) return { ok: false, status: 403, reason: "forbidden" };
  return { ok: true, role: v.role, key: `${v.role}:${v.sub ?? ""}` };
}

/** Ведро токенов: perSec в секунду, запас burst. take() — можно ли ещё одно действие сейчас. */
function tokenBucket(now, perSec, burst = perSec) {
  const b = { tokens: burst, at: now() };
  return {
    take() {
      const t = now();
      b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * perSec);
      b.at = t;
      if (b.tokens < 1) return false;
      b.tokens -= 1;
      return true;
    },
  };
}

// ---------------------------------------------------------------- обработчики маршрутов
// d — зависимости и общее состояние обработчика (apiHandler), ctx — запрос: {req, res, url, cors}.

/** Токен с одной из ролей; нет — ответ 401/403 и null. */
function authed(d, ctx, roles) {
  const a = authorize(d.verify, ctx.req, roles);
  if (a.ok) return a;
  d.stats.unauthorized++;
  reject(ctx.res, a.status, a.reason, ctx.cors);
  return null;
}

/** Лимит частоты по ключу токена (управление — cfg.restControlPerSec в секунду); сверх — 429 и true. */
function limited(d, ctx, key, perSec = d.cfg.restControlPerSec) {
  let b = d.buckets.get(key);
  if (!b) d.buckets.set(key, (b = tokenBucket(d.now, perSec)));
  if (b.take()) return false;
  d.stats.rateLimited++;
  reject(ctx.res, 429, "rate_limited", ctx.cors);
  return true;
}

// ok — вся цепочка жива (сервис и мост плагина); сам ответ 200, пока жив процесс: перезапуск сервиса плагин не вернёт
function healthOf(d) {
  return {
    ok: d.upstream.status().state === "open",
    live: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    uptimeS: Math.round((d.now() - d.startedAt) / 1000),
    upstream: d.upstream.status().state,
    mode: d.hub.modeState(),
    clients: d.hub.clients.size,
  };
}

function stateOf(d, withWorld) {
  const world = d.upstream.world;
  const entities = world.ready ? [...world.entities.values()] : [];
  return {
    mode: d.hub.modeState(),
    upstream: d.upstream.status(),
    bot: d.last["bot.status"] ?? null,
    warden: d.last["warden.state"] ?? null,
    director: d.last["director.state"] ?? null,
    telemetry: d.last["telemetry.server"] ?? null,
    world: { ready: world.ready, tick: world.tick, count: entities.length, ...(withWorld ? { entities } : {}) },
    events: { last: d.events.nextId - 1 },
    clients: d.hub.clients.size,
    ...d.extra(),
  };
}

function getState(d, ctx) {
  if (!authed(d, ctx, null)) return;
  send(ctx.res, 200, stateOf(d, ctx.url.searchParams.get("world") === "1"), ctx.cors);
}

function getEvents(d, ctx) {
  if (!authed(d, ctx, null)) return;
  const q = ctx.url.searchParams;
  const after = Number(q.get("after") ?? 0);
  const limit = Math.max(1, Math.min(200, Number(q.get("limit") ?? 100) || 100));
  const typesRaw = q.get("types");
  const types = typesRaw ? new Set(typesRaw.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  send(ctx.res, 200, d.events.since(Number.isFinite(after) ? after : 0, { limit, types }), ctx.cors);
}

/** Режим clean ↔ show — только консоль владельца (operator). */
async function postMode(d, ctx) {
  const a = authed(d, ctx, MODE_ROLES);
  if (!a) return;
  const body = await readBody(ctx.req);
  if (body.error) return bodyError(ctx.res, body.error, ctx.cors);
  if (limited(d, ctx, a.key)) return;
  const mode = body.value.mode;
  const ack = MODES.includes(mode) ? await d.upstream.control("control.mode", { mode }) : { ok: false, reason: "bad_mode" };
  d.stats.controls++;
  send(ctx.res, statusForAck(ack), ack, ctx.cors);
}

/** Воздействие — сайт (app) и владелец; в CLEAN RUN команда мира не уходит наверх вовсе. */
async function postChaos(d, ctx) {
  const a = authed(d, ctx, CONTROL_ROLES);
  if (!a) return;
  const body = await readBody(ctx.req);
  if (body.error) return bodyError(ctx.res, body.error, ctx.cors);
  const b = body.value;
  if (typeof b.effect !== "string" || !b.effect) return reject(ctx.res, 400, "bad_request", ctx.cors);
  const chaos = chaosForUpstream(b);
  if (!chaos.ok) return send(ctx.res, 400, chaos, ctx.cors);
  if (limited(d, ctx, a.key)) return;
  const ack = d.hub.isShow() ? await d.upstream.control("control.chaos", chaos.d) : { ok: false, reason: "clean_mode" };
  d.stats.controls++;
  send(ctx.res, statusForAck(ack), ack, ctx.cors);
}

/** Вебхук: подпись по байтам тела, потом разбор; ответ — сколько принято (обработка — сразу, в очереди). */
async function postWebhook(d, ctx, preset) {
  const { res, cors } = ctx;
  const donations = d.donations;
  const via = preset === "boosty" ? "boosty" : "webhook";
  if (!donations?.cfg.webhookSecret) return reject(res, 404, "webhook_off", cors);
  d.stats.webhooks++;
  if (!d.hook.take()) {
    d.stats.rateLimited++;
    donations.rejected(via, "rate_limited");
    return reject(res, 429, "rate_limited", cors);
  }
  const raw = await readRaw(ctx.req);
  if (raw.error) return bodyError(res, raw.error, cors);
  const v = verifyWebhook(donations.cfg.webhookSecret, ctx.req.headers[SIGNATURE_HEADER], raw.buf, Math.floor(d.now() / 1000));
  if (!v.ok) {
    donations.rejected(via, v.reason);
    return reject(res, 401, v.reason, cors);
  }
  let payload;
  try {
    payload = JSON.parse(raw.buf.toString("utf8"));
  } catch {
    donations.rejected(via, "bad_json");
    return reject(res, 400, "bad_json", cors);
  }
  const { events: list, errors } = parseWebhook(payload, { preset, now: d.now(), rates: donations.cfg.rates });
  if (!list.length) {
    donations.rejected(via, errors[0]?.reason ?? "empty");
    return reject(res, 400, "bad_request", cors, { errors });
  }
  const r = donations.accept(list, via);
  send(res, 200, { ok: true, ...r, errors }, cors);
}

/** Эмулятор: донат без денег от владельца (роль app или operator). id можно не давать. */
async function postEmulate(d, ctx) {
  const { res, cors } = ctx;
  const donations = d.donations;
  if (!donations?.cfg.emulator) return reject(res, 404, "emulator_off", cors);
  const a = authed(d, ctx, CONTROL_ROLES);
  if (!a) return;
  const body = await readBody(ctx.req);
  if (body.error) return bodyError(res, body.error, cors);
  if (limited(d, ctx, a.key)) return;
  const b = body.value;
  const withIds = (e) => (e && typeof e === "object" && !Array.isArray(e) && e.id == null ? { ...e, id: emulatedId() } : e);
  const payload = Array.isArray(b.events) ? { events: b.events.map(withIds) } : withIds(b);
  const { events: list, errors } = parseWebhook(payload, { preset: "emulator", now: d.now(), rates: donations.cfg.rates });
  if (!list.length) return reject(res, 400, "bad_request", cors, { errors });
  const r = donations.accept(list, "emulator");
  send(res, 200, { ok: true, ...r, ids: list.map((e) => `${e.source}:${e.id}`), errors }, cors);
}

/** Модерация: очередь текстов, журнал и стоп-лист (только с очередью донатов). */
function getModeration(d, ctx) {
  if (!d.donations) return reject(ctx.res, 404, "moderation_off", ctx.cors);
  if (!authed(d, ctx, MODERATION_ROLES)) return;
  const limit = Math.max(1, Math.min(500, Number(ctx.url.searchParams.get("journal") ?? 50) || 50));
  send(ctx.res, 200, d.donations.moderationView(limit), ctx.cors);
}

/** Действие модератора: approve, remove, block, unblock. */
async function postModeration(d, ctx, action) {
  const { res, cors } = ctx;
  if (!d.donations) return reject(res, 404, "moderation_off", cors);
  const a = authed(d, ctx, MODERATION_ROLES);
  if (!a) return;
  const body = await readBody(ctx.req);
  if (body.error) return bodyError(res, body.error, cors);
  // своё ведро: модератор во время рейда снимает тексты пачкой, а управление игрой остаётся 2/с
  if (limited(d, ctx, `moderation:${a.key}`, MODERATION_PER_SEC)) return;
  d.stats.moderation++;
  const r = d.donations.moderate(action, body.value, a.key);
  send(res, r.ok ? 200 : r.reason === "not_found" ? 404 : 400, r, cors);
}

/** Маршруты: «МЕТОД путь» (путь — после API_PREFIX) → обработчик (d, ctx). */
const ROUTES = new Map([
  ["GET /health", (d, ctx) => send(ctx.res, 200, healthOf(d), ctx.cors)],
  ["GET /state", getState],
  ["GET /events", getEvents],
  ["POST /mode", postMode],
  ["POST /chaos", postChaos],
  ["POST /donations/webhook", (d, ctx) => postWebhook(d, ctx, "generic")],
  ["POST /donations/webhook/boosty", (d, ctx) => postWebhook(d, ctx, "boosty")],
  ["POST /donations/emulate", postEmulate],
  ["GET /moderation", getModeration],
  ...MODERATION_ACTIONS.map((action) => [`POST /moderation/${action}`, (d, ctx) => postModeration(d, ctx, action)]),
]);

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
  const stats = { requests: 0, unauthorized: 0, controls: 0, rateLimited: 0, webhooks: 0, moderation: 0 };
  const d = { cfg, hub, upstream, events, last, now, startedAt, extra, donations, verify, stats, buckets: new Map(), hook: tokenBucket(now, WEBHOOK_PER_SEC, WEBHOOK_BURST) };

  const handler = (req, res, url) => {
    if (!url.pathname.startsWith(API_PREFIX + "/")) return false;
    const path = url.pathname.slice(API_PREFIX.length);
    if (path === "/bridge") return false; // WebSocket: обрабатывает WsServer (на обычный GET — 426)
    stats.requests++;
    const cors = corsHeaders(cfg, req);
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return true;
    }
    const route = ROUTES.get(`${req.method} ${path}`);
    if (!route) {
      reject(res, 404, "not_found", cors);
      return true;
    }
    const fail = () => {
      if (!res.headersSent) reject(res, 500, "service_error", cors);
    };
    try {
      Promise.resolve(route(d, { req, res, url, cors })).catch(fail);
    } catch {
      fail();
    }
    return true;
  };
  handler.stats = stats;
  handler.health = () => healthOf(d);
  return handler;
}
