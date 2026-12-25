import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDonationAlerts } from "../src/adapters/donationalerts.js";
import { parseTwitch, TWITCH_SUBSCRIPTIONS } from "../src/adapters/twitch.js";
import { parseYouTube } from "../src/adapters/youtube.js";
import { DonationAlertsClient } from "../net/donationalerts.js";
import { TwitchEventSubClient } from "../net/twitch.js";
import { YouTubeChatPoller } from "../net/youtube.js";
import { RATES, TWITCH_SUB_USD } from "../src/events.js";

const flush = () => new Promise((r) => setImmediate(r));

/** Сокет-заглушка: записывает отправленное, сообщения подаёт тест. */
function fakeSocketClass() {
  const sockets = [];
  class FakeSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
    }
    send(s) {
      this.sent.push(JSON.parse(s));
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
    receive(obj) {
      return this.onmessage({ data: JSON.stringify(obj) });
    }
  }
  return { FakeSocket, sockets };
}

/** fetch-заглушка: ответы по пути, журнал запросов. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) return { ok: false, status: 404, json: async () => ({}) };
    const body = typeof route === "function" ? route(url, init) : route;
    return { ok: true, status: 200, json: async () => body };
  };
  return { fn, calls };
}

const DA_DONATION = {
  id: 30123,
  name: "donation",
  username: "ТёмныйКрипер",
  message_type: "text",
  message: "!немезида агрессия Гриша",
  amount: 500,
  currency: "RUB",
  is_shown: 0,
  created_at: "2026-12-07 18:30:05",
  shown_at: null,
};

test("DonationAlerts: обёртка Centrifugo и голый донат, время UTC, аудио без текста, служебное пропускается", () => {
  const wrapped = { result: { channel: "$alerts:donation_42", data: { seq: 7, data: DA_DONATION } } };
  const [e] = parseDonationAlerts(wrapped);
  assert.equal(e.id, "30123");
  assert.equal(e.source, "donationalerts");
  assert.equal(e.type, "donation");
  assert.equal(e.user, "ТёмныйКрипер");
  assert.equal(e.value, 500);
  assert.equal(e.message, "!немезида агрессия Гриша");
  assert.equal(e.ts, Date.UTC(2026, 11, 7, 18, 30, 5));
  assert.deepEqual(parseDonationAlerts(JSON.stringify(DA_DONATION)), parseDonationAlerts(wrapped));
  const [audio] = parseDonationAlerts({ ...DA_DONATION, message_type: "audio", message: "https://..." });
  assert.equal(audio.message, "");
  const [usd] = parseDonationAlerts({ ...DA_DONATION, amount: 3, currency: "USD" });
  assert.equal(usd.value, 3 * RATES.USD);
  assert.deepEqual(parseDonationAlerts({ id: 1, result: { client: "x" } }), []);
  assert.deepEqual(parseDonationAlerts({ ...DA_DONATION, name: "subscription" }), []);
  const [noTime] = parseDonationAlerts({ ...DA_DONATION, created_at: null }, { now: 12345 });
  assert.equal(noTime.ts, 12345);
  const [never] = parseDonationAlerts({ ...DA_DONATION, created_at: "2026-02-30 10:00:00" }, { now: 12345 });
  assert.equal(never.ts, 12345, "несуществующая дата — время приёма, а не март");
});

test("DonationAlertsClient: OAuth → сокет → подписка на канал → донаты", async () => {
  const { FakeSocket, sockets } = fakeSocketClass();
  const { fn, calls } = fakeFetch({
    "/api/v1/user/oauth": { data: { id: 42, socket_connection_token: "sock-token" } },
    "/api/v1/centrifuge/subscribe": (url, init) => {
      const body = JSON.parse(init.body);
      return { channels: body.channels.map((channel) => ({ channel, token: "channel-token" })) };
    },
  });
  const events = [];
  const statuses = [];
  const client = new DonationAlertsClient({ token: "user-token", WebSocket: FakeSocket, fetch: fn, onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s) });
  const ready = client.connect();
  await flush();
  const ws = sockets[0];
  assert.ok(ws, "сокет открыт после OAuth");
  assert.equal(calls[0].init.headers.Authorization, "Bearer user-token");
  ws.onopen();
  assert.deepEqual(ws.sent[0], { params: { token: "sock-token" }, id: 1 });
  await ws.receive({ id: 1, result: { client: "client-1" } });
  await flush();
  assert.deepEqual(JSON.parse(calls[1].init.body), { channels: ["$alerts:donation_42"], client: "client-1" });
  assert.deepEqual(ws.sent[1], { params: { channel: "$alerts:donation_42", token: "channel-token" }, method: 1, id: 2 });
  await ws.receive({ id: 2, result: {} });
  await ready;
  await ws.receive({ result: { channel: "$alerts:donation_42", data: { seq: 1, data: DA_DONATION } } });
  await ws.receive({ result: { channel: "$alerts:other", data: { seq: 1, data: { ...DA_DONATION, id: 9 } } } });
  assert.equal(events.length, 1);
  assert.equal(events[0].id, "30123");
  assert.deepEqual(statuses, ["connecting", "subscribed"]);
  client.close();
  assert.ok(ws.closed);
});

test("DonationAlertsClient: ошибка OAuth отклоняет подключение", async () => {
  const { FakeSocket } = fakeSocketClass();
  const { fn } = fakeFetch({});
  const client = new DonationAlertsClient({ token: "t", WebSocket: FakeSocket, fetch: fn, onEvent: () => {} });
  await assert.rejects(client.connect(), /HTTP 404/);
  assert.throws(() => new DonationAlertsClient({ WebSocket: FakeSocket, fetch: fn }), /токена/);
});

const twitchMsg = (type, event, id = "m1") => ({
  metadata: { message_id: id, message_type: "notification", message_timestamp: "2026-12-07T18:30:05.123Z", subscription_type: type },
  payload: { subscription: { type }, event },
});

test("Twitch: битсы, подписки, подарки, продления, чат; служебные сообщения пропускаются", () => {
  const [cheer] = parseTwitch(twitchMsg("channel.cheer", { is_anonymous: false, user_name: "Wolf", bits: 500, message: "Cheer500 !угроза" }));
  assert.equal(cheer.type, "cheer");
  assert.equal(cheer.value, 500 * RATES.BITS);
  assert.equal(cheer.ts, Date.parse("2026-12-07T18:30:05.123Z"));
  const [anon] = parseTwitch(twitchMsg("channel.cheer", { is_anonymous: true, user_name: null, bits: 100, message: "" }));
  assert.equal(anon.user, "Аноним");
  assert.deepEqual(parseTwitch(twitchMsg("channel.subscribe", { user_name: "Fox", tier: "1000", is_gift: true })), []);
  const [sub] = parseTwitch(twitchMsg("channel.subscribe", { user_name: "Fox", tier: "2000", is_gift: false }));
  assert.equal(sub.amount, TWITCH_SUB_USD[2000]);
  const [gift] = parseTwitch(twitchMsg("channel.subscription.gift", { user_name: "Big", total: 5, tier: "1000", is_anonymous: false }));
  assert.equal(gift.amount, +(5 * TWITCH_SUB_USD[1000]).toFixed(2));
  const [resub] = parseTwitch(twitchMsg("channel.subscription.message", { user_name: "Fox", tier: "3000", message: { text: "!мутация сталкер" } }));
  assert.equal(resub.message, "!мутация сталкер");
  assert.equal(resub.amount, TWITCH_SUB_USD[3000]);
  const [chat] = parseTwitch(twitchMsg("channel.chat.message", { chatter_user_name: "Lil", message: { text: "!2" } }));
  assert.equal(chat.type, "chat");
  assert.equal(chat.value, 0);
  assert.deepEqual(parseTwitch({ metadata: { message_type: "session_keepalive" }, payload: {} }), []);
  assert.deepEqual(parseTwitch(twitchMsg("channel.follow", { user_name: "x" })), []);
});

test("TwitchEventSubClient: welcome → подписки Helix, повтор уведомления отсеян, переподключение без новых подписок", async () => {
  const { FakeSocket, sockets } = fakeSocketClass();
  const { fn, calls } = fakeFetch({ "/helix/eventsub/subscriptions": { data: [{ status: "enabled" }] } });
  const events = [];
  const statuses = [];
  const client = new TwitchEventSubClient({ token: "tw", clientId: "cid", broadcasterId: "77", userId: "88", WebSocket: FakeSocket, fetch: fn, onEvent: (e) => events.push(e), onStatus: (s, info) => statuses.push([s, info?.type ?? info?.session ?? null]) });
  const ready = client.connect();
  const ws = sockets[0];
  await ws.receive({ metadata: { message_type: "session_welcome" }, payload: { session: { id: "S1" } } });
  await ready;
  assert.equal(calls.length, TWITCH_SUBSCRIPTIONS.length);
  const chatSub = JSON.parse(calls.find((c) => JSON.parse(c.init.body).type === "channel.chat.message").init.body);
  assert.deepEqual(chatSub.condition, { broadcaster_user_id: "77", user_id: "88" });
  assert.deepEqual(chatSub.transport, { method: "websocket", session_id: "S1" });
  assert.equal(calls[0].init.headers["Client-Id"], "cid");
  const cheer = twitchMsg("channel.cheer", { user_name: "Wolf", bits: 300, message: "" }, "n1");
  await ws.receive(cheer);
  await ws.receive(cheer);
  assert.equal(events.length, 1, "повтор уведомления отсеян");
  // переподключение: новый сокет, подписки переносит Twitch, старый закрывается после welcome
  await ws.receive({ metadata: { message_type: "session_reconnect" }, payload: { session: { reconnect_url: "wss://eventsub.wss.twitch.tv/ws?reconnect=1" } } });
  const ws2 = sockets[1];
  assert.equal(ws2.url, "wss://eventsub.wss.twitch.tv/ws?reconnect=1");
  await ws2.receive({ metadata: { message_type: "session_welcome" }, payload: { session: { id: "S1" } } });
  await flush();
  assert.equal(calls.length, TWITCH_SUBSCRIPTIONS.length, "после reconnect подписки не создаются заново");
  assert.ok(ws.closed);
  await ws2.receive({ metadata: { message_type: "revocation" }, payload: { subscription: { type: "channel.cheer", status: "authorization_revoked" } } });
  assert.ok(statuses.some(([s, x]) => s === "revoked" && x === "channel.cheer"));
});

test("TwitchEventSubClient: отказ Helix отклоняет подключение", async () => {
  const { FakeSocket, sockets } = fakeSocketClass();
  const { fn } = fakeFetch({});
  const client = new TwitchEventSubClient({ token: "tw", clientId: "cid", broadcasterId: "77", WebSocket: FakeSocket, fetch: fn, onEvent: () => {} });
  const ready = client.connect();
  sockets[0].receive({ metadata: { message_type: "session_welcome" }, payload: { session: { id: "S1" } } });
  await assert.rejects(ready, /HTTP 404/);
});

const ytItem = (id, snippet, name = "Зритель") => ({ id, snippet: { publishedAt: "2026-12-07T18:30:05Z", ...snippet }, authorDetails: { displayName: name } });

test("YouTube: суперчат, суперстикер, спонсорство, чат; прочее пропускается", () => {
  const res = {
    items: [
      ytItem("a", { type: "superChatEvent", superChatDetails: { amountMicros: "250000000", currency: "RUB", userComment: "!приманка" } }),
      ytItem("b", { type: "superStickerEvent", superStickerDetails: { amountMicros: "2000000", currency: "USD" } }),
      ytItem("c", { type: "newSponsorEvent" }),
      ytItem("d", { type: "textMessageEvent", textMessageDetails: { messageText: "!1" } }),
      ytItem("e", { type: "messageDeletedEvent" }),
      { id: "f" },
    ],
  };
  const out = parseYouTube(res, { memberPrice: 2.99 });
  assert.deepEqual(out.map((e) => [e.id, e.type, e.value]), [
    ["a", "superchat", 250],
    ["b", "superchat", 2 * RATES.USD],
    ["c", "sub", +(2.99 * RATES.USD).toFixed(2)],
    ["d", "chat", 0],
  ]);
  assert.equal(out[0].message, "!приманка");
  assert.equal(out[0].ts, Date.parse("2026-12-07T18:30:05Z"));
});

test("YouTubeChatPoller: соблюдает pollingIntervalMillis, листает страницы, отсеивает повторы, ошибка — пауза 10 с", async () => {
  const pages = [
    { nextPageToken: "p2", pollingIntervalMillis: 2500, items: [ytItem("1", { type: "textMessageEvent", textMessageDetails: { messageText: "hi" } }), ytItem("2", { type: "superChatEvent", superChatDetails: { amountMicros: "100000000", currency: "RUB" } })] },
    { nextPageToken: "p3", pollingIntervalMillis: 300, items: [ytItem("2", { type: "superChatEvent", superChatDetails: { amountMicros: "100000000", currency: "RUB" } }), ytItem("3", { type: "textMessageEvent", textMessageDetails: { messageText: "!2" } })] },
  ];
  const urls = [];
  let n = 0;
  const fetch = async (url) => {
    urls.push(url);
    const page = pages[n++];
    return page ? { ok: true, json: async () => page } : { ok: false, status: 403, json: async () => ({}) };
  };
  const timers = [];
  const events = [];
  const poller = new YouTubeChatPoller({ liveChatId: "LC", apiKey: "k", fetch, setTimer: (fn, ms) => timers.push({ fn, ms }), onEvent: (e) => events.push(e) });
  await poller.start();
  assert.equal(timers[0].ms, 2500);
  await timers[0].fn();
  assert.equal(timers[1].ms, 1000, "не чаще раза в секунду");
  assert.ok(urls[1].includes("pageToken=p2"));
  assert.ok(urls[0].includes("liveChatId=LC") && urls[0].includes("key=k"));
  assert.deepEqual(events.map((e) => e.id), ["1", "2", "3"]);
  await timers[1].fn();
  assert.equal(timers[2].ms, 10000);
  poller.stop();
  await timers[2].fn();
  assert.equal(timers.length, 3, "после stop опрос не продолжается");
  assert.throws(() => new YouTubeChatPoller({ liveChatId: "LC", fetch, onEvent: () => {} }), /apiKey или token/);
});
