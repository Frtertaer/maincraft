/**
 * Паритет донатов Rust ↔ JS (M17): тот же запрос даёт тот же донат или ту же причину отказа, а тот же поток донатов —
 * те же заказы, цены, выбор от сида, замены и сверку денег на каждом шаге.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity-donations.test.mjs
 *
 * RUST_PARITY_TRACES — сколько сценариев режиссёра (по умолчанию 60).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../modules/core/src/rng.js";
import { rustJson, skip } from "../rust-parity/binary.mjs";
import { antispamJs, genAlert, genAntispam, genDirectorTrace, genMessage, genPayload, genSignature, intakeJs, rngJs, runDirectorJs } from "../rust-parity/donations-driver.mjs";

const TRACES = Number(process.env.RUST_PARITY_TRACES || 60);
const plain = (x) => JSON.parse(JSON.stringify(x));

test("генератор случайных чисел, exp и toFixed: те же биты", { skip }, () => {
  const rng = new Rng("parity:rng");
  const inputs = ["", "0", "chaos:donations", "сид␟", "😀", ...Array.from({ length: 40 }, () => `s${rng.nextU32()}`)].map((seed) => ({
    seed,
    exp: [0, -0, 1, -1, 1e-10, 0.3465735902799726, 1.0397207708399179, 709.78, 710, -745.1, -746, ...Array.from({ length: 200 }, () => rng.range(-1, 1) * 10 ** rng.int(-8, 3))],
    fixed: Array.from({ length: 200 }, () => [rng.pick([rng.int(-4000, 4000) / 8, rng.int(0, 1e6) / 1000, rng.range(-1e6, 1e6), rng.int(0, 9999) / 16]), rng.int(0, 3)]),
  }));
  rustJson("rng", inputs).forEach((got, i) => assert.deepEqual(got, plain(rngJs(inputs[i])), JSON.stringify(inputs[i].seed)));
});

test("приём: вебхук, подпись, DonationAlerts и команды — тот же донат или та же причина", { skip }, () => {
  const rng = new Rng("parity:intake");
  const ops = [];
  for (let i = 0; i < 4000; i++) {
    ops.push(["webhook", genPayload(rng), rng.pick(["generic", "boosty", "emulator"]), 1_790_000_000_000 + i]);
    ops.push(["da", genAlert(rng), 1_790_000_000_000], ["command", genMessage(rng)]);
    if (i % 8 === 0) ops.push(genSignature(rng), ["sign", "секрет".repeat(6), genMessage(rng), i]);
  }
  const inputs = plain(ops);
  const got = rustJson("intake", inputs.map((op) => [op]));
  const want = plain(intakeJs(inputs));
  inputs.forEach((op, i) => assert.deepEqual(got[i][0], want[i], JSON.stringify(op).slice(0, 500)));
});

test("антиспам: те же отказы и счётчики", { skip }, () => {
  const inputs = Array.from({ length: 200 }, (_, i) => genAntispam(new Rng(`parity:antispam:${i}`)));
  rustJson("antispam", inputs).forEach((got, i) => assert.deepEqual(got, antispamJs(inputs[i]), `сценарий ${i}`));
});

test("режиссёр: те же действия, события, очередь, копилки и сверка на каждом шаге случайных сценариев", { skip }, () => {
  const traces = Array.from({ length: TRACES }, (_, i) => plain(genDirectorTrace(new Rng(`parity:director:${i}`))));
  const seen = new Set();
  rustJson("director", traces).forEach((got, i) => {
    runDirectorJs(traces[i]).forEach((step, k) => {
      assert.deepEqual(got.out[k], step, `сценарий ${i}, шаг ${k}: ${JSON.stringify(traces[i].ops[k])}`);
      for (const e of step.ev) seen.add(`${e.t}:${e.status}`).add(`${e.status}:${e.reason ?? e.effect}`);
    });
  });
  for (const e of ["donation:pooled", "donation:tribute", "chaos:hold", "chaos:retry", "chaos:downgraded", "chaos:cancelled", "chaos:executed", "deferred:text_review", "deferred:gap", "deferred:tokens", "deferred:capacity", "downgraded:wait"]) {
    assert.ok(seen.has(e), `в сценариях ни разу не случилось ${e}`);
  }
});
