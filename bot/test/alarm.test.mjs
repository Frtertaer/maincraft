import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import vec3 from "vec3";
import registry from "prismarine-registry";
import { Traveller } from "../src/nav/travel.js";

test("an alarm that stops a step stops the whole way, even when the guard is quiet a tick later", async () => {
  const bot = Object.assign(new EventEmitter(), { registry: registry("1.21.1"), health: 20, entity: { position: new vec3.Vec3(0.5, 64, 0.5), onGround: true, isInWater: false }, setControlState() {}, clearControlStates() {}, controlState: {} });
  const timer = setInterval(() => bot.emit("physicsTick"), 1);
  setTimeout(() => clearInterval(timer), 3000).unref();
  let asked = 0;
  const t = new Traveller(bot, { guard: () => (++asked % 2 === 0 ? "alarm" : null) });
  t.start = () => ({ x: 0, y: 64, z: 0 });
  t.plan = async () => ({ ok: true, path: [{ x: 0, y: 64, z: 0, t: 0 }, { x: 1, y: 64, z: 0, t: 1 }], h: 0, h0: 1, nodes: 1, ms: 0 });
  let follows = 0;
  t.walker.follow = async (path, { guard }) => { follows += 1; const r = guard(); return r ? { ok: false, reason: r } : { ok: true }; };
  const r = await t.go({ done: () => false, h: () => 1 }, { timeoutMs: 400 });
  clearInterval(timer);
  assert.deepEqual([r.ok, r.reason, follows], [false, "alarm", 1]);
});
