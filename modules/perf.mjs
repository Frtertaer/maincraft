#!/usr/bin/env node
/**
 * Замеры времени отдельно от модульных тестов. В общем прогоне `npm test` файлы идут параллельно, и время одного
 * зависит от соседей по ядрам (внешний критик, раунд 0: цикл Директора p99 18.9 мс при пороге 15 на 4 ядрах).
 * Здесь те же тесты идут по одному файлу и с жёсткими порогами (MAINCRAFT_PERF=1); в `npm test` у их порогов
 * запас ×10 — они ловят поломку (цикл встал, ждёт LLM), а не шум.
 *
 *   cd modules && npm run test:perf
 */
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PERF_TESTS = Object.freeze([
  "ai-director/test/director.test.mjs",
  "ai-director/test/live.test.mjs",
  "ai-director/test/warmup.test.mjs",
  "hardcore-governor/test/governor.test.mjs",
  "show-service/test/service-director.test.mjs",
  "show-service/test/cpu-wait.test.mjs",
  "moderation/test/perf.test.mjs",
]);

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...PERF_TESTS], {
    stdio: "inherit",
    cwd: dirname(fileURLToPath(import.meta.url)),
    env: { ...process.env, MAINCRAFT_PERF: "1" },
  });
  process.exit(r.status ?? 1);
}
