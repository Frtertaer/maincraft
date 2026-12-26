/**
 * Строка проверки живого прогона — одна на все сценарии (paper-it, стресс Директора, охотники, донаты, оверлей):
 * «ok  имя» или «FAIL имя — подробности». В GitHub Actions провал печатается ещё и командой `::error`: аннотацию
 * видно в API check-runs и на странице проверки без скачивания журнала задания (журналы и отчёты CI лежат в
 * хранилище, до которого облачная сессия не дотягивается).
 */

const MAX_DETAIL = 2000;

/** «ok  имя» или «FAIL имя — подробности» (подробности — строка как есть или JSON). */
export function formatCheck(name, ok, detail) {
  const more = ok || detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  return `${ok ? "ok  " : "FAIL"} ${name}${more}`;
}

// экранирование команд GitHub Actions: в данных — %, CR, LF; в свойствах ещё «:» и «,»
const escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

const cut = (text) => (text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text);

/** Команда `::error title=…::…` для проваленной проверки; длинные подробности обрезаются. */
export function errorAnnotation(title, name, detail) {
  return `::error title=${escProp(title)}::${escData(cut(formatCheck(name, false, detail).slice("FAIL ".length)))}`;
}

/**
 * Команда `::error title=…::…` с последними строками журнала: цвета ANSI убраны, длинные строки обрезаны, всё — не
 * длиннее max символов (с конца: важнее последние строки). Так причину провала шага CI видно без журнала задания.
 */
export function logTailAnnotation(title, text, { lines = 40, width = 300, max = 8000 } = {}) {
  // eslint-disable-next-line no-control-regex
  const all = String(text).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split(/\r\n|\n|\r/);
  while (all.length && all[all.length - 1].trim() === "") all.pop();
  let body = all
    .slice(-lines)
    .map((l) => (l.length > width ? `${l.slice(0, width)}…` : l))
    .join("\n");
  if (body.length > max) body = `…${body.slice(-max)}`;
  return `::error title=${escProp(title)}::${escData(body || "(журнал пуст)")}`;
}

/**
 * Печатает строку проверки; провал в GitHub Actions (GITHUB_ACTIONS=true) — ещё и аннотацией.
 * @param {string} title заголовок аннотации: сценарий и, где есть, сид
 */
export function printCheck(title, name, ok, detail, { env = process.env, log = console.log } = {}) {
  log(formatCheck(name, ok, detail));
  if (!ok && env.GITHUB_ACTIONS === "true") log(errorAnnotation(title, name, detail));
}

/** Предупреждение: проверка продолжается, но в отчёте о прогоне это должно остаться видно (аннотация `::warning`). */
export function printWarning(title, text, { env = process.env, log = console.log } = {}) {
  log(`  внимание: ${text}`);
  if (env.GITHUB_ACTIONS === "true") log(`::warning title=${escProp(title)}::${escData(cut(text))}`);
}
