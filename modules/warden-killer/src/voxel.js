/**
 * Воксельный мир арены: блоки 1×1×1, столкновения AABB по осям (как Entity.collide),
 * трассировка луча (DDA) для прямой видимости и снарядов, перекрытие вибраций шерстью.
 */
import { BLOCK_HARDNESS } from "./mechanics.js";

export const AIR = 0;
export const DEEPSLATE = 1;
export const BRICKS = 2;
export const WOOL = 3;
export const COBBLED = 4;
export const BEDROCK = 5;
export const SCULK = 6;
export const SHRIEKER = 7;

/** Свойства блоков: твёрдость, нужна ли кирка, теги вибраций. */
export const BLOCKS = [
  { name: "air", solid: false, hardness: 0, pickaxe: false, occludes: false, dampens: false },
  { name: "deepslate", solid: true, hardness: BLOCK_HARDNESS.deepslate, pickaxe: true, occludes: false, dampens: false },
  { name: "deepslate_bricks", solid: true, hardness: BLOCK_HARDNESS.deepslate_bricks, pickaxe: true, occludes: false, dampens: false },
  { name: "wool", solid: true, hardness: BLOCK_HARDNESS.wool, pickaxe: false, occludes: true, dampens: true },
  { name: "cobbled_deepslate", solid: true, hardness: BLOCK_HARDNESS.cobbled_deepslate, pickaxe: true, occludes: false, dampens: false },
  { name: "bedrock", solid: true, hardness: -1, pickaxe: false, occludes: false, dampens: false },
  { name: "sculk", solid: true, hardness: BLOCK_HARDNESS.sculk, pickaxe: false, occludes: false, dampens: false },
  { name: "sculk_shrieker", solid: true, hardness: 3.0, pickaxe: false, occludes: false, dampens: false },
];

const SOLID = BLOCKS.map((b) => b.solid);
const EPS = 1e-7;

export class World {
  constructor(sx, sy, sz, fill = AIR) {
    this.sx = sx;
    this.sy = sy;
    this.sz = sz;
    this.cells = new Uint8Array(sx * sy * sz).fill(fill);
    this.version = 0; // растёт при каждом изменении блоков (кеши навигации сверяются с ним)
  }

  idx(x, y, z) {
    return (y * this.sz + z) * this.sx + x;
  }

  inBounds(x, y, z) {
    return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz;
  }

  /** За пределами мира — бедрок: арена замкнута. */
  get(x, y, z) {
    if (x < 0 || y < 0 || z < 0 || x >= this.sx || y >= this.sy || z >= this.sz) return BEDROCK;
    return this.cells[(y * this.sz + z) * this.sx + x];
  }

  set(x, y, z, b) {
    if (!this.inBounds(x, y, z)) return false;
    const i = this.idx(x, y, z);
    if (this.cells[i] === b) return false;
    this.cells[i] = b;
    this.version++;
    return true;
  }

  solid(x, y, z) {
    return SOLID[this.get(x, y, z)];
  }

  /** Есть ли твёрдый блок, пересекающий бокс (строгое пересечение). */
  boxCollides(minX, minY, minZ, maxX, maxY, maxZ) {
    const x0 = Math.floor(minX + EPS);
    const x1 = Math.floor(maxX - EPS);
    const y0 = Math.floor(minY + EPS);
    const y1 = Math.floor(maxY - EPS);
    const z0 = Math.floor(minZ + EPS);
    const z1 = Math.floor(maxZ - EPS);
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) if (this.solid(x, y, z)) return true;
    return false;
  }

  /**
   * Сдвиг бокса по одной оси с упором в твёрдые блоки. box — {minX..maxZ}, axis 0/1/2, d — желаемый сдвиг.
   * Возвращает допустимый сдвиг (как Shapes.collide для полных блоков).
   */
  clip(box, axis, d) {
    if (d === 0) return 0;
    let lo0, hi0, lo1, hi1; // диапазоны двух других осей (строго внутри)
    let minA, maxA;
    if (axis === 0) {
      lo0 = Math.floor(box.minY + EPS); hi0 = Math.floor(box.maxY - EPS);
      lo1 = Math.floor(box.minZ + EPS); hi1 = Math.floor(box.maxZ - EPS);
      minA = box.minX; maxA = box.maxX;
    } else if (axis === 1) {
      lo0 = Math.floor(box.minX + EPS); hi0 = Math.floor(box.maxX - EPS);
      lo1 = Math.floor(box.minZ + EPS); hi1 = Math.floor(box.maxZ - EPS);
      minA = box.minY; maxA = box.maxY;
    } else {
      lo0 = Math.floor(box.minX + EPS); hi0 = Math.floor(box.maxX - EPS);
      lo1 = Math.floor(box.minY + EPS); hi1 = Math.floor(box.maxY - EPS);
      minA = box.minZ; maxA = box.maxZ;
    }
    if (d > 0) {
      const from = Math.floor(maxA - EPS) + 1;
      const to = Math.floor(maxA + d - EPS);
      for (let a = from; a <= to; a++) {
        if (this.layerSolid(axis, a, lo0, hi0, lo1, hi1)) return Math.max(0, Math.min(d, a - maxA));
      }
    } else {
      const from = Math.floor(minA + EPS) - 1;
      const to = Math.floor(minA + d + EPS);
      for (let a = from; a >= to; a--) {
        if (this.layerSolid(axis, a, lo0, hi0, lo1, hi1)) return Math.min(0, Math.max(d, a + 1 - minA));
      }
    }
    return d;
  }

  layerSolid(axis, a, lo0, hi0, lo1, hi1) {
    for (let p = lo0; p <= hi0; p++) {
      for (let q = lo1; q <= hi1; q++) {
        const solid = axis === 0 ? this.solid(a, p, q) : axis === 1 ? this.solid(p, a, q) : this.solid(p, q, a);
        if (solid) return true;
      }
    }
    return false;
  }

  /**
   * Луч из (x0,y0,z0) в (x1,y1,z1) по клеткам (Amanatides–Woo). visit(x, y, z, tEnter) → true останавливает обход.
   * Возвращает {x, y, z, t} первой клетки, где visit вернул true, иначе null.
   */
  traverse(x0, y0, z0, x1, y1, z1, visit) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    let x = Math.floor(x0);
    let y = Math.floor(y0);
    let z = Math.floor(z0);
    const ex = Math.floor(x1);
    const ey = Math.floor(y1);
    const ez = Math.floor(z1);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX ? Math.abs(1 / dx) : Infinity;
    const tDeltaY = stepY ? Math.abs(1 / dy) : Infinity;
    const tDeltaZ = stepZ ? Math.abs(1 / dz) : Infinity;
    let tMaxX = stepX > 0 ? (x + 1 - x0) * tDeltaX : stepX < 0 ? (x0 - x) * tDeltaX : Infinity;
    let tMaxY = stepY > 0 ? (y + 1 - y0) * tDeltaY : stepY < 0 ? (y0 - y) * tDeltaY : Infinity;
    let tMaxZ = stepZ > 0 ? (z + 1 - z0) * tDeltaZ : stepZ < 0 ? (z0 - z) * tDeltaZ : Infinity;
    let t = 0;
    for (let guard = 0; guard < 4096; guard++) {
      if (visit(x, y, z, t)) return { x, y, z, t };
      if (x === ex && y === ey && z === ez) return null;
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        t = tMaxX;
        if (t > 1) return null;
        x += stepX;
        tMaxX += tDeltaX;
      } else if (tMaxY < tMaxZ) {
        t = tMaxY;
        if (t > 1) return null;
        y += stepY;
        tMaxY += tDeltaY;
      } else {
        t = tMaxZ;
        if (t > 1) return null;
        z += stepZ;
        tMaxZ += tDeltaZ;
      }
    }
    return null;
  }

  /** Первая твёрдая клетка на отрезке (null — отрезок свободен). */
  raycastSolid(x0, y0, z0, x1, y1, z1) {
    return this.traverse(x0, y0, z0, x1, y1, z1, (x, y, z) => this.solid(x, y, z));
  }

  /** Прямая видимость между точками: нет твёрдых клеток на отрезке. */
  lineOfSight(x0, y0, z0, x1, y1, z1) {
    return this.raycastSolid(x0, y0, z0, x1, y1, z1) === null;
  }

  /**
   * VibrationSystem.Listener.isOccluded: отрезок между центрами клеток источника и слушателя проходит
   * через блок из тега occludes_vibration_signals (шерсть). Камень вибрации НЕ перекрывает.
   */
  vibrationOccluded(sx, sy, sz, lx, ly, lz) {
    const ax = Math.floor(sx) + 0.5;
    const ay = Math.floor(sy) + 0.5;
    const az = Math.floor(sz) + 0.5;
    const bx = Math.floor(lx) + 0.5;
    const by = Math.floor(ly) + 0.5;
    const bz = Math.floor(lz) + 0.5;
    const hit = (x, y, z) => BLOCKS[this.get(x, y, z)].occludes;
    // Как в ванили: шесть лучей из центра источника, сдвинутого на 1e-5 вдоль каждой оси;
    // перекрыто, только если все шесть упираются в шерсть (лучи по рёбрам и углам клеток не «проскакивают»).
    for (let k = 0; k < 6; k++) {
      const o = k & 1 ? -1e-5 : 1e-5;
      const ox = k >> 1 === 0 ? o : 0;
      const oy = k >> 1 === 1 ? o : 0;
      const oz = k >> 1 === 2 ? o : 0;
      if (this.traverse(ax + ox, ay + oy, az + oz, bx, by, bz, hit) === null) return false;
    }
    return true;
  }

  /** Самая верхняя твёрдая клетка в столбце не выше y (−1, если нет). */
  floorBelow(x, y, z) {
    for (let yy = Math.min(y, this.sy - 1); yy >= 0; yy--) if (this.solid(x, yy, z)) return yy;
    return -1;
  }

  clone() {
    const w = new World(this.sx, this.sy, this.sz);
    w.cells.set(this.cells);
    w.version = this.version;
    return w;
  }
}

/** AABB сущности по позиции ног (центр по x/z). */
/** Расстояние от точки до AABB клетки (bx, by, bz). */
export function pointBlockDist(px, py, pz, bx, by, bz) {
  const dx = Math.max(bx - px, 0, px - (bx + 1));
  const dy = Math.max(by - py, 0, py - (by + 1));
  const dz = Math.max(bz - pz, 0, pz - (bz + 1));
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

const FACES = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Видна ли клетка из глаз (ex, ey, ez): хотя бы к одной открытой грани отрезок не пересекает другие твёрдые
 * клетки — клиент может навести на неё прицел. Общая проверка симулятора (копание) и адаптера Mineflayer.
 */
export function blockTargetable(world, ex, ey, ez, bx, by, bz) {
  for (const [fx, fy, fz] of FACES) {
    if (world.solid(bx + fx, by + fy, bz + fz)) continue;
    const px = bx + 0.5 + fx * 0.499;
    const py = by + 0.5 + fy * 0.499;
    const pz = bz + 0.5 + fz * 0.499;
    const hit = world.traverse(ex, ey, ez, px, py, pz, (x, y, z) => !(x === bx && y === by && z === bz) && world.solid(x, y, z));
    if (!hit) return true;
  }
  return false;
}

export function entityBox(x, y, z, width, height, out = {}) {
  const h = width / 2;
  out.minX = x - h;
  out.maxX = x + h;
  out.minY = y;
  out.maxY = y + height;
  out.minZ = z - h;
  out.maxZ = z + h;
  return out;
}

export function boxesIntersect(a, b) {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY && a.minZ < b.maxZ && a.maxZ > b.minZ;
}

/** Пересечение отрезка с AABB (метод плит): t ∈ [0, 1] входа или −1. */
export function segmentBoxT(x0, y0, z0, x1, y1, z1, b) {
  let tmin = 0;
  let tmax = 1;
  const d = [x1 - x0, y1 - y0, z1 - z0];
  const o = [x0, y0, z0];
  const lo = [b.minX, b.minY, b.minZ];
  const hi = [b.maxX, b.maxY, b.maxZ];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      if (o[i] < lo[i] || o[i] > hi[i]) return -1;
    } else {
      let t1 = (lo[i] - o[i]) / d[i];
      let t2 = (hi[i] - o[i]) / d[i];
      if (t1 > t2) [t1, t2] = [t2, t1];
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
  }
  return tmin;
}
