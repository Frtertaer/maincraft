/**
 * Сервер моста на Node: WsServer (RFC 6455) + BridgeHub + проверка токенов HMAC. Тик (world/publish/flush/sweep)
 * ведёт вызывающий: песочница, тесты или любой другой источник мира. Только Node.
 */
import { WsServer } from "./ws-server.js";
import { BridgeHub } from "./hub.js";
import { verifyToken } from "./token.js";

/**
 * @param {object} o
 * @param {string} o.secret общий секрет (≥ 32 байт), из окружения, не из репозитория
 * @param {string} [o.host] по умолчанию 127.0.0.1: наружу — только через TLS-прокси (wss)
 * @param {number} [o.port] 0 — свободный порт
 * @param {string} [o.path]
 * @param {object} [o.controls] обработчики control.*
 * @param {() => number} [o.now]
 * @param {object} [o.limits]
 * @param {"clean" | "show"} [o.mode] режим при запуске, по умолчанию clean
 */
export async function startBridgeServer({ secret, host = "127.0.0.1", port = 0, path = "/bridge", controls = {}, now = () => Date.now(), tickRate = 20, limits = {}, epoch, mode = "clean" } = {}) {
  // ранняя проверка секрета: слабый секрет — ошибка запуска, а не отказ каждому клиенту
  verifyToken(secret, "x.y");
  const hub = new BridgeHub({ verify: (token) => verifyToken(secret, token, Math.floor(now() / 1000)), controls, now, tickRate, limits, epoch });
  hub.initMode(mode, "config");
  const ws = new WsServer({
    host,
    port,
    path,
    maxMessage: hub.limits.maxFrameBytes,
    health: () => ({ ok: true, proto: "mc-bridge/1", clients: hub.clients.size, seq: hub.seq, tick: hub.tick }),
    onConnection: (conn) => {
      const client = hub.open(conn);
      conn.onmessage = (text) => hub.message(client, text);
      conn.onclose = () => hub.closed(client);
    },
  });
  const addr = await ws.listen();
  return { hub, ws, url: addr.url, port: addr.port, host: addr.host, close: () => ws.close() };
}

export { WsServer, WsConnection, FrameParser, encodeFrame, acceptKey, OP } from "./ws-server.js";
export { issueToken, verifyToken, MIN_SECRET_BYTES } from "./token.js";
export { BridgeHub } from "./hub.js";
