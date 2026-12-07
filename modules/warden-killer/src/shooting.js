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
 * Чистый выстрел стрелой полной натяжки из (ox, oy, oz) по Вардену w ({x,y,z,vx,vz}).
 * Принимается прицел, при котором номинальная траектория входит в бокс раньше блоков и хотя бы
 * minRobust из четырёх отклонённых (±SPREAD_DEG по рысканью и тангажу) — тоже. null — выстрела нет.
 */
export function arrowShot(world, ox, oy, oz, w, { lead = 1, minRobust = 3 } = {}) {
  const box = wardenBox(w);
  const vel = [w.vx, 0, w.vz];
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

/**
 * Бросок снежка (или стрелы, kind="arrow") из (ox, oy, oz) в точку (tx, ty, tz): 15 тангажей через 8°
 * от 40° вниз до 72° вверх, затем уточнение ±2° и ±4° вокруг лучшего.
 * avoidBox — бокс Вардена: попадание в него засчитывается как hit (allowHit) или отбрасывает вариант.
 * Возвращает {yaw, pitch, land: [x,y,z], err, hit} лучшего варианта или null.
 */
export function planThrow(world, ox, oy, oz, tx, ty, tz, avoidBox, { allowHit = false, kind = "snowball" } = {}) {
  const yaw = yawTo(tx - ox, tz - oz);
  const speed = kind === "arrow" ? ARROW.maxSpeed : SNOWBALL.speed;
  const gravity = kind === "arrow" ? ARROW.gravity : SNOWBALL.gravity;
  const drag = kind === "arrow" ? ARROW.drag : SNOWBALL.drag;
  let best = null;
  const tryPitch = (pitch) => {
    const [dx, dy, dz] = lookVector(yaw, pitch);
    const tr = traceShot(world, ox, oy, oz, dx * speed, dy * speed, dz * speed, gravity, drag, avoidBox, 70);
    if (tr.hit === "none") return;
    let land;
    let err;
    let hit = false;
    if (tr.hit === "target") {
      if (!allowHit) return;
      hit = true;
      land = [(avoidBox.minX + avoidBox.maxX) / 2, avoidBox.minY, (avoidBox.minZ + avoidBox.maxZ) / 2];
      err = 0;
    } else {
      land = [tr.bx + 0.5, tr.by + 0.5, tr.bz + 0.5];
      err = Math.hypot(land[0] - tx, (land[1] - ty) * 0.5, land[2] - tz);
    }
    if (!best || err < best.err) best = { yaw, pitch, land, err, hit, ticks: tr.ticks };
  };
  for (let p = 40; p >= -72; p -= 8) tryPitch(p);
  if (best && !best.hit) {
    const p0 = best.pitch;
    for (const d of [-4, -2, 2, 4]) tryPitch(p0 + d);
  }
  return best;
}
