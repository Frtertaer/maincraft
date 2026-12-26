/**
 * Show-сервис для тестов и живых прогонов: одна из двух реализаций с одними и теми же настройками.
 *
 * - Node (по умолчанию) — в этом же процессе, startShowService;
 * - Rust — отдельный процесс, если в окружении есть SHOW_SERVICE_BIN (rust/target/…/maincraft-show).
 *
 * Снаружи они не различаются: адрес, состояние через REST, остановка. Тест, которому нужны внутренности сервиса,
 * берёт startNodeService — всегда Node, и сам сервис в поле inside.
 */
import { spawn } from "node:child_process";
import { startShowService, configFromEnv } from "../src/index.js";
import { issueToken } from "../../bridge/src/token.js";

const START_MS = 15_000;
const STOP_MS = 8_000;

/** Адрес и состояние — общие для обеих реализаций. */
class RunningService {
  /**
   * @param {string} httpUrl
   * @param {string} apiSecret
   * @param {() => Promise<void>} close
   * @param {{pid?: number, inside?: object}} where pid — отдельный процесс сервиса на Rust; inside — сервис на Node
   */
  constructor(httpUrl, apiSecret, close, { pid = null, inside = null }) {
    this.httpUrl = httpUrl;
    this.url = `${httpUrl.replace(/^http/, "ws")}/api/v1/bridge`;
    this.close = close;
    this.pid = pid;
    this.inside = inside;
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    this.reader = issueToken(apiSecret, { role: "tool", exp, sub: "harness" });
  }

  /** Реализация — для отчёта прогона. */
  get kind() {
    return this.inside ? "node" : "rust";
  }

  async get(path) {
    const r = await fetch(this.httpUrl + path, { headers: { authorization: `Bearer ${this.reader}` } });
    return r.json();
  }

  /** Состояние связи с плагином: open, connecting, reconnecting… */
  async link() {
    return (await this.get("/api/v1/health")).upstream;
  }

  /** Режим сервера, как его видит сервис: clean или show. */
  async mode() {
    return (await this.get("/api/v1/health")).mode.mode;
  }

  state() {
    return this.get("/api/v1/state");
  }

  /** Связь есть, и мир плагина дошёл. */
  async ready() {
    return (await this.link()) === "open" && (await this.state()).world.ready;
  }
}

/** Бинарник: адрес — из первой строки лога; настройки — только из env, окружение теста не наследуется. */
async function startBinary(bin, env, log) {
  const given = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined));
  const child = spawn(bin, [], { env: { PATH: process.env.PATH, ...given }, stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise((r) => child.once("exit", (code, signal) => r({ code, signal })));
  // прогон упал, не остановив сервис, — процесс не остаётся сиротой
  const orphan = () => child.kill("SIGKILL");
  process.once("exit", orphan);
  child.once("exit", () => process.off("exit", orphan));
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (s) => (stderr += s));
  const address = new Promise((resolve) => {
    let rest = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const text = line.replace(/^\S+ /, ""); // без времени, как строки лога реализации на Node
        log(text);
        const url = /^show-сервис: (http:\S+)/.exec(text)?.[1];
        if (url) resolve(url);
      }
    });
  });
  let timer;
  const late = new Promise((r) => (timer = setTimeout(r, START_MS, null)));
  const httpUrl = await Promise.race([address, exited.then(() => null), late]);
  clearTimeout(timer);
  if (!httpUrl) {
    child.kill("SIGKILL");
    throw new Error(`сервис не запустился: ${stderr.trim() || `нет адреса за ${START_MS} мс`}`);
  }
  const close = async () => {
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    const { code, signal } = await exited;
    clearTimeout(kill);
    if (code !== 0) throw new Error(`сервис остановился с кодом ${code ?? signal}: ${stderr.trim()}`);
  };
  return new RunningService(httpUrl, env.SHOW_API_SECRET, close, { pid: child.pid });
}

/** Сервис на Node в этом же процессе, что бы ни стояло в SHOW_SERVICE_BIN. */
export async function startNodeService(env, { log = () => {} } = {}) {
  const service = await startShowService(configFromEnv(env), { log });
  return new RunningService(service.httpUrl, env.SHOW_API_SECRET, () => service.close(), { inside: service });
}

/**
 * @param {Record<string, string|undefined>} env настройки сервиса (docs/WEB_API.md, раздел 1)
 * @param {{log?: (line: string) => void}} [o] строки лога без времени
 * @returns {Promise<RunningService>}
 */
export async function startService(env, { log = () => {} } = {}) {
  const bin = process.env.SHOW_SERVICE_BIN;
  return bin ? startBinary(bin, env, log) : startNodeService(env, { log });
}
