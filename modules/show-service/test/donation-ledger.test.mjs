import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, statSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DonationLedger, LEDGER } from "../src/donation-ledger.js";
import { ConfigError } from "../src/config.js";

const ev = (id, message = "!насмешка привет") => ({ source: "webhook", id, type: "donation", user: "Вася", amount: 100, currency: "RUB", value: 100, message, ts: 1_800_000_000_000, raw: { лишнее: true } });
const lines = (file) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "maincraft-ledger-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("журнал донатов: принятые ключи и незакрытые донаты переживают перезапуск; закрытые — только ключом; файл 0600", () =>
  withDir((dir) => {
    let clock = 1_000_000;
    const file = join(dir, "state", "donations.jsonl");
    const a = new DonationLedger({ file, now: () => clock });
    assert.deepEqual(a.load(), { seen: [], pending: [] }, "нет файла — пустой журнал");
    a.accepted("webhook:1", ev("1"));
    a.accepted("webhook:2", ev("2"));
    a.accepted("webhook:3", ev("3"));
    a.accepted("chat:9", null);
    clock += 1000;
    a.sent("webhook:2");
    a.sent("webhook:2"); // повтор попытки — одна строка
    a.done("webhook:1", "executed");
    a.done("webhook:1", "executed"); // уже закрыт — ничего
    assert.equal(statSync(file).mode & 0o777, 0o600, "журнал — только владельцу");
    assert.deepEqual(
      lines(file).map((r) => [r.k, r.key]),
      [
        ["in", "webhook:1"],
        ["in", "webhook:2"],
        ["in", "webhook:3"],
        ["seen", "chat:9"],
        ["sent", "webhook:2"],
        ["done", "webhook:1"],
      ],
    );
    assert.equal(lines(file)[0].ev.raw, undefined, "в журнал — только поля события, нужные для проведения");
    assert.equal(lines(file).at(-1).status, "executed");

    const b = new DonationLedger({ file, now: () => clock });
    const got = b.load();
    assert.deepEqual(got.seen, ["webhook:1", "webhook:2", "webhook:3", "chat:9"]);
    assert.deepEqual(
      got.pending.map((p) => [p.key, p.sent, p.ev.message]),
      [
        ["webhook:2", true, "!насмешка привет"],
        ["webhook:3", false, "!насмешка привет"],
      ],
    );
    assert.equal(got.pending[0].at, 1_000_000, "время приёма — с первой записи");
    // после загрузки файл сжат: закрытый донат — только ключом, без текста
    const after = lines(file);
    assert.deepEqual(
      after.map((r) => [r.k, r.key]),
      [
        ["seen", "webhook:1"],
        ["seen", "chat:9"],
        ["in", "webhook:2"],
        ["sent", "webhook:2"],
        ["in", "webhook:3"],
      ],
    );
    assert.ok(!JSON.stringify(after[0]).includes("насмешка"), "текст закрытого доната с диска ушёл");
    assert.equal(statSync(file).mode & 0o777, 0o600, "после сжатия — тоже 0600");
    assert.equal(b.status().loadedPending, 2);
    assert.equal(b.status().compactions, 1);
  }));

test("журнал донатов: строка, оборванная падением, пропускается; ключи старше суток забываются, незакрытые донаты — нет", () =>
  withDir((dir) => {
    let clock = 1_000_000;
    const file = join(dir, "donations.jsonl");
    const a = new DonationLedger({ file, now: () => clock, retentionSec: 3600 });
    a.load();
    a.accepted("webhook:old", ev("old"));
    a.done("webhook:old", "tribute");
    a.accepted("webhook:open", ev("open"));
    clock += 2 * 3600 * 1000;
    a.accepted("webhook:new", ev("new"));
    a.done("webhook:new", "executed");
    appendFileSync(file, '{"k":"in","key":"webhook:half","at":12,"ev":{"sou'); // процесс упал посреди записи
    appendFileSync(file, "\n");
    appendFileSync(file, '{"k":"what","key":"x","at":1}\n{"k":"seen","at":1}\n');
    const b = new DonationLedger({ file, now: () => clock, retentionSec: 3600 });
    const got = b.load();
    assert.deepEqual(got.seen.sort(), ["webhook:new", "webhook:open"], "старый закрытый ключ забыт, незакрытый — помнится");
    assert.deepEqual(
      got.pending.map((p) => p.key),
      ["webhook:open"],
    );
    assert.equal(b.status().corrupt, 3, "битые строки посчитаны и пропущены");
  }));

test("журнал донатов: испорченное событие (правка руками) — не проводится, но его повтор остаётся повтором", () =>
  withDir((dir) => {
    const file = join(dir, "donations.jsonl");
    const good = ev("ok");
    const broken = [null, "текст", { ...good, message: 5 }, { ...good, value: null }, { ...good, source: "нет такого" }, { ...good, type: "chat" }, { ...good, user: undefined }];
    const records = [good, ...broken].map((e, i) => ({ k: "in", key: `webhook:${i}`, at: 1000, ev: e }));
    writeFileSync(file, records.map((r) => JSON.stringify(r) + "\n").join(""));
    const ledger = new DonationLedger({ file, now: () => 1000 });
    const { seen, pending } = ledger.load();
    assert.deepEqual(
      pending.map((p) => p.key),
      ["webhook:0"],
    );
    assert.equal(seen.length, records.length);
    assert.equal(ledger.status().corrupt, broken.length);
  }));

test("журнал донатов: растёт — сжимается сам; ключей больше maxKeys — старые забываются", () =>
  withDir((dir) => {
    let clock = 1_000_000;
    const file = join(dir, "donations.jsonl");
    const a = new DonationLedger({ file, now: () => clock, maxBytes: 2000, maxKeys: 30 });
    a.load();
    for (let i = 0; i < 200; i++) {
      clock += 10;
      a.accepted(`webhook:${i}`, ev(String(i), "x".repeat(40)));
      a.done(`webhook:${i}`, "executed");
    }
    assert.ok(a.status().compactions >= 3, `сжатий: ${a.status().compactions}`);
    assert.ok(statSync(file).size < 6000, `файл: ${statSync(file).size} байт`);
    const b = new DonationLedger({ file, now: () => clock, maxKeys: 30 });
    const got = b.load();
    assert.equal(got.seen.length, 30);
    assert.equal(got.seen.at(-1), "webhook:199", "свежие ключи на месте");
    assert.equal(got.pending.length, 0);
  }));

test("журнал донатов: нечитаемый файл — ConfigError при старте; ошибка записи во время шоу — счётчик, не падение", () =>
  withDir((dir) => {
    const asDir = join(dir, "это-каталог");
    mkdirSync(asDir);
    assert.throws(() => new DonationLedger({ file: asDir }).load(), (e) => e instanceof ConfigError && /журнал донатов/.test(e.message));
    assert.throws(() => new DonationLedger({}), /нужен file/);

    const logs = [];
    const file = join(dir, "donations.jsonl");
    writeFileSync(file, "");
    const a = new DonationLedger({ file, log: (l) => logs.push(l) });
    a.load();
    rmSync(file);
    mkdirSync(file); // путь стал каталогом: запись не удастся
    a.accepted("webhook:1", ev("1"));
    a.accepted("webhook:2", ev("2"));
    assert.equal(a.status().errors, 3, "запись; переписать файл и ещё раз запись");
    assert.equal(logs.length, 1, "одна и та же ошибка — одна строка в логе");
    assert.match(logs[0], /журнал донатов: EISDIR/);
    assert.equal(a.status().pending, 2, "в памяти донаты учтены");

    // место на диске кончилось посреди строки, а потом появилось: файл снова знает всё
    rmSync(file, { recursive: true });
    writeFileSync(file, '{"k":"in","key":"webhook:2","a');
    a.done("webhook:1", "executed");
    a.accepted("webhook:3", ev("3"));
    const back = new DonationLedger({ file }).load();
    assert.deepEqual(back.seen, ["webhook:1", "webhook:2", "webhook:3"]);
    assert.deepEqual(
      back.pending.map((p) => p.key),
      ["webhook:2", "webhook:3"],
    );

    // на весь файл места нет, на одну запись — есть: она начинается с новой строки
    const tight = new DonationLedger({ file });
    mkdirSync(`${file}.tmp-${process.pid}`); // временный файл не создать
    tight.load();
    appendFileSync(file, '{"k":"in","key":"webhook:4","a');
    tight.accepted("webhook:5", ev("5"));
    rmSync(`${file}.tmp-${process.pid}`, { recursive: true });
    assert.deepEqual(new DonationLedger({ file }).load().seen, ["webhook:1", "webhook:2", "webhook:3", "webhook:5"]);
    assert.equal(LEDGER.retentionSec, 86_400);
  }));
