/**
 * Запуск бинарника паритета (rust/crates/parity) из тестов scripts/test/rust-parity*.test.mjs.
 *
 *   cd rust && cargo build -p maincraft-parity
 *
 * Без собранного бинарника тесты пропускаются (у кого нет Rust); в CI задание rust ставит REQUIRE_RUST_PARITY=1,
 * и тогда отсутствие бинарника — провал. Свой бинарник — MAINCRAFT_PARITY_BIN.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BIN = process.env.MAINCRAFT_PARITY_BIN || join(ROOT, "rust/target/debug/maincraft-parity");
/** Сам show-сервис на Rust: для тестов командной строки и живых проверок. */
export const SHOW_BIN = process.env.SHOW_SERVICE_BIN || join(ROOT, "rust/target/debug/maincraft-show");
const REQUIRED = process.env.REQUIRE_RUST_PARITY === "1";

const missing = (bin, crate) => (!existsSync(bin) && !REQUIRED ? `нет ${bin}: cd rust && cargo build -p ${crate}` : false);
/** Причина пропуска для node:test или false. */
export const skip = missing(BIN, "maincraft-parity");
export const skipShow = missing(SHOW_BIN, "maincraft-show");

/** Строки на вход бинарнику в режиме mode → строки ответа. */
export function rust(mode, lines) {
  const r = spawnSync(BIN, [mode], { input: lines.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 30 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`maincraft-parity ${mode}: код ${r.status}\n${r.stderr}`);
  const out = r.stdout.split("\n");
  if (out.at(-1) === "") out.pop();
  assert.equal(out.length, lines.length, `${mode}: ответов столько же, сколько входов`);
  return out;
}

/** То же для JSON: значения на вход, значения на выходе. */
export const rustJson = (mode, inputs) => rust(mode, inputs.map((x) => JSON.stringify(x))).map((x) => JSON.parse(x));
