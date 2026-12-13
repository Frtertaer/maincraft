/**
 * Обвязка сквозных тестов приложения в настоящем Electron (Playwright _electron): запуск собранного app/out с чистым
 * каталогом данных (MAINCRAFT_HOME), сбор ошибок консоли рендерера и воркеров и необработанных ошибок главного
 * процесса, помощники для полей и кнопок интерфейса, отчёт. Берут scripts/e2e/app-electron.mjs и app-paper.mjs.
 */
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { _electron } = require("playwright");

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const APP = join(ROOT, "app");
let electronPath = null;

/**
 * Бинарник Electron из app/node_modules. С Electron 44 `npm install` его не скачивает (postinstall у пакета нет):
 * скачивает первый require("electron") — он же отдаёт путь. Чистый `npm ci` в CI оставлял dist/ пустым, и прежний
 * жёсткий путь dist/electron давал spawn ENOENT.
 */
function electronBinary() {
  if (electronPath) return electronPath;
  const path = createRequire(join(APP, "package.json"))("electron");
  if (typeof path !== "string" || !existsSync(path)) throw new Error(`нет бинарника Electron (${path}): cd app && npx install-electron --no`);
  return (electronPath = path);
}

export const r2 = (x) => Math.round(x * 100) / 100;

export function cliArgs(argv = process.argv.slice(2)) {
  const opt = (name, def = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : def;
  };
  return { opt, has: (name) => argv.includes(`--${name}`) };
}

export function assertBuilt() {
  if (!existsSync(join(APP, "out", "main", "index.js")) || !existsSync(join(APP, "out", "renderer", "index.html"))) {
    console.error("нет app/out: выполните npm run build в app/");
    process.exit(2);
  }
  try {
    electronBinary(); // скачать до запуска сервера, а не посреди сценария
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}

/** Список проверок: каждая печатается сразу, итог — в report(). */
export function makeChecks() {
  const checks = [];
  const check = (name, ok, detail = "") => {
    checks.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
    return Boolean(ok);
  };
  return { checks, check };
}

/** Приложение из app/out в Electron: окно 1600×1000, пройденное знакомство, пустой каталог данных. */
export async function launchApp({ width = 1600, height = 1000 } = {}) {
  const home = mkdtempSync(join(tmpdir(), "maincraft-e2e-"));
  writeFileSync(join(home, "settings.json"), JSON.stringify({ onboarded: true, playerName: "Tester" }));
  const env = { ...process.env, MAINCRAFT_HOME: home };
  for (const k of ["NODE_OPTIONS", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[k];
  const app = await _electron.launch({ executablePath: electronBinary(), args: ["--no-sandbox", APP], env, cwd: APP, timeout: 60_000 });
  const mainLog = [];
  const errors = [];
  app.process().stdout?.on("data", (b) => mainLog.push(String(b)));
  app.process().stderr?.on("data", (b) => mainLog.push(String(b)));
  const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }));
  const win = await app.firstWindow();
  const onConsole = (where) => (m) => {
    if (m.type() === "error") errors.push(`[${where}] ${m.text()}`);
  };
  win.on("console", onConsole("renderer"));
  win.on("pageerror", (e) => errors.push(`[pageerror] ${e}`));
  win.on("worker", (w) => w.on("console", onConsole(`worker ${w.url().split("/").pop()}`)));
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const bw = BrowserWindow.getAllWindows()[0];
      bw.setSize(w, h);
      bw.center();
      bw.show();
      bw.focus();
    },
    [width, height]
  );
  await win.waitForSelector("nav.nav", { timeout: 30_000 });
  return {
    app,
    win,
    versions,
    errors,
    /** Необработанные ошибки JS главного процесса (шум GPU и Xvfb и предупреждения Chromium — не ошибки приложения). */
    mainErrors: () => mainLog.join("").split("\n").filter((l) => /Uncaught|Unhandled|TypeError|ReferenceError|SyntaxError|\[main\].*error/i.test(l)),
    async close() {
      await app.close().catch(() => {});
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** Помощники интерфейса: поля по подписи (Field), выбор в Select, атрибуты, снимки окна. */
export function ui(win, shotsDir = null) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const field = (label) => win.locator(".field", { has: win.locator(".field-label", { hasText: new RegExp(`^${esc(label)}$`) }) });
  return {
    field,
    nav: (label) => win.locator("nav.nav").getByRole("button", { name: label }).first().click(),
    input: (label) => field(label).locator("input").first(),
    setRange: (label, value) =>
      field(label)
        .locator('input[type="range"]')
        .evaluate((el, v) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(v));
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }, value),
    async choose(label, option) {
      await field(label).locator(".select-trigger").click();
      await win.getByRole("option", { name: option }).first().click();
    },
    attr: (sel, name) => win.evaluate(([s, n]) => document.querySelector(s)?.getAttribute(n) ?? null, [sel, name]),
    text: async (sel) => (await win.locator(sel).first().innerText().catch(() => "")).replace(/\s+/g, " ").trim(),
    async shot(name) {
      if (!shotsDir) return;
      mkdirSync(shotsDir, { recursive: true });
      await win.screenshot({ path: join(shotsDir, `${name}.png`) });
    },
  };
}

/** Подпись поля токена на странице «Стрим» → Live VPS (app/src/renderer/src/pages/Stream.tsx). */
export const TOKEN_FIELD = "Токен моста (роль operator)";

/**
 * Подключение к мосту через интерфейс «Стрим» → Live VPS: адрес, токен, «Подключиться». role — роль токена: после
 * сохранения подсказка поля показывает «· роль <role>», это и ждём (подсказка до сохранения роль не называет так).
 */
export async function connectLive(win, u, { url, token, role = "operator", timeoutMs = 15_000 }) {
  await u.nav("Стрим");
  await win.getByRole("radio", { name: "Live VPS" }).click();
  await u.field("Адрес моста").locator("input").fill(url);
  await u.field("Адрес моста").getByRole("button", { name: "Сохранить" }).click();
  await u.field(TOKEN_FIELD).locator("input").fill(token);
  await u.field(TOKEN_FIELD).getByRole("button", { name: "Сохранить" }).click();
  await win.waitForFunction((r) => [...document.querySelectorAll(".field-hint")].some((h) => h.textContent?.includes(`· роль ${r}`)), role, { timeout: 10_000 });
  // поле токена очищается после сохранения; токен не должен остаться ни в разметке, ни в значениях полей
  await win
    .waitForFunction((label) => {
      const f = [...document.querySelectorAll(".field")].find((x) => x.querySelector(".field-label")?.textContent === label);
      return f?.querySelector("input")?.value === "";
    }, TOKEN_FIELD, { timeout: 5_000 })
    .catch(() => {});
  const tokenLeft = await win.evaluate((t) => document.documentElement.outerHTML.includes(t) || [...document.querySelectorAll("input, textarea")].some((el) => el.value.includes(t)), token);
  await win.getByRole("button", { name: "Подключиться" }).click();
  let opened = true;
  try {
    await win.waitForFunction(() => document.querySelector(".live-meta")?.getAttribute("data-state") === "open", null, { timeout: timeoutMs });
  } catch {
    opened = false;
  }
  return { opened, tokenLeft, meta: await u.text(".live-meta") };
}

/** Отправить воздействие из формы «Команда серверу» и дождаться строки журнала с ответом сервера. */
export async function sendChaos(win, effect) {
  const before = await win.locator(".log-list li", { hasText: `control.chaos ${effect}:` }).count();
  await win.getByRole("button", { name: "Отправить на сервер" }).click();
  await win.waitForFunction(
    ([e, n]) => [...document.querySelectorAll(".log-list li")].filter((li) => li.textContent?.includes(`control.chaos ${e}:`)).length > n,
    [effect, before],
    { timeout: 15_000 }
  );
  const line = (await win.locator(".log-list li", { hasText: `control.chaos ${effect}:` }).first().innerText()).replace(/\s+/g, " ");
  return { ok: line.includes("исполнено"), line };
}

/**
 * Режим сервера из панели моста: кнопка «Включить SHOW MODE» / «Вернуть CLEAN RUN» → «Подтвердить: …».
 * Возвращает момент подтверждения и то, что показывает интерфейс (бейдж и data-server-mode); сверять с сервером —
 * в самом тесте (хаб или /health).
 */
export async function switchServerMode(win, target, { timeoutMs = 8_000 } = {}) {
  const label = target === "show" ? "SHOW MODE" : "CLEAN RUN";
  const bar = win.locator(".server-mode");
  await bar.getByRole("button", { name: target === "show" ? "Включить SHOW MODE" : "Вернуть CLEAN RUN" }).click();
  const at = Date.now();
  await bar.getByRole("button", { name: `Подтвердить: ${label}` }).click();
  await win.waitForFunction((m) => document.querySelector(".server-mode")?.getAttribute("data-server-mode") === m, target, { timeout: timeoutMs }).catch(() => {});
  const shown = await serverModeShown(win);
  return { at, ...shown, ok: shown.attr === target && shown.badge === label };
}

/** Что панель моста показывает о режиме сервера сейчас. */
export async function serverModeShown(win) {
  return win.evaluate(() => ({
    attr: document.querySelector(".server-mode")?.getAttribute("data-server-mode") ?? null,
    badge: (document.querySelector(".server-mode .badge")?.textContent ?? "").replace(/\s+/g, " ").trim(),
    note: (document.querySelector(".server-mode-note")?.textContent ?? "").replace(/\s+/g, " ").trim(),
  }));
}

/** Итог: печать, JSON-отчёт, код выхода. */
export function finish({ checks, check, report, launched, aborted, jsonOut }) {
  if (launched) {
    report.consoleErrors = launched.errors;
    report.mainErrors = launched.mainErrors();
    check("консоль рендерера и воркеров без ошибок", launched.errors.length === 0, launched.errors.slice(0, 5).join(" | "));
    check("главный процесс без необработанных ошибок", report.mainErrors.length === 0, report.mainErrors.slice(0, 3).join(" | "));
  }
  if (aborted) checks.push({ name: "сценарий выполнен до конца", ok: false, detail: String(aborted?.message ?? aborted).split("\n")[0] });
  const bad = checks.filter((c) => !c.ok);
  report.checks = checks;
  report.passed = checks.length - bad.length;
  report.failed = bad.length;
  console.log(`\nИтог: ${report.passed}/${checks.length} проверок${bad.length ? `, провалено: ${bad.map((c) => c.name).join("; ")}` : ""}`);
  if (jsonOut) {
    mkdirSync(dirname(resolve(jsonOut)), { recursive: true });
    writeFileSync(resolve(jsonOut), JSON.stringify(report, null, 2) + "\n");
  }
  return bad.length === 0 && !aborted ? 0 : 1;
}
