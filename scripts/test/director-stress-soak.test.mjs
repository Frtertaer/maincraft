// director-stress.mjs --soak (R1.h): сводка и пороги одного окна, утечки по памяти до и после. Живой прогон — ночью в CI
// (nightly.yml, задание soak); здесь те же функции на подставных данных, без Paper.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { THRESH, checkWindow, resultTable, windowStats } from "../../server-pack/scripts/director-stress.mjs";
import { SOAK, checkLeaks, fullGc, paperMemory, ringBytes } from "../../server-pack/scripts/soak.mjs";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../../server-pack/scripts/director-stress.mjs");

/** Собрать проверки прогона: имя → {ok, detail}. */
function collect(run) {
  const out = [];
  run((name, ok, detail) => out.push({ name, ok: Boolean(ok), detail }));
  return out;
}
const failed = (checks) => checks.filter((c) => !c.ok).map((c) => c.name);

/** Телеметрия плагина раз в секунду с момента from: tps тиков в секунду по mspt мс, alive мобов. */
const telemetry = (from, seconds, { tps = 20, mspt = 4, alive = 24 } = {}) =>
  Array.from({ length: seconds }, (_, i) => ({ at: from + (i + 1) * 1000, ts: from + (i + 1) * 1000, tick: Math.round(from / 50 + (i + 1) * tps), d: { msptLast: Array(tps).fill(mspt), director: alive, tps } }));

/** Состояние Директора (GET /api/v1/state → directorHost) в конце окна: за последнюю минуту — 1200 тиков. */
const director = { stepMs: { p50: 0.3, p99: 0.4, max: 0.9, n: 1200 }, stepRunMs: null, cpuWait: null, slowSteps: [], observeMs: null, loopMs: null, director: { alive: 24, stats: { spawned: 31 } } };

test("окно: сервер — только за это окно, прошлая минута в него не попадает; Директор — из его состояния", () => {
  const from = 1_000_000;
  const w = windowStats({
    telemetry: [...telemetry(from - 60_000, 60, { tps: 10, mspt: 90, alive: 3 }), ...telemetry(from, 60)],
    st: director,
    from,
    to: from + 60_000,
    seenBot: [23, 24, 24],
    hostAlive: [24],
  });
  assert.deepEqual([w.windowS, w.tps, w.mspt.p99, w.ticks.counted, w.alive.min], [60, 20, 4, 1200, 24]);
  assert.deepEqual([w.director.stepMs, w.spawned], [director.stepMs, 31]);
  assert.deepEqual(failed(collect((check) => checkWindow("лес, мин 2", w, check))), []);
});

test("пороги окна: каждый показатель проваливает только свою проверку, имя — с минутой", () => {
  const good = { windowS: 60, tps: 20, mspt: { p99: 6 }, alive: { median: 24, max: 27 }, botSees: { median: 24 }, director: { stepMs: { p99: 0.8, n: 1200 } } };
  const bad = [
    [{ tps: THRESH.tps - 0.1 }, /TPS/],
    [{ mspt: { p99: THRESH.msptP99 } }, /MSPT/],
    [{ alive: { median: THRESH.aliveMin - 1, max: 24 }, botSees: { median: THRESH.aliveMin - 1 } }, /живых мобов/],
    [{ botSees: { median: 20 } }, /бот видит/],
    [{ director: { stepMs: { p99: THRESH.stepP99, n: 1200 } } }, /шаг Системы B/],
    [{ director: { stepMs: { p99: 0.8, n: 300 } } }, /шаг Системы B/], // Директор почти не тикал
  ];
  for (const [change, name] of bad) {
    const names = failed(collect((check) => checkWindow("лес, мин 7", { ...good, ...change }, check)));
    assert.equal(names.length, 1, `${name}: ${names}`);
    assert.match(names[0], name);
    assert.match(names[0], /^лес, мин 7:/);
  }
});

/** Вывод jcmd GC.class_histogram. */
const histogram = (rows) => `4711:\n num     #instances         #bytes  class name (module)\n-------------------------------------------------------\n${rows.map(([cls, n, bytes], i) => `${String(i + 1).padStart(4)}:${String(n).padStart(14)}${String(bytes).padStart(15)}  ${cls}`).join("\n")}\nTotal       5000000      300000000\n`;

test("гистограмма Paper: объекты плагина без буферов моста, мобы без вложенных классов и трекера Вардена", () => {
  const m = paperMemory(
    histogram([
      ["[B (java.base@21.0.10)", 900_000, 200 * 2 ** 20],
      ["maincraft.bridge.hub.BridgeHub$Item", 2048, 81_920],
      ["maincraft.bridge.hub.BridgeHub$Pending", 256, 8192],
      ["maincraft.bridge.director.DirectorMob", 24, 2304],
      ["maincraft.bridge.hub.Entity", 25, 1600],
      ["net.minecraft.world.entity.monster.Zombie", 5, 9000],
      ["net.minecraft.world.entity.monster.Zombie$ZombieAttackTurtleEggGoal", 5, 200],
      ["net.minecraft.world.entity.monster.warden.WardenSpawnTracker", 1, 24],
      ["net.minecraft.world.entity.monster.warden.Warden", 1, 2000],
    ]),
  );
  assert.deepEqual(m.plugin, { objects: 49, kinds: { DirectorMob: 24, Entity: 25 } });
  assert.deepEqual(m.mobs, { objects: 6, kinds: { Zombie: 5, Warden: 1 } });
  assert.equal(m.liveMiB, 200.1);
  assert.equal(paperMemory("jcmd: spawn jcmd ENOENT"), null);
});

test("буферы resume: строка Latin-1 — байт на знак, с кириллицей — два; полная сборка убирает брошенное", async () => {
  const ring = (...texts) => ({ ring: texts.map((text) => ({ text })) });
  assert.equal(ringBytes(new Map([["world", ring("{}", "abc")], ["persona", ring("ой!")]])), 5 + 6);
  const ref = new WeakRef(((big) => big)({ data: new Array(1000).fill(0) }));
  await new Promise((r) => setImmediate(r)); // WeakRef держит объект до конца текущей задачи
  fullGc();
  assert.equal(ref.deref(), undefined);
});

test("утечки: здоровый прогон проходит; растущая куча, реестр, объекты плагина и мёртвые мобы — каждый своей проверкой", () => {
  const at = ({ heap = 50, buffers = 0.4, mobs = 24, brains = mobs, plugin = 205, paperMobs = mobs, paper = true } = {}) => ({
    service: { heapMiB: heap, buffersMiB: buffers, mobs: { proxies: mobs, brains, personas: mobs, nemesis: mobs } },
    paper: paper ? { liveMiB: 317, plugin: { objects: plugin, kinds: {} }, mobs: { objects: paperMobs, kinds: {} } } : null,
  });
  const run = (after) => failed(collect((check) => checkLeaks("лес", { before: at(), after: at(after), alive: { min: 20, median: 24, max: 24 } }, check)));
  // буферы заполнились за минуты: куча больше, но не утечка
  assert.deepEqual(run({ heap: 60, buffers: 9.8, plugin: 212, paperMobs: 26 }), []);
  const cases = [
    [{ heap: 50 + SOAK.heapMiB + 1 }, /куча без буферов/],
    [{ brains: 24 + SOAK.deadMobs + 1 }, /в реестрах только живые/],
    [{ plugin: 205 + SOAK.pluginObjects + 1 }, /объекты плагина/],
    [{ paperMobs: 24 + SOAK.deadMobs + 1 }, /мёртвые мобы/],
    [{ paper: false }, /гистограмма памяти снята/],
  ];
  for (const [after, name] of cases) {
    const names = run(after);
    assert.equal(names.length, 1, `${name}: ${names}`);
    assert.match(names[0], name);
  }
});

test("утечки у сервиса на Rust: память процесса", () => {
  const at = (rssMiB) => ({ service: { rssMiB, directorRssMiB: 90 }, paper: { liveMiB: 317, plugin: { objects: 205, kinds: {} }, mobs: { objects: 24, kinds: {} } } });
  const run = (rssMiB) => failed(collect((check) => checkLeaks("лес", { before: at(12), after: at(rssMiB), alive: { min: 20, median: 24, max: 24 } }, check)));
  assert.deepEqual(run(12 + SOAK.rustMiB), []);
  assert.match(run(13 + SOAK.rustMiB).join(), /^лес: show-сервис на Rust — память/);
});

test("итоговая таблица: у окон свои цифры, опоздание и реплики сцены — только в последней строке", () => {
  const w = (minute, tps) => ({ minute, tps, mspt: { p50: 2, p99: 6, max: 9 }, alive: { median: 24 }, botSees: { median: 23 }, director: { stepMs: { p99: 0.9 }, stepRunMs: { p99: 0.8 }, cpuWait: { steps: 1 }, loopMs: { p99: 1.2 } } });
  const whole = { lateMs: { p99: 3 } };
  const cells = (row) => row.split(/ {2,}/);
  const soak = resultTable([{ seed: 7, scene: "forest", windows: [w(1, 19.9), w(2, 20)], director: whole, overlay: { lines: 164 } }]).map(cells);
  assert.deepEqual(soak[1], ["7 forest, мин 1", "19.9", "2/6/9", "24", "23", "0.9", "0.8", "1", "1.2", "—", "—"]);
  assert.deepEqual(soak[2], ["7 forest, мин 2", "20", "2/6/9", "24", "23", "0.9", "0.8", "1", "1.2", "3", "164"]);
  const one = w(undefined, 20);
  const quick = resultTable([{ seed: 7, scene: "cave", ...one, director: { ...one.director, ...whole }, overlay: { lines: 18 } }]);
  assert.deepEqual(cells(quick[1]), ["7 cave", "20", "2/6/9", "24", "23", "0.9", "0.8", "1", "1.2", "3", "18"]);
  assert.deepEqual(cells(resultTable([{ seed: 7, scene: "water" }])[1]), ["7 water", ...Array(10).fill("—")], "сцена без замера: Директор не набрал мобов");
});

test("--soak: минуты — целое от 2 до 240, иначе код 2 до запуска сервера", () => {
  for (const args of [["--soak"], ["--soak", "1"], ["--soak", "2.5"], ["--soak", "241"], ["--soak", "--keep"]]) {
    const r = spawnSync(process.execPath, [SCRIPT, "--accept-eula", ...args], { encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /--soak <минут>: целое от 2 до 240/);
  }
});
