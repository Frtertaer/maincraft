/**
 * CPU и память процессов из /proc (Linux) для бенчмарков рядом с живым Paper (overlay-colocated.mjs).
 *
 * Группы процессов — корни с потомками: например, paper — JVM сервера, ffmpeg — кодировщик. Процесс самого
 * бенчмарка (Node: бот, драйвер Playwright) — своя группа; все прочие его потомки, не попавшие в группы, — группа
 * «остальные» (браузер Playwright запускается из этого же процесса).
 *
 * CPU — сумма utime + stime процессов группы за интервал между отсчётами, в процентах одного ядра (100 % — одно ядро
 * целиком). Процесс, которого не было в прошлом отсчёте, считается с момента, когда его увидели: его прошлое
 * время CPU в замер не попадает. Отсчёт с интервалом короче minIntervalMs для CPU не считается — короткий интервал
 * раздувает проценты.
 *
 * Память — RSS из /proc/PID/status и PSS из /proc/PID/smaps_rollup. У браузера много процессов с общими
 * страницами: сумма RSS считает их несколько раз, сумма PSS — по разу.
 */
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { percentile } from "../../modules/core/src/stats.js";

/** Доступ к /proc; в тестах подменяется. */
export const linuxProc = Object.freeze({
  pids: () => readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number),
  read: (path) => readFileSync(path, "utf8"),
});

let clkTck = null;
/** Тиков часов CPU в секунде (getconf CLK_TCK; на Linux почти всегда 100). */
export function clockTicks() {
  if (clkTck == null) {
    try {
      clkTck = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100;
    } catch {
      clkTck = 100;
    }
  }
  return clkTck;
}

/**
 * Строка /proc/PID/stat → {ppid, ticks}. Имя процесса в скобках может содержать пробелы и скобки, поэтому поля
 * считаются после последней «)»: state, ppid, …, utime (14-е поле stat), stime (15-е).
 */
export function parseStat(text) {
  const f = text.slice(text.lastIndexOf(")") + 2).trim().split(/\s+/);
  const ppid = Number(f[1]);
  const ticks = Number(f[11]) + Number(f[12]);
  return Number.isFinite(ppid) && Number.isFinite(ticks) ? { ppid, ticks } : null;
}

/** {ppid, ticks} процесса; null, если его уже нет. */
export function procStat(pid, proc = linuxProc) {
  try {
    return parseStat(proc.read(`/proc/${pid}/stat`));
  } catch {
    return null;
  }
}

/**
 * Процессоры машины из /proc/stat с её запуска, мс по всем ядрам вместе: busyMs — заняты, stolenMs — ядро было нужно,
 * но гипервизор отдал его соседним машинам. Разность двух отсчётов — за окно замера. null — не Linux.
 */
export function hostCpu(proc = linuxProc, clk = clockTicks()) {
  try {
    const f = /^cpu\s+(.+)$/m.exec(proc.read("/proc/stat"))[1].trim().split(/\s+/).map(Number);
    const [user, nice, system, , , irq, softirq, steal = 0] = f;
    const ms = (ticks) => (ticks * 1000) / clk;
    return { busyMs: ms(user + nice + system + irq + softirq), stolenMs: ms(steal) };
  } catch {
    return null;
  }
}

/** Все процессы: pid → ppid. */
export function processTable(proc = linuxProc) {
  const table = new Map();
  for (const pid of proc.pids()) {
    const st = procStat(pid, proc);
    if (st) table.set(pid, st.ppid);
  }
  return table;
}

/** Потомки root (без него самого) по таблице pid → ppid. */
export function descendants(root, table) {
  const kids = new Map();
  for (const [pid, ppid] of table) {
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const out = [];
  const stack = [...(kids.get(root) ?? [])];
  while (stack.length) {
    const p = stack.pop();
    out.push(p);
    stack.push(...(kids.get(p) ?? []));
  }
  return out;
}

/** Память процесса, КБ: {rss, pss}; поле null, если не прочиталось. */
export function memKb(pid, proc = linuxProc) {
  const field = (path, re) => {
    try {
      const v = Number(re.exec(proc.read(path))?.[1]);
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  };
  return { rss: field(`/proc/${pid}/status`, /^VmRSS:\s+(\d+)/m), pss: field(`/proc/${pid}/smaps_rollup`, /^Pss:\s+(\d+)/m) };
}

const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);

/**
 * Замер групп процессов по интервалам.
 *   groups() → {имя: [pid корней]} — вызывается на каждом отсчёте (процессы появляются и исчезают); процесс, общий
 *     для двух групп, считается в первой;
 *   self — процесс бенчмарка (группа selfName); его потомки вне групп — группа restName.
 */
export class ProcSampler {
  constructor(groups, { proc = linuxProc, clk = clockTicks(), now = () => performance.now(), self = process.pid, selfName = "node", restName = "rest", minIntervalMs = 250 } = {}) {
    this.groups = groups;
    this.proc = proc;
    this.clk = clk;
    this.now = now;
    this.self = self;
    this.selfName = selfName;
    this.restName = restName;
    this.minIntervalMs = minIntervalMs;
    this.last = new Map(); // pid → ticks в прошлом отсчёте
    this.at = null;
    this.cpu = {}; // группа → [% одного ядра]
    this.mem = {}; // группа → [{rssMb, pssMb, procs}]
  }

  /** Группа → pid всех её процессов сейчас. */
  resolve() {
    const table = processTable(this.proc);
    const taken = new Set([this.self]);
    const out = { [this.selfName]: table.has(this.self) ? [this.self] : [] };
    for (const [name, roots] of Object.entries(this.groups())) {
      out[name] = [];
      for (const p of roots.flatMap((r) => [r, ...descendants(r, table)])) {
        if (!table.has(p) || taken.has(p)) continue;
        taken.add(p);
        out[name].push(p);
      }
    }
    out[this.restName] = descendants(this.self, table).filter((p) => !taken.has(p));
    return out;
  }

  /** Начало окна: всё прошлое время CPU — в базу. */
  start() {
    this.cpu = {};
    this.mem = {};
    this.last.clear();
    this.at = this.now();
    for (const pids of Object.values(this.resolve())) for (const p of pids) this.last.set(p, procStat(p, this.proc)?.ticks ?? 0);
  }

  /**
   * Отсчёт: CPU каждой группы с прошлого отсчёта (если cpu), память (если mem). Если с прошлого отсчёта CPU прошло
   * меньше minIntervalMs, CPU не считается и база не сдвигается: это время войдёт в следующий отсчёт.
   */
  sample({ cpu = true, mem = false } = {}) {
    const groups = this.resolve();
    const now = this.now();
    const dtMs = now - this.at;
    if (cpu && dtMs < this.minIntervalMs) cpu = false;
    if (cpu) this.at = now;
    const seen = new Map();
    for (const [name, pids] of Object.entries(groups)) {
      if (cpu) {
        let ticks = 0;
        for (const p of pids) {
          const t = procStat(p, this.proc)?.ticks;
          if (t == null) continue;
          ticks += Math.max(0, t - (this.last.has(p) ? this.last.get(p) : t));
          seen.set(p, t);
        }
        (this.cpu[name] ??= []).push((ticks / this.clk / (dtMs / 1000)) * 100);
      }
      if (mem) {
        let rss = 0;
        let pss = 0;
        let pssOk = pids.length > 0;
        for (const p of pids) {
          const m = memKb(p, this.proc);
          rss += m.rss ?? 0;
          if (m.pss == null) pssOk = false;
          else pss += m.pss;
        }
        (this.mem[name] ??= []).push({ rssMb: Math.round(rss / 1024), pssMb: pssOk ? Math.round(pss / 1024) : null, procs: pids.length });
      }
    }
    if (cpu) this.last = seen; // ушедшие процессы забываются
  }

  /** Группа → {cpuPct {mean, p95, max}, rssMb, pssMb (максимум по отсчётам), procs}; пустые группы пропускаются. */
  summary() {
    const out = {};
    for (const name of new Set([...Object.keys(this.cpu), ...Object.keys(this.mem)])) {
      const xs = this.cpu[name] ?? [];
      const mem = this.mem[name] ?? [];
      const procs = mem.length ? Math.max(...mem.map((m) => m.procs)) : 0;
      if (name !== this.selfName && procs === 0 && xs.every((x) => x === 0)) continue;
      out[name] = {
        cpuPct: xs.length ? { mean: r1(xs.reduce((a, b) => a + b, 0) / xs.length), p95: r1(percentile(xs, 95)), max: r1(Math.max(...xs)), n: xs.length } : null,
        rssMb: mem.length ? Math.max(...mem.map((m) => m.rssMb)) : null,
        pssMb: mem.length && mem.every((m) => m.pssMb != null) ? Math.max(...mem.map((m) => m.pssMb)) : null,
        procs,
      };
    }
    return out;
  }
}
