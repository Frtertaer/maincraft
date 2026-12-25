/**
 * Донаты сквозь сервис: настоящие сокеты, вместо сервера — двойник плагина, вместо DonationAlerts и LLM — локальные
 * двойники. Без SHOW_SERVICE_BIN — сервис на Node, с ним — на Rust: поведение и тексты лога одни.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridgeServer, issueToken } from "../../bridge/src/server.js";
import { BridgeClient } from "../../bridge/src/client.js";
import { CLASSIFIER_SYSTEM } from "../../moderation/src/classifier.js";
import { FakeDonationAlerts, sendWebhook } from "../../donations/src/emulator.js";
import { startService } from "../harness/start.mjs";

const BRIDGE_SECRET = "donations-test-bridge-secret-0123456789-ab";
const API_SECRET = "donations-test-api-secret-0123456789-abcdef";
const HOOK_SECRET = "donations-test-webhook-secret-0123456789-xyz";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(20);
  }
}

async function fakePlugin({ flags = { triggerGameplay: true, showTextInWorld: true } } = {}) {
  const executed = [];
  const srv = await startBridgeServer({
    secret: BRIDGE_SECRET,
    controls: {
      "control.chaos": (d) => {
        executed.push(d);
        const text = d.effect === "taunt" ? d.params?.text || "Зритель передаёт привет" : undefined;
        srv.hub.publish("chaos.event", { id: d.requestId, source: d.source, effect: d.effect, viewer: d.params?.donor ?? null, status: "executed", reason: null, target: "zombie", ...(text ? { text } : {}) });
        return { ok: true, target: "zombie", data: text ? { id: 101, text } : { id: 101, kind: "zombie" } };
      },
    },
  });
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    srv.hub.tick = tick;
    srv.hub.world([
      { id: 7, type: "player", x: 0, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 0 },
      { id: 101, type: "zombie", x: 4, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 0 },
    ]);
    if (tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 20, maxHealth: 20, food: 20, inventory: [], curses: [] });
    if (tick % 20 === 0) srv.hub.publish("telemetry.server", { tps: 20, mode: srv.hub.mode, donations: flags });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return {
    srv,
    executed,
    async close() {
      clearInterval(timer);
      await srv.close();
    },
  };
}

/** Настройки сервиса с донатами; url — мост плагина. */
const settings = (url, more = {}) => ({
  SHOW_API_SECRET: API_SECRET,
  SHOW_BRIDGE_URL: url,
  MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
  SHOW_HTTP_PORT: "0",
  SHOW_DONATIONS: "1",
  ...more,
});
/** Плагина нет: сервис работает в CLEAN RUN, донаты видны на оверлее. */
const NO_PLUGIN = "ws://127.0.0.1:9/bridge";

/** Токены ролей; sub виден в журнале модерации. */
function tokens() {
  const exp = Math.floor(Date.now() / 1000) + 600;
  const token = (role, sub) => issueToken(API_SECRET, { role, exp, ...(sub ? { sub } : {}) });
  return { app: token("app", "site"), operator: token("operator", "owner-console"), moderator: token("moderator", "mod-1"), overlay: token("overlay") };
}

/** REST от имени роли: {status, body}. */
function rest(service) {
  const call = async (path, token, init = {}) => {
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const r = await fetch(`${service.httpUrl}/api/v1${path}`, { ...init, headers });
    return { status: r.status, body: await r.json() };
  };
  return { get: call, post: (path, token, body) => call(path, token, { method: "POST", body: JSON.stringify(body) }) };
}

/** Клиент моста, который складывает сообщения в seen. */
function watcher(service, token, role, want) {
  const seen = [];
  const client = new BridgeClient({ url: service.url, token, role, want, onMessage: (m) => seen.push(m) });
  client.start();
  const of = (t) => seen.filter((m) => m.t === t).map((m) => m.d);
  return { client, of, find: (t, id) => of(t).find((d) => d.id === id) };
}

test("подписанный вебхук → очередь → плагин (show) → оверлей; подделка — 401; CLEAN RUN — только оверлей", async () => {
  const plugin = await fakePlugin();
  const service = await startService(
    settings(plugin.srv.url, {
      SHOW_DONATIONS_TRIGGER_GAMEPLAY: "1",
      SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: "1",
      SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET,
      SHOW_DONATIONS_EMULATOR: "1",
      SHOW_MODERATION_PLATFORMS: "kick",
      SHOW_MODERATION_TTS_DELAY_SEC: "2", // окно модератора: 2 с вместо 20, чтобы тест шёл быстро
    }),
  );
  const t = tokens();
  const { get, post } = rest(service);
  const overlay = watcher(service, t.overlay, "overlay", ["chaos", "donation", "mode"]);
  const mod = watcher(service, t.moderator, "moderator", ["donation", "mode"]);
  try {
    assert.ok(await until(async () => (await service.ready()) && overlay.client.state === "open" && mod.client.state === "open"));
    assert.deepEqual(overlay.client.welcome.labels, { ai: true }, "Kick: оверлей получил пометку «ИИ» в welcome");
    assert.equal((await post("/mode", t.app, { mode: "show" })).status, 403, "токен сайта (app) режим не меняет");
    assert.equal((await post("/mode", t.operator, { mode: "show" })).status, 200);
    assert.ok(await until(async () => (await service.mode()) === "show"));
    assert.ok(await until(async () => (await service.state()).donations.plugin?.triggerGameplay === true), "флаги плагина пришли в телеметрии");

    const hook = `${service.httpUrl}/api/v1/donations/webhook`;
    const r1 = await sendWebhook(hook, HOOK_SECRET, { id: "h-1", user: "Вася", amount: 100, message: "!насмешка привет, бот" });
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.body, { ok: true, accepted: 1, duplicates: 0, invalid: 0, errors: [] });
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "h-1", user: "Вася", amount: 100 })).body.duplicates, 1, "повтор вебхука");
    assert.equal((await sendWebhook(hook, "чужой-секрет-чужой-секрет-чужой-секрет-xx", { id: "h-2", user: "Злодей", amount: 99999 })).status, 401);
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "h-3", user: "Злодей", amount: 100 }, { ts: Math.floor(Date.now() / 1000) - 3600 })).body.reason, "stale");
    assert.deepEqual(await sendWebhook(hook, HOOK_SECRET, { id: "bad id", amount: 1 }), { status: 400, body: { ok: false, reason: "bad_request", errors: [{ index: 0, reason: "bad_id" }] } });
    const boosty = await sendWebhook(`${hook}/boosty`, HOOK_SECRET, { id: "b-1", type: "subscription", user: "Оля", amount: 300 });
    assert.equal(boosty.status, 200);

    // текст насмешки вышел в эфир после окна модератора (2 с), и только тогда плагин исполнил насмешку с ним;
    // оверлей получил донат, текст и заказ с id очереди, а не сырой ответ плагина
    const byVasya = (d) => d.effect === "taunt" && d.params?.donor === "Вася";
    assert.ok(await until(() => plugin.executed.some(byVasya)));
    const cmd = plugin.executed.find(byVasya);
    assert.equal(cmd.source, "donation");
    assert.equal(cmd.params.text, "привет, бот");
    assert.ok(await until(() => overlay.find("donation.text", "webhook:h-1")), "текст на оверлее");
    const executed = () => overlay.of("chaos.event").find((c) => c.status === "executed" && c.viewer === "Вася");
    assert.ok(await until(executed));
    assert.equal(executed().text, "привет, бот");
    assert.ok(await until(() => overlay.find("donation.event", "boosty:b-1")));
    assert.deepEqual(overlay.of("donation.event").map((d) => d.id).slice(0, 2), ["webhook:h-1", "boosty:b-1"]);
    const chaos = overlay.of("chaos.event");
    assert.match(chaos[0].id, /^d[0-9a-f]{6}-o\d+$/);
    const tag = chaos[0].id.split("-")[0];
    assert.ok(chaos.every((c) => c.id.startsWith(`${tag}-o`)), "сырые chaos.event плагина на команды очереди вниз не идут");
    assert.ok(chaos.some((c) => c.viewer === "Вася" && c.status === "deferred" && c.reason === "text_review"), "пока текст в окне — заказ ждёт");

    // модерация: очередь с сырым текстом — только operator и moderator; модератор снимает текст в окне 2 с
    assert.equal((await get("/moderation", t.app)).status, 403);
    assert.equal((await get("/moderation", t.overlay)).status, 403);
    // 600 ₽: цена насмешки после двух исполненных выросла — донат меньше ушёл бы в копилку, а не в очередь
    await sendWebhook(hook, HOOK_SECRET, { id: "h-5", user: "Гена", amount: 600, message: "!насмешка этот текст снимет модератор" });
    const view = (await get("/moderation", t.moderator)).body;
    assert.deepEqual(view.status.platforms, ["kick"]);
    assert.equal(view.status.ttsDelaySec, 2);
    const q5 = view.queue.find((x) => x.id === "webhook:h-5");
    assert.equal(q5.state, "delayed");
    assert.equal(q5.text, "!насмешка этот текст снимет модератор");
    assert.equal((await post("/moderation/remove", t.app, { id: "webhook:h-5" })).status, 403, "сайт текст не снимает");
    assert.deepEqual(await post("/moderation/remove", t.moderator, { id: "webhook:h-5" }), { status: 200, body: { ok: true, state: "removed" } });
    assert.deepEqual(await post("/moderation/remove", t.moderator, { id: "webhook:h-5" }), { status: 404, body: { ok: false, reason: "not_found" } });
    const byGena = (d) => d.effect === "taunt" && d.params?.donor === "Гена";
    assert.ok(await until(() => plugin.executed.some(byGena)), "снятый текст: насмешка идёт без него");
    assert.equal(plugin.executed.find(byGena).params.text, null);
    assert.equal((await post("/moderation/block", t.operator, {})).status, 400);
    assert.equal((await post("/moderation/nope", t.operator, { id: "x" })).status, 404);
    await sendWebhook(hook, HOOK_SECRET, { id: "h-4", user: "Оля", amount: 40, message: "всем удачи на стриме" });
    assert.ok(await until(async () => (await get("/moderation", t.operator)).body.queue.some((x) => x.id === "webhook:h-4")));
    assert.equal((await post("/moderation/approve", t.operator, { id: "webhook:h-4" })).status, 200);
    assert.ok(await until(() => overlay.find("donation.text", "webhook:h-4")));
    assert.deepEqual(overlay.find("donation.text", "webhook:h-4"), { id: "webhook:h-4", viewer: "Оля", amount: 40, currency: "RUB", message: "всем удачи на стриме", tts: "всем удачи на стриме", by: "moderator" });
    assert.ok(await until(() => mod.find("donation.text", "webhook:h-4")), "модератор видит донаты по мосту");
    assert.ok(!overlay.find("donation.text", "webhook:h-5"), "снятый текст на оверлей не пришёл");
    const h1 = overlay.find("donation.event", "webhook:h-1");
    assert.equal(h1.textState, "pending");
    assert.equal(h1.message, "", "до конца окна текста в карточке нет");
    const { journal } = (await get("/moderation?journal=20", t.operator)).body;
    assert.deepEqual(
      journal.filter((e) => ["webhook:h-1", "webhook:h-5", "webhook:h-4"].includes(e.id)).map((e) => [e.id, e.state, e.by]),
      [
        ["webhook:h-1", "released", "auto"],
        ["webhook:h-5", "removed", "moderator:mod-1"],
        ["webhook:h-4", "released", "operator:owner-console"],
      ],
    );

    // эмулятор (роль app); оверлею эмулятор недоступен
    assert.equal((await post("/donations/emulate", t.overlay, { user: "Тест", amount: 50 })).status, 403);
    const em = await post("/donations/emulate", t.app, { user: "Тест", amount: 50, message: "спасибо" });
    assert.equal(em.status, 200);
    assert.match(em.body.ids[0], /^sim:emu-/);

    // CLEAN RUN: донат виден на оверлее, в плагин не уходит ничего
    const before = plugin.executed.length;
    assert.equal((await post("/mode", t.operator, { mode: "clean" })).status, 200);
    assert.ok(await until(async () => (await service.mode()) === "clean"));
    await sendWebhook(hook, HOOK_SECRET, { id: "h-9", user: "Петя", amount: 600, message: "!немезида Гриша" });
    assert.ok(await until(() => overlay.find("donation.event", "webhook:h-9")));
    await sleep(1500);
    assert.equal(plugin.executed.length, before, "в CLEAN RUN в игру ничего");
    const h9 = overlay.find("donation.event", "webhook:h-9");
    assert.equal(h9.status, "overlay_only");
    assert.equal(h9.reason, "clean_mode");

    // состояние для сайта
    const st = (await get("/state", t.overlay)).body;
    assert.equal(st.donations.enabled, true);
    assert.equal(st.donations.triggerGameplay, true);
    assert.equal(st.donations.showTextInWorld, true);
    assert.equal(st.donations.gate, "clean_mode");
    assert.equal(st.donations.audit.lost, 0);
    assert.deepEqual(st.donations.adapters.webhook.rejected, { bad_signature: 1, stale: 1, bad_id: 1 });
    assert.equal(st.donations.adapters.boosty.accepted, 1);
    assert.equal(st.donations.adapters.emulator.accepted, 1);
    assert.deepEqual(st.donations.moderation.platforms, ["kick"]);
    assert.equal(st.donations.moderation.queue, undefined, "в /state очереди с сырыми текстами нет");
    assert.ok(!JSON.stringify(st).includes("всем удачи"), "и текстов донатов тоже");
    assert.ok((await get("/events?types=donation.event", t.overlay)).body.events.length >= 4, "донаты в журнале событий");
  } finally {
    overlay.client.stop();
    mod.client.stop();
    await service.close();
    await plugin.close();
  }
});

test("перезапуск с SHOW_DONATIONS_LEDGER_FILE: тот же подписанный вебхук даёт duplicate, донат из очереди исполняется после перезапуска", async () => {
  const plugin = await fakePlugin();
  const dir = mkdtempSync(join(tmpdir(), "maincraft-ledger-"));
  const env = settings(plugin.srv.url, {
    SHOW_DONATIONS_TRIGGER_GAMEPLAY: "1",
    SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: "1", // ник зрителя в команде плагину: по нему тест узнаёт донат
    SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET,
    SHOW_DONATIONS_LEDGER_FILE: join(dir, "state", "donations-ledger.jsonl"),
    SHOW_MODERATION_TTS_DELAY_SEC: "0",
  });
  const donations = async () => (await service.state()).donations;
  let service = await startService(env);
  try {
    assert.ok(await until(() => service.ready()));
    assert.equal((await rest(service).post("/mode", tokens().operator, { mode: "show" })).status, 200);
    assert.ok(await until(async () => (await service.mode()) === "show"));
    let hook = `${service.httpUrl}/api/v1/donations/webhook`;
    const r1 = await sendWebhook(hook, HOOK_SECRET, { id: "r-1", user: "Вася", amount: 100, message: "!насмешка до перезапуска" });
    assert.deepEqual(r1.body, { ok: true, accepted: 1, duplicates: 0, invalid: 0, errors: [] });
    assert.ok(await until(() => plugin.executed.some((d) => d.effect === "taunt" && d.params?.donor === "Вася")));
    // немезида: ворота риска и предупреждение — сервис «падает» раньше, чем заказ уходит в плагин
    const r2 = await sendWebhook(hook, HOOK_SECRET, { id: "r-2", user: "Оля", amount: 600, message: "!немезида Гриша" });
    assert.equal(r2.body.accepted, 1);
    assert.equal((await donations()).ledger.pending, 1);
    await service.close();

    service = await startService(env);
    hook = `${service.httpUrl}/api/v1/donations/webhook`;
    // посредник повторяет доставку (новая подпись, тот же id) — после перезапуска это повтор, не второй донат
    const again = await sendWebhook(hook, HOOK_SECRET, { id: "r-1", user: "Вася", amount: 100, message: "!насмешка до перезапуска" });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, { ok: true, accepted: 0, duplicates: 1, invalid: 0, errors: [] });
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "r-2", user: "Оля", amount: 600, message: "!немезида Гриша" })).body.duplicates, 1);
    assert.ok(await until(() => plugin.executed.some((d) => d.effect === "nemesis" && d.params?.donor === "Оля"), 20_000), "немезида из очереди исполнена после перезапуска");
    assert.equal(plugin.executed.filter((d) => d.effect === "taunt" && d.params?.donor === "Вася").length, 1, "насмешка — один раз");
    assert.ok(await until(async () => (await donations()).ledger.pending === 0));
    const st = await donations();
    assert.equal(st.ledger.file, true);
    assert.equal(st.ledger.recovery.recovered, 1);
    assert.equal(st.adapters.webhook.duplicates, 2);
    assert.ok(!JSON.stringify(st.ledger).includes(dir), "путь журнала в /state не виден");
  } finally {
    await service.close();
    await plugin.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("без SHOW_DONATIONS: вебхук, эмулятор и модерация — 404, в /state donations.enabled = false", async () => {
  // настройки донатов остались, сама очередь выключена
  const service = await startService(settings(NO_PLUGIN, { SHOW_DONATIONS: "0", SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET, SHOW_DONATIONS_EMULATOR: "1" }));
  const { get, post } = rest(service);
  const { operator } = tokens();
  const off = (reason) => ({ status: 404, body: { ok: false, reason } });
  try {
    assert.deepEqual(await sendWebhook(`${service.httpUrl}/api/v1/donations/webhook`, HOOK_SECRET, { id: "x", amount: 1 }), off("webhook_off"));
    assert.deepEqual(await post("/donations/emulate", operator, { amount: 1 }), off("emulator_off"));
    assert.deepEqual(await get("/moderation", operator), off("moderation_off"));
    assert.deepEqual(await post("/moderation/block", operator, { donor: "Вася" }), off("moderation_off"));
    assert.deepEqual((await service.state()).donations, { enabled: false });
  } finally {
    await service.close();
  }
});

test("вебхук: пачка с ошибками по номерам, негодные тела и подписи, 429 сверх 40 подряд — до чтения тела", async () => {
  const service = await startService(settings(NO_PLUGIN, { SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET }));
  const hook = `${service.httpUrl}/api/v1/donations/webhook`;
  const raw = (body, headers = {}) => fetch(hook, { method: "POST", headers, body }).then(async (r) => [r.status, (await r.json()).reason]);
  try {
    const batch = await sendWebhook(hook, HOOK_SECRET, { events: [{ id: "p-1", amount: 10 }, { id: "p-2" }, 7, { id: "p-1", amount: 10 }, { id: "p-3", amount: "12,5", currency: "usd" }] });
    assert.deepEqual(batch, { status: 200, body: { ok: true, accepted: 2, duplicates: 1, invalid: 0, errors: [{ index: 1, reason: "bad_amount" }, { index: 2, reason: "not_object" }] } });
    assert.deepEqual((await sendWebhook(hook, HOOK_SECRET, { events: [] })).body, { ok: false, reason: "bad_request", errors: [{ index: 0, reason: "empty" }] });
    assert.deepEqual((await sendWebhook(hook, HOOK_SECRET, [1])).body.errors, [{ index: 0, reason: "not_object" }]);
    assert.deepEqual(await raw('{"id":"x","amount":1}'), [401, "no_signature"]);
    assert.deepEqual(await raw('{"id":"x","amount":1}', { "x-maincraft-signature": "t=1,v1=abc" }), [401, "bad_signature"]);
    assert.deepEqual(await raw("x".repeat(20_000)), [413, "too_big"]);
    const rejected = async () => (await service.state()).donations.adapters.webhook.rejected;
    assert.deepEqual(await rejected(), { empty: 1, not_object: 1, no_signature: 1, bad_signature: 1 });
    const flood = await Promise.all(Array.from({ length: 80 }, () => raw("{}")));
    const limited = flood.filter(([status, reason]) => status === 429 && reason === "rate_limited").length;
    assert.ok(limited >= 20 && limited <= 46, `отказов по частоте: ${limited}`);
    assert.equal((await rejected()).rate_limited, limited);
  } finally {
    await service.close();
  }
});

test("DonationAlerts вживую: донаты доходят до оверлея; обрыв, снятая подписка, отказ и ошибка API — повтор с причиной в логе", async () => {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl, token } = await fake.start();
  const log = [];
  const service = await startService(
    settings(NO_PLUGIN, { DONATIONALERTS_TOKEN: token, DONATIONALERTS_API: api, DONATIONALERTS_SOCKET: socketUrl, SHOW_MODERATION_TTS_DELAY_SEC: "0" }),
    { log: (line) => log.push(line) },
  );
  const overlay = watcher(service, tokens().overlay, "overlay", ["donation"]);
  const da = async () => (await service.state()).donations.adapters.donationalerts;
  const subscribed = (n) => until(async () => (await da()).subscribed === n && fake.subscribers() === 1);
  const arrived = (ids) => until(() => ids.every((id) => overlay.find("donation.event", `donationalerts:${id}`)));
  try {
    assert.ok(await subscribed(1));
    assert.ok(await until(() => overlay.client.state === "open"));
    const one = fake.donate({ username: "Вася", amount: 150, message: "привет, бот" });
    const frame = fake.donateAll([{ username: "Петя", amount: 200 }, { username: "Оля", amount: 3, currency: "USD" }]);
    assert.ok(await arrived([one, ...frame].map((d) => d.id)), "несколько донатов одним кадром доходят все");
    const card = overlay.find("donation.event", `donationalerts:${one.id}`);
    assert.deepEqual([card.viewer, card.amount, card.currency, card.message], ["Вася", 150, "RUB", "привет, бот"]);

    fake.dropAll();
    assert.ok(await subscribed(2));
    fake.donate({ id: one.id, username: "Вася", amount: 150 });
    assert.ok(await until(async () => (await da()).duplicates === 1), "повтор после переподключения отсеян");
    fake.refuseSubscribe(103);
    fake.unsubscribeAll();
    assert.ok(await subscribed(3));
    fake.failNext("/user/oauth", 500);
    fake.dropAll();
    assert.ok(await subscribed(4));
    const last = fake.donate({ username: "Гена", amount: 40 });
    assert.ok(await arrived([last.id]));

    const lines = log.filter((line) => line.startsWith("DonationAlerts"));
    const lost = (why) => `${why}; повтор через N с`;
    assert.deepEqual(
      lines.map((line) => line.replace(/через \d+\.\d с$/, "через N с")),
      [
        "DonationAlerts: подписка на донаты есть",
        lost("DonationAlerts: сокет закрыт (код 1006)"),
        "DonationAlerts: подписка на донаты есть",
        lost("DonationAlerts: сервер снял подписку"),
        lost("DonationAlerts: отказ Centrifugo (код 103)"),
        "DonationAlerts: подписка на донаты есть",
        lost("DonationAlerts: сокет закрыт (код 1006)"),
        lost("DonationAlerts /user/oauth: HTTP 500"),
        "DonationAlerts: подписка на донаты есть",
      ],
    );
    const st = await da();
    assert.deepEqual(
      { ...st, since: 0 },
      { enabled: true, state: "subscribed", since: 0, nextRetryInMs: null, lastError: null, connects: 6, subscribed: 4, reconnects: 5, received: 5, failures: 5, accepted: 4, duplicates: 1, invalid: 0, rejected: {} },
    );
    assert.ok(!log.join("\n").includes(token) && !JSON.stringify(await service.state()).includes(token), "токен стримера не виден");
  } finally {
    overlay.client.stop();
    await service.close();
    await fake.close();
  }
});

test("DonationAlerts: неверный токен — повторы, причина без токена в /state", async () => {
  const fake = new FakeDonationAlerts();
  const { api, socketUrl } = await fake.start();
  const service = await startService(settings(NO_PLUGIN, { DONATIONALERTS_TOKEN: "very-secret-streamer-token-0123456789", DONATIONALERTS_API: api, DONATIONALERTS_SOCKET: socketUrl }));
  const da = async () => (await service.state()).donations.adapters.donationalerts;
  try {
    assert.ok(await until(async () => (await da()).failures === 2));
    const st = await da();
    assert.equal(st.state, "retrying");
    assert.equal(st.lastError, "DonationAlerts /user/oauth: HTTP 401");
    assert.ok(st.nextRetryInMs > 0 && st.nextRetryInMs <= 2500, `повтор через ${st.nextRetryInMs} мс`);
    assert.ok(!JSON.stringify(st).includes("very-secret"));
    assert.equal(fake.stats.unauthorized, 2);
  } finally {
    await service.close();
    await fake.close();
  }
});

/** Двойник Anthropic Messages API: запросы — в asked, ответ на текст решает reply. */
async function fakeLlm(reply) {
  const asked = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const q = { method: req.method, path: req.url, headers: req.headers, body: JSON.parse(body) };
    asked.push(q);
    const answer = reply(q.body.messages[0].content.split("\n")[1]);
    if (!answer) return; // молчит
    res.writeHead(answer.status ?? 200, { "content-type": "application/json" });
    res.end(answer.raw ?? JSON.stringify({ type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: answer.text }], ...answer.more }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const close = () => {
    server.closeAllConnections();
    return new Promise((r) => server.close(r));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close };
}

test("классификатор: чистый текст выходит, нарушение и любой сбой модели — нет; запрос и счётчики", async () => {
  const verdict = (category, confidence) => ({ text: `{"category":"${category}","confidence":${confidence}}` });
  // текст доната → ответ модели и что стало с текстом: [состояние, причина]
  const cases = {
    "добрый вечер всем": [verdict("none", 0.98), ["released", null]],
    "скрытая угроза стримеру": [verdict("violence_threat", 0.93), ["dropped", "classifier"]],
    "сервер модели упал": [{ status: 500, raw: "{}" }, ["held", "classifier_error"]],
    "модель молчит": [null, ["held", "classifier_error"]],
    "ответ не по формату": [{ text: "Нарушений нет." }, ["held", "classifier_error"]],
    "модель отказалась": [{ text: "", more: { stop_reason: "refusal", content: [] } }, ["held", "classifier_error"]],
    "ответ — не JSON": [{ raw: "<html>" }, ["held", "classifier_error"]],
  };
  const llm = await fakeLlm((text) => cases[text][0]);
  const service = await startService(
    settings(NO_PLUGIN, {
      SHOW_DONATIONS_EMULATOR: "1",
      SHOW_MODERATION_PLATFORMS: "twitch",
      SHOW_MODERATION_TTS_DELAY_SEC: "0",
      SHOW_MODERATION_CLASSIFIER_TIMEOUT_MS: "700",
      CE_LLM_PROVIDER: "anthropic",
      CE_LLM_BASE_URL: `${llm.url}/`,
      CE_LLM_KEY_ENV: "TEST_LLM_KEY",
      TEST_LLM_KEY: "test-llm-key",
    }),
  );
  const { get, post } = rest(service);
  const { operator } = tokens();
  const donate = async (text, i) => {
    const id = `sim:c${i}`;
    assert.equal((await post("/donations/emulate", operator, { id: `c${i}`, user: `Зритель ${i}`, amount: 50, message: text })).status, 200);
    const decided = await until(async () => {
      const { journal, queue } = (await get("/moderation?journal=500", operator)).body;
      return journal.find((e) => e.id === id) ?? queue.find((x) => x.id === id && x.state === "held");
    });
    await sleep(510); // управление игрой — 2 команды в секунду на токен
    return [decided?.state, decided?.reason];
  };
  try {
    const texts = Object.keys(cases);
    for (const [i, text] of texts.entries()) assert.deepEqual(await donate(text, i), cases[text][1], text);
    assert.deepEqual(await donate(texts[1], texts.length), ["dropped", "classifier"], "тот же вопрос — ответ из кеша");

    assert.equal(llm.asked.length, texts.length);
    const { method, path, headers, body } = llm.asked[0];
    assert.deepEqual([method, path, headers["x-api-key"], headers["anthropic-version"], headers["content-type"]], ["POST", "/v1/messages", "test-llm-key", "2023-06-01", "application/json"]);
    assert.deepEqual(body, { model: "claude-haiku-5-5", max_tokens: 1084, output_config: { effort: "low" }, system: CLASSIFIER_SYSTEM, messages: [{ role: "user", content: `<<<ТЕКСТ\n${texts[0]}\nТЕКСТ>>>` }] });

    const { classifier, stats } = (await service.state()).donations.moderation;
    assert.deepEqual([stats.classified, stats.classifierErrors, stats.held], [3, 5, 5]);
    const { llm: { latencyMs, ...client }, ...counts } = classifier.stats;
    assert.deepEqual(counts, { requests: 8, ok: 3, failed: 5, badFormat: 1, byCategory: { none: 1, violence_threat: 2 } });
    assert.equal(latencyMs.n, 3);
    assert.ok(latencyMs.p50 >= 0 && latencyMs.p50 <= latencyMs.p95);
    assert.deepEqual(client, {
      ...{ provider: "anthropic", model: "claude-haiku-5-5", enabled: true, breaker: "closed", inFlight: 0, queued: 0, cacheSize: 3 },
      ...{ requests: 7, ok: 3, failed: 4, timeouts: 1, cacheHits: 1, rejected: {}, breakerOpened: 0, maxInFlight: 1 },
      reasons: { http_500: 1, timeout: 1, refusal: 1, bad_json: 1 },
    });
    assert.ok(!JSON.stringify(await service.state()).includes("test-llm-key"), "ключа в /state нет");
  } finally {
    await service.close();
    await llm.close();
  }
});

test("классификатор недоступен: после трёх сбоев подряд модель не спрашивают, тексты ждут модератора", async () => {
  const llm = await fakeLlm(() => ({ status: 503, raw: "{}" }));
  const service = await startService(
    settings(NO_PLUGIN, { SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET, SHOW_MODERATION_DONOR_TEXTS_PER_MIN: "60", CE_LLM_PROVIDER: "openai", CE_LLM_MODEL: "test-model", CE_LLM_BASE_URL: llm.url, OPENAI_API_KEY: "test-llm-key" }),
  );
  const hook = `${service.httpUrl}/api/v1/donations/webhook`;
  const moderation = async () => (await service.state()).donations.moderation;
  try {
    for (let i = 1; i <= 5; i++) {
      assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: `n-${i}`, user: `Зритель ${i}`, amount: 50, message: `добрый вечер, номер ${i}` })).body.accepted, 1);
      assert.ok(await until(async () => (await moderation()).stats.held === i));
    }
    assert.equal(llm.asked.length, 3);
    const { path, headers, body } = llm.asked[0];
    assert.deepEqual([path, headers.authorization], ["/v1/chat/completions", "Bearer test-llm-key"]);
    const messages = [{ role: "system", content: CLASSIFIER_SYSTEM }, { role: "user", content: "<<<ТЕКСТ\nдобрый вечер, номер 1\nТЕКСТ>>>" }];
    assert.deepEqual(body, { model: "test-model", max_tokens: 60, temperature: 0.9, messages });
    const { breaker, breakerOpened, failed, rejected, reasons } = (await moderation()).classifier.stats.llm;
    assert.deepEqual({ breaker, breakerOpened, failed, rejected, reasons }, { breaker: "open", breakerOpened: 1, failed: 3, rejected: { breaker_open: 2 }, reasons: { http_503: 3 } });
  } finally {
    await service.close();
    await llm.close();
  }
});
