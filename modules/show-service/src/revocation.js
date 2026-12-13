/**
 * Отозванные токены show-сервиса — по номеру токена (jti, modules/bridge/src/token.js).
 *
 * Два источника: SHOW_REVOKED_TOKENS (через запятую, читается при запуске) и файл SHOW_REVOKED_TOKENS_FILE, который
 * сервис перечитывает сам, когда у файла меняется время или размер: владелец дописывает jti — и соединения с этим
 * токеном закрываются без перезапуска. В файле по одному jti в строке (можно через запятую или пробел), после # —
 * комментарий. Строки не по формату пропускаются и считаются (invalid), сервис из-за них не падает.
 *
 * Файл пропал или не читается — действует последний прочитанный список: случайное удаление файла не должно
 * возвращать к жизни отозванный токен. Чтобы снять отзыв, уберите строку из файла.
 */
import { readFileSync, statSync } from "node:fs";
import { isTokenId } from "../../bridge/src/token.js";

/** Текст файла → {ids, invalid}. */
export function parseRevoked(text) {
  const ids = new Set();
  let invalid = 0;
  for (const line of String(text).split(/\r?\n/)) {
    const body = line.replace(/#.*$/, "").trim();
    if (!body) continue;
    for (const item of body.split(/[\s,]+/)) {
      if (!item) continue;
      if (isTokenId(item)) ids.add(item);
      else invalid++;
    }
  }
  return { ids, invalid };
}

export class RevocationList {
  /**
   * @param {object} [o]
   * @param {string[]} [o.ids] jti из окружения (уже проверены конфигом)
   * @param {string|null} [o.file] путь к файлу отзыва
   * @param {{readFileSync: Function, statSync: Function}} [o.fs] для тестов
   * @param {(line: string) => void} [o.log]
   */
  constructor({ ids = [], file = null, fs = { readFileSync, statSync }, log = () => {} } = {}) {
    this.fixed = new Set(ids);
    this.file = file;
    this.fs = fs;
    this.log = log;
    this.fromFile = new Set();
    this.stamp = null;
    this.invalid = 0;
    this.fileState = file ? "unread" : "off"; // off | unread | ok | missing
  }

  has(jti) {
    return this.fixed.has(jti) || this.fromFile.has(jti);
  }

  /** Перечитать файл, если он изменился. Возвращает jti, отозванные с прошлого раза (их соединения закрыть). */
  refresh() {
    if (!this.file) return [];
    let st;
    let text;
    try {
      st = this.fs.statSync(this.file);
      const stamp = `${st.mtimeMs}:${st.size}`;
      if (stamp === this.stamp) return [];
      text = this.fs.readFileSync(this.file, "utf8");
      this.stamp = stamp;
    } catch {
      if (this.fileState !== "missing") {
        this.log(`отзыв токенов: файл ${this.file} не читается — действует последний прочитанный список (${this.fromFile.size})`);
      }
      this.fileState = "missing";
      this.stamp = null;
      return [];
    }
    const { ids, invalid } = parseRevoked(text);
    const added = [...ids].filter((id) => !this.fromFile.has(id) && !this.fixed.has(id));
    if (invalid && invalid !== this.invalid) this.log(`отзыв токенов: ${invalid} строк(и) в ${this.file} не похожи на jti и пропущены`);
    if (this.fileState === "ok" || added.length) this.log(`отзыв токенов: в файле ${ids.size}, новых ${added.length}`);
    this.fromFile = ids;
    this.invalid = invalid;
    this.fileState = "ok";
    return added;
  }

  status() {
    return { fromEnv: this.fixed.size, file: this.fileState, fromFile: this.fromFile.size, invalid: this.invalid };
  }
}
