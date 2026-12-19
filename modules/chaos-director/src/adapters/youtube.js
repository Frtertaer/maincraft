/**
 * Адаптер YouTube Live Chat (Data API v3, liveChatMessages.list): разбор сообщений. Чистые функции без сети;
 * опрос чата — net/youtube.js.
 *
 * Ответ: {nextPageToken, pollingIntervalMillis, items: [{id, snippet, authorDetails}]}.
 * snippet.type:
 * - textMessageEvent — чат: snippet.textMessageDetails.messageText (или displayMessage);
 * - superChatEvent — суперчат: snippet.superChatDetails {amountMicros, currency, userComment};
 * - superStickerEvent — суперстикер: snippet.superStickerDetails {amountMicros, currency};
 * - newSponsorEvent, memberMilestoneChatEvent — спонсорство (сумму API не сообщает: цена из настроек).
 * Остальные типы (удаления, баны, опросы) в шину не идут.
 */
import { normalize } from "../events.js";

export const YOUTUBE_API = "https://www.googleapis.com/youtube/v3";

/**
 * @param {object} item элемент items[]
 * @param {object} [o]
 * @param {number} [o.memberPrice] цена спонсорства, USD
 * @param {object} [o.rates]
 * @returns {object[]} ViewerEvent[]
 */
export function parseYouTubeItem(item, { memberPrice = 4.99, rates } = {}) {
  const sn = item?.snippet;
  if (!sn || !item.id) return [];
  const user = item.authorDetails?.displayName;
  const ts = Date.parse(sn.publishedAt) || Date.now();
  const base = { id: String(item.id), source: "youtube", user, ts };
  let out = null;
  switch (sn.type) {
    case "textMessageEvent":
      out = { ...base, type: "chat", message: sn.textMessageDetails?.messageText ?? sn.displayMessage ?? "" };
      break;
    case "superChatEvent": {
      const d = sn.superChatDetails ?? {};
      out = { ...base, type: "superchat", amount: Number(d.amountMicros) / 1e6, currency: d.currency, message: d.userComment ?? "" };
      break;
    }
    case "superStickerEvent": {
      const d = sn.superStickerDetails ?? {};
      out = { ...base, type: "superchat", amount: Number(d.amountMicros) / 1e6, currency: d.currency, message: "" };
      break;
    }
    case "newSponsorEvent":
    case "memberMilestoneChatEvent":
      out = { ...base, type: "sub", amount: memberPrice, currency: "USD", message: sn.memberMilestoneChatDetails?.userComment ?? "" };
      break;
    default:
      return [];
  }
  return [normalize(out, rates)];
}

/** Разобрать ответ liveChatMessages.list. */
export function parseYouTube(response, o = {}) {
  const res = typeof response === "string" ? JSON.parse(response) : response;
  return (res?.items ?? []).flatMap((it) => parseYouTubeItem(it, o));
}
