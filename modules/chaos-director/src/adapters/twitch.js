/**
 * Адаптер Twitch EventSub (WebSocket-транспорт): разбор уведомлений. Чистые функции без сети;
 * живое подключение — net/twitch.js.
 *
 * Сообщение: {metadata: {message_id, message_type, message_timestamp, subscription_type}, payload: {...}}.
 * Типы сообщений: session_welcome (id сессии), session_keepalive, session_reconnect, notification, revocation.
 * Уведомления, которые идут в шину:
 * - channel.cheer — битсы: {user_name (null у анонима), bits, message};
 * - channel.subscribe — подписка: {user_name, tier, is_gift}; подаренные пропускаются, их считает gift-событие;
 * - channel.subscription.gift — подарок подписок: {user_name, total, tier, is_anonymous};
 * - channel.subscription.message — продление с сообщением: {user_name, tier, message: {text}};
 * - channel.chat.message — чат: {chatter_user_name, message: {text}}.
 * Подписки создаются запросом Helix POST /eventsub/subscriptions с id сессии из session_welcome.
 */
import { normalize, TWITCH_SUB_USD } from "../events.js";

export const TWITCH_SOCKET = "wss://eventsub.wss.twitch.tv/ws";
export const TWITCH_HELIX = "https://api.twitch.tv/helix";

/** Подписки EventSub, нужные шине: тип, версия и какие поля условия заполнить. */
export const TWITCH_SUBSCRIPTIONS = Object.freeze([
  { type: "channel.cheer", version: "1", condition: ["broadcaster_user_id"] },
  { type: "channel.subscribe", version: "1", condition: ["broadcaster_user_id"] },
  { type: "channel.subscription.gift", version: "1", condition: ["broadcaster_user_id"] },
  { type: "channel.subscription.message", version: "1", condition: ["broadcaster_user_id"] },
  { type: "channel.chat.message", version: "1", condition: ["broadcaster_user_id", "user_id"] },
]);

const subUsd = (tier) => TWITCH_SUB_USD[String(tier)] ?? TWITCH_SUB_USD[1000];

/**
 * Разобрать сообщение EventSub в события шины.
 * @param {object|string} raw
 * @param {object} [o]
 * @param {object} [o.rates]
 * @returns {object[]} ViewerEvent[]
 */
export function parseTwitch(raw, { rates } = {}) {
  const msg = typeof raw === "string" ? JSON.parse(raw) : raw;
  const md = msg?.metadata;
  if (!md || md.message_type !== "notification") return [];
  const ev = msg.payload?.event;
  if (!ev) return [];
  const type = md.subscription_type ?? msg.payload?.subscription?.type;
  const ts = Date.parse(md.message_timestamp) || Date.now();
  const base = { id: String(md.message_id), source: "twitch", ts };
  let out = null;
  switch (type) {
    case "channel.cheer":
      out = { ...base, type: "cheer", user: ev.is_anonymous ? "Аноним" : ev.user_name, amount: Number(ev.bits), currency: "BITS", message: ev.message };
      break;
    case "channel.subscribe":
      if (ev.is_gift) return [];
      out = { ...base, type: "sub", user: ev.user_name, amount: subUsd(ev.tier), currency: "USD", message: "" };
      break;
    case "channel.subscription.gift":
      out = { ...base, type: "sub", user: ev.is_anonymous ? "Аноним" : ev.user_name, amount: +(subUsd(ev.tier) * Math.max(1, Number(ev.total) || 1)).toFixed(2), currency: "USD", message: "" };
      break;
    case "channel.subscription.message":
      out = { ...base, type: "sub", user: ev.user_name, amount: subUsd(ev.tier), currency: "USD", message: ev.message?.text ?? "" };
      break;
    case "channel.chat.message":
      out = { ...base, type: "chat", user: ev.chatter_user_name, message: ev.message?.text ?? "" };
      break;
    default:
      return [];
  }
  return [normalize(out, rates)];
}
