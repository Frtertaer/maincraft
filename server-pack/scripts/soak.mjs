/**
 * Утечки в долгом прогоне (director-stress.mjs --soak): что остаётся в памяти после полной сборки мусора в начале и в
 * конце. Без сборки сравнивать нечего: JVM занимает память до -Xmx, V8 откладывает сборку. Каждую минуту часть мобов
 * гибнет, и Директор приводит новых — кто держит ссылку на мёртвых, тот растёт.
 *
 *   show-сервис на Node (этот процесс: Директор, личности, мост) — куча V8 без буферов resume и реестры мобов;
 *   show-сервис на Rust — RSS его процесса; RSS процесса его Директора — только в отчёт: код там тот же, что у
 *     сервиса на Node, где его куча и проверяется, а RSS процесса V8 растёт и без утечки;
 *   Paper — `jcmd <pid> GC.class_histogram` (сам делает полную сборку): объекты плагина без буферов моста и мобы.
 *
 * Буферы resume (последние 2048 сообщений канала, у плагина — ещё 256 ответов) заполняются минутами и ограничены по
 * устройству, поэтому не считаются: иначе их рост скрывал бы утечку или сам за неё сходил. У процесса на Rust их от
 * остальной памяти не отделить — порог там с ними. Полная сборка останавливает сервер на доли секунды, поэтому замеры —
 * до первого окна и после последнего.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import v8 from "node:v8";
import vm from "node:vm";
import { descendants, memKb, processTable } from "./proc-sampler.mjs";

/**
 * Пороги — с запасом к прогонам 25.12 на 5–12 минут. Куча без буферов росла на 0.6–2.4 МиБ: код, собранный V8, и журналы,
 * которые ещё заполнялись до своего предела. Объектов плагина 199–214, без роста. Мобов в памяти больше живых на 0–5, и
 * держит их ванильный сервер: стрела в земле минуту помнит стрелка, стример — последнего, кто его ранил.
 * Сервис на Rust вырос за 10 минут на 11 МиБ (26.12), а за сутки ускоренного потока — на 16, до 24 МиБ: буферы resume
 * полны, куча glibc раздроблена. Мелкую утечку за этим не видно: её ловит modules/show-service/test/memory.test.mjs.
 */
export const SOAK = Object.freeze({
  minMinutes: 2,
  maxMinutes: 240,
  lossPerWindow: 6, // столько мобов убивает консоль в начале каждого окна
  heapMiB: 5,
  rustMiB: 20,
  pluginObjects: 60,
  deadMobs: 12, // гибель за два окна: у утечки столько наберётся на третьей минуте
});

const PLUGIN = "maincraft.bridge.";
/** Буферы моста в плагине: кольца каналов и ответы на недавние запросы. */
const BUFFERS = new Set(["hub.BridgeHub$Item", "hub.BridgeHub$Pending", "hub.ControlResult"].map((c) => PLUGIN + c));
/** Моб — класс Zombie, Creeper…, а не вложенный (Zombie$…) и не WardenSpawnTracker (он есть у каждого игрока). */
const MOB = /^net\.minecraft\.world\.entity\.monster\.(?!warden\.WardenSpawnTracker$)[\w.]+$/;

let gc = null;
/** Полная сборка мусора V8; флаг --expose-gc процессу не нужен. */
export function fullGc() {
  if (!gc) {
    v8.setFlagsFromString("--expose-gc");
    gc = vm.runInNewContext("gc");
  }
  gc();
}

const mib = (bytes) => Math.round((bytes / 2 ** 20) * 10) / 10;

/** Память под тексты колец resume, байт: строка только из Latin-1 — байт на знак, иначе V8 хранит два. */
export function ringBytes(rings) {
  let sum = 0;
  for (const { ring } of rings.values()) for (const it of ring) sum += it.text.length * (/[^\0-\xff]/.test(it.text) ? 2 : 1);
  return sum;
}

/** Гистограмма `jcmd GC.class_histogram` (строка — «  12:  345  6789  имя.Класса (модуль)») → что держит Paper. */
export function paperMemory(text) {
  const rows = [...text.matchAll(/^\s*\d+:\s+(\d+)\s+(\d+)\s+(\S+)/gm)].map(([, n, bytes, cls]) => ({ cls, n: Number(n), bytes: Number(bytes) }));
  if (!rows.length) return null;
  const count = (keep) => {
    const kept = rows.filter((r) => keep(r.cls));
    return { objects: kept.reduce((a, r) => a + r.n, 0), kinds: Object.fromEntries(kept.map((r) => [r.cls.split(".").at(-1), r.n])) };
  };
  return {
    liveMiB: mib(rows.reduce((a, r) => a + r.bytes, 0)),
    plugin: count((c) => c.startsWith(PLUGIN) && !BUFFERS.has(c)),
    mobs: count((c) => MOB.test(c)),
  };
}

/** Сервис на Node (service.js) — после полной сборки. */
function nodeMemory({ director: { live }, hub }) {
  fullGc();
  return {
    heapMiB: mib(process.memoryUsage().heapUsed),
    buffersMiB: mib(ringBytes(hub.rings)),
    mobs: { proxies: live.proxies.size, brains: live.dir.brains.size, personas: live.engine.entities.size, nemesis: live.nemesis.tracked.size },
  };
}

/** Сервис на Rust: сборщика мусора у него нет, RSS — всё, что он держит. Директор — его единственный потомок. */
function rustMemory(pid) {
  const [director] = descendants(pid, processTable());
  const rss = (p) => mib((memKb(p).rss ?? 0) * 1024);
  return { rssMiB: rss(pid), directorRssMiB: rss(director) };
}

/** Память сейчас: show-сервис (harness/start.mjs) и процесс Paper. */
export async function memoryNow(paperPid, service) {
  const { stdout } = await promisify(execFile)("jcmd", [String(paperPid), "GC.class_histogram"], { maxBuffer: 64 * 2 ** 20 }).catch((e) => ({ stdout: `jcmd: ${e.message}` }));
  return { service: service.inside ? nodeMemory(service.inside) : rustMemory(service.pid), paper: paperMemory(stdout) };
}

/** Сервис на Node: куча без буферов resume и реестры мобов. */
function checkNodeService(label, { before, after, most, alive }, check) {
  const own = (m) => m.heapMiB - m.buffersMiB;
  const grewMiB = Math.round((own(after) - own(before)) * 10) / 10;
  check(`${label}: show-сервис — куча без буферов resume выросла не больше чем на ${SOAK.heapMiB} МиБ`, grewMiB <= SOAK.heapMiB, { service: [before, after], grewMiB });
  check(`${label}: show-сервис — в реестрах только живые мобы (не больше ${most})`, Object.values(after.mobs).every((n) => n <= most), { alive, mobs: after.mobs });
}

function checkRustService(label, { before, after }, check) {
  const grewMiB = Math.round((after.rssMiB - before.rssMiB) * 10) / 10;
  check(`${label}: show-сервис на Rust — память с буферами resume выросла не больше чем на ${SOAK.rustMiB} МиБ`, grewMiB <= SOAK.rustMiB, { service: [before, after], grewMiB });
}

/** Утечки за прогон: before и after — memoryNow, alive — разброс живых мобов в последнем окне. */
export function checkLeaks(label, { before, after, alive }, check) {
  const most = alive.max + SOAK.deadMobs;
  const checkService = after.service.rssMiB === undefined ? checkNodeService : checkRustService;
  checkService(label, { before: before.service, after: after.service, most, alive }, check);
  check(`${label}: Paper — гистограмма памяти снята (jcmd из JDK)`, !!before.paper && !!after.paper);
  if (!before.paper || !after.paper) return;
  const [p0, p1] = [before.paper.plugin, after.paper.plugin];
  check(`${label}: Paper — объекты плагина не копятся (не больше +${SOAK.pluginObjects})`, p1.objects - p0.objects <= SOAK.pluginObjects, { before: p0, after: p1 });
  check(`${label}: Paper — мёртвые мобы отпущены (в памяти не больше ${most})`, after.paper.mobs.objects <= most, { alive, mobs: after.paper.mobs });
}
