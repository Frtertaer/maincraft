import { test } from "node:test";
import assert from "node:assert/strict";
import { Episode, runEpisode } from "../src/sim.js";
import { ANALYSIS_BUDGET, DEFAULT_PARAMS, PARAM_SPACE, WardenController } from "../src/controller.js";
import { ENGINE_NAMES, engineOf } from "../src/engines.js";
import { warmup } from "../src/warmup.js";
import { episodeScore } from "../src/learn.js";

/** Тест на каждом движке; play(seed) — бой под его управлением. */
function onEachEngine(name, run) {
  for (const engine of ENGINE_NAMES) {
    const { Controller } = engineOf(engine);
    test(`${engine}: ${name}`, () => run((seed) => runEpisode({ seed, makeController: (first) => new Controller(first) })));
  }
}

test("Параметры по умолчанию лежат в своих диапазонах", () => {
  for (const [k, [lo, hi, def]] of Object.entries(PARAM_SPACE)) {
    assert.ok(lo <= def && def <= hi, k);
    assert.equal(DEFAULT_PARAMS[k], def);
  }
});

onEachEngine("Контроллер побеждает на фиксированных сидах, прогон детерминирован", (play) => {
  for (const seed of ["p0", "p1"]) {
    const a = play(seed);
    const b = play(seed);
    assert.equal(a.outcome, "win", `${seed}: ${a.outcome}`);
    assert.equal(a.wardenHp <= 0, true);
    assert.deepEqual(a, b);
  }
});

test("Анализ арены: за тик не больше ANALYSIS_BUDGET + одна порция; анализ и проверка столбов ≤ 80 тиков", () => {
  for (const seed of ["p2", "b106", "dy3083", "dy2722"]) {
    const ep = new Episode({ seed });
    const ctl = new WardenController(ep.observe(), {});
    let ticks = 0;
    while (ctl.phase === "analyze" || ctl.phase === "verify") {
      const was = ctl.phase;
      ep.step(ctl.tick(ep.observe()) ?? {});
      ticks++;
      if (was === "analyze") assert.ok(ctl.sa.lastUsed < ANALYSIS_BUDGET + 200, `used ${ctl.sa.lastUsed}`);
    }
    assert.ok(ticks <= 80, `${seed}: ticks ${ticks}`);
    assert.ok(ctl.plan && ["pillar", "tunnel", "spot"].includes(ctl.plan.type));
  }
});

test("Анализ считает блоки, которые есть у бота сейчас, а не в начале боя", () => {
  const { me, ...rest } = new Episode({ seed: "dev0" }).observe();
  const withBlocks = { ...rest, me };
  const without = { ...rest, me: { ...me, inv: { ...me.inv, wool: 0, cobbled_deepslate: 0, deepslate_bricks: 0 } } };
  /** Сколько найдено столбов, если в начале видно first, а потом — later. */
  const pillars = (first, later) => {
    const ctl = new WardenController(first);
    while (ctl.phase === "analyze") ctl.tick(later);
    return ctl.sa.candidates.filter((c) => c.type === "pillar").length;
  };
  assert.ok(pillars(withBlocks, withBlocks) > 0);
  assert.equal(pillars(without, withBlocks), pillars(withBlocks, withBlocks), "блоки появились");
  assert.equal(pillars(withBlocks, without), 0, "блоки кончились");
});

test("Столб выбирается только с выстрелом по клеткам, где остановится Варден (b106: стена у основания)", () => {
  const ep = new Episode({ seed: "b106" });
  const ctl = new WardenController(ep.observe(), {});
  while (ctl.phase === "analyze" || ctl.phase === "verify") ep.step(ctl.tick(ep.observe()) ?? {});
  const c = ctl.plan;
  assert.ok(ctl.events.rejected > 0, "первый по оценке столб отклонён");
  if (c.type === "pillar") {
    const nodes = ctl.restNodes(c);
    assert.ok(nodes.length > 0);
    for (const n of nodes) assert.ok([0, 1, 2].some((k) => ctl.shootableFrom(c, n, k)), `клетка ${ctl.sa.wNav.coords(n)}`);
  }
});

test("Прогрев JIT: заданное число тиков на служебном сиде", () => {
  const r = warmup({ episodes: 1, maxTicks: 60 });
  assert.equal(r.episodes, 1);
  assert.equal(r.ticks, 60);
});

test("Проверка столба учитывает локальные минимумы пути Вардена (dy3083: карман под крышей у основания)", () => {
  const ep = new Episode({ seed: "dy3083" });
  const ctl = new WardenController(ep.observe(), {});
  while (ctl.phase === "analyze") ep.step(ctl.tick(ep.observe()) ?? {});
  const c = ctl.sa.candidates.find((x) => x.type === "pillar" && x.x === 35 && x.z === 42 && x.N === 24);
  assert.ok(c, "кандидат-столб у здания есть");
  const shootable = (n) => [0, 1, 2].some((k) => ctl.shootableFrom(c, n, k));
  const glob = ctl.restNodes(c);
  assert.ok(glob.length > 0 && glob.every(shootable), "по глобально ближайшим клеткам выстрел есть: прежняя проверка столб пропускала");
  const V = { nodes: [...glob], starts: ctl.descentStarts(c, ep.observe()), si: 0, cur: -1, it: 0 };
  while (V.si < V.starts.length) ctl.descentStep(c, V);
  const pocket = V.nodes.filter((n) => !glob.includes(n) && !shootable(n));
  assert.ok(pocket.length > 0, "спуск частичным A* находит клетку под крышей без выстрела");
  while (!ep.outcome) ep.step(ctl.tick(ep.observe()) ?? {});
  assert.equal(ep.outcome, "win");
  assert.ok(ctl.events.rejected > 0);
  assert.ok(!(ctl.plan.type === "pillar" && ctl.plan.x === 35 && ctl.plan.z === 42), "этот столб не выбран");
});

onEachEngine("Редкие ситуации из dev-прогонов: застрявший Варден, Варден далеко, стена у конца подманивания, бросок с бега, тоннель без створа", (play) => {
  const cases = [
    ["dev116", (e) => e.advances >= 1], // тоннель: подход к устью, пока Варден стоит (дуга стрелы задевала потолок)
    ["dev71", (e) => e.lineRejected >= 1 && e.type === "tunnel"], // ленивый створ: первый тоннель без створа уступил место
    ["dx472", (e) => e.arrowCalls >= 1], // столб: Варден ушёл за 40+ блоков, снежок не долетает — подзыв стрелой
    ["dx477", (e) => e.lureExtends >= 1], // тоннель: с конца пути подманивания подозвать нельзя — путь продлён
    ["dy599", (e) => e.trips >= 1 && e.refreshes >= 1], // T0: вылазка за таймером закапывания, бросок с бега
  ];
  for (const [seed, used] of cases) {
    const r = play(seed);
    assert.equal(r.outcome, "win", `${seed}: ${r.outcome}`);
    assert.ok(used(r.plan), `${seed}: ${JSON.stringify(r.plan)}`);
  }
});

onEachEngine("Сводка эпизода: счётчики — числа, разбивки сходятся с суммами, инвентарь сохраняется, оценка конечна", (play) => {
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const plans = new Set();
  // dev0: T0 столб (шерсть, стрелы без бесконечности, снежок); dev2: T0 тоннель (добыча при копании)
  for (const seed of ["dev0", "dev2"]) {
    const r = play(seed);
    plans.add(r.plan.type);
    for (const k of ["damageTaken", "blocksPlaced", "blocksBroken", "eaten", "arrowsShot", "snowballs", "totemsUsed"]) assert.equal(typeof r[k], "number", `${seed}.${k}`);
    assert.equal(r.damageTaken, sum(r.damageBySource));
    assert.equal(r.blocksPlaced, sum(r.blocksPlacedByItem));
    assert.equal(r.eaten, sum(r.eatenByItem));
    assert.ok(sum(r.minedByItem) <= r.blocksBroken);
    assert.equal(r.tier, "T0");
    assert.equal(r.itemsUsed.arrow ?? 0, r.arrowsShot, `${seed}: стрела на выстрел`);
    assert.equal(r.itemsUsed.snowball ?? 0, r.snowballs, `${seed}: снежок на бросок`);
    for (const k of Object.keys(r.blocksPlacedByItem)) {
      const net = (r.itemsUsed[k] ?? 0) - (r.itemsGained[k] ?? 0);
      assert.equal(net, r.blocksPlacedByItem[k] - (r.minedByItem[k] ?? 0), `${seed}: баланс ${k}`);
    }
    for (const v of [...Object.values(r.itemsUsed), ...Object.values(r.itemsGained)]) assert.ok(v > 0);
    assert.ok(Number.isFinite(episodeScore(r)), `${seed}: оценка ${episodeScore(r)}`);
  }
  assert.deepEqual([...plans].sort(), ["pillar", "tunnel"]);
});
