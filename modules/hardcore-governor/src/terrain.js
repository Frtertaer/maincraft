/**
 * Запросы к местности для Governor. Местность приходит в снимке как terrain.blockAt(x, y, z) →
 * "air" | "solid" | "water" | "lava" | "fire" | "void" | "unknown" (адаптер Mineflayer сводит имена блоков к этим
 * классам). Все проверки ограничены по объёму: локальная карта 15×15 столбцов строится один раз за тик.
 */
export const PASSABLE = new Set(["air", "water", "fire"]);
export const HAZARD_CELLS = new Set(["lava", "fire", "void"]);

const fl = Math.floor;

/** Урон от падения с высоты h (LivingEntity.calculateFallDamage, без Прыгучести и Невесомости). */
export function fallDamage(h) {
  return Math.max(0, Math.ceil(h - 3));
}

/**
 * Что под точкой (x, y, z): сколько лететь и куда.
 * @returns {{depth: number, landing: "solid"|"water"|"lava"|"void"|"unknown", floorY: number}}
 *   depth — высота от y до поверхности приземления (0 — стоит на опоре)
 */
export function dropBelow(terrain, x, y, z, max = 48) {
  const X = fl(x);
  const Z = fl(z);
  const start = fl(y + 1e-6);
  for (let yy = start; yy >= start - max; yy--) {
    const c = terrain.blockAt(X, yy, Z);
    if (c === "solid") return { depth: Math.max(0, y - (yy + 1)), landing: "solid", floorY: yy + 1 };
    if (c === "water" || c === "lava" || c === "void" || c === "unknown") return { depth: Math.max(0, y - (yy + 1)), landing: c, floorY: yy + 1 };
    // воздух и огонь — летим дальше (огонь не держит)
  }
  return { depth: max, landing: "unknown", floorY: start - max };
}

/** Опора под боксом игрока шириной w: стоит ли хоть один угол на твёрдом блоке прямо под ногами. */
export function supported(terrain, x, y, z, w = 0.6) {
  const h = w / 2 - 1e-3;
  const Y = fl(y - 0.01);
  for (const [dx, dz] of [
    [-h, -h],
    [h, -h],
    [-h, h],
    [h, h],
  ]) {
    if (terrain.blockAt(fl(x + dx), Y, fl(z + dz)) === "solid") return true;
  }
  return false;
}

/** Ближайшая клетка из набора kinds в кубе радиуса r (по центрам клеток), или Infinity. */
export function nearestCell(terrain, x, y, z, kinds, r = 3) {
  const X = fl(x);
  const Y = fl(y);
  const Z = fl(z);
  let best = Infinity;
  for (let dy = -2; dy <= 1; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (!kinds.has(terrain.blockAt(X + dx, Y + dy, Z + dz))) continue;
        // расстояние по горизонтали до ближайшей точки клетки
        const cx = Math.max(X + dx, Math.min(x, X + dx + 1));
        const cz = Math.max(Z + dz, Math.min(z, Z + dz + 1));
        const d = Math.hypot(cx - x, cz - z);
        if (d < best) best = d;
      }
    }
  }
  return best;
}

/** Клетки тела игрока (ноги и голова) содержат kind. */
export function bodyIn(terrain, x, y, z, kind, w = 0.6) {
  const h = w / 2;
  for (const yy of [fl(y + 0.05), fl(y + 1.0), fl(y + 1.75)]) {
    for (const [dx, dz] of [
      [-h, -h],
      [h, -h],
      [-h, h],
      [h, h],
    ]) {
      if (terrain.blockAt(fl(x + dx), yy, fl(z + dz)) === kind) return true;
    }
  }
  return false;
}

/**
 * Обход клеток на отрезке (x0, y0, z0) → (x1, y1, z1) по порядку (Amanatides–Woo). visit(X, Y, Z) → true
 * останавливает обход. Возвращает true, если обход остановлен.
 */
export function walkLine(x0, y0, z0, x1, y1, z1, visit, max = 256) {
  let X = fl(x0);
  let Y = fl(y0);
  let Z = fl(z0);
  const X1 = fl(x1);
  const Y1 = fl(y1);
  const Z1 = fl(z1);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  const sz = Math.sign(dz);
  const tdx = sx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tdy = sy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tdz = sz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tx = sx > 0 ? (X + 1 - x0) * tdx : sx < 0 ? (x0 - X) * tdx : Infinity;
  let ty = sy > 0 ? (Y + 1 - y0) * tdy : sy < 0 ? (y0 - Y) * tdy : Infinity;
  let tz = sz > 0 ? (Z + 1 - z0) * tdz : sz < 0 ? (z0 - Z) * tdz : Infinity;
  for (let i = 0; i < max; i++) {
    if (visit(X, Y, Z)) return true;
    if (X === X1 && Y === Y1 && Z === Z1) return false;
    if (tx <= ty && tx <= tz) {
      if (tx > 1) return false;
      X += sx;
      tx += tdx;
    } else if (ty <= tz) {
      if (ty > 1) return false;
      Y += sy;
      ty += tdy;
    } else {
      if (tz > 1) return false;
      Z += sz;
      tz += tdz;
    }
  }
  return false;
}

/** Прямая видимость между точками по классам местности: true, если на отрезке нет твёрдых клеток. */
export function clearLine(terrain, x0, y0, z0, x1, y1, z1) {
  return !walkLine(x0, y0, z0, x1, y1, z1, (X, Y, Z) => terrain.blockAt(X, Y, Z) === "solid");
}

/** Соседи клетки для прицела ведром: сначала низ (пол), потом бока, потом верх. */
const AIM_FACES = [
  [0, -1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, 1, 0],
];

/** Высота поверхности источника воды в клетке (FlowingFluid.getOwnHeight: 8/9). */
export const SOURCE_HEIGHT = 8 / 9;

/**
 * Точка прицела для ведра (BucketItem.use: луч из глаз длиной reach по взгляду, Player.blockInteractionRange 4.5).
 * Вылить воду (fill = true) в клетку (x, y, z): луч без учёта жидкостей (ClipContext.Fluid.NONE) должен упереться
 * в грань твёрдого соседа этой клетки — вода встаёт в клетку перед гранью. Кандидаты — центры общих граней с
 * соседями (низ, бока, верх); грань должна смотреть на глаза, луч до неё — не задевать твёрдых клеток; берётся
 * ближайшая. Набрать воду (fill = false) из источника в клетке: луч до его поверхности (8/9 высоты клетки) или, если
 * глаза ниже неё, до центра клетки.
 * @returns {{x: number, y: number, z: number, d: number}|null} точка прицела и её расстояние от глаз
 */
export function bucketAim(terrain, ex, ey, ez, x, y, z, { fill = true, reach = 4.5 } = {}) {
  const clear = (px, py, pz) => !walkLine(ex, ey, ez, px, py, pz, (X, Y, Z) => terrain.blockAt(X, Y, Z) === "solid");
  if (!fill) {
    const py = ey > y + SOURCE_HEIGHT ? y + SOURCE_HEIGHT : y + 0.5;
    const d = Math.hypot(x + 0.5 - ex, py - ey, z + 0.5 - ez);
    return d <= reach - 1e-3 && clear(x + 0.5, py + (ey > py ? 1e-3 : 0), z + 0.5) ? { x: x + 0.5, y: py, z: z + 0.5, d } : null;
  }
  let best = null;
  for (const [dx, dy, dz] of AIM_FACES) {
    if (terrain.blockAt(x + dx, y + dy, z + dz) !== "solid") continue;
    const px = x + 0.5 + dx * 0.5;
    const py = y + 0.5 + dy * 0.5;
    const pz = z + 0.5 + dz * 0.5;
    // грань видна: глаза по сторону клетки (нормаль грани — от соседа к клетке)
    if (-(dx * (ex - px) + dy * (ey - py) + dz * (ez - pz)) <= 1e-6) continue;
    const d = Math.hypot(px - ex, py - ey, pz - ez);
    if (d > reach - 1e-3 || (best && d >= best.d)) continue;
    // луч до точки чуть перед гранью (внутри самой клетки) не задевает твёрдого
    if (!clear(px - dx * 1e-3, py - dy * 1e-3, pz - dz * 1e-3)) continue;
    best = { x: px, y: py, z: pz, d };
  }
  return best;
}

/**
 * Локальная карта столбцов вокруг бота на уровне его ног: что будет, если тело окажется над столбцом.
 * Виды: floor (опора на уровне ног), step (блок на уровне ног, сверху свободно — нужен прыжок), wall,
 * water, drop (обрыв: depth, damage), water_drop, lava (лава или огонь в клетках тела), lava_drop, void.
 * lethal — столбец, вход в который бот не переживёт или потратит больше допустимого здоровья:
 * лава, огонь, пустота, неизвестность внизу, падение с уроном больше бюджета.
 */
export class LocalMap {
  /**
   * @param {object} terrain {blockAt}
   * @param {number} px
   * @param {number} py ноги
   * @param {number} pz
   * @param {object} o
   * @param {number} [o.radius]
   * @param {number} [o.fallDistance] уже набранная высота падения
   * @param {number} [o.budget] допустимый урон от падения
   */
  constructor(terrain, px, py, pz, { radius = 7, fallDistance = 0, budget = 3, cache = null } = {}) {
    this.terrain = terrain;
    this.r = radius;
    this.size = 2 * radius + 1;
    this.X0 = fl(px) - radius;
    this.Z0 = fl(pz) - radius;
    this.Y = fl(py + 1e-6);
    this.fallDistance = fallDistance;
    this.budget = budget;
    this.cols = new Array(this.size * this.size);
    this.lethal = [];
    for (let i = 0; i < this.size; i++) {
      for (let j = 0; j < this.size; j++) {
        const X = this.X0 + i;
        const Z = this.Z0 + j;
        let raw;
        if (cache) {
          const key = `${X},${this.Y},${Z}`;
          raw = cache.get(key);
          if (!raw) {
            raw = this.raw(X, Z);
            cache.set(key, raw);
          }
        } else raw = this.raw(X, Z);
        const c = this.finish(raw);
        this.cols[i * this.size + j] = c;
        if (c.lethal) this.lethal.push([X, Z]);
      }
    }
  }

  /** Вид столбца без учёта бюджета урона (кешируется по версии местности). */
  raw(X, Z) {
    const t = this.terrain;
    const Y = this.Y;
    const feet = t.blockAt(X, Y, Z);
    const head = t.blockAt(X, Y + 1, Z);
    if (feet === "lava" || head === "lava") return { kind: "lava" };
    if (feet === "fire" || head === "fire") return { kind: "fire" };
    if (feet === "void") return { kind: "void" };
    if (feet === "solid") {
      const up2 = t.blockAt(X, Y + 2, Z);
      if (head !== "solid" && up2 !== "solid" && head !== "lava" && up2 !== "lava") return { kind: "step" };
      return { kind: "wall" };
    }
    if (head === "solid") return { kind: "wall" };
    if (feet === "water") return { kind: "water" };
    const below = t.blockAt(X, Y - 1, Z);
    if (below === "solid") return { kind: "floor" };
    const d = dropBelow(t, X + 0.5, Y, Z + 0.5, 40);
    if (d.landing === "lava") return { kind: "lava_drop", depth: d.depth };
    if (d.landing === "void" || d.landing === "unknown") return { kind: "void", depth: d.depth };
    if (d.landing === "water") return { kind: "water_drop", depth: d.depth };
    return { kind: "drop", depth: d.depth };
  }

  /** Смертельность столбца при текущем бюджете урона и набранной высоте падения. */
  finish(raw) {
    switch (raw.kind) {
      case "lava":
      case "fire":
      case "void":
      case "lava_drop":
        return { ...raw, lethal: true };
      case "drop": {
        const damage = fallDamage(raw.depth + this.fallDistance);
        return { ...raw, damage, lethal: damage > this.budget };
      }
      default:
        return { ...raw, lethal: false };
    }
  }

  /** Столбец под точкой или null, если вне карты. */
  at(x, z) {
    const i = fl(x) - this.X0;
    const j = fl(z) - this.Z0;
    if (i < 0 || j < 0 || i >= this.size || j >= this.size) return null;
    return this.cols[i * this.size + j];
  }

  /** Расстояние по горизонтали от точки до ближайшего смертельного столбца (до края квадрата клетки). */
  hazardDist(x, z) {
    let best = Infinity;
    for (const [X, Z] of this.lethal) {
      const cx = Math.max(X, Math.min(x, X + 1));
      const cz = Math.max(Z, Math.min(z, Z + 1));
      const d = Math.hypot(cx - x, cz - z);
      if (d < best) best = d;
    }
    return best;
  }

  /** Ближайший смертельный столбец: {X, Z, d} или null. */
  nearestHazard(x, z) {
    let best = null;
    for (const [X, Z] of this.lethal) {
      const cx = Math.max(X, Math.min(x, X + 1));
      const cz = Math.max(Z, Math.min(z, Z + 1));
      const d = Math.hypot(cx - x, cz - z);
      if (!best || d < best.d) best = { X, Z, d, cx, cz };
    }
    return best;
  }

  /**
   * Что будет с телом шириной w, если его центр окажется в (x, z) на уровне ног:
   * "ok" — стоит на опоре или в воде; "blocked" — упрётся в стену; "step" — упрётся в ступень (шагом не пройти,
   * но отбрасывание перелетит); "fall" — сорвётся вниз без опасности;
   * {unsafe: reason} — коснётся лавы/огня или упадёт в смертельный столбец.
   */
  bodyAt(x, z, w = 0.6) {
    const h = w / 2 - 1e-3;
    let supportedHere = false;
    let lethalUnder = null;
    let step = false;
    for (const [dx, dz] of [
      [-h, -h],
      [h, -h],
      [-h, h],
      [h, h],
    ]) {
      const c = this.at(x + dx, z + dz);
      if (!c) return "ok"; // за картой не судим
      if (c.kind === "lava" || c.kind === "fire") return { unsafe: c.kind };
      if (c.kind === "wall") return "blocked";
      if (c.kind === "step") step = true;
      if (c.kind === "floor" || c.kind === "water") supportedHere = true;
      else if (c.lethal) lethalUnder = c.kind;
    }
    if (step) return "step";
    if (supportedHere) return "ok";
    if (lethalUnder) return { unsafe: lethalUnder };
    return "fall";
  }
}
