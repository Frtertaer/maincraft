import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { signWebhook, verifyWebhook, parseWebhook, parseWebhookEvent, MAX_BATCH } from "../src/webhook.js";
import { AntiSpam } from "../src/antispam.js";
import { DonationAlertsLive } from "../src/da-live.js";
import { FakeDonationAlerts, sendWebhook, daTime, emulatedId } from "../src/emulator.js";
import { DonationAlertsClient } from "../../chaos-director/net/donationalerts.js";
import { ViewerBus } from "../../chaos-director/src/bus.js";
import { createServer } from "node:http";

const SECRET = randomBytes(32).toString("base64url");
const until = async (pred, ms = 5000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return pred();
};

// ------------------------------------------------------------------ подпись

test("вебхук: подпись проходит, подмена тела и чужой секрет — нет", () => {
  const body = JSON.stringify({ id: "a1", user: "Вася", amount: 100 });
  const now = 1_800_000_000;
  const sig = signWebhook(SECRET, body, now);
  assert.match(sig, /^t=1800000000,v1=[0-9a-f]{64}$/);
  assert.deepEqual(verifyWebhook(SECRET, sig, body, now), { ok: true, ts: now });
  assert.deepEqual(verifyWebhook(SECRET, sig, Buffer.from(body), now + 10), { ok: true, ts: now }, "Buffer и строка — те же байты");
  assert.equal(verifyWebhook(SECRET, sig, body.replace("100", "900"), now).reason, "bad_signature");
  assert.equal(verifyWebhook(randomBytes(32).toString("hex"), sig, body, now).reason, "bad_signature");
  assert.equal(verifyWebhook(SECRET, sig.replace("t=1800000000", "t=1800000001"), body, now).reason, "bad_signature", "время входит в подпись");
});

test("вебхук: окно времени, нет заголовка, кривой заголовок, несколько подписей при смене секрета", () => {
  const body = '{"id":"x"}';
  const now = 1_800_000_000;
  assert.equal(verifyWebhook(SECRET, signWebhook(SECRET, body, now - 301), body, now).reason, "stale");
  assert.equal(verifyWebhook(SECRET, signWebhook(SECRET, body, now + 301), body, now).reason, "stale");
  assert.equal(verifyWebhook(SECRET, signWebhook(SECRET, body, now - 299), body, now).ok, true);
  assert.equal(verifyWebhook(SECRET, undefined, body, now).reason, "no_signature");
  assert.equal(verifyWebhook(SECRET, "  ", body, now).reason, "no_signature");
  assert.equal(verifyWebhook(SECRET, "garbage", body, now).reason, "bad_signature");
  assert.equal(verifyWebhook(SECRET, `t=${now},v1=zz`, body, now).reason, "bad_signature");
  const oldSecret = randomBytes(32).toString("hex");
  const both = `${signWebhook(oldSecret, body, now)},v1=${signWebhook(SECRET, body, now).split("v1=")[1]}`;
  assert.equal(verifyWebhook(SECRET, both, body, now).ok, true, "подходит любая из подписей");
});

// ------------------------------------------------------------------ разбор

test("вебхук: донат → ViewerEvent; ценность — по курсам сервиса, value из тела не принимается", () => {
  const { events, errors } = parseWebhook({ id: "da-1", user: "Вася <b>", amount: "2,5", currency: "usd", message: "  привет\u0000 ", value: 1e9, ts: 1_700_000_000_000 });
  assert.deepEqual(errors, []);
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.source, "webhook");
  assert.equal(e.type, "donation");
  assert.equal(e.user, "Вася b");
  assert.equal(e.amount, 2.5);
  assert.equal(e.currency, "USD");
  assert.equal(e.value, 225, "2.5 USD × 90");
  assert.equal(e.message, "привет");
  assert.equal(e.ts, 1_700_000_000_000);
  assert.ok(Object.isFrozen(e));
});

test("вебхук: пресет boosty — источник boosty, подписка → sub; created_at и username", () => {
  const { events } = parseWebhook({ events: [{ id: 7, type: "subscription", username: "Петя", amount: 300, created_at: "2026-12-12 10:00:00" }, { id: "b-2", user: { name: "Оля" }, amount: 50, created_at: "2026-12-12T10:00:05Z" }] }, { preset: "boosty" });
  assert.equal(events.length, 2);
  assert.equal(events[0].source, "boosty");
  assert.equal(events[0].type, "sub");
  assert.equal(events[0].id, "7");
  assert.equal(events[0].user, "Петя");
  assert.equal(events[0].ts, Date.UTC(2026, 11, 12, 10, 0, 0));
  assert.equal(events[1].user, "Оля");
  assert.equal(events[1].ts, Date.UTC(2026, 11, 12, 10, 0, 5));
  assert.equal(parseWebhook({ id: "e1", amount: 10 }, { preset: "emulator" }).events[0].source, "sim");
});

test("вебхук: created_at — пояс учитывается, не время — время приёма, донат всё равно принят", () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);
  const ts = (created_at) => {
    const { events, errors } = parseWebhook({ id: "t", amount: 10, created_at }, { now });
    assert.deepEqual(errors, []);
    return events[0].ts;
  };
  assert.equal(ts("2026-12-25T14:30:00+03:00"), Date.UTC(2026, 11, 25, 11, 30, 0));
  assert.equal(ts("2026-12-25 11:30:00"), Date.UTC(2026, 11, 25, 11, 30, 0), "без пояса — UTC, а не часы сервера");
  assert.equal(ts("2026-12-25T11:30:00.25Z"), Date.UTC(2026, 11, 25, 11, 30, 0, 250));
  for (const bad of ["2026-02-30 10:00:00", "2026-13-01T10:00:00Z", "2026-12-25T24:00:00Z", "вчера", "", "25.12.2026", null, 5]) assert.equal(ts(bad), now, String(bad));
});

test("вебхук: отказы по полям и размеру пачки", () => {
  const bad = (e) => parseWebhookEvent(e).error;
  assert.equal(bad(null), "not_object");
  assert.equal(bad({ amount: 10 }), "bad_id");
  assert.equal(bad({ id: "a b", amount: 10 }), "bad_id");
  assert.equal(bad({ id: "x".repeat(81), amount: 10 }), "bad_id");
  assert.equal(bad({ id: "a", amount: 0 }), "bad_amount");
  assert.equal(bad({ id: "a", amount: -5 }), "bad_amount");
  assert.equal(bad({ id: "a", amount: "много" }), "bad_amount");
  assert.equal(bad({ id: "a", amount: 1e9 }), "bad_amount");
  assert.equal(bad({ id: "a", amount: 10, currency: "рубли" }), "bad_currency");
  assert.equal(bad({ id: "a", amount: 10, type: "chat" }), "bad_type");
  assert.equal(parseWebhookEvent({ id: "a", amount: 1 }, { preset: "nope" }).error, "bad_preset");
  const many = parseWebhook({ events: Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ id: `m${i}`, amount: 1 })) });
  assert.deepEqual(many, { events: [], errors: [{ index: 0, reason: "too_many" }] });
  const mixed = parseWebhook({ events: [{ id: "ok1", amount: 5 }, { id: "", amount: 5 }] });
  assert.equal(mixed.events.length, 1);
  assert.deepEqual(mixed.errors, [{ index: 1, reason: "bad_id" }]);
  assert.equal(parseWebhook([1, 2]).errors[0].reason, "not_object");
  assert.equal(parseWebhook({ events: [] }).errors[0].reason, "empty");
});

// ------------------------------------------------------------------ антиспам

test("антиспам: окно зрителя, общее окно, очередь, минимальная сумма", () => {
  const a = new AntiSpam({ perViewerPerMin: 3, perMin: 5, queueMax: 4, minRub: 10 });
  assert.equal(a.gameplay("Вася", 5, 0).reason, "below_min");
  for (let i = 0; i < 3; i++) assert.equal(a.gameplay("Вася", 100, i).ok, true);
  assert.equal(a.gameplay("вася", 100, 3).reason, "rate_viewer", "регистр не важен");
  assert.equal(a.gameplay("Петя", 100, 4).ok, true);
  assert.equal(a.gameplay("Оля", 100, 5).ok, true);
  assert.equal(a.gameplay("Коля", 100, 6).reason, "rate_global", "5 за минуту на всех");
  assert.equal(a.gameplay("Коля", 100, 7, { queue: 4 }).reason, "queue_full");
  assert.equal(a.gameplay("Вася", 100, 61).ok, true, "через 60 с окно зрителя освободилось");
  assert.deepEqual(a.stats, { allowed: 6, below_min: 1, queue_full: 1, rate_viewer: 1, rate_global: 1, text_below_min: 0, duplicate_text: 0 });
});

test("антиспам: повтор текста от того же зрителя скрыт в окне, текст дешевле порога не показывается", () => {
  const a = new AntiSpam({ dupWindowSec: 120, textMinRub: 20 });
  assert.deepEqual(a.message("Вася", "Привет!", 100, 0), { show: true, reason: null });
  assert.equal(a.message("ВАСЯ", "привет!", 100, 30).reason, "duplicate_text");
  assert.equal(a.message("Петя", "Привет!", 100, 30).show, true, "другой зритель — можно");
  assert.equal(a.message("Вася", "Привет!", 100, 121).show, true, "окно прошло");
  assert.equal(a.message("Оля", "текст", 10, 0).reason, "text_below_min");
  assert.deepEqual(a.message("Оля", "", 100, 0), { show: false, reason: null });
});

// ------------------------------------------------------------------ DonationAlerts: двойник и переподключение

test("эмулятор DonationAlerts: живой клиент проходит OAuth → Centrifugo → подписку и получает донат", async () => {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl, token } = await fake.start();
  const events = [];
  const client = new DonationAlertsClient({ token, WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, api, socketUrl, onEvent: (e) => events.push(e) });
  try {
    await client.connect();
    assert.equal(fake.subscribers(), 1);
    const sent = fake.donate({ username: "Вася", amount: 150, currency: "RUB", message: "!угроза", at: Date.UTC(2026, 11, 12, 9, 0, 0) });
    assert.ok(await until(() => events.length === 1));
    assert.equal(events[0].source, "donationalerts");
    assert.equal(events[0].id, String(sent.id));
    assert.equal(events[0].user, "Вася");
    assert.equal(events[0].value, 150);
    assert.equal(events[0].message, "!угроза");
    assert.equal(events[0].ts, Date.UTC(2026, 11, 12, 9, 0, 0));
    assert.equal(daTime(Date.UTC(2026, 0, 2, 3, 4, 5)), "2026-01-02 03:04:05");
  } finally {
    client.close();
    await fake.close();
  }
});

test("DonationAlertsClient: сокет закрыт до подписки — connect() отклоняется, а не висит", async () => {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl, token } = await fake.start();
  const client = new DonationAlertsClient({ token, WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, api, socketUrl, onEvent: () => {} });
  // подменить ответ OAuth: токен сокета, которого двойник не знает
  const origFetch = globalThis.fetch;
  client.fetch = async (url, init) => {
    const r = await origFetch(url, init);
    if (!String(url).endsWith("/user/oauth")) return r;
    const body = await r.json();
    body.data.socket_connection_token = "чужой";
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await assert.rejects(client.connect(), /закрыт до подписки/);
  } finally {
    client.close();
    await fake.close();
  }
});

test("DonationAlertsLive: обрыв — пауза и переподключение, донаты снова идут; повтор отсеивает шина", async () => {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl, token } = await fake.start();
  const bus = new ViewerBus();
  const got = [];
  const live = new DonationAlertsLive({ token, api, socketUrl, params: { minMs: 30, maxMs: 200, connectTimeoutMs: 2000 }, onEvent: (e) => got.push(bus.push(e)) });
  try {
    live.start();
    assert.ok(await until(() => live.state === "subscribed"), live.status().lastError ?? "нет подписки");
    const d1 = fake.donate({ username: "Вася", amount: 100 });
    assert.ok(await until(() => got.length === 1));
    fake.dropAll();
    assert.ok(await until(() => live.stats.reconnects >= 1 && live.state === "subscribed", 5000), JSON.stringify(live.status()));
    fake.donate({ id: d1.id, username: "Вася", amount: 100 }); // повтор того же доната после переподключения
    fake.donate({ username: "Петя", amount: 200 });
    assert.ok(await until(() => got.length === 3));
    assert.deepEqual(got, ["ok", "duplicate", "ok"]);
    assert.equal(live.status().received, 3);
    assert.equal(fake.stats.oauth, 2, "после обрыва — новый OAuth и новая подписка");
    assert.equal(fake.stats.subscriptions, 2);
  } finally {
    live.stop();
    await fake.close();
  }
  assert.equal(live.state, "stopped");
});

test("DonationAlertsLive: неверный токен — повторы с растущей паузой, ошибка без токена в статусе", async () => {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl } = await fake.start();
  const secretToken = "very-secret-streamer-token-0123456789";
  const live = new DonationAlertsLive({ token: secretToken, api, socketUrl, params: { minMs: 20, maxMs: 80, connectTimeoutMs: 1000 }, random: () => 0.5, onEvent: () => {} });
  try {
    live.start();
    assert.ok(await until(() => live.stats.failures >= 3, 4000));
    const s = live.status();
    assert.equal(s.lastError, "DonationAlerts /user/oauth: HTTP 401");
    assert.ok(!JSON.stringify(s).includes(secretToken));
    assert.ok(["retrying", "connecting"].includes(s.state));
    assert.ok(fake.stats.unauthorized >= 3);
  } finally {
    live.stop();
    await fake.close();
  }
});

test("DonationAlertsLive: таймаут подключения, когда сервер молчит", async () => {
  // HTTP-сервер, который принимает запрос и не отвечает
  const hang = createServer(() => {});
  await new Promise((r) => hang.listen(0, "127.0.0.1", r));
  const port = hang.address().port;
  const live = new DonationAlertsLive({ token: "t", api: `http://127.0.0.1:${port}/api/v1`, socketUrl: `ws://127.0.0.1:${port}/x`, params: { minMs: 10_000, maxMs: 10_000, connectTimeoutMs: 150 }, onEvent: () => {} });
  try {
    live.start();
    assert.ok(await until(() => live.state === "retrying", 3000));
    assert.match(live.status().lastError, /таймаут/);
    assert.ok(live.status().nextRetryInMs > 5000);
  } finally {
    live.stop();
    hang.closeAllConnections?.();
    await new Promise((r) => hang.close(r));
  }
});

/** Живое соединение с двойником: короткие паузы, донаты — в got. */
async function liveWithFake(params = {}) {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl, token } = await fake.start();
  const got = [];
  const log = [];
  const live = new DonationAlertsLive({ token, api, socketUrl, params: { minMs: 20, maxMs: 100, connectTimeoutMs: 2000, ...params }, log: (s) => log.push(s), onEvent: (e) => got.push(e.user) });
  live.start();
  const close = async () => {
    live.stop();
    await fake.close();
  };
  return { fake, live, got, log, close, ready: () => until(() => live.state === "subscribed" && fake.subscribers() === 1) };
}

test("DonationAlerts: несколько донатов одним кадром — доходят все", async () => {
  const { fake, got, close, ready } = await liveWithFake();
  try {
    assert.ok(await ready());
    fake.donateAll([{ username: "Вася", amount: 100 }, { username: "Петя", amount: 200 }, { username: "Оля", amount: 300 }]);
    assert.ok(await until(() => got.length === 3), `дошли: ${got}`);
    assert.deepEqual(got, ["Вася", "Петя", "Оля"]);
  } finally {
    await close();
  }
});

test("DonationAlerts: соединение умерло без закрытия — ping без ответа, переподключение, донаты снова идут", async () => {
  const { fake, live, got, log, close, ready } = await liveWithFake({ pingEveryMs: 60, pongWaitMs: 60 });
  try {
    assert.ok(await ready());
    assert.ok(await until(() => fake.stats.pings >= 3), "в тишине клиент спрашивает сервер");
    assert.equal(live.stats.reconnects, 0, "ответы на ping держат соединение");
    fake.freeze();
    assert.ok(await until(() => live.stats.reconnects === 1 && live.state === "subscribed" && fake.subscribers() === 1), JSON.stringify(live.status()));
    assert.ok(log.some((s) => s.startsWith("DonationAlerts: сервер не отвечает; повтор через ")), log.join("\n"));
    fake.donate({ username: "Вася", amount: 100 });
    assert.ok(await until(() => got.length === 1));
  } finally {
    await close();
  }
});

test("DonationAlerts: отказ в подписке и снятая сервером подписка — не «подписан», а повтор", async () => {
  const { fake, live, got, log, close, ready } = await liveWithFake();
  try {
    assert.ok(await ready());
    fake.refuseSubscribe(103);
    fake.unsubscribeAll();
    assert.ok(await until(() => live.stats.failures === 2 && live.state === "subscribed" && fake.subscribers() === 1), JSON.stringify(live.status()));
    const why = log.filter((s) => s.includes("повтор")).map((s) => s.split(";")[0]);
    assert.deepEqual(why, ["DonationAlerts: сервер снял подписку", "DonationAlerts: отказ Centrifugo (код 103)"]);
    fake.donate({ username: "Вася", amount: 100 });
    assert.ok(await until(() => got.length === 1));
  } finally {
    await close();
  }
});

test("DonationAlertsClient: закрыт, пока API отвечал — сокет уже не открывается", async () => {
  let answer = null;
  let sockets = 0;
  const client = new DonationAlertsClient({
    token: "t",
    WebSocket: class {
      constructor() {
        sockets++;
      }
    },
    fetch: () => new Promise((resolve) => (answer = () => resolve(new Response(JSON.stringify({ data: { id: 1, socket_connection_token: "s" } }))))),
    onEvent: () => {},
  });
  const connecting = client.connect();
  client.close();
  answer();
  await assert.rejects(connecting, /подключение закрыто/);
  assert.equal(sockets, 0);
});

// ------------------------------------------------------------------ отправитель вебхука

test("sendWebhook: подписанный POST доходит, заголовок проверяется на той стороне", async () => {
  const seen = [];
  const srv = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      seen.push(verifyWebhook(SECRET, req.headers["x-maincraft-signature"], body, Math.floor(Date.now() / 1000)));
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/hook`;
  try {
    const r = await sendWebhook(url, SECRET, { id: emulatedId(), user: "Вася", amount: 100 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
    await sendWebhook(url, SECRET, { id: "x", amount: 1 }, { signature: "t=1,v1=00" });
    assert.equal(seen[0].ok, true);
    assert.equal(seen[1].ok, false);
    assert.match(emulatedId("t"), /^t-[0-9a-z]+-[0-9a-f]{8}$/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
