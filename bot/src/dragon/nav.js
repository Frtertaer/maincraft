// Маленькая навигация: A* по клеткам ног с копанием и постановкой блоков, и исполнитель шагов.
import vec3 from "vec3";
const { Vec3 } = vec3;

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const key = (x, y, z) => (x + 512) * 1048576 * 2 + (z + 512) * 1024 + y;

class Heap {
  constructor() {
    this.a = [];
  }
  push(n) {
    const a = this.a;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

/**
 * Поиск пути. start — клетка ног.
 * goal(x,y,z) -> bool, h(x,y,z) -> оценка. opts: dig, place (сколько блоков можно поставить), cost(x,y,z) — доплата за клетку.
 * Возвращает {path, done}; done=false — путь до ближайшей к цели клетки.
 */
export function findPath(w, start, goal, h, { dig = false, place = 0, cost = () => 0, limit = 6000, digCost = 4, maxDrop = 3 } = {}) {
  const open = new Heap();
  const best = new Map();
  const s = { x: start.x, y: start.y, z: start.z, g: 0, f: 0, p: null, digs: null, put: null, placed: 0, kind: "start" };
  s.f = h(s.x, s.y, s.z);
  open.push(s);
  best.set(key(s.x, s.y, s.z), 0);
  let near = s;
  let nearH = s.f;
  let n = 0;
  let found = null;
  const digsFor = (cells) => {
    const out = [];
    for (const [x, y, z] of cells) {
      if (w.open(x, y, z)) continue;
      if (!dig || !w.breakable(x, y, z)) return null;
      out.push([x, y, z]);
    }
    return out;
  };
  while (open.size && n < limit) {
    const c = open.pop();
    if (c.closed) continue;
    c.closed = true;
    n += 1;
    if (goal(c.x, c.y, c.z)) {
      found = c;
      break;
    }
    const hc = h(c.x, c.y, c.z);
    if (hc < nearH) {
      nearH = hc;
      near = c;
    }
    const push = (x, y, z, g, kind, digs = null, put = null) => {
      if (!w.loaded(x, z)) return;
      if (w.harm(x, y, z) || w.harm(x, y + 1, z) || w.harm(x, y - 1, z)) return;
      const total = c.g + g + cost(x, y, z);
      const k = key(x, y, z);
      const b = best.get(k);
      if (b != null && b <= total + 1e-6) return;
      best.set(k, total);
      open.push({ x, y, z, g: total, f: total + h(x, y, z), p: c, digs, put, placed: c.placed + (put ? 1 : 0), kind });
    };
    for (const [dx, dz] of DIRS) {
      const x = c.x + dx;
      const z = c.z + dz;
      const y = c.y;
      // ровно
      const flat = digsFor([[x, y + 1, z], [x, y, z]]);
      if (flat) {
        if (w.solid(x, y - 1, z)) push(x, y, z, 1 + flat.length * digCost, flat.length ? "dig" : "walk", flat.length ? flat : null);
        else {
          // вниз
          for (let d = 1; d <= maxDrop; d += 1) {
            if (w.solid(x, y - d - 1, z)) {
              push(x, y - d, z, 1.2 + d * 0.4 + flat.length * digCost, "drop", flat.length ? flat : null);
              break;
            }
            if (!w.open(x, y - d, z)) break;
          }
          if (place > c.placed && w.open(x, y - 1, z) && w.solid(c.x, c.y - 1, c.z)) {
            push(x, y, z, 7 + flat.length * digCost, "bridge", flat.length ? flat : null, [x, y - 1, z]);
          } else if (place > c.placed && w.open(x, y - 1, z) && c.put) {
            push(x, y, z, 7 + flat.length * digCost, "bridge", flat.length ? flat : null, [x, y - 1, z]);
          }
        }
        // копать ступень вниз
        if (dig && w.solid(x, y - 1, z) && w.breakable(x, y - 1, z) && w.solid(x, y - 2, z)) {
          push(x, y - 1, z, 1.3 + (flat.length + 1) * digCost, "drop", [...flat, [x, y - 1, z]]);
        }
      }
      // вверх на 1
      if (w.solid(x, y, z)) {
        const up = digsFor([[c.x, y + 2, c.z], [x, y + 2, z], [x, y + 1, z]]);
        if (up) push(x, y + 1, z, 1.6 + up.length * digCost, "up", up.length ? up : null);
      }
    }
    for (const [dx, dz] of DIAG) {
      const x = c.x + dx;
      const z = c.z + dz;
      const y = c.y;
      if (!w.stand(x, y, z)) continue;
      if (!w.open(c.x + dx, y, c.z) || !w.open(c.x + dx, y + 1, c.z) || !w.open(c.x, y, z) || !w.open(c.x, y + 1, z)) continue;
      if (!w.solid(c.x + dx, y - 1, c.z) && !w.solid(c.x, y - 1, z)) continue;
      push(x, y, z, 1.42, "walk");
    }
  }
  const end = found || near;
  const path = [];
  for (let q = end; q.p; q = q.p) path.push({ x: q.x, y: q.y, z: q.z, digs: q.digs, put: q.put, kind: q.kind });
  path.reverse();
  return { path, done: !!found, expanded: n };
}

// Прямой ход по ровному месту: можно ли идти по отрезку, не думая о клетках.
export function straightOk(w, a, b, y) {
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.ceil(d / 0.3);
  const s = d > 0 ? { x: (-(b.z - a.z) / d) * 0.32, z: ((b.x - a.x) / d) * 0.32 } : { x: 0, z: 0 };
  for (let i = 0; i <= n; i += 1) {
    const x = a.x + ((b.x - a.x) * i) / Math.max(1, n);
    const z = a.z + ((b.z - a.z) * i) / Math.max(1, n);
    for (const k of [-1, 1]) if (!w.stand(Math.floor(x + s.x * k), y, Math.floor(z + s.z * k))) return false;
  }
  return true;
}

export const cellOf = (p) => new Vec3(Math.floor(p.x), Math.floor(p.y + 0.001), Math.floor(p.z));
