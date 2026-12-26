import { test } from "node:test";
import assert from "node:assert/strict";
import { World, DEEPSLATE } from "../src/voxel.js";
import { Episode } from "../src/sim.js";
import { planThrow, wardenBox } from "../src/shooting.js";
import { traceShot } from "../src/ballistics.js";
import { lookVector } from "../src/projectiles.js";
import { WARDEN, SNOWBALL, PLAYER } from "../src/mechanics.js";

function flatWorld(sx, sy, sz) {
  const w = new World(sx, sy, sz);
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) w.set(x, 0, z, DEEPSLATE);
  return w;
}

function flatArena(bot, warden, sx = 80, sy = 24, sz = 24) {
  return { world: flatWorld(sx, sy, sz), seed: "flat", bot, warden, shrieker: warden, meta: {} };
}

test("Принятая помеха откладывает закапывание (setDisturbanceLocation → setDigCooldown), бот дальше 30 — без гнева, клиент видит щелчок", () => {
  const ep = new Episode({ seed: "dig-refresh", tier: "T1", difficulty: "normal", arena: flatArena([5.5, 1, 12.5], [45.5, 1, 12.5]) });
  while (ep.tick < WARDEN.emergeTicks + 6) ep.step({});
  const W = ep.warden;
  assert.equal(W.pose === "emerging", false, "Варден вышел из земли");
  const obs = ep.observe();
  assert.equal(obs.warden.heardTick, -1, "вибраций ещё не было");
  // снежок с 40 блоков: падение в 6 блоках перед Варденом (слышно), владелец дальше 30 — гнев не растёт
  const me = obs.me;
  const tx = W.x - 6;
  const plan = planThrow(ep.world, me.x, me.eyeY - PLAYER.arrowSpawnBelowEye, me.z, tx, 1, W.z, wardenBox(W));
  assert.ok(plan && plan.err < 2.5, "бросок найден");
  const digBefore = W.ttl.get("DIG_COOLDOWN");
  assert.ok(digBefore < WARDEN.digCooldown - WARDEN.emergeTicks, `таймер шёл с появления: ${digBefore}`);
  ep.step({ yaw: plan.yaw, pitch: plan.pitch, throwSnowball: true });
  let heardAt = -1;
  for (let i = 0; i < 120 && heardAt < 0; i++) {
    ep.step({});
    if (ep.observe().warden.heardTick >= 0) heardAt = ep.tick;
  }
  assert.ok(heardAt > 0, "падение снежка услышано");
  assert.equal(ep.observe().warden.heardTick, heardAt - 1, "heardTick — тик приёма");
  assert.equal(W.anger, 0, "бот дальше 30 блоков: гнева нет");
  assert.ok(W.ttl.get("DIG_COOLDOWN") >= WARDEN.digCooldown - 2, `таймер обновлён: ${W.ttl.get("DIG_COOLDOWN")}`);
  assert.ok(W.has("DISTURBANCE_LOCATION"), "место падения — место беспокойства");
  const d = W.get("DISTURBANCE_LOCATION");
  assert.ok(Math.abs(d[0] - tx) <= 3 && Math.abs(d[2] - W.z) <= 3, `место падения ${d}`);
});

test("Помеха не сбивает злого Вардена и не ставится при цели атаки (getEntityAngryAt, ATTACK_TARGET)", () => {
  const ep = new Episode({ seed: "angry", tier: "T1", difficulty: "normal", arena: flatArena([5.5, 1, 12.5], [45.5, 1, 12.5]) });
  while (ep.tick < WARDEN.emergeTicks + 6) ep.step({});
  const W = ep.warden;
  W.anger = WARDEN.angerAngry + 10;
  W.setDisturbanceLocation([30, 1, 12]);
  assert.equal(W.has("DISTURBANCE_LOCATION"), false);
  W.anger = 0;
  W.setMem("ATTACK_TARGET");
  W.setDisturbanceLocation([30, 1, 12]);
  assert.equal(W.has("DISTURBANCE_LOCATION"), false);
  W.erase("ATTACK_TARGET");
  W.setMem("DIG_COOLDOWN", 10);
  W.setDisturbanceLocation([30, 1, 12]);
  assert.equal(W.has("DISTURBANCE_LOCATION"), true);
  assert.equal(W.ttl.get("DIG_COOLDOWN"), WARDEN.digCooldown);
});

test("Бросок с бега: снежок наследует скорость бросающего, planThrow с vel попадает, без учёта — перелёт", () => {
  const w = flatWorld(90, 16, 16);
  const ox = 5.5;
  const oy = 1 + PLAYER.eyeHeight - PLAYER.arrowSpawnBelowEye;
  const oz = 8.5;
  const target = [32.5, 1, 8.5];
  const vel = [0.25, 0, 0.03]; // бег к цели с небольшим сносом вбок
  const land = (p) => {
    const [dx, dy, dz] = lookVector(p.yaw, p.pitch);
    const s = SNOWBALL.speed;
    const tr = traceShot(w, ox, oy, oz, dx * s + vel[0], dy * s + vel[1], dz * s + vel[2], SNOWBALL.gravity, SNOWBALL.drag, null, 120);
    assert.equal(tr.hit, "block");
    return Math.hypot(tr.bx + 0.5 - target[0], tr.bz + 0.5 - target[2]);
  };
  const aware = planThrow(w, ox, oy, oz, ...target, null, { vel });
  const naive = planThrow(w, ox, oy, oz, ...target, null);
  assert.ok(aware && naive);
  assert.ok(land(aware) <= 1.5, `с учётом скорости: промах ${land(aware).toFixed(2)}`);
  assert.ok(land(naive) > 3, `без учёта: промах ${land(naive).toFixed(2)}`);
});
