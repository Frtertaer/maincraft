/**
 * Входы и эталон для проверки паритета файлов сервиса (M17): журнал донатов, стоп-лист и журнал модерации. Один и тот же
 * сценарий — записи, перезапуски, испорченные файлы, поломки диска — выполняют модули modules/show-service/src и
 * rust/crates/show (maincraft-parity files), у каждого свой каталог. Сравнивается содержимое файлов после каждой операции.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalize } from "../../modules/chaos-director/src/events.js";
import { DonationLedger } from "../../modules/show-service/src/donation-ledger.js";
import { ModerationStore } from "../../modules/show-service/src/moderation-store.js";

const FILES = ["ledger.jsonl", "blocklist.json", "journal.jsonl", "journal.jsonl.1"];
const STRINGS = ["", "привет", "Кот Ёж", 'кавычки " и \\ черта', "строка\nещё\tтаб", "😀🎮", "\u2028разделитель", "x".repeat(150), "<b>&amp;</b>", "\u0001"];
/** Строки, которых сам сервис не пишет: обрыв записи, правка руками, чужая версия. */
const DAMAGE = [
  '{"k":"in","key":"webhook:обрыв","at":17900000',
  '{"k":"done","key":"',
  "мусор\n",
  "\n\n",
  "null\n[1]\n5\n",
  '{"k":"seen","key":"","at":1}\n',
  '{"k":"seen","key":5,"at":1}\n',
  '{"k":"seen","key":"webhook:без-времени"}\n',
  '{"k":"seen","key":"webhook:время-строкой","at":"1790000000000"}\n',
  `{"k":"seen","key":"${"д".repeat(201)}","at":1790000000000}\n`,
  `{"k":"seen","key":"${"д".repeat(200)}","at":1790000000000}\n`,
  '{"k":"новое","key":"webhook:1","at":1790000000000}\n',
  '{"key":"webhook:1","at":1790000000000}\n',
  '{"k":"in","key":"webhook:испорчен","at":1790000000000,"ev":{"id":"испорчен"}}\n',
  '{"k":"in","key":"webhook:испорчен-2","at":1790000000000,"ev":null}\n',
  '{"k":"in","key":"webhook:сумма","at":1790000000000,"ev":{"source":"webhook","id":"сумма","type":"donation","user":"a","amount":"5","currency":"RUB","value":5,"message":"","ts":1}}\n',
  '{"k":"in","key":"webhook:чужой","at":1790000000000,"ev":{"source":"нет","id":"чужой","type":"donation","user":"a","amount":5,"currency":"RUB","value":5,"message":"","ts":1}}\n',
  '{"k":"in","key":"webhook:чат","at":1790000000000,"ev":{"source":"webhook","id":"чат","type":"chat","user":"a","amount":5,"currency":"RUB","value":5,"message":"","ts":1}}\n',
  '{"k":"in","key":"webhook:годен","at":1790000000000,"ev":{"source":"boosty","id":"годен","type":"sub","user":"a","amount":5.5,"currency":"RUB","value":5.5,"message":"м","ts":1}}\n',
  '{"k":"sent","key":"webhook:никто","at":1790000000000}\n{"k":"done","key":"webhook:никто","at":1790000000000,"status":"executed"}\n',
];
const BLOCKLISTS = [
  "",
  " \n\t ",
  "[]",
  "{}",
  "null",
  "[1, ",
  '[{"key":"вася","name":"Вася","at":1790000000000,"by":"operator:x","reason":null}]',
  '[{"key":"по-руками"}]',
  `[null, 5, "x", {"key":""}, {"key":5}, {"key":"${"д".repeat(65)}"}, {"key":"${"д".repeat(64)}","name":"Д","at":1,"by":"file","reason":"грубит"}]`,
];

const at0 = 1_790_000_000_000;

/** Случайный сценарий: несколько запусков подряд, между ними файлы портят, во время работы диск ломается и чинится. */
export function genFilesTrace(rng) {
  const limits = { retentionSec: rng.pick([60, 3600]), maxKeys: rng.pick([3, 12, 1000]), maxBytes: rng.pick([400, 2000, 100_000]), journalMaxBytes: rng.pick([200, 1500, 100_000]) };
  let now = at0;
  let id = 0;
  const keys = ["webhook:нет"];
  const donation = () => {
    const source = rng.pick(["webhook", "boosty", "sim", "donationalerts"]);
    const repeat = rng.chance(0.05) && id > 0;
    const ev = normalize({ id: `n${repeat ? rng.int(1, id) : ++id}`, source, type: rng.pick(["donation", "donation", "sub"]), user: rng.pick(STRINGS), amount: rng.pick([1, 50, 333.33, 0.01, 1e7]), currency: rng.pick(["RUB", "USD", "KZT"]), message: rng.pick(STRINGS), ts: now - rng.int(0, 5000) });
    keys.push(`${source}:${ev.id}`);
    return ev;
  };
  const recent = () => rng.pick(keys.slice(-8));
  const blocked = () => ({ key: `донатер${rng.int(1, 9)}`, name: rng.pick([...STRINGS, null]), at: now, by: rng.pick(["operator:x", "auto"]), reason: rng.pick([null, "hate", 'с "кавычками"']) });
  const entry = () => ({ seq: id, at: now, id: recent(), donor: rng.pick(STRINGS), categories: rng.pick([[], ["hate", "pii"]]), reason: null, text: rng.pick(STRINGS), confidence: rng.pick([0.93, 1, 1e-7]) });
  const write = () => {
    now += rng.pick([1, 250, 5000, 40_000]);
    const k = rng.int(0, 99);
    if (k < 40) return { op: "in", now, ev: donation() };
    if (k < 55) return { op: "sent", now, key: recent() };
    if (k < 78) return { op: "done", now, key: recent(), status: rng.pick(["executed", "tribute"]) };
    if (k < 92) return { op: "journal", entry: entry() };
    return { op: "block", list: Array.from({ length: rng.int(0, 4) }, blocked) };
  };
  const writes = (n) => Array.from({ length: n }, write);
  const breakage = () => rng.pick([{ op: "gone" }, { op: "dir", file: "ledger.jsonl" }, { op: "dir", file: "journal.jsonl" }, { op: "dir", file: "blocklist.json" }]);
  const run = () => {
    now += rng.pick([1000, 30_000, 120_000]);
    const damage = rng.chance(0.6) ? [{ op: "tail", file: "ledger.jsonl", text: rng.pick(DAMAGE) }] : [];
    if (rng.chance(0.2)) damage.push({ op: "tail", file: "ledger.jsonl", text: DAMAGE.join("") });
    const list = rng.chance(0.5) ? [{ op: "put", file: "blocklist.json", text: rng.pick(BLOCKLISTS) }] : [];
    // запуск на сломанном диске; потом всё чинится, и стоп-лист снова читается
    const refused = rng.chance(0.25) ? [breakage(), { op: "open", now }, { op: "fix" }] : [];
    const broken = rng.chance(0.4) ? [breakage(), ...writes(rng.int(1, 6)), { op: "fix" }, ...writes(rng.int(1, 6))] : [];
    return [...damage, ...list, { op: "open", now }, ...refused, { op: "put", file: "blocklist.json", text: "[]" }, { op: "open", now }, ...writes(rng.int(5, 40)), ...broken];
  };
  return { limits, ops: Array.from({ length: rng.int(2, 4) }, run).flat() };
}

/** Выполнить сценарий в каталоге dir: ответ, сводки и файлы на каждую операцию. */
export function runFilesJs({ dir, limits, ops }, log) {
  const state = join(dir, "state");
  const path = (name) => join(state, name);
  let now = 0;
  let ledger = null;
  let store = new ModerationStore();
  const open = () => {
    store = new ModerationStore({ blocklistFile: path("blocklist.json"), journalFile: path("journal.jsonl"), journalMaxBytes: limits.journalMaxBytes, log });
    ledger = null;
    try {
      // как их читает хост: недостающие поля записи стоп-листа — по умолчанию
      const blocked = store.loadBlocked().map(({ key, name, at, by, reason }) => ({ key, name: name ?? null, at: at ?? 0, by: by ?? "file", reason: reason ?? null }));
      const next = new DonationLedger({ file: path("ledger.jsonl"), retentionSec: limits.retentionSec, maxKeys: limits.maxKeys, maxBytes: limits.maxBytes, now: () => now, log });
      const { seen, pending } = next.load();
      ledger = next;
      return { blocked, seen, pending: pending.map(({ at, ev, sent }) => ({ at, ev, sent })) };
    } catch (e) {
      return { error: e.message };
    }
  };
  const run = {
    open,
    in: ({ ev }) => ledger.accepted(`${ev.source}:${ev.id}`, ev),
    sent: ({ key }) => ledger.sent(key),
    done: ({ key, status }) => ledger.done(key, status),
    block: ({ list }) => store.saveBlocked(list),
    journal: ({ entry }) => store.journal(entry),
    put: ({ file, text }) => writeFileSync(path(file), text),
    tail: ({ file, text }) => appendFileSync(path(file), text),
    dir: ({ file }) => {
      rmSync(path(file), { recursive: true, force: true });
      mkdirSync(join(path(file), "занято"), { recursive: true });
    },
    gone: () => {
      rmSync(state, { recursive: true, force: true });
      writeFileSync(state, "");
    },
    fix: () => {
      rmSync(state, { recursive: true, force: true });
      mkdirSync(state);
    },
  };
  const content = (name) => {
    try {
      return readFileSync(path(name), "utf8");
    } catch {
      return null;
    }
  };
  return ops.map((op) => {
    now = op.now ?? now;
    const reply = run[op.op](op) ?? null;
    return { reply, ledger: ledger?.status() ?? null, store: store.status(), files: FILES.map(content) };
  });
}
