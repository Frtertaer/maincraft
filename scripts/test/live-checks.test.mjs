// server-pack/scripts/checks.mjs: строка проверки живых прогонов и аннотация провала для GitHub Actions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCheck, errorAnnotation, printCheck } from "../../server-pack/scripts/checks.mjs";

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
