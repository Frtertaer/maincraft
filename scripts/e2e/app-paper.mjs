#!/usr/bin/env node
/**
 * Приложение против настоящего сервера: Electron (app/out) → мост → плагин MaincraftBridge на Paper 1.21.1-133, бот
 * Mineflayer играет стримера. Сервер и бот — те же, что в server-pack/scripts/paper-it.mjs: offline-mode, только
 * 127.0.0.1 на случайных портах, плоский мир во временном каталоге, случайный секрет моста (только в окружении сервера
 * и в памяти теста). Токен роли operator (консоль владельца: команды и смена режима) выпускается здесь же; адрес
 * и токен вводятся через интерфейс, как у владельца.
 *
 *   (cd app && npm run build) && xvfb-run -a node scripts/e2e/app-paper.mjs --accept-eula [--json out.json] [--shots dir] [--keep]
 *
 * --accept-eula обязателен: запуская сервер Minecraft, вы соглашаетесь с Minecraft EULA (https://aka.ms/MinecraftEULA).
 * Согласие передаётся серверу флагом -Dcom.mojang.eula.agree=true, eula.txt не пишется.
 *
 * Проверки — по независимому наблюдению, где можно (бот сам видит сущности и чат, /health моста — режим сервера):
 *  1. соединение open; токена нет ни в разметке, ни в полях;
 *  1b. сервер стартует в CLEAN RUN: бейдж в панели моста, /health mode clean, кнопка «Отправить на сервер» выключена
 *      с пояснением; SHOW MODE включается из интерфейса в два шага (кнопка → «Подтвердить»), /health mode show;
 *  2. радар: стример и все живые сущности, которые бот видит в радиусе плагина (3 зомби и Варден без ИИ);
 *  3. HUD: здоровье и еда стримера, Варден рядом (поза, гнев, расстояние), телеметрия сервера (TPS, mspt);
 *  4. немезида из интерфейса: ack ok, бот видит появившегося поборника, в заказах «исполнено» с именем донатера,
 *     на радаре на одну сущность больше;
 *  5. насмешка из интерфейса: строка приходит в чат бота;
 *  6. Варден убран: HUD «не рядом» (warden.state present:false); приманка Вардена → отказ сервера no_warden в журнале;
 *  6b. возврат в CLEAN RUN из интерфейса посреди немезиды: бот видит, как она исчезла, /health mode clean, кнопка
 *      отправки снова выключена;
 *  7. отключение; 0 ошибок консоли рендерера и воркеров, 0 необработанных ошибок главного процесса.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { Paper, paperBuild, pluginJar, prepareServer, connectBot, freePort, until, sleep, VERSION, BUILD, BOT } from "../../server-pack/scripts/paper-it.mjs";
import { issueToken } from "../../modules/bridge/src/token.js";
import { cliArgs, assertBuilt, makeChecks, launchApp, ui, connectLive, sendChaos, switchServerMode, serverModeShown, finish } from "./electron-harness.mjs";

const { opt, has } = cliArgs();
if (!has("accept-eula")) {
  console.error("Тест запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
  process.exit(2);
}
const JSON_OUT = opt("json");
const SHOTS = opt("shots");
const KEEP = has("keep");
const ZOMBIES = 3;
const RADIUS = 48; // config.yml плагина: world.radius
const LIVING = new Set(["player", "mob", "hostile", "animal", "passive", "water_creature", "ambient"]);

assertBuilt();
const { checks, check } = makeChecks();
const report = { startedAt: new Date().toISOString(), paper: `${VERSION}-${BUILD}`, plugin: null, electron: null, chromium: null };

const paper = await paperBuild();
const plugin = pluginJar();
report.plugin = basename(plugin);
const mcPort = await freePort();
let bridgePort = await freePort();
while (bridgePort === mcPort) bridgePort = await freePort();
const dir = mkdtempSync(join(tmpdir(), "maincraft-app-paper-"));
prepareServer(dir, { mcPort, bridgePort, plugin });
const secret = randomBytes(48).toString("base64url");
const server = new Paper(dir);
process.on("exit", () => {
  if (server.proc && !server.exit) server.proc.kill("SIGKILL");
});

const obs = { spawns: [], gone: [], chat: [] };
let bot = null;
let launched = null;

/**
 * Режим сервера по /health моста — независимо от того, что показывает интерфейс. С want ждёт до 2 с: плагин
 * обновляет снимок /health на главном потоке.
 */
async function healthMode(want = null) {
  const t0 = Date.now();
  for (;;) {
    let mode;
    try {
      const r = await fetch(`http://127.0.0.1:${bridgePort}/health`);
      mode = (await r.json()).mode ?? null;
    } catch (e) {
      mode = `ошибка: ${e.message}`;
    }
    if (!want || mode === want || Date.now() - t0 > 2_000) return mode;
    await sleep(100);
  }
}

/** Живые сущности, которые бот видит в радиусе плагина, плюс сам стример — столько же должно быть на радаре. */
function botView() {
  const me = bot.entity.position;
  let n = 1;
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !LIVING.has(e.type)) continue;
    if (Math.hypot(e.position.x - me.x, e.position.z - me.z) <= RADIUS && Math.abs(e.position.y - me.y) <= RADIUS) n++;
  }
  return n;
}

async function main() {
  console.log(`Paper ${VERSION}-${BUILD}, плагин ${report.plugin}, каталог ${dir}`);
  server.start({ jar: paper.jar, repo: paper.dir, env: { ...process.env, LANG: "C.UTF-8", MAINCRAFT_BRIDGE_SECRET: secret } });
  const listen = await server.waitLine(/(ws:\/\/127\.0\.0\.1:\d+\/\S+) \(mc-bridge\/1\)/, { timeoutMs: 240_000 });
  const done = listen && (await server.waitLine(/Done \(([\d.,]+)s\)!/, { timeoutMs: 240_000 }));
  check("Paper с плагином запустился, мост слушает", listen && done, done ? `Done за ${done.m[1]} с` : server.lines.slice(-10).map((l) => l.line).join(" | "));
  if (!listen || !done) throw new Error("сервер не запустился");
  for (const c of ["gamerule doMobSpawning false", "gamerule doDaylightCycle false", "gamerule doWeatherCycle false", "gamerule doInsomnia false", "gamerule mobGriefing false", "time set 6000", "weather clear"]) {
    server.command(c);
  }

  bot = await connectBot(mcPort, obs);
  await sleep(1000);
  // мобы без ИИ рядом со стримером: ничего не делают, но плагин видит их как обычных; Варден — в 12 блоках
  for (let i = 0; i < ZOMBIES; i++) server.command(`execute at ${BOT} run summon zombie ~${4 + i * 2} ~ ~3 {NoAI:1b,PersistenceRequired:1b}`);
  server.command(`execute at ${BOT} run summon warden ~-12 ~ ~ {NoAI:1b,PersistenceRequired:1b}`);
  const seen = await until(() => {
    const all = Object.values(bot.entities);
    return all.filter((e) => e.name === "zombie").length >= ZOMBIES && all.some((e) => e.name === "warden");
  }, 10_000);
  check("бот видит призванных мобов и Вардена", seen);

  launched = await launchApp();
  const { win } = launched;
  report.electron = launched.versions.electron;
  report.chromium = launched.versions.chrome;
  const u = ui(win, SHOTS);

  /** Режим из интерфейса (два шага) и сверка с сервером по /health моста. */
  async function switchMode(target) {
    const r = await switchServerMode(win, target);
    const health = await healthMode(target);
    return { at: r.at, ok: r.ok && health === target, detail: `бейдж «${r.badge}», data-server-mode ${r.attr}, /health ${health}` };
  }

  // 1. подключение через интерфейс
  // консоль владельца: смена режима — только у роли operator (у токена сайта, app, её нет)
  const token = issueToken(secret, { role: "operator", exp: Math.floor(Date.now() / 1000) + 3600 });
  const link = await connectLive(win, u, { url: listen.m[1], token });
  check("токен не возвращается в интерфейс", !link.tokenLeft);
  check("мост к настоящему плагину: соединение open", link.opened, link.meta);
  if (!link.opened) throw new Error("мост не открылся");

  // 1b. CLEAN RUN при запуске → SHOW MODE из интерфейса
  const sendBtn = win.getByRole("button", { name: "Отправить на сервер" });
  await win.waitForFunction(() => document.querySelector(".server-mode")?.getAttribute("data-server-mode"), null, { timeout: 8_000 }).catch(() => {});
  const start = await serverModeShown(win);
  const startHealth = await healthMode();
  check(
    "CLEAN RUN при запуске: бейдж в панели моста, /health mode clean",
    start.attr === "clean" && start.badge === "CLEAN RUN" && startHealth === "clean",
    `бейдж «${start.badge}», /health ${startHealth}`
  );
  check("CLEAN RUN: отправка воздействий выключена, есть пояснение", (await sendBtn.isDisabled()) && start.note.includes("SHOW MODE"), start.note);
  await u.shot("paper-clean");
  const toShow = await switchMode("show");
  check("SHOW MODE из интерфейса в два шага: бейдж, /health mode show, отправка включена", toShow.ok && (await sendBtn.isEnabled()), toShow.detail);

  // 2. радар = то, что видит бот
  const want = botView();
  await win.waitForFunction((n) => Number(document.querySelector("canvas.radar")?.dataset.count ?? 0) === n, want, { timeout: 10_000 }).catch(() => {});
  const radar = Number(await u.attr("canvas.radar", "data-count"));
  check("радар: столько сущностей, сколько бот видит в радиусе плагина", radar === want && want === ZOMBIES + 2, `радар ${radar}, бот видит ${want} (стример, ${ZOMBIES} зомби, Варден)`);

  // 3. HUD из bot.status, warden.state, telemetry.server
  await win.locator(".hud-strip", { hasText: "TPS" }).first().waitFor({ timeout: 8_000 }).catch(() => {});
  await win.locator(".hud-strip", { hasText: "гнев" }).first().waitFor({ timeout: 8_000 }).catch(() => {});
  const hud = await u.text(".hud-strip");
  const health = Math.round(bot.health);
  const food = bot.food;
  const wardenDist = /гнев \d+ · ([\d.]+) бл\./.exec(hud);
  check(
    "HUD: здоровье и еда стримера как у бота, Варден рядом, телеметрия сервера",
    hud.includes(`${health} / 20 · еда ${food}`) && wardenDist && Math.abs(Number(wardenDist[1]) - 12) < 1.5 && /TPS \d+(\.\d+)? · mspt p99 [\d.]+/.test(hud) && hud.toLowerCase().includes(BOT.toLowerCase()), // подпись ячейки — капителью (CSS)
    hud.slice(0, 240)
  );
  report.hud = hud;
  await u.shot("paper-live");

  // 4. немезида из интерфейса
  const donor = "E2E_Donor";
  await u.input("Зритель").fill(donor);
  await u.input("Сумма доната, ₽ (для ленты; 0 — без суммы)").fill("300");
  const sentAt = Date.now();
  const nem = await sendChaos(win, "nemesis");
  const spawned = await until(() => obs.spawns.find((s) => s.at >= sentAt && s.name === "vindicator"), 5_000);
  const order = await win.locator(".orders li", { hasText: donor }).first().innerText({ timeout: 10_000 }).catch(() => "");
  await win.waitForFunction((n) => Number(document.querySelector("canvas.radar")?.dataset.count ?? 0) === n, want + 1, { timeout: 5_000 }).catch(() => {});
  const radarAfter = Number(await u.attr("canvas.radar", "data-count"));
  check("немезида: ack ok, бот видит нового поборника", nem.ok && spawned, nem.line);
  check("немезида: в заказах «исполнено» с именем донатера, на радаре +1", /исполнено/.test(order) && radarAfter === want + 1, `${order.replace(/\s+/g, " ")}; радар ${radarAfter}`);
  server.command("kill @e[type=vindicator]");

  // 5. насмешка из интерфейса → чат бота
  const text = `E2E проверка связи ${randomBytes(2).toString("hex")}`;
  await u.choose("Воздействие (control.chaos)", /^Насмешка/);
  await u.input("Текст").fill(text);
  const tauntAt = Date.now();
  const taunt = await sendChaos(win, "taunt");
  const heard = await until(() => obs.chat.find((m) => m.at >= tauntAt && m.text.includes(text)), 5_000);
  check("насмешка: ack ok, строка в чате бота", taunt.ok && heard, heard ? heard.text : taunt.line);

  // 6. Варден убран → «не рядом»; приманка → отказ no_warden
  server.command("kill @e[type=warden]");
  await win.locator(".hud-cell", { hasText: "не рядом" }).first().waitFor({ timeout: 8_000 }).catch(() => {});
  const wardenCell = await u.text(".hud-cell:nth-child(3)");
  check("Варден убран: HUD «не рядом» (warden.state present:false)", wardenCell.includes("не рядом"), wardenCell);
  await u.choose("Воздействие (control.chaos)", /^Приманка для Вардена/);
  const lure = await sendChaos(win, "warden_lure");
  check("приманка без Вардена: отказ сервера no_warden в журнале", !lure.ok && lure.line.includes("no_warden"), lure.line);

  // 6b. CLEAN RUN посреди немезиды: плагин снимает всё, что наслали зрители
  await u.choose("Воздействие (control.chaos)", /^Немезида/);
  await sleep(1_100); // насмешка и приманка только что потратили жетоны control.chaos (2 в секунду)
  const nem2At = Date.now();
  const nem2 = await sendChaos(win, "nemesis");
  const nem2Mob = await until(() => obs.spawns.find((s) => s.at >= nem2At && s.name === "vindicator"), 5_000);
  check("перед CLEAN RUN: немезида пришла (бот видит поборника)", nem2.ok && nem2Mob, nem2.line);
  const toClean = await switchMode("clean");
  const nem2Gone = nem2Mob && (await until(() => obs.gone.find((g) => g.id === nem2Mob.id && g.at >= toClean.at), 5_000));
  check("CLEAN RUN из интерфейса: бейдж, /health mode clean", toClean.ok, toClean.detail);
  check("CLEAN RUN: бот видит, как немезида исчезла; отправка снова выключена", nem2Gone && (await sendBtn.isDisabled()), nem2Gone ? `${nem2Mob.name} #${nem2Mob.id}` : "поборник остался");
  await u.shot("paper-clean-again");

  // 7. отключение
  await win.getByRole("button", { name: "Отключиться" }).click();
  await win.waitForFunction(() => document.querySelector(".live-meta")?.getAttribute("data-state") === "stopped", null, { timeout: 10_000 }).catch(() => {});
  check("отключение по кнопке", (await u.attr(".live-meta", "data-state")) === "stopped");
  report.bot = { health: bot.health, food: bot.food, chatLines: obs.chat.length, spawnsSeen: obs.spawns.length };
}

let aborted = null;
try {
  await main();
} catch (e) {
  aborted = e;
  console.error("сценарий прерван:", e?.stack ?? e);
} finally {
  await launched?.close();
  try {
    bot?.quit();
  } catch {
    /* сервер мог уже закрыть соединение */
  }
  const stop = await server.stop();
  report.serverStop = stop;
  if (!KEEP) rmSync(dir, { recursive: true, force: true });
  else console.log(`каталог сервера сохранён: ${dir}`);
}
process.exit(finish({ checks, check, report, launched, aborted, jsonOut: JSON_OUT }));
