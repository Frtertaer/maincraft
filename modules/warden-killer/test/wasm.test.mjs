/**
 * Тактика на Rust в WebAssembly против модуля на JS. Готовый tactic.wasm лежит в репозитории, Rust для теста не нужен;
 * что он собран из текущих исходников, проверяет scripts/build-warden-wasm.sh --check.
 *
 *   WARDEN_FIGHTS — боёв с неприятностями (36)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { WardenController } from "../src/controller.js";
import { Episode } from "../src/sim.js";
import { World } from "../src/voxel.js";
import { WasmWardenController, loadWasmTactic } from "../wasm/controller.js";
import { TROUBLES, TroubledFight } from "./troubles.mjs";

const FIGHTS = Number(process.env.WARDEN_FIGHTS || 36);

/** Чем занята тактика и что делает: null, false и отсутствие поля — одно и то же «нет». */
function decisionOf({ phase, mode, plan }, action) {
  const done = Object.entries(action).filter(([, value]) => value !== undefined && value !== null && value !== false);
  const inShelter = phase === "engage" && plan && plan.type !== "pillar";
  // JS называет режим в укрытии со второго тика, а до укрытия его нет
  return { phase, mode: inShelter ? (mode ?? "hold") : null, plan: plan?.type ?? null, ...Object.fromEntries(done) };
}

test("решения WASM и JS совпадают на каждом тике, что бы ни случилось в бою", () => {
  const plans = new Set();
  const seen = {};
  for (let i = 0; i < FIGHTS; i++) {
    const fight = new TroubledFight(i);
    const first = fight.observe();
    const js = new WardenController(first, fight.params);
    const wasm = new WasmWardenController(first, fight.params);
    while (!fight.over) {
      const observation = fight.observe();
      const action = js.tick(observation);
      const [expected, got] = [decisionOf(js, action), decisionOf(wasm, wasm.tick(observation))];
      if (!isDeepStrictEqual(got, expected)) assert.deepEqual(got, expected, `бой ${i} (${fight.trouble}), тик ${fight.ep.tick}`);
      fight.step(action);
    }
    const summary = js.planSummary();
    assert.deepEqual(wasm.planSummary(), summary, `бой ${i} (${fight.trouble})`);
    plans.add(summary.type);
    for (const event of ["shots", "replans", "trips", "excursions", "distractions", "rejected"]) seen[event] = (seen[event] ?? 0) + summary[event];
  }
  if (FIGHTS >= 2 * TROUBLES.length) {
    // бои дошли до всего, что умеет тактика
    assert.deepEqual([...plans].sort(), ["none", "pillar", "spot", "tunnel"]);
    for (const [event, count] of Object.entries(seen)) assert.ok(count > 0, event);
  }
});

test("модуль загружается раз на процесс и ничего не просит у Node", () => {
  assert.equal(loadWasmTactic(), loadWasmTactic());
  assert.deepEqual(WebAssembly.Module.imports(loadWasmTactic().module), []);
});

test("паника в Rust — ошибка с её текстом, а не безымянный unreachable", () => {
  const observation = new Episode({ seed: "val0" }).observe();
  const world = { sx: -1, sy: 1, sz: 1, cells: new Uint8Array(0), version: 0 };
  assert.throws(() => new WasmWardenController({ ...observation, world }), /тактика \(WASM\): panicked at crates\/warden\/src\/voxel\.rs:\d+:\d+:\nразмер мира/);
});

test("после паники экземпляр мёртв и помнит её причину", () => {
  const tactic = new WebAssembly.Instance(loadWasmTactic().module).exports;
  const error = () => Buffer.from(tactic.memory.buffer, tactic.error(), tactic.error_len()).toString("utf8");
  tactic.world(8, 8, 8);
  for (let call = 0; call < 2; call++) {
    assert.throws(() => tactic.tick(), WebAssembly.RuntimeError);
    assert.match(error(), /сначала start/, `вызов ${call}`);
  }
});

test("мир другого размера посреди боя — ошибка: память под него уже занята", () => {
  const observation = new Episode({ seed: "val0" }).observe();
  const wasm = new WasmWardenController(observation);
  assert.throws(() => wasm.tick({ ...observation, world: new World(8, 8, 8) }), /размер мира сменился/);
  assert.doesNotThrow(() => wasm.tick(observation), "прежний мир на месте");
});
