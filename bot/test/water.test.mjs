import test from "node:test";
import assert from "node:assert/strict";
import { findPath, M } from "../src/nav/astar.js";
import { fakeBot } from "./world.mjs";

// a pool under a stone ceiling, air only over (1, 60)
const block = (x, y, z) => (z === 0 && x >= 0 && x <= 4 && y >= 58 && y <= 60 ? "water" : x === 1 && y === 61 && z === 0 ? "air" : "stone");
test("out of a flooded pocket the rock is dug from where the head has air", async () => {
  const bot = fakeBot(block, { items: { stone_pickaxe: 1, cobblestone: 64 }, at: [1, 60, 0] });
  const goal = { done: (x, y) => x >= 7 && y >= 61, h: (x) => Math.max(0, 7 - x) * 5 };
  const r = await findPath(bot, { x: 1, y: 60, z: 0 }, goal, { canDig: true, canPlace: true, maxNodes: 20000 });
  assert.equal(r.ok, true);
  let was = r.path[0];
  for (const p of r.path.slice(1)) {
    const swims = (q) => block(q.x, q.y, q.z) === "water", wetHead = swims(was) && block(was.x, was.y + 1, was.z) !== "air";
    const digs = [p.y, p.y + 1].some((y) => block(p.x, y, p.z) === "stone");
    assert.ok(!(wetHead && digs), `digs with the head under water at ${was.x},${was.y}`);
    was = p;
  }
});
