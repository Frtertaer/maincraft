import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { issueToken, verifyToken, MIN_SECRET_BYTES } from "../src/token.js";

const SECRET = "test-secret-0123456789-abcdefghij-XYZ"; // только для тестов
const NOW = 1_796_600_000;

/**
 * Эталонный вектор: тот же секрет, утверждения и токен проверяет JUnit-тест Paper-плагина
 * (server-pack/paper-plugin/src/test/java/maincraft/bridge/protocol/TokensTest.java).
 * Токен посчитан независимо, модулями hmac и base64 Python, а не этим кодом.
 */
export const GOLDEN = Object.freeze({
  secret: "golden-secret-for-cross-language-tests-0001",
  now: 1_796_600_000,
  claims: { role: "overlay", exp: 1_796_643_200 },
  token: "eyJyb2xlIjoib3ZlcmxheSIsImV4cCI6MTc5NjY0MzIwMH0.wjhSXAxKPhnGyXetBFy-FX4ykYXo8fnrx74VLP7QVQ4",
});

test("выпуск и проверка: роль, срок, sub", () => {
  const t = issueToken(SECRET, { role: "app", exp: NOW + 3600, sub: "стример" }, NOW);
  assert.deepEqual(verifyToken(SECRET, t, NOW), { ok: true, role: "app", exp: NOW + 3600, sub: "стример" });
  const o = issueToken(SECRET, { role: "overlay", exp: NOW + 60 }, NOW);
  assert.deepEqual(verifyToken(SECRET, o, NOW), { ok: true, role: "overlay", exp: NOW + 60, sub: null });
});

test("отказы: чужой секрет, подмена роли, истёк, слишком долгий, мусор", () => {
  const t = issueToken(SECRET, { role: "overlay", exp: NOW + 600 }, NOW);
  assert.deepEqual(verifyToken(SECRET + "x", t, NOW), { ok: false, reason: "bad_signature" });
  // подмена полезной нагрузки (overlay → app) с прежней подписью
  const [, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ role: "app", exp: NOW + 600 })).toString("base64url") + "." + sig;
  assert.equal(verifyToken(SECRET, forged, NOW).reason, "bad_signature");
  assert.equal(verifyToken(SECRET, t, NOW + 600).reason, "expired");
  assert.equal(verifyToken(SECRET, t, NOW + 599).ok, true);
  // срок больше 24 ч: выпустить нельзя, а поддельно-долгий токен с верной подписью не принимается
  assert.throws(() => issueToken(SECRET, { role: "app", exp: NOW + 24 * 3600 + 1 }, NOW), /24/);
  const longPayload = Buffer.from(JSON.stringify({ role: "app", exp: NOW + 48 * 3600 })).toString("base64url");
  const longSig = createHmac("sha256", SECRET).update(longPayload).digest("base64url");
  assert.equal(verifyToken(SECRET, `${longPayload}.${longSig}`, NOW).reason, "too_long");
  const badRole = Buffer.from(JSON.stringify({ role: "admin", exp: NOW + 60 })).toString("base64url");
  assert.equal(verifyToken(SECRET, `${badRole}.${createHmac("sha256", SECRET).update(badRole).digest("base64url")}`, NOW).reason, "bad_role");
  for (const junk of [undefined, 42, "", ".", "a.", ".b", "a.b.c", "a b.c", "x".repeat(2000), "e30.!!"]) {
    assert.equal(verifyToken(SECRET, junk, NOW).ok, false, String(junk).slice(0, 20));
  }
  const noExp = Buffer.from(JSON.stringify({ role: "app" })).toString("base64url");
  assert.equal(verifyToken(SECRET, `${noExp}.${createHmac("sha256", SECRET).update(noExp).digest("base64url")}`, NOW).reason, "malformed");
});

test("слабый секрет — ошибка, а не тихий отказ", () => {
  assert.throws(() => verifyToken("short", "a.b"), RangeError);
  assert.throws(() => issueToken("x".repeat(MIN_SECRET_BYTES - 1), { role: "app", exp: NOW + 1 }, NOW), RangeError);
  assert.throws(() => issueToken(SECRET, { role: "root", exp: NOW + 1 }, NOW), /роль/);
  assert.throws(() => issueToken(SECRET, { role: "app", exp: NOW }, NOW), /будущем/);
});

test("эталонный вектор для проверки на Java совпадает", () => {
  const t = issueToken(GOLDEN.secret, GOLDEN.claims, GOLDEN.now);
  assert.equal(t, GOLDEN.token);
  assert.deepEqual(verifyToken(GOLDEN.secret, GOLDEN.token, GOLDEN.now), { ok: true, ...GOLDEN.claims, sub: null });
});
