// Геометрия отливки: форма рамки, порядок ниш и то, что вода касается каждой ниши сбоку или сверху.
import test from "node:test";
import assert from "node:assert/strict";
import { Frame, INSIDE, NICHES, WATER_AT } from "../src/stages/portal.js";

const SITES = [[1, 0, 0, 1], [1, 0, 0, -1], [0, 1, 1, 0], [0, 1, -1, 0]].map(([ux, uz, wx, wz]) => new Frame({ x: -37, y: -50, z: 12, ux, uz, wx, wz }));
const key = (a) => a.join();

test("local coordinates come back from world coordinates on every heading", () => {
  for (const fr of SITES) for (let u = -1; u <= 4; u++) for (let v = -2; v <= 5; v++) for (let w = -1; w <= 1; w++) {
    const p = fr.at(u, v, w);
    assert.deepEqual(fr.local(p.x, p.y, p.z).map((n) => n + 0), [u, v, w]);
  }
});

test("ten niches are the smallest frame a portal needs: no corners, no doubles", () => {
  const want = [[1, -1], [2, -1], [1, 3], [2, 3], ...[0, 1, 2].flatMap((v) => [[0, v], [3, v]])];
  assert.deepEqual(NICHES.map((n) => key(n.at)).sort(), want.map(key).sort());
});

test("running water touches every niche from the side or from above at the moment it is filled", () => {
  const solid = new Set(NICHES.map((n) => key(n.at))); // not cut yet, or already obsidian
  for (const n of NICHES) {
    const [su, sv] = WATER_AT[n.water];
    // water falls while it can and spreads where it lands; inside the room every cell below the source and the floor get wet
    const wet = new Set([key([su, sv])]);
    if (n.water === "top") { wet.add("2,3"); wet.add("1,3"); }
    for (let v = sv; v >= 0; v--) if (INSIDE.some((c) => key(c) === key([su, v]))) wet.add(key([su, v]));
    for (const c of INSIDE) if (c[1] === 0 || (n.water !== "low" && c[1] <= 2)) wet.add(key(c));
    const [u, v] = n.at;
    const touch = [[u, v + 1], [u - 1, v], [u + 1, v]].filter((c) => wet.has(key(c)) && key(c) !== key(n.at));
    if (n.water === "top") { assert.ok(v === 3, "only the lintel is cast from above"); continue; }
    assert.ok(touch.some((c) => !solid.has(key(c))), `niche ${key(n.at)} stays dry`);
  }
});

test("the navigator may dig the doorway and nothing else around the frame", () => {
  for (const fr of SITES) {
    const ok = (u, v, w) => { const p = fr.at(u, v, w); return !fr.keep(p.x, p.y, p.z); };
    assert.ok(ok(1, 0, 1) && ok(1, 1, 1));
    for (const n of NICHES) assert.ok(!ok(...n.at, 0));
    assert.ok(!ok(2, 0, 1) && !ok(1, 2, 1) && !ok(1, 0, -1));
    assert.ok(ok(1, 0, 2));
  }
});
