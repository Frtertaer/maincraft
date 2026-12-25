import test from "node:test";
import assert from "node:assert/strict";
import { Inv } from "../src/core/inv.js";

const FOOD = { cooked_beef: { foodPoints: 8 }, beef: { foodPoints: 3 }, rotten_flesh: { foodPoints: 4 } };
function bag(list) {
  let items = list.map(([name, count]) => ({ name, count, maxDurability: null }));
  const log = [];
  const bot = { registry: { foodsByName: FOOD }, inventory: { items: () => items, slots: [], emptySlotCount: () => 36 - items.length }, async tossStack(i) { log.push(i.name); items = items.filter((x) => x !== i); } };
  const inv = new Inv({ bot, cells: { mc: { foodsByName: FOOD } }, journal: { log() {} }, survive: { enabled: true }, quietly: (_, f) => f(), tick: async () => {} });
  return { inv, log };
}
const full = (first) => [...first, ...Array.from({ length: 36 - first.length }, () => ["iron_ingot", 64])];

test("a bag full of useful things still gets a slot for the next craft", async () => {
  const { inv, log } = bag(full([["flint", 3], ["iron_pickaxe", 1], ["cobblestone", 64], ["cobbled_deepslate", 12], ["oak_log", 40], ["cooked_beef", 9], ["shield", 1], ["white_wool", 5]]));
  assert.equal(await inv.tidy({ keepFree: 2 }), true);
  assert.deepEqual(log, ["white_wool", "cobbled_deepslate"]); // first what the run never uses, then the smaller stack of stone
  for (const n of ["flint", "iron_pickaxe", "cooked_beef", "oak_log", "shield"]) assert.ok(inv.has(n), n);
});

test("what the run needs stays, even if no slot comes free", async () => {
  const { inv, log } = bag(full([["flint", 1], ["cobblestone", 40], ["cooked_beef", 9], ["oak_log", 6]]));
  assert.equal(await inv.tidy({ keepFree: 2 }), false);
  assert.deepEqual(log, []);
});

test("a bag with room is left alone", async () => {
  const { inv, log } = bag([["white_wool", 5], ["cobblestone", 64]]);
  assert.equal(await inv.tidy({ keepFree: 4 }), true);
  assert.deepEqual(log, []);
});
