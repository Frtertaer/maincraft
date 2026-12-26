import test from "node:test";
import assert from "node:assert/strict";
import { findPath, goalXZ, M } from "../src/nav/astar.js";
import { fakeBot } from "./world.mjs";

const TOOLS = { stone_pickaxe: 1, cobblestone: 64 };
/** Rock with a cave between start and goal: x 5..12, y 0..5, z -8..8. */
const cave = (x, y, z) => (x >= 5 && x <= 12 && y >= 0 && y <= 5 && Math.abs(z) <= 8 ? "air" : y < -20 ? "bedrock" : (x === 0 || x === 1) && z === 0 && (y === 0 || y === 1) ? "air" : "stone");
const own = (x, y, z) => z === 0 && x <= 1 && y >= 0 && y <= 1;
const inCave = (p) => p.x >= 5 && p.x <= 12 && p.y >= 0 && p.y <= 5 && Math.abs(p.z) <= 8;

test("without armour the tunnel goes round a cave, not through it", async () => {
  const bot = fakeBot(cave, { items: TOOLS });
  const r = await findPath(bot, { x: 0, y: 0, z: 0 }, goalXZ(18, 0, 1), { own, cave: 60, openAir: Infinity, weight: 3, wet: Infinity, maxNodes: 80000, maxMs: 20000 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.path.filter(inCave), []);
});
test("with the usual prices it takes the short way through", async () => {
  const bot = fakeBot(cave, { items: TOOLS });
  const r = await findPath(bot, { x: 0, y: 0, z: 0 }, goalXZ(18, 0, 1), { own, maxNodes: 80000, maxMs: 20000 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.path.some(inCave));
});
test("out of the middle of a cave the way leads into its wall or floor", async () => {
  const bot = fakeBot(cave, { items: TOOLS });
  const r = await findPath(bot, { x: 6, y: 0, z: 0 }, goalXZ(-8, 0, 1), { own: () => false, cave: 60, openAir: Infinity, weight: 3, maxNodes: 80000, maxMs: 20000 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.path.slice(1).filter(inCave), []);
});
test("under a lily pad the swimmer has to break it", async () => {
  // a pond four deep, pads all over it
  const pond = (x, y, z) => (y < 0 || Math.abs(x) > 3 || Math.abs(z) > 3 ? (y > 4 ? "air" : "dirt") : y < 4 ? "water" : y === 4 ? "lily_pad" : "air");
  const bot = fakeBot(pond, { items: TOOLS });
  const r = await findPath(bot, { x: 0, y: 0, z: 0 }, { done: (x, y) => y >= 3, h: () => 0 }, { maxNodes: 20000, maxMs: 20000 });
  assert.equal(r.ok, true, r.reason);
  const up = r.path.at(-1);
  assert.equal(up.t, M.SWIM_UP);
  assert.ok(r.cost >= 10 + 7 * 3, `cost ${r.cost} does not count the pad`);
});
test("without armour the tunnel does not run along the roof of a cave either", async () => {
  // a flat cave right under the straight line, far too wide to go round on the same level
  const flat = (x, y, z) => (x >= 4 && x <= 12 && y >= -4 && y <= -1 && Math.abs(z) <= 30 ? "air" : (x === 0 || x === 1) && z === 0 && (y === 0 || y === 1) ? "air" : "stone");
  const bot = fakeBot(flat, { items: TOOLS });
  const r = await findPath(bot, { x: 0, y: 0, z: 0 }, goalXZ(18, 0, 1), { own, cave: 60, openAir: Infinity, weight: 3, wet: Infinity, maxNodes: 80000, maxMs: 20000 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(!r.path.some((p) => p.t === M.BRIDGE), "a bridge over the cave");
});
