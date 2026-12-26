/**
 * Паритет фильтра текстов зрителей Rust ↔ JS (M17): один и тот же текст обязан получить одно и то же решение, с тем
 * же правилом, на том же месте, и так же выглядеть на экране, в озвучке и в журнале. Правила общие (rules.json),
 * проверяется исполнение: таблицы Unicode, выражения, свёртка, решения и очередь модератора.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity-moderation.test.mjs
 *
 * RUST_PARITY_ROUNDS — во сколько проходов генерировать тексты (по умолчанию 2), RUST_PARITY_TRACES — сценариев
 * очереди (60).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Rng } from "../../modules/core/src/rng.js";
import { RULES_FILE, rulesJson } from "../gen-rust-rules.mjs";
import { rustJson, skip } from "../rust-parity/binary.mjs";
import { BANWORDS, NAMES, RULE_SAMPLES, genModeratorTrace, genNumberWords, genPolicy, genTexts, runModeratorJs, scanJs, spansJs, textsJs } from "../rust-parity/moderation-driver.mjs";

const ROUNDS = Number(process.env.RUST_PARITY_ROUNDS || 2);
const TRACES = Number(process.env.RUST_PARITY_TRACES || 60);
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

test("rules.json собран из текущего rules.js", () => {
  assert.equal(readFileSync(RULES_FILE, "utf8"), rulesJson(), "node scripts/gen-rust-rules.mjs");
});

test("Unicode: классы символов и сырой вид — одинаковы у каждого символа, известного обоим", { skip }, () => {
  const all = [];
  // символы, добавленные в Unicode позже версии одной из сторон, у другой ещё «не назначены»
  for (let c = 0; c <= 0x10ffff; c++) if ((c < 0xd800 || c > 0xdfff) && !/\p{Cn}/u.test(String.fromCodePoint(c))) all.push(String.fromCodePoint(c));
  const parts = chunks(all, 2048);
  const known = new Set(all);
  rustJson("texts", parts.map((p) => [["classes", p.join("")]])).forEach(([got], i) => got.forEach((x, k) => x === null && known.delete(parts[i][k])));
  for (const op of ["classes", "skeleton"]) {
    // сырой вид — через разделитель, чтобы расхождение указывало на символ
    const inputs = parts.map((p) => [op, op === "skeleton" ? p.join("\u0001") : p.join("")]);
    const got = rustJson("texts", inputs.map((x) => [x]));
    inputs.forEach((x, i) => {
      const want = textsJs([x])[0];
      if (JSON.stringify(want) === JSON.stringify(got[i][0])) return;
      const [a, b] = op === "skeleton" ? [want.split("\u0001"), got[i][0].split("\u0001")] : [want, got[i][0]];
      const bad = parts[i].filter((c, k) => a[k] !== b[k] && known.has(c)).map((c) => `U+${c.codePointAt(0).toString(16)}`);
      assert.deepEqual(bad.slice(0, 20), [], `${op}: расходятся ${bad.length}`);
    });
  }
  assert.ok(known.size > 280_000, `сравнено символов: ${known.size}`);
});

test("чистка текста, имена, капс, числа словами, ответ классификатора, настройки — тот же итог", { skip }, () => {
  const rng = new Rng("parity:texts");
  const texts = genTexts(rng, 1);
  const ops = [];
  for (const s of texts) ops.push(["sanitize", s, rng.pick([90, 24, 7, 200])], ["name", s], ["key", s], ["safe", s], ["calm", s]);
  for (let i = 0; i < 3000; i++) ops.push(["numbers", genNumberWords(rng)]);
  const answers = ['{"category":"hate","confidence":0.9}', ' {"category":" NONE ","confidence":"1"} хвост', '{"category":"banned","confidence":1}', '{"category":"pii","confidence":null}', '{"category":"pii","confidence":true}', '{"category":"pii","confidence":[]}', '{"category":"pii"}', '{"confidence":1}', "{}", "нет", '{"a":{"category":"hate","confidence":1}}', `{"x":"${"я".repeat(400)}","category":"hate"}`, `{"category":"hate","confidence":0.12345,"x":"${"я".repeat(340)}"}`, '{"category":"links","confidence":1.01}', '{"category":"links","confidence":-0}', '{"category":"links","confidence":1e999}'];
  for (const s of answers) ops.push(["classification", s]);
  for (const s of ["", "drop_text+notify", "MASK", " hold + no_event ", "block_donor", "burn", "+", "allow+mask"]) ops.push(["action", s]);
  for (const s of ["", "links=hold", "links=hold,links=mask", " links = drop_text+notify , ", "dragons=mask", "links=burn", "links", "links==hold", "links=+"]) ops.push(["overrides", s]);
  for (let i = 0; i < 300; i++) ops.push(["policy", "", { ...genPolicy(rng), minConfidence: rng.pick([0.7, 0.5, 0.99, 0.49, 1]) }]);
  for (const s of texts.slice(0, 50)) ops.push(["prompt", `<<<${s}>>>`]);
  const parts = chunks(ops, 500);
  rustJson("texts", parts).forEach((got, i) => {
    const want = textsJs(parts[i]);
    parts[i].forEach((op, k) => assert.deepEqual(got[k], JSON.parse(JSON.stringify(want[k])), JSON.stringify(op).slice(0, 300)));
  });
});

test("правила: те же попадания, места, решение и вид текста — на каждом правиле и на обходах", { skip }, () => {
  const rng = new Rng("parity:scan");
  const inputs = genTexts(rng, ROUNDS).map((text) => ({ text, names: NAMES, banwords: rng.chance(0.3) ? BANWORDS : [], policy: genPolicy(rng) }));
  inputs.push({ text: "x", names: [], banwords: ["ок"], policy: genPolicy(rng) });
  const fired = new Map();
  rustJson("scan", inputs).forEach((got, i) => {
    const want = JSON.parse(JSON.stringify(scanJs(inputs[i])));
    assert.deepEqual(got, want, JSON.stringify(inputs[i]).slice(0, 400));
    for (const h of want.hits ?? []) fired.set(h.rule, (fired.get(h.rule) ?? 0) + 1);
  });
  const silent = [...RULE_SAMPLES.map((r) => r.id), "banned.ru0", "banned.p1", "banned.en2", "banned.p3"].filter((id) => !fired.has(id));
  assert.deepEqual(silent, [], "каждое правило сработало хотя бы раз — иначе его паритет не проверен");
});

test("маски на произвольных местах: экран и озвучка — те же строки", { skip }, () => {
  const rng = new Rng("parity:spans");
  const inputs = genTexts(rng, 1).map((text) => {
    // границы — между символами: места правил другими не бывают
    const cuts = [0];
    for (const c of text) cuts.push(cuts.at(-1) + c.length);
    const masks = Array.from({ length: rng.int(0, 4) }, () => [rng.pick(cuts), rng.pick(cuts)].sort((a, b) => a - b));
    return { text, masks, max: rng.pick([200, 90, 20]) };
  });
  rustJson("spans", inputs).forEach((got, i) => assert.deepEqual(got, spansJs(inputs[i]), JSON.stringify(inputs[i]).slice(0, 400)));
});

test("очередь модератора: те же ответы, события, журнал и сводка на каждом шаге случайных сценариев", { skip }, async () => {
  const traces = [];
  for (let i = 0; i < TRACES; i++) {
    const rng = new Rng(`parity:moderator:${i}`);
    traces.push(genModeratorTrace(rng, genTexts(rng, 0).concat(RULE_SAMPLES.map((r) => r.text(rng).toWellFormed()))));
  }
  const got = rustJson("moderator", traces);
  const seen = new Set();
  for (let i = 0; i < traces.length; i++) {
    const want = await runModeratorJs(traces[i]);
    want.forEach((step, k) => {
      assert.deepEqual(got[i].out[k], step, `сценарий ${i}, шаг ${k}: ${JSON.stringify(traces[i].ops[k]).slice(0, 300)}`);
      for (const e of step.ev) seen.add(e.t === "journal" ? `${e.e.state}:${e.e.reason}` : `${e.t}:${e.why ?? e.state ?? ""}`);
    });
  }
  for (const e of ["verdict:held", "verdict:delayed", "release:", "final:expired", "notice:notify", "blocklist:", "dropped:donor_rate", "dropped:blocked_donor", "dropped:classifier", "removed:moderator"]) {
    assert.ok(seen.has(e), `в сценариях ни разу не случилось ${e}`);
  }
});
