/**
 * Песочница опасностей (sim/hazard.js): механика 1.21, на которой проверяется Governor. Каждый тест строит мир
 * руками и проверяет одно правило игры — урон, досягаемость, тайминги — без Governor.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HazardWorld, FLUID, DEEPSLATE, HMOBS } from "../sim/hazard.js";

/** Мир с полом толщиной floor (верх пола — y = floor) и игроком в центре. */
function flat({ sx = 16, sy = 16, sz = 16, floor = 5, seed = "t", voidBelow = false, player = {} } = {}) {
  const w = new HazardWorld({ sx, sy, sz, seed, voidBelow });
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < floor; y++) w.setBlock(x, y, z, DEEPSLATE);
  w.addPlayer({ x: 8.5, y: floor, z: 8.5, ...player });
  return w;
}

function run(w, n, action = () => ({})) {
  for (let i = 0; i < n && !w.player.ps.dead; i++) w.step(action(i));
}

// без восстановления сытостью (пища 20 и насыщение лечили бы 1 раз в 10 тиков) — урон виден точно
const HUNGRY = { food: 10, saturation: 0 };

test("падение: урон ceil(высота − 3) мимо брони; в воду — без урона", () => {
  const w = flat({ player: HUNGRY });
  w.player.body.y = 15; // 10 блоков над полом
  run(w, 60);
  assert.equal(w.player.stats.falls, 1);
  // высота падения копится до тика приземления (Entity.checkFallDamage): чуть меньше 10
  const h = w.player.stats.maxFall;
  assert.ok(h > 9 && h <= 10, `высота ${h}`);
  assert.equal(20 - w.player.ps.health, Math.ceil(h - 3));
  assert.equal(w.player.lastDamage, "fall");

  const v = flat({ player: HUNGRY });
  v.setFluid(8, 5, 8, FLUID.WATER);
  v.player.body.y = 15;
  run(v, 60);
  assert.equal(v.player.ps.health, 20);
});

test("пустота: ниже y = 0 — out_of_world 4 каждый тик, смерть", () => {
  const w = new HazardWorld({ sx: 8, sy: 8, sz: 8, seed: "void", voidBelow: true });
  w.addPlayer({ x: 4.5, y: 3, z: 4.5 });
  run(w, 200);
  assert.equal(w.player.ps.dead, true);
  assert.equal(w.player.deathCause, "out_of_world");
  assert.equal(w.blockAt(4, -1, 4), "void");
});

test("лава: 4 урона по броне (≈1.92 в железе) раз в 10 тиков, поджог на 15 с", () => {
  const w = flat({ player: HUNGRY });
  w.setBlock(8, 4, 8, 0);
  w.setFluid(8, 4, 8, FLUID.LAVA);
  w.player.body.y = 4;
  w.step({});
  assert.equal(w.snapshot().player.inLava, true);
  assert.ok(Math.abs(20 - w.player.ps.health - 1.92) < 1e-6, `урон ${20 - w.player.ps.health}`);
  assert.equal(w.player.fireTicks, 300);
  run(w, 9);
  assert.ok(Math.abs(20 - w.player.ps.health - 1.92) < 1e-6, "окно неуязвимости 10 тиков");
  w.step({});
  assert.ok(Math.abs(20 - w.player.ps.health - 3.84) < 1e-6);
});

test("зомби бьёт только при пересечении боксов по высоте: под столбом в 2 блока не достаёт, на ступени — достаёт", () => {
  const high = flat();
  high.setBlock(8, 5, 8, DEEPSLATE);
  high.setBlock(8, 6, 8, DEEPSLATE);
  high.player.body.y = 7;
  high.addMob("zombie", 10.5, 5, 8.5);
  run(high, 200);
  assert.equal(high.player.ps.health, 20, "столб в 2 блока: ноги на 7, макушка зомби на 6.95");

  const low = flat();
  low.setBlock(8, 5, 8, DEEPSLATE);
  low.player.body.y = 6;
  low.addMob("zombie", 10.5, 5, 8.5);
  run(low, 200);
  assert.ok(low.player.ps.health < 20, "ступень в 1 блок: боксы пересекаются");
});

test("зомби прыгает только на ступень в 1 блок: стена в 2 блока его держит", () => {
  const w = flat({ sx: 20 });
  w.player.body.x = 15.5;
  for (let z = 0; z < 16; z++) {
    w.setBlock(12, 5, z, DEEPSLATE);
    w.setBlock(12, 6, z, DEEPSLATE);
  }
  const m = w.addMob("zombie", 9.5, 5, 8.5);
  run(w, 200);
  assert.ok(m.body.x < 12, `зомби перелез: x = ${m.body.x}`);
  assert.ok(m.body.y < 5.5);

  const s = flat({ sx: 20 });
  s.player.body.x = 15.5;
  for (let z = 0; z < 16; z++) s.setBlock(12, 5, z, DEEPSLATE);
  const k = s.addMob("zombie", 9.5, 5, 8.5);
  run(s, 200);
  assert.ok(k.body.x > 12, `зомби не взял ступень: x = ${k.body.x}`);
});

test("скелет: первый выстрел — не раньше 20 тиков натяжения лука, дальше раз в 20", () => {
  const w = flat();
  const m = w.addMob("skeleton", 8.5, 5, 0.5);
  const shots = () => w.events.filter((e) => e.type === "arrow_missed").length + (w.player.stats.damage.arrow ? 1 : 0);
  run(w, 19);
  assert.equal(shots(), 0);
  assert.equal(w.player.ps.health, 20);
  run(w, 60);
  assert.ok(shots() >= 1);
  assert.equal(m.cd <= HMOBS.skeleton.interval, true);
});

test("крипер: раздувается ближе 3 блоков при видимости, взрыв на 30-м тике; без видимости — гаснет", () => {
  const w = flat();
  const c = w.addMob("creeper", 8.5, 5, 6.5);
  run(w, 31, () => ({}));
  assert.ok(w.events.some((e) => e.type === "explosion"), "взрыв");
  assert.equal(c.alive, false);
  assert.ok(w.player.stats.damage.explosion > 0);

  const s = flat();
  for (let x = 0; x < 16; x++) {
    s.setBlock(x, 5, 7, DEEPSLATE);
    s.setBlock(x, 6, 7, DEEPSLATE);
    s.setBlock(x, 7, 7, DEEPSLATE);
  }
  const d = s.addMob("creeper", 8.5, 5, 6.5);
  run(s, 60);
  assert.equal(d.alive, true);
  assert.equal(d.swell, 0);
  assert.equal(s.player.ps.health, 20);
});

test("пока бот ест, удар, копка и установка не проходят; еда — 32 тика", () => {
  const w = flat({ player: { inventory: { steak: 2, cobblestone: 4 }, food: 10 } });
  const m = w.addMob("zombie", 9.5, 5, 8.5);
  m.cd = 1e9; // не бьёт в ответ
  for (let i = 0; i < 31; i++) w.step({ eat: "steak", attack: m.id, dig: { x: 8, y: 4, z: 8 }, place: { x: 7, y: 5, z: 8 } });
  assert.equal(m.hp, HMOBS.zombie.hp);
  assert.equal(w.blockAt(8, 4, 8), "solid");
  assert.equal(w.blockAt(7, 5, 8), "air");
  assert.equal(w.player.inv.steak, 2);
  w.step({ eat: "steak" });
  assert.equal(w.player.inv.steak, 1);
  assert.ok(w.player.ps.food > 10);
});

test("тотем во второй руке: смертельный урон оставляет 1 здоровье, тотем расходуется", () => {
  const w = flat({ player: { offhand: "totem_of_undying", hp: 2 } });
  w.hurtPlayer({ type: "explosion", amount: 30, causedByLivingNonPlayer: true });
  assert.equal(w.player.ps.dead, false);
  assert.equal(w.player.offhand, null);
  assert.equal(w.player.stats.totemsUsed, 1);
  assert.ok(w.player.ps.health >= 1);
  w.player.ps.health = 1;
  w.hurtPlayer({ type: "out_of_world", amount: 30 });
  assert.equal(w.player.ps.dead, true);
});

test("установка блока: нужна грань-опора, не внутрь сущности, задержка 4 тика", () => {
  const w = flat({ player: { inventory: { cobblestone: 5 } } });
  w.step({ place: { x: 8, y: 5, z: 8 } });
  assert.equal(w.blockAt(8, 5, 8), "air", "в собственный бокс");
  w.step({ place: { x: 8, y: 8, z: 10 } });
  assert.equal(w.blockAt(8, 8, 10), "air", "без опоры");
  w.step({ place: { x: 9, y: 5, z: 8 } });
  assert.equal(w.blockAt(9, 5, 8), "solid");
  w.step({ place: { x: 7, y: 5, z: 8 } });
  assert.equal(w.blockAt(7, 5, 8), "air", "задержка rightClickDelay");
  run(w, 3, () => ({ place: { x: 7, y: 5, z: 8 } }));
  assert.equal(w.blockAt(7, 5, 8), "solid");
  assert.equal(w.player.inv.cobblestone, 3);
});

test("копка: глубинный сланец — 15 тиков железной киркой на земле, пропуск тика сбрасывает прогресс", () => {
  const w = flat();
  const target = { x: 9, y: 4, z: 8 };
  run(w, 14, () => ({ dig: target }));
  assert.equal(w.blockAt(9, 4, 8), "solid");
  w.step({});
  run(w, 14, () => ({ dig: target }));
  assert.equal(w.blockAt(9, 4, 8), "solid", "прогресс сброшен пропуском");
  w.step({ dig: target });
  assert.equal(w.blockAt(9, 4, 8), "air");
  assert.equal(w.snapshot().terrain.digTicks(9, 3, 8), 15);
});

test("в воде у берега прыжок выбрасывает на уступ в 1 блок", () => {
  const w = flat();
  for (let x = 0; x < 16; x++) for (let z = 0; z < 8; z++) w.setBlock(x, 4, z, 0);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 8; z++) w.setFluid(x, 4, z, FLUID.WATER);
  w.player.body.z = 6.5;
  w.player.body.y = 4;
  run(w, 120, () => ({ move: { x: 0, z: 1 }, jump: true }));
  assert.ok(w.player.body.z > 8 && w.player.body.y >= 5 - 1e-6, `не выбрался: z ${w.player.body.z}, y ${w.player.body.y}`);
});

test("снимок: местность, угрозы с видимостью, жидкости, тики копки", () => {
  const w = flat();
  w.setFluid(3, 5, 3, FLUID.LAVA);
  w.addMob("zombie", 12.5, 5, 8.5);
  const s = w.snapshot();
  assert.equal(s.terrain.blockAt(3, 5, 3), "lava");
  assert.equal(s.terrain.blockAt(8, 4, 8), "solid");
  assert.equal(s.terrain.blockAt(8, 5, 8), "air");
  assert.equal(s.terrain.digTicks(8, 5, 8), 0);
  assert.equal(s.threats.length, 1);
  assert.equal(s.threats[0].kind, "zombie");
  assert.equal(s.threats[0].los, true);
  assert.equal(s.player.hp, 20);
  assert.equal(s.player.armor, 15);
  const v = w.version;
  w.setBlock(1, 5, 1, DEEPSLATE);
  assert.ok(w.version > v, "версия местности растёт при смене блока");
});
