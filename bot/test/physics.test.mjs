import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vec3 from "vec3";
import { fixPhysics } from "../src/core/physics.js";
const require = createRequire(import.meta.url);
const { Vec3 } = vec3;
const registry = require("prismarine-registry")("1.21.1"), Block = require("prismarine-block")(registry);
const { Physics, PlayerState } = require("prismarine-physics");

// flooded cave; in the row z = 31 the ceiling is one block lower: a passage of two (seed 4829, one drowned there)
const name = (x, y, z) => (y >= 21 || y <= 17 || (z <= 31 && y === 20) ? "stone" : "water");
const world = { getBlock(p) { const q = p.floored(), b = Block.fromStateId(registry.blocksByName[name(q.x, q.y, q.z)].defaultState, 0); b.position = q; return b; } };
const swimmer = (x, y, z) => ({ version: "1.21.1", registry, inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
  entity: { position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), onGround: false, isInWater: true, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, metadata: [] } });
// what the server refuses: a step into a block the body did not touch before
const W = 0.30000001192092896, H = 1.7999999523162842, E = 1e-5;
function inside(p) {
  const s = new Set();
  for (let x = Math.floor(p.x - W + E); x <= Math.floor(p.x + W - E); x++) for (let y = Math.floor(p.y + E); y <= Math.floor(p.y + H - E); y++) for (let z = Math.floor(p.z - W + E); z <= Math.floor(p.z + W - E); z++) if (name(x, y, z) === "stone") s.add(`${x},${y},${z}`);
  return s;
}

test("a swimmer gets under a lintel from any height, and the server never has to put him back", () => {
  fixPhysics();
  const physics = Physics(registry, world);
  for (let k = 0; k < 60; k++) {
    const bot = swimmer(34.5, 18.02 + (k % 15) * 0.06, 32.31 + Math.floor(k / 15) * 0.13), e = bot.entity;
    let back = 0;
    for (let t = 0; t < 110 && e.position.z > 31.6; t++) {
      const old = e.position.clone(), was = inside(old);
      physics.simulatePlayer(new PlayerState(bot, { forward: true, back: false, left: false, right: false, jump: e.position.y < 18.02, sprint: false, sneak: false }), world).apply(bot);
      if ([...inside(e.position)].some((b) => !was.has(b))) { back++; e.position = old; e.velocity = new Vec3(0, 0, 0); }
    }
    assert.ok(e.position.z <= 31.6, `start ${k} hangs at ${e.position}, put back ${back} times`);
    assert.equal(back, 0);
  }
});
