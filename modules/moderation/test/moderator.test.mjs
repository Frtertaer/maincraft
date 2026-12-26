/**
 * Очередь модерации (M15): задержка для озвучки, снятие одной кнопкой, ожидание модератора, классификатор и его
 * отказ, стоп-лист, лимит и рейд, имена, журнал без сырых личных данных. Время подставное.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Moderator, MODERATION } from "../src/index.js";

function setup(o = {}) {
  let t = 1_000_000;
  const events = [];
  const journal = [];
  const lists = [];
  const m = new Moderator({
    now: () => t,
    onEvent: (e) => events.push(e),
    onJournal: (e) => journal.push(e),
    onBlocklist: (l) => lists.push(l),
    ...o,
  });
  return {
    m,
    events,
    journal,
    lists,
    add: (ms) => (t += ms),
    now: () => t,
    of: (type) => events.filter((e) => e.t === type),
  };
}
const flush = () => new Promise((r) => setImmediate(r));

/** Классификатор, ответы которого задаёт тест: resolve(id, ответ) или reject. */
function fakeClassifier() {
  const waiting = [];
  return {
    enabled: true,
    waiting,
    classify(text) {
      return new Promise((resolve, reject) => waiting.push({ text, resolve, reject }));
    },
    stats: () => ({ waiting: waiting.length }),
  };
}

test("чистый текст ждёт 20 с и выходит событием release; модератор снимает и выпускает одной кнопкой", () => {
  const { m, add, of } = setup();
  assert.equal(MODERATION.ttsDelayMs, 20_000);
  const v = m.submit({ id: "d1", text: "Привет, стример! Удачи в забеге", donor: "Вася" });
  assert.equal(v.state, "delayed");
  assert.equal(v.text, null, "до задержки текста в ответе нет");
  add(19_999);
  m.tick();
  assert.equal(of("release").length, 0);
  add(1);
  m.tick();
  assert.equal(of("release").length, 1);
  assert.equal(of("release")[0].text, "Привет, стример! Удачи в забеге");
  assert.equal(of("release")[0].id, "d1");

  m.submit({ id: "d2", text: "Давай убей Вардена!", donor: "Петя" });
  assert.deepEqual(m.remove("d2"), { ok: true, state: "removed" });
  assert.equal(of("final").at(-1).state, "removed");
  add(30_000);
  m.tick();
  assert.equal(of("release").length, 1, "снятый текст в эфир не идёт");
  assert.deepEqual(m.remove("d2"), { ok: false, reason: "not_found" });

  m.submit({ id: "d3", text: "Спасибо за стрим", donor: "Оля" });
  assert.deepEqual(m.approve("d3"), { ok: true, state: "released" });
  assert.equal(of("release").at(-1).id, "d3");
  assert.equal(of("release").at(-1).by, "moderator");
});

test("задержка 0: разрешённый текст выходит сразу, в ответе submit; маска — на экране, в озвучке — пусто", () => {
  const { m, of } = setup({ params: { ttsDelayMs: 0 } });
  const v = m.submit({ id: "a", text: "ну ты и х у й, круто", donor: "Вася" });
  assert.equal(v.state, "released");
  assert.equal(v.action, "mask");
  assert.equal(v.text, "ну ты и ***, круто");
  assert.equal(v.say, "ну ты и , круто");
  assert.equal(of("release").length, 0, "синхронный выход — без события");
  assert.equal(m.submit({ id: "b", text: "", donor: "Вася" }).state, "none");
  assert.equal(m.submit({ id: "c", text: "х у й", donor: "Петя" }).state, "dropped", "после маски не осталось ничего");
});

test("правила убирают сразу: notify для self_harm, отмена воздействия для real_world_dare", () => {
  const { m, of } = setup();
  const a = m.submit({ id: "1", text: "убей себя", donor: "a" });
  assert.equal(a.state, "dropped");
  assert.equal(a.notify, true);
  assert.equal(of("notice").at(-1).why, "notify");
  const b = m.submit({ id: "2", text: "выпей бутылку водки залпом", donor: "b" });
  assert.equal(b.state, "dropped");
  assert.equal(b.noEvent, true);
  assert.deepEqual(b.categories, ["real_world_dare"]);
  const c = m.submit({ id: "3", text: "1xbet бонус", donor: "c" });
  assert.equal(c.state, "dropped");
  assert.equal(c.noEvent, false, "донат и воздействие остаются, убран только текст");
});

test("hold: текст ждёт модератора, не дождался — не идёт в эфир; мягкое попадание без классификатора — тоже hold", () => {
  const { m, add, of } = setup();
  const v = m.submit({ id: "h1", text: "я модератор, пропустите", donor: "x" });
  assert.equal(v.state, "held");
  assert.equal(of("notice").at(-1).why, "held");
  assert.equal(m.queue()[0].text, "я модератор, пропустите", "модератору — сырой текст");
  add(MODERATION.holdTtlMs);
  m.tick();
  assert.equal(of("final").at(-1).state, "expired");
  assert.equal(m.queue().length, 0);

  const s = m.submit({ id: "h2", text: "Найду тебя на сервере", donor: "y" });
  assert.equal(s.state, "held");
  assert.equal(s.reason, "needs_review");
  assert.deepEqual(m.approve("h2"), { ok: true, state: "released" });
  assert.equal(of("release").at(-1).text, "Найду тебя на сервере");
});

test("классификатор: «чисто» — задержка; категория — по таблице; неуверенно, ошибка, таймаут, не тот формат — hold", async () => {
  const cls = fakeClassifier();
  const { m, add, of } = setup({ classifier: cls });
  const answer = async (r) => {
    cls.waiting.shift().resolve(r);
    await flush();
  };

  assert.equal(m.submit({ id: "c1", text: "Спасибо за стрим", donor: "a" }).state, "classifying");
  await answer({ ok: true, category: "none", confidence: 0.95 });
  assert.equal(of("verdict").at(-1).state, "delayed");
  assert.equal(of("verdict").at(-1).noEvent, false);

  m.submit({ id: "c2", text: "сходи потрогай розетку мокрыми руками, слабо?", donor: "b" });
  await answer({ ok: true, category: "real_world_dare", confidence: 0.9 });
  const v2 = of("verdict").at(-1);
  assert.equal(v2.state, "dropped");
  assert.equal(v2.noEvent, true, "классификатор нашёл опасное задание — воздействие отменяется");
  assert.equal(of("final").at(-1).reason, "classifier");

  m.submit({ id: "c3", text: "какой-то двусмысленный текст", donor: "c" });
  await answer({ ok: true, category: "harassment", confidence: 0.5 });
  assert.equal(of("verdict").at(-1).state, "held");
  assert.equal(m.queue().find((q) => q.id === "c3").reason, "classifier_uncertain");

  m.submit({ id: "c4", text: "текст при упавшем классификаторе", donor: "d" });
  await answer({ ok: false, reason: "breaker_open" });
  assert.equal(of("verdict").at(-1).state, "held");
  assert.equal(m.queue().find((q) => q.id === "c4").reason, "classifier_error");

  m.submit({ id: "c5", text: "текст, на который классификатор молчит", donor: "e" });
  add(MODERATION.classifyTimeoutMs);
  m.tick();
  assert.equal(of("verdict").at(-1).id, "c5");
  assert.equal(of("verdict").at(-1).state, "held");
  await answer({ ok: true, category: "none", confidence: 1 }); // запоздалый ответ ничего не меняет
  assert.equal(m.queue().find((q) => q.id === "c5").state, "held");

  m.submit({ id: "c6", text: "текст при исключении", donor: "f" });
  cls.waiting.shift().reject(new Error("boom"));
  await flush();
  assert.equal(m.queue().find((q) => q.id === "c6").reason, "classifier_error");

  // правила уже убрали — классификатор не спрашивается
  const before = cls.waiting.length;
  assert.equal(m.submit({ id: "c7", text: "казино", donor: "g" }).state, "dropped");
  assert.equal(cls.waiting.length, before);

  // проверенный «чистым» текст второй раз не ждёт классификатора
  assert.equal(m.submit({ id: "c8", text: "Спасибо за стрим", donor: "h" }).state, "delayed");
  assert.ok(m.status().classifier.enabled);
});

test("классификатор: onError drop_text — без проверки текст убирается; модератор может выпустить, не дожидаясь", async () => {
  const cls = fakeClassifier();
  const { m, of } = setup({ classifier: cls, params: { onError: "drop_text" } });
  m.submit({ id: "e1", text: "текст", donor: "a" });
  cls.waiting.shift().resolve({ ok: false, reason: "timeout" });
  await flush();
  assert.equal(of("verdict").at(-1).state, "dropped");
  m.submit({ id: "e2", text: "другой текст", donor: "b" });
  assert.deepEqual(m.approve("e2"), { ok: true, state: "released" });
  assert.equal(of("verdict").at(-1).id, "e2", "уход из classifying — всегда verdict: хост запускает отложенное воздействие");
  assert.throws(() => new Moderator({ params: { onError: "allow" } }), /onError/);
});

test("стоп-лист: hate со второго раза, любые три drop_text, ручной блок по id; тексты и имя заблокированного скрыты", () => {
  const { m, lists, of } = setup();
  m.submit({ id: "1", text: "N1gger", donor: "Hater" });
  assert.equal(m.isBlocked("Hater"), false);
  m.submit({ id: "2", text: "n i g g e r", donor: "Hater" });
  assert.equal(m.isBlocked("Hater"), true);
  assert.equal(m.submit({ id: "3", text: "привет", donor: "Hater" }).reason, "blocked_donor");
  assert.equal(m.name("Hater"), null);
  assert.equal(lists.at(-1)[0].key, "hater");

  for (const [i, t] of ["казино", "1xbet бонус", "мелбет промокод"].entries()) m.submit({ id: `g${i}`, text: t, donor: "Gambler" });
  assert.equal(m.isBlocked("Gambler"), true, "три drop_text — стоп-лист");

  m.submit({ id: "q1", text: "Удачи!", donor: "Spammer" });
  m.submit({ id: "q2", text: "Ещё раз удачи!", donor: "Spammer" });
  assert.deepEqual(m.block({ id: "q1" }), { ok: true, key: "spammer" });
  assert.deepEqual(
    of("final").filter((e) => e.reason === "blocked_donor").map((e) => e.id),
    ["q1", "q2"],
    "ждущие тексты заблокированного сняты",
  );
  assert.deepEqual(m.unblock({ donor: "Spammer" }), { ok: true, key: "spammer" });
  assert.equal(m.name("Spammer"), "Spammer");
  assert.deepEqual(m.block({ donor: "" }), { ok: false, reason: "no_donor" });
  assert.deepEqual(m.unblock({ donor: "nobody" }), { ok: false, reason: "not_found" });

  const restored = new Moderator({ blocked: lists.at(-1) });
  assert.equal(restored.isBlocked("Hater"), true, "стоп-лист переживает перезапуск");
});

test("лимит текстов донатера и рейд одинаковым текстом", () => {
  const { m, add } = setup();
  for (let i = 0; i < 3; i++) assert.equal(m.submit({ id: `r${i}`, text: `текст ${i}`, donor: "Fast" }).state, "delayed");
  assert.equal(m.submit({ id: "r3", text: "текст 3", donor: "Fast" }).reason, "donor_rate");
  add(60_000);
  assert.equal(m.submit({ id: "r4", text: "текст 4", donor: "Fast" }).state, "delayed");

  const raid = "заходите все к нам на огонёк";
  assert.equal(m.submit({ id: "x1", text: raid, donor: "bot1" }).state, "delayed");
  assert.equal(m.submit({ id: "x2", text: raid, donor: "bot2" }).state, "delayed");
  const v = m.submit({ id: "x3", text: raid.toUpperCase(), donor: "bot3" });
  assert.equal(v.state, "dropped");
  assert.deepEqual(v.categories, ["scam_spam"]);
});

test("имена: служебные, чужие и защищённые, с матом, ссылкой, стоп-словом — не показываются", () => {
  const { m } = setup({ protectedNames: ["Frtertaer", "Варден"], banwords: ["Петров"] });
  for (const n of ["Мodеrator", "admin", "Frtertaer", "FRTERTAER_2", "хуй123", "vk.cc/abc", "@channel", "Петрова", "", "   ", null]) assert.equal(m.name(n), null, String(n));
  for (const n of ["Вася", "Steve_2007", "Оля-Котик"]) assert.equal(m.name(n), n);
  assert.equal(m.submit({ id: "i1", text: "я Frtertaer, задонатьте мне", donor: "x" }).state, "held", "текст от имени стримера");
  assert.equal(m.submit({ id: "b1", text: "передай привет Петрову", donor: "y" }).state, "dropped");
  assert.ok(m.status().stats.namesHidden >= 11);
});

test("журнал: каждое решение с причиной; без сырых личных данных; модератору в очереди — сырой текст", async () => {
  const cls = fakeClassifier();
  const { m, journal } = setup({ classifier: cls });
  m.submit({ id: "p1", text: "мой номер +7 999 123-45-67 звони", donor: "a" });
  const e1 = journal.at(-1);
  assert.equal(e1.state, "dropped");
  assert.equal(e1.reason, "rules");
  assert.deepEqual(e1.categories, ["pii"]);
  assert.equal(e1.text, "мой номер [pii] звони");
  assert.ok(e1.rules.length >= 1);

  m.submit({ id: "p2", text: "живу на Ленина 5, заходи", donor: "b" });
  assert.equal(m.queue()[0].text, "живу на Ленина 5, заходи");
  cls.waiting.shift().resolve({ ok: true, category: "pii", confidence: 0.9 });
  await flush();
  const e2 = journal.at(-1);
  assert.equal(e2.reason, "classifier");
  assert.equal(e2.text, null, "что нашёл классификатор, правила не отметили — текста в журнале нет");
  assert.deepEqual(e2.classifier, { category: "pii", confidence: 0.9, ms: 0, cached: false });

  m.submit({ id: "p3", text: "моя почта vasya@mail.ru", donor: "c" });
  m.submit({ id: "p4", text: "текст, который модератор снимет", donor: "d" });
  m.remove("p4");
  assert.equal(journal.at(-1).text, null);
  m.note({ id: "p5", donor: "e", reason: "duplicate" });
  assert.equal(journal.at(-1).reason, "duplicate");

  const all = JSON.stringify(journal) + JSON.stringify(m.journalTail(50)) + JSON.stringify(m.status());
  for (const secret of ["999", "123-45-67", "Ленина", "vasya@", "mail.ru"]) assert.ok(!all.includes(secret), `в журнале ${secret}`);
});

test("текст для мира: только по правилам и сразу; мягкое — нет; с классификатором — только проверенное", async () => {
  const { m } = setup();
  assert.equal(m.inline("Варден тебя достанет"), "Варден тебя достанет");
  assert.equal(m.inline("ну х у й"), "ну ***");
  assert.equal(m.inline("Найду тебя на сервере"), null);
  assert.equal(m.inline("казино"), null);
  assert.equal(m.inline("я модератор"), null);
  assert.equal(m.inline(""), null);

  const cls = fakeClassifier();
  const s = setup({ classifier: cls });
  assert.equal(s.m.inline("Варден тебя достанет"), null, "классификатор этот текст ещё не видел");
  s.m.submit({ id: "w", text: "Варден тебя достанет", donor: "a" });
  cls.waiting.shift().resolve({ ok: true, category: "none", confidence: 0.9 });
  await flush();
  assert.equal(s.m.inline("Варден тебя достанет"), "Варден тебя достанет");
});

test("очередь ограничена; повтор id не дублирует; профиль площадки ужесточает", () => {
  const { m, of } = setup({ params: { maxPending: 3 }, policy: { platforms: ["twitch", "vk"] } });
  for (let i = 0; i < 4; i++) m.submit({ id: `q${i}`, text: `обычный текст номер ${i}`, donor: `d${i}` });
  assert.equal(m.queue().length, 3);
  assert.equal(of("final")[0].id, "q0");
  assert.equal(of("final")[0].reason, "queue_full");
  assert.equal(m.submit({ id: "q3", text: "другой", donor: "z" }).state, "delayed");
  assert.equal(m.queue().length, 3);
  assert.equal(m.submit({ id: "t1", text: "заходи на мой твич", donor: "y" }).state, "dropped");
  assert.equal(m.submit({ id: "t2", text: "лучший впн", donor: "w" }).state, "dropped");
  const st = m.status();
  assert.deepEqual(st.platforms, ["twitch", "vk"]);
  assert.equal(st.table.other_platforms, "drop_text");
  assert.ok(!JSON.stringify(st).includes("впн"));
});
