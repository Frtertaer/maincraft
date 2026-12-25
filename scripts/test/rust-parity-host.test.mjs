/**
 * Паритет очереди донатов целиком Rust ↔ JS (M17): тот же сценарий — те же события оверлея, команды плагину, записи
 * журналов и строки лога в том же порядке, та же сводка. И в каждом сценарии на каждом шаге сходится сверка денег.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity-host.test.mjs
 *
 * RUST_PARITY_TRACES — сколько сценариев (по умолчанию 100).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../modules/core/src/rng.js";
import { rustJson, skip } from "../rust-parity/binary.mjs";
import { genHostTrace, runHostJs } from "../rust-parity/host-driver.mjs";
import { genTexts } from "../rust-parity/moderation-driver.mjs";

const TRACES = Number(process.env.RUST_PARITY_TRACES || 100);

/** Что обязано случиться хоть раз во всех сценариях: чего не было, то не проверено. */
const MUST = {
  "donation.event": [
    ...["queued", "pooled", "tribute", "overlay_only"].map((s) => `status:${s}`),
    ...["none", "shown", "pending", "hidden"].map((s) => `textState:${s}`),
    ...["clean_mode", "gameplay_off", "donations_off", "upstream_down", "below_min", "queue_full", "rate_viewer", "moderation", "restart", "restart_unconfirmed"].map((s) => `reason:${s}`),
    "chosenBy:director",
  ],
  "donation.text": ["by:auto", "by:moderator"],
  "chaos.event": ["queued", "deferred", "telegraph", "hold", "executing", "executed", "retry", "downgraded", "cancelled"].map((s) => `status:${s}`),
  "ledger.done": ["executed", "tribute", "cancelled", "overlay_only"].map((s) => `status:${s}`),
  command: [],
  classify: [],
  journal: [],
  blocklist: [],
  log: [],
  "ledger.in": [],
  "ledger.sent": [],
};

test("очередь донатов: те же события, команды, журналы и сводка на каждом шаге случайных сценариев", { skip }, async () => {
  const texts = genTexts(new Rng("parity:host:texts"), 1);
  const traces = Array.from({ length: TRACES }, (_, i) => genHostTrace(new Rng(`parity:host:${i}`), texts));
  const got = rustJson("host", traces);
  const seen = new Set();
  let states = 0;
  for (const [i, trace] of traces.entries()) {
    const want = await runHostJs(trace);
    want.forEach((step, k) => {
      const where = `сценарий ${i}, шаг ${k}: ${JSON.stringify(trace.ops[k]).slice(0, 600)}`;
      assert.deepEqual(got[i].out[k], step, where);
      for (const { t, d = {}, ...rest } of step.tasks) {
        seen.add(t);
        for (const [name, v] of Object.entries({ ...rest, ...d })) if (typeof v === "string") seen.add(`${t} ${name}:${v}`);
      }
      if (trace.ops[k].op !== "state") return;
      states++;
      assert.equal(step.r.status.audit.lost, 0, where);
    });
  }
  assert.ok(states >= TRACES);
  const missing = Object.entries(MUST).flatMap(([t, list]) => [t, ...list.map((x) => `${t} ${x}`)]).filter((x) => !seen.has(x));
  assert.deepEqual(missing, [], "в сценариях ни разу не случилось");
});
