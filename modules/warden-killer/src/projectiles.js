/**
 * Снаряды: стрела (AbstractArrow.tick) и снежок (ThrowableProjectile.tick), 1.21.1.
 *
 * Тик: отрезок pos → pos + v проверяется на блоки (точный вход в грань клетки) и на сущности
 * (бокс цели, расширенный на 0.3); при попадании — onHit и событие projectile_land.
 * Иначе pos += v; v = v × 0.99; v.y −= гравитация (стрела 0.05, снежок 0.03).
 * В первом тике снаряд испускает projectile_shoot от имени владельца (Projectile.tick, hasBeenShot).
 */
import { ARROW, SNOWBALL, arrowDamage } from "./mechanics.js";
import { segmentBoxT } from "./voxel.js";

/** Треугольное распределение Projectile.getMovementToShoot: random.triangle(0, 0.0172275 × inaccuracy). */
export function triangle(rng, spread) {
  return spread * (rng.float() - rng.float());
}

/** Вектор вылета: нормализованное направление + разброс, × скорость (getMovementToShoot). */
export function shootVelocity(dx, dy, dz, speed, inaccuracy, rng) {
  const l = Math.hypot(dx, dy, dz) || 1;
  const s = ARROW.spread * inaccuracy;
  return [(dx / l + triangle(rng, s)) * speed, (dy / l + triangle(rng, s)) * speed, (dz / l + triangle(rng, s)) * speed];
}

/** Направление по рыскe/тангажу Minecraft: yaw 0 → +z, pitch > 0 — вниз. */
export function lookVector(yawDeg, pitchDeg) {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  return [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
}

let nextId = 1;

export class Projectile {
  /**
   * @param {"arrow"|"snowball"} kind
   * @param {object} o {x,y,z,vx,vy,vz, owner, crit, power}
   */
  constructor(kind, { x, y, z, vx, vy, vz, owner = "player", crit = false, power = 0 }) {
    this.id = nextId++;
    this.kind = kind;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = vx;
    this.vy = vy;
    this.vz = vz;
    this.owner = owner;
    this.crit = crit;
    this.power = power;
    this.age = 0;
    this.shot = false;
    this.done = false;
    this.gravity = kind === "arrow" ? ARROW.gravity : SNOWBALL.gravity;
    this.drag = kind === "arrow" ? ARROW.drag : SNOWBALL.drag;
  }

  /**
   * Один тик. targets — [{entity, box}] (боксы сущностей). Возвращает null или
   * {type: "block", x,y,z (точка), bx,by,bz (клетка), block} | {type: "entity", entity, x,y,z, speed}.
   * Если снаряд ещё не испускал projectile_shoot, поле shootEvent = true в первом тике.
   */
  step(world, targets) {
    const out = { shootEvent: false, hit: null };
    if (this.done) return out;
    if (!this.shot) {
      this.shot = true;
      out.shootEvent = true;
    }
    this.age++;
    const x0 = this.x;
    const y0 = this.y;
    const z0 = this.z;
    let x1 = x0 + this.vx;
    let y1 = y0 + this.vy;
    let z1 = z0 + this.vz;
    let tBlock = Infinity;
    let cell = null;
    const r = world.traverse(x0, y0, z0, x1, y1, z1, (x, y, z) => world.solid(x, y, z));
    if (r) {
      tBlock = r.t;
      cell = r;
    }
    let best = null;
    let bestT = tBlock;
    const inf = ARROW.hitboxInflate;
    for (const t of targets) {
      const b = t.box;
      const ib = { minX: b.minX - inf, minY: b.minY - inf, minZ: b.minZ - inf, maxX: b.maxX + inf, maxY: b.maxY + inf, maxZ: b.maxZ + inf };
      const tt = segmentBoxT(x0, y0, z0, x1, y1, z1, ib);
      if (tt >= 0 && tt <= bestT) {
        bestT = tt;
        best = t;
      }
    }
    if (best) {
      const speed = Math.hypot(this.vx, this.vy, this.vz);
      out.hit = { type: "entity", entity: best.entity, x: x0 + (x1 - x0) * bestT, y: y0 + (y1 - y0) * bestT, z: z0 + (z1 - z0) * bestT, speed };
      this.done = true;
      return out;
    }
    if (cell) {
      out.hit = {
        type: "block",
        x: x0 + (x1 - x0) * tBlock,
        y: y0 + (y1 - y0) * tBlock,
        z: z0 + (z1 - z0) * tBlock,
        bx: cell.x,
        by: cell.y,
        bz: cell.z,
        block: world.get(cell.x, cell.y, cell.z),
      };
      this.done = true;
      return out;
    }
    this.x = x1;
    this.y = y1;
    this.z = z1;
    this.vx *= this.drag;
    this.vy = this.vy * this.drag - this.gravity;
    this.vz *= this.drag;
    if (this.age > 400) this.done = true; // улетела за пределы арены по дуге — для боя значения не имеет
    return out;
  }

  /** Урон стрелы при попадании со скоростью speed (AbstractArrow.onHitEntity). */
  damage(speed, rng) {
    if (this.kind !== "arrow") return 0;
    return arrowDamage(speed, this.power, this.crit, rng);
  }
}
