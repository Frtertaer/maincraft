/**
 * Баллистика снарядов для прицеливания: та же интеграция, что у Projectile (pos += v; v = v·drag; v.y −= g),
 * подбор тангажа бисекцией по нижней (настильной) траектории, проверка блоков и бокса цели по пути.
 * Yaw/pitch в соглашениях Minecraft: yaw 0 → +z, pitch > 0 — вниз.
 */
import { ARROW } from "./mechanics.js";
import { segmentBoxT } from "./voxel.js";

const DEG = 180 / Math.PI;

export function yawTo(dx, dz) {
  return Math.atan2(-dx, dz) * DEG;
}

/**
 * Полёт до горизонтальной дальности H: высота в точке H (линейная интерполяция внутри тика) и число тиков.
 * Возвращает {y, ticks} или null, если снаряд не долетает (скорость по горизонтали затухла).
 */
export function heightAtRange(speed, pitchDeg, H, gravity, drag, maxTicks = 120) {
  const p = pitchDeg / DEG;
  let vh = speed * Math.cos(p);
  let vy = -speed * Math.sin(p);
  let h = 0;
  let y = 0;
  for (let t = 1; t <= maxTicks; t++) {
    const nh = h + vh;
    const ny = y + vy;
    if (nh >= H) {
      const f = vh > 0 ? (H - h) / vh : 0;
      return { y: y + (ny - y) * f, ticks: t - 1 + f };
    }
    h = nh;
    y = ny;
    vh *= drag;
    vy = vy * drag - gravity;
  }
  return null;
}

/**
 * Тангаж, при котором снаряд со скоростью speed проходит через точку (H по горизонтали, dy по вертикали).
 * Берётся настильная траектория (тангаж от −45° вниз до 90°: при отвесном выстреле снаряд не уходит
 * по горизонтали и считается ниже цели). null — цель вне досягаемости.
 */
export function solvePitch(speed, H, dy, gravity, drag) {
  let lo = 90; // вниз
  let hi = -45; // вверх, максимум дальности
  const f = (pitch) => {
    const r = heightAtRange(speed, pitch, H, gravity, drag);
    return r ? r.y - dy : -Infinity;
  };
  if (f(hi) < 0) return null;
  if (f(lo) > 0) return null;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) hi = mid;
    else lo = mid;
  }
  const pitch = (lo + hi) / 2;
  const r = heightAtRange(speed, pitch, H, gravity, drag);
  return { pitch, ticks: r ? r.ticks : Infinity };
}

/**
 * Проверка траектории без разброса: первое пересечение с блоком или боксом цели (расширенным на 0.3).
 * Возвращает {hit: "target"|"block"|"none", ticks}.
 */
export function traceShot(world, x, y, z, vx, vy, vz, gravity, drag, box, maxTicks = 120) {
  const inf = ARROW.hitboxInflate;
  const ib = box ? { minX: box.minX - inf, minY: box.minY - inf, minZ: box.minZ - inf, maxX: box.maxX + inf, maxY: box.maxY + inf, maxZ: box.maxZ + inf } : null;
  for (let t = 0; t < maxTicks; t++) {
    const x1 = x + vx;
    const y1 = y + vy;
    const z1 = z + vz;
    const r = world.traverse(x, y, z, x1, y1, z1, (cx, cy, cz) => world.solid(cx, cy, cz));
    const tb = r ? r.t : Infinity;
    if (ib) {
      const te = segmentBoxT(x, y, z, x1, y1, z1, ib);
      if (te >= 0 && te <= tb) return { hit: "target", ticks: t + 1 };
    }
    if (r) return { hit: "block", ticks: t + 1, bx: r.x, by: r.y, bz: r.z };
    x = x1;
    y = y1;
    z = z1;
    vx *= drag;
    vy = vy * drag - gravity;
    vz *= drag;
  }
  return { hit: "none", ticks: maxTicks };
}

/**
 * Прицел по точке (tx, ty, tz) из (x, y, z): yaw, pitch, время полёта; с проверкой, что траектория без разброса
 * попадает в бокс цели раньше, чем в блок. Упреждение: цель смещается на v × время × lead (две итерации).
 */
export function aimAt(world, x, y, z, tx, ty, tz, { speed, gravity, drag, box = null, vel = null, lead = 1 }) {
  let px = tx;
  let py = ty;
  let pz = tz;
  let sol = null;
  for (let it = 0; it < 2; it++) {
    const dx = px - x;
    const dz = pz - z;
    const H = Math.hypot(dx, dz);
    if (H < 0.05) {
      sol = { yaw: 0, pitch: py < y ? 90 : -90, ticks: Math.abs(py - y) / speed };
    } else {
      const s = solvePitch(speed, H, py - y, gravity, drag);
      if (!s) return null;
      sol = { yaw: yawTo(dx, dz), pitch: s.pitch, ticks: s.ticks };
    }
    if (!vel || lead === 0) break;
    px = tx + vel[0] * sol.ticks * lead;
    py = ty;
    pz = tz + vel[2] * sol.ticks * lead;
  }
  const yaw = (sol.yaw * Math.PI) / 180;
  const pitch = (sol.pitch * Math.PI) / 180;
  const vx = -Math.sin(yaw) * Math.cos(pitch) * speed;
  const vy = -Math.sin(pitch) * speed;
  const vz = Math.cos(yaw) * Math.cos(pitch) * speed;
  let b = box;
  if (box && vel && lead !== 0) {
    const ox = vel[0] * sol.ticks * lead;
    const oz = vel[2] * sol.ticks * lead;
    b = { minX: box.minX + ox, maxX: box.maxX + ox, minY: box.minY, maxY: box.maxY, minZ: box.minZ + oz, maxZ: box.maxZ + oz };
  }
  const tr = traceShot(world, x, y, z, vx, vy, vz, gravity, drag, b);
  return { ...sol, clear: tr.hit === "target" || (!b && tr.hit !== "block"), trace: tr };
}
