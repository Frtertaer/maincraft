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
/** Второй вектор — с jti (номер токена для отзыва); тоже посчитан на Python и проверяется в TokensTest.java. */
export const GOLDEN_JTI = Object.freeze({
  claims: { role: "overlay", exp: 1_796_643_200, jti: "golden-jti-0001" },
  token: "eyJyb2xlIjoib3ZlcmxheSIsImV4cCI6MTc5NjY0MzIwMCwianRpIjoiZ29sZGVuLWp0aS0wMDAxIn0.YXXKtxC7AJGBj-sK82JeduyQCBJvLjP42tSfftj2q8M",
});

test("выпуск и проверка: роль, срок, sub", () => {
  const t = issueToken(SECRET, { role: "app", exp: NOW + 3600, sub: "стример" }, NOW);
  assert.deepEqual(verifyToken(SECRET, t, NOW), { ok: true, role: "app", exp: NOW + 3600, sub: "стример", jti: null });
  const o = issueToken(SECRET, { role: "overlay", exp: NOW + 60 }, NOW);
  assert.deepEqual(verifyToken(SECRET, o, NOW), { ok: true, role: "overlay", exp: NOW + 60, sub: null, jti: null });
});

const DAY = 24 * 3600;
const signed = (claims) => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${createHmac("sha256", SECRET).update(payload).digest("base64url")}`;
};

test("долгий токен оверлея: только overlay, только с jti, не дольше, чем разрешил сервис", () => {
  const jti = "obs-main-2026";
  const t = issueToken(SECRET, { role: "overlay", exp: NOW + 90 * DAY, sub: "obs", jti }, NOW, { maxTtlSec: 90 * DAY });
  // сервис с SHOW_OVERLAY_TOKEN_MAX_DAYS=90 принимает, без долгих токенов (и плагин) — too_long
  assert.deepEqual(verifyToken(SECRET, t, NOW, { longTtlSec: 90 * DAY }), { ok: true, role: "overlay", exp: NOW + 90 * DAY, sub: "obs", jti });
  assert.equal(verifyToken(SECRET, t, NOW).reason, "too_long");
  assert.equal(verifyToken(SECRET, t, NOW, { longTtlSec: 30 * DAY }).reason, "too_long");
  // выпуск: дольше 24 ч — только overlay и только с jti; не больше maxTtlSec и годового предела
  assert.throws(() => issueToken(SECRET, { role: "overlay", exp: NOW + 2 * DAY }, NOW, { maxTtlSec: 90 * DAY }), /jti/);
  assert.throws(() => issueToken(SECRET, { role: "app", exp: NOW + 2 * DAY, jti }, NOW, { maxTtlSec: 90 * DAY }), /оверлея/);
  assert.throws(() => issueToken(SECRET, { role: "tool", exp: NOW + 2 * DAY, jti }, NOW, { maxTtlSec: 90 * DAY }), /оверлея/);
  assert.throws(() => issueToken(SECRET, { role: "overlay", exp: NOW + 91 * DAY, jti }, NOW, { maxTtlSec: 90 * DAY }), /90 сут/);
  assert.throws(() => issueToken(SECRET, { role: "overlay", exp: NOW + 2 * DAY, jti }, NOW), /24 ч|1 сут/);
  assert.throws(() => issueToken(SECRET, { role: "overlay", exp: NOW + 400 * DAY, jti }, NOW, { maxTtlSec: 1000 * DAY }), /366 сут/);
  // подписанные секретом, но не по правилам: долгий app или operator с jti, долгий оверлей без jti — too_long
  for (const claims of [
    { role: "app", exp: NOW + 30 * DAY, jti },
    { role: "operator", exp: NOW + 30 * DAY, jti },
    { role: "tool", exp: NOW + 30 * DAY, jti },
    { role: "overlay", exp: NOW + 30 * DAY },
    { role: "overlay", exp: NOW + 400 * DAY, jti },
  ]) {
    assert.equal(verifyToken(SECRET, signed(claims), NOW, { longTtlSec: 1000 * DAY }).reason, "too_long", JSON.stringify(claims));
  }
});

test("jti: формат проверяется, отзыв — reason revoked и для коротких токенов", () => {
  for (const bad of ["short", "x".repeat(65), "с-кириллицей-1", "has space 123", "dot.dot.dot", 12345678, ""]) {
    assert.throws(() => issueToken(SECRET, { role: "overlay", exp: NOW + 60, jti: bad }, NOW), /jti/, String(bad));
    assert.equal(verifyToken(SECRET, signed({ role: "overlay", exp: NOW + 60, jti: bad }), NOW).reason, "malformed", String(bad));
  }
  const revokedIds = new Set(["leaked-obs-token"]);
  const revoked = (j) => revokedIds.has(j);
  const leaked = issueToken(SECRET, { role: "overlay", exp: NOW + 30 * DAY, jti: "leaked-obs-token" }, NOW, { maxTtlSec: 90 * DAY });
  const fresh = issueToken(SECRET, { role: "overlay", exp: NOW + 30 * DAY, jti: "fresh-obs-token" }, NOW, { maxTtlSec: 90 * DAY });
  const shortLeaked = issueToken(SECRET, { role: "app", exp: NOW + 600, jti: "leaked-obs-token" }, NOW);
  const noJti = issueToken(SECRET, { role: "app", exp: NOW + 600 }, NOW);
  assert.equal(verifyToken(SECRET, leaked, NOW, { longTtlSec: 90 * DAY, revoked }).reason, "revoked");
  assert.equal(verifyToken(SECRET, shortLeaked, NOW, { revoked }).reason, "revoked");
  assert.equal(verifyToken(SECRET, fresh, NOW, { longTtlSec: 90 * DAY, revoked }).ok, true);
  assert.equal(verifyToken(SECRET, noJti, NOW, { revoked }).ok, true);
  // истёкший и чужой токен отзыв не «оживляет» и не маскирует: причина прежняя
  assert.equal(verifyToken(SECRET, leaked, NOW + 30 * DAY, { longTtlSec: 90 * DAY, revoked }).reason, "expired");
  assert.equal(verifyToken(SECRET + "x", leaked, NOW, { longTtlSec: 90 * DAY, revoked }).reason, "bad_signature");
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
  // ключи прототипа объекта — не роли: ни выпустить, ни принять (так же мост на Rust и плагин)
  for (const role of ["toString", "__proto__", "constructor", "hasOwnProperty"]) {
    assert.throws(() => issueToken(SECRET, { role, exp: NOW + 60 }, NOW), /неизвестная роль/, role);
    const p = Buffer.from(JSON.stringify({ role, exp: NOW + 60 })).toString("base64url");
    assert.equal(verifyToken(SECRET, `${p}.${createHmac("sha256", SECRET).update(p).digest("base64url")}`, NOW).reason, "bad_role", role);
  }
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
  assert.deepEqual(verifyToken(GOLDEN.secret, GOLDEN.token, GOLDEN.now), { ok: true, ...GOLDEN.claims, sub: null, jti: null });
  assert.equal(issueToken(GOLDEN.secret, GOLDEN_JTI.claims, GOLDEN.now), GOLDEN_JTI.token);
  assert.deepEqual(verifyToken(GOLDEN.secret, GOLDEN_JTI.token, GOLDEN.now), { ok: true, ...GOLDEN_JTI.claims, sub: null });
});
