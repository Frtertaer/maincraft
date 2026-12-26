#!/usr/bin/env node
/**
 * Живая проверка: временный булыжник мобов Директора исчезает всегда, а не только когда всё идёт гладко (Paper 1.21.1,
 * настоящий сервер во временном каталоге, бот Mineflayer — стример). Три случая, в которых блок раньше оставался в мире
 * навсегда:
 *
 *   1. стример ушёл, и чанк выгрузился раньше срока блока — стример вернулся, чанк загрузился, блока нет;
 *   2. стример в другом мире (Незер), а чанк с блоком загружен — блок возвращается в срок;
 *   3. сервер упал (kill -9) вместе с сохранённым блоком — после запуска блок возвращается, а стример, который вышел
 *      стоя на таком блоке, не проваливается: блок под ним ждёт, пока он сойдёт.
 *
 * Чтобы не ждать, сервер прогона настроен строже обычного: блок живёт 10 с (в поставке 60), чанк без игроков
 * выгружается сразу (у Paper — через 10 с), чанки у точки появления мира не держатся загруженными.
 *
 *   node server-pack/scripts/temp-blocks-live.mjs --accept-eula [--plugin jar] [--json файл] [--keep]
 *
 * --plugin — проверить другую сборку плагина (по умолчанию — build/libs).
 * Код выхода: 0 — все проверки прошли, 1 — нет, 2 — нет --accept-eula.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { printCheck } from "./checks.mjs";
import { BOT, BUILD, Paper, VERSION, connectBot, freePort, paperBuild, pluginJar, prepareServer, sleep, until } from "./paper-it.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { Vec3 } = createRequire(join(ROOT, "agent/package.json"))("vec3");
/** Сколько живёт временный булыжник в этом прогоне, с. */
const TTL_S = 10;
/** Плагин возвращает забытые блоки через 5 с после загрузки чанка и проверяет раз в секунду. */
const RETURN_MS = 12000;

const args = process.argv.slice(2);
if (!args.includes("--accept-eula")) {
  console.error("Проверка запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
  process.exit(2);
}
const arg = (name) => (args.includes(name) ? resolve(args[args.indexOf(name) + 1]) : null);
const jsonOut = arg("--json");
const keep = args.includes("--keep");

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
  printCheck("temp-blocks", name, ok, detail);
  return Boolean(ok);
};

const paper = await paperBuild();
const plugin = arg("--plugin") ?? pluginJar();
const mcPort = await freePort();
let bridgePort = await freePort();
while (bridgePort === mcPort) bridgePort = await freePort();
const dir = mkdtempSync(join(tmpdir(), "maincraft-temp-blocks-"));
prepareServer(dir, { mcPort, bridgePort, plugin, viewDistance: 4, motd: "maincraft temp-blocks" });
const edit = (file, pairs) => {
  let s = readFileSync(join(dir, file), "utf8");
  for (const [re, to] of pairs) {
    if (!re.test(s)) throw new Error(`${file}: нет ${re}`);
    s = s.replace(re, to);
  }
  writeFileSync(join(dir, file), s);
};
edit("server.properties", [[/^allow-nether=false$/m, "allow-nether=true"]]);
edit("plugins/MaincraftBridge/config.yml", [[/^ {2}temp-block-seconds: \d+$/m, `  temp-block-seconds: ${TTL_S}`]]);
mkdirSync(join(dir, "config"));
writeFileSync(join(dir, "config/paper-world-defaults.yml"), "chunks:\n  delay-chunk-unloads-by: 0s\n");

const secret = randomBytes(48).toString("base64url");
const obs = { spawns: [], gone: [], chat: [] };
const live = { server: null, bot: null, op: null };
process.on("exit", () => {
  if (live.server?.proc && !live.server.exit) live.server.proc.kill("SIGKILL");
});

/** Сервер, бот и консоль владельца; режим show. */
async function boot() {
  const server = new Paper(dir);
  live.server = server;
  server.start({ jar: paper.jar, repo: paper.dir, env: { ...process.env, LANG: "C.UTF-8", MAINCRAFT_BRIDGE_SECRET: secret } });
  const listen = await server.waitLine(/(ws:\/\/127\.0\.0\.1:\d+\/\S+) \(mc-bridge\/1\)/, { timeoutMs: 240000 });
  const done = listen && (await server.waitLine(/Done \(([\d.,]+)s\)!/, { timeoutMs: 240000 }));
  if (!done) throw new Error(`сервер не запустился: ${server.lines.slice(-10).map((l) => l.line).join(" | ")}`);
  server.command("gamerule doMobSpawning false");
  server.command("gamerule doDaylightCycle false");
  server.command("gamerule spawnChunkRadius 0");
  live.op = new BridgeClient({ url: listen.m[1], token: issueToken(secret, { role: "operator", exp: Math.floor(Date.now() / 1000) + 3600 }), role: "operator" });
  live.op.start();
  if (!(await until(() => live.op.state === "open", 5000))) throw new Error("мост не открылся");
  live.bot = await connectBot(mcPort, obs);
  server.command(`effect give ${BOT} minecraft:resistance infinite 4 true`);
  const show = await live.op.control("control.mode", { mode: "show" });
  if (!show.ok) throw new Error(`режим show: ${JSON.stringify(show)}`);
}

const tp = async (x, y, z, world = "overworld") => {
  live.server.command(`execute in minecraft:${world} run tp ${BOT} ${x} ${y} ${z}`);
  return until(() => Math.hypot(live.bot.entity.position.x - x, live.bot.entity.position.z - z) < 1, 20000);
};
const block = (c) => live.bot.blockAt(new Vec3(c[0], c[1], c[2]))?.name ?? null;
const frame = (d) => live.op.control("control.director", { op: "frame", labels: false, spawn: [], orders: [], despawn: [], ...d });
/** Ждать условие, пока Директор «на связи»: кадр раз в 0.5 с, иначе плагин уберёт мобов и блоки сам. */
async function withFrames(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await frame({});
    const v = await until(fn, Math.min(500, Math.max(50, ms - (Date.now() - t0))));
    if (v) return v;
  }
  return null;
}
/** Проверка блока на сервере командой консоли — без бота и без загрузки чанка: true, false или null (чанк выгружен). */
async function onServer(c, name, world = "overworld") {
  const from = live.server.lines.length;
  live.server.command(`execute in minecraft:${world} if block ${c.join(" ")} minecraft:${name}`);
  const r = await until(() => live.server.lines.slice(from).find((l) => /Test (passed|failed)|not loaded/.test(l.line))?.line, 5000);
  return !r || /not loaded/.test(r) ? null : /passed/.test(r);
}

let did = 0;
/** Моб Директора рядом с точкой (срез рельефа — вокруг стримера) ставит временный булыжник в cell; true — бот его увидел. */
async function mobPlaces(cell) {
  const at = live.bot.entity.position.floored();
  const sl = await live.op.control("control.director", { op: "terrain", x0: at.x - 48, z0: at.z - 48, w: 96, d: 96 }, { timeoutMs: 10000 });
  if (!sl.ok) throw new Error(`срез: ${JSON.stringify(sl)}`);
  const s = await frame({ spawn: [{ did: ++did, kind: "husk", x: cell[0] + 2.5, y: cell[1], z: cell[2] + 0.5 }] });
  const id = s.data?.spawned?.[0]?.id;
  if (id == null) throw new Error(`моб не появился: ${JSON.stringify(s)}`);
  await frame({ orders: [{ id, mode: "hold", ability: { type: "place", x: cell[0], y: cell[1], z: cell[2] } }] });
  return !!(await withFrames(() => block(cell) === "cobblestone", 5000));
}

const metrics = {};
const t0 = Date.now();
try {
  console.log(`Paper ${VERSION}-${BUILD}, плагин ${basename(plugin)}, каталог ${dir}`);
  await boot();

  // ---------------------------------------------------------------- 1 и 2. стример ушёл в Незер
  // stays — в чанке, который держит загруженным forceload, как второй игрок рядом; leaves — в чанке, который выгрузится
  const stays = [5, -60, 5];
  const leaves = [69, -60, 5];
  await tp(37.5, -60, 0.5);
  live.server.command(`execute in minecraft:overworld run forceload add ${stays[0]} ${stays[2]}`);
  await sleep(1000);
  check("моб поставил булыжник в чанке, который останется загружен", await mobPlaces(stays), { now: block(stays) });
  const tStays = Date.now();
  check("моб поставил булыжник в чанке, который выгрузится", await mobPlaces(leaves), { now: block(leaves) });
  const tLeaves = Date.now();
  await tp(0.5, 100, 0.5, "the_nether");
  const unloaded = await withFrames(async () => (await onServer(leaves, "cobblestone")) === null, 30000);
  metrics.unloadMs = unloaded ? Date.now() - tLeaves : null;
  check("стример ушёл в Незер — чанк выгрузился раньше срока блока", unloaded && metrics.unloadMs < TTL_S * 1000, { ms: metrics.unloadMs });
  const returned = await withFrames(async () => (await onServer(stays, "cobblestone")) === false, tStays + (TTL_S + 5) * 1000 - Date.now());
  metrics.otherWorldMs = returned ? Date.now() - tStays : null;
  check("стример в другом мире — в загруженном чанке блок вернулся в срок", returned, { ms: Date.now() - tStays });
  await withFrames(() => false, tLeaves + (TTL_S + 1.5) * 1000 - Date.now()); // срок вышел, пока чанк выгружен
  const back = Date.now();
  await tp(37.5, -60, 0.5);
  const gone = await withFrames(() => block(leaves) === "air", RETURN_MS);
  metrics.afterReloadMs = gone ? Date.now() - back : null;
  check("стример вернулся, чанк загрузился снова — булыжника нет (бот видит воздух)", gone, { now: block(leaves) });

  // ---------------------------------------------------------------- 3. сервер упал
  await live.op.control("control.director", { op: "clear" });
  await tp(0.5, -60, 0.5);
  await sleep(1000);
  const c = [5, -60, 9];
  const under = [-12, -60, 9]; // далеко от первого: рядом с игроком на временном блоке ждут и соседние
  check("моб поставил временный булыжник перед падением сервера", await mobPlaces(c), { now: block(c) });
  await tp(-5.5, -60, 9.5);
  check("моб поставил второй — на него встанет стример", await mobPlaces(under), { now: block(under) });
  await tp(under[0] + 0.5, under[1] + 1, under[2] + 0.5);
  const from = live.server.lines.length;
  live.server.command("save-all flush");
  const saved = await until(() => live.server.lines.slice(from).some((l) => /Saved the game/.test(l.line)), 10000);
  live.op.stop();
  live.server.proc.kill("SIGKILL");
  await live.server.exited;
  check("мир сохранён вместе с блоками, сервер убит (kill -9)", saved);
  await boot();
  const stood = await until(() => block(under) === "cobblestone" && Math.abs(live.bot.entity.position.y - (under[1] + 1)) < 0.1, 8000);
  const afterCrash = await withFrames(() => block(c) === "air", RETURN_MS + 5000);
  check("после падения сервера забытый булыжник вернулся", afterCrash, { now: block(c) });
  await withFrames(() => false, 3000);
  check("блок под ногами вошедшего стримера ждёт: стример не провалился", stood && block(under) === "cobblestone" && Math.abs(live.bot.entity.position.y - (under[1] + 1)) < 0.1, {
    block: block(under),
    y: live.bot.entity.position.y,
  });
  await tp(-5.5, -60, 9.5);
  check("стример сошёл — и этот блок вернулся", await withFrames(() => block(under) === "air", RETURN_MS + 5000), { now: block(under) });
} catch (e) {
  check(`прогон дошёл до конца: ${e.message}`, false, live.server?.lines.slice(-10).map((l) => l.line));
} finally {
  live.op?.stop();
  live.bot?.quit();
  const exit = await live.server?.stop();
  if (live.server) check("сервер остановлен штатно", exit && !exit.killed && exit.code === 0, exit);
  if (keep) console.log(`каталог сервера сохранён: ${dir}`);
  else rmSync(dir, { recursive: true, force: true });
}
metrics.totalS = Math.round((Date.now() - t0) / 100) / 10;
const pass = checks.every((c) => c.ok);
if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify({ paper: `${VERSION}-${BUILD}`, plugin: basename(plugin), pass, checks, metrics }, null, 2)}\n`);
console.log(`${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length} за ${metrics.totalS} с`);
process.exitCode = pass ? 0 : 1;
