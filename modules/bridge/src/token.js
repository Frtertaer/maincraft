/**
 * Токены моста: HMAC-SHA256 общим секретом сервера (выдаёт владелец, срок ≤ 24 ч).
 *
 * Формат: base64url(JSON {role, exp[, sub][, jti]}) + "." + base64url(HMAC-SHA256(secret, первая часть)).
 * Подписывается сама строка base64url, поэтому JSON не нужно приводить к канонической форме: тот же токен
 * проверяет и Node (этот модуль), и Paper-плагин (maincraft.bridge.protocol.Tokens). exp — секунды Unix.
 * jti — необязательный номер токена (8–64 символа base64url): по нему токен отзывают.
 *
 * Дольше 24 ч живёт только токен оверлея для show-сервиса (OBS, чтобы не менять адрес Browser Source каждый
 * день): роль overlay — только чтение, jti обязателен, срок — не больше того, что разрешил сервис
 * (verifyToken(..., {longTtlSec}), SHOW_OVERLAY_TOKEN_MAX_DAYS) и не больше LIMITS.longTokenMaxTtlSec. Плагин такие
 * токены не принимает (too_long): к мосту плагина ходят только короткие.
 *
 * Только Node (node:crypto). Браузер токены не выпускает и не проверяет: клиент передаёт строку как есть.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { LIMITS, isRole } from "./protocol.js";

export const MIN_SECRET_BYTES = 32;
const SKEW_SEC = 60; // допуск расхождения часов при проверке «срок не больше 24 ч»
/** Роли, которым можно выпустить токен дольше 24 ч (с jti): только чтение для оверлея OBS. */
export const LONG_TOKEN_ROLES = Object.freeze(["overlay"]);
const TOKEN_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** jti: 8–64 символа A–Z, a–z, 0–9, _ и - (так его пишут в список отзыва). */
export const isTokenId = (v) => typeof v === "string" && TOKEN_ID.test(v);

/** Роль из токена без проверки подписи (её проверяет сервер моста); null — токен испорчен или роль незнакома. */
export function tokenRole(token) {
  try {
    const role = JSON.parse(Buffer.from(String(token).split(".")[0], "base64url").toString("utf8"))?.role;
    return isRole(role) ? role : null;
  } catch {
    return null;
  }
}

function checkSecret(secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new RangeError(`секрет моста должен быть строкой от ${MIN_SECRET_BYTES} байт`);
  }
}

function sign(secret, payload) {
  return createHmac("sha256", Buffer.from(secret, "utf8")).update(payload, "ascii").digest("base64url");
}

/**
 * @param {string} secret
 * @param {{role: string, exp: number, sub?: string, jti?: string}} claims exp — секунды Unix
 * @param {number} [nowSec]
 * @param {{maxTtlSec?: number}} [o] maxTtlSec — сколько может жить токен оверлея с jti (сверх 24 ч; по умолчанию 24 ч)
 */
export function issueToken(secret, { role, exp, sub, jti }, nowSec = Math.floor(Date.now() / 1000), { maxTtlSec = LIMITS.tokenMaxTtlSec } = {}) {
  checkSecret(secret);
  if (!isRole(role)) throw new RangeError(`неизвестная роль ${role}`);
  if (!Number.isInteger(exp) || exp <= nowSec) throw new RangeError("exp должен быть целым и в будущем");
  if (jti !== undefined && !isTokenId(jti)) throw new RangeError("jti: 8–64 символа A–Z, a–z, 0–9, _ и -");
  const ttl = exp - nowSec;
  if (ttl > LIMITS.tokenMaxTtlSec) {
    if (!LONG_TOKEN_ROLES.includes(role) || jti === undefined) throw new RangeError("срок токена больше 24 ч: дольше живёт только токен оверлея с jti");
    const max = Math.min(maxTtlSec, LIMITS.longTokenMaxTtlSec);
    if (ttl > max) throw new RangeError(`срок токена оверлея больше ${Math.max(1, Math.floor(max / 86400))} сут`);
  }
  const claims = { role, exp };
  if (sub !== undefined) claims.sub = String(sub);
  if (jti !== undefined) claims.jti = jti;
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

/**
 * @param {string} secret
 * @param {unknown} token
 * @param {number} [nowSec]
 * @param {{longTtlSec?: number, revoked?: ((jti: string) => boolean) | null}} [o]
 *   longTtlSec — сколько может жить токен оверлея с jti (0 — как у плагина, только 24 ч);
 *   revoked — отозван ли токен с этим jti
 * @returns {{ok: true, role: string, exp: number, sub: string|null, jti: string|null} | {ok: false, reason: string}}
 *   reason: malformed, bad_signature, expired, too_long, bad_role, revoked
 */
export function verifyToken(secret, token, nowSec = Math.floor(Date.now() / 1000), { longTtlSec = 0, revoked = null } = {}) {
  checkSecret(secret);
  if (typeof token !== "string" || token.length > 1024) return { ok: false, reason: "malformed" };
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return { ok: false, reason: "malformed" };
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(sig)) return { ok: false, reason: "malformed" };
  const want = Buffer.from(sign(secret, payload), "base64url");
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: "bad_signature" };
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!claims || typeof claims !== "object" || !Number.isInteger(claims.exp)) return { ok: false, reason: "malformed" };
  if (claims.jti !== undefined && !isTokenId(claims.jti)) return { ok: false, reason: "malformed" };
  if (!isRole(claims.role)) return { ok: false, reason: "bad_role" };
  if (claims.exp <= nowSec) return { ok: false, reason: "expired" };
  const ttl = claims.exp - nowSec;
  if (ttl > LIMITS.tokenMaxTtlSec + SKEW_SEC) {
    const longOk = LONG_TOKEN_ROLES.includes(claims.role) && claims.jti !== undefined && ttl <= Math.min(longTtlSec, LIMITS.longTokenMaxTtlSec) + SKEW_SEC;
    if (!longOk) return { ok: false, reason: "too_long" };
  }
  if (claims.jti !== undefined && revoked?.(claims.jti)) return { ok: false, reason: "revoked" };
  return { ok: true, role: claims.role, exp: claims.exp, sub: claims.sub ?? null, jti: claims.jti ?? null };
}
