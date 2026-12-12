/**
 * Файл .env для show-сервиса: KEY=VALUE построчно, без зависимостей. Переменные окружения процесса сильнее файла
 * (systemd EnvironmentFile, docker -e и ручной запуск ведут себя одинаково).
 *
 * Формат: пустые строки и строки с # пропускаются; префикс `export ` допускается; значение без кавычек обрезается
 * и теряет комментарий после ` #`; в '…' — как есть; в "…" — экранирование \n, \t, \", \\.
 */
import { readFileSync } from "node:fs";

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class EnvError extends Error {}

/** Текст .env → объект. Ошибка формата называет строку, но не печатает значение (там может быть секрет). */
export function parseEnv(text) {
  const out = {};
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const eq = line.indexOf("=");
    if (eq <= 0) throw new EnvError(`.env, строка ${i + 1}: ожидается KEY=VALUE`);
    const key = line.slice(0, eq).trim();
    if (!KEY_RE.test(key)) throw new EnvError(`.env, строка ${i + 1}: недопустимое имя переменной`);
    let raw = line.slice(eq + 1).trim();
    let value;
    if (raw.startsWith("'")) {
      const end = raw.indexOf("'", 1);
      if (end < 0) throw new EnvError(`.env, строка ${i + 1}: нет закрывающей кавычки у ${key}`);
      value = raw.slice(1, end);
    } else if (raw.startsWith('"')) {
      let j = 1;
      let v = "";
      for (; j < raw.length; j++) {
        const c = raw[j];
        if (c === "\\" && j + 1 < raw.length) {
          const n = raw[++j];
          v += n === "n" ? "\n" : n === "t" ? "\t" : n;
        } else if (c === '"') break;
        else v += c;
      }
      if (j >= raw.length) throw new EnvError(`.env, строка ${i + 1}: нет закрывающей кавычки у ${key}`);
      value = v;
    } else {
      const hash = raw.search(/\s#/);
      if (hash >= 0) raw = raw.slice(0, hash);
      value = raw.trim();
    }
    out[key] = value;
  }
  return out;
}

/**
 * Окружение сервиса: файл (если указан) + окружение процесса поверх.
 * @param {string|null} file путь к .env или null
 * @param {Record<string, string|undefined>} [base] окружение процесса
 */
export function loadEnv(file, base = process.env) {
  const fromFile = file ? parseEnv(readFileSync(file, "utf8")) : {};
  const out = { ...fromFile };
  for (const [k, v] of Object.entries(base)) if (v !== undefined) out[k] = v;
  return out;
}
