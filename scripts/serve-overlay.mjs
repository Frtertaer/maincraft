#!/usr/bin/env node
/**
 * Раздаёт стрим-оверлей по HTTP на 127.0.0.1 для browser source в OBS.
 * ES-модули и Web Worker не загружаются через file://, поэтому нужен локальный HTTP.
 *
 *   node scripts/serve-overlay.mjs [--port 17860]
 *
 * URL для OBS печатается при старте; параметры страницы описаны в modules/stream-overlay/overlay-main.js.
 */
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startStaticServer } from "./bench/serve.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const i = process.argv.indexOf("--port");
const port = i >= 0 ? Number(process.argv[i + 1]) : 17860;
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`некорректный порт: ${process.argv[i + 1]}`);
  process.exit(2);
}

const server = await startStaticServer({ "/modules": join(ROOT, "modules") }, { port });
const base = `${server.url}/modules/stream-overlay/overlay.html`;
console.log(`Оверлей: ${base}`);
console.log(`С метриками кадра (для настройки сцены): ${base}?stats=1`);
console.log("Ctrl+C — остановить.");
const stop = () => server.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
