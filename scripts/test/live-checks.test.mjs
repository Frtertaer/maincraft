// Общее живых прогонов: checks.mjs (строка проверки и аннотация провала для GitHub Actions), within из paper-it.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatCheck, errorAnnotation, printCheck, logTailAnnotation } from "../../server-pack/scripts/checks.mjs";
import { within } from "../../server-pack/scripts/paper-it.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("within: значение вовремя, null — не дождались, ошибка — ошибкой; таймер не держит процесс после прогона", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const before = timers();
  assert.equal(await within(Promise.resolve("готово"), 60_000), "готово");
  await assert.rejects(within(Promise.reject(new Error("упал")), 60_000), /упал/);
  assert.equal(await within(new Promise(() => {}), 20), null);
  assert.equal(timers(), before, "минутные таймеры сняты");
});

test("строка проверки: ok без подробностей, FAIL с подробностями строкой или JSON", () => {
  assert.equal(formatCheck("цепочка", true, { a: 1 }), "ok   цепочка");
  assert.equal(formatCheck("цепочка", false), "FAIL цепочка");
  assert.equal(formatCheck("цепочка", false, "нет связи"), "FAIL цепочка — нет связи");
  assert.equal(formatCheck("рывки", false, { lunges: 0 }), 'FAIL рывки — {"lunges":0}');
});

test("аннотация: экранирование команд GitHub Actions и обрезка длинных подробностей", () => {
  const a = errorAnnotation("director-alien, сид 1: фаза", "ветка: 50%", "строка 1\nстрока 2\r");
  assert.equal(a, "::error title=director-alien%2C сид 1%3A фаза::ветка: 50%25 — строка 1%0Aстрока 2%0D");
  const long = errorAnnotation("t", "n", "x".repeat(5000));
  assert.ok(long.length < 2100 && long.endsWith("…"), `длина ${long.length}`);
});

test("печать: провал в GitHub Actions — строка и аннотация; вне CI и при успехе — только строка", () => {
  const lines = [];
  const log = (l) => lines.push(l);
  printCheck("paper-it", "мост", false, "закрыт", { env: { GITHUB_ACTIONS: "true" }, log });
  printCheck("paper-it", "мост", true, undefined, { env: { GITHUB_ACTIONS: "true" }, log });
  printCheck("paper-it", "мост", false, "закрыт", { env: {}, log });
  assert.deepEqual(lines, ["FAIL мост — закрыт", "::error title=paper-it::мост — закрыт", "ok   мост", "FAIL мост — закрыт"]);
});

test("хвост журнала аннотацией: последние строки без цветов ANSI, длинные строки и весь текст обрезаны, экранирование", () => {
  const text = `${Array.from({ length: 50 }, (_, i) => `строка ${i}`).join("\n")}\n\u001b[31mкрасная\u001b[0m 100%\r\n\n\n`;
  const a = logTailAnnotation("install.log: хвост", text, { lines: 3 });
  assert.equal(a, "::error title=install.log%3A хвост::строка 48%0Aстрока 49%0Aкрасная 100%25");
  assert.match(logTailAnnotation("t", "x".repeat(500), { width: 10 }), /::xxxxxxxxxx…$/);
  const big = logTailAnnotation("t", Array.from({ length: 40 }, () => "y".repeat(299)).join("\n"), { max: 1000 });
  assert.ok(big.length < 1100 && big.includes("::…"), `длина ${big.length}`);
  assert.equal(logTailAnnotation("t", "\n\n"), "::error title=t::(журнал пуст)");
});

test("scripts/ci-log-tail.mjs: журналы из каталогов и файлов, свежие первыми, не больше --max; без журналов — код 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-log-tail-"));
  try {
    mkdirSync(join(dir, "logs/deep"), { recursive: true });
    writeFileSync(join(dir, "logs/deep/old.log"), "старый\n");
    writeFileSync(join(dir, "logs/new.log"), "сборка: ошибка\n");
    writeFileSync(join(dir, "logs/notes.txt"), "не журнал\n");
    writeFileSync(join(dir, "single.log"), "отдельный\n");
    const t = Date.now() / 1000;
    utimesSync(join(dir, "logs/deep/old.log"), t - 300, t - 300);
    utimesSync(join(dir, "single.log"), t - 100, t - 100);
    const run = (...args) => spawnSync(process.execPath, [join(ROOT, "scripts/ci-log-tail.mjs"), ...args], { encoding: "utf8" });
    let r = run(join(dir, "logs"), join(dir, "single.log"), join(dir, "нет"));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), [
      "::error title=new.log%3A последние строки::сборка: ошибка",
      "::error title=single.log%3A последние строки::отдельный",
      "::error title=deep/old.log%3A последние строки::старый",
    ]);
    r = run("--max", "1", join(dir, "logs"));
    assert.equal(r.stdout.trim().split("\n").length, 1);
    r = run(join(dir, "нет"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    r = run("--bogus");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /неизвестный параметр: --bogus/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
