/**
 * Точка входа оверлея (browser source OBS, 1920×1080, прозрачный фон). Параметры URL:
 *   source=stress   — источник событий: встроенная симуляция нагрузки в Web Worker
 *                     (единственный источник в M1; живой мост к приложению подключается в M4–M5)
 *   mobs=20, dps=4  — число мобов и средняя частота донатов в секунду (для stress)
 *   seed=1          — сид симуляции
 *   bench=20        — режим бенчмарка: прогрев 2 с, затем N секунд замера, результат в window.__overlayResult
 *   stats=1         — показывать FPS/P99 в углу (для настройки сцены в OBS)
 *
 * Цикл кадра: события копятся и применяются один раз в начале кадра, снапшоты 20 Гц интерполируются на 60 Гц.
 */
import { OverlayRenderer } from "./src/overlay-renderer.js";
import { FrameProfiler, EventLoopMonitor, Interpolator, RafBatcher } from "../telemetry/src/index.js";

const params = new URLSearchParams(location.search);
const source = params.get("source") ?? "stress";
if (source !== "stress") throw new Error(`неизвестный источник событий оверлея: ${source}`);
const mobs = Number(params.get("mobs") ?? 20);
const dps = Number(params.get("dps") ?? 4);
const benchSeconds = Number(params.get("bench") ?? 0);
const showStats = params.get("stats") === "1";

const canvas = document.getElementById("overlay");
const renderer = new OverlayRenderer(canvas);
const profiler = new FrameProfiler();
const loopMonitor = new EventLoopMonitor({ periodMs: 50 });
const interp = new Interpolator(256);
let lastSnapAt = 0;
let ticks = 0;
let events = 0;
let simMsMax = 0;

// Батчер без собственного планирования: flush вызывается в начале каждого кадра.
const batcher = new RafBatcher((_keyed, list) => {
  for (const ev of list) renderer.applyEvent(ev);
}, { schedule: () => {} });

const worker = new Worker(new URL("./src/sim-worker.js", import.meta.url), { type: "module" });
worker.onmessage = ({ data }) => {
  if (data.snapshot) {
    interp.push(data.snapshot);
    lastSnapAt = performance.now();
    ticks++;
    if (data.simMs > simMsMax) simMsMax = data.simMs;
    worker.postMessage({ recycle: data.snapshot }, [data.snapshot.buffer]);
  }
  if (data.events) {
    events += data.events.length;
    for (const ev of data.events) batcher.append(ev);
  }
};
worker.postMessage({ start: { seed: params.get("seed") ?? 1, mobs, donationsPerSec: dps } });

let statsText = "";
function frame(ts) {
  profiler.beginFrame(ts);
  batcher.flush();
  const now = performance.now();
  const alpha = Math.min(1, Math.max(0, (now - lastSnapAt) / 50));
  renderer.render(interp.sample(alpha), now);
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

if (benchSeconds > 0) {
  const longTasks = [];
  let measuring = false;
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    new PerformanceObserver((list) => {
      if (measuring) for (const e of list.getEntries()) longTasks.push(e.duration);
    }).observe({ type: "longtask" });
  }
  setTimeout(() => {
    profiler.reset();
    loopMonitor.lags.clear();
    loopMonitor.maxLagMs = 0;
    const t0 = { ticks, events };
    simMsMax = 0;
    measuring = true;
    window.__overlayMeasuring = performance.now(); // сигнал раннеру: начать снимать метрики CDP
    setTimeout(() => {
      measuring = false;
      const summary = profiler.summary();
      window.__overlayResult = {
        seconds: benchSeconds,
        mobs,
        donationsPerSec: dps,
        frame: summary,
        problems: profiler.check(),
        eventLoopLagMs: loopMonitor.summary(),
        longTasks: { count: longTasks.length, maxMs: Math.round(Math.max(0, ...longTasks) * 100) / 100 },
        simTicks: ticks - t0.ticks,
        simEvents: events - t0.events,
        simTickMsMax: Math.round(simMsMax * 1000) / 1000,
        donations: {
          pushed: renderer.queue.pushed,
          accounted: renderer.queue.accounted,
          pending: renderer.queue.pendingCount(),
          cards: renderer.queue.shown,
          summaries: renderer.queue.summaries,
          lost: renderer.queue.pushed - renderer.queue.accounted - renderer.queue.pendingCount(),
        },
        layerRedraws: Object.fromEntries(Object.entries(renderer.layers).map(([k, l]) => [k, l.redraws])),
      };
    }, benchSeconds * 1000);
  }, 2000);
}
