// node --test bot/test/dragon.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import vec3 from "vec3";
const { Vec3 } = vec3;
import { contactZones, distToBox, dragonForward, dragonParts, heightAt, inCloud, overlap, playerBox, rayBox, solvePitch, staresAt, dirOf, anglesTo, predictLanding } from "../src/dragon/math.js";

test("углы: взгляд на точку попадает в точку", () => {
  const eye = new Vec3(3, 70, -8);
  for (const p of [new Vec3(40, 95, 12), new Vec3(-20, 60, -40), new Vec3(3, 71, 5)]) {
    const a = anglesTo(eye, p);
    const d = dirOf(a.yaw, a.pitch).scaled(eye.distanceTo(p)).plus(eye);
    assert.ok(d.distanceTo(p) < 1e-6);
  }
});

test("стрела: оба решения, прямое и навесное, проходят через цель", () => {
  for (const [D, H] of [[42, 35], [60, 20], [25, 20]]) {
    const s = solvePitch(D, H);
    assert.equal(s.length, 2);
    for (const x of s) assert.ok(Math.abs(heightAt(x.pitch, D).y - H) < 0.05);
    assert.ok(s[1].slope < -2, "навесная падает почти отвесно");
  }
  assert.equal(solvePitch(200, 60).length, 0);
});

test("дракон: голова в 6.5 блоках по курсу, стоять в 9.5 безопасно и достаёт меч", () => {
  const pos = new Vec3(0.5, 66, 0.5);
  const yaw = Math.PI - Math.PI / 2; // курс +x
  const f = dragonForward(yaw);
  assert.ok(Math.abs(f.x - 1) < 1e-9 && Math.abs(f.z) < 1e-9);
  const parts = dragonParts(pos, yaw, true);
  const z = contactZones(parts);
  const feet = new Vec3(9.5, 66, 1.5); // столб в 3 блока на земле y=63
  const me = playerBox(feet);
  assert.ok(![...z.bite, ...z.push].some((b) => overlap(b, me)));
  assert.ok(distToBox(parts.head, feet.offset(0, 1.62, 0)) < 2.95);
  assert.ok(z.bite.some((b) => overlap(b, playerBox(new Vec3(7.5, 64, 0.5)))));
});

test("облако дыхания не достаёт на блок выше пола", () => {
  const c = { x: 0, y: 63, z: 0, r: 5 };
  assert.ok(inCloud({ x: 1, y: 63, z: 1 }, c));
  assert.ok(!inCloud({ x: 1, y: 64, z: 1 }, c));
  assert.ok(!inCloud({ x: 6, y: 63, z: 0 }, c));
});

test("взгляд: прямо в глаза эндермену опасно, на 20 градусов ниже нет", () => {
  const eye = new Vec3(0, 65.62, 0);
  const e = new Vec3(10, 64, 0);
  const a = anglesTo(eye, e.offset(0, 2.55, 0));
  assert.ok(staresAt(eye, dirOf(a.yaw, a.pitch), e));
  assert.ok(!staresAt(eye, dirOf(a.yaw, a.pitch - 0.35), e));
});

test("луч в коробку", () => {
  const r = rayBox(new Vec3(0, 0, 0), new Vec3(1, 0, 0), { x0: 2, x1: 3, y0: -1, y1: 1, z0: -1, z1: 1 });
  assert.equal(r.t, 2);
  assert.equal(rayBox(new Vec3(0, 0, 0), new Vec3(0, 1, 0), { x0: 2, x1: 3, y0: -1, y1: 1, z0: -1, z1: 1 }), null);
});

test("посадка дракона предсказана за сто тактов: место, угол и время", () => {
  // записано на живом сервере, сид 1001
  const samples = [{"t": -106, "x": 5.4906, "y": 81.4231, "z": -1.4833, "yaw": 4.5897}, {"t": -102, "x": 5.7726, "y": 80.9231, "z": -2.0365, "yaw": 5.4978}, {"t": -100, "x": 5.6527, "y": 80.4231, "z": -2.026, "yaw": 5.7187}];
  const p = predictLanding(samples, { x: 0.5, y: 66, z: 0.5 });
  const off = Math.atan2(Math.sin(p.yaw - 2.2089), Math.cos(p.yaw - 2.2089));
  assert.ok(Math.abs(off) < 0.2, `угол мимо на ${off}`);
  assert.ok(Math.abs(p.t) < 6, `время мимо на ${p.t}`);
  assert.ok(p.pos.distanceTo(new Vec3(0.8744, 65.8103, 0.9484)) < 1.5);
});
