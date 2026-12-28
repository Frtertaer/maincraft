import test from "node:test";
import assert from "node:assert/strict";
import { findPath, M } from "../src/nav/astar.js";
import { Walker } from "../src/nav/walk.js";
import { fakeBot, stateOf } from "./world.mjs";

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

// a flooded passage two blocks high, an amethyst bud on its bottom at x = 3
test("a bud that lifts the swimmer into the ceiling is dug away", async () => {
  const bud = stateOf("medium_amethyst_bud", { facing: "up", waterlogged: true });
  const pass = (x, y, z) => (z === 0 && x >= 0 && x <= 6 && (y === 50 || y === 51) ? (x === 3 && y === 50 ? bud : "water") : z === 0 && x >= 7 && (y === 50 || y === 51) ? "air" : "stone");
  const bot = fakeBot(pass, { items: { stone_pickaxe: 1 }, at: [0, 50, 0] });
  const r = await findPath(bot, { x: 0, y: 50, z: 0 }, { done: (x) => x >= 7, h: (x) => Math.max(0, 7 - x) * 5 }, { maxNodes: 20000 });
  assert.equal(r.ok, true, r.reason);
  const i = r.path.findIndex((p) => p.x === 3);
  assert.equal(r.path[i].t, M.SWIM);
  const digs = Walker.prototype._needs.call({ bot }, r.path[i - 1], r.path[i]);
  assert.deepEqual(digs.map((d) => [d.x, d.y, d.z]), [[3, 50, 0]]);
});
