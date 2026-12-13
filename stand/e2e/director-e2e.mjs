#!/usr/bin/env node
/**
 * Сквозной тест ИИ-Директора на стенде с живым Paper: Rust show-сервис (стадия director, SHOW_DIRECTOR=1)
 * запускает Node-помощника с кодом Директора из modules/, плагин MaincraftBridge исполняет его кадры, бот
 * Mineflayer играет стримера. Модель реплик — заглушка llm-stub (e2e/compose.director.yml), не настоящая.
 *
 *   docker compose -f stand/docker-compose.yml -f stand/e2e/compose.director.yml up -d --build
 *   node stand/e2e/director-e2e.mjs [--env stand/.env] [--json отчёт.json] [--no-restart]
 *
 * Шаги:
 *   1. сервис на связи с плагином, помощник Директора запущен, в его окружении нет секретов;
 *   2. бот входит (неуязвим: сопротивление V), правила тестового мира;
 *   3. CLEAN RUN: Директор не активен, ни одного кадра, мобов Директора на сервере нет;
 *   4. SHOW MODE: срез рельефа, мобы появляются у плагина и видны боту и оверлею (флаг DIRECTOR), director.state;
 *   5. мобы идут на стримера (флаг HUNTING у плагина, бот видит их рядом), события bot_hurt доходят до Директора;
 *   6. события игры: бот ставит блок → срез рельефа перечитывается раньше планового; мобы убиты командой →
 *      Директор считает смерти (mob_died) и вызывает новых;
 *   7. control.director от клиента при Директоре сервиса → service_director;
 *   8. реплики: движок личностей зовёт модель (заглушку), persona.update с её репликой у оверлея;
 *   9. помощник убит (kill -9 в контейнере) → сервис перезапускает его, связь с плагином и оверлеем не рвётся,
 *      мобы прошлого помощника убираются, Директор снова ведёт мобов;
 *  10. перезапуск Paper: помощник жив, в CLEAN RUN после рестарта кадров нет, SHOW MODE снова работает;
 *  11. CLEAN RUN: плагин убирает всех мобов Директора, кадры и реплики прекращаются.
 * Код выхода 0 — все проверки прошли.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";

const STAND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(STAND, "..");
const VERSION = "1.21.1";
const FLAG = { HUNTING: 8, DIRECTOR: 16 };
const STUB_MARK = "Заглушка стенда"; // как в e2e/llm-stub.mjs
const SIDECAR_ENV = new Set(["PATH", "HOME", "MAINCRAFT_MODULES", "NODE_ENV", "CE_LLM_PROVIDER", "CE_LLM_BASE_URL", "CE_LLM_MODEL", "CE_LLM_KEY_ENV", "OPUS_API_KEY", "OPENAI_API_KEY"]);
// мобы на сервере: всё, кроме игроков, выпавших предметов, опыта и снарядов (стрелы скелетов, зелья ведьм)
const MOBS = "@e[type=!minecraft:player,type=!minecraft:item,type=!minecraft:experience_orb,type=!minecraft:arrow,type=!minecraft:spectral_arrow,type=!minecraft:potion]";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const RESTART = !args.includes("--no-restart");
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
const STUB = `http://127.0.0.1:${process.env.LLM_STUB_PORT || env.LLM_STUB_PORT || 11435}`;
const MC_PORT = Number(env.MC_PORT || 25566);
const BOT = env.MAINCRAFT_STREAMER || "StandBot";
const MAX_ALIVE = Number(process.env.SHOW_DIRECTOR_MAX_ALIVE || env.SHOW_DIRECTOR_MAX_ALIVE || 12);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000, step = 200) {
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
  const shown = ok ? "" : ` — ${JSON.stringify(info)?.slice(0, 600)}`;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${shown}`);
}
const metrics = {};

// ---------------------------------------------------------------------------------------------- docker compose

function compose(cmdArgs, { allowFail = false } = {}) {
  const files = ["-f", join(STAND, "docker-compose.yml"), "-f", join(STAND, "e2e/compose.director.yml")];
  const p = spawnSync("docker", ["compose", "--project-directory", STAND, "--env-file", envFile, ...files, ...cmdArgs], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (p.status !== 0 && !allowFail) throw new Error(`docker compose ${cmdArgs.join(" ")}: ${p.stderr || p.stdout}`);
  return p;
}

/** Команда в консоль Paper и строка ответа из журнала контейнера. */
async function consoleAsk(command, pattern, ms = 8000) {
  const since = new Date(Date.now() - 1000).toISOString();
  compose(["exec", "-T", "paper", "/opt/maincraft/entrypoint.sh", "console", command]);
  return until(() => {
    const out = compose(["logs", "--no-color", "--since", since, "paper"], { allowFail: true }).stdout;
    return out.split("\n").find((l) => pattern.test(l)) ?? null;
  }, ms, 300);
}
/** Сколько мобов (не игроков и не предметов) на сервере: execute if entity. */
async function mobsOnServer() {
  const line = await consoleAsk(`execute if entity ${MOBS}`, /Test passed, count: \d+|Test failed/);
  if (!line) return null;
  const m = /count: (\d+)/.exec(line);
  return m ? Number(m[1]) : 0;
}

// ---------------------------------------------------------------------------------------------- HTTP

async function http(url, { token, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(url.startsWith("http") ? url : BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: r.status, json, text };
}
const health = () => http("/api/v1/health").then((r) => r.json);

// ---------------------------------------------------------------------------------------------- бот

const req = createRequire(join(ROOT, "agent/package.json"));

function connectBot(obs) {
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
      bot.on("death", () => obs.deaths.push(Date.now()));
      bot.on("health", () => {
        if (bot.health < obs.minHealth) obs.minHealth = bot.health;
      });
      res(bot);
    });
  });
}

/** Бот неуязвим (сопротивление V), сыт, с камнем в руке — чтобы мобы Директора не мешали тесту. */
async function prepareBot(bot) {
  const r = await consoleAsk(`effect give ${BOT} minecraft:resistance infinite 4 true`, /Applied effect|Gave .*effect|Unable to apply/);
  await consoleAsk(`effect give ${BOT} minecraft:saturation infinite 0 true`, /Applied effect|Gave .*effect|Unable to apply/);
  await consoleAsk(`give ${BOT} minecraft:stone 32`, /Gave 32|No player/);
  const stone = await until(() => bot.inventory.items().find((i) => i.name === "stone"), 5000);
  return { effect: r, stone: !!stone };
}

/** Блок рядом с ботом: поставить камень, не вышло — сломать блок под соседней клеткой. Даёт BlockPlace/BreakEvent. */
async function touchTerrain(bot) {
  const { Vec3 } = req("vec3");
  const stone = bot.inventory.items().find((i) => i.name === "stone");
  let last = null;
  if (stone) {
    try {
      await bot.equip(stone, "hand");
    } catch (e) {
      last = e;
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) {
      const base = bot.entity.position.floored().offset(dx, -1, dz);
      const ref = bot.blockAt(base);
      const above = bot.blockAt(base.offset(0, 1, 0));
      if (!ref || ref.boundingBox !== "block" || !above || above.name !== "air") continue;
      try {
        await bot.placeBlock(ref, new Vec3(0, 1, 0));
        return { how: "place", at: base.offset(0, 1, 0).toString() };
      } catch (e) {
        last = e;
      }
    }
  }
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const b = bot.blockAt(bot.entity.position.floored().offset(dx, -1, dz));
    if (!b || b.boundingBox !== "block" || !bot.canDigBlock(b)) continue;
    try {
      await bot.dig(b, true);
      return { how: "dig", at: b.position.toString() };
    } catch (e) {
      last = e;
    }
  }
  return { how: null, error: String(last?.message ?? last) };
}

// ---------------------------------------------------------------------------------------------- тест

async function main() {
  const t0 = Date.now();
  const secret = env.SHOW_API_SECRET;
  const bridgeSecret = env.MAINCRAFT_BRIDGE_SECRET;
  if (!secret || secret.length < 32) throw new Error(`в ${envFile} нет SHOW_API_SECRET`);
  const now = Math.floor(Date.now() / 1000);
  const tok = (role, sub) => issueToken(secret, { role, exp: now + 3600, sub });
  const operator = tok("operator", "director-e2e-panel");
  const overlayTok = tok("overlay", "director-e2e-obs");
  const state = async () => (await http("/api/v1/state", { token: operator })).json;
  const dh = async () => (await state())?.directorHost ?? null;
  const pluginAlive = async () => (await state())?.telemetry?.director;
  let last = 0;
  const mode = async (m) => {
    const w = last + 650 - Date.now();
    if (w > 0) await sleep(w);
    last = Date.now();
    return http("/api/v1/mode", { token: operator, method: "POST", body: { mode: m } });
  };
  /** id мобов Директора в мире оверлея (флаг DIRECTOR от плагина). */
  const directorIds = (overlay) => [...overlay.world.entities.values()].filter((e) => e.flags & FLAG.DIRECTOR).map((e) => e.id);

  // ------------------------------------------------------------------ 1. сервис и помощник
  const tUp = Date.now();
  const h0 = await until(async () => ((await health())?.upstream === "open" ? await health() : null), 300_000, 1000);
  metrics.upstreamOpenMs = Date.now() - tUp;
  check("health: связь с плагином открыта, impl rust", h0 && h0.impl === "rust", h0);
  if (!h0) return;
  const d0 = await until(async () => {
    const d = await dh();
    return d?.process?.state === "running" ? d : null;
  }, 30000, 500);
  check("помощник Директора запущен (directorHost.process running)", d0, await dh());
  if (!d0) return;
  check("Директор включён, в CLEAN RUN не активен", d0.enabled === true && d0.active === false, { enabled: d0.enabled, active: d0.active });
  check("реплики через модель: клиент LLM есть (провайдер ollama, заглушка)", d0.llm && d0.llm.provider === "ollama", d0.llm);
  const pid = d0.process.pid;
  const envRaw = compose(["exec", "-T", "show", "cat", `/proc/${pid}/environ`], { allowFail: true }).stdout ?? "";
  const envKeys = envRaw.split("\0").filter(Boolean).map((l) => l.split("=")[0]);
  check("окружение помощника в контейнере: только PATH, HOME, MAINCRAFT_MODULES, NODE_ENV и CE_LLM_*", envKeys.length > 0 && envKeys.every((k) => SIDECAR_ENV.has(k)), envKeys);
  check("в окружении помощника нет секретов сервиса и моста", envRaw.length > 0 && !envRaw.includes(secret) && !(bridgeSecret && envRaw.includes(bridgeSecret)), envRaw.length);

  // ------------------------------------------------------------------ 2. оверлей, бот, правила мира
  const feed = [];
  const overlay = new BridgeClient({ url: WS, token: overlayTok, role: "overlay", onMessage: (m) => feed.push({ at: Date.now(), ...m }) });
  overlay.start();
  const opWs = new BridgeClient({ url: WS, token: operator, role: "operator" });
  opWs.start();
  check("оверлей и пульт (operator) подключились", await until(() => overlay.welcome && overlay.world.ready && opWs.state === "open", 15000), { overlay: overlay.state, op: opWs.state });
  const waitFeed = (pred, ms = 5000, from = 0) => until(() => feed.find((m) => m.at >= from && pred(m)), ms, 100);

  for (const c of ["gamerule doMobSpawning false", "gamerule doDaylightCycle false", "gamerule mobGriefing false", "time set midnight"]) compose(["exec", "-T", "paper", "/opt/maincraft/entrypoint.sh", "console", c]);
  // плоский мир при генерации заселяет животных: убрать, чтобы на сервере считались только мобы Директора
  await consoleAsk(`kill ${MOBS}`, /Killed |No entity was found/);
  let obs = { spawns: [], gone: [], deaths: [], minHealth: 20 };
  let bot;
  try {
    bot = await connectBot(obs);
  } catch (e) {
    check(`бот ${BOT} вошёл на сервер`, false, String(e));
    return;
  }
  check(`бот ${BOT} вошёл на сервер`, true);
  const prep = await prepareBot(bot);
  check("бот неуязвим (сопротивление V) и с камнем", prep.effect && !/Unable/.test(prep.effect) && prep.stone, prep);
  const status = await waitFeed((m) => m.t === "bot.status" && m.d?.username === BOT, 15000);
  check("плагин: bot.status стримера доходит до оверлея", status && status.d.entityId === bot.entity.id, status?.d);

  // ------------------------------------------------------------------ 3. CLEAN RUN
  await sleep(4000);
  const dClean = await dh();
  check("CLEAN RUN: Директор не активен, кадров 0", dClean?.active === false && (dClean?.counts?.frames ?? 0) === 0, { active: dClean?.active, frames: dClean?.counts?.frames });
  check("CLEAN RUN: у плагина мобов Директора нет (telemetry.director 0)", (await pluginAlive()) === 0, await pluginAlive());
  {
    const n = await mobsOnServer();
    check("CLEAN RUN: на сервере мобов нет (консоль)", n === 0, { count: n });
  }
  check("CLEAN RUN: помощнику не отказано ни разу (он сам молчит)", dClean?.process?.cleanRefused === 0, dClean?.process);

  // ------------------------------------------------------------------ 4. SHOW MODE
  const tShow = Date.now();
  const mShow = await mode("show");
  check("SHOW MODE токеном operator → 200", mShow.status === 200 && mShow.json?.ok === true, mShow);
  const dAct = await until(async () => {
    const d = await dh();
    return d?.active && d.counts?.terrain > 0 && d.counts?.acked > 0 ? d : null;
  }, 30000, 500);
  check("SHOW MODE: Директор активен, срез рельефа получен, плагин отвечает на кадры", dAct, await dh());
  if (dAct) metrics.activeMs = Date.now() - tShow;
  const spawnedAlive = await until(async () => {
    const d = await dh();
    return d?.director?.alive >= 3 ? d : null;
  }, 45000, 500);
  check("SHOW MODE: Директор вызвал мобов (alive ≥ 3)", spawnedAlive, (await dh())?.director);
  if (spawnedAlive) metrics.firstMobsMs = Date.now() - tShow;
  const plug = await until(async () => ((await pluginAlive()) >= 3 ? pluginAlive() : null), 10000, 500);
  check("плагин: мобы Директора у себя (telemetry.director ≥ 3)", plug, await pluginAlive());
  const ids = await until(() => (directorIds(overlay).length >= 3 ? directorIds(overlay) : null), 10000);
  check("оверлей: мобы с флагом DIRECTOR в мире", ids, directorIds(overlay));
  if (ids) {
    const seen = await until(() => ids.filter((id) => bot.entities[id]).length >= Math.min(3, ids.length), 10000);
    check("бот видит мобов Директора (те же id, что у оверлея)", seen, { ids, bot: ids.filter((id) => bot.entities[id]) });
  }
  const onServer = await mobsOnServer();
  check("консоль Paper: мобы на сервере есть", onServer >= 3, onServer);
  check("оверлей: director.state", await waitFeed((m) => m.t === "director.state", 10000, tShow), null);
  check("оверлей: persona.update (карточки личностей)", await waitFeed((m) => m.t === "persona.update", 20000, tShow), null);
  const ds = feed.findLast?.((m) => m.t === "director.state")?.d ?? null;
  check("director.state: фаза, угроза и рельеф", ds && typeof ds.phase === "string" && typeof ds.menace === "number" && ds.terrain?.w > 0, ds);

  // ------------------------------------------------------------------ 5. мобы идут на стримера
  const near = await until(() => {
    let best = Infinity;
    for (const id of directorIds(overlay)) {
      const e = bot.entities[id];
      if (e) best = Math.min(best, e.position.distanceTo(bot.entity.position));
    }
    return best < 6 ? best : null;
  }, 45000, 250);
  check("мобы Директора подходят к стримеру ближе 6 блоков (бот видит)", near, null);
  if (near) metrics.mobNear = Math.round(near * 10) / 10;
  const hunting = await until(() => [...overlay.world.entities.values()].find((e) => e.flags & FLAG.DIRECTOR && e.flags & FLAG.HUNTING), 30000, 250);
  check("плагин: моб Директора нацелен на стримера (флаг HUNTING)", hunting, null);
  const hurt = await until(async () => {
    const d = await dh();
    return d?.director?.stats?.events > 0 ? d.director.stats.events : null;
  }, 30000, 500);
  check("события боя доходят до Директора (stats.events > 0)", hurt, (await dh())?.director?.stats);
  const tel = (await state())?.telemetry;
  check("TPS Paper с мобами Директора ≥ 15", tel?.tps >= 15, tel?.tps);
  metrics.tpsShow = tel?.tps;

  // ------------------------------------------------------------------ 6. события игры
  // 6а. рельеф: ждём свежий плановый срез, ставим блок — Директор перечитывает срез раньше следующего планового (10 с)
  const terrainCount = async () => (await dh())?.counts?.terrain ?? 0;
  const nextTerrain = async (after, ms) => until(async () => ((await terrainCount()) > after ? terrainCount() : null), ms, 100);
  // плановый срез: два подряд без изменений блоков — интервал около 10 с (LIVE.refreshMs)
  const p1 = await nextTerrain(await terrainCount(), 15000);
  const tP1 = Date.now();
  const p2 = p1 ? await nextTerrain(p1, 15000) : null;
  const planMs = p2 ? Date.now() - tP1 : null;
  metrics.terrainPlanMs = planMs;
  check("срез рельефа без изменений перечитывается по плану (~10 с)", planMs && planMs >= 7000, { p1, p2, planMs });
  // сразу после планового среза бот меняет блок: Директор перечитывает срез раньше следующего планового.
  // Время — от изменения блока (placeBlock ждёт ответа сервера и может занять секунды, если мешает моб);
  // если изменение заняло так долго, что плановый срез уже близко, попытка повторяется после него.
  let after = p2;
  for (let attempt = 1; after && attempt <= 3; attempt++) {
    const tP = Date.now();
    const c0 = (await dh())?.counts ?? {};
    const touch = await touchTerrain(bot);
    const tPlaced = Date.now();
    touch.ms = tPlaced - tP;
    touch.attempt = attempt;
    metrics.touch = touch;
    if (!touch.how) {
      check("бот меняет блок рядом с собой (ставит или ломает)", false, touch);
      break;
    }
    if (tPlaced - tP > 6500 && attempt < 3) {
      after = await nextTerrain(await terrainCount(), 15000);
      continue;
    }
    check("бот меняет блок рядом с собой (ставит или ломает)", true);
    const [x, y, z] = touch.at.replace(/[()\s]/g, "").split(",").map(Number);
    const want = touch.how === "place" ? "minecraft:stone" : "minecraft:air";
    const line = await consoleAsk(`execute if block ${x} ${y} ${z} ${want}`, /Test passed|Test failed/);
    check(`консоль Paper: блок ${touch.how === "place" ? "поставлен" : "сломан"} на сервере`, line && /Test passed/.test(line), { line, at: touch.at });
    // плановый срез придёт через 10 с после прошлого; реакция на блок — раньше, за ~1,5–2 с
    const budget = Math.min(4000, tP + 9000 - Date.now());
    const reread = await nextTerrain(after, Math.max(0, budget));
    const c1 = (await dh())?.counts ?? {};
    const diag = { after, now: await terrainCount(), fromChangeMs: Date.now() - tPlaced, fromPlanMs: Date.now() - tP, budget, frames: (c1.frames ?? 0) - (c0.frames ?? 0) };
    metrics.dirty = diag;
    if (reread) metrics.dirtyToTerrainMs = diag.fromChangeMs;
    check("блок изменён → срез перечитан раньше планового (до 4 с после изменения, план — 10 с)", reread, diag);
    break;
  }
  // 6б. смерти: убить всех мобов командой — Директор видит mob_died и вызывает новых
  const s0 = (await dh())?.director?.stats ?? {};
  const died0 = s0.dropped?.died ?? 0;
  const spawned0 = s0.spawned ?? 0;
  const killed = await consoleAsk(`kill ${MOBS}`, /Killed |No entity was found/);
  check("консоль: мобы убиты командой kill", killed && /Killed /.test(killed), killed);
  const sawDeaths = await until(async () => {
    const st = (await dh())?.director?.stats;
    return (st?.dropped?.died ?? 0) > died0 ? st.dropped.died - died0 : null;
  }, 10000, 250);
  check("Директор получил смерти мобов (mob_died → dropped.died)", sawDeaths, (await dh())?.director?.stats);
  metrics.deathsSeen = sawDeaths;
  const tRe = Date.now();
  const respawn = await until(async () => {
    const d = await dh();
    return d?.director?.stats?.spawned > spawned0 && d.director.alive >= 1 ? d.director : null;
  }, 45000, 500);
  check("после смертей Директор вызывает новых мобов", respawn, (await dh())?.director);
  if (respawn) metrics.respawnMs = Date.now() - tRe;

  // ------------------------------------------------------------------ 7. чужой кадр
  const foreign = await opWs.control("control.director", { op: "clear" });
  check("control.director от клиента при Директоре сервиса → service_director", foreign?.ok === false && foreign.reason === "service_director", foreign);

  // ------------------------------------------------------------------ 8. реплики через модель (заглушка)
  const stub = await until(async () => {
    const s = (await http(`${STUB}/stats`)).json;
    return s?.requests > 0 ? s : null;
  }, 60000, 1000);
  check("движок личностей зовёт модель (заглушка получила запросы)", stub, (await http(`${STUB}/stats`).catch(() => ({}))).json);
  if (stub) check("к заглушке без ключей и с моделью из настроек", stub.authHeaders === 0 && stub.models["stand-stub"] > 0, stub);
  const llmLine = await waitFeed((m) => m.t === "persona.update" && m.d?.source === "llm" && String(m.d?.line ?? "").includes(STUB_MARK), 60000, tShow);
  check("оверлей: persona.update с репликой модели (source llm)", llmLine, feed.filter((m) => m.t === "persona.update" && m.d?.line).slice(-3).map((m) => m.d));
  const eng = (await dh())?.engine;
  check("движок: llmLines > 0", eng?.llmLines > 0, { engine: eng, llm: (await dh())?.llm });
  metrics.llm = { engine: eng, stub: stub ? { requests: stub.requests } : null };

  // ------------------------------------------------------------------ 9. помощник упал
  const before = await dh();
  const pid1 = before?.process?.pid;
  const starts1 = before?.process?.starts ?? 0;
  const welcomes0 = overlay.stats.welcomes;
  const tKill = Date.now();
  const k = compose(["exec", "-T", "show", "bash", "-c", `kill -9 ${Number(pid1)}`], { allowFail: true });
  check("kill -9 помощника в контейнере", k.status === 0, k.stderr);
  const back = await until(async () => {
    const d = await dh();
    return d?.process?.starts > starts1 && d.process.state === "running" && d.process.pid !== pid1 ? d : null;
  }, 20000, 250);
  check("сервис перезапустил помощника (новый pid, starts вырос)", back, (await dh())?.process);
  if (back) {
    metrics.sidecarRestartMs = Date.now() - tKill;
    check("причина выхода помощника — сигнал 9", /9/.test(String(back.process.lastExit ?? "")), back.process.lastExit);
  }
  check("связь с плагином пережила падение помощника", (await health())?.upstream === "open", await health());
  check("оверлей не переподключался", overlay.stats.welcomes === welcomes0, { welcomes0, now: overlay.stats.welcomes });
  const reActive = await until(async () => {
    const d = await dh();
    return d?.active && d.counts?.acked > 0 && d.director?.alive >= 1 ? d : null;
  }, 45000, 500);
  check("после перезапуска помощника Директор снова ведёт мобов (SHOW MODE)", reActive, (await dh())?.director);
  // мобы прошлого помощника без мозга: новый Директор их убирает (чужие мобы Директора), плагин не копит лишних
  const converge = await until(async () => {
    const d = await dh();
    const p = await pluginAlive();
    const mine = (d?.director?.alive ?? 0) + (d?.director?.pending ?? 0);
    return Number.isInteger(p) && p <= mine + 1 && p <= MAX_ALIVE ? { plugin: p, director: mine } : null;
  }, 30000, 500);
  check("мобы прошлого помощника убраны: у плагина не больше мобов, чем ведёт Директор", converge, { plugin: await pluginAlive(), director: (await dh())?.director });

  // ------------------------------------------------------------------ 9b. настройки Директора из панели (REST)
  {
    const app = tok("app", "director-e2e-site");
    const post = async (path, body) => {
      const w = last + 650 - Date.now();
      if (w > 0) await sleep(w);
      last = Date.now();
      return http(path, { token: operator, method: "POST", body });
    };
    const director = async () => (await http("/api/v1/director", { token: operator })).json;
    const secrets = [secret, bridgeSecret, env.OPUS_API_KEY, env.OPENAI_API_KEY, process.env.OPUS_API_KEY, process.env.OPENAI_API_KEY, process.env.CE_LLM_BASE_URL, env.CE_LLM_BASE_URL].filter((v) => v && String(v).length >= 8);
    const leaks = (text) => secrets.filter((v) => text.includes(String(v))).length;

    const g = await http("/api/v1/director", { token: app });
    check("GET /director токеном app → 200: помощник, настройки, последние действия", g.status === 200 && g.json?.enabled === true && g.json?.process?.state === "running" && g.json?.settings?.maxAlive > 0 && Array.isArray(g.json?.recent), { status: g.status, settings: g.json?.settings });
    check("GET /director: ни секретов, ни ключа, ни адреса модели", leaks(g.text) === 0 && g.json?.llmProvider === "ollama", { leaks: leaks(g.text), llmProvider: g.json?.llmProvider });
    check("GET /director токеном overlay → 403", (await http("/api/v1/director", { token: overlayTok })).status === 403, null);
    const appPost = await http("/api/v1/director/settings", { token: app, method: "POST", body: { paused: true } });
    check("настройки Директора токеном app → 403", appPost.status === 403, appPost.json);
    const bad = await post("/api/v1/director/settings", { maxAlive: 0 });
    check("неверное значение → 400 bad_value maxAlive", bad.status === 400 && bad.json?.reason === "bad_value" && bad.json?.field === "maxAlive", bad.json);

    const pid0 = (await director())?.process?.pid;
    const set = await post("/api/v1/director/settings", { maxAlive: 3, stressMobs: 3 });
    check("настройки Директора токеном operator → 200 (maxAlive 3, stressMobs 3)", set.status === 200 && set.json?.ok === true && set.json?.data?.settings?.maxAlive === 3, set.json);
    const fewer = await until(async () => {
      const p = await pluginAlive();
      const d = await director();
      return d?.active && Number.isInteger(p) && p >= 1 && p <= 3 ? { plugin: p, alive: d.director?.alive } : null;
    }, 45000, 500);
    check("с новыми настройками у плагина 1–3 моба Директора, тот же помощник", fewer && (await director())?.process?.pid === pid0, { fewer, plugin: await pluginAlive(), pid0, pid: (await director())?.process?.pid });

    const pause = await post("/api/v1/director/settings", { paused: true });
    check("пауза Директора → 200", pause.status === 200 && pause.json?.data?.paused === true, pause.json);
    check("пауза: плагин убрал мобов Директора (telemetry.director 0)", await until(async () => (await pluginAlive()) === 0, 15000, 500), await pluginAlive());
    {
      const n = await mobsOnServer();
      check("пауза: на сервере мобов нет (консоль)", n === 0, { count: n });
    }
    const fp = (await dh())?.counts?.frames;
    await sleep(3000);
    check("пауза: кадры плагину не уходят", (await dh())?.counts?.frames === fp, { fp, now: (await dh())?.counts?.frames });
    const rec = await director();
    check("последние действия: настройки, пауза и ответ плагина", rec?.recent?.some((r) => /плагин убрал мобов/.test(r.text ?? "")) && rec?.recent?.some((r) => r.kind === "operator"), rec?.recent?.slice(0, 6));

    const rs = await post("/api/v1/director/restart", {});
    const re = await until(async () => {
      const d = await director();
      return d?.process?.state === "running" && d.process.pid !== pid0 ? d : null;
    }, 20000, 300);
    check("перезапуск помощника из панели: новый pid, пауза и настройки на месте", rs.status === 200 && re?.paused === true && re?.settings?.maxAlive === 3, { status: rs.status, paused: re?.paused, settings: re?.settings });
    await sleep(2000);
    check("после перезапуска на паузе мобов не вызывает", (await pluginAlive()) === 0, await pluginAlive());

    const unp = await post("/api/v1/director/settings", { reset: true });
    check("«как в конфиге» → пауза снята, настройки из окружения", unp.status === 200 && unp.json?.data?.paused === false && unp.json?.data?.settings?.maxAlive === MAX_ALIVE, unp.json?.data);
    const resumed = await until(async () => {
      const d = await director();
      return d?.active && d.director?.alive >= 1 && (await pluginAlive()) >= 1 ? d : null;
    }, 60000, 500);
    check("после паузы Директор снова ведёт мобов", resumed, (await director())?.director);
    const ev = await http("/api/v1/events?limit=200", { token: operator });
    check("журнал событий: director.settings и director.restart", /director\.settings/.test(ev.text) && /director\.restart/.test(ev.text), ev.status);
  }

  // ------------------------------------------------------------------ 10. перезапуск Paper
  if (RESTART) {
    const d1 = await dh();
    const pidB = d1?.process?.pid;
    const startsB = d1?.process?.starts;
    bot.end();
    await sleep(500);
    const tR = Date.now();
    compose(["restart", "paper"]);
    const open = await until(async () => (await health())?.upstream === "open", 300_000, 1000);
    metrics.paperRestartToOpenMs = Date.now() - tR;
    check("перезапуск Paper: сервис снова на связи с плагином", open, await health());
    const d2 = await until(async () => {
      const d = await dh();
      return d && d.active === false ? d : null;
    }, 10000, 300);
    check("после перезапуска Paper: режим clean, Директор не активен", d2 && (await health())?.mode?.mode === "clean", { active: d2?.active, mode: (await health())?.mode });
    check("помощник пережил перезапуск Paper (тот же pid)", d2?.process?.pid === pidB && d2?.process?.starts === startsB, d2?.process);
    const f0 = (await dh())?.counts?.frames;
    await sleep(3000);
    check("CLEAN RUN после перезапуска: кадров нет", (await dh())?.counts?.frames === f0, { f0, now: (await dh())?.counts?.frames });
    for (const c of ["gamerule doMobSpawning false", "gamerule doDaylightCycle false", "gamerule mobGriefing false", "time set midnight"]) compose(["exec", "-T", "paper", "/opt/maincraft/entrypoint.sh", "console", c]);
    obs = { spawns: [], gone: [], deaths: [], minHealth: 20 };
    try {
      bot = await connectBot(obs);
      await prepareBot(bot);
      check("бот снова вошёл после перезапуска Paper", true);
    } catch (e) {
      check("бот снова вошёл после перезапуска Paper", false, String(e));
      bot = null;
    }
    if (bot) {
      const tS2 = Date.now();
      check("SHOW MODE после перезапуска → 200", (await mode("show")).status === 200, null);
      const again = await until(async () => {
        const d = await dh();
        return d?.active && d.director?.alive >= 1 && (await pluginAlive()) >= 1 ? d : null;
      }, 60000, 500);
      check("после перезапуска Paper Директор снова вызывает мобов", again, (await dh())?.director);
      if (again) metrics.showAfterRestartMs = Date.now() - tS2;
    }
  }

  // ------------------------------------------------------------------ 11. CLEAN RUN
  const mClean = await mode("clean");
  check("CLEAN RUN токеном operator → 200", mClean.status === 200 && mClean.json?.ok === true, mClean);
  check("CLEAN RUN: плагин убрал мобов Директора (telemetry.director 0)", await until(async () => (await pluginAlive()) === 0, 10000, 500), await pluginAlive());
  {
    const n = await mobsOnServer();
    check("CLEAN RUN: на сервере мобов нет (консоль)", n === 0, { count: n });
  }
  check("CLEAN RUN: Директор не активен", await until(async () => (await dh())?.active === false, 5000, 300), null);
  await sleep(1000);
  const fz = (await dh())?.counts?.frames;
  const pz = feed.filter((m) => m.t === "persona.update").length;
  const tz = Date.now();
  await sleep(3000);
  check("CLEAN RUN: кадры не уходят", (await dh())?.counts?.frames === fz, { fz, now: (await dh())?.counts?.frames });
  check("CLEAN RUN: реплик и состояния Директора нет", !feed.some((m) => m.at >= tz && (m.t === "persona.update" || m.t === "director.state")) && feed.filter((m) => m.t === "persona.update").length === pz, null);
  if (bot) check("бот не умер за тест (неуязвимость держалась)", obs.deaths.length === 0, obs);

  const fin = await dh();
  metrics.directorHost = { loopMs: fin?.loopMs, lateMs: fin?.lateMs, rttMs: fin?.rttMs, personaMs: fin?.personaMs, counts: fin?.counts, process: fin?.process };
  const mem = spawnSync("docker", ["stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}} {{.CPUPerc}} {{.PIDs}}"], { encoding: "utf8" }).stdout;
  metrics.dockerStats = mem.trim().split("\n");
  console.log(`docker stats:\n${mem}`);
  bot?.end();
  overlay.stop();
  opWs.stop();
  metrics.totalMs = Date.now() - t0;
}

let crash = null;
try {
  await main();
} catch (e) {
  crash = e;
  check("тест дошёл до конца", false, String(e?.stack ?? e));
}
const report = { ok: failed === 0 && !crash, mode: "paper+director", passed: results.length - failed, failed, metrics, results };
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
console.log(`\n${report.ok ? "ВСЁ ПРОШЛО" : "ЕСТЬ ОШИБКИ"}: ${report.passed}/${results.length}`, JSON.stringify(metrics));
process.exit(report.ok ? 0 : 1);
