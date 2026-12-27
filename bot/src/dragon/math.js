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
// neck — на сколько шея довёрнута от туловища (рад): сервер ставит голову по yRot - yRotA * 0.01.
export function dragonParts(pos, yaw, sitting = true, neck = 0) {
  const b = dragonForward(yaw);
  const f = dragonForward(yaw - neck);
  const s = new Vec3(-b.z, 0, b.x);
  const dy = sitting ? -1 : 0;
  return {
    f,
    head: box(pos.plus(f.scaled(6.5)).offset(0, dy, 0), 1, 1),
    neck: box(pos.plus(f.scaled(5.5)).offset(0, dy, 0), 3, 3),
    body: box(pos.plus(b.scaled(0.5)), 5, 3),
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

// ---------- посадка ----------
// Полёт к стойке считается по тем же правилам, что на сервере: у садящегося дракона цель одна и известна.
// Состояние: место, скорость за такт, угол сущности (mineflayer) и yRotA (градусы, как на сервере).
export function glideStep(s, target) {
  const R = 180 / Math.PI;
  const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  let [x, y, z] = [s.x, s.y, s.z];
  let [vx, vy, vz] = [s.vx, s.vy, s.vz];
  const dx = target.x - x;
  const dy0 = target.y - y;
  const dz = target.z - z;
  const d3 = dx * dx + dy0 * dy0 + dz * dz;
  const flat = Math.hypot(dx, dz);
  const dy = flat > 0 ? Math.max(-1.5, Math.min(1.5, dy0 / flat)) : dy0;
  vy += dy * 0.01;
  let rot = s.rot;
  const n = Math.sqrt(d3) || 1;
  let look = [Math.sin(rot / R), vy, -Math.cos(rot / R)];
  const ln = Math.hypot(...look);
  look = look.map((v) => v / ln);
  const f1 = Math.max(0, ((look[0] * dx + look[1] * dy0 + look[2] * dz) / n + 0.5) / 1.5);
  let turn = s.turn;
  if (Math.abs(dx) > 1e-5 || Math.abs(dz) > 1e-5) {
    const a = Math.max(-50, Math.min(50, wrap(180 - Math.atan2(dx, dz) * R - rot)));
    turn = turn * 0.8 + a;
    rot += turn * 0.1;
  }
  const f3 = 2 / (d3 + 1);
  const push = 0.06 * (f1 * f3 + (1 - f3));
  vx += Math.sin(rot / R) * push;
  vz -= Math.cos(rot / R) * push;
  x += vx;
  y += vy;
  z += vz;
  const vn = Math.hypot(vx, vy, vz) || 1;
  const k = 0.8 + (0.15 * ((vx * look[0] + vy * look[1] + vz * look[2]) / vn + 1)) / 2;
  return { x, y, z, vx: vx * k, vy: vy * 0.91, vz: vz * k, rot, turn, moved: [vx, vy, vz] };
}
export const rotOf = (yaw) => 180 - yaw * (180 / Math.PI);
export const yawOf = (rot) => ((180 - rot) * Math.PI) / 180;
/** Где, когда и каким боком дракон сядет (path — весь остаток полёта). samples: [{t, x, y, z, yaw}] последние места, target — низ центра клетки над стойкой. */
export function predictLanding(samples, target, max = 400) {
  if (samples.length < 3) return null;
  const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  const [a, b, c] = samples.slice(-3);
  const n1 = b.t - a.t;
  const n2 = c.t - b.t;
  if (n1 < 1 || n2 < 1 || n1 > 8 || n2 > 8) return null;
  // от старшего места подбираем скорость и поворот так, чтобы пройти через два следующих
  let s0 = { x: a.x, y: a.y, z: a.z, rot: rotOf(a.yaw), turn: (10 * wrap(rotOf(b.yaw) - rotOf(a.yaw))) / n1, vx: (b.x - a.x) / n1, vy: (b.y - a.y) / n1, vz: (b.z - a.z) / n1 };
  const run = (s, n) => {
    for (let i = 0; i < n; i += 1) s = glideStep(s, target);
    return s;
  };
  for (let i = 0; i < 6; i += 1) {
    const e = run(s0, n1);
    const g = run(e, n2);
    s0 = {
      ...s0,
      vx: s0.vx + (0.6 * (b.x - e.x)) / n1 + (0.3 * (c.x - g.x)) / (n1 + n2),
      vy: s0.vy + (0.6 * (b.y - e.y)) / n1 + (0.3 * (c.y - g.y)) / (n1 + n2),
      vz: s0.vz + (0.6 * (b.z - e.z)) / n1 + (0.3 * (c.z - g.z)) / (n1 + n2),
      turn: s0.turn + 5 * (wrap(rotOf(c.yaw) - g.rot) / (n1 + n2)),
    };
  }
  let s = run(s0, n1 + n2);
  s = { ...s, x: c.x, y: c.y, z: c.z, rot: rotOf(c.yaw) };
  const path = [];
  for (let t = 0; t < max; t += 1) {
    const at = { t: c.t + t, pos: new Vec3(s.x, s.y, s.z), yaw: yawOf(s.rot), neck: -s.turn * 0.01 };
    if ((s.x - target.x) ** 2 + (s.y - target.y) ** 2 + (s.z - target.z) ** 2 < 1) return { ...at, path };
    path.push(at);
    s = glideStep(s, target);
  }
  return null;
}
