/**
 * Запуск Rust-сервиса maincraft-show для тестов совместимости: отдельный процесс на свободном порту
 * (SHOW_HTTP_PORT=0, адрес — из первой строки лога), окружение — только переданное (без переменных процесса).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");

export function rustBin() {
  if (process.env.MAINCRAFT_SHOW_BIN) return process.env.MAINCRAFT_SHOW_BIN;
  for (const p of [join(repo, "rust/target/release/maincraft-show"), join(repo, "rust/target/debug/maincraft-show")]) if (existsSync(p)) return p;
  throw new Error("нет бинарника maincraft-show: cd rust && cargo build --release");
}

/** Процесс с кодом выхода: для проверок ошибок конфигурации. */
export function runRust(args, env) {
  return new Promise((resolve) => {
    const p = spawn(rustBin(), args, { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("exit", (code) => resolve({ code, out, err }));
  });
}

export async function spawnRust(env, { args = [] } = {}) {
  const p = spawn(rustBin(), ["serve", ...args], {
    env: { PATH: process.env.PATH, SHOW_HTTP_HOST: "127.0.0.1", SHOW_HTTP_PORT: "0", SHOW_STATIC_ROOT: join(repo, "modules"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  let err = "";
  p.stderr.on("data", (c) => (err += c));
  const httpUrl = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`maincraft-show не стартовал: ${err}`)), 10_000);
    p.stdout.on("data", (c) => {
      log += c;
      const m = /show-сервис \(rust\): (http:\/\/\S+)/.exec(log);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
    p.on("exit", (code) => {
      clearTimeout(t);
      reject(new Error(`maincraft-show вышел с кодом ${code}: ${err}`));
    });
  });
  const exited = new Promise((r) => p.on("exit", (code, sig) => r({ code, sig })));
  const health = () => fetch(httpUrl + "/api/v1/health").then((r) => r.json());
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const svc = {
    process: p,
    httpUrl,
    url: httpUrl.replace(/^http/, "ws") + "/api/v1/bridge",
    log: () => log,
    stderr: () => err,
    health,
    async upstreamOpen() {
      return (await health()).upstream === "open";
    },
    async mode() {
      return (await health()).mode.mode;
    },
    /** Связь с плагином открыта и мир пришёл (как service.upstream.open && world.ready у Node). */
    async ready(readToken, ms = 6000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const h = await health();
        if (h.upstream === "open") {
          if (!readToken) return true;
          const s = await fetch(httpUrl + "/api/v1/state", { headers: { authorization: `Bearer ${readToken}` } });
          if ((await s.json()).world?.ready) return true;
        }
        await sleep(20);
      }
      throw new Error("сервис не связался с плагином");
    },
    async close() {
      if (p.exitCode !== null) return { code: p.exitCode };
      p.kill("SIGTERM");
      const r = await Promise.race([exited, sleep(5000).then(() => null)]);
      if (!r) {
        p.kill("SIGKILL");
        throw new Error("maincraft-show не остановился по SIGTERM за 5 с");
      }
      return r;
    },
  };
  return svc;
}
