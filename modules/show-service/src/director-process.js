/**
 * ИИ-Директор отдельным процессом — для show-сервиса на Rust (rust/crates/show/src/director.rs). Сервис на Node держит
 * того же DirectorHost у себя; здесь у него вместо хаба сервиса своё соединение с мостом плагина и строки JSON.
 *
 * stdout, по объекту в строке:
 *   {"t", "d", "log"}   — сообщение оверлеям и сайту (director.state, persona.update); log — и в журнал событий;
 *   {"line"}            — строка лога;
 *   {"status", "link"}  — раз в секунду: состояние для GET /api/v1/state и связь с плагином. По ним сервис видит и то,
 *                         что процесс не завис.
 * stdin закрылся — сервис остановился или упал: процесс завершается. Поэтому сигналы остановки он пропускает мимо:
 * Ctrl+C в терминале и systemd шлют их всей группе, а порядок остановки задаёт сервис.
 *
 * Настройки — те же переменные окружения, что у сервиса (config.js).
 */
import { directorProcessFromEnv } from "./config.js";
import { DirectorHost } from "./director-host.js";
import { Upstream } from "./upstream.js";

const STATUS_MS = 1000;
/** Сколько ждать, пока плагин ответит на закрытие соединения. */
const CLOSE_MS = 1000;
/** Каналы моста, которые нужны Директору. */
const WANT = ["world", "bot", "mode"];

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

function start(cfg) {
  const upstream = new Upstream({ ...cfg.upstream, want: WANT, onMessage: (msg) => host.onUpstream(msg) });
  const host = new DirectorHost({
    upstream,
    // до ответа плагина — CLEAN RUN, как у хаба сервиса
    mode: () => upstream.mode?.mode ?? "clean",
    publish: (t, d, { log = true } = {}) => say({ t, d, log }),
    cfg: cfg.director,
    log: (line) => say({ line }),
  });
  const report = () => say({ status: host.status(), link: upstream.state });
  host.start();
  upstream.start();
  report();
  const reports = setInterval(report, STATUS_MS);

  process.stdin.resume().once("end", () => {
    clearInterval(reports);
    host.stop();
    upstream.stop();
    setTimeout(() => process.exit(0), CLOSE_MS).unref();
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {});
process.stdout.on("error", () => process.exit(0)); // читать некому: сервиса больше нет

try {
  start(directorProcessFromEnv(process.env));
} catch (e) {
  console.error(`ИИ-Директор не запущен: ${e.message}`);
  process.exit(2);
}
