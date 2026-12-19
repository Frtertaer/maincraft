import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { startShowService, configFromEnv } from "../../modules/show-service/src/index.js";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../donation-emulator.mjs");

/** Запуск утилиты: {code, out, err}; окружение — только PATH (секреты — из файла --env). */
function run(args) {
  return new Promise((res) => {
    execFile(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH }, timeout: 20000 }, (e, out, err) => res({ code: e ? e.code : 0, out: String(out), err: String(err) }));
  });
}

test("donation-emulator: подписанный вебхук, Boosty, повтор id, чужой секрет, эмулятор, поток, подпись — против настоящего сервиса", async () => {
  const env = {
    SHOW_API_SECRET: randomBytes(32).toString("base64url"),
    MAINCRAFT_BRIDGE_SECRET: randomBytes(32).toString("base64url"),
    SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge", // плагина нет: сервис живёт, донаты — только оверлей
    SHOW_HTTP_HOST: "127.0.0.1",
    SHOW_HTTP_PORT: "0",
    SHOW_DONATIONS: "1",
    SHOW_DONATIONS_EMULATOR: "1",
    SHOW_DONATIONS_WEBHOOK_SECRET: randomBytes(32).toString("base64url"),
  };
  const service = await startShowService(configFromEnv(env), { log: () => {} });
  const dir = mkdtempSync(join(tmpdir(), "donation-emulator-"));
  const envFile = join(dir, "show.env");
  writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
  const wrongFile = join(dir, "wrong.env");
  writeFileSync(wrongFile, `SHOW_DONATIONS_WEBHOOK_SECRET=${randomBytes(32).toString("base64url")}\n`);
  const url = service.httpUrl;
  try {
    const hook = await run(["webhook", "--url", url, "--env", envFile, "--id", "cli-1", "--user", "Вася", "--amount", "100", "--message", "!насмешка привет"]);
    assert.equal(hook.code, 0, hook.out + hook.err);
    assert.match(hook.out, /принято 1, повторов 0/);
    const again = await run(["webhook", "--url", url, "--env", envFile, "--id", "cli-1", "--user", "Вася", "--amount", "100"]);
    assert.equal(again.code, 1, "повтор id — не принят");
    assert.match(again.out, /принято 0, повторов 1/);
    const boosty = await run(["webhook", "--url", url, "--env", envFile, "--preset", "boosty", "--type", "subscription", "--user", "Оля", "--amount", "300"]);
    assert.equal(boosty.code, 0, boosty.out + boosty.err);
    const wrong = await run(["webhook", "--url", url, "--env", wrongFile, "--amount", "100"]);
    assert.equal(wrong.code, 1);
    assert.match(wrong.out, /HTTP 401: bad_signature/);
    const noSecret = await run(["webhook", "--url", url, "--amount", "100"]);
    assert.equal(noSecret.code, 2);
    assert.match(noSecret.err, /нужен SHOW_DONATIONS_WEBHOOK_SECRET/);
    const em = await run(["emulate", "--url", url, "--env", envFile, "--user", "Тест", "--amount", "600", "--message", "!немезида Гриша"]);
    assert.equal(em.code, 0, em.out + em.err);
    assert.match(em.out, /sim:cli-/);
    const burst = await run(["burst", "--url", url, "--env", envFile, "--count", "3", "--interval-ms", "500", "--seed", "7"]);
    assert.equal(burst.code, 0, burst.out + burst.err);
    assert.match(burst.out, /принято 3 из 3/);
    const sign = await run(["sign", "--env", envFile, "--body", '{"id":"x","amount":1}', "--ts", "1800000000"]);
    assert.equal(sign.code, 0);
    assert.match(sign.out, /^x-maincraft-signature: t=1800000000,v1=[0-9a-f]{64}\n\{"id":"x","amount":1\}\n$/);
    for (const r of [hook, again, boosty, wrong, em, burst, sign]) {
      assert.ok(!r.out.includes(env.SHOW_DONATIONS_WEBHOOK_SECRET) && !r.out.includes(env.SHOW_API_SECRET), "секреты не печатаются");
    }
    const st = service.donations.status();
    assert.equal(st.adapters.webhook.accepted, 1);
    assert.equal(st.adapters.webhook.duplicates, 1);
    assert.equal(st.adapters.boosty.accepted, 1);
    assert.equal(st.adapters.emulator.accepted, 4);
    assert.equal(st.adapters.webhook.rejected.bad_signature, 1);
    assert.equal(st.gate, "clean_mode", "без плагина сервис в CLEAN RUN: донаты только на оверлее");
    assert.equal(st.audit.lost, 0);
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
