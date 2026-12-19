/**
 * Адаптер DonationAlerts: разбор оповещений о донатах (API v1, канал Centrifugo `$alerts:donation_<id>`).
 * Чистые функции без сети; живое подключение — net/donationalerts.js.
 *
 * Донат приходит объектом:
 *   {id, name: "donation", username, message_type: "text", message, amount, currency, is_shown,
 *    created_at: "YYYY-MM-DD HH:MM:SS" (UTC), shown_at}
 * в обёртке Centrifugo: {result: {channel, data: {seq, data: <донат>}}}. Разбор принимает и обёртку, и сам донат.
 *
 * Живое подключение (DonationAlertsClient, net/donationalerts.js) — по документированному порядку:
 * 1. GET /api/v1/user/oauth (Bearer — токен стримера) → id пользователя и socket_connection_token;
 * 2. WebSocket wss://centrifugo.donationalerts.com/connection/websocket, первое сообщение
 *    {params: {token: socket_connection_token}, id: 1} → client (id клиента Centrifugo);
 * 3. POST /api/v1/centrifuge/subscribe {channels: ["$alerts:donation_<id>"], client} → токен канала;
 * 4. {params: {channel, token}, method: 1, id: 2} — подписка; дальше приходят донаты.
 * Транспорт (WebSocket, fetch) передаётся снаружи: в тестах — мок, в приложении — настоящий.
 */
import { normalize } from "../events.js";

export const DA_API = "https://www.donationalerts.com/api/v1";
export const DA_SOCKET = "wss://centrifugo.donationalerts.com/connection/websocket";

/** "2019-09-29 09:00:00" (UTC) → мс. */
export function parseDaTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s ?? ""));
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/**
 * Разобрать сообщение DonationAlerts в события шины.
 * @param {object|string} raw сообщение Centrifugo или объект доната
 * @param {object} [o]
 * @param {number} [o.now] время приёма, если в донате нет created_at
 * @param {object} [o.rates] курсы к рублю
 * @returns {object[]} ViewerEvent[] (пусто для служебных сообщений)
 */
export function parseDonationAlerts(raw, { now = Date.now(), rates } = {}) {
  const msg = typeof raw === "string" ? JSON.parse(raw) : raw;
  const d = msg?.result?.data?.data ?? msg?.data?.data ?? msg;
  if (!d || typeof d !== "object" || d.amount == null || d.id == null) return [];
  if (d.name && d.name !== "donation" && d.name !== "Donations") return [];
  const ts = parseDaTime(d.created_at);
  return [
    normalize(
      {
        id: String(d.id),
        source: "donationalerts",
        type: "donation",
        user: d.username,
        amount: Number(d.amount),
        currency: d.currency,
        message: d.message_type === "audio" ? "" : d.message,
        ts: Number.isFinite(ts) ? ts : now,
      },
      rates,
    ),
  ];
}
