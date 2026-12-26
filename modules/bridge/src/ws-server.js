/**
 * Минимальный сервер WebSocket (RFC 6455) на node:http без зависимостей: рукопожатие, кадры, фрагментация,
 * ping/pong, закрытие, предел сообщения. Только текст: протокол моста — JSON. Только Node.
 *
 * Что проверяется по RFC: маска у кадров клиента, нулевые RSV (расширения не согласуются), управляющие кадры
 * ≤ 125 байт и без фрагментации, порядок фрагментов, коды закрытия, UTF-8 текста. Нарушение — закрытие
 * с кодом 1002 (протокол), 1007 (не UTF-8), 1009 (слишком большое), 1003 (двоичные данные).
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const OP = Object.freeze({ cont: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa });

/** Sec-WebSocket-Accept для ключа клиента. */
export function acceptKey(key) {
  return createHash("sha1").update(key + WS_GUID).digest("base64");
}

/**
 * Кадр WebSocket. Сервер шлёт без маски; maskKey (4 байта) — для клиента и тестов.
 * @param {number} opcode
 * @param {string|Buffer} payload
 */
export function encodeFrame(opcode, payload, { fin = true, maskKey = null } = {}) {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : (payload ?? Buffer.alloc(0));
  const len = data.length;
  const ext = len < 126 ? 0 : len < 65536 ? 2 : 8;
  const buf = Buffer.allocUnsafe(2 + ext + (maskKey ? 4 : 0) + len);
  buf[0] = (fin ? 0x80 : 0) | opcode;
  let o = 2;
  if (ext === 0) buf[1] = len;
  else if (ext === 2) {
    buf[1] = 126;
    buf.writeUInt16BE(len, 2);
    o = 4;
  } else {
    buf[1] = 127;
    buf.writeUInt32BE(Math.floor(len / 2 ** 32), 2);
    buf.writeUInt32BE(len >>> 0, 6);
    o = 10;
  }
  if (maskKey) {
    buf[1] |= 0x80;
    maskKey.copy(buf, o, 0, 4);
    o += 4;
    for (let i = 0; i < len; i++) buf[o + i] = data[i] ^ maskKey[i & 3];
  } else data.copy(buf, o);
  return buf;
}

/** Коды, которые можно передать в кадре закрытия (RFC 6455, 7.4). */
export function validCloseCode(code) {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1011) || (code >= 3000 && code <= 4999);
}

/**
 * Разбор потока байтов в сообщения. Колбэки: onText(string), onBinary(Buffer), onPing(Buffer), onPong(Buffer),
 * onClose(code|null, reason), onError(code, reason). После onError разбор останавливается.
 */
export class FrameParser {
  constructor({ maxMessage = 64 * 1024, requireMask = true, ...handlers }) {
    this.maxMessage = maxMessage;
    this.requireMask = requireMask;
    this.h = handlers;
    this.buf = Buffer.alloc(0);
    this.frag = null; // {opcode, chunks, size}
    this.dead = false;
    this.decoder = new TextDecoder("utf-8", { fatal: true });
  }

  push(chunk) {
    if (this.dead) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    while (!this.dead) {
      const used = this.parseOne(off);
      if (used === 0) break;
      off += used;
    }
    this.buf = off >= this.buf.length ? Buffer.alloc(0) : this.buf.subarray(off);
  }

  fail(code, reason) {
    this.dead = true;
    this.h.onError?.(code, reason);
    return 0;
  }

  parseOne(off) {
    const b = this.buf;
    const avail = b.length - off;
    if (avail < 2) return 0;
    const b0 = b[off];
    const b1 = b[off + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    if (b0 & 0x70) return this.fail(1002, "RSV без согласованного расширения");
    if (this.requireMask && !masked) return this.fail(1002, "кадр клиента без маски");
    const control = opcode >= 0x8;
    if (control && opcode !== OP.close && opcode !== OP.ping && opcode !== OP.pong) return this.fail(1002, `опкод ${opcode}`);
    if (!control && opcode > OP.binary) return this.fail(1002, `опкод ${opcode}`);
    let len = b1 & 0x7f;
    let head = 2;
    if (len === 126) {
      if (avail < 4) return 0;
      len = b.readUInt16BE(off + 2);
      head = 4;
    } else if (len === 127) {
      if (avail < 10) return 0;
      const hi = b.readUInt32BE(off + 2);
      if (hi > 0x1fffff) return this.fail(1009, "длина кадра");
      len = hi * 2 ** 32 + b.readUInt32BE(off + 6);
      head = 10;
    }
    if (control && (!fin || len > 125)) return this.fail(1002, "управляющий кадр фрагментирован или длиннее 125");
    if (!control && len + (opcode === OP.cont ? (this.frag?.size ?? 0) : 0) > this.maxMessage) {
      return this.fail(1009, `сообщение больше ${this.maxMessage} байт`);
    }
    const maskAt = off + head;
    if (masked) head += 4;
    if (avail < head + len) return 0;
    const payload = Buffer.allocUnsafe(len);
    const start = off + head;
    if (masked) {
      for (let i = 0; i < len; i++) payload[i] = b[start + i] ^ b[maskAt + (i & 3)];
    } else b.copy(payload, 0, start, start + len);

    if (control) {
      if (opcode === OP.ping) this.h.onPing?.(payload);
      else if (opcode === OP.pong) this.h.onPong?.(payload);
      else {
        if (len === 1) return this.fail(1002, "кадр закрытия длиной 1");
        let code = null;
        let reason = "";
        if (len >= 2) {
          code = payload.readUInt16BE(0);
          if (!validCloseCode(code)) return this.fail(1002, `код закрытия ${code}`);
          try {
            reason = this.decoder.decode(payload.subarray(2));
          } catch {
            return this.fail(1007, "причина закрытия не UTF-8");
          }
        }
        this.h.onClose?.(code, reason);
      }
      return head + len;
    }
    if (opcode === OP.cont) {
      if (!this.frag) return this.fail(1002, "продолжение без начала");
      this.frag.chunks.push(payload);
      this.frag.size += len;
      if (fin) {
        const { opcode: op, chunks } = this.frag;
        this.frag = null;
        if (!this.deliver(op, Buffer.concat(chunks))) return 0;
      }
      return head + len;
    }
    if (this.frag) return this.fail(1002, "новое сообщение посреди фрагментированного");
    if (!fin) {
      this.frag = { opcode, chunks: [payload], size: len };
      return head + len;
    }
    if (!this.deliver(opcode, payload)) return 0;
    return head + len;
  }

  deliver(opcode, data) {
    if (opcode === OP.binary) {
      this.h.onBinary?.(data);
      return !this.dead;
    }
    let text;
    try {
      text = this.decoder.decode(data);
    } catch {
      this.fail(1007, "текст не UTF-8");
      return false;
    }
    this.h.onText?.(text);
    return !this.dead;
  }
}

const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/**
 * Соединение после рукопожатия. Свойства как у браузерного WebSocket: readyState, bufferedAmount, send, close;
 * обработчики onmessage(text), onclose({code, reason, wasClean}).
 */
export class WsConnection {
  constructor(socket, { maxMessage = 64 * 1024, closeTimeoutMs = 1000, remoteAddress = null } = {}) {
    this.socket = socket;
    this.readyState = OPEN;
    this.closeTimeoutMs = closeTimeoutMs;
    this.remoteAddress = remoteAddress ?? socket.remoteAddress ?? null;
    this.onmessage = null;
    this.onclose = null;
    this.closeHooks = []; // служебные (сервер убирает соединение из набора), зовутся до onclose
    this.closeInfo = null; // что пришло от собеседника
    this.sentClose = false;
    this.timer = null;
    this.bytesOut = 0;
    this.framesOut = 0;
    this.parser = new FrameParser({
      maxMessage,
      onText: (text) => {
        if (this.readyState === OPEN) this.onmessage?.(text);
      },
      onBinary: () => this.close(1003, "только текст"),
      onPing: (p) => this.writeFrame(OP.pong, p),
      onPong: () => {},
      onClose: (code, reason) => {
        this.closeInfo = { code: code ?? 1005, reason };
        if (!this.sentClose) this.sendClose(code ?? 1000, "");
        this.socket.end();
      },
      onError: (code, reason) => this.close(code, reason),
    });
    socket.setNoDelay(true);
    socket.on("data", (chunk) => this.parser.push(chunk));
    // собеседник ушёл без кадра закрытия. Сокеты HTTP-сервера полуоткрытые: не закрыть свою сторону — значит держать
    // место за ушедшим до проверки тишины, а остановку сервера — без конца
    socket.on("end", () => socket.end());
    socket.on("error", () => {});
    socket.on("close", () => this.finish());
  }

  get bufferedAmount() {
    return this.socket.writableLength;
  }

  writeFrame(opcode, payload) {
    if (this.socket.destroyed || !this.socket.writable) return false;
    const frame = encodeFrame(opcode, payload);
    this.bytesOut += frame.length;
    this.framesOut++;
    this.socket.write(frame);
    return true;
  }

  send(text) {
    if (this.readyState !== OPEN) return false;
    return this.writeFrame(OP.text, text);
  }

  sendClose(code, reason) {
    this.sentClose = true;
    const r = Buffer.from(String(reason ?? "").slice(0, 60), "utf8").subarray(0, 123);
    const p = Buffer.allocUnsafe(2 + r.length);
    p.writeUInt16BE(code, 0);
    r.copy(p, 2);
    this.writeFrame(OP.close, p);
  }

  close(code = 1000, reason = "") {
    if (this.readyState !== OPEN) return;
    this.readyState = CLOSING;
    this.sendClose(validCloseCode(code) ? code : 1000, reason);
    this.closeInfo ??= { code, reason, local: true };
    // ждём ответный кадр закрытия, потом рвём сами
    this.timer = setTimeout(() => this.socket.destroy(), this.closeTimeoutMs);
    this.timer.unref?.();
  }

  finish() {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    if (this.timer) clearTimeout(this.timer);
    const info = this.closeInfo ?? { code: 1006, reason: "" };
    const ev = { code: info.code, reason: info.reason, wasClean: this.closeInfo !== null };
    for (const hook of this.closeHooks) hook(ev);
    this.onclose?.(ev);
  }
}

/** Ключ клиента: base64 от 16 байт. */
function validKey(key) {
  if (typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return false;
  return Buffer.from(key, "base64").length === 16;
}

function reject(socket, status, text, extra = "") {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n${extra}\r\n`);
}

/**
 * HTTP-сервер с одним путём WebSocket и /health для проверок контейнера.
 * maxConnections — открытых WebSocket сразу (как у плагина); лишнему — 503, остальные работают дальше.
 * onConnection(conn, req) — после успешного рукопожатия.
 * onRequest(req, res, url) — свои HTTP-маршруты (show-сервис: REST и статика); вернул true — запрос обработан.
 */
export class WsServer {
  constructor({ host = "127.0.0.1", port = 0, path = "/bridge", maxMessage = 64 * 1024, maxConnections = 64, allowOrigins = null, health = null, onConnection, onRequest = null }) {
    this.host = host;
    this.port = port;
    this.path = path;
    this.maxMessage = maxMessage;
    this.maxConnections = maxConnections;
    this.allowOrigins = allowOrigins;
    this.health = health;
    this.onConnection = onConnection;
    this.onRequest = onRequest;
    this.connections = new Set();
    this.rejected = 0;
    this.http = createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (this.onRequest && this.onRequest(req, res, url)) return;
      if (req.method === "GET" && url.pathname === "/health") {
        const body = JSON.stringify(this.health ? this.health() : { ok: true });
        res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
        res.end(body);
        return;
      }
      res.writeHead(426, { "content-type": "text/plain", upgrade: "websocket", connection: "close" });
      res.end("WebSocket only\n");
    });
    this.http.on("upgrade", (req, socket, head) => this.upgrade(req, socket, head));
    this.http.on("clientError", (_err, socket) => socket.destroy());
  }

  upgrade(req, socket, head) {
    socket.on("error", () => {});
    const url = new URL(req.url, "http://localhost");
    const h = req.headers;
    const connTokens = String(h.connection ?? "").toLowerCase().split(",").map((s) => s.trim());
    if (url.pathname !== this.path) return this.refuse(socket, 404, "Not Found");
    if (req.method !== "GET" || String(h.upgrade ?? "").toLowerCase() !== "websocket" || !connTokens.includes("upgrade")) {
      return this.refuse(socket, 400, "Bad Request");
    }
    if (h["sec-websocket-version"] !== "13") return this.refuse(socket, 426, "Upgrade Required", "Sec-WebSocket-Version: 13\r\n");
    if (!validKey(h["sec-websocket-key"])) return this.refuse(socket, 400, "Bad Request");
    if (this.allowOrigins && h.origin && !this.allowOrigins.includes(h.origin)) return this.refuse(socket, 403, "Forbidden");
    if (this.connections.size >= this.maxConnections) return this.refuse(socket, 503, "Service Unavailable", "Retry-After: 5\r\n");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptKey(h["sec-websocket-key"])}\r\n\r\n`,
    );
    const conn = new WsConnection(socket, { maxMessage: this.maxMessage, remoteAddress: req.socket.remoteAddress });
    this.connections.add(conn);
    conn.closeHooks.push(() => this.connections.delete(conn));
    this.onConnection(conn, req);
    if (head?.length) conn.parser.push(head);
  }

  refuse(socket, status, text, extra) {
    this.rejected++;
    reject(socket, status, text, extra);
  }

  listen() {
    return new Promise((resolveListen, rejectListen) => {
      this.http.once("error", rejectListen);
      this.http.listen(this.port, this.host, () => {
        this.http.off("error", rejectListen);
        const a = this.http.address();
        this.port = a.port;
        resolveListen({ host: this.host, port: a.port, url: `ws://${this.host.includes(":") ? `[${this.host}]` : this.host}:${a.port}${this.path}` });
      });
    });
  }

  async close() {
    for (const c of this.connections) c.close(1001, "сервер останавливается");
    await new Promise((r) => this.http.close(() => r()));
    for (const c of this.connections) c.socket.destroy();
  }
}
