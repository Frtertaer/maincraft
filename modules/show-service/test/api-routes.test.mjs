// Таблица маршрутов REST (R1.g): каждый маршрут достижим, чужой метод и путь — 404, /bridge и пути вне /api/v1 —
// не наши, исключение в обработчике — 500 service_error. Сквозное поведение маршрутов — в service.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { apiHandler } from "../src/api.js";
import { API_PREFIX } from "../src/config.js";

function fakeReq(method, path, { headers = {}, body = "" } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = API_PREFIX + path;
  req.headers = headers;
  setImmediate(() => {
    if (body) req.emit("data", Buffer.from(body));
    req.emit("end");
  });
  return req;
}

function fakeRes() {
  let done;
  const res = {
    headersSent: false,
    status: 0,
    headers: {},
    body: "",
    finished: new Promise((r) => (done = r)),
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(text = "") {
      this.body = text;
      done();
    },
  };
  return res;
}

function make({ donations = null, verify = () => ({ ok: true, role: "operator", sub: "t" }), modeState } = {}) {
  const hub = { modeState: modeState ?? (() => ({ mode: "show" })), clients: new Set(), isShow: () => true };
  const upstream = { status: () => ({ state: "open" }), world: { ready: false, tick: 0, entities: new Map() }, control: async () => ({ ok: true }) };
  const events = { nextId: 1, since: () => ({ events: [] }) };
  const cfg = { cors: [], restControlPerSec: 100, apiSecret: "x".repeat(32) };
  return apiHandler({ cfg, hub, upstream, events, last: {}, now: () => Date.now(), startedAt: Date.now(), donations, verify });
}

async function call(h, method, path, opts) {
  const req = fakeReq(method, path, opts);
  const res = fakeRes();
  const url = new URL(req.url, "http://127.0.0.1");
  const handled = h(req, res, url);
  if (!handled) return { handled };
  await res.finished;
  return { handled, status: res.status, body: res.body ? JSON.parse(res.body) : null };
}

const auth = { authorization: "Bearer t" };

test("маршруты: каждый достижим (не 404 not_found), чужой метод и путь — 404, /bridge и вне API — не наши", async () => {
  const donations = {
    cfg: { webhookSecret: "s".repeat(32), emulator: true, rates: {} },
    rejected() {},
    accept: () => ({ accepted: 1 }),
    moderationView: () => ({ queue: [] }),
    moderate: () => ({ ok: true }),
  };
  const h = make({ donations });
  const routes = [
    ["GET", "/health"],
    ["GET", "/state"],
    ["GET", "/events"],
    ["POST", "/mode", '{"mode":"show"}'],
    ["POST", "/chaos", '{"effect":"taunt"}'],
    ["POST", "/donations/webhook", "{}"],
    ["POST", "/donations/webhook/boosty", "{}"],
    ["POST", "/donations/emulate", '{"user":"a","amount":100}'],
    ["GET", "/moderation"],
    ["POST", "/moderation/approve", '{"id":"x"}'],
    ["POST", "/moderation/remove", '{"id":"x"}'],
    ["POST", "/moderation/block", '{"donor":"x"}'],
    ["POST", "/moderation/unblock", '{"donor":"x"}'],
  ];
  for (const [method, path, body] of routes) {
    const r = await call(h, method, path, { headers: auth, body });
    assert.equal(r.handled, true, `${method} ${path}`);
    assert.notEqual(r.body?.reason, "not_found", `${method} ${path}: ${JSON.stringify(r.body)}`);
  }
  for (const [method, path] of [
    ["POST", "/health"],
    ["GET", "/mode"],
    ["DELETE", "/state"],
    ["POST", "/moderation/destroy"],
    ["GET", "/nope"],
  ]) {
    const r = await call(h, method, path, { headers: auth });
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.equal(r.body.reason, "not_found");
  }
  assert.equal((await call(h, "GET", "/bridge")).handled, false);
  const outside = fakeReq("GET", "/x");
  outside.url = "/overlay";
  assert.equal(h(outside, fakeRes(), new URL("/overlay", "http://127.0.0.1")), false);
  const opt = await call(h, "OPTIONS", "/state");
  assert.equal(opt.status, 204);
});

test("маршруты: без очереди донатов — 404 с причиной; без токена — 401 и счётчик; исключение — 500 service_error", async () => {
  const h = make({ verify: () => ({ ok: false, reason: "bad_signature" }) });
  assert.equal((await call(h, "POST", "/donations/webhook", { body: "{}" })).body.reason, "webhook_off");
  assert.equal((await call(h, "POST", "/donations/emulate", { body: "{}" })).body.reason, "emulator_off");
  assert.equal((await call(h, "GET", "/moderation")).body.reason, "moderation_off");
  const r = await call(h, "GET", "/state");
  assert.equal(r.status, 401);
  assert.equal(r.body.reason, "no_token");
  assert.equal((await call(h, "GET", "/events", { headers: auth })).body.reason, "bad_signature");
  assert.equal(h.stats.unauthorized, 2);
  // синхронное исключение обработчика не роняет сервис
  const bad = make({ modeState: () => { throw new Error("boom"); } });
  const e = await call(bad, "GET", "/health");
  assert.equal(e.status, 500);
  assert.equal(e.body.reason, "service_error");
});
