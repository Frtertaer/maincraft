import test from "node:test";
import assert from "node:assert/strict";
import { Runner } from "../src/core/stage.js";
import { Alarm, Dead, Fail } from "../src/core/errors.js";
import { Journal } from "../src/core/journal.js";

const fake = () => {
  const c = { ticks: 0, handled: [], inv: new Set(), bot: { health: 20, food: 20 }, journal: new Journal({ echo: false }), where: () => [0, 0, 0], nav: { halt() {} } };
  c.survive = { handle: async (t) => { c.handled.push(t.kind); } };
  c.tick = async (n = 1) => { c.ticks += n; };
  return c;
};

test("stages run in order until their result exists", async () => {
  const c = fake();
  const s = (name) => ({ name, done: (x) => x.inv.has(name), run: async (x) => { await x.tick(5); x.inv.add(name); } });
  const r = new Runner(c, [s("a"), s("b"), s("c")]);
  assert.deepEqual(await r.run(), { ok: true, stage: "c" });
  assert.equal(r.table.a.attempts, 1);
});

test("a lost result brings its stage back", async () => {
  const c = fake();
  let lost = false;
  const a = { name: "a", done: (x) => x.inv.has("a"), run: async (x) => { x.inv.add("a"); } };
  const b = { name: "b", done: (x) => x.inv.has("b"), run: async (x) => { if (!lost) { lost = true; x.inv.delete("a"); throw new Fail("dropped"); } x.inv.add("b"); } };
  const r = new Runner(c, [a, b]);
  assert.equal((await r.run()).ok, true);
  assert.equal(r.table.a.attempts, 2);
  assert.deepEqual(r.table.b.fails, { dropped: 1 });
});

test("an alarm goes to the survival layer and the step starts again", async () => {
  const c = fake();
  let n = 0;
  const a = { name: "a", done: (x) => x.inv.has("a"), run: async (x) => { if (n++ < 2) throw new Alarm({ kind: "mob" }); x.inv.add("a"); } };
  assert.equal((await new Runner(c, [a]).run()).ok, true);
  assert.deepEqual(c.handled, ["mob", "mob"]);
});

test("gives up with the reason of the last failure, never silently", async () => {
  const c = fake();
  const a = { name: "a", attempts: 3, done: () => false, run: async () => { throw new Fail("no_iron"); } };
  assert.deepEqual(await new Runner(c, [a]).run(), { ok: false, stage: "a", reason: "no_iron" });
  const b = { name: "b", attempts: 1, done: () => false, run: async () => {} };
  assert.equal((await new Runner(c, [b]).run()).reason, "no_result");
});

test("death ends the run, ready() blocks it, `until` stops it", async () => {
  const c = fake();
  const dead = { name: "a", done: () => false, run: async () => { throw new Dead(); } };
  assert.equal((await new Runner(c, [dead]).run()).reason, "dead");
  const blocked = { name: "b", done: () => false, ready: () => "no_pickaxe", run: async () => {} };
  assert.equal((await new Runner(c, [blocked]).run()).reason, "not_ready:no_pickaxe");
  const ok = { name: "ok", done: () => true, run: async () => {} };
  assert.equal((await new Runner(c, [ok, dead], { until: "ok" }).run()).ok, true);
});
