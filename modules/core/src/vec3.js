/**
 * Операции с векторами {x, y, z} без лишних аллокаций: функции с параметром out пишут результат в него.
 * Горячие циклы (тики, рендер) используют варианты с out и пулы объектов.
 */

export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });

export function set(out, x, y, z) {
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

export function copy(out, a) {
  out.x = a.x;
  out.y = a.y;
  out.z = a.z;
  return out;
}

export function add(out, a, b) {
  out.x = a.x + b.x;
  out.y = a.y + b.y;
  out.z = a.z + b.z;
  return out;
}

export function sub(out, a, b) {
  out.x = a.x - b.x;
  out.y = a.y - b.y;
  out.z = a.z - b.z;
  return out;
}

export function scale(out, a, k) {
  out.x = a.x * k;
  out.y = a.y * k;
  out.z = a.z * k;
  return out;
}

/** out = a + b * k */
export function addScaled(out, a, b, k) {
  out.x = a.x + b.x * k;
  out.y = a.y + b.y * k;
  out.z = a.z + b.z * k;
  return out;
}

export const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const lenSq = (a) => a.x * a.x + a.y * a.y + a.z * a.z;
export const len = (a) => Math.sqrt(lenSq(a));

export function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

export const dist = (a, b) => Math.sqrt(distSq(a, b));

/** Горизонтальная дистанция (XZ), как в Minecraft для радиусов вида «15 по горизонтали». */
export function hdist(a, b) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dz * dz);
}

export function normalize(out, a) {
  const l = len(a);
  if (l < 1e-12) return set(out, 0, 0, 0);
  return scale(out, a, 1 / l);
}

export function lerp(out, a, b, t) {
  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;
  return out;
}

/** Угол рыскания (yaw) в радианах от a к b в плоскости XZ. */
export const yawTo = (a, b) => Math.atan2(b.z - a.z, b.x - a.x);

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
