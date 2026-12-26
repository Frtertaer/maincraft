/**
 * Журнал донатов на диске (раунд 1 критика): ключи дедупликации и незакрытые донаты переживают перезапуск
 * show-сервиса. Без него вебхук, который посредник доставит повторно в окне подписи (300 с), после перезапуска
 * прошёл бы второй раз, а заказы из очереди пропали бы без следа.
 *
 * Файл — JSON Lines, права 0600, дописывается по записи на событие:
 *   {"k":"in","key":"webhook:42","at":<мс>,"ev":{…}}   платный донат принят (событие целиком: по нему донат
 *                                                       можно провести заново);
 *   {"k":"seen","key":"…","at":<мс>}                    ключ без события: чат, или донат после сжатия файла;
 *   {"k":"sent","key":"…","at":<мс>}                    заказ доната ушёл в плагин (исполнен ли — неизвестно до ack);
 *   {"k":"done","key":"…","at":<мс>,"status":"…"}       донат закрыт: executed, tribute, voted, cancelled,
 *                                                       overlay_only.
 * При старте (load) файл читается целиком: ключи моложе retentionSec (сутки — с запасом к окну подписи и к
 * повторам DonationAlerts после переподключения) и незакрытые донаты; затем файл сжимается — временный файл и
 * rename, полузаписанного файла не бывает: остаются ключи без событий и незакрытые донаты. Так текст доната
 * лежит на диске, только пока донат не закрыт (и до следующего сжатия). Во время работы файл сжимается, когда
 * вырос вдвое против последнего сжатия (и не меньше maxBytes).
 *
 * Строка, оборванная падением процесса посреди записи, пропускается (счётчик corrupt). Нечитаемый файл —
 * ConfigError при старте: шоу, которое молча забыло ключи дедупликации, может дважды исполнить платный донат.
 * Ошибка записи во время шоу его не останавливает (как у moderation-store.js): строка в лог и счётчик, а следующая
 * запись сначала переписывает файл из памяти — пропущенное в нём снова есть.
 */
import { readFileSync, appendFileSync } from "node:fs";
import { SOURCES, PAID_TYPES } from "../../chaos-director/src/events.js";
import { ConfigError } from "./config.js";
import { replaceFile } from "./files.js";

export const LEDGER = Object.freeze({ retentionSec: 86_400, maxKeys: 100_000, maxBytes: 4 * 1024 * 1024 });

/** Поля события, которые нужны, чтобы провести донат заново (normalize из chaos-director/src/events.js). */
const EV_FIELDS = ["source", "id", "type", "user", "amount", "currency", "value", "message", "ts"];

function pickEvent(ev) {
  const out = {};
  for (const k of EV_FIELDS) if (ev[k] !== undefined) out[k] = ev[k];
  return out;
}

/** Событие из файла годится, чтобы провести донат заново: такое пишет accepted; правленое руками — может и нет. */
function isEvent(ev) {
  if (!ev || typeof ev !== "object") return false;
  const strings = ["id", "user", "currency", "message"].every((k) => typeof ev[k] === "string");
  return strings && ["amount", "value", "ts"].every((k) => Number.isFinite(ev[k])) && SOURCES.includes(ev.source) && PAID_TYPES.includes(ev.type);
}

export class DonationLedger {
  /**
   * @param {object} o
   * @param {string} o.file путь к файлу
   * @param {number} [o.retentionSec] сколько помнить ключи дедупликации
   * @param {number} [o.maxKeys]
   * @param {number} [o.maxBytes] не сжимать файл меньше этого размера
   * @param {() => number} [o.now] мс
   * @param {(line: string) => void} [o.log]
   */
  constructor({ file, retentionSec = LEDGER.retentionSec, maxKeys = LEDGER.maxKeys, maxBytes = LEDGER.maxBytes, now = () => Date.now(), log = () => {} }) {
    if (!file) throw new Error("DonationLedger: нужен file");
    this.file = file;
    this.retentionMs = retentionSec * 1000;
    this.maxKeys = maxKeys;
    this.maxBytes = maxBytes;
    this.now = now;
    this.log = log;
    this.seen = new Map(); // ключ → мс приёма (порядок — порядок приёма)
    this.pending = new Map(); // ключ → {at, ev, sent}
    this.bytes = 0;
    this.compactedBytes = 0;
    this.behind = false; // запись не удалась: в памяти больше, чем в файле, а он мог кончиться обрывком строки
    this.lastError = null;
    this.stats = { loadedKeys: 0, loadedPending: 0, corrupt: 0, written: 0, compactions: 0, errors: 0 };
  }

  fail(e) {
    this.stats.errors++;
    const msg = `журнал донатов: ${e?.code ?? e?.message ?? "ошибка"}`;
    if (msg !== this.lastError) this.log(msg);
    this.lastError = msg;
  }

  /**
   * Прочитать файл, забыть старое, сжать. Зовётся один раз, до первой записи.
   * @returns {{seen: string[], pending: {key: string, at: number, ev: object, sent: boolean}[]}}
   */
  load() {
    let text = "";
    try {
      text = readFileSync(this.file, "utf8");
    } catch (e) {
      if (e?.code !== "ENOENT") throw new ConfigError(`журнал донатов ${this.file}: ${e?.code ?? e?.message}`);
    }
    for (const line of text.split("\n")) {
      if (!line) continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        this.stats.corrupt++;
        continue;
      }
      if (!r || typeof r.key !== "string" || !r.key || r.key.length > 200 || !Number.isFinite(r.at)) {
        this.stats.corrupt++;
        continue;
      }
      switch (r.k) {
        case "in":
          this.remember(r.key, r.at);
          if (isEvent(r.ev)) this.pending.set(r.key, { at: r.at, ev: r.ev, sent: false });
          else this.stats.corrupt++; // ключ помним: повтор этого доната — всё равно повтор
          break;
        case "seen":
          if (!this.seen.has(r.key)) this.seen.set(r.key, r.at);
          break;
        case "sent": {
          const p = this.pending.get(r.key);
          if (p) p.sent = true;
          break;
        }
        case "done":
          this.pending.delete(r.key);
          break;
        default:
          this.stats.corrupt++;
      }
    }
    this.prune();
    this.stats.loadedKeys = this.seen.size;
    this.stats.loadedPending = this.pending.size;
    this.compact();
    return { seen: [...this.seen.keys()], pending: [...this.pending].map(([key, p]) => ({ key, ...p })) };
  }

  /** Запомнить ключ последним: порядок ключей — порядок приёма. */
  remember(key, at) {
    this.seen.delete(key);
    this.seen.set(key, at);
  }

  /** Забыть ключи старше retention (незакрытые донаты — помнить всегда) и сверх maxKeys (старые первыми). */
  prune() {
    const old = this.now() - this.retentionMs;
    for (const [key, at] of this.seen) {
      if (this.seen.size <= this.maxKeys && at >= old) break; // дальше — моложе
      if (!this.pending.has(key)) this.seen.delete(key);
    }
  }

  /** Переписать файл: ключи без событий и незакрытые донаты. false — не удалось. */
  compact() {
    const lines = [];
    for (const [key, at] of this.seen) if (!this.pending.has(key)) lines.push(JSON.stringify({ k: "seen", key, at }));
    for (const [key, p] of this.pending) {
      lines.push(JSON.stringify({ k: "in", key, at: p.at, ev: p.ev }));
      if (p.sent) lines.push(JSON.stringify({ k: "sent", key, at: p.at }));
    }
    const body = lines.length ? `${lines.join("\n")}\n` : "";
    try {
      replaceFile(this.file, body);
      this.bytes = Buffer.byteLength(body);
      this.compactedBytes = this.bytes;
      this.behind = false;
      this.stats.compactions++;
      return true;
    } catch (e) {
      this.behind = true;
      this.fail(e);
      return false;
    }
  }

  append(rec) {
    if (this.behind && this.compact()) return;
    const line = `${this.behind ? "\n" : ""}${JSON.stringify(rec)}\n`;
    try {
      appendFileSync(this.file, line, { mode: 0o600 });
      this.bytes += Buffer.byteLength(line);
      this.stats.written++;
    } catch (e) {
      this.behind = true;
      this.fail(e);
    }
    if (this.bytes > Math.max(this.maxBytes, 2 * this.compactedBytes)) {
      this.prune();
      this.compact();
    }
  }

  /**
   * Событие принято шиной.
   * @param {string} key source:id
   * @param {object|null} ev платный донат (его можно провести заново) или null (чат: только ключ)
   */
  accepted(key, ev) {
    const at = this.now();
    this.remember(key, at);
    if (ev) {
      const e = pickEvent(ev);
      this.pending.set(key, { at, ev: e, sent: false });
      this.append({ k: "in", key, at, ev: e });
    } else {
      this.append({ k: "seen", key, at });
    }
    if (this.seen.size > this.maxKeys) this.prune();
  }

  /** Заказ доната ушёл в плагин: после перезапуска его не повторять (мог исполниться). */
  sent(key) {
    const p = this.pending.get(key);
    if (!p || p.sent) return;
    p.sent = true;
    this.append({ k: "sent", key, at: this.now() });
  }

  /** Донат закрыт. */
  done(key, status) {
    if (!this.pending.delete(key)) return;
    this.append({ k: "done", key, at: this.now(), status });
  }

  status() {
    return { file: true, keys: this.seen.size, pending: this.pending.size, bytes: this.bytes, ...this.stats };
  }
}
