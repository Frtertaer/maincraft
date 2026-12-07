import { test } from "node:test";
import assert from "node:assert/strict";
import { Grid, flowField, stepAlong, costArray, moveCost, PROFILES, UNREACHABLE, SOLID, WATER, LAVA } from "../src/grid.js";

test("Линия видимости: открытое поле, стена в 2 блока, бойница на высоте [1, 2), край карты", () => {
  const g = new Grid(16, 16);
  assert.equal(g.los(2.5, 1.6, 2.5, 12.5, 1.6, 2.5), true);
  g.setStructure(7, 2, 2);
  assert.equal(g.los(2.5, 1.6, 2.5, 12.5, 1.6, 2.5), false, "стена в 2 блока закрывает взгляд с высоты глаз");
  assert.equal(g.los(2.5, 3.0, 2.5, 12.5, 3.0, 2.5), true, "над стеной видно");
  g.setStructure(7, 2, 3, { window: true });
  assert.equal(g.los(2.5, 1.5, 2.5, 12.5, 1.5, 2.5), true, "сквозь бойницу видно");
  assert.equal(g.los(2.5, 0.5, 2.5, 12.5, 0.5, 2.5), false, "ниже бойницы — стена");
  assert.equal(g.los(2.5, 2.5, 2.5, 12.5, 2.5, 2.5), false, "выше бойницы — стена");
  assert.equal(g.los(2.5, 1.6, 2.5, 20.5, 1.6, 2.5), false, "за краем карты");
  // наклонный луч проходит над столбом, если не опускается ниже его высоты
  const h = new Grid(16, 4);
  h.setTerrain(5, 1, 2);
  assert.equal(h.los(1.5, 4, 1.5, 9.5, 2.5, 1.5), true);
  assert.equal(h.los(1.5, 1.6, 1.5, 9.5, 1.6, 1.5), false);
});

test("Узкий проход: дверь в стене пропускает зомби, но не широкого паука; паук лезет через стену", () => {
  const g = new Grid(16, 16);
  for (let z = 0; z < 16; z++) if (z !== 8) g.setStructure(8, z, 3);
  const door = g.idx(8, 8);
  assert.equal(g.narrow(door), true);
  assert.equal(g.narrow(g.idx(4, 4)), false);
  assert.equal(moveCost(g, door, PROFILES.walker), 1);
  assert.equal(moveCost(g, door, PROFILES.climber), 0);
  const walk = flowField(g, [g.idx(12, 8)], PROFILES.walker);
  assert.equal(walk[g.idx(2, 8)], 100, "зомби идёт прямо через дверь: 10 клеток");
  assert.equal(walk[g.idx(8, 3)], UNREACHABLE, "в стену зомби не встаёт");
  const climb = flowField(g, [g.idx(12, 8)], PROFILES.climber);
  assert.notEqual(climb[g.idx(2, 8)], UNREACHABLE);
  assert.ok(climb[g.idx(2, 8)] > 100, "паук обходит дверь через стену — дороже (×3 за клетку стены)");
});

test("Поле расстояний: 10 за шаг по прямой, 14 по диагонали, без срезания углов", () => {
  const g = new Grid(8, 8);
  const f = flowField(g, [g.idx(0, 0)], PROFILES.walker);
  assert.equal(f[g.idx(3, 0)], 30);
  assert.equal(f[g.idx(3, 3)], 42);
  assert.equal(f[g.idx(4, 2)], 48);
  g.setTerrain(1, 0, SOLID);
  const f2 = flowField(g, [g.idx(0, 0)], PROFILES.walker);
  assert.equal(f2[g.idx(1, 1)], 20, "диагональ мимо угла скалы запрещена");
  assert.equal(f2[g.idx(1, 0)], UNREACHABLE);
});

test("Поле расстояний: вода дорога пешеходу (×4) и дёшева пловцу, эндермен её обходит, лава непроходима", () => {
  const g = new Grid(8, 1);
  g.setLiquid(3, 0, WATER);
  assert.equal(flowField(g, [g.idx(0, 0)], PROFILES.walker)[g.idx(5, 0)], 20 + 40 + 20);
  assert.equal(flowField(g, [g.idx(0, 0)], PROFILES.swimmer)[g.idx(5, 0)], 50);
  assert.equal(flowField(g, [g.idx(0, 0)], PROFILES.ender)[g.idx(5, 0)], UNREACHABLE);
  g.setLiquid(3, 0, LAVA);
  assert.equal(flowField(g, [g.idx(0, 0)], PROFILES.walker)[g.idx(5, 0)], UNREACHABLE);
  // ступень в 1 блок — пешеходу ×2, стена в 2 блока — только пауку (×3); коридор в 1 блок паук не пролезает
  const s = new Grid(6, 3);
  for (let z = 0; z < 3; z++) s.setTerrain(2, z, 1);
  assert.equal(flowField(s, [s.idx(0, 1)], PROFILES.walker)[s.idx(4, 1)], 10 + 20 + 10 + 10);
  for (let z = 0; z < 3; z++) s.setTerrain(2, z, 2);
  assert.equal(flowField(s, [s.idx(0, 1)], PROFILES.walker)[s.idx(4, 1)], UNREACHABLE);
  assert.equal(flowField(s, [s.idx(0, 1)], PROFILES.climber)[s.idx(4, 1)], 10 + 30 + 10 + 10);
  const corridor = new Grid(6, 1);
  assert.equal(flowField(corridor, [corridor.idx(0, 0)], PROFILES.climber)[corridor.idx(4, 0)], UNREACHABLE);
});

test("Кеш цен клеток обновляется со сменой версии карты; переиспользуемый массив даёт то же поле", () => {
  const g = new Grid(8, 8);
  assert.equal(costArray(g, PROFILES.walker)[g.idx(4, 4)], 1);
  g.setTerrain(4, 4, SOLID);
  assert.equal(costArray(g, PROFILES.walker)[g.idx(4, 4)], 0);
  const f1 = flowField(g, [g.idx(0, 0)], PROFILES.walker);
  const out = new Uint16Array(g.n).fill(7);
  const f2 = flowField(g, [g.idx(0, 0)], PROFILES.walker, out);
  assert.equal(f2, out);
  assert.deepEqual(Array.from(f2), Array.from(f1));
});

test("Шаг по полю ведёт к цели в обход стены и не заходит в скалу", () => {
  const g = new Grid(10, 10);
  for (let z = 0; z < 8; z++) g.setTerrain(5, z, SOLID);
  const goal = g.idx(8, 1);
  const f = flowField(g, [goal], PROFILES.walker);
  let x = 1.5;
  let z = 1.5;
  let steps = 0;
  while (g.cellAt(x, z) !== goal && steps < 300) {
    const s = stepAlong(g, f, x, z, PROFILES.walker);
    assert.ok(s, "тупика нет");
    x += s.x * 0.3;
    z += s.z * 0.3;
    assert.notEqual(g.h[g.cellAt(x, z)], SOLID);
    steps++;
  }
  assert.equal(g.cellAt(x, z), goal);
  assert.ok(steps > 40, "путь идёт в обход стены, а не напрямую");
});

test("Блоки: установка в жидкость засыпает её, ломаются только поставленные, взрыв сносит верх столба", () => {
  const g = new Grid(4, 4);
  const i = g.idx(1, 1);
  g.setLiquid(1, 1, WATER);
  assert.equal(g.placeBlock(i), true);
  assert.equal(g.liquid[i], 0, "мост: вода засыпана");
  assert.equal(g.h[i], 0);
  g.placeBlock(i);
  g.placeBlock(i);
  assert.equal(g.h[i], 2);
  assert.equal(g.breakable(i), 2);
  g.setTerrain(2, 2, SOLID);
  assert.equal(g.breakBlock(g.idx(2, 2)), false, "скалу не сломать");
  const j = g.idx(3, 3);
  g.setTerrain(3, 3, 1);
  g.placeBlock(j);
  g.placeBlock(j);
  assert.equal(g.breakable(j), 2);
  const v = g.version;
  assert.equal(g.clearStack(j), 2);
  assert.equal(g.h[j], 1, "местность остаётся");
  assert.ok(g.version > v);
});
