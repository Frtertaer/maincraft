// Ожидание процессора по счётчику ядра (cpu-wait.js): разбор файла, отказ без учёта, и под MAINCRAFT_PERF —
// проверка на настоящем ядре: поток и «пожиратель» на одном CPU, ожидание объясняет замедление шага.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpuWaitReader } from "../src/cpu-wait.js";

const PERF = process.env.MAINCRAFT_PERF === "1";
const SCHEDSTAT = "/proc/thread-self/schedstat";

test("Счётчик ожидания: run_delay из schedstat в мс, повторное чтение с нуля; без учёта или без файла — null", () => {
  const dir = mkdtempSync(join(tmpdir(), "cpu-wait-"));
  try {
    const f = join(dir, "schedstat");
    writeFileSync(f, "123456 4567891 5\n");
    const r = cpuWaitReader(f);
    assert.ok(r);
    assert.equal(r.waitMs(), 4.567891);
    writeFileSync(f, "223456 9000000 7\n");
    assert.equal(r.waitMs(), 9, "каждое чтение — с нулевого смещения, свежие числа");
    r.close();
    assert.equal(r.waitMs(), null, "после close — null, без исключения");
    r.close();

    writeFileSync(f, "0 0 0\n");
    assert.equal(cpuWaitReader(f), null, "учёт в ядре выключен (0 запусков у работающего потока)");
    writeFileSync(f, "мусор\n");
    assert.equal(cpuWaitReader(f), null);
    assert.equal(cpuWaitReader(join(dir, "нет-такого")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Счётчик ожидания на этом ядре: не убывает, читается быстро", { skip: !existsSync(SCHEDSTAT) && "нет /proc/thread-self/schedstat (не Linux)" }, () => {
  const r = cpuWaitReader();
  if (!r) return; // ядро без CONFIG_SCHED_INFO: замер честно отсутствует
  try {
    let prev = r.waitMs();
    assert.ok(Number.isFinite(prev) && prev >= 0);
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) {
      const w = r.waitMs();
      assert.ok(w >= prev, `счётчик убыл: ${prev} → ${w}`);
      prev = w;
    }
    const perRead = (performance.now() - t0) / 2000;
    assert.ok(perRead < (PERF ? 0.05 : 0.5), `чтение ${perRead.toFixed(4)} мс`);
  } finally {
    r.close();
  }
});

/** Первый CPU, на котором процессу можно работать (Cpus_allowed_list). */
function firstCpu() {
  const m = readFileSync("/proc/self/status", "utf8").match(/^Cpus_allowed_list:\s*(\d+)/m);
  return m ? m[1] : "0";
}

// Шаг ~4–8 мс счёта дважды: один на CPU, затем рядом с бесконечным циклом на том же CPU. Wall растёт примерно вдвое,
// а wall − ожидание остаётся прежним: ожидание по счётчику ядра и есть то, на что ОС отдавала ядро другому.
const PROBE = (url) => `
import { cpuWaitReader } from ${JSON.stringify(url)};
const r = cpuWaitReader();
if (!r) { console.log(JSON.stringify({ none: true })); process.exit(0); }
const work = (n) => { let x = 0; for (let i = 0; i < n; i++) x += Math.sqrt(i + (x % 7)); return x; };
let n = 50000;
for (;;) { const t = performance.now(); work(n); if (performance.now() - t > 4) break; n *= 2; }
const steps = (k) => {
  const out = [];
  for (let i = 0; i < k; i++) {
    const w0 = r.waitMs(); const t0 = performance.now(); work(n); const t1 = performance.now(); const w1 = r.waitMs();
    out.push({ wall: t1 - t0, wait: w1 - w0 });
  }
  return out;
};
const alone = steps(30);
process.stdout.write("hog\\n");
await new Promise((res) => process.stdin.once("data", res));
const shared = steps(30);
console.log(JSON.stringify({ alone, shared }));
process.exit(0);
`;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const taskset = spawnSync("taskset", ["--version"], { stdio: "ignore" }).status === 0;

test(
  "Под нагрузкой на том же CPU: ожидание по счётчику объясняет замедление шага (wall − ожидание ≈ шаг в одиночку)",
  { skip: (!PERF && "замер времени — в npm run test:perf") || (!existsSync(SCHEDSTAT) && "не Linux") || (!taskset && "нет taskset"), timeout: 30_000 },
  async () => {
    const cpu = firstCpu();
    const url = new URL("../src/cpu-wait.js", import.meta.url).href;
    const probe = spawn("taskset", ["-c", cpu, process.execPath, "--input-type=module", "-e", PROBE(url)], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    let hog = null;
    try {
      const result = await new Promise((resolve, reject) => {
        probe.stdout.on("data", (b) => {
          out += b;
          if (!hog && out.includes("hog\n")) {
            hog = spawn("taskset", ["-c", cpu, process.execPath, "-e", "for(;;){}"], { stdio: "ignore" });
            setTimeout(() => probe.stdin.write("go\n"), 300);
          }
        });
        probe.on("error", reject);
        probe.on("exit", () => resolve(out.slice(out.indexOf("{"))));
      });
      const r = JSON.parse(result);
      if (r.none) return; // ядро без учёта ожидания
      const run = (xs) => xs.map((s) => s.wall - s.wait);
      const alone = median(run(r.alone));
      const sharedWall = median(r.shared.map((s) => s.wall));
      const sharedWait = median(r.shared.map((s) => s.wait));
      const sharedRun = median(run(r.shared));
      const info = JSON.stringify({ alone, sharedWall, sharedWait, sharedRun });
      assert.ok(sharedWall > alone * 1.4, `нагрузка на том же CPU была: ${info}`);
      assert.ok(sharedWait > alone * 0.3, `ожидание видно: ${info}`);
      assert.ok(sharedRun > alone * 0.7 && sharedRun < alone * 1.4, `wall − ожидание ≈ шаг в одиночку: ${info}`);
      if (process.env.DIRECTOR_TEST_VERBOSE) console.log("cpu-wait", info);
    } finally {
      hog?.kill("SIGKILL");
      probe.kill("SIGKILL");
    }
  },
);
