#!/usr/bin/env node
/**
 * Сквозная проверка M5 в настоящем Electron: собранное приложение (app/out) под Playwright _electron.
 * В облаке без дисплея — под Xvfb:
 *
 *   (cd app && npm run build) && xvfb-run -a node scripts/e2e/app-electron.mjs [--json out.json] [--shots dir] [--fps-seconds 6]
 *
 * Шаги (каждый — проверка; любой провал → код выхода 1):
 *  1. Стрим, песочница ×8: радар рисует сущности, время стрима идёт в 8 раз быстрее; кадры по rAF за N секунд
 *     (≥ 55 к/с, P99 интервала ≤ 33.3 мс) и та же частота на плашке кадра приложения; ручной донат доходит до ленты.
 *  2. Директор: угроза и её график, адаптация, карточки личностей Системы A из той же песочницы.
 *  3. Варден: бой весами модуля на val0 до конца — победа за то же время, что у CLI (runEpisode);
 *     обучение CEM 1 × 4 × 2 и проверка обученных весов против весов модуля на 4 сидах val.
 *  4. Live VPS: сервер моста из modules/bridge с потоком как у плагина Paper; токен роли app выпускается здесь же
 *     со случайным секретом; адрес и токен вводятся через интерфейс; соединение open, радар показывает мир сервера,
 *     сервер стартует в CLEAN RUN (бейдж, отправка выключена), SHOW MODE включается из интерфейса в два шага;
 *     control.chaos доходит до сервера с очищенными параметрами и возвращается с ack; отказ сервера виден в журнале;
 *     возврат в CLEAN RUN из интерфейса — хаб в clean, отправка снова выключена.
 *  5. Ни одной ошибки консоли рендерера и воркеров, ни одной необработанной ошибки главного процесса.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { startBridgeServer, issueToken } from "../../modules/bridge/src/server.js";
import { summarize } from "../../modules/core/src/stats.js";
import { runEpisode } from "../../modules/warden-killer/src/sim.js";
import { controllerFactory } from "../../modules/warden-killer/src/controller.js";
import { parseWeights } from "../../modules/warden-killer/src/weights-format.js";
import { TPS } from "../../modules/warden-killer/src/mechanics.js";
import { ROOT, r2, cliArgs, assertBuilt, makeChecks, launchApp, ui, connectLive, switchServerMode, serverModeShown, finish } from "./electron-harness.mjs";

const { opt } = cliArgs();
const JSON_OUT = opt("json");
const SHOTS = opt("shots");
const FPS_SECONDS = Number(opt("fps-seconds", "6"));
const { checks, check } = makeChecks();
assertBuilt();

// ---------- Live: сервер моста с потоком как у плагина Paper ----------
const SECRET = randomBytes(32).toString("hex"); // только на время прогона
const executed = [];
let refuseNext = false;
const srv = await startBridgeServer({
  secret: SECRET,
  controls: {
    "control.chaos": (d) => {
      executed.push(d);
      if (refuseNext) {
        refuseNext = false;
        srv.hub.publish("chaos.event", { id: `e2e-${executed.length}`, source: d.source, effect: d.effect, amount: d.amount ?? null, viewer: d.params?.donor ?? null, status: "failed", reason: "cooldown", target: null });
        return { ok: false, reason: "cooldown" };
      }
      const target = { type: d.params?.kind ?? "zombie", name: d.params?.name ?? null };
      srv.hub.publish("chaos.event", { id: `e2e-${executed.length}`, source: d.source, effect: d.effect, amount: d.amount ?? null, viewer: d.params?.donor ?? null, status: "executed", reason: null, target });
      return { ok: true, target: target.name ?? target.type };
    },
  },
});
const MOBS = 24;
let tick = 0;
const liveTimer = setInterval(() => {
  tick++;
  srv.hub.tick = tick;
  const ents = [{ id: 7, type: "player", x: Math.sin(tick / 40) * 4, y: 64, z: Math.cos(tick / 40) * 4, yaw: (tick * 3) % 360, hp: 18, maxHp: 20, flags: 0 }];
  for (let i = 0; i < MOBS; i++) {
    const a = (i / MOBS) * Math.PI * 2 + tick / 120;
    const r = 6 + (i % 5) * 3;
    ents.push({ id: 100 + i, type: ["zombie", "skeleton", "spider", "creeper"][i % 4], x: Math.cos(a) * r, y: 64, z: Math.sin(a) * r, yaw: (a * 180) / Math.PI, hp: 20, maxHp: 20, flags: i === 3 ? 1 : 0 });
  }
  ents.push({ id: 55, type: "warden", x: 14, y: 64, z: -3 + Math.sin(tick / 30) * 2, yaw: 90, hp: 500, maxHp: 500, flags: 0 });
  srv.hub.world(ents);
  if (tick % 10 === 0)
    srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 18, maxHealth: 20, food: 17, dimension: "overworld", inventory: [{ name: "cobblestone", count: 64 }, { name: "bread", count: 5 }], curses: [] });
  if (tick % 5 === 0) srv.hub.publish("warden.state", { present: true, id: 55, anger: 40 + (tick % 40), angerLevel: "agitated", pose: "sniff", dist: 12.5, hunting: false });
  if (tick % 20 === 0) srv.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1.1, p95: 2.2, p99: 3.4 }, bridgeMs: { p50: 0.1, p95: 0.2, p99: 0.3 }, players: 1, entities: MOBS + 2, clients: srv.hub.clients.size, streamer: "Streamer" });
  srv.hub.flush();
  srv.hub.sweep();
}, 50);
// консоль владельца: смена режима — только у роли operator
const appToken = issueToken(SECRET, { role: "operator", exp: Math.floor(Date.now() / 1000) + 3600 });

// ---------- эталон боя для шага 3 ----------
const shippedParams = parseWeights(JSON.parse(readFileSync(join(ROOT, "modules", "warden-killer", "weights", "warden-tactics.json"), "utf8"))).params;
const ref = runEpisode({ seed: "val0", makeController: controllerFactory(shippedParams) });
const refKillSec = ref.outcome === "win" ? +(ref.killTick / TPS).toFixed(1) : null;

// ---------- приложение ----------
const report = { startedAt: new Date().toISOString(), electron: null, chromium: null, fps: null, frameHud: null, stream: null, director: null, warden: null, live: null };
let launched = null;

async function main() {
  launched = await launchApp();
  const { win } = launched;
  report.electron = launched.versions.electron;
  report.chromium = launched.versions.chrome;
  const u = ui(win, SHOTS);
  const { nav, field, input, setRange, attr, shot } = u;

  // ---------- 1. Стрим: песочница ×8 ----------
  await nav("Стрим");
  await win.getByRole("radio", { name: "Песочница" }).click();
  await field("Скорость игры").getByRole("radio", { name: "×8" }).click();
  await win.getByRole("button", { name: "Запустить песочницу" }).click();
  await win.waitForFunction(() => document.querySelector(".live-meta")?.getAttribute("data-run") === "running", null, { timeout: 20_000 });
  await win.waitForFunction(() => Number(document.querySelector("canvas.radar")?.dataset.count ?? 0) > 0, null, { timeout: 20_000 });
  await win.waitForTimeout(1500); // прогрев: ленты заполнились, JIT
  const tick0 = Number(await attr(".live-meta", "data-tick"));
  const t0 = Date.now();
  const frames = await win.evaluate(
    (ms) =>
      new Promise((res) => {
        const iv = [];
        const long = [];
        let po = null;
        try {
          po = new PerformanceObserver((l) => {
            for (const e of l.getEntries()) long.push(e.duration);
          });
          po.observe({ type: "longtask", buffered: false });
        } catch {
          /* нет longtask API */
        }
        let last = null;
        let start = null;
        let radarMax = 0;
        const radar = document.querySelector("canvas.radar");
        const loop = (ts) => {
          if (start === null) start = ts;
          if (last !== null) iv.push(ts - last);
          last = ts;
          radarMax = Math.max(radarMax, Number(radar?.dataset.count ?? 0));
          if (ts - start < ms) requestAnimationFrame(loop);
          else {
            po?.disconnect();
            res({ iv, long, radarMax });
          }
        };
        requestAnimationFrame(loop);
      }),
    FPS_SECONDS * 1000
  );
  const wall = (Date.now() - t0) / 1000;
  const tick1 = Number(await attr(".live-meta", "data-tick"));
  const s = summarize(frames.iv);
  const fps = (frames.iv.length * 1000) / frames.iv.reduce((a, b) => a + b, 0);
  report.fps = {
    scenario: "Стрим: песочница ×8, радар, ленты",
    seconds: FPS_SECONDS,
    frames: frames.iv.length,
    fps: r2(fps),
    intervalMs: { p50: r2(s.p50), p95: r2(s.p95), p99: r2(s.p99), max: r2(s.max) },
    over33: frames.iv.filter((x) => x > 1000 / 30).length,
    longTasks: { count: frames.long.length, maxMs: r2(Math.max(0, ...frames.long)) },
  };
  report.frameHud = { fps: await attr(".frame-hud", "data-fps"), p99: await attr(".frame-hud", "data-p99"), freezes: await attr(".frame-hud", "data-freezes") };
  const ticksPerSec = (tick1 - tick0) / wall;
  report.stream = { ticksPerSec: r2(ticksPerSec), radarMax: frames.radarMax, orders: Number(await attr(".orders", "data-count")), donations: Number(await attr(".donations", "data-count")) };
  check("песочница идёт ×8 (≈160 тиков/с)", ticksPerSec > 160 * 0.7 && ticksPerSec < 160 * 1.15, `${r2(ticksPerSec)} тиков/с`);
  // волны мобов: между ними рядом только бот, поэтому — максимум за окно замера
  check("радар рисует сущности песочницы", report.stream.radarMax > 1, `до ${report.stream.radarMax} на радаре за ${FPS_SECONDS} с`);
  check("60 FPS: средняя частота ≥ 55 к/с", fps >= 55, `${r2(fps)} к/с за ${FPS_SECONDS} с`);
  check("60 FPS: P99 интервала ≤ 33.3 мс", s.p99 <= 1000 / 30, `P50 ${r2(s.p50)} / P99 ${r2(s.p99)} / max ${r2(s.max)} мс`);
  check("плашка кадра приложения видит ту же частоту", Math.abs(Number(report.frameHud.fps) - fps) < 6, `плашка ${report.frameHud.fps} к/с, P99 ${report.frameHud.p99} мс`);
  await shot("stream-sandbox");

  // ручной донат
  const viewer = `E2E-${randomBytes(2).toString("hex")}`;
  await input("Зритель").fill(viewer);
  await input("Сумма, ₽").fill("777");
  await input("Сообщение").fill("!насмешка проверка связи");
  await win.getByRole("button", { name: "Отправить донат" }).click();
  let donated = true;
  try {
    await win.locator(".donations li", { hasText: viewer }).first().waitFor({ timeout: 15_000 });
  } catch {
    donated = false;
  }
  const donationText = donated ? (await win.locator(".donations li", { hasText: viewer }).first().innerText()).replace(/\s+/g, " ") : "";
  check("ручной донат дошёл до ленты донатов", donated && donationText.includes("777"), donationText);
  let order = "";
  try {
    await win.locator(".orders li", { hasText: viewer }).first().waitFor({ timeout: 10_000 });
    order = (await win.locator(".orders li", { hasText: viewer }).first().innerText()).replace(/\s+/g, " ");
  } catch {
    /* режиссёр мог отложить: это не ошибка */
  }
  report.stream.donation = donationText;
  report.stream.donationOrder = order || null;

  // ---------- 2. Директор ----------
  await nav("Директор");
  await win.waitForFunction(() => Number(document.querySelector(".persona-grid")?.dataset.count ?? 0) > 0, null, { timeout: 20_000 });
  await win.waitForTimeout(1500);
  report.director = await win.evaluate(() => ({
    personas: document.querySelectorAll(".persona").length,
    menace: document.querySelector("[data-menace]")?.getAttribute("data-menace") ?? null,
    chartPoints: (document.querySelector(".menace-line")?.getAttribute("points") ?? "").trim().split(/\s+/).filter(Boolean).length,
    adapt: Number(document.querySelector(".log-list")?.getAttribute("data-count") ?? 0),
    focus: document.querySelector(".persona.is-focus header strong")?.textContent ?? null,
    thought: document.querySelector(".persona-thought")?.textContent ?? null,
  }));
  const menace = Number(report.director.menace);
  check("Директор: угроза в [0, 1] и её график", report.director.menace !== null && menace >= 0 && menace <= 1 && report.director.chartPoints > 5, `угроза ${report.director.menace}, точек ${report.director.chartPoints}`);
  check("Директор: карточки личностей Системы A", report.director.personas > 0 && Boolean(report.director.thought), `${report.director.personas} карточек, «${(report.director.thought ?? "").slice(0, 60)}»`);
  await shot("director");

  // ---------- 3. Варден ----------
  await nav("Стрим");
  await win.getByRole("button", { name: "Остановить" }).first().click(); // песочница не нужна бою: честная нагрузка
  await nav("Варден");
  await field("Скорость").getByRole("radio", { name: "×8" }).click();
  await win.getByRole("radio", { name: "веса модуля" }).click();
  await input("Сид арены").fill("val0");
  const m0 = Date.now();
  await win.getByRole("button", { name: "Начать бой" }).click();
  await win.waitForFunction(() => Number(document.querySelector("[data-tick]")?.getAttribute("data-tick") ?? 0) > 0, null, { timeout: 20_000 });
  await win.waitForTimeout(800);
  await shot("warden-match");
  const badge = win.locator(".badge", { hasText: /Варден убит|бот погиб|время вышло|закопался|сбой/ }).first();
  await badge.waitFor({ timeout: 180_000 });
  const badgeText = (await badge.innerText()).replace(/\s+/g, " ");
  const killSec = Number((/за ([\d.]+) с/.exec(badgeText) ?? [])[1]);
  report.warden = { match: { seed: "val0", badge: badgeText, wallSec: r2((Date.now() - m0) / 1000), cliKillSec: refKillSec, cliOutcome: ref.outcome } };
  check("Варден: веса модуля побеждают на val0", badgeText.includes("Варден убит"), badgeText);
  check("Варден: бой в приложении совпадает с CLI (runEpisode)", refKillSec !== null && killSec === refKillSec, `приложение ${killSec} с, CLI ${refKillSec} с`);

  // обучение
  await setRange("Поколений", 1);
  await setRange("Кандидатов в поколении", 4);
  await setRange("Новых сидов train на поколение", 2);
  await setRange("Повтор трудных сидов", 0);
  await setRange("Проверка после обучения", 4);
  const tr0 = Date.now();
  await win.getByRole("button", { name: "Обучить" }).click();
  await win.locator("table.val-table[data-seeds]").first().waitFor({ timeout: 240_000 });
  const trainSec = (Date.now() - tr0) / 1000;
  const trainState = await win.evaluate(() => ({
    rows: Number(document.querySelector("table.train-rows")?.getAttribute("data-rows") ?? 0),
    valSeeds: Number(document.querySelector("table.val-table[data-seeds]")?.getAttribute("data-seeds") ?? 0),
    val: [...document.querySelectorAll("table.val-table[data-seeds] tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent?.replace(/\s+/g, " ").trim()).join(": ")),
    pool: [...document.querySelectorAll(".panel-head .badge")].map((b) => b.textContent).find((t) => /воркер|поток/.test(t ?? "")) ?? null,
    error: document.querySelector(".panel .is-error")?.textContent ?? null,
    trainedChoice: [...document.querySelectorAll('[role="radio"]')].some((b) => b.textContent === "обученные здесь"),
  }));
  report.warden.train = { ...trainState, wallSec: r2(trainSec), settings: { iterations: 1, popSize: 4, seedsPerIter: 2, maxReplay: 0, valSeeds: 4 } };
  check("Тренер: поколение обучено и проверено на 4 сидах val", trainState.rows === 1 && trainState.valSeeds === 4 && !trainState.error, `${r2(trainSec)} с, ${trainState.pool ?? "?"}; ${trainState.val.join(" | ")}`);
  check("Тренер: обученные веса можно выбрать для боя", trainState.trainedChoice);
  await shot("warden-trained");

  // ---------- 4. Live VPS ----------
  const link = await connectLive(win, u, { url: srv.url, token: appToken });
  check("токен не возвращается в интерфейс", !link.tokenLeft);
  check("мост: соединение open", link.opened, link.meta);
  await win.waitForFunction((n) => Number(document.querySelector("canvas.radar")?.dataset.count ?? 0) >= n, MOBS + 2, { timeout: 10_000 }).catch(() => {});
  const radarLive = Number(await attr("canvas.radar", "data-count"));
  check("радар показывает мир сервера", radarLive === MOBS + 2, `${radarLive} из ${MOBS + 2} сущностей`);
  await win.locator(".hud-strip", { hasText: "TPS 20" }).first().waitFor({ timeout: 5_000 }).catch(() => {});
  const hudText = (await win.locator(".hud-strip").first().innerText()).replace(/\s+/g, " ");
  check(
    "HUD: бот, Варден, предметы и телеметрия сервера из моста",
    hudText.includes("18 / 20 · еда 17") && /sniff · гнев \d+ · 12\.5 бл\./.test(hudText) && hudText.includes("TPS 20 · mspt p99 3.4 · мост p99 0.3 мс") && hudText.includes("cobblestone ×64"),
    hudText.slice(0, 220)
  );

  // режим: сервер стартует в CLEAN RUN, отправка выключена; SHOW MODE — из интерфейса в два шага
  const sendBtn = win.getByRole("button", { name: "Отправить на сервер" });
  await win.waitForFunction(() => document.querySelector(".server-mode")?.getAttribute("data-server-mode"), null, { timeout: 8_000 }).catch(() => {});
  const start = await serverModeShown(win);
  check(
    "CLEAN RUN при подключении: бейдж, хаб в clean, отправка выключена с пояснением",
    start.attr === "clean" && start.badge === "CLEAN RUN" && srv.hub.mode === "clean" && (await sendBtn.isDisabled()) && start.note.includes("SHOW MODE"),
    `бейдж «${start.badge}», хаб ${srv.hub.mode}`
  );
  const toShow = await switchServerMode(win, "show");
  check("SHOW MODE из интерфейса в два шага: бейдж, хаб в show, отправка включена", toShow.ok && srv.hub.mode === "show" && (await sendBtn.isEnabled()), `бейдж «${toShow.badge}», хаб ${srv.hub.mode}`);

  // команда хаоса: исполнено
  const donor = "E2E-Донатер";
  await input("Зритель").fill(donor);
  await input("Сумма доната, ₽ (для ленты; 0 — без суммы)").fill("300");
  await win.getByRole("button", { name: "Отправить на сервер" }).click();
  await win.locator(".toast", { hasText: "Сервер исполнил воздействие" }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  const first = executed[0] ?? null;
  check(
    "control.chaos дошла до сервера с очищенными параметрами",
    first && first.effect === "nemesis" && first.source === "app" && first.amount === 300 && first.params?.donor === donor && first.params?.kind === "vindicator" && first.params?.hpMul === 1.5,
    JSON.stringify(first)
  );
  const orderLive = await win.locator(".orders li", { hasText: donor }).first().innerText({ timeout: 10_000 }).catch(() => "");
  check("ack ok и событие chaos.event в заказах", (await win.locator(".log-list li", { hasText: "control.chaos nemesis: исполнено" }).count()) > 0 && orderLive.length > 0, orderLive.replace(/\s+/g, " "));
  // отказ сервера
  refuseNext = true;
  await win.getByRole("button", { name: "Отправить на сервер" }).click();
  let refused = true;
  try {
    await win.locator(".log-list li", { hasText: "отказ — cooldown" }).first().waitFor({ timeout: 10_000 });
  } catch {
    refused = false;
  }
  check("отказ сервера (ack ok:false) виден в журнале", refused && executed.length === 2);
  await shot("stream-live");
  const toClean = await switchServerMode(win, "clean");
  check(
    "CLEAN RUN из интерфейса: хаб в clean, отправка снова выключена",
    toClean.ok && srv.hub.mode === "clean" && (await sendBtn.isDisabled()) && srv.hub.stats.modeChanges === 2,
    `бейдж «${toClean.badge}», хаб ${srv.hub.mode}, смен режима ${srv.hub.stats.modeChanges}`
  );
  report.live = { url: srv.url, radar: radarLive, executed: executed.length, clientsOnServer: srv.hub.clients.size };
  await win.getByRole("button", { name: "Отключиться" }).click();
  await win.waitForFunction(() => document.querySelector(".live-meta")?.getAttribute("data-state") === "stopped", null, { timeout: 10_000 }).catch(() => {});
  check("мост: отключение по кнопке", (await attr(".live-meta", "data-state")) === "stopped");

  // ---------- 5. ошибки: в finish() ----------
  await win.waitForTimeout(500);
}

let aborted = null;
try {
  await main();
} catch (e) {
  aborted = e;
  console.error("сценарий прерван:", e?.stack ?? e);
} finally {
  clearInterval(liveTimer);
  await launched?.close();
  await srv.close().catch(() => {});
}
process.exit(finish({ checks, check, report, launched, aborted, jsonOut: JSON_OUT }));
