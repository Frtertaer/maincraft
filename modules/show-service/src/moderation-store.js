/**
 * Стоп-лист и журнал модерации на диске (M15).
 *
 * - Стоп-лист (SHOW_MODERATION_BLOCKLIST_FILE) — JSON-массив [{key, name, at, by, reason}]; пишется целиком через
 *   временный файл и rename: полузаписанного файла не бывает. Читается при старте сервиса.
 * - Журнал (SHOW_MODERATION_JOURNAL_FILE) — JSON Lines, запись на каждое решение; больше maxBytes — файл
 *   становится <имя>.1 (хранится один прошлый), начинается новый. Сырых текстов в записях нет (moderator.js):
 *   текст, ушедший в эфир, — как ушёл, убранный правилами — с категориями вместо найденных мест.
 * Ошибка диска не останавливает шоу: строка в лог (одна на вид ошибки подряд) и счётчик в /api/v1/state.
 */
import { readFileSync, writeFileSync, renameSync, appendFileSync, statSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ConfigError } from "./config.js";

export const STORE = Object.freeze({ journalMaxBytes: 5 * 1024 * 1024, blocklistMax: 10_000 });

export class ModerationStore {
  /**
   * @param {object} [o]
   * @param {string|null} [o.blocklistFile]
   * @param {string|null} [o.journalFile]
   * @param {number} [o.journalMaxBytes]
   * @param {(line: string) => void} [o.log]
   */
  constructor({ blocklistFile = null, journalFile = null, journalMaxBytes = STORE.journalMaxBytes, log = () => {} } = {}) {
    this.blocklistFile = blocklistFile;
    this.journalFile = journalFile;
    this.journalMaxBytes = journalMaxBytes;
    this.log = log;
    this.journalBytes = null;
    this.lastError = null;
    this.stats = { journalWritten: 0, journalRotated: 0, journalErrors: 0, blocklistSaved: 0, blocklistErrors: 0, blocklistLoaded: 0 };
  }

  fail(kind, e) {
    this.stats[kind]++;
    const msg = `${kind}: ${e?.code ?? e?.message ?? "ошибка"}`;
    if (msg !== this.lastError) this.log(`модерация: ${msg}`);
    this.lastError = msg;
  }

  /**
   * Стоп-лист из файла; нет файла — пустой. Битый или нечитаемый файл — ConfigError при старте: шоу с молча
   * потерянным стоп-листом хуже, чем шоу, которое не запустилось с понятной причиной.
   */
  loadBlocked() {
    if (!this.blocklistFile) return [];
    let text;
    try {
      text = readFileSync(this.blocklistFile, "utf8");
    } catch (e) {
      if (e?.code === "ENOENT") return [];
      throw new ConfigError(`стоп-лист ${this.blocklistFile}: ${e?.code ?? e?.message}`);
    }
    let list;
    try {
      list = text.trim() ? JSON.parse(text) : [];
    } catch {
      throw new ConfigError(`стоп-лист ${this.blocklistFile}: не JSON`);
    }
    if (!Array.isArray(list)) throw new ConfigError(`стоп-лист ${this.blocklistFile}: нужен JSON-массив`);
    const out = list.filter((b) => b && typeof b.key === "string" && b.key.length > 0 && b.key.length <= 64).slice(0, STORE.blocklistMax);
    this.stats.blocklistLoaded = out.length;
    return out;
  }

  /** Записать стоп-лист целиком: временный файл рядом и rename. */
  saveBlocked(list) {
    if (!this.blocklistFile) return;
    try {
      mkdirSync(dirname(this.blocklistFile), { recursive: true });
      const tmp = `${this.blocklistFile}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(list.slice(0, STORE.blocklistMax), null, 1)}\n`, { mode: 0o600 });
      renameSync(tmp, this.blocklistFile);
      this.stats.blocklistSaved++;
    } catch (e) {
      this.fail("blocklistErrors", e);
    }
  }

  /** Дописать запись журнала; больше предела — повернуть файл. */
  journal(entry) {
    if (!this.journalFile) return;
    const line = `${JSON.stringify(entry)}\n`;
    try {
      if (this.journalBytes === null) {
        mkdirSync(dirname(this.journalFile), { recursive: true });
        try {
          this.journalBytes = statSync(this.journalFile).size;
        } catch {
          this.journalBytes = 0;
        }
      }
      if (this.journalBytes + Buffer.byteLength(line) > this.journalMaxBytes && this.journalBytes > 0) {
        renameSync(this.journalFile, `${this.journalFile}.1`);
        this.journalBytes = 0;
        this.stats.journalRotated++;
      }
      appendFileSync(this.journalFile, line, { mode: 0o600 });
      this.journalBytes += Buffer.byteLength(line);
      this.stats.journalWritten++;
    } catch (e) {
      this.journalBytes = null;
      this.fail("journalErrors", e);
    }
  }

  status() {
    return { blocklistFile: !!this.blocklistFile, journalFile: !!this.journalFile, ...this.stats };
  }
}
