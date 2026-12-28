import test from "node:test";
import assert from "node:assert/strict";
import { emptied, heed } from "../src/nether/roam.js";
import { Inv } from "../src/core/inv.js";

const ctx = (memory) => ({ memory, remember(o) { Object.assign(memory, o); }, journal: { log() {} }, where: () => [0, 0, 0] });

test("a blaze by a fortress that was searched to the end is no hint of a new one", () => {
  const m = { emptyForts: [{ x: 100, z: 100 }] };
  heed(ctx(m), { x: 150, y: 60, z: 120 });
  assert.equal(m.fortHint, undefined);
  heed(ctx(m), { x: 400, y: 60, z: 120 });
  assert.deepEqual([m.fortHint.x, m.fortHint.z], [400, 120]);
  assert.equal(emptied({}, { x: 1, z: 1 }), false);
});

test("rubble: earth first, then too much netherrack, stone for tools last", () => {
  const bag = (o) => new Inv({ survive: { enabled: true }, bot: { reserve: 96, inventory: { slots: [], items: () => Object.entries(o).flatMap(([name, list]) => list.map((count) => ({ name, count }))) } } });
  assert.equal(bag({ dirt: [5], granite: [40], netherrack: [64, 64, 64], cobblestone: [64] }).rubble().name, "dirt");
  assert.equal(bag({ granite: [40], netherrack: [64, 64, 64], cobblestone: [64] }).rubble().name, "netherrack");
  assert.equal(bag({ granite: [40], cobblestone: [64] }).rubble(true).name, "granite");
  assert.equal(bag({ granite: [40], cobblestone: [64] }).rubble(), null);
});
