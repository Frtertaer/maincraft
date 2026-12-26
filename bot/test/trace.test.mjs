import test from "node:test";
import assert from "node:assert/strict";
import { empty, mark, route } from "../src/nether/trace.js";

test("the way back is the shortest one over ground that was walked", () => {
  const t = empty();
  const walk = (list) => { for (const [x, z] of list) mark(t, { x, y: 60, z }); };
  const line = (a, b) => { const out = []; const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])); for (let i = 0; i <= n; i++) out.push([Math.round(a[0] + ((b[0] - a[0]) * i) / n), Math.round(a[1] + ((b[1] - a[1]) * i) / n)]); return out; };
  walk(line([0, 0], [100, 0]));
  walk(line([100, 0], [100, 60]));
  walk(line([100, 60], [40, 60]));
  walk(line([40, 60], [40, 2])); // crosses the first line again
  walk(line([40, 2], [40, 60]));
  const r = route(t, { x: 40, y: 60, z: 58 }, { x: 0, y: 60, z: 0 });
  assert.ok(r.length >= 12 && r.length <= 22, `nodes ${r.length}`);
  assert.ok(Math.hypot(r.at(-1).x, r.at(-1).z) < 14);
  for (let i = 1; i < r.length; i++) assert.ok(Math.hypot(r[i].x - r[i - 1].x, r[i].z - r[i - 1].z) < 16);
});
test("a jump over a gap is not a way", () => {
  const t = empty();
  for (let x = 0; x < 40; x++) mark(t, { x, y: 60, z: 0 });
  for (let x = 200; x < 240; x++) mark(t, { x, y: 60, z: 0 });
  assert.equal(route(t, { x: 239, y: 60, z: 0 }, { x: 0, y: 60, z: 0 }).length, 0);
});
