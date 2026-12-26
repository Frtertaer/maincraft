/**
 * Генератор арен древнего города (детерминированный по сиду).
 *
 * Пещера в толще глубинного сланца: пол с мягким рельефом (0–2 блока), потолок на высоте 12–40 над полом
 * (низкочастотный шум, у каждой арены свой диапазон), края — скала толщиной 18 блоков, за пределами мира — бедрок.
 * Постройки из сланцевого кирпича: дома с дверями высотой 2 (Варден не пройдёт) или 3, башни, приподнятые
 * галереи с лестницей из ступеней по 1 блоку, боковые камеры за коридором 1×2 в скале. В центре — вопилка;
 * Варден появляется по алгоритму SpawnUtil.trySpawnMob (20 попыток, ±5 по XZ, ±6 по Y, на твёрдой опоре).
 */
import { Rng } from "../../core/src/rng.js";
import { SHRIEKER, WARDEN } from "./mechanics.js";
import { World, AIR, DEEPSLATE, BRICKS, BEDROCK, SCULK, SHRIEKER as SHRIEKER_BLOCK } from "./voxel.js";
import { NavGraph } from "./nav.js";

export const ARENA_MARGIN = 18;

function smooth(t) {
  return t * t * (3 - 2 * t);
}

/** Двумерный value noise на сетке с шагом cell: значения [0, 1). */
export function valueNoise(rng, sx, sz, cell) {
  const gx = Math.ceil(sx / cell) + 2;
  const gz = Math.ceil(sz / cell) + 2;
  const g = new Float64Array(gx * gz);
  for (let i = 0; i < g.length; i++) g[i] = rng.float();
  return (x, z) => {
    const fx = x / cell;
    const fz = z / cell;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = smooth(fx - ix);
    const tz = smooth(fz - iz);
    const a = g[iz * gx + ix];
    const b = g[iz * gx + ix + 1];
    const c = g[(iz + 1) * gx + ix];
    const d = g[(iz + 1) * gx + ix + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  };
}

function fillBox(w, x0, y0, z0, x1, y1, z1, b) {
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) w.set(x, y, z, b);
}

/** Стороны света для коридоров камер. */
const DIRS = Object.freeze([
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]);
/** Радиус кирпичной площади вокруг вопилки. */
const PLAZA_R = 6;

/**
 * Одна попытка построить арену. Шаги идут в build() по порядку, и порядок вызовов генератора случайных чисел —
 * часть формата: от него зависят все арены, на которых обучена и проверена тактика (тест сверяет их хеши).
 * Место под постройку — прямоугольник f = {x0, z0, x1, z1} (границы включительно).
 */
class ArenaBuilder {
  constructor(seed, attempt, opts) {
    const rng = new Rng(`arena:${seed}:${attempt}`);
    const innerX = opts.innerX ?? rng.int(48, 72);
    const innerZ = opts.innerZ ?? rng.int(48, 72);
    const ceilMin = opts.ceilMin ?? rng.int(12, 20);
    const ceilMax = opts.ceilMax ?? Math.min(40, ceilMin + rng.int(4, 26));
    this.seed = seed;
    this.rng = rng;
    this.sx = innerX + 2 * ARENA_MARGIN;
    this.sz = innerZ + 2 * ARENA_MARGIN;
    this.floorBase = 6;
    this.sy = this.floorBase + 3 + ceilMax + 4;
    this.w = new World(this.sx, this.sy, this.sz, DEEPSLATE);
    fillBox(this.w, 0, 0, 0, this.sx - 1, 0, this.sz - 1, BEDROCK);
    this.relief = valueNoise(rng, this.sx, this.sz, 12);
    this.ceil = valueNoise(rng, this.sx, this.sz, rng.int(14, 26));
    this.edge = valueNoise(rng, this.sx, this.sz, 9);
    /** Высота пола и потолка по столбцам; −1 — скала. */
    this.floorY = new Int16Array(this.sx * this.sz).fill(-1);
    this.ceilY = new Int16Array(this.sx * this.sz).fill(-1);
    /** Занятые постройками столбцы (с полем в 1 блок). */
    this.occupied = new Uint8Array(this.sx * this.sz);
    this.shrieker = null;
    this.meta = { innerX, innerZ, ceilMin, ceilMax, houses: 0, lowDoors: 0, towers: 0, walkways: 0, chambers: 0 };
  }

  /** @returns {object|null} арена или null, если Вардену или боту не нашлось места */
  build() {
    const { rng } = this;
    this.carveCave();
    this.plaza();
    this.scatter(rng.int(2, 5), 20, () => this.house());
    this.scatter(rng.int(1, 3), 20, () => this.tower());
    this.scatter(rng.int(0, 2), 20, () => this.walkway());
    this.scatter(rng.int(0, 2), 30, () => this.chamber());
    this.sculkPatches();
    const warden = spawnWarden(this.w, this.shrieker, rng);
    if (!warden) return null;
    const bot = this.botSpot(warden);
    if (!bot) return null;
    return { world: this.w, seed: this.seed, bot, warden, shrieker: this.shrieker, meta: this.meta };
  }

  col(x, z) {
    return z * this.sx + x;
  }

  /** Столбец внутри пещеры (не скала). */
  inside(x, z) {
    return x >= 0 && z >= 0 && x < this.sx && z < this.sz && this.floorY[this.col(x, z)] >= 0;
  }

  /** count построек, на каждую — до tries попыток; attempt возвращает true, когда место нашлось и всё поставлено. */
  scatter(count, tries, attempt) {
    for (let k = 0; k < count; k++) for (let t = 0; t < tries; t++) if (attempt()) break;
  }

  /** Свободно ли место вместе с полем в 1 блок вокруг. */
  free({ x0, z0, x1, z1 }) {
    for (let z = z0 - 1; z <= z1 + 1; z++) for (let x = x0 - 1; x <= x1 + 1; x++) if (!this.inside(x, z) || this.occupied[this.col(x, z)]) return false;
    return true;
  }

  mark({ x0, z0, x1, z1 }) {
    for (let z = z0 - 1; z <= z1 + 1; z++) for (let x = x0 - 1; x <= x1 + 1; x++) this.occupied[this.col(x, z)] = 1;
  }

  maxFloor({ x0, z0, x1, z1 }) {
    let m = 0;
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) m = Math.max(m, this.floorY[this.col(x, z)]);
    return m;
  }

  minCeil({ x0, z0, x1, z1 }) {
    let m = 1e9;
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) m = Math.min(m, this.ceilY[this.col(x, z)]);
    return m;
  }

  /** 1. Пещера: сверхэллипс |u|^4 + |v|^4 ≤ 1 − 0.18·шум, пол и потолок по шумам. */
  carveCave() {
    const { sx, sy, sz, w, floorY, ceilY, meta } = this;
    const hx = meta.innerX / 2;
    const hz = meta.innerZ / 2;
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const u = (x + 0.5 - sx / 2) / hx;
        const v = (z + 0.5 - sz / 2) / hz;
        if (u ** 4 + v ** 4 > 1 - 0.18 * this.edge(x, z)) continue;
        const fy = this.floorBase + Math.floor(this.relief(x, z) * 2.99);
        const cy = fy + Math.round(meta.ceilMin + (meta.ceilMax - meta.ceilMin) * this.ceil(x, z));
        floorY[this.col(x, z)] = fy;
        ceilY[this.col(x, z)] = cy;
        fillBox(w, x, fy, z, x, Math.min(sy - 2, cy - 1), z, AIR);
      }
    }
  }

  /** 2. Центральная площадь: ровный кирпичный пол радиусом 6, вопилка в центре; вокруг — запас под постройки. */
  plaza() {
    const { rng, w, floorY } = this;
    const px = Math.floor(this.sx / 2) + rng.int(-4, 4);
    const pz = Math.floor(this.sz / 2) + rng.int(-4, 4);
    const py = this.floorBase + 1;
    for (let z = pz - PLAZA_R; z <= pz + PLAZA_R; z++) {
      for (let x = px - PLAZA_R; x <= px + PLAZA_R; x++) {
        if (!this.inside(x, z) || (x - px) ** 2 + (z - pz) ** 2 > PLAZA_R ** 2) continue;
        const fy = floorY[this.col(x, z)];
        for (let y = Math.min(fy, py); y < py; y++) w.set(x, y, z, BRICKS);
        for (let y = py; y < fy; y++) w.set(x, y, z, AIR);
        w.set(x, py - 1, z, BRICKS);
        floorY[this.col(x, z)] = py;
      }
    }
    this.shrieker = [px, py, pz];
    w.set(px, py, pz, SHRIEKER_BLOCK);
    const r = PLAZA_R + 1;
    for (let z = pz - r; z <= pz + r; z++) for (let x = px - r; x <= px + r; x++) if (x >= 0 && z >= 0 && x < this.sx && z < this.sz) this.occupied[this.col(x, z)] = 1;
  }

  /** Случайное место wd×dp внутри полей арены. */
  footprint(wd, dp) {
    const x0 = this.rng.int(ARENA_MARGIN, this.sx - ARENA_MARGIN - wd);
    const z0 = this.rng.int(ARENA_MARGIN, this.sz - ARENA_MARGIN - dp);
    return { x0, z0, x1: x0 + wd - 1, z1: z0 + dp - 1 };
  }

  /** 3. Дом: стены и крыша из кирпича, двери 1×2 (непроходимы для Вардена) или 2×3. */
  house() {
    const { rng, w, floorY } = this;
    const wd = rng.int(5, 9);
    const dp = rng.int(5, 9);
    const f = this.footprint(wd, dp);
    if (!this.free(f)) return false;
    const { x0, z0, x1, z1 } = f;
    const fy = this.maxFloor(f);
    const h = Math.min(rng.int(4, 7), this.minCeil(f) - fy - 3);
    if (h < 4) return false;
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) for (let y = floorY[this.col(x, z)]; y < fy; y++) w.set(x, y, z, BRICKS);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const wall = x === x0 || x === x1 || z === z0 || z === z1;
        for (let y = fy; y < fy + h; y++) w.set(x, y, z, wall ? BRICKS : AIR);
        w.set(x, fy + h, z, BRICKS);
        floorY[this.col(x, z)] = fy;
      }
    }
    const doors = rng.int(1, 2);
    for (let d = 0; d < doors; d++) this.door(f, fy);
    this.mark(f);
    this.meta.houses++;
    return true;
  }

  door({ x0, z0, x1, z1 }, fy) {
    const { rng, w } = this;
    const low = rng.chance(0.6);
    const side = rng.int(0, 3);
    const dh = low ? 2 : 3;
    const dw = low ? 1 : 2;
    if (side < 2) {
      const dz = rng.int(z0 + 1, z1 - dw);
      const x = side === 0 ? x0 : x1;
      for (let i = 0; i < dw; i++) for (let y = fy; y < fy + dh; y++) w.set(x, y, dz + i, AIR);
    } else {
      const dx = rng.int(x0 + 1, x1 - dw);
      const z = side === 2 ? z0 : z1;
      for (let i = 0; i < dw; i++) for (let y = fy; y < fy + dh; y++) w.set(dx + i, y, z, AIR);
    }
    if (low) this.meta.lowDoors++;
  }

  /** 4. Башня: сплошной кирпичный столб. */
  tower() {
    const { rng } = this;
    const s = rng.int(3, 5);
    const f = this.footprint(s, s);
    if (!this.free(f)) return false;
    const fy = this.maxFloor(f);
    const h = Math.min(rng.int(6, 20), this.minCeil(f) - fy - 3);
    if (h < 5) return false;
    fillBox(this.w, f.x0, 1, f.z0, f.x1, fy + h - 1, f.z1, BRICKS);
    this.mark(f);
    this.meta.towers++;
    return true;
  }

  /** 5. Галерея: полоса шириной 3 на высоте 3–5 с лестницей из ступеней по 1 блоку. */
  walkway() {
    const { rng } = this;
    const along = rng.chance(0.5);
    const len = rng.int(10, 18);
    const height = rng.int(3, 5);
    const total = len + height;
    const f = this.footprint(along ? total : 3, along ? 3 : total);
    if (!this.free(f)) return false;
    const fy = this.maxFloor(f);
    if (this.minCeil(f) - fy < height + 4) return false;
    for (let i = 0; i < total; i++) {
      const top = i < height ? i + 1 : height; // ступени 1..height, затем ровная галерея
      for (let j = 0; j < 3; j++) {
        const x = f.x0 + (along ? i : j);
        const z = f.z0 + (along ? j : i);
        fillBox(this.w, x, 1, z, x, fy + top - 1, z, BRICKS);
        this.floorY[this.col(x, z)] = fy + top;
      }
    }
    this.mark(f);
    this.meta.walkways++;
    return true;
  }

  /** 6. Боковая камера в скале: коридор 1×2 от стены пещеры, затем комната 3–5 × 3 × 3–5. */
  chamber() {
    const { rng, w, sx, sz } = this;
    const [dx, dz] = DIRS[rng.int(0, 3)];
    const wall = this.wallFrom(dx, dz);
    if (!wall) return false;
    const [x, z] = wall;
    const fy = this.floorY[this.col(x, z)];
    const corr = rng.int(6, 14);
    const half = Math.floor(rng.int(3, 5) / 2);
    const rd = rng.int(3, 5);
    const ex = x + dx * (corr + rd + 1);
    const ez = z + dz * (corr + rd + 1);
    if (ex < 3 || ez < 3 || ex > sx - 4 || ez > sz - 4) return false;
    for (let i = 1; i <= corr; i++) fillBox(w, x + dx * i, fy, z + dz * i, x + dx * i, fy + 1, z + dz * i, AIR);
    for (let i = corr + 1; i <= corr + rd; i++) {
      for (let j = -half; j <= half; j++) {
        const rx = x + dx * i + (dz !== 0 ? j : 0);
        const rz = z + dz * i + (dx !== 0 ? j : 0);
        fillBox(w, rx, fy, rz, rx, fy + 2, rz, AIR);
      }
    }
    this.meta.chambers++;
    return true;
  }

  /** Последний столбец пещеры, если идти от площади (со случайным сдвигом вбок) до стены; null — начали в скале. */
  wallFrom(dx, dz) {
    const { rng, sx, sz, meta } = this;
    const [px, , pz] = this.shrieker;
    const qx = Math.floor(meta.innerX / 4);
    const qz = Math.floor(meta.innerZ / 4);
    let x = px + (dz !== 0 ? rng.int(-qx, qx) : 0);
    let z = pz + (dx !== 0 ? rng.int(-qz, qz) : 0);
    x = Math.max(1, Math.min(sx - 2, x));
    z = Math.max(1, Math.min(sz - 2, z));
    if (!this.inside(x, z)) return null;
    while (this.inside(x + dx, z + dz)) {
      x += dx;
      z += dz;
    }
    return [x, z];
  }

  /** 7. Пятна скалка на полу (декор, твёрдый блок). */
  sculkPatches() {
    const { rng, w } = this;
    for (let k = 0; k < 40; k++) {
      const x = rng.int(ARENA_MARGIN, this.sx - ARENA_MARGIN - 1);
      const z = rng.int(ARENA_MARGIN, this.sz - ARENA_MARGIN - 1);
      if (!this.inside(x, z) || this.occupied[this.col(x, z)]) continue;
      const fy = this.floorY[this.col(x, z)];
      if (w.get(x, fy - 1, z) === DEEPSLATE) w.set(x, fy - 1, z, SCULK);
    }
  }

  /** 9. Бот: клетка, достижимая для бота и связанная с полом пещеры, в 4–10 блоках от вопилки; null — нет такой. */
  botSpot(warden) {
    const { w, shrieker } = this;
    const botNav = new NavGraph(w, { height: 2, maxDrop: 3 });
    const wardenNav = new NavGraph(w, { height: 3, maxDrop: 64 });
    const wNode = wardenNav.nodeAt(warden[0], warden[1], warden[2]);
    if (wNode < 0) return null;
    const reachW = wardenNav.reachable(wNode);
    const cands = [];
    for (let z = shrieker[2] - 10; z <= shrieker[2] + 10; z++) {
      for (let x = shrieker[0] - 10; x <= shrieker[0] + 10; x++) {
        const d2 = (x - shrieker[0]) ** 2 + (z - shrieker[2]) ** 2;
        if (d2 < 16 || d2 > 100 || !this.inside(x, z)) continue;
        const y = this.floorY[this.col(x, z)];
        if (botNav.standable(x, y, z) && reachW.mark[w.idx(x, y, z)]) cands.push([x, y, z]);
      }
    }
    if (cands.length === 0) return null;
    const b = cands[this.rng.int(0, cands.length - 1)];
    this.meta.wardenReachable = reachW.nodes.length;
    return [b[0] + 0.5, b[1], b[2] + 0.5];
  }
}

/**
 * @param {string|number} seed
 * @param {object} [opts]
 * @returns {{world: World, seed, bot: number[], warden: number[], shrieker: number[], meta: object}}
 */
export function generateArena(seed, opts = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = new ArenaBuilder(`${seed}`, attempt, opts).build();
    if (r) return r;
  }
  throw new Error(`арена ${seed}: не удалось разместить Вардена и бота за 8 попыток`);
}

/** SpawnUtil.trySpawnMob(WARDEN, TRIGGERED, level, pos, 20, 5, 6, ON_TOP_OF_COLLIDER). */
export function spawnWarden(w, shrieker, rng) {
  for (let a = 0; a < SHRIEKER.spawnAttempts; a++) {
    const dx = rng.int(-SHRIEKER.spawnRangeXZ, SHRIEKER.spawnRangeXZ);
    const dz = rng.int(-SHRIEKER.spawnRangeXZ, SHRIEKER.spawnRangeXZ);
    const x = shrieker[0] + dx;
    const z = shrieker[2] + dz;
    // moveToPossibleSpawnPosition: сверху (y + 6) вниз до (y − 6): опора твёрдая, клетка над ней свободна
    let above = w.get(x, shrieker[1] + SHRIEKER.spawnRangeY, z);
    for (let y = shrieker[1] + SHRIEKER.spawnRangeY - 1; y >= shrieker[1] - SHRIEKER.spawnRangeY - 1; y--) {
      const here = w.get(x, y, z);
      if (above === AIR && w.solid(x, y, z)) {
        const fx = x + 0.5;
        const fz = z + 0.5;
        const fy = y + 1;
        const hw = WARDEN.width / 2;
        if (!w.boxCollides(fx - hw, fy, fz - hw, fx + hw, fy + WARDEN.height, fz + hw)) return [fx, fy, fz];
        break;
      }
      above = here;
    }
  }
  return null;
}
