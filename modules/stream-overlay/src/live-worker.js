/**
 * Web Worker живого источника оверлея (M9): клиент моста (роль overlay) к show-сервису или прямо к плагину,
 * BridgeFeed переводит сообщения в события оверлея. Наружу — тот же формат, что у sim-worker.js: снапшоты 20 Гц
 * transferable Float32Array (буферы возвращаются главным потоком), события — массивом. Разбор JSON и мир
 * живут здесь, главный поток только рисует.
 *
 * Сообщения от главного потока: {start: {url, token}}, {recycle: Float32Array}, {stop: true}.
 * Наружу: {ready, kinds, counts}, {snapshot, events, tick, simMs, counts}, {link: {state, code?, reason?}} при смене
 * состояния соединения; counts — сколько сообщений моста пришло и сколько донатов и заказов отдано главному потоку.
 */
import { BridgeClient } from "../../bridge/src/client.js";
import { BridgeFeed, LIVE_KINDS } from "./bridge-feed.js";
import { encodeSnapshot } from "../../telemetry/src/pipeline.js";

const WANT = ["world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"];

let client = null;
let feed = null;
let timer = null;
let pending = [];
const spare = [];
const ents = [];
// отправлено главному потоку с начала работы (сквозная сверка бенчмарка: воркер → главный поток → виджеты)
const counts = { messages: 0, donations: 0, chaos: 0, texts: 0 };

self.onmessage = ({ data }) => {
  if (data.start) start(data.start);
  if (data.recycle) spare.push(data.recycle);
  if (data.stop) stop();
};

function start({ url, token }) {
  stop();
  feed = new BridgeFeed();
  client = new BridgeClient({
    url,
    token,
    role: "overlay",
    want: WANT,
    onMessage: (msg) => {
      counts.messages++;
      for (const ev of feed.apply(msg)) {
        if (ev.t === "donation") counts.donations++;
        else if (ev.t === "chaos") counts.chaos++;
        else if (ev.t === "donation_text") counts.texts++;
        pending.push(ev);
      }
    },
    onState: (state, info) => {
      const link = { state };
      if (info && typeof info.code === "number") link.code = info.code;
      if (info && typeof info.reason === "string") link.reason = info.reason.slice(0, 120);
      self.postMessage({ link });
    },
  });
  client.start();
  self.postMessage({ ready: true, kinds: LIVE_KINDS, skipped: 0, skipMs: 0, counts: { ...counts } });
  timer = setInterval(step, 50);
}

function stop() {
  clearInterval(timer);
  timer = null;
  client?.stop();
  client = null;
}

function step() {
  const t0 = performance.now();
  const world = client.world;
  const entities = feed.entities(world.ready ? world.entities.values() : [], ents);
  const buf = encodeSnapshot(world.tick, entities, spare.pop());
  const events = pending;
  pending = [];
  self.postMessage({ snapshot: buf, events, tick: world.tick, simMs: performance.now() - t0, reset: false, ended: false, counts: { ...counts }, n: entities.length }, [buf.buffer]);
}
