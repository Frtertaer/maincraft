#!/usr/bin/env node
/**
 * Show-сервис одной командой (M9): оверлей для OBS Browser Source, REST и WebSocket для сайта, мост к плагину
 * Paper. Linux-сервер без GUI; наружу — через TLS-прокси, сам сервис слушает 127.0.0.1. Справка —
 * `node scripts/show-service.mjs --help` (текст — USAGE ниже); все настройки — docs/WEB_API.md, раздел 1.
 * SIGINT/SIGTERM — штатная остановка: клиентам 1001, мост плагина закрывается.
 */
import { loadEnv, configFromEnv, startShowService, ConfigError, EnvError } from "../modules/show-service/src/index.js";
import { cliArgs } from "./lib/cli.mjs";

const USAGE = `Show-сервис: оверлей для OBS Browser Source, REST и WebSocket для сайта, мост к плагину Paper (docs/WEB_API.md).

  node scripts/show-service.mjs --env /etc/maincraft/show.env
  node scripts/show-service.mjs --env show.env --host 127.0.0.1 --port 8790

Параметры:
  --env FILE      файл KEY=value с настройками; переменные окружения процесса сильнее файла
  --host ADDR     адрес HTTP и WS (сильнее SHOW_HTTP_HOST; по умолчанию 127.0.0.1 — наружу через TLS-прокси)
  --port N        порт HTTP и WS (сильнее SHOW_HTTP_PORT; по умолчанию 8790)
  -h, --help      эта справка

Главные настройки (все — docs/WEB_API.md, раздел 1):
  SHOW_API_SECRET            секрет токенов API и оверлея, от 32 байт — обязателен
                             (node scripts/bridge-token.mjs --gen-secret)
  SHOW_BRIDGE_URL            мост плагина, например ws://127.0.0.1:8765/bridge — обязателен
  MAINCRAFT_BRIDGE_SECRET    секрет моста: сервис сам выпускает и продлевает себе токен operator
  SHOW_BRIDGE_TOKEN          вместо секрета моста — готовый токен operator (не продлевается)
  SHOW_REVOKED_TOKENS_FILE   отзыв токенов: номер jti по строке; файл перечитывается сам
  SHOW_DIRECTOR=1            ИИ-Директор ведёт мобов в SHOW MODE; SHOW_DIRECTOR_STYLE — alien или horde
  SHOW_DONATIONS=1           донаты: очередь, антиспам, вебхук (SHOW_DONATIONS_WEBHOOK_SECRET); тексты зрителей —
                             через модерацию по правилам площадок (SHOW_MODERATION_PLATFORMS)

Токен оверлея для OBS (адрес для Browser Source):
  SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d \\
    --overlay-url http://127.0.0.1:8790

Секреты в журнал не пишутся. Код выхода: 2 — неверные параметры, настройки или занятый порт (называется
переменная, но не её значение).`;

const args = cliArgs(process.argv.slice(2), { env: { type: "string" }, host: { type: "string" }, port: { type: "string" } }, USAGE);

let cfg;
try {
  const env = loadEnv(args.env ?? null);
  if (args.host) env.SHOW_HTTP_HOST = args.host;
  if (args.port) env.SHOW_HTTP_PORT = args.port;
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
