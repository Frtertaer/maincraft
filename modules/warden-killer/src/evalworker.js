/**
 * Воркер пула оценки (evalpool.js): играет эпизоды симулятора с контроллером.
 * timing: прогрев JIT при старте, полная сборка мусора перед эпизодом (если процесс запущен с --expose-gc —
 * так же адаптер делает перед боем), время каждого тика контроллера и пересечения медленных тиков с паузами GC.
 */
import { parentPort, workerData } from "node:worker_threads";
import { PerformanceObserver } from "node:perf_hooks";
import { Episode, summarize } from "./sim.js";
import { WardenController } from "./controller.js";
import { warmup } from "./warmup.js";

const timing = !!workerData?.timing;
const SLOW_MS = 2;
const gcSpans = [];
if (timing) {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) gcSpans.push([e.startTime, e.startTime + e.duration]);
  }).observe({ entryTypes: ["gc"] });
  warmup();
}

function playEpisode(job) {
  const ep = new Episode({ seed: job.seed, tier: job.tier, difficulty: job.difficulty, maxTicks: job.maxTicks });
  const ctl = new WardenController(ep.observe(), job.params ?? {});
  const times = timing ? [] : null;
  const slow = [];
  while (!ep.outcome) {
    const obs = ep.observe();
    let a;
    if (timing) {
      const t0 = performance.now();
      a = ctl.tick(obs);
      const t1 = performance.now();
      times.push(t1 - t0);
      if (t1 - t0 > SLOW_MS) slow.push([t0, t1, ctl.phase]);
    } else a = ctl.tick(obs);
    ep.step(a ?? {});
  }
  return { r: summarize(ep, ctl, times), times, slow };
}

parentPort.on("message", async (job) => {
  let r;
  let transfer = [];
  try {
    if (timing && typeof globalThis.gc === "function") globalThis.gc();
    gcSpans.length = 0;
    const out = playEpisode(job);
    r = out.r;
    if (timing) {
      await new Promise((res) => setTimeout(res, 0)); // доставка записей GC наблюдателю
      const tickTimes = Float32Array.from(out.times);
      r.tickTimes = tickTimes;
      transfer = [tickTimes.buffer];
      r.slowTicks = out.slow.map(([t0, t1, phase]) => ({
        ms: +(t1 - t0).toFixed(3),
        phase,
        gc: gcSpans.some(([g0, g1]) => g1 >= t0 && g0 <= t1),
      }));
    }
  } catch (e) {
    r = { seed: job.seed, outcome: "crash", error: String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ") };
  }
  parentPort.postMessage({ id: job.id, r }, transfer);
});
