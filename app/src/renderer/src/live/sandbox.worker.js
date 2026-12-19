/**
 * Offline Sandbox приложения (M5): песочница хаоса целиком в Web Worker — поток зрителей, ChaosDirector,
 * ИИ-Директор, личности Системы A без LLM, Варден, риск Governor (SandboxFeed из modules/stream-overlay).
 * Главный поток только применяет кадры к стору и рисует.
 *
 * Сообщения главного потока:
 *   {start: {seed, speed, deepDarkShare}}  новая песочница; speed — тиков игры за показ (1–16), показ раз в 50 мс
 *   {speed: n} {pause: bool} {stop: true}
 *   {donate: {user, amount, message}}       донат вручную (sandbox-core.js)
 *   {recycle: Float32Array}                 буфер снапшота вернулся: без аллокаций в установившемся режиме
 * Ответы:
 *   {ready: {seed, kinds}}
 *   {frame: {tick, simMs, events, director, personas?, counts}, snapshot: Float32Array (transferable)}
 *   {donated: {status}} {ended: true} {error: string}
 */
import { encodeSnapshot } from "@modules/telemetry/src/pipeline.js";
import { createFeed, donate, frameOf, PERSONAS_EVERY, SANDBOX_KINDS } from "./sandbox-core.js";

const SHOW_MS = 50;

let feed = null;
let timer = null;
let speed = 1;
let paused = false;
let lastPersonas = -PERSONAS_EVERY;
const spare = [];
const ents = [];

self.onmessage = ({ data }) => {
  try {
    if (data.start) start(data.start);
    if (data.speed != null) speed = clampSpeed(data.speed);
    if (data.pause != null) paused = !!data.pause;
    if (data.donate) {
      if (!feed) throw new Error("песочница не запущена");
      self.postMessage({ donated: { status: donate(feed, data.donate) } });
    }
    if (data.recycle) spare.push(data.recycle);
    if (data.stop) stop();
  } catch (e) {
    self.postMessage({ error: String(e?.message ?? e) });
  }
};

function clampSpeed(n) {
  return Math.max(1, Math.min(16, Math.round(Number(n) || 1)));
}

function start(o) {
  stop();
  feed = createFeed({ seed: o.seed || "app", deepDarkShare: o.deepDarkShare ?? 0.5 });
  speed = clampSpeed(o.speed ?? 1);
  paused = false;
  lastPersonas = -PERSONAS_EVERY;
  self.postMessage({ ready: { seed: feed.cs.seed, kinds: SANDBOX_KINDS } });
  timer = setInterval(show, SHOW_MS);
}

function stop() {
  clearInterval(timer);
  timer = null;
  feed = null;
}

function show() {
  if (!feed || paused) return;
  const t0 = performance.now();
  const events = [];
  let ended = false;
  for (let i = 0; i < speed; i++) {
    const ev = feed.step();
    if (!ev) {
      ended = true;
      break;
    }
    for (const e of ev) events.push(e);
  }
  const withPersonas = feed.tick - lastPersonas >= PERSONAS_EVERY;
  if (withPersonas) lastPersonas = feed.tick;
  const frame = frameOf(feed, events, 0, withPersonas);
  const buf = encodeSnapshot(feed.tick, feed.entities(ents), spare.pop());
  frame.simMs = performance.now() - t0;
  self.postMessage({ frame, snapshot: buf }, [buf.buffer]);
  if (ended) {
    clearInterval(timer);
    timer = null;
    self.postMessage({ ended: true });
  }
}
