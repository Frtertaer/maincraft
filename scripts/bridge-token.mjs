#!/usr/bin/env node
/**
 * Токены моста для владельца сервера (Bridge Protocol v1, HMAC-SHA256, срок ≤ 24 ч).
 *
 *   node scripts/bridge-token.mjs --gen-secret
 *       новый общий секрет (48 случайных байт, base64url) — положить в окружение сервера
 *       MAINCRAFT_BRIDGE_SECRET (Paper-плагин читает его оттуда же) и никуда не коммитить
 *   MAINCRAFT_BRIDGE_SECRET=... node scripts/bridge-token.mjs --role overlay --ttl 12h [--sub obs]
 *       токен для роли: overlay (только чтение, для OBS), app (управление), tool (диагностика)
 *
 * Печатается только запрошенное: токен или новый секрет. Секрет из окружения не выводится.
 */
import { randomBytes } from "node:crypto";
import { issueToken } from "../modules/bridge/src/token.js";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

if (args.includes("--gen-secret")) {
  console.log(randomBytes(48).toString("base64url"));
  process.exit(0);
}

const secret = process.env.MAINCRAFT_BRIDGE_SECRET;
if (!secret) {
  console.error("нужен MAINCRAFT_BRIDGE_SECRET в окружении (новый: --gen-secret)");
  process.exit(2);
}
const role = opt("role", "overlay");
const ttl = opt("ttl", "12h");
const m = /^(\d+)([smh])$/.exec(ttl);
if (!m) {
  console.error("--ttl: число и единица s, m или h, например 12h");
  process.exit(2);
}
const seconds = Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2]];
try {
  console.log(issueToken(secret, { role, exp: Math.floor(Date.now() / 1000) + seconds, sub: opt("sub", undefined) }));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
