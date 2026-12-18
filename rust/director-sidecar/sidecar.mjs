#!/usr/bin/env node
/**
 * Помощник Директора: процесс, который Rust show-сервис запускает при SHOW_DIRECTOR=1 (см. link.mjs и
 * rust/README.md, раздел «ИИ-Директор»). Код Директора берётся из каталога modules/, который сервис раздаёт как
 * статику (MAINCRAFT_MODULES), поэтому помощник всегда идёт той же версии, что Node-сервис рядом.
 *
 *   node rust/director-sidecar/sidecar.mjs      (stdin/stdout — протокол; stderr — журнал)
 *
 * stdout занят протоколом: всё, что код Директора пишет через console.log, уходит в stderr.
 */
import { createInterface } from "node:readline";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { SidecarLink } from "./link.mjs";

const out = process.stdout;
for (const k of ["log", "info", "debug"]) console[k] = (...a) => console.error(...a);

const here = dirname(fileURLToPath(import.meta.url));
const modules = resolve(process.env.MAINCRAFT_MODULES || join(here, "..", "..", "modules"));
const load = (p) => import(pathToFileURL(join(modules, p)).href);

const [{ DirectorHost }, { clientFromEnv }] = await Promise.all([
  load("show-service/src/director-host.js"),
  load("character-engine/src/llm.js"),
]);

let closing = false;
const write = (msg) => {
  if (closing) return;
  out.write(JSON.stringify(msg) + "\n");
};

const link = new SidecarLink({
  write,
  makeHost: (o) => new DirectorHost(o),
  makeLlm: (cfg) => {
    const provider = process.env.CE_LLM_PROVIDER || "none";
    if (provider === "none") return null;
    return clientFromEnv(process.env, { timeoutMs: Number.isInteger(cfg.llmTimeoutMs) ? cfg.llmTimeoutMs : 4000 });
  },
});

const shutdown = (code) => {
  link.stop();
  closing = true;
  // stdout дописывается до выхода: последний status и log не теряются
  out.write("", () => process.exit(code));
};

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  link.onLine(line);
  if (link.stopped) shutdown(0);
});
rl.on("close", () => shutdown(0)); // сервис закрыл stdin (остановка или падение) — помощник не живёт один
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
process.on("uncaughtException", (e) => {
  console.error(`помощник Директора: ${e?.stack ?? e}`);
  shutdown(1);
});
