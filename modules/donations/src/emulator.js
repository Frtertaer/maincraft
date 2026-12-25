/**
 * Эмулятор донатов — для тестов и демо без аккаунтов и денег.
 *
 * FakeDonationAlerts — локальный двойник DonationAlerts по документированному протоколу API v1: REST
 * (GET /api/v1/user/oauth, POST /api/v1/centrifuge/subscribe, Bearer-токен) и Centrifugo по WebSocket
 * (/connection/websocket: подключение по socket_connection_token, подписка на `$alerts:donation_<id>` по токену
 * канала, донаты — {result: {channel, data: {seq, data: <донат>}}}, несколько сразу — одним кадром, по JSON в строке;
 * ping). Живой клиент (DonationAlertsLive) подключается к нему так же, как к настоящему. Поломки: dropAll() рвёт сокеты,
 * freeze() — соединения открыты, но мертвы, unsubscribeAll() снимает подписки, refuseSubscribe() отказывает в следующей,
 * donateAround() — донаты в одном кадре с ответом на подписку.
 * Настоящий сервер DonationAlerts этим не проверяется: из облачного контейнера он недоступен.
 *
 * sendWebhook — подписанный вебхук (как его шлёт посредник Boosty или любой сервис): тело + X-Maincraft-Signature.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { WsServer } from "../../bridge/src/ws-server.js";
import { signWebhook, SIGNATURE_HEADER } from "./webhook.js";

const json = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
};

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size <= 16 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

const pad = (n) => String(n).padStart(2, "0");
/** мс → "YYYY-MM-DD HH:MM:SS" (UTC), как created_at у DonationAlerts. */
export function daTime(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export class FakeDonationAlerts {
  /**
   * @param {object} [o]
   * @param {string} [o.token] OAuth-токен стримера, который примет двойник (по умолчанию — случайный)
   * @param {number} [o.userId]
   * @param {string} [o.host]
   * @param {number} [o.port]
   */
  constructor({ token = randomBytes(24).toString("base64url"), userId = 424242, host = "127.0.0.1", port = 0 } = {}) {
    if (port === 25565) throw new Error("порт 25565 — боевой сервер владельца");
    this.token = token;
    this.userId = userId;
    this.channel = `$alerts:donation_${userId}`;
    this.socketToken = randomBytes(18).toString("base64url");
    this.clients = new Map(); // client id → {conn, channelToken}
    this.subscribed = new Set(); // соединения с подпиской
    this.frozen = new Set(); // соединения, которые больше не отвечают
    this.refusal = 0; // код ошибки для следующей подписки
    this.around = [[], []]; // донаты до и после ответа на следующую подписку, в том же кадре
    this.failures = new Map(); // путь → HTTP-код (одна ошибка на следующий запрос)
    this.seq = 0;
    this.nextId = 90_000_000;
    this.stats = { oauth: 0, subscribeCalls: 0, connections: 0, subscriptions: 0, donations: 0, unauthorized: 0, drops: 0, pings: 0 };
    this.server = new WsServer({
      host,
      port,
      path: "/connection/websocket",
      onRequest: (req, res, url) => this.request(req, res, url),
      onConnection: (conn) => this.connection(conn),
    });
  }

  async start() {
    const a = await this.server.listen();
    const base = `${a.host.includes(":") ? `[${a.host}]` : a.host}:${a.port}`;
    this.api = `http://${base}/api/v1`;
    this.socketUrl = `ws://${base}/connection/websocket`;
    return { api: this.api, socketUrl: this.socketUrl, token: this.token };
  }

  async close() {
    await this.server.close();
  }

  /** Следующий запрос к path (например "/user/oauth") получит HTTP status. */
  failNext(path, status) {
    this.failures.set(path, status);
  }

  request(req, res, url) {
    if (!url.pathname.startsWith("/api/v1/")) return false;
    const path = url.pathname.slice("/api/v1".length);
    const fail = this.failures.get(path);
    if (fail) {
      this.failures.delete(path);
      json(res, fail, { error: "injected" });
      return true;
    }
    if (req.headers.authorization !== `Bearer ${this.token}`) {
      this.stats.unauthorized++;
      json(res, 401, { error: "Unauthenticated." });
      return true;
    }
    if (req.method === "GET" && path === "/user/oauth") {
      this.stats.oauth++;
      json(res, 200, { data: { id: this.userId, code: "streamer", name: "Streamer", avatar: "", email: "", socket_connection_token: this.socketToken } });
      return true;
    }
    if (req.method === "POST" && path === "/centrifuge/subscribe") {
      this.stats.subscribeCalls++;
      readJson(req).then((b) => {
        const c = b && this.clients.get(b.client);
        if (!c || !Array.isArray(b.channels)) return json(res, 400, { error: "bad client" });
        c.channelToken = randomBytes(18).toString("base64url");
        json(res, 200, { channels: b.channels.filter((ch) => ch === this.channel).map((channel) => ({ channel, token: c.channelToken })) });
      });
      return true;
    }
    json(res, 404, { error: "not found" });
    return true;
  }

  connection(conn) {
    this.stats.connections++;
    let client = null;
    conn.onclose = () => {
      this.subscribed.delete(conn);
      this.frozen.delete(conn);
      if (client) this.clients.delete(client);
    };
    conn.onmessage = (text) => {
      if (this.frozen.has(conn)) return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return conn.close(1003, "bad json");
      }
      if (msg.id === 1 && msg.params?.token !== undefined && !client) {
        if (msg.params.token !== this.socketToken) return conn.close(3500, "invalid token");
        client = randomUUID();
        this.clients.set(client, { conn, channelToken: null });
        conn.send(JSON.stringify({ id: 1, result: { client, version: "2.8.6" } }));
      } else if (msg.method === 1 && msg.params?.channel === this.channel) {
        const c = client && this.clients.get(client);
        const code = this.refusal || (c?.channelToken && msg.params.token === c.channelToken ? 0 : 103);
        this.refusal = 0;
        if (code) return conn.send(JSON.stringify({ id: msg.id, error: { code, message: "permission denied" } }));
        this.subscribed.add(conn);
        this.stats.subscriptions++;
        const [before, after] = this.around;
        this.around = [[], []];
        conn.send([...this.publications(before), JSON.stringify({ id: msg.id, result: {} }), ...this.publications(after)].join("\n"));
      } else if (msg.method === 7 && client) {
        this.stats.pings++;
        conn.send(JSON.stringify({ id: msg.id, result: {} }));
      }
    };
  }

  /** Кадр всем подписанным как есть. */
  send(frame) {
    for (const conn of this.subscribed) if (!this.frozen.has(conn)) conn.send(frame);
  }

  message(result) {
    return JSON.stringify({ result: { channel: this.channel, ...result } });
  }

  /** Донаты сообщениями канала. */
  publications(donations) {
    this.stats.donations += donations.length;
    return donations.map((data) => this.message({ data: { seq: ++this.seq, data } }));
  }

  /** Донат с полями как у DonationAlerts. */
  donation({ id = ++this.nextId, username = "Зритель", amount, currency = "RUB", message = "", at = Date.now() }) {
    return { id, name: "donation", username, message_type: "text", message, amount, currency, is_shown: 0, created_at: daTime(at), shown_at: null };
  }

  /**
   * Донат всем подписанным. Поля как у DonationAlerts.
   * @param {{id?: number, username?: string, amount: number, currency?: string, message?: string, at?: number}} d
   * @returns {object} отправленный донат
   */
  donate(d) {
    return this.donateAll([d])[0];
  }

  /** Несколько донатов одним кадром: по JSON в строке, как Centrifugo. */
  donateAll(list) {
    const donations = list.map((d) => this.donation(d));
    this.send(this.publications(donations).join("\n"));
    return donations;
  }

  /** Донаты в одном кадре с ответом на следующую подписку: до него и после. */
  donateAround(before, after) {
    this.around = [before, after].map((list) => list.map((d) => this.donation(d)));
  }

  /** Снять подписки со стороны сервера; соединения остаются. */
  unsubscribeAll() {
    this.send(this.message({ type: 3, data: {} }));
    this.subscribed.clear();
  }

  /** Следующая подписка получит отказ с этим кодом. */
  refuseSubscribe(code) {
    this.refusal = code;
  }

  /** Обрыв, о котором не узнаёт ни одна сторона: соединения открыты, но ничего не доходит. Новые работают. */
  freeze() {
    for (const conn of this.server.connections) this.frozen.add(conn);
  }

  /** Разорвать все сокеты без кадра закрытия (как обрыв сети). */
  dropAll() {
    this.stats.drops++;
    for (const conn of this.server.connections) conn.socket.destroy();
  }

  subscribers() {
    return [...this.subscribed].filter((conn) => !this.frozen.has(conn)).length;
  }
}

/**
 * Подписанный вебхук.
 * @param {string} url
 * @param {string} secret
 * @param {object} payload донат или {events: [...]}
 * @param {object} [o] {fetch, ts (unix-секунды), signature (свой заголовок — для проверки отказов)}
 * @returns {Promise<{status: number, body: object|null}>}
 */
export async function sendWebhook(url, secret, payload, { fetch = globalThis.fetch, ts, signature } = {}) {
  const body = JSON.stringify(payload);
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature ?? signWebhook(secret, body, ts) },
    body,
  });
  const parsed = await r.json().catch(() => null);
  return { status: r.status, body: parsed };
}

/** Уникальный id доната для эмулятора (не повторяется между запусками). */
export function emulatedId(prefix = "emu") {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}
