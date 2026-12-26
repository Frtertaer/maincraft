/**
 * Точка входа оверлея (browser source OBS, 1920×1080, прозрачный фон). Параметры URL:
 *   source=stress   — источник событий: встроенная симуляция нагрузки в Web Worker (по умолчанию)
 *   source=sandbox  — песочница хаоса в Web Worker: поток зрителей → ChaosDirector → мир охотника
 *                     (ИИ-Директор, личности Системы A без LLM, Варден), риск Hardcore Governor.
 *   source=live     — живой мост (M9): клиент роли overlay в Web Worker к show-сервису (по умолчанию тот же
 *                     адрес, путь /api/v1/bridge) или к плагину; token — токен роли overlay, bridge — свой адрес
 *                     ws:// или wss://. Show-сервис отдаёт оверлей по /overlay?token=…
 *   mobs=20, dps=4  — число мобов и средняя частота донатов в секунду (для stress)
 *   seed=1          — сид симуляции или песочницы
 *   variant=limiter — режиссёр песочницы: limiter | riskless | naive | none
 *   speed=1         — во сколько раз песочница идёт быстрее реального времени (1…16)
 *   skip=300        — перемотка песочницы в начале, секунд стрима
 *   dpm, raid       — донатов в минуту вне рейда и период рейдов в минутах (поток зрителей песочницы)
 *   bench=20        — режим бенчмарка: прогрев 2 с после готовности источника, затем N секунд замера,
 *                     результат в window.__overlayResult; начало окна — отметка BENCH_MARK в трассе браузера
 *   stats=1         — показывать FPS/P99 в углу (для настройки сцены в OBS)
 *
 * Цикл кадра: события копятся и применяются один раз в начале кадра, снапшоты 20 Гц интерполируются на 60 Гц.
 */
import { OverlayRenderer } from "./src/overlay-renderer.js";
import { FrameProfiler, EventLoopMonitor, Interpolator, RafBatcher } from "../telemetry/src/index.js";

const params = new URLSearchParams(location.search);
const source = params.get("source") ?? "stress";
if (source !== "stress" && source !== "sandbox" && source !== "live") throw new Error(`неизвестный источник событий оверлея: ${source}`);
const num = (name, def) => {
  const v = params.get(name);
  return v === null || v === "" ? def : Number(v);
};
const mobs = num("mobs", 20);
const dps = num("dps", 4);
const speed = Math.min(16, Math.max(1, Math.round(num("speed", 1))));
const skipSec = Math.max(0, num("skip", 300));
const benchSeconds = num("bench", 0);
const showStats = params.get("stats") === "1";
/** Отметка начала окна замера (performance.mark). */
const BENCH_MARK = "overlay-bench";

const canvas = document.getElementById("overlay");
const renderer = new OverlayRenderer(canvas, { speed: source === "sandbox" ? speed : 1 });
const profiler = new FrameProfiler();
const loopMonitor = new EventLoopMonitor({ periodMs: 50 });
const interp = new Interpolator(256);
let lastSnapAt = 0;
let ticks = 0;
let events = 0;
let simMsMax = 0;
let ready = null;
let feedCounts = null;
let baseCounts = null;
let frameNow = 0;
let lastEntities = null; // сущностей в последнем снапшоте живого источника (бенчмарк сверяет с миром плагина)
const received = { donation: 0, chaos: 0 }; // событий пришло от воркера (сквозная сверка с его счётчиками)

// Батчер без собственного планирования: flush вызывается в начале каждого кадра.
const batcher = new RafBatcher((_keyed, list) => {
  for (const ev of list) renderer.applyEvent(ev, frameNow);
}, { schedule: () => {} });

const worker =
  source === "live" ? new Worker(new URL("./src/live-worker.js", import.meta.url), { type: "module" }) : new Worker(new URL("./src/sim-worker.js", import.meta.url), { type: "module" });
let link = source === "live" ? { state: "connecting", since: performance.now() } : null;
const linkChanges = []; // история состояний связи живого источника (бенчмарк проверяет, что разрывов не было)
worker.onmessage = ({ data }) => {
  if (data.link) {
    link = { ...data.link, since: performance.now() };
    linkChanges.push({ state: link.state, code: link.code ?? null, at: Math.round(link.since) });
    if (linkChanges.length > 50) linkChanges.shift();
    window.__overlayLink = { state: link.state, changes: linkChanges };
    return;
  }
  if (data.ready) {
    renderer.setKinds(data.kinds);
    ready = { skipped: data.skipped, skipMs: data.skipMs };
    baseCounts = data.counts;
    if (benchSeconds > 0) startBench();
    return;
  }
  if (data.snapshot) {
    if (data.reset) interp.reset();
    interp.push(data.snapshot);
    lastSnapAt = performance.now();
    ticks++;
    if (data.simMs > simMsMax) simMsMax = data.simMs;
    if (typeof data.n === "number") lastEntities = data.n;
    worker.postMessage({ recycle: data.snapshot }, [data.snapshot.buffer]);
  }
  if (data.counts) feedCounts = window.__overlayFeedCounts = data.counts;
  if (data.events) {
    events += data.events.length;
    for (const ev of data.events) {
      if (ev.t === "donation" || ev.t === "chaos") received[ev.t]++;
      batcher.append(ev);
    }
  }
};
if (source === "live") {
  const token = params.get("token") ?? "";
  const url = params.get("bridge") ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/bridge`;
  worker.postMessage({ start: { url, token } });
} else if (source === "sandbox") {
  const stream = {};
  if (params.has("dpm")) stream.donationsPerMin = num("dpm", 3);
  if (params.has("raid")) stream.raidEveryMin = num("raid", 20);
  worker.postMessage({
    start: {
      source,
      speed,
      skipTicks: Math.round(skipSec * 20),
      sandbox: { seed: params.get("seed") ?? "overlay", variant: params.get("variant") ?? "limiter", minutes: 600, drainMinutes: 2, stream },
    },
  });
} else {
  worker.postMessage({ start: { source, seed: params.get("seed") ?? 1, mobs, donationsPerSec: dps } });
}

let statsText = "";
function frame(ts) {
  profiler.beginFrame(ts);
  frameNow = performance.now();
  batcher.flush();
  const alpha = Math.min(1, Math.max(0, (frameNow - lastSnapAt) / 50));
  renderer.render(interp.sample(alpha), frameNow);
  if (link && link.state !== "open" && frameNow - link.since > 2000) {
    // связь с сервером потеряна дольше 2 с: зритель видит, что радар и HUD не обновляются
    const ctx = renderer.ctx;
    ctx.font = "700 18px sans-serif";
    ctx.fillStyle = "#ff5252";
    ctx.fillText(link.code === 4401 ? "оверлей: токен не принят" : "оверлей: нет связи с сервером", 24, 40);
  }
  if (showStats) {
    const ctx = renderer.ctx;
    ctx.font = "600 14px monospace";
    ctx.fillStyle = "#0f0";
    ctx.fillText(statsText, 12, 1068);
  }
  profiler.endFrame();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
loopMonitor.start();
// Скрытый источник OBS / вкладка: rAF останавливается — это не фриз, интервал через паузу не считаем.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) profiler.markGap();
});

if (showStats) {
  // Первые кадры (загрузка шрифтов, создание слоёв) не показательны для установившегося режима.
  if (!benchSeconds) setTimeout(() => profiler.reset(), 2000);
  setInterval(() => {
    const s = profiler.summary();
    statsText = `FPS ${s.fps.toFixed(1)}  work P99 ${s.work.p99} мс  интервал P99 ${s.interval.p99} мс  >33мс ${s.freezes + s.overFreeze}`;
  }, 1000);
}

function startBench() {
  const longTasks = [];
  let measuring = false;
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    new PerformanceObserver((list) => {
      if (measuring) for (const e of list.getEntries()) longTasks.push({ at: e.startTime, ms: e.duration });
    }).observe({ type: "longtask" });
  }
  setTimeout(() => {
    profiler.reset();
    loopMonitor.lags.clear();
    loopMonitor.maxLagMs = 0;
    const t0 = { ticks, events, counts: feedCounts ? { ...feedCounts } : null, board: { seen: renderer.board.seen, finished: renderer.board.finished }, votes: renderer.votes.started };
    simMsMax = 0;
    measuring = true;
    performance.mark(BENCH_MARK); // общая точка отсчёта времени страницы и трассы браузера (разбор пауз в раннере)
    window.__overlayMeasuring = performance.now(); // сигнал раннеру: начать снимать метрики CDP
    setTimeout(() => {
      measuring = false;
      const summary = profiler.summary();
      frameNow = performance.now();
      batcher.flush(); // всё пришедшее — в виджеты, чтобы сверка не зависела от того, успел ли кадр
      // сквозная сверка: отправлено воркером (его счётчики после перемотки) = пришло = применено виджетами
      const sent = (k) => (feedCounts && baseCounts ? feedCounts[k] - baseCounts[k] : null);
      const pipeline = {
        donations: { sent: sent("donations"), received: received.donation, pushed: renderer.queue.pushed },
        chaos: { sent: sent("chaos"), received: received.chaos, applied: renderer.board.applied },
      };
      const b = renderer.board;
      const delta = (a, z) => (a && z ? Object.fromEntries(Object.keys(a).map((k) => [k, a[k] - (z[k] ?? 0)])) : null);
      window.__overlayResult = {
        source,
        seconds: benchSeconds,
        mobs: source === "stress" ? mobs : null,
        donationsPerSec: source === "stress" ? dps : null,
        speed: source === "sandbox" ? speed : 1,
        skipped: ready,
        frame: summary,
        problems: profiler.check(),
        eventLoopLagMs: loopMonitor.summary(),
        longTasks: { count: longTasks.length, maxMs: Math.round(Math.max(0, ...longTasks.map((t) => t.ms)) * 100) / 100 },
        // когда и сколько длилась каждая пауза (мс performance.now): раннер ищет причину в трассе и у сторожа хоста
        stalls: { freezes: profiler.freezeLog, longTasks: longTasks.slice(0, 32) },
        simTicks: ticks - t0.ticks,
        simEvents: events - t0.events,
        simTickMsMax: Math.round(simMsMax * 1000) / 1000,
        entities: lastEntities,
        feed: delta(feedCounts, t0.counts),
        donations: {
          pushed: renderer.queue.pushed,
          accounted: renderer.queue.accounted,
          pending: renderer.queue.pendingCount(),
          cards: renderer.queue.shown,
          summaries: renderer.queue.summaries,
          lost: renderer.queue.pushed - renderer.queue.accounted - renderer.queue.pendingCount(),
          // тексты донатов после модерации — свои карточки, в сверку денег не входят
          texts: renderer.queue.texts,
          textsShown: renderer.queue.textsShown,
          textsDropped: renderer.queue.textsDropped,
        },
        chaos: {
          seen: b.seen,
          finished: b.finished,
          active: b.active.size,
          lost: b.lost,
          duplicates: b.duplicates,
          seenInWindow: b.seen - t0.board.seen,
          finishedInWindow: b.finished - t0.board.finished,
          votesInWindow: renderer.votes.started - t0.votes,
        },
        pipeline,
        panels: { ...renderer.counts },
        layerRedraws: Object.fromEntries(Object.entries(renderer.layers).map(([k, l]) => [k, l.redraws])),
      };
    }, benchSeconds * 1000);
  }, 2000);
}
