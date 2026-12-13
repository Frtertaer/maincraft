/**
 * Сквозная проверка веб-панели против живых сервисов. Страница — настоящий index.html в DOM jsdom, код панели —
 * настоящий panel.js, запросы — настоящий fetch к сервису (браузерный движок и CSS тут не проверяются).
 *   A. Rust-сервис (бинарник maincraft-show) + мост плагина на Node: вход, права app и operator, режим CLEAN ↔ SHOW,
 *      статус и телеметрия, воздействие, выдача и отзыв адреса оверлея, токен не в адресе и не на диске.
 *   B. Node-сервис с очередью донатов: история донатов, текст зрителей не исполняется как HTML.
 *   D. Rust-сервис с ИИ-Директором: блок Директора, права app/operator, настройки, пауза, перезапуск, ключ модели не
 *      попадает на страницу.
 *
 *   cd rust && cargo build --release && cd ..
 *   npm i --prefix /tmp/panel-tools jsdom@26
 *   JSDOM_MODULE=/tmp/panel-tools/node_modules/jsdom/lib/api.js node --test modules/web-panel/test/panel.e2e.mjs
 *
 * В npm test не входит (имя не *.test.mjs): ему нужны jsdom и собранный Rust.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startBridgeServer, issueToken } from "../../bridge/src/server.js";
import { startShowService, configFromEnv } from "../../show-service/src/index.js";
import { spawnRust, runRust } from "../../../rust/show-service/compat/spawn.mjs";
import { fakePaper } from "../../../rust/show-service/compat/fake-paper.mjs";

const { JSDOM } = await import(process.env.JSDOM_MODULE ?? "jsdom");

const here = dirname(fileURLToPath(import.meta.url));
const PANEL_DIR = join(here, "..");
const BRIDGE_SECRET = "panel-e2e-bridge-secret-0123456789-abcdefgh";
const API_SECRET = "panel-e2e-api-secret-0123456789-abcdefghijk";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exp = () => Math.floor(Date.now() / 1000) + 600;

async function until(fn, ms = 8000, what = "условие") {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${what}`);
    await sleep(25);
  }
}

async function fakePlugin() {
  const executed = [];
  const srv = await startBridgeServer({
    secret: BRIDGE_SECRET,
    controls: {
      "control.chaos": (d) => {
        executed.push(d);
        srv.hub.publish("chaos.event", { id: d.requestId, source: d.source, effect: d.effect, viewer: d.params?.donor ?? null, status: "executed", reason: null, ...(d.params?.text ? { text: d.params.text } : {}) });
        return { ok: true, target: "zombie" };
      },
    },
  });
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    srv.hub.tick = tick;
    srv.hub.world([
      { id: 7, type: "player", x: 0, y: 64, z: 0, yaw: 0, hp: 18, maxHp: 20, flags: 0 },
      { id: 101, type: "zombie", x: 4, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 16 },
    ]);
    if (tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 18, maxHealth: 20, food: 17, inventory: [], curses: [] });
    if (tick % 20 === 0)
      srv.hub.publish("telemetry.server", { tps: 19.9, mspt: { p50: 1.9, p95: 2.4, p99: 3.1 }, players: 1, entities: 2, mode: srv.hub.mode, donations: { triggerGameplay: true, showTextInWorld: true } });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return { srv, executed, close: async () => (clearInterval(timer), await srv.close()) };
}

let runs = 0;
/**
 * Панель «в браузере»: DOM из index.html по адресу сервиса, глобальные window/document/storage, затем panel.js
 * (каждый раз новый экземпляр модуля). Консольные ошибки jsdom собираются.
 */
async function openPanel(pageUrl) {
  const html = readFileSync(join(PANEL_DIR, "index.html"), "utf8");
  const errors = [];
  const { VirtualConsole } = await import(process.env.JSDOM_MODULE ?? "jsdom");
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => {
    if (!/form submission|navigation/i.test(String(e?.message))) errors.push(String(e?.message ?? e));
  });
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(html, { url: pageUrl, pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  for (const k of ["window", "document", "location", "history", "sessionStorage", "localStorage"]) {
    Object.defineProperty(globalThis, k, { value: k === "window" ? w : w[k], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, "navigator", { value: w.navigator, configurable: true, writable: true });
  await import(pathToFileURL(join(PANEL_DIR, "panel.js")).href + `?run=${++runs}`);
  const $ = (id) => w.document.getElementById(id);
  const text = (id) => $(id).textContent;
  const page = {
    w,
    $,
    text,
    errors,
    shown: (id) => !$(id).hidden,
    async login(token, { base = "", remember = false } = {}) {
      await until(() => page.shown("login"), 5000, "экран входа");
      $("login-token").value = token;
      $("login-base").value = base;
      $("login-remember").checked = remember;
      $("login-submit").click();
      await until(() => page.shown("app") || text("login-error"), 5000, "вход");
      if (!page.shown("app")) throw new Error(`вход не удался: ${text("login-error")}`);
    },
    click: (sel) => w.document.querySelector(sel).click(),
    close: () => {
      if (page.shown("app")) $("logout").click();
      w.close();
    },
  };
  return page;
}

test("A. Rust-сервис: режим, статус, воздействие, адреса оверлея, права и хранение токена", async () => {
  const dir = mkdtempSync(join(tmpdir(), "panel-e2e-"));
  const keysFile = join(dir, "overlay-keys");
  const plugin = await fakePlugin();
  const svc = await spawnRust({
    SHOW_API_SECRET: API_SECRET,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    SHOW_OVERLAY_KEYS_FILE: keysFile,
    SHOW_OVERLAY_KEYS_MANAGE: "1",
  });
  const t0 = Date.now();
  let page;
  try {
    const app = issueToken(API_SECRET, { role: "app", exp: exp(), sub: "site" });
    const opRun = await runRust(["token", "--role", "operator", "--ttl", "1h", "--sub", "panel"], { SHOW_API_SECRET: API_SECRET });
    assert.equal(opRun.code, 0, opRun.err);
    const operator = opRun.out.trim();
    await svc.ready(app);

    // REST: /whoami, права на ключи, /panel, страница панели отдаётся статикой
    const get = (path, token) => fetch(svc.httpUrl + "/api/v1" + path, { headers: { authorization: `Bearer ${token}` } }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const wa = await get("/whoami", app);
    assert.equal(wa.status, 200);
    assert.deepEqual([wa.body.role, wa.body.can.mode, wa.body.can.chaos, wa.body.can.overlayKeys], ["app", false, true, false]);
    const wo = await get("/whoami", operator);
    assert.deepEqual([wo.body.role, wo.body.sub, wo.body.can.mode, wo.body.can.overlayKeysManage], ["operator", "panel", true, true]);
    assert.equal((await get("/overlay-keys", app)).status, 403);
    assert.equal((await get("/whoami", "garbage.token")).status, 401);
    const redir = await fetch(svc.httpUrl + "/panel?token=x", { redirect: "manual" });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get("location"), "/m/web-panel/index.html", "токен из адреса /panel не переносится");
    for (const f of ["index.html", "panel.js", "lib.js", "panel.css"]) {
      const r = await fetch(`${svc.httpUrl}/m/web-panel/${f}`);
      assert.equal(r.status, 200, f);
      assert.equal(await r.text(), readFileSync(join(PANEL_DIR, f), "utf8"), f);
    }
    assert.equal((await fetch(`${svc.httpUrl}/m/web-panel/test/lib.test.mjs`)).status, 403, "тесты не раздаются");

    // токен в адресе панели убирается; токен app не переключает режим и не видит ключи
    page = await openPanel(svc.httpUrl + "/m/web-panel/index.html?token=" + encodeURIComponent(app));
    assert.ok(!page.w.location.href.includes("token="), "токен убран из адреса");
    await page.login(app, { base: svc.httpUrl });
    await until(() => page.text("mode-big") === "CLEAN RUN", 5000, "режим CLEAN RUN");
    assert.equal(page.$("mode-buttons").querySelector('[data-target="show"]').disabled, true);
    assert.match(page.text("mode-note"), /только токен владельца/);
    await until(() => /только токен владельца/.test(page.text("ovl-note")), 5000, "подсказка по ключам");
    assert.equal(page.$("chaos-send").disabled, true, "в CLEAN RUN воздействия выключены");
    page.$("logout").click();
    assert.ok(page.shown("login"));

    // владелец; «запомнить» выключено — токен только в sessionStorage вкладки
    await page.login(operator, { base: svc.httpUrl });
    assert.equal(page.w.localStorage.getItem("maincraft-panel"), null);
    assert.ok(page.w.sessionStorage.getItem("maincraft-panel").includes(operator));
    assert.ok(!page.w.location.href.includes(operator));
    await until(() => page.$("link").dataset.state === "open", 5000, "связь с Paper");
    await until(() => /19,9/.test(page.text("status-list")), 5000, "TPS в статусе");
    const status = page.text("status-list");
    assert.match(status, /maincraft-show 0\.1\.0 \(rust\)/);
    assert.match(status, /Streamer/);
    assert.match(status, /1,9 \/ 2,4 \/ 3,1 мс/);
    await until(() => page.shown("don-off"), 3000, "заметка о донатах");
    assert.match(page.text("don-off"), /Node-сервис/);
    assert.match(page.text("who"), /владелец \(operator\) · panel/);

    // CLEAN → SHOW с подтверждением
    page.click('.mode-btn[data-target="show"]');
    assert.ok(page.shown("mode-confirm"));
    assert.match(page.text("mode-confirm-text"), /SHOW MODE/);
    assert.equal(await svc.mode(), "clean", "без подтверждения режим не меняется");
    page.$("mode-yes").click();
    await until(() => page.text("mode-big") === "SHOW MODE", 5000, "SHOW MODE в панели");
    assert.equal(await svc.mode(), "show");
    assert.equal(page.text("mode-badge"), "SHOW MODE");

    // воздействие уходит плагину, событие видно в ленте
    await until(() => !page.$("chaos-send").disabled, 3000, "кнопка воздействия");
    page.$("chaos-effect").value = "taunt";
    page.$("chaos-text").value = "держись, бот";
    page.$("chaos-send").click();
    await until(() => /отправлено/.test(page.text("toast")), 5000, "ответ на воздействие");
    assert.ok(plugin.executed.some((d) => d.effect === "taunt" && d.params.text === "держись, бот" && d.source === "site"));
    await until(() => /Насмешка: исполнено/.test(page.text("ev-list")), 5000, "воздействие в ленте");

    // адрес оверлея: выдать, проверить, отозвать
    await until(() => page.shown("ovl-form"), 5000, "форма ключей");
    page.$("ovl-name").value = "obs";
    page.click("#ovl-form button[type=submit]");
    await until(() => page.shown("ovl-new"), 5000, "новый адрес");
    const url = new URL(page.$("ovl-url").value);
    assert.equal(url.origin + url.pathname, svc.httpUrl + "/overlay");
    const key = url.searchParams.get("token");
    assert.match(key, /^ovk_/);
    assert.ok(!readFileSync(keysFile, "utf8").includes(key), "в файле только хеш");
    assert.equal((await get("/state", key)).status, 200, "ключ читает");
    assert.equal((await fetch(url, { redirect: "manual" })).status, 302, "адрес для OBS ведёт на оверлей");
    await until(() => /obs/.test(page.text("ovl-list")), 5000, "ключ в списке");
    page.$("ovl-hide").click();
    assert.equal(page.$("ovl-url").value, "", "адрес стёрт со страницы");
    const revoke = page.w.document.querySelector('#ovl-list button[data-name="obs"]');
    revoke.click();
    assert.equal(revoke.textContent, "Точно отозвать?");
    assert.equal((await get("/state", key)).status, 200, "первое нажатие только спрашивает");
    revoke.click();
    await until(() => /Ключей нет/.test(page.text("ovl-list")), 5000, "ключ отозван");
    assert.equal((await get("/state", key)).status, 401, "после отзыва ключ не работает");

    // обратно в CLEAN RUN: воздействия выключаются
    page.click('.mode-btn[data-target="clean"]');
    page.$("mode-yes").click();
    await until(() => page.text("mode-big") === "CLEAN RUN", 5000, "CLEAN RUN").catch((e) => {
      throw new Error(`${e.message}; toast=${page.text("toast")}; note=${page.text("mode-note")}; confirm=${page.shown("mode-confirm")}`);
    });
    await until(() => page.$("chaos-send").disabled, 3000, "воздействия выключены");
    await until(() => /Режим: CLEAN RUN/.test(page.text("ev-list")), 5000, "смена режима в ленте");

    // обрыв плагина виден в шапке
    await plugin.close();
    await until(() => page.$("link").dataset.state === "down", 8000, "обрыв связи в шапке");
    assert.match(page.text("link-text"), /Paper: (переподключается|подключается)/);

    // «запомнить на устройстве» и выход
    page.$("logout").click();
    await page.login(operator, { base: svc.httpUrl, remember: true });
    assert.ok(page.w.localStorage.getItem("maincraft-panel"));
    page.$("logout").click();
    assert.equal(page.w.localStorage.getItem("maincraft-panel"), null, "выход стирает сохранённый вход");
    assert.equal(page.w.sessionStorage.getItem("maincraft-panel"), null);

    assert.deepEqual(page.errors, [], "без ошибок в консоли");
    console.log(`# A: ${Date.now() - t0} мс`);
  } finally {
    page?.close();
    await svc.close();
    await plugin.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A2. отозванный вход возвращает на экран входа; чужой токен не пускает", async () => {
  const dir = mkdtempSync(join(tmpdir(), "panel-e2e-"));
  const keysFile = join(dir, "overlay-keys");
  const plugin = await fakePlugin();
  const svc = await spawnRust({ SHOW_API_SECRET: API_SECRET, MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET, SHOW_BRIDGE_URL: plugin.srv.url, SHOW_OVERLAY_KEYS_FILE: keysFile });
  let page;
  try {
    const k = await runRust(["overlay-key", "--name", "viewer", "--file", keysFile], {});
    assert.equal(k.code, 0, k.err);
    const key = k.out.trim();
    await sleep(1100); // сервис перечитывает файл ключей не чаще раза в секунду
    page = await openPanel(svc.httpUrl + "/m/web-panel/index.html");
    await page.login(key, { base: svc.httpUrl });
    assert.match(page.text("who"), /оверлей \(только чтение\)/);
    await until(() => page.text("mode-big") === "CLEAN RUN", 5000, "режим");
    assert.equal(page.$("chaos-send").disabled, true);
    writeFileSync(keysFile, "# отозвано\n");
    await until(() => page.shown("login"), 8000, "выход после отзыва");
    assert.match(page.text("login-error"), /Сессия закончилась/);
    assert.equal(page.w.sessionStorage.getItem("maincraft-panel"), null);
    page.$("login-token").value = issueToken("другой-секрет-0123456789-abcdefghijklmnop", { role: "app", exp: exp() });
    page.$("login-base").value = svc.httpUrl;
    page.$("login-submit").click();
    await until(() => page.text("login-error").includes("не подходит"), 5000, "отказ чужому токену");
    page.$("login-base").value = "javascript:alert(1)";
    page.$("login-submit").click();
    await until(() => /только http/.test(page.text("login-error")), 2000, "отказ странному адресу");
    assert.deepEqual(page.errors, []);
  } finally {
    page?.close();
    await svc.close();
    await plugin.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("B. Node-сервис с донатами: история донатов и очередь; текст зрителя не становится разметкой", async () => {
  const plugin = await fakePlugin();
  const cfg = configFromEnv({
    SHOW_API_SECRET: API_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_HTTP_PORT: "0",
    SHOW_DONATIONS: "1",
    SHOW_DONATIONS_TRIGGER_GAMEPLAY: "1",
    SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: "1",
    SHOW_DONATIONS_WEBHOOK_SECRET: "panel-e2e-hook-secret-0123456789-abcdefghij",
    SHOW_DONATIONS_EMULATOR: "1",
  });
  const service = await startShowService(cfg);
  let page;
  try {
    const app = issueToken(API_SECRET, { role: "app", exp: exp(), sub: "panel" });
    const op = issueToken(API_SECRET, { role: "operator", exp: exp(), sub: "owner" });
    const post = (path, body, token = app) => fetch(`${service.httpUrl}/api/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
    await until(() => service.upstream.open, 5000, "связь Node-сервиса с плагином");
    assert.equal((await post("/mode", { mode: "show" })).ok, false, "app режим не меняет");
    assert.equal((await post("/mode", { mode: "show" }, op)).ok, true);
    await until(() => service.donations.pluginFlags()?.triggerGameplay === true, 5000, "флаги плагина");
    assert.equal((await post("/donations/emulate", { user: "Вася", amount: 100, message: "!насмешка привет" })).ok, true);
    await sleep(600);
    assert.equal((await post("/donations/emulate", { user: "<img src=x onerror=alert(1)>", amount: 300, message: "<script>alert(1)</script> спасибо" })).ok, true);

    page = await openPanel(service.httpUrl + "/m/web-panel/index.html");
    await page.login(app, { base: service.httpUrl });
    await until(() => page.$("don-table").tBodies[0].rows.length >= 2, 8000, "две строки донатов");
    await until(() => page.shown("don-on"), 5000, "состояние очереди");
    const table = page.text("don-table");
    assert.match(table, /Вася/);
    assert.match(table, /100 ₽/);
    assert.equal(page.$("don-table").querySelectorAll("img, script").length, 0, "разметка зрителя не вставлена");
    assert.match(page.text("don-stats"), /Получено/);
    assert.match(page.text("status-list"), /\(node\)/);
    assert.match(page.text("ovl-note"), /не выдаёт адреса из панели/);
    assert.deepEqual(page.errors, []);
  } finally {
    page?.close();
    await service.close();
    await plugin.close();
  }
});

test("D. Rust-сервис с Директором: статус, настройки, пауза и перезапуск из панели; ключа модели на странице нет", { timeout: 120_000 }, async () => {
  const LLM_KEY = "sk-panel-e2e-NEVER-ON-PAGE-0123456789";
  const plugin = await fakePaper({ secret: BRIDGE_SECRET });
  const svc = await spawnRust({
    SHOW_API_SECRET: API_SECRET,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    SHOW_DIRECTOR: "1",
    SHOW_DIRECTOR_SEED: "panel-e2e",
    SHOW_DIRECTOR_STRESS: "4",
    SHOW_DIRECTOR_MAX_ALIVE: "12",
    CE_LLM_PROVIDER: "ollama",
    CE_LLM_MODEL: "panel-e2e",
    CE_LLM_BASE_URL: "http://127.0.0.1:9",
    CE_LLM_KEY_ENV: "PANEL_E2E_LLM_KEY",
    PANEL_E2E_LLM_KEY: LLM_KEY,
  });
  const app = issueToken(API_SECRET, { role: "app", exp: exp(), sub: "site" });
  const operator = issueToken(API_SECRET, { role: "operator", exp: exp(), sub: "panel" });
  let page;
  const input = (id, value) => {
    page.$(id).value = value;
    page.$(id).dispatchEvent(new page.w.Event("input", { bubbles: true }));
  };
  try {
    await svc.ready(app);
    page = await openPanel(svc.httpUrl + "/m/web-panel/index.html");

    // app: состояние видно, настройки — нет
    await page.login(app, { base: svc.httpUrl });
    await until(() => page.shown("dir-on") && /работает, pid \d+/.test(page.text("dir-status")), 10_000, "блок Директора");
    assert.match(page.text("dir-status"), /ждёт SHOW MODE/);
    assert.match(page.text("dir-status"), /Реплики.*ollama/);
    assert.ok(!page.shown("dir-form"), "app не видит настроек");
    assert.match(page.text("dir-note"), /только токен владельца/);
    await until(() => /помощник запущен/.test(page.text("dir-recent")), 5000, "последние действия");
    page.$("logout").click();

    // operator: форма с настройками из сервиса
    await page.login(operator, { base: svc.httpUrl });
    await until(() => page.shown("dir-form") && page.$("dir-maxAlive").value === "12", 10_000, "форма Директора");
    assert.equal(page.$("dir-stressMobs").value, "4");
    assert.equal(page.$("dir-labels").checked, false);
    assert.equal(page.text("dir-changed"), "Как в конфиге сервиса.");
    assert.ok(page.$("dir-reset").hidden, "нечего возвращать — кнопки нет");

    // SHOW MODE: сцена идёт
    page.click('.mode-btn[data-target="show"]');
    page.$("mode-yes").click();
    await until(() => /идёт \(SHOW MODE\)/.test(page.text("dir-status")), 15_000, "сцена в панели");
    await until(() => plugin.st.spawned >= 4, 15_000, "мобы Директора");

    // неверное значение — подсказка, запроса нет
    input("dir-maxAlive", "0");
    page.$("dir-apply").click();
    await until(() => /Мобов одновременно: целое от 1 до 64/.test(page.text("toast")), 3000, "проверка формы");

    // меньше мобов и подписи
    input("dir-maxAlive", "3");
    input("dir-stressMobs", "3");
    page.$("dir-labels").checked = true;
    page.$("dir-apply").click();
    await until(() => /применены/.test(page.text("toast")), 5000, "настройки применены");
    await until(() => /Отличается от конфига: подписи, стресс, мобов/.test(page.text("dir-changed")), 5000, "что изменено");
    await until(() => /из 3/.test(page.text("dir-status")), 10_000, "мобов из 3");
    await until(() => plugin.st.mobs.size > 0 && plugin.st.mobs.size <= 3, 15_000, `не больше 3 мобов (сейчас ${plugin.st.mobs.size})`);
    assert.ok(!page.$("dir-reset").hidden);
    await until(() => /оператор panel/.test(page.text("dir-recent")), 5000, "решение оператора в последних действиях");

    // пауза — со вторым нажатием; мобы уходят
    await sleep(600);
    page.$("dir-pause").click();
    assert.match(page.text("dir-pause"), /Точно\? Мобы Директора исчезнут/);
    assert.equal(plugin.st.mobs.size > 0, true, "без подтверждения пауза не ставится");
    page.$("dir-pause").click();
    await until(() => /на паузе/.test(page.text("dir-status")), 8000, "пауза в панели");
    await until(() => plugin.st.mobs.size === 0, 8000, "мобы убраны");
    await until(() => page.text("dir-pause") === "Снять с паузы", 3000, "кнопка снятия паузы");

    // перезапуск помощника
    const starts = (await fetch(`${svc.httpUrl}/api/v1/director`, { headers: { authorization: `Bearer ${operator}` } }).then((r) => r.json())).process.starts;
    await sleep(600);
    page.$("dir-restart").click();
    page.$("dir-restart").click();
    await until(() => /перезапущен/.test(page.text("toast")), 5000, "перезапуск");
    await until(() => new RegExp(`Перезапусков${starts}`).test(page.text("dir-status")), 10_000, "счётчик перезапусков");

    // снять паузу и вернуть как в конфиге
    await sleep(600);
    page.$("dir-pause").click();
    await until(() => /снова работает/.test(page.text("toast")), 5000, "снята пауза");
    await sleep(600);
    page.$("dir-reset").click();
    page.$("dir-reset").click();
    await until(() => page.text("dir-changed") === "Как в конфиге сервиса.", 8000, "как в конфиге");
    await until(() => page.$("dir-maxAlive").value === "12", 5000, "форма обновилась");

    // ключ и адрес модели не попали ни на страницу, ни в хранилище
    const html = page.w.document.documentElement.outerHTML;
    assert.ok(!html.includes(LLM_KEY) && !html.includes("PANEL_E2E_LLM_KEY") && !html.includes("127.0.0.1:9<"), "ключ модели на странице");
    assert.ok(!JSON.stringify({ ...page.w.sessionStorage }).includes(LLM_KEY));
    assert.deepEqual(page.errors, []);
  } finally {
    page?.close();
    await svc.close().catch(() => {});
    await plugin.close();
  }
});
