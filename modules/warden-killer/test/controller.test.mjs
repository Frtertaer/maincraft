import { test } from "node:test";
import assert from "node:assert/strict";
import { Episode, runEpisode } from "../src/sim.js";
import { ANALYSIS_BUDGET, DEFAULT_PARAMS, PARAM_SPACE, WardenController, controllerFactory } from "../src/controller.js";
import { warmup } from "../src/warmup.js";

test("Параметры по умолчанию лежат в своих диапазонах", () => {
  for (const [k, [lo, hi, def]] of Object.entries(PARAM_SPACE)) {
    assert.ok(lo <= def && def <= hi, k);
    assert.equal(DEFAULT_PARAMS[k], def);
  }
});

test("Контроллер побеждает на фиксированных сидах, прогон детерминирован", () => {
  for (const seed of ["p0", "p1"]) {
    const a = runEpisode({ seed, makeController: controllerFactory() });
    const b = runEpisode({ seed, makeController: controllerFactory() });
    assert.equal(a.outcome, "win", `${seed}: ${a.outcome}`);
    assert.equal(a.wardenHp <= 0, true);
    assert.deepEqual(a, b);
  }
});

test("Анализ арены: за тик не больше ANALYSIS_BUDGET + одна порция, позиция выбрана за ≤ 60 тиков", () => {
  const ep = new Episode({ seed: "p2" });
  const ctl = new WardenController(ep.observe(), {});
  let ticks = 0;
  while (ctl.phase === "analyze") {
    ep.step(ctl.tick(ep.observe()) ?? {});
    ticks++;
    assert.ok(ctl.sa.lastUsed < ANALYSIS_BUDGET + 200, `used ${ctl.sa.lastUsed}`);
  }
  assert.ok(ticks <= 60, `ticks ${ticks}`);
  assert.ok(ctl.plan && ["pillar", "tunnel", "spot"].includes(ctl.plan.type));
});

test("Прогрев JIT: заданное число тиков на служебном сиде", () => {
  const r = warmup({ episodes: 1, maxTicks: 60 });
  assert.equal(r.episodes, 1);
  assert.equal(r.ticks, 60);
});
