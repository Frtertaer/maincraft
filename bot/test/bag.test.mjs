import test from "node:test";
import assert from "node:assert/strict";
import mcd from "minecraft-data";
import { Inv } from "../src/core/inv.js";

const mc = mcd("1.21.1");
function bag(list) {
  const items = list.map(([name, count], i) => ({ name, count, slot: 9 + i }));
  const ctx = { ticks: 0, tick: async () => {}, survive: { enabled: true }, cells: { mc }, bot: { inventory: { items: () => items, slots: [], emptySlotCount: () => 36 - items.length } } };
  const inv = new Inv(ctx);
  inv.toss = async (it) => { items.splice(items.indexOf(it), 1); };
  return { inv, items };
}
const KIT = [["iron_sword", 1], ["iron_pickaxe", 1], ["shield", 1], ["bucket", 1], ["bucket", 1], ["flint_and_steel", 1], ["crafting_table", 1], ["furnace", 3], ["oak_log", 14], ["cooked_beef", 9], ["bread", 3], ["coal", 20], ["cobblestone", 64], ["feather", 3], ["flint", 2], ["string", 4], ["arrow", 8], ["stick", 1]];

test("six colours of clay in a full bag make way for a stick", async () => {
  const { inv, items } = bag([...KIT, ...["red", "white", "brown", "orange", "yellow", "light_gray"].map((k) => [`${k}_terracotta`, 9]), ["terracotta", 16], ["oak_door", 1], ["rail", 5], ["pumpkin", 1], ["cactus", 3], ["sugar_cane", 4], ["bamboo", 9], ["white_wool", 6], ["oxeye_daisy", 1], ["kelp", 2], ["poppy", 1], ["soul_sand", 6]]);
  assert.equal(inv.freeSlots(), 0);
  assert.equal(await inv.room(4), true);
  for (const [n] of KIT) assert.ok(items.some((i) => i.name === n), n);
});
test("nothing but useful things: the rubble goes, the kit stays", async () => {
  const { inv, items } = bag([...KIT, ...Array.from({ length: 5 }, () => ["stone_pickaxe", 1]), ["netherrack", 64], ["netherrack", 64], ["netherrack", 64], ["netherrack", 64], ["gravel", 5], ["basalt", 64], ["cobblestone", 64], ["cobbled_deepslate", 64], ["iron_helmet", 1], ["charcoal", 3], ["birch_log", 5], ["cooked_porkchop", 8], ["bow", 1]]);
  assert.equal(inv.freeSlots(), 0);
  assert.equal(await inv.room(3), true);
  assert.ok(inv.count("cobblestone") >= 128 && inv.has("oak_log", 14) && inv.has("cooked_beef", 9) && inv.has("bow"));
});
test("the stone for pickaxes is no rubble: spare wood goes before it", async () => {
  const { inv } = bag([...KIT, ["birch_log", 12], ["spruce_log", 16], ["crimson_stem", 8], ["cobblestone", 10], ...Array.from({ length: 5 }, () => ["stone_pickaxe", 1]), ["iron_helmet", 1], ["cooked_porkchop", 8], ["cooked_mutton", 8], ["cooked_chicken", 8], ["bow", 1], ["ender_pearl", 2], ["blaze_rod", 2], ["diamond", 1], ["stone_axe", 1]]);
  assert.equal(inv.freeSlots(), 0);
  assert.equal(await inv.room(2), true);
  assert.ok(inv.count("cobblestone") === 74, String(inv.count("cobblestone")));
  assert.ok(inv.count(/_log$|_stem$/) >= 14);
});
