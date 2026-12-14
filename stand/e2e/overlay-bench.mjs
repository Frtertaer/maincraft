#!/usr/bin/env node
/**
 * Бенч оверлея рядом с живым Paper (стенд stand/docker-compose.yml уже запущен): тот же оверлей, что открывает OBS
 * по /overlay?token=…, в Chromium без окна 1920×1080 на той же машине, что Paper и show-сервис. Отвечает на вопрос,
 * держит ли оверлей 60 кадров, пока рядом идёт настоящий сервер, и сколько при этом берут Chromium, Paper и сервис.
 *
 * Сценарий (на каждый набор мобов):
 *   1. мир: бот Mineflayer заходит стримером (творческий режим, ходит по кругу), рядом вызываются мобы, режим SHOW;
 *   2. без оверлея — BASE секунд: TPS и MSPT плагина (telemetry.server через /api/v1/state), CPU и память
 *      контейнеров paper и show (cgroup v2 раннера, иначе docker stats);
 *   3. с оверлеем — оверлей в режиме ?bench=N (его собственный замер кадров: FPS, работа кадра, интервалы, long tasks)
 *      и в то же окно: CPU и память всего дерева процессов Chromium (/proc, PSS — без двойного счёта общих страниц),
 *      TPS/MSPT Paper, CPU/память paper и show.
 *   Воздействия сайта (taunt, раз в 5 — nemesis) идут каждые 2 с в обеих фазах, чтобы отличался только Chromium.
 *
 * Проверки (код 1 при нарушении):
 *   - оверлей: связь открыта и не рвалась, FPS ≥ 58, P99 работы кадра ≤ 16,67 мс и нет кадров > 33,3 мс
 *     (FrameProfiler.check оверлея), нет long tasks и ошибок консоли, на радаре стример и мобы;
 *   - Paper: TPS с оверлеем не ниже 19 ни в одном замере и в среднем не ниже, чем без оверлея, больше чем на 0,5;
 *     тиков дольше 50 мс (MSPT по msptLast телеметрии) с оверлеем не больше 1 % и не больше, чем без него, + 0,5 %;
 *   - Chromium: процессы найдены и замерены; память (PSS) ≤ CHROMIUM_MAX_MIB, CPU ≤ CHROMIUM_MAX_CPU % одного ядра.
 *
 *   node stand/e2e/overlay-bench.mjs [--env stand/.env] [--seconds 60] [--base 30] [--only nominal|heavy]
 *                                   [--json отчёт.json] [--md сводка.md] [--fake]
 *
 *   --fake  стенд с заменителем плагина (e2e/compose.fake-paper.yml): без бота, консоли и мобов Paper — проверка
 *           самого бенча; TPS там постоянный.
 *
 * Нужны: Mineflayer из agent/node_modules (cd agent && npm ci) и Playwright с Chromium (модуль — PLAYWRIGHT_MODULE
 * или пакет playwright). Только Linux (замер процессов через /proc). Секреты берутся из stand/.env и не печатаются.
 * На боевом стенде не запускать: тест вызывает мобов и включает SHOW MODE.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { issueToken } from "../../modules/bridge/src/token.js";

const STAND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(STAND, "..");
const VERSION = "1.21.1";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const has = (n) => args.includes(`--${n}`);
const FAKE = has("fake");
const SECONDS = Number(opt("seconds", "60"));
const BASE = Number(opt("base", "30"));
const ONLY = opt("only", null);
const envFile = resolve(opt("env", join(STAND, ".env")));
const jsonOut = opt("json", null);
const mdOut = opt("md", null);

// пороги
const FPS_MIN = 58;
const TPS_MIN = 19;
const TPS_DROP_MAX = 0.5;
const CHROMIUM_MAX_MIB = Number(process.env.CHROMIUM_MAX_MIB || 1024);
const CHROMIUM_MAX_CPU = Number(process.env.CHROMIUM_MAX_CPU || 200);

const SCENARIOS = [
  { name: "nominal", mobs: 20 },
  { name: "heavy", mobs: 100 },
];
// не горят днём и не трогают игрока в творческом режиме
const KINDS = ["husk", "spider", "creeper", "pillager", "witch", "cave_spider", "vindicator", "stray", "pig", "cow"];

function readEnv(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}
const env = readEnv(envFile);
const BASE_URL = `http://127.0.0.1:${env.SHOW_PORT || 8792}`;
const MC_PORT = Number(env.MC_PORT || 25566);
const BOT = env.MAINCRAFT_STREAMER || "StandBot";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
async function until(fn, ms = 5000, step = 100) {
  const t0 = Date.now();
  for (;;) {
    let v = null;
    try {
      v = await fn();
    } catch {
      v = null;
    }
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
function pct(a, p) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

// ---------------------------------------------------------------------------------------------- проверки

const results = [];
let failed = 0;
function check(name, ok, info) {
  results.push({ name, ok: !!ok, ...(ok ? {} : { info: info === undefined ? null : info }) });
  if (!ok) failed++;
  const shown = ok ? "" : ` — ${JSON.stringify(info)?.slice(0, 400)}`;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${shown}`);
}

// ---------------------------------------------------------------------------------------------- docker compose

function compose(cmdArgs, { input, allowFail = false } = {}) {
  const files = ["-f", join(STAND, "docker-compose.yml")];
  if (FAKE) files.push("-f", join(STAND, "e2e/compose.fake-paper.yml"));
  const p = spawnSync("docker", ["compose", "--project-directory", STAND, "--env-file", envFile, ...files, ...cmdArgs], { encoding: "utf8", input, maxBuffer: 64 << 20 });
  if (p.status !== 0 && !allowFail) throw new Error(`docker compose ${cmdArgs.join(" ")}: ${p.stderr || p.stdout}`);
  return p;
}

/** Несколько команд в консоль Paper одним вызовом (каждая — через entrypoint.sh console, как у stand.sh). */
function consoleLines(lines) {
  compose(["exec", "-T", "paper", "bash", "-c", 'while IFS= read -r l; do /opt/maincraft/entrypoint.sh console "$l"; done'], { input: lines.join("\n") + "\n" });
}

// ---------------------------------------------------------------------------------------------- HTTP

async function http(path, { token, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: r.status, json };
}
const health = () => http("/api/v1/health").then((r) => r.json);

// ---------------------------------------------------------------------------------------------- замер процессов

const CLK = Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout) || 100;

function readProcs() {
  const out = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const s = readFileSync(`/proc/${d}/stat`, "utf8");
      const close = s.lastIndexOf(")");
      const comm = s.slice(s.indexOf("(") + 1, close);
      const f = s.slice(close + 2).split(" ");
      out.set(Number(d), { pid: Number(d), comm, ppid: Number(f[1]), ticks: Number(f[11]) + Number(f[12]) });
    } catch {
      // процесс уже вышел
    }
  }
  return out;
}

function memKiB(pid) {
  try {
    const t = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    const get = (k) => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, "m").exec(t)?.[1] ?? 0);
    return { pss: get("Pss"), rss: get("Rss") };
  } catch {
    return { pss: 0, rss: 0 };
  }
}

/** Дерево процессов Chromium под этим процессом Node: CPU за окно (сумма по всем процессам, в т. ч. вышедшим) и память. */
class ChromiumSampler {
  constructor() {
    this.start = new Map();
    this.last = new Map();
    this.mem = [];
    this.procs = 0;
    this.comms = new Set();
    this.timer = null;
  }
  tree() {
    const all = readProcs();
    const kids = new Map();
    for (const p of all.values()) {
      if (!kids.has(p.ppid)) kids.set(p.ppid, []);
      kids.get(p.ppid).push(p);
    }
    const out = [];
    const stack = [...(kids.get(process.pid) ?? [])];
    while (stack.length) {
      const p = stack.pop();
      out.push(p);
      stack.push(...(kids.get(p.pid) ?? []));
    }
    return out.filter((p) => /chrom|headless/i.test(p.comm) || /chrom|headless/i.test(this.cmd(p.pid)));
  }
  cmd(pid) {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0];
    } catch {
      return "";
    }
  }
  sample(first = false) {
    const t = this.tree();
    let pss = 0;
    let rss = 0;
    for (const p of t) {
      if (first) this.start.set(p.pid, p.ticks);
      this.last.set(p.pid, p.ticks);
      this.comms.add(p.comm);
      const m = memKiB(p.pid);
      pss += m.pss;
      rss += m.rss;
    }
    this.procs = Math.max(this.procs, t.length);
    if (t.length) this.mem.push({ pss, rss, n: t.length });
  }
  begin() {
    this.t0 = Date.now();
    this.sample(true);
    this.timer = setInterval(() => this.sample(), 500);
  }
  end() {
    clearInterval(this.timer);
    this.sample();
    const wall = (Date.now() - this.t0) / 1000;
    let ticks = 0;
    for (const [pid, v] of this.last) ticks += v - (this.start.get(pid) ?? 0);
    const mib = (k) => this.mem.map((m) => m[k] / 1024);
    return {
      cpuPct: r1((ticks / CLK / wall) * 100),
      pssMiB: { avg: r1(avg(mib("pss"))), max: r1(Math.max(0, ...mib("pss"))) },
      rssMiB: { avg: r1(avg(mib("rss"))), max: r1(Math.max(0, ...mib("rss"))) },
      processes: this.procs,
      names: [...this.comms].sort(),
      samples: this.mem.length,
    };
  }
}

/** CPU и память контейнера: cgroup v2 раннера (точно, без запуска процессов), иначе docker stats. */
class ContainerSampler {
  constructor(service) {
    this.service = service;
    const cid = compose(["ps", "-q", service], { allowFail: true }).stdout.trim();
    this.id = cid ? spawnSync("docker", ["inspect", "-f", "{{.Id}}", cid], { encoding: "utf8" }).stdout.trim() : "";
    this.dir = [`/sys/fs/cgroup/system.slice/docker-${this.id}.scope`, `/sys/fs/cgroup/docker/${this.id}`].find((d) => this.id && existsSync(join(d, "cpu.stat"))) ?? null;
    this.mem = [];
    this.stats = [];
  }
  usageUsec() {
    return Number(/usage_usec (\d+)/.exec(readFileSync(join(this.dir, "cpu.stat"), "utf8"))?.[1] ?? 0);
  }
  memMiB() {
    const cur = Number(readFileSync(join(this.dir, "memory.current"), "utf8")) / 1048576;
    const anon = Number(/^anon (\d+)/m.exec(readFileSync(join(this.dir, "memory.stat"), "utf8"))?.[1] ?? 0) / 1048576;
    return { cur, anon };
  }
  sample() {
    if (this.dir) {
      try {
        this.mem.push(this.memMiB());
      } catch {
        // контейнер мог перезапуститься
      }
      return;
    }
    if (!this.id) return;
    const p = spawnSync("docker", ["stats", "--no-stream", "--format", "{{json .}}", this.id], { encoding: "utf8" });
    try {
      const j = JSON.parse(p.stdout);
      const mem = /([\d.]+)\s*([KMG]i?B)/.exec(j.MemUsage ?? "");
      const k = { KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 }[mem?.[2]] ?? 1;
      this.stats.push({ cpu: Number(String(j.CPUPerc).replace("%", "")), mem: Number(mem?.[1]) * k });
    } catch {
      // нет данных
    }
  }
  begin() {
    this.t0 = Date.now();
    this.u0 = this.dir ? this.usageUsec() : null;
    this.sample();
    this.timer = setInterval(() => this.sample(), this.dir ? 1000 : 3000);
  }
  end() {
    clearInterval(this.timer);
    const wall = (Date.now() - this.t0) / 1000;
    if (this.dir) {
      const cpu = ((this.usageUsec() - this.u0) / 1e6 / wall) * 100;
      return { source: "cgroup", cpuPct: r1(cpu), memMiB: { avg: r1(avg(this.mem.map((m) => m.cur))), max: r1(Math.max(0, ...this.mem.map((m) => m.cur))) }, anonMiB: { avg: r1(avg(this.mem.map((m) => m.anon))) } };
    }
    return { source: this.stats.length ? "docker stats" : "нет", cpuPct: r1(avg(this.stats.map((s) => s.cpu))), memMiB: { avg: r1(avg(this.stats.map((s) => s.mem))), max: r1(Math.max(0, ...this.stats.map((s) => s.mem))) } };
  }
}

/**
 * TPS и MSPT плагина: telemetry.server (раз в секунду) через /api/v1/state. tps — средний TPS Paper за минуту
 * (Bukkit.getTPS()[0], отстаёт), поэтому главное — msptLast: длительности 20 тиков с прошлой телеметрии, по ним
 * считаются точные перцентили MSPT за окно и доля тиков дольше 50 мс (тик не уложился — TPS < 20).
 */
class TpsSampler {
  constructor(token) {
    this.token = token;
    this.seen = new Map();
  }
  async poll() {
    const r = await http("/api/v1/state", { token: this.token });
    const t = r.json?.telemetry;
    if (!t || !Number.isFinite(t.tps)) return;
    const key = Array.isArray(t.msptLast) ? JSON.stringify(t.msptLast) : String(Date.now());
    if (!this.seen.has(key)) this.seen.set(key, { tps: t.tps, ticks: Array.isArray(t.msptLast) ? t.msptLast.filter(Number.isFinite) : [], entities: t.entities ?? null });
  }
  begin() {
    this.seen.clear();
    this.timer = setInterval(() => this.poll().catch(() => {}), 1000);
  }
  end() {
    clearInterval(this.timer);
    const v = [...this.seen.values()];
    const tps = v.map((x) => x.tps);
    const ticks = v.flatMap((x) => x.ticks);
    return {
      samples: v.length,
      tps: { avg: r2(avg(tps)), min: r2(tps.length ? Math.min(...tps) : null) },
      ticks: ticks.length,
      msptMs: { p50: r2(pct(ticks, 50)), p95: r2(pct(ticks, 95)), p99: r2(pct(ticks, 99)), max: r2(ticks.length ? Math.max(...ticks) : null) },
      ticksOver50ms: ticks.filter((x) => x > 50).length,
      entities: v.at(-1)?.entities ?? null,
    };
  }
}

// ---------------------------------------------------------------------------------------------- бот

function connectBot() {
  const req = createRequire(join(ROOT, "agent/package.json"));
  const mineflayer = req("mineflayer");
  return new Promise((res, rej) => {
    const bot = mineflayer.createBot({ host: "127.0.0.1", port: MC_PORT, username: BOT, auth: "offline", version: VERSION, hideErrors: true, logErrors: false });
    const t = setTimeout(() => rej(new Error("бот не вошёл за 60 с")), 60000);
    bot.once("error", (e) => {
      clearTimeout(t);
      rej(e);
    });
    bot.once("kicked", (reason) => {
      clearTimeout(t);
      rej(new Error(`бот выкинут: ${JSON.stringify(reason)}`));
    });
    bot.once("spawn", () => {
      clearTimeout(t);
      res(bot);
    });
  });
}

/** Стример ходит по кругу радиусом ~4 блока: мир на радаре и HUD оверлея всё время меняются. */
function walkInCircles(bot) {
  let yaw = 0;
  bot.setControlState("forward", true);
  const timer = setInterval(() => {
    yaw = (yaw + 0.35) % (Math.PI * 2);
    bot.look(yaw, 0, true).catch(() => {});
  }, 500);
  return () => {
    clearInterval(timer);
    bot.clearControlStates();
  };
}

// ---------------------------------------------------------------------------------------------- воздействия

function chaosLoop(appToken) {
  const counts = { sent: 0, ok: 0, refused: 0 };
  let n = 0;
  const timer = setInterval(async () => {
    n++;
    const body = n % 5 === 0 ? { effect: "nemesis", params: { kind: "vindicator", name: `Bench ${n}` }, source: "site" } : { effect: "taunt", params: { text: `bench ${n}` }, source: "site" };
    counts.sent++;
    try {
      const r = await http("/api/v1/chaos", { token: appToken, method: "POST", body });
      if (r.status === 200 && r.json?.ok) counts.ok++;
      else counts.refused++;
    } catch {
      counts.refused++;
    }
  }, 2000);
  return { counts, stop: () => clearInterval(timer) };
}

// ---------------------------------------------------------------------------------------------- оверлей

async function runOverlay(browser, overlayToken, seconds, onMeasure) {
  const url = `${BASE_URL}/overlay?token=${encodeURIComponent(overlayToken)}&bench=${seconds}`;
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    await page.goto(url);
    await page.waitForFunction(() => window.__overlayMeasuring, null, { timeout: 60000, polling: 20 });
    const m0 = await metrics();
    const t0 = Date.now();
    const stop = onMeasure();
    await page.waitForFunction(() => window.__overlayResult, null, { timeout: (seconds + 30) * 1000, polling: 20 });
    const measured = await stop();
    const wall = (Date.now() - t0) / 1000;
    const m1 = await metrics();
    const result = await page.evaluate(() => ({ ...window.__overlayResult, link: window.__overlayLink ?? null }));
    const busy = (k) => r2(((m1[k] - m0[k]) * 1000) / wall);
    return { result, measured, mainThreadMsPerSec: { task: busy("TaskDuration"), script: busy("ScriptDuration"), layout: busy("LayoutDuration") }, jsHeapMiB: r1(m1.JSHeapUsedSize / 1048576), errors };
  } finally {
    await page.close();
  }
}

// ---------------------------------------------------------------------------------------------- тест

const report = {
  ok: false,
  mode: FAKE ? "fake-plugin" : "paper",
  runner: { cpus: cpus().length, cpuModel: cpus()[0]?.model ?? null, memGiB: r1(totalmem() / 2 ** 30) },
  seconds: SECONDS,
  baseSeconds: BASE,
  thresholds: { fpsMin: FPS_MIN, tpsMin: TPS_MIN, tpsDropMax: TPS_DROP_MAX, chromiumMaxMiB: CHROMIUM_MAX_MIB, chromiumMaxCpuPct: CHROMIUM_MAX_CPU },
  scenarios: [],
  results,
};

async function main() {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
  const secret = env.SHOW_API_SECRET;
  if (!secret || secret.length < 32) throw new Error(`в ${envFile} нет SHOW_API_SECRET`);
  const up = await until(async () => (await health())?.upstream === "open", 300_000, 1000);
  check("health: связь сервиса с плагином открыта", up, await health().catch((e) => String(e)));
  if (!up) return;

  const exp = Math.floor(Date.now() / 1000) + 3 * 3600;
  const operator = issueToken(secret, { role: "operator", exp, sub: "overlay-bench-panel" });
  const app = issueToken(secret, { role: "app", exp, sub: "overlay-bench-site" });
  const overlayTok = issueToken(secret, { role: "overlay", exp, sub: "overlay-bench-obs" });

  let bot = null;
  let stopWalk = () => {};
  if (!FAKE) {
    consoleLines(["gamerule doMobSpawning false", "gamerule doDaylightCycle false", "time set day", "kill @e[type=!minecraft:player]"]);
    try {
      bot = await connectBot();
      check(`бот ${BOT} вошёл стримером`, true);
    } catch (e) {
      check(`бот ${BOT} вошёл стримером`, false, String(e));
      return;
    }
    consoleLines([`gamemode creative ${BOT}`]);
    await sleep(1000);
    stopWalk = walkInCircles(bot);
  }
  const mode = await http("/api/v1/mode", { token: operator, method: "POST", body: { mode: "show" } });
  check("SHOW MODE токеном operator", mode.status === 200 && mode.json?.ok === true, mode);

  const browser = await chromium.launch();
  report.chromium = browser.version();
  try {
    for (const sc of SCENARIOS.filter((s) => !ONLY || s.name === ONLY)) {
      console.log(`\n== ${sc.name}: ${FAKE ? "заменитель плагина" : `${sc.mobs} мобов`}, без оверлея ${BASE} с, с оверлеем ${SECONDS} с`);
      if (!FAKE) {
        let seed = 7;
        const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        const lines = ["kill @e[type=!minecraft:player]"];
        for (let i = 0; i < sc.mobs; i++) {
          const a = rnd() * Math.PI * 2;
          const d = 5 + rnd() * 15;
          lines.push(`execute at ${BOT} run summon minecraft:${KINDS[i % KINDS.length]} ~${(Math.cos(a) * d).toFixed(1)} ~ ~${(Math.sin(a) * d).toFixed(1)} {PersistenceRequired:1b}`);
        }
        consoleLines(lines);
        await sleep(5000); // вызов и первые тики мобов, плагин замечает сущности
      }

      // ---- без оверлея
      const chaosA = chaosLoop(app);
      const tpsA = new TpsSampler(operator);
      const paperA = new ContainerSampler("paper");
      const showA = new ContainerSampler("show");
      tpsA.begin();
      paperA.begin();
      showA.begin();
      await sleep(BASE * 1000);
      const baseline = { tps: tpsA.end(), paper: paperA.end(), show: showA.end() };
      chaosA.stop();
      baseline.chaos = { ...chaosA.counts };

      // ---- с оверлеем
      const chaosB = chaosLoop(app);
      const tpsB = new TpsSampler(operator);
      const paperB = new ContainerSampler("paper");
      const showB = new ContainerSampler("show");
      const chrome = new ChromiumSampler();
      const run = await runOverlay(browser, overlayTok, SECONDS, () => {
        tpsB.begin();
        paperB.begin();
        showB.begin();
        chrome.begin();
        return async () => ({ tps: tpsB.end(), paper: paperB.end(), show: showB.end(), chromium: chrome.end() });
      });
      chaosB.stop();
      const withOverlay = { ...run.measured, chaos: { ...chaosB.counts } };
      const r = run.result;
      const f = r.frame;
      const overlay = {
        frames: f.frames,
        fps: r2(f.fps),
        workMs: f.work,
        intervalMs: f.interval,
        overBudget: f.overBudget,
        overFreeze: f.overFreeze,
        droppedVsync: f.dropped,
        freezes: f.freezes,
        longTasks: r.longTasks,
        problems: r.problems,
        entities: r.entities,
        link: r.link,
        mainThreadMsPerSec: run.mainThreadMsPerSec,
        jsHeapMiB: run.jsHeapMiB,
        consoleErrors: run.errors,
      };
      report.scenarios.push({ name: sc.name, mobs: FAKE ? null : sc.mobs, baseline, withOverlay, overlay });

      const p = `[${sc.name}]`;
      const changes = (r.link?.changes ?? []).map((c) => c.state);
      check(`${p} оверлей: связь открыта и не рвалась`, r.link?.state === "open" && changes.filter((s) => s === "open").length === 1, r.link);
      check(`${p} оверлей: FPS ≥ ${FPS_MIN}`, f.fps >= FPS_MIN, r2(f.fps));
      check(`${p} оверлей: P99 работы кадра ≤ 16,67 мс, кадров > 33,3 мс нет`, !r.problems.length, { problems: r.problems, work: f.work, overFreeze: f.overFreeze, freezes: f.freezes });
      check(`${p} оверлей: нет long tasks`, r.longTasks.count === 0, r.longTasks);
      check(`${p} оверлей: нет ошибок консоли`, run.errors.length === 0, run.errors.slice(0, 3));
      const minEnt = FAKE ? 1 : Math.floor(sc.mobs * 0.8) + 1;
      check(`${p} оверлей: на радаре стример и мобы (≥ ${minEnt})`, (r.entities ?? 0) >= minEnt, r.entities);
      const ch = withOverlay.chromium;
      check(`${p} Chromium: процессы найдены и замерены`, ch.processes >= 2 && ch.samples >= 5, ch);
      check(`${p} Chromium: память (PSS) ≤ ${CHROMIUM_MAX_MIB} МиБ`, ch.pssMiB.max > 0 && ch.pssMiB.max <= CHROMIUM_MAX_MIB, ch.pssMiB);
      check(`${p} Chromium: CPU ≤ ${CHROMIUM_MAX_CPU} % одного ядра`, ch.cpuPct != null && ch.cpuPct <= CHROMIUM_MAX_CPU, ch.cpuPct);
      const tb = withOverlay.tps;
      const ta = baseline.tps;
      check(`${p} Paper: телеметрия TPS идёт в обеих фазах`, ta.samples >= BASE / 3 && tb.samples >= SECONDS / 3, { без: ta.samples, с: tb.samples });
      check(`${p} Paper: TPS с оверлеем ≥ ${TPS_MIN} в каждом замере`, tb.tps.min != null && tb.tps.min >= TPS_MIN, tb.tps);
      check(`${p} Paper: средний TPS с оверлеем ниже, чем без, не больше чем на ${TPS_DROP_MAX}`, ta.tps.avg != null && tb.tps.avg != null && ta.tps.avg - tb.tps.avg <= TPS_DROP_MAX, { без: ta.tps, с: tb.tps });
      if (!FAKE) {
        const over = (x) => (x.ticks ? x.ticksOver50ms / x.ticks : 1);
        check(`${p} Paper: тиков дольше 50 мс с оверлеем не больше 1 % и не больше, чем без него, + 0,5 %`, tb.ticks > 0 && over(tb) <= 0.01 && over(tb) - over(ta) <= 0.005, { без: { ticks: ta.ticks, over: ta.ticksOver50ms, mspt: ta.msptMs }, с: { ticks: tb.ticks, over: tb.ticksOver50ms, mspt: tb.msptMs } });
      }
      check(`${p} воздействия сайта шли в обеих фазах`, baseline.chaos.ok > 0 && withOverlay.chaos.ok > 0, { без: baseline.chaos, с: withOverlay.chaos });

      console.log(`  оверлей: ${f.frames} кадров, FPS ${r2(f.fps)}, работа кадра P50 ${f.work.p50} | P99 ${f.work.p99} | max ${f.work.max} мс, > 16,67: ${f.overBudget}, > 33,3: ${f.overFreeze}, long tasks ${r.longTasks.count}, радар ${r.entities}`);
      console.log(`  Chromium: CPU ${ch.cpuPct}% ядра, PSS ${ch.pssMiB.avg} (max ${ch.pssMiB.max}) МиБ, RSS ${ch.rssMiB.max} МиБ, процессов ${ch.processes}`);
      console.log(`  Paper без оверлея: TPS ${ta.tps.avg} (min ${ta.tps.min}), MSPT P50 ${ta.msptMs.p50} | P99 ${ta.msptMs.p99} | max ${ta.msptMs.max} мс (${ta.ticks} тиков, > 50 мс: ${ta.ticksOver50ms}), CPU ${baseline.paper.cpuPct}%, память ${baseline.paper.memMiB.avg} МиБ`);
      console.log(`  Paper с оверлеем:  TPS ${tb.tps.avg} (min ${tb.tps.min}), MSPT P50 ${tb.msptMs.p50} | P99 ${tb.msptMs.p99} | max ${tb.msptMs.max} мс (${tb.ticks} тиков, > 50 мс: ${tb.ticksOver50ms}), CPU ${withOverlay.paper.cpuPct}%, память ${withOverlay.paper.memMiB.avg} МиБ`);
      console.log(`  show-сервис: CPU ${baseline.show.cpuPct}% → ${withOverlay.show.cpuPct}%, память ${baseline.show.memMiB.avg} → ${withOverlay.show.memMiB.avg} МиБ`);
    }
  } finally {
    await browser.close();
    stopWalk();
    if (bot) {
      bot.end();
      await sleep(300);
    }
    if (!FAKE) consoleLines(["kill @e[type=!minecraft:player]"]);
    await http("/api/v1/mode", { token: operator, method: "POST", body: { mode: "clean" } }).catch(() => null);
  }
}

function markdown() {
  const L = [];
  L.push(`### Оверлей рядом с ${FAKE ? "заменителем плагина" : "живым Paper 1.21.1"}: ${failed === 0 && !crash ? "прошёл" : "есть ошибки"}`);
  L.push("");
  L.push(`Раннер: ${report.runner.cpus} vCPU (${report.runner.cpuModel}), ${report.runner.memGiB} ГиБ; Chromium ${report.chromium ?? "—"} без окна, 1920×1080; окно замера ${SECONDS} с, без оверлея ${BASE} с.`);
  L.push("");
  L.push("| Сценарий | FPS | Работа кадра P99, мс | Кадров > 33 мс | Chromium CPU, % ядра | Chromium PSS ср/макс, МиБ | TPS без → с оверлеем (мин) | MSPT P99 без → с, мс | Paper CPU без → с, % | show CPU без → с, % |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const s of report.scenarios) {
    const o = s.overlay;
    const a = s.baseline;
    const b = s.withOverlay;
    L.push(`| ${s.name}${s.mobs ? ` (${s.mobs} мобов)` : ""} | ${o.fps} | ${o.workMs.p99} | ${o.overFreeze + o.freezes} | ${b.chromium.cpuPct} | ${b.chromium.pssMiB.avg} / ${b.chromium.pssMiB.max} | ${a.tps.tps.avg} → ${b.tps.tps.avg} (${b.tps.tps.min}) | ${a.tps.msptMs.p99} → ${b.tps.msptMs.p99} | ${a.paper.cpuPct} → ${b.paper.cpuPct} | ${a.show.cpuPct} → ${b.show.cpuPct} |`);
  }
  L.push("");
  L.push(`Проверок: ${results.length - failed}/${results.length}.`);
  for (const r of results.filter((x) => !x.ok)) L.push(`- ❌ ${r.name}: ${JSON.stringify(r.info)?.slice(0, 300)}`);
  return L.join("\n") + "\n";
}

let crash = null;
try {
  await main();
} catch (e) {
  crash = e;
  check("бенч дошёл до конца", false, String(e?.stack ?? e));
}
let md = "";
try {
  md = markdown();
} catch (e) {
  check("сводка для итогов прогона собрана", false, String(e?.stack ?? e));
}
report.ok = failed === 0 && !crash;
report.passed = results.length - failed;
report.failed = failed;
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
if (mdOut) writeFileSync(mdOut, md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(`\n${report.ok ? "ВСЁ ПРОШЛО" : "ЕСТЬ ОШИБКИ"}: ${report.passed}/${results.length}`);
process.exit(report.ok ? 0 : 1);
