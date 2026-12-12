import { test } from "node:test";
import assert from "node:assert/strict";
import { CharacterEngine, SPEAK } from "../src/engine.js";
import { NEUTRAL_STATE, BRAIN_ACTIONS } from "../src/modulate.js";
import { MUTATION_PRESETS } from "../src/persona.js";
import { INTENTS } from "../src/intent.js";
import { Rng } from "../../core/src/rng.js";

const KINDS = ["zombie", "skeleton", "spider", "creeper", "enderman", "witch"];
const EVENTS = ["hurt", "hit_target", "missed", "target_unreachable", "cheese_detected", "player_low_hp", "player_hidden", "noise", "taunted", "ally_died", "counter_worked"];
const TACTICS = ["pillar", "moat", "doorway", "kite", "shield"];

/** Сценарий: n сущностей, события из seeded Rng, шаг 0.25 с. */
function run(engine, { n = 12, steps = 400, seed = "script" } = {}) {
  const rng = new Rng(seed);
  for (let i = 0; i < n; i++) {
    engine.register({ id: `m${i}`, kind: KINDS[i % KINDS.length] });
    engine.context(`m${i}`, { targetKnown: true, targetVisible: true, allies: n - 1 });
  }
  const log = [];
  for (let s = 0; s < steps; s++) {
    for (let k = 0; k < 3; k++) {
      const id = `m${rng.int(0, n - 1)}`;
      const type = rng.pick(EVENTS);
      engine.observe(id, type, { by: "steve", amount: rng.int(1, 8), hpFrac: rng.float(), tactic: rng.pick(TACTICS) });
    }
    engine.update(0.25);
    log.push(...engine.drainUpdates());
  }
  return log;
}

test("Без LLM движок детерминирован: одна история событий — одни и те же реплики и снимки", () => {
  const a = new CharacterEngine({ seed: "dev" });
  const b = new CharacterEngine({ seed: "dev" });
  const la = run(a);
  const lb = run(b);
  assert.deepEqual(la, lb);
  assert.deepEqual(a.snapshot(), b.snapshot());
  const lines = la.filter((u) => u.line);
  assert.ok(lines.length >= 40, `реплик ${lines.length}`);
  assert.ok(new Set(lines.map((u) => u.line)).size >= 25, "реплики разнообразны");
  const c = new CharacterEngine({ seed: "dx" });
  const lc = run(c);
  assert.notDeepEqual(
    la.map((u) => u.name),
    lc.map((u) => u.name),
    "другой seed — другие личности",
  );
});

test("Снимок для тика: замороженный, подменяется целиком, старый не меняется", () => {
  const e = new CharacterEngine({ seed: "dev" });
  e.register({ id: 1, kind: "zombie" });
  e.update(0.25);
  const s1 = e.snapshot();
  const copy = JSON.parse(JSON.stringify(s1));
  assert.ok(Object.isFrozen(s1) && Object.isFrozen(s1.states) && Object.isFrozen(s1.states["1"]) && Object.isFrozen(s1.states["1"].weights));
  e.observe(1, "hurt", { by: "steve", amount: 8, hpFrac: 0.2 });
  e.update(0.25);
  const s2 = e.snapshot();
  assert.notEqual(s1, s2);
  assert.equal(s2.version, s1.version + 1);
  assert.deepEqual(JSON.parse(JSON.stringify(s1)), copy, "старый снимок не изменился");
  assert.ok(s2.states["1"].emotions.fear > s1.states["1"].emotions.fear);
  assert.ok(s2.states["1"].grudge > 0);
  assert.equal(e.stateOf("нет такого"), NEUTRAL_STATE);
  assert.deepEqual(Object.keys(s2.states["1"].weights), BRAIN_ACTIONS);
  assert.equal(e.observe("нет такого", "hurt"), false);
});

test("Сообщение persona.update содержит поля Bridge Protocol v1", () => {
  const e = new CharacterEngine({ seed: "dev", player: "Steve" });
  e.register({ id: 7, kind: "enderman" });
  e.context(7, { targetKnown: true });
  for (let i = 0; i < 40; i++) e.update(0.25);
  e.drainUpdates();
  e.observe(7, "player_died", {});
  e.update(0.25);
  const [u] = e.drainUpdates().filter((x) => x.line);
  for (const k of ["entityId", "name", "traits", "likes", "hates", "emotion", "thought", "line"]) assert.ok(u[k] != null, k);
  assert.equal(u.entityId, "7");
  assert.equal(u.emotion, "triumph");
  assert.equal(u.source, "fallback");
  assert.deepEqual(Object.keys(u.appTraits), ["friendliness", "humor", "courage", "talkativeness", "curiosity"]);
  assert.equal(e.drainUpdates().length, 0, "drainUpdates очищает очередь");
  const card = e.card(7);
  assert.equal(card.line, u.line);
  assert.equal(card.emotionTitle, "триумф");
});

test("Реплики: пауза одной сущности и общий интервал на стриме", () => {
  const e = new CharacterEngine({ seed: "dev", lineCooldownSec: 5, globalLineGapSec: 0.75 });
  const log = run(e, { n: 30, steps: 480 });
  const lines = log.filter((u) => u.line);
  const last = {};
  let prevT = -Infinity;
  for (const u of lines) {
    assert.ok(u.t - prevT >= 0.75 - 1e-9, "между любыми двумя репликами ≥ 0.75 с");
    prevT = u.t;
    if (last[u.entityId] != null) assert.ok(u.t - last[u.entityId] >= 5 - 1e-9, `${u.entityId}: ${last[u.entityId]} → ${u.t}`);
    last[u.entityId] = u.t;
  }
  assert.ok(lines.length <= 120 / 0.75 + 1);
});

/** Фейковый LLM-клиент: запоминает вызовы, отвечает по сценарию. */
function fakeLlm(reply, { ready = () => true } = {}) {
  const calls = [];
  return {
    calls,
    ready,
    complete(req) {
      calls.push(req);
      return Promise.resolve(reply(req, calls.length));
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

test("LLM: реплика и подсказка намерения из ответа, не чаще раза в 10 с на сущность", async () => {
  const clock = { t: 0 };
  const llm = fakeLlm(() => ({ ok: true, text: '{"line":"Слезай со столба, Steve!","thought":"Он устанет первым.","intent":"ambush"}' }));
  const e = new CharacterEngine({ seed: "dev", llm, now: () => clock.t, player: "Steve", lineCooldownSec: 0, globalLineGapSec: 0 });
  e.register({ id: 1, kind: "skeleton" });
  e.context(1, { targetKnown: true, targetVisible: true });
  for (let s = 0; s < 160; s++) {
    e.observe(1, "cheese_detected", { by: "steve", tactic: "pillar" });
    e.update(0.25);
    clock.t += 250;
    await flush();
  }
  // 40 с реального времени → не больше 4 запросов (первый — сразу)
  assert.ok(llm.calls.length >= 3 && llm.calls.length <= 4, `${llm.calls.length}`);
  const ups = e.drainUpdates().filter((u) => u.line);
  assert.equal(ups.filter((u) => u.source === "llm").length, llm.calls.length);
  assert.ok(ups.filter((u) => u.source === "fallback").length > 100, "остальное время говорит фолбэк");
  const fromLlm = ups.find((u) => u.source === "llm");
  assert.equal(fromLlm.line, "Слезай со столба, Steve!");
  assert.equal(fromLlm.thought, "Он устанет первым.");
  assert.match(llm.calls[0].user, /столб/);
  // подсказка «ambush» действует suggestionSec: в снимке видно намерение из того же списка
  assert.ok(INTENTS[e.snapshot().states["1"].intent].length > 0);
});

test("LLM: пока ответа нет, тик и update работают дальше; второй запрос той же сущности не уходит", async () => {
  let resolve = null;
  const llm = {
    calls: 0,
    ready: () => true,
    complete() {
      this.calls++;
      return new Promise((r) => (resolve = r));
    },
  };
  const clock = { t: 0 };
  const e = new CharacterEngine({ seed: "dev", llm, now: () => clock.t, lineCooldownSec: 0, globalLineGapSec: 0 });
  e.register({ id: 1, kind: "zombie" });
  e.context(1, { targetKnown: true });
  e.observe(1, "player_died", {});
  e.update(0.25);
  const v0 = e.snapshot().version;
  for (let s = 0; s < 100; s++) {
    e.observe(1, "cheese_detected", { tactic: "kite" });
    e.update(0.25);
    clock.t += 1000;
  }
  assert.equal(e.snapshot().version, v0 + 100, "снимки обновляются без ожидания LLM");
  assert.equal(llm.calls, 1, "сущность с ожидающим запросом не шлёт второй");
  assert.ok(e.drainUpdates().filter((u) => u.line && u.source === "fallback").length >= 90);
  assert.equal(e.stats().llmLate, 1, "через llmDeadlineMs прозвучал фолбэк вместо ожидаемой реплики");
  resolve({ ok: true, text: '{"line":"Наконец-то!"}' });
  await flush();
  assert.equal(e.drainUpdates().filter((u) => u.line).length, 0, "ответ через 100 с не звучит");
});

test("LLM: отказ, мусор и мат в ответе → детерминированный фолбэк; ушедшая сущность ответ не получает", async () => {
  const replies = [{ ok: false, reason: "timeout" }, { ok: true, text: "не JSON" }, { ok: true, text: '{"line":"Ты ' + "су" + 'ка"}' }];
  const llm = fakeLlm((req, n) => replies[(n - 1) % replies.length]);
  const clock = { t: 0 };
  const e = new CharacterEngine({ seed: "dev", llm, now: () => clock.t, lineCooldownSec: 0, globalLineGapSec: 0 });
  for (let i = 0; i < 3; i++) {
    e.register({ id: i, kind: "zombie" });
    e.context(i, { targetKnown: true });
    e.observe(i, "player_died", {});
  }
  e.update(0.25);
  await flush();
  const ups = e.drainUpdates().filter((u) => u.line);
  assert.equal(ups.length, 3);
  for (const u of ups) assert.equal(u.source, "fallback");
  assert.equal(e.stats().llmInvalid, 2);

  let resolve = null;
  const slow = { ready: () => true, complete: () => new Promise((r) => (resolve = r)) };
  const e2 = new CharacterEngine({ seed: "dev", llm: slow, globalLineGapSec: 0 });
  e2.register({ id: 9, kind: "zombie" });
  e2.observe(9, "player_died", {});
  e2.update(0.25);
  e2.unregister(9);
  resolve({ ok: true, text: '{"line":"Я вернулся"}' });
  await flush();
  assert.equal(e2.drainUpdates().filter((u) => u.line).length, 0);
});

test("LLM занят (ready() = false) — сразу фолбэк, без запроса", async () => {
  const llm = fakeLlm(() => ({ ok: true, text: '{"line":"x"}' }), { ready: () => false });
  const e = new CharacterEngine({ seed: "dev", llm, globalLineGapSec: 0 });
  e.register({ id: 1, kind: "zombie" });
  e.observe(1, "player_died", {});
  e.update(0.25);
  await flush();
  assert.equal(llm.calls.length, 0);
  assert.equal(e.drainUpdates().filter((u) => u.line)[0].source, "fallback");
});

test("Имя от донатера, мутация характера с возвратом, сохранение и восстановление", () => {
  const e = new CharacterEngine({ seed: "dev" });
  const p = e.register({ id: "boss", kind: "warden" });
  assert.equal(e.rename("boss", "  Вася_2000!!! "), true);
  assert.equal(e.card("boss").name, "Вася_2000");
  assert.equal(e.rename("boss", "Гр@ша!!" + " " + "(босс)"), true, "мусор вычищается до допустимого имени");
  assert.equal(e.card("boss").name, "Грша босс");
  assert.equal(e.rename("boss", "su" + "ка" + " " + "http://x"), false, "ссылка в имени — имя не принимается, а не чистится до «httpx»");
  assert.equal(e.rename("boss", "су" + "ка"), false);
  assert.equal(e.rename("нет", "Имя"), false);
  e.rename("boss", "Вася");

  e.update(0.25);
  const before = e.stateOf("boss");
  assert.equal(e.mutate("boss", "berserker", { durationSec: 10, strength: 1 }), true);
  assert.equal(e.mutate("boss", "нет такого"), false);
  e.update(0.25);
  const during = e.stateOf("boss");
  assert.equal(during.traits.aggression, MUTATION_PRESETS.berserker.aggression);
  assert.ok(during.weights.retreat < before.weights.retreat);
  const mutationLine = e.drainUpdates().find((u) => u.line);
  assert.ok(mutationLine && mutationLine.archetype === "berserker", "мутацию сопровождает реплика");
  for (let i = 0; i < 40; i++) e.update(0.25);
  assert.deepEqual({ ...e.stateOf("boss").traits }, { ...p.traits }, "по истечении мутации черты вернулись");

  e.observe("boss", "hurt", { by: "steve", amount: 9, hpFrac: 0.5 });
  e.observe("boss", "cheese_detected", { by: "steve", tactic: "pillar" });
  e.update(0.25);
  const json = JSON.parse(JSON.stringify(e.toJSON()));
  const r = CharacterEngine.fromJSON(json);
  r.update(0);
  e.update(0);
  const a = e.stateOf("boss");
  const b = r.stateOf("boss");
  assert.equal(b.grudge, a.grudge);
  assert.deepEqual({ ...b.emotions }, { ...a.emotions });
  assert.equal(r.card("boss").name, "Вася");
  assert.throws(() => CharacterEngine.fromJSON({ v: 99 }));
});

test("Таблица SPEAK покрывает все ситуации, которые порождает движок", () => {
  for (const s of ["player_died", "promoted", "mutation", "cheese_detected", "counter_worked", "revenge", "idle", "topic_like", "topic_hate", "topic_fear"]) {
    assert.ok(Array.isArray(SPEAK[s]) && SPEAK[s][1] > 0 && SPEAK[s][1] <= 1, s);
  }
});

test("LLM не успел к сроку: звучит фолбэк, поздний ответ становится мыслью, реплика не дублируется", async () => {
  let resolve = null;
  const llm = { ready: () => true, complete: () => new Promise((r) => (resolve = r)) };
  const clock = { t: 0 };
  const e = new CharacterEngine({ seed: "dev", llm, now: () => clock.t, llmDeadlineMs: 6000, globalLineGapSec: 0 });
  e.register({ id: 1, kind: "zombie" });
  e.observe(1, "player_died", {});
  e.update(0.25);
  assert.equal(e.drainUpdates().filter((u) => u.line).length, 0, "ждём LLM");
  clock.t += 5999;
  e.update(0.25);
  assert.equal(e.drainUpdates().filter((u) => u.line).length, 0);
  clock.t += 1;
  e.update(0.25);
  const fb = e.drainUpdates().filter((u) => u.line);
  assert.equal(fb.length, 1);
  assert.equal(fb[0].source, "fallback");
  resolve({ ok: true, text: '{"line":"Поздно говорить","thought":"Надо было раньше.","intent":"stalk"}' });
  await flush();
  const late = e.drainUpdates();
  assert.equal(late.filter((u) => u.line).length, 0, "поздняя реплика не звучит");
  assert.equal(late.at(-1).thought, "Надо было раньше.");
  assert.equal(e.card(1).line, fb[0].line);
  const st = e.stats();
  assert.equal(st.llmLate, 1);
  assert.equal(st.llmThoughts, 1);
});
