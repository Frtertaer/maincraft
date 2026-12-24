// Площадка привычек из director-alien.mjs на карте Директора. После ветки check_hideouts стример сидит в углу чулана
// за хижиной, и проверка ждёт, что охотник дойдёт до места из памяти — угла хижины, — а не найдёт стримера по пути. Так
// было в CI на c097151: стример стоял невидимым за хижиной в открытом поле, охотник с севера его замечал и шёл в бой.
// Здесь та же раскладка (команды fill по порядку) переводится в столбы 2.5D, как их видит Директор (стены — SOLID),
// и проверяется: угол чулана виден только из зоны без взгляда, куда поиск не ведёт; угол хижины — вне зоны и в круге
// любого района Директора вокруг стримера; чулан связан с площадкой (срез рельефа идёт обходом от ног стримера:
// глухой чулан сделал бы стенами всё остальное). Без чулана тот же угол виден снаружи — проверка не пустая.
import { test } from "node:test";
import assert from "node:assert/strict";
import { habitsLayout } from "../../server-pack/scripts/director-alien.mjs";
import { Grid, SOLID, WATER } from "../../modules/ai-director/src/grid.js";
import { ALIEN } from "../../modules/ai-director/src/alien.js";
import { HABIT } from "../../modules/ai-director/src/habits.js";

const AT = { x: 1, y: 67, z: 1 }; // точка стримера, как в живом прогоне (сид 20261212)
const R = 16; // площадка — 33 × 33 вокруг точки
const PASSABLE = new Set(["minecraft:air", "minecraft:water"]);

/** Блоки площадки после команд fill по порядку (hollow — оболочка из блока, внутри воздух). */
function voxels(fills) {
  const m = new Map();
  for (const f of fills) {
    const [x1, y1, z1] = f.from;
    const [x2, y2, z2] = f.to;
    for (let x = x1; x <= x2; x++)
      for (let y = y1; y <= y2; y++)
        for (let z = z1; z <= z2; z++) {
          const shell = x === x1 || x === x2 || y === y1 || y === y2 || z === z1 || z === z2;
          m.set(`${x},${y},${z}`, !f.hollow || shell ? f.block : "minecraft:air");
        }
  }
  return m;
}

/** Карта Директора по площадке: столб — стена, если на уровне ног или головы не проходимый блок; вода — жидкость. */
function gridOf(layout) {
  const v = voxels(layout.fills);
  const at = (x, y, z) => v.get(`${x},${y},${z}`) ?? "minecraft:stone";
  const x0 = AT.x - R;
  const z0 = AT.z - R;
  const g = new Grid(2 * R + 1, 2 * R + 1);
  for (let gz = 0; gz < g.d; gz++)
    for (let gx = 0; gx < g.w; gx++) {
      const i = g.idx(gx, gz);
      const x = x0 + gx;
      const z = z0 + gz;
      if (!PASSABLE.has(at(x, AT.y, z)) || !PASSABLE.has(at(x, AT.y + 1, z))) g.h[i] = SOLID;
      else if (at(x, AT.y - 1, z) === "minecraft:water") g.liquid[i] = WATER;
    }
  const cell = (p) => g.cellAt(p.x - x0, p.z - z0);
  const center = (i) => ({ x: x0 + (i % g.w) + 0.5, z: z0 + Math.floor(i / g.w) + 0.5 });
  return { g, x0, z0, cell, center };
}

const inZone = (zone, p) => Math.hypot(p.x - zone.x, p.z - zone.z) <= zone.r;

/** Клетки, откуда виден угол чулана (глаза моба 1.6, стример крадётся — 1.27). */
function seers(m, target) {
  const out = [];
  for (let i = 0; i < m.g.n; i++) {
    if (m.g.h[i] !== 0) continue;
    const c = m.center(i);
    if (m.g.los(c.x - m.x0, 1.6, c.z - m.z0, target.x - m.x0, 1.27, target.z - m.z0)) out.push(c);
  }
  return out;
}

test("угол чулана виден только из зоны без взгляда: из самого чулана и с порога его двери", () => {
  const L = habitsLayout(AT);
  const m = gridOf(L);
  const seen = seers(m, L.behind);
  assert.ok(seen.length >= 9, `из чулана угол виден (клеток ${seen.length})`);
  const outside = seen.filter((c) => !inZone(L.noLook, c));
  assert.deepEqual(outside, [], "вне зоны без взгляда угол не виден ни с одной клетки");
  // дверь чулана — единственная клетка вне его 3 × 3, откуда виден угол
  const beyond = seen.filter((c) => !(c.x > AT.x - 13 && c.x < AT.x - 9 && c.z > AT.z - 7 && c.z < AT.z - 3));
  assert.deepEqual(beyond, [{ x: AT.x - 9 + 0.5, z: AT.z - 4 + 0.5 }]);
});

test("без чулана тот же угол виден снаружи зоны — проверка не пустая", () => {
  const L = habitsLayout(AT);
  // прежняя площадка: только хижина и пруд, на месте чулана — поле
  const closet = (f) => f.from[2] <= AT.z - 4 && f.to[2] <= AT.z - 3 && f.from[0] >= AT.x - 13 && f.to[0] <= AT.x - 7;
  const old = { ...L, fills: L.fills.filter((f) => !closet(f)) };
  assert.equal(L.fills.length - old.fills.length, 4, "убраны 4 команды чулана");
  const outside = seers(gridOf(old), L.behind).filter((c) => !inZone(L.noLook, c));
  assert.ok(outside.length > 100, `без чулана угол виден с ${outside.length} клеток вне зоны`);
});

test("угол хижины — место из памяти: вне зоны без взгляда, в круге района Директора, чулан связан с площадкой", () => {
  const L = habitsLayout(AT);
  const m = gridOf(L);
  assert.equal(inZone(L.noLook, L.corner), false, "угол хижины вне зоны без взгляда");
  for (let x = AT.x - 12; x <= AT.x - 8; x++)
    for (let z = AT.z - 2; z <= AT.z + 2; z++) assert.equal(inZone(L.noLook, { x: x + 0.5, z: z + 0.5 }), false, `клетка хижины (${x}, ${z}) вне зоны`);
  // место пряток в чулане не сливается с углом хижины, а район вокруг стримера (радиус ≥ 16, центр сдвинут не больше
  // чем на 0.6 радиуса; места берутся в радиусе + 2) всегда накрывает угол хижины
  const d = Math.hypot(L.behind.x - L.corner.x, L.behind.z - L.corner.z);
  assert.ok(d > HABIT.hideRadius, `чулан дальше радиуса слияния мест (${d} > ${HABIT.hideRadius})`);
  assert.ok(d <= (1 - ALIEN.hintCenter) * ALIEN.hintRadius[0] + 2, `угол хижины в круге любого района (${d})`);
  // обход от ног стримера в чулане (как срез рельефа) доходит до хижины, поля и берегов пруда
  const start = m.cell(L.behind);
  const seen = new Uint8Array(m.g.n);
  const queue = [start];
  seen[start] = 1;
  while (queue.length) {
    const i = queue.shift();
    const cx = i % m.g.w;
    const cz = Math.floor(i / m.g.w);
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      if (!m.g.inside(cx + dx, cz + dz)) continue;
      const j = m.g.idx(cx + dx, cz + dz);
      if (seen[j] || m.g.h[j] !== 0) continue;
      seen[j] = 1;
      queue.push(j);
    }
  }
  for (const k of ["corner", "outside", "westBank", "eastBank"]) assert.equal(seen[m.cell(L[k])], 1, `из чулана есть путь: ${k}`);
});
