import { test } from "node:test";
import assert from "node:assert/strict";
import { Grid } from "../src/grid.js";
import { PLAYER_SPEED } from "../src/mobs.js";
import { MenaceGauge } from "../src/menace.js";
import { World, BOT, FOODS } from "../sim/world.js";
import { HunterSession, runSession } from "../sim/hunter.js";

/** Открытое поле 32×32, бот в центре. */
function world(seed = "t") {
  return new World({ grid: new Grid(32, 32), seed, botStart: { x: 16.5, z: 16.5 } });
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const NO_ORDERS = new Map();

test("Подкрадывание: ввод × 0.3 (1.3 блока/с), шаги без шума, бег невозможен", () => {
  assert.ok(near(PLAYER_SPEED.sneak * 20, 1.295, 0.005));
  assert.ok(near(PLAYER_SPEED.sneak / PLAYER_SPEED.walk, 0.3));
  const walk = world();
  const sneak = world();
  let walkNoise = 0;
  let sneakNoise = 0;
  for (let t = 0; t < 60; t++) {
    walk.step(NO_ORDERS, { move: { x: 1, z: 0 } });
    sneak.step(NO_ORDERS, { move: { x: 1, z: 0 }, sneak: true, sprint: true });
    walkNoise += walk.noises.filter((n) => n.kind === "step" || n.kind === "sprint").length;
    sneakNoise += sneak.noises.filter((n) => n.kind === "step" || n.kind === "sprint").length;
    assert.equal(sneak.bot.sprinting, false, "крадущийся не бежит");
    assert.equal(sneak.bot.sneaking, true);
  }
  const dw = walk.bot.x - 16.5;
  const ds = sneak.bot.x - 16.5;
  assert.ok(dw > 0 && ds > 0);
  assert.ok(near(ds / dw, 0.3, 0.02), `отношение ${ds / dw}`);
  assert.ok(near((ds / 60) * 20, 1.295, 0.1), `скорость ${(ds / 60) * 20}`);
  assert.ok(walkNoise > 0, "шаги слышны");
  assert.equal(sneakNoise, 0, "крадущийся беззвучен");
  // без sneak в следующем тике — обычный шаг
  sneak.step(NO_ORDERS, { move: { x: 1, z: 0 } });
  assert.equal(sneak.bot.sneaking, false);
});

test("Еда: стейк 8 и 12.8, гнилая плоть 4 и 0.8 с Голодом (шанс 0.8, 30 с, истощение 0.005 за тик)", () => {
  assert.equal(FOODS.steak.food, BOT.steakFood);
  assert.equal(FOODS.steak.hunger, null);
  assert.deepEqual({ ...FOODS.rotten_flesh.hunger }, { chance: 0.8, ticks: 600, exhaustion: 0.005 });
  const eat = (w) => {
    for (let t = 0; t < BOT.eatTicks; t++) w.step(NO_ORDERS, { eat: true });
  };
  const s = world("steak");
  s.bot.food = 10;
  s.bot.saturation = 0;
  eat(s);
  assert.equal(s.bot.food, 18);
  assert.ok(near(s.bot.saturation, Math.min(18, BOT.steakSaturation)));
  assert.equal(s.bot.effects.hunger, 0);
  let hungry = 0;
  const N = 200;
  for (let k = 0; k < N; k++) {
    const w = world(`rot${k}`);
    w.bot.food = 10;
    w.bot.saturation = 0;
    w.bot.foodKind = "rotten_flesh";
    eat(w);
    assert.equal(w.bot.food, 14);
    assert.ok(near(w.bot.saturation, 0.8));
    assert.equal(w.bot.stats.steaksEaten, 1);
    if (w.bot.effects.hunger > 0) {
      hungry++;
      assert.equal(w.bot.effects.hunger, 600);
    }
  }
  assert.ok(hungry / N > 0.72 && hungry / N < 0.88, `доля Голода ${hungry / N}`);
  // Голод: 0.005 истощения за тик, эффект убывает
  const h = world("hunger");
  h.bot.effects.hunger = 100;
  h.bot.exhaustion = 0;
  for (let t = 0; t < 10; t++) h.step(NO_ORDERS, {});
  assert.ok(near(h.bot.exhaustion, 0.05, 1e-9), `истощение ${h.bot.exhaustion}`);
  assert.equal(h.bot.effects.hunger, 90);
});

test("Всплеск угрозы: шкала растёт (не выше 1), разведка → давление, события уходят с ближайшим тиком", () => {
  const g = new MenaceGauge();
  assert.equal(g.surge(0.2), "pressure");
  assert.ok(near(g.menace, 0.2));
  assert.equal(g.phase, "pressure");
  assert.equal(g.phaseTime, 0);
  assert.equal(g.surge(0.5), null, "из давления фаза не меняется");
  assert.ok(near(g.menace, 0.7));
  g.surge(5);
  assert.equal(g.menace, 1);
  assert.equal(g.peakMenace, 1);
  g.surge(-3);
  g.surge("много");
  assert.equal(g.menace, 1, "отрицательный и нечисловой всплеск ничего не делают");
  assert.deepEqual(g.history.at(-1), [0, "pressure"]);

  const s = new HunterSession({ strategy: "mixed", seed: "surge" });
  const r = s.dir.surge(0.3);
  assert.equal(r.phase, "pressure");
  assert.equal(r.changed, true);
  assert.deepEqual(
    s.dir.carry.map((e) => e.type),
    ["phase", "surge"],
  );
  const r2 = s.dir.surge(0.1);
  assert.equal(r2.changed, false);
  s.step();
  assert.equal(s.dir.carry.length, 0, "события ушли с тиком");
});

test("forceSpawn с точкой хоста: моб в выбранной клетке, занятая клетка — сосед до 3 блоков, предел живых", () => {
  const s = new HunterSession({ strategy: "mixed", seed: "spawn-at" });
  const g = s.world.grid;
  // свободная клетка пола в 16 блоках от бота
  const b = s.world.bot;
  let at = null;
  for (let a = 0; a < 64 && !at; a++) {
    const j = g.cellAt(b.x + Math.cos(a / 10) * 16, b.z + Math.sin(a / 10) * 16);
    if (s.dir.standable(j)) at = { x: (j % g.w) + 0.5, z: Math.floor(j / g.w) + 0.5 };
  }
  assert.ok(at);
  const b1 = s.dir.forceSpawn("zombie", { at, opts: { tag: "chaos" } });
  const m1 = s.world.byId.get(b1.id);
  assert.equal(m1.x, at.x);
  assert.equal(m1.z, at.z);
  const b2 = s.dir.forceSpawn("zombie", { at });
  const m2 = s.world.byId.get(b2.id);
  assert.notEqual(g.cellAt(m2.x, m2.z), g.cellAt(m1.x, m1.z), "занятая клетка не повторяется");
  assert.ok(Math.hypot(m2.x - at.x, m2.z - at.z) <= 3 * Math.SQRT2 + 1e-9);
  s.dir.maxAlive = s.dir.mobs.size;
  assert.equal(s.dir.forceSpawn("zombie", { at }), null, "предел живых мобов соблюдается");
  assert.throws(() => s.dir.forceSpawn("dragon", { at }), /неизвестный вид/);
});

test("HunterSession по шагам = runSession (тот же итог при том же сиде)", () => {
  const a = runSession({ strategy: "pillar", seed: "eq", ticks: 600 });
  const s = new HunterSession({ strategy: "pillar", seed: "eq", ticks: 600 });
  for (let t = 1; t <= 600; t++) if (!s.step()) break;
  const b = s.finish();
  assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)));
  // своя политика бота вместо стратегии
  let calls = 0;
  const c = new HunterSession({ strategy: "pillar", seed: "eq", ticks: 20, policy: () => ({ act: () => (calls++, {}) }) });
  for (let t = 1; t <= 20; t++) c.step();
  assert.equal(calls, 20);
});
