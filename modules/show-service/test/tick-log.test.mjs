// Журнал тиков Директора: окно замера, сводки, самые долгие шаги и из чего они сложились (ожидание, мусор, клетки).
import { test } from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import vm from "node:vm";
import { TickLog, summary, push } from "../src/tick-log.js";

const rec = (k, o = {}) => ({ at: k * 50, observeMs: 0.1, stepMs: 0.5, waitMs: 0, loopMs: 0.8, tick: k, mobs: 24, fields: 1, cells: 100, macro: k % 20 === 0, ...o });

test("Журнал тиков: кольцо, сводки за окно, ожидание процессора; без счётчика — null, а не ноль", () => {
  const log = new TickLog({ keep: 100 });
  try {
    assert.equal(log.summary("stepMs"), null, "тиков нет — сводки нет");
    assert.equal(log.waits(), null);
    assert.deepEqual(log.slowest(), []);
    for (let k = 1; k <= 150; k++) log.add(rec(k, k === 60 ? { stepMs: 9, waitMs: 8.5 } : k === 140 ? { stepMs: 3, waitMs: 0.25 } : {}));
    assert.equal(log.ticks.length, 100, "старое ушло");
    assert.equal(log.ticks[0].tick, 51);
    assert.deepEqual(log.summary("stepMs"), { p50: 0.5, p99: summary(log.ticks.map((t) => t.stepMs)).p99, max: 9, n: 100 });
    assert.equal(log.summary("stepMs", 50).max, 3, "окно — последние 50 тиков");
    assert.equal(log.summary("stepMs", 50).n, 50);
    assert.equal(log.runSummary().max, 2.75, "шаг без ожидания процессора");
    assert.deepEqual(log.waits(), { steps: 2, maxMs: 8.5, n: 100 });
    assert.deepEqual(log.waits(50), { steps: 1, maxMs: 0.25, n: 50 });

    const none = new TickLog();
    none.add(rec(1, { waitMs: null }));
    none.close();
    assert.equal(none.waits(), null, "счётчика ядра нет — ожидание неизвестно");
    assert.equal(none.runSummary(), null);
    assert.equal(none.slowest(1)[0].waitMs, null);
  } finally {
    log.close();
  }
});

test("Самые долгие шаги: по убыванию, с ожиданием, паузой сборщика внутри шага, полями, клетками и макро-тиком", () => {
  const log = new TickLog();
  try {
    for (let k = 1; k <= 40; k++) log.add(rec(k));
    log.add(rec(41, { at: 10_000, stepMs: 4, waitMs: 3.5 }));
    log.add(rec(42, { at: 20_000, stepMs: 6, cells: 9644, fields: 3 }));
    log.add(rec(60, { at: 30_000, stepMs: 5 }));
    // пауза началась до шага 60 и закончилась внутри него; вторая — целиком внутри; третья — мимо
    push(log.gc, { at: 29_999, ms: 2 });
    push(log.gc, { at: 30_002, ms: 1.5 });
    push(log.gc, { at: 31_000, ms: 50 });
    assert.deepEqual(log.slowest(3), [
      { tick: 42, ms: 6, waitMs: 0, gcMs: 0, mobs: 24, fields: 3, cells: 9644, macro: false },
      { tick: 60, ms: 5, waitMs: 0, gcMs: 2.5, mobs: 24, fields: 1, cells: 100, macro: true },
      { tick: 41, ms: 4, waitMs: 3.5, gcMs: 0, mobs: 24, fields: 1, cells: 100, macro: false },
    ]);
    assert.deepEqual(log.slowest(1, 1).map((t) => t.tick), [60], "окно — только последний тик");
  } finally {
    log.close();
  }
});

test("Паузы сборщика приходят от V8 и ложатся на шаг, в котором случились", async () => {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc");
  const log = new TickLog();
  try {
    const at = performance.now();
    gc();
    const stepMs = performance.now() - at;
    log.add(rec(1, { at, stepMs }));
    // записи наблюдателя V8 приходят после такта цикла событий
    for (let k = 0; k < 200 && !log.gc.length; k++) await new Promise((r) => setTimeout(r, 5));
    const [s] = log.slowest(1);
    assert.ok(s.gcMs > 0 && s.gcMs <= stepMs + 0.01, `пауза ${s.gcMs} мс внутри шага ${stepMs.toFixed(3)} мс`);
  } finally {
    log.close();
  }
  const kept = log.gc.length;
  gc();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(log.gc.length, kept, "после close наблюдатель молчит");
});
