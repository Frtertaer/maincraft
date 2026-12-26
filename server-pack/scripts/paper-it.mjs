#!/usr/bin/env node
/**
 * Интеграционный тест server-pack на настоящем сервере: Paper 1.21.1-133 (кеш fetch-paper.mjs) + плагин
 * MaincraftBridge (server-pack/paper-plugin/build/libs) + бот Mineflayer в роли стримера + клиенты моста на Node.
 *
 *   node server-pack/scripts/paper-it.mjs --accept-eula [--keep] [--json <файл>]
 *
 * --accept-eula обязателен: запуская сервер Minecraft, вы соглашаетесь с Minecraft EULA
 * (https://aka.ms/MinecraftEULA). Согласие передаётся серверу флагом -Dcom.mojang.eula.agree=true, eula.txt не пишется.
 *
 * Сервер изолирован: offline-mode, только 127.0.0.1 на случайных портах, плоский мир во временном каталоге
 * (удаляется после теста, если не --keep), bStats выключен, естественное появление мобов выключено (doMobSpawning).
 * Секрет моста случайный: он есть только в окружении процесса сервера и в памяти теста, нигде не печатается.
 *
 * Проверки, где можно, — по независимому наблюдению: бот сам видит сущности, чат и предметы, консоль сервера отвечает
 * на /data get; ответ плагина (ack) сверяется с этим, а не принимается на веру.
 *   1. conformance.mjs — тот же набор, что для моста на Node (отказы 4401/4400, роли, keyframe, ping, частота,
 *      повтор requestId, resume, телеметрия, конверты);
 *   2. world.* и bot.status совпадают с тем, что видит бот; /health;
 *  2b. режим: сервер стартует в clean (welcome, /health, telemetry.server); в clean все 6 воздействий и
 *      control.director → clean_mode, бот не видит ничего нового; control.mode show (роль operator) → mode.state;
 *  2c. источник: незнакомый, пустой и иначе написанный source — зрители (donations_off при донатах из поставки);
 *   3. nemesis — в кольце 14–24 блока, вне взгляда бота, имя донатера, здоровье ×hpMul, флаги CHAOS|NEMESIS;
 *   4. boss_mutation — свечение видно боту, эффекты есть на сервере, моб охотится на стримера;
 *   5. taunt — строка в чате бота, надпись над мобом и её снятие через 4 с;
 *   6. menace_surge — бот видит ровно столько новых мобов, сколько в ack, все в кольце и вне взгляда;
 *      /bridge mode clean посреди трёх немезид и мутации: бот видит, как немезиды исчезли, мутация снята
 *      (ended, причина clean_mode), следующее воздействие отклоняется; обратно в show из приложения;
 *   7. inventory_curse — гнилая еда и возврат тех же предметов в те же слоты; снятие при выходе игрока;
 *      перемешанный хотбар (защищённый предмет на месте) и восстановление порядка;
 *      переход в clean посреди проклятия возвращает предметы сразу (ended, причина clean_mode);
 *   8. warden_lure — Варден (/summon) идёт к точке приманки;
 *  8b. исполнитель Директора (control.director): срез рельефа плоского мира, появление моба с подписью — бот видит его
 *      там, где просили, флаг 16 в world.*; ванильное превращение (кадавр под водой → зомби, DrownedConversionTime)
 *      плагин отменяет; move — моб доходит до точки; честный удар (M16): engage для моба ближнего
 *      боя — стоять, удара нет; урон от имени моба (/damage … by) без предупреждения и сквозь стену плагин отменяет;
 *      windup → lunge у стримера — удар с отметкой предупреждения ≥ 10 тиков (bot_hurt в ack);
 *      способности (M16): временный булыжник моба, блок мира моб не ломает, блок стримера из шоу — ломает; телепорт
 *      эндермена в точку и отказ ближе 2 блоков к стримеру; clear убирает мобов и временный булыжник; без кадров
 *      orphan-seconds — мобы убраны; clean убирает моба Директора;
 *   9. нагрузка: 40 мобов вокруг стримера 60 с — время моста за тик (бюджет p99 < 2 мс), TPS, поток world.delta;
 *  10. телеметрия, исполнение воздействий ≤ 25 мс после прогрева, /bridge;
 *  11. Варден: арена сида val83 из симулятора (бот сверяет её клетка в клетку), снаряжение сида (зелья видны —
 *      patchMinecraftData), Варден как из вопилки (поза EMERGING), бой — WardenTactic (modules/warden-killer/tactic);
 *      тот же сид на той же арене в симуляторе через SimBot: план и площадка совпадают, длительность ±25 %,
 *      победа без смерти, тик тактики p99 < 2 мс; сервер (warden.state) видел злого Вардена (warden-live.mjs);
 *      чистая остановка (клиентам 1001).
 * Код выхода 0 — все проверки прошли.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, readdirSync, existsSync, rmSync, createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPaper } from "./fetch-paper.mjs";
import { runConformance } from "../../modules/bridge/conformance/conformance.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { patchMinecraftData } from "../../modules/warden-killer/adapter/protocol-fix.js";
import { WARDEN } from "../../modules/warden-killer/tactic/index.js";
import { runLiveFight } from "./warden-live.mjs";
import { printCheck } from "./checks.mjs";
import { percentile } from "../../modules/core/src/stats.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VERSION = "1.21.1";
const BUILD = 133;
const BOT = "MaincraftIT";
/** Сид арены Вардена (фаза 11): T2, hard, столб — бой ~45 с (docs/bench/m12/warden-live.json). */
const WARDEN_SEED = "val83";
const SEED = 20261208;
const FLAG = { CHAOS: 2, NEMESIS: 4, HUNTING: 8 };
const SLOT = { MAIN0: 9, HOTBAR0: 36 }; // окно инвентаря игрока: 9–35 основной, 36–44 хотбар
const VIEW_HALF_DEG = 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ждать, пока fn() не вернёт истину (сразу или обещанием); null — по таймауту. */
async function until(fn, ms = 5000, step = 50) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

/**
 * Дождаться promise, но не дольше ms; null — не дождались. Таймер снимается сразу: забытый таймер на минуту держал бы
 * процесс живым после итога прогона.
 */
async function within(promise, ms) {
  let timer = null;
  const late = new Promise((r) => {
    timer = setTimeout(() => r(null), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * Угол между взглядом бота и направлением на точку по горизонтали, градусы. Mineflayer хранит yaw как π − yaw
 * Minecraft (радианы); взгляд Minecraft — (−sin yaw, cos yaw).
 */
function viewAngle(botPos, mineflayerYaw, p) {
  const yaw = Math.PI - mineflayerYaw;
  const fx = -Math.sin(yaw);
  const fz = Math.cos(yaw);
  const dx = p.x - botPos.x;
  const dz = p.z - botPos.z;
  const len = Math.hypot(dx, dz) || 1;
  return (Math.acos(Math.max(-1, Math.min(1, (fx * dx + fz * dz) / len))) * 180) / Math.PI;
}

// ---------------------------------------------------------------------------------------------- сервер

class Paper {
  constructor(dir) {
    this.dir = dir;
    this.lines = [];
    this.exit = null;
    this.log = createWriteStream(join(dir, "it-server.log"));
  }

  start({ jar, repo, env }) {
    const args = [
      "-Xms1G",
      "-Xmx2G",
      "-Dcom.mojang.eula.agree=true",
      `-DbundlerRepoDir=${repo}`, // уже разложенные fetch-paper.mjs библиотеки и пропатченный jar — без скачивания
      "-DIReallyKnowWhatIAmDoingISwear=true", // сборка закреплена намеренно (как на сервере владельца): без паузы «устарела»
      "-Dstdout.encoding=UTF-8",
      "-Dstderr.encoding=UTF-8",
      "-jar",
      jar,
      "--nogui",
    ];
    this.proc = spawn("java", args, { cwd: this.dir, env, stdio: ["pipe", "pipe", "pipe"] });
    const onLine = (raw) => {
      // eslint-disable-next-line no-control-regex -- вырезаем цветовые коды ANSI (ESC [ … m) из консоли сервера
      const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
      this.lines.push({ at: Date.now(), line });
      this.log.write(`${line}\n`);
    };
    createInterface({ input: this.proc.stdout }).on("line", onLine);
    createInterface({ input: this.proc.stderr }).on("line", onLine);
    this.exited = new Promise((r) =>
      this.proc.on("exit", (code, signal) => {
        this.exit = { code, signal };
        r(this.exit);
      }),
    );
  }

  command(cmd) {
    if (!this.exit) this.proc.stdin.write(`${cmd}\n`);
  }

  async waitLine(re, { from = 0, timeoutMs = 10000 } = {}) {
    let i = from;
    return until(() => {
      for (; i < this.lines.length; i++) {
        const m = re.exec(this.lines[i].line);
        if (m) return { m, line: this.lines[i].line, index: i };
      }
      return this.exit ? { exited: true } : null;
    }, timeoutMs, 20).then((r) => (r?.exited ? null : r));
  }

  /** Команда консоли и первая строка ответа, подходящая под re. */
  query(cmd, re, timeoutMs = 5000) {
    const from = this.lines.length;
    this.command(cmd);
    return this.waitLine(re, { from, timeoutMs });
  }

  async stop(timeoutMs = 60000) {
    if (this.exit) return this.exit;
    this.command("stop");
    const r = await within(this.exited, timeoutMs);
    if (r) return r;
    this.proc.kill("SIGKILL");
    return { ...(await this.exited), killed: true };
  }
}

async function paperBuild() {
  const home = join(ROOT, `server-pack/.cache/paper-${VERSION}-${BUILD}`);
  const jar = join(home, `paper-${VERSION}-${BUILD}.jar`);
  if (existsSync(jar) && existsSync(join(home, "versions")) && existsSync(join(home, "libraries"))) return { jar, dir: home };
  const r = await fetchPaper({ version: VERSION, build: BUILD });
  return { jar: r.jar, dir: r.dir };
}

function pluginJar() {
  const libs = join(ROOT, "server-pack/paper-plugin/build/libs");
  const jars = existsSync(libs) ? readdirSync(libs).filter((f) => /^MaincraftBridge-.+\.jar$/.test(f)) : [];
  if (jars.length !== 1) throw new Error(`нужен ровно один собранный плагин в ${libs} (сборка: docs/SERVER_PACK.md), найдено ${jars.length}`);
  return join(libs, jars[0]);
}

/**
 * Каталог изолированного сервера: server.properties (127.0.0.1, порт mcPort, offline-mode), плагин и его config.yml
 * с портом моста bridgePort. Мир по умолчанию плоский; стресс Директора (director-stress.mjs) берёт обычный с сидом.
 */
function prepareServer(dir, { mcPort, bridgePort, plugin, levelType = "minecraft:flat", levelSeed = null, viewDistance = 6, motd = "maincraft paper-it", orphanSeconds = null }) {
  if (mcPort === 25565 || bridgePort === 25565) throw new Error("порт 25565 — боевой сервер владельца: тестам он запрещён");
  mkdirSync(join(dir, "plugins/MaincraftBridge"), { recursive: true });
  mkdirSync(join(dir, "plugins/bStats"), { recursive: true });
  copyFileSync(plugin, join(dir, "plugins", basename(plugin)));
  writeFileSync(join(dir, "plugins/bStats/config.yml"), "enabled: false\nlogFailedRequests: false\n");
  writeFileSync(
    join(dir, "server.properties"),
    [
      "online-mode=false",
      "server-ip=127.0.0.1",
      `server-port=${mcPort}`,
      `level-type=${levelType.replace(":", "\\:")}`,
      ...(levelSeed != null ? [`level-seed=${levelSeed}`] : []),
      "generate-structures=false",
      "difficulty=normal",
      "gamemode=survival",
      "spawn-protection=0",
      // false нельзя: Paper 1.21.1 тогда сразу убирает мобов, призванных /summon (Варден в тесте); естественное
      // появление выключает gamerule doMobSpawning после старта
      "spawn-monsters=true",
      "spawn-animals=false",
      "spawn-npcs=false",
      "allow-nether=false",
      `view-distance=${viewDistance}`,
      `simulation-distance=${viewDistance}`,
      "max-players=4",
      "enable-query=false",
      "enable-rcon=false",
      "enforce-secure-profile=false",
      `motd=${motd}`,
      "",
    ].join("\n"),
  );
  // конфиг плагина — тот, что в поставке, с другими портом, стримером и сидом
  let cfg = readFileSync(join(ROOT, "server-pack/paper-plugin/src/main/resources/config.yml"), "utf8");
  const sub = (re, to) => {
    if (!re.test(cfg)) throw new Error(`config.yml: нет ${re}`);
    cfg = cfg.replace(re, to);
  };
  sub(/^ {2}port: \d+$/m, `  port: ${bridgePort}`);
  sub(/^streamer: ".*"$/m, `streamer: "${BOT}"`);
  sub(/^ {2}seed: \d+$/m, `  seed: ${SEED}`);
  if (orphanSeconds != null) sub(/^ {2}orphan-seconds: \d+$/m, `  orphan-seconds: ${orphanSeconds}`);
  writeFileSync(join(dir, "plugins/MaincraftBridge/config.yml"), cfg);
}

// ---------------------------------------------------------------------------------------------- бот

function connectBot(port, obs) {
  const req = createRequire(join(ROOT, "agent/package.json"));
  // minecraft-data описывает potion_contents 1.21.1 полем из 1.21.2: без правки бот не видит зелья (adapter/protocol-fix.js)
  patchMinecraftData(req("minecraft-data"), VERSION);
  const mineflayer = req("mineflayer");
  return new Promise((res, rej) => {
    const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: BOT, auth: "offline", version: VERSION, hideErrors: true, logErrors: false });
    let done = false;
    const fail = (e) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      rej(e instanceof Error ? e : new Error(String(e)));
    };
    const t = setTimeout(() => fail(new Error("бот не вошёл за 30 с")), 30000);
    bot.on("error", (e) => fail(e)); // после входа ошибки сокета при остановке сервера не роняют тест
    bot.once("kicked", (reason) => fail(new Error(`бот выкинут: ${JSON.stringify(reason)}`)));
    bot.once("spawn", () => {
      done = true;
      clearTimeout(t);
      bot.on("entitySpawn", (e) =>
        obs.spawns.push({ at: Date.now(), id: e.id, name: e.name, uuid: e.uuid, pos: e.position.clone(), botPos: bot.entity.position.clone(), botYaw: bot.entity.yaw }),
      );
      bot.on("entityGone", (e) => obs.gone.push({ at: Date.now(), id: e.id, name: e.name }));
      bot.on("message", (msg) => obs.chat.push({ at: Date.now(), text: msg.toString() }));
      res(bot);
    });
  });
}

const item = (bot, slot) => {
  const it = bot.inventory.slots[slot];
  return it ? { name: it.name, count: it.count, custom: it.customName == null ? null : JSON.stringify(it.customName) } : null;
};
const hotbar = (bot) => Array.from({ length: 9 }, (_, i) => item(bot, SLOT.HOTBAR0 + i));
const sameItems = (a, b) => JSON.stringify(a.map((x) => x && [x.name, x.count])) === JSON.stringify(b.map((x) => x && [x.name, x.count]));
const countOf = (bot, name) => bot.inventory.slots.reduce((n, it) => n + (it && it.name === name ? it.count : 0), 0);

// ---------------------------------------------------------------------------------------------- тест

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

  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
    printCheck("paper-it", name, ok, detail);
  };
  const metrics = {};

  const paper = await paperBuild();
  const plugin = pluginJar();
  const mcPort = await freePort();
  let bridgePort = await freePort();
  while (bridgePort === mcPort) bridgePort = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "maincraft-paper-it-"));
  prepareServer(dir, { mcPort, bridgePort, plugin, orphanSeconds: 3 });
  const secret = randomBytes(48).toString("base64url");
  const server = new Paper(dir);
  process.on("exit", () => {
    if (server.proc && !server.exit) server.proc.kill("SIGKILL");
  });

  const obs = { spawns: [], gone: [], chat: [] };
  const feed = [];
  let bot = null;
  let tool = null;
  let app = null;
  const closeCodes = [];
  const t0 = Date.now();
  try {
    console.log(`Paper ${VERSION}-${BUILD}, плагин ${basename(plugin)}, каталог ${dir}`);
    server.start({ jar: paper.jar, repo: paper.dir, env: { ...process.env, LANG: "C.UTF-8", MAINCRAFT_BRIDGE_SECRET: secret } });
    const listen = await server.waitLine(/(ws:\/\/127\.0\.0\.1:\d+\/\S+) \(mc-bridge\/1\)/, { timeoutMs: 240000 });
    const done = listen && (await server.waitLine(/Done \(([\d.,]+)s\)!/, { timeoutMs: 240000 }));
    check("сервер запустился, плагин слушает мост", listen && done, server.lines.slice(-15).map((l) => l.line).join("\n"));
    if (!listen || !done) throw new Error("сервер не запустился");
    // версия в plugin.yml = версия сборки (имя jar): в M9 нашёлся jar 0.5.0 с plugin.yml 0.4.0
    const jarVersion = /^MaincraftBridge-(.+)\.jar$/.exec(basename(plugin))[1];
    const enabling = server.lines.find((l) => /Enabling MaincraftBridge v(\S+)/.test(l.line));
    const loadedVersion = enabling ? /Enabling MaincraftBridge v(\S+)/.exec(enabling.line)[1] : null;
    check(`Paper загрузил плагин той же версии, что сборка (${jarVersion})`, loadedVersion === jarVersion, `в plugin.yml: ${loadedVersion}`);
    const url = listen.m[1];
    metrics.bootS = Math.round((Date.now() - t0) / 100) / 10;
    metrics.paperDoneS = Number(done.m[1].replace(",", "."));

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
      "time set 6000",
      "weather clear",
    ]) {
      server.command(c);
    }

    const exp = Math.floor(Date.now() / 1000) + 3600;
    const tokens = {
      app: issueToken(secret, { role: "app", exp }),
      operator: issueToken(secret, { role: "operator", exp }),
      overlay: issueToken(secret, { role: "overlay", exp }),
      tool: issueToken(secret, { role: "tool", exp }),
      foreign: issueToken(randomBytes(48).toString("base64url"), { role: "app", exp }),
    };

    // ---------------------------------------------------------------- 1. conformance
    const conf = await runConformance({ url, tokens });
    for (const c of conf.checks) check(`conformance: ${c.name}`, c.ok, c.detail);

    // ---------------------------------------------------------------- 2. бот, мир, клиенты моста
    tool = new BridgeClient({
      url,
      token: tokens.tool,
      role: "tool",
      onMessage: (m) => feed.push({ at: Date.now(), m }),
      onState: (s, info) => {
        if (s === "reconnecting") closeCodes.push(info?.code);
      },
    });
    // консоль владельца: воздействия и режим clean ↔ show (у токена сайта, app, смены режима нет — это conformance)
    app = new BridgeClient({ url, token: tokens.operator, role: "operator" });
    tool.start();
    app.start();
    const opened = await until(() => tool.state === "open" && app.state === "open", 5000);
    check("клиенты моста: tool и app открыты", opened, { tool: tool.state, app: app.state });
    const tOpen = Date.now();

    bot = await connectBot(mcPort, obs);
    server.command(`tp ${BOT} 0.5 -60 0.5 0 0`);
    for (const c of ["resistance infinite 4", "saturation infinite 0"]) server.command(`effect give ${BOT} minecraft:${c} true`);
    await until(() => Math.abs(bot.entity.position.x - 0.5) < 0.01 && Math.abs(bot.entity.position.z - 0.5) < 0.01, 5000);
    await sleep(1500);
    const waitFeed = (pred, ms = 5000, from = 0) => until(() => feed.slice(from).find((x) => pred(x.m))?.m, ms);

    const st = await waitFeed((m) => m.t === "bot.status" && m.d.username === BOT && Math.abs(m.d.position.x - bot.entity.position.x) <= 1, 5000);
    check(
      "bot.status: ник, id, здоровье и позиция как у бота",
      st && st.d.entityId === bot.entity.id && Math.abs(st.d.health - bot.health) <= 0.5 && Math.abs(st.d.position.z - bot.entity.position.z) <= 1 && st.d.gameMode === "survival",
      st?.d,
    );
    const me = await until(() => tool.world.entities.get(bot.entity.id), 3000);
    check(
      "world.*: игрок-стример с тем же id и позицией (±0.3)",
      me && me.type === "player" && Math.abs(me.x - bot.entity.position.x) <= 0.3 && Math.abs(me.z - bot.entity.position.z) <= 0.3 && Math.abs(me.y - bot.entity.position.y) <= 0.3,
      { me, bot: bot.entity.position },
    );
    const health = await fetch(`http://127.0.0.1:${bridgePort}/health`).then(async (r) => ({ status: r.status, body: await r.json() }));
    check("/health: 200, ok, протокол, клиенты", health.status === 200 && health.body.ok === true && health.body.proto === "mc-bridge/1" && health.body.clients >= 2, health);

    // команды не чаще 2/с (предел сервера): между ними 600 мс
    let lastCmd = 0;
    const rtt = [];
    const cmd = async (effect, params = {}, extra = {}) => {
      const wait = lastCmd + 600 - Date.now();
      if (wait > 0) await sleep(wait);
      lastCmd = Date.now();
      const a = await app.control("control.chaos", { effect, params, source: "app", ...extra });
      rtt.push(Date.now() - lastCmd);
      return a;
    };

    // ---------------------------------------------------------------- 2b. режим clean (по умолчанию): мир не меняется
    const telClean = await waitFeed((m) => m.t === "telemetry.server" && typeof m.d.mode === "string", 3000);
    check(
      "режим при запуске: clean в welcome (app, tool), /health и telemetry.server",
      app.welcome?.mode === "clean" && tool.welcome?.mode === "clean" && health.body.mode === "clean" && telClean?.d.mode === "clean",
      { app: app.welcome?.mode, tool: tool.welcome?.mode, health: health.body.mode, telemetry: telClean?.d.mode },
    );
    let tClean = Date.now();
    let fromClean = feed.length;
    const invSnap = () => JSON.stringify(bot.inventory.slots.map((it) => (it ? [it.name, it.count] : null)));
    const invClean = invSnap();
    const refusedClean = [];
    for (const [effect, params] of [
      ["nemesis", { kind: "vindicator", donor: "IT_Clean", name: "IT_Clean", hpMul: 2 }],
      ["menace_surge", { amount: 0.3 }],
      ["taunt", { text: "clean run?", donor: "IT_Clean" }],
      ["boss_mutation", { archetype: "berserker", duration: 30 }],
      ["inventory_curse", { variant: "shuffle_hotbar", duration: 10 }],
      ["warden_lure", {}],
    ]) {
      const a = await cmd(effect, params);
      refusedClean.push(`${effect}:${a.ok ? "ok" : a.reason}`);
    }
    check("clean: все 6 воздействий → clean_mode", refusedClean.every((r) => r.endsWith(":clean_mode")), refusedClean.join(", "));
    const dirClean = await app.control("control.director", { intents: [{ id: bot.entity.id, intent: "rush" }] });
    check("clean: control.director → clean_mode", dirClean.ok === false && dirClean.reason === "clean_mode", dirClean);
    await sleep(1500);
    const appeared = obs.spawns.filter((x) => x.at >= tClean && x.name !== "player");
    const chatClean = obs.chat.filter((c) => c.at >= tClean);
    check(
      "clean: бот не видит новых сущностей, чат и инвентарь без изменений, chaos.event нет",
      appeared.length === 0 && chatClean.length === 0 && invSnap() === invClean && !feed.slice(fromClean).some((x) => x.m.t === "chaos.event"),
      { appeared: appeared.map((x) => x.name), chat: chatClean.map((c) => c.text), inv: invSnap() === invClean },
    );
    fromClean = feed.length;
    const toShow = await app.control("control.mode", { mode: "show" });
    const shown = await waitFeed((m) => m.t === "mode.state" && m.d.mode === "show", 3000, fromClean);
    check(
      "control.mode show: ack ok, mode.state всем (источник control)",
      toShow.ok === true && toShow.data?.mode === "show" && toShow.data?.changed === true && shown?.d.label === "SHOW MODE" && shown?.d.source === "control",
      { ack: toShow, state: shown?.d },
    );
    const telShow = await waitFeed((m) => m.t === "telemetry.server" && m.d.mode === "show", 3000, fromClean);
    check("telemetry.server: mode show", telShow, telShow?.d);

    // ---------------------------------------------------------------- 2c. источник: владелец — только app, site, director
    // внешний критик, раунд 0: незнакомый, пустой и иначе написанный source проходил как команда владельца. Донаты в
    // конфиге поставки выключены (donations.triggerGameplay: false) — такие команды плагин обязан отклонить сам.
    const tSrc = Date.now();
    const oddSources = [];
    for (const source of ["it", undefined, "Donation", "APP"]) {
      const a = await cmd("taunt", { text: `источник ${source ?? "пустой"}` }, { source });
      oddSources.push(`${source ?? "∅"}:${a.ok ? "ok" : a.reason}`);
    }
    await sleep(800);
    check(
      "show: незнакомый, пустой и иначе написанный source — зрители: donations_off, в чат ничего",
      oddSources.every((r) => r.endsWith(":donations_off")) && !obs.chat.some((c) => c.at >= tSrc && c.text.includes("источник")),
      oddSources.join(", "),
    );

    // ---------------------------------------------------------------- 3. nemesis
    let tCmd = Date.now();
    const nem = await cmd("nemesis", { kind: "vindicator", donor: "IT_Donor", hpMul: 2 });
    const nd = nem.data ?? {};
    check("nemesis: ack ok, имя от донатера", nem.ok && nem.target === "IT_Donor" && nd.kind === "vindicator", nem);
    check("nemesis: в кольце 14–24 блока (по ack)", nd.dist >= 14 - 0.75 && nd.dist <= 24 + 0.75, nd.dist);
    check("nemesis: плагин считает вне взгляда", nd.inSight === false, nd.inSight);
    check("nemesis: здоровье ×2 (поборник 24 → 48)", nd.hp === 48, nd.hp);
    const nSeen = await until(() => obs.spawns.find((s) => s.id === nd.id), 3000);
    check("nemesis: бот видит поборника с тем же id", nSeen && nSeen.name === "vindicator", nSeen);
    if (nSeen) {
      const ang = viewAngle(nSeen.botPos, nSeen.botYaw, nSeen.pos);
      const dist = hdist(nSeen.pos, nSeen.botPos);
      metrics.nemesis = { dist: Math.round(dist * 100) / 100, viewAngleDeg: Math.round(ang * 10) / 10 };
      check("nemesis: глазами бота — вне поля зрения (> 60° от взгляда)", ang > VIEW_HALF_DEG - 0.5, { ang, dist });
      check("nemesis: глазами бота — в кольце 14–24", dist >= 13.25 && dist <= 24.75, dist);
      const meta = bot.entities[nd.id]?.metadata?.[2];
      check("nemesis: имя над мобом от донатера", JSON.stringify(meta ?? "").includes("IT_Donor"), meta);
    }
    const nw = await until(() => tool.world.entities.get(nd.id), 2000);
    check("nemesis: в world.* с флагами CHAOS|NEMESIS", nw && (nw.flags & (FLAG.CHAOS | FLAG.NEMESIS)) === (FLAG.CHAOS | FLAG.NEMESIS), nw);
    const nev = await waitFeed((m) => m.t === "chaos.event" && m.d.id === nem.requestId, 2000);
    check(
      "nemesis: chaos.event executed (источник, зритель, цель)",
      nev && nev.d.status === "executed" && nev.d.effect === "nemesis" && nev.d.source === "app" && nev.d.viewer === "IT_Donor" && nev.d.target === "IT_Donor",
      nev?.d,
    );

    // ---------------------------------------------------------------- 4. boss_mutation
    const mut = await cmd("boss_mutation", { archetype: "berserker", duration: 20 });
    check("boss_mutation: ack ok, мутирует немезида", mut.ok && mut.data?.id === nd.id && mut.data?.archetype === "berserker", mut);
    const glow = await until(() => (bot.entities[nd.id]?.metadata?.[0] ?? 0) & 0x40, 3000);
    check("boss_mutation: бот видит свечение (флаг 0x40)", glow);
    const uuid = bot.entities[nd.id]?.uuid ?? nSeen?.uuid;
    const fx = uuid ? await server.query(`data get entity ${uuid} active_effects`, /has the following entity data: (.+)$/) : null;
    const fxText = fx?.m[1] ?? "";
    check(
      "boss_mutation: на сервере у моба strength, speed, glowing",
      ["strength", "speed", "glowing"].every((e) => fxText.includes(`minecraft:${e}`)),
      fxText.slice(0, 300),
    );
    const hunting = await until(() => (tool.world.entities.get(nd.id)?.flags ?? 0) & FLAG.HUNTING, 3000);
    check("boss_mutation: моб охотится на стримера (флаг HUNTING)", hunting, tool.world.entities.get(nd.id));

    // ---------------------------------------------------------------- 5. taunt
    const near = await until(() => {
      const e = bot.entities[nd.id];
      return e && e.position.distanceTo(bot.entity.position) < 12;
    }, 20000);
    check("taunt: немезида подошла ближе 12 блоков", near, bot.entities[nd.id]?.position);
    const text = "Привет из интеграционного теста";
    tCmd = Date.now();
    const taunt = await cmd("taunt", { donor: "IT_Donor", text });
    check("taunt: ack ok, говорит немезида", taunt.ok && taunt.data?.id === nd.id && taunt.target === "IT_Donor" && taunt.data?.text === text, taunt);
    const line = await until(() => obs.chat.find((c) => c.at >= tCmd && c.text.includes(text)), 3000);
    check("taunt: строка в чате у бота", line && line.text.includes(`<IT_Donor> ${text}`), line?.text);
    const disp = await until(() => obs.spawns.find((s) => s.at >= tCmd && s.name === "text_display"), 3000);
    check("taunt: над мобом надпись (text_display рядом с ним)", disp && bot.entities[nd.id] && hdist(disp.pos, bot.entities[nd.id].position) < 2, disp);
    const dispGone = disp && (await until(() => obs.gone.find((g) => g.id === disp.id), 8000));
    check("taunt: надпись снята через ~4 с (80 тиков)", dispGone && dispGone.at - disp.at >= 3000 && dispGone.at - disp.at <= 6500, dispGone && dispGone.at - disp.at);

    // ---------------------------------------------------------------- 6. menace_surge
    tCmd = Date.now();
    const surge = await cmd("menace_surge", { amount: 0.3 }, { amount: 0.3 });
    check("menace_surge: ack ok, spawned = kinds", surge.ok && surge.data?.spawned >= 1 && surge.data.spawned === surge.data.kinds.length, surge);
    await sleep(1500);
    const fresh = obs.spawns.filter((s) => s.at >= tCmd && (s.name === "husk" || s.name === "spider"));
    check("menace_surge: бот видит столько же новых мобов", fresh.length === surge.data?.spawned, fresh.map((s) => s.name));
    const ring = fresh.map((s) => ({ name: s.name, dist: Math.round(hdist(s.pos, s.botPos) * 100) / 100, ang: Math.round(viewAngle(s.botPos, s.botYaw, s.pos) * 10) / 10 }));
    metrics.surge = ring;
    check("menace_surge: все в кольце 14–28 и вне взгляда бота", ring.length > 0 && ring.every((r) => r.dist >= 13.25 && r.dist <= 28.75 && r.ang > VIEW_HALF_DEG - 0.5), ring);
    const surgeEv = await waitFeed((m) => m.t === "chaos.event" && m.d.id === surge.requestId, 2000);
    check("menace_surge: chaos.event с amount", surgeEv && surgeEv.d.status === "executed" && surgeEv.d.amount === 0.3 && surgeEv.d.target === "squad", surgeEv?.d);

    // мобы больше не нужны: дальше инвентарь и Варден
    server.command("kill @e[type=!minecraft:player]");
    const mutEnd = await waitFeed((m) => m.t === "chaos.event" && m.d.status === "ended" && m.d.effect === "boss_mutation", 3000);
    check("boss_mutation: моб убит — событие ended", mutEnd, mutEnd?.d);

    // ещё три немезиды разного роста: та же проверка «в кольце и вне взгляда» глазами бота, время исполнения после прогрева
    await until(() => !obs.spawns.some((s) => s.at >= tCmd && !obs.gone.some((g) => g.id === s.id) && bot.entities[s.id] && s.name !== "text_display"), 3000);
    server.command(`tp ${BOT} 0.5 -60 0.5 0 0`);
    await sleep(500);
    const more = [];
    for (const kind of ["pillager", "spider", "enderman"]) {
      const a = await cmd("nemesis", { kind, name: `IT ${kind}` });
      const seen = a.ok && (await until(() => obs.spawns.find((s) => s.id === a.data.id), 3000));
      more.push({ kind, ok: a.ok, reason: a.reason, inSight: a.data?.inSight, dist: seen ? Math.round(hdist(seen.pos, seen.botPos) * 100) / 100 : null, ang: seen ? Math.round(viewAngle(seen.botPos, seen.botYaw, seen.pos) * 10) / 10 : null });
    }
    metrics.moreNemeses = more;
    check(
      "nemesis ×3 (pillager, spider, enderman): в кольце 14–24 и вне взгляда бота",
      more.every((m) => m.ok && m.inSight === false && m.dist >= 13.25 && m.dist <= 24.75 && m.ang > VIEW_HALF_DEG - 0.5),
      more,
    );

    // переход в clean командой консоли: всё, что внесли зрители, исчезает из мира сразу
    const mut2 = await cmd("boss_mutation", { archetype: "stalker", duration: 120 });
    const alive = obs.spawns.filter((x) => x.at >= tCmd && ["pillager", "spider", "enderman"].includes(x.name) && bot.entities[x.id]);
    let fromMode = feed.length;
    const tMode = Date.now();
    server.command("bridge mode clean");
    const toClean = await waitFeed((m) => m.t === "mode.state" && m.d.mode === "clean", 3000, fromMode);
    const allGone = await until(() => alive.every((x) => obs.gone.some((g) => g.id === x.id && g.at >= tMode)), 3000);
    const mutCleaned = await waitFeed((m) => m.t === "chaos.event" && m.d.status === "ended" && m.d.effect === "boss_mutation" && m.d.reason === "clean_mode", 3000, fromMode);
    check("/bridge mode clean: mode.state CLEAN RUN, источник command", toClean?.d.label === "CLEAN RUN" && toClean?.d.source === "command", toClean?.d);
    check("переход в clean: бот видит, как исчезли все 3 немезиды", mut2.ok && alive.length === 3 && allGone, { mutation: mut2.ok, alive: alive.map((x) => x.name), gone: obs.gone.filter((g) => g.at >= tMode).map((g) => g.name) });
    check("переход в clean: мутация снята, chaos.event ended с причиной clean_mode", mutCleaned, mutCleaned?.d);
    const afterClean = await cmd("nemesis", { kind: "zombie", name: "IT after clean" });
    check("после перехода в clean воздействие снова отклоняется", afterClean.ok === false && afterClean.reason === "clean_mode", afterClean);
    fromMode = feed.length;
    const backShow = await app.control("control.mode", { mode: "show" });
    check("обратно в show из приложения", backShow.ok && backShow.data?.mode === "show" && (await waitFeed((m) => m.t === "mode.state" && m.d.mode === "show", 3000, fromMode)), backShow);
    server.command("kill @e[type=!minecraft:player]");
    await sleep(500);

    // ---------------------------------------------------------------- 7. inventory_curse
    server.command(`clear ${BOT}`);
    server.command(`item replace entity ${BOT} hotbar.0 with minecraft:bread 5`);
    server.command(`item replace entity ${BOT} hotbar.1 with minecraft:cooked_beef 3`);
    server.command(`item replace entity ${BOT} hotbar.2 with minecraft:golden_apple 1`);
    server.command(`item replace entity ${BOT} inventory.0 with minecraft:apple 7`);
    // ждём ровно такой инвентарь: команды консоли и команды моста исполняются в разных местах тика
    const invIs = (want) => bot.inventory.slots.every((it, i) => (want[i] ? it && it.name === want[i][0] && it.count === want[i][1] : !it || i < SLOT.MAIN0));
    const kitFood = { [SLOT.HOTBAR0]: ["bread", 5], [SLOT.HOTBAR0 + 1]: ["cooked_beef", 3], [SLOT.HOTBAR0 + 2]: ["golden_apple", 1], [SLOT.MAIN0]: ["apple", 7] };
    const filled = await until(() => invIs(kitFood), 3000);
    check("inventory: предметы выданы", filled);
    let fromFeed = feed.length;
    const rot = await cmd("inventory_curse", { variant: "rotten_food", duration: 5 });
    check("rotten_food: ack ok, 3 слота", rot.ok && rot.data?.slots === 3, rot);
    const rotten = await until(
      () => [SLOT.HOTBAR0, SLOT.HOTBAR0 + 1, SLOT.MAIN0].every((s) => item(bot, s)?.name === "rotten_flesh") && countOf(bot, "rotten_flesh") === 15,
      3000,
    );
    check("rotten_food: у бота гнилая плоть в тех же слотах (5+3+7)", rotten, hotbar(bot).slice(0, 3));
    check("rotten_food: имя «Проклятая еда»", (item(bot, SLOT.HOTBAR0)?.custom ?? "").includes("Проклятая еда"), item(bot, SLOT.HOTBAR0));
    check("rotten_food: золотое яблоко (защищено) не тронуто", item(bot, SLOT.HOTBAR0 + 2)?.name === "golden_apple" && item(bot, SLOT.HOTBAR0 + 2)?.count === 1);
    const st2 = await waitFeed((m) => m.t === "bot.status" && m.d.curses?.includes("rotten_food"), 2000, fromFeed);
    check("rotten_food: bot.status показывает проклятие", st2);
    const rotEnd = await waitFeed((m) => m.t === "chaos.event" && m.d.status === "ended" && m.d.variant === "rotten_food", 8000, fromFeed);
    check("rotten_food: через 5 с событие ended", rotEnd && rotEnd.d.player === BOT, rotEnd?.d);
    const back = await until(
      () =>
        item(bot, SLOT.HOTBAR0)?.name === "bread" && item(bot, SLOT.HOTBAR0)?.count === 5 &&
        item(bot, SLOT.HOTBAR0 + 1)?.name === "cooked_beef" && item(bot, SLOT.HOTBAR0 + 1)?.count === 3 &&
        item(bot, SLOT.MAIN0)?.name === "apple" && item(bot, SLOT.MAIN0)?.count === 7 && countOf(bot, "rotten_flesh") === 0,
      3000,
    );
    check("rotten_food: еда вернулась в те же слоты и количества", back, [item(bot, SLOT.HOTBAR0), item(bot, SLOT.HOTBAR0 + 1), item(bot, SLOT.MAIN0)]);

    // выход игрока посреди проклятия: предметы возвращаются до сохранения игрока
    server.command(`clear ${BOT}`);
    server.command(`item replace entity ${BOT} hotbar.0 with minecraft:bread 4`);
    check("inventory: только хлеб ×4", await until(() => invIs({ [SLOT.HOTBAR0]: ["bread", 4] }), 3000));
    const rot2 = await cmd("inventory_curse", { variant: "rotten_food", duration: 60 });
    const rotten2 = await until(() => item(bot, SLOT.HOTBAR0)?.name === "rotten_flesh", 3000);
    check("rotten_food 60 с: наложено", rot2.ok && rotten2, rot2);
    const ended = new Promise((r) => bot.once("end", r));
    bot.quit();
    await within(ended, 5000);
    await sleep(500);
    bot = await connectBot(mcPort, obs);
    const restored = await until(() => item(bot, SLOT.HOTBAR0)?.name === "bread" && item(bot, SLOT.HOTBAR0)?.count === 4 && countOf(bot, "rotten_flesh") === 0, 5000);
    check("rotten_food: выход игрока снимает проклятие — после входа снова хлеб", restored, item(bot, SLOT.HOTBAR0));
    const st3 = await waitFeed((m) => m.t === "bot.status" && m.d.entityId === bot.entity.id, 3000);
    check("после входа: bot.status снова идёт, проклятий нет", st3 && st3.d.curses.length === 0, st3?.d.curses);

    // переход в clean посреди проклятия: еда возвращается сразу, без ожидания срока
    const rot3 = await cmd("inventory_curse", { variant: "rotten_food", duration: 60 });
    const rotten3 = await until(() => item(bot, SLOT.HOTBAR0)?.name === "rotten_flesh", 3000);
    fromFeed = feed.length;
    const cleanAck = await app.control("control.mode", { mode: "clean" });
    const back3 = await until(() => item(bot, SLOT.HOTBAR0)?.name === "bread" && item(bot, SLOT.HOTBAR0)?.count === 4 && countOf(bot, "rotten_flesh") === 0, 3000);
    const curseEnd = await waitFeed((m) => m.t === "chaos.event" && m.d.status === "ended" && m.d.effect === "inventory_curse" && m.d.reason === "clean_mode", 3000, fromFeed);
    check("переход в clean посреди проклятия: хлеб ×4 вернулся сразу, ended с причиной clean_mode", rot3.ok && rotten3 && cleanAck.ok && back3 && curseEnd?.d.player === BOT, { rot3, cleanAck, end: curseEnd?.d });
    const show3 = await app.control("control.mode", { mode: "show" });
    check("и снова show", show3.ok && show3.data?.mode === "show", show3);

    // перемешанный хотбар
    server.command(`clear ${BOT}`);
    const kit = ["stone_sword", "bow", "arrow 32", "torch 16", "oak_planks 20", "bread 3", "cobblestone 16"];
    kit.forEach((k, i) => server.command(`item replace entity ${BOT} hotbar.${i} with minecraft:${k}`));
    const kitHotbar = Object.fromEntries(kit.map((k, i) => [SLOT.HOTBAR0 + i, [k.split(" ")[0], Number(k.split(" ")[1] ?? 1)]]));
    check("inventory: хотбар из 7 предметов", await until(() => invIs(kitHotbar), 3000));
    const before = hotbar(bot);
    fromFeed = feed.length;
    const sh = await cmd("inventory_curse", { variant: "shuffle_hotbar", duration: 6 });
    check("shuffle_hotbar: ack ok", sh.ok && sh.data?.slots >= 2, sh);
    let changed = 0;
    let cobbleMoved = false;
    let shEnd = null;
    const t1 = Date.now();
    while (Date.now() - t1 < 10000 && !shEnd) {
      const h = hotbar(bot);
      if (!sameItems(h, before)) changed++;
      if (h[6]?.name !== "cobblestone") cobbleMoved = true;
      shEnd = feed.slice(fromFeed).find((x) => x.m.t === "chaos.event" && x.m.d.status === "ended" && x.m.d.variant === "shuffle_hotbar")?.m ?? null;
      await sleep(100);
    }
    check("shuffle_hotbar: порядок у бота изменился", changed > 0, changed);
    check("shuffle_hotbar: булыжник (защищён) не сдвинулся", !cobbleMoved);
    check("shuffle_hotbar: через 6 с событие ended", shEnd);
    const order = await until(() => sameItems(hotbar(bot), before), 3000);
    check("shuffle_hotbar: после конца порядок как был", order, { before: before.map((x) => x?.name), after: hotbar(bot).map((x) => x?.name) });

    // ---------------------------------------------------------------- 8. warden_lure
    server.command(`clear ${BOT}`);
    server.command(`tp ${BOT} 0.5 -60 0.5 0 0`);
    await until(() => Math.abs(bot.entity.position.x - 0.5) < 0.01 && Math.abs(bot.entity.position.z - 0.5) < 0.01, 3000);
    tCmd = Date.now();
    server.command("summon minecraft:warden 30.5 -60 0.5");
    const wSeen = await until(() => obs.spawns.find((s) => s.at >= tCmd && s.name === "warden"), 5000);
    check("Варден: бот видит призванного Вардена", wSeen);
    const ws = await waitFeed((m) => m.t === "warden.state" && m.d.present === true && wSeen && m.d.id === wSeen.id, 3000);
    check("warden.state: present, тот же id, dist ≈ 30", ws && Math.abs(ws.d.dist - 30) <= 1.5 && ws.d.angerLevel === "calm", ws?.d);
    await sleep(1000);
    const lure = await cmd("warden_lure", { distance: 8 });
    const ld = lure.data ?? {};
    const wNow = wSeen && bot.entities[wSeen.id];
    check("warden_lure: ack ok, точка ≥ 8 от бота и ≤ 15 от Вардена", lure.ok && ld.fromBot >= 8 - 0.75 && ld.fromWarden <= 15 + 0.75, lure);
    check(
      "warden_lure: точка лежит между ботом и Варденом (глазами бота)",
      wNow && Math.abs(hdist(ld, bot.entity.position) + hdist(ld, wNow.position) - hdist(bot.entity.position, wNow.position)) < 1.5,
      wNow && { lure: ld, bot: bot.entity.position, warden: wNow.position },
    );
    const d0 = wNow ? hdist(wNow.position, ld) : Infinity;
    const walked = await until(() => {
      const w = bot.entities[wSeen?.id];
      return w && hdist(w.position, ld) <= d0 - 4;
    }, 10000);
    const d1 = bot.entities[wSeen?.id] ? hdist(bot.entities[wSeen.id].position, ld) : null;
    metrics.lure = { fromBot: ld.fromBot, fromWarden: ld.fromWarden, wardenToPointStart: Math.round(d0 * 10) / 10, wardenToPointAfter: d1 && Math.round(d1 * 10) / 10 };
    check("warden_lure: Варден пошёл к точке (на ≥ 4 блока ближе за 10 с)", walked, metrics.lure);
    server.command("kill @e[type=minecraft:warden]");
    const wGone = await waitFeed((m) => m.t === "warden.state" && m.d.present === false, 3000, feed.length);
    check("warden.state: Варден исчез — present false", wGone);

    // ---------------------------------------------------------------- 8b. исполнитель Директора (control.director)
    server.command("kill @e[type=!minecraft:player]");
    server.command(`tp ${BOT} 0.5 -60 0.5 0 0`);
    await sleep(700);
    const dctl = (d) => app.control("control.director", d);
    // как сервис: пустые кадры каждые 400 мс, пока ждём, — иначе через orphan-seconds (здесь 3 с) мобы уберутся
    const withFrames = async (pred, ms) => {
      const t = Date.now();
      let r;
      while (!(r = pred()) && Date.now() - t < ms) {
        await dctl({ op: "frame", labels: true, spawn: [], orders: [], despawn: [] });
        r = await until(pred, 400, 50);
        if (r) break;
      }
      return r || null;
    };
    const terr = await dctl({ op: "terrain", x0: -16, z0: -16, w: 32, d: 32 });
    const td = terr.data ?? {};
    const cls = td.cls ? Buffer.from(td.cls, "base64") : Buffer.alloc(0);
    const dy = td.dy ? Buffer.from(td.dy, "base64") : Buffer.alloc(0);
    metrics.directorTerrain = { reached: td.reached, chunks: td.chunks, mainMs: td.mainMs, asyncMs: td.asyncMs };
    check(
      "director terrain: срез 32×32 плоского мира — весь пол, всё достижимо, высота пола как у ног бота",
      terr.ok && td.w === 32 && td.d === 32 && td.y === -60 && td.reached === 1024 && cls.length === 1024 && cls.every((c) => c === 0) && dy.every((v) => v === 0),
      { reason: terr.reason, ...metrics.directorTerrain, y: td.y },
    );
    const fr1 = await dctl({ op: "frame", labels: true, spawn: [{ did: 1, kind: "husk", x: 12.5, y: -60, z: 0.5 }], orders: [], despawn: [] });
    const dz = fr1.data?.spawned?.[0];
    check("director frame: кадавр (husk, днём не горит) появился, id сущности в ack", fr1.ok && dz?.did === 1 && Number.isInteger(dz.id) && fr1.data.alive === 1, fr1);
    const zSeen = await until(() => dz && bot.entities[dz.id], 3000);
    check("director: бот видит моба Директора там, где просили (±1.5)", zSeen && zSeen.name === "husk" && hdist(zSeen.position, { x: 12.5, z: 0.5 }) <= 1.5, zSeen?.position);
    const zw = await until(() => dz && tool.world.entities.get(dz.id), 3000);
    check("director: в world.* флаг 16 (моб Директора)", zw && (zw.flags & 16) === 16, zw);
    // Ванильное превращение (кадавр под водой → зомби; таймер DrownedConversionTime) сделало бы новую сущность с
    // подписью, о которой плагин не знает, и CLEAN RUN её бы не убрал. Плагин отменяет превращения мобов Директора.
    const directorNow = async () => {
      const r = await server.query("bridge", /(\{.*"director":\{.*\})\s*$/, 5000);
      return r ? JSON.parse(r.m[1]).director ?? null : null;
    };
    const tb0 = (await directorNow())?.transformsBlocked ?? null;
    server.command("execute as @e[type=minecraft:husk] run data merge entity @s {DrownedConversionTime:1}");
    await withFrames(() => false, 1500);
    const tb1 = (await directorNow())?.transformsBlocked ?? null;
    const asHusk = dz && bot.entities[dz.id];
    const zombieSeen = Object.values(bot.entities).some((e) => e.name === "zombie");
    check(
      "director: ванильное превращение моба Директора отменено (кадавр не стал зомби, transformsBlocked +1)",
      tb0 != null && tb1 === tb0 + 1 && asHusk?.name === "husk" && !zombieSeen,
      { tb0, tb1, entity: asHusk?.name ?? null, zombieSeen },
    );
    const fr2 = await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: dz?.id, mode: "move", x: 12.5, y: -60, z: 9.5, speed: 1, label: "husk · обход" }], despawn: [] });
    check("director frame: приказ move принят", fr2.ok && fr2.data.missing.length === 0, fr2);
    const reached = await withFrames(() => {
      const e = dz && bot.entities[dz.id];
      return e && hdist(e.position, { x: 12.5, z: 9.5 }) <= 1.5;
    }, 10000);
    check("director move: моб дошёл до точки приказа (глазами бота)", reached, dz && bot.entities[dz.id]?.position);
    const label = dz && bot.entities[dz.id]?.metadata?.[2];
    check("director: подпись над мобом видна боту", label && JSON.stringify(label).includes("обход"), label);
    // M16: ближний бой без предупреждения не бьёт — engage для кадавра плагин исполняет как «стоять»
    const hurtBy = (f) => f.data?.events?.find((e) => e.type === "bot_hurt" && e.by === dz?.id) ?? null;
    await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: dz?.id, mode: "engage", label: "husk · в бой" }], despawn: [] });
    let early = null;
    for (const tE = Date.now(); !early && Date.now() - tE < 2000; ) {
      await sleep(400);
      early = hurtBy(await dctl({ op: "frame", labels: true, spawn: [], orders: [], despawn: [] }));
    }
    const zStill = dz && bot.entities[dz.id];
    check("director engage: моб ближнего боя без предупреждения не идёт и не бьёт (M16: engage = стоять)", !early && zStill && hdist(zStill.position, { x: 12.5, z: 9.5 }) <= 1.5, { early, pos: zStill?.position });
    // Сторож удара сам по себе: урон от имени моба Директора (/damage … by) без окна рывка и сквозь стену плагин
    // отменяет — bot_hurt нет, растут strikes.refused и strikes.throughWall (сверка в /bridge ниже)
    const damageByHusk = () => server.command(`damage ${BOT} 2 minecraft:mob_attack by @e[type=minecraft:husk,limit=1]`);
    const noHurt = async () => {
      let got = null;
      for (let k = 0; k < 3 && !got; k++) {
        await sleep(150);
        got = hurtBy(await dctl({ op: "frame", labels: true, spawn: [], orders: [], despawn: [] }));
      }
      return got;
    };
    const strikesNow = async () => {
      const r = await server.query("bridge", /(\{.*"director":\{.*\})\s*$/, 5000);
      return r ? JSON.parse(r.m[1]).director?.strikes ?? null : null;
    };
    const sg0 = await strikesNow();
    damageByHusk();
    const hurtNoWindow = await noHurt();
    const sg1 = await strikesNow();
    server.command("fill 6 -60 -4 6 -57 14 minecraft:stone"); // стена между стримером (0.5, 0.5) и мобом (12.5, 9.5)
    await sleep(200);
    damageByHusk();
    const hurtThroughWall = await noHurt();
    const sg2 = await strikesNow();
    server.command("fill 6 -60 -4 6 -57 14 minecraft:air");
    await sleep(200);
    check(
      "director: урон от имени моба без предупреждения и сквозь стену плагин отменяет (bot_hurt нет, strikes.refused и throughWall +1)",
      sg0 && sg1 && sg2 && !hurtNoWindow && !hurtThroughWall && sg1.refused === sg0.refused + 1 && sg1.throughWall === sg0.throughWall &&
        sg2.throughWall === sg1.throughWall + 1 && sg2.allowed === sg0.allowed,
      { hurtNoWindow, hurtThroughWall, sg0, sg1, sg2 },
    );
    // честный удар: подойти, предупреждение (windup), рывок раньше 10 тиков — плагин ждёт минимум, потом один удар
    await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: dz?.id, mode: "move", x: 1.5, y: -60, z: 1.5, speed: 1, label: "husk · подход" }], despawn: [] });
    const close = await withFrames(() => {
      const e = dz && bot.entities[dz.id];
      return e && hdist(e.position, bot.entity.position) <= 2.2;
    }, 10000);
    const eye = bot.entity.position;
    const look = { x: +eye.x.toFixed(2), y: +(eye.y + 1.6).toFixed(2), z: +eye.z.toFixed(2) };
    await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: dz?.id, mode: "windup", look, label: "husk · замах" }], despawn: [] });
    const tHit = Date.now();
    await sleep(150);
    await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: dz?.id, mode: "lunge", look }], despawn: [] });
    let hit = null;
    while (!hit && Date.now() - tHit < 6000) {
      await sleep(200);
      hit = hurtBy(await dctl({ op: "frame", labels: true, spawn: [], orders: [], despawn: [] }));
    }
    metrics.directorStrikeMs = hit ? Date.now() - tHit : null;
    check(
      "director windup → lunge: моб у стримера ударил после предупреждения ≥ 10 тиков (bot_hurt.windup в ack)",
      close && hit && hit.via === "melee" && Number.isInteger(hit.windup) && hit.windup >= 10 && metrics.directorStrikeMs >= 450,
      { close: !!close, hit, ms: metrics.directorStrikeMs },
    );
    // Способности (M16, находка 13 раунда 0): мобы не портят мир стримера. Булыжник моба — временный, сломать можно
    // только блок, который стример поставил во время шоу; clear возвращает временные блоки.
    const { Vec3 } = createRequire(join(ROOT, "agent/package.json"))("vec3");
    const blockName = (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name ?? null;
    const floorFree = (x, z) => blockName(x, -60, z) === "air" && blockName(x, -61, z) === "grass_block";
    const zPos = dz && bot.entities[dz.id] ? bot.entities[dz.id].position.clone() : bot.entity.position.clone();
    const zCell = zPos.floored();
    const botCell = bot.entity.position.floored();
    const around = (r) => [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]];
    const awayFromBot = (x, z) => Math.abs(x - botCell.x) > 1 || Math.abs(z - botCell.z) > 1;
    const placeAt = around(2).map(([dx, dz2]) => [zCell.x + dx, zCell.z + dz2]).find(([x, z]) => floorFree(x, z) && awayFromBot(x, z)) ?? null;
    const ability = (type, x, y, z, tag) => dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: dz?.id, mode: "hold", ability: { type, x, y, z }, label: tag }], despawn: [] });
    let tempSeen = false;
    if (placeAt) {
      await ability("place", placeAt[0], -60, placeAt[1], "husk · мост");
      tempSeen = !!(await withFrames(() => blockName(placeAt[0], -60, placeAt[1]) === "cobblestone", 4000));
    }
    check("director ability place: моб поставил временный булыжник (бот видит его)", tempSeen, { placeAt, husk: zCell, bot: botCell });
    // блок мира (трава под мобом) — не постройка стримера: отказ not_streamer_block, блок на месте
    await ability("break", zCell.x, -61, zCell.z, "husk · ломает");
    await withFrames(() => false, 1500);
    const worldKept = blockName(zCell.x, -61, zCell.z) === "grass_block";
    check("director ability break: блок мира моб не ломает (бот видит его на месте)", worldKept, { cell: [zCell.x, -61, zCell.z], now: blockName(zCell.x, -61, zCell.z) });
    // блок, поставленный стримером во время шоу, моб ломает
    server.command(`give ${BOT} minecraft:dirt 2`);
    const dirt = await until(() => bot.inventory.items().find((i) => i.name === "dirt"), 3000);
    const zNow = dz && bot.entities[dz.id] ? bot.entities[dz.id].position : zPos;
    const placeBy = around(1)
      .map(([dx, dz2]) => [botCell.x + dx, botCell.z + dz2])
      .find(([x, z]) => floorFree(x, z) && !(placeAt && x === placeAt[0] && z === placeAt[1]) && Math.hypot(x + 0.5 - zNow.x, z + 0.5 - zNow.z) > 1.1 && Math.hypot(x + 0.5 - zNow.x, z + 0.5 - zNow.z) <= 4);
    let botBlock = false;
    let botBlockGone = false;
    if (dirt && placeBy) {
      try {
        await bot.equip(dirt, "hand");
        await bot.placeBlock(bot.blockAt(new Vec3(placeBy[0], -61, placeBy[1])), new Vec3(0, 1, 0));
      } catch {
        // проверка ниже — по тому, что бот видит
      }
      botBlock = !!(await until(() => blockName(placeBy[0], -60, placeBy[1]) === "dirt", 3000));
      if (botBlock) {
        await ability("break", placeBy[0], -60, placeBy[1], "husk · ломает");
        botBlockGone = !!(await withFrames(() => blockName(placeBy[0], -60, placeBy[1]) === "air", 4000));
      }
    }
    check("director ability break: блок, поставленный стримером в шоу, моб ломает (бот видит, что его нет)", botBlock && botBlockGone, { placeBy, dirt: !!dirt, botBlock, botBlockGone });
    // телепорт — только эндермен, в 32 блоках, не ближе 2 блоков к стримеру, раз в 2 с
    const fr5 = await dctl({ op: "frame", labels: true, spawn: [{ did: 5, kind: "enderman", x: -12.5, y: -60, z: 0.5 }], orders: [], despawn: [] });
    const de = fr5.data?.spawned?.[0];
    const eSeen = await until(() => de && bot.entities[de.id], 3000);
    const tp = { x: botCell.x - 6, z: botCell.z + 6 };
    const enderAt = (pt) => {
      const e = de && bot.entities[de.id];
      return !!e && hdist(e.position, { x: pt.x + 0.5, z: pt.z + 0.5 }) <= 1;
    };
    let tpDone = false;
    let tpKept = false;
    if (eSeen) {
      await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: de.id, mode: "hold", ability: { type: "teleport", x: tp.x, y: -60, z: tp.z }, label: "enderman · телепорт" }], despawn: [] });
      tpDone = !!(await withFrames(() => enderAt(tp), 3000));
      await withFrames(() => false, 2500); // перезарядка телепорта — 40 тиков
      const bc = bot.entity.position.floored();
      await dctl({ op: "frame", labels: true, spawn: [], orders: [{ id: de.id, mode: "hold", ability: { type: "teleport", x: bc.x, y: -60, z: bc.z } }], despawn: [] });
      await withFrames(() => false, 800);
      tpKept = enderAt(tp);
    }
    check("director ability teleport: эндермен Директора переместился в точку приказа (бот видит)", tpDone, { spawned: de, tp, pos: de && bot.entities[de.id]?.position });
    check("director ability teleport: к стримеру ближе 2 блоков — отказ, эндермен на месте", tpDone && tpKept, { tp, pos: de && bot.entities[de.id]?.position });
    const cl = await dctl({ op: "clear" });
    const zGone = await until(() => dz && !bot.entities[dz.id] && !(de && bot.entities[de.id]), 3000);
    check("director clear: мобы убраны, бот видит, как они исчезли", cl.ok && cl.data.removed === 2 && zGone, cl);
    const tempGone = placeAt && tempSeen && (await until(() => blockName(placeAt[0], -60, placeAt[1]) === "air", 3000));
    check("director clear: временный булыжник моба убран (бот видит воздух)", !!tempGone, { placeAt, now: placeAt && blockName(placeAt[0], -60, placeAt[1]) });
    const fr3 = await dctl({ op: "frame", labels: true, spawn: [{ did: 2, kind: "vindicator", x: -10.5, y: -60, z: 0.5 }], orders: [], despawn: [] });
    const ds = fr3.data?.spawned?.[0];
    const sSeen = await until(() => ds && bot.entities[ds.id], 3000);
    const tOrphan = Date.now();
    const orphanGone = sSeen && (await until(() => !bot.entities[ds.id], 8000));
    metrics.directorOrphanMs = orphanGone ? Date.now() - tOrphan : null;
    check("director: без кадров 3 с (orphan-seconds) моб Директора убран", orphanGone && metrics.directorOrphanMs >= 2000, { ms: metrics.directorOrphanMs, frame: fr3 });
    // паук — как вернувшаяся немезида: здоровье и броня сверх вида; запрос сверх предела плагин урезает (×2)
    const fr4 = await dctl({ op: "frame", labels: true, spawn: [{ did: 3, kind: "spider", x: 0.5, y: -60, z: 12.5, hpMul: 99, armorBonus: 4 }], orders: [], despawn: [] });
    const dsp = fr4.data?.spawned?.[0];
    const spSeen = await until(() => dsp && bot.entities[dsp.id], 3000);
    const strong = await until(() => dsp && tool.world.entities.get(dsp.id), 3000);
    const armor = await server.query("attribute @e[type=minecraft:spider,limit=1] minecraft:generic.armor get", /Armor for entity .* is ([\d.]+)/, 5000);
    check("director: немезида крепче своего вида — паук 32 здоровья вместо 16 (просили ×99, предел ×2), броня +4", strong?.maxHp === 32 && strong?.hp === 32 && +armor?.m[1] === 4, {
      maxHp: strong?.maxHp,
      hp: strong?.hp,
      armor: armor?.m[1],
    });
    const cleanSwitch = await app.control("control.mode", { mode: "clean" });
    const spGone = spSeen && (await until(() => !bot.entities[dsp.id], 3000));
    const refused = await dctl({ op: "frame", labels: true, spawn: [{ did: 4, kind: "zombie", x: 12.5, y: -60, z: 0.5 }], orders: [], despawn: [] });
    check("director: переход в clean убирает моба Директора, следующий кадр — clean_mode", cleanSwitch.ok && spGone && refused.ok === false && refused.reason === "clean_mode", { cleanSwitch, refused });
    const ps = await server.query("bridge", /(\{.*"director":\{.*\})\s*$/, 5000);
    const pst = ps ? JSON.parse(ps.m[1]).director : null;
    metrics.directorPlugin = pst;
    check(
      "director: в /bridge счётчики Директора (честный удар, способности), ошибок нет",
      pst && pst.spawned >= 3 && pst.errors === 0 && pst.orphaned >= 1 && pst.strikes?.windups >= 1 && pst.strikes?.allowed >= 1 &&
        pst.abilities?.done?.place >= 1 && pst.abilities?.done?.break >= 1 && (pst.abilities?.refused?.["break:not_streamer_block"] ?? 0) >= 1 &&
        pst.abilities?.done?.teleport >= 1 && (pst.abilities?.refused?.["teleport:streamer"] ?? 0) >= 1 &&
        pst.abilities?.tempBlocks === 0 && pst.abilities?.reverted >= 1,
      pst,
    );
    const showAgain = await app.control("control.mode", { mode: "show" });
    check("director: обратно в show", showAgain.ok, showAgain);

    // ---------------------------------------------------------------- 9. нагрузка: 40 мобов вокруг стримера, 60 с
    server.command(`tp ${BOT} 0.5 -60 0.5 0 0`);
    await sleep(500);
    const SOAK_MOBS = 40;
    for (let i = 0; i < SOAK_MOBS; i++) {
      const a = i * 2.39996; // золотой угол: ровное кольцо 6–37 блоков
      const r = 6 + (i % 10) * 3.4;
      server.command(`summon minecraft:husk ${(0.5 + r * Math.cos(a)).toFixed(2)} -60 ${(0.5 + r * Math.sin(a)).toFixed(2)}`);
    }
    const crowd = await until(() => (feed.filter((x) => x.m.t === "telemetry.server").at(-1)?.m.d.entities ?? 0) >= 30, 5000);
    check("нагрузка: в мире моста ≥ 30 сущностей рядом со стримером", crowd, feed.filter((x) => x.m.t === "telemetry.server").at(-1)?.m.d);
    const soakFrom = feed.length;
    const soakT0 = Date.now();
    await sleep(60000);
    const soakTel = feed.slice(soakFrom).filter((x) => x.m.t === "telemetry.server");
    // три непересекающихся окна по 10 с в конце (окно телеметрии — 200 тиков)
    const tail = [soakTel.at(-1), soakTel.at(-11), soakTel.at(-21)].filter(Boolean).map((x) => x.m.d);
    const deltas = feed.slice(soakFrom).filter((x) => x.m.t === "world.delta");
    const soakSec = (Date.now() - soakT0) / 1000;
    metrics.soak = {
      mobs: SOAK_MOBS,
      seconds: Math.round(soakSec),
      entities: tail[0]?.entities,
      tps: tail[0]?.tps,
      bridgeMs: tail[0]?.bridgeMs,
      mspt: tail[0]?.mspt,
      bridgeP99Max30s: Math.max(...tail.map((d) => d.bridgeMs.p99)),
      msptP99Max30s: Math.max(...tail.map((d) => d.mspt.p99)),
      worldDeltaPerSec: Math.round((deltas.length / soakSec) * 10) / 10,
      worldDeltaKBps: Math.round((deltas.reduce((n, x) => n + Buffer.byteLength(JSON.stringify(x.m.d)), 0) / soakSec / 1024) * 10) / 10,
    };
    check("нагрузка: p99 моста < 2 мс в каждом из трёх последних окон по 10 с", tail.length === 3 && metrics.soak.bridgeP99Max30s < 2, metrics.soak);
    check("нагрузка: TPS ≥ 19, world.delta ~20/с", tail[0]?.tps >= 19 && metrics.soak.worldDeltaPerSec >= 18, metrics.soak);
    server.command("kill @e[type=!minecraft:player]");

    // ---------------------------------------------------------------- 10. телеметрия и производительность
    await sleep(1500);
    const tel = feed.filter((x) => x.m.t === "telemetry.server").map((x) => x.m.d);
    const last = tel.at(-1);
    metrics.telemetrySamples = tel.length;
    metrics.server = last && { tps: last.tps, mspt: last.mspt, bridgeMs: last.bridgeMs, entities: last.entities, clients: last.clients };
    metrics.controlRttMs = { p50: rtt.length ? percentile(rtt, 50) : null, max: Math.max(...rtt), n: rtt.length };
    check("telemetry.server: идёт раз в секунду, стример указан", tel.length >= ((Date.now() - tOpen) / 1000) * 0.8 && last?.streamer === BOT, { n: tel.length, last });
    check("telemetry: TPS ≥ 19", last && last.tps >= 19, last?.tps);
    check("клиент моста: seq не убывал, ошибок протокола нет", tool.stats.seqBackwards === 0 && tool.stats.errors === 0, tool.stats);

    const sum = await server.query("bridge", /(\{.*"chaos":.*\})\s*$/, 3000);
    let summary = null;
    try {
      summary = JSON.parse(sum?.m[1] ?? "null");
    } catch {
      summary = null;
    }
    check("/bridge в консоли: сводка моста, стример, хаос без ошибок", summary && summary.streamer === BOT && summary.chaos?.errors === 0, sum?.line);
    metrics.chaos = summary?.chaos;
    const warm = server.lines.map((l) => /прогрев: хаб ([\d.]+) мс \((\d+) кадров\), воздействия ([\d.]+) мс/.exec(l.line)).find(Boolean);
    metrics.warmupMs = warm && { hub: Number(warm[1]), frames: Number(warm[2]), effects: Number(warm[3]) };
    check("прогрев при включении плагина прошёл (хаб отдал кадры)", warm && Number(warm[2]) >= 3, metrics.warmupMs);
    // воздействие исполняется внутри тика: ≤ 25 мс — половина бюджета тика (50 мс), тик не теряется
    // (в подробностях провала — разбивка плагина: считал поток, собирался мусор или остальное — ожидание)
    const execMs = Object.values(summary?.chaos?.execMs ?? {}).flat();
    check("каждое исполнение воздействия ≤ 25 мс (половина тика), включая первое", execMs.length >= 10 && execMs.every((ms) => ms <= 25), summary?.chaos?.slow);
    // ряд телеметрии: когда было хуже всего (окно — 200 тиков = 10 с)
    const series = feed.filter((x) => x.m.t === "telemetry.server").map((x) => ({ s: Math.round((x.at - tOpen) / 100) / 10, bridgeP99: x.m.d.bridgeMs.p99, msptP99: x.m.d.mspt.p99 }));
    const worst = (k) => series.reduce((a, b) => (b[k] > (a?.[k] ?? -1) ? b : a), null);
    metrics.worstWindow = { bridge: worst("bridgeP99"), mspt: worst("msptP99") };
    metrics.series = series;

    // ---------------------------------------------------------------- 11. Варден: тактика модуля против симулятора
    const wf = await runLiveFight({ server, bot, seed: WARDEN_SEED, origin: [1000, 0, 1000], feed });
    const WL = wf.live;
    const WD = wf.divergence;
    metrics.warden = {
      seed: wf.seed,
      tier: wf.tier,
      arena: { size: wf.build.size, commands: wf.build.commands, ms: wf.build.ms, cells: wf.compare.cells },
      live: { outcome: WL.outcome, ticks: WL.ticks, wallS: WL.wallS, plan: WL.plan.type, site: WL.plan.site, hits: WL.hits, arrows: WL.arrowsSeen, damage: WL.damageTaken, p99: WL.timing.p99 },
      sim: { outcome: wf.sim.outcome, ticks: wf.sim.ticks, plan: wf.sim.plan.type, site: wf.sim.plan.site, hits: wf.sim.arrowsHit, arrows: wf.sim.arrowsShot, damage: wf.sim.damageTaken },
      killRatio: WD.killRatio,
      firstAngry: WD.firstAngry,
    };
    check("Варден: арена симулятора построена без ошибок, бот видит её клетка в клетку", wf.build.errors.length === 0 && wf.compare.mismatches === 0 && wf.compare.unloaded === 0, {
      errors: wf.build.errors.slice(0, 3),
      compare: wf.compare,
    });
    check("Варден: снаряжение сида у бота полностью, зелья видны (patchMinecraftData)", wf.potionWire === true && wf.loadoutDiff.length === 0, { potionWire: wf.potionWire, diff: wf.loadoutDiff });
    check("Варден: вылезает как из вопилки — бот видит позу EMERGING", wf.emergingSeen && (WL.poses.emerging ?? 0) >= 100, WL.poses);
    check("Варден: план тот же, что в симуляторе на той же арене (тип и площадка)", WD.samePlanType && WD.samePlanSite, { live: WL.plan.site, sim: wf.sim.plan.site });
    check("Варден: победа, бот жив", WL.outcome === "win" && WL.botHp > 0, { outcome: WL.outcome, reason: WL.reason, botHp: WL.botHp });
    check("Варден: длительность боя в пределах ±25 % симулятора", WD.killRatio !== null && Math.abs(WD.killRatio - 1) <= 0.25, WD.killTicks);
    check("Варден: тик тактики p99 < 2 мс, ошибок адаптера и отказов bot.dig() нет", WL.timing.p99 < 2 && WL.adapter.errors === 0 && WL.adapter.digFails === 0, { timing: WL.timing, adapter: WL.adapter });
    check("Варден: сервер (warden.state) видел того же Вардена злым", WL.serverWardenStates > 0 && WL.serverMaxAnger >= WARDEN.angerAngry, {
      states: WL.serverWardenStates,
      maxAnger: WL.serverMaxAnger,
    });

    const pluginWarn = server.lines.filter((l) => (/\[MaincraftBridge\]/.test(l.line) && /\b(WARN|ERROR)\b/.test(l.line)) || /at maincraft\.bridge\./.test(l.line));
    check("в логе сервера нет предупреждений и исключений плагина", pluginWarn.length === 0, pluginWarn.slice(0, 5).map((l) => l.line));
  } catch (e) {
    check("тест дошёл до конца", false, e?.stack ?? String(e));
  } finally {
    if (bot) {
      const ended = new Promise((r) => bot.once("end", r));
      bot.quit();
      await within(ended, 3000);
    }
    const exit = await server.stop();
    check("сервер остановился штатно (код 0)", exit.code === 0 && !exit.killed, exit);
    if (tool) {
      await until(() => closeCodes.length > 0, 3000);
      check("при остановке клиенты получили 1001", closeCodes[0] === 1001, closeCodes);
      check("плагин выгрузился", server.lines.some((l) => /Disabling MaincraftBridge/.test(l.line)));
    }
    tool?.stop();
    app?.stop();
    metrics.totalS = Math.round((Date.now() - t0) / 100) / 10;
    if (!keep) rmSync(dir, { recursive: true, force: true });
    else console.log(`каталог сервера сохранён: ${dir}`);
  }
  const report = { paper: `${VERSION}-${BUILD}`, plugin: basename(plugin), pass: checks.every((c) => c.ok), checks: checks.length, failed: checks.filter((c) => !c.ok), metrics };
  if (jsonOut) writeFileSync(resolve(jsonOut), `${JSON.stringify({ ...report, all: checks }, null, 2)}\n`);
  const { series, ...shown } = report.metrics;
  console.log(JSON.stringify(shown, null, 2));
  console.log(`${report.pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
  return report;
}

// Сервер, сборка и бот — общие с другими сквозными тестами (scripts/e2e/app-paper.mjs: приложение против плагина)
export { Paper, paperBuild, pluginJar, prepareServer, connectBot, freePort, until, within, sleep, VERSION, BUILD, BOT };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await main();
  process.exitCode = report?.pass ? 0 : 1;
}
