import { test } from "node:test";
import assert from "node:assert/strict";
import { LlmClient, buildRequest, parseResponse, clientFromEnv } from "../src/llm.js";

const KEY = "sk-offline-placeholder-not-a-key";

/** Управляемые часы. */
function clock(t0 = 1_000_000) {
  const c = { t: t0, now: () => c.t, advance: (ms) => (c.t += ms) };
  return c;
}

/** Мок fetch: отвечает по очереди из handlers (или последним), запоминает запросы. */
function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return handler(url, init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

const jsonRes = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) });
const anthropicOk = (text) => jsonRes({ content: [{ type: "text", text }] });

test("Запросы провайдеров: Anthropic, OpenAI-совместимый, Ollama — адрес, заголовки, тело, разбор ответа", () => {
  const args = { baseUrl: "https://api.example.test/", model: "m", apiKey: KEY, system: "S", user: "U", maxTokens: 50, temperature: 0.5 };
  const a = buildRequest("anthropic", args);
  assert.equal(a.url, "https://api.example.test/v1/messages");
  assert.equal(a.init.headers["x-api-key"], KEY);
  assert.equal(a.init.headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(JSON.parse(a.init.body), { model: "m", max_tokens: 50, temperature: 0.5, system: "S", messages: [{ role: "user", content: "U" }] });
  const o = buildRequest("openai", args);
  assert.equal(o.url, "https://api.example.test/v1/chat/completions");
  assert.equal(o.init.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(o.init.body).messages, [
    { role: "system", content: "S" },
    { role: "user", content: "U" },
  ]);
  const l = buildRequest("ollama", { ...args, baseUrl: "http://127.0.0.1:11434" });
  assert.equal(l.url, "http://127.0.0.1:11434/api/chat");
  assert.equal(l.init.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(l.init.body).options, { num_predict: 50, temperature: 0.5 });
  assert.throws(() => buildRequest("nope", args));

  assert.equal(parseResponse("anthropic", { content: [{ type: "text", text: "a" }, { type: "tool_use" }, { type: "text", text: "b" }] }), "ab");
  assert.equal(parseResponse("openai", { choices: [{ message: { content: "x" } }] }), "x");
  assert.equal(parseResponse("ollama", { message: { content: "y" } }), "y");
  assert.equal(parseResponse("anthropic", { error: { message: "bad" } }), null);
  assert.equal(parseResponse("openai", null), null);
});

test("Anthropic: размышляющей модели — малое усилие и запас длины вместо температуры, старой и чужой — температура", () => {
  const body = (model) =>
    JSON.parse(buildRequest("anthropic", { baseUrl: "https://api.example.test", model, apiKey: KEY, system: "S", user: "U", maxTokens: 60, temperature: 0.9 }).init.body);
  const rest = { system: "S", messages: [{ role: "user", content: "U" }] };
  for (const model of ["claude-haiku-5-5", "claude-opus-5", "claude-sonnet-5-6", "claude-opus-4-6", "anthropic.claude-haiku-5-5"]) {
    assert.deepEqual(body(model), { model, max_tokens: 1084, output_config: { effort: "low" }, ...rest });
  }
  for (const model of ["claude-haiku-4-5", "claude-sonnet-4-5-20250929", "claude-3-5-haiku-20241022", "qwen3:8b"]) {
    assert.deepEqual(body(model), { model, max_tokens: 60, temperature: 0.9, ...rest });
  }
  const byDefault = new LlmClient({ provider: "anthropic", apiKey: KEY }).model;
  assert.equal(body(byDefault).temperature, undefined, "модель по умолчанию температуру не принимает");
});

test("Без ключа или с провайдером none клиент сразу отказывает и не ходит в сеть", async () => {
  const f = mockFetch(() => anthropicOk("x"));
  for (const c of [new LlmClient({ provider: "none", fetch: f }), new LlmClient({ provider: "anthropic", apiKey: null, fetch: f })]) {
    assert.equal(c.enabled, false);
    assert.equal(c.ready(), false);
    assert.deepEqual(await c.complete({ system: "s", user: "u" }), { ok: false, reason: "disabled" });
  }
  assert.equal(f.calls.length, 0);
  assert.throws(() => new LlmClient({ provider: "openai", apiKey: KEY }), /модель/);
  const local = new LlmClient({ provider: "ollama", model: "llama", fetch: f });
  assert.equal(local.enabled, true, "локальной модели ключ не нужен");
});

test("Ответ, кеш с TTL и ключ вне статистики", async () => {
  const c0 = clock();
  const f = mockFetch(() => anthropicOk('{"line":"Стой!"}'));
  const c = new LlmClient({ provider: "anthropic", baseUrl: "https://api.example.test", model: "m", apiKey: KEY, fetch: f, now: c0.now, cacheTtlMs: 60_000 });
  const r1 = await c.complete({ system: "s", user: "u" });
  assert.equal(r1.ok, true);
  assert.equal(r1.text, '{"line":"Стой!"}');
  assert.equal(r1.cached, false);
  const r2 = await c.complete({ system: "s", user: "u" });
  assert.equal(r2.cached, true);
  assert.equal(f.calls.length, 1);
  await c.complete({ system: "s", user: "другой" });
  assert.equal(f.calls.length, 2);
  c0.advance(60_001);
  assert.equal((await c.complete({ system: "s", user: "u" })).cached, false, "запись кеша устарела");
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].init.headers["x-api-key"], KEY);
  const dump = JSON.stringify(c.stats()) + JSON.stringify(c);
  assert.ok(!dump.includes(KEY), "ключ не попадает в статистику и сериализацию");
  assert.equal(c.stats().cacheHits, 1);
});

test("Тайм-аут: запрос обрывается AbortController и возвращает отказ, не исключение", async () => {
  const f = mockFetch((url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  const c = new LlmClient({ provider: "anthropic", model: "m", apiKey: KEY, fetch: f, timeoutMs: 30 });
  const t0 = performance.now();
  const r = await c.complete({ system: "s", user: "u" });
  const ms = performance.now() - t0;
  assert.deepEqual(r, { ok: false, reason: "timeout" });
  assert.ok(ms >= 25 && ms < 1000, `${ms} мс`);
  assert.equal(c.stats().timeouts, 1);
});

test("Ошибки ответа: HTTP, сеть, битый JSON, пустой ответ, слишком большой ответ", async () => {
  const cases = [
    [() => jsonRes({ error: "x" }, 500), "http_500"],
    [() => jsonRes({ error: "x" }, 429), "http_429"],
    [() => Promise.reject(new Error("ECONNRESET")), "network"],
    [() => ({ ok: true, status: 200, text: async () => "<html>" }), "bad_json"],
    [() => jsonRes({ content: [] }), "empty"],
    [() => jsonRes({ content: [{ type: "thinking", thinking: "", signature: "s" }], stop_reason: "max_tokens" }), "empty"],
    [() => jsonRes({ content: [{ type: "text", text: "оборванный" }], stop_reason: "refusal" }), "refusal"],
    [() => ({ ok: true, status: 200, text: async () => "x".repeat(70_000) }), "too_large"],
  ];
  for (const [h, reason] of cases) {
    const c = new LlmClient({ provider: "anthropic", model: "m", apiKey: KEY, fetch: mockFetch(h) });
    assert.deepEqual(await c.complete({ system: "s", user: "u" }), { ok: false, reason });
  }
});

test("Предохранитель: открывается после 3 отказов, пропускает один пробный запрос, удваивает паузу", async () => {
  const c0 = clock();
  let mode = "fail";
  let release = null;
  const f = mockFetch(() => {
    if (mode === "fail") return jsonRes({}, 503);
    if (mode === "hold") return new Promise((r) => (release = () => r(anthropicOk("ok"))));
    return anthropicOk("ok");
  });
  const c = new LlmClient({ provider: "anthropic", model: "m", apiKey: KEY, fetch: f, now: c0.now, breakerFailures: 3, breakerCooldownMs: 30_000, cacheSize: 0 });
  for (let i = 0; i < 3; i++) assert.equal((await c.complete({ system: "s", user: `u${i}` })).reason, "http_503");
  assert.equal(c.state, "open");
  assert.equal(c.ready(), false);
  assert.deepEqual(await c.complete({ system: "s", user: "u3" }), { ok: false, reason: "breaker_open" });
  assert.equal(f.calls.length, 3, "открытый предохранитель не тратит запросы");

  c0.advance(30_000);
  assert.equal(c.ready(), true);
  assert.equal((await c.complete({ system: "s", user: "u4" })).reason, "http_503", "пробный запрос не прошёл");
  assert.equal(c.state, "open");
  assert.equal(c.cooldown, 60_000, "пауза удвоилась");
  c0.advance(59_999);
  assert.equal((await c.complete({ system: "s", user: "u5" })).reason, "breaker_open");

  c0.advance(1);
  mode = "hold";
  const trial = c.complete({ system: "s", user: "u6" });
  await Promise.resolve();
  assert.deepEqual(await c.complete({ system: "s", user: "u7" }), { ok: false, reason: "breaker_open" }, "в half-open один запрос");
  release();
  assert.equal((await trial).ok, true);
  assert.equal(c.state, "closed");
  assert.equal(c.cooldown, 30_000, "после успеха пауза сбрасывается");
  mode = "ok";
  assert.equal((await c.complete({ system: "s", user: "u8" })).ok, true);
  assert.equal(c.stats().breakerOpened, 2);
});

test("Отказ модели отвечать предохранитель не открывает, а после поломки — закрывает", async () => {
  const c0 = clock();
  let answer = () => jsonRes({ content: [], stop_reason: "refusal" });
  const f = mockFetch(() => answer());
  const c = new LlmClient({ provider: "anthropic", model: "m", apiKey: KEY, fetch: f, now: c0.now, breakerFailures: 3, breakerCooldownMs: 30_000 });
  const ask = async (user) => (await c.complete({ system: "s", user })).reason;
  for (let i = 0; i < 5; i++) assert.equal(await ask(`грубость ${i}`), "refusal");
  assert.equal(c.state, "closed");
  assert.deepEqual([c.stats().failed, c.stats().reasons], [5, { refusal: 5 }]);
  answer = () => jsonRes({}, 503);
  for (let i = 0; i < 3; i++) assert.equal(await ask(`сбой ${i}`), "http_503");
  assert.equal(c.state, "open");
  c0.advance(30_000);
  answer = () => jsonRes({ content: [], stop_reason: "refusal" });
  assert.equal(await ask("пробный"), "refusal");
  assert.equal(c.state, "closed", "сервис ответил — он работает");
});

test("Не больше maxConcurrent запросов одновременно, очередь ограничена maxQueue", async () => {
  let active = 0;
  let peak = 0;
  const pending = [];
  const f = mockFetch(() => {
    active++;
    peak = Math.max(peak, active);
    return new Promise((r) =>
      pending.push(() => {
        active--;
        r(anthropicOk("ok"));
      }),
    );
  });
  const c = new LlmClient({ provider: "anthropic", model: "m", apiKey: KEY, fetch: f, maxConcurrent: 2, maxQueue: 1 });
  const p = [0, 1, 2].map((i) => c.complete({ system: "s", user: `u${i}` }));
  assert.deepEqual(await c.complete({ system: "s", user: "u3" }), { ok: false, reason: "queue_full" });
  await new Promise((r) => setImmediate(r));
  assert.equal(pending.length, 2, "третий ждёт в очереди");
  pending.shift()();
  await new Promise((r) => setImmediate(r));
  assert.equal(pending.length, 2, "освободившийся слот достался запросу из очереди");
  while (pending.length) pending.shift()();
  for (const r of await Promise.all(p)) assert.equal(r.ok, true);
  assert.equal(peak, 2);
  assert.equal(c.inFlight, 0);
  assert.equal(c.stats().maxInFlight, 2);
});

test("Лимит запросов в минуту на клиента", async () => {
  const c0 = clock();
  const f = mockFetch(() => anthropicOk("ok"));
  const c = new LlmClient({ provider: "anthropic", model: "m", apiKey: KEY, fetch: f, now: c0.now, maxPerMinute: 2 });
  assert.equal((await c.complete({ system: "s", user: "a" })).ok, true);
  assert.equal((await c.complete({ system: "s", user: "b" })).ok, true);
  assert.equal(c.ready(), false);
  assert.deepEqual(await c.complete({ system: "s", user: "c" }), { ok: false, reason: "rate_limited" });
  assert.equal((await c.complete({ system: "s", user: "a" })).cached, true, "кеш не расходует лимит");
  c0.advance(60_000);
  assert.equal((await c.complete({ system: "s", user: "c" })).ok, true);
  assert.equal(f.calls.length, 3);
});

test("Клиент из переменных окружения", () => {
  const env = { CE_LLM_PROVIDER: "anthropic", CE_LLM_BASE_URL: "https://api.example.test", CE_LLM_MODEL: "m", OPUS_API_KEY: KEY };
  const c = clientFromEnv(env, { fetch: async () => anthropicOk("x") });
  assert.equal(c.enabled, true);
  assert.equal(c.baseUrl, "https://api.example.test");
  assert.equal(clientFromEnv({}).enabled, false);
  assert.equal(clientFromEnv({ CE_LLM_PROVIDER: "anthropic" }).enabled, false, "без ключа выключен");
  const o = clientFromEnv({ CE_LLM_PROVIDER: "openai", CE_LLM_MODEL: "m", CE_LLM_KEY_ENV: "MY_KEY", MY_KEY: KEY }, { fetch: async () => jsonRes({}) });
  assert.equal(o.enabled, true);
  // .env.example: переменные есть, но пусты — действуют умолчания провайдера (раньше клиент оставался без ключа)
  const blank = { CE_LLM_BASE_URL: "", CE_LLM_MODEL: "", CE_LLM_KEY_ENV: "" };
  const d = clientFromEnv({ CE_LLM_PROVIDER: "anthropic", OPUS_API_KEY: KEY, ...blank }, { fetch: async () => anthropicOk("x") });
  assert.equal(d.enabled, true);
  assert.equal(d.baseUrl, "https://api.anthropic.com");
  assert.ok(d.model);
  assert.equal(clientFromEnv({ CE_LLM_PROVIDER: "", ...blank }).enabled, false);
});
