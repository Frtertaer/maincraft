import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { findPath, goalNear } from "../src/nav/astar.js";

const require = createRequire(new URL("../../agent/package.json", import.meta.url));
const registry = require("prismarine-registry")("1.21.1");
const id = (n) => registry.blocksByName[n].defaultState;

/** A world made of a function (x, y, z) -> block name, everything else is bedrock. */
function bot(at) {
  const state = (x, y, z) => { const n = at(x, y, z); return typeof n === "number" ? n : id(n ?? "bedrock"); };
  const column = (cx, cz) => ({ sections: Array.from({ length: 24 }, (_, s) => ({ data: { get: (i) => state(cx * 16 + (i & 15), s * 16 - 64 + (i >> 8), cz * 16 + ((i >> 4) & 15)) } })) });
  return { registry, version: "1.21.1", game: { minY: -64, height: 384, dimension: "overworld" }, world: { getColumn: column }, inventory: { items: () => [], slots: [] }, entity: {}, entities: {} };
}
/** A corridor along x: air, then `n` flooded cells up to the roof, then air. */
const corridor = (n) => bot((x, y, z) => (z !== 0 || y < 10 || y > 11 || x < -5 || x > n + 5 ? null : x >= 0 && x < n ? "water" : "air"));

test("a short dive is a way, a long one is not", async () => {
  const to = (n) => goalNear(n + 3, 10, 0, 1);
  assert.equal((await findPath(corridor(6), { x: -3, y: 10, z: 0 }, to(6), { canDig: false })).ok, true);
  assert.equal((await findPath(corridor(25), { x: -3, y: 10, z: 0 }, to(25), { canDig: false })).ok, false);
});

test("under water with little air left the plan stays inside that air", async () => {
  const b = corridor(25);
  const near = await findPath(b, { x: 5, y: 10, z: 0 }, goalNear(-3, 10, 0, 1), { canDig: false, air: 150, reserve: 30 });
  const far = await findPath(b, { x: 5, y: 10, z: 0 }, goalNear(28, 10, 0, 1), { canDig: false, air: 150, reserve: 30 });
  assert.equal(near.ok, true);
  assert.equal(far.ok, false);
});

test("swimming against the stream costs more than with it", async () => {
  const src = registry.blocksByName.water.minStateId;
  // the source is at x = 0, the water runs towards x = 7
  const b = bot((x, y, z) => (z !== 0 || y < 10 || y > 11 || x < 0 || x > 7 ? null : y === 10 ? src + x : "air"));
  const cost = async (from, to) => (await findPath(b, { x: from, y: 10, z: 0 }, goalNear(to, 10, 0, 0), { canDig: false })).cost;
  assert.ok((await cost(6, 1)) > (await cost(1, 6)) + 60);
});
