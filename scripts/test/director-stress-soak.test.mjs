// director-stress.mjs --soak (R1.h): окно по телеметрии и кольцу хоста, пороги в каждом окне. Живой прогон — в CI
// (задание soak в live-nightly.yml); здесь — разбор окна и проверки на подставных данных, без Paper.
import { test } from "node:test";
import assert from "node:assert/strict";
import { soakWindow, soakChecks, SOAK_WINDOW_S, THRESH } from "../../server-pack/scripts/director-stress.mjs";

function telemetry(from, seconds, { tps = 20, mspt = 4, alive = 24 } = {}) {
  const out = [];
  for (let i = 1; i <= seconds; i++) {
    out.push({ at: from + i * 1000, tick: Math.round(i * tps), ts: from + i * 1000, d: { msptLast: Array(Math.round(tps)).fill(mspt), director: alive } });
  }
  return out;
}

test("soakWindow: TPS по счётчику тиков, MSPT, живые, шаг Системы B за окно, память", () => {
  const t0 = 1_000_000;
  const ctx = { soakT0: t0, telemetry: telemetry(t0, SOAK_WINDOW_S, { tps: 20, mspt: 5, alive: 23 }), server: { proc: { pid: process.pid } } };
  const host = { stepMs: Array(5000).fill(0.4) };
  const w = soakWindow(ctx, host, t0, t0 + SOAK_WINDOW_S * 1000, [22, 23, 24]);
  assert.equal(w.t, SOAK_WINDOW_S);
  assert.equal(w.tps, 20);
  assert.equal(w.mspt.p99, 5);
  assert.equal(w.alive.median, 23);
  assert.equal(w.botSees.median, 23);
  assert.equal(w.stepMs.n, SOAK_WINDOW_S * 20, "шаги только за окно, не всё кольцо");
  assert.equal(w.stepMs.p99, 0.4);
  if (process.platform === "linux") assert.ok(w.paperRssMiB > 0, "RSS из /proc");
  assert.ok(w.heapMiB > 0);
});

test("soakChecks: провал в одном окне виден с его временем; одно окно — мало", () => {
  const good = { tps: 20, mspt: { p99: 6 }, alive: { median: 24, max: 27 }, stepMs: { p99: 0.8 } };
  const run = (windows) => {
    const checks = [];
    soakChecks("тест", windows, (name, ok, detail) => checks.push({ name, ok, detail }));
    return checks;
  };
  let c = run([{ ...good, t: 60 }, { ...good, t: 120 }, { ...good, t: 180 }]);
  assert.ok(c.every((x) => x.ok), JSON.stringify(c));
  c = run([{ ...good, t: 60 }, { ...good, t: 120, tps: THRESH.tps - 0.5 }, { ...good, t: 180, stepMs: { p99: THRESH.stepP99 + 1 } }]);
  const byName = (re) => c.find((x) => re.test(x.name));
  assert.equal(byName(/TPS/).ok, false);
  assert.deepEqual(byName(/TPS/).detail.failedAt, [120]);
  assert.equal(byName(/шаг Системы B/).ok, false);
  assert.deepEqual(byName(/шаг Системы B/).detail.failedAt, [180]);
  assert.equal(byName(/MSPT/).ok, true);
  assert.equal(run([{ ...good, t: 60 }])[0].ok, false, "одно окно — не долгий прогон");
});
