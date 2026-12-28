/** Rays over voxels: does a mob see the bot, and can the bot reach the mob with an honest hit. */
import { F, Grid } from "../nav/blocks.js";

export const EYE = 1.62;
export const REACH = 2.95; // survival reach is 3.0 to the surface of the box

export function box(e) {
  const w = (e.width || 0.6) / 2;
  const h = e.height || 1.8;
  const p = e.position;
  return { x0: p.x - w, x1: p.x + w, y0: p.y, y1: p.y + h, z0: p.z - w, z1: p.z + w };
}
export const eyeOf = (e) => ({ x: e.position.x, y: e.position.y + (e.height || 1.8) * 0.85, z: e.position.z });
export const myEye = (bot) => ({ x: bot.entity.position.x, y: bot.entity.position.y + (bot.entity.eyeHeight || EYE), z: bot.entity.position.z });

/** Is the segment a→b free of solid blocks. With `glassy` fences and other partial blocks do not stop it (sight goes through them). */
export function clearRay(grid, a, b, { glassy = false } = {}) {
  let x = Math.floor(a.x), y = Math.floor(a.y), z = Math.floor(a.z);
  const ex = Math.floor(b.x), ey = Math.floor(b.y), ez = Math.floor(b.z);
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
  const tdx = sx ? Math.abs(1 / dx) : Infinity, tdy = sy ? Math.abs(1 / dy) : Infinity, tdz = sz ? Math.abs(1 / dz) : Infinity;
  let tx = sx ? (sx > 0 ? x + 1 - a.x : a.x - x) * tdx : Infinity;
  let ty = sy ? (sy > 0 ? y + 1 - a.y : a.y - y) * tdy : Infinity;
  let tz = sz ? (sz > 0 ? z + 1 - a.z : a.z - z) * tdz : Infinity;
  for (let i = 0; i < 200; i += 1) {
    // doors and trapdoors of the bot's own cell: thin plates, seen exactly as they stand
    const q = grid.plates?.get(`${x},${y},${z}`);
    if (q) {
      if (enter(a, { x: dx, y: dy, z: dz }, { x0: x + q[0], y0: y + q[1], z0: z + q[2], x1: x + q[3], y1: y + q[4], z1: z + q[5] }) !== null) return false;
    }
    const f = q ? F.PASS : grid.f(x, y, z);
    if (f & F.STAND) return false;
    if (!glassy && !(f & (F.PASS | F.LAVA | F.HURT | F.VOID | F.LOW))) return false; // fence, bars
    if (x === ex && y === ey && z === ez) return true;
    if (tx <= ty && tx <= tz) { if (tx > 1) return true; x += sx; tx += tdx; }
    else if (ty <= tz) { if (ty > 1) return true; y += sy; ty += tdy; }
    else { if (tz > 1) return true; z += sz; tz += tdz; }
  }
  return false;
}

/** Eye to eye line, the test the game itself uses before a mob shoots or bites. */
export function seesMe(grid, bot, e) {
  return clearRay(grid, eyeOf(e), myEye(bot), { glassy: true });
}

// where the ray enters the box; null for a miss
function enter(a, d, b) {
  let t0 = 0, t1 = 1;
  for (const k of ["x", "y", "z"]) {
    const lo = b[`${k}0`], hi = b[`${k}1`];
    if (Math.abs(d[k]) < 1e-9) { if (a[k] < lo || a[k] > hi) return null; continue; }
    let u = (lo - a[k]) / d[k], v = (hi - a[k]) / d[k];
    if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u);
    t1 = Math.min(t1, v);
    if (t0 > t1) return null;
  }
  return t0;
}

/** A point on the mob that an honest hit reaches right now, or null. */
export function hitPoint(grid, bot, e, reach = REACH, a = myEye(bot)) {
  const b = box(e);
  const near = Math.hypot(Math.max(b.x0 - a.x, 0, a.x - b.x1), Math.max(b.y0 - a.y, 0, a.y - b.y1), Math.max(b.z0 - a.z, 0, a.z - b.z1));
  if (near > reach) return null;
  let best = null;
  for (const u of [0.5, 0.15, 0.85]) for (const v of [0.3, 0.1, 0.5, 0.7, 0.9]) for (const w of [0.5, 0.15, 0.85]) {
    const p = { x: b.x0 + (b.x1 - b.x0) * u, y: b.y0 + (b.y1 - b.y0) * v, z: b.z0 + (b.z1 - b.z0) * w };
    const d = { x: p.x - a.x, y: p.y - a.y, z: p.z - a.z };
    const t = enter(a, d, b);
    if (t === null) continue;
    const len = Math.hypot(d.x, d.y, d.z) * t;
    if (len > reach || (best && len >= best.len)) continue;
    const q = { x: a.x + d.x * t, y: a.y + d.y * t, z: a.z + d.z * t };
    if (!clearRay(grid, a, q)) continue;
    best = { ...p, len };
  }
  return best;
}
