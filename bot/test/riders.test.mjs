import test from "node:test";
import assert from "node:assert/strict";
import vec3 from "vec3";
import { carryRiders } from "../src/core/agent.js";
const { Vec3 } = vec3;

test("a rider is where its mount is, a mount that is gone holds nobody", () => {
  const chicken = { id: 1, name: "chicken", height: 0.7, position: new Vec3(5, 64, 5) };
  const zombie = { id: 2, name: "zombie", position: new Vec3(40, 64, 40), vehicle: chicken };
  const lost = { id: 3, name: "skeleton", position: new Vec3(9, 9, 9), vehicle: { id: 99, position: new Vec3(0, 0, 0) } };
  const bot = { entity: { id: 0, position: new Vec3(0, 64, 0) }, entities: { 1: chicken, 2: zombie, 3: lost } };
  carryRiders(bot);
  assert.ok(zombie.position.distanceTo(chicken.position) < 0.6);
  assert.deepEqual(lost.position, new Vec3(9, 9, 9));
});
