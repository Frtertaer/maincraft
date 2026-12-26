import { test } from "node:test";
import assert from "node:assert/strict";
import { EvalPool } from "../src/evalpool.js";

test("EvalPool: результаты в порядке заданий и совпадают при любом числе воркеров и на любом движке; fresh — новый воркер на эпизод", async () => {
  const jobs = ["p0", "p1", "p2"].map((seed) => ({ seed, maxTicks: 80 }));
  const a = new EvalPool({ size: 2 });
  const ra = await a.run(jobs);
  await a.close();
  const b = new EvalPool({ size: 1, fresh: true });
  const rb = await b.run(jobs);
  const spawned = b.spawned;
  await b.close();
  const wasm = new EvalPool({ size: 1, engine: "wasm" });
  const onWasm = await wasm.run(jobs);
  await wasm.close();
  assert.deepEqual(
    ra.map((r) => r.seed),
    ["p0", "p1", "p2"],
  );
  assert.ok(ra.every((r) => r.ticks === 80 && r.outcome !== "crash"));
  assert.deepEqual(rb, ra);
  assert.deepEqual(onWasm, ra);
  assert.throws(() => new EvalPool({ engine: "lua" }), /движок тактики "lua"/);
  assert.equal(spawned, 1 + jobs.length);
});

test("EvalPool: эпизод дольше timeoutMs — падение «timeout», воркер пересоздаётся, следующие задания идут", async () => {
  const pool = new EvalPool({ size: 1, timeoutMs: 1 });
  const [r] = await pool.run([{ seed: "p0" }]);
  pool.timeoutMs = 0;
  const [r2] = await pool.run([{ seed: "p1", maxTicks: 20 }]);
  await pool.close();
  assert.equal(r.outcome, "crash");
  assert.match(r.error, /timeout/);
  assert.equal(r2.seed, "p1");
  assert.equal(r2.ticks, 20);
});
