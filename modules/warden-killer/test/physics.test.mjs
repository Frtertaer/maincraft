import { test } from "node:test";
import assert from "node:assert/strict";
import { World, AIR, DEEPSLATE, WOOL } from "../src/voxel.js";
import { NavGraph } from "../src/nav.js";
import { Body } from "../src/body.js";

function flat(sx = 40, sy = 16, sz = 40) {
  const w = new World(sx, sy, sz);
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) w.set(x, 0, z, DEEPSLATE);
  return w;
}

function settle(b) {
  for (let i = 0; i < 40; i++) b.tickPlayer({});
}

function speedOver(b, input, ticks = 200) {
  for (let i = 0; i < 60; i++) b.tickPlayer(input); // разгон
  const x0 = b.x;
  for (let i = 0; i < ticks; i++) b.tickPlayer(input);
  return ((b.x - x0) / ticks) * 20;
}

test("Скорости игрока совпадают с ванильными: ходьба 4.317, спринт 5.612, подкрадывание 1.295 бл/с", () => {
  const w = flat(400, 8, 8);
  const mk = () => {
    const b = new Body(w, { x: 2.5, y: 1, z: 4.5 });
    settle(b);
    return b;
  };
  assert.ok(Math.abs(speedOver(mk(), { dirX: 1 }) - 4.317) < 0.01);
  assert.ok(Math.abs(speedOver(mk(), { dirX: 1, sprint: true }) - 5.612) < 0.01);
  assert.ok(Math.abs(speedOver(mk(), { dirX: 1, sneak: true }) - 1.295) < 0.01);
});

test("Прыжок: вершина 1.2522 блока, приземление через 12 тиков, событие приземления", () => {
  const w = flat();
  const b = new Body(w, { x: 5.5, y: 1, z: 5.5 });
  settle(b);
  b.tickPlayer({ jump: true });
  let apex = b.y;
  let ticks = 1;
  let landed = null;
  while (ticks < 40) {
    const r = b.tickPlayer({});
    ticks++;
    apex = Math.max(apex, b.y);
    if (r.landed) {
      landed = r;
      break;
    }
  }
  assert.ok(Math.abs(apex - 1 - 1.2522) < 0.001, `вершина ${apex - 1}`);
  assert.equal(ticks, 12);
  // Entity.checkFallDamage в тике приземления идёт по ветке onGround и не прибавляет смещение этого тика:
  // накоплено 2.2522 − 1.1213 (спуск до предпоследнего тика) = 1.1309 — так же, как в ванили.
  assert.ok(Math.abs(landed.fallDistance - 1.1309) < 0.001, `fallDistance ${landed.fallDistance}`);
});

test("Ступень 0.6 не поднимает на полный блок, прыжок поднимает; подкрадывание держит на краю", () => {
  const w = flat();
  for (let x = 10; x < 20; x++) for (let z = 0; z < 40; z++) w.set(x, 1, z, DEEPSLATE); // уступ высотой 1
  const b = new Body(w, { x: 8.5, y: 1, z: 5.5 });
  settle(b);
  for (let i = 0; i < 30; i++) b.tickPlayer({ dirX: 1 });
  assert.ok(b.x < 9.71 && b.y === 1, "без прыжка упёрся в блок");
  let ticks = 0;
  while (!(b.onGround && b.y === 2) && ticks < 20) {
    b.tickPlayer({ dirX: 1, jump: true });
    ticks++;
  }
  assert.ok(ticks <= 9, `запрыгнул за ${ticks} тиков`);
  for (let i = 0; i < 10; i++) b.tickPlayer({ dirX: 1 });
  assert.ok(b.x > 10.5 && b.y === 2 && b.onGround, `стоит на блоке: x=${b.x}, y=${b.y}`);
  // край: стоим на столбе 1×1, крадёмся наружу — не падаем, центр выходит за край не дальше чем на 0.3
  const w2 = flat();
  w2.set(5, 1, 5, DEEPSLATE);
  w2.set(5, 2, 5, DEEPSLATE);
  const c = new Body(w2, { x: 5.5, y: 3, z: 5.5 });
  settle(c);
  for (let i = 0; i < 80; i++) c.tickPlayer({ dirX: 1, sneak: true });
  assert.equal(c.y, 3);
  assert.ok(c.x > 6.2 && c.x <= 6.3 + 1e-9, `x=${c.x}`);
});

test("Луч и перекрытие вибраций: камень не перекрывает, шерсть перекрывает", () => {
  const w = flat();
  for (let y = 1; y < 6; y++) w.set(10, y, 5, DEEPSLATE);
  assert.equal(w.lineOfSight(5.5, 2.5, 5.5, 15.5, 2.5, 5.5), false);
  assert.equal(w.vibrationOccluded(5.5, 2, 5.5, 15.5, 2, 5.5), false);
  w.set(10, 2, 5, WOOL);
  assert.equal(w.vibrationOccluded(5.5, 2, 5.5, 15.5, 2, 5.5), true);
  w.set(10, 2, 5, AIR);
  assert.equal(w.lineOfSight(5.5, 3.2, 5.5, 15.5, 3.2, 5.5), false);
  assert.equal(w.lineOfSight(5.5, 2.5, 6.5, 15.5, 2.5, 6.5), true);
});

test("Навигация: Варден (3 клетки) не проходит в проём высотой 2, бот (2 клетки) проходит", () => {
  const w = flat(30, 10, 10);
  // стена x=10 с проёмом высотой 2 на z=5
  for (let z = 0; z < 10; z++) for (let y = 1; y < 9; y++) w.set(10, y, z, DEEPSLATE);
  w.set(10, 1, 5, AIR);
  w.set(10, 2, 5, AIR);
  const bot = new NavGraph(w, { height: 2 });
  const warden = new NavGraph(w, { height: 3, maxDrop: 64 });
  const start = w.idx(3, 1, 5);
  const goal = w.idx(20, 1, 5);
  assert.equal(bot.path(start, goal).reached, true);
  const r = warden.path(start, goal);
  assert.equal(r.reached, false);
  const end = warden.coords(r.path[r.path.length - 1]);
  assert.deepEqual(end, [9, 1, 5], "частичный путь ведёт к ближайшей точке перед проёмом");
  assert.equal(warden.reachable(start).mark[goal], 0);
});

test("Навигация: подъём на блок требует места для прыжка, спуск — не глубже maxDrop", () => {
  const w = flat(20, 12, 6);
  w.set(5, 1, 2, DEEPSLATE); // ступень
  const g = new NavGraph(w, { height: 2 });
  const seen = [];
  g.neighbors(w.idx(4, 1, 2), (j) => seen.push(g.coords(j).join(",")));
  assert.ok(seen.includes("5,2,2"));
  w.set(4, 3, 2, DEEPSLATE); // потолок над исходной клеткой: прыгнуть нельзя
  const seen2 = [];
  g.neighbors(w.idx(4, 1, 2), (j) => seen2.push(g.coords(j).join(",")));
  assert.ok(!seen2.includes("5,2,2"));
  // уступ высотой 5: бот (maxDrop 3) не спрыгивает, Варден спрыгивает
  const w2 = flat(20, 12, 6);
  for (let x = 0; x < 8; x++) for (let z = 0; z < 6; z++) for (let y = 1; y <= 5; y++) w2.set(x, y, z, DEEPSLATE);
  const top = w2.idx(7, 6, 2);
  assert.equal(new NavGraph(w2, { height: 2, maxDrop: 3 }).reachable(top).mark[w2.idx(10, 1, 2)], 0);
  assert.equal(new NavGraph(w2, { height: 3, maxDrop: 64 }).reachable(top).mark[w2.idx(10, 1, 2)], 1);
});

test("Прогулка Вардена (LandRandomPos): подъём из твёрдого ограничен верхом мира — нет зависания у сплошных стен", async () => {
  // Регрессия: подъём шёл «пока твёрдо», а за верхом мира get() возвращает бедрок — бесконечный цикл.
  const { Worker } = await import("node:worker_threads");
  const code = `
    import { parentPort } from "node:worker_threads";
    import { World, AIR, DEEPSLATE } from ${JSON.stringify(new URL("../src/voxel.js", import.meta.url).href)};
    import { Warden } from ${JSON.stringify(new URL("../src/warden.js", import.meta.url).href)};
    import { Rng } from ${JSON.stringify(new URL("../../core/src/rng.js", import.meta.url).href)};
    const w = new World(30, 12, 30);
    for (let x = 0; x < 30; x++) for (let y = 0; y < 12; y++) for (let z = 0; z < 30; z++) w.set(x, y, z, DEEPSLATE);
    for (let x = 13; x <= 16; x++) for (let z = 13; z <= 16; z++) for (let y = 1; y <= 4; y++) w.set(x, y, z, AIR);
    const wd = new Warden(w, { x: 14.5, y: 1, z: 14.5, rng: new Rng("stroll"), id: 1, difficulty: "normal" });
    let found = 0;
    for (let i = 0; i < 3000; i++) if (wd.randomLandPos()) found++;
    parentPort.postMessage(found);
  `;
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`));
  let timer = null;
  const res = await Promise.race([
    new Promise((r) => worker.once("message", (m) => r({ ok: true, found: m }))),
    new Promise((r) => {
      timer = setTimeout(() => r({ ok: false }), 8000);
    }),
  ]);
  clearTimeout(timer); // иначе файл тестов живёт ещё 8 с после последнего теста
  await worker.terminate();
  assert.equal(res.ok, true, "randomLandPos не вернулся за 8 с");
  assert.ok(res.found > 0, "в кармане есть куда пойти");
});
