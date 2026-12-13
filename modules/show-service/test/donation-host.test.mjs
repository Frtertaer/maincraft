import { test } from "node:test";
import assert from "node:assert/strict";
import { DonationHost, botRisk, SERVICE_CATALOG } from "../src/donation-host.js";
import { normalize } from "../../chaos-director/src/events.js";
import { startBridgeServer, issueToken } from "../../bridge/src/server.js";
import { BridgeClient } from "../../bridge/src/client.js";
import { startShowService, configFromEnv } from "../src/index.js";
import { sendWebhook } from "../../donations/src/emulator.js";

// ------------------------------------------------------------------ хост без сети

let nid = 0;
const don = (message, amount = 600, user = "Вася", source = "webhook") => normalize({ id: `w${++nid}`, source, type: "donation", user, amount, currency: "RUB", message, ts: 1_800_000_000_000 + nid });

function fakeUpstream() {
  const sent = [];
  let reply = () => ({ ok: true, target: "Гриша", data: { kind: "zombie" } });
  return {
    open: true,
    sent,
    world: { ready: true, entities: new Map() },
    setReply(fn) {
      reply = fn;
    },
    async control(t, d, o) {
      sent.push({ t, d, o });
      return reply(d, o);
    },
  };
}

function makeHost(cfg = {}, { mode = "show" } = {}) {
  let clock = 1_000_000;
  const out = [];
  const up = fakeUpstream();
  const state = { mode };
  const last = {};
  const host = new DonationHost({
    upstream: up,
    mode: () => state.mode,
    publish: (t, d) => out.push({ t, d }),
    cfg: { triggerGameplay: true, showTextInWorld: true, ...cfg },
    last,
    now: () => clock,
  });
  const step = async (sec = 0.25) => {
    clock += sec * 1000;
    host.loop();
    await new Promise((r) => setImmediate(r)); // ack команд — промисы
    await new Promise((r) => setImmediate(r));
  };
  const run = async (sec) => {
    for (let t = 0; t < sec; t += 0.25) await step(0.25);
  };
  return { host, up, out, state, last, step, run, donations: () => out.filter((m) => m.t === "donation.event").map((m) => m.d), chaos: () => out.filter((m) => m.t === "chaos.event").map((m) => m.d) };
}

test("приём доната сразу делает шаг очереди: насмешка уходит в плагин без ожидания цикла, предупреждение не пропускается", async () => {
  const h = makeHost();
  h.host.timers = { setInterval: () => 1, clearInterval: () => {} }; // цикл не тикает сам: шаг — только от приёма
  h.host.start();
  h.host.accept([don("!насмешка привет", 100)], "webhook");
  assert.equal(h.up.sent.length, 1, "команда ушла при приёме, а не на следующем шаге цикла");
  assert.equal(h.up.sent[0].d.effect, "taunt");
  await new Promise((r) => setImmediate(r));
  assert.ok(h.chaos().some((c) => c.effect === "taunt" && c.status === "executed"));
  h.host.accept([don("!немезида Гриша", 600, "Оля")], "webhook");
  assert.equal(h.up.sent.length, 1, "немезида с предупреждением при приёме в плагин не уходит");
  h.state.mode = "clean";
  h.host.accept([don("!насмешка ещё", 100, "Петя")], "webhook");
  assert.equal(h.up.sent.length, 1, "CLEAN RUN: шаг при приёме ничего не шлёт");
  h.host.stop();
});

test("ворота: CLEAN RUN, флаг выключен, донаты выключены в плагине, нет связи — только оверлей, в игру ничего", () => {
  const cases = [
    [{}, { mode: "clean" }, null, true, "clean_mode"],
    [{ triggerGameplay: false }, { mode: "show" }, null, true, "gameplay_off"],
    [{}, { mode: "show" }, { triggerGameplay: false, showTextInWorld: true }, true, "donations_off"],
    [{}, { mode: "show" }, null, false, "upstream_down"],
  ];
  for (const [cfg, opts, plugin, open, reason] of cases) {
    const h = makeHost(cfg, opts);
    if (plugin) h.last["telemetry.server"] = { donations: plugin };
    h.up.open = open;
    assert.equal(h.host.gate(), reason);
    const r = h.host.accept([don("!немезида Гриша")], "webhook");
    assert.deepEqual(r, { accepted: 1, duplicates: 0, invalid: 0 });
    h.host.loop();
    assert.equal(h.up.sent.length, 0, `${reason}: команда в плагин не ушла`);
    const [d] = h.donations();
    assert.equal(d.status, "overlay_only");
    assert.equal(d.reason, reason);
    assert.equal(d.viewer, "Вася");
    assert.equal(d.message, "!немезида Гриша", "текст на оверлее есть, в мире — нет");
    assert.equal(h.chaos().length, 0);
    const s = h.host.status();
    assert.equal(s.audit.byState.overlay_only, 1);
    assert.equal(s.audit.lost, 0);
    assert.equal(s.gate, reason);
  }
});

test("SHOW MODE: донат → очередь → предупреждение → control.chaos с текстом → executed с id заказа и подробностями сервера", async () => {
  const h = makeHost();
  h.host.accept([don("!немезида Гриша", 600)], "webhook");
  const [d] = h.donations();
  assert.equal(d.status, "queued");
  assert.equal(d.effect, "nemesis");
  assert.equal(d.title, "Немезида");
  await h.run(12); // ворота риска 3 с + предупреждение 6 с
  assert.equal(h.up.sent.length, 1);
  const cmd = h.up.sent[0];
  assert.equal(cmd.t, "control.chaos");
  assert.equal(cmd.d.source, "donation");
  assert.equal(cmd.d.effect, "nemesis");
  assert.equal(cmd.d.params.name, "Гриша");
  assert.equal(cmd.d.params.donor, "Вася");
  assert.equal(cmd.d.params.traitTitle, undefined, "служебные поля в плагин не уходят");
  assert.match(cmd.o.requestId, new RegExp(`^${h.host.tag}-o1-1$`));
  const path = h.chaos().map((c) => c.status);
  assert.deepEqual(path.filter((s) => s !== "deferred"), ["queued", "telegraph", "executing", "executed"]);
  const done = h.chaos().at(-1);
  assert.equal(done.id, `${h.host.tag}-o1`);
  assert.equal(done.kind, "zombie");
  assert.equal(done.target, "Гриша");
  assert.equal(done.viewer, "Вася");
  assert.ok(h.chaos().find((c) => c.status === "telegraph").text.includes("Гриша"));
  assert.deepEqual(h.host.status().audit.byState, { executed: 1 });
  assert.equal(h.host.owns({ id: cmd.o.requestId }), true, "chaos.event плагина на свою команду узнаётся");
  assert.equal(h.host.owns({ id: "app-xyz-1" }), false);
});

test("showTextInWorld выключен: в плагин не уходят ни текст, ни имя, ни ник зрителя", async () => {
  const h = makeHost({ showTextInWorld: false });
  h.host.accept([don("!насмешка ты не пройдёшь", 100, "Оля")], "webhook");
  await h.run(1);
  assert.equal(h.up.sent.length, 1);
  const p = h.up.sent[0].d.params;
  assert.equal(p.text, undefined);
  assert.equal(p.donor, undefined);
  assert.equal(p.name, undefined);
  assert.equal(h.donations()[0].message, "!насмешка ты не пройдёшь", "на оверлее текст остаётся");
});

test("фильтр на выходе: мат и ссылки не идут ни на оверлей, ни в мир; стоп-слова владельца", async () => {
  const h = makeHost({ banwords: ["козявка"] });
  h.host.accept([don("!немезида vk.com/spam", 600, "Петя"), don("ты сука", 60, "Коля"), don("!насмешка привет, козявка", 100, "Оля")], "webhook");
  const [d1, d2, d3] = h.donations();
  assert.equal(d1.message, "", "ссылка");
  assert.equal(d2.message, "", "мат");
  assert.equal(d3.message, "", "стоп-слово");
  assert.deepEqual(h.host.status().stats.hiddenText, { unsafe: 2, banned: 1 });
  await h.run(12);
  const nem = h.up.sent.find((s) => s.d.effect === "nemesis");
  assert.ok(nem, "немезида ушла");
  assert.equal(nem.d.params.name, "Петя", "имя со ссылкой отброшено режиссёром — немезида по нику");
  const taunt = h.up.sent.find((s) => s.d.effect === "taunt");
  assert.equal(taunt.d.params.text, null, "стоп-слово не уходит в мир");
});

test("антиспам: четвёртый донат зрителя за минуту — только оверлей; повтор текста скрыт", () => {
  const h = makeHost({ antispam: { perViewerPerMin: 3 } });
  for (let i = 0; i < 4; i++) h.host.accept([don("удачи!", 40, "Вася")], "webhook"); // без команды и дешевле 50 — дань
  const ds = h.donations();
  assert.deepEqual(
    ds.map((d) => d.status),
    ["tribute", "tribute", "tribute", "overlay_only"],
  );
  assert.equal(ds[3].reason, "rate_viewer");
  assert.deepEqual(
    ds.map((d) => d.message),
    ["удачи!", "", "", ""],
    "тот же текст от того же зрителя — один раз",
  );
  assert.equal(h.host.status().antispam.rate_viewer, 1);
  assert.equal(h.host.status().antispam.duplicate_text, 3);
});

test("дубликат доната (повтор вебхука или переподключение) не считается второй раз", () => {
  const h = makeHost();
  const e = don("!угроза", 200);
  assert.deepEqual(h.host.accept([e], "webhook"), { accepted: 1, duplicates: 0, invalid: 0 });
  assert.deepEqual(h.host.accept([e], "webhook"), { accepted: 0, duplicates: 1, invalid: 0 });
  assert.equal(h.donations().length, 1);
  assert.equal(h.host.status().adapters.webhook.duplicates, 1);
});

test("отказ сервера: окончательный (donations_off) — отмена; временный (no_spot) — повтор с новым requestId", async () => {
  const h = makeHost();
  h.up.setReply((d, o) => (o.requestId.endsWith("-1") ? { ok: false, reason: "no_spot" } : { ok: true, target: "squad", data: { spawned: 2 } }));
  h.host.accept([don("!угроза", 200)], "webhook");
  await h.run(40); // повтор — после кулдауна всплеска (20 с и больше: отказ хоста кулдаун не возвращает)
  assert.deepEqual(
    h.up.sent.map((s) => s.o.requestId.split("-").slice(1).join("-")),
    ["o1-1", "o1-2"],
  );
  assert.ok(h.chaos().some((c) => c.status === "retry" && c.reason === "no_spot"));
  assert.equal(h.chaos().at(-1).status, "executed");
  assert.equal(h.chaos().at(-1).spawned, 2);

  const g = makeHost();
  g.up.setReply(() => ({ ok: false, reason: "donations_off" }));
  g.host.accept([don("!насмешка эй", 100)], "webhook");
  await g.run(2);
  assert.equal(g.up.sent.length, 1, "окончательный отказ не повторяется");
  const last = g.chaos().at(-1);
  assert.equal(last.status, "cancelled");
  assert.equal(last.reason, "donations_off");
  assert.deepEqual(g.host.status().audit.byState, { cancelled: 1 });
});

test("переход в CLEAN RUN: очередь и копилки отменяются сразу, новые донаты — только оверлей", async () => {
  const h = makeHost();
  h.host.accept([don("!немезида", 600, "А"), don("!проклятие", 100, "Б"), don("!мутация", 400, "В")], "webhook");
  await h.run(1);
  assert.ok(h.host.live());
  h.state.mode = "clean";
  h.host.onMode();
  assert.equal(h.host.live(), false);
  const cancelled = h.chaos().filter((c) => c.status === "cancelled");
  assert.equal(cancelled.length, 2, "немезида и мутация");
  assert.ok(cancelled.every((c) => c.reason === "clean_mode"));
  h.host.accept([don("!немезида", 600, "Г")], "webhook");
  await h.run(10);
  assert.equal(h.up.sent.length, 0, "в CLEAN RUN в игру не ушло ничего");
  assert.equal(h.donations().at(-1).status, "overlay_only");
  const audit = h.host.status().audit;
  assert.equal(audit.lost, 0);
  assert.equal(audit.inFlight, 0);
  assert.deepEqual(audit.byState, { cancelled: 3, overlay_only: 1 });
});

test("риск бота: здоровье и Варден закрывают ворота опасного", () => {
  assert.equal(botRisk(null, null), 0);
  assert.equal(botRisk({ health: 20, maxHealth: 20 }, { present: false }), 0);
  assert.equal(botRisk({ health: 9, maxHealth: 20 }, null), 0.6);
  assert.equal(botRisk({ health: 4, maxHealth: 20 }, null), 0.9);
  assert.equal(botRisk({ health: 20, maxHealth: 20 }, { present: true, hunting: true }), 0.9);
  assert.equal(botRisk({ health: 20, maxHealth: 20 }, { present: true, dist: 8, anger: 10 }), 0.7);
  assert.equal(botRisk({ health: 20, maxHealth: 20 }, { present: true, dist: 30, anger: 90 }), 0.6);
  assert.equal(SERVICE_CATALOG.vote_torture, undefined, "голосований у сервиса нет");
});

// ------------------------------------------------------------------ сквозь сервис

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

test("сквозь сервис: подписанный вебхук → очередь → плагин (show) → оверлей; подделка — 401; CLEAN RUN — только оверлей", async () => {
  const plugin = await fakePlugin();
  const cfg = configFromEnv({
    SHOW_API_SECRET: API_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_HTTP_PORT: "0",
    SHOW_DONATIONS: "1",
    SHOW_DONATIONS_TRIGGER_GAMEPLAY: "1",
    SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: "1",
    SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET,
    SHOW_DONATIONS_EMULATOR: "1",
  });
  const service = await startShowService(cfg);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const app = issueToken(API_SECRET, { role: "app", exp, sub: "site" });
  const operator = issueToken(API_SECRET, { role: "operator", exp, sub: "owner-console" });
  const overlayTok = issueToken(API_SECRET, { role: "overlay", exp });
  const seen = [];
  const overlay = new BridgeClient({ url: service.url, token: overlayTok, role: "overlay", want: ["chaos", "donation", "mode"], onMessage: (m) => seen.push(m) });
  const post = (path, body, token = app) => fetch(`${service.httpUrl}/api/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    overlay.start();
    assert.ok(await until(() => service.upstream.open && overlay.state === "open"));
    assert.equal((await post("/mode", { mode: "show" })).status, 403, "токен сайта (app) режим не меняет");
    assert.equal((await post("/mode", { mode: "show" }, operator)).status, 200);
    assert.ok(await until(() => service.hub.mode === "show"));
    assert.ok(await until(() => service.donations.pluginFlags()?.triggerGameplay === true), "флаги плагина пришли в телеметрии");

    const hook = `${service.httpUrl}/api/v1/donations/webhook`;
    const r1 = await sendWebhook(hook, HOOK_SECRET, { id: "h-1", user: "Вася", amount: 100, message: "!насмешка привет, бот" });
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.body, { ok: true, accepted: 1, duplicates: 0, invalid: 0, errors: [] });
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "h-1", user: "Вася", amount: 100 })).body.duplicates, 1, "повтор вебхука");
    assert.equal((await sendWebhook(hook, "чужой-секрет-чужой-секрет-чужой-секрет-xx", { id: "h-2", user: "Злодей", amount: 99999 })).status, 401);
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "h-3", user: "Злодей", amount: 100 }, { ts: Math.floor(Date.now() / 1000) - 3600 })).body.reason, "stale");
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "bad id", amount: 1 })).status, 400);
    const boosty = await sendWebhook(`${hook}/boosty`, HOOK_SECRET, { id: "b-1", type: "subscription", user: "Оля", amount: 300 });
    assert.equal(boosty.status, 200);

    // плагин исполнил насмешку с текстом зрителя; оверлей получил донат и заказ с id очереди, а не сырой ответ плагина
    assert.ok(await until(() => plugin.executed.some((d) => d.effect === "taunt")));
    const cmd = plugin.executed.find((d) => d.effect === "taunt");
    assert.equal(cmd.source, "donation");
    assert.equal(cmd.params.text, "привет, бот");
    assert.ok(await until(() => seen.some((m) => m.t === "chaos.event" && m.d.status === "executed")));
    const tag = service.donations.tag;
    // насмешка исполняется сразу при приёме (шаг очереди без ожидания цикла): донат Boosty может дойти позже
    assert.ok(await until(() => seen.some((m) => m.t === "donation.event" && m.d.id === "boosty:b-1")));
    const donationIds = seen.filter((m) => m.t === "donation.event").map((m) => m.d.id);
    assert.deepEqual(donationIds.slice(0, 2), ["webhook:h-1", "boosty:b-1"]);
    const chaos = seen.filter((m) => m.t === "chaos.event").map((m) => m.d);
    assert.ok(chaos.every((c) => c.id.startsWith(`${tag}-o`)), "сырые chaos.event плагина на команды очереди вниз не идут");
    const exec = chaos.find((c) => c.status === "executed");
    assert.equal(exec.text, "привет, бот");
    assert.equal(exec.viewer, "Вася");

    // эмулятор (роль app); оверлею эмулятор недоступен
    assert.equal((await post("/donations/emulate", { user: "Тест", amount: 50 }, overlayTok)).status, 403);
    const em = await post("/donations/emulate", { user: "Тест", amount: 50, message: "спасибо" });
    assert.equal(em.status, 200);
    const emBody = await em.json();
    assert.match(emBody.ids[0], /^sim:emu-/);

    // CLEAN RUN: донат виден на оверлее, в плагин не уходит ничего
    const before = plugin.executed.length;
    assert.equal((await post("/mode", { mode: "clean" }, operator)).status, 200);
    assert.ok(await until(() => service.hub.mode === "clean"));
    await sendWebhook(hook, HOOK_SECRET, { id: "h-9", user: "Петя", amount: 600, message: "!немезида Гриша" });
    assert.ok(await until(() => seen.some((m) => m.t === "donation.event" && m.d.id === "webhook:h-9")));
    await sleep(1500);
    assert.equal(plugin.executed.length, before, "в CLEAN RUN в игру ничего");
    const h9 = seen.find((m) => m.t === "donation.event" && m.d.id === "webhook:h-9").d;
    assert.equal(h9.status, "overlay_only");
    assert.equal(h9.reason, "clean_mode");

    // состояние для сайта
    const st = await (await fetch(`${service.httpUrl}/api/v1/state`, { headers: { authorization: `Bearer ${overlayTok}` } })).json();
    assert.equal(st.donations.enabled, true);
    assert.equal(st.donations.triggerGameplay, true);
    assert.equal(st.donations.showTextInWorld, true);
    assert.equal(st.donations.gate, "clean_mode");
    assert.equal(st.donations.audit.lost, 0);
    assert.equal(st.donations.adapters.webhook.rejected.bad_signature, 1);
    assert.equal(st.donations.adapters.webhook.rejected.stale, 1);
    assert.equal(st.donations.adapters.boosty.accepted, 1);
    assert.equal(st.donations.adapters.emulator.accepted, 1);
    const evs = await (await fetch(`${service.httpUrl}/api/v1/events?types=donation.event`, { headers: { authorization: `Bearer ${overlayTok}` } })).json();
    assert.ok(evs.events.length >= 4, "донаты в журнале событий");
  } finally {
    overlay.stop();
    await service.close();
    await plugin.close();
  }
});

test("сервис без SHOW_DONATIONS: вебхук — 404, в /state donations.enabled = false", async () => {
  const plugin = await fakePlugin();
  const cfg = configFromEnv({ SHOW_API_SECRET: API_SECRET, SHOW_BRIDGE_URL: plugin.srv.url, MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET, SHOW_HTTP_PORT: "0" });
  const service = await startShowService(cfg);
  try {
    const r = await sendWebhook(`${service.httpUrl}/api/v1/donations/webhook`, HOOK_SECRET, { id: "x", amount: 1 });
    assert.equal(r.status, 404);
    const tok = issueToken(API_SECRET, { role: "tool", exp: Math.floor(Date.now() / 1000) + 60 });
    const st = await (await fetch(`${service.httpUrl}/api/v1/state`, { headers: { authorization: `Bearer ${tok}` } })).json();
    assert.deepEqual(st.donations, { enabled: false });
  } finally {
    await service.close();
    await plugin.close();
  }
});
