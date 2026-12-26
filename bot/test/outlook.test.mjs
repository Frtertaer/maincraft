import test from "node:test";
import assert from "node:assert/strict";
import vec3 from "vec3";
import { F } from "../src/core/cells.js";
import { survey, course } from "../src/core/outlook.js";

/** A flat world: sea level 62, water everywhere but where `land(x, z)` says grass at y=64. */
const world = (land, wall = () => false) => {
  const at = (x, y, z) => (wall(x, z) && y < 90 ? F.STAND | F.DIG : land(x, z) ? (y <= 64 ? F.STAND | F.DIG : F.PASS) : y <= 62 ? (y > 50 ? F.WATER | F.PASS : F.STAND) : F.PASS);
  const name = (x, y, z) => (wall(x, z) && y < 90 ? "stone" : land(x, z) ? (y <= 64 ? "grass_block" : "air") : y <= 62 ? "water" : "air");
  const C = { at, name, refresh() { return C; } };
  const eye = new vec3.Vec3(0.5, 66.6, 0.5);
  const clearLine = (a, b) => { const d = b.minus(a), n = Math.ceil(d.norm() * 2); for (let i = 1; i < n; i++) { const p = a.plus(d.scaled(i / n)).floored(); if (!(at(p.x, p.y, p.z) & F.PASS)) return false; } return true; };
  return { cells: C, act: { eye: () => eye, clearLine }, memory: { course: Math.PI } };
};
const deg = (a) => Math.round((((a * 180) / Math.PI) % 360 + 360) % 360);

test("from an island the bot heads for the land it sees, not on along the old course", () => {
  const c = world((x) => x > 60);
  assert.ok([0, 23, 338].includes(deg(course(c, "wood"))), `went ${deg(c.memory.course)}`);
});
test("with the sea on all sides it keeps its course", () => {
  const c = world(() => false);
  assert.equal(deg(course(c, "wood")), 180);
});
test("water is looked for the other way round", () => {
  const c = world((x) => x < 40);
  assert.ok([0, 23, 338].includes(deg(course(c, "water"))), `went ${deg(c.memory.course)}`);
});
test("what lies behind a wall is not seen", () => {
  const c = world((x) => x > 60, (x) => x === 20);
  assert.ok(survey(c, "wood")[0].seen <= 1); // the sea in front of it, nothing more
});
