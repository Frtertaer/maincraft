/**
 * Нагрузочный прогон Rust show-сервиса: настоящий мост на Node «как у плагина» (мир 20 Гц, N сущностей двигаются
 * каждый тик), сервис maincraft-show (локальный бинарник или Docker-образ с ограничениями из docker-compose.yml),
 * N клиентов-оверлеев по WebSocket (BridgeClient, как у OBS), параллельные GET REST и поток воздействий.
 *
 *   node rust/show-service/load/load.mjs [--clients 200] [--entities 100] [--seconds 30] [--http 32]
 *        [--rps 50] [--chaos 10] [--churn 100] [--docker maincraft-show:local] [--port 8793] [--settle 70] [--json out.json] [--check]
 *
 * --docker IMAGE — сервис в контейнере: сеть хоста, read_only, cap_drop ALL, 128m, 0.5 CPU (как в compose).
 * Порт сервиса по умолчанию 8793; 25565, 80 и 443 прогон не трогает. Секреты — одноразовые, только на прогон.
 *
 * Что считается:
 *  - WS: сколько клиентов на связи, кадры мира в секунду на клиента (норма ~20), отставание тика мира от моста,
 *    задержка событий bot.status мост → клиент (p50/p95/p99), переподключения, seq назад, ошибки;
 *  - REST: запросов в секунду, коды ответов, задержка p50/p95/p99 для /state?world=1 и /health;
 *  - воздействия: POST /chaos чаще лимита — сколько принято (≤ лимита в секунду), сколько 429, ack от моста;
 *  - churn: клиенты подключаются и отключаются пачками, после чего число клиентов в /health возвращается к норме;
 *  - память и CPU сервиса раз в секунду (/proc или docker stats).
 */
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { startBridgeServer, issueToken } from "../../../modules/bridge/src/server.js";
import { BridgeClient } from "../../../modules/bridge/src/client.js";
import { spawnRust } from "../compat/spawn.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : "1"]] : acc), []),
);
const N_CLIENTS = Number(args.clients ?? 200);
const N_ENTS = Number(args.entities ?? 100);
const SECONDS = Number(args.seconds ?? 30);
const HTTP_CONC = Number(args.http ?? 32);
const HTTP_RPS = args.rps ? Number(args.rps) : null; // общий потолок REST, запросов в секунду (без — без пауз)
const CHAOS_PER_SEC = Number(args.chaos ?? 10);
const CHURN = Number(args.churn ?? 100);
const PORT = Number(args.port ?? 8793);
const IMAGE = args.docker && args.docker !== "1" ? args.docker : null;
if ([25565, 80, 443].includes(PORT)) throw new Error("порт занят боевым стеком");

const API_SECRET = randomBytes(32).toString("base64url");
const BRIDGE_SECRET = randomBytes(32).toString("base64url");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => (xs.length ? xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : null);
const max = (xs) => (xs.length ? xs.reduce((a, b) => (b > a ? b : a), -Infinity) : null);
const min = (xs) => (xs.length ? xs.reduce((a, b) => (b < a ? b : a), Infinity) : null);
const round = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
const tok = (role, sub) => issueToken(API_SECRET, { role, exp: Math.floor(Date.now() / 1000) + 3600, ...(sub ? { sub } : {}) });

// ---------- мост «как у плагина»
let pluginTick = 0;
const executed = [];
const plugin = await startBridgeServer({
  secret: BRIDGE_SECRET,
  controls: {
    "control.chaos": (d) => {
      executed.push(d);
      plugin.hub.publish("chaos.event", { id: d.requestId, source: d.source ?? "app", effect: d.effect, amount: null, viewer: null, status: "executed", reason: null, target: "zombie" });
      return { ok: true, target: "zombie" };
    },
  },
});
const world = setInterval(() => {
  pluginTick++;
  plugin.hub.tick = pluginTick;
  const ents = [];
  for (let i = 0; i < N_ENTS; i++) {
    const a = (pluginTick + i * 7) / 20;
    ents.push({ id: 100 + i, type: i === 0 ? "player" : i % 3 ? "zombie" : "skeleton", x: 50 * Math.cos(a), y: 64 + (i % 5), z: 50 * Math.sin(a), yaw: (pluginTick * 3 + i) % 360, hp: 20 - (i % 20), maxHp: 20, flags: i % 4 === 0 ? 2 : 0 });
  }
  plugin.hub.world(ents);
  if (pluginTick % 10 === 0) plugin.hub.publish("bot.status", { username: "Streamer", entityId: 100, health: 18, maxHealth: 20, food: 17, inventory: [], curses: [], sentAt: Date.now() });
  if (pluginTick % 20 === 0) plugin.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1, p95: 2, p99: 3 }, players: 1, entities: N_ENTS, mode: plugin.hub.mode });
  plugin.hub.flush();
  plugin.hub.sweep();
}, 50);

// ---------- сервис
const env = {
  SHOW_API_SECRET: API_SECRET,
  MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
  SHOW_BRIDGE_URL: plugin.url,
  SHOW_HTTP_HOST: "127.0.0.1",
  SHOW_HTTP_PORT: String(PORT),
};
// --rust-env K=V,K2=V2 — добавить переменные процессу сервиса (например, настройки malloc)
for (const kv of args["rust-env"] && args["rust-env"] !== "1" ? args["rust-env"].split(",") : []) {
  const i = kv.indexOf("=");
  env[kv.slice(0, i)] = kv.slice(i + 1);
}
let svc;
let stopSvc;
let sampleRes;
if (IMAGE) {
  const name = `maincraft-show-load-${process.pid}`;
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  process.on("exit", () => {
    try {
      execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    } catch {}
  });
  execFileSync("docker", ["run", "-d", "--rm", "--name", name, "--network", "host", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--memory", "128m", "--cpus", "0.5", "--pids-limit", "64", ...envArgs, IMAGE]);
  const httpUrl = `http://127.0.0.1:${PORT}`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(httpUrl + "/api/v1/health")).ok) break;
    } catch {}
    if (i > 100) throw new Error("контейнер не ответил: " + execFileSync("docker", ["logs", name]).toString());
    await sleep(100);
  }
  svc = { httpUrl, url: `ws://127.0.0.1:${PORT}/api/v1/bridge`, health: () => fetch(httpUrl + "/api/v1/health").then((r) => r.json()) };
  stopSvc = () => execFileSync("docker", ["stop", "-t", "5", name]);
  // процесс контейнера виден с хоста: те же /proc, что у бинарника (docker stats синхронно тормозит прогон)
  const pid = Number(execFileSync("docker", ["inspect", "-f", "{{.State.Pid}}", name]).toString().trim());
  sampleRes = procSampler(pid);
} else {
  svc = await spawnRust({ ...env, SHOW_HTTP_PORT: String(PORT) });
  stopSvc = () => svc.process.kill("SIGTERM");
  sampleRes = procSampler(svc.process.pid);
}
function procSampler(pid) {
  const hz = 100;
  let last = null;
  return () => {
    const st = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
    const ticks = Number(st[11]) + Number(st[12]);
    const t = Date.now();
    const cpu = last ? ((ticks - last.ticks) / hz / ((t - last.t) / 1000)) * 100 : 0;
    last = { ticks, t };
    const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
    return { cpu, mib: rss ? Number(rss[1]) / 1024 : null };
  };
}
const res = [];
const resTimer = setInterval(() => {
  try {
    res.push(sampleRes());
  } catch {}
}, 1000);

for (let i = 0; i < 100; i++) {
  if ((await svc.health()).upstream === "open") break;
  await sleep(50);
}
// воздействия идут только в SHOW MODE: режим переключает консоль владельца (роль operator), как перед эфиром
const modeRes = await fetch(svc.httpUrl + "/api/v1/mode", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok("operator", "load-owner")}` }, body: JSON.stringify({ mode: "show" }) }).then((r) => r.json());
for (let i = 0; i < 100 && (await svc.health()).mode?.mode !== "show"; i++) await sleep(50);
const baseline = await svc.health();
if (baseline.mode?.mode !== "show") console.log("режим не переключился:", JSON.stringify(modeRes));
console.log(`сервис: ${svc.httpUrl} (${IMAGE ? "docker " + IMAGE : "бинарник"}), мост ${plugin.url}, upstream=${baseline.upstream}`);

// ---------- клиенты-оверлеи
const WANT = ["world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"];
const overlayToken = tok("overlay");
function overlay() {
  const c = { lat: [], tickLag: [], worldMsgs: 0, keyframeMsgs: 0, states: [] };
  c.client = new BridgeClient({
    url: svc.url,
    token: overlayToken,
    role: "overlay",
    want: WANT,
    onMessage: (msg) => {
      if (msg.t === "world.keyframe") c.keyframeMsgs++;
      if (msg.t === "world.delta") {
        c.worldMsgs++;
        if (typeof msg.tick === "number") c.tickLag.push(pluginTick - msg.tick);
      } else if (msg.t === "bot.status" && typeof msg.d?.sentAt === "number") c.lat.push(Date.now() - msg.d.sentAt);
    },
    onState: (s) => c.states.push(s),
  });
  c.client.start();
  return c;
}
const clients = [];
const t0connect = Date.now();
for (let i = 0; i < N_CLIENTS; i++) {
  clients.push(overlay());
  if (i % 50 === 49) await sleep(20);
}
for (let i = 0; i < 200 && clients.some((c) => c.client.state !== "open"); i++) await sleep(50);
const connectMs = Date.now() - t0connect;
const openAfterConnect = clients.filter((c) => c.client.state === "open").length;
console.log(`оверлеев на связи: ${openAfterConnect}/${N_CLIENTS} за ${connectMs} мс`);
await sleep(1500); // прогрев: keyframe у всех
for (const c of clients) {
  c.lat = [];
  c.tickLag = [];
  c.worldMsgs = 0;
  c.keyframeMsgs = 0;
  c.startMessages = c.client.stats.messages;
}

// ---------- REST
const appToken = tok("app", "load-site");
const http = { state: { lat: [], codes: {} }, health: { lat: [], codes: {} } };
let stopHttp = false;
async function httpLoop(kind) {
  const url = svc.httpUrl + (kind === "state" ? "/api/v1/state?world=1" : "/api/v1/health");
  const headers = kind === "state" ? { authorization: `Bearer ${overlayToken}` } : {};
  while (!stopHttp) {
    const t = performance.now();
    let code;
    try {
      const r = await fetch(url, { headers });
      await r.arrayBuffer();
      code = r.status;
    } catch {
      code = "err";
    }
    http[kind].lat.push(performance.now() - t);
    http[kind].codes[code] = (http[kind].codes[code] ?? 0) + 1;
    if (HTTP_RPS) await sleep(Math.max(0, (1000 * HTTP_CONC) / HTTP_RPS - (performance.now() - t)));
  }
}
const chaos = { codes: {}, acceptedPerSec: [] };
let stopChaos = false;
async function chaosLoop() {
  const every = 1000 / CHAOS_PER_SEC;
  let sec = Math.floor(Date.now() / 1000);
  let acc = 0;
  while (!stopChaos) {
    const t = Date.now();
    let code;
    try {
      const r = await fetch(svc.httpUrl + "/api/v1/chaos", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${appToken}` }, body: JSON.stringify({ effect: "taunt", params: { text: "load" }, source: "site" }) });
      await r.arrayBuffer();
      code = r.status;
    } catch {
      code = "err";
    }
    chaos.codes[code] = (chaos.codes[code] ?? 0) + 1;
    const s = Math.floor(Date.now() / 1000);
    if (s !== sec) {
      chaos.acceptedPerSec.push(acc);
      acc = 0;
      sec = s;
    }
    if (code === 200 || code === 202) acc++;
    await sleep(Math.max(0, every - (Date.now() - t)));
  }
}

const tRun = Date.now();
const loops = [];
for (let i = 0; i < HTTP_CONC; i++) loops.push(httpLoop(i % 4 === 3 ? "health" : "state"));
const chaosP = CHAOS_PER_SEC > 0 ? chaosLoop() : Promise.resolve();
const tickAtStart = pluginTick;
await sleep(SECONDS * 1000);
stopHttp = true;
stopChaos = true;
await Promise.all([...loops, chaosP]);
const runS = (Date.now() - tRun) / 1000;
// счётчики оверлеев — только за окно прогона (churn ниже их не трогает)
for (const c of clients) c.end = { worldMsgs: c.worldMsgs, keyframeMsgs: c.keyframeMsgs, lat: c.lat.slice(), tickLag: c.tickLag.slice(), messages: c.client.stats.messages, reconnects: c.client.stats.reconnects, seqBackwards: c.client.stats.seqBackwards, errors: c.client.stats.errors, open: c.client.state === "open" };
const pluginTicks = pluginTick - tickAtStart;
const execCount = executed.length;
const midHealth = await svc.health();

// ---------- churn: пачки подключений и отключений
let churnOpened = 0;
const t0churn = Date.now();
for (let done = 0; done < CHURN; ) {
  const batch = [];
  for (let i = 0; i < Math.min(25, CHURN - done); i++) batch.push(overlay());
  for (let i = 0; i < 100 && batch.some((c) => c.client.state !== "open"); i++) await sleep(20);
  churnOpened += batch.filter((c) => c.client.state === "open").length;
  for (const c of batch) c.client.stop();
  done += batch.length;
}
const churnMs = Date.now() - t0churn;
await sleep(1500);
const afterChurn = await svc.health();

for (const c of clients) c.client.stop();
await sleep(1000);
const afterStop = await svc.health();
// --settle S: подождать S секунд без клиентов (сессии для resume живут 60 с) и снять память ещё раз
let rssAfterSettle = null;
if (args.settle) {
  await sleep(Number(args.settle) * 1000);
  rssAfterSettle = round(sampleRes().mib);
}
clearInterval(resTimer);

// ---------- итог
const all = (f) => clients.flatMap(f);
const lat = all((c) => c.end.lat);
const lag = all((c) => c.end.tickLag);
const fps = clients.map((c) => c.end.worldMsgs / runS);
const reconnects = clients.reduce((s, c) => s + c.end.reconnects, 0);
const seqBack = clients.reduce((s, c) => s + c.end.seqBackwards, 0);
const errors = clients.reduce((s, c) => s + c.end.errors, 0);
const msgs = clients.reduce((s, c) => s + (c.end.messages - c.startMessages), 0);
const cpu = res.map((r) => r.cpu).filter((x) => Number.isFinite(x));
const mib = res.map((r) => r.mib).filter((x) => Number.isFinite(x));
const summary = {
  setup: { service: IMAGE ? `docker ${IMAGE} (128m, 0.5 CPU)` : "бинарник", clients: N_CLIENTS, entities: N_ENTS, seconds: round(runS), httpConcurrency: HTTP_CONC, httpRpsCap: HTTP_RPS, chaosPerSec: CHAOS_PER_SEC },
  ws: {
    openAfterConnect,
    connectMs,
    openAtEnd: clients.filter((c) => c.end.open).length,
    pluginTicksPerSec: round(pluginTicks / runS),
    worldDeltasPerClientPerSec: { min: round(min(fps)), median: round(pct(fps, 50)) },
    worldKeyframePartsPerClient: pct(clients.map((c) => c.end.keyframeMsgs), 50),
    messagesPerSecTotal: Math.round(msgs / runS),
    worldTickLagTicks: { p50: pct(lag, 50), p99: pct(lag, 99), max: max(lag) },
    botStatusLatencyMs: { n: lat.length, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: max(lat) },
    reconnects,
    seqBackwards: seqBack,
    errors,
  },
  rest: Object.fromEntries(
    Object.entries(http).map(([k, v]) => [k, { rps: Math.round(v.lat.length / runS), codes: v.codes, p50ms: round(pct(v.lat, 50)), p95ms: round(pct(v.lat, 95)), p99ms: round(pct(v.lat, 99)) }]),
  ),
  chaos: { codes: chaos.codes, acceptedPerSecAvg: round(((chaos.codes[200] ?? 0) + (chaos.codes[202] ?? 0)) / runS, 2), limitPerSec: 2, executedByPlugin: execCount },
  churn: { connections: CHURN, opened: churnOpened, ms: churnMs, clientsBefore: midHealth.clients, clientsAfterChurn: afterChurn.clients, clientsAfterAllStopped: afterStop.clients },
  resources: { cpuPctAvg: round(cpu.reduce((a, b) => a + b, 0) / (cpu.length || 1)), cpuPctMax: round(max(cpu)), rssMiBStart: round(mib[0]), rssMiBMax: round(max(mib)), rssMiBEnd: round(mib[mib.length - 1]), rssMiBAfterSettle: rssAfterSettle },
  health: { upstreamAtEnd: afterStop.upstream },
};
console.log(JSON.stringify(summary, null, 2));
if (args.json) writeFileSync(args.json, JSON.stringify(summary, null, 2));

// --check: код выхода 1, если сервис что-то потерял (для CI)
const problems = [];
if (args.check) {
  const w = summary.ws;
  if (w.openAtEnd !== N_CLIENTS) problems.push(`на связи ${w.openAtEnd} из ${N_CLIENTS} оверлеев`);
  if (w.reconnects || w.errors || w.seqBackwards) problems.push(`обрывы ${w.reconnects}, ошибки ${w.errors}, seq назад ${w.seqBackwards}`);
  if (w.worldDeltasPerClientPerSec.min < 0.9 * w.pluginTicksPerSec) problems.push(`кадров мира ${w.worldDeltasPerClientPerSec.min}/с при ${w.pluginTicksPerSec} тиках/с у моста`);
  if (summary.churn.opened !== CHURN || summary.churn.clientsAfterAllStopped !== 0) problems.push(`churn: открыто ${summary.churn.opened} из ${CHURN}, осталось клиентов ${summary.churn.clientsAfterAllStopped}`);
  for (const [k, v] of Object.entries(summary.rest)) if (Object.keys(v.codes).some((c) => c !== "200")) problems.push(`REST ${k}: ${JSON.stringify(v.codes)}`);
  if (CHAOS_PER_SEC > 0 && summary.chaos.executedByPlugin !== (summary.chaos.codes[200] ?? 0)) problems.push(`воздействия: принято ${summary.chaos.codes[200] ?? 0}, дошло до моста ${summary.chaos.executedByPlugin}`);
  if (summary.health.upstreamAtEnd !== "open") problems.push(`связь с мостом: ${summary.health.upstreamAtEnd}`);
  for (const p of problems) console.error("FAIL:", p);
  if (!problems.length) console.log("check: ok");
}

clearInterval(world);
try {
  stopSvc();
} catch {}
await plugin.close();
process.exit(problems.length ? 1 : 0);
