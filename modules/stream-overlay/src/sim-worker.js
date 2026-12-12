/**
 * Web Worker источника событий оверлея: 20 Гц, снапшоты сущностей уходят transferable Float32Array
 * (без JSON и копирования), события тика — маленьким массивом объектов.
 * Буферы возвращаются главным потоком (recycle), поэтому в установившемся режиме аллокаций снапшотов нет.
 *
 * Источники:
 * - stress — генератор нагрузки (StressSim);
 * - sandbox — песочница хаоса целиком (SandboxFeed: поток зрителей, ChaosDirector, ИИ-Директор, личности
 *   Системы A без LLM, Варден, риск Governor). speed — тиков песочницы за тик показа (ускоренный стрим),
 *   skipTicks — перемотка в начале (оверлей подключается к уже идущему стриму).
 * Готовность — сообщение {ready, kinds, skipped, skipMs, counts}: виды сущностей для радара, сколько перемотано
 * и счётчики ленты после перемотки (база сквозной сверки: отправлено воркером = применено оверлеем).
 */
import { StressSim, MOB_TYPES } from "./stress-sim.js";
import { SandboxFeed, SANDBOX_KINDS } from "./sandbox-feed.js";
import { encodeSnapshot } from "../../telemetry/src/pipeline.js";

let src = null;
let timer = null;
const spare = [];
const ents = [];

self.onmessage = ({ data }) => {
  if (data.start) start(data.start);
  if (data.recycle) spare.push(data.recycle);
  if (data.stop) clearInterval(timer);
};

function start(o) {
  clearInterval(timer);
  if (o.source === "sandbox") {
    const feed = new SandboxFeed(o.sandbox ?? {});
    const t0 = performance.now();
    let skipped = 0;
    while (skipped < (o.skipTicks ?? 0) && feed.step()) skipped++;
    src = { feed, speed: Math.max(1, Math.round(o.speed ?? 1)), sim: null, pending: feed.sync() };
    self.postMessage({ ready: true, kinds: SANDBOX_KINDS, skipped, skipMs: Math.round(performance.now() - t0), counts: { ...feed.counts } });
  } else {
    src = { feed: null, speed: 1, sim: new StressSim(o) };
    self.postMessage({ ready: true, kinds: MOB_TYPES, skipped: 0, skipMs: 0, counts: null });
  }
  timer = setInterval(step, 50);
}

function step() {
  const t0 = performance.now();
  let events;
  let tick;
  let entities;
  let reset = false;
  let ended = false;
  if (src.sim) {
    events = src.sim.step();
    tick = src.sim.tick;
    entities = src.sim.entities();
  } else {
    events = src.pending ?? [];
    src.pending = null;
    for (let i = 0; i < src.speed; i++) {
      const ev = src.feed.step();
      if (!ev) {
        ended = true;
        break;
      }
      for (const e of ev) {
        if (e.t === "scene") reset = true; // новая сцена — новый мир: интерполировать с прошлым нечего
        events.push(e);
      }
    }
    tick = src.feed.tick;
    entities = src.feed.entities(ents);
    if (ended) clearInterval(timer);
  }
  const buf = encodeSnapshot(tick, entities, spare.pop());
  const simMs = performance.now() - t0;
  self.postMessage({ snapshot: buf, events, tick, simMs, reset, ended, counts: src.feed?.counts ?? null }, [buf.buffer]);
}
