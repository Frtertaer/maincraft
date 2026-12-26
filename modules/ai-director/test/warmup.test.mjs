// Прогрев живого Директора (live/warmup.js): шаги порциями, все пути кода, показ не меняется, первые шаги быстрые.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { WarmUp, WARMUP } from "../live/warmup.js";
import { CharacterEngine } from "../../character-engine/src/engine.js";

// Порог времени жёсткий только в замере (npm run test:perf); в общем параллельном прогоне — запас ×10, один процесс.
const PERF = process.env.MAINCRAFT_PERF === "1";
const run = promisify(execFile);

test("Прогрев: порции не держат цикл событий, шагов ровно сколько просили, отряды и охотники дошли до боя", () => {
  const w = new WarmUp({ engineFor: (now) => new CharacterEngine({ seed: "warm-up", now }) });
  assert.equal(w.steps, WARMUP.steps);
  let slices = 1;
  while (!w.slice()) {
    slices++;
    assert.ok(w.done < WARMUP.steps);
  }
  assert.equal(w.done, WARMUP.steps);
  assert.ok(slices > 10, `порций ${slices}: работа разбита`);
  assert.equal(w.slice(), true, "после конца — ничего не делает");
  assert.equal(w.done, WARMUP.steps);
  const horde = w.horde.live;
  const alien = w.alien.live;
  assert.equal(horde.alive(), WARMUP.mobs, "сцена отрядов набрана");
  assert.ok(horde.stats.terrain >= 2 && horde.stats.reanchors >= 1, "срезы и переезд карты");
  assert.ok(horde.stats.dropped.died >= 1, "мобы гибнут от ударов стримера");
  assert.ok(alien.stats.windups >= 1 && alien.stats.lunges >= 1, `охотники предупреждают и бьют: ${JSON.stringify(alien.stats)}`);
  assert.ok(w.horde.engine.counters.lines + w.alien.engine.counters.lines > 0, "личности говорят (Система A)");
});

test("Прогрев: одинаков от запуска к запуску, на быстрой и на занятой машине; работает без Системы A", (t) => {
  const stats = () => {
    const w = new WarmUp({ steps: 400 });
    while (!w.slice(1000));
    return [w.horde.live.stats, w.alien.live.stats];
  };
  const want = stats();
  assert.deepEqual(stats(), want);
  // каждый взгляд на часы — ещё 3 мс: шаги дольше бюджета тика (2 мс), в показе такты мозгов растянулись бы
  let ms = 0;
  t.mock.method(performance, "now", () => (ms += 3));
  assert.deepEqual(stats(), want, "прогрев делает одну и ту же работу, сколько бы она ни заняла");
});

test("Первые 200 шагов показа после прогрева: p99 < 2 мс, у холодного процесса — дольше", async () => {
  const script = fileURLToPath(new URL("./fixtures/first-steps.mjs", import.meta.url));
  const measure = async (steps) => JSON.parse((await run(process.execPath, [script, String(steps)])).stdout);
  if (!PERF) {
    const { p99 } = await measure(WARMUP.steps);
    assert.ok(p99 < 20, `p99 ${p99.toFixed(3)} мс`);
    return;
  }
  // медиана трёх процессов: один затор хоста (гипервизор, соседи) не решает
  const cold = [];
  const warm = [];
  for (let k = 0; k < 3; k++) {
    cold.push(await measure(0));
    warm.push(await measure(WARMUP.steps));
  }
  const mid = (xs) => xs.map((x) => x.p99).sort((a, b) => a - b)[1];
  const detail = JSON.stringify({ cold, warm });
  assert.ok(mid(warm) < 2, `после прогрева p99 ${mid(warm).toFixed(3)} мс: ${detail}`);
  assert.ok(mid(warm) < mid(cold), `прогрев не помог: ${detail}`);
});
