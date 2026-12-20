#!/usr/bin/env node
/**
 * Живой стресс ИИ-Директора (M10) на настоящем Paper 1.21.1-133: плагин MaincraftBridge исполняет кадры
 * control.director, Директор живёт в show-сервисе (modules/show-service, SHOW_DIRECTOR=1), стример — бот Mineflayer.
 *
 *   node server-pack/scripts/director-stress.mjs --accept-eula [--seeds 20261212,8675309] [--scenes forest,cave,water]
 *        [--mobs 24] [--warmup 10] [--measure 60] [--no-hung-llm] [--quick] [--soak <минут>] [--json <файл>] [--keep]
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
 *   телепорт → тик сервера стабилен → SHOW MODE → набор 20+ мобов → прогрев --warmup → окно --measure секунд → CLEAN RUN.
 * Замер окна:
 *   TPS — по счётчику тиков и часам сервера из telemetry.server (tick/ts), а не скользящее среднее Paper;
 *   P99 MSPT — точный, по длительности каждого тика окна (msptLast: каждый тик ровно один раз);
 *   живые мобы Директора — по телеметрии плагина и независимо по тому, что видит бот (мобы с подписью);
 *   цикл Директора в сервисе: шаг Системы B (LiveDirector.step) отдельно, по performance.now с долями миллисекунды,
 *   и сколько из шага поток ждал процессор, пока ОС отдавала ядро Paper и боту (Linux, счётчик ядра; cpu-wait.js);
 *   весь тик (разбор мира, шаг, кадр наверх) и опоздание тика 20 Гц; RTT кадров, отказы появления, время плагина на
 *   кадр и срез. --quick: 1 сид, лес и сцена с висящим LLM, прогрев 10 с (JIT), окно 20 с.
 * --soak <минут> (R1.h): долгий прогон — 1 сид, лес, без сцены с висящим LLM, окно замера — заданные минуты, нарезанное
 *   на окна по 60 с; пороги TPS, P99 MSPT, живых и шага Системы B проверяются в каждом окне, а не в среднем за прогон.
 *   В отчёт по окнам — ещё память: RSS процесса Paper и куча этого процесса (show-сервис, бот), без порогов: рост
 *   памяти JVM до -Xmx нормален, а куча Node включает чанки бота.
 * Сцена «LLM висит» (на первом сиде, лес; и в --quick): Система A ходит в «провайдера», который принимает запрос и
 * молчит (дедлайн реплики 1.5 с, тайм-аут клиента 4 с) — TPS, MSPT и тик Директора те же, реплики — фолбэком.
 * Пороги: TPS ≥ 19.5, P99 MSPT < 35 мс, медиана живых 20–30 (не больше 30), шаг Системы B p99 < 2 мс, опоздание
 * тика Директора p99 < 25 мс.
 * Код выхода 0 — все проверки прошли.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, cpus, totalmem } from "node:os";
import { join, resolve, basename, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Paper, paperBuild, pluginJar, prepareServer, connectBot, freePort, until, sleep, VERSION, BUILD, BOT } from "./paper-it.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { startShowService, configFromEnv } from "../../modules/show-service/src/index.js";
import { DIRECTOR_HOST } from "../../modules/show-service/src/director-host.js";
import { percentile } from "../../modules/core/src/stats.js";
import { printCheck } from "./checks.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// vec3 — из agent/node_modules (только чтение), и только когда нужен бот: демо с --no-bot обходится без него
let Vec3Ctor = null;
const vec3 = (x, y, z) => new (Vec3Ctor ??= createRequire(join(ROOT, "agent/package.json"))("vec3").Vec3)(x, y, z);

export const KINDS = new Set(["zombie", "husk", "drowned", "skeleton", "spider", "creeper", "vindicator", "pillager", "witch", "enderman"]);
export const THRESH = Object.freeze({ tps: 19.5, msptP99: 35, aliveMin: 20, aliveMax: 30, stepP99: 2, lateP99: 25 });
export const DEFAULT_SEEDS = [20261212, 8675309];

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
const stat = (xs, digits = 2) => {
  if (!xs.length) return null;
  const f = (v) => +v.toFixed(digits);
  return { p50: f(percentile(xs, 50)), p95: f(percentile(xs, 95)), p99: f(percentile(xs, 99)), max: f(Math.max(...xs)), n: xs.length };
};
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
  await Promise.race([bot.waitForChunksToLoad(), sleep(60_000)]);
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

/** Show-сервис с Директором против плагина ctx (свой секрет API), клиенты app и overlay. */
export async function startDirectorService(ctx, { seedLabel, mobs = 24, labels = true, llmUrl = null, httpPort = 0, log = () => {}, extraEnv = {}, onLine = null }) {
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
  const service = await startShowService(configFromEnv(env), {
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
  const ready = await until(() => service.upstream.open && service.upstream.world.ready && overlay.state === "open" && app.state === "open", 20_000, 50);
  if (!ready) throw new Error("show-сервис не связался с плагином");
  return {
    service,
    app,
    overlay,
    seen,
    logs,
    tokens,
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

/** Длина окна --soak: кольца хоста Директора держат 60 с, окно не длиннее. */
export const SOAK_WINDOW_S = 60;

/** RSS процесса (КиБ из /proc/<pid>/status → МиБ) или null (не Linux, процесс завершён). */
function rssMiB(pid) {
  try {
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
    return m ? r1(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

/** Одно окно --soak: TPS, MSPT, живые, шаг Системы B и память за [from, to]. */
export function soakWindow(ctx, host, from, to, seenBot) {
  const tel = ctx.telemetry.filter((x) => x.at > from && x.at <= to);
  const ms = tel.flatMap((x) => x.d.msptLast ?? []);
  const n = Math.round(((to - from) / 1000) * DIRECTOR_HOST.hz);
  const step = host.stepMs.slice(-Math.min(host.stepMs.length, n));
  return {
    t: r1((to - ctx.soakT0) / 1000),
    s: r1((to - from) / 1000),
    tps: r2(tickRate(tel)),
    mspt: stat(ms),
    alive: spread(tel.map((x) => x.d.director ?? 0)),
    botSees: spread(seenBot),
    stepMs: stat(step, 3),
    paperRssMiB: ctx.server?.proc?.pid ? rssMiB(ctx.server.proc.pid) : null,
    heapMiB: r1(process.memoryUsage().heapUsed / 1048576),
  };
}

/** Пороги --soak в каждом окне; память — только в отчёт (см. шапку). */
export function soakChecks(label, windows, check) {
  const bad = (f) => windows.filter((w) => !f(w)).map((w) => w.t);
  check(`${label}: --soak — окон по ${SOAK_WINDOW_S} с: ${windows.length}`, windows.length >= 2, { windows: windows.length });
  let b = bad((w) => w.tps != null && w.tps >= THRESH.tps);
  check(`${label}: --soak — TPS ≥ ${THRESH.tps} в каждом окне`, !b.length, { failedAt: b, tps: windows.map((w) => w.tps) });
  b = bad((w) => w.mspt && w.mspt.p99 < THRESH.msptP99);
  check(`${label}: --soak — P99 MSPT < ${THRESH.msptP99} мс в каждом окне`, !b.length, { failedAt: b, p99: windows.map((w) => w.mspt?.p99 ?? null) });
  b = bad((w) => w.alive && w.alive.median >= THRESH.aliveMin && w.alive.max <= THRESH.aliveMax);
  check(`${label}: --soak — живых ${THRESH.aliveMin}–${THRESH.aliveMax} в каждом окне`, !b.length, { failedAt: b, median: windows.map((w) => w.alive?.median ?? null) });
  b = bad((w) => w.stepMs && w.stepMs.p99 < THRESH.stepP99);
  check(`${label}: --soak — шаг Системы B p99 < ${THRESH.stepP99} мс в каждом окне`, !b.length, { failedAt: b, p99: windows.map((w) => w.stepMs?.p99 ?? null) });
  const mem = (k) => windows.map((w) => w[k]).filter((v) => v != null);
  const rss = mem("paperRssMiB");
  const heap = mem("heapMiB");
  console.log(`  --soak память: Paper RSS ${rss[0] ?? "?"} → ${rss.at(-1) ?? "?"} МиБ, куча Node ${heap[0] ?? "?"} → ${heap.at(-1) ?? "?"} МиБ (без порога)`);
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
    check(`${label}: Директор набрал ${THRESH.aliveMin}+ мобов`, !!filled, { fillS: out.fillS, alive: lastTel(ctx)?.d.director, stats: svc.service.director.live.stats });
    await sleep(opts.warmup * 1000);
    ctx.soakT0 = Date.now();

    const w0 = Date.now();
    const seenBot = [];
    const hostAlive = [];
    const soakSec = opts.soak > 0 ? SOAK_WINDOW_S : 0;
    out.windows = soakSec ? [] : undefined;
    let wStart = w0;
    let wBot = [];
    while (Date.now() - w0 < opts.measure * 1000) {
      await sleep(1000);
      const sees = botSees(ctx.bot);
      seenBot.push(sees);
      wBot.push(sees);
      hostAlive.push(svc.service.director.live.alive());
      if (soakSec && Date.now() - wStart >= soakSec * 1000) {
        out.windows.push(soakWindow(ctx, svc.service.director, wStart, Date.now(), wBot));
        wStart = Date.now();
        wBot = [];
      }
    }
    const w1 = Date.now();
    const tel = ctx.telemetry.filter((x) => x.at > w0 && x.at <= w1);
    const ms = tel.flatMap((x) => x.d.msptLast ?? []);
    out.windowS = r1((w1 - w0) / 1000);
    out.ticks = { counted: ms.length, byCounter: tel.length > 1 ? tel.at(-1).tick - tel[0].tick : null };
    out.tps = r2(tickRate(tel));
    out.tpsPaper = tel.at(-1)?.d.tps ?? null;
    out.mspt = stat(ms);
    out.bridgeMs = tel.at(-1)?.d.bridgeMs ?? null;
    out.alive = spread(tel.map((x) => x.d.director ?? 0));
    out.botSees = spread(seenBot);
    out.hostAlive = spread(hostAlive);
    const st = svc.service.director.status();
    // шаг, разбор мира и весь тик — ровно за окно замера: последние windowS × 20 тиков (кольцо хоста — 60 с)
    const host = svc.service.director;
    const span = (xs) => xs.slice(-Math.min(xs.length, Math.round(out.windowS * DIRECTOR_HOST.hz)));
    const win = (xs) => stat(span(xs), 3);
    // ожидание процессора (Linux, счётчик ядра): в скольких шагах окна поток ждал, пока ядро у Paper или бота, и
    // самое долгое ожидание; stepRunMs — шаг без него
    const waits = span(host.stepWaitMs);
    out.director = {
      stepMs: win(host.stepMs),
      stepRunMs: win(host.stepRunMs),
      cpuWait: waits.length ? { steps: waits.filter((w) => w > 0).length, maxMs: +Math.max(...waits).toFixed(3), n: waits.length } : null,
      observeMs: win(host.observeMs),
      loopMs: win(host.loopMs),
      lateMs: st.lateMs,
      rttMs: st.rttMs,
      personaMs: st.personaMs,
      counts: st.counts,
      engine: st.engine,
      llm: st.llm ? { requests: st.llm.requests, timeouts: st.llm.timeouts, failed: st.llm.failed, breaker: st.llm.breaker, rejected: st.llm.rejected } : null,
      state: st.director ? { phase: st.director.phase, menace: st.director.menace, squads: st.director.squads, adaptations: st.director.adaptations, terrain: st.director.terrain, tickMs: st.director.tickMs } : null,
      live: svc.service.director.live.stats,
    };
    out.overlay = { persona: svc.seen.persona, lines: svc.seen.lines, fallbackLines: svc.seen.fallbackLines, llmLines: svc.seen.llmLines, state: svc.seen.state };
    const p1 = await pluginStats(ctx.server);
    const d0 = p0?.director ?? {};
    const d1 = p1?.director ?? {};
    out.plugin = {
      frameP99Ms: d1.frameP99Ms,
      frameMaxMs: d1.frameMaxMs,
      tickP99Ms: d1.tickP99Ms,
      tickMaxMs: d1.tickMaxMs,
      terrainJobs: (d1.terrainJobs ?? 0) - (d0.terrainJobs ?? 0),
      terrainMainMaxMs: d1.terrainMainMaxMs,
      terrainAsyncLastMs: d1.terrainAsyncLastMs,
      spawned: (d1.spawned ?? 0) - (d0.spawned ?? 0),
      failed: diffMap(d0.failed, d1.failed),
      paths: (d1.paths ?? 0) - (d0.paths ?? 0),
      // ванильные превращения мобов Директора (зомби → утопленник в воде), отменённые плагином (0.6.1)
      transformsBlocked: (d1.transformsBlocked ?? 0) - (d0.transformsBlocked ?? 0),
      errors: (d1.errors ?? 0) - (d0.errors ?? 0),
    };
    out.bot = { attacks: fight.attacks, kills: ctx.obs.kills - obs0.kills, deaths: ctx.obs.deaths - obs0.deaths };
    if (hung) out.hungLlm = { requests: hung.requests };

    stopFight();
    const back = await svc.app.control("control.mode", { mode: "clean" });
    const gone = await until(() => lastTel(ctx)?.d.mode === "clean" && lastTel(ctx)?.d.director === 0 && botSees(ctx.bot) === 0, 10_000, 200);
    check(`${label}: CLEAN RUN — мобы Директора убраны (плагин и глаза бота)`, back.ok === true && !!gone, { back, director: lastTel(ctx)?.d.director, botSees: botSees(ctx.bot) });

    if (out.windows) soakChecks(label, out.windows, check);
    check(`${label}: TPS окна ≥ ${THRESH.tps}`, out.tps >= THRESH.tps, { tps: out.tps, paper: out.tpsPaper });
    check(`${label}: P99 MSPT < ${THRESH.msptP99} мс`, out.mspt && out.mspt.p99 < THRESH.msptP99, out.mspt);
    check(`${label}: живых мобов Директора ${THRESH.aliveMin}–${THRESH.aliveMax} (медиана окна, не больше ${THRESH.aliveMax})`, out.alive && out.alive.median >= THRESH.aliveMin && out.alive.max <= THRESH.aliveMax, out.alive);
    check(`${label}: бот видит столько же мобов Директора (медиана, ±3)`, out.botSees && Math.abs(out.botSees.median - out.alive.median) <= 3, { bot: out.botSees, plugin: out.alive });
    const step = out.director.stepMs;
    check(`${label}: шаг Системы B (live.step) p99 < ${THRESH.stepP99} мс`, step && step.n >= Math.min(opts.measure, SOAK_WINDOW_S) * 10 && step.p99 < THRESH.stepP99, { step, run: out.director.stepRunMs, cpuWait: out.director.cpuWait, observe: out.director.observeMs, loop: out.director.loopMs });
    check(`${label}: тик Директора 20 Гц без опозданий (p99 < ${THRESH.lateP99} мс)`, st.lateMs && st.lateMs.p99 < THRESH.lateP99, st.lateMs);
    const failedFrames = Object.values(st.counts.failed).reduce((a, b) => a + b, 0);
    check(`${label}: кадры Директора подтверждены, ошибок нет`, st.counts.errors === 0 && st.counts.acked >= st.counts.frames - failedFrames - 3 && (out.plugin.errors ?? 0) === 0, { counts: st.counts, lastError: st.lastError, pluginErrors: out.plugin.errors });
    if (hung) {
      const e = st.engine;
      check(`${label}: LLM висит — запросы ушли, реплики фолбэком к дедлайну, ни одной реплики LLM`, e.llmRequests >= 1 && e.llmLate >= 1 && e.llmLines === 0 && svc.seen.fallbackLines >= 1, { engine: e, overlay: out.overlay, llm: out.director.llm });
    }
    log(
      `  TPS ${out.tps} (Paper ${out.tpsPaper}), MSPT p50 ${out.mspt?.p50} p99 ${out.mspt?.p99} max ${out.mspt?.max} мс, живых ${out.alive?.min}–${out.alive?.max} (медиана ${out.alive?.median}), бот видит ${out.botSees?.median}, ` +
        `шаг Системы B p99 ${step?.p99} мс (max ${step?.max}; без ожидания процессора p99 ${out.director.stepRunMs?.p99} мс, ждал процессор в ${out.director.cpuWait?.steps ?? "?"} шагах, до ${out.director.cpuWait?.maxMs ?? "?"} мс), весь тик p99 ${out.director.loopMs?.p99} мс, опоздание p99 ${st.lateMs?.p99} мс, RTT кадра p50 ${st.rttMs?.p50} мс, убито ботом ${out.bot.kills}, реплик ${out.overlay.lines}`,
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
  const soak = Number(opt("soak", "0"));
  if (args.includes("--soak") && !(Number.isFinite(soak) && soak >= 2 && soak <= 240)) {
    console.error("--soak <минут>: от 2 до 240");
    process.exit(2);
  }
  const one = quick || soak > 0;
  const opts = {
    seeds: (opt("seeds") ?? (one ? String(DEFAULT_SEEDS[0]) : DEFAULT_SEEDS.join(","))).split(",").map((s) => Number(s.trim())),
    scenes: (opt("scenes") ?? (one ? "forest" : "forest,cave,water")).split(",").map((s) => s.trim()),
    mobs: Number(opt("mobs", "24")),
    warmup: Number(opt("warmup", "10")), // прогрев и в --quick: первая сцена иначе мерится на непрогретом JIT
    measure: soak > 0 ? soak * 60 : Number(opt("measure", quick ? "20" : "60")),
    hungLlm: soak > 0 ? false : !args.includes("--no-hung-llm"),
    soak,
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
        // бот уже отключён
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
  console.log("\nсцена                        TPS    MSPT p50/p99/max      живых (мед.)  бот  шаг B p99  без ожид.  ждал  тик p99  опозд. p99  реплик");
  for (const s of report.scenes) {
    console.log(
      `${`${s.seed} ${s.scene}`.padEnd(28)} ${String(s.tps).padEnd(6)} ${`${s.mspt?.p50}/${s.mspt?.p99}/${s.mspt?.max}`.padEnd(21)} ${String(s.alive?.median).padEnd(13)} ${String(s.botSees?.median).padEnd(4)} ${String(s.director?.stepMs?.p99).padEnd(10)} ${String(s.director?.stepRunMs?.p99).padEnd(10)} ${String(s.director?.cpuWait?.steps).padEnd(5)} ${String(s.director?.loopMs?.p99).padEnd(8)} ${String(s.director?.lateMs?.p99).padEnd(11)} ${s.overlay?.lines}`,
    );
  }
  console.log(`${report.pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length} за ${report.totalS} с`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await main();
  process.exitCode = report?.pass ? 0 : 1;
}
