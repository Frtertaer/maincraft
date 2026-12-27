// Чистая геометрия и баллистика боя в Краю. Никаких обращений к миру: всё проверяется тестами.
import vec3 from "vec3";
const { Vec3 } = vec3;

export const EYE = 1.62;
export const ENDERMAN_EYE = 2.55;
export const PHASE = { HOLD: 0, STRAFE: 1, APPROACH: 2, LANDING: 3, TAKEOFF: 4, FLAME: 5, SCAN: 6, ROAR: 7, CHARGE: 8, DYING: 9, HOVER: 10 };
export const isSitting = (p) => p === PHASE.FLAME || p === PHASE.SCAN || p === PHASE.ROAR;

// ---------- углы (соглашение mineflayer: yaw 0 = север, против часовой; pitch вверх = плюс) ----------
export function dirOf(yaw, pitch) {
  const c = Math.cos(pitch);
  return new Vec3(-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c);
}
export function anglesTo(from, to) {
  const d = to.minus(from);
  return { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
}

// ---------- эндермены ----------
// Сервер злит эндермена, если dot(взгляд, на его глаза) > 1 - 0.025/d. Держим запас k.
export function staresAt(eye, dir, endermanPos, k = 0.09) {
  const v = endermanPos.offset(0, ENDERMAN_EYE, 0).minus(eye);
  const d = v.norm();
  if (d < 0.01) return true;
  return v.dot(dir) / d > 1 - k / d;
}

// ---------- стрелы ----------
// Полный натяг: 3 блока/тик, затем v*0.99 и -0.05 по высоте за тик. Вылет из глаз - 0.1.
export const ARROW = { v0: 3, drag: 0.99, g: 0.05 };
export function flight(pitch, maxT = 140, v0 = ARROW.v0) {
  const pts = [[0, 0]];
  let x = 0;
  let y = 0;
  let vx = v0 * Math.cos(pitch);
  let vy = v0 * Math.sin(pitch);
  for (let t = 0; t < maxT; t += 1) {
    x += vx;
    y += vy;
    vx *= ARROW.drag;
    vy = vy * ARROW.drag - ARROW.g;
    pts.push([x, y]);
    if (y < -90) break;
  }
  return pts;
}
// Высота стрелы на горизонтальном расстоянии D: {y, t, slope} или null, если не долетает.
export function heightAt(pitch, D) {
  let x = 0;
  let y = 0;
  let vx = ARROW.v0 * Math.cos(pitch);
  let vy = ARROW.v0 * Math.sin(pitch);
  for (let t = 0; t < 240; t += 1) {
    if (x + vx >= D) {
      const f = (D - x) / vx;
      return { y: y + vy * f, t: t + f, slope: vy / vx };
    }
    x += vx;
    y += vy;
    vx *= ARROW.drag;
    vy = vy * ARROW.drag - ARROW.g;
    if (y < -120) return null;
  }
  return null;
}
// Все углы (обычно два: прямой и навесной), при которых стрела проходит через точку (D, H).
export function solvePitch(D, H) {
  const out = [];
  const step = 0.01;
  let prev = null;
  for (let p = -1.2; p < 1.568; p += step) {
    const r = heightAt(p, D);
    const e = r ? r.y - H : null;
    if (prev && e != null && prev.e * e <= 0 && prev.e !== e) {
      let lo = prev.p;
      let hi = p;
      let elo = prev.e;
      for (let i = 0; i < 24; i += 1) {
        const m = (lo + hi) / 2;
        const rm = heightAt(m, D);
        const em = rm ? rm.y - H : -1;
        if (em * elo <= 0) hi = m;
        else {
          lo = m;
          elo = em;
        }
      }
      const pitch = (lo + hi) / 2;
      const r2 = heightAt(pitch, D);
      if (r2 && Math.abs(r2.y - H) < 0.5) out.push({ pitch, t: r2.t, slope: r2.slope });
    }
    prev = e == null ? null : { p, e };
  }
  return out;
}
// Точки полёта в мире: для проверки препятствий.
export function flightPath(eye, yaw, pitch, maxT) {
  const o = eye.offset(0, -0.1, 0);
  return flight(pitch, Math.ceil(maxT)).map(([h, v]) => o.offset(-Math.sin(yaw) * h, v, -Math.cos(yaw) * h));
}

// ---------- дракон ----------
// Направление головы по углу сущности (mineflayer: yaw = PI - градусы сервера; голова смотрит «назад» от модели).
export function dragonForward(yaw) {
  // сервер: head.x = +sin(yRot)*6.5, head.z = -cos(yRot)*6.5; yRot = PI - yaw
  const r = Math.PI - yaw;
  return new Vec3(Math.sin(r), 0, -Math.cos(r));
}
const box = (c, w, h) => ({ x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y, y1: c.y + h, z0: c.z - w / 2, z1: c.z + w / 2 });
export const grow = (b, x, y = x, z = x) => ({ x0: b.x0 - x, x1: b.x1 + x, y0: b.y0 - y, y1: b.y1 + y, z0: b.z0 - z, z1: b.z1 + z });
export const overlap = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0 && a.z0 < b.z1 && a.z1 > b.z0;
export const playerBox = (p) => ({ x0: p.x - 0.3, x1: p.x + 0.3, y0: p.y, y1: p.y + 1.8, z0: p.z - 0.3, z1: p.z + 0.3 });
export const closest = (b, p) => new Vec3(Math.max(b.x0, Math.min(b.x1, p.x)), Math.max(b.y0, Math.min(b.y1, p.y)), Math.max(b.z0, Math.min(b.z1, p.z)));
export function distToBox(b, p) {
  return closest(b, p).distanceTo(p);
}
// Части дракона, когда он сидит: голова на 1 ниже корня, без наклона.
export function dragonParts(pos, yaw, sitting = true) {
  const f = dragonForward(yaw);
  const s = new Vec3(-f.z, 0, f.x);
  const dy = sitting ? -1 : 0;
  return {
    f,
    head: box(pos.plus(f.scaled(6.5)).offset(0, dy, 0), 1, 1),
    neck: box(pos.plus(f.scaled(5.5)).offset(0, dy, 0), 3, 3),
    body: box(pos.plus(f.scaled(0.5)), 5, 3),
    wing1: box(pos.plus(s.scaled(4.5)).offset(0, 2, 0), 4, 2),
    wing2: box(pos.plus(s.scaled(-4.5)).offset(0, 2, 0), 4, 2),
  };
}
// Где дракон калечит касанием: голова и шея +1 блок (10 урона), крылья — отбрасывание.
export function contactZones(parts) {
  const w = (b) => {
    const g = grow(b, 4, 2, 4);
    return { ...g, y0: g.y0 - 2, y1: g.y1 - 2 };
  };
  return { bite: [grow(parts.head, 1), grow(parts.neck, 1)], push: [w(parts.wing1), w(parts.wing2)] };
}

// Попадает ли луч из точки в коробку: {t, p} или null. t — в блоках.
export function rayBox(o, dir, b, maxT = 8) {
  let t0 = 0;
  let t1 = maxT;
  for (const [k, lo, hi] of [["x", b.x0, b.x1], ["y", b.y0, b.y1], ["z", b.z0, b.z1]]) {
    if (Math.abs(dir[k]) < 1e-9) {
      if (o[k] < lo || o[k] > hi) return null;
      continue;
    }
    let a = (lo - o[k]) / dir[k];
    let c = (hi - o[k]) / dir[k];
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, c);
    if (t0 > t1) return null;
  }
  return { t: t0, p: o.plus(dir.scaled(t0)) };
}

// Облако дыхания бьёт того, чья коробка пересекает слой высотой 0.5 у пола.
export function inCloud(p, c, margin = 0) {
  return Math.hypot(p.x - c.x, p.z - c.z) <= c.r + margin && p.y < c.y + 0.5 && p.y + 1.8 > c.y;
}
