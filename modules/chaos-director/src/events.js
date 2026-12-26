/**
 * Единая схема событий зрителей для Chaos Director. Все адаптеры (DonationAlerts, Twitch EventSub, YouTube Live
 * Chat, вебхук донатов и его пресет Boosty — modules/donations) и оффлайн-симулятор потока выдают ViewerEvent;
 * дальше по шине и в режиссёр идёт только он.
 *
 * ViewerEvent:
 * - id: строка, уникальная в пределах источника (дедупликация по source + id);
 * - source: "donationalerts" | "twitch" | "youtube" | "boosty" | "webhook" | "sim";
 * - type: "donation" | "cheer" | "superchat" | "sub" | "chat";
 * - user: имя зрителя, очищенное: до 32 символов, без управляющих символов и разметки;
 * - amount, currency: сумма и валюта события (ISO-код или "BITS"); у чата 0 и "";
 * - value: ценность в рублях по курсам RATES — по ней сравниваются цены каталога;
 * - message: текст, очищенный, до 300 символов;
 * - ts: время события, мс Unix.
 */
import { head } from "../../core/src/text.js";

export const SOURCES = Object.freeze(["donationalerts", "twitch", "youtube", "boosty", "webhook", "sim"]);
export const TYPES = Object.freeze(["donation", "cheer", "superchat", "sub", "chat"]);
/** Платные события: их шина не теряет никогда. */
export const PAID_TYPES = Object.freeze(["donation", "cheer", "superchat", "sub"]);

/**
 * Курсы к рублю для цен каталога. Битсы Twitch: 100 битсов = 1 USD у зрителя.
 * Курсы — настройка стримера (передаются в normalize), здесь только значения по умолчанию.
 */
export const RATES = Object.freeze({ RUB: 1, USD: 90, EUR: 98, GBP: 114, UAH: 2.2, KZT: 0.18, BYN: 27, BITS: 0.9 });

/** Цена подписки Twitch по уровню, USD (что платит зритель). */
export const TWITCH_SUB_USD = Object.freeze({ 1000: 4.99, 2000: 9.99, 3000: 24.99, prime: 4.99 });

const MAX_NAME = 32;
const MAX_MESSAGE = 300;

/** Управляющие символы, символы направления текста и невидимые разделители. */
// eslint-disable-next-line no-control-regex -- управляющие символы здесь ищутся намеренно, чтобы их вырезать
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

/** Имя зрителя для оверлея и личности моба: без управляющих символов, угловых скобок и лишних пробелов. */
export function cleanName(s) {
  const t = String(s ?? "")
    .replace(CONTROL, "")
    .replace(/[<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t ? head(t, MAX_NAME) : "Аноним";
}

/** Текст сообщения: без управляющих символов и угловых скобок, до 300 символов. */
export function cleanMessage(s) {
  const t = String(s ?? "")
    .replace(CONTROL, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return head(t, MAX_MESSAGE);
}

const TIME = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d+))?(?:Z|([+-])(\d\d):?(\d\d))?$/;

/**
 * Время доната: ISO 8601 или «ГГГГ-ММ-ДД ЧЧ:ММ:СС» → мс Unix; без пояса — UTC. NaN — не время: Date.parse принял бы и
 * «30 февраля», и время без пояса по часам сервера.
 */
export function parseTime(s) {
  const m = TIME.exec(String(s ?? ""));
  if (!m) return NaN;
  const [y, month, day, h, min, sec] = m.slice(1, 7).map(Number);
  const at = Date.UTC(y, month - 1, day, h, min, sec);
  const date = new Date(at);
  if (y < 1970 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || h > 23 || min > 59 || sec > 59) return NaN;
  const zone = m[8] ? (m[8] === "-" ? -1 : 1) * (Number(m[9]) * 60 + Number(m[10])) : 0;
  const ms = at + Number((m[7] ?? "0").slice(0, 3).padEnd(3, "0")) - zone * 60_000;
  return ms > 0 ? ms : NaN;
}

/** Ценность суммы в рублях; неизвестная валюта — 0 (событие дойдёт, но ничего не купит). */
export function valueOf(amount, currency, rates = RATES) {
  const a = Number(amount);
  if (!Number.isFinite(a) || a <= 0) return 0;
  const r = rates[String(currency ?? "").toUpperCase()];
  return r ? +(a * r).toFixed(2) : 0;
}

/**
 * Проверить и привести событие к схеме. Бросает ошибку с причиной, если событие нельзя принять.
 * @param {object} e
 * @param {object} [rates]
 * @returns {Readonly<object>} ViewerEvent
 */
export function normalize(e, rates = RATES) {
  if (!e || typeof e !== "object") throw new Error("событие: не объект");
  const source = String(e.source ?? "");
  if (!SOURCES.includes(source)) throw new Error(`событие: неизвестный источник ${source}`);
  const type = String(e.type ?? "");
  if (!TYPES.includes(type)) throw new Error(`событие: неизвестный тип ${type}`);
  const id = String(e.id ?? "");
  if (!id) throw new Error("событие: нет id");
  const ts = Number(e.ts);
  if (!Number.isFinite(ts) || ts <= 0) throw new Error("событие: нет времени");
  const paid = PAID_TYPES.includes(type);
  const amount = paid ? Number(e.amount) : 0;
  if (paid && !(Number.isFinite(amount) && amount >= 0)) throw new Error("событие: сумма");
  const currency = paid ? String(e.currency ?? "").toUpperCase() : "";
  const value = paid ? (e.value != null && Number.isFinite(Number(e.value)) ? +Number(e.value).toFixed(2) : valueOf(amount, currency, rates)) : 0;
  return Object.freeze({ id, source, type, user: cleanName(e.user), amount, currency, value, message: cleanMessage(e.message), ts });
}

export const isPaid = (e) => PAID_TYPES.includes(e.type);
