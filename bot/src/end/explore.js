/**
 * Exploring a building by eye. Rays from the head mark the air that was seen and the blocks they stopped at; the next
 * place to go is the nearest walkable cell that borders on something not seen yet. Nothing behind a wall is known.
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
const { Vec3 } = vec3;

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const RAYS = fan(2600);
const SPOTS = [[0.5, 0.95, 0.5], [0.5, 0.5, 0.5], [0.1, 0.9, 0.1], [0.9, 0.9, 0.9], [0.1, 0.9, 0.9], [0.9, 0.9, 0.1]];
const key = (x, y, z) => ((x + 1048576) * 2097152 + (z + 1048576)) * 512 + (y + 64);
const un = (k) => { const y = (k % 512) - 64; const r = Math.floor(k / 512); return { x: Math.floor(r / 2097152) - 1048576, y, z: (r % 2097152) - 1048576 }; };

function fan(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * 2.399963229728653;
    out.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  return out;
}

/** Way back through the search queue, thinned to every tenth cell: the navigator gets short errands instead of a maze. */
function trail(q, i, step = 10) {
  const out = [];
  for (let n = 0; i !== undefined; i = q[i].up, n++) if (n % step === 0) out.push(q[i]);
  return out.reverse();
}

export class Explorer {
  /** @param home RegExp of the building's own blocks: only cells near them are explored, caves outside are left alone */
  constructor(c, { home, range = 40, door = /_door$/ }) {
    Object.assign(this, { c, home, range, door });
    this.air = new Set();
    this.solid = new Map(); // key -> block name
    this.duds = new Map(); // cells that did not open anything new
    this.lastLook = -1e9;
    this.homeCells = new Set(); // 4-block cells that contain the building
  }

  /** Look around from the head. About 5 ms. */
  look() {
    const C = this.c.cells.refresh();
    const e = this.c.act.eye();
    this.lastLook = this.c.ticks;
    const turn = Math.random() * 6.28; // a different fan every time fills the gaps between rays
    const cs = Math.cos(turn), sn = Math.sin(turn);
    for (const [ax, dy, az] of RAYS) this.ray(C, e, ax * cs - az * sn, dy, ax * sn + az * cs);
  }
  ray(C, e, dx, dy, dz) {
    let x = Math.floor(e.x), y = Math.floor(e.y), z = Math.floor(e.z);
    const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
    const ix = dx ? Math.abs(1 / dx) : Infinity, iy = dy ? Math.abs(1 / dy) : Infinity, iz = dz ? Math.abs(1 / dz) : Infinity;
    let tx = dx > 0 ? (x + 1 - e.x) * ix : (e.x - x) * ix, ty = dy > 0 ? (y + 1 - e.y) * iy : (e.y - y) * iy, tz = dz > 0 ? (z + 1 - e.z) * iz : (e.z - z) * iz;
    if (!dx) tx = Infinity;
    if (!dy) ty = Infinity;
    if (!dz) tz = Infinity;
    for (let n = 0; n < 160; n++) {
      const f = C.at(x, y, z);
      if (f & F.VOID) return;
      const k = key(x, y, z);
      if (f & (F.PASS | F.LOW)) this.air.add(k);
      else {
        const name = C.name(x, y, z);
        if (!this.solid.has(k)) {
          this.solid.set(k, name);
          if (this.home.test(name)) this.homeCells.add(key(x >> 2, y >> 2, z >> 2));
        }
        if (name !== "iron_bars") return; // the only see-through block of a stronghold
      }
      if (tx < ty && tx < tz) { if (tx > this.range) return; x += sx; tx += ix; } else if (ty < tz) { if (ty > this.range) return; y += sy; ty += iy; } else { if (tz > this.range) return; z += sz; tz += iz; }
    }
  }

  /** Look straight at one cell that the fan missed. Returns true when it is known afterwards. */
  aim(x, y, z) {
    if (this.known(x, y, z)) return true;
    const e = this.c.act.eye();
    if ((x - e.x) ** 2 + (y - e.y) ** 2 + (z - e.z) ** 2 > this.range * this.range) return false;
    for (const [a, b, d] of SPOTS) {
      const dx = x + a - e.x, dy = y + b - e.y, dz = z + d - e.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      this.ray(this.c.cells, e, dx / l, dy / l, dz / l);
      if (this.known(x, y, z)) return true;
    }
    return false;
  }

  sawAir(x, y, z) { return this.air.has(key(x, y, z)); }
  known(x, y, z) { const k = key(x, y, z); return this.air.has(k) || this.solid.has(k); }
  floor(x, y, z) { return this.solid.has(key(x, y - 1, z)) || (this.air.has(key(x, y, z)) && this.c.cells.at(x, y, z) & F.LOW); }
  walk(x, y, z) { return this.sawAir(x, y, z) && this.sawAir(x, y + 1, z) && !!this.floor(x, y, z); }
  indoors(x, y, z) {
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) if (this.homeCells.has(key((x >> 2) + a, (y >> 2) + b, (z >> 2) + d))) return true;
    return false;
  }
  /** Walkable cells of the building that were seen from here: how much of it is open to us. */
  rooms() { let n = 0; for (const _ of this.floors()) n++; return n; }

  /**
   * The best place to open more: {x, y, z, open, door, d, way, far}. First everything that can be walked to over seen
   * cells: the nearest one, a few more steps are allowed for a wider opening. When that part is done, the other seen
   * parts of the building: rooms below a hole, behind a gap or left behind after a climb. Those are `far`: no seen way.
   */
  next(from) {
    this.c.cells.refresh();
    const seen = new Set();
    const near = this.part(from, seen, null);
    this.reach = seen;
    if (near) return near;
    let best = null;
    for (const [k, p] of this.floors()) {
      if (seen.has(k)) continue;
      const b = this.part(p, seen, from);
      if (b && (!best || b.score < best.score)) best = b;
    }
    if (best) best.far = true;
    return best;
  }
  /** Seen walkable cells on the building's own floor. */
  *floors() { for (const k of this.air) { const p = un(k); if (this.walk(p.x, p.y, p.z) && this.home.test(this.solid.get(key(p.x, p.y - 1, p.z)) ?? "")) yield [k, p]; } }

  /** One connected part, from a cell of it. With `from` the straight distance counts, else the walk. */
  part(start, seen, from) {
    const q = [{ x: start.x, y: start.y, z: start.z, d: 0 }];
    seen.add(key(start.x, start.y, start.z));
    const see = from ? (x, y, z) => this.known(x, y, z) : (x, y, z) => this.aim(x, y, z);
    let best = null;
    for (let i = 0; i < q.length && i < 30000; i++) {
      const p = q[i];
      if (!from && best && p.d - 8 > best.score) break; // 8 is the largest discount below
      const wasted = this.duds.get(key(p.x, p.y, p.z)) ?? 0;
      let open = 0, door = null;
      for (const [dx, dz] of DIRS) {
        const nx = p.x + dx, nz = p.z + dz;
        const a = see(nx, p.y, nz), b = see(nx, p.y + 1, nz);
        if (!a || !b) open++;
        else if (this.sawAir(nx, p.y, nz) && this.sawAir(nx, p.y + 1, nz)) {
          // nothing under the opening yet: steps down or a floor out of sight
          let y = p.y - 1;
          while (y >= p.y - 3 && see(nx, y, nz) && this.sawAir(nx, y, nz)) y--;
          if (y >= p.y - 3 && !this.known(nx, y, nz)) open++;
        }
        const s = this.solid.get(key(nx, p.y, nz));
        if (s && this.door.test(s) && !this.sawAir(nx, p.y, nz)) door = new Vec3(nx, p.y, nz);
        this.step(q, i, p, nx, nz, seen);
      }
      if ((open || door) && wasted < 2 && this.indoors(p.x, p.y, p.z)) {
        // a cave that cuts into the building is looked at last
        const wild = this.home.test(this.solid.get(key(p.x, p.y - 1, p.z)) ?? this.c.cells.name(p.x, p.y, p.z)) ? 0 : 40;
        const d = from ? Math.abs(p.x - from.x) + Math.abs(p.y - from.y) * 2 + Math.abs(p.z - from.z) : p.d;
        const score = d + wild + wasted * 12 - Math.min(open, 3) * 2 - (door ? 2 : 0);
        if (!best || score < best.score) best = { x: p.x, y: p.y, z: p.z, open, door, d, score, i };
      }
    }
    if (best) best.way = (step) => trail(q, best.i, step);
    return best;
  }
  step(q, i, p, nx, nz, seen) {
    for (const y of [p.y, p.y + 1, p.y - 1, p.y - 2, p.y - 3]) {
      const nk = key(nx, y, nz);
      if (seen.has(nk) || !this.walk(nx, y, nz)) continue;
      if (y > p.y && !this.sawAir(p.x, p.y + 2, p.z)) continue;
      if (y < p.y && !this.sawAir(nx, p.y + 1, nz)) continue;
      seen.add(nk);
      q.push({ x: nx, y, z: nz, d: p.d + 1 + Math.abs(y - p.y), up: i });
      break;
    }
  }

  /**
   * Walls worth a hole, best first: {x, y, z, dx, dz, way}. The five-way crossing of a stronghold often opens its doorway
   * in the wrong place, so the next corridor starts right behind a blank wall of the same room, a few blocks from a doorway
   * that ends in plain stone. Those walls go first, then the rest, three blocks apart. `way` is null in parts with no seen way.
   */
  walls(from) {
    const seen = new Set();
    const list = [], dead = [];
    const name = (x, y, z) => this.solid.get(key(x, y, z));
    const flood = (start, main) => {
      const q = [{ x: start.x, y: start.y, z: start.z, d: 0 }];
      seen.add(key(start.x, start.y, start.z));
      for (let i = 0; i < q.length && i < 30000; i++) {
        const p = q[i];
        const d = main ? p.d : 30 + 2 * (Math.abs(p.x - from.x) + Math.abs(p.y - from.y) + Math.abs(p.z - from.z));
        for (const [dx, dz] of DIRS) {
          const nx = p.x + dx, nz = p.z + dz;
          const a = name(nx, p.y, nz), b = name(nx, p.y + 1, nz);
          if (a && b && this.indoors(p.x, p.y, p.z)) {
            const w = { x: p.x, y: p.y, z: p.z, dx, dz, d, way: main ? (step) => trail(q, i, step) : null };
            if (this.home.test(b)) { if (!this.known(nx + dx, p.y + 1, nz + dz)) list.push(w); } else if (!this.home.test(a)) dead.push(w);
          }
          this.step(q, i, p, nx, nz, seen);
        }
      }
    };
    flood(from, true);
    for (const [k, p] of this.floors()) if (!seen.has(k)) flood(p, false);
    for (const w of list) {
      // the same wall as a dead doorway: same direction, same line, within the length of a crossing
      const twin = dead.some((e) => e.dx === w.dx && e.dz === w.dz && Math.abs((e.x - w.x) * w.dx + (e.z - w.z) * w.dz) <= 2 && Math.abs((e.x - w.x) * w.dz + (e.z - w.z) * w.dx) <= 9 && Math.abs(e.y - w.y) <= 6);
      w.score = w.d + (twin ? 0 : 200);
    }
    this.holes ??= [];
    return list.sort((a, b) => a.score - b.score).filter((w) => !this.holes.some((h) => h.dx === w.dx && h.dz === w.dz && Math.abs(h.x - w.x) + Math.abs(h.z - w.z) < 3 && Math.abs(h.y - w.y) < 2));
  }

  /** We stood there and looked: cells around it that are still "open" will not open by standing there again. */
  spent(p, r = 1) { for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) { const k = key(p.x + x, p.y, p.z + z); this.duds.set(k, (this.duds.get(k) ?? 0) + 1); } }
}
