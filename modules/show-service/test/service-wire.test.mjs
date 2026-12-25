// Show-сервис снаружи, без обычного клиента: испорченные рукопожатия и кадры, предел соединений, тела и заголовки REST,
// остановка. Одни и те же проверки для Node и для Rust (SHOW_SERVICE_BIN, см. harness/start.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { once } from "node:events";
import { rawClient } from "../../bridge/conformance/raw-client.mjs";
import { acceptKey, encodeFrame, OP } from "../../bridge/src/ws-server.js";
import { issueToken } from "../../bridge/src/token.js";
import { encode, PROTO, VERSION } from "../../bridge/src/protocol.js";
import { startService } from "../harness/start.mjs";

const API_SECRET = "wire-test-api-secret-0123456789-abcdefgh";
const PATH = "/api/v1/bridge";

const token = (role) => issueToken(API_SECRET, { role, exp: Math.floor(Date.now() / 1000) + 600, sub: role });

/** Плагина нет: сервис живёт и без него. */
async function withService(env, run) {
  const service = await startService({
    SHOW_API_SECRET: API_SECRET,
    SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge",
    MAINCRAFT_BRIDGE_SECRET: "wire-test-bridge-secret-0123456789-abcdef",
    SHOW_HTTP_PORT: "0",
    ...env,
  });
  const port = Number(new URL(service.httpUrl).port);
  const open = (o = {}) => rawClient(port, { path: PATH, ...o });
  try {
    await run({ service, base: service.httpUrl, port, open });
  } finally {
    await service.close();
  }
}

const until = async (fn, what, ms = 4000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Кадр закрытия, которым ответил сервер; потом сервер сам закрывает TCP. */
async function closedWith(client, what) {
  const ended = once(client.sock, "close");
  await until(() => client.frames.closes.length === 1, `закрытие: ${what}`);
  client.sock.end();
  await ended;
  return client.frames.closes[0];
}

test("рукопожатие WebSocket: отказы по порядку проверок, чужой Origin, ответ с Sec-WebSocket-Accept", async () => {
  await withService({ SHOW_WS_ORIGINS: "https://site.example" }, async ({ open }) => {
    const status = async (headers, path = PATH) => {
      const c = await open({ path, headers });
      c.sock.destroy();
      return c;
    };
    assert.equal((await status({}, "/other")).status, 404);
    assert.equal((await status({}, "/api/v1/state")).status, 404, "Upgrade не на пути моста");
    const old = await status({ "Sec-WebSocket-Version": "8" });
    assert.equal(old.status, 426);
    assert.match(old.head, /sec-websocket-version: 13/i);
    assert.equal((await status({ "Sec-WebSocket-Key": "short" })).status, 400);
    assert.equal((await status({ "Sec-WebSocket-Key": null })).status, 400);
    assert.equal((await status({ Upgrade: "h2c" })).status, 400);
    assert.equal((await status({ Upgrade: null })).status, 426, "без Upgrade — обычный HTTP-запрос на путь моста");
    assert.equal((await status({ Origin: "https://evil.example" })).status, 403);
    // OBS и сервисы Origin не шлют
    for (const headers of [{}, { Origin: "https://site.example" }]) {
      const c = await status(headers);
      assert.equal(c.status, 101);
      assert.ok(c.head.toLowerCase().includes(`sec-websocket-accept: ${acceptKey(c.key)}`.toLowerCase()));
    }
  });
});

test("кадры: ping → pong, фрагменты, закрытие тем же кодом; нарушения протокола закрываются своими кодами", async () => {
  await withService({}, async ({ open }) => {
    const c = await open();
    c.send(OP.ping, "пинг");
    await until(() => c.frames.pongs.length === 1, "pong");
    assert.equal(c.frames.pongs[0], "пинг");
    const message = (t, d) => encode({ v: VERSION, t, seq: 0, tick: 0, ts: 0, d });
    const hello = message("hello", { proto: PROTO, role: "overlay", token: token("overlay") });
    c.send(OP.text, hello.slice(0, 20), { fin: false });
    c.send(OP.ping, "между частями");
    c.send(OP.cont, hello.slice(20));
    await until(() => c.frames.texts.length > 0, "welcome");
    assert.equal(JSON.parse(c.frames.texts[0]).t, "welcome");
    const code = Buffer.alloc(2);
    code.writeUInt16BE(1000);
    c.send(OP.close, code);
    assert.equal((await closedWith(c, "клиентом"))[0], 1000);

    const masked = (op, data, o) => encodeFrame(op, data, { maskKey: Buffer.from([1, 2, 3, 4]), ...o });
    const flip = (frame, byte0) => {
      frame[0] = byte0;
      return frame;
    };
    const badCode = Buffer.alloc(2);
    badCode.writeUInt16BE(1005);
    for (const [what, frames, want] of [
      ["кадр без маски", [encodeFrame(OP.text, "a")], 1002],
      ["RSV1 без расширения", [flip(masked(OP.text, "a"), 0xc1)], 1002],
      ["зарезервированный опкод", [flip(masked(OP.text, "a"), 0x83)], 1002],
      ["ping длиннее 125", [masked(OP.ping, "x".repeat(126))], 1002],
      ["фрагментированный ping", [masked(OP.ping, "x", { fin: false })], 1002],
      ["продолжение без начала", [masked(OP.cont, "x")], 1002],
      ["новое сообщение посреди фрагментов", [masked(OP.text, "a", { fin: false }), masked(OP.text, "b")], 1002],
      ["кадр закрытия длиной 1", [masked(OP.close, Buffer.from([3]))], 1002],
      ["код 1005 нельзя передавать", [masked(OP.close, badCode)], 1002],
      ["двоичное сообщение", [masked(OP.binary, Buffer.from([1, 2]))], 1003],
      ["не UTF-8", [masked(OP.text, Buffer.from([0xc3, 0x28]))], 1007],
      ["сообщение больше 64 КБ", [masked(OP.text, "x".repeat(65537))], 1009],
      ["длина 2^48 в заголовке", [Buffer.from([0x81, 0xff, 0, 1, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4])], 1009],
      ["не конверт протокола", [masked(OP.text, "не json")], 4400],
      ["первым не hello", [masked(OP.text, message("ping", {}))], 4400],
    ]) {
      const bad = await open();
      for (const f of frames) bad.sock.write(f);
      assert.equal((await closedWith(bad, what))[0], want, what);
    }
  });
});

test("сверх SHOW_WS_MAX — 503 с Retry-After; место освобождается, когда клиент ушёл или оборвался", async () => {
  await withService({ SHOW_WS_MAX: "2" }, async ({ open }) => {
    const all = await Promise.all(Array.from({ length: 6 }, () => open()));
    assert.deepEqual(all.map((c) => c.status).sort(), [101, 101, 503, 503, 503, 503]);
    assert.match(all.find((c) => c.status === 503).head, /retry-after: 5/i);
    const [a, b] = all.filter((c) => c.status === 101);
    b.sock.destroy(); // без кадра закрытия
    let next;
    await until(async () => (next = await open()).status === 101, "место после обрыва");
    a.send(OP.close, Buffer.from([0x03, 0xe8]));
    await until(async () => (await open()).status === 101, "место после закрытия");
    next.sock.destroy();
  });
});

test("REST: тело и его пределы, методы, CORS по списку, HEAD и прочие пути", async () => {
  await withService({ SHOW_CORS_ORIGINS: "https://site.example" }, async ({ base, port }) => {
    const op = { authorization: `Bearer ${token("operator")}` };
    const call = async (path, o = {}) => {
      const r = await fetch(base + path, o);
      const text = await r.text();
      return { status: r.status, headers: r.headers, body: text && /json/.test(r.headers.get("content-type") ?? "") ? JSON.parse(text) : text };
    };
    const mode = (body, headers = op) => call("/api/v1/mode", { method: "POST", headers, body });
    assert.deepEqual((await mode("{")).body, { ok: false, reason: "bad_json" });
    assert.deepEqual((await mode("[1]")).body, { ok: false, reason: "bad_json" });
    assert.deepEqual((await mode("")).body, { ok: false, reason: "bad_mode" }, "пустое тело — пустой объект");
    const big = await mode(JSON.stringify({ mode: "x".repeat(20_000) }));
    assert.deepEqual([big.status, big.body], [413, { ok: false, reason: "too_big" }]);
    // тело частями: предел тот же, хотя длина заранее не объявлена
    const chunks = new ReadableStream({
      start(c) {
        for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("x".repeat(1000)));
        c.close();
      },
    });
    const chunked = await fetch(`${base}/api/v1/mode`, { method: "POST", headers: op, body: chunks, duplex: "half" });
    assert.equal(chunked.status, 413);
    await chunked.text();

    // токен: схема без учёта регистра, пробелы, мусор
    for (const [auth, status] of [
      [`bearer ${token("tool")}`, 200],
      [`BEARER   ${token("tool")}`, 200],
      [`Basic ${token("tool")}`, 401],
      [`Bearer${token("tool")}`, 401],
      [`Bearer ${token("tool")} x`, 401],
      ["Bearer ", 401],
    ]) {
      assert.equal((await call("/api/v1/state", { headers: { authorization: auth } })).status, status, auth.slice(0, 12));
    }

    const pre = await call("/api/v1/chaos", { method: "OPTIONS", headers: { origin: "https://site.example" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "https://site.example");
    assert.equal(pre.headers.get("vary"), "origin");
    assert.match(pre.headers.get("access-control-allow-headers"), /authorization/);
    const foreign = await call("/api/v1/health", { headers: { origin: "https://evil.example" } });
    assert.equal(foreign.status, 200);
    assert.equal(foreign.headers.get("access-control-allow-origin"), null);

    for (const [method, path, status, reason] of [
      ["GET", "/api/v1/mode", 404, "not_found"],
      ["DELETE", "/api/v1/state", 404, "not_found"],
      ["GET", "/api/v1", 404, "not_found"],
      ["GET", "/nope", 404, "not_found"],
      ["POST", "/overlay", 404, "not_found"],
      ["POST", "/m/bridge/src/client.js", 404, "not_found"],
    ]) {
      const r = await call(path, { method });
      assert.deepEqual([r.status, r.body.reason], [status, reason], `${method} ${path}`);
    }
    const health = await call("/health");
    assert.deepEqual([health.status, health.body.ok], [200, true], "проверка контейнера: процесс жив");

    // испорченный запрос не роняет сервис
    const sock = connect(port, "127.0.0.1");
    sock.on("error", () => {});
    sock.end("это не HTTP\r\n\r\n");
    await once(sock.resume(), "close");
    assert.equal((await call("/health")).status, 200);
  });
});

test("остановка: клиенты WebSocket получают 1001, порт освобождается", async () => {
  let client;
  let port;
  await withService({}, async (s) => {
    port = s.port;
    client = await s.open();
    assert.equal(client.status, 101);
    client.sock.on("end", () => client.sock.end());
  });
  await until(() => client.frames.closes.length === 1, "кадр закрытия");
  assert.equal(client.frames.closes[0][0], 1001);
  const again = connect(port, "127.0.0.1");
  const [e] = await once(again, "error");
  assert.equal(e.code, "ECONNREFUSED");
});
