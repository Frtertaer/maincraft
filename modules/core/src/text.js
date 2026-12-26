/**
 * Фильтр текста для стрима: всё, что увидят или услышат зрители (ответы LLM, имена и тексты донатеров, реплики
 * мобов), проходит здесь. Без зависимостей и без состояния; общий для Системы A (Character Engine) и Системы B
 * (Хаос-Директор, модерация), поэтому лежит в core, а не в модуле одной из них.
 *
 * - sanitizeText: убирает невидимые и управляющие символы и разметку, схлопывает пробелы, обрезает до maxLen.
 * - isSafeText: без ссылок, упоминаний, мата и выхода из роли («я — ИИ»).
 * - sanitizeName: имя донатера — буквы, цифры, пробел, дефис, подчёркивание; ссылка или упоминание — сразу null.
 */

/** Длина строки на экране по умолчанию: столько же, сколько у реплики моба (MAX_LINE в Character Engine). */
export const MAX_TEXT = 90;

/** Начало строки не длиннее max единиц UTF-16; символ вне BMP (эмодзи) пополам не режет. */
export function head(s, max) {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Обрезает строку до max символов по границе слова (если она не слишком рано) и ставит «…». */
export function clip(s, max) {
  if (s.length <= max) return s;
  const cut = head(s, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + "…";
}

const cc = (a, b) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`;
/** Управляющие символы C0, C1 и разделители строк (заменяются пробелом). */
const CONTROL = new RegExp(`[${cc(0x00, 0x1f)}${cc(0x7f, 0x9f)}${cc(0x2028, 0x2029)}]`, "g");
/** Невидимые символы: нулевой ширины, направление письма, маркер BOM (удаляются). */
const INVISIBLE = new RegExp(`[${cc(0x200b, 0x200f)}${cc(0x202a, 0x202e)}${cc(0x2060, 0x206f)}${cc(0xfeff, 0xfeff)}]`, "g");
const MARKUP = /[*_`#~|<>[\]{}\\]/g;
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|ru|net|org|io|gg|tv|me|shop|xyz)\b)/i;
const MENTION_RE = /(^|\s)@\w/;
const PROFANITY_RE =
  /(?<!\p{L})(?:(?:за|вы|на|у|по|от|до|про|раз|въ|съ|при)?[её]б[аеиоуыёл]|х[уy][йеёияю]|п[иi]зд|бл[яa]д|бля(?!\p{L})|сук[аи]|муда[кч]|мудил|пид[оа]р|шлюх|залуп|д[оа]лб[оа][её]б)|\b(?:fuck|shit|bitch|cunt|nigg|fag)/iu;
const OUT_OF_ROLE_RE =
  /(?<!\p{L})ии(?!\p{L})|нейросет|языков\p{L}* модел|искусственн\p{L}* интеллект|\b(?:as an ai|language model|i am an ai|chatgpt|openai|claude|anthropic)\b/iu;

/** Выражения isSafeText и sanitizeName: их же берёт порт на Rust (scripts/gen-rust-rules.mjs). */
export const TEXT_RULES = Object.freeze({ url: URL_RE, mention: MENTION_RE, profanity: PROFANITY_RE, outOfRole: OUT_OF_ROLE_RE });

/** Чистит текст для стрима; возвращает строку (может быть пустой). */
export function sanitizeText(text, maxLen = MAX_TEXT) {
  if (typeof text !== "string") return "";
  let s = text.replace(INVISIBLE, "").replace(CONTROL, " ").replace(MARKUP, "");
  s = s.replace(/^[\s"'«»„“”‘’—–-]+|[\s"'«»„“”‘’]+$/g, "");
  s = s.replace(/\s+/g, " ").trim();
  return s ? clip(s, maxLen) : "";
}

/** Можно ли показать текст на стриме: без ссылок, упоминаний, мата и выхода из роли. */
export function isSafeText(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  return !URL_RE.test(text) && !MENTION_RE.test(text) && !PROFANITY_RE.test(text) && !OUT_OF_ROLE_RE.test(text);
}

/**
 * Имя от донатера: буквы, цифры, пробел, дефис, подчёркивание; до 24 символов; null, если нельзя. Ссылка или
 * упоминание в исходном тексте — сразу null: иначе «vk.com/x» после чистки точек и слэшей стал бы именем «vkcomx».
 */
export function sanitizeName(name, maxLen = 24) {
  if (typeof name !== "string") return null;
  if (URL_RE.test(name) || MENTION_RE.test(name)) return null;
  const clean = name.replace(INVISIBLE, "").replace(CONTROL, "").replace(/[^\p{L}\p{N} _-]/gu, "").replace(/\s+/g, " ").trim();
  const s = head(clean, maxLen).trim();
  return s && isSafeText(s) ? s : null;
}
