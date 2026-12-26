// Show-сервис на Rust (rust/crates/show) и на Node: одни и те же настройки из тех же переменных, те же причины отказа.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rustJson, skip } from "../rust-parity/binary.mjs";
import { environments, shown, dotenvs, parsed } from "../rust-parity/config-driver.mjs";

const ROUNDS = Number(process.env.RUST_PARITY_CONFIGS ?? 1500);

test("настройки: каждая переменная и случайные сочетания", { skip }, () => {
  const envs = environments(ROUNDS);
  const ours = rustJson("config", envs);
  let accepted = 0;
  envs.forEach((env, i) => {
    const want = JSON.parse(JSON.stringify(shown(env)));
    assert.deepEqual(ours[i], want, JSON.stringify(env));
    if (!want.error) accepted++;
  });
  assert.ok(accepted > envs.length / 4 && accepted < envs.length, `принято ${accepted} из ${envs.length}: проверены и настройки, и отказы`);
});

test(".env: строки с кавычками, комментариями и ошибками", { skip }, () => {
  const texts = dotenvs(ROUNDS);
  const ours = rustJson("dotenv", texts);
  texts.forEach((text, i) => assert.deepEqual(ours[i], { ...parsed(text) }, JSON.stringify(text)));
});
