#!/usr/bin/env node
/**
 * Живой стресс ИИ-Директора (M10) на настоящем Paper 1.21.1-133: плагин MaincraftBridge исполняет кадры
 * control.director, Директор живёт в show-сервисе (modules/show-service, SHOW_DIRECTOR=1), стример — бот Mineflayer.
 *
 *   node server-pack/scripts/director-stress.mjs --accept-eula [--seeds 20261212,8675309] [--scenes forest,cave,water]
 *        [--mobs 24] [--warmup 10] [--no-hung-llm] [--quick] [--soak <минут>] [--json <файл>] [--keep]
 *
 * Сервис на Rust — тот же прогон с SHOW_SERVICE_BIN=rust/target/release/maincraft-show. Что происходит в Директоре,
 * тест узнаёт только из GET /api/v1/state, поэтому обе реализации он меряет одинаково.
 *
 * --accept-eula обязателен: запуская сервер Minecraft, вы соглашаетесь с Minecraft EULA (https://aka.ms/MinecraftEULA).
 * Изоляция как в paper-it.mjs: временный каталог, только 127.0.0.1, случайные порты (25565 запрещён), offline-mode,
 * случайный секрет моста только в окружении процесса сервера. Мир обычный (не плоский), сид задаётся.
 *
 * На каждый сид — свой сервер. Стример бессмертен (Сопротивление V: как бессмертный бот стресса симулятора — замер
 * нагрузки, а не исход боя), стоит и рубит ближайших мобов незеритовым мечом: смерти, новые появления и события идут
 * Директору. Ночь, doMobSpawning false: все мобы на сцене — Директора. Сцены:
 *   forest — земля в лесу (стволы и листва — препятствия и укрытия),
 *   cave   — пол самой большой пещеры у биома dripstone_caves / lush_caves (cave_air, связная площадь),
 *   water  — берег реки (вода в двух блоках: утопленники, обход и переплыв).
 * На каждой сцене свой show-сервис (Директор с нуля, стресс --mobs, подписи над мобами — дебаг-метки):
 *   телепорт → тик сервера стабилен → SHOW MODE → набор 20+ мобов → прогрев --warmup → окно в минуту → CLEAN RUN.
 * Окно — минута, потому что столько помнит журнал тиков Директора: его числа в состоянии сервиса — ровно за окно.
 * Замер окна:
 *   TPS — по счётчику тиков и часам сервера из telemetry.server (tick/ts), а не скользящее среднее Paper;
 *   P99 MSPT — точный, по длительности каждого тика окна (msptLast: каждый тик ровно один раз);
 *   живые мобы Директора — по телеметрии плагина и независимо по тому, что видит бот (мобы с подписью);
 *   цикл Директора в сервисе: шаг Системы B (LiveDirector.step) отдельно, по performance.now с долями миллисекунды,
 *   и сколько из шага поток ждал процессор, пока ОС отдавала ядро Paper и боту (Linux, счётчик ядра; cpu-wait.js);
 *   самые долгие шаги окна — из чего сложились (ожидание, сборщик мусора, поля путей, макро-тик; tick-log.js) и сколько
 *   времени всех ядер за окно забрал гипервизор: превышение порога сразу видно, чьё оно;
 *   весь тик (разбор мира, шаг, кадр наверх) и опоздание тика 20 Гц; RTT кадров, отказы появления, время плагина на
 *   кадр и срез. --quick: 1 сид, лес и сцена с висящим LLM.
 * --soak <минут> — долгий прогон: 1 сид, лес, окна подряд; пороги — в каждом окне, а не в среднем за прогон.
 *   Плюс утечки (soak.mjs): память show-сервиса и Paper до первого окна и после последнего.
 * Сцена «LLM висит» (на первом сиде, лес; и в --quick): Система A ходит в «провайдера», который принимает запрос и
 * молчит (дедлайн реплики 1.5 с, тайм-аут клиента 4 с) — TPS, MSPT и тик Директора те же, реплики — фолбэком.
 * Пороги: TPS ≥ 19.5, P99 MSPT < 35 мс, медиана живых 20–30 (не больше 30), шаг Системы B p99 < 2 мс, опоздание
 * тика Директора p99 < 25 мс.
 * Код выхода 0 — все проверки прошли.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, cpus, totalmem } from "node:os";
import { join, resolve, basename, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Paper, paperBuild, pluginJar, prepareServer, connectBot, freePort, until, within, sleep, VERSION, BUILD, BOT } from "./paper-it.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { startService } from "../../modules/show-service/harness/start.mjs";
import { DIRECTOR_HOST } from "../../modules/show-service/src/director-host.js";
import { TICK_LOG } from "../../modules/show-service/src/tick-log.js";
import { percentile } from "../../modules/core/src/stats.js";
import { printCheck } from "./checks.mjs";
import { hostCpu } from "./proc-sampler.mjs";
import { SOAK, checkLeaks, memoryNow } from "./soak.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// vec3 — из agent/node_modules (только чтение), и только когда нужен бот: демо с --no-bot обходится без него
let Vec3Ctor = null;
const vec3 = (x, y, z) => new (Vec3Ctor ??= createRequire(join(ROOT, "agent/package.json"))("vec3").Vec3)(x, y, z);

export const KINDS = new Set(["zombie", "husk", "drowned", "skeleton", "spider", "creeper", "vindicator", "pillager", "witch", "enderman"]);
export const THRESH = Object.freeze({ tps: 19.5, msptP99: 35, aliveMin: 20, aliveMax: 30, stepP99: 2, lateP99: 25 });
export const DEFAULT_SEEDS = [20261212, 8675309];
/** Окно замера, с: столько помнит журнал тиков Директора. */
const WINDOW_S = TICK_LOG.keep / DIRECTOR_HOST.hz;

export const GAMERULES = [
  "gamerule doMobSpawning false",
  "gamerule doDaylightCycle false",
  "gamerule doWeatherCycle false",
  "gamerule doInsomnia false",
  "gamerule doPatrolSpawning false",
  "gamerule doTraderSpawning false",
  "gamerule disableRaids true",
  "gamerule mobGriefing false",
  "gamerule announceAdvancements false",
  "gamerule keepInventory true",
  "gamerule doImmediateRespawn true",
  "gamerule spawnRadius 0",
  "time set 18000", // полночь: зомби и скелеты не горят
  "weather clear",
];

const IMMORTAL = (n) => [
  `effect give ${n} minecraft:resistance infinite 4 true`,
  `effect give ${n} minecraft:saturation infinite 0 true`,
  `effect give ${n} minecraft:water_breathing infinite 0 true`,
  `effect give ${n} minecraft:fire_resistance infinite 0 true`,
];

const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const stat = (xs) => (xs.length ? { p50: r2(percentile(xs, 50)), p95: r2(percentile(xs, 95)), p99: r2(percentile(xs, 99)), max: r2(Math.max(...xs)), n: xs.length } : null);
const spread = (xs) => (xs.length ? { min: Math.min(...xs), median: percentile(xs, 50), max: Math.max(...xs), n: xs.length } : null);

// ---------------------------------------------------------------------------------------------- сервер

/** Изолированный Paper с обычным миром заданного сида: порты случайные, секрет моста случайный. */
export async function bootServer({ seed, paper, plugin, viewDistance = 6, motd = "maincraft director-stress", log = () => {}, mcPort: fixedPort = null }) {
  const mcPort = fixedPort ?? (await freePort());
  let bridgePort = await freePort();
  while (bridgePort === mcPort) bridgePort = await freePort();
  const dir = mkdtempSync(join(tmpdir(), `maincraft-director-${seed}-`));
  prepareServer(dir, { mcPort, bridgePort, plugin, levelType: "minecraft:normal", levelSeed: seed, viewDistance, motd });
  const secret = randomBytes(48).toString("base64url");
  const server = new Paper(dir);
  const t0 = Date.now();
  log(`Paper ${VERSION}-${BUILD}, мир с сидом ${seed}, порт ${mcPort}, каталог ${dir}`);
  server.start({ jar: paper.jar, repo: paper.dir, env: { ...process.env, LANG: "C.UTF-8", MAINCRAFT_BRIDGE_SECRET: secret } });
  const listen = await server.waitLine(/(ws:\/\/127\.0\.0\.1:\d+\/\S+) \(mc-bridge\/1\)/, { timeoutMs: 300_000 });
  const done = listen && (await server.waitLine(/Done \(([\d.,]+)s\)!/, { timeoutMs: 300_000 }));
  if (!listen || !done) {
    const tail = server.lines.slice(-20).map((l) => l.line).join("\n");
    await server.stop();
    throw new Error(`сервер не запустился:\n${tail}`);
  }
  for (const c of GAMERULES) server.command(c);
  return { server, dir, mcPort, bridgePort, secret, url: listen.m[1], bootS: r1((Date.now() - t0) / 1000), paperDoneS: Number(done.m[1].replace(",", ".")) };
}

/** Статистика плагина: /bridge из консоли (JSON одной строкой), часть director. */
export async function pluginStats(server) {
  const r = await server.query("bridge", /(\{.*"director":\{.*\})\s*$/, 5000);
  if (!r) return null;
  try {
    return JSON.parse(r.m[1]);
  } catch {
    return null;
  }
}

/** /locate biome от точки (x, z): {x, y, z, dist} или null. */
async function locateBiome(server, biome, from = null) {
  const cmd = from ? `execute positioned ${from.x} 64 ${from.z} run locate biome ${biome}` : `locate biome ${biome}`;
  const r = await server.query(cmd, /nearest (\S+) is at \[(-?\d+), (~|-?\d+), (-?\d+)\] \((\d+) blocks away\)|(Could not find a biome)/, 90_000);
  if (!r || r.m[6]) return null;
  return { biome: r.m[1], x: Number(r.m[2]), y: r.m[3] === "~" ? null : Number(r.m[3]), z: Number(r.m[4]), dist: Number(r.m[5]) };
}

// ---------------------------------------------------------------------------------------------- рельеф глазами бота

const LIQUID = new Set(["water", "lava", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]);
const NOT_OPEN = new Set(["fire", "soul_fire", "cobweb", "powder_snow", "sweet_berry_bush"]);
const BAD_FLOOR = new Set(["magma_block", "cactus", "campfire", "soul_campfire", "powder_snow", "pointed_dripstone"]);

/** Блоки мира клиента бота: где можно стоять (пол — полный блок, не листва и не ствол; ноги и голова свободны). */
function probe(bot) {
  const v = vec3(0, 0, 0);
  const at = (x, y, z) => bot.blockAt(v.set(x, y, z), false);
  const open = (b) => !!b && b.boundingBox === "empty" && !LIQUID.has(b.name) && !NOT_OPEN.has(b.name);
  const floor = (b) => !!b && b.boundingBox === "block" && !BAD_FLOOR.has(b.name) && !/(_leaves|_log|_wood|_stem)$/.test(b.name);
  return {
    name: (x, y, z) => at(x, y, z)?.name ?? null,
    standable: (x, y, z) => floor(at(x, y - 1, z)) && open(at(x, y, z)) && open(at(x, y + 1, z)),
    /** Над клеткой свод: твёрдый блок не выше `up` блоков (пещера, а не открытое небо). */
    roofed: (x, y, z, up = 32) => {
      for (let dy = 2; dy <= up; dy++) {
        const b = at(x, y + dy, z);
        if (b?.boundingBox === "block" && !b.name.endsWith("_leaves")) return true;
      }
      return false;
    },
  };
}

/** Связная площадь, где можно стоять (шаг ±1 по высоте), от (sx, sy, sz) в квадрате radius. */
function flood(p, sx, sy, sz, { radius = 32, cap = 4000, seen = new Set() } = {}) {
  const key = (x, y, z) => ((x - sx + 512) * 1024 + (y + 512)) * 1024 + (z - sz + 512);
  const cells = [[sx, sy, sz]];
  seen.add(key(sx, sy, sz));
  for (let i = 0; i < cells.length && cells.length < cap; i++) {
    const [x, y, z] = cells[i];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const nz = z + dz;
      if (Math.abs(nx - sx) > radius || Math.abs(nz - sz) > radius) continue;
      for (const dy of [0, 1, -1]) {
        const ny = y + dy;
        const k = key(nx, ny, nz);
        if (seen.has(k)) break;
        if (p.standable(nx, ny, nz)) {
          seen.add(k);
          cells.push([nx, ny, nz]);
          break;
        }
      }
    }
  }
  return cells;
}

/** Клетка компоненты с наибольшим числом соседей компоненты рядом (зал, а не лаз). */
function openest(cells) {
  const set = new Set(cells.map(([x, y, z]) => `${x},${y},${z}`));
  let best = cells[0];
  let bestN = -1;
  for (const c of cells) {
    let n = 0;
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 1; dy++) if (set.has(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`)) n++;
    if (n > bestN) {
      bestN = n;
      best = c;
    }
  }
  return { cell: best, open: bestN };
}

async function teleport(ctx, x, y, z) {
  ctx.server.command(`tp ${BOT} ${x} ${y} ${z}`);
  const bot = ctx.bot;
  await until(() => bot.entity && Math.hypot(bot.entity.position.x - x, bot.entity.position.z - z) < 2, 20_000, 100);
  await within(bot.waitForChunksToLoad(), 60_000);
}

/** Земля у точки (cx, cz): ближайшие к ней клетки с наибольшей площадью; water — вода в двух блоках (берег). */
function pickSurface(p, cx, cy, cz, { radius = 24, water = false, minArea = 300 } = {}) {
  const cand = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      const x = cx + dx;
      const z = cz + dz;
      let y = null;
      for (let yy = cy + 10; yy >= cy - 14; yy--) {
        if (p.standable(x, yy, z)) {
          y = yy;
          break;
        }
      }
      if (y === null) continue;
      if (water) {
        let wet = false;
        for (let ax = -2; ax <= 2 && !wet; ax++) for (let az = -2; az <= 2 && !wet; az++) if (p.name(x + ax, y - 1, z + az) === "water" || p.name(x + ax, y, z + az) === "water") wet = true;
        if (!wet) continue;
      }
      cand.push({ x, y, z, d: Math.hypot(dx, dz) });
    }
  }
  cand.sort((a, b) => a.d - b.d);
  let best = null;
  for (const c of cand.slice(0, 40)) {
    const area = flood(p, c.x, c.y, c.z, { radius: 32, cap: 2500 }).length;
    if (!best || area > best.area) best = { ...c, area };
    if (area >= minArea) break;
  }
  return best;
}

const SCENE_BIOMES = {
  forest: ["minecraft:forest", "minecraft:birch_forest", "minecraft:dark_forest", "minecraft:taiga"],
  cave: ["minecraft:dripstone_caves", "minecraft:lush_caves"],
  water: ["minecraft:river"],
};

/** Поставить стримера на сцену; {biome, x, y, z, area, locateDist, attempts}. */
export async function placeStreamer(ctx, kind, log = () => {}) {
  const p = probe(ctx.bot);
  const attempts = [];
  for (const biome of SCENE_BIOMES[kind]) {
    for (const shift of [null, { x: 700, z: 0 }, { x: 0, z: -700 }, { x: -700, z: 0 }]) {
      const loc = await locateBiome(ctx.server, biome, shift);
      if (!loc) {
        attempts.push({ biome, shift, found: false });
        continue;
      }
      if (kind === "cave") {
        if (loc.y == null) continue;
        await teleport(ctx, loc.x + 0.5, loc.y, loc.z + 0.5);
        await sleep(2000);
        const seen = new Set();
        let best = null;
        for (let dx = -40; dx <= 40; dx += 2) {
          for (let dz = -40; dz <= 40; dz += 2) {
            for (let y = loc.y - 20; y <= loc.y + 20; y++) {
              const x = loc.x + dx;
              const z = loc.z + dz;
              // cave_air ставят только «вырезающие» пещеры; шумовые пещеры 1.18+ (большие залы) — обычный air
              const nm = p.name(x, y, z);
              if ((nm !== "cave_air" && nm !== "air") || !p.standable(x, y, z) || !p.roofed(x, y, z)) continue;
              const k = `${x},${y},${z}`;
              if (seen.has(k)) continue;
              const all = flood(p, x, y, z, { radius: 48, cap: 4000 });
              for (const c of all) seen.add(`${c[0]},${c[1]},${c[2]}`);
              // пещера может выходить на поверхность: в площадь и выбор места идут только клетки под сводом
              const cells = all.filter((c) => p.roofed(c[0], c[1], c[2]));
              if (!best || cells.length > best.cells.length) best = { cells };
            }
          }
        }
        const area = best?.cells.length ?? 0;
        attempts.push({ biome, shift, at: [loc.x, loc.y, loc.z], area });
        log(`  пещера ${biome} у (${loc.x}, ${loc.y}, ${loc.z}): площадь пола ${area}`);
        if (area < 400) continue;
        const { cell, open } = openest(best.cells);
        await teleport(ctx, cell[0] + 0.5, cell[1], cell[2] + 0.5);
        return { kind, biome, x: cell[0], y: cell[1], z: cell[2], area, open, locateDist: loc.dist, attempts };
      }
      // positioned over не грузит чанк («That position is not loaded»): сначала к точке биома, потом на землю
      await teleport(ctx, loc.x + 0.5, loc.y ?? 100, loc.z + 0.5);
      const from = ctx.server.lines.length;
      ctx.server.command(`execute positioned ${loc.x} 0 ${loc.z} positioned over motion_blocking_no_leaves run tp ${BOT} ~0.5 ~ ~0.5`);
      const moved = await ctx.server.waitLine(/Teleported \S+ to |That position is not loaded/, { from, timeoutMs: 10_000 });
      if (!moved || /not loaded/.test(moved.line)) {
        attempts.push({ biome, shift, at: [loc.x, loc.z], error: moved?.line ?? "нет ответа на tp" });
        continue;
      }
      await sleep(2000);
      const pos = ctx.bot.entity.position;
      const spot = pickSurface(p, Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z), { water: kind === "water" });
      attempts.push({ biome, shift, at: [loc.x, loc.z], area: spot?.area ?? 0 });
      log(`  ${kind} ${biome} у (${loc.x}, ${loc.z}): ${spot ? `земля (${spot.x}, ${spot.y}, ${spot.z}), площадь ${spot.area}` : "места нет"}`);
      if (!spot || spot.area < 250) continue;
      await teleport(ctx, spot.x + 0.5, spot.y, spot.z + 0.5);
      return { kind, biome, x: spot.x, y: spot.y, z: spot.z, area: spot.area, locateDist: loc.dist, attempts };
    }
  }
  throw new Error(`сцена ${kind}: подходящего места не нашлось (${JSON.stringify(attempts)})`);
}

// ---------------------------------------------------------------------------------------------- стример и наблюдение

/** Сколько мобов Директора (вид из KINDS с подписью над головой) бот видит в радиусе. */
export function botSees(bot, radius = 48) {
  if (!bot.entity) return 0;
  let n = 0;
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !KINDS.has(e.name) || !e.metadata?.[2]) continue;
    if (e.position.distanceTo(bot.entity.position) <= radius) n++;
  }
  return n;
}

/** Стример рубит ближайшего моба в досягаемости (меч: откат 0.625 с). */
export function streamerFights(bot, stats) {
  const timer = setInterval(() => {
    if (!bot.entity) return;
    let best = null;
    let bd = 3.1;
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !KINDS.has(e.name)) continue;
      const d = e.position.distanceTo(bot.entity.position);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    if (!best) return;
    try {
      bot.attack(best);
      stats.attacks++;
    } catch {
      stats.attackErrors++;
    }
  }, 650);
  return () => clearInterval(timer);
}

/** Бот-стример: вход, бессмертие, меч в руке; повторно после смерти. */
export async function streamerBot(ctx, obs) {
  const bot = await connectBot(ctx.mcPort, obs);
  const arm = () => {
    for (const c of IMMORTAL(BOT)) ctx.server.command(c);
  };
  arm();
  ctx.server.command(`give ${BOT} minecraft:netherite_sword`);
  const sword = await until(() => bot.inventory.items().find((i) => i.name === "netherite_sword"), 10_000, 100);
  if (sword) await bot.equip(sword, "hand");
  obs.deaths = 0;
  bot.on("death", () => {
    obs.deaths++;
  });
  bot.on("spawn", () => setTimeout(arm, 500)); // после смерти эффекты сняты
  bot.on("entityDead", (e) => {
    if (KINDS.has(e.name)) obs.kills++;
  });
  return bot;
}

// ---------------------------------------------------------------------------------------------- show-сервис

/** «Провайдер» LLM, который принимает запрос и никогда не отвечает. */
export async function hangingLlm() {
  const hung = [];
  const srv = http.createServer((req, res) => {
    req.resume();
    hung.push(res);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    get requests() {
      return hung.length;
    },
    async close() {
      for (const res of hung) res.destroy();
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    },
  };
}

/**
 * Show-сервис с Директором против плагина ctx (свой секрет API), клиенты app и overlay. start — чем его запустить:
 * startNodeService, если прогон смотрит внутрь Директора.
 */
export async function startDirectorService(ctx, { seedLabel, mobs = 24, labels = true, llmUrl = null, httpPort = 0, log = () => {}, extraEnv = {}, onLine = null, start = startService }) {
  const apiSecret = randomBytes(32).toString("base64url");
  const env = {
    SHOW_API_SECRET: apiSecret,
    SHOW_BRIDGE_URL: ctx.url,
    MAINCRAFT_BRIDGE_SECRET: ctx.secret,
    SHOW_HTTP_HOST: "127.0.0.1",
    SHOW_HTTP_PORT: String(httpPort),
    SHOW_DIRECTOR: "1",
    SHOW_DIRECTOR_SEED: seedLabel,
    SHOW_DIRECTOR_STRESS: String(mobs),
    SHOW_DIRECTOR_MAX_ALIVE: "30",
    SHOW_DIRECTOR_LABELS: labels ? "1" : "0",
    ...(llmUrl ? { CE_LLM_PROVIDER: "ollama", CE_LLM_BASE_URL: llmUrl, CE_LLM_MODEL: "stub", SHOW_LLM_TIMEOUT_MS: "4000", SHOW_LLM_DEADLINE_MS: "1500" } : {}),
    ...extraEnv,
  };
  const logs = [];
  const service = await start(env, {
    log: (l) => {
      logs.push(`${new Date().toISOString()} ${l}`);
      log(l);
    },
  });
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  // консоль владельца (operator): режим clean ↔ show меняет только она
  const tokens = { operator: issueToken(apiSecret, { role: "operator", exp, sub: "director-stress" }), overlay: issueToken(apiSecret, { role: "overlay", exp }) };
  const seen = { persona: 0, lines: 0, fallbackLines: 0, llmLines: 0, state: 0, lastState: null, recent: [] };
  const overlay = new BridgeClient({
    url: service.url,
    token: tokens.overlay,
    role: "overlay",
    onMessage: (m) => {
      if (m.t === "persona.update") {
        seen.persona++;
        if (m.d?.line) {
          seen.lines++;
          if (m.d.source === "fallback") seen.fallbackLines++;
          if (m.d.source === "llm") seen.llmLines++;
          seen.recent.push({ name: m.d.name ?? null, type: m.d.type ?? null, source: m.d.source ?? null, line: m.d.line });
          if (seen.recent.length > 20) seen.recent.shift();
          onLine?.(m.d);
        }
      } else if (m.t === "director.state") {
        seen.state++;
        seen.lastState = m.d;
      }
    },
  });
  const app = new BridgeClient({ url: service.url, token: tokens.operator, role: "operator" });
  overlay.start();
  app.start();
  const ready = await until(async () => overlay.state === "open" && app.state === "open" && (await service.ready()), 20_000, 50);
  if (!ready) throw new Error("show-сервис не связался с плагином");
  return {
    service,
    app,
    overlay,
    seen,
    logs,
    tokens,
    /** Состояние Директора из GET /api/v1/state. */
    director: async () => (await service.state()).directorHost,
    async close() {
      overlay.stop();
      app.stop();
      await service.close();
    },
  };
}

// ---------------------------------------------------------------------------------------------- замер

const lastTel = (ctx) => ctx.telemetry.at(-1) ?? null;

/** TPS по телеметрии: тики сервера за время сервера. */
export function tickRate(tel) {
  if (tel.length < 2) return null;
  const a = tel[0];
  const b = tel.at(-1);
  return b.ts > a.ts ? ((b.tick - a.tick) / (b.ts - a.ts)) * 1000 : null;
}

/** Ждать стабильного тика (после телепорта грузятся и генерируются чанки). */
export async function settle(ctx, { minMs = 8000, maxMs = 150_000 } = {}) {
  const t0 = Date.now();
  await sleep(minMs);
  for (;;) {
    const tel = ctx.telemetry.filter((x) => x.at > Date.now() - 6000);
    if (tel.length >= 5) {
      const ms = tel.flatMap((x) => x.d.msptLast ?? []);
      const rate = tickRate(tel);
      if (ms.length && percentile(ms, 99) < 25 && rate >= 19.8) return { s: r1((Date.now() - t0) / 1000), p99: r2(percentile(ms, 99)), tps: r2(rate) };
    }
    if (Date.now() - t0 > maxMs) return { s: r1((Date.now() - t0) / 1000), timeout: true };
    await sleep(1000);
  }
}

export function diffMap(a = {}, b = {}) {
  const out = {};
  for (const [k, v] of Object.entries(b)) {
    const d = v - (a[k] ?? 0);
    if (d) out[k] = d;
  }
  return out;
}

/** Сводка окна (from, to]: всё, что сверяется с порогами, — по данным только этого окна. st — состояние Директора в его конце. */
export function windowStats({ telemetry, st, from, to, seenBot, hostAlive, cpu0 = null, cpu1 = null }) {
  const tel = telemetry.filter((x) => x.at > from && x.at <= to);
  const ms = tel.flatMap((x) => x.d.msptLast ?? []);
  const { stepMs, stepRunMs, cpuWait, slowSteps, observeMs, loopMs } = st;
  return {
    windowS: r1((to - from) / 1000),
    ticks: { counted: ms.length, byCounter: tel.length > 1 ? tel.at(-1).tick - tel[0].tick : null },
    tps: r2(tickRate(tel)),
    tpsPaper: tel.at(-1)?.d.tps ?? null,
    mspt: stat(ms),
    bridgeMs: tel.at(-1)?.d.bridgeMs ?? null,
    alive: spread(tel.map((x) => x.d.director ?? 0)),
    botSees: spread(seenBot),
    hostAlive: spread(hostAlive),
    // процессоры машины за окно: занято всего и отдано гипервизором соседям (мс по всем ядрам вместе)
    hostCpu: cpu0 && cpu1 ? { busyMs: Math.round(cpu1.busyMs - cpu0.busyMs), stolenMs: Math.round(cpu1.stolenMs - cpu0.stolenMs) } : null,
    spawned: st.director?.stats.spawned ?? null, // с начала сцены
    director: { stepMs, stepRunMs, cpuWait, slowSteps, observeMs, loopMs },
  };
}

/** Пороги окна: TPS, MSPT, живые — по плагину и глазами бота, — шаг Системы B. */
export function checkWindow(label, w, check) {
  check(`${label}: TPS окна ≥ ${THRESH.tps}`, w.tps >= THRESH.tps, { tps: w.tps, paper: w.tpsPaper });
  check(`${label}: P99 MSPT < ${THRESH.msptP99} мс`, w.mspt && w.mspt.p99 < THRESH.msptP99, w.mspt);
  check(`${label}: живых мобов Директора ${THRESH.aliveMin}–${THRESH.aliveMax} (медиана окна, не больше ${THRESH.aliveMax})`, w.alive && w.alive.median >= THRESH.aliveMin && w.alive.max <= THRESH.aliveMax, w.alive);
  check(`${label}: бот видит столько же мобов Директора (медиана, ±3)`, w.botSees && w.alive && Math.abs(w.botSees.median - w.alive.median) <= 3, { bot: w.botSees, plugin: w.alive });
  const { stepMs: step, ...rest } = w.director;
  check(`${label}: шаг Системы B (live.step) p99 < ${THRESH.stepP99} мс`, step && step.n >= w.windowS * 10 && step.p99 < THRESH.stepP99, { step, run: rest.stepRunMs, cpuWait: rest.cpuWait, slowSteps: rest.slowSteps, hostCpu: w.hostCpu, observe: rest.observeMs, loop: rest.loopMs });
}

/** Окно замера: раз в секунду — сколько мобов видит бот и сколько ведёт Директор. */
async function measureWindow(ctx, svc) {
  const cpu0 = hostCpu();
  const from = Date.now();
  const seenBot = [];
  const hostAlive = [];
  let st = null;
  while (Date.now() - from < WINDOW_S * 1000) {
    await sleep(1000);
    seenBot.push(botSees(ctx.bot));
    st = await svc.director();
    hostAlive.push(st.director?.alive ?? 0);
  }
  return windowStats({ telemetry: ctx.telemetry, st, from, to: Date.now(), seenBot, hostAlive, cpu0, cpu1: hostCpu() });
}

/** Окна замера сцены: одно, а в --soak — подряд, с памятью до первого и после последнего. */
async function measureScene(ctx, svc, opts, log) {
  if (!opts.soak) return { windows: [await measureWindow(ctx, svc)] };
  const windows = [];
  const before = await memoryNow(ctx.server.proc.pid, svc.service);
  for (let minute = 1; minute <= opts.soak; minute++) {
    ctx.telemetry.splice(0, ctx.telemetry.length - 1); // телеметрию прошлого окна копил бы сам замер, а не сервис
    // мобы гибнут быстрее, чем их бьёт бот: Директор всё время приводит новых
    ctx.server.command(`execute at ${ctx.bot.username} run kill @e[type=!player,type=!item,type=!experience_orb,type=!arrow,sort=nearest,limit=${SOAK.lossPerWindow}]`);
    const w = await measureWindow(ctx, svc);
    windows.push({ minute, ...w });
    log(`  мин ${minute}: TPS ${w.tps}, MSPT p99 ${w.mspt?.p99} мс, живых ${w.alive?.min}–${w.alive?.max}, шаг Системы B p99 ${w.director.stepMs?.p99} мс, всего появилось ${w.spawned}`);
  }
  return { windows, memory: { before, after: await memoryNow(ctx.server.proc.pid, svc.service) } };
}

/** Статистика Директора и плагина за сцену: чего нет в окне (счётчики с начала сцены, итог прогрева). */
function sceneTotals(st, p0, p1) {
  const d0 = p0?.director ?? {};
  const d1 = p1?.director ?? {};
  const grew = (k) => (d1[k] ?? 0) - (d0[k] ?? 0);
  return {
    director: {
      warmup: st.warmup,
      lateMs: st.lateMs,
      rttMs: st.rttMs,
      personaMs: st.personaMs,
      counts: st.counts,
      engine: st.engine,
      llm: st.llm ? { requests: st.llm.requests, timeouts: st.llm.timeouts, failed: st.llm.failed, breaker: st.llm.breaker, rejected: st.llm.rejected } : null,
      state: st.director ? { phase: st.director.phase, menace: st.director.menace, squads: st.director.squads, adaptations: st.director.adaptations, terrain: st.director.terrain, tickMs: st.director.tickMs } : null,
      live: st.director?.stats ?? null,
    },
    plugin: {
      frameP99Ms: d1.frameP99Ms,
      frameMaxMs: d1.frameMaxMs,
      tickP99Ms: d1.tickP99Ms,
      tickMaxMs: d1.tickMaxMs,
      terrainJobs: grew("terrainJobs"),
      terrainMainMaxMs: d1.terrainMainMaxMs,
      terrainAsyncLastMs: d1.terrainAsyncLastMs,
      spawned: grew("spawned"),
      failed: diffMap(d0.failed, d1.failed),
      paths: grew("paths"),
      transformsBlocked: grew("transformsBlocked"), // ванильные превращения мобов (зомби → утопленник), отменённые плагином
      errors: grew("errors"),
    },
  };
}

/** Одна сцена: место, стабильный тик, SHOW MODE, набор, прогрев, окно замера, CLEAN RUN. */
export async function runScene(ctx, scene, opts, check, log = console.log) {
  const label = `сид ${ctx.seed} · ${scene.name}`;
  const out = { seed: ctx.seed, scene: scene.name, llm: scene.hungLlm ? "hung" : "none" };
  log(`— ${label}`);
  out.place = scene.reuse ?? (await placeStreamer(ctx, scene.kind, log));
  ctx.server.command("kill @e[type=!minecraft:player]");
  out.settle = await settle(ctx);
  log(`  место (${out.place.x}, ${out.place.y}, ${out.place.z}) ${out.place.biome}, площадь ${out.place.area}; тик стабилен через ${out.settle.s} с${out.settle.timeout ? " (не дождались)" : ""}`);

  const hung = scene.hungLlm ? await hangingLlm() : null;
  const svc = await startDirectorService(ctx, { seedLabel: `stress-${ctx.seed}-${scene.name}`, mobs: opts.mobs, llmUrl: hung?.url ?? null });
  out.service = svc.service.kind;
  const p0 = await pluginStats(ctx.server);
  const obs0 = { kills: ctx.obs.kills, deaths: ctx.obs.deaths };
  const fight = { attacks: 0, attackErrors: 0 };
  let stopFight = () => {};
  try {
    const t0 = Date.now();
    const sw = await svc.app.control("control.mode", { mode: "show" });
    check(`${label}: SHOW MODE через show-сервис`, sw.ok === true, sw);
    stopFight = streamerFights(ctx.bot, fight);
    const filled = await until(() => (lastTel(ctx)?.d.director ?? 0) >= THRESH.aliveMin, 45_000, 200);
    out.fillS = r1((Date.now() - t0) / 1000);
    check(`${label}: Директор набрал ${THRESH.aliveMin}+ мобов`, !!filled, { fillS: out.fillS, alive: lastTel(ctx)?.d.director, stats: (await svc.director()).director?.stats });
    await sleep(opts.warmup * 1000);

    const { windows, memory } = await measureScene(ctx, svc, opts, log);
    const w = windows.at(-1);
    const st = await svc.director();
    const totals = sceneTotals(st, p0, await pluginStats(ctx.server));
    Object.assign(out, w, totals, { director: { ...w.director, ...totals.director } });
    if (memory) Object.assign(out, { windows, memory }); // выше — последнее окно, все — здесь
    out.overlay = { persona: svc.seen.persona, lines: svc.seen.lines, fallbackLines: svc.seen.fallbackLines, llmLines: svc.seen.llmLines, state: svc.seen.state };
    out.bot = { attacks: fight.attacks, kills: ctx.obs.kills - obs0.kills, deaths: ctx.obs.deaths - obs0.deaths };
    if (hung) out.hungLlm = { requests: hung.requests };

    stopFight();
    const back = await svc.app.control("control.mode", { mode: "clean" });
    const gone = await until(() => lastTel(ctx)?.d.mode === "clean" && lastTel(ctx)?.d.director === 0 && botSees(ctx.bot) === 0, 10_000, 200);
    check(`${label}: CLEAN RUN — мобы Директора убраны (плагин и глаза бота)`, back.ok === true && !!gone, { back, director: lastTel(ctx)?.d.director, botSees: botSees(ctx.bot) });

    for (const x of windows) checkWindow(memory ? `${label}, мин ${x.minute}` : label, x, check);
    if (memory) checkLeaks(label, { ...memory, alive: w.alive }, check);
    check(`${label}: тик Директора 20 Гц без опозданий (p99 < ${THRESH.lateP99} мс)`, st.lateMs && st.lateMs.p99 < THRESH.lateP99, st.lateMs);
    const failedFrames = Object.values(st.counts.failed).reduce((a, b) => a + b, 0);
    check(`${label}: кадры Директора подтверждены, ошибок нет`, st.counts.errors === 0 && st.counts.acked >= st.counts.frames - failedFrames - 3 && (out.plugin.errors ?? 0) === 0, { counts: st.counts, lastError: st.lastError, pluginErrors: out.plugin.errors });
    if (hung) {
      const e = st.engine;
      check(`${label}: LLM висит — запросы ушли, реплики фолбэком к дедлайну, ни одной реплики LLM`, e.llmRequests >= 1 && e.llmLate >= 1 && e.llmLines === 0 && svc.seen.fallbackLines >= 1, { engine: e, overlay: out.overlay, llm: out.director.llm });
    }
    const step = out.director.stepMs;
    log(
      `  TPS ${out.tps} (Paper ${out.tpsPaper}), MSPT p50 ${out.mspt?.p50} p99 ${out.mspt?.p99} max ${out.mspt?.max} мс, живых ${out.alive?.min}–${out.alive?.max} (медиана ${out.alive?.median}), бот видит ${out.botSees?.median}, ` +
        `шаг Системы B p99 ${step?.p99} мс (max ${step?.max}; без ожидания процессора p99 ${out.director.stepRunMs?.p99} мс, ждал процессор в ${out.director.cpuWait?.steps ?? "?"} шагах, до ${out.director.cpuWait?.maxMs ?? "?"} мс; гипервизор забрал у машины ${out.hostCpu?.stolenMs ?? "?"} мс), весь тик p99 ${out.director.loopMs?.p99} мс, опоздание p99 ${st.lateMs?.p99} мс, RTT кадра p50 ${st.rttMs?.p50} мс, убито ботом ${out.bot.kills}, реплик ${out.overlay.lines}`,
    );
  } finally {
    stopFight();
    await svc.close();
    if (hung) await hung.close();
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- запуск

/** Строка версии Java: `java -version` пишет в stderr, и первой строкой там может быть эхо JAVA_TOOL_OPTIONS. */
function javaVersion() {
  const r = spawnSync("java", ["-version"], { encoding: "utf8" });
  const lines = `${r.stderr ?? ""}\n${r.stdout ?? ""}`.split("\n").map((l) => l.trim());
  return lines.find((l) => /\bversion\b/.test(l) && !l.startsWith("Picked up")) ?? null;
}

function hostInfo() {
  const java = javaVersion();
  const c = cpus();
  return { cpus: c.length, cpu: c[0]?.model ?? null, memGb: Math.round(totalmem() / 2 ** 30), node: process.version, java };
}

const TABLE = [["сцена", 28], ["TPS", 6], ["MSPT p50/p99/max", 21], ["живых (мед.)", 13], ["бот", 4], ["шаг B p99", 10], ["без ожид.", 10], ["ждал", 5], ["тик p99", 8], ["опозд. p99", 11], ["реплик", 0]];

/** Итоговая таблица: окно — строка. Опоздание и реплики считаются за всю сцену, поэтому стоят у последнего окна. */
export function resultTable(scenes) {
  const line = (cells) => TABLE.map(([, width], i) => String(cells[i] ?? "—").padEnd(width)).join(" ").trimEnd();
  const rows = scenes.flatMap((s) =>
    (s.windows ?? [s]).map((w, i, all) => {
      const d = w.director;
      const name = `${s.seed} ${s.scene}${w.minute ? `, мин ${w.minute}` : ""}`;
      const cells = [name, w.tps, w.mspt && `${w.mspt.p50}/${w.mspt.p99}/${w.mspt.max}`, w.alive?.median, w.botSees?.median, d?.stepMs?.p99, d?.stepRunMs?.p99, d?.cpuWait?.steps, d?.loopMs?.p99];
      return line(i === all.length - 1 ? [...cells, s.director?.lateMs?.p99, s.overlay?.lines] : cells);
    }),
  );
  return [line(TABLE.map(([title]) => title)), ...rows];
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d = null) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : d;
  };
  if (!args.includes("--accept-eula")) {
    console.error("Стресс запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
    process.exit(2);
  }
  const quick = args.includes("--quick");
  const soak = args.includes("--soak") ? Number(opt("soak")) : 0;
  if (args.includes("--soak") && !(Number.isInteger(soak) && soak >= SOAK.minMinutes && soak <= SOAK.maxMinutes)) {
    console.error(`--soak <минут>: целое от ${SOAK.minMinutes} до ${SOAK.maxMinutes}`);
    process.exit(2);
  }
  const one = quick || soak > 0; // один сид и лес
  const opts = {
    seeds: (opt("seeds") ?? (one ? String(DEFAULT_SEEDS[0]) : DEFAULT_SEEDS.join(","))).split(",").map((s) => Number(s.trim())),
    scenes: (opt("scenes") ?? (one ? "forest" : "forest,cave,water")).split(",").map((s) => s.trim()),
    mobs: Number(opt("mobs", "24")),
    warmup: Number(opt("warmup", "10")), // мобы набраны, сервер после появления толпы успокоился
    soak,
    hungLlm: !soak && !args.includes("--no-hung-llm"),
    keep: args.includes("--keep"),
  };
  for (const s of opts.scenes) if (!SCENE_BIOMES[s]) throw new Error(`неизвестная сцена ${s} (forest, cave, water)`);
  const jsonOut = opt("json");
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
    printCheck("director-stress", name, ok, detail);
  };
  const report = { paper: `${VERSION}-${BUILD}`, host: hostInfo(), opts, thresholds: THRESH, seeds: [], scenes: [] };
  const paper = await paperBuild();
  const plugin = pluginJar();
  report.plugin = basename(plugin);
  const t0 = Date.now();

  for (const seed of opts.seeds) {
    const ctx = { seed, telemetry: [], obs: { spawns: [], gone: [], chat: [], kills: 0, deaths: 0 } };
    let tool = null;
    try {
      Object.assign(ctx, await bootServer({ seed, paper, plugin, log: console.log }));
      process.on("exit", () => {
        if (ctx.server?.proc && !ctx.server.exit) ctx.server.proc.kill("SIGKILL");
      });
      check(`сид ${seed}: сервер с обычным миром запущен (${ctx.bootS} с)`, true);
      const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
      tool = new BridgeClient({
        url: ctx.url,
        token: issueToken(ctx.secret, { role: "tool", exp, sub: "director-stress" }),
        role: "tool",
        onMessage: (m) => {
          if (m.t === "telemetry.server") ctx.telemetry.push({ at: Date.now(), tick: m.tick, ts: m.ts, d: m.d });
        },
      });
      tool.start();
      ctx.bot = await streamerBot(ctx, ctx.obs);
      await until(() => ctx.telemetry.length >= 3, 15_000, 100);
      const seedRun = { seed, bootS: ctx.bootS, paperDoneS: ctx.paperDoneS, scenes: [] };
      report.seeds.push(seedRun);
      const scene = async (sc) => {
        try {
          const r = await runScene(ctx, sc, opts, check);
          seedRun.scenes.push(r.scene);
          report.scenes.push(r);
          return r;
        } catch (e) {
          check(`сид ${seed} · ${sc.name}: сцена без исключений`, false, e?.stack ?? String(e));
          return null;
        }
      };
      let forest = null;
      for (const name of opts.scenes) {
        const r = await scene({ name, kind: name });
        if (name === "forest" && r) forest = r.place;
      }
      if (opts.hungLlm && seed === opts.seeds[0]) {
        if (forest) await teleport(ctx, forest.x + 0.5, forest.y, forest.z + 0.5);
        await scene({ name: "forest-hung-llm", kind: "forest", hungLlm: true, reuse: forest ?? undefined });
      }
    } catch (e) {
      check(`сид ${seed}: прогон без исключений`, false, e?.stack ?? String(e));
    } finally {
      tool?.stop();
      try {
        ctx.bot?.quit();
      } catch {
        // бот уже отключён — выходим дальше
      }
      if (ctx.server) {
        const ex = await ctx.server.stop();
        check(`сид ${seed}: сервер остановлен чисто`, ex && !ex.killed, ex);
      }
      if (ctx.dir && !opts.keep) rmSync(ctx.dir, { recursive: true, force: true });
      else if (ctx.dir) console.log(`каталог сервера сохранён: ${ctx.dir}`);
    }
  }
  report.totalS = r1((Date.now() - t0) / 1000);
  report.pass = checks.length > 0 && checks.every((c) => c.ok);
  report.checks = checks.length;
  report.failed = checks.filter((c) => !c.ok);
  if (jsonOut) writeFileSync(resolve(jsonOut), `${JSON.stringify({ ...report, all: checks }, null, 2)}\n`);
  console.log(`\n${resultTable(report.scenes).join("\n")}`);
  console.log(`${report.pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length} за ${report.totalS} с`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await main();
  process.exitCode = report?.pass ? 0 : 1;
}
