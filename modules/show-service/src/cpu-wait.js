/**
 * Сколько поток ждал процессор (Linux): /proc/thread-self/schedstat — «время на CPU, время в очереди к CPU,
 * число запусков на CPU», в наносекундах (ядро с CONFIG_SCHED_INFO).
 *
 * Время в очереди (run_delay) ядро прибавляет точно, когда поток снова получает процессор. Время на CPU отсюда не
 * годится, как и process.threadCpuUsage (getrusage RUSAGE_THREAD): у работающего потока ядро обновляет его только
 * по тику таймера (раз в 4 мс при HZ=250) и при переключении. Короткий шаг в 0.3–0.9 мс чаще всего получал бы 0.
 *
 * Шаг за [t1, t2]: wait = run_delay(t2) − run_delay(t1) — сколько поток стоял в очереди, пока ОС отдавала ядро
 * другим (Paper, бот, кодировщик). wall − wait — время шага без этого ожидания.
 *
 * Файл открывается один раз из вызывающего потока (thread-self разрешается при открытии) и читается pread с
 * нулевого смещения. Нет файла, другое ОС или учёт выключен (у работающего потока 0 запусков) — reader null.
 */
import { closeSync, openSync, readSync } from "node:fs";

const PATH = "/proc/thread-self/schedstat";

/** @returns {{ waitMs(): number, close(): void } | null} */
export function cpuWaitReader(path = PATH) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  const buf = Buffer.alloc(96);
  const fields = () => {
    const n = readSync(fd, buf, 0, buf.length, 0);
    const parts = buf.toString("latin1", 0, n).trim().split(/\s+/);
    return parts.length >= 3 ? parts.map(Number) : null;
  };
  let first;
  try {
    first = fields();
  } catch {
    first = null;
  }
  if (!first || !first.every(Number.isFinite) || first[2] < 1) {
    closeSync(fd);
    return null;
  }
  let open = true;
  return {
    /** Сколько поток всего ждал процессор с начала жизни, мс (дроби — от наносекунд); не прочиталось — null. */
    waitMs: () => {
      if (!open) return null;
      try {
        const f = fields();
        return f && Number.isFinite(f[1]) ? f[1] / 1e6 : null;
      } catch {
        return null;
      }
    },
    close: () => {
      if (open) closeSync(fd);
      open = false;
    },
  };
}
