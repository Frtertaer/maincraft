/**
 * Токены моста: HMAC-SHA256 общим секретом сервера (выдаёт владелец, срок ≤ 24 ч).
 *
 * Формат: base64url(JSON {role, exp[, sub]}) + "." + base64url(HMAC-SHA256(secret, первая часть)).
 * Подписывается сама строка base64url, поэтому JSON не нужно приводить к канонической форме: тот же токен
 * проверяет и Node (этот модуль), и Paper-плагин (maincraft.bridge.protocol.Tokens). exp — секунды Unix.
 *
 * Только Node (node:crypto). Браузер токены не выпускает и не проверяет: клиент передаёт строку как есть.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { LIMITS, ROLES } from "./protocol.js";

export const MIN_SECRET_BYTES = 32;
const SKEW_SEC = 60; // допуск расхождения часов при проверке «срок не больше 24 ч»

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
 * @param {{role: string, exp: number, sub?: string}} claims exp — секунды Unix
 * @param {number} [nowSec]
 */
export function issueToken(secret, { role, exp, sub }, nowSec = Math.floor(Date.now() / 1000)) {
  checkSecret(secret);
  if (!ROLES[role]) throw new RangeError(`неизвестная роль ${role}`);
  if (!Number.isInteger(exp) || exp <= nowSec) throw new RangeError("exp должен быть целым и в будущем");
  if (exp - nowSec > LIMITS.tokenMaxTtlSec) throw new RangeError("срок токена больше 24 ч");
  const claims = sub === undefined ? { role, exp } : { role, exp, sub: String(sub) };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

/**
 * @returns {{ok: true, role: string, exp: number, sub: string|null} | {ok: false, reason: string}}
 *   reason: malformed, bad_signature, expired, too_long, bad_role
 */
export function verifyToken(secret, token, nowSec = Math.floor(Date.now() / 1000)) {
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
  if (!ROLES[claims.role]) return { ok: false, reason: "bad_role" };
  if (claims.exp <= nowSec) return { ok: false, reason: "expired" };
  if (claims.exp - nowSec > LIMITS.tokenMaxTtlSec + SKEW_SEC) return { ok: false, reason: "too_long" };
  return { ok: true, role: claims.role, exp: claims.exp, sub: claims.sub ?? null };
}
