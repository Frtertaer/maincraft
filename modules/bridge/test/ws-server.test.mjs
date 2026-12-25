import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { acceptKey, encodeFrame, FrameParser, OP, WsServer, validCloseCode } from "../src/ws-server.js";

/** Разобрать кадры, собрав всё, что выдал парсер. */
function parseAll(chunks, opts = {}) {
  const out = { texts: [], binaries: [], pings: [], pongs: [], closes: [], errors: [] };
  const p = new FrameParser({
    maxMessage: opts.maxMessage ?? 1 << 20,
    requireMask: opts.requireMask ?? true,
    onText: (t) => out.texts.push(t),
    onBinary: (b) => out.binaries.push(b),
    onPing: (b) => out.pings.push(b.toString()),
    onPong: (b) => out.pongs.push(b.toString()),
    onClose: (code, reason) => out.closes.push([code, reason]),
    onError: (code, reason) => out.errors.push([code, reason]),
  });
  for (const c of chunks) p.push(c);
  return out;
}

const mask = () => randomBytes(4);

test("Sec-WebSocket-Accept по примеру RFC 6455", () => {
  assert.equal(acceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

test("кадры: длины 0/125/126/65535/65536 с маской, побайтовая подача, несколько кадров в одном куске", () => {
  for (const n of [0, 1, 125, 126, 127, 65535, 65536, 200000]) {
    const text = "ж".repeat(Math.floor(n / 2)) + "a".repeat(n % 2);
    const frame = encodeFrame(OP.text, text, { maskKey: mask() });
    const whole = parseAll([frame]);
    assert.deepEqual(whole.errors, []);
    assert.equal(whole.texts.length, 1);
    assert.equal(whole.texts[0], text);
    if (n <= 1000) {
      const bytes = [...frame].map((b) => Buffer.from([b]));
      assert.equal(parseAll(bytes).texts[0], text, `побайтово, длина ${n}`);
    }
  }
  const two = Buffer.concat([encodeFrame(OP.text, "один", { maskKey: mask() }), encodeFrame(OP.ping, "p", { maskKey: mask() }), encodeFrame(OP.text, "два", { maskKey: mask() })]);
  const r = parseAll([two.subarray(0, 5), two.subarray(5, 17), two.subarray(17)]);
  assert.deepEqual(r.texts, ["один", "два"]);
  assert.deepEqual(r.pings, ["p"]);
});

test("фрагментация: части собираются; управляющий кадр между частями разрешён", () => {
  const parts = [
    encodeFrame(OP.text, "При", { fin: false, maskKey: mask() }),
    encodeFrame(OP.ping, "x", { maskKey: mask() }),
    encodeFrame(OP.cont, "вет, ", { fin: false, maskKey: mask() }),
    encodeFrame(OP.cont, "мир", { maskKey: mask() }),
  ];
  const r = parseAll(parts);
  assert.deepEqual(r.texts, ["Привет, мир"]);
  assert.deepEqual(r.pings, ["x"]);
  // UTF-8 символ разрезан между фрагментами — допустимо, проверяется целое сообщение
  const zh = Buffer.from("ж", "utf8");
  const split = [encodeFrame(OP.text, zh.subarray(0, 1), { fin: false, maskKey: mask() }), encodeFrame(OP.cont, zh.subarray(1), { maskKey: mask() })];
  assert.deepEqual(parseAll(split).texts, ["ж"]);
});

test("нарушения протокола закрываются правильными кодами", () => {
  const err = (chunks, opts) => parseAll(chunks, opts).errors[0]?.[0] ?? null;
  assert.equal(err([encodeFrame(OP.text, "a")]), 1002, "кадр клиента без маски");
  const rsv = encodeFrame(OP.text, "a", { maskKey: mask() });
  rsv[0] |= 0x40;
  assert.equal(err([rsv]), 1002, "RSV1 без расширения");
  const op3 = encodeFrame(OP.text, "a", { maskKey: mask() });
  op3[0] = (op3[0] & 0xf0) | 0x3;
  assert.equal(err([op3]), 1002, "зарезервированный опкод");
  assert.equal(err([encodeFrame(OP.ping, "x".repeat(126), { maskKey: mask() })]), 1002, "ping длиннее 125");
  assert.equal(err([encodeFrame(OP.ping, "x", { fin: false, maskKey: mask() })]), 1002, "фрагментированный ping");
  assert.equal(err([encodeFrame(OP.cont, "x", { maskKey: mask() })]), 1002, "продолжение без начала");
  assert.equal(err([encodeFrame(OP.text, "a", { fin: false, maskKey: mask() }), encodeFrame(OP.text, "b", { maskKey: mask() })]), 1002, "новое сообщение посреди фрагментов");
  assert.equal(err([encodeFrame(OP.text, "x".repeat(2000), { maskKey: mask() })], { maxMessage: 1000 }), 1009, "больше предела");
  assert.equal(err([encodeFrame(OP.text, "x".repeat(600), { fin: false, maskKey: mask() }), encodeFrame(OP.cont, "x".repeat(600), { maskKey: mask() })], { maxMessage: 1000 }), 1009, "фрагменты вместе больше предела");
  assert.equal(err([encodeFrame(OP.text, Buffer.from([0xc3, 0x28]), { maskKey: mask() })]), 1007, "не UTF-8");
  assert.equal(err([encodeFrame(OP.close, Buffer.from([0x03]), { maskKey: mask() })]), 1002, "кадр закрытия длиной 1");
  const bad = Buffer.alloc(2);
  bad.writeUInt16BE(1005);
  assert.equal(err([encodeFrame(OP.close, bad, { maskKey: mask() })]), 1002, "код 1005 нельзя передавать");
  // предел проверяется по заголовку, до прихода данных: огромную длину не нужно ждать
  const huge = Buffer.from([0x81, 0xff, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2, 3, 4]);
  assert.equal(err([huge], { maxMessage: 1 << 20 }), 1009);
  assert.deepEqual([1000, 1001, 1003, 1007, 1011, 3000, 4401, 4999].map(validCloseCode), Array(8).fill(true));
  assert.deepEqual([999, 1004, 1005, 1006, 1015, 2000, 5000].map(validCloseCode), Array(7).fill(false));
});

/** Сырой клиент поверх TCP: рукопожатие руками, чтобы проверять то, что браузерный клиент сделать не даст. */
async function rawClient(port, { path = "/bridge", headers = {} } = {}) {
  const sock = connect(port, "127.0.0.1");
  await once(sock, "connect");
  const key = randomBytes(16).toString("base64");
  const h = { Host: `127.0.0.1:${port}`, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13", ...headers };
  sock.write(`GET ${path} HTTP/1.1\r\n${Object.entries(h).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
  let buf = Buffer.alloc(0);
  const head = await new Promise((resolve) => {
    const onData = (c) => {
      buf = Buffer.concat([buf, c]);
      const i = buf.indexOf("\r\n\r\n");
      if (i >= 0) {
        sock.off("data", onData);
        resolve(buf.subarray(0, i).toString());
        buf = buf.subarray(i + 4);
      }
    };
    sock.on("data", onData);
  });
  const status = Number(head.split(" ")[1]);
  const frames = { texts: [], pongs: [], closes: [], errors: [] };
  const parser = new FrameParser({
    requireMask: false,
    onText: (t) => frames.texts.push(t),
    onPong: (b) => frames.pongs.push(b.toString()),
    onClose: (code, reason) => frames.closes.push([code, reason]),
    onError: (code, reason) => frames.errors.push([code, reason]),
  });
  if (buf.length) parser.push(buf);
  sock.on("data", (c) => parser.push(c));
  return { sock, status, head, key, frames, send: (op, data, o = {}) => sock.write(encodeFrame(op, data, { maskKey: randomBytes(4), ...o })) };
}

const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("не дождались");
    await new Promise((r) => setTimeout(r, 5));
  }
};

test("сервер: рукопожатие, эхо через глобальный WebSocket Node, коды закрытия доходят до клиента", async () => {
  const conns = [];
  const srv = new WsServer({
    onConnection: (conn) => {
      conns.push(conn);
      conn.onmessage = (text) => {
        if (text === "закрой") conn.close(4401, "нет доступа");
        else conn.send(`эхо: ${text}`);
      };
    },
  });
  const { url, port } = await srv.listen();
  try {
    const ws = new WebSocket(url);
    const got = [];
    ws.onmessage = (ev) => got.push(ev.data);
    await once(ws, "open");
    ws.send("привет");
    ws.send("x".repeat(70000).slice(0, 60000)); // 16-битная и 64-битная длины туда и обратно
    await until(() => got.length === 2);
    assert.equal(got[0], "эхо: привет");
    assert.equal(got[1].length, 60000 + 5);
    const closed = new Promise((r) => (ws.onclose = r));
    ws.send("закрой");
    const ev = await closed;
    assert.equal(ev.code, 4401);
    assert.equal(ev.reason, "нет доступа");
    assert.equal(ev.wasClean, true);
    await until(() => srv.connections.size === 0);
    assert.equal(conns[0].readyState, 3);

    // /health и обычный HTTP
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
    assert.deepEqual(health, { ok: true });
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 426);
  } finally {
    await srv.close();
  }
});

test("сервер: сверх предела соединений — 503; место освобождается, когда кто-то ушёл", async () => {
  const srv = new WsServer({ maxConnections: 2, onConnection: (conn) => (conn.onmessage = (text) => conn.send(text)) });
  const { port } = await srv.listen();
  try {
    const all = await Promise.all(Array.from({ length: 6 }, () => rawClient(port)));
    const [a, b] = all.filter((c) => c.status === 101);
    assert.deepEqual(all.map((c) => c.status).sort(), [101, 101, 503, 503, 503, 503]);
    assert.match(all.find((c) => c.status === 503).head, /Retry-After: 5/);
    b.send(OP.text, "живой");
    await until(() => b.frames.texts.length === 1);
    a.send(OP.close, Buffer.from([0x03, 0xe8]));
    await until(() => srv.connections.size === 1);
    assert.equal((await rawClient(port)).status, 101);
  } finally {
    await srv.close();
  }
});

test("сервер: отказы в рукопожатии, ping → pong, закрытие клиентом, слишком большое сообщение", async () => {
  const closes = [];
  const srv = new WsServer({
    maxMessage: 4096,
    onConnection: (conn) => {
      conn.onmessage = (text) => conn.send(text);
      conn.onclose = (ev) => closes.push(ev);
    },
  });
  const { port } = await srv.listen();
  try {
    assert.equal((await rawClient(port, { path: "/other" })).status, 404);
    assert.equal((await rawClient(port, { headers: { "Sec-WebSocket-Version": "8" } })).status, 426);
    assert.equal((await rawClient(port, { headers: { "Sec-WebSocket-Key": "short" } })).status, 400);
    assert.equal((await rawClient(port, { headers: { Upgrade: "h2c" } })).status, 400);
    // без заголовка Upgrade это обычный HTTP-запрос: 426 от обработчика запросов, не отказ рукопожатия
    assert.equal((await rawClient(port, { headers: { Upgrade: null } })).status, 426);
    assert.equal(srv.rejected, 4);

    const c = await rawClient(port);
    assert.equal(c.status, 101);
    assert.ok(c.head.includes(`Sec-WebSocket-Accept: ${acceptKey(c.key)}`));
    c.send(OP.ping, "пинг");
    await until(() => c.frames.pongs.length === 1);
    assert.equal(c.frames.pongs[0], "пинг");
    c.send(OP.text, "a", { fin: false });
    c.send(OP.cont, "b");
    await until(() => c.frames.texts.length === 1);
    assert.equal(c.frames.texts[0], "ab");
    const code = Buffer.alloc(2);
    code.writeUInt16BE(1000);
    c.send(OP.close, code);
    await until(() => c.frames.closes.length === 1 && closes.length === 1);
    assert.equal(c.frames.closes[0][0], 1000, "сервер отвечает на закрытие тем же кодом");
    assert.equal(closes[0].code, 1000);

    const big = await rawClient(port);
    big.send(OP.text, "x".repeat(5000));
    await until(() => big.frames.closes.length === 1);
    assert.equal(big.frames.closes[0][0], 1009);
    const unmasked = await rawClient(port);
    unmasked.sock.write(encodeFrame(OP.text, "без маски"));
    await until(() => unmasked.frames.closes.length === 1);
    assert.equal(unmasked.frames.closes[0][0], 1002);
  } finally {
    await srv.close();
  }
});
