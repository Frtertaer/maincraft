import { test } from "node:test";
import assert from "node:assert/strict";
import { maskSource, analyzeFile } from "../gen-code-map.mjs";

test("маскирует строки, комментарии, шаблоны и регулярки, сохраняя переводы строк", () => {
  const src = [
    'const a = "x { y";  // } комментарий',
    "const b = `t ${ c({ d: 1 }) } {`;",
    "const r = /[}{]+/g; /* { */",
    "const div = n / 2 / 3;",
  ].join("\n");
  const masked = maskSource(src);
  assert.equal(masked.length, src.length);
  assert.equal(masked.split("\n").length, src.split("\n").length);
  // Скобки внутри строк, комментариев и регулярок исчезли, код в ${} остался.
  assert.ok(!masked.split("\n")[0].includes("{"));
  assert.match(masked.split("\n")[1], /c\(\{ d: 1 \}\)/);
  assert.ok(!masked.split("\n")[2].includes("}"));
  assert.match(masked.split("\n")[3], /n \/ 2 \/ 3/);
});

test("находит функции, стрелки, методы классов и объектов с диапазонами строк", () => {
  const src = [
    "import { helper } from './h.js'", // 1
    "export async function alpha(x) {", // 2
    "  return beta(x) + helper(x)", // 3
    "}", // 4
    "const beta = (y) => {", // 5
    "  return y * 2", // 6
    "}", // 7
    "const gamma = (z) => z + 1", // 8
    "class Box {", // 9
    "  open(n: number): number {", // 10
    "    return this.close(n)", // 11
    "  }", // 12
    "  close(n) { return gamma(n) }", // 13
    "}", // 14
    "const api = {", // 15
    "  emit(type) {", // 16
    "    return alpha(type)", // 17
    "  },", // 18
    "}", // 19
  ].join("\n");
  const { fns, imports } = analyzeFile(src);
  const by = Object.fromEntries(fns.map((f) => [f.name, f]));
  assert.deepEqual([by.alpha.start, by.alpha.end], [2, 4]);
  assert.deepEqual([by.beta.start, by.beta.end], [5, 7]);
  assert.deepEqual([by.gamma.start, by.gamma.end], [8, 8]);
  assert.deepEqual([by["Box.open"].start, by["Box.open"].end], [10, 12]);
  assert.deepEqual([by["Box.close"].start, by["Box.close"].end], [13, 13]);
  assert.deepEqual([by.emit.start, by.emit.end], [16, 18]);
  assert.ok(by.alpha.calls.has("beta") && by.alpha.calls.has("helper"));
  assert.ok(by["Box.open"].calls.has(".close"));
  assert.ok(by["Box.close"].calls.has("gamma"));
  assert.equal(imports.get("helper").spec, "./h.js");
});

test("апостроф в JSX-тексте не ломает разбор", () => {
  const src = ["export function View() {", "  return <p>It's {count} items</p>", "}", "function after() { return 1 }"].join("\n");
  const { fns } = analyzeFile(src, { jsx: true });
  const names = fns.map((f) => `${f.name}:${f.start}-${f.end}`);
  assert.deepEqual(names, ["View:1-3", "after:4-4"]);
});
