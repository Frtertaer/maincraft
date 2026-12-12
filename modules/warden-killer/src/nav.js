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

/** Соседи по сторонам и диагоналям (порядок обхода фиксирован: от него зависят пути при равных ценах). */
const DX4 = [1, -1, 0, 0];
const DZ4 = [0, 0, 1, -1];
const DXD = [1, 1, -1, -1];
const DZD = [1, -1, 1, -1];

/** Двоичная куча (id, key) на типизированных массивах: без выделений памяти, кроме редкого удвоения. */
export class MinHeap {
  constructor(cap = 1024) {
    this.ids = new Int32Array(cap);
    this.keys = new Float64Array(cap);
    this.size = 0;
  }

  clear() {
    this.size = 0;
  }

  grow() {
    const c = this.ids.length * 2;
    const ids = new Int32Array(c);
    ids.set(this.ids);
    const keys = new Float64Array(c);
    keys.set(this.keys);
    this.ids = ids;
    this.keys = keys;
  }

  push(id, key) {
    if (this.size === this.ids.length) this.grow();
    const ids = this.ids;
    const keys = this.keys;
    let i = this.size++;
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
    const n = --this.size;
    if (n > 0) {
      const lastId = ids[n];
      const lastKey = keys[n];
      let i = 0;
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
    this.g = null; // массивы поиска A* — при первом pathGen (ensureSearch)
    this.parent = null;
    this.stamp = null;
    this.closedStamp = null;
    this.gen = 0;
    this.heap = new MinHeap(1024);
    this.nbIds = new Int32Array(8); // буферы neighbors(): соседей не больше 8
    this.nbCosts = new Float64Array(8);
  }

  /**
   * Выделить массивы A* (≈ 6.5 МБ на арену 90×40×100), если ещё нет. Память сразу записывается (fill):
   * страницы ОС отображаются здесь, а не первыми касаниями поиска в тиках боя.
   */
  ensureSearch() {
    if (this.g) return;
    const n = this.world.sx * this.world.sy * this.world.sz;
    this.g = new Float64Array(n).fill(0);
    this.parent = new Int32Array(n).fill(-1);
    this.stamp = new Uint32Array(n).fill(0);
    this.closedStamp = new Uint32Array(n).fill(0);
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

  /**
   * Соседи узла i: индексы в ids, цены переходов в costs (буферы длиной ≥ 8), возвращает их число.
   * Горячие циклы (BFS, Дейкстра, A*) зовут её напрямую: без замыканий и временных массивов.
   */
  expand(i, ids, costs) {
    const w = this.world;
    const sx = w.sx;
    const sz = w.sz;
    const x = i % sx;
    const z = Math.floor(i / sx) % sz;
    const y = Math.floor(i / (sx * sz));
    const H = this.height;
    let k = 0;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX4[d];
      const nz = z + DZ4[d];
      if (!w.inBounds(nx, y, nz)) continue;
      if (this.standable(nx, y, nz)) {
        ids[k] = w.idx(nx, y, nz);
        costs[k++] = 1;
        continue;
      }
      // подъём на блок: в соседнем столбце опора на уровне y, над ней H свободных; над нами есть место для прыжка
      if (w.solid(nx, y, nz) && this.standable(nx, y + 1, nz) && !w.solid(x, y + H, z)) {
        ids[k] = w.idx(nx, y + 1, nz);
        costs[k++] = 1 + this.upCost;
        continue;
      }
      // спуск: соседний столбец свободен на высоту H, падаем до опоры
      if (this.clear(nx, y, nz)) {
        let ly = y - 1;
        while (ly > 0 && !w.solid(nx, ly - 1, nz) && y - ly <= this.maxDrop) ly--;
        const drop = y - ly;
        if (drop >= 1 && drop <= this.maxDrop && w.solid(nx, ly - 1, nz) && this.clear(nx, ly, nz)) {
          ids[k] = w.idx(nx, ly, nz);
          costs[k++] = 1 + this.dropCost * drop;
        }
      }
    }
    for (let d = 0; d < 4; d++) {
      const nx = x + DXD[d];
      const nz = z + DZD[d];
      if (!w.inBounds(nx, y, nz)) continue;
      if (this.standable(nx, y, nz) && this.clear(nx, y, z) && this.clear(x, y, nz)) {
        ids[k] = w.idx(nx, y, nz);
        costs[k++] = Math.SQRT2;
      }
    }
    return k;
  }

  /** Обход соседей: cb(idx, cost). Нереентерабельно: cb не должен сам вызывать neighbors() этого графа. */
  neighbors(i, cb) {
    const ids = this.nbIds;
    const costs = this.nbCosts;
    const k = this.expand(i, ids, costs);
    for (let m = 0; m < k; m++) cb(ids[m], costs[m]);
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
  path(start, goal, opts = {}) {
    const g = this.pathGen(start, goal, opts, Infinity);
    let r = g.next();
    while (!r.done) r = g.next();
    return r.value;
  }

  /**
   * То же, что path(), но генератор: отдаёт управление каждые chunk раскрытых узлов (поиск можно растянуть на
   * несколько тиков). Пока поиск не закончен, другие path()/pathGen() на этом графе вызывать нельзя (общие массивы).
   */
  *pathGen(start, goal, opts = {}, chunk = 300) {
    if (start < 0) return { path: [], reached: false, expanded: 0 };
    const st = this.searchBegin(start, goal, opts);
    while (!this.searchStep(st, chunk)) yield;
    return this.searchEnd(st);
  }

  /** Эвристика A*: расстояние от центра клетки узла i (ноги) до точки (tx, ty, tz). */
  hdist(i, tx, ty, tz) {
    const w = this.world;
    const dx = (i % w.sx) + 0.5 - tx;
    const dy = Math.floor(i / (w.sx * w.sz)) - ty;
    const dz = (Math.floor(i / w.sx) % w.sz) + 0.5 - tz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  /**
   * Начать A* (см. path()). Состояние поиска — обычный объект, шаги — searchStep(): горячий цикл живёт
   * в обычной функции, а не в генераторе (V8 стабильно оптимизирует его между вызовами).
   */
  searchBegin(start, goal, { target = null, maxNodes = 20000, maxRange = Infinity, hWeight = 1 } = {}) {
    if (!target && goal < 0) throw new Error("NavGraph.searchBegin: нужна цель goal ≥ 0 или точка target");
    this.ensureSearch();
    this.gen++;
    if (this.gen === 0xffffffff) {
      this.stamp.fill(0);
      this.closedStamp.fill(0);
      this.gen = 1;
    }
    const gen = this.gen;
    const w = this.world;
    const tx = target ? target[0] : (goal % w.sx) + 0.5;
    const ty = target ? target[1] : Math.floor(goal / (w.sx * w.sz));
    const tz = target ? target[2] : (Math.floor(goal / w.sx) % w.sz) + 0.5;
    const heap = this.heap;
    heap.clear();
    this.g[start] = 0;
    this.parent[start] = -1;
    this.stamp[start] = gen;
    const h0 = this.hdist(start, tx, ty, tz);
    heap.push(start, hWeight * h0);
    return {
      gen,
      goal,
      tx,
      ty,
      tz,
      ox: start % w.sx,
      oy: Math.floor(start / (w.sx * w.sz)),
      oz: Math.floor(start / w.sx) % w.sz,
      range2: maxRange * maxRange,
      maxNodes,
      hWeight,
      best: start,
      bestH: h0,
      expanded: 0,
      pending: -1,
      done: false,
    };
  }

  /**
   * Продолжить поиск: true — закончен, false — раскрыто кратное chunk число узлов (точка передачи управления;
   * узел, на котором остановились, раскрывается первым при следующем вызове).
   */
  searchStep(st, chunk) {
    if (st.done) return true;
    if (st.pending >= 0) {
      const i = st.pending;
      st.pending = -1;
      if (this.searchVisit(st, i)) return (st.done = true);
    }
    const heap = this.heap;
    const closed = this.closedStamp;
    while (heap.size && st.expanded < st.maxNodes) {
      const i = heap.pop();
      if (closed[i] === st.gen) continue;
      closed[i] = st.gen;
      st.expanded++;
      if (st.expanded % chunk === 0) {
        st.pending = i;
        return false;
      }
      if (this.searchVisit(st, i)) return (st.done = true);
    }
    return (st.done = true);
  }

  /** Раскрыть закрытый узел i. true — это цель. */
  searchVisit(st, i) {
    const hi = this.hdist(i, st.tx, st.ty, st.tz);
    if (hi < st.bestH) {
      st.bestH = hi;
      st.best = i;
    }
    if (i === st.goal) {
      st.best = i;
      return true;
    }
    const w = this.world;
    if (st.range2 !== Infinity) {
      // PathFinder: соседи раскрываются только у узлов ближе maxRange (FOLLOW_RANGE) к старту
      const ddx = (i % w.sx) - st.ox;
      const ddy = Math.floor(i / (w.sx * w.sz)) - st.oy;
      const ddz = (Math.floor(i / w.sx) % w.sz) - st.oz;
      if (ddx * ddx + ddy * ddy + ddz * ddz >= st.range2) return false;
    }
    const gen = st.gen;
    const hW = st.hWeight;
    const gi = this.g[i];
    const ids = this.nbIds;
    const costs = this.nbCosts;
    const k = this.expand(i, ids, costs);
    for (let m = 0; m < k; m++) {
      const j = ids[m];
      if (this.closedStamp[j] === gen) continue;
      const ng = gi + costs[m];
      if (this.stamp[j] !== gen || ng < this.g[j]) {
        this.stamp[j] = gen;
        this.g[j] = ng;
        this.parent[j] = i;
        this.heap.push(j, ng + hW * this.hdist(j, st.tx, st.ty, st.tz));
      }
    }
    return false;
  }

  /** Путь по итогам поиска: до цели или до узла, ближайшего к ней. */
  searchEnd(st) {
    const path = [];
    for (let i = st.best; i !== -1; i = this.parent[i]) {
      path.push(i);
      if (path.length > 100000) break;
    }
    path.reverse();
    return { path, reached: st.best === st.goal, expanded: st.expanded };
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
