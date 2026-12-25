import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, statSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DonationHost, botRisk, SERVICE_CATALOG, commandOnly, textStateOf, worldText, ANONYMOUS } from "../src/donation-host.js";
import { ModerationStore } from "../src/moderation-store.js";
import { DonationLedger } from "../src/donation-ledger.js";
import { ConfigError } from "../src/config.js";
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

// задержка текста перед эфиром в старых тестах — 0 (текст сразу в карточке); задержку проверяют отдельные тесты
// ledger — фабрика (now) => DonationLedger: журнал донатов живёт на часах хоста; t0 — часы при старте хоста
function makeHost(cfg = {}, { mode = "show", classifier = null, store = null, ledger = null, t0 = 1_000_000, open = true } = {}) {
  let clock = t0;
  const out = [];
  const up = fakeUpstream();
  up.open = open;
  const state = { mode };
  const last = {};
  const host = new DonationHost({
    upstream: up,
    mode: () => state.mode,
    publish: (t, d) => out.push({ t, d }),
    cfg: { triggerGameplay: true, showTextInWorld: true, moderation: { ttsDelaySec: 0 }, ...cfg },
    last,
    now: () => clock,
    classifier,
    store,
    ledger: ledger ? ledger(() => clock) : null,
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
  return { host, up, out, state, last, step, run, now: () => clock, donations: () => out.filter((m) => m.t === "donation.event").map((m) => m.d), chaos: () => out.filter((m) => m.t === "chaos.event").map((m) => m.d), texts: () => out.filter((m) => m.t === "donation.text").map((m) => m.d) };
}

/** Классификатор, ответы которого задаёт тест. */
function fakeClassifier() {
  const waiting = [];
  return {
    enabled: true,
    waiting,
    classify: (text) => new Promise((resolve) => waiting.push({ text, resolve })),
    async answer(r) {
      waiting.shift().resolve(r);
      await new Promise((x) => setImmediate(x));
    },
  };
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

test("фильтр на выходе: ссылка под маской, травля и стоп-слово не идут ни на оверлей, ни в мир", async () => {
  const h = makeHost({ banwords: ["козявка"] });
  h.host.accept([don("!немезида vk.com/spam", 600, "Петя"), don("ты сука", 60, "Коля"), don("!насмешка привет, козявка", 100, "Оля")], "webhook");
  const [d1, d2, d3] = h.donations();
  assert.equal(d1.message, "!немезида ***", "ссылка — под маской");
  assert.equal(d1.textState, "shown");
  assert.equal(d2.message, "", "травля");
  assert.equal(d2.textState, "hidden");
  assert.equal(d3.message, "", "стоп-слово");
  assert.deepEqual(h.host.status().stats.hiddenText, { profanity: 1, banned: 1 });
  await h.run(12);
  const nem = h.up.sent.find((s) => s.d.effect === "nemesis");
  assert.ok(nem, "немезида ушла");
  assert.equal(nem.d.params.name, "Петя", "имя из маски пустое — немезида по нику");
  const taunt = h.up.sent.find((s) => s.d.effect === "taunt");
  assert.equal(taunt.d.params.text, null, "из убранного текста режиссёр получил только команду");
  const j = h.host.moderationView().journal;
  assert.ok(j.some((e) => e.categories.includes("banned") && e.text === "!насмешка привет, [banned]"), "журнал: причина и текст без найденного");

  // ссылка под маской в насмешке: в мире на её месте «…» (звёздочки съела бы очистка разметки)
  const g = makeHost();
  g.host.accept([don("!насмешка заходи на spam.example.com", 100, "Ссыльщик")], "webhook");
  assert.equal(g.donations()[0].message, "!насмешка заходи на ***");
  await g.run(2);
  assert.equal(g.up.sent.find((x) => x.d.effect === "taunt").d.params.text, "заходи на …");
  assert.ok(!JSON.stringify([g.up.sent, g.chaos(), g.donations()]).includes("spam.example"));
  assert.equal(worldText("!насмешка *** и ***"), "!насмешка … и …");
  assert.equal(worldText(null), "");
});

test("текст в эфир — через 20 с: карточка без текста (pending), donation.text по таймеру; снятый модератором не выходит, одобренный — сразу", async () => {
  const h = makeHost({ moderation: { ttsDelaySec: 20 } });
  h.host.accept([don("спасибо за стрим, удачи!", 40, "Вася"), don("второй текст про стрим", 40, "Оля"), don("третий текст про игру", 40, "Петя")], "webhook");
  const [a, b, c] = h.donations();
  for (const d of [a, b, c]) {
    assert.equal(d.status, "tribute");
    assert.equal(d.textState, "pending");
    assert.equal(d.message, "", "до конца задержки текста на оверлее нет");
  }
  const view = h.host.moderationView();
  assert.deepEqual(
    view.queue.map((x) => x.state),
    ["delayed", "delayed", "delayed"],
  );
  assert.equal(view.queue[0].text, "спасибо за стрим, удачи!", "модератор видит сырой текст");
  assert.equal(view.queue[0].releaseInMs, 20_000);
  assert.deepEqual(h.host.moderate("remove", { id: b.id }, "moderator:mod"), { ok: true, state: "removed" });
  assert.deepEqual(h.host.moderate("approve", { id: c.id }, "moderator:mod"), { ok: true, state: "released" });
  assert.deepEqual(
    h.texts().map((x) => [x.id, x.by]),
    [[c.id, "moderator"]],
    "одобренный — сразу",
  );
  await h.run(19);
  assert.equal(h.texts().length, 1, "раньше 20 с сам ничего не вышел");
  await h.run(1.5);
  assert.equal(h.texts().length, 2);
  assert.deepEqual(h.texts()[1], { id: a.id, viewer: "Вася", amount: 40, currency: "RUB", message: "спасибо за стрим, удачи!", tts: "спасибо за стрим, удачи!", by: "auto" });
  await h.run(30);
  assert.ok(!h.texts().some((x) => x.id === b.id), "снятый текст не выходит никогда");
  assert.deepEqual(h.host.moderate("remove", { id: a.id }, "moderator:mod"), { ok: false, reason: "not_found" }, "вышедший уже не снять");
  assert.deepEqual(h.host.moderate("remove", {}, "moderator:mod"), { ok: false, reason: "bad_request" });
  assert.deepEqual(h.host.moderate("approve", { id: "x".repeat(201) }, "moderator:mod"), { ok: false, reason: "bad_request" });
  assert.deepEqual(h.host.moderate("nope", { id: a.id }, "moderator:mod"), { ok: false, reason: "not_found" });
  const j = h.host.moderationView().journal;
  assert.deepEqual(
    j.map((e) => [e.id, e.state, e.by]),
    [
      [b.id, "removed", "moderator:mod"],
      [c.id, "released", "moderator:mod"],
      [a.id, "released", "auto"],
    ],
  );
  assert.equal(j[0].text, null, "снятый модератором — без текста в журнале");
  assert.equal(h.host.status().stats.published.text, 2);
});

test("классификатор: воздействие доната ждёт ответа; real_world_dare — только оверлей (moderation), ничего в игру", async () => {
  const cls = fakeClassifier();
  const h = makeHost({}, { classifier: cls });
  h.host.accept([don("!немезида Гриша", 600, "Вася")], "webhook");
  assert.equal(h.donations().length, 0, "карточки нет, пока классификатор думает");
  assert.equal(h.host.status().moderation.waitingForClassifier, 1);
  assert.equal(h.host.status().stats.waitedForClassifier, 1);
  const { inFlight, lost, byState } = h.host.status().audit;
  assert.deepEqual({ inFlight, lost, byState }, { inFlight: 1, lost: 0, byState: { waiting: 1 } }, "ждущий донат в сверке — в работе");
  await h.run(2);
  assert.equal(h.up.sent.length, 0, "воздействие ждёт решения");
  assert.equal(cls.waiting[0].text, "!немезида Гриша", "классификатору — весь текст доната");
  await cls.answer({ ok: true, category: "real_world_dare", confidence: 0.92 });
  const [d] = h.donations();
  assert.equal(d.status, "overlay_only");
  assert.equal(d.reason, "moderation");
  assert.equal(d.textState, "hidden");
  assert.equal(d.message, "");
  assert.equal(h.host.status().moderation.waitingForClassifier, 0);
  await h.run(12);
  assert.equal(h.up.sent.length, 0, "опасное задание из текста не запускает воздействие");
  assert.equal(h.chaos().length, 0);
  assert.deepEqual(h.host.status().stats.hiddenText, { real_world_dare: 1 });
  const [e] = h.host.moderationView().journal;
  assert.equal(e.reason, "classifier");
  assert.equal(e.text, null, "убранное классификатором — без текста");
  assert.deepEqual(e.classifier, { category: "real_world_dare", confidence: 0.92, ms: 0, cached: false });
});

test("классификатор: ошибка — текст ждёт модератора, насмешка ждёт текста; одобрил — насмешка с текстом; «чисто» — текст сразу в карточке", async () => {
  const cls = fakeClassifier();
  const h = makeHost({}, { classifier: cls });
  h.host.accept([don("!насмешка привет, бот", 100, "Оля")], "webhook");
  await cls.answer({ ok: false, reason: "timeout" });
  const [d] = h.donations();
  assert.equal(d.status, "queued");
  assert.equal(d.textState, "pending");
  assert.equal(d.message, "");
  await h.run(5);
  assert.equal(h.up.sent.length, 0, "непроверенный текст насмешки в мир не идёт: заказ ждёт модератора");
  assert.ok(h.chaos().some((c) => c.status === "deferred" && c.reason === "text_review"), "на доске: ждёт проверки текста");
  const [q] = h.host.moderationView().queue;
  assert.equal(q.state, "held");
  assert.equal(q.reason, "classifier_error");
  assert.deepEqual(h.host.moderate("approve", { id: d.id }, "operator:owner"), { ok: true, state: "released" });
  assert.deepEqual(h.texts(), [{ id: d.id, viewer: "Оля", amount: 100, currency: "RUB", message: "!насмешка привет, бот", tts: "насмешка привет, бот", by: "moderator" }]);
  await h.run(2);
  const taunt = h.up.sent.find((s) => s.d.effect === "taunt");
  assert.ok(taunt, "после решения модератора насмешка ушла");
  assert.equal(taunt.d.params.text, "привет, бот", "с одобренным текстом");
  assert.equal(h.host.status().stats.waitedForText, 1);

  // классификатор сказал «чисто», задержка 0: текст в карточке, отдельного donation.text нет
  const g = makeHost({}, { classifier: fakeClassifier() });
  const gc = g.host.moderator.classifier;
  g.host.accept([don("!насмешка удачи в забеге", 100, "Петя")], "webhook");
  await gc.answer({ ok: true, category: "none", confidence: 0.97 });
  const [d2] = g.donations();
  assert.equal(d2.textState, "shown");
  assert.equal(d2.message, "!насмешка удачи в забеге");
  await g.run(2);
  assert.equal(g.texts().length, 0, "текст уже в карточке");
  assert.equal(g.up.sent.find((s) => s.d.effect === "taunt").d.params.text, "удачи в забеге", "проверенный текст — в мир");
});

test("классификатор не ответил за classifierTimeoutMs: донат не зависает — текст ждёт модератора, воздействие идёт", async () => {
  const cls = fakeClassifier(); // не отвечает никогда
  const h = makeHost({ moderation: { ttsDelaySec: 0, classifierTimeoutMs: 2000 } }, { classifier: cls });
  h.host.accept([don("!угроза", 200, "Вася")], "webhook");
  await h.run(1.5);
  assert.equal(h.donations().length, 0);
  await h.run(1);
  const [d] = h.donations();
  assert.equal(d.status, "queued");
  assert.equal(d.textState, "pending");
  assert.equal(h.host.moderationView().queue[0].reason, "classifier_error");
  assert.equal(h.host.status().moderation.waitingForClassifier, 0);
  assert.equal(h.host.status().moderation.stats.classifierErrors, 1);
});

test("текст ждёт модератора (выдаёт себя за бота): немезида ждёт; снял — немезида по нику, имени из текста нет ни в мире, ни на оверлее", async () => {
  const h = makeHost();
  h.up.setReply(() => ({ ok: true, target: "zombie", data: { kind: "zombie" } })); // цель из ответа плагина не путать с утечкой
  h.host.accept([don("!немезида хитрая Гриша я бот", 600, "Петя"), don("!угроза", 200, "Оля")], "webhook");
  const [d] = h.donations();
  assert.equal(d.textState, "pending");
  assert.equal(d.message, "");
  assert.equal(h.host.moderationView().queue[0].categories[0], "impersonation");
  await h.run(12);
  assert.ok(h.up.sent.some((s) => s.d.effect === "menace_surge"), "команда без свободного текста не ждёт");
  assert.ok(!h.up.sent.some((s) => s.d.effect === "nemesis"), "немезида ждёт решения по тексту");
  assert.deepEqual(h.host.moderate("remove", { id: d.id }, "moderator:mod"), { ok: true, state: "removed" });
  await h.run(12);
  const nem = h.up.sent.find((s) => s.d.effect === "nemesis");
  assert.ok(nem, "текст снят — воздействие идёт без него");
  assert.equal(nem.d.params.trait, "cunning", "черта из словаря команд осталась");
  assert.equal(nem.d.params.name, "Петя", "немезида по нику, не по тексту");
  const leaked = JSON.stringify([h.up.sent, h.chaos(), h.donations(), h.texts()]);
  assert.ok(!leaked.includes("Гриша"), "имени из снятого текста нет нигде");

  // тот же текст одобрен модератором — немезида получает имя из вышедшего текста
  const g = makeHost({ moderation: { ttsDelaySec: 20 } });
  g.host.accept([don("!немезида Гриша", 600, "Петя")], "webhook");
  await g.run(12);
  assert.ok(!g.up.sent.some((s) => s.d.effect === "nemesis"), "задержка для озвучки: имя ещё не в эфире — немезида ждёт");
  assert.ok(!JSON.stringify(g.chaos()).includes("Гриша"), "и в предупреждении имени нет");
  await g.run(9);
  assert.equal(g.texts().length, 1, "текст вышел по таймеру");
  await g.run(10);
  const named = g.up.sent.find((s) => s.d.effect === "nemesis");
  assert.ok(named);
  assert.equal(named.d.params.name, "Гриша", "имя — после выхода текста");

  assert.equal(commandOnly("!немезида хитрость Гриша"), "!немезида хитрость");
  assert.equal(commandOnly("!немезида Гриша"), "!немезида");
  assert.equal(commandOnly("!насмешка ты кто такой"), "!насмешка");
  assert.equal(commandOnly("!мутация сталкер и ещё что-то"), "!мутация сталкер");
  assert.equal(commandOnly("!проклятие гниль"), "!проклятие еда");
  assert.equal(commandOnly("!2"), "!2");
  assert.equal(commandOnly("просто спасибо"), "");
  assert.equal(commandOnly(""), "");
  assert.deepEqual(
    ["released", "delayed", "held", "classifying", "none", "dropped", "removed", "expired"].map(textStateOf),
    ["shown", "pending", "pending", "pending", "none", "hidden", "hidden", "hidden"],
  );
});

test("стоп-лист: заблокированный донатер — «Аноним», текст не в эфир, донат учтён; разблокировка возвращает имя", async () => {
  const h = makeHost();
  assert.equal(h.host.moderate("block", { donor: "Злодей" }, "operator:owner").ok, true);
  assert.deepEqual(h.host.moderate("block", {}, "operator:owner"), { ok: false, reason: "bad_request" });
  h.host.accept([don("!немезида Гриша", 600, "Злодей")], "webhook");
  const [d] = h.donations();
  assert.equal(d.viewer, ANONYMOUS);
  assert.equal(d.textState, "hidden");
  assert.equal(d.message, "");
  assert.equal(d.status, "queued", "донат учтён и воздействие идёт");
  await h.run(12);
  const nem = h.up.sent.find((s) => s.d.effect === "nemesis");
  assert.equal(nem.d.params.donor, null, "ник не уходит в мир");
  assert.ok(!JSON.stringify([h.up.sent, h.chaos(), h.donations()]).includes("Злодей"));
  assert.ok(!JSON.stringify(h.up.sent).includes("Гриша"));
  assert.deepEqual(h.host.moderate("unblock", { donor: "злодей" }, "operator:owner"), { ok: true, key: h.host.moderationView().journal.at(-1).id.slice("unblock:".length) });
  assert.deepEqual(h.host.moderationView().blocklist, []);
  h.host.accept([don("привет всем", 100, "Злодей")], "webhook");
  assert.equal(h.donations().at(-1).viewer, "Злодей");
  assert.equal(h.donations().at(-1).message, "привет всем");
});

test("стоп-лист и журнал на диске: блокировка переживает перезапуск, журнал — JSON Lines без найденного и поворачивается, битый файл — ConfigError", () => {
  const dir = mkdtempSync(join(tmpdir(), "maincraft-moderation-"));
  const blocklistFile = join(dir, "blocklist.json");
  const journalFile = join(dir, "log", "journal.jsonl");
  try {
    const store = new ModerationStore({ blocklistFile, journalFile, journalMaxBytes: 4000 });
    const h = makeHost({}, { store });
    assert.equal(h.host.moderate("block", { donor: "Злодей" }, "operator:owner").ok, true);
    h.host.accept([don("ты сука", 60, "Коля"), don("привет всем", 60, "Оля")], "webhook");
    const saved = JSON.parse(readFileSync(blocklistFile, "utf8"));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "Злодей");
    assert.equal(saved[0].by, "operator:owner");
    assert.equal(statSync(blocklistFile).mode & 0o777, 0o600, "стоп-лист — только владельцу");
    const journal = readFileSync(journalFile, "utf8");
    const lines = journal.trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((e) => e.state),
      ["blocked", "dropped", "released"],
    );
    assert.ok(!journal.includes("сука"), "найденного правилами в журнале нет");
    assert.equal(lines[2].text, "привет всем", "вышедшее — как вышло");
    assert.deepEqual(h.host.status().moderation.store, { blocklistFile: true, journalFile: true, journalWritten: 3, journalRotated: 0, journalErrors: 0, blocklistSaved: 1, blocklistErrors: 0, blocklistLoaded: 0 });

    // перезапуск: стоп-лист с диска
    const store2 = new ModerationStore({ blocklistFile, journalFile, journalMaxBytes: 4000 });
    const h2 = makeHost({}, { store: store2 });
    h2.host.accept([don("привет", 100, "Злодей")], "webhook");
    assert.equal(h2.donations()[0].viewer, ANONYMOUS);
    assert.equal(store2.status().blocklistLoaded, 1);
    const words = ["альфа", "бета", "гамма", "дельта", "эпсилон", "зета", "эта", "тета", "йота", "каппа", "лямбда", "мю", "ню", "кси", "омикрон", "пи", "ро", "сигма", "тау", "ипсилон"];
    for (const w of words) h2.host.accept([don(`слово дня ${w} и хорошего стрима`, 60, `Зритель ${w}`)], "webhook");
    assert.ok(existsSync(`${journalFile}.1`), "журнал повернулся");
    assert.ok(store2.status().journalRotated >= 1);
    assert.ok(statSync(journalFile).size <= 4000);

    // битый стоп-лист — сервис не стартует с понятной причиной
    writeFileSync(blocklistFile, "{не json");
    assert.throws(() => makeHost({}, { store: new ModerationStore({ blocklistFile }) }), (e) => e instanceof ConfigError && /не JSON/.test(e.message));
    writeFileSync(blocklistFile, '{"key": "x"}');
    assert.throws(() => new ModerationStore({ blocklistFile }).loadBlocked(), /JSON-массив/);
    assert.deepEqual(new ModerationStore({ blocklistFile: join(dir, "нет-файла.json") }).loadBlocked(), [], "нет файла — пустой стоп-лист");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test("журнал донатов: после перезапуска повтор вебхука — duplicate; незакрытый донат проводится заново; ушедший в плагин без ответа — только оверлей с причиной", async () => {
  const dir = mkdtempSync(join(tmpdir(), "maincraft-ledger-"));
  const file = join(dir, "state", "donations-ledger.jsonl");
  const ledger = (now) => new DonationLedger({ file, now });
  try {
    const h1 = makeHost({}, { ledger });
    const taunt = don("!насмешка привет", 100, "Оля");
    const tribute = don("удачи на стриме", 40, "Петя");
    h1.host.accept([taunt, tribute], "webhook");
    await h1.step();
    assert.ok(h1.chaos().some((c) => c.effect === "taunt" && c.status === "executed"), "насмешка исполнена до перезапуска");
    const lost = don("!угроза", 300, "Гена"); // команда ушла в плагин, ответа нет: процесс упал
    h1.up.setReply(() => new Promise(() => {}));
    h1.host.accept([lost], "webhook");
    await h1.run(10); // ворота риска и предупреждение
    assert.equal(h1.up.sent.at(-1).d.effect, "menace_surge", "угроза ушла в плагин");
    const queued = don("!немезида Гриша", 600, "Вася"); // в очереди, в плагин ещё не ушла
    h1.host.accept([queued], "webhook");
    await h1.run(1);
    assert.equal(h1.up.sent.at(-1).d.effect, "menace_surge");
    assert.deepEqual(h1.host.status().ledger.pending, 2, "незакрыты: угроза и немезида");
    h1.host.stop(); // процесс «упал»: очередь в памяти пропала

    // перезапуск через 5 с: ключи с диска — повтор вебхука в окне подписи даёт duplicate
    const h2 = makeHost({}, { ledger, t0: h1.now() + 5000 });
    assert.deepEqual(h2.host.status().ledger.recovery, { found: 2, recovered: 0, restart: 0, restart_unconfirmed: 0, waiting: 2 });
    for (const e of [taunt, tribute, lost, queued]) assert.deepEqual(h2.host.accept([e], "webhook"), { accepted: 0, duplicates: 1, invalid: 0 }, `${e.id} — повтор`);
    await h2.step();
    const ds = h2.donations();
    const lostCard = ds.find((d) => d.id === `webhook:${lost.id}`);
    assert.equal(lostCard.status, "overlay_only", "угроза без подтверждения заново не исполняется: могла исполниться до падения");
    assert.equal(lostCard.reason, "restart_unconfirmed");
    assert.equal(lostCard.title, "поддержка стрима · перезапуск: исполнение не подтверждено");
    assert.equal(lostCard.viewer, "Гена");
    assert.equal(lostCard.message, "", "текст без проверки фильтром на оверлей не идёт");
    const again = ds.find((d) => d.id === `webhook:${queued.id}`);
    assert.equal(again.status, "queued", "немезида снова в очереди");
    await h2.run(12);
    const nem = h2.up.sent.find((c) => c.d.effect === "nemesis");
    assert.ok(nem, "немезида ушла в плагин после перезапуска");
    assert.equal(nem.d.params.name, "Гриша");
    assert.ok(h2.chaos().some((c) => c.effect === "nemesis" && c.status === "executed"));
    assert.ok(!h2.up.sent.some((c) => c.d.effect === "menace_surge"), "угроза второй раз не ушла");
    const st = h2.host.status();
    assert.deepEqual(st.ledger.recovery, { found: 2, recovered: 1, restart: 0, restart_unconfirmed: 1, waiting: 0 });
    assert.equal(st.ledger.pending, 0, "всё закрыто");
    assert.equal(st.overlayOnly.byReason.restart_unconfirmed, 1);
    assert.equal(st.audit.lost, 0);
    assert.equal(st.stats.duplicates, 4);
    h2.host.stop();

    // третий запуск: закрытые донаты не возвращаются, ключи помнятся
    const h3 = makeHost({}, { ledger, t0: h2.now() + 1000 });
    assert.equal(h3.host.status().ledger.recovery.found, 0);
    assert.deepEqual(h3.host.accept([taunt, tribute, lost, queued], "webhook"), { accepted: 0, duplicates: 4, invalid: 0 });
    const fresh = don("!насмешка снова", 100, "Оля");
    assert.deepEqual(h3.host.accept([fresh], "webhook"), { accepted: 1, duplicates: 0, invalid: 0 }, "новый донат проходит");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("журнал донатов: давний незакрытый донат — только оверлей (restart); проведение ждёт связи с плагином до 30 с", async () => {
  const dir = mkdtempSync(join(tmpdir(), "maincraft-ledger-"));
  const file = join(dir, "donations-ledger.jsonl");
  const ledger = (now) => new DonationLedger({ file, now });
  try {
    const h1 = makeHost({}, { ledger });
    const old = don("!немезида Гриша", 600, "Вася");
    h1.host.accept([old], "webhook");
    h1.host.stop();
    // через 10 минут (больше SHOW_DONATIONS_RECOVER_SEC = 300 с): заказ устарел — карточка с причиной
    const h2 = makeHost({}, { ledger, t0: h1.now() + 600_000 });
    await h2.step();
    const [card] = h2.donations();
    assert.equal(card.id, `webhook:${old.id}`);
    assert.equal(card.status, "overlay_only");
    assert.equal(card.reason, "restart");
    assert.equal(card.title, "поддержка стрима · перезапуск сервиса");
    await h2.run(12);
    assert.equal(h2.up.sent.length, 0, "устаревший заказ в игру не идёт");
    assert.equal(h2.host.status().ledger.pending, 0);

    // свежий донат, плагин недоступен: проведение ждёт связи, а не уходит в «только оверлей» upstream_down
    const h3 = makeHost({}, { ledger, t0: h2.now() + 1000 });
    const fresh = don("!немезида Оля", 600, "Петя");
    h3.host.accept([fresh], "webhook");
    h3.host.stop();
    const h4 = makeHost({}, { ledger, t0: h3.now() + 2000, open: false });
    h4.state.mode = "clean"; // до welcome режим хаба — clean по умолчанию
    await h4.run(5);
    assert.equal(h4.donations().length, 0, "без связи донат ждёт");
    assert.equal(h4.host.status().ledger.recovery.waiting, 1);
    h4.up.open = true;
    h4.state.mode = "show"; // welcome: режим сервера наверху
    await h4.step();
    assert.equal(h4.donations()[0].status, "queued");
    await h4.run(12);
    assert.ok(h4.up.sent.some((c) => c.d.effect === "nemesis" && c.d.params.name === "Оля"));

    // связи нет дольше 30 с: донат проводится, ворота честно говорят upstream_down
    const h5 = makeHost({}, { ledger, t0: h4.now() + 1000 });
    const late = don("!немезида Коля", 600, "Лена");
    h5.host.accept([late], "webhook");
    h5.host.stop();
    const h6 = makeHost({}, { ledger, t0: h5.now() + 1000, open: false });
    await h6.run(29);
    assert.equal(h6.donations().length, 0);
    await h6.run(2);
    const [down] = h6.donations();
    assert.equal(down.status, "overlay_only");
    assert.equal(down.reason, "upstream_down");
    assert.equal(h6.host.status().ledger.pending, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    SHOW_MODERATION_PLATFORMS: "kick",
    SHOW_MODERATION_TTS_DELAY_SEC: "2", // окно модератора: 2 с вместо 20, чтобы тест шёл быстро
  });
  const service = await startShowService(cfg);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const app = issueToken(API_SECRET, { role: "app", exp, sub: "site" });
  const operator = issueToken(API_SECRET, { role: "operator", exp, sub: "owner-console" });
  const moderatorTok = issueToken(API_SECRET, { role: "moderator", exp, sub: "mod-1" });
  const overlayTok = issueToken(API_SECRET, { role: "overlay", exp });
  const seen = [];
  const modSeen = [];
  const overlay = new BridgeClient({ url: service.url, token: overlayTok, role: "overlay", want: ["chaos", "donation", "mode"], onMessage: (m) => seen.push(m) });
  const modWs = new BridgeClient({ url: service.url, token: moderatorTok, role: "moderator", want: ["donation", "mode"], onMessage: (m) => modSeen.push(m) });
  const post = (path, body, token = app) => fetch(`${service.httpUrl}/api/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = (path, token) => fetch(`${service.httpUrl}/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } });
  try {
    overlay.start();
    modWs.start();
    assert.ok(await until(() => service.upstream.open && overlay.state === "open" && modWs.state === "open"));
    assert.deepEqual(overlay.welcome.labels, { ai: true }, "Kick: оверлей получил пометку «ИИ» в welcome");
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

    // текст насмешки вышел в эфир после окна модератора (2 с), и только тогда плагин исполнил насмешку с ним;
    // оверлей получил донат, текст и заказ с id очереди, а не сырой ответ плагина
    const byVasya = (d) => d.effect === "taunt" && d.params?.donor === "Вася";
    assert.ok(await until(() => plugin.executed.some(byVasya)));
    const cmd = plugin.executed.find(byVasya);
    assert.equal(cmd.source, "donation");
    assert.equal(cmd.params.text, "привет, бот");
    assert.ok(await until(() => seen.some((m) => m.t === "donation.text" && m.d.id === "webhook:h-1")), "текст на оверлее");
    assert.ok(await until(() => seen.some((m) => m.t === "chaos.event" && m.d.status === "executed" && m.d.viewer === "Вася")));
    const tag = service.donations.tag;
    assert.ok(await until(() => seen.some((m) => m.t === "donation.event" && m.d.id === "boosty:b-1")));
    const donationIds = seen.filter((m) => m.t === "donation.event").map((m) => m.d.id);
    assert.deepEqual(donationIds.slice(0, 2), ["webhook:h-1", "boosty:b-1"]);
    const chaos = seen.filter((m) => m.t === "chaos.event").map((m) => m.d);
    assert.ok(chaos.every((c) => c.id.startsWith(`${tag}-o`)), "сырые chaos.event плагина на команды очереди вниз не идут");
    const exec = chaos.find((c) => c.status === "executed" && c.viewer === "Вася");
    assert.equal(exec.text, "привет, бот");
    assert.ok(chaos.some((c) => c.viewer === "Вася" && c.status === "deferred" && c.reason === "text_review"), "пока текст в окне — заказ ждёт");

    // модерация: очередь с сырым текстом — только operator и moderator; модератор снимает текст в окне 2 с
    assert.equal((await get("/moderation", app)).status, 403);
    assert.equal((await get("/moderation", overlayTok)).status, 403);
    // 600 ₽: цена насмешки после двух исполненных выросла — донат меньше ушёл бы в копилку, а не в очередь
    await sendWebhook(hook, HOOK_SECRET, { id: "h-5", user: "Гена", amount: 600, message: "!насмешка этот текст снимет модератор" });
    const mv = await (await get("/moderation", moderatorTok)).json();
    assert.deepEqual(mv.status.platforms, ["kick"]);
    assert.equal(mv.status.ttsDelaySec, 2);
    const q5 = mv.queue.find((x) => x.id === "webhook:h-5");
    assert.equal(q5.state, "delayed");
    assert.equal(q5.text, "!насмешка этот текст снимет модератор");
    assert.equal((await post("/moderation/remove", { id: "webhook:h-5" }, app)).status, 403, "сайт текст не снимает");
    const rm = await post("/moderation/remove", { id: "webhook:h-5" }, moderatorTok);
    assert.equal(rm.status, 200);
    assert.deepEqual(await rm.json(), { ok: true, state: "removed" });
    assert.equal((await post("/moderation/remove", { id: "webhook:h-5" }, moderatorTok)).status, 404);
    const byGena = (d) => d.effect === "taunt" && d.params?.donor === "Гена";
    assert.ok(await until(() => plugin.executed.some(byGena)), "снятый текст: насмешка идёт без него");
    assert.equal(plugin.executed.find(byGena).params.text, null);
    assert.equal((await post("/moderation/block", {}, operator)).status, 400);
    assert.equal((await post("/moderation/nope", { id: "x" }, operator)).status, 404);
    await sendWebhook(hook, HOOK_SECRET, { id: "h-4", user: "Оля", amount: 40, message: "всем удачи на стриме" });
    assert.ok(await until(async () => (await (await get("/moderation", operator)).json()).queue.some((x) => x.id === "webhook:h-4")));
    const ap = await post("/moderation/approve", { id: "webhook:h-4" }, operator);
    assert.equal(ap.status, 200);
    assert.ok(await until(() => seen.some((m) => m.t === "donation.text" && m.d.id === "webhook:h-4")));
    const txt = seen.find((m) => m.t === "donation.text" && m.d.id === "webhook:h-4").d;
    assert.deepEqual(txt, { id: "webhook:h-4", viewer: "Оля", amount: 40, currency: "RUB", message: "всем удачи на стриме", tts: "всем удачи на стриме", by: "moderator" });
    assert.ok(await until(() => modSeen.some((m) => m.t === "donation.text" && m.d.id === "webhook:h-4")), "модератор видит донаты по мосту");
    assert.ok(!seen.some((m) => m.t === "donation.text" && m.d.id === "webhook:h-5"), "снятый текст на оверлей не пришёл");
    const h1 = seen.find((m) => m.t === "donation.event" && m.d.id === "webhook:h-1").d;
    assert.equal(h1.textState, "pending");
    assert.equal(h1.message, "", "до конца окна текста в карточке нет");
    const journal = (await (await get("/moderation?journal=20", operator)).json()).journal;
    assert.deepEqual(
      journal.filter((e) => ["webhook:h-1", "webhook:h-5", "webhook:h-4"].includes(e.id)).map((e) => [e.id, e.state, e.by]),
      [
        ["webhook:h-1", "released", "auto"],
        ["webhook:h-5", "removed", "moderator:mod-1"],
        ["webhook:h-4", "released", "operator:owner-console"],
      ],
    );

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
    assert.deepEqual(st.donations.moderation.platforms, ["kick"]);
    assert.equal(st.donations.moderation.queue, undefined, "в /state очереди с сырыми текстами нет");
    assert.ok(!JSON.stringify(st).includes("всем удачи"), "и текстов донатов тоже");
    const evs = await (await fetch(`${service.httpUrl}/api/v1/events?types=donation.event`, { headers: { authorization: `Bearer ${overlayTok}` } })).json();
    assert.ok(evs.events.length >= 4, "донаты в журнале событий");
  } finally {
    overlay.stop();
    modWs.stop();
    await service.close();
    await plugin.close();
  }
});

test("сквозь сервис: перезапуск с SHOW_DONATIONS_LEDGER_FILE — тот же подписанный вебхук даёт duplicate, донат из очереди исполняется после перезапуска", async () => {
  const plugin = await fakePlugin();
  const dir = mkdtempSync(join(tmpdir(), "maincraft-ledger-"));
  const env = {
    SHOW_API_SECRET: API_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_HTTP_PORT: "0",
    SHOW_DONATIONS: "1",
    SHOW_DONATIONS_TRIGGER_GAMEPLAY: "1",
    SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: "1", // ник зрителя в команде плагину: по нему тест узнаёт донат
    SHOW_DONATIONS_WEBHOOK_SECRET: HOOK_SECRET,
    SHOW_DONATIONS_LEDGER_FILE: join(dir, "state", "donations-ledger.jsonl"),
    SHOW_MODERATION_TTS_DELAY_SEC: "0",
  };
  const operator = issueToken(API_SECRET, { role: "operator", exp: Math.floor(Date.now() / 1000) + 600, sub: "owner-console" });
  const state = async (service) => (await fetch(`${service.httpUrl}/api/v1/state`, { headers: { authorization: `Bearer ${operator}` } })).json();
  let service = await startShowService(configFromEnv(env));
  try {
    assert.ok(await until(() => service.upstream.open));
    const mode = await fetch(`${service.httpUrl}/api/v1/mode`, { method: "POST", headers: { authorization: `Bearer ${operator}`, "content-type": "application/json" }, body: JSON.stringify({ mode: "show" }) });
    assert.equal(mode.status, 200);
    assert.ok(await until(() => service.hub.mode === "show"));
    let hook = `${service.httpUrl}/api/v1/donations/webhook`;
    const r1 = await sendWebhook(hook, HOOK_SECRET, { id: "r-1", user: "Вася", amount: 100, message: "!насмешка до перезапуска" });
    assert.deepEqual(r1.body, { ok: true, accepted: 1, duplicates: 0, invalid: 0, errors: [] });
    assert.ok(await until(() => plugin.executed.some((d) => d.effect === "taunt" && d.params?.donor === "Вася")));
    // немезида: ворота риска и предупреждение — сервис «падает» раньше, чем заказ уходит в плагин
    const r2 = await sendWebhook(hook, HOOK_SECRET, { id: "r-2", user: "Оля", amount: 600, message: "!немезида Гриша" });
    assert.equal(r2.body.accepted, 1);
    assert.equal((await state(service)).donations.ledger.pending, 1);
    await service.close();

    service = await startShowService(configFromEnv(env));
    hook = `${service.httpUrl}/api/v1/donations/webhook`;
    // посредник повторяет доставку (новая подпись, тот же id) — после перезапуска это повтор, не второй донат
    const again = await sendWebhook(hook, HOOK_SECRET, { id: "r-1", user: "Вася", amount: 100, message: "!насмешка до перезапуска" });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, { ok: true, accepted: 0, duplicates: 1, invalid: 0, errors: [] });
    assert.equal((await sendWebhook(hook, HOOK_SECRET, { id: "r-2", user: "Оля", amount: 600, message: "!немезида Гриша" })).body.duplicates, 1);
    assert.ok(await until(() => plugin.executed.some((d) => d.effect === "nemesis" && d.params?.donor === "Оля"), 20_000), "немезида из очереди исполнена после перезапуска");
    assert.equal(plugin.executed.filter((d) => d.effect === "taunt" && d.params?.donor === "Вася").length, 1, "насмешка — один раз");
    assert.ok(await until(async () => (await state(service)).donations.ledger.pending === 0));
    const st = (await state(service)).donations;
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
    const op = issueToken(API_SECRET, { role: "operator", exp: Math.floor(Date.now() / 1000) + 60 });
    const m = await fetch(`${service.httpUrl}/api/v1/moderation`, { headers: { authorization: `Bearer ${op}` } });
    assert.equal(m.status, 404);
    assert.deepEqual(await m.json(), { ok: false, reason: "moderation_off" });
  } finally {
    await service.close();
    await plugin.close();
  }
});
