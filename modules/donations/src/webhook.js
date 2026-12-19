/**
 * Вебхук донатов: подпись HMAC-SHA256 и разбор тела в ViewerEvent (без сети: HTTP — у show-сервиса).
 *
 * Подпись — заголовок `X-Maincraft-Signature: t=<unix-секунды>,v1=<hex>`, где hex = HMAC-SHA256(секрет,
 * `${t}.${тело}`) по байтам тела как они пришли (схема как у Stripe). Время в подписи отсекает повтор старого
 * запроса (окно ±WEBHOOK_TOLERANCE_SEC), повтор свежего — дедупликация по source + id доната в шине. Подписей v1
 * может быть несколько через запятую (смена секрета без простоя): подходит любая.
 *
 * Тело — JSON, один донат или пачка `{events: [...]}` (до MAX_BATCH). Поля доната:
 *   id         строка или число, обязательно: [A-Za-z0-9_.:-], до 80 знаков — ключ дедупликации;
 *   type       "donation" (по умолчанию) или "sub" / "subscription" (подписка);
 *   user       имя зрителя (или username, name, user.name);
 *   amount     сумма > 0 (число или строка с числом);
 *   currency   ISO-код (RUB по умолчанию) — ценность в рублях считает сервис по своим курсам: поле value из тела
 *              не принимается, иначе отправитель сам назначит цену;
 *   message    текст доната;
 *   ts         мс Unix, или created_at — ISO 8601 / "YYYY-MM-DD HH:MM:SS" (UTC); нет — время приёма.
 *
 * Пресеты — откуда донат: generic → source "webhook", boosty → source "boosty", emulator → source "sim".
 * У Boosty нет официального публичного API и вебхуков донатов (проверено 2026-12-12), поэтому пресет boosty —
 * тот же формат и та же подпись: донат Boosty присылает посредник, которого подключает владелец (свой бот,
 * сервис уведомлений). Пресет только помечает источник и понимает подписку (subscription → sub).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { normalize } from "../../chaos-director/src/events.js";
import { parseDaTime } from "../../chaos-director/src/adapters/donationalerts.js";

export const SIGNATURE_HEADER = "x-maincraft-signature";
export const WEBHOOK_TOLERANCE_SEC = 300;
export const MAX_BATCH = 20;
export const MAX_AMOUNT = 10_000_000;
export const PRESETS = Object.freeze({ generic: "webhook", boosty: "boosty", emulator: "sim" });

const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const CURRENCY_RE = /^([A-Z]{3}|BITS)$/;

function mac(secret, ts, body) {
  return createHmac("sha256", secret).update(`${ts}.`).update(typeof body === "string" ? Buffer.from(body, "utf8") : body).digest();
}

/**
 * Значение заголовка подписи для тела.
 * @param {string} secret
 * @param {string|Buffer} body байты тела ровно как они уйдут
 * @param {number} [ts] unix-секунды
 */
export function signWebhook(secret, body, ts = Math.floor(Date.now() / 1000)) {
  return `t=${ts},v1=${mac(secret, ts, body).toString("hex")}`;
}

/**
 * Проверить подпись.
 * @returns {{ok: true, ts: number}|{ok: false, reason: "no_signature"|"bad_signature"|"stale"}}
 */
export function verifyWebhook(secret, header, body, nowSec, { toleranceSec = WEBHOOK_TOLERANCE_SEC } = {}) {
  if (typeof header !== "string" || !header.trim()) return { ok: false, reason: "no_signature" };
  let ts = null;
  const sigs = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) ts = Number(v);
    else if (k === "v1" && /^[0-9a-fA-F]{64}$/.test(v)) sigs.push(Buffer.from(v, "hex"));
  }
  if (ts === null || !sigs.length) return { ok: false, reason: "bad_signature" };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, reason: "stale" };
  const want = mac(secret, ts, body);
  for (const got of sigs) if (got.length === want.length && timingSafeEqual(got, want)) return { ok: true, ts };
  return { ok: false, reason: "bad_signature" };
}

function userOf(e) {
  for (const v of [e.user, e.username, e.name, e.user?.name]) if (typeof v === "string" && v.trim()) return v;
  return "";
}

function tsOf(e, now) {
  const n = Number(e.ts);
  if (e.ts != null && Number.isFinite(n) && n > 0) return n;
  if (typeof e.created_at === "string") {
    const iso = Date.parse(e.created_at);
    if (Number.isFinite(iso) && /[TZ+]/.test(e.created_at.slice(10))) return iso;
    const da = parseDaTime(e.created_at);
    if (Number.isFinite(da)) return da;
  }
  return now;
}

/**
 * Один донат из тела → ViewerEvent или причина отказа.
 * @returns {{event: object}|{error: string}}
 */
export function parseWebhookEvent(e, { preset = "generic", now = Date.now(), rates } = {}) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return { error: "not_object" };
  const source = PRESETS[preset];
  if (!source) return { error: "bad_preset" };
  const id = typeof e.id === "number" && Number.isSafeInteger(e.id) ? String(e.id) : typeof e.id === "string" ? e.id.trim() : "";
  if (!ID_RE.test(id)) return { error: "bad_id" };
  const rawType = e.type == null ? "donation" : String(e.type).toLowerCase();
  const type = rawType === "donation" ? "donation" : rawType === "sub" || rawType === "subscription" ? "sub" : null;
  if (!type) return { error: "bad_type" };
  const amount = typeof e.amount === "string" && e.amount.trim() ? Number(e.amount.replace(",", ".")) : e.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) return { error: "bad_amount" };
  const currency = e.currency == null || e.currency === "" ? "RUB" : String(e.currency).toUpperCase();
  if (!CURRENCY_RE.test(currency)) return { error: "bad_currency" };
  const message = typeof e.message === "string" ? e.message.slice(0, 1000) : "";
  try {
    // value не передаётся: ценность — по курсам сервиса
    return { event: normalize({ id, source, type, user: userOf(e), amount, currency, message, ts: tsOf(e, now) }, rates) };
  } catch (err) {
    return { error: `invalid: ${String(err?.message ?? err).slice(0, 60)}` };
  }
}

/**
 * Тело вебхука → события и ошибки по номерам.
 * @param {object} payload уже разобранный JSON
 * @param {object} [o] {preset, now, rates}
 * @returns {{events: object[], errors: {index: number, reason: string}[]}}
 */
export function parseWebhook(payload, o = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { events: [], errors: [{ index: 0, reason: "not_object" }] };
  const list = Array.isArray(payload.events) ? payload.events : [payload];
  if (!list.length) return { events: [], errors: [{ index: 0, reason: "empty" }] };
  if (list.length > MAX_BATCH) return { events: [], errors: [{ index: 0, reason: "too_many" }] };
  const events = [];
  const errors = [];
  list.forEach((e, index) => {
    const r = parseWebhookEvent(e, o);
    if (r.event) events.push(r.event);
    else errors.push({ index, reason: r.error });
  });
  return { events, errors };
}
