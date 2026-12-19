/**
 * Что есть только у Rust-сервиса (замечания критика): долгие ключи оверлея, режим только у роли operator,
 * честные ошибки конфигурации для неперенесённых частей, CLI токенов, совместимый с Node, штатная остановка.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridgeServer, issueToken } from "../../../modules/bridge/src/server.js";
import { verifyToken } from "../../../modules/bridge/src/token.js";
import { BridgeClient } from "../../../modules/bridge/src/client.js";
import { spawnRust, runRust } from "./spawn.mjs";

const BRIDGE_SECRET = "show-test-bridge-secret-0123456789-abcdefgh";
const API_SECRET = "show-test-api-secret-0123456789-abcdefghijk";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = { SHOW_API_SECRET: API_SECRET, MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET };

async function until(fn, ms = 4000, step = 20) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

async function plugin() {
  const srv = await startBridgeServer({ secret: BRIDGE_SECRET, controls: { "control.chaos": () => ({ ok: true }) } });
  const timer = setInterval(() => {
    srv.hub.tick++;
    srv.hub.world([{ id: 1, type: "player", x: 0, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 0 }]);
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return { srv, close: async () => (clearInterval(timer), await srv.close()) };
}

const tok = (role, secret = API_SECRET, sub) => issueToken(secret, { role, exp: Math.floor(Date.now() / 1000) + 600, ...(sub ? { sub } : {}) });
const post = (url, token, body) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

test("ошибки конфигурации: код 2, без значений секретов; неперенесённые донаты не включаются молча", async () => {
  const short = await runRust(["serve"], { SHOW_API_SECRET: "коротко", SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge", MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET });
  assert.equal(short.code, 2);
  assert.match(short.err, /SHOW_API_SECRET/);
  assert.ok(!short.err.includes(BRIDGE_SECRET));
  // Директор (SHOW_DIRECTOR=1) теперь работает через Node-помощника: его проверки — в director.compat.test.mjs
  for (const flag of ["SHOW_DONATIONS"]) {
    const r = await runRust(["serve"], { ...base, SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge", [flag]: "1" });
    assert.equal(r.code, 2, flag);
    assert.match(r.err, new RegExp(`${flag}=1`));
    assert.ok(!r.err.includes(API_SECRET) && !r.err.includes(BRIDGE_SECRET));
  }
  const same = await runRust(["serve"], { SHOW_API_SECRET: API_SECRET, MAINCRAFT_BRIDGE_SECRET: API_SECRET, SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge" });
  assert.equal(same.code, 2);
});

test("CLI token: токен Rust принимает Node, адрес оверлея готов для OBS", async () => {
  const r = await runRust(["token", "--role", "app", "--ttl", "2h", "--sub", "site"], { SHOW_API_SECRET: API_SECRET });
  assert.equal(r.code, 0, r.err);
  const v = verifyToken(API_SECRET, r.out.trim(), Math.floor(Date.now() / 1000));
  assert.equal(v.ok, true);
  assert.equal(v.role, "app");
  assert.equal(v.sub, "site");
  const long = await runRust(["token", "--role", "app", "--ttl", "25h"], { SHOW_API_SECRET: API_SECRET });
  assert.equal(long.code, 2, "срок больше 24 ч — отказ");
  const u = await runRust(["token", "--role", "overlay", "--overlay-url", "http://127.0.0.1:8791"], { SHOW_API_SECRET: API_SECRET });
  const url = new URL(u.out.trim());
  assert.equal(url.pathname, "/overlay");
  assert.equal(verifyToken(API_SECRET, url.searchParams.get("token"), Math.floor(Date.now() / 1000)).role, "overlay");
  assert.ok(!u.out.includes(API_SECRET) && !u.err.includes(API_SECRET));
});

test("долгий ключ оверлея: читает WS и REST, не управляет; отзыв — удалить строку, без перезапуска", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-keys-"));
  const file = join(dir, "overlay-keys");
  const p = await plugin();
  let svc;
  try {
    const k = await runRust(["overlay-key", "--name", "obs", "--file", file], {});
    assert.equal(k.code, 0, k.err);
    const key = k.out.trim();
    assert.match(key, /^ovk_[A-Za-z0-9_-]{43}$/);
    assert.ok(!readFileSync(file, "utf8").includes(key), "в файле только хеш ключа");
    svc = await spawnRust({ ...base, SHOW_BRIDGE_URL: p.srv.url, SHOW_OVERLAY_KEYS_FILE: file });
    await svc.ready(key);
    const s = await fetch(svc.httpUrl + "/api/v1/state", { headers: { authorization: `Bearer ${key}` } });
    assert.equal(s.status, 200);
    assert.equal((await post(svc.httpUrl + "/api/v1/chaos", key, { effect: "taunt" })).status, 403);
    const ov = new BridgeClient({ url: svc.url, token: key, role: "overlay" });
    ov.start();
    assert.ok(await until(() => ov.state === "open" && ov.world.ready), `состояние ${ov.state}`);
    const c = await ov.control("control.mode", { mode: "show" });
    assert.equal(c.ok, false, "оверлей не переключает режим");
    ov.stop();
    // отзыв: строку удалили — новые подключения и REST получают отказ
    writeFileSync(file, "");
    await sleep(1200);
    assert.equal((await fetch(svc.httpUrl + "/api/v1/state", { headers: { authorization: `Bearer ${key}` } })).status, 401);
    const again = new BridgeClient({ url: svc.url, token: key, role: "overlay" });
    again.start();
    assert.ok(await until(() => again.state === "unauthorized"), `состояние ${again.state}`);
    again.stop();
    const wrong = await fetch(svc.httpUrl + "/api/v1/state", { headers: { authorization: "Bearer ovk_" + "A".repeat(43) } });
    assert.equal(wrong.status, 401);
  } finally {
    await svc?.close();
    await p.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("режим переключает только operator (как Node-сервис и плагин), хаос — и app; SHOW_MODE_ROLE=app — ошибка настроек", async () => {
  const legacy = await runRust(["serve"], { ...base, SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge", SHOW_HTTP_PORT: "0", SHOW_MODE_ROLE: "app" });
  assert.equal(legacy.code, 2, legacy.err);
  assert.match(legacy.err, /operator/);
  const p = await plugin();
  const svc = await spawnRust({ ...base, SHOW_BRIDGE_URL: p.srv.url });
  // токен operator от CLI Rust; Node выпускает такой же (проверка ниже — по WS)
  const opTok = (await runRust(["token", "--role", "operator", "--sub", "owner", "--ttl", "10m"], { SHOW_API_SECRET: API_SECRET })).out.trim();
  let app;
  try {
    await svc.ready(tok("tool"));
    const byApp = await post(svc.httpUrl + "/api/v1/mode", tok("app", API_SECRET, "site"), { mode: "show" });
    assert.equal(byApp.status, 403);
    app = new BridgeClient({ url: svc.url, token: tok("app"), role: "app" });
    app.start();
    assert.ok(await until(() => app.state === "open"));
    const wsApp = await app.control("control.mode", { mode: "show" });
    assert.deepEqual({ ok: wsApp.ok, reason: wsApp.reason }, { ok: false, reason: "forbidden" });
    const byOp = await post(svc.httpUrl + "/api/v1/mode", opTok, { mode: "show" });
    assert.equal(byOp.status, 200, JSON.stringify(byOp.body));
    assert.equal(p.srv.hub.mode, "show");
    assert.ok(await until(() => svc.mode().then((m) => m === "show")));
    await sleep(600);
    const chaos = await app.control("control.chaos", { effect: "taunt", params: {}, source: "site" });
    assert.equal(chaos.ok, true, JSON.stringify(chaos));
    assert.equal((await svc.health()).upstream, "open");
    const opWs = new BridgeClient({ url: svc.url, token: tok("operator", API_SECRET, "owner-console"), role: "operator" });
    opWs.start();
    assert.ok(await until(() => opWs.state === "open"), `operator по WS: ${opWs.state}`);
    const back = await opWs.control("control.mode", { mode: "clean" });
    opWs.stop();
    assert.equal(back.ok, true, JSON.stringify(back));
  } finally {
    app?.stop();
    await svc.close();
    await p.close();
  }
});

test("SIGTERM: клиентам 1001, мост плагина закрыт, процесс выходит с 0", async () => {
  const p = await plugin();
  const svc = await spawnRust({ ...base, SHOW_BRIDGE_URL: p.srv.url });
  await svc.ready(tok("tool"));
  const closes = [];
  const ws = new WebSocket(svc.url);
  ws.onopen = () => ws.send(JSON.stringify({ v: 1, t: "hello", d: { proto: "mc-bridge/1", token: tok("overlay"), role: "overlay" } }));
  ws.onclose = (ev) => closes.push(ev.code);
  await until(() => ws.readyState === 1);
  await sleep(200);
  const r = await svc.close();
  assert.equal(r.code, 0, `код ${r.code}, сигнал ${r.sig}; ${svc.stderr()}`);
  assert.ok(await until(() => closes.length), "клиент закрыт");
  assert.equal(closes[0], 1001);
  assert.ok(await until(() => p.srv.hub.clients.size === 0), "сессия сервиса у плагина закрыта");
  await p.close();
});

test("описание API: /api/v1/openapi.yaml без токена", async () => {
  const svc = await spawnRust({ ...base, SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge" });
  try {
    const r = await fetch(svc.httpUrl + "/api/v1/openapi.yaml");
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /yaml/);
    const text = await r.text();
    assert.match(text, /^openapi: 3\./);
    for (const p of ["/api/v1/health:", "/api/v1/state:", "/api/v1/events:", "/api/v1/mode:", "/api/v1/chaos:", "/api/v1/whoami:", "/api/v1/director:", "/api/v1/director/settings:", "/api/v1/director/restart:"]) assert.ok(text.includes(p), p);
  } finally {
    await svc.close();
  }
});
