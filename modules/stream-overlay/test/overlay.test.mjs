import { test } from "node:test";
import assert from "node:assert/strict";
import { StressSim, poisson } from "../src/stress-sim.js";
import { DonationQueue, wrapText, fitText, smooth, menacePhase, formatMoney } from "../src/widgets.js";
import { Rng } from "../../core/src/rng.js";

test("StressSim детерминирован и держит заданное число мобов", () => {
  const a = new StressSim({ seed: 5, mobs: 20 });
  const b = new StressSim({ seed: 5, mobs: 20 });
  for (let i = 0; i < 200; i++) {
    a.step();
    b.step();
  }
  assert.deepEqual(a.entities(), b.entities());
  assert.equal(a.entities().length, 21); // бот + 20 мобов
});

test("StressSim: частота донатов соответствует заданной (пуассон + всплески)", () => {
  const sim = new StressSim({ seed: 9, mobs: 5, donationsPerSec: 4, burstEverySec: 10 });
  let donations = 0;
  const ticks = 20 * 300; // 5 минут
  for (let i = 0; i < ticks; i++) donations += sim.step().filter((e) => e.t === "donation").length;
  const expected = 4 * 300 + 8 * 30; // пуассон 4/с + всплеск 8 каждые 10 с
  assert.ok(Math.abs(donations - expected) / expected < 0.06, `донатов ${donations}, ожидалось ≈ ${expected}`);
});

test("poisson: среднее равно λ", () => {
  const r = new Rng("p");
  let sum = 0;
  for (let i = 0; i < 50000; i++) sum += poisson(r, 0.2);
  assert.ok(Math.abs(sum / 50000 - 0.2) < 0.01);
});

test("DonationQueue: не больше 5 на экране, ожидающие показываются по мере ухода", () => {
  const q = new DonationQueue({ maxVisible: 5, ttlMs: 1000, enterMs: 100, leaveMs: 100 });
  for (let i = 1; i <= 8; i++) q.push({ id: i });
  q.update(0);
  assert.equal(q.visible.length, 5);
  assert.equal(q.waiting.length, 3);
  assert.equal(q.phase(q.visible[0], 50) < 1, true); // ещё появляется
  assert.equal(q.phase(q.visible[0], 500), 1);
  q.update(1101); // первые 5 истекли (ttl + leave)
  assert.deepEqual(q.visible.map((v) => v.donation.id), [6, 7, 8]);
  assert.equal(q.shown, 8);
});

test("DonationQueue: время показа сокращается при длинной очереди, но не ниже minTtlMs", () => {
  const q = new DonationQueue({ maxVisible: 2, ttlMs: 6000, minTtlMs: 1800, aggregateAbove: 100 });
  q.push({ id: 1, amount: 10, currency: "RUB" });
  q.update(0);
  assert.equal(q.visible[0].ttl, 6000); // очередь пуста — полное время
  for (let i = 2; i <= 4; i++) q.push({ id: i, amount: 10, currency: "RUB" });
  q.update(6351); // id 1 ушёл (6000 + 350); id 2 показан при очереди 2, id 3 — при очереди 1
  assert.deepEqual(q.visible.map((v) => [v.donation.id, v.ttl]), [[2, 3000], [3, 4000]]);
  for (let i = 5; i <= 30; i++) q.push({ id: i, amount: 10, currency: "RUB" });
  q.update(6351 + 3351); // id 2 ушёл; id 4 показан при очереди 26 → 6000 / 14 < 1800 → 1800
  assert.deepEqual(q.visible.map((v) => [v.donation.id, v.ttl]), [[3, 4000], [4, 1800]]);
});

test("DonationQueue: под потоком 4/с с всплесками ничего не теряется, очередь ограничена, крупный донат поштучно", () => {
  const sim = new StressSim({ seed: 3, mobs: 1, donationsPerSec: 4, burstEverySec: 10 });
  const q = new DonationQueue();
  const big = { id: "big", viewer: "Меценат", amount: 1e6, currency: "RUB" };
  let maxWaiting = 0;
  let bigShown = false;
  for (let tick = 1; tick <= 20 * 120; tick++) {
    for (const ev of sim.step()) if (ev.t === "donation") q.push(ev.donation);
    if (tick === 1200) q.push(big); // в разгар перегрузки
    for (let f = 1; f <= 3; f++) {
      q.update(tick * 50 + f * 16.67); // три кадра 60 Гц на тик 20 Гц
      if (q.visible.some((v) => v.donation === big)) bigShown = true;
      assert.ok(!q.waiting.some((d) => d.summary && d.topViewer === "Меценат"), "крупный донат ушёл в сводку");
    }
    maxWaiting = Math.max(maxWaiting, q.waiting.length);
    assert.ok(q.visible.length <= q.maxVisible);
    assert.equal(q.accounted + q.pendingCount(), q.pushed, `потеря донатов на тике ${tick}`);
  }
  assert.ok(q.pushed > 500, `донатов ${q.pushed}`);
  assert.ok(q.summaries > 0, "при 4/с очередь должна сворачиваться");
  assert.ok(maxWaiting <= q.aggregateAbove + 10, `очередь выросла до ${maxWaiting}`);
  assert.ok(bigShown, "крупный донат так и не показан отдельной карточкой");
});

test("DonationQueue: тексты донатов — свои карточки, не деньги: в сводку не сворачиваются, сверку донатов не трогают, под перегрузкой — самые свежие", () => {
  const q = new DonationQueue({ maxVisible: 2, ttlMs: 1000, minTtlMs: 500, enterMs: 10, leaveMs: 10, aggregateAbove: 4 });
  for (let i = 0; i < 8; i++) q.push({ id: `d${i}`, viewer: `v${i}`, amount: 100 + i, currency: "RUB" });
  for (let i = 0; i < 8; i++) q.push({ id: `text:d${i}`, text: true, viewer: `v${i}`, amount: 100 + i, currency: "RUB", message: `текст ${i}` });
  assert.equal(q.pushed, 8);
  assert.equal(q.texts, 8);
  assert.equal(q.pendingCount(), 8, "тексты — не донаты");
  q.update(0);
  assert.deepEqual(
    q.visible.map((v) => v.donation.id),
    ["d0", "d1"],
  );
  assert.equal(q.summaries, 1);
  const [summary, ...rest] = q.waiting;
  assert.equal(summary.summary, true);
  assert.equal(summary.count, 4, "в сводке — только деньги");
  assert.deepEqual(
    rest.map((d) => d.id),
    ["d6", "d7", "text:d6", "text:d7"],
    "крупные донаты поштучно, из текстов — самые свежие",
  );
  assert.equal(q.textsDropped, 6);
  assert.equal(q.accounted + q.pendingCount(), q.pushed);
  assert.equal(q.textsShown + q.pendingTexts() + q.textsDropped, q.texts);
  for (let t = 0; t < 20_000 && q.waiting.length + q.visible.length; t += 50) q.update(t);
  assert.equal(q.accounted, 8);
  assert.equal(q.textsShown, 2);
  assert.equal(q.textsShown + q.pendingTexts() + q.textsDropped, q.texts);
});

test("formatMoney: разряды и знак валюты", () => {
  assert.equal(formatMoney(1500, "RUB"), "1\u00a0500 ₽");
  assert.equal(formatMoney(5, "USD"), "5 $");
  assert.equal(formatMoney(1234567, "XYZ"), "1\u00a0234\u00a0567 XYZ");
});

test("wrapText переносит по ширине и обрезает многоточием", () => {
  const measure = (t) => t.length * 10;
  assert.deepEqual(wrapText("один два три четыре", 90, measure), ["один два", "три", "четыре"]);
  const lines = wrapText("а б в г д е ж з и к л м н о п", 30, measure, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith("…"));
});

test("smooth не зависит от частоты кадров; фазы Директора", () => {
  let a = 0;
  for (let i = 0; i < 6; i++) a = smooth(a, 1, 20);
  let b = 0;
  for (let i = 0; i < 2; i++) b = smooth(b, 1, 60);
  assert.ok(Math.abs(a - b) < 1e-9);
  assert.equal(menacePhase(0.1), "разведка");
  assert.equal(menacePhase(0.5), "давление");
  assert.equal(menacePhase(0.7), "пик ужаса");
});

test("fitText: строка по ширине или самая длинная с многоточием, за O(log n) замеров", () => {
  let calls = 0;
  const measure = (t) => {
    calls++;
    return t.length * 10; // моноширинный шрифт 10 px
  };
  assert.equal(fitText("короткая", 100, measure), "короткая");
  calls = 0;
  const long = "очень длинная строка ".repeat(20).trim(); // 419 символов
  const cut = fitText(long, 205, measure);
  const used = calls;
  assert.ok(used <= 1 + Math.ceil(Math.log2(long.length)), `замеров ${used}`);
  assert.equal(cut, "очень длинная строк…");
  assert.ok(measure(cut) <= 205);
  assert.ok(measure(long.slice(0, cut.length) + "…") > 205, "на символ длиннее — уже не влезает");
  assert.equal(fitText("абв", 5, measure), "…", "даже один символ не влезает — только многоточие");
});
