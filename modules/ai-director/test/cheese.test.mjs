import { test } from "node:test";
import assert from "node:assert/strict";
import { AntiCheeseMatrix, CheeseDetector, TACTICS, TACTIC_COUNTERS, COUNTERS, counterCost, sampleBeta, enclosure, CHEESE_FORGET } from "../src/cheese.js";
import { Grid } from "../src/grid.js";
import { MOBS } from "../src/mobs.js";
import { Rng } from "../../core/src/rng.js";
import { makeArena } from "../sim/arenas.js";

test("Бета-сэмплирование: среднее и границы", () => {
  const rng = new Rng("beta");
  for (const [a, b] of [[2, 5], [1, 1], [0.5, 0.5], [30, 10]]) {
    let s = 0;
    const N = 20000;
    for (let k = 0; k < N; k++) {
      const x = sampleBeta(rng, a, b);
      assert.ok(x >= 0 && x <= 1);
      s += x;
    }
    assert.ok(Math.abs(s / N - a / (a + b)) < 0.01, `Beta(${a}, ${b}): ${s / N}`);
  }
});

test("Контрмеры: каждая состоит из известных видов, у каждого приёма свой список", () => {
  for (const c of Object.keys(COUNTERS)) {
    for (const k of COUNTERS[c].kinds) assert.ok(MOBS[k], `${c}: ${k}`);
    assert.ok(counterCost(c) > 0);
  }
  for (const t of TACTICS) {
    assert.ok(TACTIC_COUNTERS[t].length >= 5, t);
    for (const c of TACTIC_COUNTERS[t]) assert.ok(COUNTERS[c], `${t}: ${c}`);
  }
});

test("Матрица: Томпсон находит работающую контрмеру, учитывает доступность; без обучения апостериорные не меняются", () => {
  const m = new AntiCheeseMatrix();
  const rng = new Rng("ts");
  for (let k = 0; k < 10; k++) {
    for (const c of TACTIC_COUNTERS.pillar) m.update("pillar", c, c === "ranged_focus" ? 1 : 0);
  }
  let hits = 0;
  for (let k = 0; k < 300; k++) if (m.choose("pillar", rng) === "ranged_focus") hits++;
  assert.ok(hits / 300 > 0.95, `${hits}`);
  assert.equal(m.choose("pillar", rng, (c) => c === "potion"), "potion", "только доступные");
  assert.equal(m.choose("pillar", rng, () => false), null);
  assert.equal(m.ranking("pillar")[0].counter, "ranged_focus");
  // забывание: α + β не больше maxCount
  for (let k = 0; k < 100; k++) m.update("kite", "teleport", 1);
  const [a, b, n] = m.cell("kite", "teleport");
  assert.ok(Math.abs(a + b - 40) < 1e-9);
  assert.equal(n, 100);
  assert.ok(m.mean("kite", "teleport") > 0.97);
  // контрольная группа
  const c = new AntiCheeseMatrix({ learn: false });
  c.update("shield", "axe_disable", 1);
  assert.deepEqual(c.cell("shield", "axe_disable"), [1, 1, 1]);
  assert.equal(c.update("shield", "no_such", 1), false);
});

test("Матрица: детерминированный выбор от сида и перенос между сессиями через JSON", () => {
  const m = new AntiCheeseMatrix();
  m.update("moat_water", "teleport", 1);
  m.update("moat_water", "fast_units", 0);
  const pick = (mm) => {
    const r = new Rng("same");
    return Array.from({ length: 50 }, () => mm.choose("moat_water", r));
  };
  const json = JSON.parse(JSON.stringify(m.toJSON()));
  const back = AntiCheeseMatrix.fromJSON(json);
  assert.deepEqual(pick(back), pick(m));
  assert.deepEqual(back.toJSON(), m.toJSON());
  assert.equal(AntiCheeseMatrix.fromJSON(json, { learn: false }).learn, false);
  assert.throws(() => AntiCheeseMatrix.fromJSON({ version: 2 }));
  // повреждённые ячейки не принимаются
  json.cells.pillar.tower = [-1, 2, 0];
  assert.deepEqual(AntiCheeseMatrix.fromJSON(json).cell("pillar", "tower"), [1, 1, 0]);
});

/** Прогон детектора: n обновлений раз в 10 тиков с одной и той же разведкой. */
function feed(det, n, intelAt, nearest = Infinity, from = 10) {
  let active = null;
  for (let k = 0; k < n; k++) {
    const now = from + 10 * k;
    active = det.update(now, intelAt(now), nearest);
  }
  return active;
}

test("Детектор: столб — игрок на высоте ≥ 2 на поставленных блоках", () => {
  const g = new Grid(32, 32);
  const i = g.idx(16, 16);
  for (let k = 0; k < 3; k++) g.placeBlock(i);
  const det = new CheeseDetector(g);
  assert.equal(feed(det, 1, (t) => ({ x: 16.5, y: 3, z: 16.5, vx: 0, vz: 0, tick: t })), null, "гистерезис: одного наблюдения мало");
  assert.equal(feed(det, 2, (t) => ({ x: 16.5, y: 3, z: 16.5, vx: 0, vz: 0, tick: t }), Infinity, 20), "pillar");
  // естественная возвышенность — не столб
  const h = new Grid(32, 32);
  h.setTerrain(16, 16, 3);
  assert.equal(feed(new CheeseDetector(h), 5, (t) => ({ x: 16.5, y: 3, z: 16.5, vx: 0, vz: 0, tick: t })), null);
});

test("Детектор на аренах: ров с водой и с лавой, дверной проём хижины; в чистом поле приёма нет", () => {
  for (const [kind, want] of [["moat_water", "moat_water"], ["moat_lava", "moat_lava"], ["hut", "doorway"], ["field", null]]) {
    for (const seed of ["d1", "d2", "d3"]) {
      const a = makeArena(kind, seed);
      const det = new CheeseDetector(a.grid);
      const p = a.botStart;
      assert.equal(feed(det, 4, (t) => ({ x: p.x, y: 0, z: p.z, vx: 0, vz: 0, tick: t })), want, `${kind}/${seed}`);
    }
  }
  const hut = makeArena("hut", "d1");
  const e = enclosure(hut.grid, hut.grid.cellAt(hut.botStart.x, hut.botStart.z));
  assert.equal(e.exits, 1, "один выход — дверь");
  assert.equal(e.inner, 25, "комната 5×5");
  assert.equal(e.innerEscaped, false);
  assert.equal(e.escaped, true, "снаружи через дверь выход есть");
});

test("Детектор: кайт (дистанция, уход, стрельба) и щит; без свидетельств оценка медленно забывается", () => {
  const g = new Grid(64, 64);
  const det = new CheeseDetector(g);
  let active = null;
  for (let k = 0; k < 8; k++) {
    const now = 10 * (k + 1);
    det.noteShot(now - 3);
    active = det.update(now, { x: 10 + k, y: 0, z: 30, vx: 0.2, vz: 0, tick: now }, 9);
  }
  assert.equal(active, "kite");
  // разведки нет: старые наблюдения уходят из окна (100 тиков), дальше свидетельств нет — приём держится,
  // оценка падает ×0.98 за обновление
  const scores = [];
  for (let k = 0; k < 20; k++) {
    det.update(100 + 10 * k, null, Infinity);
    scores.push(det.scores.kite);
  }
  assert.equal(det.active, "kite");
  for (let k = 12; k < 20; k++) assert.ok(Math.abs(scores[k] / scores[k - 1] - CHEESE_FORGET) < 1e-9, `обновление ${k}`);
  // бойцы рядом и игрок с ними дерётся — свидетельство против: быстро гаснет
  for (let k = 0; k < 12; k++) det.update(300 + 10 * k, { x: 30, y: 0, z: 30, vx: 0, vz: 0, tick: 300 + 10 * k }, 1.5);
  assert.equal(det.active, null);
  const sh = new CheeseDetector(g);
  for (let k = 0; k < 4; k++) {
    sh.noteAttack(10 * k + 5, true);
    sh.update(10 * (k + 1), null, Infinity);
  }
  assert.equal(sh.active, "shield");
  // M16: удар — только после предупреждения, удары реже; щит узнаётся и по редким ударам (раз в 4 с)
  const rare = new CheeseDetector(g);
  for (let t = 10; t <= 400; t += 10) {
    if (t % 80 === 0) rare.noteAttack(t - 5, true);
    rare.update(t, null, Infinity);
  }
  assert.equal(rare.active, "shield", `оценка щита ${rare.scores.shield}`);
  assert.equal(new CheeseDetector(g, { attackWindow: 100 }).attackWindow, 100);
});
