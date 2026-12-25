/**
 * Сырой клиент WebSocket поверх TCP: рукопожатие и кадры руками, чтобы проверять то, чего не даст сделать обычный
 * клиент (испорченное рукопожатие, кадр без маски, фрагменты, чужие опкоды). Для тестов серверов моста.
 */
import { connect } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { encodeFrame, FrameParser } from "../src/ws-server.js";

/**
 * @param {number} port
 * @param {{path?: string, headers?: Record<string, string|null>}} [o] заголовок null — не отправлять
 */
export async function rawClient(port, { path = "/bridge", headers = {} } = {}) {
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
