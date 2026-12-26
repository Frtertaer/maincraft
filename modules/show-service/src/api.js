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
 * REST API сервиса: состояние (токены, ведра, счётчики) и обработчики маршрутов — по методу на маршрут.
 * Обработчик получает контекст запроса c = {req, res, url, cors, auth} и сам отвечает.
 */
class RestApi {
  constructor({ cfg, hub, upstream, events, last, now, startedAt, extra = () => ({}), donations = null, verify = (token) => verifyToken(cfg.apiSecret, token, Math.floor(now() / 1000)) }) {
    this.cfg = cfg;
    this.hub = hub;
    this.upstream = upstream;
    this.events = events;
    this.last = last;
    this.now = now;
    this.startedAt = startedAt;
    this.extra = extra;
    this.donations = donations;
    this.verify = verify;
    this.buckets = new Map(); // токен (sub или роль) → {tokens, at}
    this.stats = { requests: 0, unauthorized: 0, controls: 0, rateLimited: 0, webhooks: 0, moderation: 0 };
    this.hook = { tokens: WEBHOOK_BURST, at: now() };
    this.routes = new Map(this.table().map((r) => [`${r.method} ${r.path}`, r]));
  }

  /**
   * Таблица маршрутов: метод и путь → обработчик. Порядок проверок у всех один:
   * 1. off — функция выключена в конфиге: 404 с причиной, до проверки токена;
   * 2. roles — токен: null — любая роль с верной подписью, без поля — без токена (health; вебхук — по подписи);
   * 3. run(c) — сам отвечает; исключение — 500 service_error.
   */
  table() {
    const webhookOff = () => !this.donations?.cfg.webhookSecret && "webhook_off";
    const moderationOff = () => !this.donations && "moderation_off";
    return [
      { method: "GET", path: "/health", run: (c) => send(c.res, 200, this.health(), c.cors) },
      { method: "GET", path: "/state", roles: null, run: (c) => send(c.res, 200, this.state(c.url.searchParams.get("world") === "1"), c.cors) },
      { method: "GET", path: "/events", roles: null, run: (c) => this.eventsSince(c) },
      { method: "POST", path: "/mode", roles: MODE_ROLES, run: (c) => this.control(c, "mode") },
      { method: "POST", path: "/chaos", roles: CONTROL_ROLES, run: (c) => this.control(c, "chaos") },
      { method: "POST", path: "/donations/webhook", off: webhookOff, run: (c) => this.webhook(c, "generic") },
      { method: "POST", path: "/donations/webhook/boosty", off: webhookOff, run: (c) => this.webhook(c, "boosty") },
      { method: "POST", path: "/donations/emulate", off: () => !this.donations?.cfg.emulator && "emulator_off", roles: CONTROL_ROLES, run: (c) => this.emulate(c) },
      { method: "GET", path: "/moderation", off: moderationOff, roles: MODERATION_ROLES, run: (c) => this.moderation(c, null) },
      ...MODERATION_ACTIONS.map((action) => ({ method: "POST", path: `/moderation/${action}`, off: moderationOff, roles: MODERATION_ROLES, run: (c) => this.moderation(c, action) })),
    ];
  }

  corsFor(req) {
    const origin = req.headers.origin;
    if (!origin) return {};
    const allowAll = this.cfg.cors.includes("*");
    if (!allowAll && !this.cfg.cors.includes(origin)) return {};
    return {
      "access-control-allow-origin": allowAll ? "*" : origin,
      "access-control-allow-headers": "authorization, content-type, x-maincraft-signature",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-max-age": "600",
      ...(allowAll ? {} : { vary: "origin" }),
    };
  }

  /** Токен из Authorization: Bearer; roles — какие роли пускать (null — любая с верной подписью). */
  auth(req, roles) {
    const h = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    if (!m) return { ok: false, status: 401, reason: "no_token" };
    const v = this.verify(m[1]);
    if (!v.ok) return { ok: false, status: 401, reason: v.reason };
    if (roles && !roles.includes(v.role)) return { ok: false, status: 403, reason: "forbidden" };
    return { ok: true, role: v.role, key: `${v.role}:${v.sub ?? ""}` };
  }

  /** Ведро запросов на токен: perSec в секунду, запас — тоже perSec. */
  allow(key, perSec = this.cfg.restControlPerSec) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) this.buckets.set(key, (b = { tokens: perSec, at: t }));
    b.tokens = Math.min(perSec, b.tokens + ((t - b.at) / 1000) * perSec);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** Общее ведро вебхука (сервис за прокси — адрес клиента у всех один). */
  hookAllow() {
    const t = this.now();
    const hook = this.hook;
    hook.tokens = Math.min(WEBHOOK_BURST, hook.tokens + ((t - hook.at) / 1000) * WEBHOOK_PER_SEC);
    hook.at = t;
    if (hook.tokens < 1) return false;
    hook.tokens -= 1;
    return true;
  }

  // ok — вся цепочка жива (сервис и мост плагина); сам ответ 200, пока жив процесс: перезапуск сервиса плагин не вернёт
  health() {
    return {
      ok: this.upstream.status().state === "open",
      live: true,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      uptimeS: Math.round((this.now() - this.startedAt) / 1000),
      upstream: this.upstream.status().state,
      mode: this.hub.modeState(),
      clients: this.hub.clients.size,
    };
  }

  state(withWorld) {
    const world = this.upstream.world;
    const entities = world.ready ? [...world.entities.values()] : [];
    const last = this.last;
    return {
      mode: this.hub.modeState(),
      upstream: this.upstream.status(),
      bot: last["bot.status"] ?? null,
      warden: last["warden.state"] ?? null,
      director: last["director.state"] ?? null,
      telemetry: last["telemetry.server"] ?? null,
      world: { ready: world.ready, tick: world.tick, count: entities.length, ...(withWorld ? { entities } : {}) },
      events: { last: this.events.nextId - 1 },
      clients: this.hub.clients.size,
      ...this.extra(),
    };
  }

  /** Отказ: тело {ok: false, reason, …}. */
  fail(c, status, reason, more = {}) {
    send(c.res, status, { ok: false, reason, ...more }, c.cors);
  }

  limited(c) {
    this.stats.rateLimited++;
    this.fail(c, 429, "rate_limited");
  }

  /** Тело запроса объектом; при ошибке ответ уже отправлен и возвращается null. */
  async bodyOf(c) {
    const body = await readBody(c.req);
    if (!body.error) return body.value;
    this.fail(c, body.error === "too_big" ? 413 : 400, body.error);
    return null;
  }

  eventsSince(c) {
    const q = c.url.searchParams;
    const after = Number(q.get("after") ?? 0);
    const limit = Math.max(1, Math.min(200, Number(q.get("limit") ?? 100) || 100));
    const typesRaw = q.get("types");
    const types = typesRaw ? new Set(typesRaw.split(",").map((t) => t.trim()).filter(Boolean)) : null;
    send(c.res, 200, this.events.since(Number.isFinite(after) ? after : 0, { limit, types }), c.cors);
  }

  /** Режим (только operator) и воздействия (app или operator): токен уже проверен маршрутом. */
  async control(c, kind) {
    const b = await this.bodyOf(c);
    if (!b) return;
    if (kind === "chaos" && (typeof b.effect !== "string" || !b.effect)) return this.fail(c, 400, "bad_request");
    const chaos = kind === "chaos" ? chaosForUpstream(b) : null;
    if (chaos && !chaos.ok) return send(c.res, 400, chaos, c.cors);
    if (!this.allow(c.auth.key)) return this.limited(c);
    let ack;
    if (kind === "mode") {
      if (!MODES.includes(b.mode)) ack = { ok: false, reason: "bad_mode" };
      else ack = await this.upstream.control("control.mode", { mode: b.mode });
    } else {
      // режим проверяется и здесь: в CLEAN RUN команда мира не уходит наверх вовсе
      if (!this.hub.isShow()) ack = { ok: false, reason: "clean_mode" };
      else ack = await this.upstream.control("control.chaos", chaos.d);
    }
    this.stats.controls++;
    send(c.res, statusForAck(ack), ack, c.cors);
  }

  /** Вебхук: подпись по байтам тела, потом разбор; ответ — сколько принято (обработка — сразу, в очереди). */
  async webhook(c, preset) {
    const donations = this.donations;
    const via = preset === "boosty" ? "boosty" : "webhook";
    this.stats.webhooks++;
    if (!this.hookAllow()) {
      donations.rejected(via, "rate_limited");
      return this.limited(c);
    }
    const raw = await readRaw(c.req);
    if (raw.error) return this.fail(c, raw.error === "too_big" ? 413 : 400, raw.error);
    const v = verifyWebhook(donations.cfg.webhookSecret, c.req.headers[SIGNATURE_HEADER], raw.buf, Math.floor(this.now() / 1000));
    if (!v.ok) {
      donations.rejected(via, v.reason);
      return this.fail(c, 401, v.reason);
    }
    let payload;
    try {
      payload = JSON.parse(raw.buf.toString("utf8"));
    } catch {
      donations.rejected(via, "bad_json");
      return this.fail(c, 400, "bad_json");
    }
    const { events: list, errors } = parseWebhook(payload, { preset, now: this.now(), rates: donations.cfg.rates });
    if (!list.length) {
      donations.rejected(via, errors[0]?.reason ?? "empty");
      return this.fail(c, 400, "bad_request", { errors });
    }
    const r = donations.accept(list, via);
    send(c.res, 200, { ok: true, ...r, errors }, c.cors);
  }

  /** Эмулятор: донат без денег от владельца (роль app или operator). id можно не давать. */
  async emulate(c) {
    const b = await this.bodyOf(c);
    if (!b) return;
    if (!this.allow(c.auth.key)) return this.limited(c);
    const withIds = (e) => (e && typeof e === "object" && !Array.isArray(e) && e.id == null ? { ...e, id: emulatedId() } : e);
    const payload = Array.isArray(b.events) ? { events: b.events.map(withIds) } : withIds(b);
    const { events: list, errors } = parseWebhook(payload, { preset: "emulator", now: this.now(), rates: this.donations.cfg.rates });
    if (!list.length) return this.fail(c, 400, "bad_request", { errors });
    const r = this.donations.accept(list, "emulator");
    send(c.res, 200, { ok: true, ...r, ids: list.map((e) => `${e.source}:${e.id}`), errors }, c.cors);
  }

  /** Модерация текстов зрителей: очередь (GET) и действия (POST /moderation/<действие>). */
  async moderation(c, action) {
    if (!action) {
      const limit = Math.max(1, Math.min(500, Number(c.url.searchParams.get("journal") ?? 50) || 50));
      return send(c.res, 200, this.donations.moderationView(limit), c.cors);
    }
    const b = await this.bodyOf(c);
    if (!b) return;
    // своё ведро: модератор во время рейда снимает тексты пачкой, а управление игрой остаётся 2/с
    if (!this.allow(`moderation:${c.auth.key}`, MODERATION_PER_SEC)) return this.limited(c);
    this.stats.moderation++;
    const r = this.donations.moderate(action, b, c.auth.key);
    send(c.res, r.ok ? 200 : r.reason === "not_found" ? 404 : 400, r, c.cors);
  }

  /** Обработчик маршрута; исключение (и отказ промиса) — 500, если ответ ещё не начат. */
  dispatch(route, c) {
    const serviceError = () => {
      if (!c.res.headersSent) this.fail(c, 500, "service_error");
    };
    try {
      const run = route.run(c);
      if (run && typeof run.then === "function") run.catch(serviceError);
    } catch {
      serviceError();
    }
  }

  /** Запрос к /api/v1/…: true — обработан, false — не наш (статика, WebSocket моста). */
  handle(req, res, url) {
    if (!url.pathname.startsWith(API_PREFIX + "/")) return false;
    const path = url.pathname.slice(API_PREFIX.length);
    if (path === "/bridge") return false; // WebSocket: обрабатывает WsServer (на обычный GET — 426)
    this.stats.requests++;
    const c = { req, res, url, cors: this.corsFor(req), auth: null };
    if (req.method === "OPTIONS") {
      res.writeHead(204, c.cors);
      res.end();
      return true;
    }
    const route = this.routes.get(`${req.method} ${path}`);
    if (!route) {
      this.fail(c, 404, "not_found");
      return true;
    }
    const off = route.off?.();
    if (off) {
      this.fail(c, 404, off);
      return true;
    }
    if (route.roles !== undefined) {
      const a = this.auth(req, route.roles);
      if (!a.ok) {
        this.stats.unauthorized++;
        this.fail(c, a.status, a.reason);
        return true;
      }
      c.auth = a;
    }
    this.dispatch(route, c);
    return true;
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
 * @returns {((req, res, url: URL) => boolean) & {stats: object, health: () => object, routes: string[]}}
 */
export function apiHandler(o) {
  const api = new RestApi(o);
  const handler = (req, res, url) => api.handle(req, res, url);
  handler.stats = api.stats;
  handler.health = () => api.health();
  /** Маршруты таблицы («GET /api/v1/health», …): тест сверяет их с docs/WEB_API.md. */
  handler.routes = [...api.routes.values()].map((r) => `${r.method} ${API_PREFIX}${r.path}`);
  return handler;
}
