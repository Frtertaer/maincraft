import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Rng,
  rngFor,
  RingBuffer,
  NumberRing,
  pushCapped,
  ObjectPool,
  percentile,
  summarize,
  wilson,
  gammaln,
  chiSquarePValue,
  chiSquareHomogeneity,
  ksTwoSample,
  EventBus,
  FixedStepClock,
  vec3,
  head,
  clip,
  sanitizeName,
} from "../src/index.js";

test("Rng: один seed — одна последовательность, разные seed — разные", () => {
  const a = new Rng("world-42");
  const b = new Rng("world-42");
  const c = new Rng("world-43");
  const sa = Array.from({ length: 50 }, () => a.nextU32());
  const sb = Array.from({ length: 50 }, () => b.nextU32());
  const sc = Array.from({ length: 50 }, () => c.nextU32());
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, sc);
  // Потоки сущностей независимы и воспроизводимы.
  assert.equal(rngFor(7, "warden", 1).float(), rngFor(7, "warden", 1).float());
  assert.notEqual(rngFor(7, "warden", 1).float(), rngFor(7, "warden", 2).float());
});

test("Rng: равномерность int(0, 9) проходит χ² и среднее float ≈ 0.5", () => {
  const r = new Rng(12345);
  const counts = new Array(10).fill(0);
  let sum = 0;
  const N = 100000;
  for (let i = 0; i < N; i++) {
    counts[r.int(0, 9)]++;
    sum += r.float();
  }
  let stat = 0;
  for (const c of counts) stat += (c - N / 10) ** 2 / (N / 10);
  assert.ok(chiSquarePValue(stat, 9) > 0.001, `χ² = ${stat}`);
  assert.ok(Math.abs(sum / N - 0.5) < 0.005);
  for (let i = 0; i < 1000; i++) {
    const v = r.int(-3, 3);
    assert.ok(v >= -3 && v <= 3 && Number.isInteger(v));
  }
});

test("Rng: gaussian имеет нужные среднее и σ, weighted уважает веса", () => {
  const r = new Rng("g");
  const xs = Array.from({ length: 40000 }, () => r.gaussian(10, 2));
  const s = summarize(xs);
  assert.ok(Math.abs(s.mean - 10) < 0.05, `mean ${s.mean}`);
  assert.ok(Math.abs(s.sd - 2) < 0.05, `sd ${s.sd}`);
  const hits = [0, 0, 0];
  for (let i = 0; i < 30000; i++) hits[r.weighted([1, 0, 3])]++;
  assert.equal(hits[1], 0);
  assert.ok(Math.abs(hits[2] / hits[0] - 3) < 0.2);
});

test("pushCapped: в журнале остаются последние записи", () => {
  const log = [];
  for (let i = 1; i <= 5; i++) pushCapped(log, i, 3);
  assert.deepEqual(log, [3, 4, 5]);
  const long = [1, 2, 3, 4, 5, 6]; // журнал из файла длиннее, чем помним теперь
  pushCapped(long, 7, 2);
  assert.deepEqual(long, [6, 7]);
});

test("обрезка текста: эмодзи на границе не режется пополам", () => {
  assert.equal(head("абв", 3), "абв");
  assert.equal(head("абвг", 3), "абв");
  assert.equal(head("аб😀", 3), "аб", "от эмодзи влезла бы половина");
  assert.equal(head("аб😀!", 4), "аб😀");
  const tail = "x".repeat(40);
  for (let n = 0; n < 40; n++) {
    const s = "a".repeat(n) + "😀".repeat(30) + tail;
    for (const cut of [head(s, 40), clip(s, 40)]) {
      assert.ok(cut.isWellFormed(), `половина символа при сдвиге ${n}: ${JSON.stringify(cut)}`);
      assert.ok(cut.length <= 40);
    }
  }
  assert.equal(sanitizeName("a".repeat(23) + "𝒜𝒜"), "a".repeat(23), "имя: буква вне BMP не режется пополам");
});

test("RingBuffer и NumberRing вытесняют старые значения", () => {
  const rb = new RingBuffer(3);
  for (let i = 1; i <= 5; i++) rb.push(i);
  assert.deepEqual(rb.toArray(), [3, 4, 5]);
  assert.equal(rb.last(), 5);
  assert.equal(rb.total, 5);
  const nr = new NumberRing(4);
  for (let i = 0; i < 10; i++) nr.push(i * 1.5);
  assert.deepEqual(Array.from(nr.copyTo()), [9, 10.5, 12, 13.5]);
});

test("ObjectPool переиспользует объекты", () => {
  const pool = new ObjectPool(() => ({ x: 0 }), (o) => (o.x = 0));
  const a = pool.acquire();
  a.x = 5;
  pool.release(a);
  const b = pool.acquire();
  assert.equal(b, a);
  assert.equal(b.x, 0);
  assert.equal(pool.created, 1);
});

test("percentile, summarize и интервал Уилсона совпадают с эталонами", () => {
  const xs = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(xs, 50), 50.5);
  assert.ok(Math.abs(percentile(xs, 99) - 99.01) < 1e-9);
  const s = summarize([4, 1, 3, 2]);
  assert.equal(s.min, 1);
  assert.equal(s.max, 4);
  assert.equal(s.mean, 2.5);
  const w = wilson(98, 100);
  assert.ok(Math.abs(w.lo - 0.93) < 0.001 && Math.abs(w.hi - 0.9945) < 0.001, JSON.stringify(w));
});

test("гамма и χ²: точные значения", () => {
  assert.ok(Math.abs(gammaln(5) - Math.log(24)) < 1e-10);
  assert.ok(Math.abs(chiSquarePValue(3.841459, 1) - 0.05) < 1e-5);
  // Для df = 4: Q = e^{-x/2}(1 + x/2) точно.
  assert.ok(Math.abs(chiSquarePValue(10, 4) - Math.exp(-5) * 6) < 1e-10);
  const same = chiSquareHomogeneity([50, 30, 20], [50, 30, 20]);
  assert.equal(same.stat, 0);
  const diff = chiSquareHomogeneity([80, 10, 10], [20, 40, 40]);
  assert.ok(diff.p < 1e-10);
});

test("Колмогоров — Смирнов различает сдвиг и не различает одинаковые выборки", () => {
  const r = new Rng("ks");
  const a = Array.from({ length: 500 }, () => r.gaussian(0, 1));
  const b = Array.from({ length: 500 }, () => r.gaussian(0.5, 1));
  assert.ok(ksTwoSample(a, b).p < 1e-6);
  assert.equal(ksTwoSample(a, a).p, 1);
});

test("EventBus: подписки по префиксу, очередь с вытеснением", () => {
  const bus = new EventBus({ maxQueue: 2 });
  const seen = [];
  bus.on("chaos.*", (p, t) => seen.push(`${t}:${p}`));
  bus.on("chaos.donation", (p) => seen.push(`direct:${p}`));
  bus.publish("chaos.donation", 1);
  bus.enqueue("chaos.vote", 2);
  bus.enqueue("chaos.vote", 3);
  bus.enqueue("chaos.vote", 4);
  assert.equal(bus.dropped, 1);
  assert.equal(bus.flush(), 2);
  assert.deepEqual(seen, ["direct:1", "chaos.donation:1", "chaos.vote:3", "chaos.vote:4"]);
});

test("FixedStepClock: 20 Гц за секунду и защита от спирали смерти", () => {
  const clock = new FixedStepClock({ hz: 20, maxStepsPerFrame: 100 });
  let steps = 0;
  const alpha = clock.advance(1025, () => steps++);
  assert.equal(steps, 20);
  assert.ok(Math.abs(alpha - 0.5) < 1e-9);
  const slow = new FixedStepClock({ hz: 20, maxStepsPerFrame: 5 });
  let s2 = 0;
  slow.advance(1000, () => s2++);
  assert.equal(s2, 5);
  assert.ok(slow.skippedMs >= 700);
});

test("vec3: горизонтальная дистанция и операции без аллокаций", () => {
  const out = vec3.v3();
  const a = vec3.v3(0, 0, 0);
  const b = vec3.v3(3, 10, 4);
  assert.equal(vec3.hdist(a, b), 5);
  assert.equal(vec3.add(out, a, b), out);
  assert.deepEqual(out, { x: 3, y: 10, z: 4 });
  vec3.normalize(out, { x: 0, y: 0, z: 0 });
  assert.deepEqual(out, { x: 0, y: 0, z: 0 });
});
