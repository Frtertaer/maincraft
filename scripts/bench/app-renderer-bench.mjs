#!/usr/bin/env node
/**
 * Профилирующий бенчмарк рендерера приложения под потоком событий (headless Chromium + Playwright).
 * Рендерер берётся из сборки app/out/renderer (npm run build в app/), preload заменён имитацией.
 *
 *   node scripts/bench/app-renderer-bench.mjs [--label before] [--seconds 8] [--json out.json]
 *
 * Метрики на сценарий: интервалы кадров (P50/P95/P99/max, > 33.3 мс), long tasks (> 50 мс),
 * занятость главного потока по CDP (TaskDuration, Script, Layout, Style), мутации DOM в секунду,
 * ошибки консоли.
 */
import { createRequire } from "node:module";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startStaticServer } from "./serve.mjs";
import { summarize } from "../../modules/core/src/stats.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RENDERER = join(ROOT, "app", "out", "renderer");

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const LABEL = opt("label", "run");
const SECONDS = Number(opt("seconds", "8"));
const JSON_OUT = opt("json", null);

export const SCENARIOS = [
  { name: "home: простой, без событий", nav: "Главная", flood: {} },
  { name: "home: лента 60/с + статусы 12/с", nav: "Главная", flood: { feedPerSec: 60, statusPerSec: 12 } },
  { name: "world: лог сервера 200/с + статусы 12/с", nav: "Мир", flood: { serverLogPerSec: 200, statusPerSec: 12 } },
  { name: "journal: лог сервера 200/с", nav: "Журнал", flood: { serverLogPerSec: 200 } },
  // M5: песочница в Web Worker ×8 (160 тиков/с), радар на canvas, ленты; Директор и личности из той же песочницы
  {
    name: "stream: песочница ×8 + радар + ленты",
    nav: "Стрим",
    flood: {},
    async setup(page) {
      await page.getByRole("radio", { name: "×8" }).first().click();
      await page.getByRole("button", { name: "Запустить песочницу" }).click();
      await page.waitForFunction(() => document.querySelector(".live-meta")?.getAttribute("data-run") === "running", null, { timeout: 20000 });
    },
  },
  { name: "director: угроза, адаптация, личности (песочница ×8)", nav: "Директор", flood: {} },
  {
    name: "warden: бой ×8 + арена (песочница остановлена)",
    nav: "Варден",
    flood: {},
    async setup(page) {
      await page.locator("nav.nav").getByRole("button", { name: "Стрим" }).click();
      await page.getByRole("button", { name: "Остановить" }).first().click();
      await page.locator("nav.nav").getByRole("button", { name: "Варден" }).click();
      await page.getByRole("radio", { name: "×8" }).first().click();
      await page.getByRole("button", { name: "Начать бой" }).click();
      await page.waitForFunction(() => Number(document.querySelector("[data-tick]")?.getAttribute("data-tick") ?? 0) > 0, null, { timeout: 20000 });
    },
  },
  {
    name: "live: мост 20 пакетов/с, 60 мобов на радаре",
    nav: "Стрим",
    flood: { bridgePerSec: 20, bridgeMobs: 60 },
    async setup(page) {
      await page.getByRole("radio", { name: "Live VPS" }).click();
      await page.getByRole("button", { name: "Подключиться" }).click();
      await page.waitForFunction(() => document.querySelector(".live-meta")?.getAttribute("data-state") === "open", null, { timeout: 10000 });
    },
  },
];

const r2 = (x) => Math.round(x * 100) / 100;

async function cdpMetrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

async function runScenario(page, cdp, sc) {
  await page.locator("nav.nav").getByRole("button", { name: sc.nav, exact: false }).first().click();
  if (sc.setup) await sc.setup(page);
  await page.waitForTimeout(600);
  await page.evaluate((flood) => window.__flood.start(flood), sc.flood);
  await page.waitForTimeout(1000); // прогрев: списки заполнились
  const m0 = await cdpMetrics(cdp);
  await page.evaluate(() => window.__bench.begin());
  await page.waitForTimeout(SECONDS * 1000);
  const raw = await page.evaluate(() => window.__bench.end());
  const m1 = await cdpMetrics(cdp);
  await page.evaluate(() => window.__flood.stop());
  const s = summarize(raw.intervals);
  const busy = (k) => r2(((m1[k] - m0[k]) * 1000) / SECONDS); // мс работы в секунду
  return {
    scenario: sc.name,
    frames: raw.intervals.length,
    fps: r2((raw.intervals.length * 1000) / raw.intervals.reduce((a, b) => a + b, 0)),
    intervalMs: { p50: r2(s.p50), p95: r2(s.p95), p99: r2(s.p99), max: r2(s.max) },
    framesOver33: raw.intervals.filter((x) => x > 1000 / 30).length,
    framesOver25: raw.intervals.filter((x) => x > 25).length,
    longTasks: { count: raw.longTasks.length, totalMs: r2(raw.longTasks.reduce((a, b) => a + b, 0)), maxMs: r2(Math.max(0, ...raw.longTasks)) },
    mainThreadMsPerSec: { task: busy("TaskDuration"), script: busy("ScriptDuration"), layout: busy("LayoutDuration"), style: busy("RecalcStyleDuration") },
    domMutationsPerSec: r2(raw.mutations / SECONDS),
  };
}

export async function runBench({ label = LABEL } = {}) {
  if (!existsSync(join(RENDERER, "index.html"))) throw new Error("нет app/out/renderer: выполните npm run build в app/");
  const server = await startStaticServer({ "/": RENDERER });
  const browser = await chromium.launch();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
    page.on("pageerror", (err) => errors.push(String(err)));
    await page.addInitScript({ path: join(ROOT, "scripts", "bench", "app-mock.js") });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(`${server.url}/index.html`);
    await page.waitForSelector("nav.nav", { timeout: 15000 });
    const results = [];
    for (const sc of SCENARIOS) results.push(await runScenario(page, cdp, sc));
    return { label, seconds: SECONDS, chromium: browser.version(), results, consoleErrors: errors };
  } finally {
    await browser.close();
    await server.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await runBench();
  for (const r of report.results) {
    console.log(`\n[${report.label}] ${r.scenario}`);
    console.log(`  FPS ${r.fps} | интервал P50 ${r.intervalMs.p50} P95 ${r.intervalMs.p95} P99 ${r.intervalMs.p99} max ${r.intervalMs.max} мс | >33.3: ${r.framesOver33} | >25: ${r.framesOver25}`);
    console.log(`  long tasks: ${r.longTasks.count} (сумма ${r.longTasks.totalMs} мс, max ${r.longTasks.maxMs}) | главный поток: ${r.mainThreadMsPerSec.task} мс/с (script ${r.mainThreadMsPerSec.script}, layout ${r.mainThreadMsPerSec.layout}, style ${r.mainThreadMsPerSec.style}) | DOM-мутаций/с ${r.domMutationsPerSec}`);
  }
  console.log(`\nОшибки консоли: ${report.consoleErrors.length}`);
  for (const e of report.consoleErrors.slice(0, 10)) console.log("  " + e);
  if (JSON_OUT) {
    mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true });
    writeFileSync(resolve(JSON_OUT), JSON.stringify(report, null, 2) + "\n");
  }
}
