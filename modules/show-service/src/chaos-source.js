/**
 * Источник воздействия (поле source у control.chaos) — кто его заказал. От него зависит, применит ли плагин флаги
 * донатов (donations.triggerGameplay и showTextInWorld): плагин считает командой владельца только app, site и
 * director, всё остальное — зрителями (DonationPolicy в плагине). Сервис со своей стороны источник не придумывает:
 * пустой или незнакомый source — отказ bad_source, а не «site» по умолчанию. Регистр не приводится: «Donation» —
 * тоже отказ, чтобы ошибка интеграции была видна сразу, а не превращала донат в команду владельца.
 */

/** Команды владельца: приложение, сайт владельца, Директор. */
export const OWNER_SOURCES = Object.freeze(["app", "site", "director"]);
/** Воздействия от зрителей: донат, чат, голосование. */
export const VIEWER_SOURCES = Object.freeze(["donation", "chat", "vote"]);
export const CHAOS_SOURCES = Object.freeze([...OWNER_SOURCES, ...VIEWER_SOURCES]);

const KNOWN = new Set(CHAOS_SOURCES);

/** Источник из списка, как есть (строго, с учётом регистра)? */
export function isChaosSource(source) {
  return typeof source === "string" && KNOWN.has(source);
}

/**
 * control.chaos снизу → наверх: только поля протокола, источник обязателен и только из списка.
 * @param {object} d {effect, params?, amount?, source}
 * @returns {{ok: true, d: {effect: string, params: object, source: string, amount?: number}} | {ok: false, reason: "bad_source"}}
 */
export function chaosForUpstream(d) {
  if (!isChaosSource(d?.source)) return { ok: false, reason: "bad_source" };
  const out = { effect: d.effect, params: d.params && typeof d.params === "object" && !Array.isArray(d.params) ? d.params : {}, source: d.source };
  if (typeof d.amount === "number" && Number.isFinite(d.amount) && d.amount >= 0) out.amount = d.amount;
  return { ok: true, d: out };
}
