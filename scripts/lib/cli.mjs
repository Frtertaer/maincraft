/**
 * Параметры командной строки скриптов — util.parseArgs в строгом режиме, без зависимостей.
 *
 * --help и -h печатают справку в stdout, код выхода 0. Неизвестный параметр, параметр без значения или лишний
 * аргумент — причина по-русски в stderr и код 2: опечатка в параметре не должна молча менять поведение (раньше
 * `--rol app` выпускал токен роли по умолчанию).
 */
import { parseArgs } from "node:util";

/** Причина ошибки разбора по-русски (null — не ошибка разбора). */
export function argsError(e) {
  const quoted = /'([^']+)'/.exec(e?.message ?? "")?.[1] ?? "";
  const name = quoted.split(/[\s=]/)[0];
  switch (e?.code) {
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION":
      return `неизвестный параметр: ${name}`;
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE":
      return /does not take an argument/.test(e.message) ? `${name} — без значения` : `нет значения у ${name}`;
    case "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL":
      return `лишний аргумент: ${quoted}`;
    default:
      return null;
  }
}

/**
 * Разобрать argv по options (как у util.parseArgs) и обработать --help.
 * @param {string[]} argv
 * @param {Record<string, { type: "string" | "boolean", short?: string, default?: string | boolean }>} options
 * @param {string} usage справка: печатается по --help как есть
 * @param {{ positionals?: boolean }} [more] positionals: true — аргументы без параметра разрешены и лежат в `_`
 * @returns {Record<string, string | boolean | string[] | undefined>}
 */
export function cliArgs(argv, options, usage, { positionals: allowPositionals = false } = {}) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, options: { ...options, help: { type: "boolean", short: "h" } }, strict: true, allowPositionals }));
  } catch (e) {
    const why = argsError(e);
    if (why === null) throw e;
    process.stderr.write(`${why} (--help — справка)\n`);
    process.exit(2);
  }
  if (values.help) {
    process.stdout.write(usage.endsWith("\n") ? usage : `${usage}\n`);
    process.exit(0);
  }
  return allowPositionals ? { ...values, _: positionals } : values;
}
