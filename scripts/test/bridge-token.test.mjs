// scripts/bridge-token.mjs: короткие токены как раньше, долгий токен оверлея — только для show-сервиса, с jti и в
// пределах SHOW_OVERLAY_TOKEN_MAX_DAYS; секрет в вывод не попадает.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyToken } from "../../modules/bridge/src/token.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = join(ROOT, "scripts/bridge-token.mjs");
const API = "cli-test-api-secret-0123456789-abcdefghij"; // только для тестов
const BRIDGE = "cli-test-bridge-secret-0123456789-abcdefg"; // только для тестов
const DAY = 86400;

function cli(args, env = {}) {
  const clean = { ...process.env };
  for (const k of ["SHOW_API_SECRET", "MAINCRAFT_BRIDGE_SECRET", "SHOW_OVERLAY_TOKEN_MAX_DAYS"]) delete clean[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...clean, ...env } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
const show = (args, env = {}) => cli(["--secret-env", "SHOW_API_SECRET", ...args], { SHOW_API_SECRET: API, ...env });

test("короткий токен: как раньше, без jti; с --jti — с номером; секрет не печатается", () => {
  const r = cli(["--role", "operator", "--ttl", "12h", "--sub", "owner"], { MAINCRAFT_BRIDGE_SECRET: BRIDGE });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  const v = verifyToken(BRIDGE, r.out);
  assert.equal(v.ok, true);
  assert.deepEqual([v.role, v.sub, v.jti], ["operator", "owner", null]);
  assert.ok(Math.abs(v.exp - (Math.floor(Date.now() / 1000) + 12 * 3600)) <= 5);
  assert.ok(!r.out.includes(BRIDGE) && !r.err.includes(BRIDGE));

  const j = show(["--role", "overlay", "--ttl", "30m", "--jti", "obs-studio-pc1"]);
  assert.equal(j.code, 0, j.err);
  assert.equal(verifyToken(API, j.out).jti, "obs-studio-pc1");
  assert.match(j.err, /номер токена \(jti\): obs-studio-pc1/);
});

test("долгий токен оверлея: --ttl 90d даёт случайный jti, адрес оверлея и подсказку об отзыве; сервис его принимает", () => {
  const r = show(["--role", "overlay", "--ttl", "90d", "--overlay-url", "https://show.example.org"]);
  assert.equal(r.code, 0, r.err);
  const url = new URL(r.out);
  assert.equal(url.pathname, "/overlay");
  const token = url.searchParams.get("token");
  const v = verifyToken(API, token, Math.floor(Date.now() / 1000), { longTtlSec: 90 * DAY });
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.role, "overlay");
  assert.match(v.jti, /^obs-[A-Za-z0-9_-]{12}$/);
  assert.match(r.err, new RegExp(`номер токена \\(jti\\): ${v.jti}, действует до \\d{4}-\\d{2}-\\d{2}\\. Отозвать: .*SHOW_REVOKED_TOKENS_FILE`));
  // плагин (и сервис без долгих токенов) такой токен не примет
  assert.equal(verifyToken(API, token).reason, "too_long");
  // два выпуска — разные номера: отзыв одного не задевает другой
  const again = verifyToken(API, new URL(show(["--role", "overlay", "--ttl", "90d", "--overlay-url", "https://show.example.org"]).out).searchParams.get("token"), Math.floor(Date.now() / 1000), { longTtlSec: 90 * DAY });
  assert.notEqual(again.jti, v.jti);
});

test("долгий токен: только overlay, только для show-сервиса, не дольше SHOW_OVERLAY_TOKEN_MAX_DAYS", () => {
  for (const [args, env, msg] of [
    [["--role", "app", "--ttl", "2d"], {}, /только для роли overlay/],
    [["--role", "operator", "--ttl", "25h"], {}, /только для роли overlay/],
    [["--role", "overlay", "--ttl", "91d"], {}, /больше 90 сут/],
    [["--role", "overlay", "--ttl", "120d"], { SHOW_OVERLAY_TOKEN_MAX_DAYS: "100" }, /больше 100 сут/],
    [["--role", "overlay", "--ttl", "2d"], { SHOW_OVERLAY_TOKEN_MAX_DAYS: "0" }, /не дольше 24 ч/],
    [["--role", "overlay", "--ttl", "2d"], { SHOW_OVERLAY_TOKEN_MAX_DAYS: "abc" }, /SHOW_OVERLAY_TOKEN_MAX_DAYS/],
    [["--role", "overlay", "--ttl", "2w"], {}, /--ttl/],
    [["--role", "overlay", "--ttl", "1h", "--jti", "bad id"], {}, /--jti/],
  ]) {
    const r = show(args, env);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}`);
    assert.match(r.err, msg, args.join(" "));
    assert.equal(r.out, "", "при ошибке токен не печатается");
  }
  const ok = show(["--role", "overlay", "--ttl", "120d"], { SHOW_OVERLAY_TOKEN_MAX_DAYS: "180" });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(verifyToken(API, ok.out, Math.floor(Date.now() / 1000), { longTtlSec: 180 * DAY }).ok, true);
  // мост плагина: долгий токен выпускать бессмысленно — отказ с подсказкой
  const plugin = cli(["--role", "overlay", "--ttl", "2d"], { MAINCRAFT_BRIDGE_SECRET: BRIDGE });
  assert.equal(plugin.code, 2);
  assert.match(plugin.err, /мост плагина принимает токены не дольше 24 ч.*--secret-env SHOW_API_SECRET/);
});
