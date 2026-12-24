import test from "node:test";
import assert from "node:assert/strict";
import { Traveller } from "../src/nav/travel.js";

// A step that is "already done" without moving must not spin: the loop has to give the game its ticks and give up.
test("a trip that never moves ends instead of freezing the event loop", async () => {
  const { EventEmitter } = await import("node:events");
  const { default: vec3 } = await import("vec3");
  const bot = Object.assign(new EventEmitter(), { health: 20, entity: { position: new vec3.Vec3(0.5, 64, 0.5), onGround: true, velocity: { x: 0, y: 0, z: 0 } }, getControlState: () => false });
  const t = Object.create(Traveller.prototype);
  Object.assign(t, { bot, walker: { follow: async () => ({ ok: true }) }, guard: null, log() {}, mobs: () => [], scars: [], stats: { plans: 0, planMs: 0, fails: {} } });
  const timer = setInterval(() => bot.emit("physicsTick"), 1);
  t.plan = async () => ({ ok: true, path: [{ x: 0, y: 64, z: 0 }, { x: 0, y: 63, z: 0 }], ms: 0, nodes: 2 });
  t.start = () => ({ x: 0, y: 64, z: 0 });
  const r = await t.go({ done: () => false, h: () => 5 }, { timeoutMs: 20000 });
  clearInterval(timer);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "stuck");
});
