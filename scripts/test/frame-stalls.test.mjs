/**
 * Разбор пауз кадра (scripts/bench/frame-stalls.mjs, host-witness.mjs): пауза хоста и пауза страницы — разные вещи,
 * и заново замеряется только окно, испорченное хостом.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseCpuList, stalledMs } from "../bench/host-witness.mjs";
import { describeStalls, explainStalls, frameProblems, steadyMeasure } from "../bench/frame-stalls.mjs";
import { printWarning } from "../../server-pack/scripts/checks.mjs";

test("parseCpuList: диапазоны и отдельные ядра", () => {
  assert.deepEqual(parseCpuList("0-3"), [0, 1, 2, 3]);
  assert.deepEqual(parseCpuList("0-1,4,6-7\n"), [0, 1, 4, 6, 7]);
  assert.deepEqual(parseCpuList("2"), [2]);
  assert.deepEqual(parseCpuList(""), []);
});

test("stalledMs: остановки разных ядер в одно время не складываются, лишнее за краями отрезка отрезано", () => {
  const span = { at: 100, ms: 80 }; // 100…180
  assert.equal(stalledMs(span, []), 0);
  assert.equal(stalledMs(span, [{ at: 200, ms: 50 }]), 0);
  assert.equal(stalledMs(span, [{ at: 90, ms: 30 }]), 20);
  assert.equal(stalledMs(span, [{ at: 110, ms: 40 }, { at: 120, ms: 40 }]), 50);
  assert.equal(stalledMs(span, [{ at: 110, ms: 40 }, { at: 115, ms: 10 }, { at: 160, ms: 100 }]), 60);
});

// Трасса: часы страницы 1000 мс — это 5 000 000 мкс трассы; главный поток 10:1, композитор 10:2.
const MAIN = { pid: 10, tid: 1 };
const COMPOSITOR = { pid: 10, tid: 2 };
const at = (pageMs) => 5_000_000 + (pageMs - 1000) * 1000;
const x = (thread, name, pageMs, ms, cpuMs) => ({ ...thread, ph: "X", cat: "t", name, ts: at(pageMs), dur: ms * 1000, tdur: cpuMs * 1000 });
const base = [
  { ...MAIN, ph: "M", name: "thread_name", args: { name: "CrRendererMain" } },
  { ...COMPOSITOR, ph: "M", name: "thread_name", args: { name: "Compositor" } },
  { ...MAIN, ph: "I", cat: "blink.user_timing", name: "overlay-bench", ts: at(1000), args: { startTime: 1000 } },
];
const freeze = { kind: "interval", at: 3000, ms: 83.2 };
const longTask = { at: 3005, ms: 85 };

test("пауза хоста: ядро стояло почти всю паузу, главный поток ждал", () => {
  const events = [...base, x(MAIN, "RunTask", 3005, 85, 5), x(MAIN, "Commit", 3006, 83, 4.4)];
  const r = explainStalls({ freezes: [freeze], longTasks: [longTask] }, { events, gaps: [{ cpu: 2, at: at(3007) / 1000, ms: 78 }] });
  assert.equal(r.allHost, true);
  assert.deepEqual(r.list.map((s) => [s.kind, s.host, s.atS]), [["interval", true, 2], ["task", true, 2]]);
  assert.match(r.list[0].text, /^фриз 83\.2 мс на 2 с: процессор хоста стоял 76\.2 мс \(ядра 2\); главный поток: задача 85 мс \(процессор 5\) — Commit 83 мс \(процессор 4\.4\)$/);
});

test("пауза страницы: процессор хоста не останавливался — виновата страница, и видно, чем она занята", () => {
  const events = [...base, x(MAIN, "RunTask", 3005, 85, 84), x(MAIN, "TimerFire", 3005, 84.5, 83), x(COMPOSITOR, "RunTask", 3000, 60, 2)];
  const r = explainStalls({ freezes: [freeze], longTasks: [longTask] }, { events, gaps: [] });
  assert.equal(r.allHost, false);
  assert.match(r.list[0].text, /процессор хоста не останавливался; главный поток: задача 85 мс \(процессор 84\) — TimerFire 84\.5 мс \(процессор 83\); Compositor: задача 60 мс/);
});

test("короткая остановка ядра не оправдывает долгую паузу", () => {
  const events = [...base, x(MAIN, "RunTask", 3005, 85, 60)];
  const r = explainStalls({ freezes: [freeze] }, { events, gaps: [{ cpu: 0, at: at(3010) / 1000, ms: 20 }] });
  assert.equal(r.list[0].host, false);
  assert.equal(r.allHost, false);
  // а чужая остановка в другое время — тем более
  assert.equal(explainStalls({ freezes: [freeze] }, { events, gaps: [{ cpu: 0, at: at(5000) / 1000, ms: 80 }] }).allHost, false);
});

test("одна пауза страницы среди пауз хоста — окно засчитывается как есть", () => {
  const gaps = [{ cpu: 1, at: at(3001) / 1000, ms: 80 }];
  const r = explainStalls({ freezes: [freeze, { kind: "work", at: 6000, ms: 50 }] }, { events: base, gaps });
  assert.deepEqual(r.list.map((s) => s.host), [true, false]);
  assert.equal(r.allHost, false);
});

test("без отметки страницы в трассе паузу не на что списать", () => {
  const r = explainStalls({ freezes: [freeze] }, { events: base.slice(0, 2), gaps: [{ cpu: 1, at: at(3001) / 1000, ms: 80 }] });
  assert.equal(r.allHost, false);
  assert.match(r.list[0].text, /нет отметки/);
  assert.equal(explainStalls({}, { events: base, gaps: [] }).allHost, false, "нет пауз — нечего и повторять");
});

test("steadyMeasure: заново — только окно, испорченное хостом; порог попыток не обойти", async () => {
  const stalls = (allHost) => ({ allHost, list: allHost ? [{ text: "ядро стояло" }] : [], gaps: [], cpus: 4, realtime: true });
  const ok = { scenario: "сцена", pass: true, timingOnly: true, stalls: stalls(false) };
  const host = { ...ok, pass: false, stalls: stalls(true) };
  const page = { ...ok, pass: false };
  const lost = { ...host, timingOnly: false }; // потерян донат: хост ни при чём
  const run = async (...results) => {
    const warnings = [];
    let n = 0;
    const r = await steadyMeasure("т", async () => results[n++], { warn: (_, text) => warnings.push(text) });
    return { pass: r.pass, windows: r.windows, spoiled: r.spoiled.length, measured: n, warnings: warnings.length };
  };
  assert.deepEqual(await run(ok), { pass: true, windows: 1, spoiled: 0, measured: 1, warnings: 0 });
  assert.deepEqual(await run(host, ok), { pass: true, windows: 2, spoiled: 1, measured: 2, warnings: 1 });
  assert.deepEqual(await run(host, page), { pass: false, windows: 2, spoiled: 1, measured: 2, warnings: 1 });
  assert.deepEqual(await run(page, ok), { pass: false, windows: 1, spoiled: 0, measured: 1, warnings: 0 });
  assert.deepEqual(await run(lost, ok), { pass: false, windows: 1, spoiled: 0, measured: 1, warnings: 0 });
  assert.deepEqual(await run(host, host, host, ok), { pass: false, windows: 3, spoiled: 2, measured: 3, warnings: 2 }, "хост испортил все окна — проверка красная");
});

test("frameProblems и describeStalls: нарушения порогов и причины одной строкой", () => {
  const result = { problems: ["P99 work 20 мс > 16.67 мс"], longTasks: { count: 2 }, frame: { fps: 55 } };
  assert.deepEqual(frameProblems(result), ["P99 work 20 мс > 16.67 мс", "long tasks: 2", "FPS 55.00 < 58"]);
  assert.deepEqual(frameProblems({ problems: [], longTasks: { count: 0 }, frame: { fps: 60 } }), []);
  const list = ["а", "б", "в", "г", "д"].map((text) => ({ text }));
  assert.equal(describeStalls({ list, gaps: [1], cpus: 4, realtime: true }), "а. б. в. И ещё пауз: 2 [сторож: ядер 4 (реальное время), остановок 1]");
  assert.equal(describeStalls({ list: [], gaps: [], cpus: 0, realtime: false }), "[сторожа хоста нет]");
});

test("printWarning: в GitHub Actions — ещё и аннотация", () => {
  const lines = [];
  printWarning("оверлей: 60 FPS", "окно 1\nиспорчено, 100 %", { env: { GITHUB_ACTIONS: "true" }, log: (l) => lines.push(l) });
  assert.deepEqual(lines, ["  внимание: окно 1\nиспорчено, 100 %", "::warning title=оверлей%3A 60 FPS::окно 1%0Aиспорчено, 100 %25"]);
  lines.length = 0;
  printWarning("т", "текст", { env: {}, log: (l) => lines.push(l) });
  assert.deepEqual(lines, ["  внимание: текст"]);
});

test("сторож хоста видит, что процессор стоял (процесс остановлен сигналом на 150 мс)", { skip: !existsSync("/proc/thread-self") && "нужен Linux" }, async () => {
  const module = fileURLToPath(new URL("../bench/host-witness.mjs", import.meta.url));
  const code = `
    const { startHostWitness } = await import(${JSON.stringify(module)});
    const w = await startHostWitness();
    console.log("готов");
    process.stdin.once("data", async () => { await w.stop(); console.log(JSON.stringify({ cpus: w.cpus, gaps: w.gaps })); process.exit(0); });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.setEncoding("utf8");
  const lines = [];
  const wait = (n) =>
    new Promise((resolve, reject) => {
      const check = () => lines.length >= n && resolve(lines[n - 1]);
      child.stdout.on("data", (d) => {
        out += d;
        lines.splice(0, lines.length, ...out.split("\n").slice(0, -1));
        check();
      });
      child.once("error", reject);
      check();
    });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(1);
  await sleep(100);
  child.kill("SIGSTOP");
  await sleep(150);
  child.kill("SIGCONT");
  await sleep(50);
  child.stdin.write("стоп\n");
  const { gaps } = JSON.parse(await wait(2));
  assert.ok(gaps.some((g) => g.ms >= 130), `пропуски: ${JSON.stringify(gaps)}`);
  assert.ok(gaps.every((g) => Number.isInteger(g.cpu) && g.at > 0));
});
