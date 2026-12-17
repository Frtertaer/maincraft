#!/usr/bin/env node
/**
 * Show-сервис одной командой (M9): оверлей для OBS Browser Source, REST и WebSocket для сайта, мост к плагину
 * Paper. Linux-сервер без GUI; наружу — через TLS-прокси (Caddy), сам сервис слушает 127.0.0.1.
 *
 *   node scripts/show-service.mjs [--env <файл .env>] [--host 127.0.0.1] [--port 8790]
 *
 * Настройки — переменные окружения (список в modules/show-service/src/config.js и docs/WEB_API.md); файл --env
 * читается первым, переменные процесса сильнее. Секреты в лог не пишутся. Токен оверлея:
 *
 *   SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 12h \
 *     --overlay-url http://127.0.0.1:8790
 *
 * SIGINT/SIGTERM — штатная остановка: клиентам 1001, мост плагина закрывается.
 */
import { loadEnv, configFromEnv, startShowService, ConfigError, EnvError } from "../modules/show-service/src/index.js";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

let cfg;
try {
  const env = loadEnv(opt("env") ?? null);
  if (opt("host")) env.SHOW_HTTP_HOST = opt("host");
  if (opt("port")) env.SHOW_HTTP_PORT = opt("port");
  cfg = configFromEnv(env);
} catch (e) {
  if (e instanceof ConfigError || e instanceof EnvError || e?.code === "ENOENT") {
    console.error(`show-сервис не запущен: ${e.message}`);
    process.exit(2);
  }
  throw e;
}

const stamp = () => new Date().toISOString();
let service;
try {
  service = await startShowService(cfg, { log: (line) => console.log(`${stamp()} ${line}`) });
} catch (e) {
  // битый стоп-лист модерации, занятый порт: причина одной строкой, без стека
  if (e instanceof ConfigError || e?.code === "EADDRINUSE" || e?.code === "EACCES") {
    console.error(`show-сервис не запущен: ${e.message}`);
    process.exit(2);
  }
  throw e;
}
let stopping = false;
const stop = async (sig) => {
  if (stopping) return;
  stopping = true;
  console.log(`${stamp()} ${sig}: останавливаюсь`);
  await service.close();
  process.exit(0);
};
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
