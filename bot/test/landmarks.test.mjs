import test from "node:test";
import assert from "node:assert/strict";
import { pools } from "../src/core/landmarks.js";

const patch = (x0, z0, w, d, y = 10) => Array.from({ length: w * d }, (_, i) => ({ x: x0 + (i % w), y, z: z0 + Math.floor(i / w) }));

test("a pool needs enough lava close together", () => {
  assert.equal(pools([...patch(0, 0, 4, 3), ...patch(40, 0, 3, 2)]).length, 1); // twelve here, six there
  assert.equal(pools(patch(0, 0, 11, 1)).length, 0);
  assert.equal(pools([...patch(0, 0, 4, 4), ...patch(40, 40, 5, 4, -54)]).length, 2);
});
