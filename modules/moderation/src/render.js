/**
 * Текст для эфира после решения фильтра: маски, капс, флуд символами, чистка разметки и длина.
 *
 * text — для оверлея: замаскированные места заменены на «***»; say — для озвучки: замаскированные места убраны
 * совсем (синтезатор не читает звёздочки). Капс длинного текста переводится в обычный регистр, повторы одного
 * символа длиннее трёх схлопываются до трёх («!!!!!!!!» → «!!!»): это не нарушение, а приведение к виду для эфира.
 */
import { sanitizeText } from "../../core/src/text.js";

/** Заглушка маски из области частного использования: её не трогает sanitizeText. */
const PH = "\uE000";
export const MASK = "***";
/** Символы области частного использования из текста зрителя — пробел: иначе они выдали бы себя за наши метки. */
const plain = (text) => String(text ?? "").replace(/[\uE000-\uF8FF]/g, " ");

/** Слить пересекающиеся участки [from, to). */
export function mergeSpans(spans) {
  const s = spans
    .filter((x) => Array.isArray(x) && x[1] > x[0])
    .map((x) => [x[0], x[1]])
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push(x);
  }
  return out;
}

/** Капс и флуд: «ДАВАЙ ДАВАЙ ВАРДЕН!!!!!!» → «Давай давай варден!!!». */
export function calm(s) {
  let out = s.replace(/(.)\1{3,}/gsu, "$1$1$1");
  const letters = out.match(/\p{L}/gu) ?? [];
  const upper = out.match(/\p{Lu}/gu) ?? [];
  if (letters.length >= 12 && upper.length / letters.length >= 0.7) {
    out = out.toLowerCase();
    out = out.replace(/^(\P{L}*)(\p{L})/u, (_, a, b) => a + b.toUpperCase());
  }
  return out;
}

/**
 * @param {string} text исходный текст
 * @param {number[][]} masks участки исходного текста под маску
 * @param {number} maxLen
 * @returns {{text: string, say: string, masked: number, calmed: boolean}}
 */
export function render(text, masks, maxLen) {
  const src = plain(text);
  const spans = mergeSpans(masks ?? []);
  let out = "";
  let i = 0;
  for (const [a, b] of spans) {
    out += src.slice(i, a) + PH;
    i = b;
  }
  out += src.slice(i);
  const calmOut = calm(out);
  const clean = sanitizeText(calmOut, maxLen);
  const display = clean.replace(new RegExp(`${PH}+`, "gu"), MASK);
  const say = clean
    .replace(new RegExp(`\\s*${PH}+\\s*`, "gu"), " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:!?—–-]+/u, "")
    .trim();
  return { text: display, say, masked: spans.length, calmed: calmOut !== out };
}

/**
 * Безопасный для журнала вид: участки попаданий заменены названием категории («[pii]»). null — если у какого-то
 * попадания нет участка (сработало на варианте фразы): тогда текст в журнал не пишется вовсе.
 */
export function redact(text, hits, maxLen = 160) {
  const src = plain(text);
  if (hits.some((h) => !h.span)) return null;
  const spans = mergeSpans(hits.map((h) => h.span)).slice(0, 200);
  const cats = spans.map((sp) => hits.find((h) => h.span[0] < sp[1] && h.span[1] > sp[0])?.cat ?? "?");
  // метка участка — свой символ из области частного использования: sanitizeText не тронет ни её, ни соседей
  const mark = (k) => String.fromCharCode(0xe100 + k);
  let out = "";
  let i = 0;
  spans.forEach((sp, k) => {
    out += src.slice(i, sp[0]) + mark(k);
    i = sp[1];
  });
  out += src.slice(i);
  const clean = sanitizeText(out, maxLen).replace(/[\uE100-\uE1FF]/gu, (c) => `[${cats[c.charCodeAt(0) - 0xe100]}]`);
  return clean || null;
}
