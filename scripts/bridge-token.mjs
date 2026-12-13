#!/usr/bin/env node
/**
 * Токены моста для владельца сервера (Bridge Protocol v1, HMAC-SHA256, срок ≤ 24 ч; у оверлея show-сервиса — дольше).
 *
 *   node scripts/bridge-token.mjs --gen-secret
 *       новый общий секрет (48 случайных байт, base64url) — положить в окружение сервера
 *       MAINCRAFT_BRIDGE_SECRET (Paper-плагин читает его оттуда же) и никуда не коммитить
 *   MAINCRAFT_BRIDGE_SECRET=... node scripts/bridge-token.mjs --role overlay --ttl 12h [--sub obs]
 *       токен для роли: overlay (только чтение, для OBS), app (управление шоу — сайт), operator (то же и смена
 *       режима clean ↔ show — консоль владельца, приложение), tool (диагностика)
 *   SHOW_API_SECRET=... node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 12h \
 *       --overlay-url http://127.0.0.1:8790
 *       токен show-сервиса (M9) — подписан его секретом; с --overlay-url печатается готовый адрес оверлея для OBS
 *   SHOW_API_SECRET=... node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d \
 *       --overlay-url https://show.example.org
 *       долгий токен оверлея для OBS (дольше 24 ч — только роль overlay и только для show-сервиса): у него есть номер
 *       jti (--jti ID или случайный), по нему токен отзывают — строкой в файле SHOW_REVOKED_TOKENS_FILE. Срок — не
 *       больше SHOW_OVERLAY_TOKEN_MAX_DAYS из окружения (как у сервиса; по умолчанию 90 сут)
 *
 * --ttl: число и единица s, m, h или d. Печатается только запрошенное: токен, адрес оверлея или новый секрет; номер
 * токена (jti) и как его отозвать — в stderr. Секрет из окружения не выводится.
 */
import { randomBytes } from "node:crypto";
import { issueToken, isTokenId, LONG_TOKEN_ROLES } from "../modules/bridge/src/token.js";
import { LIMITS } from "../modules/bridge/src/protocol.js";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

if (args.includes("--gen-secret")) {
  console.log(randomBytes(48).toString("base64url"));
  process.exit(0);
}

const secretEnv = opt("secret-env", "MAINCRAFT_BRIDGE_SECRET");
if (!/^[A-Z_][A-Z0-9_]*$/.test(secretEnv)) {
  console.error("--secret-env: имя переменной окружения, например SHOW_API_SECRET");
  process.exit(2);
}
const secret = process.env[secretEnv];
if (!secret) {
  console.error(`нужен ${secretEnv} в окружении (новый: --gen-secret)`);
  process.exit(2);
}
const fail = (msg) => {
  console.error(msg);
  process.exit(2);
};
const role = opt("role", "overlay");
const ttl = opt("ttl", "12h");
const m = /^(\d{1,7})([smhd])$/.exec(ttl);
if (!m) fail("--ttl: число и единица s, m, h или d, например 12h или 90d");
const seconds = Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
const long = seconds > LIMITS.tokenMaxTtlSec;
let jti = opt("jti", undefined);
if (jti !== undefined && !isTokenId(jti)) fail("--jti: 8–64 символа A–Z, a–z, 0–9, _ и -");
let maxTtlSec = LIMITS.tokenMaxTtlSec;
if (long) {
  if (!LONG_TOKEN_ROLES.includes(role)) fail(`--ttl больше 24 ч — только для роли ${LONG_TOKEN_ROLES.join(", ")} (только чтение, OBS)`);
  if (secretEnv === "MAINCRAFT_BRIDGE_SECRET") fail("мост плагина принимает токены не дольше 24 ч; долгий токен оверлея — для show-сервиса: --secret-env SHOW_API_SECRET");
  const days = process.env.SHOW_OVERLAY_TOKEN_MAX_DAYS ?? "";
  const maxDays = days === "" ? 90 : Number(days);
  if (!Number.isInteger(maxDays) || maxDays < 0 || maxDays > 366) fail("SHOW_OVERLAY_TOKEN_MAX_DAYS: целое от 0 до 366");
  if (maxDays === 0) fail("SHOW_OVERLAY_TOKEN_MAX_DAYS=0: сервис принимает токены не дольше 24 ч");
  maxTtlSec = maxDays * 86400;
  jti ??= `obs-${randomBytes(9).toString("base64url")}`;
}
const overlayUrl = opt("overlay-url", undefined);
try {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueToken(secret, { role, exp: nowSec + seconds, sub: opt("sub", undefined), jti }, nowSec, { maxTtlSec });
  if (overlayUrl) {
    const u = new URL("/overlay", overlayUrl);
    u.searchParams.set("token", token);
    console.log(u.toString());
  } else console.log(token);
  if (jti !== undefined) {
    const until = new Date((nowSec + seconds) * 1000).toISOString().slice(0, 10);
    console.error(`номер токена (jti): ${jti}, действует до ${until}. Отозвать: строкой ${jti} в файле SHOW_REVOKED_TOKENS_FILE (сервис перечитает сам) или в SHOW_REVOKED_TOKENS с перезапуском`);
  }
} catch (e) {
  fail(e.message);
}
