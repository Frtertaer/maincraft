// Замер CPU и памяти процессов из /proc для overlay-colocated.mjs: разбор stat, дерево процессов, группы,
// проценты CPU за интервал, PSS/RSS. Основное — на поддельном /proc (детерминированно), плюс проверка на настоящем.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { parseStat, descendants, processTable, memKb, hostCpu, ProcSampler, linuxProc } from "../../server-pack/scripts/proc-sampler.mjs";

/** Строка /proc/PID/stat: имя, ppid, utime, stime (остальные поля — нули). */
function statLine(pid, name, ppid, utime, stime) {
  const f = ["S", ppid, ...Array(9).fill(0), utime, stime, ...Array(30).fill(0)];
  return `${pid} (${name}) ${f.join(" ")}\n`;
}

/** Поддельный /proc: procs — pid → {name, ppid, utime, stime, rssKb, pssKb?}. */
function fakeProc(procs) {
  return {
    pids: () => [...procs.keys()],
    read(path) {
      const m = /^\/proc\/(\d+)\/(stat|status|smaps_rollup)$/.exec(path);
      const p = m && procs.get(Number(m[1]));
      if (!p) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (m[2] === "stat") return statLine(m[1], p.name, p.ppid, p.utime, p.stime);
      if (m[2] === "status") return `Name:\t${p.name}\nVmRSS:\t${p.rssKb} kB\n`;
      if (p.pssKb == null) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return `Rss: ${p.rssKb} kB\nPss: ${p.pssKb} kB\n`;
    },
  };
}

test("parseStat: имя со скобками и пробелами, ppid и utime + stime", () => {
  assert.deepEqual(parseStat(statLine(42, "Web Content (x) y", 7, 120, 30)), { ppid: 7, ticks: 150 });
  assert.deepEqual(parseStat(statLine(9, "java", 1, 0, 0)), { ppid: 1, ticks: 0 });
  assert.equal(parseStat("42 (broken) S"), null);
});

test("hostCpu: занято и отдано гипервизором по всем ядрам; простой и ожидание диска — не работа; нет /proc — null", () => {
  const stat = "cpu  100 5 20 9000 300 0 5 70 0 0\ncpu0 50 5 10 4500 150 0 5 35 0 0\nintr 1\n";
  assert.deepEqual(hostCpu({ read: () => stat }, 100), { busyMs: 1300, stolenMs: 700 });
  assert.deepEqual(hostCpu({ read: () => "cpu 1 0 1 10 0 0 0\n" }, 100), { busyMs: 20, stolenMs: 0 }, "старое ядро без steal");
  const none = () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };
  assert.equal(hostCpu({ read: none }, 100), null);
});

test("descendants: всё поддерево без самого корня", () => {
  const table = new Map([
    [1, 0],
    [10, 1],
    [11, 10],
    [12, 11],
    [13, 10],
    [20, 1],
  ]);
  assert.deepEqual(descendants(10, table).sort((a, b) => a - b), [11, 12, 13]);
  assert.deepEqual(descendants(20, table), []);
  assert.deepEqual(descendants(99, table), []);
});

test("memKb: RSS и PSS; PSS null, если smaps_rollup не читается", () => {
  const proc = fakeProc(
    new Map([
      [5, { name: "a", ppid: 1, utime: 0, stime: 0, rssKb: 2048, pssKb: 1024 }],
      [6, { name: "b", ppid: 1, utime: 0, stime: 0, rssKb: 4096, pssKb: null }],
    ]),
  );
  assert.deepEqual(memKb(5, proc), { rss: 2048, pss: 1024 });
  assert.deepEqual(memKb(6, proc), { rss: 4096, pss: null });
  assert.deepEqual(memKb(7, proc), { rss: null, pss: null });
});

test("ProcSampler: группы, CPU за интервал, новые и ушедшие процессы, память", () => {
  // 100 — бенчмарк (Node); 200 — JVM сервера с потоком-процессом 201; 300 — кодировщик; 400–402 — браузер
  const procs = new Map([
    [1, { name: "init", ppid: 0, utime: 0, stime: 0, rssKb: 0, pssKb: 0 }],
    [100, { name: "node", ppid: 1, utime: 1000, stime: 0, rssKb: 200 * 1024, pssKb: 190 * 1024 }],
    [200, { name: "java", ppid: 100, utime: 5000, stime: 0, rssKb: 1600 * 1024, pssKb: 1600 * 1024 }],
    [201, { name: "java helper", ppid: 200, utime: 10, stime: 0, rssKb: 10 * 1024, pssKb: 10 * 1024 }],
    [300, { name: "ffmpeg", ppid: 100, utime: 0, stime: 0, rssKb: 100 * 1024, pssKb: 100 * 1024 }],
    [400, { name: "chrome-headless", ppid: 100, utime: 50, stime: 0, rssKb: 100 * 1024, pssKb: 60 * 1024 }],
    [401, { name: "chrome-headless", ppid: 400, utime: 50, stime: 0, rssKb: 200 * 1024, pssKb: 120 * 1024 }],
    [500, { name: "elsewhere", ppid: 1, utime: 9999, stime: 0, rssKb: 1, pssKb: 1 }],
  ]);
  let t = 0;
  const s = new ProcSampler(() => ({ paper: [200], ffmpeg: [300] }), { proc: fakeProc(procs), clk: 100, now: () => t, self: 100, restName: "chromium" });
  assert.deepEqual(s.resolve(), { node: [100], paper: [200, 201], ffmpeg: [300], chromium: [400, 401] });
  s.start();

  // 1 с: Paper +50 тиков (полядра), поток-процесс +10, браузер +100, кодировщик +150; появился процесс браузера 402
  // с уже накопленным временем 500 тиков — оно не в замере
  t = 1000;
  procs.get(200).utime += 50;
  procs.get(201).stime += 10;
  procs.get(400).utime += 40;
  procs.get(401).utime += 60;
  procs.get(300).utime += 150;
  procs.set(402, { name: "chrome-headless", ppid: 400, utime: 500, stime: 0, rssKb: 50 * 1024, pssKb: 20 * 1024 });
  s.sample({ mem: true });

  // 2 с: процесс 401 завершился; 402 работал 30 тиков; Paper +40
  t = 2000;
  procs.delete(401);
  procs.get(402).utime += 30;
  procs.get(200).utime += 40;
  s.sample();

  // 2.1 с: слишком короткий интервал — CPU не считается, база не сдвигается; память — считается
  t = 2100;
  procs.get(200).utime += 10;
  s.sample({ mem: true });
  // 3.1 с: интервал 1.1 с от прошлого засчитанного отсчёта, в нём и 10 тиков из пропущенного
  t = 3100;
  procs.get(200).utime += 45;
  s.sample({ cpu: false, mem: true }); // только память: CPU не трогает
  s.sample();

  const sum = s.summary();
  assert.deepEqual(Object.keys(sum).sort(), ["chromium", "ffmpeg", "node", "paper"]);
  assert.equal(sum.paper.cpuPct.n, 3);
  assert.equal(sum.paper.cpuPct.max, 60); // 60 тиков за 1 с: первая секунда — 50 + 10 потока-процесса
  assert.equal(sum.paper.cpuPct.mean, Math.round(((60 + 40 + 55 / 1.1) / 3) * 10) / 10);
  assert.equal(sum.chromium.cpuPct.max, 100); // 40 + 60, без 500 тиков прошлого у нового процесса
  assert.equal(sum.ffmpeg.cpuPct.max, 150); // полтора ядра
  assert.equal(sum.node.cpuPct.max, 0);
  // память: максимум по отсчётам; у браузера PSS меньше суммы RSS (общие страницы)
  assert.equal(sum.paper.rssMb, 1610);
  assert.equal(sum.chromium.rssMb, 350);
  assert.equal(sum.chromium.pssMb, 200);
  assert.equal(sum.chromium.procs, 3);
  assert.equal(sum.node.rssMb, 200);
  assert.ok(!("elsewhere" in sum));
});

test("ProcSampler: процесс из двух групп считается в первой, повторы корней — один раз", () => {
  // сервис 200 на Rust, его Директор на Node 201 с помощником 202
  const row = (ppid) => ({ name: "p", ppid, utime: 0, stime: 0, rssKb: 1024, pssKb: 1024 });
  const procs = new Map([[100, row(1)], [200, row(100)], [201, row(200)], [202, row(201)]]);
  const s = new ProcSampler(() => ({ director: [201, 202], service: [200] }), { proc: fakeProc(procs), clk: 100, now: () => 0, self: 100 });
  assert.deepEqual(s.resolve(), { node: [100], director: [201, 202], service: [200], rest: [] });
});

test("ProcSampler: группа без процессов в отчёт не попадает, PSS null, если хоть один не читается", () => {
  const procs = new Map([
    [100, { name: "node", ppid: 1, utime: 0, stime: 0, rssKb: 1024, pssKb: null }],
    [200, { name: "java", ppid: 100, utime: 0, stime: 0, rssKb: 2048, pssKb: 2048 }],
  ]);
  let t = 0;
  const s = new ProcSampler(() => ({ paper: [200], ffmpeg: [] }), { proc: fakeProc(procs), clk: 100, now: () => t, self: 100, restName: "chromium" });
  s.start();
  t = 1000;
  s.sample({ mem: true });
  const sum = s.summary();
  assert.deepEqual(Object.keys(sum).sort(), ["node", "paper"]);
  assert.equal(sum.node.pssMb, null);
  assert.equal(sum.paper.pssMb, 2);
});

test("настоящий /proc: этот процесс и его дочерний процесс видны в дереве", { skip: process.platform !== "linux" }, async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { stdio: "ignore" });
  try {
    await new Promise((r) => child.once("spawn", r));
    const table = processTable(linuxProc);
    assert.equal(table.get(process.pid), process.ppid);
    assert.ok(descendants(process.pid, table).includes(child.pid));
    const s = new ProcSampler(() => ({ kid: [child.pid] }), { restName: "other" });
    assert.deepEqual(s.resolve().kid, [child.pid]);
    const m = memKb(process.pid);
    assert.ok(m.rss > 1024, `RSS ${m.rss} КБ`);
  } finally {
    child.kill();
  }
});
