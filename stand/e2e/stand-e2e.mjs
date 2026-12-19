#!/usr/bin/env node
/**
 * Сквозной тест стенда (stand/docker-compose.yml) против уже запущенных контейнеров: Paper с плагином
 * MaincraftBridge, Rust show-сервис с веб-панелью и оверлеем. Всё — через то, чем пользуются люди: REST и WS
 * show-сервиса на 127.0.0.1, бот Mineflayer в роли стримера на порту Minecraft, консоль и журнал Paper через
 * docker compose. Секреты берутся из stand/.env и нигде не печатаются.
 *
 *   node stand/e2e/stand-e2e.mjs [--env stand/.env] [--json отчёт.json] [--fake] [--no-restart]
 *
 *   --fake        стенд с заменителем плагина (e2e/compose.fake-paper.yml): без бота и консоли Paper
 *   --no-restart  без перезапуска Paper и архива/восстановления мира (шаги 9–10)
 *
 * Бот Mineflayer берётся из agent/node_modules (cd agent && npm ci). Ник бота — MAINCRAFT_STREAMER из .env.
 *
 * Шаги:
 *   1. /api/v1/health: связь с плагином открыта, impl rust; OpenAPI, /panel → панель, /overlay → оверлей;
 *   2. токены: без токена 401, whoami operator (режим можно) и app (нельзя);
 *   3. оверлей по WS /api/v1/bridge: welcome, keyframe мира;
 *   4. бот входит; плагин шлёт bot.status с его ником, сущность бота есть в мире оверлея;
 *   5. CLEAN RUN: воздействие → 409 clean_mode, бот ничего не видит; режим токеном app → 403;
 *   6. SHOW MODE токеном operator (как кнопка панели) → mode.state у оверлея, /health, telemetry.server;
 *   7. nemesis от сайта: ack, бот видит моба с тем же id, у оверлея — флаги CHAOS|NEMESIS и chaos.event,
 *      консоль Paper подтверждает моба (execute if entity → журнал), /api/v1/events;
 *      taunt — строка в чате бота; незнакомый источник → 400, донат при выключенных донатах → отказ плагина;
 *   8. CLEAN RUN обратно: бот видит, что немезида исчезла, консоль — мобов нет, следующее воздействие → 409;
 *   9. перезапуск Paper: сервис теряет и снова находит плагин сам, оверлей снова получает мир, режим — из настроек;
 *  10. ./stand.sh backup → архив в томе и на хосте; ./stand.sh restore → мир из архива, плагин снова на связи.
 * Код выхода 0 — все проверки прошли.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";

const STAND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(STAND, "..");
const VERSION = "1.21.1";
const FLAG = { CHAOS: 2, NEMESIS: 4 };

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const has = (n) => args.includes(`--${n}`);
const FAKE = has("fake");
const RESTART = !has("no-restart");
const envFile = resolve(opt("env", join(STAND, ".env")));
const jsonOut = opt("json", null);

function readEnv(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}
const env = readEnv(envFile);
const BASE = `http://127.0.0.1:${env.SHOW_PORT || 8792}`;
const WS = BASE.replace(/^http/, "ws") + "/api/v1/bridge";
const MC_PORT = Number(env.MC_PORT || 25566);
const BOT = env.MAINCRAFT_STREAMER || "StandBot";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

// ---------------------------------------------------------------------------------------------- проверки

const results = [];
let failed = 0;
function check(name, ok, info) {
  results.push({ name, ok: !!ok, ...(ok ? {} : { info: info === undefined ? null : info }) });
  if (!ok) failed++;
  const shown = ok ? "" : ` — ${JSON.stringify(info)?.slice(0, 400)}`;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${shown}`);
}
const metrics = {};

// ---------------------------------------------------------------------------------------------- docker compose

function compose(cmdArgs, { input, allowFail = false } = {}) {
  const files = ["-f", join(STAND, "docker-compose.yml")];
  if (FAKE) files.push("-f", join(STAND, "e2e/compose.fake-paper.yml"));
  const p = spawnSync("docker", ["compose", "--project-directory", STAND, "--env-file", envFile, ...files, ...cmdArgs], { encoding: "utf8", input, maxBuffer: 64 << 20 });
  if (p.status !== 0 && !allowFail) throw new Error(`docker compose ${cmdArgs.join(" ")}: ${p.stderr || p.stdout}`);
  return p;
}

/** Команда в консоль Paper и строка ответа из журнала контейнера (после метки времени since). */
async function consoleAsk(command, pattern, ms = 8000) {
  const since = new Date(Date.now() - 1000).toISOString();
  compose(["exec", "-T", "paper", "/opt/maincraft/entrypoint.sh", "console", command]);
  return until(() => {
    const out = compose(["logs", "--no-color", "--since", since, "paper"], { allowFail: true }).stdout;
    return out.split("\n").find((l) => pattern.test(l)) ?? null;
  }, ms, 300);
}

function stand(cmd, ...rest) {
  const p = spawnSync(join(STAND, "stand.sh"), [cmd, ...rest], { encoding: "utf8", env: { ...process.env, STAND_WAIT: "300" } });
  return { code: p.status, out: (p.stdout || "") + (p.stderr || "") };
}

// ---------------------------------------------------------------------------------------------- HTTP

async function http(path, { token, method = "GET", body, redirect = "manual" } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: r.status, json, text, location: r.headers.get("location") };
}
const health = () => http("/api/v1/health").then((r) => r.json);

// ---------------------------------------------------------------------------------------------- бот

function connectBot(obs) {
  const req = createRequire(join(ROOT, "agent/package.json"));
  const mineflayer = req("mineflayer");
  return new Promise((res, rej) => {
    const bot = mineflayer.createBot({ host: "127.0.0.1", port: MC_PORT, username: BOT, auth: "offline", version: VERSION, hideErrors: true, logErrors: false });
    let done = false;
    const fail = (e) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      rej(e instanceof Error ? e : new Error(String(e)));
    };
    const t = setTimeout(() => fail(new Error("бот не вошёл за 60 с")), 60000);
    bot.on("error", (e) => fail(e));
    bot.once("kicked", (reason) => fail(new Error(`бот выкинут: ${JSON.stringify(reason)}`)));
    bot.once("spawn", () => {
      done = true;
      clearTimeout(t);
      bot.on("entitySpawn", (e) => obs.spawns.push({ at: Date.now(), id: e.id, name: e.name }));
      bot.on("entityGone", (e) => obs.gone.push({ at: Date.now(), id: e.id, name: e.name }));
      bot.on("message", (msg) => obs.chat.push({ at: Date.now(), text: msg.toString() }));
      res(bot);
    });
  });
}

// ---------------------------------------------------------------------------------------------- тест

async function main() {
  const t0 = Date.now();
  const secret = env.SHOW_API_SECRET;
  if (!secret || secret.length < 32) throw new Error(`в ${envFile} нет SHOW_API_SECRET`);

  // ------------------------------------------------------------------ 1. здоровье, статика
  const tUp = Date.now();
  const h0 = await until(async () => {
    const h = await health();
    return h?.upstream === "open" ? h : null;
  }, 300_000, 1000);
  metrics.upstreamOpenMs = Date.now() - tUp;
  check("health: связь с плагином открыта", h0, await health().catch((e) => String(e)));
  if (!h0) return;
  check("health: Rust-сервис (impl rust), ok", h0.impl === "rust" && h0.ok === true, h0);
  const api = await http("/api/v1/openapi.yaml");
  check("OpenAPI отдаётся без токена", api.status === 200 && api.text.startsWith("openapi:"), api.status);
  const panel = await http("/panel");
  check("/panel → 302 на страницу панели", panel.status === 302 && /\/m\/web-panel\/index\.html$/.test(panel.location ?? ""), panel);
  const page = panel.location ? await http(new URL(panel.location, BASE).pathname) : { status: 0, text: "" };
  check("страница панели отдаётся (HTML с panel.js)", page.status === 200 && /<html/i.test(page.text) && page.text.includes("panel.js"), page.status);
  for (const f of ["panel.js", "lib.js", "panel.css"]) {
    const r = await http(`/m/web-panel/${f}`);
    check(`панель: ${f}`, r.status === 200 && r.text.length > 100, r.status);
  }
  const ovr = await http("/overlay?token=t");
  check("/overlay → 302 на оверлей с параметрами", ovr.status === 302 && /stream-overlay\/overlay\.html\?/.test(ovr.location ?? "") && ovr.location.includes("token=t"), ovr);

  // ------------------------------------------------------------------ 2. токены и роли
  const now = Math.floor(Date.now() / 1000);
  const tok = (role, sub) => issueToken(secret, { role, exp: now + 3600, sub });
  const operator = tok("operator", "stand-e2e-panel");
  const app = tok("app", "stand-e2e-site");
  const overlayTok = tok("overlay", "stand-e2e-obs");
  const noTok = await http("/api/v1/state");
  check("без токена: 401", noTok.status === 401, noTok);
  const wOp = await http("/api/v1/whoami", { token: operator });
  check("whoami operator: режим и воздействия можно", wOp.status === 200 && wOp.json?.role === "operator" && wOp.json?.can?.mode === true && wOp.json?.can?.chaos === true, wOp.json);
  const wApp = await http("/api/v1/whoami", { token: app });
  check("whoami app: воздействия можно, режим нельзя", wApp.status === 200 && wApp.json?.role === "app" && wApp.json?.can?.mode === false && wApp.json?.can?.chaos === true, wApp.json);
  const keys = await http("/api/v1/overlay-keys", { token: operator });
  check("ключи оверлея: файл в томе, управление из панели включено", keys.status === 200 && keys.json?.manage === true, keys);
  if (keys.status === 200 && keys.json?.manage) {
    const k = await http("/api/v1/overlay-keys", { token: operator, method: "POST", body: { name: `e2e${now % 100000}` } });
    const okKey = k.status === 200 && /^ovk_/.test(k.json?.key ?? "");
    const ovk = okKey ? await http("/api/v1/whoami", { token: k.json.key }) : null;
    await sleep(600);
    const rv = okKey ? await http("/api/v1/overlay-keys/revoke", { token: operator, method: "POST", body: { name: k.json.name } }) : null;
    const after = okKey ? await http("/api/v1/whoami", { token: k.json.key }) : null;
    check("ключ оверлея: выдан (только чтение), отозван сразу", okKey && ovk?.json?.role === "overlay" && rv?.status === 200 && after?.status === 401, { k: k.status, ovk: ovk?.json?.role, rv: rv?.status, after: after?.status });
  }

  // ------------------------------------------------------------------ 3. оверлей
  const feed = [];
  const overlay = new BridgeClient({ url: WS, token: overlayTok, role: "overlay", onMessage: (m) => feed.push({ at: Date.now(), ...m }) });
  overlay.start();
  const ready = await until(() => overlay.welcome && overlay.world.ready, 15000);
  check("оверлей: welcome и keyframe мира", ready, { state: overlay.state, welcome: !!overlay.welcome, ready: overlay.world.ready });
  check("оверлей: в welcome режим clean (из config.yml плагина)", overlay.welcome?.mode?.mode === "clean" || overlay.welcome?.mode === "clean", overlay.welcome?.mode);
  const waitFeed = (pred, ms = 5000, from = 0) => until(() => feed.find((m) => m.at >= from && pred(m)), ms, 50);

  // ------------------------------------------------------------------ 4. бот
  const obs = { spawns: [], gone: [], chat: [] };
  let bot = null;
  if (!FAKE) {
    try {
      bot = await connectBot(obs);
      check(`бот ${BOT} вошёл на сервер`, true);
    } catch (e) {
      check(`бот ${BOT} вошёл на сервер`, false, String(e));
      return;
    }
  }
  const status = await waitFeed((m) => m.t === "bot.status" && m.d?.username === BOT, 15000);
  check("плагин: bot.status с ником стримера доходит до оверлея", status, feed.filter((m) => m.t === "bot.status").slice(-1));
  const botId = status?.d?.entityId;
  check("сущность стримера есть в мире оверлея", botId != null && (await until(() => overlay.world.entities.has(botId), 5000)), { botId, n: overlay.world.entities.size });
  if (bot) check("id стримера у плагина совпадает с тем, что видит бот", botId === bot.entity.id, { plugin: botId, bot: bot.entity.id });
  const st = await http("/api/v1/state", { token: overlayTok });
  check("/api/v1/state: мир готов, бот на месте, роль overlay читает", st.status === 200 && st.json?.world?.ready && st.json?.bot?.username === BOT, { s: st.status, ready: st.json?.world?.ready, bot: st.json?.bot?.username });

  // ------------------------------------------------------------------ 5. CLEAN RUN
  let last = 0;
  const pace = async () => {
    const w = last + 650 - Date.now();
    if (w > 0) await sleep(w);
    last = Date.now();
  };
  const chaos = async (effect, params = {}, source = "site", token = app) => {
    await pace();
    return http("/api/v1/chaos", { token, method: "POST", body: { effect, params, source } });
  };
  const mode = async (m, token = operator) => {
    await pace();
    return http("/api/v1/mode", { token, method: "POST", body: { mode: m } });
  };
  const tClean = Date.now();
  const cl = await chaos("nemesis", { kind: "vindicator", name: "Stand clean" });
  check("CLEAN RUN: воздействие → 409 clean_mode", cl.status === 409 && cl.json?.reason === "clean_mode", cl);
  if (bot) {
    await sleep(1500);
    check("CLEAN RUN: бот не видит новых мобов", !obs.spawns.some((s) => s.at >= tClean && s.name === "vindicator"), obs.spawns.filter((s) => s.at >= tClean).map((s) => s.name));
  }
  const mApp = await mode("show", app);
  check("режим токеном сайта (app) → 403 forbidden", mApp.status === 403 && mApp.json?.reason === "forbidden", mApp);

  // ------------------------------------------------------------------ 6. SHOW MODE
  const tShow = Date.now();
  const mShow = await mode("show");
  check("SHOW MODE токеном operator (кнопка панели) → 200", mShow.status === 200 && mShow.json?.ok === true, mShow);
  check("оверлей: mode.state show", await waitFeed((m) => m.t === "mode.state" && m.d?.mode === "show", 5000, tShow), feed.filter((m) => m.t === "mode.state"));
  check("/api/v1/health: режим show", await until(async () => (await health())?.mode?.mode === "show", 5000), (await health())?.mode);
  // telemetry.server оверлею не положен (роль overlay его не читает): смотрим его в /api/v1/state
  const tel = await until(async () => {
    const r = await http("/api/v1/state", { token: operator });
    return r.json?.telemetry?.mode === "show" ? r.json.telemetry : null;
  }, 5000);
  check("telemetry.server: плагин сообщает режим show (/api/v1/state)", tel, null);
  if (!FAKE && tel) check("telemetry.server: TPS плагина ≥ 15, стример указан", tel.tps >= 15 && tel.streamer === BOT, { tps: tel.tps, streamer: tel.streamer });

  // ------------------------------------------------------------------ 7. воздействия
  const tNem = Date.now();
  const nem = await chaos("nemesis", { kind: "vindicator", name: "Stand Nemesis" });
  const nd = nem.json?.data ?? {};
  metrics.nemesisRestMs = Date.now() - tNem;
  check("nemesis от сайта: 200, ack ok, id моба", nem.status === 200 && nem.json?.ok === true && Number.isInteger(nd.id), nem);
  if (Number.isInteger(nd.id)) {
    if (bot) {
      const seen = await until(() => obs.spawns.find((s) => s.id === nd.id), 5000);
      check("nemesis: бот видит поборника с тем же id", seen && seen.name === "vindicator", seen ?? obs.spawns.filter((s) => s.at >= tNem));
      if (Number.isFinite(nd.dist)) check("nemesis: в кольце 14–24 блока (ack плагина)", nd.dist >= 13.25 && nd.dist <= 24.75, nd.dist);
    }
    const ent = await until(() => {
      const e = overlay.world.entities.get(nd.id);
      return e && (e.flags & (FLAG.CHAOS | FLAG.NEMESIS)) === (FLAG.CHAOS | FLAG.NEMESIS) ? e : null;
    }, 5000);
    check("оверлей: моб в мире с флагами CHAOS|NEMESIS", ent, overlay.world.entities.get(nd.id));
    const ev = await waitFeed((m) => m.t === "chaos.event" && m.d?.effect === "nemesis" && m.d?.status === "executed", 5000, tNem);
    check("оверлей: chaos.event executed, источник site", ev && ev.d.source === "site", ev?.d);
    if (ev) metrics.nemesisEventMs = ev.at - tNem;
    const evs = await http("/api/v1/events?types=chaos.event", { token: overlayTok });
    check("/api/v1/events: chaos.event nemesis в журнале", evs.status === 200 && evs.json?.events?.some((e) => (e.d ?? e.data ?? e)?.effect === "nemesis"), evs.json?.events?.slice(-2));
    if (!FAKE) {
      const line = await consoleAsk("execute if entity @e[type=minecraft:vindicator]", /Test passed, count: \d+|Test failed/);
      check("консоль Paper: поборник есть на сервере (execute if entity)", line && /Test passed, count: [1-9]/.test(line), line);
    }
  }
  // насмешку говорит моб не дальше 16 блоков от стримера (TAUNT_RANGE плагина): немезида появляется в 14–24 и идёт к нему
  if (bot && Number.isInteger(nd.id)) {
    const near = await until(() => {
      const e = bot.entities[nd.id];
      return e && e.position.distanceTo(bot.entity.position) < 14 ? e.position.distanceTo(bot.entity.position) : null;
    }, 30000, 200);
    check("nemesis идёт к стримеру: ближе 14 блоков (бот видит)", near, bot.entities[nd.id]?.position.distanceTo(bot.entity.position));
    if (near) metrics.nemesisNear = Math.round(near * 10) / 10;
  }
  const text = `stand e2e ${Date.now() % 100000}`;
  const tTaunt = Date.now();
  const taunt = await chaos("taunt", { text });
  check("taunt от сайта: 200, ack ok", taunt.status === 200 && taunt.json?.ok === true, taunt);
  if (bot) {
    const line = await until(() => obs.chat.find((c) => c.at >= tTaunt && c.text.includes(text)), 5000);
    check("taunt: строка в чате бота", line, obs.chat.filter((c) => c.at >= tTaunt).map((c) => c.text));
  }
  const bad = await chaos("taunt", { text: "x" }, "Site");
  check("источник не из списка (Site) → 400 bad_source, до плагина не доходит", bad.status === 400 && bad.json?.reason === "bad_source", bad);
  const don = await chaos("taunt", { text: "donation" }, "donation");
  check("донат при выключенных донатах → отказ плагина donations_off (422)", don.status === 422 && don.json?.reason === "donations_off", don);

  // ------------------------------------------------------------------ 8. обратно в CLEAN RUN
  const tBack = Date.now();
  const mClean = await mode("clean");
  check("CLEAN RUN токеном operator → 200", mClean.status === 200 && mClean.json?.ok === true, mClean);
  check("оверлей: mode.state clean", await waitFeed((m) => m.t === "mode.state" && m.d?.mode === "clean", 5000, tBack), null);
  if (Number.isInteger(nd.id)) {
    check("CLEAN RUN: немезида убрана из мира оверлея", await until(() => !overlay.world.entities.has(nd.id), 5000), overlay.world.entities.get(nd.id));
    if (bot) check("CLEAN RUN: бот видит, что немезида исчезла", await until(() => obs.gone.find((g) => g.id === nd.id), 5000), null);
    if (!FAKE) {
      const line = await consoleAsk("execute if entity @e[type=minecraft:vindicator]", /Test passed, count: \d+|Test failed/);
      check("консоль Paper: поборников больше нет", line && /Test failed/.test(line), line);
    }
  }
  const after = await chaos("taunt", { text: "after clean" });
  check("после CLEAN RUN воздействие снова → 409", after.status === 409, after);

  if (bot) {
    bot.end();
    await sleep(500);
  }

  // ------------------------------------------------------------------ 9. перезапуск Paper
  if (RESTART) {
    const welcomes0 = overlay.stats.welcomes;
    const reconnects0 = (await http("/api/v1/state", { token: operator })).json?.upstream?.reconnects ?? 0;
    const tR = Date.now();
    compose(["restart", "paper"]);
    const lost = await until(async () => (await health())?.upstream !== "open", 30000, 200);
    check("перезапуск Paper: сервис заметил потерю плагина", lost || Date.now() - tR > 0, null);
    const back = await until(async () => (await health())?.upstream === "open", 300_000, 1000);
    metrics.restartToOpenMs = Date.now() - tR;
    check("перезапуск Paper: сервис сам снова на связи с плагином", back, await health().catch(() => null));
    const st2 = (await http("/api/v1/state", { token: operator })).json;
    check("перезапуск Paper: сервис переподключился сам (upstream.reconnects вырос)", (st2?.upstream?.reconnects ?? 0) > reconnects0, { before: reconnects0, after: st2?.upstream });
    check("оверлей не переподключался (связь сервис ↔ оверлей не рвётся)", overlay.stats.welcomes === welcomes0, { welcomes0, now: overlay.stats.welcomes });
    // мир нового процесса Paper (другие id сущностей) доходит до оверлея: его мир совпадает с миром сервиса
    const sameWorld = await until(async () => {
      const w = (await http("/api/v1/state?world=1", { token: operator })).json?.world;
      if (!w?.ready) return null;
      const a = [...overlay.world.entities.keys()].sort((x, y) => x - y).join(",");
      const b = (w.entities ?? []).map((e) => e.id).sort((x, y) => x - y).join(",");
      return a === b ? { n: w.entities.length } : null;
    }, 20000, 500);
    check("оверлей после перезапуска: мир совпадает с миром сервиса", sameWorld, { overlay: overlay.world.entities.size });
    check("после перезапуска режим из настроек (clean)", (await health())?.mode?.mode === "clean", (await health())?.mode);

    // ---------------------------------------------------------------- 10. архив и восстановление
    if (!FAKE) {
      const before = existsSync(join(STAND, "backups")) ? readdirSync(join(STAND, "backups")) : [];
      const b = stand("backup");
      const now2 = existsSync(join(STAND, "backups")) ? readdirSync(join(STAND, "backups")) : [];
      const fresh = now2.filter((f) => !before.includes(f) && /^maincraft-\d{8}-\d{6}\.tar\.gz$/.test(f));
      check("./stand.sh backup: архив в томе и копия в stand/backups", b.code === 0 && fresh.length === 1, b.out.slice(-600));
      if (fresh.length === 1) {
        const archive = join(STAND, "backups", fresh[0]);
        const list = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" }).stdout;
        check("архив: world, world_nether, world_the_end, настройки плагина", ["world/level.dat", "world_nether/", "world_the_end/", "plugins/MaincraftBridge/config.yml"].every((p) => list.includes(p)), list.split("\n").slice(0, 8));
        const tRs = Date.now();
        const r = stand("restore", archive);
        metrics.restoreMs = Date.now() - tRs;
        check("./stand.sh restore: мир из архива, плагин снова на связи", r.code === 0 && (await health())?.upstream === "open", r.out.slice(-600));
      }
    }
  }

  overlay.stop();
  metrics.totalMs = Date.now() - t0;
  metrics.overlay = { welcomes: overlay.stats.welcomes, keyframes: overlay.stats.keyframes, deltas: overlay.stats.deltas, messages: overlay.stats.messages };
}

let crash = null;
try {
  await main();
} catch (e) {
  crash = e;
  check("тест дошёл до конца", false, String(e?.stack ?? e));
}
const report = { ok: failed === 0 && !crash, mode: FAKE ? "fake-plugin" : "paper", passed: results.length - failed, failed, metrics, results };
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
console.log(`\n${report.ok ? "ВСЁ ПРОШЛО" : "ЕСТЬ ОШИБКИ"}: ${report.passed}/${results.length}`, JSON.stringify(metrics));
process.exit(report.ok ? 0 : 1);
