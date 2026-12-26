#!/usr/bin/env node
/**
 * Сколько стоит show-сервис машине: CPU и память его процесса и задержка «плагин → зритель», когда к нему подключены
 * оверлеи и страницы сайта. Подставной плагин шлёт живой поток — 24 моба 20 раз в секунду, статус бота, телеметрию.
 *
 * Без SHOW_SERVICE_BIN — сервис на Node.js, тоже отдельным процессом. Задержка — вместе с разбором сообщения у
 * зрителя; все зрители живут в процессе замера, поэтому при сотнях её большая часть — их очередь, а не сервис.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken, startBridgeServer } from "../../modules/bridge/src/server.js";
import { percentile } from "../../modules/core/src/stats.js";
import { startService } from "../../modules/show-service/harness/start.mjs";
import { clockTicks, memKb, procStat } from "../../server-pack/scripts/proc-sampler.mjs";
import { cliArgs } from "../lib/cli.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MOBS = 24;
const TICK_MS = 50;
const WARMUP_MS = 3000;

const USAGE = `Нагрузка show-сервиса зрителями: CPU, память, задержка «плагин → зритель».

  node scripts/bench/service-load.mjs [параметры]
  SHOW_SERVICE_BIN=rust/target/release/maincraft-show node scripts/bench/service-load.mjs

  --viewers N    сколько оверлеев подключено (1–1000, по умолчанию 100)
  --seconds N    сколько мерить (5–600, по умолчанию 15)
  --json ФАЙЛ    записать отчёт
  -h, --help     эта справка

Сервис на Rust — его программа в SHOW_SERVICE_BIN; без неё — на Node.js.`;

function whole(text, name, min, max) {
  const n = Number(text);
  if (Number.isInteger(n) && n >= min && n <= max) return n;
  process.stderr.write(`--${name}: целое ${min}–${max}\n`);
  process.exit(2);
}

/**
 * Плагин Paper глазами сервиса: мир из 24 идущих мобов каждый тик, статус бота 2 раза и телеметрия раз в секунду.
 * Статус сервис передаёт как есть, поэтому время отправки едет в нём (sentAt).
 */
async function startPlugin(secret) {
  const srv = await startBridgeServer({ secret });
  const mobs = Array.from({ length: MOBS }, (_, i) => ({ id: 100 + i, type: i % 2 ? "zombie" : "skeleton", y: 64, hp: 20, maxHp: 20, flags: 0 }));
  let tick = 0;
  const timer = setInterval(() => {
    srv.hub.tick = ++tick;
    const at = (i, phase) => Math.round((Math.sin(tick / 40 + i + phase) * 12 + i) * 100) / 100;
    srv.hub.world(mobs.map((m, i) => ({ ...m, x: at(i, 0), z: at(i, 2), yaw: (tick * 3 + i * 15) % 360 })));
    if (tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 18, maxHealth: 20, food: 17, inventory: [], curses: [], sentAt: performance.now() });
    if (tick % 20 === 0) srv.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1, p95: 2, p99: 3 }, players: 1, entities: MOBS, mode: srv.hub.mode });
    srv.hub.flush();
  }, TICK_MS);
  return {
    url: srv.url,
    close: () => {
      clearInterval(timer);
      return srv.close();
    },
  };
}

/** Сервис отдельным процессом: SHOW_SERVICE_BIN или Node.js за такой же программой. */
async function startProcess(env) {
  if (process.env.SHOW_SERVICE_BIN) return { service: await startService(env), kind: "rust", clean: () => {} };
  const dir = mkdtempSync(join(tmpdir(), "service-load-"));
  const bin = join(dir, "run");
  writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${join(ROOT, "scripts/show-service.mjs")}' "$@"\n`, { mode: 0o755 });
  process.env.SHOW_SERVICE_BIN = bin;
  return { service: await startService(env), kind: "node", clean: () => rmSync(dir, { recursive: true, force: true }) };
}

const cpuMs = (pid) => (procStat(pid).ticks * 1000) / clockTicks();
const round = (v, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

async function main() {
  const o = cliArgs(process.argv.slice(2), { viewers: { type: "string", default: "100" }, seconds: { type: "string", default: "15" }, json: { type: "string" } }, USAGE);
  const viewers = whole(o.viewers, "viewers", 1, 1000);
  const seconds = whole(o.seconds, "seconds", 5, 600);

  const [bridgeSecret, apiSecret] = [randomBytes(32).toString("base64url"), randomBytes(32).toString("base64url")];
  const plugin = await startPlugin(bridgeSecret);
  const { service, kind, clean } = await startProcess({ SHOW_API_SECRET: apiSecret, SHOW_BRIDGE_URL: plugin.url, MAINCRAFT_BRIDGE_SECRET: bridgeSecret, SHOW_HTTP_PORT: "0", SHOW_WS_MAX: "1000" });
  const token = issueToken(apiSecret, { role: "overlay", exp: Math.floor(Date.now() / 1000) + 3600 });
  let latencies = null;
  let messages = 0;
  const onMessage = (m) => {
    messages++;
    if (m.t === "bot.status") latencies?.push(performance.now() - m.d.sentAt);
  };
  const clients = Array.from({ length: viewers }, () => new BridgeClient({ url: service.url, token, role: "overlay", onMessage }));
  try {
    while (!(await service.ready())) await sleep(50);
    for (const c of clients) c.start();
    while (!clients.every((c) => c.state === "open" && c.world.ready)) await sleep(50);
    await sleep(WARMUP_MS);

    latencies = [];
    messages = 0;
    const [t0, cpu0] = [performance.now(), cpuMs(service.pid)];
    await sleep(seconds * 1000);
    const [wallMs, busyMs] = [performance.now() - t0, cpuMs(service.pid) - cpu0];
    const lat = latencies.sort((a, b) => a - b);
    const mem = memKb(service.pid);
    const report = {
      service: kind,
      viewers,
      seconds: round(wallMs / 1000),
      messagesPerS: Math.round((messages * 1000) / wallMs),
      cpuPercentOfCore: round((busyMs * 100) / wallMs, 2),
      memoryMiB: { rss: round(mem.rss / 1024), pss: round(mem.pss / 1024) },
      latencyMs: { p50: round(percentile(lat, 50), 2), p99: round(percentile(lat, 99), 2), max: round(lat.at(-1), 2), n: lat.length },
      reconnects: clients.reduce((a, c) => a + c.stats.reconnects, 0),
    };
    console.log(JSON.stringify(report));
    if (o.json) writeFileSync(o.json, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    for (const c of clients) c.stop();
    await service.close();
    await plugin.close();
    clean();
  }
}

await main();
