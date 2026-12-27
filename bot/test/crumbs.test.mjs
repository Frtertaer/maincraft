import test from "node:test";
import assert from "node:assert/strict";
import { mark } from "../src/nether/crumbs.js";

test("the marks of the way home: spaced, and a loop is forgotten", () => {
  let l = [];
  for (let x = 0; x <= 40; x++) l = mark(l, [x, 100, 0]);
  assert.equal(l.length, 9);
  for (let z = 0; z <= 20; z++) l = mark(l, [40, 100, z]);
  for (let x = 40; x >= 20; x--) l = mark(l, [x, 100, 20]);
  for (let z = 20; z >= 0; z--) l = mark(l, [20, 100, z]);
  assert.deepEqual(l[l.length - 1], [20, 100, 0]);
  assert.equal(l.length, 5);
});
test("walking back along the marks eats them", () => {
  let l = [];
  for (let x = 0; x <= 60; x++) l = mark(l, [x, 100, 0]);
  for (let x = 60; x >= 0; x--) l = mark(l, [x, 100, 0]);
  assert.ok(l.length <= 2, String(l.length));
});
