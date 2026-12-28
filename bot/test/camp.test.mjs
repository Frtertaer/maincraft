import test from "node:test";
import assert from "node:assert/strict";
import vec3 from "vec3";
import { morning } from "../src/core/camp.js";
import { course } from "../src/core/outlook.js";
import { F } from "../src/core/cells.js";
import { findPath, goalXZ } from "../src/nav/astar.js";
import { fakeBot } from "./world.mjs";

const TOOLS = { iron_pickaxe: 1, cobblestone: 64 };

test("the lid stays shut until the sun has burnt who stands outside", () => {
  const at = (t, dimension = "overworld") => morning({ dimension, bot: { time: { timeOfDay: t } } });
  assert.deepEqual([13000, 23300, 23600, 23960, 100, 12000].map((t) => at(t)), [false, false, false, true, true, true]);
  assert.equal(at(18000, "nether"), true);
});

test("a search in an even desert does not go round in circles", () => {
  const at = (x, y, z) => (y <= 64 ? F.STAND | F.DIG : F.PASS);
  const C = { at, name: (x, y, z) => (y <= 64 ? "sand" : "air"), refresh() { return C; } };
  const pos = { x: 0.5, z: 0.5 };
  const c = { cells: C, memory: { course: 0 }, been: [], act: { eye: () => new vec3.Vec3(pos.x, 66.6, pos.z), clearLine: () => true } };
  const seen = new Set();
  for (let k = 0; k < 40; k++) {
    if (k % 7 === 6) c.memory.course += 2.5; // a cliff turned it back
    c.been.push({ x: pos.x, z: pos.z });
    const a = course(c, "wood");
    pos.x += Math.cos(a) * 50; pos.z += Math.sin(a) * 50;
    seen.add(`${Math.round(pos.x / 60)},${Math.round(pos.z / 60)}`);
  }
  assert.ok(seen.size >= 30, `only ${seen.size} different places in 40 legs`);
});

test("gravel hanging over a cave is no floor", async () => {
  const world = (x, y, z) => ((x === 0 || x === 1) && z === 0 && (y === 0 || y === 1) ? "air" : y <= -1 && y >= -3 && x >= 2 && x <= 4 && Math.abs(z) <= 2 ? "gravel" : y < -3 && y > -12 && x >= 2 && x <= 4 && Math.abs(z) <= 2 ? "air" : "stone");
  const r = await findPath(fakeBot(world, { items: TOOLS }), { x: 0, y: 0, z: 0 }, goalXZ(8, 0, 1), { weight: 1, maxNodes: 60000, maxMs: 20000 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(!r.path.some((p) => p.y === 0 && p.x >= 2 && p.x <= 4 && Math.abs(p.z) <= 2), "walks on hanging gravel");
});
