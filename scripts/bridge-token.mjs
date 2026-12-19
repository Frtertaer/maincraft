#!/usr/bin/env node
/**
 * Токены моста и show-сервиса для владельца сервера (Bridge Protocol v1, HMAC-SHA256): новый секрет, токен роли,
 * готовый адрес оверлея для OBS. Справка — `node scripts/bridge-token.mjs --help` (текст — USAGE ниже).
 */
import { randomBytes } from "node:crypto";
import { issueToken, isTokenId, LONG_TOKEN_ROLES } from "../modules/bridge/src/token.js";
import { LIMITS, ROLES } from "../modules/bridge/src/protocol.js";
import { cliArgs } from "./lib/cli.mjs";

// что может роль — для справки; роли без описания печатаются одним именем (список ролей — из протокола)
const ROLE_HELP = {
  overlay: "только чтение — оверлей OBS (по умолчанию)",
  app: "управление шоу: хаос, Директор, бот — сайт",
  operator: "то же и смена режима clean ↔ show — консоль владельца, приложение",
  tool: "чтение всех каналов — диагностика",
  moderator: "модератор текстов зрителей: /moderation show-сервиса — очередь, снять, выпустить, стоп-лист",
};
const roleLines = Object.keys(ROLES)
  .map((r) => `                        ${r.padEnd(10)}${ROLE_HELP[r] ?? ""}`.trimEnd())
  .join("\n");

const USAGE = `Токены моста плагина и show-сервиса (Bridge Protocol v1, HMAC-SHA256).

  node scripts/bridge-token.mjs --gen-secret
      новый секрет (48 случайных байт, base64url) — в окружение сервера MAINCRAFT_BRIDGE_SECRET или show-сервиса
      SHOW_API_SECRET; в файлы репозитория не класть
  MAINCRAFT_BRIDGE_SECRET=… node scripts/bridge-token.mjs --role app --ttl 12h
      токен моста плагина (не дольше 24 ч)
  SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d \\
      --overlay-url http://127.0.0.1:8790
      адрес оверлея для OBS с долгим токеном show-сервиса: номер jti и как отозвать — в stderr

Параметры:
  --gen-secret          напечатать новый секрет и выйти
  --secret-env NAME     переменная окружения с секретом подписи (MAINCRAFT_BRIDGE_SECRET); для show-сервиса —
                        SHOW_API_SECRET
  --role ROLE           роль токена:
${roleLines}
  --ttl TTL             срок: число и s, m, h или d (12h). Дольше 24 ч — только ${LONG_TOKEN_ROLES.join(", ")} и только для
                        show-сервиса, не больше SHOW_OVERLAY_TOKEN_MAX_DAYS суток из окружения (90)
  --sub NAME            кому выдан (необязательно)
  --jti ID              номер токена для отзыва: 8–64 символа A–Z, a–z, 0–9, _ и -; у долгого — случайный, если не задан
  --overlay-url URL     вместо токена напечатать адрес оверлея: URL/overlay?token=…
  -h, --help            эта справка

Печатается только запрошенное: токен, адрес оверлея или секрет; секрет из окружения не выводится. Отзыв токена —
строкой jti в файле SHOW_REVOKED_TOKENS_FILE (сервис перечитает его сам).
Код выхода: 0 — готово; 2 — неверные параметры или нет секрета.`;

const args = cliArgs(
  process.argv.slice(2),
  {
    "gen-secret": { type: "boolean" },
    "secret-env": { type: "string", default: "MAINCRAFT_BRIDGE_SECRET" },
    role: { type: "string", default: "overlay" },
    ttl: { type: "string", default: "12h" },
    sub: { type: "string" },
    jti: { type: "string" },
    "overlay-url": { type: "string" },
  },
  USAGE,
);

if (args["gen-secret"]) {
  console.log(randomBytes(48).toString("base64url"));
  process.exit(0);
}

const secretEnv = args["secret-env"];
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
const role = args.role;
const ttl = args.ttl;
const m = /^(\d{1,7})([smhd])$/.exec(ttl);
if (!m) fail("--ttl: число и единица s, m, h или d, например 12h или 90d");
const seconds = Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
const long = seconds > LIMITS.tokenMaxTtlSec;
let jti = args.jti;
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
const overlayUrl = args["overlay-url"];
try {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueToken(secret, { role, exp: nowSec + seconds, sub: args.sub, jti }, nowSec, { maxTtlSec });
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
