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
 *   pillar — столб из блоков на клетке пола высотой N (до безопасной высоты, не ниже 3), колонна свободна;
 *   tunnel — прямой тоннель 1×2 в скале от клетки у стены до первой безопасной глубины L (пол и потолок целы,
 *            Варден высотой 2.9 внутрь не войдёт).
 * Анализ — генератор: работу можно раздать по тикам (yield после порций), бюджет в единицах работы, без часов.
 */
import { PICKAXE_SPEED, breakTicks } from "./mechanics.js";
import { NavGraph } from "./nav.js";
import { BLOCKS, AIR } from "./voxel.js";

export const SAFE_H = 15;
export const SAFE_V = 20;
const NONE = -32768;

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
    this.work = 0;
    this.candidates = [];
    this.gen = this.run();
  }

  /** Продвинуть анализ на budget порций; true — готово. */
  step(budget = Infinity) {
    for (let i = 0; i < budget && !this.done; i++) {
      const r = this.gen.next();
      this.work++;
      if (r.done) this.done = true;
    }
    return this.done;
  }

  finish() {
    return this.step(Infinity);
  }

  col(x, z) {
    return z * this.world.sx + x;
  }

  /** Безопасна ли позиция ног в клетке (x, y, z) с запасами mH/mV. */
  safeAt(x, y, z) {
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

  *run() {
    const w = this.world;
    const { sx, sz } = w;
    // 1. R: BFS навигации Вардена
    this.wNav = new NavGraph(w, { height: 3, maxDrop: 64 });
    const ws = this.wNav.nodeAt(this.warden[0], this.warden[1], this.warden[2]);
    const mark = new Uint8Array(w.sx * w.sy * w.sz);
    const nodes = [];
    if (ws >= 0) {
      const q = [ws];
      mark[ws] = 1;
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi];
        nodes.push(i);
        this.wNav.neighbors(i, (j) => {
          if (!mark[j]) {
            mark[j] = 1;
            q.push(j);
          }
        });
        if (qi % 1500 === 1499) yield;
      }
    }
    this.rMark = mark;
    this.rNodes = nodes;
    // 2. min/max высот R по столбцам
    const rMin = new Int16Array(sx * sz).fill(NONE);
    const rMax = new Int16Array(sx * sz).fill(NONE);
    const cols = [];
    const c3 = [0, 0, 0];
    for (const i of nodes) {
      this.wNav.coords(i, c3);
      const c = this.col(c3[0], c3[2]);
      if (rMax[c] === NONE) {
        cols.push(c);
        rMin[c] = c3[1];
        rMax[c] = c3[1];
      } else {
        if (c3[1] < rMin[c]) rMin[c] = c3[1];
        if (c3[1] > rMax[c]) rMax[c] = c3[1];
      }
    }
    yield;
    // 3. круг радиуса rho: расстояние от центра столбца до квадрата другого столбца < rho
    const K = Math.ceil(this.rho + 0.5);
    const offs = [];
    for (let dz = -K; dz <= K; dz++) {
      for (let dx = -K; dx <= K; dx++) {
        const ax = Math.max(0, Math.abs(dx) - 0.5);
        const az = Math.max(0, Math.abs(dz) - 0.5);
        if (ax * ax + az * az < this.rho * this.rho) offs.push(dx, dz);
      }
    }
    const dMin = new Int16Array(sx * sz).fill(NONE);
    const dMax = new Int16Array(sx * sz).fill(NONE);
    let k = 0;
    for (const c of cols) {
      const cx = c % sx;
      const cz = (c - cx) / sx;
      const lo = rMin[c];
      const hi = rMax[c];
      for (let o = 0; o < offs.length; o += 2) {
        const x = cx + offs[o];
        const z = cz + offs[o + 1];
        if (x < 0 || z < 0 || x >= sx || z >= sz) continue;
        const t = z * sx + x;
        if (dMax[t] === NONE) {
          dMax[t] = hi;
          dMin[t] = lo;
        } else {
          if (hi > dMax[t]) dMax[t] = hi;
          if (lo < dMin[t]) dMin[t] = lo;
        }
      }
      if (++k % 120 === 0) yield;
    }
    this.dMin = dMin;
    this.dMax = dMax;
    // 4. Дейкстра бота (высота 2, спуск до 3 блоков без урона)
    this.bNav = new NavGraph(w, { height: 2, maxDrop: 3 });
    const bs = this.bNav.nodeAt(this.bot[0], this.bot[1], this.bot[2]);
    this.botStart = bs;
    const dj = yield* dijkstraGen(this.bNav, bs);
    this.botDist = dj.dist;
    this.botParent = dj.parent;
    this.botOrder = dj.order;
    // 5. кандидаты
    yield* this.collectCandidates();
  }

  *collectCandidates() {
    const w = this.world;
    const c3 = [0, 0, 0];
    const blocks = (this.inv.wool ?? 0) + (this.inv.cobbled_deepslate ?? 0) + (this.inv.deepslate_bricks ?? 0);
    const pk = this.loadout.pickaxe;
    const pkSpeed = PICKAXE_SPEED[pk.tier];
    const mineTicks = (b) => {
      const p = BLOCKS[b];
      if (!p.solid || p.hardness < 0) return Infinity;
      return p.pickaxe ? breakTicks(p.hardness, pkSpeed, pk.efficiency) : Math.ceil(30 * p.hardness);
    };
    let n = 0;
    for (const i of this.botOrder) {
      const [x, y, z] = this.bNav.coords(i, c3);
      const dist = this.botDist[i];
      // spot
      if (this.safeAt(x, y, z)) {
        this.candidates.push({ type: "spot", stand: i, safe: i, x, y, z, dist, prepTicks: 0, noisy: 0, blocks: 0 });
      } else {
        // pillar
        const top = this.safePillarTop(x, z);
        const N = Math.max(3, top === NONE ? 3 : Math.ceil(top - y));
        if (N <= this.maxPillar && N <= blocks) {
          let clear = true;
          for (let kk = 0; kk <= N + 1; kk++) {
            if (!w.inBounds(x, y + kk, z) || w.get(x, y + kk, z) !== AIR) {
              clear = false;
              break;
            }
          }
          if (clear) {
            const wool = this.inv.wool ?? 0;
            this.candidates.push({ type: "pillar", stand: i, x, y, z, N, dist, prepTicks: 9 * N + 12, noisy: Math.max(0, N - wool), blocks: N });
          }
        }
        // tunnel
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          if (!w.solid(x + dx, y, z + dz) || !w.solid(x + dx, y + 1, z + dz)) continue;
          let ticks = 0;
          for (let L = 1; L <= this.maxTunnel; L++) {
            const tx = x + dx * L;
            const tz = z + dz * L;
            if (!w.inBounds(tx, y + 2, tz) || tx <= 0 || tz <= 0 || tx >= w.sx - 1 || tz >= w.sz - 1) break;
            const b0 = w.get(tx, y, tz);
            const b1 = w.get(tx, y + 1, tz);
            if (!w.solid(tx, y - 1, tz) || !w.solid(tx, y + 2, tz)) break;
            const m0 = mineTicks(b0);
            const m1 = mineTicks(b1);
            if (!Number.isFinite(m0) || !Number.isFinite(m1)) break;
            ticks += m0 + m1 + 10 + 5;
            if (L >= 2 && this.safeAt(tx, y, tz)) {
              this.candidates.push({ type: "tunnel", stand: i, x, y, z, dir: [dx, dz], L, dist, prepTicks: ticks, noisy: 2 * L, blocks: 0 });
              break;
            }
          }
        }
      }
      if (++n % 400 === 0) yield;
    }
  }

  /** Маршрут бота от стартовой клетки анализа до узла goal. */
  pathTo(goal) {
    return NavGraph.pathFromParents(this.botParent, goal);
  }
}

/** Дейкстра-генератор: отдаёт управление каждые chunk закрытых узлов. */
export function* dijkstraGen(nav, start, chunk = 1500) {
  const w = nav.world;
  const n = w.sx * w.sy * w.sz;
  const dist = new Float32Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const order = [];
  if (start < 0) return { dist, parent, order };
  const ids = [];
  const keys = [];
  const push = (id, key) => {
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
  };
  const pop = () => {
    const top = ids[0];
    const lastId = ids.pop();
    const lastKey = keys.pop();
    if (ids.length) {
      let i = 0;
      const m = ids.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= m) break;
        if (c + 1 < m && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= lastKey) break;
        ids[i] = ids[c];
        keys[i] = keys[c];
        i = c;
      }
      ids[i] = lastId;
      keys[i] = lastKey;
    }
    return top;
  };
  dist[start] = 0;
  push(start, 0);
  while (ids.length) {
    const i = pop();
    if (closed[i]) continue;
    closed[i] = 1;
    order.push(i);
    const di = dist[i];
    nav.neighbors(i, (j, cost) => {
      const nd = di + cost;
      if (nd < dist[j]) {
        dist[j] = nd;
        parent[j] = i;
        push(j, nd);
      }
    });
    if (order.length % chunk === 0) yield;
  }
  return { dist, parent, order };
}
