/**
 * Паритет Rust ↔ JS (M17): одни и те же входы проходят через модули на JS (эталон) и через их порт на Rust
 * (бинарник maincraft-parity из rust/), итоги сравниваются побайтно.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity.test.mjs
 *
 * Без собранного бинарника тест пропускается (у кого нет Rust); в CI задание rust ставит REQUIRE_RUST_PARITY=1,
 * и тогда отсутствие бинарника — провал. Свой бинарник — MAINCRAFT_PARITY_BIN.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";
import { Rng } from "../../modules/core/src/rng.js";
import { issueToken, verifyToken } from "../../modules/bridge/src/token.js";
import { genHubTrace, runHubJs } from "../rust-parity/hub-driver.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BIN = process.env.MAINCRAFT_PARITY_BIN || join(ROOT, "rust/target/debug/maincraft-parity");
const REQUIRED = process.env.REQUIRE_RUST_PARITY === "1";
const skip = !existsSync(BIN) && !REQUIRED ? `нет ${BIN}: cd rust && cargo build -p maincraft-parity` : false;
const SEEDS = Number(process.env.RUST_PARITY_TRACES || 60);

/** Строки на вход бинарнику в режиме mode → строки ответа. */
function rust(mode, lines) {
  const r = spawnSync(BIN, [mode], { input: lines.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 30 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`maincraft-parity ${mode}: код ${r.status}\n${r.stderr}`);
  const out = r.stdout.split("\n");
  if (out.at(-1) === "") out.pop();
  assert.equal(out.length, lines.length, `${mode}: ответов столько же, сколько входов`);
  return out;
}

const hex = (x) => {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(x);
  return b.toString("hex");
};

test("числа: Number.prototype.toString — те же строки (кратчайшая запись, экспонента, -0)", { skip }, () => {
  const rng = new Rng("parity:numbers");
  const xs = [0, -0, 1, -1, 0.1, 0.2, 0.30000000000000004, 1e21, 1e20, 1e-6, 1e-7, 123e-20, 2 ** 53, 2 ** 53 + 2, 5e-324, Number.MAX_VALUE, Number.MIN_VALUE, NaN, Infinity, -Infinity];
  for (let e = -30; e <= 30; e++) xs.push(10 ** e, -(10 ** e), 1.5 * 10 ** e, 123456789 * 10 ** e);
  const buf = Buffer.alloc(8);
  for (let i = 0; i < 40000; i++) {
    const k = rng.int(0, 3);
    if (k === 0) {
      buf.writeUInt32BE(rng.nextU32(), 0);
      buf.writeUInt32BE(rng.nextU32(), 4);
      xs.push(buf.readDoubleBE(0));
    } else if (k === 1) xs.push(rng.int(-1e6, 1e6) / 10 ** rng.int(0, 8));
    else if (k === 2) xs.push(Math.round(rng.range(-1e4, 1e4) * 100) / 100);
    else xs.push(rng.range(-1, 1) * 10 ** rng.int(-25, 25));
  }
  const chunks = [];
  for (let i = 0; i < xs.length; i += 1000) chunks.push(xs.slice(i, i + 1000));
  const out = rust("numbers", chunks.map((c) => JSON.stringify(c.map(hex))));
  let checked = 0;
  for (let i = 0; i < chunks.length; i++) {
    const got = JSON.parse(out[i]);
    chunks[i].forEach((x, j) => {
      assert.equal(got[j], String(x), `число ${hex(x)}`);
      checked++;
    });
  }
  assert.ok(checked > 40000);
});

test("JSON: JSON.stringify(JSON.parse(s)) — те же байты (порядок ключей, числа, экранирование)", { skip }, () => {
  const rng = new Rng("parity:json");
  const strings = ["", "x", "ж", "кириллица и \"кавычки\"\n\t\r\b\f", "😀", "\u0001\u001f\u007f", "</script>", "\u2028\u2029", "\\"];
  const junk = (depth) => {
    const k = rng.int(0, depth > 3 ? 3 : 5);
    if (k === 0) return rng.pick([null, true, false]);
    if (k === 1) return rng.pick([0, -0, 1, -7, 3.25, 1e21, 1.5e-7, 123456.789, 2 ** 53, -1e-7, 0.1 + 0.2, 1e300, rng.range(-1e9, 1e9)]);
    if (k === 2) return rng.pick(strings);
    if (k === 3) return rng.int(-1e9, 1e9);
    if (k === 4) return Array.from({ length: rng.int(0, 4) }, () => junk(depth + 1));
    const o = {};
    for (let i = rng.int(0, 5); i > 0; i--) o[rng.pick(["a", "b", "id", "ж", "z", "10", "1", "__proto__x"])] = junk(depth + 1);
    return o;
  };
  const texts = [
    '{"a":1,"a":2}',
    '{"b":1,"a":2}',
    "[1E5, 1e-7, -0, 0.0, 1.0, 100, 1e+21, 123456789012345678901234567890]",
    '"\\u0041\\u00e9\\n"',
    "  [ ]  ",
    '{"x": 5e-324, "y": 1.7976931348623157e308}',
    "[0.1, 0.2, 0.30000000000000004, 9007199254740993]",
  ];
  for (let i = 0; i < 3000; i++) texts.push(JSON.stringify(junk(0)));
  // в JS ключ "1" в объекте идёт первым (целочисленные ключи); serde_json хранит порядок вставки — такие объекты
  // не сравниваем: в протоколе ключей-чисел нет
  const integerKey = /"(\d+)":/;
  const usable = texts.filter((t) => !integerKey.test(t));
  const out = rust("stringify", usable);
  usable.forEach((t, i) => assert.equal(out[i], JSON.stringify(JSON.parse(t)), t.slice(0, 200)));
  // известное расхождение: одиночный суррогат JS принимает, serde_json — нет (в протоколе таких строк нет)
  assert.deepEqual(JSON.parse(rust("stringify", ['"\\ud800"'])[0]), { error: "bad_json" });
});

test("токены: выпуск даёт ту же строку, проверка — тот же итог (подпись, сроки, роли, jti, отзыв, мусор)", { skip }, () => {
  const rng = new Rng("parity:tokens");
  const secrets = ["parity-secret-0123456789-abcdefghij", "другой-секрет-со-словами-и-цифрами-42", "x".repeat(32)];
  const roles = ["overlay", "app", "operator", "tool", "moderator"];
  const NOW = 1_765_000_000;
  const issue = [];
  const verify = [];
  for (let i = 0; i < 1500; i++) {
    const secret = rng.pick(secrets);
    const role = rng.chance(0.95) ? rng.pick(roles) : rng.pick(["admin", "toString", "__proto__", ""]);
    const long = rng.chance(0.2);
    const ttl = long ? rng.int(86401, 400 * 86400) : rng.int(-100, 86400 + 120);
    const claims = { role, exp: NOW + ttl };
    if (rng.chance(0.3)) claims.sub = rng.pick(["site", "show-service", "obs main", "ж"]);
    if (rng.chance(long ? 0.8 : 0.3)) claims.jti = rng.chance(0.9) ? `jti-${rng.int(0, 1e9)}`.padEnd(rng.int(8, 20), "x") : rng.pick(["short", "bad jti!", "x".repeat(65)]);
    const maxTtlSec = rng.chance(0.5) ? rng.int(1, 120) * 86400 : undefined;
    issue.push({ secret, claims, now: NOW, ...(maxTtlSec ? { maxTtlSec } : {}) });
    let token;
    try {
      token = issueToken(secret, claims, NOW, maxTtlSec ? { maxTtlSec } : undefined);
    } catch {
      // невыпускаемое подписываем вручную: проверка должна отказать одинаково
      const p = Buffer.from(JSON.stringify(claims)).toString("base64url");
      token = `${p}.${createHmac("sha256", secret).update(p).digest("base64url")}`;
    }
    const m = rng.int(0, 9);
    if (m === 0) token = token.slice(0, rng.int(0, token.length));
    else if (m === 1) {
      const at = rng.int(0, token.length - 1);
      token = token.slice(0, at) + rng.pick(["A", "_", "-", ".", "=", " ", "ж"]) + token.slice(at + 1);
    } else if (m === 2) token = token + rng.pick(["", ".", "x", "A"]);
    else if (m === 3) token = rng.pick([42, null, "", ".", "a.", ".b", "a.b.c", "x".repeat(2000), "e30.!!", undefined]);
    const revoked = rng.chance(0.2) && claims.jti ? [claims.jti] : [];
    verify.push({ secret: rng.chance(0.9) ? secret : rng.pick(secrets), token, now: NOW + rng.int(-30, 90), longTtlSec: rng.pick([0, 90 * 86400, 400 * 86400]), revoked });
  }
  // payload с порядком ключей и пробелами не как у нас — подпись по строке, разбор одинаков
  for (const raw of ['{"exp":1765000600,"role":"app"}', '{ "role" : "tool", "exp" : 1765000600.0 }', '["app"]', '{"role":"app","exp":"1765000600"}', '{"role":"overlay","exp":1765000600,"jti":null}']) {
    const p = Buffer.from(raw).toString("base64url");
    verify.push({ secret: secrets[0], token: `${p}.${createHmac("sha256", secrets[0]).update(p).digest("base64url")}`, now: NOW, longTtlSec: 0, revoked: [] });
  }
  const jsIssue = issue.map((q) => {
    try {
      return { ok: true, token: issueToken(q.secret, q.claims, q.now, q.maxTtlSec ? { maxTtlSec: q.maxTtlSec } : undefined) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  const rsIssue = rust("token", issue.map((q) => JSON.stringify({ issue: q }))).map((l) => JSON.parse(l));
  rsIssue.forEach((r, i) => {
    assert.equal(r.ok, jsIssue[i].ok, JSON.stringify(issue[i]));
    if (r.ok) assert.equal(r.token, jsIssue[i].token);
    else assert.equal(r.error, jsIssue[i].error);
  });
  const jsVerify = verify.map((q) => verifyToken(q.secret, q.token, q.now, { longTtlSec: q.longTtlSec, revoked: (j) => q.revoked.includes(j) }));
  const rsVerify = rust("token", verify.map((q) => JSON.stringify({ verify: q }))).map((l) => JSON.parse(l));
  let ok = 0;
  rsVerify.forEach((r, i) => {
    assert.deepEqual(r, jsVerify[i], JSON.stringify(verify[i]).slice(0, 300));
    if (r.ok) ok++;
  });
  assert.ok(ok > 200 && ok < verify.length - 200, `и принятые, и отказы: принято ${ok} из ${verify.length}`);
});

test(`хаб: ${SEEDS} случайных сценариев (resume, keyframe, батчи, затор, control.*, режим, отзыв) — те же кадры`, { skip, timeout: 600_000 }, async () => {
  const traces = [];
  for (let i = 0; i < SEEDS; i++) {
    const small = i % 3 === 1;
    const modeProxy = i % 4 === 3;
    traces.push(JSON.parse(JSON.stringify(await genHubTrace(i, { steps: 260, small, modeProxy }))));
  }
  const out = rust("hub", traces.map((ops) => JSON.stringify({ ops })));
  let frames = 0;
  let resumed = 0;
  for (let i = 0; i < traces.length; i++) {
    const js = await runHubJs(traces[i]);
    const rs = JSON.parse(out[i]).out;
    assert.equal(rs.length, js.length, `сценарий ${i}: операций`);
    for (let k = 0; k < js.length; k++) {
      if (JSON.stringify(rs[k]) !== JSON.stringify(js[k])) {
        const op = traces[i][k + 1];
        assert.deepEqual(rs[k], js[k], `сценарий ${i}, операция ${k + 1}: ${JSON.stringify(op).slice(0, 400)}`);
      }
      for (const ev of js[k]) {
        if (ev[0] === "send") {
          frames++;
          if (ev[2].includes('"resumed":true')) resumed++;
        }
      }
    }
  }
  assert.ok(frames > SEEDS * 50, `кадров ${frames}`);
  assert.ok(resumed > SEEDS / 4, `продолженных сессий ${resumed}`);
});
