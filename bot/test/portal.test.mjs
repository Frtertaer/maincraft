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

test("every niche touches the source or the water falling from it, whatever the floor outside looks like", () => {
  const cut = new Set(INSIDE.map(key)); // cells open to water when the cast begins
  for (const n of NICHES) {
    const [su, sv] = WATER_AT[n.water];
    if (n.water === "top") { cut.add("2,3"); cut.add("2,4"); }
    const wet = new Set([key([su, sv])]);
    for (let v = sv - 1; v >= 0 && cut.has(key([su, v])); v--) wet.add(key([su, v]));
    const [u, v] = n.at;
    const touch = [[u, v + 1], [u - 1, v], [u + 1, v]].some((c) => wet.has(key(c)) && key(c) !== key(n.at));
    assert.ok(touch, `niche ${key(n.at)} stays dry with water at ${n.water}`);
    assert.ok(n.water === "top" || cut.has(key([n.from, 0])), "the bot stands inside");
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
