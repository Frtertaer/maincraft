/**
 * Навигация по клеткам для существа высотой H клеток (бот — 2, Варден — 3: рост 2.9).
 *
 * Узел — клетка (x, y, z), где под ногами твёрдый блок, а H клеток над ним свободны.
 * Переходы: 4 стороны на том же уровне; диагонали, если обе соседние стороны проходимы;
 * подъём на 1 блок прыжком (над исходной клеткой нужна ещё одна свободная клетка);
 * спуск — шаг с края и падение до опоры не глубже maxDrop.
 *
 * Если цель недостижима, path() возвращает путь к узлу, ближайшему к цели (частичный путь,
 * как PathNavigation у мобов): Варден встаёт в ближайшей точке, до которой может дойти.
 */

const DIRS4 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const DIAG = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

class MinHeap {
  constructor() {
    this.ids = [];
    this.keys = [];
  }

  get size() {
    return this.ids.length;
  }

  push(id, key) {
    const ids = this.ids;
    const keys = this.keys;
    let i = ids.length;
    ids.push(id);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p];
      keys[i] = keys[p];
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }

  pop() {
    const ids = this.ids;
    const keys = this.keys;
    const top = ids[0];
    const lastId = ids.pop();
    const lastKey = keys.pop();
    if (ids.length) {
      let i = 0;
      const n = ids.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= lastKey) break;
        ids[i] = ids[c];
        keys[i] = keys[c];
        i = c;
      }
      ids[i] = lastId;
      keys[i] = lastKey;
    }
    return top;
  }
}

export class NavGraph {
  /**
   * @param {import("./voxel.js").World} world
   * @param {object} opts
   * @param {number} opts.height клеток свободного пространства над опорой
   * @param {number} [opts.maxDrop] максимальная высота спрыгивания
   * @param {number} [opts.upCost] доплата за подъём
   * @param {number} [opts.dropCost] доплата за блок падения
   */
  constructor(world, { height, maxDrop = 3, upCost = 0.5, dropCost = 0.2 } = {}) {
    this.world = world;
    this.height = height;
    this.maxDrop = maxDrop;
    this.upCost = upCost;
    this.dropCost = dropCost;
    const n = world.sx * world.sy * world.sz;
    this.g = new Float64Array(n);
    this.parent = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closedStamp = new Uint32Array(n);
    this.gen = 0;
  }

  idx(x, y, z) {
    return this.world.idx(x, y, z);
  }

  coords(i, out = [0, 0, 0]) {
    const w = this.world;
    out[0] = i % w.sx;
    out[2] = Math.floor(i / w.sx) % w.sz;
    out[1] = Math.floor(i / (w.sx * w.sz));
    return out;
  }

  /** Свободно ли H клеток начиная с y. */
  clear(x, y, z, h = this.height) {
    const w = this.world;
    for (let k = 0; k < h; k++) if (w.solid(x, y + k, z)) return false;
    return true;
  }

  standable(x, y, z) {
    return this.world.inBounds(x, y, z) && this.world.solid(x, y - 1, z) && this.clear(x, y, z);
  }

  /** Обход соседей: cb(idx, cost). */
  neighbors(i, cb) {
    const w = this.world;
    const [x, y, z] = this.coords(i, this._c || (this._c = [0, 0, 0]));
    const H = this.height;
    for (const [dx, dz] of DIRS4) {
      const nx = x + dx;
      const nz = z + dz;
      if (!w.inBounds(nx, y, nz)) continue;
      if (this.standable(nx, y, nz)) {
        cb(w.idx(nx, y, nz), 1);
        continue;
      }
      // подъём на блок: в соседнем столбце опора на уровне y, над ней H свободных; над нами есть место для прыжка
      if (w.solid(nx, y, nz) && this.standable(nx, y + 1, nz) && !w.solid(x, y + H, z)) {
        cb(w.idx(nx, y + 1, nz), 1 + this.upCost);
        continue;
      }
      // спуск: соседний столбец свободен на высоту H, падаем до опоры
      if (this.clear(nx, y, nz)) {
        let ly = y - 1;
        while (ly > 0 && !w.solid(nx, ly - 1, nz) && y - ly <= this.maxDrop) ly--;
        const drop = y - ly;
        if (drop >= 1 && drop <= this.maxDrop && w.solid(nx, ly - 1, nz) && this.clear(nx, ly, nz)) {
          cb(w.idx(nx, ly, nz), 1 + this.dropCost * drop);
        }
      }
    }
    for (const [dx, dz] of DIAG) {
      const nx = x + dx;
      const nz = z + dz;
      if (!w.inBounds(nx, y, nz)) continue;
      if (this.standable(nx, y, nz) && this.clear(nx, y, z) && this.clear(x, y, nz)) cb(w.idx(nx, y, nz), Math.SQRT2);
    }
  }

  /** Узел для позиции ног: та же клетка, либо ближайшая опора ниже (существо в воздухе). */
  nodeAt(px, py, pz) {
    const x = Math.floor(px);
    const z = Math.floor(pz);
    let y = Math.floor(py + 1e-6);
    if (!this.world.inBounds(x, Math.max(0, y), z)) return -1;
    for (let k = 0; k < 64 && y > 0; k++, y--) {
      if (this.standable(x, y, z)) return this.world.idx(x, y, z);
      if (this.world.solid(x, y - 1, z) && !this.clear(x, y, z)) break;
    }
    return -1;
  }

  /** Все узлы, достижимые из start (BFS). Возвращает {nodes: number[], mark: Uint8Array}. */
  reachable(start, maxNodes = 200000) {
    const w = this.world;
    const mark = new Uint8Array(w.sx * w.sy * w.sz);
    const nodes = [];
    if (start < 0) return { nodes, mark };
    const queue = [start];
    mark[start] = 1;
    for (let qi = 0; qi < queue.length && nodes.length < maxNodes; qi++) {
      const i = queue[qi];
      nodes.push(i);
      this.neighbors(i, (j) => {
        if (!mark[j]) {
          mark[j] = 1;
          queue.push(j);
        }
      });
    }
    return { nodes, mark };
  }

  /**
   * A* от start к goal. Если goal недостижим — путь к узлу с минимальным расстоянием до цели (tx, ty, tz).
   * maxNodes — предел раскрытых узлов, maxRange — радиус раскрытия от старта, hWeight — вес эвристики
   * (у ванильного PathFinder: 256 узлов, FOLLOW_RANGE 16, вес 1.5).
   * Возвращает {path: number[] (узлы от start до конца), reached: boolean, expanded}.
   */
  path(start, goal, { target = null, maxNodes = 20000, maxRange = Infinity, hWeight = 1 } = {}) {
    const w = this.world;
    if (start < 0) return { path: [], reached: false, expanded: 0 };
    this.gen++;
    if (this.gen === 0xffffffff) {
      this.stamp.fill(0);
      this.closedStamp.fill(0);
      this.gen = 1;
    }
    const gen = this.gen;
    const tc = target ?? (goal >= 0 ? this.coords(goal, [0, 0, 0]).map((v, k) => (k === 1 ? v : v + 0.5)) : null);
    const [tx, ty, tz] = tc;
    const sc = this.coords(start, [0, 0, 0]);
    const range2 = maxRange * maxRange;
    const hfun = (i) => {
      const c = this.coords(i, this._h || (this._h = [0, 0, 0]));
      const dx = c[0] + 0.5 - tx;
      const dy = c[1] - ty;
      const dz = c[2] + 0.5 - tz;
      return Math.sqrt(dx * dx + dy * dy + dz * dz);
    };
    const heap = new MinHeap();
    this.g[start] = 0;
    this.parent[start] = -1;
    this.stamp[start] = gen;
    heap.push(start, hWeight * hfun(start));
    let best = start;
    let bestH = hfun(start);
    let expanded = 0;
    while (heap.size && expanded < maxNodes) {
      const i = heap.pop();
      if (this.closedStamp[i] === gen) continue;
      this.closedStamp[i] = gen;
      expanded++;
      const hi = hfun(i);
      if (hi < bestH) {
        bestH = hi;
        best = i;
      }
      if (i === goal) {
        best = i;
        break;
      }
      if (range2 !== Infinity) {
        // PathFinder: соседи раскрываются только у узлов ближе maxRange (FOLLOW_RANGE) к старту
        const c = this.coords(i, this._r || (this._r = [0, 0, 0]));
        const ddx = c[0] - sc[0];
        const ddy = c[1] - sc[1];
        const ddz = c[2] - sc[2];
        if (ddx * ddx + ddy * ddy + ddz * ddz >= range2) continue;
      }
      const gi = this.g[i];
      this.neighbors(i, (j, cost) => {
        if (this.closedStamp[j] === gen) return;
        const ng = gi + cost;
        if (this.stamp[j] !== gen || ng < this.g[j]) {
          this.stamp[j] = gen;
          this.g[j] = ng;
          this.parent[j] = i;
          heap.push(j, ng + hWeight * hfun(j));
        }
      });
    }
    const path = [];
    for (let i = best; i !== -1; i = this.parent[i]) {
      path.push(i);
      if (path.length > 100000) break;
    }
    path.reverse();
    return { path, reached: best === goal, expanded };
  }

  /**
   * Дейкстра от start по всем достижимым узлам: dist (Infinity — недостижим), parent, order (порядок закрытия).
   * Нужна планировщику бота: время пути до каждой клетки и восстановление маршрута.
   */
  dijkstra(start, { maxNodes = 300000, maxCost = Infinity } = {}) {
    const w = this.world;
    const n = w.sx * w.sy * w.sz;
    const dist = new Float32Array(n).fill(Infinity);
    const parent = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const order = [];
    if (start < 0) return { dist, parent, order };
    const heap = new MinHeap();
    dist[start] = 0;
    heap.push(start, 0);
    while (heap.size && order.length < maxNodes) {
      const i = heap.pop();
      if (closed[i]) continue;
      closed[i] = 1;
      order.push(i);
      const di = dist[i];
      this.neighbors(i, (j, cost) => {
        const nd = di + cost;
        if (nd < dist[j] && nd <= maxCost) {
          dist[j] = nd;
          parent[j] = i;
          heap.push(j, nd);
        }
      });
    }
    return { dist, parent, order };
  }

  /** Маршрут из дерева Дейкстры: узлы от корня до goal. */
  static pathFromParents(parent, goal) {
    const path = [];
    for (let i = goal; i !== -1; i = parent[i]) {
      path.push(i);
      if (path.length > 100000) break;
    }
    return path.reverse();
  }

  /** Длина пути в блоках (сумма шагов) — для оценки времени. */
  pathLength(path) {
    let len = 0;
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    for (let k = 1; k < path.length; k++) {
      this.coords(path[k - 1], a);
      this.coords(path[k], b);
      len += Math.hypot(b[0] - a[0], b[2] - a[2]) + Math.abs(b[1] - a[1]) * 0.5;
    }
    return len;
  }
}
