import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { apiHandler } from "../src/api.js";
import { API_PREFIX } from "../src/config.js";

const WEB_API = fileURLToPath(new URL("../../../docs/WEB_API.md", import.meta.url));

/** Сервис без сети: подставные хаб, мост плагина, журнал событий и токены по имени роли. */
function makeApi({ donations = null, extra, isShow = false } = {}) {
  const controls = [];
  const tokens = { op: { ok: true, role: "operator", sub: "owner" }, app: { ok: true, role: "app", sub: "site" }, ov: { ok: true, role: "overlay" } };
  const handler = apiHandler({
    cfg: { cors: [], restControlPerSec: 2, apiSecret: "unused-in-test" },
    hub: { modeState: () => ({ mode: isShow ? "show" : "clean" }), clients: new Set(), isShow: () => isShow },
    upstream: {
      status: () => ({ state: "open" }),
      world: { ready: false, tick: 0, entities: new Map() },
      control: async (type, d) => {
        controls.push({ type, d });
        return { ok: true };
      },
    },
    events: { nextId: 1, since: () => ({ events: [], last: 0 }) },
    last: {},
    now: () => 1_000_000,
    startedAt: 0,
    extra,
    donations,
    verify: (t) => tokens[t] ?? { ok: false, reason: "bad_token" },
  });
  return { handler, controls };
}

/** Запрос без HTTP: тело — поток, ответ — объект, который ждёт end(). */
function call(handler, method, path, { token, body } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, headers, url: API_PREFIX + path });
  return new Promise((resolve) => {
    const res = {
      headersSent: false,
      writeHead(status) {
        this.status = status;
        this.headersSent = true;
      },
      end(text) {
        resolve({ status: this.status, body: text ? JSON.parse(text) : null });
      },
    };
    const handled = handler(req, res, new URL(API_PREFIX + path, "http://127.0.0.1"));
    assert.equal(handled, true, `${method} ${path} не обработан`);
  });
}

test("REST: таблица маршрутов совпадает с docs/WEB_API.md в обе стороны", () => {
  const { handler } = makeApi();
  const documented = new Set([...readFileSync(WEB_API, "utf8").matchAll(/\b(GET|POST) +`?(\/api\/v1\/[a-z/_-]+)/g)].map((m) => `${m[1]} ${m[2]}`));
  documented.delete(`GET ${API_PREFIX}/bridge`); // WebSocket моста, не REST
  const routes = new Set(handler.routes);
  assert.equal(routes.size, handler.routes.length, "маршрут повторяется");
  for (const r of routes) assert.ok(documented.has(r), `${r} нет в docs/WEB_API.md`);
  for (const r of documented) assert.ok(routes.has(r), `${r} описан в docs/WEB_API.md, но в таблице маршрутов его нет`);
});

test("REST: порядок проверок — выключено раньше токена, потом токен и роль; исключение обработчика — 500", async () => {
  const { handler, controls } = makeApi({ extra: () => ({}) });
  // функция выключена: 404 с причиной, даже без токена (а не 401)
  assert.deepEqual(await call(handler, "POST", "/donations/emulate"), { status: 404, body: { ok: false, reason: "emulator_off" } });
  assert.deepEqual(await call(handler, "GET", "/moderation"), { status: 404, body: { ok: false, reason: "moderation_off" } });
  assert.deepEqual(await call(handler, "POST", "/donations/webhook", { body: {} }), { status: 404, body: { ok: false, reason: "webhook_off" } });
  // нет маршрута, в том числе другой метод на тот же путь
  assert.deepEqual(await call(handler, "GET", "/nope"), { status: 404, body: { ok: false, reason: "not_found" } });
  assert.deepEqual(await call(handler, "GET", "/mode"), { status: 404, body: { ok: false, reason: "not_found" } });
  // токен: без него 401, чужая подпись 401, роль не та — 403; health — без токена
  assert.equal((await call(handler, "GET", "/health")).status, 200);
  assert.deepEqual(await call(handler, "GET", "/state"), { status: 401, body: { ok: false, reason: "no_token" } });
  assert.deepEqual(await call(handler, "GET", "/state", { token: "forged" }), { status: 401, body: { ok: false, reason: "bad_token" } });
  assert.equal((await call(handler, "GET", "/state", { token: "ov" })).status, 200, "чтение — любой роли");
  assert.deepEqual(await call(handler, "POST", "/mode", { token: "app", body: { mode: "show" } }), { status: 403, body: { ok: false, reason: "forbidden" } });
  assert.deepEqual(await call(handler, "POST", "/mode", { token: "op", body: { mode: "show" } }), { status: 200, body: { ok: true } });
  assert.deepEqual(controls, [{ type: "control.mode", d: { mode: "show" } }], "наверх ушла только команда оператора");
  // воздействие без источника — отказ до ведра и до режима; в CLEAN RUN оно не уходит наверх
  assert.deepEqual(await call(handler, "POST", "/chaos", { token: "app", body: { effect: "fog" } }), { status: 400, body: { ok: false, reason: "bad_source" } });
  assert.deepEqual(await call(handler, "POST", "/chaos", { token: "app", body: { effect: "fog", source: "site" } }), { status: 409, body: { ok: false, reason: "clean_mode" } });
  assert.equal(controls.length, 1);
  assert.equal(handler.stats.unauthorized, 3, "отказы: без токена, чужая подпись, не та роль");

  // обработчик бросил исключение (синхронно) — 500, ответ не повисает
  const broken = makeApi({
    extra: () => {
      throw new Error("сломано");
    },
  });
  assert.deepEqual(await call(broken.handler, "GET", "/state", { token: "op" }), { status: 500, body: { ok: false, reason: "service_error" } });
});
