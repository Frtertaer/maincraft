/**
 * Пул воркеров для массовых прогонов эпизодов (обучение, валидация). Результаты возвращаются в порядке
 * заданий независимо от того, какой воркер и когда их закончил: прогоны детерминированы.
 * Сторож: эпизод дольше timeoutMs (зависание симулятора или контроллера) засчитывается как падение
 * {outcome: "crash", error: "timeout"}, воркер пересоздаётся.
 */
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { engineOf } from "./engines.js";

/** Коды фаз контроллера в замере тиков (r.tickPhases[i] — индекс в этом списке; последний — прочее). */
export const TIMING_PHASES = Object.freeze(["analyze", "verify", "goto", "build", "engage", "other"]);

export class EvalPool {
  /**
   * @param {object} [o]
   * @param {number} [o.size] число воркеров (по умолчанию — число ядер)
   * @param {"js"|"wasm"} [o.engine] движок тактики
   * @param {boolean} [o.timing] замер времени тиков (см. evalworker.js)
   * @param {boolean} [o.fresh] новый воркер на каждый эпизод: эпизод — первый бой свежего процесса после прогрева
   *   (как у живого бота), а не очередной в давно работающем
   * @param {number} [o.timeoutMs] предел времени эпизода, 0 — без предела
   */
  constructor({ size = availableParallelism(), engine = "js", timing = false, fresh = false, timeoutMs = 0 } = {}) {
    engineOf(engine); // незнакомый — ошибка здесь, а не в каждом воркере
    this.engine = engine;
    this.timing = timing;
    this.fresh = fresh;
    this.timeoutMs = timeoutMs;
    this.workers = new Set();
    this.idle = [];
    this.queue = [];
    this.pending = new Map(); // id → {task, worker, timer}
    this.nextId = 0;
    this.spawned = 0;
    this.closed = false;
    for (let i = 0; i < Math.max(1, size); i++) this.idle.push(this.spawn());
  }

  spawn() {
    const w = new Worker(new URL("./evalworker.js", import.meta.url), { workerData: { timing: this.timing, engine: this.engine } });
    this.spawned++;
    w.currentId = -1;
    w.on("message", (m) => this.done(w, m));
    w.on("error", (e) => this.fail(w, e));
    this.workers.add(w);
    return w;
  }

  /** @param {{seed:string, params?:object, tier?:string, difficulty?:string, maxTicks?:number}[]} jobs */
  run(jobs) {
    return Promise.all(
      jobs.map(
        (job) =>
          new Promise((resolve, reject) => {
            this.queue.push({ job, resolve, reject });
            this.pump();
          }),
      ),
    );
  }

  pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop();
      const task = this.queue.shift();
      const id = this.nextId++;
      const timer = this.timeoutMs > 0 ? setTimeout(() => this.expire(id), this.timeoutMs) : null;
      this.pending.set(id, { task, worker: w, timer });
      w.currentId = id;
      w.postMessage({ ...task.job, id });
    }
  }

  done(w, { id, r }) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    w.currentId = -1;
    if (this.fresh) {
      this.workers.delete(w);
      w.removeAllListeners("message");
      w.terminate();
      if (!this.closed) this.idle.push(this.spawn());
    } else this.idle.push(w);
    p.task.resolve(r);
    this.pump();
  }

  expire(id) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    const w = p.worker;
    this.workers.delete(w);
    w.removeAllListeners("message");
    w.terminate();
    p.task.resolve({ seed: p.task.job.seed, outcome: "crash", error: `timeout ${this.timeoutMs} ms` });
    if (!this.closed) {
      this.idle.push(this.spawn());
      this.pump();
    }
  }

  fail(w, e) {
    const p = this.pending.get(w.currentId);
    this.workers.delete(w);
    if (p) {
      this.pending.delete(w.currentId);
      if (p.timer) clearTimeout(p.timer);
      p.task.resolve({ seed: p.task.job.seed, outcome: "crash", error: `worker: ${String(e?.message ?? e)}` });
    }
    if (!this.closed) {
      this.idle.push(this.spawn());
      this.pump();
    }
  }

  close() {
    this.closed = true;
    for (const p of this.pending.values()) if (p.timer) clearTimeout(p.timer);
    return Promise.all([...this.workers].map((w) => w.terminate()));
  }
}
