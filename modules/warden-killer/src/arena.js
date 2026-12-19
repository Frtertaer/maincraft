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

/**
 * @param {string|number} seed
 * @param {object} [opts]
 * @returns {{world: World, seed, bot: number[], warden: number[], shrieker: number[], meta: object}}
 */
export function generateArena(seed, opts = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = tryGenerate(`${seed}`, attempt, opts);
    if (r) return r;
  }
  throw new Error(`арена ${seed}: не удалось разместить Вардена и бота за 8 попыток`);
}

function tryGenerate(seed, attempt, opts) {
  const rng = new Rng(`arena:${seed}:${attempt}`);
  const innerX = opts.innerX ?? rng.int(48, 72);
  const innerZ = opts.innerZ ?? rng.int(48, 72);
  const M = ARENA_MARGIN;
  const sx = innerX + 2 * M;
  const sz = innerZ + 2 * M;
  const floorBase = 6;
  const ceilMin = opts.ceilMin ?? rng.int(12, 20);
  const ceilMax = opts.ceilMax ?? Math.min(40, ceilMin + rng.int(4, 26));
  const sy = floorBase + 3 + ceilMax + 4;
  const w = new World(sx, sy, sz, DEEPSLATE);
  fillBox(w, 0, 0, 0, sx - 1, 0, sz - 1, BEDROCK);

  const relief = valueNoise(rng, sx, sz, 12);
  const ceil = valueNoise(rng, sx, sz, rng.int(14, 26));
  const edge = valueNoise(rng, sx, sz, 9);
  const cx = sx / 2;
  const cz = sz / 2;
  const hx = innerX / 2;
  const hz = innerZ / 2;
  const floorY = new Int16Array(sx * sz).fill(-1);
  const ceilY = new Int16Array(sx * sz).fill(-1);
  const col = (x, z) => z * sx + x;

  // 1. Пещера: сверхэллипс |u|^4 + |v|^4 ≤ 1 − 0.18·шум, пол и потолок по шумам.
  for (let z = 0; z < sz; z++) {
    for (let x = 0; x < sx; x++) {
      const u = (x + 0.5 - cx) / hx;
      const v = (z + 0.5 - cz) / hz;
      const s = u ** 4 + v ** 4;
      if (s > 1 - 0.18 * edge(x, z)) continue;
      const fy = floorBase + Math.floor(relief(x, z) * 2.99);
      const h = Math.round(ceilMin + (ceilMax - ceilMin) * ceil(x, z));
      const cy = fy + h;
      floorY[col(x, z)] = fy;
      ceilY[col(x, z)] = cy;
      fillBox(w, x, fy, z, x, Math.min(sy - 2, cy - 1), z, AIR);
    }
  }
  const inside = (x, z) => x >= 0 && z >= 0 && x < sx && z < sz && floorY[col(x, z)] >= 0;

  // 2. Центральная площадь: ровный кирпичный пол радиусом 6, вопилка в центре.
  const pcx = Math.floor(cx) + rng.int(-4, 4);
  const pcz = Math.floor(cz) + rng.int(-4, 4);
  let plazaY = floorBase + 1;
  for (let z = pcz - 6; z <= pcz + 6; z++) {
    for (let x = pcx - 6; x <= pcx + 6; x++) {
      if (!inside(x, z) || (x - pcx) ** 2 + (z - pcz) ** 2 > 36) continue;
      const fy = floorY[col(x, z)];
      for (let y = Math.min(fy, plazaY); y < plazaY; y++) w.set(x, y, z, BRICKS);
      for (let y = plazaY; y < fy; y++) w.set(x, y, z, AIR);
      w.set(x, plazaY - 1, z, BRICKS);
      floorY[col(x, z)] = plazaY;
    }
  }
  const shrieker = [pcx, plazaY, pcz];
  w.set(pcx, plazaY, pcz, SHRIEKER_BLOCK);

  const occupied = new Uint8Array(sx * sz);
  for (let z = pcz - 7; z <= pcz + 7; z++) for (let x = pcx - 7; x <= pcx + 7; x++) if (x >= 0 && z >= 0 && x < sx && z < sz) occupied[col(x, z)] = 1;
  const footprintFree = (x0, z0, x1, z1) => {
    for (let z = z0 - 1; z <= z1 + 1; z++) for (let x = x0 - 1; x <= x1 + 1; x++) if (!inside(x, z) || occupied[col(x, z)]) return false;
    return true;
  };
  const mark = (x0, z0, x1, z1) => {
    for (let z = z0 - 1; z <= z1 + 1; z++) for (let x = x0 - 1; x <= x1 + 1; x++) occupied[col(x, z)] = 1;
  };
  const maxFloor = (x0, z0, x1, z1) => {
    let m = 0;
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) m = Math.max(m, floorY[col(x, z)]);
    return m;
  };
  const minCeil = (x0, z0, x1, z1) => {
    let m = 1e9;
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) m = Math.min(m, ceilY[col(x, z)]);
    return m;
  };
  const meta = { innerX, innerZ, ceilMin, ceilMax, houses: 0, lowDoors: 0, towers: 0, walkways: 0, chambers: 0 };

  // 3. Дома: стены и крыша из кирпича, двери 1×2 (непроходимы для Вардена) или 2×3.
  const houses = rng.int(2, 5);
  for (let k = 0; k < houses; k++) {
    for (let t = 0; t < 20; t++) {
      const wd = rng.int(5, 9);
      const dp = rng.int(5, 9);
      const x0 = rng.int(M, sx - M - wd);
      const z0 = rng.int(M, sz - M - dp);
      const x1 = x0 + wd - 1;
      const z1 = z0 + dp - 1;
      if (!footprintFree(x0, z0, x1, z1)) continue;
      const fy = maxFloor(x0, z0, x1, z1);
      const room = minCeil(x0, z0, x1, z1) - fy;
      const h = Math.min(rng.int(4, 7), room - 3);
      if (h < 4) continue;
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) for (let y = floorY[col(x, z)]; y < fy; y++) w.set(x, y, z, BRICKS);
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const wall = x === x0 || x === x1 || z === z0 || z === z1;
          for (let y = fy; y < fy + h; y++) w.set(x, y, z, wall ? BRICKS : AIR);
          w.set(x, fy + h, z, BRICKS);
          floorY[col(x, z)] = fy;
        }
      }
      const doors = rng.int(1, 2);
      for (let d = 0; d < doors; d++) {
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
        if (low) meta.lowDoors++;
      }
      mark(x0, z0, x1, z1);
      meta.houses++;
      break;
    }
  }

  // 4. Башни: сплошные кирпичные столбы.
  const towers = rng.int(1, 3);
  for (let k = 0; k < towers; k++) {
    for (let t = 0; t < 20; t++) {
      const s = rng.int(3, 5);
      const x0 = rng.int(M, sx - M - s);
      const z0 = rng.int(M, sz - M - s);
      const x1 = x0 + s - 1;
      const z1 = z0 + s - 1;
      if (!footprintFree(x0, z0, x1, z1)) continue;
      const fy = maxFloor(x0, z0, x1, z1);
      const h = Math.min(rng.int(6, 20), minCeil(x0, z0, x1, z1) - fy - 3);
      if (h < 5) continue;
      fillBox(w, x0, 1, z0, x1, fy + h - 1, z1, BRICKS);
      mark(x0, z0, x1, z1);
      meta.towers++;
      break;
    }
  }

  // 5. Галереи: полоса шириной 3 на высоте 3–5 с лестницей из ступеней по 1 блоку.
  const walkways = rng.int(0, 2);
  for (let k = 0; k < walkways; k++) {
    for (let t = 0; t < 20; t++) {
      const along = rng.chance(0.5);
      const len = rng.int(10, 18);
      const height = rng.int(3, 5);
      const x0 = rng.int(M, sx - M - (along ? len + height : 3));
      const z0 = rng.int(M, sz - M - (along ? 3 : len + height));
      const x1 = along ? x0 + len + height - 1 : x0 + 2;
      const z1 = along ? z0 + 2 : z0 + len + height - 1;
      if (!footprintFree(x0, z0, x1, z1)) continue;
      const fy = maxFloor(x0, z0, x1, z1);
      if (minCeil(x0, z0, x1, z1) - fy < height + 4) continue;
      for (let i = 0; i < len + height; i++) {
        const top = i < height ? i + 1 : height; // ступени 1..height, затем ровная галерея
        for (let j = 0; j < 3; j++) {
          const x = along ? x0 + i : x0 + j;
          const z = along ? z0 + j : z0 + i;
          fillBox(w, x, 1, z, x, fy + top - 1, z, BRICKS);
          floorY[col(x, z)] = fy + top;
        }
      }
      mark(x0, z0, x1, z1);
      meta.walkways++;
      break;
    }
  }

  // 6. Боковые камеры в скале: коридор 1×2 от стены пещеры, затем комната 3–5 × 3 × 3–5.
  const chambers = rng.int(0, 2);
  for (let k = 0; k < chambers; k++) {
    for (let t = 0; t < 30; t++) {
      const dir = rng.int(0, 3);
      const [dx, dz] = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ][dir];
      // идём от центра площади наружу до стены
      const qx = Math.floor(hx / 2);
      const qz = Math.floor(hz / 2);
      let x = pcx + (dz !== 0 ? rng.int(-qx, qx) : 0);
      let z = pcz + (dx !== 0 ? rng.int(-qz, qz) : 0);
      x = Math.max(1, Math.min(sx - 2, x));
      z = Math.max(1, Math.min(sz - 2, z));
      if (!inside(x, z)) continue;
      while (inside(x + dx, z + dz)) {
        x += dx;
        z += dz;
      }
      const fy = floorY[col(x, z)];
      const corr = rng.int(6, 14);
      const rw = rng.int(3, 5);
      const rd = rng.int(3, 5);
      const ex = x + dx * (corr + rd + 1);
      const ez = z + dz * (corr + rd + 1);
      if (ex < 3 || ez < 3 || ex > sx - 4 || ez > sz - 4) continue;
      for (let i = 1; i <= corr; i++) {
        const cx2 = x + dx * i;
        const cz2 = z + dz * i;
        w.set(cx2, fy, cz2, AIR);
        w.set(cx2, fy + 1, cz2, AIR);
      }
      for (let i = corr + 1; i <= corr + rd; i++) {
        for (let j = -Math.floor(rw / 2); j <= Math.floor(rw / 2); j++) {
          const rx = x + dx * i + (dz !== 0 ? j : 0);
          const rz = z + dz * i + (dx !== 0 ? j : 0);
          for (let y = fy; y < fy + 3; y++) w.set(rx, y, rz, AIR);
        }
      }
      meta.chambers++;
      break;
    }
  }

  // 7. Пятна скалка на полу (декор, твёрдый блок).
  for (let k = 0; k < 40; k++) {
    const x = rng.int(M, sx - M - 1);
    const z = rng.int(M, sz - M - 1);
    if (inside(x, z) && !occupied[col(x, z)]) {
      const fy = floorY[col(x, z)];
      if (w.get(x, fy - 1, z) === DEEPSLATE) w.set(x, fy - 1, z, SCULK);
    }
  }

  // 8. Появление Вардена (SpawnUtil.trySpawnMob, стратегия ON_TOP_OF_COLLIDER).
  const warden = spawnWarden(w, shrieker, rng);
  if (!warden) return null;
  // 9. Бот: клетка, достижимая для бота и связанная с полом пещеры, в 4–10 блоках от вопилки.
  const botNav = new NavGraph(w, { height: 2, maxDrop: 3 });
  const wardenNav = new NavGraph(w, { height: 3, maxDrop: 64 });
  const wNode = wardenNav.nodeAt(warden[0], warden[1], warden[2]);
  if (wNode < 0) return null;
  const reachW = wardenNav.reachable(wNode);
  const cands = [];
  for (let z = shrieker[2] - 10; z <= shrieker[2] + 10; z++) {
    for (let x = shrieker[0] - 10; x <= shrieker[0] + 10; x++) {
      const d2 = (x - shrieker[0]) ** 2 + (z - shrieker[2]) ** 2;
      if (d2 < 16 || d2 > 100 || !inside(x, z)) continue;
      const y = floorY[col(x, z)];
      if (botNav.standable(x, y, z) && reachW.mark[w.idx(x, y, z)]) cands.push([x, y, z]);
    }
  }
  if (cands.length === 0) return null;
  const b = cands[rng.int(0, cands.length - 1)];
  const bot = [b[0] + 0.5, b[1], b[2] + 0.5];
  meta.wardenReachable = reachW.nodes.length;
  return { world: w, seed, bot, warden, shrieker, meta };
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
