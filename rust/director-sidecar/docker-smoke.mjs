#!/usr/bin/env node
/**
 * Короткая проверка Docker-образа с Директором (стадия director в rust/Dockerfile):
 *
 *   node rust/director-sidecar/docker-smoke.mjs maincraft-show:ci-director [--port 8794]
 *
 * Запускает контейнер с лимитами стенда и SHOW_DIRECTOR=1 без плагина и проверяет: помощник на Node запущен
 * (/api/v1/state → directorHost.process.state = running), в CLEAN RUN Директор не активен, в окружении помощника
 * нет секретов сервиса. Секреты генерируются на месте и не печатаются. Код выхода 0 — всё прошло.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { issueToken } from "../../modules/bridge/src/server.js";

const args = process.argv.slice(2);
const image = args.find((a) => !a.startsWith("--")) || "maincraft-show:director";
const pi = args.indexOf("--port");
const port = pi >= 0 ? Number(args[pi + 1]) : 8794;
const name = `maincraft-director-smoke-${process.pid}`;
const apiSecret = randomBytes(32).toString("base64url");
const bridgeSecret = randomBytes(32).toString("base64url");

const docker = (a) => spawnSync("docker", a, { encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (what, ok, info) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` — ${JSON.stringify(info)?.slice(0, 300)}`}`);
  if (!ok) failed++;
};

const run = docker([
  "run", "-d", "--name", name, "--network", "host", "--read-only", "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges:true", "--memory", "256m", "--cpus", "0.5", "--pids-limit", "64",
  "-e", `SHOW_HTTP_PORT=${port}`, "-e", `SHOW_API_SECRET=${apiSecret}`, "-e", `MAINCRAFT_BRIDGE_SECRET=${bridgeSecret}`,
  "-e", "SHOW_BRIDGE_URL=ws://127.0.0.1:9/bridge", "-e", "SHOW_DIRECTOR=1", image,
]);
if (run.status !== 0) {
  console.error(`docker run: ${run.stderr}`);
  process.exit(1);
}

try {
  const token = issueToken(apiSecret, { role: "operator", exp: Math.floor(Date.now() / 1000) + 600, sub: "smoke" });
  let host = null;
  for (let i = 0; i < 60 && host?.process?.state !== "running"; i++) {
    await sleep(500);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/state`, { headers: { authorization: `Bearer ${token}` } });
      host = (await r.json()).directorHost ?? null;
    } catch {
      host = null;
    }
  }
  check("помощник Директора запущен", host?.process?.state === "running", host?.process);
  check("в CLEAN RUN Директор не активен", host?.active === false, host?.active);

  const pid = host?.process?.pid;
  const env = pid ? docker(["exec", name, "cat", `/proc/${pid}/environ`]) : { stdout: "" };
  const keys = env.stdout.split("\0").filter(Boolean).map((l) => l.split("=")[0]).sort();
  check("окружение помощника: только PATH, HOME, MAINCRAFT_MODULES, NODE_ENV", keys.join(",") === "HOME,MAINCRAFT_MODULES,NODE_ENV,PATH", keys);
  check("секретов в окружении помощника нет", !env.stdout.includes(apiSecret) && !env.stdout.includes(bridgeSecret), "секрет найден");

  const stats = docker(["stats", "--no-stream", "--format", "{{.MemUsage}} pids={{.PIDs}}", name]);
  console.log(`память и процессы: ${stats.stdout.trim()}`);
} finally {
  const logs = docker(["logs", name]);
  const text = (logs.stdout || "") + (logs.stderr || "");
  check("в журнале нет секретов", !text.includes(apiSecret) && !text.includes(bridgeSecret), "секрет найден");
  check("в журнале есть запуск помощника", /Директор: помощник запущен/.test(text), text.split("\n").slice(-5));
  docker(["rm", "-f", name]);
}
process.exit(failed ? 1 : 0);
