import { test } from "node:test";
import assert from "node:assert/strict";
import { AIDirector, DIRECTOR } from "../src/director.js";
import { BRAIN_ACTIONS, NEUTRAL_PERSONA } from "../src/brain.js";
import { BRAIN_ACTIONS as ENGINE_ACTIONS } from "../../character-engine/src/modulate.js";
import { AntiCheeseMatrix } from "../src/cheese.js";
import { MENACE } from "../src/menace.js";
import { World } from "../sim/world.js";
import { makeArena } from "../sim/arenas.js";
import { makePolicy, STRATEGIES } from "../sim/bot.js";
import { runSession, runScenario } from "../sim/hunter.js";

// Пороги времени: жёсткие — только в замере (npm run test:perf, по одному файлу, MAINCRAFT_PERF=1); в общем
// параллельном прогоне npm test — запас ×10, чтобы ловить поломку, а не соседей по ядрам (внешний критик, раунд 0).
const PERF = process.env.MAINCRAFT_PERF === "1";
const budget = (ms) => (PERF ? ms : ms * 10);

const strip = (r) => {
  const { tickMs, tickAt, engineMs, ...rest } = r;
  return JSON.stringify(rest);
};

test("Действия микро-мозга совпадают с множителями личности Системы A", () => {
  assert.deepEqual([...BRAIN_ACTIONS], [...ENGINE_ACTIONS]);
});

test("Сессия «Охотник против бота» детерминирована: тот же сид — тот же итог", () => {
  const a = runSession({ strategy: "pillar", seed: "unit", ticks: 1500 });
  const b = runSession({ strategy: "pillar", seed: "unit", ticks: 1500 });
  assert.equal(strip(a), strip(b));
  const c = runSession({ strategy: "pillar", seed: "unit2", ticks: 1500 });
  assert.notEqual(strip(a), strip(c));
});

test("Все стратегии бота играются; учёт урона сходится с миром; Директор выпускает и теряет мобов", () => {
  for (const strategy of STRATEGIES) {
    const r = runSession({ strategy, seed: "unit", ticks: 1200 });
    assert.equal(r.ticks, r.died ? r.deathTick : 1200, strategy);
    assert.ok(r.mobs.spawned > 0, strategy);
    assert.ok(r.dealt >= 0 && r.taken >= 0);
    assert.ok(Math.abs(r.efficiency - r.dealt / (1 + r.taken)) < 1e-3);
    const total = Object.values(r.director.actions).reduce((s, v) => s + v, 0);
    assert.ok(total > 0, `${strategy}: решения мозгов`);
    assert.ok(r.mobs.maxAlive <= DIRECTOR.maxAlive);
  }
});

test("Столб распознаётся, Директор выбирает контрмеру, собирает отряд и обновляет матрицу", () => {
  const r = runSession({ strategy: "pillar", seed: "unit", ticks: 3600 });
  assert.ok(r.director.cheese.pillar >= 1, "столб распознан");
  assert.ok(r.director.trials.length >= 1, "было испытание");
  const t = r.director.trials[0];
  assert.equal(t.tactic, "pillar");
  assert.ok(["wiped", "timeout", "abandoned"].includes(t.outcome));
  assert.ok(t.reward >= 0 && t.reward <= 1);
  assert.equal(r.matrix.trials, r.director.trials.length);
  const cell = r.matrix.cells.pillar[t.counter];
  assert.ok(cell[2] >= 1);
});

test("Контрольная группа: испытания идут, но апостериорные матрицы не меняются", () => {
  const r = runSession({ strategy: "moat_water", seed: "unit", ticks: 3600, learn: false });
  assert.ok(r.director.trials.length >= 1);
  for (const row of Object.values(r.matrix.cells)) for (const [a, b] of Object.values(row)) assert.deepEqual([a, b], [1, 1]);
});

test("Серия сессий переносит матрицу и немезид: обучение продолжается со вчерашнего места", () => {
  const s = runScenario({ strategy: "pillar", seed: "unit", sessions: 2, ticks: 2400 });
  assert.equal(s.sessions.length, 2);
  const trials = s.sessions.reduce((n, x) => n + x.director.trials.length, 0);
  assert.equal(s.matrix.trials, trials, "счётчик матрицы — по обеим сессиям");
});

/** Ручной прогон Директора с заданной личностью всех мобов. */
function drive(persona, { seed = "drive", ticks = 2400, strategy = "fight" } = {}) {
  const arena = makeArena("field", seed);
  const world = new World({ grid: arena.grid, seed, botStart: arena.botStart });
  const dir = new AIDirector({ seed, grid: arena.grid, spawn: (k, x, z, o) => world.spawn(k, x, z, o), personaOf: () => persona });
  const policy = makePolicy(strategy, world, arena.meta);
  for (let t = 1; t <= ticks && world.bot.alive; t++) {
    const view = world.view();
    view.hint = { x: Math.floor(world.bot.x / 16) * 16 + 8, z: Math.floor(world.bot.z / 16) * 16 + 8, hpFrac: world.bot.hp / 20 };
    const out = dir.tick(view);
    world.step(out.orders, policy.act());
  }
  return dir.actionCounts();
}

test("Личность (Система A) меняет поведение мозгов: трус отступает чаще, агрессор чаще атакует", () => {
  const coward = { ...NEUTRAL_PERSONA, weights: { ...NEUTRAL_PERSONA.weights, retreat: 1.6, hold: 1.4, attack: 0.5, chase: 0.5 }, retreatHp: 0.6, risk: 0.1 };
  const brute = { ...NEUTRAL_PERSONA, weights: { ...NEUTRAL_PERSONA.weights, retreat: 0.5, hold: 0.6, attack: 1.6, chase: 1.6 }, retreatHp: 0.1, risk: 0.9 };
  const share = (c, keys) => keys.reduce((s, k) => s + c[k], 0) / Object.values(c).reduce((s, v) => s + v, 0);
  const a = drive(coward);
  const b = drive(brute);
  assert.ok(share(a, ["retreat", "hold"]) > share(b, ["retreat", "hold"]) + 0.05, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  assert.ok(share(b, ["attack", "chase"]) > share(a, ["attack", "chase"]) + 0.05);
});

test("Сид личностей меняет итог Системы B только через веса Utility AI: без модуляции итог тот же", () => {
  // состояние Системы A (характеры немезид, черты в журнале мобов) от сида личностей зависит всегда — его не сравниваем
  const systemB = (r) => {
    const { personas, mobLog, tickMs, tickAt, engineMs, ...rest } = r;
    return JSON.stringify(rest);
  };
  const run = (personaSeed, modulate) => systemB(runSession({ strategy: "fight", seed: "unit", personaSeed, modulate, ticks: 2400 }));
  assert.equal(run("pa", false), run("pb", false));
  assert.notEqual(run("pa", true), run("pb", true));
  assert.equal(run("pa", true), run("pa", true));
});

test("Появление вне бюджета: лимит живых мобов, события между тиками уходят со следующим тиком", () => {
  const arena = makeArena("field", "fs");
  const world = new World({ grid: arena.grid, seed: "fs", botStart: arena.botStart });
  const dir = new AIDirector({ seed: "fs", grid: arena.grid, spawn: (k, x, z, o) => world.spawn(k, x, z, o), maxAlive: 5 });
  const view = world.view();
  view.hint = { x: 40, z: 40, hpFrac: 1 };
  dir.tick(view);
  let n = 0;
  for (let k = 0; k < 10; k++) if (dir.forceSpawn("zombie")) n++;
  assert.equal(n, 5);
  assert.throws(() => dir.forceSpawn("dragon"));
  world.step(new Map(), {});
  const out = dir.tick(world.view());
  assert.equal(out.events.filter((e) => e.type === "spawn").length, 5);
  assert.equal(out.orders.size, 5);
});

test("Журналы Директора не растут весь стрим: ушедшие мобы, испытания, фазы — последние записи, счётчики — полные", () => {
  const { grid } = makeArena("field", "long");
  const dir = new AIDirector({ seed: "long", grid, spawn: () => null });
  const gone = DIRECTOR.logKeep + 200;
  for (let id = 1; id <= gone; id++) {
    dir.register({ id, kind: "zombie", x: 1, y: 0, z: 1, hp: 20, maxHp: 20 }).counts[0] = 1;
    dir.syncMobs([]); // моб исчез из мира
  }
  assert.equal(dir.mobRecords().length, DIRECTOR.logKeep);
  assert.equal(dir.mobRecords().at(-1).id, gone, "остались последние");
  assert.equal(dir.stats.spawnedTotal, gone);
  assert.equal(dir.actionCounts()[BRAIN_ACTIONS[0]], gone, "решения ушедших считаются все, а не только из журнала");
  for (const left of [dir.brains, dir.brainList, dir.mobs, dir.squads.byMob, dir.nemesis.tracked]) assert.equal(left.size ?? left.length, 0);
  // испытания без единого бойца: каждое кончается сразу («wiped»)
  for (let k = 0; k < DIRECTOR.logKeep + 5; k++) {
    dir.trial = { tactic: "pillar", counter: "ranged_focus", start: k, units: new Set(), need: null, emptySince: -1, offSince: -1, engagedAt: -1, active: 0, damage: 0, left: 0, fell: false };
    dir.updateTrial(k);
  }
  assert.equal(dir.trials.length, DIRECTOR.logKeep);
  assert.equal(dir.trials.at(-1).start, DIRECTOR.logKeep + 4);
  // восемь часов смен фазы: игрок то при смерти, то здоров
  for (let sec = 0; sec < 8 * 3600; sec++) dir.menace.update(1, { hpFrac: sec % 40 < 5 ? 0.1 : 1, found: true });
  assert.equal(dir.menace.history.length, MENACE.historyKeep);
});

test("Тик Директора с 30 мобами укладывается в бюджет (проверка-дымок; точные замеры — в бенчмарке)", () => {
  runSession({ strategy: "kite", seed: "warm", stressMobs: 30, ticks: 600 });
  const r = runSession({ strategy: "kite", seed: "unit", stressMobs: 30, ticks: 1200, timing: true });
  assert.ok(r.mobs.meanAlive > 29);
  const t = r.tickMs.slice().sort((x, y) => x - y);
  const p99 = t[Math.floor(t.length * 0.99)];
  const mean = t.reduce((s, v) => s + v, 0) / t.length;
  assert.ok(mean < budget(1), `среднее ${mean.toFixed(3)} мс`);
  assert.ok(p99 < budget(5), `P99 ${p99.toFixed(3)} мс (цель < 2 мс проверяет бенчмарк без конкуренции за ядра)`);
});

test("Матрица может прийти извне (сохранённая между стримами)", () => {
  const m = new AntiCheeseMatrix();
  for (let k = 0; k < 20; k++) m.update("pillar", "ranged_focus", 1);
  const r = runSession({ strategy: "pillar", seed: "unit", ticks: 3600, matrix: m.toJSON() });
  const counters = r.director.trials.map((t) => t.counter);
  assert.ok(counters.length >= 1);
  assert.ok(counters.filter((c) => c === "ranged_focus").length >= Math.ceil(counters.length / 2), counters.join(","));
});
