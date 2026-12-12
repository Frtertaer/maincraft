/**
 * Настройки show-сервиса из окружения (файл .env + переменные процесса, см. env.js). Секреты только из окружения:
 * в репозитории — .env.example с пустыми значениями.
 *
 * | Переменная | По умолчанию | Смысл |
 * |---|---|---|
 * | SHOW_HTTP_HOST | 127.0.0.1 | адрес HTTP и WS сервиса; наружу — через TLS-прокси (Caddy) |
 * | SHOW_HTTP_PORT | 8790 | порт HTTP и WS |
 * | SHOW_API_SECRET | — | секрет токенов API и оверлея (≥ 32 байт); не тот же, что у моста |
 * | SHOW_BRIDGE_URL | — | мост плагина, ws://127.0.0.1:8766/bridge |
 * | SHOW_BRIDGE_TOKEN | — | готовый токен роли app для моста плагина… |
 * | MAINCRAFT_BRIDGE_SECRET | — | …или секрет моста: сервис сам выпускает токен app и обновляет его |
 * | SHOW_CORS_ORIGINS | * | откуда сайт может звать REST (через запятую) |
 * | SHOW_WS_ORIGINS | (любые) | откуда браузеры могут открыть WS (через запятую) |
 * | SHOW_EVENTS_KEEP | 500 | сколько последних событий отдаёт /api/v1/events |
 */
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { MIN_SECRET_BYTES } from "../../bridge/src/token.js";

export const SERVICE_NAME = "maincraft-show";
export const SERVICE_VERSION = "0.1.0";
export const API_PREFIX = "/api/v1";
export const BRIDGE_PATH = `${API_PREFIX}/bridge`;
/** Корень статики: modules/ (оверлей и его модули). */
export const MODULES_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export class ConfigError extends Error {}

function int(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name}: целое от ${min} до ${max}`);
  return n;
}

function list(raw) {
  if (raw === undefined || raw === "") return null;
  const items = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

function secretOk(s) {
  return typeof s === "string" && Buffer.byteLength(s, "utf8") >= MIN_SECRET_BYTES;
}

/**
 * @param {Record<string, string|undefined>} env
 * @returns {object} конфиг; ошибки — ConfigError с названием переменной, без значений
 */
export function configFromEnv(env) {
  const apiSecret = env.SHOW_API_SECRET;
  if (!secretOk(apiSecret)) throw new ConfigError(`SHOW_API_SECRET: нужен секрет от ${MIN_SECRET_BYTES} байт (node scripts/bridge-token.mjs --gen-secret)`);
  const url = env.SHOW_BRIDGE_URL;
  if (!url || !/^wss?:\/\/[^/\s]+\/\S*$/.test(url)) throw new ConfigError("SHOW_BRIDGE_URL: адрес моста плагина, например ws://127.0.0.1:8766/bridge");
  const token = env.SHOW_BRIDGE_TOKEN || null;
  const bridgeSecret = env.MAINCRAFT_BRIDGE_SECRET || null;
  if (!token && !bridgeSecret) throw new ConfigError("нужен SHOW_BRIDGE_TOKEN (токен роли app) или MAINCRAFT_BRIDGE_SECRET (сервис выпустит токен сам)");
  if (bridgeSecret && !secretOk(bridgeSecret)) throw new ConfigError(`MAINCRAFT_BRIDGE_SECRET: секрет от ${MIN_SECRET_BYTES} байт`);
  if (bridgeSecret && bridgeSecret === apiSecret) throw new ConfigError("SHOW_API_SECRET и MAINCRAFT_BRIDGE_SECRET должны различаться: токен оверлея не должен открывать мост плагина");
  return {
    http: { host: env.SHOW_HTTP_HOST || "127.0.0.1", port: int(env, "SHOW_HTTP_PORT", 8790, 0, 65535) },
    apiSecret,
    upstream: { url, token, secret: bridgeSecret, tokenTtlSec: 12 * 3600 },
    cors: list(env.SHOW_CORS_ORIGINS) ?? ["*"],
    wsOrigins: list(env.SHOW_WS_ORIGINS),
    eventsKeep: int(env, "SHOW_EVENTS_KEEP", 500, 10, 10_000),
    restControlPerSec: 2,
    staticRoot: MODULES_ROOT,
  };
}
