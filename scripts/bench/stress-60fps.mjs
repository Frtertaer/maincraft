#!/usr/bin/env node
/**
 * Стресс-бенчмарк 60 FPS: оверлей (modules/stream-overlay) под нагрузкой — 20 активных мобов,
 * поток донатов со всплесками, живой HUD, карточки мобов и лог адаптаций. Headless Chromium.
 *
 * Сценарии: nominal — 20 мобов и 4 доната/с (+ всплеск 8 донатов каждые 10 с), как в задании;
 * heavy — 100 мобов и 20 донатов/с (запас ×5 по сущностям и донатам).
 *
 * Пороги для каждого сценария (код 1 при нарушении): P99 времени работы кадра ≤ 16.67 мс,
 * 0 кадров > 33.3 мс (и по интервалу, и по работе), FPS ≥ 58, 0 long tasks, ни одного потерянного доната,
 * 0 ошибок консоли. Дополнительно — занятость главного потока по CDP (вся работа, включая растр canvas и композитинг).
 *
 *   node scripts/bench/stress-60fps.mjs [--seconds 20] [--only nominal|heavy] [--json docs/bench/stress-60fps.json]
 */
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

async function cdpMetrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

export const SCENARIOS = [
  { name: "nominal", mobs: 20, dps: 4 },
  { name: "heavy", mobs: 100, dps: 20 },
];

export async function runStress({ seconds = SECONDS, mobs = 20, dps = 4 } = {}) {
  const server = await startStaticServer({ "/modules": join(ROOT, "modules") });
  const browser = await chromium.launch();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(`${server.url}/modules/stream-overlay/overlay.html?bench=${seconds}&mobs=${mobs}&dps=${dps}`);
    await page.waitForFunction(() => window.__overlayMeasuring, null, { timeout: 30000, polling: 20 });
    const m0 = await cdpMetrics(cdp);
    const t0 = Date.now();
    await page.waitForFunction(() => window.__overlayResult, null, { timeout: (seconds + 30) * 1000, polling: 20 });
    const m1 = await cdpMetrics(cdp);
    const wallSec = (Date.now() - t0) / 1000;
    const result = await page.evaluate(() => window.__overlayResult);
    const busy = (k) => Math.round(((m1[k] - m0[k]) * 1000 * 100) / wallSec) / 100; // мс работы главного потока в секунду
    result.mainThreadMsPerSec = { task: busy("TaskDuration"), script: busy("ScriptDuration"), layout: busy("LayoutDuration"), style: busy("RecalcStyleDuration") };
    const problems = [...result.problems];
    if (result.longTasks.count) problems.push(`long tasks: ${result.longTasks.count}`);
    if (result.frame.fps < 58) problems.push(`FPS ${result.frame.fps.toFixed(2)} < 58`);
    if (errors.length) problems.push(`ошибок консоли: ${errors.length}`);
    if (result.donations.lost !== 0) problems.push(`потеряно донатов: ${result.donations.lost}`);
    return { ...result, chromium: browser.version(), consoleErrors: errors, problems, pass: problems.length === 0 };
  } finally {
    await browser.close();
    await server.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runs = [];
  for (const sc of SCENARIOS.filter((x) => !ONLY || x.name === ONLY)) {
    const r = { scenario: sc.name, ...(await runStress({ seconds: SECONDS, mobs: sc.mobs, dps: sc.dps })) };
    runs.push(r);
    const f = r.frame;
    const d = r.donations;
    console.log(`[${sc.name}] ${r.mobs} мобов, донаты ${r.donationsPerSec}/с (+ всплески), ${r.seconds} с, Chromium ${r.chromium}`);
    console.log(`  кадров ${f.frames}, FPS ${f.fps.toFixed(2)}`);
    console.log(`  work:     P50 ${f.work.p50} | P95 ${f.work.p95} | P99 ${f.work.p99} | max ${f.work.max} мс; > 16.67: ${f.overBudget}, > 33.3: ${f.overFreeze}`);
    console.log(`  interval: P50 ${f.interval.p50} | P95 ${f.interval.p95} | P99 ${f.interval.p99} | max ${f.interval.max} мс; пропуски vsync: ${f.dropped}, > 33.3: ${f.freezes}`);
    console.log(`  event loop lag: P99 ${r.eventLoopLagMs.p99} мс, max ${r.eventLoopLagMs.max} мс; long tasks: ${r.longTasks.count}`);
    console.log(`  главный поток, мс/с: всего ${r.mainThreadMsPerSec.task}, скрипт ${r.mainThreadMsPerSec.script}, layout ${r.mainThreadMsPerSec.layout}, style ${r.mainThreadMsPerSec.style}`);
    console.log(`  симуляция (Worker): тиков ${r.simTicks}, событий ${r.simEvents}, max тик ${r.simTickMsMax} мс`);
    console.log(`  донаты: пришло ${d.pushed}, отражено ${d.accounted}, ждут ${d.pending}, карточек ${d.cards}, сводок ${d.summaries}, потеряно ${d.lost}`);
    console.log(`  перерисовок слоёв: ${JSON.stringify(r.layerRedraws)}`);
    console.log(r.pass ? "  PASS" : `  FAIL: ${r.problems.join("; ")}`);
  }
  const pass = runs.length > 0 && runs.every((r) => r.pass);
  if (JSON_OUT) {
    mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true });
    writeFileSync(resolve(JSON_OUT), JSON.stringify({ generatedAt: new Date().toISOString(), pass, runs }, null, 2) + "\n");
  }
  console.log(pass ? "PASS" : "FAIL");
  process.exitCode = pass ? 0 : 1;
}
