/**
 * Сценарии песочницы с Governor и без: каждое семейство смертельно для наивного бота, а под Governor он выживает.
 * Здесь — только dev-сиды (на них настраивались правила); итоговый замер на нетронутых сидах — scripts/bench.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScenario } from "../sim/run.js";
import { FAMILY_NAMES, buildScenario } from "../sim/scenarios.js";

const SEEDS = ["dev0", "dev1"];

test("восемь семейств сценариев, у каждого свой мир, волны и политика", () => {
  assert.equal(FAMILY_NAMES.length, 8);
  for (const f of FAMILY_NAMES) {
    const a = buildScenario(f, "dev0");
    const b = buildScenario(f, "dev0");
    assert.ok(a.world && a.policy && a.ticks > 0, f);
    assert.deepEqual(a.waves, b.waves, `${f}: волны детерминированы`);
    assert.deepEqual(a.world.snapshot().player, b.world.snapshot().player);
  }
});

for (const f of FAMILY_NAMES) {
  test(`${f}: под Governor бот выживает на dev-сидах`, () => {
    for (const seed of SEEDS) {
      const r = runScenario(f, seed, { governed: true });
      assert.equal(r.died, false, `${f} ${seed}: ${r.cause} на тике ${r.ticks}`);
      assert.ok(r.minHp > 0);
    }
  });
}

test("без Governor тот же бот гибнет в большинстве этих прогонов", () => {
  let deaths = 0;
  let n = 0;
  for (const f of FAMILY_NAMES) {
    for (const seed of SEEDS) {
      deaths += runScenario(f, seed, { governed: false }).died ? 1 : 0;
      n++;
    }
  }
  assert.ok(deaths >= n * 0.6, `наивный бот погиб в ${deaths} из ${n}`);
});

test("абляция: без бункера и отрыва осада снова убивает (правила страхуют друг друга, но не заменяют)", () => {
  let base = 0;
  let ablated = 0;
  for (let i = 20; i < 50; i++) {
    base += runScenario("night_siege", `dev${i}`, { governed: true }).died ? 1 : 0;
    ablated += runScenario("night_siege", `dev${i}`, { governed: true, disabled: ["shelter", "breakaway"] }).died ? 1 : 0;
  }
  assert.equal(base, 0);
  assert.ok(ablated > base, `без бункера погибло ${ablated}`);
});
