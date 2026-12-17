import { test } from "node:test";
import assert from "node:assert/strict";
import { Grid, WATER } from "../src/grid.js";
import { MOBS, meleeReach, afterArmor, explosionDamage, groundSpeed, mobSpeed, PLAYER_SPEED, COBBLE_BREAK_TICKS, breakTicks, WITCH_POTIONS, WATER_SPEED } from "../src/mobs.js";
import { World, BOT, TELEGRAPH, segmentCylinder } from "../sim/world.js";

/** Открытое поле 32×32, бот в (x, z). */
function world(x = 16.5, z = 16.5, seed = "t") {
  const g = new Grid(32, 32);
  return new World({ grid: g, seed, botStart: { x, z } });
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

/** Взвести удар моба, как это делает мир после TELEGRAPH.min тиков предупреждения стоя. */
function arm(w, m) {
  m.windup = TELEGRAPH.min;
  m.armedUntil = w.tick + TELEGRAPH.window;
}

test("Скорости и формулы 1.21: зомби 2.33 блока/с, игрок 4.317 и 5.612 с бегом, броня, взрыв, ломание", () => {
  assert.ok(near(PLAYER_SPEED.walk * 20, 4.317, 0.001));
  assert.ok(near(PLAYER_SPEED.sprint * 20, 5.612, 0.001));
  assert.ok(near(mobSpeed("zombie") * 20, 2.33, 0.005));
  assert.ok(near(groundSpeed(0.3) * 20, 3.965, 0.005), "паук");
  // досягаемость удара центр-центр: ширина/2 + 0.828 + 0.3
  assert.ok(near(meleeReach("zombie"), 0.3 + Math.sqrt(2.04) - 0.6 + 0.3));
  assert.ok(near(meleeReach("zombie"), 1.4283, 1e-4));
  // CombatRules: 3 урона по броне 15 → 1.38; 20 урона → 16
  assert.ok(near(afterArmor(3, 15), 1.38));
  assert.ok(near(afterArmor(20, 15), 16));
  // Explosion: мощность 3 вплотную — 43, на 3 блоках — 16.75, на 6 — 0
  assert.ok(near(explosionDamage(3, 0, 1), 43));
  assert.ok(near(explosionDamage(3, 3, 1), 16.75));
  assert.equal(explosionDamage(3, 6, 1), 0);
  assert.ok(near(explosionDamage(3, 3, 0.5), ((0.0625 + 0.25) / 2) * 42 + 1));
  assert.equal(COBBLE_BREAK_TICKS, 15, "булыжник каменной киркой 0.75 с");
  assert.equal(breakTicks(2), 200, "булыжник рукой 10 с");
});

test("Удар зомби: досягаемость 1.428 по осям, нужна вертикальная перекрышка; урон после брони и отбрасывание", () => {
  const w = world();
  const z = w.spawn("zombie", 16.5 + 1.4, 16.5);
  assert.equal(w.canMelee(z), true);
  z.x = 16.5 + 1.45;
  assert.equal(w.canMelee(z), false, "дальше досягаемости");
  z.x = 16.5 + 1.0;
  z.z = 16.5 + 1.0;
  assert.equal(w.canMelee(z), true, "по диагонали досягаемость считается по осям");
  // бот на столбе в 2 блока — зомби не достаёт
  const i = w.grid.cellAt(w.bot.x, w.bot.z);
  w.grid.placeBlock(i);
  w.grid.placeBlock(i);
  w.bot.y = 2;
  assert.equal(w.canMelee(z), false);
  w.grid.clearStack(i);
  w.bot.y = 0;
  const x0 = w.bot.x;
  // без предупреждения удара нет: моб должен постоять и «прорычать» TELEGRAPH.min тиков
  assert.equal(w.mobMelee(z), false, "без предупреждения");
  assert.equal(w.mobStats.unarmedRefused, 1);
  assert.equal(w.bot.hp, 20);
  arm(w, z);
  assert.equal(w.mobMelee(z), true);
  assert.ok(near(w.bot.hp, 20 - afterArmor(3, BOT.armor)));
  assert.equal(z.attackCd, MOBS.zombie.meleeInterval);
  assert.ok(w.bot.x < x0 - 1, "отбрасывание от зомби около 2 блоков");
  assert.equal(w.mobMelee(z), false, "перезарядка удара");
  assert.equal(w.mobStats.armedHits, 1);
});

test("Честность удара: предупреждение ≥ 0.5 с, окно на один удар, сквозь стену — нельзя", () => {
  const w = world();
  const z = w.spawn("zombie", 16.5 + 1.2, 16.5);
  z.facing = Math.PI;
  const hold = (o) => new Map([[z.id, { dir: null, speedMul: 0, ...o }]]);
  const events = [];
  // 9 тиков «рычит» — ещё не готов; десятый — готов (окно TELEGRAPH.window тиков)
  for (let k = 0; k < TELEGRAPH.min - 1; k++) {
    w.step(hold({ telegraph: true }), {});
    events.push(...w.events);
  }
  assert.equal(events.filter((e) => e.type === "telegraph").length, 1, "одно предупреждение на замах");
  assert.ok(w.tick > z.armedUntil, "9 тиков мало");
  w.step(hold({ telegraph: true }), {});
  assert.equal(z.armedUntil, w.tick + TELEGRAPH.window);
  // окно прошло без удара — снова нужно предупреждать
  for (let k = 0; k <= TELEGRAPH.window; k++) w.step(hold({}), {});
  assert.equal(z.windup, 0);
  assert.equal(w.mobMelee(z), false);
  // замах — стоя: приказ идти вместе с предупреждением мир не исполняет, моб стоит на месте
  const zx = z.x;
  for (let k = 0; k < TELEGRAPH.min; k++) w.step(hold({ telegraph: true, dir: { x: 1, z: 0 }, speedMul: 1 }), {});
  assert.equal(z.x, zx, "на месте");
  assert.ok(w.tick <= z.armedUntil, "постоял и предупредил — готов");
  // предупредил и ударил приказом attack — попал; armedHits и telegraphs в учёте
  z.x = 16.5 + 1.2;
  z.z = 16.5;
  w.bot.x = 16.5;
  w.bot.z = 16.5;
  arm(w, z);
  w.step(hold({ attack: true }), {});
  assert.equal(w.mobStats.armedHits, 1);
  assert.ok(w.bot.hp < 20);
  // сквозь стену: досягаемость есть, линии видимости нет — отказ (считается отдельно)
  const w2 = world(16.9, 16.5);
  const z2 = w2.spawn("zombie", 18.2, 16.5);
  w2.grid.setTerrain(17, 16, 3);
  arm(w2, z2);
  assert.equal(w2.mobMelee(z2), false);
  assert.equal(w2.mobStats.throughWallRefused, 1);
  assert.equal(w2.bot.hp, 20);
});

test("Щит: спереди после 5 тиков блокирует удар; топор отключает щит с шансом 0.25 на 100 тиков", () => {
  const w = world();
  const v = w.spawn("vindicator", 17.6, 16.5);
  const b = w.bot;
  b.facing = 0; // смотрит на +x, на поборника
  b.blocking = true;
  b.blockT = 4;
  assert.equal(w.shieldCovers(v), false, "щит ещё не поднят");
  b.blockT = 5;
  assert.equal(w.shieldCovers(v), true);
  assert.equal(w.hurtBot(13, v, "melee", v), 0);
  assert.equal(b.hp, 20);
  b.facing = Math.PI; // спиной
  assert.ok(w.hurtBot(13, v, "melee", v) > 0, "сзади щит не закрывает");
  // доля отключений топором
  let disabled = 0;
  const N = 2000;
  for (let k = 0; k < N; k++) {
    b.facing = 0;
    b.blocking = true;
    b.blockT = 10;
    b.hp = 20;
    v.x = 17.6;
    v.z = 16.5;
    const before = b.stats.shieldDisabled;
    w.hurtBot(13, v, "melee", v);
    if (b.stats.shieldDisabled > before) disabled++;
  }
  assert.ok(Math.abs(disabled / N - 0.25) < 0.04, `доля отключений ${disabled / N}`);
});

test("Падение со столба: урон ceil(высота − 3) засчитывается мобу, ударившему не раньше 40 тиков; в воду — без урона", () => {
  const w = world();
  const b = w.bot;
  const i = w.grid.cellAt(b.x, b.z);
  for (let k = 0; k < 5; k++) w.grid.placeBlock(i);
  b.y = 5;
  const z = w.spawn("zombie", 20.5, 16.5);
  b.lastHitBy = z.id;
  b.lastHitTick = w.tick - 20;
  w.grid.clearStack(i);
  w.settle(b, null);
  assert.equal(b.y, 0);
  assert.equal(b.hp, 18, "5 блоков — 2 урона, мимо брони");
  const hurt = w.events.find((e) => e.type === "bot_hurt");
  assert.equal(hurt.by, z.id);
  assert.equal(hurt.via, "fall");
  assert.ok(w.events.some((e) => e.type === "bot_fell" && e.drop === 5));
  // через 41 тик удар уже не засчитывается
  for (let k = 0; k < 5; k++) w.grid.placeBlock(i);
  b.y = 5;
  b.lastHitTick = w.tick - 41;
  w.events = [];
  w.grid.clearStack(i);
  w.settle(b, null);
  assert.equal(w.events.find((e) => e.type === "bot_hurt").by, null);
  // в воду
  w.grid.setLiquid(Math.floor(b.x), Math.floor(b.z), WATER);
  b.y = 6;
  const hp = b.hp;
  w.settle(b, null);
  assert.equal(b.hp, hp);
});

test("Взрыв мощности 3: урон по формуле с бронёй, отбрасывание, дальние блоки целы, ближние рушатся с вероятностью", () => {
  const w = world();
  const b = w.bot;
  w.explode(b.x + 3, 0, b.z, 3, null);
  assert.ok(near(b.hp, 20 - afterArmor(16.75, BOT.armor)), `hp ${b.hp}`);
  assert.ok(near(b.x, 16.5 - 2, 1e-9), "отбросило на (1 − 3/6)·4 = 2 блока");
  const far = world();
  far.explode(far.bot.x + 6.5, 0, far.bot.z, 3, null);
  assert.equal(far.bot.hp, 20);
  // столб в 4 клетках: верх дальше 2.38 блока — не рушится никогда
  const g = far.grid;
  const col = g.idx(5, 5);
  for (let k = 0; k < 3; k++) g.placeBlock(col);
  for (let k = 0; k < 50; k++) far.explode(9.5, 0, 5.5, 3, null);
  assert.equal(g.h[col], 3);
  // блок вплотную (d ≈ 1.12) рушится, если сила луча P·(0.7..1.3) > 2.115 + 0.75·d: около половины случаев
  let broken = 0;
  const one = g.idx(20, 20);
  for (let k = 0; k < 400; k++) {
    if (g.h[one] === 0) g.placeBlock(one);
    far.explode(19.5, 0, 20.5, 3, null);
    if (g.h[one] === 0) broken++;
  }
  assert.ok(broken / 400 > 0.4 && broken / 400 < 0.65, `доля ${broken / 400}`);
});

test("Зелья ведьмы: урон 6 магией мимо брони, всплеск слабеет с расстоянием, яд не убивает", () => {
  const w = world();
  const witch = w.spawn("witch", 24.5, 16.5);
  const b = w.bot;
  w.splash({ potion: "harming", radius: 4, owner: witch }, b, b.x, 0.5, b.z);
  assert.equal(b.hp, 14);
  w.splash({ potion: "harming", radius: 4, owner: witch }, null, b.x + 2, 0, b.z);
  assert.equal(b.hp, 11, "на 2 блоках — половина: floor(3 + 0.5)");
  b.hp = 20;
  w.applyPotion({ potion: "poison", owner: witch }, 1);
  assert.equal(b.effects.poison, WITCH_POTIONS.poison.duration);
  assert.equal(WITCH_POTIONS.poison.duration, 675, "яд 45 с × 3/4 у взрывного зелья");
  for (let k = 0; k < 675; k++) w.stepEffects();
  assert.equal(b.hp, 1, "яд останавливается на 1 здоровья");
  assert.equal(b.alive, true);
  assert.equal(b.effects.poison, 0);
  // зелье урона лечит нежить
  const z = w.spawn("zombie", b.x + 1, b.z);
  z.hp = 10;
  w.splash({ potion: "harming", radius: 4, owner: witch }, z, z.x, 1, z.z);
  assert.equal(z.hp, 16);
});

test("Голод: регенерация от насыщения раз в 10 тиков (f/6), истощение 4 съедает насыщение", () => {
  const w = world();
  const b = w.bot;
  b.hp = 10;
  for (let k = 0; k < 9; k++) w.stepHunger();
  assert.equal(b.hp, 10);
  w.stepHunger();
  assert.ok(near(b.hp, 10 + 5 / 6));
  assert.ok(near(b.exhaustion, 5));
  w.stepHunger();
  assert.equal(b.saturation, 4);
  // без насыщения при еде 18+ — 1 здоровье за 80 тиков
  b.saturation = 0;
  b.exhaustion = 0;
  b.food = 18;
  b.foodTimer = 0;
  const hp = b.hp;
  for (let k = 0; k < 80; k++) w.stepHunger();
  assert.ok(near(b.hp, hp + 1));
});

test("Стрела: попадание по цилиндру хитбокса, урон ceil(|v|·база) после брони, щит спереди держит", () => {
  assert.ok(near(segmentCylinder(0, 1, 0, 2, 1, 0, 1, 0, 0, 0.6, 1.8), 0.2, 1e-9));
  assert.equal(segmentCylinder(0, 3, 0, 2, 3, 0, 1, 0, 0, 0.6, 1.8), null, "выше головы");
  const w = world();
  const sk = w.spawn("skeleton", 26.5, 16.5);
  const b = w.bot;
  w.launch(sk, sk.x, 1.6, sk.z, b.x - sk.x, 0, b.z - sk.z, 1.6, 0, { kind: "arrow", base: 2.22, crit: false });
  let hurt = null;
  for (let t = 0; t < 20 && !hurt; t++) {
    w.events = [];
    w.stepProjectiles();
    hurt = w.events.find((e) => e.type === "bot_hurt");
  }
  assert.ok(hurt, "стрела попала");
  assert.equal(hurt.via, "arrow");
  assert.equal(hurt.by, sk.id);
  const raw = [3, 4].find((k) => near(hurt.amount, +afterArmor(k, BOT.armor).toFixed(3), 1e-3));
  assert.ok(raw, `урон ${hurt.amount}`);
  // со щитом спереди — блок
  b.facing = 0;
  b.blocking = true;
  b.blockT = 6;
  w.launch(sk, sk.x, 1.6, sk.z, b.x - sk.x, 0, b.z - sk.z, 1.6, 0, { kind: "arrow", base: 2.22, crit: false });
  let blocked = false;
  for (let t = 0; t < 20 && !blocked; t++) {
    w.events = [];
    w.stepProjectiles();
    blocked = w.events.some((e) => e.type === "bot_blocked");
  }
  assert.ok(blocked);
});

test("Передвижение: зомби не залезает на 2 блока, паук карабкается 0.2 за тик; в воде зомби в 4 раза медленнее", () => {
  const w = world(4.5, 4.5);
  const g = w.grid;
  for (let z = 0; z < 32; z++) g.setTerrain(20, z, 2);
  const zb = w.spawn("zombie", 18.5, 16.5);
  for (let t = 0; t < 40; t++) w.moveEntity(zb, 1, 0, mobSpeed("zombie"), zb);
  assert.ok(zb.x < 20, "зомби упёрся в стену");
  const sp = w.spawn("spider", 18.5, 10.5);
  let climbed = 0;
  for (let t = 0; t < 40; t++) {
    w.moveEntity(sp, 1, 0, mobSpeed("spider"), sp);
    if (sp.climbing) climbed++;
  }
  assert.ok(sp.x > 20, "паук перелез стену");
  assert.ok(climbed >= 5, "лез не меньше 5 тиков: блок по 0.2, последний — прыжком");
  g.setLiquid(10, 25, WATER);
  g.setLiquid(11, 25, WATER);
  const wz = w.spawn("zombie", 9.5, 25.5);
  assert.equal(w.spawn("zombie", 10.5, 25.5), null, "в воде мобы не появляются");
  wz.x = 10.2;
  const x0 = wz.x;
  w.moveEntity(wz, 1, 0, mobSpeed("zombie"), wz);
  assert.ok(near(wz.x - x0, mobSpeed("zombie") * WATER_SPEED.walker));
});

test("Бот строит столб: блок под себя раз в 7 тиков, 4 блока за 28 тиков", () => {
  const w = world();
  for (let t = 0; t < 28; t++) w.step(new Map(), { pillar: true });
  assert.equal(w.bot.y, 4);
  assert.equal(w.bot.blocks, 60);
  assert.equal(w.grid.breakable(w.grid.cellAt(w.bot.x, w.bot.z)), 4);
});
