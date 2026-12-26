import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../core/src/rng.js";
import { MinHeap, NavGraph } from "../src/nav.js";
import { SiteAnalysis, diskExtrema, diskExtremaBrute, NONE, SAFE_H, SAFE_V } from "../src/planner.js";
import { Episode } from "../src/sim.js";

const PARAMS = { marginH: 1, marginV: 1 };

function analysis(seed, params = PARAMS) {
  const ep = new Episode({ seed });
  const sa = new SiteAnalysis(ep.world, { warden: ep.arena.warden, bot: ep.arena.bot, loadout: ep.loadout, inv: ep.inv, params });
  return { ep, sa };
}

test("MinHeap: извлечение по неубыванию ключа, рост за начальную ёмкость", () => {
  const rng = new Rng(7);
  const h = new MinHeap(4);
  const keyOf = new Map();
  for (let i = 0; i < 700; i++) {
    const k = Math.floor(rng.float() * 1000) / 8;
    keyOf.set(i, k);
    h.push(i, k);
    if (i % 5 === 4) {
      const id = h.pop();
      keyOf.delete(id);
    }
  }
  let prev = -Infinity;
  let count = 0;
  while (h.size) {
    const id = h.pop();
    const k = keyOf.get(id);
    assert.ok(k !== undefined, "каждый id извлекается один раз");
    keyOf.delete(id);
    assert.ok(k >= prev, "ключи не убывают");
    prev = k;
    count++;
  }
  assert.equal(count, 700 - 140);
  assert.equal(keyOf.size, 0);
});

test("diskExtrema (разложение круга на строки) совпадает с перебором", () => {
  const rng = new Rng(11);
  for (const [sx, sz, rho, density] of [
    [40, 30, 15, 0.05],
    [61, 47, 16, 0.2],
    [33, 70, 18, 0.01],
    [25, 25, 15.5, 0.6],
  ]) {
    const rMin = new Int16Array(sx * sz).fill(NONE);
    const rMax = new Int16Array(sx * sz).fill(NONE);
    for (let c = 0; c < sx * sz; c++) {
      if (!rng.chance(density)) continue;
      const a = rng.int(0, 60);
      const b = rng.int(0, 60);
      rMin[c] = Math.min(a, b);
      rMax[c] = Math.max(a, b);
    }
    const fast = diskExtrema(rMin, rMax, sx, sz, rho);
    const ref = diskExtremaBrute(rMin, rMax, sx, sz, rho);
    assert.deepEqual(Array.from(fast.dMax), Array.from(ref.dMax), `dMax ${sx}x${sz} rho ${rho}`);
    assert.deepEqual(Array.from(fast.dMin), Array.from(ref.dMin), `dMin ${sx}x${sz} rho ${rho}`);
  }
});

test("A* по порциям (pathGen) даёт тот же путь, что и разом (path)", () => {
  const ep = new Episode({ seed: "t-nav" });
  const nav = new NavGraph(ep.world, { height: 2, maxDrop: 3 });
  const start = nav.nodeAt(...ep.arena.bot);
  const { nodes } = nav.reachable(start);
  for (const goal of [nodes[Math.floor(nodes.length / 3)], nodes[nodes.length - 1]]) {
    const full = nav.path(start, goal);
    const g = nav.pathGen(start, goal, {}, 7);
    let r = g.next();
    let yields = 0;
    while (!r.done) {
      r = g.next();
      yields++;
    }
    assert.equal(r.value.reached, true);
    assert.deepEqual(r.value.path, full.path);
    assert.equal(yields, Math.floor(full.expanded / 7));
  }
});

test("За краем снимка безопасных клеток нет: что там, неизвестно", () => {
  const { sa } = analysis("t-slice");
  sa.finish();
  const { sx, sy, sz } = sa.world;
  const isSafe = (x, z) => Array.from({ length: sy }, (_, y) => sa.safeAt(x, y, z)).includes(true);
  // в массиве за последним столбцом ряда идёт первый столбец следующего — берём ряд, где безопасны оба
  let row = 0;
  while (row < sz - 1 && !(isSafe(sx - 1, row) && isSafe(0, row + 1))) row++;
  assert.ok(row < sz - 1);
  assert.equal(isSafe(sx, row), false);
  assert.equal(isSafe(-1, row + 1), false);
  assert.equal(isSafe(0, -1), false);
  assert.equal(isSafe(0, sz), false);
});

test("Анализ не зависит от нарезки по тикам: бюджет 37 единиц и весь сразу дают одно и то же", () => {
  const a = analysis("t-slice");
  a.sa.finish();
  const b = analysis("t-slice");
  let ticks = 0;
  while (!b.sa.step(37)) ticks++;
  assert.ok(ticks > 50, `ticks ${ticks}`);
  assert.ok(a.sa.candidates.length > 0);
  assert.equal(JSON.stringify(b.sa.candidates), JSON.stringify(a.sa.candidates));
  assert.deepEqual(Array.from(b.sa.botOrder), Array.from(a.sa.botOrder));
});

test("Бюджет тика: шаг анализа перерасходует не больше одной порции (порция ≤ 200 единиц)", () => {
  const one = analysis("t-budget").sa;
  let maxPortion = 0;
  while (!one.step(1)) maxPortion = Math.max(maxPortion, one.lastUsed);
  assert.ok(maxPortion > 0 && maxPortion <= 200, `portion ${maxPortion}`);
  const { sa } = analysis("t-budget");
  const B = 400;
  while (!sa.step(B)) assert.ok(sa.lastUsed >= B && sa.lastUsed < B + maxPortion, `used ${sa.lastUsed}`);
});

/** Клетки R в круге радиуса rho вокруг столбца (x, z): расстояние от центра клетки до квадрата столбца. */
function rInDisk(R, x, z, rho) {
  return R.filter(([rx, , rz]) => {
    const ax = Math.max(0, Math.abs(rx - x) - 0.5);
    const az = Math.max(0, Math.abs(rz - z) - 0.5);
    return ax * ax + az * az < rho * rho;
  });
}

test("Безопасность кандидатов (перебором по R): весь R в круге 15+mH ниже на 20+mV, выше на 20+mV или его нет", () => {
  const rho = SAFE_H + PARAMS.marginH;
  const V = SAFE_V + PARAMS.marginV;
  const kinds = new Set();
  for (const seed of ["t-safe-1", "t-safe-2", "t-safe-3", "t-safe-4"]) {
    const { sa } = analysis(seed);
    sa.finish();
    const R = Array.from(sa.rNodes, (i) => sa.wNav.coords(i, [0, 0, 0]));
    assert.ok(R.length > 100);
    const safe = (x, y, z) => {
      const near = rInDisk(R, x, z, rho);
      return near.every(([, ry]) => y - ry >= V) || near.every(([, ry]) => ry - y >= V);
    };
    for (const c of sa.candidates) {
      kinds.add(c.type);
      if (c.type === "spot") assert.ok(safe(c.x, c.y, c.z), `spot ${c.x},${c.y},${c.z}`);
      else if (c.type === "tunnel") assert.ok(safe(c.x + c.dir[0] * c.L, c.y, c.z + c.dir[1] * c.L), `tunnel ${c.x},${c.y},${c.z}`);
      else {
        // на вершине столба бот может стоять над любым из 3×3 соседних столбцов (край блока)
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            const near = rInDisk(R, c.x + dx, c.z + dz, rho);
            assert.ok(near.every(([, ry]) => c.y + c.N - ry >= V), `pillar ${c.x},${c.y},${c.z} N${c.N}`);
          }
      }
    }
  }
  assert.ok(kinds.has("pillar") && kinds.has("tunnel"), [...kinds].join());
});

test("Створ тоннеля (inLine): A* Вардена к концу тоннеля по всему R заканчивается в устье", () => {
  let checked = 0;
  for (const seed of ["t-line-1", "t-line-2", "t-line-3", "t-line-4"]) {
    const { ep, sa } = analysis(seed);
    sa.finish();
    const ws = sa.wNav.nodeAt(...ep.arena.warden);
    for (const c of sa.candidates) {
      if (c.type !== "tunnel" || !c.wardenStand) continue;
      const end = [c.x + c.dir[0] * c.L + 0.5, c.y, c.z + c.dir[1] * c.L + 0.5];
      const r = sa.wNav.path(ws, -1, { target: end, maxNodes: 1e7 });
      const last = sa.wNav.coords(r.path[r.path.length - 1], [0, 0, 0]);
      const atMouth = last[0] === c.x && last[1] === c.y && last[2] === c.z;
      if (sa.tunnelInLine(c)) assert.ok(atMouth, `inLine, но Варден встал в ${last} вместо ${c.x},${c.y},${c.z}`);
      checked++;
    }
  }
  assert.ok(checked > 0);
});
