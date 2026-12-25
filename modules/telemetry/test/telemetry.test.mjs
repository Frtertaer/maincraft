import { test } from "node:test";
import assert from "node:assert/strict";
import { FrameProfiler, EventLoopMonitor, RafBatcher, Interpolator, encodeSnapshot, decodeSnapshot } from "../src/index.js";
import { lerpAngle } from "../src/pipeline.js";

function fakeClock() {
  let t = 0;
  return { now: () => t, advance: (ms) => (t += ms) };
}

test("FrameProfiler: ровные 60 Гц — ноль нарушений, FPS ≈ 60", () => {
  const clock = fakeClock();
  const p = new FrameProfiler({ now: clock.now });
  for (let i = 0; i < 600; i++) {
    p.beginFrame(clock.now());
    clock.advance(4); // работа кадра 4 мс
    p.endFrame();
    clock.advance(1000 / 60 - 4);
  }
  const s = p.summary();
  assert.equal(s.frames, 600);
  assert.ok(Math.abs(s.fps - 60) < 0.01, `fps ${s.fps}`);
  assert.equal(s.work.p99, 4);
  assert.equal(s.freezes, 0);
  assert.equal(s.dropped, 0);
  assert.deepEqual(p.check(), []);
});

test("FrameProfiler: ловит перерасход бюджета и фриз", () => {
  const clock = fakeClock();
  const p = new FrameProfiler({ now: clock.now });
  for (let i = 0; i < 300; i++) {
    p.beginFrame(clock.now());
    const work = i === 150 ? 45 : i % 10 === 0 ? 20 : 5; // 10% кадров по 20 мс, один фриз 45 мс
    clock.advance(work);
    p.endFrame();
    clock.advance(Math.max(0, 1000 / 60 - work));
  }
  const s = p.summary();
  assert.equal(s.overFreeze, 1);
  assert.ok(s.freezes >= 1);
  assert.ok(s.overBudget >= 30);
  assert.ok(s.work.p99 > 16.67);
  const problems = p.check();
  assert.equal(problems.length, 2, problems.join("; "));
});

test("FrameProfiler: один пропущенный vsync — пропуск, а не фриз, как бы ни округлились метки кадров", () => {
  const run = (intervals) => {
    const p = new FrameProfiler({ now: () => 0 });
    let ts = 0;
    p.beginFrame(ts);
    for (const dt of intervals) p.beginFrame((ts += dt));
    return p;
  };
  // Chromium округляет метки до 0.1 мс: два периода (33.33 мс) меряются как 33.2, 33.3, 33.4 или 33.5
  for (const dt of [33.2, 33.3, 33.4, 33.5]) {
    const s = run([16.7, dt, 16.7]).summary();
    assert.deepEqual([s.dropped, s.freezes], [1, 0], `интервал ${dt} мс`);
  }
  const two = run([16.7, 50, 16.7]).summary();
  assert.deepEqual([two.dropped, two.freezes], [1, 1], "два пропуска подряд — фриз");
  assert.equal(run([6.9, 36, 6.9]).summary().freezes, 1, "экран 144 Гц: 36 мс — тоже фриз");
});

test("FrameProfiler: журнал фризов — когда и сколько, не больше 32 первых", () => {
  const clock = fakeClock();
  const p = new FrameProfiler({ now: clock.now });
  const frame = (work, gap) => {
    p.beginFrame(clock.now());
    clock.advance(work);
    p.endFrame();
    clock.advance(gap);
  };
  frame(2, 98); // пауза вне работы кадра: следующий интервал — 100 мс
  frame(40, 0); // долгая работа кадра: 40 мс и по работе, и по интервалу
  frame(2, 14);
  assert.deepEqual(p.freezeLog, [
    { kind: "interval", at: 0, ms: 100 },
    { kind: "work", at: 100, ms: 40 },
    { kind: "interval", at: 100, ms: 40 },
  ]);
  for (let i = 0; i < 100; i++) frame(2, 98);
  assert.equal(p.freezeLog.length, 32);
  assert.equal(p.freezes, 101);
  p.reset();
  assert.deepEqual(p.freezeLog, []);
});

test("FrameProfiler.check: пропусков vsync — не больше 1 % кадров (P99 интервала — один период)", () => {
  const run = (missed) => {
    const clock = fakeClock();
    const p = new FrameProfiler({ now: clock.now });
    for (let i = 0; i < 1200; i++) {
      p.beginFrame(clock.now());
      p.endFrame();
      clock.advance((i % 60 === 30 && i / 60 < missed ? 2 : 1) * (1000 / 60));
    }
    return p.check();
  };
  assert.deepEqual(run(12), []);
  const problems = run(13);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /пропусков vsync 13 из 1200/);
});

test("FrameProfiler.markGap: пауза скрытого источника не считается фризом и не роняет FPS", () => {
  const clock = fakeClock();
  const p = new FrameProfiler({ now: clock.now });
  const run = (n) => {
    for (let i = 0; i < n; i++) {
      p.beginFrame(clock.now());
      clock.advance(3);
      p.endFrame();
      clock.advance(1000 / 60 - 3);
    }
  };
  run(300);
  p.markGap();
  clock.advance(5000); // источник был скрыт 5 с
  run(300);
  const s = p.summary();
  assert.equal(s.gaps, 1);
  assert.equal(s.freezes, 0);
  assert.equal(s.dropped, 0);
  assert.ok(Math.abs(s.fps - 60) < 0.05, `fps ${s.fps}`);
  // без markGap та же пауза — фриз
  const q = new FrameProfiler({ now: clock.now });
  q.beginFrame(clock.now());
  q.endFrame();
  clock.advance(5000);
  q.beginFrame(clock.now());
  q.endFrame();
  assert.equal(q.summary().freezes, 1);
});

test("EventLoopMonitor измеряет задержку таймера", () => {
  const clock = fakeClock();
  const queue = [];
  const timers = {
    setTimeout: (fn, ms) => {
      queue.push({ fn, at: clock.now() + ms });
      return queue.length;
    },
    clearTimeout: () => {},
  };
  const m = new EventLoopMonitor({ periodMs: 50, now: clock.now, timers });
  m.start();
  const lagsToInject = [0, 0, 30, 0, 120, 0];
  for (const lag of lagsToInject) {
    const job = queue.shift();
    clock.advance(job.at - clock.now() + lag);
    job.fn();
  }
  m.stop();
  const s = m.summary();
  assert.equal(s.samples, 6);
  assert.equal(s.max, 120);
});

test("RafBatcher: одно применение за кадр, последнее значение по ключу побеждает", () => {
  const frames = [];
  const applied = [];
  const b = new RafBatcher(
    (keyed, list) => applied.push({ keyed: Object.fromEntries(keyed), list: [...list] }),
    { schedule: (cb) => frames.push(cb) }
  );
  for (let i = 0; i < 100; i++) b.put("bot-1", { hp: i });
  b.append("a");
  b.append("b");
  assert.equal(frames.length, 1, "запланирован ровно один кадр");
  frames.shift()();
  assert.deepEqual(applied, [{ keyed: { "bot-1": { hp: 99 } }, list: ["a", "b"] }]);
  b.append("c");
  frames.shift()();
  assert.deepEqual(applied[1], { keyed: {}, list: ["c"] });
  assert.equal(b.flushes, 2);
});

test("RafBatcher.maxList: при остановленном rAF (свёрнутое окно) память ограничена, хвост сохраняется", () => {
  let applied = null;
  const b = new RafBatcher((_k, list) => (applied = list.slice()), { schedule: () => {}, maxList: 500 });
  let maxLen = 0;
  for (let i = 0; i < 100000; i++) {
    b.append(i);
    if (b.list.length > maxLen) maxLen = b.list.length;
  }
  assert.ok(maxLen < 1000, `список вырос до ${maxLen}`);
  assert.equal(b.dropped + b.list.length, 100000);
  b.flush();
  assert.ok(applied.length >= 500);
  assert.deepEqual(applied.slice(-500), Array.from({ length: 500 }, (_, i) => 99500 + i));
  assert.throws(() => new RafBatcher(() => {}, { maxList: 0 }), RangeError);
});

test("Снапшот: упаковка и распаковка без потерь (в пределах float32)", () => {
  const ents = [
    { id: 7, type: 2, x: 10.5, y: 64, z: -3.25, yaw: 1.5, hp: 500, flags: 3 },
    { id: 9, type: 1, x: -100.125, y: 70, z: 12, yaw: -2, hp: 20, flags: 0 },
  ];
  const back = decodeSnapshot(encodeSnapshot(1234, ents));
  assert.equal(back.tick, 1234);
  assert.deepEqual(back.entities, ents);
});

test("Interpolator: середина между тиками, новые сущности без скачков", () => {
  const it = new Interpolator(16);
  it.push(encodeSnapshot(10, [{ id: 1, x: 0, y: 0, z: 0, yaw: 0 }]));
  it.push(encodeSnapshot(11, [{ id: 1, x: 2, y: 4, z: -2, yaw: 1 }, { id: 2, x: 5, y: 5, z: 5, yaw: 0 }]));
  const out = it.sample(0.5);
  const d = decodeSnapshot(out);
  assert.equal(d.tick, 10.5);
  assert.deepEqual([d.entities[0].x, d.entities[0].y, d.entities[0].z], [1, 2, -1]);
  assert.ok(Math.abs(d.entities[0].yaw - 0.5) < 1e-6);
  assert.deepEqual([d.entities[1].x, d.entities[1].y, d.entities[1].z], [5, 5, 5]);
  // Повторный sample не аллоцирует новый буфер.
  assert.equal(it.sample(0.2), out);
});

test("Interpolator.reset: после новой сцены снапшот показывается как есть, без скольжения от старого мира", () => {
  const it = new Interpolator(16);
  it.push(encodeSnapshot(10, [{ id: 0, x: 100, y: 0, z: 100 }, { id: 7, x: 90, y: 0, z: 90 }]));
  it.push(encodeSnapshot(11, [{ id: 0, x: 100, y: 0, z: 100 }, { id: 7, x: 91, y: 0, z: 90 }]));
  it.reset();
  assert.equal(decodeSnapshot(it.sample(0.5)).entities.length, 0, "после сброса до нового снапшота показывать нечего");
  it.push(encodeSnapshot(12, [{ id: 0, x: 5, y: 0, z: 5 }, { id: 7, x: 20, y: 0, z: 3 }]));
  const d = decodeSnapshot(it.sample(0.5));
  assert.deepEqual(d.entities.map((e) => [e.id, e.x, e.z]), [[0, 5, 5], [7, 20, 3]]);
  it.push(encodeSnapshot(13, [{ id: 0, x: 7, y: 0, z: 5 }, { id: 7, x: 20, y: 0, z: 3 }]));
  assert.equal(decodeSnapshot(it.sample(0.5)).entities[0].x, 6, "дальше — обычная интерполяция");
});

test("lerpAngle идёт по кратчайшей дуге через ±π", () => {
  const v = lerpAngle(3.0, -3.0, 0.5);
  assert.ok(Math.abs(Math.abs(v) - Math.PI) < 0.01, `${v}`);
});
