// Параметры scripts/bridge-token.mjs и scripts/show-service.mjs (scripts/lib/cli.mjs): --help и -h — справка и код 0
// без секретов и без запуска сервиса; неизвестный параметр, параметр без значения, лишний аргумент — код 2 и причина
// по-русски, а не молча другое поведение. Справка не расходится с кодом: роли — все из протокола, переменные
// show-сервиса — только те, что читает его конфигурация.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { argsError } from "../lib/cli.mjs";
import { ROLES } from "../../modules/bridge/src/protocol.js";
import { verifyToken } from "../../modules/bridge/src/token.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TOKEN = join(ROOT, "scripts/bridge-token.mjs");
const SERVICE = join(ROOT, "scripts/show-service.mjs");
const SECRET = "cli-test-secret-0123456789-abcdefghijklmnop"; // только для тестов

/** Скрипт без секретов и настроек сервиса в окружении. */
function run(script, args, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SHOW_|MAINCRAFT_)/.test(k)));
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 20_000, env: { ...clean, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr, signal: r.signal };
}

test("argsError: ошибки разбора — по-русски с именем параметра; чужая ошибка — null", () => {
  const options = { role: { type: "string" }, flag: { type: "boolean" } };
  const err = (args) => {
    try {
      parseArgs({ args, options, strict: true, allowPositionals: false });
    } catch (e) {
      return argsError(e);
    }
    return "без ошибки";
  };
  assert.equal(err(["--bogus"]), "неизвестный параметр: --bogus");
  assert.equal(err(["-x"]), "неизвестный параметр: -x");
  assert.equal(err(["--role"]), "нет значения у --role");
  assert.equal(err(["--role", "--flag"]), "нет значения у --role", "следующий параметр — не значение");
  assert.equal(err(["--flag=1"]), "--flag — без значения");
  assert.equal(err(["лишнее"]), "лишний аргумент: лишнее");
  assert.equal(err(["--role=app"]), "без ошибки");
  assert.equal(argsError(new Error("другое")), null);
  assert.equal(argsError(undefined), null);
});

test("bridge-token.mjs --help и -h: справка без секрета, все роли протокола, код 0", () => {
  for (const flag of ["--help", "-h"]) {
    const r = run(TOKEN, [flag]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, "");
    for (const p of ["--gen-secret", "--secret-env", "--role", "--ttl", "--sub", "--jti", "--overlay-url", "SHOW_REVOKED_TOKENS_FILE"]) assert.ok(r.out.includes(p), `в справке нет ${p}`);
    for (const role of Object.keys(ROLES)) assert.match(r.out, new RegExp(`^ {24}${role} +\\S`, "m"), `роль ${role} без описания`);
  }
  // справка побеждает остальные параметры: ни токена, ни секрета
  const r = run(TOKEN, ["--role", "app", "--help"], { MAINCRAFT_BRIDGE_SECRET: SECRET });
  assert.equal(r.code, 0);
  assert.ok(!r.out.includes(SECRET) && !/^eyJ/m.test(r.out), "по --help токен не выпускается");
});

test("bridge-token.mjs: опечатка в параметре — код 2, а не токен роли по умолчанию", () => {
  for (const [args, msg] of [
    [["--rol", "app"], /неизвестный параметр: --rol \(--help — справка\)/],
    [["--role"], /нет значения у --role/],
    [["--role", "--ttl", "1h"], /нет значения у --role/],
    [["--gen-secret=yes"], /--gen-secret — без значения/],
    [["app"], /лишний аргумент: app/],
  ]) {
    const r = run(TOKEN, args, { MAINCRAFT_BRIDGE_SECRET: SECRET });
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}`);
    assert.match(r.err, msg, args.join(" "));
    assert.equal(r.out, "", "при ошибке ничего не печатается в stdout");
  }
  // как раньше: токен роли и новый секрет
  const ok = run(TOKEN, ["--role", "app", "--ttl", "1h"], { MAINCRAFT_BRIDGE_SECRET: SECRET });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(verifyToken(SECRET, ok.out.trim()).role, "app");
  const gen = run(TOKEN, ["--gen-secret"]);
  assert.equal(gen.code, 0);
  assert.match(gen.out, /^[A-Za-z0-9_-]{64}\n$/);
});

test("show-service.mjs --help: справка без настроек и без запуска сервиса; переменные — те, что читает конфигурация", () => {
  const r = run(SERVICE, ["--help"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.signal, null, "сервис не запустился и не ждал сигнала");
  assert.equal(r.err, "");
  for (const p of ["--env", "--host", "--port", "SHOW_API_SECRET", "SHOW_BRIDGE_URL", "docs/WEB_API.md", "bridge-token.mjs"]) assert.ok(r.out.includes(p), `в справке нет ${p}`);
  const config = readFileSync(join(ROOT, "modules/show-service/src/config.js"), "utf8");
  const named = [...new Set(r.out.match(/\b(?:SHOW|MAINCRAFT)_[A-Z0-9_]+/g))];
  assert.ok(named.length >= 8, named.join(" "));
  for (const name of named) assert.ok(config.includes(name), `${name} из справки не читается конфигурацией`);
  const short = run(SERVICE, ["-h"]);
  assert.equal(short.code, 0);
  assert.equal(short.out, r.out);
});

test("show-service.mjs: неизвестный параметр или без значения — код 2 до чтения настроек", () => {
  for (const [args, msg] of [
    [["--bogus"], /неизвестный параметр: --bogus/],
    [["--port"], /нет значения у --port/],
    [["--env", "--port", "8790"], /нет значения у --env/],
    [["show.env"], /лишний аргумент: show\.env/],
  ]) {
    const r = run(SERVICE, args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}${r.err}`);
    assert.match(r.err, msg, args.join(" "));
    assert.ok(!/SHOW_API_SECRET/.test(r.err), "до настроек дело не дошло");
  }
  // без параметров — как раньше: ошибка настройки с именем переменной, код 2
  const r = run(SERVICE, []);
  assert.equal(r.code, 2);
  assert.match(r.err, /show-сервис не запущен: SHOW_API_SECRET/);
});
