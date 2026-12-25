#!/usr/bin/env node
/**
 * Скорость фильтра текстов: JS и Rust на одних и тех же текстах (корпус, образцы каждого правила и обходы).
 *
 *   cd rust && cargo build --release -p maincraft-parity && cd ..
 *   MAINCRAFT_PARITY_BIN=rust/target/release/maincraft-parity node scripts/rust-parity/scan-bench.mjs [--json файл]
 *
 * Обе стороны сперва проходят все тексты для прогрева, потом замеряют каждый по одному разу.
 */
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { performance } from "node:perf_hooks";
import { Rng } from "../../modules/core/src/rng.js";
import { summarize } from "../../modules/core/src/stats.js";
import { scan } from "../../modules/moderation/src/check.js";
import { rustJson, skip } from "./binary.mjs";
import { genTexts } from "./moderation-driver.mjs";

if (skip) throw new Error(skip);
const texts = genTexts(new Rng("bench:scan"), 3);
const time = (t) => {
  const at = performance.now();
  scan(t);
  return performance.now() - at;
};
texts.forEach(time);
const summary = (ms) => {
  const s = summarize(ms);
  return Object.fromEntries(["p50", "p99", "max", "mean"].map((k) => [k, +s[k].toFixed(4)]));
};
const js = summary(texts.map(time));
const rs = summary(rustJson("scan-time", [texts])[0].map((ns) => ns / 1e6));
const out = { texts: texts.length, chars: texts.reduce((n, t) => n + t.length, 0), unit: "мс на текст", js, rust: rs, node: process.version, cpu: cpus()[0]?.model };
console.log(JSON.stringify(out, null, 2));
const at = process.argv.indexOf("--json");
if (at > 0) writeFileSync(process.argv[at + 1], `${JSON.stringify(out, null, 2)}\n`);
