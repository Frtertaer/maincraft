/**
 * Веб-панель в настоящем браузере (Chromium через Playwright): CSP, вёрстка и блок ИИ-Директора против
 * Rust-сервиса с Директором и «плагином» из rust/show-service/compat/fake-paper.mjs. Снимки экрана — в PANEL_SHOTS.
 *
 *   cd rust && cargo build --release && cd ..
 *   npm i --prefix /tmp/pw playwright@1.63.0 && npx --prefix /tmp/pw playwright install chromium
 *   PLAYWRIGHT_MODULE=/tmp/pw/node_modules/playwright/index.mjs PANEL_SHOTS=/tmp/shots \
 *     node --test modules/web-panel/test/panel.browser.mjs
 *
 * В npm test не входит: нужен браузер. В CI — задание rust в rust-show.yml (Chromium от Playwright), снимки — артефакт web-panel-screenshots.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { issueToken } from "../../bridge/src/server.js";
import { spawnRust } from "../../../rust/show-service/compat/spawn.mjs";
import { fakePaper } from "../../../rust/show-service/compat/fake-paper.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");

const BRIDGE_SECRET = "panel-browser-bridge-secret-0123456789-abcd";
const API_SECRET = "panel-browser-api-secret-0123456789-abcdefgh";
const LLM_KEY = "sk-panel-browser-NEVER-ON-PAGE-0123456789";
const SHOTS = process.env.PANEL_SHOTS || "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exp = () => Math.floor(Date.now() / 1000) + 600;

test("панель в Chromium: CSP без ошибок, блок Директора, настройки и пауза, вёрстка на телефоне", { timeout: 180_000 }, async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const plugin = await fakePaper({ secret: BRIDGE_SECRET });
  const svc = await spawnRust({
    SHOW_API_SECRET: API_SECRET,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    SHOW_DIRECTOR: "1",
    SHOW_DIRECTOR_SEED: "panel-browser",
    SHOW_DIRECTOR_STRESS: "4",
    SHOW_DIRECTOR_MAX_ALIVE: "12",
    CE_LLM_PROVIDER: "ollama",
    CE_LLM_MODEL: "panel-browser",
    CE_LLM_BASE_URL: "http://127.0.0.1:9",
    CE_LLM_KEY_ENV: "PANEL_BROWSER_LLM_KEY",
    PANEL_BROWSER_LLM_KEY: LLM_KEY,
  });
  const operator = issueToken(API_SECRET, { role: "operator", exp: exp(), sub: "panel" });
  const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
  const problems = [];
  try {
    await svc.ready(operator);
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    // ответы 4xx браузер тоже пишет в консоль («Failed to load resource») — это не ошибка страницы;
    // нарушения CSP и исключения в скриптах — ошибка
    page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && problems.push(`console: ${m.text()}`));
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("requestfailed", (r) => !/ERR_ABORTED/.test(r.failure()?.errorText ?? "") && problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));

    await page.goto(svc.httpUrl + "/panel");
    assert.ok(page.url().endsWith("/m/web-panel/index.html"));
    await page.fill("#login-token", operator);
    await page.click("#login-submit");
    await page.waitForSelector("#app:not([hidden])");
    await page.waitForFunction(() => /работает, pid \d+/.test(document.getElementById("dir-status").textContent));
    await page.waitForFunction(() => document.getElementById("dir-maxAlive").value === "12");
    assert.ok(await page.isVisible("#card-director"));
    assert.ok(await page.isVisible("#dir-form"));

    // SHOW MODE из панели, сцена идёт
    await page.click('.mode-btn[data-target="show"]');
    await page.click("#mode-yes");
    await page.waitForFunction(() => /идёт \(SHOW MODE\)/.test(document.getElementById("dir-status").textContent), null, { timeout: 15_000 });
    if (SHOTS) await page.locator("#card-director").screenshot({ path: join(SHOTS, "director-desktop.png") });

    // настройки: меньше мобов, подписи
    await page.fill("#dir-maxAlive", "3");
    await page.fill("#dir-stressMobs", "3");
    await page.check("#dir-labels");
    await page.click("#dir-apply");
    await page.waitForFunction(() => /применены/.test(document.getElementById("toast").textContent));
    await page.waitForFunction(() => /из 3/.test(document.getElementById("dir-status").textContent), null, { timeout: 10_000 });
    const t0 = Date.now();
    while (!(plugin.st.mobs.size > 0 && plugin.st.mobs.size <= 3) && Date.now() - t0 < 15_000) await sleep(100);
    assert.ok(plugin.st.mobs.size > 0 && plugin.st.mobs.size <= 3, `мобов в мире ${plugin.st.mobs.size}`);

    // пауза со вторым нажатием
    await sleep(600);
    await page.click("#dir-pause");
    assert.match(await page.textContent("#dir-pause"), /Точно\?/);
    await page.click("#dir-pause");
    await page.waitForFunction(() => /на паузе/.test(document.getElementById("dir-status").textContent), null, { timeout: 8000 });
    const t1 = Date.now();
    while (plugin.st.mobs.size > 0 && Date.now() - t1 < 8000) await sleep(100);
    assert.equal(plugin.st.mobs.size, 0, "пауза убрала мобов Директора");
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "panel-desktop.png"), fullPage: true });

    const html = await page.content();
    assert.ok(!html.includes(LLM_KEY) && !html.includes("PANEL_BROWSER_LLM_KEY"), "ключ модели на странице");

    // телефон: блок Директора без горизонтальной прокрутки
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `горизонтальная прокрутка на телефоне: ${overflow}px`);
    const card = await page.locator("#card-director").boundingBox();
    assert.ok(card && card.width <= 390, `ширина блока Директора ${card?.width}`);
    if (SHOTS) await page.locator("#card-director").screenshot({ path: join(SHOTS, "director-mobile.png") });

    assert.deepEqual(problems, [], "ошибки в консоли или CSP");
    await ctx.close();
  } finally {
    await browser.close();
    await svc.close().catch(() => {});
    await plugin.close();
  }
});
