/**
 * Сторож хоста для замеров кадра: отличает паузу самой страницы от остановки процессора под ней.
 *
 * На общей машине (раннер CI, VPS) гипервизор время от времени снимает виртуальный процессор на десятки миллисекунд.
 * Для браузера это выглядит как длинная задача и пропущенные кадры, хотя страница ничего не делала. Сторож — по
 * потоку на каждое ядро: поток закреплён за ядром (taskset), спит по SLEEP_MS и записывает, когда проснулся сильно
 * позже срока. Пока ядро стоит, стоит и он; если задержка возникла внутри браузера (сборка мусора, шрифты,
 * блокировки), сторож просыпается вовремя.
 *
 * Где разрешено, поток получает приоритет реального времени (chrt): тогда его не задержат и обычные процессы на том
 * же ядре, и пропуск — это именно остановка ядра. Без прав замер тот же, но в пропуск может попасть и чужая
 * нагрузка (realtime: false). Время — CLOCK_MONOTONIC, как в трассе Chromium.
 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { spawnSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SLEEP_MS = 4;
/** Пропуск короче этого — обычная задержка планировщика, а не остановка. */
const MIN_GAP_MS = 12;

/** Монотонные часы машины, мс. */
export const monotonicMs = () => Number(process.hrtime.bigint()) / 1e6;

/** Список ядер из строки вида «0-3,6». */
export function parseCpuList(text) {
  const out = [];
  for (const part of text.trim().split(",")) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    for (let i = Number(m[1]); i <= Number(m[2] ?? m[1]); i++) out.push(i);
  }
  return out;
}

/** Ядра, на которых разрешено работать этому процессу. */
function allowedCpus() {
  try {
    return parseCpuList(/^Cpus_allowed_list:\s*(\S+)/m.exec(readFileSync("/proc/self/status", "utf8"))[1]);
  } catch {
    return []; // не Linux: сторожа нет
  }
}

function watch({ cpu, stop }) {
  let tid = null;
  try {
    tid = readlinkSync("/proc/thread-self").split("/").at(-1); // вызов синхронный — это поток воркера
  } catch {
    // нет /proc: поток не закрепить
  }
  const ok = (cmd, ...args) => tid !== null && spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
  parentPort.postMessage({ ready: true, pinned: ok("taskset", "-cp", String(cpu), tid), realtime: ok("chrt", "-f", "-p", "1", tid) });
  let prev = monotonicMs();
  while (Atomics.load(stop, 0) === 0) {
    Atomics.wait(stop, 0, 0, SLEEP_MS);
    const now = monotonicMs();
    // сон в SLEEP_MS вычтен: остановка записывается не длиннее, чем была
    if (now - prev >= MIN_GAP_MS) parentPort.postMessage({ cpu, at: prev + SLEEP_MS, ms: now - prev - SLEEP_MS });
    prev = now;
  }
}

/**
 * Запустить сторожа.
 * @returns {Promise<{gaps: {cpu:number, at:number, ms:number}[], cpus: number, realtime: boolean, stop: () => Promise<void>}>}
 *   gaps пополняется по ходу; cpus — сколько ядер под присмотром (0 — сторожа нет: не Linux или нет taskset)
 */
export async function startHostWitness({ cpus = allowedCpus() } = {}) {
  const stop = new Int32Array(new SharedArrayBuffer(4));
  const gaps = [];
  const workers = cpus.map((cpu) => new Worker(fileURLToPath(import.meta.url), { workerData: { hostWitness: { cpu, stop } }, execArgv: [] }));
  const ready = await Promise.all(
    workers.map(
      (w) =>
        new Promise((resolve, reject) => {
          w.once("error", reject);
          w.on("message", (m) => (m.ready ? resolve(m) : gaps.push(m)));
        }),
    ),
  );
  const pinned = ready.filter((r) => r.pinned).length;
  return {
    gaps,
    cpus: pinned,
    realtime: pinned > 0 && ready.every((r) => r.realtime),
    async stop() {
      const exits = workers.map((w) => new Promise((resolve) => w.once("exit", resolve)));
      Atomics.store(stop, 0, 1);
      Atomics.notify(stop, 0);
      await Promise.all(exits);
    },
  };
}

/** Сколько миллисекунд отрезка {at, ms} хотя бы одно ядро стояло (пропуски разных ядер не складываются). */
export function stalledMs({ at, ms }, gaps) {
  const end = at + ms;
  const cuts = gaps.map((g) => [Math.max(at, g.at), Math.min(end, g.at + g.ms)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let upTo = -Infinity;
  for (const [a, b] of cuts) {
    if (b <= upTo) continue;
    total += b - Math.max(a, upTo);
    upTo = b;
  }
  return total;
}

if (!isMainThread && workerData?.hostWitness) watch(workerData.hostWitness);
