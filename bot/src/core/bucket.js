/**
 * Buckets. Both clicks are aimed with the same ray the server casts, so a click is only sent when it is known to hit:
 *   scoop(c, cell)        take the source in `cell` with an empty bucket
 *   pour(c, cell, item)   empty a full bucket so that the liquid lands in `cell`
 *   sources(c, name)      still sources of a liquid that were honestly seen, nearest first
 *   scoopGoal(c, cells)   nav goal: a stand (or a place to swim) from which one of the cells can be scooped
 */
import vec3 from "vec3";
import { F } from "./cells.js";
const { Vec3 } = vec3;

const REACH = 4.4; // the server allows 4.5
const SURFACE = 0.88; // height of a source without liquid above it
const FACES = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
const IN_FACE = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]];
const IN_CELL = [[0.5, 0.8, 0.5], [0.5, 0.5, 0.5], [0.3, 0.8, 0.3], [0.7, 0.8, 0.7], [0.3, 0.8, 0.7], [0.7, 0.8, 0.3], [0.5, 0.2, 0.5]];

export function isSource(C, x, y, z) {
  const s = C.state(x, y, z);
  if (s < 0 || !(C.at(x, y, z) & (F.WATER | F.LAVA))) return false;
  const b = C.blockOf(s);
  return /^(water|lava)$/.test(b.name) && s === b.minStateId; // level 0 is the first state of a liquid
}

/** First cell on the way from `eye` to `to` that stops the click: solid block, or a source when the bucket is empty. */
export function cast(C, eye, to, { liquids = false, reach = REACH } = {}) {
  const d = to.minus(eye);
  const len = d.norm();
  const u = d.scaled(1 / len);
  let last = eye.floored();
  for (let t = 0; t <= Math.min(reach, len + 1.5); t += 0.01) {
    const x = eye.x + u.x * t, y = eye.y + u.y * t, z = eye.z + u.z * t;
    const c = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    const f = C.at(c.x, c.y, c.z);
    if (f & F.VOID) return null;
    if (liquids && f & (F.WATER | F.LAVA) && isSource(C, c.x, c.y, c.z)) {
      const covered = C.at(c.x, c.y + 1, c.z) & (f & (F.WATER | F.LAVA));
      if (covered || y - c.y < SURFACE) return { cell: c, source: true, t };
    }
    if (!(f & (F.PASS | F.LAVA))) return { cell: c, face: last.minus(c), t };
    last = c;
  }
  return null;
}

const eyeOf = (c) => c.act.eye();

/** Turn to a point and make sure the click will land there: in a current the feet move between the turn and the click. */
async function aim(c, to, liquids, good) {
  for (let k = 0; k < 5; k++) {
    await c.bot.lookAt(to, true);
    await c.tick();
    const { yaw, pitch } = c.bot.entity;
    const eye = eyeOf(c);
    const end = eye.offset(-Math.sin(yaw) * Math.cos(pitch) * REACH, Math.sin(pitch) * REACH, -Math.cos(yaw) * Math.cos(pitch) * REACH);
    const h = cast(c.cells.refresh(), eye, end, { liquids });
    if (h && good(h)) return true;
  }
  return false;
}

export async function scoop(c, cell) {
  const C = c.cells.refresh();
  if (!isSource(C, cell.x, cell.y, cell.z)) return false;
  const full = C.name(cell.x, cell.y, cell.z) === "lava" ? "lava_bucket" : "water_bucket";
  const had = c.inv.count(full);
  await c.nav.settle();
  if (c.inv.freeSlots() < 2) await c.inv.tidy({ keepFree: 3 }); // with a full bag the full bucket falls on the ground
  if (!(await c.act.hold(c.inv.find("bucket")))) return false;
  for (const o of IN_CELL) {
    const to = new Vec3(cell.x + o[0], cell.y + o[1], cell.z + o[2]);
    const hit = cast(C.refresh(), eyeOf(c), to, { liquids: true });
    if (!hit?.source || !hit.cell.equals(new Vec3(cell.x, cell.y, cell.z))) continue;
    if (!(await aim(c, to, true, (h) => h.source && h.cell.equals(new Vec3(cell.x, cell.y, cell.z))))) continue;
    c.bot.activateItem();
    for (let t = 0; t < 10; t++) { await c.tick(); if (c.inv.count(full) > had) return true; }
  }
  return false;
}

/** Water sources that can be scooped from right here, swimming or diving included. */
export function atHand(c) {
  const C = c.cells.refresh();
  const eye = eyeOf(c), e = eye.floored(), out = [];
  for (let dx = -2; dx <= 2; dx++) for (let dy = -3; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++) {
    const p = e.offset(dx, dy, dz);
    if (!(C.at(p.x, p.y, p.z) & F.WATER) || !isSource(C, p.x, p.y, p.z)) continue;
    const hit = cast(C, eye, p.offset(0.5, 0.8, 0.5), { liquids: true });
    if (hit?.source && !out.some((q) => q.equals(hit.cell)) && C.at(hit.cell.x, hit.cell.y, hit.cell.z) & F.WATER) out.push(hit.cell);
  }
  return out.sort((a, b) => a.distanceTo(e) - b.distanceTo(e));
}

export async function pour(c, cell, item) {
  const had = c.inv.count(item);
  await c.nav.settle();
  if (!had || !(await c.act.hold(c.inv.find(item)))) return false;
  const want = new Vec3(cell.x, cell.y, cell.z);
  for (const [fx, fy, fz] of FACES) {
    const w = want.offset(fx, fy, fz); // the wall we click, its face looks back at the cell
    if (c.cells.refresh().at(w.x, w.y, w.z) & (F.PASS | F.LAVA | F.VOID)) continue;
    if (/table|furnace|chest|door|barrel/.test(c.cells.name(w.x, w.y, w.z))) continue;
    for (const [p, q] of IN_FACE) {
      const to = fy ? new Vec3(w.x + p, fy < 0 ? w.y + 1 : w.y, w.z + q) : fx ? new Vec3(fx > 0 ? w.x : w.x + 1, w.y + p, w.z + q) : new Vec3(w.x + p, w.y + q, fz > 0 ? w.z : w.z + 1);
      const eye = eyeOf(c);
      const past = to.plus(to.minus(eye).scaled(0.02 / Math.max(0.1, to.distanceTo(eye))));
      const hit = cast(c.cells, eye, past);
      if (!hit?.face || !hit.cell.equals(w) || !hit.cell.plus(hit.face).equals(want)) continue;
      if (!(await aim(c, past, false, (h) => h.face && h.cell.equals(w) && h.cell.plus(h.face).equals(want)))) continue;
      c.bot.activateItem();
      for (let t = 0; t < 10; t++) { await c.tick(); if (c.inv.count(item) < had) return true; }
    }
  }
  return false;
}

export function sources(c, name, opts = {}) {
  const C = c.cells.refresh();
  return c.sight.known([name], { limit: 4000, ...opts, filter: (p) => isSource(C, p.x, p.y, p.z) && !(C.at(p.x, p.y + 1, p.z) & (F.WATER | F.LAVA)) && (!opts.filter || opts.filter(p)) });
}

export function scoopGoal(c, cells) {
  const C = c.cells;
  const list = cells.map((p) => new Vec3(p.x, p.y, p.z));
  return {
    done: (x, y, z) => {
      if (C.at(x, y, z) & F.LAVA || C.at(x, y + 1, z) & (F.WATER | F.LAVA)) return false; // swimming with the head out is fine
      const eye = new Vec3(x + 0.5, y + 1.62, z + 0.5);
      return list.some((p) => {
        if (Math.abs(p.x - x) > 5 || Math.abs(p.z - z) > 5 || p.y > y + 1 || p.y < y - 4) return false;
        const to = p.offset(0.5, 0.8, 0.5);
        if (eye.distanceTo(to) > REACH - 0.3) return false;
        const hit = cast(C, eye, to, { liquids: true });
        return !!hit?.source && hit.cell.equals(p);
      });
    },
    h: (x, y, z) => { let m = Infinity; for (const p of list) m = Math.min(m, Math.hypot(x - p.x, y - p.y, z - p.z)); return Math.max(0, m - 3) * 3.6; },
  };
}
