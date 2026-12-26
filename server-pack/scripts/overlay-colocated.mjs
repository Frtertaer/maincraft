#!/usr/bin/env node
/**
 * Оверлей рядом с живым Paper (M14): сколько стоят машине сервера Browser Source и кодирование трансляции и держит
 * ли каждый свой темп, когда всё работает вместе.
 *
 *   node server-pack/scripts/overlay-colocated.mjs --accept-eula [--seconds 30] [--mobs 24] [--seed 20261212]
 *        [--x264-preset veryfast] [--no-x264] [--x264-strict] [--json <файл>]
 *
 * --accept-eula обязателен: запуская сервер Minecraft, вы соглашаетесь с Minecraft EULA (https://aka.ms/MinecraftEULA).
 * Изоляция как в paper-it.mjs и director-stress.mjs: временный каталог, только 127.0.0.1, случайные порты (25565
 * запрещён), offline-mode, случайные секреты только в окружении процессов.
 *
 * Цепочка как у стримера на одной машине: Paper 1.21.1-133 с плагином MaincraftBridge, бот-стример (Mineflayer,
 * бессмертный, рубит мобов), show-сервис с ИИ-Директором в SHOW MODE (--mobs мобов на сцене), вебхуки донатов — 4 в
 * секунду (всплеск 8 каждые 10 с) и насмешка раз в 2 с; оверлей /overlay?token=… в headless Chromium 1920×1080, как OBS
 * Browser Source; кодировщик — ffmpeg с libx264, 1080p60, 6 Мбит/с, в реальном времени (-re), как трансляция из OBS.
 * Источник кадров у кодировщика синтетический (testsrc2): захват экрана без GUI не сделать, а нагрузка на CPU та же.
 *
 * Сервис — на Node, в процессе бенчмарка; с SHOW_SERVICE_BIN=rust/target/release/maincraft-show — на Rust, своим
 * процессом, как на сервере стримера.
 *
 * Фазы по --seconds каждая:
 *   A paper          — сервер, бот, Директор и сервис; без браузера и кодировщика;
 *   B paper+overlay  — плюс оверлей в Chromium;
 *   C +x264          — плюс кодировщик (--no-x264 — без фазы C).
 * В каждой фазе:
 *   - TPS по счётчику тиков и часам сервера, P99 MSPT по каждому тику окна (телеметрия плагина, как director-stress);
 *   - CPU (% одного ядра; 100 % — одно ядро целиком) и память процессов из /proc: Paper (JVM), Chromium (все
 *     процессы браузера: PSS — без двойного счёта общих страниц, и сумма RSS), ffmpeg, Node (бот, драйвер Playwright
 *     и, если сервис на Node, он с Директором); сервис на Rust и его Директор — отдельно;
 *   - кадры оверлея тем же замером, что scripts/bench/linux-overlay.mjs (?bench=N на странице): FPS, P99 работы
 *     кадра, long tasks;
 *   - темп кодировщика: кадров в секунду (60 — успевает в реальном времени);
 *   - чем был занят главный поток оверлея в каждой паузе и стоял ли процессор хоста (scripts/bench/frame-stalls.mjs).
 *     Фаза, которую испортила только остановка ядра, замеряется заново. Нагрузка сервера и x264 — часть сцены, на
 *     неё паузы не списываются: нужен сторож с приоритетом реального времени (root или chrt с cap_sys_nice).
 * Пороги — как у director-stress и рубрики критика: TPS ≥ 19.5 и P99 MSPT < 35 мс во всех фазах; оверлей ≥ 58 FPS,
 * P99 работы кадра ≤ 16.67 мс, 0 long tasks, 0 ошибок консоли. Кодировщик, который не успевает в реальном времени, —
 * свойство машины, а не проекта: в отчёте это предупреждение (--x264-strict — ошибка). Код выхода 0 — все проверки
 * прошли.
 */
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { resolve, dirname, basename } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { paperBuild, pluginJar, until, sleep, VERSION, BUILD } from "./paper-it.mjs";
import { bootServer, placeStreamer, streamerBot, streamerFights, startDirectorService } from "./director-stress.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { percentile } from "../../modules/core/src/stats.js";
import { ProcSampler, descendants, processTable } from "./proc-sampler.mjs";
import { printCheck } from "./checks.mjs";
import { donationFeed, feedSettings } from "../../scripts/bench/donation-feed.mjs";
import { describeStalls, recordStalls, steadyMeasure } from "../../scripts/bench/frame-stalls.mjs";

const require = createRequire(import.meta.url);

export const THRESH = Object.freeze({ tps: 19.5, msptP99: 35, fps: 58, frameWorkP99: 16.67, x264Fps: 59 });
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ---------------------------------------------------------------------------------------------- кодировщик

/** ffmpeg: 1080p60 testsrc2 → libx264 6 Мбит/с в реальном времени, вывод в никуда; темп — из -progress. */
function startX264(preset) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-nostats", "-re",
    "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=60",
    "-c:v", "libx264", "-preset", preset, "-tune", "zerolatency", "-b:v", "6000k", "-maxrate", "6000k", "-bufsize", "12000k",
    "-pix_fmt", "yuv420p", "-g", "120", "-f", "null", "-progress", "pipe:1", "-",
  ];
  const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  const st = { frame: 0, at: performance.now(), errors: [] };
  createInterface({ input: proc.stdout }).on("line", (l) => {
    const m = /^frame=(\d+)/.exec(l);
    if (m) {
      st.frame = Number(m[1]);
      st.at = performance.now();
    }
  });
  createInterface({ input: proc.stderr }).on("line", (l) => st.errors.push(l));
  return {
    proc,
    st,
    mark: () => ({ frame: st.frame, at: st.at }),
    stop: () => new Promise((res) => {
      if (proc.exitCode !== null) return res();
      proc.once("exit", () => res());
      proc.kill("SIGTERM");
      setTimeout(() => proc.exitCode === null && proc.kill("SIGKILL"), 3000);
    }),
  };
}

// ---------------------------------------------------------------------------------------------- замер фазы

function tickRate(tel) {
  if (tel.length < 2) return null;
  const a = tel[0];
  const b = tel.at(-1);
  return b.ts > a.ts ? ((b.tick - a.tick) / (b.ts - a.ts)) * 1000 : null;
}

function stat(xs) {
  if (!xs.length) return null;
  return { p50: r2(percentile(xs, 50)), p99: r2(percentile(xs, 99)), max: r2(Math.max(...xs)), n: xs.length };
}

/**
 * Ждать установившегося режима: генерация чанков вокруг стримера и первые волны Директора дают пики MSPT, и фаза A
 * без этого мерила бы прогрев, а не сервер. Готово — P99 MSPT < 25 мс и TPS ≥ 19.8 за последние 5 с.
 */
async function settle(ctx, { minMs = 10_000, maxMs = 120_000 } = {}) {
  const t0 = Date.now();
  for (;;) {
    await sleep(1000);
    if (Date.now() - t0 < minMs) continue;
    const tel = ctx.telemetry.filter((x) => x.at > Date.now() - 5000);
    const ms = tel.flatMap((x) => x.d.msptLast ?? []);
    const rate = tickRate(tel);
    if (ms.length && percentile(ms, 99) < 25 && rate >= 19.8) return { s: r1((Date.now() - t0) / 1000), p99: r2(percentile(ms, 99)), tps: r2(rate) };
    if (Date.now() - t0 > maxMs) return { s: r1((Date.now() - t0) / 1000), timeout: true };
  }
}

/** Окно фазы: отсчёты процессов раз в секунду (память — раз в 5 с), пока не выполнится done() или не выйдет время. */
async function measureWindow(ctx, sampler, { seconds, done = null, x264 = null }) {
  sampler.start();
  const w0 = Date.now();
  const x0 = x264?.mark() ?? null;
  let i = 0;
  for (;;) {
    await sleep(1000);
    i++;
    sampler.sample({ mem: i % 5 === 1 });
    if (done ? await done() : Date.now() - w0 >= seconds * 1000) break;
    if (Date.now() - w0 > (seconds + 60) * 1000) break;
  }
  sampler.sample({ cpu: false, mem: true });
  const w1 = Date.now();
  const x1 = x264?.mark() ?? null;
  const tel = ctx.telemetry.filter((x) => x.at > w0 && x.at <= w1);
  const ms = tel.flatMap((x) => x.d.msptLast ?? []);
  return {
    windowS: r1((w1 - w0) / 1000),
    tps: r2(tickRate(tel)),
    mspt: stat(ms),
    directorAlive: tel.length ? r1(percentile(tel.map((x) => x.d.director ?? 0), 50)) : null,
    processes: sampler.summary(),
    ...(x0 && x1 && x1.at > x0.at ? { x264: { fps: r1(((x1.frame - x0.frame) / (x1.at - x0.at)) * 1000), frames: x1.frame - x0.frame } } : {}),
  };
}

const overlayOk = (o) => o.fps >= THRESH.fps && o.workMs.p99 <= THRESH.frameWorkP99 && o.longTasks === 0 && o.link === "open";

/** Оверлей в Chromium: страница с ?bench=N, окно замера — пока страница меряет кадры. */
async function overlayPhase(name, ctx, sampler, page, overlayUrl, seconds, x264 = null) {
  const u = new URL(overlayUrl);
  u.searchParams.set("bench", String(seconds));
  const recorder = await recordStalls(page.context().browser());
  try {
    return await overlayWindow(name, ctx, sampler, page, u, seconds, x264, recorder);
  } finally {
    await recorder.stop();
  }
}

async function overlayWindow(name, ctx, sampler, page, u, seconds, x264, recorder) {
  await page.goto(u.toString());
  await page.waitForFunction(() => window.__overlayLink?.state === "open", null, { timeout: 30_000, polling: 50 });
  await page.waitForFunction(() => window.__overlayMeasuring, null, { timeout: 60_000, polling: 20 });
  const win = await measureWindow(ctx, sampler, { seconds, x264, done: () => page.evaluate(() => Boolean(window.__overlayResult)) });
  const res = await page.evaluate(() => ({ ...window.__overlayResult, link: window.__overlayLink ?? null }));
  const stalls = await recorder.explain(res.stalls);
  const f = res.frame;
  win.overlay = {
    fps: r2(f.fps),
    frames: f.frames,
    workMs: f.work,
    intervalMs: f.interval,
    overBudget: f.overBudget,
    freezes: f.freezes,
    dropped: f.dropped,
    longTasks: res.longTasks.count,
    entities: res.entities ?? null,
    link: res.link?.state ?? null,
    problems: res.problems,
    stalls: describeStalls(stalls),
  };
  // без приоритета реального времени сторожа задерживают и соседи по сцене (x264, JVM) — это не хост
  const allHost = stalls.allHost && stalls.realtime;
  return { name, ...win, scenario: name, pass: overlayOk(win.overlay), timingOnly: win.overlay.link === "open", stalls: { ...stalls, allHost } };
}

/** Группы процессов для замера: сервер, кодировщик, а если сервис — отдельный процесс, то он и его Директор. */
function processGroups(paper, x264, servicePid) {
  const groups = { paper: [paper.pid], ffmpeg: x264 ? [x264.proc.pid] : [] };
  // Директор — потомок сервиса: в группу сервиса попадут только процессы, которых нет в прежних группах
  if (servicePid) Object.assign(groups, { director: descendants(servicePid, processTable()), service: [servicePid] });
  return groups;
}

function hostInfo() {
  const c = cpus();
  let ffmpeg;
  try {
    ffmpeg = execFileSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).split("\n")[0];
  } catch {
    ffmpeg = null;
  }
  return { cpus: c.length, cpu: c[0]?.model ?? null, memGb: Math.round(totalmem() / 2 ** 30), node: process.version, ffmpeg };
}

// ---------------------------------------------------------------------------------------------- запуск

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d = null) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : d;
  };
  if (!args.includes("--accept-eula")) {
    console.error("Бенчмарк запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
    process.exit(2);
  }
  const opts = {
    seconds: Number(opt("seconds", "30")),
    mobs: Number(opt("mobs", "24")),
    seed: Number(opt("seed", "20261212")),
    x264: !args.includes("--no-x264"),
    x264Preset: opt("x264-preset", "veryfast"),
    x264Strict: args.includes("--x264-strict"),
  };
  if (!(opts.seconds >= 5 && opts.seconds <= 600)) throw new Error("--seconds: 5–600");
  if (!/^(ultrafast|superfast|veryfast|faster|fast|medium)$/.test(opts.x264Preset)) throw new Error("--x264-preset: ultrafast … medium");
  const host = hostInfo();
  if (opts.x264 && !host.ffmpeg) {
    console.error("нет ffmpeg: поставьте его (apt install ffmpeg) или запустите с --no-x264");
    process.exit(2);
  }
  const jsonOut = opt("json");
  const checks = [];
  const warnings = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
    printCheck("overlay-colocated", name, ok, detail);
  };
  const report = { paper: `${VERSION}-${BUILD}`, host, opts, thresholds: THRESH, phases: [] };
  const paper = await paperBuild();
  const plugin = pluginJar();
  report.plugin = basename(plugin);

  const ctx = { seed: opts.seed, telemetry: [], obs: { spawns: [], gone: [], chat: [], kills: 0, deaths: 0 } };
  let tool = null;
  let svc = null;
  let browser = null;
  let x264 = null;
  let stopFight = () => {};
  let donations = null;
  let taunting = null;
  try {
    Object.assign(ctx, await bootServer({ seed: opts.seed, paper, plugin, log: console.log, motd: "maincraft overlay-colocated" }));
    process.on("exit", () => {
      if (ctx.server?.proc && !ctx.server.exit) ctx.server.proc.kill("SIGKILL");
      if (x264?.proc && x264.proc.exitCode === null) x264.proc.kill("SIGKILL");
    });
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    tool = new BridgeClient({
      url: ctx.url,
      token: issueToken(ctx.secret, { role: "tool", exp, sub: "overlay-colocated" }),
      role: "tool",
      onMessage: (m) => {
        if (m.t === "telemetry.server") ctx.telemetry.push({ at: Date.now(), tick: m.tick, ts: m.ts, d: m.d });
      },
    });
    tool.start();
    ctx.bot = await streamerBot(ctx, ctx.obs);
    await until(() => ctx.telemetry.length >= 3, 15_000, 100);
    const place = await placeStreamer(ctx, "forest", console.log);
    report.place = place;
    ctx.server.command("kill @e[type=!minecraft:player]");

    const feed = feedSettings();
    svc = await startDirectorService(ctx, { seedLabel: `colocated-${opts.seed}`, mobs: opts.mobs, labels: false, extraEnv: feed.env });
    report.service = svc.service.kind;
    const sw = await svc.app.control("control.mode", { mode: "show" });
    check("SHOW MODE через show-сервис (роль operator)", sw.ok === true, sw);
    stopFight = streamerFights(ctx.bot, { attacks: 0, attackErrors: 0 });
    const filled = await until(() => (ctx.telemetry.at(-1)?.d.director ?? 0) >= Math.min(20, opts.mobs), 60_000, 200);
    check(`Директор набрал ${Math.min(20, opts.mobs)}+ мобов`, !!filled, { alive: ctx.telemetry.at(-1)?.d.director });

    // поток событий для оверлея: донаты вебхуком и насмешки через плагин
    donations = donationFeed(svc.service.httpUrl, feed.secret, { dps: 4, burst: 8, burstEvery: 10 });
    let taunts = 0;
    taunting = setInterval(() => {
      taunts++;
      svc.app.control("control.chaos", { effect: "taunt", params: { text: `проверка ${taunts}` }, source: "app" }).catch(() => {});
    }, 2000);
    await sleep(5000);

    const groups = () => processGroups(ctx.server.proc, x264, svc.service.pid);
    const sampler = new ProcSampler(groups, { selfName: "node", restName: "chromium" });

    const calm = await settle(ctx);
    report.settle = calm;
    console.log(`  сервер успокоился за ${calm.s} с${calm.timeout ? " (не дождались: P99 MSPT или TPS ещё не в норме)" : ""}`);
    console.log(`— фаза A: Paper, бот, Директор (${opts.mobs} мобов), show-сервис; ${opts.seconds} с`);
    const a = await measureWindow(ctx, sampler, { seconds: opts.seconds });
    report.phases.push({ name: "paper", ...a });

    const { chromium } = require("playwright");
    browser = await chromium.launch();
    report.chromium = browser.version();
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const consoleErrors = [];
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
    page.on("pageerror", (e) => consoleErrors.push(String(e)));
    const overlayUrl = `${svc.service.httpUrl}/overlay?token=${encodeURIComponent(svc.tokens.overlay)}`;

    console.log(`— фаза B: плюс оверлей в Chromium ${report.chromium} (1920×1080); ${opts.seconds} с`);
    report.phases.push(await steadyMeasure("overlay-colocated", () => overlayPhase("paper+overlay", ctx, sampler, page, overlayUrl, opts.seconds)));

    if (opts.x264) {
      console.log(`— фаза C: плюс x264 (${opts.x264Preset}, 1080p60, 6 Мбит/с, реальное время); ${opts.seconds} с`);
      x264 = startX264(opts.x264Preset);
      await sleep(4000);
      const c = await steadyMeasure("overlay-colocated", () => overlayPhase("paper+overlay+x264", ctx, sampler, page, overlayUrl, opts.seconds, x264));
      c.x264 = { ...(c.x264 ?? {}), preset: opts.x264Preset, errors: x264.st.errors.slice(0, 5) };
      report.phases.push(c);
    }
    report.consoleErrors = consoleErrors;
    report.donations = await donations.stop();
    report.taunts = taunts;

    for (const ph of report.phases) {
      const p = ph.processes;
      const fmt = (g) => (p[g] ? `${g} CPU ${p[g].cpuPct.mean}% (p95 ${p[g].cpuPct.p95}), ${p[g].pssMb != null ? `PSS ${p[g].pssMb} МБ, ` : ""}RSS ${p[g].rssMb} МБ${g === "chromium" ? `, процессов ${p[g].procs}` : ""}` : null);
      console.log(`[${ph.name}] TPS ${ph.tps}, MSPT p50 ${ph.mspt?.p50} p99 ${ph.mspt?.p99} max ${ph.mspt?.max} мс, мобов Директора ${ph.directorAlive}`);
      console.log(`  ${["paper", "chromium", "ffmpeg", "service", "director", "node"].map(fmt).filter(Boolean).join("; ")}`);
      if (ph.overlay) console.log(`  оверлей: ${ph.overlay.fps} FPS, работа кадра p99 ${ph.overlay.workMs.p99} мс, интервал p99 ${ph.overlay.intervalMs.p99} мс, long tasks ${ph.overlay.longTasks}, радар ${ph.overlay.entities}`);
      if (ph.x264) console.log(`  x264: ${ph.x264.fps} к/с (${ph.x264.frames} кадров)`);
      check(`${ph.name}: TPS ≥ ${THRESH.tps}`, ph.tps >= THRESH.tps, { tps: ph.tps });
      check(`${ph.name}: P99 MSPT < ${THRESH.msptP99} мс`, ph.mspt && ph.mspt.p99 < THRESH.msptP99, ph.mspt);
      if (ph.overlay) {
        const o = ph.overlay;
        check(`${ph.name}: оверлей ≥ ${THRESH.fps} FPS, P99 работы кадра ≤ ${THRESH.frameWorkP99} мс, без long tasks`, overlayOk(o), o);
      }
      if (ph.x264) {
        const ok = ph.x264.fps >= THRESH.x264Fps;
        if (opts.x264Strict) check(`${ph.name}: x264 успевает в реальном времени (≥ ${THRESH.x264Fps} к/с)`, ok, ph.x264);
        else if (!ok) warnings.push(`x264 ${opts.x264Preset} не успевает в реальном времени на этой машине: ${ph.x264.fps} к/с из 60`);
      }
    }
    check("сервис принял все донаты", report.donations.refused.length === 0, { ...report.donations.sent, refused: report.donations.refused.slice(0, 5) });
    check("консоль оверлея без ошибок", consoleErrors.length === 0, consoleErrors.slice(0, 5));
  } catch (e) {
    check("бенчмарк без исключений", false, e?.stack ?? String(e));
  } finally {
    donations?.cancel();
    clearInterval(taunting);
    stopFight();
    if (x264) await x264.stop();
    if (browser) await browser.close().catch(() => {});
    if (svc) {
      await svc.app.control("control.mode", { mode: "clean" }).catch(() => {});
      await svc.close().catch(() => {});
    }
    tool?.stop();
    ctx.bot?.quit?.();
    if (ctx.server) await ctx.server.stop().catch(() => {});
    if (ctx.dir && !args.includes("--keep")) rmSync(ctx.dir, { recursive: true, force: true });
  }
  for (const w of warnings) console.log(`warn ${w}`);
  report.warnings = warnings;
  report.checks = checks;
  report.pass = checks.length > 0 && checks.every((c) => c.ok);
  if (jsonOut) {
    mkdirSync(dirname(resolve(jsonOut)), { recursive: true });
    writeFileSync(resolve(jsonOut), JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2) + "\n");
  }
  console.log(report.pass ? `PASS (${checks.length} проверок)` : `FAIL: ${checks.filter((c) => !c.ok).length} из ${checks.length}`);
  process.exitCode = report.pass ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => {
    console.error(e?.stack ?? String(e));
    process.exit(1);
  });
}
