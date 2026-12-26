#!/usr/bin/env node
/**
 * Бенчмарк живого оверлея show-сервиса на Linux без GUI (M9). Цепочка как на сервере:
 * эмулятор моста плагина Paper (мир 20 Гц, HUD бота, Директор, Варден, воздействия, карточки мобов) →
 * show-сервис → оверлей по адресу /overlay?token=… в headless Chromium, как его открывает OBS Browser Source
 * (1920×1080). Донаты приходят в сервис подписанными вебхуками и проходят очередь и модерацию (donation-feed.mjs).
 *
 * Сервис — на Node, в этом же процессе; с SHOW_SERVICE_BIN=rust/target/release/maincraft-show — на Rust.
 *
 * Сценарии:
 * - live-nominal — 20 мобов, 4 доната/с (+ всплеск 8 донатов каждые 10 с), воздействие раз в 2 с;
 * - live-heavy — 100 мобов, 20 донатов/с, 2 воздействия/с (запас ×5).
 *
 * Пороги (код 1 при нарушении), как у stress-60fps: P99 работы кадра ≤ 16.67 мс, 0 кадров > 33.3 мс, пропусков
 * vsync ≤ 1 % кадров, FPS ≥ 58, 0 long tasks, 0 ошибок консоли, ни одного потерянного доната. В GitHub Actions
 * причина провала печатается ещё и аннотацией `::error`: у каждой паузы — чем был занят главный поток и стоял ли
 * процессор хоста. Окно, которое испортил только хост, замеряется заново (frame-stalls.mjs). Плюс для живого
 * источника:
 * - связь оверлея с сервисом открылась один раз и не рвалась;
 * - сквозная сверка: сервис принял донатов, текстов и воздействий = пришло в воркер оверлея (после окна замера —
 *   пауза на доставку); в окне: отдано воркером = пришло на главный поток = в виджетах;
 * - на радаре столько сущностей, сколько в мире плагина;
 * - задержка ретрансляции плагин → сервис → клиент (зонд роли overlay в Node): P99 ≤ 250 мс.
 *
 * Режим --url — тот же замер кадров на настоящем сервисе (без эмулятора и сверки доставки): адрес оверлея
 * с токеном, как в OBS. Токен в вывод и JSON не попадает.
 *
 *   node scripts/bench/linux-overlay.mjs [--seconds 20] [--only live-nominal|live-heavy] [--json docs/bench/m9/linux-overlay.json]
 *   node scripts/bench/linux-overlay.mjs --url "http://127.0.0.1:8790/overlay?token=…" [--seconds 30]
 */
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startBridgeServer, issueToken } from "../../modules/bridge/src/server.js";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { startService } from "../../modules/show-service/harness/start.mjs";
import { percentile } from "../../modules/core/src/stats.js";
import { clockTicks, procStat } from "../../server-pack/scripts/proc-sampler.mjs";
import { donationFeed, feedSettings } from "./donation-feed.mjs";
import { frameProblems, printFrameVerdict, recordStalls, steadyMeasure } from "./frame-stalls.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const SECONDS = Number(opt("seconds", "20"));
const ONLY = opt("only", null);
const JSON_OUT = opt("json", null);
const URL_ARG = opt("url", null);

export const SCENARIOS = [
  { name: "live-nominal", mobs: 20, dps: 4, burstEvery: 10, burst: 8, chaosPerSec: 0.5 },
  { name: "live-heavy", mobs: 100, dps: 20, burstEvery: 0, burst: 0, chaosPerSec: 2 },
];

const KINDS = ["zombie", "skeleton", "spider", "creeper", "enderman", "witch", "drowned", "husk", "stray", "pillager"];
const EFFECTS = [
  { effect: "nemesis", amount: 300 },
  { effect: "taunt", amount: 100, text: "ты не уйдёшь" },
  { effect: "inventory_curse", amount: 250, variant: "rotten_food" },
  { effect: "boss_mutation", amount: 500, archetype: "brute" },
  { effect: "warden_lure", amount: 400 },
  { effect: "menace_surge", amount: 200 },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = () => randomBytes(32).toString("base64url");

/** Перцентиль задержек (линейная интерполяция, как везде в modules/core); пусто — null. */
const pct = (sorted, p) => (sorted.length ? Math.round(percentile(sorted, p) * 100) / 100 : null);

async function cdpMetrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

/** Эмулятор моста плагина: мир 20 Гц и события в форме Bridge Protocol v1 (как MaincraftBridge 0.5). */
async function pluginEmulator(sc, bridgeSecret) {
  const srv = await startBridgeServer({ secret: bridgeSecret, mode: "show", controls: {} });
  const hub = srv.hub;
  const STREAMER = 4242;
  const mobs = Array.from({ length: sc.mobs }, (_, i) => ({
    id: 5000 + i,
    type: KINDS[i % KINDS.length],
    r: 6 + (i % 17) * 1.7,
    w: (0.4 + (i % 7) * 0.11) * (i % 2 ? 1 : -1),
    phase: i * 0.7,
    flags: i === 0 ? 4 : i % 5 === 0 ? 2 : i % 3 === 0 ? 8 : 0,
  }));
  const ents = [{ id: STREAMER, type: "player", x: 0, y: 64, z: 0, yaw: 0, hp: 18, maxHp: 20, flags: 0 }, ...mobs.map((m) => ({ id: m.id, type: m.type, x: 0, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: m.flags }))];
  let tick = 0;
  let chaosSent = 0;
  let chaosAcc = 0;
  let chaosOn = false; // воздействия — только когда оверлей уже подключён (сверка «опубликовано = дошло»)
  const timer = setInterval(() => {
    tick++;
    hub.tick = tick;
    const t = tick / 20;
    ents[0].x = Math.sin(t * 0.2) * 8;
    ents[0].z = Math.cos(t * 0.17) * 8;
    ents[0].yaw = (tick * 3) % 360;
    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      const e = ents[i + 1];
      e.x = ents[0].x + Math.cos(m.phase + t * m.w) * m.r;
      e.z = ents[0].z + Math.sin(m.phase + t * m.w) * m.r;
      e.yaw = ((m.phase + t * m.w) * 57.3) % 360;
    }
    hub.world(ents);
    if (tick % 10 === 0)
      hub.publish("bot.status", {
        username: "Streamer",
        entityId: STREAMER,
        health: 14 + (tick % 7),
        maxHealth: 20,
        food: 17,
        armor: 12,
        inventory: [
          { name: "diamond_sword", count: 1 },
          { name: "bread", count: 12 },
        ],
        curses: tick % 400 < 200 ? ["rotten_food"] : [],
      });
    if (tick % 20 === 0) {
      hub.publish("director.state", { menace: 40 + 30 * Math.sin(t / 15), phase: ["calm", "build", "peak", "relax"][Math.floor(t / 15) % 4], risk: 0.2, intents: [] });
      hub.publish("warden.state", { present: true, pose: "roaming", angerLevel: "agitated", anger: 50 + (tick % 40), dist: 18.5, hunting: false });
      hub.publish("telemetry.server", { tps: 20, mspt: { p50: 2, p95: 3, p99: 4 }, players: 1, entities: ents.length, mode: hub.mode });
    }
    if (tick % 100 === 0) {
      const m = mobs[(tick / 100) % mobs.length];
      hub.publish("persona.update", { entityId: m.id, name: `Моб ${m.id}`, type: m.type, emotion: "злость", likes: ["тьма"], hates: ["факелы", "свет"], thought: "я найду тебя" });
    }
    if (chaosOn) {
      chaosAcc += sc.chaosPerSec / 20;
      while (chaosAcc >= 1) {
        chaosAcc -= 1;
        const e = EFFECTS[chaosSent % EFFECTS.length];
        chaosSent++;
        hub.publish("chaos.event", {
          id: `bench-${chaosSent}`,
          source: "donation",
          effect: e.effect,
          amount: e.amount,
          viewer: `зритель${chaosSent % 50}`,
          status: "executed",
          reason: null,
          target: e.effect === "warden_lure" ? null : { name: "Моб", type: "zombie" },
          ...(e.text ? { text: e.text } : {}),
          ...(e.variant ? { variant: e.variant } : {}),
          ...(e.archetype ? { archetype: e.archetype } : {}),
          sentAt: Date.now(),
        });
      }
    }
    hub.flush();
    hub.sweep();
  }, 50);
  return {
    srv,
    entities: ents.length,
    get chaosSent() {
      return chaosSent;
    },
    startEvents() {
      chaosOn = true;
    },
    stopEvents() {
      chaosOn = false;
    },
    async close() {
      clearInterval(timer);
      await srv.close();
    },
  };
}

/** CPU за окно, % одного ядра: этот процесс и, если сервис — отдельный процесс, он сам. */
function cpuMeter(servicePid) {
  const t0 = performance.now();
  const own = process.cpuUsage();
  const ticks = servicePid && procStat(servicePid).ticks;
  return () => {
    const share = (ms) => Math.round((ms / (performance.now() - t0)) * 1000) / 10;
    const { user, system } = process.cpuUsage(own);
    return {
      nodeCpuPct: share((user + system) / 1000), // эмулятор плагина, зонд, поток донатов и сервис на Node
      serviceCpuPct: servicePid ? share(((procStat(servicePid).ticks - ticks) * 1000) / clockTicks()) : null,
    };
  };
}

/** Что из опубликованного не дошло до оверлея, и другие нарушения, кроме кадров. */
function deliveryProblems(result, errors) {
  const problems = [];
  const lost = (what, { published, worker }) => published !== worker && problems.push(`${what}: опубликовано ${published}, дошло до оверлея ${worker}`);
  const { donations: pd, chaos: pc } = result.pipeline;
  const { donations, texts, chaos, link, worldEntities, refused } = result.delivery;
  if (errors.length) problems.push(`ошибок консоли: ${errors.length}`);
  if (refused.length) problems.push(`вебхук не принял донаты: ${refused[0]}`);
  if (result.donations.lost !== 0) problems.push(`потеряно донатов в очереди оверлея: ${result.donations.lost}`);
  if (pd.sent !== pd.received || pd.received !== pd.pushed) problems.push(`донаты в окне: воркер ${pd.sent}, главный поток ${pd.received}, очередь ${pd.pushed}`);
  if (pc.sent !== pc.received || pc.received !== pc.applied) problems.push(`воздействия в окне: воркер ${pc.sent}, главный поток ${pc.received}, доска ${pc.applied}`);
  lost("донаты", donations);
  lost("тексты донатов", texts);
  lost("воздействия", chaos);
  const states = (link?.changes ?? []).map((c) => c.state);
  if (link?.state !== "open" || states.filter((s) => s === "open").length !== 1 || states.some((s) => s !== "open" && s !== "connecting")) problems.push(`связь оверлея: ${states.join(" → ") || "нет данных"}`);
  if (result.entities !== worldEntities) problems.push(`на радаре ${result.entities} сущностей, в мире ${worldEntities}`);
  if (!(pd.sent > 0) || !(pc.sent > 0)) problems.push("в окне замера не было донатов или воздействий");
  const relay = result.service.relayMs;
  if (!(relay.samples > 0) || relay.p99 > 250) problems.push(`задержка ретрансляции P99 ${relay.p99} мс`);
  return problems;
}

export async function runLinuxOverlay({ seconds = SECONDS, ...sc }) {
  const bridgeSecret = secret();
  const apiSecret = secret();
  const plugin = await pluginEmulator(sc, bridgeSecret);
  const feed = feedSettings();
  const service = await startService({ ...feed.env, SHOW_API_SECRET: apiSecret, SHOW_BRIDGE_URL: plugin.srv.url, MAINCRAFT_BRIDGE_SECRET: bridgeSecret, SHOW_HTTP_PORT: "0" });
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const overlayToken = issueToken(apiSecret, { role: "overlay", exp, sub: "obs" });
  const relay = [];
  const probe = new BridgeClient({
    url: service.url,
    token: issueToken(apiSecret, { role: "overlay", exp, sub: "probe" }),
    role: "overlay",
    want: ["chaos"],
    onMessage: (m) => {
      if (m.t === "chaos.event" && typeof m.d.sentAt === "number") relay.push(Date.now() - m.d.sentAt);
    },
  });
  probe.start();
  const browser = await chromium.launch();
  const recorder = await recordStalls(browser);
  const errors = [];
  let donations = null;
  try {
    let linked = false;
    for (let i = 0; i < 200 && !linked; i++, await sleep(20)) linked = probe.state === "open" && (await service.ready());
    if (!linked) throw new Error("сервис не подключился к эмулятору плагина");
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    // как в OBS: короткий адрес сервиса, редирект на страницу оверлея с source=live и тем же токеном
    await page.goto(`${service.httpUrl}/overlay?token=${encodeURIComponent(overlayToken)}&bench=${seconds}`);
    // события до подключения оверлея не доставляются (мост не хранит их для новых клиентов): источники — после
    await page.waitForFunction(() => window.__overlayLink?.state === "open", null, { timeout: 30000, polling: 20 });
    donations = donationFeed(service.httpUrl, feed.secret, sc);
    plugin.startEvents();
    await page.waitForFunction(() => window.__overlayMeasuring, null, { timeout: 60000, polling: 20 });
    const m0 = await cdpMetrics(cdp);
    const cpu = cpuMeter(service.pid);
    const loop = monitorEventLoopDelay({ resolution: 1 });
    loop.enable();
    relay.length = 0;
    const t0 = Date.now();
    await page.waitForFunction(() => window.__overlayResult, null, { timeout: (seconds + 30) * 1000, polling: 20 });
    const wallSec = (Date.now() - t0) / 1000;
    const m1 = await cdpMetrics(cdp);
    const used = cpu();
    loop.disable();
    const result = await page.evaluate(() => window.__overlayResult);
    const stalls = await recorder.explain(result.stalls);
    // остановить источники и дождаться доставки всего опубликованного
    plugin.stopEvents();
    const { sent, refused } = await donations.stop();
    const final = await page.evaluate(() => ({ counts: window.__overlayFeedCounts ?? null, link: window.__overlayLink ?? null }));
    const busy = (k) => Math.round(((m1[k] - m0[k]) * 1000 * 100) / wallSec) / 100;
    result.mainThreadMsPerSec = { task: busy("TaskDuration"), script: busy("ScriptDuration"), layout: busy("LayoutDuration"), style: busy("RecalcStyleDuration") };
    const relaySorted = [...relay].sort((a, b) => a - b);
    const state = await service.state();
    result.service = {
      kind: service.kind,
      ...used,
      eventLoopP99Ms: Math.round((loop.percentile(99) / 1e6) * 100) / 100,
      eventLoopMaxMs: Math.round((loop.max / 1e6) * 100) / 100,
      relayMs: { samples: relay.length, p50: pct(relaySorted, 50), p99: pct(relaySorted, 99), max: relaySorted.at(-1) ?? null },
      clients: state.clients,
      upstreamReconnects: state.upstream.reconnects,
    };
    result.delivery = {
      donations: { published: sent.donations, worker: final.counts?.donations ?? null },
      texts: { published: sent.texts, worker: final.counts?.texts ?? null },
      chaos: { published: plugin.chaosSent, worker: final.counts?.chaos ?? null },
      refused,
      link: final.link,
      worldEntities: plugin.entities,
    };
    const timing = frameProblems(result);
    const problems = deliveryProblems(result, errors);
    return { ...result, stalls, scenario: sc.name, chromium: browser.version(), consoleErrors: errors, problems: [...timing, ...problems], timingOnly: problems.length === 0, pass: timing.length + problems.length === 0 };
  } finally {
    donations?.cancel();
    probe.stop();
    await recorder.stop();
    await browser.close();
    await service.close();
    await plugin.close();
  }
}

/** Адрес без токена: для вывода и отчёта. */
export function redactUrl(raw) {
  const u = new URL(raw);
  if (u.searchParams.has("token")) u.searchParams.set("token", "***");
  return u.toString();
}

/** Замер кадров оверлея на настоящем сервисе (--url). */
export async function runExternal(raw, seconds = SECONDS) {
  const u = new URL(raw);
  u.searchParams.set("bench", String(seconds));
  const browser = await chromium.launch();
  const recorder = await recordStalls(browser);
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(u.toString());
    await page.waitForFunction(() => window.__overlayMeasuring, null, { timeout: 60000, polling: 20 });
    const m0 = await cdpMetrics(cdp);
    const t0 = Date.now();
    await page.waitForFunction(() => window.__overlayResult, null, { timeout: (seconds + 30) * 1000, polling: 20 });
    const wallSec = (Date.now() - t0) / 1000;
    const m1 = await cdpMetrics(cdp);
    const result = await page.evaluate(() => ({ ...window.__overlayResult, link: window.__overlayLink ?? null }));
    const stalls = await recorder.explain(result.stalls);
    const busy = (k) => Math.round(((m1[k] - m0[k]) * 1000 * 100) / wallSec) / 100;
    result.mainThreadMsPerSec = { task: busy("TaskDuration"), script: busy("ScriptDuration"), layout: busy("LayoutDuration"), style: busy("RecalcStyleDuration") };
    const timing = frameProblems(result);
    const problems = [];
    if (errors.length) problems.push(`ошибок консоли: ${errors.length}`);
    if (result.donations.lost !== 0) problems.push(`потеряно донатов: ${result.donations.lost}`);
    if (result.source === "live" && result.link?.state !== "open") problems.push(`связь оверлея: ${result.link?.state ?? "нет данных"}${result.link?.changes?.at(-1)?.code ? ` (код ${result.link.changes.at(-1).code})` : ""}`);
    return { ...result, stalls, scenario: "url", url: redactUrl(raw), chromium: browser.version(), consoleErrors: errors, problems: [...timing, ...problems], timingOnly: problems.length === 0, pass: timing.length + problems.length === 0 };
  } finally {
    await recorder.stop();
    await browser.close();
  }
}

const TITLE = "оверлей 60 FPS";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && URL_ARG) {
  const r = await steadyMeasure(TITLE, () => runExternal(URL_ARG, SECONDS));
  const f = r.frame;
  console.log(`[url] ${r.url}, ${r.seconds} с, Chromium ${r.chromium} без окна, источник ${r.source}`);
  console.log(`  кадров ${f.frames}, FPS ${f.fps.toFixed(2)}`);
  console.log(`  work:     P50 ${f.work.p50} | P95 ${f.work.p95} | P99 ${f.work.p99} | max ${f.work.max} мс; > 16.67: ${f.overBudget}, > 33.3: ${f.overFreeze}`);
  console.log(`  interval: P50 ${f.interval.p50} | P95 ${f.interval.p95} | P99 ${f.interval.p99} | max ${f.interval.max} мс; пропуски vsync: ${f.dropped}, > 33.3: ${f.freezes}`);
  console.log(`  long tasks: ${r.longTasks.count}; радар: ${r.entities ?? "—"} сущностей; связь: ${r.link?.state ?? "—"}`);
  printFrameVerdict(TITLE, r);
  if (JSON_OUT) {
    mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true });
    writeFileSync(resolve(JSON_OUT), JSON.stringify({ generatedAt: new Date().toISOString(), node: process.version, pass: r.pass, runs: [r] }, null, 2) + "\n");
  }
  process.exitCode = r.pass ? 0 : 1;
} else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runs = [];
  for (const sc of SCENARIOS.filter((x) => !ONLY || x.name === ONLY)) {
    const r = await steadyMeasure(TITLE, () => runLinuxOverlay({ seconds: SECONDS, ...sc }));
    runs.push(r);
    const f = r.frame;
    const s = r.service;
    console.log(`[${sc.name}] ${sc.mobs} мобов, донаты ${sc.dps}/с${sc.burst ? ` (+${sc.burst} каждые ${sc.burstEvery} с)` : ""}, воздействия ${sc.chaosPerSec}/с, ${r.seconds} с, Chromium ${r.chromium} без окна`);
    console.log(`  кадров ${f.frames}, FPS ${f.fps.toFixed(2)}`);
    console.log(`  work:     P50 ${f.work.p50} | P95 ${f.work.p95} | P99 ${f.work.p99} | max ${f.work.max} мс; > 16.67: ${f.overBudget}, > 33.3: ${f.overFreeze}`);
    console.log(`  interval: P50 ${f.interval.p50} | P95 ${f.interval.p95} | P99 ${f.interval.p99} | max ${f.interval.max} мс; пропуски vsync: ${f.dropped}, > 33.3: ${f.freezes}`);
    console.log(`  long tasks: ${r.longTasks.count}; главный поток, мс/с: всего ${r.mainThreadMsPerSec.task}, скрипт ${r.mainThreadMsPerSec.script}`);
    console.log(`  радар: ${r.entities} сущностей; донаты: пришло ${r.donations.pushed}, карточек ${r.donations.cards}, сводок ${r.donations.summaries}, потеряно ${r.donations.lost}`);
    console.log(`  доставка: ${JSON.stringify({ donations: r.delivery.donations, texts: r.delivery.texts, chaos: r.delivery.chaos })}; связь: ${(r.delivery.link?.changes ?? []).map((c) => c.state).join(" → ")}`);
    const cpu = s.serviceCpuPct == null ? `сервис на Node вместе с эмулятором плагина: CPU ${s.nodeCpuPct}%` : `сервис на Rust: CPU ${s.serviceCpuPct}%, эмулятор плагина ${s.nodeCpuPct}%`;
    console.log(`  ${cpu} одного ядра; event loop P99 ${s.eventLoopP99Ms} мс; ретрансляция P50 ${s.relayMs.p50} | P99 ${s.relayMs.p99} | max ${s.relayMs.max} мс (${s.relayMs.samples})`);
    printFrameVerdict(TITLE, r);
  }
  const pass = runs.length > 0 && runs.every((r) => r.pass);
  if (JSON_OUT) {
    mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true });
    writeFileSync(resolve(JSON_OUT), JSON.stringify({ generatedAt: new Date().toISOString(), node: process.version, pass, runs }, null, 2) + "\n");
  }
  console.log(pass ? "PASS" : "FAIL");
  process.exitCode = pass ? 0 : 1;
}
