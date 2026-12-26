import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv, loadEnv, EnvError, configFromEnv, ConfigError, resolveStatic, MODULES_ROOT, EventLog } from "../src/index.js";
import { issueToken } from "../../bridge/src/token.js";

const S1 = "config-test-secret-one-0123456789-abcdefgh";
const S2 = "config-test-secret-two-0123456789-abcdefgh";
const BASE = { SHOW_API_SECRET: S1, SHOW_BRIDGE_URL: "ws://127.0.0.1:8766/bridge", MAINCRAFT_BRIDGE_SECRET: S2 };

test(".env: комментарии, export, кавычки, экранирование; ошибка называет строку, но не значение", () => {
  const env = parseEnv(
    [
      "# комментарий",
      "",
      "A=1",
      "export B = два ",
      "C='в одинарных # не комментарий'",
      'D="строка\\nвторая \\"q\\""',
      "E=значение # хвост",
      "F=",
    ].join("\n"),
  );
  assert.deepEqual(env, { A: "1", B: "два", C: "в одинарных # не комментарий", D: 'строка\nвторая "q"', E: "значение", F: "" });
  assert.throws(() => parseEnv("GOOD=1\nсекретное-значение-без-ключа"), (e) => e instanceof EnvError && /строка 2/.test(e.message) && !e.message.includes("секретное"));
  assert.throws(() => parseEnv("1BAD=x"), EnvError);
  assert.throws(() => parseEnv("Q='open"), /нет закрывающей кавычки у Q/);
});

test("loadEnv: окружение процесса сильнее файла", () => {
  const dir = mkdtempSync(join(tmpdir(), "show-env-"));
  try {
    const f = join(dir, ".env");
    writeFileSync(f, "X=file\nY=file\n");
    assert.deepEqual(loadEnv(f, { Y: "proc", Z: "proc", U: undefined }), { X: "file", Y: "proc", Z: "proc" });
    assert.deepEqual(loadEnv(null, { K: "v" }), { K: "v" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("configFromEnv: секреты обязательны, длинные и разные; адрес моста проверяется; ошибки без значений", () => {
  const cfg = configFromEnv(BASE);
  assert.equal(cfg.http.host, "127.0.0.1");
  assert.equal(cfg.http.port, 8790);
  assert.deepEqual(cfg.cors, ["*"]);
  assert.equal(cfg.wsOrigins, null);
  assert.equal(cfg.upstream.secret, S2);
  assert.equal(cfg.eventsKeep, 500);
  assert.equal(cfg.staticRoot, MODULES_ROOT);
  const err = (env, re) => assert.throws(() => configFromEnv(env), (e) => e instanceof ConfigError && re.test(e.message) && !e.message.includes(S1) && !e.message.includes(S2));
  err({ ...BASE, SHOW_API_SECRET: undefined }, /SHOW_API_SECRET/);
  err({ ...BASE, SHOW_API_SECRET: "short" }, /SHOW_API_SECRET/);
  err({ ...BASE, SHOW_BRIDGE_URL: "http://127.0.0.1:8766/bridge" }, /SHOW_BRIDGE_URL/);
  err({ ...BASE, SHOW_BRIDGE_URL: "ws://host" }, /SHOW_BRIDGE_URL/);
  err({ ...BASE, MAINCRAFT_BRIDGE_SECRET: undefined }, /SHOW_BRIDGE_TOKEN/);
  err({ ...BASE, MAINCRAFT_BRIDGE_SECRET: "short" }, /MAINCRAFT_BRIDGE_SECRET/);
  err({ ...BASE, MAINCRAFT_BRIDGE_SECRET: S1 }, /различаться/);
  err({ ...BASE, SHOW_HTTP_PORT: "70000" }, /SHOW_HTTP_PORT/);
  err({ ...BASE, SHOW_EVENTS_KEEP: "3" }, /SHOW_EVENTS_KEEP/);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const token = issueToken(S2, { role: "operator", exp });
  const tokenOnly = configFromEnv({ ...BASE, MAINCRAFT_BRIDGE_SECRET: "", SHOW_BRIDGE_TOKEN: token });
  assert.equal(tokenOnly.upstream.token, token);
  assert.equal(tokenOnly.upstream.secret, null);
  // испорченный токен — причина при запуске, а не стек из недр клиента моста
  err({ ...BASE, SHOW_BRIDGE_TOKEN: "x.y" }, /SHOW_BRIDGE_TOKEN: токен испорчен/);
  const lists = configFromEnv({ ...BASE, SHOW_CORS_ORIGINS: "https://a.example, https://b.example", SHOW_WS_ORIGINS: "https://a.example", SHOW_HTTP_HOST: "0.0.0.0", SHOW_HTTP_PORT: "9000" });
  assert.deepEqual(lists.cors, ["https://a.example", "https://b.example"]);
  assert.deepEqual(lists.wsOrigins, ["https://a.example"]);
  assert.equal(lists.wsMax, 256);
  err({ ...BASE, SHOW_WS_MAX: "0" }, /SHOW_WS_MAX/);
  assert.deepEqual(lists.http, { host: "0.0.0.0", port: 9000 });
});

test(".env.example: все переменные из таблицы config.js, секреты пустые; с заполненными секретами — значения по умолчанию", () => {
  const dir = join(MODULES_ROOT, "show-service");
  const example = parseEnv(readFileSync(join(dir, ".env.example"), "utf8"));
  const table = readFileSync(join(dir, "src/config.js"), "utf8");
  const documented = [...table.matchAll(/^ \* \| (.+?) \|/gm)]
    .flatMap((m) => m[1].split(",").map((k) => k.replace(/…/g, "").trim()))
    .filter((k) => /^[A-Z_][A-Z0-9_]*$/.test(k));
  assert.ok(documented.length >= 35, `таблица разобрана: ${documented.length}`);
  for (const k of documented) assert.ok(k in example, `${k} есть в .env.example`);
  for (const k of ["SHOW_API_SECRET", "MAINCRAFT_BRIDGE_SECRET", "SHOW_BRIDGE_TOKEN", "SHOW_DONATIONS_WEBHOOK_SECRET", "DONATIONALERTS_TOKEN"]) {
    assert.equal(example[k], "", `${k}: в примере пусто`);
  }
  // пример с секретами даёт то же, что умолчания: донаты, Директор и LLM выключены, донаты в игру не идут
  const filled = configFromEnv({ ...example, SHOW_API_SECRET: S1, MAINCRAFT_BRIDGE_SECRET: S2 });
  const plain = configFromEnv({ SHOW_API_SECRET: S1, MAINCRAFT_BRIDGE_SECRET: S2, SHOW_BRIDGE_URL: example.SHOW_BRIDGE_URL });
  assert.deepEqual(filled, plain);
  assert.equal(filled.donations.enabled, false);
  assert.equal(filled.donations.triggerGameplay, false);
  assert.equal(filled.donations.showTextInWorld, false);
  // дебаг-подписи над мобами видны в эфире: по умолчанию выключены (внешний критик, раунд 0)
  assert.equal(filled.director.labels, false);
  assert.equal(configFromEnv({ SHOW_API_SECRET: S1, MAINCRAFT_BRIDGE_SECRET: S2, SHOW_BRIDGE_URL: example.SHOW_BRIDGE_URL, SHOW_DIRECTOR_LABELS: "1" }).director.labels, true);
  // токены: долгий токен оверлея до 90 сут по умолчанию, отзыв — пустой список и без файла
  assert.deepEqual(filled.tokens, { overlayMaxDays: 90, revoked: [], revokedFile: null, revokedPollMs: 2000 });
  const base = { SHOW_API_SECRET: S1, MAINCRAFT_BRIDGE_SECRET: S2, SHOW_BRIDGE_URL: example.SHOW_BRIDGE_URL };
  assert.equal(configFromEnv({ ...base, SHOW_OVERLAY_TOKEN_MAX_DAYS: "0" }).tokens.overlayMaxDays, 0);
  assert.throws(() => configFromEnv({ ...base, SHOW_OVERLAY_TOKEN_MAX_DAYS: "400" }), /SHOW_OVERLAY_TOKEN_MAX_DAYS: целое от 0 до 366/);
  assert.deepEqual(configFromEnv({ ...base, SHOW_REVOKED_TOKENS: "obs-main-0001, leaked_02-xyz" }).tokens.revoked, ["obs-main-0001", "leaked_02-xyz"]);
  assert.throws(() => configFromEnv({ ...base, SHOW_REVOKED_TOKENS: "obs-main-0001,short" }), (e) => /SHOW_REVOKED_TOKENS: 1 знач/.test(e.message) && !e.message.includes("obs-main"));
  assert.equal(configFromEnv({ ...base, SHOW_REVOKED_TOKENS_FILE: "/opt/show-staging/revoked-tokens" }).tokens.revokedFile, "/opt/show-staging/revoked-tokens");
  // журнал донатов: без файла — только в памяти; повтор незакрытого — 300 с по умолчанию, 0–3600
  assert.equal(filled.donations.ledgerFile, null);
  assert.equal(filled.donations.recoverSec, 300);
  const led = configFromEnv({ ...base, SHOW_DONATIONS_LEDGER_FILE: "/opt/show-staging/state/donations-ledger.jsonl", SHOW_DONATIONS_RECOVER_SEC: "0" }).donations;
  assert.equal(led.ledgerFile, "/opt/show-staging/state/donations-ledger.jsonl");
  assert.equal(led.recoverSec, 0);
  assert.throws(() => configFromEnv({ ...base, SHOW_DONATIONS_RECOVER_SEC: "7200" }), /SHOW_DONATIONS_RECOVER_SEC: целое от 0 до 3600/);
  assert.throws(() => configFromEnv({ ...base, SHOW_DONATIONS_LEDGER_FILE: "/tmp/a\nb" }), /SHOW_DONATIONS_LEDGER_FILE: путь к файлу/);
});

test("статика: только файлы оверлея из modules/, без выхода за корень, тестов, скрытых файлов и чужих расширений", () => {
  const root = MODULES_ROOT;
  assert.equal(resolveStatic(root, "/m/stream-overlay/overlay.html"), join(root, "stream-overlay/overlay.html"));
  assert.equal(resolveStatic(root, "/m/bridge/src/client.js"), join(root, "bridge/src/client.js"));
  for (const bad of [
    "/m/../package.json",
    "/m/%2e%2e/secret.js",
    "/m/stream-overlay/../../x.js",
    "/m/show-service/test/service.test.mjs",
    "/m/node_modules/x/index.js",
    "/m/.git/config.json",
    "/m/stream-overlay//overlay.html",
    "/m/stream-overlay\\..\\x.js",
    "/m/show-service/src/env.ts",
    "/m/x.sh",
    "/m/%E0%A4%A",
    "/m/",
    "/other/overlay.html",
  ])
    assert.equal(resolveStatic(root, bad), null, bad);
});

test("журнал событий: кольцо, курсор after, фильтр типов и лимит", () => {
  const log = new EventLog(5);
  for (let i = 0; i < 8; i++) log.push(i % 2 ? "chaos.event" : "mode.state", { i });
  const all = log.since(0);
  assert.equal(all.events.length, 5, "держит последние 5");
  assert.equal(all.oldest, 4);
  assert.equal(all.last, 8);
  assert.deepEqual(
    all.events.map((e) => e.d.i),
    [3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    log.since(6).events.map((e) => e.id),
    [7, 8],
  );
  assert.deepEqual(
    log.since(0, { types: new Set(["chaos.event"]) }).events.map((e) => e.d.i),
    [3, 5, 7],
  );
  assert.equal(log.since(0, { limit: 2 }).events.length, 2);
  assert.equal(log.since(8).events.length, 0);
});

test("Директор M16: режим охоты, зоны без взгляда и период профиля проверяются строго; ошибка не называет значение", () => {
  const base = { SHOW_API_SECRET: S1, MAINCRAFT_BRIDGE_SECRET: S2, SHOW_BRIDGE_URL: "ws://127.0.0.1:8765/bridge" };
  const d = configFromEnv(base).director;
  assert.equal(d.style, "alien", "по умолчанию — охотники в духе Чужого");
  assert.deepEqual(d.noLook, []);
  assert.equal(d.profileSec, 120);
  assert.equal(configFromEnv({ ...base, SHOW_DIRECTOR_STYLE: "horde" }).director.style, "horde");
  assert.throws(() => configFromEnv({ ...base, SHOW_DIRECTOR_STYLE: "zerg" }), /SHOW_DIRECTOR_STYLE: alien или horde/);
  const zones = configFromEnv({ ...base, SHOW_DIRECTOR_NO_LOOK: '[{"x":120,"z":-40,"r":12},{"x":-3.5,"z":7,"r":64,"note":"база"}]' }).director.noLook;
  assert.deepEqual(zones, [{ x: 120, z: -40, r: 12 }, { x: -3.5, z: 7, r: 64 }], "лишние поля отброшены");
  for (const bad of ["{", '{"x":1}', '[{"x":1,"z":2}]', '[{"x":1,"z":2,"r":0.5}]', '[{"x":1,"z":2,"r":65}]', '[{"x":"1","z":2,"r":3}]', "[null]", JSON.stringify(Array.from({ length: 33 }, () => ({ x: 0, z: 0, r: 4 })))]) {
    assert.throws(() => configFromEnv({ ...base, SHOW_DIRECTOR_NO_LOOK: bad }), (e) => e instanceof ConfigError && /SHOW_DIRECTOR_NO_LOOK/.test(e.message) && !e.message.includes(bad), bad.slice(0, 40));
  }
  assert.equal(configFromEnv({ ...base, SHOW_DIRECTOR_PROFILE_SEC: "60" }).director.profileSec, 60);
  assert.throws(() => configFromEnv({ ...base, SHOW_DIRECTOR_PROFILE_SEC: "30" }), /SHOW_DIRECTOR_PROFILE_SEC: целое от 60 до 300/);
  assert.throws(() => configFromEnv({ ...base, SHOW_DIRECTOR_PROFILE_SEC: "301" }), /SHOW_DIRECTOR_PROFILE_SEC/);
});
