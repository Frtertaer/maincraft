/**
 * Выбор выстрела и броска для контроллера: стрела полной натяжки по Вардену (с упреждением и проверкой
 * траектории на блоки, в том числе с отклонением на величину разброса) и бросок снежка в точку
 * (перебор тангажа от настильного к навесному, траектория без разброса).
 */
import { ARROW, SNOWBALL, WARDEN } from "./mechanics.js";
import { aimAt, traceShot, yawTo } from "./ballistics.js";
import { lookVector } from "./projectiles.js";
import { entityBox } from "./voxel.js";

/** Доли высоты Вардена, куда целимся по очереди: центр, затем ниже и выше (видимое окно может быть узким). */
const AIM_FRACTIONS = [0.45, 0.25, 0.65, 0.12, 0.85];
/** Отклонение для проверки устойчивости выстрела к разбросу, градусы (разброс стрелы до ~1°). */
const SPREAD_DEG = 0.55;

export function wardenBox(w, out = {}) {
  return entityBox(w.x, w.y, w.z, WARDEN.width, WARDEN.height, out);
}

function traceArrow(world, ox, oy, oz, yaw, pitch, box) {
  const [dx, dy, dz] = lookVector(yaw, pitch);
  const s = ARROW.maxSpeed;
  return traceShot(world, ox, oy, oz, dx * s, dy * s, dz * s, ARROW.gravity, ARROW.drag, box);
}

/**
 * Чистый выстрел стрелой полной натяжки из (ox, oy, oz) по Вардену w ({x,y,z,vx,vz}); vel — скорость Вардена
 * для упреждения (по умолчанию мгновенная [w.vx, 0, w.vz]).
 * Принимается прицел, при котором номинальная траектория входит в бокс раньше блоков и хотя бы
 * minRobust из четырёх отклонённых (±SPREAD_DEG по рысканью и тангажу) — тоже. null — выстрела нет.
 */
export function arrowShot(world, ox, oy, oz, w, { lead = 1, minRobust = 3, vel = null } = {}) {
  const box = wardenBox(w);
  vel ??= [w.vx, 0, w.vz];
  for (const f of AIM_FRACTIONS) {
    const s = aimAt(world, ox, oy, oz, w.x, w.y + f * WARDEN.height, w.z, {
      speed: ARROW.maxSpeed,
      gravity: ARROW.gravity,
      drag: ARROW.drag,
      box,
      vel,
      lead,
    });
    if (!s || !s.clear) continue;
    if (minRobust > 0) {
      let b = box;
      if (lead !== 0) {
        const ox2 = vel[0] * s.ticks * lead;
        const oz2 = vel[2] * s.ticks * lead;
        b = { minX: box.minX + ox2, maxX: box.maxX + ox2, minY: box.minY, maxY: box.maxY, minZ: box.minZ + oz2, maxZ: box.maxZ + oz2 };
      }
      let ok = 0;
      for (const [dyw, dp] of [
        [SPREAD_DEG, 0],
        [-SPREAD_DEG, 0],
        [0, SPREAD_DEG],
        [0, -SPREAD_DEG],
      ]) {
        if (traceArrow(world, ox, oy, oz, s.yaw + dyw, Math.min(90, s.pitch + dp), b).hit === "target") ok++;
      }
      if (ok < minRobust) continue;
    }
    return s;
  }
  return null;
}

/** Разброс броска для проверки устойчивости, градусы (shoot(..., inaccuracy 1): треугольное до ~1°). */
const THROW_SPREAD_DEG = 0.6;
const THROW_DEVIATIONS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Бросок снежка (или стрелы, kind="arrow") из (ox, oy, oz) в точку (tx, ty, tz): 21 тангаж через 8°
 * от 88° вниз (бросок с высоты) до 72° вверх, затем уточнение ±2° и ±4° вокруг лучшего.
 * avoidBox — бокс Вардена: попадание в него засчитывается как hit (allowHit) или отбрасывает вариант.
 * vel — скорость бросающего [vx, vy, vz]: снаряд её наследует (Projectile.shootFromRotation: getKnownMovement,
 * по вертикали — только в воздухе); тогда рысканье ещё раз поправляется на снос точки падения.
 * Устойчивость к разбросу: для лучших вариантов (до 4) траектория повторяется с отклонением ±spreadDeg по
 * рысканью и тангажу; err варианта — худший промах из пяти (бросок впритирку к препятствию отбрасывается).
 * Возвращает {yaw, pitch, land: [x,y,z], err, nominalErr, hit} лучшего варианта или null.
 */
export function planThrow(world, ox, oy, oz, tx, ty, tz, avoidBox, { allowHit = false, kind = "snowball", vel = null, spreadDeg = THROW_SPREAD_DEG } = {}) {
  const speed = kind === "arrow" ? ARROW.maxSpeed : SNOWBALL.speed;
  const gravity = kind === "arrow" ? ARROW.gravity : SNOWBALL.gravity;
  const drag = kind === "arrow" ? ARROW.drag : SNOWBALL.drag;
  const vx0 = vel ? vel[0] : 0;
  const vy0 = vel ? vel[1] : 0;
  const vz0 = vel ? vel[2] : 0;
  const trace = (yaw, pitch) => {
    const [dx, dy, dz] = lookVector(yaw, Math.min(90, pitch));
    const tr = traceShot(world, ox, oy, oz, dx * speed + vx0, dy * speed + vy0, dz * speed + vz0, gravity, drag, avoidBox, 70);
    if (tr.hit === "none") return null;
    if (tr.hit === "target") {
      if (!allowHit) return null;
      return { yaw, pitch, land: [(avoidBox.minX + avoidBox.maxX) / 2, avoidBox.minY, (avoidBox.minZ + avoidBox.maxZ) / 2], err: 0, hit: true, ticks: tr.ticks };
    }
    const land = [tr.bx + 0.5, tr.by + 0.5, tr.bz + 0.5];
    return { yaw, pitch, land, err: Math.hypot(land[0] - tx, (land[1] - ty) * 0.5, land[2] - tz), hit: false, ticks: tr.ticks };
  };
  const cands = [];
  let best = null;
  const tryPitch = (yaw, pitch) => {
    const r = trace(yaw, pitch);
    if (!r) return;
    cands.push(r);
    if (!best || r.err < best.err) best = r;
  };
  const search = (yaw) => {
    for (let p = 88; p >= -72; p -= 8) tryPitch(yaw, p);
    if (best && !best.hit && best.yaw === yaw) {
      const p0 = best.pitch;
      for (const d of [-4, -2, 2, 4]) if (p0 + d <= 90) tryPitch(yaw, p0 + d);
    }
  };
  search(yawTo(tx - ox, tz - oz));
  if (best && !best.hit && Math.hypot(vx0, vz0) > 0.02) {
    // снос от унаследованной скорости: прицелиться в точку, смещённую против промаха
    search(yawTo(tx - (best.land[0] - tx) - ox, tz - (best.land[2] - tz) - oz));
  }
  if (!best || spreadDeg <= 0) return best;
  cands.sort((a, b) => a.err - b.err || a.pitch - b.pitch);
  let pick = null;
  for (let i = 0; i < Math.min(4, cands.length); i++) {
    const c = cands[i];
    let worst = c.err;
    for (const [ky, kp] of THROW_DEVIATIONS) {
      const r = trace(c.yaw + ky * spreadDeg, c.pitch + kp * spreadDeg);
      worst = Math.max(worst, r ? r.err : Infinity);
      if (worst === Infinity) break;
    }
    if (!pick || worst < pick.err) pick = { ...c, err: worst, nominalErr: c.err };
    if (pick.err <= pick.nominalErr + 1) break;
  }
  return pick.err === Infinity ? null : pick;
}
