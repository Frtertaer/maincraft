/**
 * Фильтр текста и имён от зрителей — на выходе: в оверлей и в мир попадает только то, что прошло фильтр.
 *
 * Правила те же, что у реплик мобов (character-engine/src/lines.js): без управляющих символов и разметки, без
 * ссылок, упоминаний, мата и «выхода из роли», с ограничением длины. Сверху — стоп-слова владельца
 * (SHOW_DONATIONS_BANWORDS): подстрока без учёта регистра, ё/е и разделителей между буквами («с.л.о.в.о»).
 */
import { sanitizeText, isSafeText, sanitizeName } from "../../character-engine/src/lines.js";

const squash = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** "слово1, слово2" → список стоп-слов (не короче 2 знаков, без повторов, до 500). */
export function parseBanwords(raw) {
  if (raw == null || raw === "") return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  return [...new Set(list.map(squash).filter((w) => w.length >= 2))].slice(0, 500);
}

export class TextFilter {
  /**
   * @param {object} [o]
   * @param {number} [o.maxLen] предел текста доната на оверлее
   * @param {string[]|string} [o.banwords] стоп-слова владельца
   */
  constructor({ maxLen = 120, banwords = [] } = {}) {
    this.maxLen = maxLen;
    this.banwords = parseBanwords(banwords);
    this.stats = { ok: 0, empty: 0, unsafe: 0, banned: 0, names: 0, namesRejected: 0 };
  }

  banned(s) {
    if (!this.banwords.length) return false;
    const t = squash(s);
    return this.banwords.some((w) => t.includes(w));
  }

  /**
   * @param {string} s
   * @param {number} [maxLen]
   * @returns {{text: string, ok: boolean, reason: null|"empty"|"unsafe"|"banned"}}
   */
  text(s, maxLen = this.maxLen) {
    const t = sanitizeText(typeof s === "string" ? s : "", maxLen);
    const reason = !t ? "empty" : !isSafeText(t) ? "unsafe" : this.banned(t) ? "banned" : null;
    this.stats[reason ?? "ok"]++;
    return reason ? { text: "", ok: false, reason } : { text: t, ok: true, reason: null };
  }

  /** Имя, которое можно показать, или null. */
  nameOrNull(s) {
    this.stats.names++;
    const n = sanitizeName(typeof s === "string" ? s : "");
    if (n && !this.banned(n)) return n;
    this.stats.namesRejected++;
    return null;
  }

  /** Имя для оверлея: нельзя показать — «Аноним». */
  name(s) {
    return this.nameOrNull(s) ?? "Аноним";
  }
}
