#!/usr/bin/env node
/**
 * Стресс-бенчмарк 60 FPS: оверлей (modules/stream-overlay) под нагрузкой в headless Chromium.
 *
 * Сценарии:
 * - nominal — генератор нагрузки: 20 мобов и 4 доната/с (+ всплеск 8 донатов каждые 10 с), как в задании;
 * - heavy — генератор нагрузки: 100 мобов и 20 донатов/с (запас ×5 по сущностям и донатам);
 * - sandbox — живые события модулей: песочница хаоса в Web Worker (поток зрителей → ChaosDirector с лимитером →
 *   мир охотника с ИИ-Директором, личностями Системы A без LLM и Варденом; риск Hardcore Governor) в реальном
 *   времени. Перемотка к 19:53 стрима: в окно замера попадает рейд (×8 к донатам и чату с 20:00);
 * - sandbox-x4 — та же песочница вчетверо быстрее реального времени, 12 донатов в минуту и рейд каждые 2 минуты
 *   стрима: вчетверо чаще заказы, предупреждения, голосования, карточки и смены сцен.
 *
 * Пороги для каждого сценария (код 1 при нарушении): P99 времени работы кадра ≤ 16.67 мс,
 * 0 кадров > 33.3 мс (и по интервалу, и по работе), пропусков vsync ≤ 1 % кадров, FPS ≥ 58, 0 long tasks, ни
 * одного потерянного доната, 0 ошибок консоли; донатов, пришедших от воркера, ровно столько, сколько попало в очередь оверлея. Для песочницы
 * ещё: сквозная сверка — донатов и событий заказов отправлено воркером (с конца перемотки) = пришло на главный
 * поток = применено виджетами; 0 потерянных и 0 задвоенных заказов на доске хаоса; замер не пустой — в окне
 * были донаты и заказы. Дополнительно — занятость главного потока по CDP (вся работа, включая растр
 * canvas и композитинг). Окно, которое испортил только хост (стоял процессор), замеряется заново: frame-stalls.mjs.
 *
 *   node scripts/bench/stress-60fps.mjs [--seconds 20] [--only nominal|heavy|sandbox|sandbox-x4] [--json docs/bench/stress-60fps.json]
 */
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameProblems, printFrameVerdict, recordStalls, steadyMeasure } from "./frame-stalls.mjs";
import { startStaticServer } from "./serve.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const SECONDS = Number(opt("seconds", "20"));
const ONLY = opt("only", null);
const JSON_OUT = opt("json", null);
const TITLE = "оверлей, стресс";

async function cdpMetrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

export const SCENARIOS = [
  { name: "nominal", mobs: 20, dps: 4 },
  { name: "heavy", mobs: 100, dps: 20 },
  { name: "sandbox", source: "sandbox", seed: "overlay", speed: 1, skip: 1193 },
  { name: "sandbox-x4", source: "sandbox", seed: "overlay", speed: 4, skip: 300, dpm: 12, raid: 2 },
];

/** Параметры URL оверлея для сценария. */
function overlayQuery(seconds, sc) {
  const q = new URLSearchParams({ bench: String(seconds) });
  if (sc.source === "sandbox") {
    q.set("source", "sandbox");
    for (const k of ["seed", "speed", "skip", "dpm", "raid"]) if (sc[k] !== undefined) q.set(k, String(sc[k]));
  } else {
    q.set("mobs", String(sc.mobs ?? 20));
    q.set("dps", String(sc.dps ?? 4));
  }
  return q.toString();
}

export async function runStress({ seconds = SECONDS, ...sc } = {}) {
  const server = await startStaticServer({ "/modules": join(ROOT, "modules") });
  const browser = await chromium.launch();
  const recorder = await recordStalls(browser);
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(`${server.url}/modules/stream-overlay/overlay.html?${overlayQuery(seconds, sc)}`);
    await page.waitForFunction(() => window.__overlayMeasuring, null, { timeout: 60000, polling: 20 });
    const m0 = await cdpMetrics(cdp);
    const t0 = Date.now();
    await page.waitForFunction(() => window.__overlayResult, null, { timeout: (seconds + 30) * 1000, polling: 20 });
    const m1 = await cdpMetrics(cdp);
    const wallSec = (Date.now() - t0) / 1000;
    const result = await page.evaluate(() => window.__overlayResult);
    const stalls = await recorder.explain(result.stalls);
    const busy = (k) => Math.round(((m1[k] - m0[k]) * 1000 * 100) / wallSec) / 100; // мс работы главного потока в секунду
    result.mainThreadMsPerSec = { task: busy("TaskDuration"), script: busy("ScriptDuration"), layout: busy("LayoutDuration"), style: busy("RecalcStyleDuration") };
    const timing = frameProblems(result);
    const problems = [];
    if (errors.length) problems.push(`ошибок консоли: ${errors.length}`);
    if (result.donations.lost !== 0) problems.push(`потеряно донатов: ${result.donations.lost}`);
    const pd = result.pipeline.donations;
    if (pd.received !== pd.pushed) problems.push(`донатов пришло от воркера ${pd.received}, в очереди оверлея ${pd.pushed}`);
    if (result.source === "sandbox") {
      if (result.chaos.lost !== 0) problems.push(`потеряно заказов на доске: ${result.chaos.lost}`);
      const pc = result.pipeline.chaos;
      if (pd.sent !== pd.received) problems.push(`донатов отправлено воркером ${pd.sent}, пришло ${pd.received}`);
      if (pc.sent !== pc.received || pc.received !== pc.applied) problems.push(`событий заказов отправлено ${pc.sent}, пришло ${pc.received}, применено ${pc.applied}`);
      if (result.chaos.duplicates !== 0) problems.push(`задвоено событий заказов: ${result.chaos.duplicates}`);
      if (!(result.feed?.donations > 0)) problems.push("в окне замера не было донатов");
      if (!(result.chaos.seenInWindow > 0)) problems.push("в окне замера не было заказов хаоса");
    }
    return { ...result, stalls, chromium: browser.version(), consoleErrors: errors, problems: [...timing, ...problems], timingOnly: problems.length === 0, pass: timing.length + problems.length === 0 };
  } finally {
    await recorder.stop();
    await browser.close();
    await server.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runs = [];
  for (const sc of SCENARIOS.filter((x) => !ONLY || x.name === ONLY)) {
    const r = await steadyMeasure(TITLE, async () => ({ scenario: sc.name, ...(await runStress({ seconds: SECONDS, ...sc })) }));
    runs.push(r);
    const f = r.frame;
    const d = r.donations;
    if (r.source === "sandbox") {
      console.log(`[${sc.name}] песочница хаоса ×${r.speed}, перемотка ${r.skipped.skipped} тиков за ${r.skipped.skipMs} мс, ${r.seconds} с, Chromium ${r.chromium}`);
    } else console.log(`[${sc.name}] ${r.mobs} мобов, донаты ${r.donationsPerSec}/с (+ всплески), ${r.seconds} с, Chromium ${r.chromium}`);
    console.log(`  кадров ${f.frames}, FPS ${f.fps.toFixed(2)}`);
    console.log(`  work:     P50 ${f.work.p50} | P95 ${f.work.p95} | P99 ${f.work.p99} | max ${f.work.max} мс; > 16.67: ${f.overBudget}, > 33.3: ${f.overFreeze}`);
    console.log(`  interval: P50 ${f.interval.p50} | P95 ${f.interval.p95} | P99 ${f.interval.p99} | max ${f.interval.max} мс; пропуски vsync: ${f.dropped}, > 33.3: ${f.freezes}`);
    console.log(`  event loop lag: P99 ${r.eventLoopLagMs.p99} мс, max ${r.eventLoopLagMs.max} мс; long tasks: ${r.longTasks.count}`);
    console.log(`  главный поток, мс/с: всего ${r.mainThreadMsPerSec.task}, скрипт ${r.mainThreadMsPerSec.script}, layout ${r.mainThreadMsPerSec.layout}, style ${r.mainThreadMsPerSec.style}`);
    console.log(`  симуляция (Worker): тиков ${r.simTicks}, событий ${r.simEvents}, max тик ${r.simTickMsMax} мс`);
    console.log(`  донаты: пришло ${d.pushed}, отражено ${d.accounted}, ждут ${d.pending}, карточек ${d.cards}, сводок ${d.summaries}, потеряно ${d.lost}`);
    console.log(`  сквозная сверка воркер → оверлей: ${JSON.stringify(r.pipeline)}`);
    if (r.source === "sandbox") {
      const c = r.chaos;
      console.log(`  лента песочницы за окно: ${JSON.stringify(r.feed)}`);
      console.log(`  доска хаоса: заказов ${c.seen} (за окно ${c.seenInWindow}), исполнено ${c.finished} (за окно ${c.finishedInWindow}), в работе ${c.active}, потеряно ${c.lost}, задвоено ${c.duplicates}; голосований за окно ${c.votesInWindow}`);
      console.log(`  панели: ${JSON.stringify(r.panels)}`);
    }
    console.log(`  перерисовок слоёв: ${JSON.stringify(r.layerRedraws)}`);
    printFrameVerdict(TITLE, r);
  }
  const pass = runs.length > 0 && runs.every((r) => r.pass);
  if (JSON_OUT) {
    mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true });
    writeFileSync(resolve(JSON_OUT), JSON.stringify({ generatedAt: new Date().toISOString(), pass, runs }, null, 2) + "\n");
  }
  console.log(pass ? "PASS" : "FAIL");
  process.exitCode = pass ? 0 : 1;
}
