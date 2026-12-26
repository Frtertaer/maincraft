#!/usr/bin/env node
/**
 * Сквозной тест донатов (M11) на настоящем сервере: Paper 1.21.1-133 + плагин MaincraftBridge + бот Mineflayer в роли
 * стримера + show-сервис (тот же код, что `node scripts/show-service.mjs`) с очередью донатов + двойник
 * DonationAlerts + страница оверлея в headless Chromium.
 *
 *   node server-pack/scripts/donations-e2e.mjs --accept-eula [--keep] [--json <файл>] [--no-browser]
 *
 * Сервис на Rust — тот же прогон с SHOW_SERVICE_BIN=rust/target/release/maincraft-show: состояние сервиса тест читает
 * только по REST, как сайт или консоль владельца.
 *
 * --accept-eula обязателен (Minecraft EULA, https://aka.ms/MinecraftEULA): флаг -Dcom.mojang.eula.agree=true.
 * Сервер изолирован так же, как в paper-it.mjs: временный каталог, 127.0.0.1, случайные порты (25565 запрещён),
 * offline-mode, плоский мир, случайные секреты моста, API и вебхука — они нигде не печатаются и не пишутся в отчёт.
 *
 * Путь доната: вебхук (свой формат с подписью HMAC и пресет Boosty) / DonationAlerts (двойник по протоколу API v1 —
 * настоящий сервис из контейнера недоступен) / эмулятор → шина (дедупликация) → антиспам и модерация (M15: правила,
 * окно модератора 2 с вместо 20 по умолчанию) → ворота (режим, флаги сервиса и плагина) → Chaos Director →
 * control.chaos в плагин → мир → chaos.event / donation.event / donation.text оверлею. Свободный текст команды
 * (насмешка, имя немезиды) попадает в мир только после выхода текста из окна. Проверки — по независимому
 * наблюдению: бот сам видит сущности и чат, консоль сервера отдаёт /bridge.
 *   A. CLEAN RUN (сервер стартует в clean): донат — overlay_only (clean_mode), в мире ничего, плагин команд не получил;
 *   B. SHOW MODE: насмешка из вебхука в чате бота после окна модератора; немезида из Boosty с именем из доната;
 *      всплеск угрозы из DonationAlerts; благодарность из эмулятора; ссылка под маской; модератор снял текст в
 *      окне — насмешка без текста; антиспам (лимит зрителя, повтор текста); повтор id, чужая и просроченная подпись;
 *   C. флаги плагина (/bridge donations): текст выключен — в мире нейтральная фраза без текста и ника;
 *      донаты выключены — overlay_only (donations_off), прямой control.chaos от зрителей плагин отклоняет сам;
 *   D. переход в CLEAN RUN посреди очереди: проклятие в предупреждении, немезида в ожидании и копилка отменены
 *      (cancelled, clean_mode), в мире ничего не появилось, инвентарь тот же;
 *   E. обрыв DonationAlerts и переподключение; поток вебхуков → 429; итог очереди без потерь;
 *   F. страница оверлея в Chromium (живой источник) получила донаты и заказы.
 * Код выхода 0 — все проверки прошли.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { Paper, paperBuild, pluginJar, prepareServer, connectBot, freePort, until, within, sleep, VERSION, BUILD, BOT } from "./paper-it.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { startService } from "../../modules/show-service/harness/start.mjs";
import { FakeDonationAlerts, sendWebhook } from "../../modules/donations/src/index.js";
import { printCheck } from "./checks.mjs";

const FLAG = { CHAOS: 2, NEMESIS: 4 };
/** Окно модератора (SHOW_MODERATION_TTS_DELAY_SEC) в прогоне: текст доната и его свободный текст в мире — после него. */
const TEXT_WINDOW_SEC = 2;
const SPEAKER = "e2e_speaker";
/** id заказа очереди; у события, которое плагин публикует на команду сервиса, после него стоит ещё номер попытки. */
const ORDER_ID = /^d[0-9a-f]{6}-o\d+$/;

function stat(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
  // samples — замеры в порядке прогона: по ним видно, какой шаг дал выброс
  return { p50: q(0.5), p95: q(0.95), max: s.at(-1), n: s.length, samples: xs };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : null;
  };
  if (!args.includes("--accept-eula")) {
    console.error("Тест запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
    process.exit(2);
  }
  const keep = args.includes("--keep");
  const jsonOut = opt("json");
  const withBrowser = !args.includes("--no-browser");

  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
    printCheck("donations-e2e", name, ok, detail);
  };
  const metrics = { latencyMs: {}, textWindowSec: TEXT_WINDOW_SEC };
  const lat = (k, ms) => (metrics.latencyMs[k] ??= []).push(ms);

  const paper = await paperBuild();
  const plugin = pluginJar();
  const mcPort = await freePort();
  let bridgePort = await freePort();
  while (bridgePort === mcPort) bridgePort = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "maincraft-donations-e2e-"));
  prepareServer(dir, { mcPort, bridgePort, plugin, motd: "maincraft donations-e2e" });
  const bridgeSecret = randomBytes(48).toString("base64url");
  const apiSecret = randomBytes(32).toString("base64url");
  const hookSecret = randomBytes(32).toString("base64url");
  const server = new Paper(dir);
  process.on("exit", () => {
    if (server.proc && !server.exit) server.proc.kill("SIGKILL");
  });

  const obs = { spawns: [], gone: [], chat: [] };
  const feed = []; // то, что видит оверлей show-сервиса (роль overlay)
  let bot = null;
  let service = null;
  let overlay = null;
  let direct = null;
  let fake = null;
  let browser = null;
  let page = null;
  const pageErrors = [];
  const t0 = Date.now();
  try {
    // ---------------------------------------------------------------- сервер: донаты в игру и текст в мире разрешены
    console.log(`Paper ${VERSION}-${BUILD}, плагин ${basename(plugin)}, каталог ${dir}`);
    server.start({
      jar: paper.jar,
      repo: paper.dir,
      env: { ...process.env, LANG: "C.UTF-8", MAINCRAFT_BRIDGE_SECRET: bridgeSecret, MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY: "1", MAINCRAFT_DONATIONS_SHOW_TEXT_IN_WORLD: "1" },
    });
    const listen = await server.waitLine(/(ws:\/\/127\.0\.0\.1:\d+\/\S+) \(mc-bridge\/1\)/, { timeoutMs: 240000 });
    const done = listen && (await server.waitLine(/Done \(([\d.,]+)s\)!/, { timeoutMs: 240000 }));
    check("сервер запустился, плагин слушает мост", listen && done, server.lines.slice(-15).map((l) => l.line).join("\n"));
    if (!listen || !done) throw new Error("сервер не запустился");
    const flagsLine = server.lines.find((l) => /донаты: в игру — (да|нет), текст в мире — (да|нет)/.test(l.line));
    check("плагин прочёл флаги из окружения: в игру — да, текст в мире — да", flagsLine && /в игру — да, текст в мире — да/.test(flagsLine.line), flagsLine?.line);
    metrics.bootS = Math.round((Date.now() - t0) / 100) / 10;
    for (const c of [
      "gamerule doMobSpawning false",
      "gamerule doDaylightCycle false",
      "gamerule doWeatherCycle false",
      "gamerule doInsomnia false",
      "gamerule doPatrolSpawning false",
      "gamerule doTraderSpawning false",
      "gamerule disableRaids true",
      "gamerule spawnRadius 0",
      "gamerule announceAdvancements false",
      "gamerule mobGriefing false",
      "gamerule doMobLoot false", // /kill без добычи: бот не подберёт лишнего, хотбар для проверки проклятия не меняется
      "gamerule keepInventory true",
      "time set 6000",
      "weather clear",
    ]) {
      server.command(c);
    }

    // ---------------------------------------------------------------- двойник DonationAlerts и show-сервис
    fake = new FakeDonationAlerts({ token: randomBytes(24).toString("base64url") });
    const da = await fake.start();
    const serviceLogs = [];
    service = await startService(
      {
        SHOW_API_SECRET: apiSecret,
        SHOW_BRIDGE_URL: listen.m[1],
        MAINCRAFT_BRIDGE_SECRET: bridgeSecret,
        SHOW_HTTP_HOST: "127.0.0.1",
        SHOW_HTTP_PORT: "0",
        SHOW_DONATIONS: "1",
        SHOW_DONATIONS_TRIGGER_GAMEPLAY: "1",
        SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: "1",
        SHOW_DONATIONS_WEBHOOK_SECRET: hookSecret,
        SHOW_DONATIONS_EMULATOR: "1",
        SHOW_DONATIONS_BOT_NAME: BOT,
        // окно модератора перед эфиром текста (M15): 2 с вместо 20 — тест тот же, ждать меньше
        SHOW_MODERATION_TTS_DELAY_SEC: String(TEXT_WINDOW_SEC),
        DONATIONALERTS_TOKEN: da.token,
        DONATIONALERTS_API: da.api,
        DONATIONALERTS_SOCKET: da.socketUrl,
      },
      { log: (l) => serviceLogs.push(`${new Date().toISOString()} ${l}`) },
    );
    console.log(`show-сервис: ${service.kind}`);
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const appTok = issueToken(apiSecret, { role: "app", exp, sub: "donations-e2e" });
    // консоль владельца: режим clean ↔ show меняет только роль operator
    const opTok = issueToken(apiSecret, { role: "operator", exp, sub: "donations-e2e-console" });
    const modTok = issueToken(apiSecret, { role: "moderator", exp, sub: "donations-e2e-mod" });
    const overlayTok = issueToken(apiSecret, { role: "overlay", exp });
    overlay = new BridgeClient({ url: service.url, token: overlayTok, role: "overlay", onMessage: (m) => feed.push({ at: Date.now(), m }) });
    overlay.start();
    // второй клиент — напрямую к плагину (роль app): проверка, что плагин отклоняет сам, без сервиса
    direct = new BridgeClient({ url: listen.m[1], token: issueToken(bridgeSecret, { role: "app", exp }), role: "app" });
    direct.start();
    const linked = await until(async () => overlay.state === "open" && direct.state === "open" && (await service.ready()), 20000);
    check("show-сервис связан с плагином, оверлей и прямой клиент открыты", linked, { upstream: await service.link(), overlay: overlay.state, direct: direct.state });
    if (!linked) throw new Error("нет связи сервиса с плагином");
    const hook = `${service.httpUrl}/api/v1/donations/webhook`;
    const api = (path, { method = "GET", body, token = appTok } = {}) =>
      fetch(`${service.httpUrl}/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const state = async () => (await api("/state", { token: overlayTok })).body;
    const donations = async () => (await state()).donations;
    /** Ждать, пока донатный узел сервиса не придёт в нужное состояние; вернуть это состояние. */
    const untilDonations = (pred, ms) =>
      until(async () => {
        const d = await donations();
        return pred(d) ? d : null;
      }, ms);
    const waitFeed = (pred, ms = 5000, from = 0) => until(() => feed.slice(from).find((x) => pred(x.m)), ms);
    const donationEv = (id, ms = 5000) => waitFeed((m) => m.t === "donation.event" && m.d.id === id, ms);
    /** Текст доната вышел в эфир после окна модератора (donation.text). */
    const textEv = (id, ms = TEXT_WINDOW_SEC * 1000 + 5000) => waitFeed((m) => m.t === "donation.text" && m.d.id === id, ms);
    /** Донат у оверлея и задержка «отправка → donation.event у оверлея» в замер key. */
    const timedEv = async (key, id, t, ms = 5000) => {
      const x = await donationEv(id, ms);
      if (x) lat(key, x.at - t);
      return x;
    };
    const pluginStats = async () => {
      const r = await server.query("bridge", /(\{.*"chaos":.*\})\s*$/, 5000);
      try {
        return JSON.parse(r?.m[1] ?? "null");
      } catch {
        return null;
      }
    };
    const sumMap = (o) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

    // ---------------------------------------------------------------- страница оверлея в Chromium (живой источник)
    if (withBrowser) {
      const { chromium } = createRequire(import.meta.url)("playwright");
      browser = await chromium.launch();
      page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
      page.on("console", (m) => {
        if (m.type() === "error") pageErrors.push(m.text());
      });
      await page.goto(`${service.httpUrl}/overlay?token=${encodeURIComponent(overlayTok)}`);
      const pageOpen = await page.waitForFunction(() => window.__overlayLink?.state === "open", null, { timeout: 15000 }).then(() => true, () => false);
      check("страница оверлея в Chromium подключилась к show-сервису (живой источник)", pageOpen, await page.evaluate(() => window.__overlayLink ?? null));
    }

    // ---------------------------------------------------------------- бот-стример
    bot = await connectBot(mcPort, obs);
    server.command(`tp ${BOT} 0.5 -60 0.5 0 0`);
    for (const c of ["resistance infinite 4", "saturation infinite 0"]) server.command(`effect give ${BOT} minecraft:${c} true`);
    for (const [it, n] of [["bread", 5], ["stone", 16], ["torch", 8], ["oak_planks", 12]]) server.command(`give ${BOT} minecraft:${it} ${n}`);
    await until(() => Math.abs(bot.entity.position.x - 0.5) < 0.01 && Math.abs(bot.entity.position.z - 0.5) < 0.01, 5000);
    await sleep(1500);
    const hotbar = () => JSON.stringify(Array.from({ length: 9 }, (_, i) => bot.inventory.slots[36 + i]).map((x) => (x ? [x.name, x.count] : null)));

    // ---------------------------------------------------------------- A. CLEAN RUN
    const daUp = await untilDonations((d) => d.adapters.donationalerts.state === "subscribed", 15000);
    const tel = (await untilDonations((d) => d.plugin, 5000))?.plugin;
    const st0 = await state();
    check(
      "/state: CLEAN RUN, ворота clean_mode, флаги сервиса и плагина включены, DonationAlerts подписан",
      st0?.mode?.mode === "clean" && st0.donations?.gate === "clean_mode" && st0.donations.triggerGameplay === true && st0.donations.showTextInWorld === true &&
        tel?.triggerGameplay === true && tel?.showTextInWorld === true && daUp,
      { mode: st0?.mode?.mode, gate: st0?.donations?.gate, plugin: tel, da: st0?.donations?.adapters?.donationalerts?.state },
    );
    const before = await pluginStats();
    let tA = Date.now();
    let fromA = feed.length;
    const rA = await sendWebhook(hook, hookSecret, { id: "e2e-clean-1", user: "Петя", amount: 600, message: "!немезида Гриша" });
    const dA = await donationEv("webhook:e2e-clean-1");
    if (dA) lat("webhookToOverlay", dA.at - tA);
    check(
      "CLEAN RUN: вебхук принят, оверлей получил донат overlay_only (clean_mode, «CLEAN RUN» в подписи)",
      rA.status === 200 && rA.body?.accepted === 1 && dA?.m.d.status === "overlay_only" && dA.m.d.reason === "clean_mode" && /CLEAN RUN/.test(dA.m.d.title) && dA.m.d.viewer === "Петя",
      { http: rA, ev: dA?.m.d },
    );
    const emA = await api("/donations/emulate", { method: "POST", body: { user: "Тест", amount: 300, message: "!проклятие хотбар" } });
    const dEmA = emA.body?.ids?.[0] && (await donationEv(emA.body.ids[0]));
    check("CLEAN RUN: донат эмулятора — тоже overlay_only", emA.status === 200 && dEmA?.m.d.status === "overlay_only" && dEmA.m.d.reason === "clean_mode", { http: emA.status, ev: dEmA?.m.d });
    await sleep(2000);
    const afterA = await pluginStats();
    const spawnedA = obs.spawns.filter((s) => s.at >= tA && s.name !== "player");
    check(
      "CLEAN RUN: бот ничего не видит, плагин не получил ни одной команды, chaos.event нет",
      spawnedA.length === 0 && obs.chat.filter((c) => c.at >= tA).length === 0 && sumMap(afterA?.chaos?.executed) === sumMap(before?.chaos?.executed) &&
        sumMap(afterA?.chaos?.failed) === sumMap(before?.chaos?.failed) && !feed.slice(fromA).some((x) => x.m.t === "chaos.event"),
      { spawned: spawnedA.map((s) => s.name), executed: afterA?.chaos?.executed, failed: afterA?.chaos?.failed },
    );

    // ---------------------------------------------------------------- B. SHOW MODE
    let fromB = feed.length;
    const siteMode = await api("/mode", { method: "POST", body: { mode: "show" } });
    check("токен сайта (app) не включает SHOW MODE: 403 forbidden, режим тот же", siteMode.status === 403 && siteMode.body?.reason === "forbidden" && (await service.mode()) === "clean", siteMode);
    const toShow = await api("/mode", { method: "POST", body: { mode: "show" }, token: opTok });
    const shown = await waitFeed((m) => m.t === "mode.state" && m.d.mode === "show", 3000, fromB);
    const gateOpen = await untilDonations((d) => d.gate === "open", 3000);
    check("POST /mode show: ack, mode.state у оверлея, ворота открыты", toShow.status === 200 && shown && gateOpen, { http: toShow, gate: (await donations()).gate });
    // говорящий моб для насмешек: хаск без ИИ рядом со стримером (естественного появления мобов нет)
    server.command(`summon minecraft:husk 4.5 -60 4.5 {NoAI:1b,PersistenceRequired:1b,Silent:1b,Tags:["${SPEAKER}"]}`);
    const speaker = await until(() => obs.spawns.find((s) => s.name === "husk"), 3000);
    check("говорящий моб (хаск без ИИ) рядом с ботом", speaker, null);

    // B1. насмешка из вебхука
    let tB = Date.now();
    fromB = feed.length;
    const textB1 = "Привет из вебхука";
    const rB1 = await sendWebhook(hook, hookSecret, { id: "e2e-taunt-1", user: "Вася", amount: 100, message: `!насмешка ${textB1}` });
    const dB1 = await donationEv("webhook:e2e-taunt-1");
    const txB1 = await textEv("webhook:e2e-taunt-1");
    const chatB1 = await until(() => obs.chat.find((c) => c.at >= tB && c.text.includes(textB1)), TEXT_WINDOW_SEC * 1000 + 5000);
    const exB1 = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "taunt" && m.d.status === "executed", 5000, fromB);
    const dispB1 = await until(() => obs.spawns.find((s) => s.at >= tB && s.name === "text_display"), 3000);
    if (dB1) lat("webhookToOverlay", dB1.at - tB);
    if (txB1) lat("webhookToText", txB1.at - tB);
    if (chatB1) lat("webhookToWorldTaunt", chatB1.at - tB);
    if (chatB1 && txB1) lat("textToWorldTaunt", chatB1.at - txB1.at);
    if (exB1) lat("webhookToOverlayExecuted", exB1.at - tB);
    check(
      "вебхук → донат queued (насмешка) у оверлея сразу, текст — «на проверке» (окно модератора)",
      rB1.status === 200 && dB1?.m.d.status === "queued" && dB1.m.d.effect === "taunt" && dB1.m.d.message === "" && dB1.m.d.textState === "pending",
      dB1?.m.d,
    );
    check(
      "окно модератора: текст вышел donation.text не раньше окна, насмешка в мире — после текста",
      txB1 && txB1.m.d.message === `!насмешка ${textB1}` && txB1.m.d.by === "auto" && txB1.at - tB >= TEXT_WINDOW_SEC * 1000 - 300 && chatB1 && chatB1.at >= txB1.at,
      { text: txB1?.m.d, afterMs: txB1 && txB1.at - tB, chatAfterText: chatB1 && txB1 && chatB1.at - txB1.at },
    );
    check("вебхук → насмешка в чате бота и надпись над мобом", chatB1 && dispB1, { chat: chatB1?.text, display: !!dispB1 });
    check(
      "вебхук → chaos.event executed у оверлея: id заказа очереди, текст из ack, зритель",
      exB1 && ORDER_ID.test(exB1.m.d.id) && exB1.m.d.text === textB1 && exB1.m.d.viewer === "Вася" && exB1.m.d.source === "donation",
      exB1?.m.d,
    );
    check("сырые chaos.event плагина на команды очереди вниз не идут", !feed.slice(fromB).some((x) => x.m.t === "chaos.event" && !ORDER_ID.test(x.m.d.id)), null);

    // B2. немезида из Boosty (пресет вебхука) с именем из доната
    tB = Date.now();
    fromB = feed.length;
    const rB2 = await sendWebhook(`${hook}/boosty`, hookSecret, { id: "b-e2e-1", user: "Оля", amount: 600, message: "!немезида Гриша" });
    const dB2 = await timedEv("webhookToOverlay", "boosty:b-e2e-1", tB);
    const telB2 = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "nemesis" && m.d.status === "telegraph", 5000, fromB);
    const exB2 = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "nemesis" && m.d.status === "executed", 15000, fromB);
    if (exB2) lat("boostyNemesisToExecuted", exB2.at - tB);
    const nemSeen = exB2 && (await until(() => obs.spawns.find((s) => s.at >= tB && s.name === exB2.m.d.kind), 3000));
    const nemName = nemSeen && JSON.stringify(bot.entities[nemSeen.id]?.metadata?.[2] ?? "");
    const nemWorld = nemSeen && (await until(async () => (await service.get("/api/v1/state?world=1")).world.entities.find((e) => e.id === nemSeen.id), 3000));
    check("Boosty → донат queued (немезида), источник boosty", rB2.status === 200 && dB2?.m.d.status === "queued" && dB2.m.d.effect === "nemesis" && dB2.m.d.source === "boosty", dB2?.m.d);
    check("Boosty → предупреждение (telegraph) раньше появления", telB2 && exB2 && telB2.at < exB2.at && telB2.m.d.inSec === 6, { telegraph: telB2?.m.d, executed: exB2?.m.d });
    check("Boosty → бот видит немезиду с именем из доната «Гриша» (после окна модератора)", nemSeen && nemName.includes("Гриша"), { kind: exB2?.m.d.kind, name: nemName });
    check("Boosty → в world.* сервиса флаги CHAOS|NEMESIS", nemWorld && (nemWorld.flags & (FLAG.CHAOS | FLAG.NEMESIS)) === (FLAG.CHAOS | FLAG.NEMESIS), nemWorld);

    // B3. всплеск угрозы из DonationAlerts (двойник)
    tB = Date.now();
    fromB = feed.length;
    const daDon = fake.donate({ username: "Дима", amount: 200, message: "!угроза" });
    const dB3 = await donationEv(`donationalerts:${daDon.id}`);
    const exB3 = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "menace_surge" && m.d.status === "executed", 10000, fromB);
    if (dB3) lat("daToOverlay", dB3.at - tB);
    await sleep(1000);
    const surge = obs.spawns.filter((s) => s.at >= tB && (s.name === "husk" || s.name === "spider"));
    check("DonationAlerts → донат queued (всплеск угрозы)", dB3?.m.d.status === "queued" && dB3.m.d.effect === "menace_surge" && dB3.m.d.viewer === "Дима", dB3?.m.d);
    check("DonationAlerts → бот видит столько новых мобов, сколько в ack", exB3 && exB3.m.d.spawned >= 1 && surge.length === exB3.m.d.spawned, { spawned: exB3?.m.d.spawned, seen: surge.map((s) => s.name) });
    // мобы от зрителей дальше не нужны: насмешки говорит хаск без ИИ
    server.command(`kill @e[type=!minecraft:player,tag=!${SPEAKER}]`);
    await sleep(1000);

    // B4. благодарность из эмулятора: без команды и меньше 50 ₽ — ничего в мире
    tB = Date.now();
    fromB = feed.length;
    const emB = await api("/donations/emulate", { method: "POST", body: { user: "Тест", amount: 30, message: "спасибо за стрим" } });
    const dB4 = emB.body?.ids?.[0] && (await donationEv(emB.body.ids[0]));
    const txB4 = emB.body?.ids?.[0] && (await textEv(emB.body.ids[0]));
    check(
      "эмулятор → благодарность (tribute), воздействия нет; текст — после окна",
      emB.status === 200 && dB4?.m.d.status === "tribute" && dB4.m.d.effect === null && dB4.m.d.textState === "pending" && txB4?.m.d.message === "спасибо за стрим",
      { card: dB4?.m.d, text: txB4?.m.d },
    );
    const forbidden = await api("/donations/emulate", { method: "POST", body: { user: "Тест", amount: 30 }, token: overlayTok });
    check("эмулятор недоступен роли overlay (403)", forbidden.status === 403, forbidden);

    // B5. фильтр: ссылка в тексте — под маской «***» и на оверлее, и в мире; самой ссылки нет нигде
    await sleep(2100); // кулдаун насмешки 2 с
    tB = Date.now();
    fromB = feed.length;
    const rB5 = await sendWebhook(hook, hookSecret, { id: "e2e-url-1", user: "Ссыльщик", amount: 100, message: "!насмешка заходи на spam.example.com" });
    const dB5 = await timedEv("webhookToOverlay", "webhook:e2e-url-1", tB);
    const txB5 = await textEv("webhook:e2e-url-1");
    const exB5 = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "taunt" && m.d.status === "executed", TEXT_WINDOW_SEC * 1000 + 8000, fromB);
    const chatB5 = await until(() => obs.chat.find((c) => c.at >= tB && c.text.includes("заходи на …")), 3000);
    if (chatB5) lat("webhookToWorldTaunt", chatB5.at - tB);
    if (chatB5 && txB5) lat("textToWorldTaunt", chatB5.at - txB5.at);
    if (exB5) lat("webhookToOverlayExecuted", exB5.at - tB);
    check("фильтр: ссылка — карточка без текста до окна, текст вышел под маской", rB5.status === 200 && dB5?.m.d.message === "" && txB5?.m.d.message === "!насмешка заходи на ***", { card: dB5?.m.d, text: txB5?.m.d });
    check(
      "фильтр: в мире насмешка с обрывом «…» на месте ссылки, ссылки нет ни в чате бота, ни в событиях",
      chatB5 && exB5?.m.d.text === "заходи на …" && !obs.chat.some((c) => c.text.includes("spam.example")) && !feed.some((x) => JSON.stringify(x.m.d ?? "").includes("spam.example")),
      { chat: chatB5?.text, ev: exB5?.m.d },
    );

    // B5b. модератор снял текст в окне: насмешка всё равно идёт, но без текста (ник и нейтральная фраза)
    await sleep(2100);
    tB = Date.now();
    fromB = feed.length;
    const textRm = "это снимет модератор";
    await sendWebhook(hook, hookSecret, { id: "e2e-mod-1", user: "Снятый", amount: 600, message: `!насмешка ${textRm}` });
    const qMod = await api("/moderation", { token: modTok });
    const inQueue = qMod.body?.queue?.find((x) => x.id === "webhook:e2e-mod-1");
    const rmMod = await api("/moderation/remove", { method: "POST", body: { id: "webhook:e2e-mod-1" }, token: modTok });
    const exMod = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "taunt" && m.d.status === "executed" && m.d.viewer === "Снятый", 8000, fromB);
    const chatMod = await until(() => obs.chat.find((c) => c.at >= tB && c.text.includes("Снятый передаёт привет")), 3000);
    await sleep(TEXT_WINDOW_SEC * 1000 + 500);
    check(
      "модератор (REST, роль moderator) снял текст в окне: в очереди был сырой текст, снят 200",
      qMod.status === 200 && inQueue?.state === "delayed" && inQueue.text === `!насмешка ${textRm}` && rmMod.status === 200 && rmMod.body?.state === "removed",
      { queue: inQueue, remove: rmMod },
    );
    check(
      "снятый текст не прозвучал нигде: ни donation.text, ни чат бота; насмешка — нейтральная фраза с ником",
      exMod && chatMod && !feed.some((x) => x.m.t === "donation.text" && x.m.d.id === "webhook:e2e-mod-1") && !obs.chat.some((c) => c.text.includes(textRm)) && !feed.some((x) => JSON.stringify(x.m.d ?? "").includes(textRm)),
      { chat: chatMod?.text, ev: exMod?.m.d },
    );
    const forbiddenMod = await api("/moderation", { token: appTok });
    check("очередь модерации недоступна роли app (403)", forbiddenMod.status === 403, forbiddenMod.body);

    // B6. антиспам: 4-й донат зрителя за минуту — только оверлей; B7 — повтор текста скрыт
    const tFlood = Date.now();
    const flood = await sendWebhook(hook, hookSecret, {
      events: [1, 2, 3, 4].map((i) => ({ id: `e2e-flood-${i}`, user: "Флудер", amount: 20, message: `спасибо ${i}` })),
    });
    const dFlood = await Promise.all([1, 2, 3, 4].map((i) => timedEv("webhookToOverlay", `webhook:e2e-flood-${i}`, tFlood)));
    check(
      "антиспам: 4-й донат зрителя за минуту — overlay_only (rate_viewer), первые три — благодарности",
      flood.body?.accepted === 4 && dFlood.slice(0, 3).every((x) => x?.m.d.status === "tribute") && dFlood[3]?.m.d.status === "overlay_only" && dFlood[3].m.d.reason === "rate_viewer",
      dFlood.map((x) => x && `${x.m.d.status}${x.m.d.reason ? `:${x.m.d.reason}` : ""}`),
    );
    await sendWebhook(hook, hookSecret, { events: [1, 2].map((i) => ({ id: `e2e-dup-${i}`, user: "Повторщик", amount: 20, message: "одинаковый текст" })) });
    const dDup = await Promise.all([1, 2].map((i) => donationEv(`webhook:e2e-dup-${i}`)));
    const txDup = await textEv("webhook:e2e-dup-1");
    await sleep(500);
    check(
      "антиспам: тот же текст от того же зрителя — второй раз скрыт (hidden), в эфир выходит один",
      dDup[0]?.m.d.textState === "pending" && dDup[1]?.m.d.textState === "hidden" && txDup?.m.d.message === "одинаковый текст" && !feed.some((x) => x.m.t === "donation.text" && x.m.d.id === "webhook:e2e-dup-2"),
      dDup.map((x) => x?.m.d.textState),
    );

    // B8–B9. повтор id, чужая и просроченная подпись, без подписи
    const nB1 = feed.filter((x) => x.m.t === "donation.event" && x.m.d.id === "webhook:e2e-taunt-1").length;
    const rep = await sendWebhook(hook, hookSecret, { id: "e2e-taunt-1", user: "Вася", amount: 100, message: `!насмешка ${textB1}` });
    await sleep(600);
    check(
      "повтор id вебхука: duplicates 1, второго доната нет",
      rep.status === 200 && rep.body?.duplicates === 1 && rep.body.accepted === 0 && feed.filter((x) => x.m.t === "donation.event" && x.m.d.id === "webhook:e2e-taunt-1").length === nB1,
      rep.body,
    );
    const foreign = await sendWebhook(hook, randomBytes(32).toString("base64url"), { id: "e2e-evil", user: "Злодей", amount: 99999, message: "!немезида" });
    const stale = await sendWebhook(hook, hookSecret, { id: "e2e-stale", user: "Злодей", amount: 99999 }, { ts: Math.floor(Date.now() / 1000) - 3600 });
    const unsigned = await sendWebhook(hook, hookSecret, { id: "e2e-unsigned", user: "Злодей", amount: 99999 }, { signature: "" });
    const badId = await sendWebhook(hook, hookSecret, { id: "bad id", user: "Злодей", amount: 1 });
    check(
      "чужая подпись → 401 bad_signature, просроченная → 401 stale, без подписи → 401, плохой id → 400",
      foreign.status === 401 && foreign.body?.reason === "bad_signature" && stale.status === 401 && stale.body?.reason === "stale" && unsigned.status === 401 && badId.status === 400,
      { foreign: foreign.body, stale: stale.body, unsigned: unsigned.body, badId: badId.body },
    );
    check("отклонённые вебхуки не дошли до оверлея", !feed.some((x) => x.m.t === "donation.event" && /e2e-(evil|stale|unsigned)/.test(x.m.d.id)), null);

    // ---------------------------------------------------------------- C. флаги плагина
    // C1. текст выключен в плагине (сервис шлёт текст — плагин снимает сам)
    let fromC = feed.length;
    const textOff = await server.query("bridge donations text off", /донаты: (\{.*\})/, 3000);
    const telOff = await untilDonations((d) => d.plugin?.showTextInWorld === false, 4000);
    check("/bridge donations text off: флаг в консоли и в telemetry.server", textOff && /"showTextInWorld":false/.test(textOff.m[1]) && telOff, textOff?.line);
    await sleep(2100);
    let tC = Date.now();
    // 600 ₽: после насмешек выше её цена выросла — донат меньше ушёл бы в копилку, а не в очередь
    await sendWebhook(hook, hookSecret, { id: "e2e-secret-1", user: "Секретник", amount: 600, message: "!насмешка тайное послание 42" });
    const exC1 = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "taunt" && m.d.status === "executed", TEXT_WINDOW_SEC * 1000 + 8000, fromC);
    const chatC1 = await until(() => obs.chat.find((c) => c.at >= tC && c.text.includes("Зритель передаёт привет")), 3000);
    if (chatC1) lat("webhookToWorldTaunt", chatC1.at - tC);
    if (exC1) lat("webhookToOverlayExecuted", exC1.at - tC);
    check(
      "текст выключен в плагине: в чате бота «Зритель передаёт привет», ни текста, ни ника доната в мире",
      chatC1 && !obs.chat.some((c) => c.at >= tC && (c.text.includes("тайное послание") || c.text.includes("Секретник"))) && exC1?.m.d.text === "Зритель передаёт привет",
      { chat: chatC1?.text, ev: exC1?.m.d },
    );
    await server.query("bridge donations text on", /донаты: (\{.*\})/, 3000);
    await untilDonations((d) => d.plugin?.showTextInWorld === true, 4000);

    // C2. донаты выключены в плагине: ворота сервиса — donations_off; прямую команду плагин отклоняет сам
    fromC = feed.length;
    const gameOff = await server.query("bridge donations gameplay off", /донаты: (\{.*\})/, 3000);
    const gateOff = await untilDonations((d) => d.gate === "donations_off", 4000);
    check("/bridge donations gameplay off: ворота сервиса → donations_off", gameOff && gateOff, { line: gameOff?.line, gate: (await donations()).gate });
    tC = Date.now();
    await sendWebhook(hook, hookSecret, { id: "e2e-off-1", user: "Петя", amount: 600, message: "!немезида Гриша второй" });
    const dC2 = await timedEv("webhookToOverlay", "webhook:e2e-off-1", tC);
    const viaPlugin = await direct.control("control.chaos", { effect: "taunt", params: { text: "мимо сервиса" }, source: "donation" });
    await sleep(600); // предел сервера — 2 команды в секунду от клиента
    const ownerCmd = await direct.control("control.chaos", { effect: "taunt", params: { text: "команда владельца" }, source: "app" });
    // внешний критик, раунд 0: пустой и иначе написанный источник — тоже зрители (раньше проходили как владелец)
    await sleep(600);
    const noSource = await direct.control("control.chaos", { effect: "taunt", params: { text: "без источника" } });
    await sleep(600);
    const oddCase = await direct.control("control.chaos", { effect: "taunt", params: { text: "Donation с большой" }, source: "Donation" });
    await sleep(1500);
    check("донаты выключены в плагине: донат — overlay_only (donations_off)", dC2?.m.d.status === "overlay_only" && dC2.m.d.reason === "donations_off", dC2?.m.d);
    check("плагин сам отклоняет control.chaos от зрителей (donations_off), команда владельца проходит", viaPlugin.ok === false && viaPlugin.reason === "donations_off" && ownerCmd.ok === true, { viewer: viaPlugin, owner: ownerCmd.ok });
    check(
      "плагин: пустой источник и «Donation» — зрители (donations_off), в чат не попали",
      noSource.ok === false && noSource.reason === "donations_off" && oddCase.ok === false && oddCase.reason === "donations_off" &&
        !obs.chat.some((c) => c.at >= tC && (c.text.includes("без источника") || c.text.includes("с большой"))),
      { noSource, oddCase },
    );
    check(
      "донаты выключены: новой немезиды нет, «мимо сервиса» не прозвучало",
      !obs.spawns.some((s) => s.at >= tC && s.name !== "text_display") && !obs.chat.some((c) => c.at >= tC && c.text.includes("мимо сервиса")),
      obs.spawns.filter((s) => s.at >= tC).map((s) => s.name),
    );
    await server.query("bridge donations gameplay on", /донаты: (\{.*\})/, 3000);
    check("/bridge donations gameplay on: ворота снова открыты", await untilDonations((d) => d.gate === "open", 4000), (await donations()).gate);

    // ---------------------------------------------------------------- D. CLEAN RUN посреди очереди
    server.command(`kill @e[type=!minecraft:player,tag=!${SPEAKER}]`);
    await sleep(1500);
    const hotbarD = hotbar();
    const statsD = await pluginStats();
    let tD = Date.now();
    let fromD = feed.length;
    await sendWebhook(hook, hookSecret, { id: "e2e-cancel-curse", user: "Отменщик", amount: 300, message: "!проклятие хотбар" });
    await sendWebhook(hook, hookSecret, { id: "e2e-cancel-nem", user: "Немезидник", amount: 1000, message: "!немезида Финал" });
    await sendWebhook(hook, hookSecret, { id: "e2e-cancel-pool", user: "Копилка", amount: 100, message: "!мутация берсерк" });
    const dPool = await donationEv("webhook:e2e-cancel-pool");
    const curseTel = await waitFeed((m) => m.t === "chaos.event" && m.d.effect === "inventory_curse" && m.d.status === "telegraph", 6000, fromD);
    const qD = await donations();
    const live = { queue: qD.queue.map((q) => `${q.effect}:${q.status}`), pools: Object.keys(qD.pools) };
    check("перед переходом: проклятие в предупреждении, немезида в очереди, взнос в копилке", curseTel && live.queue.length === 2 && dPool?.m.d.status === "pooled" && live.pools.includes("boss_mutation"), live);
    const tSwitch = Date.now();
    const toClean = await api("/mode", { method: "POST", body: { mode: "clean" }, token: opTok });
    const cancelled = await until(() => {
      const c = feed.slice(fromD).filter((x) => x.m.t === "chaos.event" && x.m.d.status === "cancelled");
      return c.length >= 2 ? c : null;
    }, 3000);
    if (cancelled) lat("cleanToCancelled", Math.max(...cancelled.map((x) => x.at)) - tSwitch);
    check(
      "POST /mode clean: проклятие и немезида cancelled (clean_mode) у оверлея",
      toClean.status === 200 && cancelled && cancelled.every((x) => x.m.d.reason === "clean_mode") && new Set(cancelled.map((x) => x.m.d.effect)).size === 2,
      cancelled?.map((x) => x.m.d),
    );
    await sleep(8000); // дольше любого предупреждения: отложенного срабатывания нет
    const statsD2 = await pluginStats();
    const stD = await state();
    const newD = obs.spawns.filter((s) => s.at >= tD && s.name !== "text_display");
    check(
      "после отмены: в мире ничего не появилось, хотбар тот же, плагин не исполнял ни проклятия, ни немезиды",
      newD.length === 0 && hotbar() === hotbarD &&
        (statsD2?.chaos?.executed?.inventory_curse ?? 0) === (statsD?.chaos?.executed?.inventory_curse ?? 0) &&
        (statsD2?.chaos?.executed?.nemesis ?? 0) === (statsD?.chaos?.executed?.nemesis ?? 0),
      { spawned: newD.map((s) => s.name), hotbar: hotbar() === hotbarD, executed: statsD2?.chaos?.executed },
    );
    check(
      "после отмены: очередь и копилки пусты, донаты учтены как cancelled, потерь нет",
      stD?.donations?.queue?.length === 0 && Object.keys(stD.donations.pools ?? {}).length === 0 && stD.donations.audit.inFlight === 0 && stD.donations.audit.lost === 0 && stD.donations.audit.byState.cancelled >= 3,
      stD?.donations?.audit,
    );
    tD = Date.now();
    const rD = await sendWebhook(hook, hookSecret, { id: "e2e-after-clean", user: "Петя", amount: 600, message: "!немезида" });
    const dD = await donationEv("webhook:e2e-after-clean");
    if (dD) lat("webhookToOverlay", dD.at - tD);
    check("CLEAN RUN после отмены: новый донат — overlay_only (clean_mode)", rD.status === 200 && dD?.m.d.status === "overlay_only" && dD.m.d.reason === "clean_mode", dD?.m.d);

    // ---------------------------------------------------------------- E. обрыв DonationAlerts, поток вебхуков, итог
    const reconnectsBefore = (await donations()).adapters.donationalerts.reconnects ?? 0;
    fake.dropAll();
    const daBack = (await untilDonations(({ adapters: { donationalerts: s } }) => s.state === "subscribed" && (s.reconnects ?? 0) > reconnectsBefore, 20000))?.adapters.donationalerts;
    const tE = Date.now();
    const daAfter = fake.donate({ username: "Дима", amount: 50, message: "после обрыва" });
    const dE = await donationEv(`donationalerts:${daAfter.id}`);
    if (dE) lat("daToOverlay", dE.at - tE);
    check("DonationAlerts: обрыв сокета → переподключение → донат дошёл", daBack && dE, { status: daBack && { state: daBack.state, reconnects: daBack.reconnects }, ev: dE?.m.d.status });

    const burst = await Promise.all(Array.from({ length: 60 }, (_, i) => sendWebhook(hook, "x".repeat(40), { id: `e2e-burst-${i}`, amount: 1 })));
    const codes = burst.reduce((o, r) => ((o[r.status] = (o[r.status] ?? 0) + 1), o), {});
    check("поток 60 вебхуков разом: часть отсечена 429 (rate_limited), остальные 401", (codes[429] ?? 0) >= 1 && (codes[429] ?? 0) + (codes[401] ?? 0) === 60, codes);
    metrics.burst = codes;

    await sleep(1500);
    const stE = await state();
    const d = stE?.donations;
    metrics.donations = d && {
      audit: d.audit,
      overlayOnly: d.overlayOnly,
      adapters: Object.fromEntries(Object.entries(d.adapters).map(([k, v]) => [k, { accepted: v.accepted, duplicates: v.duplicates, invalid: v.invalid, rejected: v.rejected, ...(v.state ? { state: v.state, reconnects: v.reconnects } : {}) }])),
      antispam: d.antispam,
      moderation: d.moderation && { ttsDelaySec: d.moderation.ttsDelaySec, pending: d.moderation.pending, blocked: d.moderation.blocked, stats: d.moderation.stats },
      stats: { received: d.stats.received, gameplay: d.stats.gameplay, sent: d.stats.sent, executed: d.stats.executed, failed: d.stats.failed, cancelled: d.stats.cancelled, swallowed: d.stats.swallowed, published: d.stats.published },
    };
    check("итог очереди: всё учтено (final = received), в работе 0, потерь 0", d && d.audit.final === d.audit.received && d.audit.inFlight === 0 && d.audit.lost === 0, d?.audit);
    const events = await api("/events?types=donation.event", { token: overlayTok });
    check("журнал /api/v1/events: донаты для сайта", events.status === 200 && events.body?.events?.length >= 15, events.body?.events?.length);

    // ---------------------------------------------------------------- F. страница оверлея
    if (page) {
      const counts = await page.evaluate(() => window.__overlayFeedCounts ?? null);
      // счётчики живого воркера страницы: сообщений моста, донатов и событий заказов, отданных отрисовке
      metrics.overlayPage = counts && { messages: counts.messages, donations: counts.donations, chaos: counts.chaos };
      const wsDonations = feed.filter((x) => x.m.t === "donation.event").length;
      check(
        "страница оверлея получила донаты и заказы (живой источник, тот же поток)",
        counts && counts.donations === wsDonations && counts.chaos >= 10,
        { page: metrics.overlayPage, client: wsDonations },
      );
      check("на странице оверлея нет ошибок", pageErrors.length === 0, pageErrors.slice(0, 5));
    }

    const sum = await pluginStats();
    metrics.plugin = sum && { executed: sum.chaos?.executed, failed: sum.chaos?.failed, errors: sum.chaos?.errors, donations: sum.chaos?.donations, execMaxMs: sum.chaos?.execMaxMs };
    check("/bridge: ошибок хаоса нет, флаги донатов включены", sum?.chaos?.errors === 0 && sum.chaos.donations?.triggerGameplay === true && sum.chaos.donations?.showTextInWorld === true, sum?.chaos);
    const pluginWarn = server.lines.filter((l) => (/\[MaincraftBridge\]/.test(l.line) && /\b(WARN|ERROR)\b/.test(l.line)) || /at maincraft\.bridge\./.test(l.line));
    check("в логе сервера нет предупреждений и исключений плагина", pluginWarn.length === 0, pluginWarn.slice(0, 5).map((l) => l.line));
    const leaked = [bridgeSecret, apiSecret, hookSecret, da.token].some((s) => serviceLogs.some((l) => l.includes(s)) || server.lines.some((l) => l.line.includes(s)));
    check("секреты (мост, API, вебхук, токен DonationAlerts) не попали ни в лог сервиса, ни в лог сервера", !leaked, null);
    metrics.serviceLog = serviceLogs.filter((l) => /донат/i.test(l)).slice(-10).map((l) => l.replace(/^\S+ /, ""));
  } catch (e) {
    check("тест дошёл до конца", false, e?.stack ?? String(e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (bot) {
      const ended = new Promise((r) => bot.once("end", r));
      bot.quit();
      await within(ended, 3000);
    }
    overlay?.stop();
    direct?.stop();
    if (service) await service.close().catch(() => {});
    if (fake) await fake.close().catch(() => {});
    const exit = await server.stop();
    check("сервер остановился штатно (код 0)", exit.code === 0 && !exit.killed, exit);
    metrics.totalS = Math.round((Date.now() - t0) / 100) / 10;
    if (!keep) rmSync(dir, { recursive: true, force: true });
    else console.log(`каталог сервера сохранён: ${dir}`);
  }
  for (const [k, xs] of Object.entries(metrics.latencyMs)) metrics.latencyMs[k] = stat(xs);
  const report = { paper: `${VERSION}-${BUILD}`, plugin: basename(plugin), service: service?.kind ?? null, pass: checks.every((c) => c.ok), checks: checks.length, failed: checks.filter((c) => !c.ok), metrics };
  if (jsonOut) {
    mkdirSync(dirname(resolve(jsonOut)), { recursive: true });
    writeFileSync(resolve(jsonOut), `${JSON.stringify({ ...report, all: checks }, null, 2)}\n`);
  }
  console.log(JSON.stringify(report.metrics, null, 2));
  console.log(`${report.pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await main();
  process.exitCode = report?.pass ? 0 : 1;
}

export { main };
