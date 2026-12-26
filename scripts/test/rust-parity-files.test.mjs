/**
 * Паритет файлов show-сервиса Rust ↔ JS (M17): журнал донатов, стоп-лист, журнал модерации. Те же операции — те же байты
 * на диске, те же сводки, причины отказа и строки лога, в том числе с испорченными файлами и сломанным диском.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity-files.test.mjs
 *
 * RUST_PARITY_TRACES — сколько сценариев (по умолчанию 100).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Rng } from "../../modules/core/src/rng.js";
import { rustLogged, skip } from "../rust-parity/binary.mjs";
import { genFilesTrace, runFilesJs } from "../rust-parity/files-driver.mjs";

const TRACES = Number(process.env.RUST_PARITY_TRACES || 100);

/** Сценарии в одном запуске бинарника: ответы на тысячу не поместились бы в строку. */
const BATCH = 100;

/** Каталог сценария в ответах и логе у каждой реализации свой. */
const anywhere = (x) => JSON.parse(JSON.stringify(x).replaceAll(/\/[^":\s]*\/state\//g, "/state/"));

test("файлы сервиса: те же байты, сводки, отказы и лог после каждой операции случайных сценариев", { skip }, () => {
  const root = mkdtempSync(join(tmpdir(), "maincraft-parity-files-"));
  const place = (impl, i) => {
    const dir = join(root, `${impl}-${i}`);
    mkdirSync(join(dir, "state"), { recursive: true });
    return dir;
  };
  const total = new Set();
  const compare = (from, size) => {
    const traces = Array.from({ length: size }, (_, k) => genFilesTrace(new Rng(`parity:files:${from + k}`)));
    const got = rustLogged("files", traces.map((t, k) => ({ ...t, dir: place("rust", from + k) })));
    const log = [];
    for (const [i, trace] of traces.entries()) {
      const want = runFilesJs({ ...trace, dir: place("js", from + i) }, (line) => log.push(line));
      want.forEach((step, k) => {
        assert.deepEqual(anywhere(got.out[i][k]), anywhere(step), `сценарий ${from + i}, операция ${k}: ${JSON.stringify(trace.ops[k])}`);
        if (step.reply?.error) total.add(step.reply.error.replace(/\S*\/state\//, ""));
      });
      const { ledger, store } = want.at(-1);
      for (const [name, n] of Object.entries({ ...ledger, ...store })) if (n) total.add(name);
    }
    assert.deepEqual(anywhere(got.log), anywhere(log));
  };
  try {
    for (let from = 0; from < TRACES; from += BATCH) compare(from, Math.min(BATCH, TRACES - from));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // чего в сценариях не было, то не проверено
  const must = ["corrupt", "compactions", "errors", "pending", "journalRotated", "journalErrors", "blocklistErrors", "blocklistSaved"];
  const refusals = ["журнал донатов ledger.jsonl: EISDIR", ...["ENOTDIR", "EISDIR", "не JSON", "нужен JSON-массив"].map((why) => `стоп-лист blocklist.json: ${why}`)];
  assert.deepEqual([...must, ...refusals].filter((x) => !total.has(x)), []);
});
