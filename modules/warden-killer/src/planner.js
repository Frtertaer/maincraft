/**
 * Анализ арены для тактики Системы B.
 *
 * R — клетки, где может стоять Варден (навигация высотой 3, спуск с целью до 64 блоков) из его текущей клетки.
 * Безопасная позиция p: для любой клетки r ∈ R либо расстояние по горизонтали от p до квадрата клетки r
 * не меньше 15 + mH, либо разница высот ног не меньше 20 + mV. Тогда SonicBoom.closerThan(15, 20) ложно
 * всегда, а ближний удар невозможен (до цели больше 15 или она выше на 20).
 * Проверка за O(1): для каждого столбца заранее считаются min/max высот R в круге радиуса 15 + mH.
 *
 * Кандидаты:
 *   spot   — уже существующая клетка, достижимая ботом и безопасная (камеры за коридором 1×2, ниши);
 *   pillar — столб из блоков на клетке пола высотой N (до безопасной высоты, не ниже 3), колонна свободна,
 *            а наверху свободны все 8 соседних клеток на уровне ног и головы (стрельба с края);
 *   tunnel — прямой тоннель 1×2 в скале от клетки у стены до первой безопасной глубины L (пол и потолок целы,
 *            Варден высотой 2.9 внутрь не войдёт).
 * Анализ — генератор: работу можно раздать по тикам (yield после порций), бюджет в единицах работы, без часов.
 */
import { PICKAXE_SPEED, breakTicks } from "./mechanics.js";
import { MinHeap, NavGraph } from "./nav.js";
import { BLOCKS, AIR } from "./voxel.js";

export const SAFE_H = 15;
/** Размер порций анализа: узлов BFS и Дейкстры, единиц работы кандидатов, клеток R на распаковку координат. */
export const GRAIN = Object.freeze({ bfs: 250, dijkstra: 200, candidates: 100, coords: 2000 });
export const SAFE_V = 20;
export const NONE = -32768;
/** Сколько ближайших столбов каждой высоты оставлять в кандидатах. */
export const PILLARS_PER_HEIGHT = 6;
/** Перевод счётчика операций перебора кандидатов в единицы работы (~1 мкс). */
export let CAND_COST_DIV = 160;
export function setCandCostDiv(v) {
  CAND_COST_DIV = v;
}
/** Стороны света для тоннелей (порядок фиксирован: от него зависит порядок кандидатов). */
const DX4 = [1, -1, 0, 0];
const DZ4 = [0, 0, 1, -1];

export class SiteAnalysis {
  /**
   * @param {import("./voxel.js").World} world
   * @param {object} o
   * @param {number[]} o.warden позиция ног Вардена
   * @param {number[]} o.bot позиция ног бота
   * @param {object} o.loadout
   * @param {object} o.inv
   * @param {{marginH:number, marginV:number, maxPillar?:number, maxTunnel?:number}} o.params
   */
  constructor(world, { warden, bot, loadout, inv, params }) {
    this.world = world;
    this.warden = warden;
    this.bot = bot;
    this.loadout = loadout;
    this.inv = inv;
    this.mH = params.marginH;
    this.mV = params.marginV;
    this.maxPillar = params.maxPillar ?? 34;
    this.maxTunnel = params.maxTunnel ?? 30;
    this.rho = SAFE_H + this.mH;
    this.done = false;
    this.stage = "init";
    this.work = 0;
    this.lastUsed = 0; // единиц работы, израсходованных последним step()
    this.candidates = [];
    // Память выделяется здесь, до первого тика: в тиках только счёт (без пауз сборщика на больших массивах).
    const n = world.sx * world.sy * world.sz;
    const nc = world.sx * world.sz;
    this.wNav = new NavGraph(world, { height: 3, maxDrop: 64 });
    this.bNav = new NavGraph(world, { height: 2, maxDrop: 3 });
    this.bNav.ensureSearch();
    this.wNav.ensureSearch(); // частичные A* Вардена при проверке столбов (спуск)
    // fill — запись всех страниц до боя (иначе ОС отображает их по первым касаниям в тиках анализа)
    this.rMark = new Uint8Array(n).fill(0);
    this.rQueue = new Int32Array(n).fill(0); // очередь BFS R; её префикс rCount — rNodes в порядке обхода
    this.rCount = 0;
    this.nbIds = new Int32Array(8);
    this.nbCosts = new Float64Array(8);
    this.c3 = [0, 0, 0];
    this.pillarsPerN = new Int32Array(this.maxPillar + 2);
    this.rMinCol = new Int16Array(nc).fill(NONE);
    this.rMaxCol = new Int16Array(nc).fill(NONE);
    this.diskBuf = allocDiskBuffers(nc, this.rho);
    this.dj = {
      dist: new Float32Array(n).fill(Infinity),
      parent: new Int32Array(n).fill(-1),
      closed: new Uint8Array(n).fill(0),
      order: new Int32Array(n).fill(0),
      heap: new MinHeap(4096),
    };
    this.gen = this.run();
  }

  /**
   * Продвинуть анализ на budget единиц работы (≈ микросекунд на прогретом V8; каждая порция сообщает свою
   * стоимость через yield, оценку по числу операций, а не по часам — поведение детерминировано). true — готово.
   */
  step(budget = Infinity) {
    let used = 0;
    while (used < budget && !this.done) {
      const r = this.gen.next();
      this.work++;
      if (r.done) this.done = true;
      else used += r.value ?? 1;
    }
    this.lastUsed = used;
    return this.done;
  }

  finish() {
    return this.step(Infinity);
  }

  col(x, z) {
    return z * this.world.sx + x;
  }

  /** Безопасна ли позиция ног в клетке (x, y, z) с запасами mH/mV. За краем мира ничего не известно — нет. */
  safeAt(x, y, z) {
    if (x < 0 || z < 0 || x >= this.world.sx || z >= this.world.sz) return false;
    const c = this.col(x, z);
    const dmax = this.dMax[c];
    if (dmax === NONE) return true;
    if (y - dmax >= SAFE_V + this.mV) return true;
    if (this.dMin[c] - y >= SAFE_V + this.mV) return true;
    return false;
  }

  /** Высота ног, с которой столб в столбце c безопасен (по max соседних 3×3 столбцов — бот ходит к краю). */
  safePillarTop(x, z) {
    let m = NONE;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= this.world.sx || zz >= this.world.sz) continue;
        m = Math.max(m, this.dMax[this.col(xx, zz)]);
      }
    }
    return m === NONE ? NONE : m + SAFE_V + this.mV;
  }

  isWardenCell(i) {
    return this.rMark[i] === 1;
  }

  /**
   * Анализ целиком. Генератор только раздаёт работу по тикам: каждая порция — вызов обычной функции
   * (горячие циклы вне генератора V8 оптимизирует стабильно, без выделений памяти в цикле).
   */
  *run() {
    const G = GRAIN;
    const w = this.world;
    const { sx, sz } = w;
    // 1. R: BFS навигации Вардена
    this.stage = "reach";
    const ws = this.wNav.nodeAt(this.warden[0], this.warden[1], this.warden[2]);
    this.rCount = 0;
    if (ws >= 0) {
      this.rQueue[0] = ws;
      this.rMark[ws] = 1;
      this.rCount = 1;
      let qi = 0;
      while (qi < this.rCount) {
        qi = this.reachChunk(qi, G.bfs);
        if ((qi - 1) % G.bfs === G.bfs - 1) yield G.bfs >> 1;
      }
    }
    this.rNodes = this.rQueue.subarray(0, this.rCount);
    // 2. min/max высот R по столбцам
    this.stage = "columns";
    const cnt = this.rCount;
    let k = 0;
    while (k < cnt) {
      k = this.columnsChunk(k, cnt, G.bfs * 4);
      if (k < cnt) yield 100;
    }
    yield 50;
    this.stage = "disk";
    // 3. экстремумы высот R в круге радиуса rho вокруг каждого столбца
    const ext = yield* diskExtremaGen(this.rMinCol, this.rMaxCol, sx, sz, this.rho, this.diskBuf);
    this.dMin = ext.dMin;
    this.dMax = ext.dMax;
    this.stage = "dijkstra";
    // 4. Дейкстра бота (высота 2, спуск до 3 блоков без урона)
    const bs = this.bNav.nodeAt(this.bot[0], this.bot[1], this.bot[2]);
    this.botStart = bs;
    const dj = yield* dijkstraGen(this.bNav, bs, G.dijkstra, this.dj);
    this.botDist = dj.dist;
    this.botParent = dj.parent;
    this.botOrder = dj.order;
    // 5. кандидаты
    this.stage = "candidates";
    yield* this.collectCandidates();
    // 6. координаты R для проверки створа тоннелей (tunnelInLine — лениво, при выборе позиции)
    this.stage = "coords";
    yield* this.unpackR();
  }

  /** Порция BFS по R: узлы очереди с qi до первого кратного grain включительно. Возвращает следующий qi. */
  reachChunk(qi, grain) {
    const q = this.rQueue;
    const mark = this.rMark;
    const nav = this.wNav;
    const ids = this.nbIds;
    const costs = this.nbCosts;
    let cnt = this.rCount;
    while (qi < cnt) {
      const k = nav.expand(q[qi], ids, costs);
      for (let m = 0; m < k; m++) {
        const j = ids[m];
        if (!mark[j]) {
          mark[j] = 1;
          q[cnt++] = j;
        }
      }
      if (qi++ % grain === grain - 1) break;
    }
    this.rCount = cnt;
    return qi;
  }

  /** Порция свёртки R по столбцам: с k0 до следующей границы порции (k+1 кратно grain). */
  columnsChunk(k0, cnt, grain) {
    const q = this.rQueue;
    const rMin = this.rMinCol;
    const rMax = this.rMaxCol;
    const sx = this.world.sx;
    const sz = this.world.sz;
    let k = k0;
    for (; k < cnt; k++) {
      if (k !== k0 && (k + 1) % grain === 0) break;
      const i = q[k];
      const x = i % sx;
      const z = Math.floor(i / sx) % sz;
      const y = Math.floor(i / (sx * sz));
      const c = z * sx + x;
      if (rMax[c] === NONE) {
        rMin[c] = y;
        rMax[c] = y;
      } else {
        if (y < rMin[c]) rMin[c] = y;
        if (y > rMax[c]) rMax[c] = y;
      }
    }
    return k;
  }

  /** Координаты клеток R (rx, ry, rz) порциями по GRAIN.coords. */
  *unpackR() {
    const n = this.rCount;
    this.rx = new Int16Array(n);
    this.ry = new Int16Array(n);
    this.rz = new Int16Array(n);
    for (let k = 0; k < n; k += GRAIN.coords) {
      unpackCoords(this.rQueue, k, Math.min(n, k + GRAIN.coords), this.world.sx, this.world.sz, this.rx, this.ry, this.rz);
      yield 60;
    }
  }

  /**
   * Створ тоннеля c. Варден в бою идёт к узлу, ближайшему к клетке бота (частичный путь PathNavigation, эвристика —
   * расстояние между центрами клеток). Стрелять вдоль тоннеля можно, только если ближайшая к его концу клетка R —
   * устье (клетка, где стоял бот): тогда Варден встаёт ровно в створ. inLine = это условие (строго).
   * Проход по всем R: считается лениво, только для тоннеля, вышедшего на первое место (результат — в c.inLine;
   * у тоннелей, устье которых не в R, он известен сразу — false).
   */
  tunnelInLine(c) {
    if (c.inLine !== null) return c.inLine;
    const rx = this.rx;
    const ry = this.ry;
    const rz = this.rz;
    const n = this.rCount;
    const ex = c.x + c.dir[0] * c.L;
    const ez = c.z + c.dir[1] * c.L;
    const d0 = c.L * c.L;
    let ok = true;
    for (let k = 0; k < n; k++) {
      const dx = rx[k] - ex;
      const dy = ry[k] - c.y;
      const dz = rz[k] - ez;
      const d = dx * dx + dy * dy + dz * dz;
      if (d <= d0 && !(rx[k] === c.x && ry[k] === c.y && rz[k] === c.z)) {
        ok = false;
        break;
      }
    }
    c.inLine = ok;
    return ok;
  }

  *collectCandidates() {
    const st = this.candBegin();
    const limit = GRAIN.candidates * CAND_COST_DIV;
    for (;;) {
      const done = this.candChunk(st, limit);
      if (st.cost >= limit || (done && st.cost > 0)) {
        yield Math.ceil(st.cost / CAND_COST_DIV);
        st.cost = 0;
      }
      if (done) break;
    }
  }

  /** Состояние перебора кандидатов: курсор по botOrder, счётчик операций, кэш времени добычи по id блока. */
  candBegin() {
    // без кирки (живой бот с чужим инвентарём) камень ломается рукой: ×100 вместо ×30 — тоннель почти не выбирается
    const pk = this.loadout.pickaxe;
    const pkSpeed = pk ? (PICKAXE_SPEED[pk.tier] ?? 1) : 0;
    const mine = new Float64Array(BLOCKS.length);
    for (let b = 0; b < BLOCKS.length; b++) {
      const p = BLOCKS[b];
      mine[b] = !p.solid || p.hardness < 0 ? Infinity : p.pickaxe ? (pk ? breakTicks(p.hardness, pkSpeed, pk.efficiency) : Math.ceil(100 * p.hardness)) : Math.ceil(30 * p.hardness);
    }
    this.pillarsPerN.fill(0);
    return {
      k: 0,
      cost: 0,
      mine,
      blocks: (this.inv.wool ?? 0) + (this.inv.cobbled_deepslate ?? 0) + (this.inv.deepslate_bricks ?? 0),
      wool: this.inv.wool ?? 0,
    };
  }

  /**
   * Порция перебора: клетки бота по возрастанию пути, пока счётчик операций не дойдёт до limit.
   * true — клетки кончились.
   */
  candChunk(st, limit) {
    const w = this.world;
    const c3 = this.c3;
    const order = this.botOrder;
    const count = order.length;
    const botDist = this.botDist;
    const mine = st.mine;
    const perN = this.pillarsPerN;
    const maxTunnel = this.maxTunnel;
    while (st.k < count) {
      const i = order[st.k++];
      st.cost += 10;
      this.bNav.coords(i, c3);
      const x = c3[0];
      const y = c3[1];
      const z = c3[2];
      const dist = botDist[i];
      // spot
      if (this.safeAt(x, y, z)) {
        this.candidates.push({ type: "spot", stand: i, safe: i, x, y, z, dist, prepTicks: 0, noisy: 0, blocks: 0, wardenStand: false });
      } else {
        // pillar
        const top = this.safePillarTop(x, z);
        const N = Math.max(3, top === NONE ? 3 : Math.ceil(top - y));
        if (N <= this.maxPillar && N <= st.blocks) {
          let clear = true;
          for (let kk = 0; kk <= N + 1; kk++) {
            st.cost += 3;
            if (!w.inBounds(x, y + kk, z) || w.get(x, y + kk, z) !== AIR) {
              clear = false;
              break;
            }
          }
          // наверху бот стреляет с края (смещение до 0.72 от центра): ноги и голова заходят в соседние
          // столбцы, поэтому все 8 соседей на уровнях y+N и y+N+1 свободны (иначе — карман под потолком)
          const ty = y + N;
          for (let dz = -1; dz <= 1 && clear; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dz === 0) continue;
              st.cost += 3;
              if (w.solid(x + dx, ty, z + dz) || w.solid(x + dx, ty + 1, z + dz)) {
                clear = false;
                break;
              }
            }
          }
          // узлы идут по возрастанию пути бота: на каждую высоту N достаточно PILLARS_PER_HEIGHT ближайших
          // (остальные хуже при любых весах; запас — на случай, если ближайшие заняты Варденом)
          if (clear && ++perN[N] <= PILLARS_PER_HEIGHT) {
            this.candidates.push({ type: "pillar", stand: i, x, y, z, N, dist, prepTicks: 9 * N + 12, noisy: Math.max(0, N - st.wool), blocks: N });
          }
        }
        // tunnel
        for (let d = 0; d < 4; d++) {
          const dx = DX4[d];
          const dz = DZ4[d];
          if (!w.solid(x + dx, y, z + dz) || !w.solid(x + dx, y + 1, z + dz)) continue;
          let ticks = 0;
          for (let L = 1; L <= maxTunnel; L++) {
            st.cost += 10;
            const tx = x + dx * L;
            const tz = z + dz * L;
            if (!w.inBounds(tx, y + 2, tz) || tx <= 0 || tz <= 0 || tx >= w.sx - 1 || tz >= w.sz - 1) break;
            const b0 = w.get(tx, y, tz);
            const b1 = w.get(tx, y + 1, tz);
            if (!w.solid(tx, y - 1, tz) || !w.solid(tx, y + 2, tz)) break;
            const m0 = mine[b0];
            const m1 = mine[b1];
            if (m0 === Infinity || m1 === Infinity) break;
            ticks += m0 + m1 + 10 + 5;
            if (L >= 2 && this.safeAt(tx, y, tz)) {
              const wardenStand = this.rMark[i] === 1;
              this.candidates.push({ type: "tunnel", stand: i, x, y, z, dir: [dx, dz], L, dist, prepTicks: ticks, noisy: 2 * L, blocks: 0, wardenStand, inLine: wardenStand ? null : false });
              break;
            }
          }
        }
      }
      if (st.cost >= limit) return st.k >= count;
    }
    return true;
  }

  /** Маршрут бота от стартовой клетки анализа до узла goal. */
  pathTo(goal) {
    return NavGraph.pathFromParents(this.botParent, goal);
  }
}

/**
 * Дейкстра-генератор: отдаёт управление каждые chunk закрытых узлов. buf — заранее выделенные массивы
 * {dist (Infinity), parent (−1), closed (0), order, heap} размером с мир; без него выделяются здесь.
 */
export function* dijkstraGen(nav, start, chunk = 200, buf = null) {
  const st = dijkstraBegin(nav, start, buf);
  if (start >= 0) while (dijkstraChunk(st, chunk)) yield chunk >> 1;
  return { dist: st.dist, parent: st.parent, order: st.order.subarray(0, st.count) };
}

export function dijkstraBegin(nav, start, buf = null) {
  const w = nav.world;
  const n = w.sx * w.sy * w.sz;
  const st = {
    nav,
    dist: buf ? buf.dist : new Float32Array(n).fill(Infinity),
    parent: buf ? buf.parent : new Int32Array(n).fill(-1),
    closed: buf ? buf.closed : new Uint8Array(n),
    order: buf && buf.order ? buf.order : new Int32Array(n),
    heap: buf && buf.heap ? buf.heap : new MinHeap(4096),
    ids: new Int32Array(8),
    costs: new Float64Array(8),
    count: 0,
  };
  st.heap.clear();
  if (start >= 0) {
    st.dist[start] = 0;
    st.heap.push(start, 0);
  }
  return st;
}

/** Порция Дейкстры: true — закрыто кратное chunk число узлов и работа ещё есть, false — готово. */
export function dijkstraChunk(st, chunk) {
  const { nav, dist, parent, closed, order, heap, ids, costs } = st;
  while (heap.size) {
    const i = heap.pop();
    if (closed[i]) continue;
    closed[i] = 1;
    order[st.count++] = i;
    const di = dist[i];
    const k = nav.expand(i, ids, costs);
    for (let m = 0; m < k; m++) {
      const j = ids[m];
      const nd = di + costs[m];
      if (nd < dist[j]) {
        dist[j] = nd;
        parent[j] = i;
        heap.push(j, nd);
      }
    }
    if (st.count % chunk === 0) return true;
  }
  return false;
}

/** Координаты узлов q[0..n) в три массива. */
function unpackCoords(q, k0, k1, sx, sz, rx, ry, rz) {
  for (let k = k0; k < k1; k++) {
    const i = q[k];
    rx[k] = i % sx;
    rz[k] = Math.floor(i / sx) % sz;
    ry[k] = Math.floor(i / (sx * sz));
  }
}

const MAXV = 32767;

/**
 * Полуширины строк круга: для dz ∈ [−K, K] — наибольшее w ≥ 0, при котором клетка (w, dz) в круге
 * (расстояние от центра клетки до квадрата другого столбца max(0,|d|−0.5) по осям меньше rho), иначе −1.
 */
export function diskSpans(rho) {
  const K = Math.ceil(rho + 0.5);
  const spans = new Int32Array(2 * K + 1).fill(-1);
  for (let dz = -K; dz <= K; dz++) {
    const az = Math.max(0, Math.abs(dz) - 0.5);
    if (az * az >= rho * rho) continue;
    let w = 0;
    while (true) {
      const ax = w + 1 - 0.5;
      if (ax * ax + az * az < rho * rho) w++;
      else break;
    }
    spans[dz + K] = w;
  }
  return spans;
}

/**
 * Для каждого столбца — минимум rMin и максимум rMax по столбцам R в круге (NONE — нет ни одного).
 * Круг раскладывается на строки: максимум по окну 2w+1 в строке для всех w считается рекуррентно
 * (w=1: соседи и центр; w≥2: максимум двух окон w−1 со сдвигом ±1), затем — по строкам круга.
 * O(sx·sz·(W + 2K)) вместо O(|R|·площадь круга). Генератор: отдаёт управление по ходу работы.
 */
export function* diskExtremaGen(rMin, rMax, sx, sz, rho, buf = null) {
  const spans = diskSpans(rho);
  const K = (spans.length - 1) >> 1;
  let W = 0;
  for (const v of spans) if (v > W) W = v;
  const n = sx * sz;
  const B = buf ?? allocDiskBuffers(n, rho);
  const lo0 = B.rowMin[0];
  diskInitMin(rMin, lo0, n);
  const rowMax = [rMax];
  const rowMin = [lo0];
  for (let wd = 1; wd <= W; wd++) {
    diskWiden(rowMax[wd - 1], rowMin[wd - 1], B.rowMax[wd], B.rowMin[wd], sx, sz, wd === 1);
    rowMax.push(B.rowMax[wd]);
    rowMin.push(B.rowMin[wd]);
    yield Math.ceil(n / 230);
  }
  const dMax = B.dMax.fill(NONE);
  const acc = B.acc.fill(MAXV);
  for (let dz = -K; dz <= K; dz++) {
    const wd = spans[dz + K];
    if (wd < 0) continue;
    diskAccumulate(rowMax[wd], rowMin[wd], dMax, acc, sx, sz, dz);
    yield Math.ceil(n / 230);
  }
  const dMin = B.dMin.fill(NONE);
  diskFinish(dMax, acc, dMin, n);
  return { dMin, dMax };
}

function diskInitMin(rMin, lo0, n) {
  for (let i = 0; i < n; i++) lo0[i] = rMin[i] === NONE ? MAXV : rMin[i];
}

/** Окно ширины 2·wd+1 в строке из окна wd−1 (pm/pn): максимум и минимум с соседями ±1 (wd=1 — и центр). */
function diskWiden(pm, pn, am, an, sx, sz, first) {
  for (let z = 0; z < sz; z++) {
    const b = z * sx;
    for (let x = 0; x < sx; x++) {
      let m = first ? pm[b + x] : NONE;
      let mn = first ? pn[b + x] : MAXV;
      if (x > 0) {
        if (pm[b + x - 1] > m) m = pm[b + x - 1];
        if (pn[b + x - 1] < mn) mn = pn[b + x - 1];
      }
      if (x < sx - 1) {
        if (pm[b + x + 1] > m) m = pm[b + x + 1];
        if (pn[b + x + 1] < mn) mn = pn[b + x + 1];
      }
      am[b + x] = m;
      an[b + x] = mn;
    }
  }
}

/** Строка круга со сдвигом dz: накопить её окна в dMax/acc. */
function diskAccumulate(am, an, dMax, acc, sx, sz, dz) {
  const z0 = Math.max(0, -dz);
  const z1 = Math.min(sz, sz - dz);
  for (let z = z0; z < z1; z++) {
    const src = (z + dz) * sx;
    const dst = z * sx;
    for (let x = 0; x < sx; x++) {
      const v = am[src + x];
      if (v > dMax[dst + x]) dMax[dst + x] = v;
      const u = an[src + x];
      if (u < acc[dst + x]) acc[dst + x] = u;
    }
  }
}

function diskFinish(dMax, acc, dMin, n) {
  for (let i = 0; i < n; i++) if (dMax[i] !== NONE) dMin[i] = acc[i];
}

/** Буферы diskExtremaGen для n столбцов и радиуса rho (строки окон всех ширин, аккумулятор, результат). */
export function allocDiskBuffers(n, rho) {
  const spans = diskSpans(rho);
  let W = 0;
  for (const v of spans) if (v > W) W = v;
  const buf = () => new Int16Array(n).fill(0); // страницы записываются сразу (см. SiteAnalysis)
  const rowMax = [null];
  const rowMin = [buf()];
  for (let wd = 1; wd <= W; wd++) {
    rowMax.push(buf());
    rowMin.push(buf());
  }
  return { rowMax, rowMin, acc: buf(), dMin: buf(), dMax: buf() };
}

/** То же без генератора. */
export function diskExtrema(rMin, rMax, sx, sz, rho) {
  const g = diskExtremaGen(rMin, rMax, sx, sz, rho);
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}

/** Эталон перебором (для тестов): каждый столбец R размазывается по своему кругу. */
export function diskExtremaBrute(rMin, rMax, sx, sz, rho) {
  const K = Math.ceil(rho + 0.5);
  const dMin = new Int16Array(sx * sz).fill(NONE);
  const dMax = new Int16Array(sx * sz).fill(NONE);
  for (let cz = 0; cz < sz; cz++) {
    for (let cx = 0; cx < sx; cx++) {
      const c = cz * sx + cx;
      if (rMax[c] === NONE) continue;
      for (let dz = -K; dz <= K; dz++) {
        for (let dx = -K; dx <= K; dx++) {
          const ax = Math.max(0, Math.abs(dx) - 0.5);
          const az = Math.max(0, Math.abs(dz) - 0.5);
          if (ax * ax + az * az >= rho * rho) continue;
          const x = cx + dx;
          const z = cz + dz;
          if (x < 0 || z < 0 || x >= sx || z >= sz) continue;
          const t = z * sx + x;
          if (dMax[t] === NONE || rMax[c] > dMax[t]) dMax[t] = rMax[c];
          if (dMin[t] === NONE || rMin[c] < dMin[t]) dMin[t] = rMin[c];
        }
      }
    }
  }
  return { dMin, dMax };
}
