/**
 * Физика тела по образцу LivingEntity.travel / Entity.move (1.21):
 * ускорение = скорость × ввод (на земле с поправкой 0.216 / трение³), перемещение с упором в блоки по осям,
 * затем гравитация (vy − 0.08) × 0.98 и затухание по горизонтали (0.546 на земле, 0.91 в воздухе),
 * подъём на ступень 0.6, удержание на краю при подкрадывании (Player.maybeBackOffFromEdge),
 * накопление высоты падения и событие приземления (Entity.checkFallDamage).
 */
import { PLAYER } from "./mechanics.js";
import { entityBox } from "./voxel.js";

export class Body {
  /**
   * @param {import("./voxel.js").World} world
   * @param {object} opts
   */
  constructor(world, { x = 0, y = 0, z = 0, width = PLAYER.width, height = PLAYER.height, stepHeight = PLAYER.stepHeight } = {}) {
    this.world = world;
    this.x = x;
    this.y = y;
    this.z = z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.width = width;
    this.height = height;
    this.stepHeight = stepHeight;
    this.onGround = false;
    this.horizontalCollision = false;
    this.fallDistance = 0;
    this.noJumpDelay = 0;
    this._box = {};
  }

  box(out = this._box) {
    return entityBox(this.x, this.y, this.z, this.width, this.height, out);
  }

  /** Стоит ли тело на опоре (твёрдый блок сразу под боксом). */
  supported() {
    const b = this.box({});
    return this.world.boxCollides(b.minX, b.minY - 0.01, b.minZ, b.maxX, b.minY, b.maxZ);
  }

  /** Сдвиг с упором в блоки: y, затем x и z. Возвращает фактический сдвиг. */
  collideMove(dx, dy, dz) {
    const w = this.world;
    const b = this.box({});
    const ry = w.clip(b, 1, dy);
    b.minY += ry;
    b.maxY += ry;
    let rx;
    let rz;
    if (Math.abs(dx) >= Math.abs(dz)) {
      rx = w.clip(b, 0, dx);
      b.minX += rx;
      b.maxX += rx;
      rz = w.clip(b, 2, dz);
    } else {
      rz = w.clip(b, 2, dz);
      b.minZ += rz;
      b.maxZ += rz;
      rx = w.clip(b, 0, dx);
    }
    return [rx, ry, rz];
  }

  /**
   * Entity.move: перемещение на (dx, dy, dz) с подъёмом на ступень.
   * Возвращает {landed, fallDistance} — было ли приземление и с какой высоты.
   */
  move(dx, dy, dz, { sneaking = false } = {}) {
    if (sneaking && this.onGround && dy <= 0) [dx, dz] = this.backOffFromEdge(dx, dz);
    let [rx, ry, rz] = this.collideMove(dx, dy, dz);
    const blockedH = Math.abs(rx - dx) > 1e-9 || Math.abs(rz - dz) > 1e-9;
    const fallingOrGrounded = this.onGround || (dy < 0 && ry !== dy);
    if (this.stepHeight > 0 && fallingOrGrounded && blockedH) {
      // попытка шагнуть: поднять на stepHeight, пройти по горизонтали, опустить обратно
      const saved = [this.x, this.y, this.z];
      const up = this.collideMove(0, this.stepHeight, 0)[1];
      this.y += up;
      const [sx, , sz] = this.collideMove(dx, 0, dz);
      this.x += sx;
      this.z += sz;
      const down = this.collideMove(0, -up + Math.min(0, dy), 0)[1];
      this.y += down;
      if (sx * sx + sz * sz > rx * rx + rz * rz + 1e-12) {
        rx = this.x - saved[0];
        ry = this.y - saved[1];
        rz = this.z - saved[2];
        this.x = saved[0];
        this.y = saved[1];
        this.z = saved[2];
      } else {
        this.x = saved[0];
        this.y = saved[1];
        this.z = saved[2];
      }
    }
    this.x += rx;
    this.y += ry;
    this.z += rz;
    this.horizontalCollision = Math.abs(rx - dx) > 1e-9 || Math.abs(rz - dz) > 1e-9;
    const verticalCollision = Math.abs(ry - dy) > 1e-9;
    const wasOnGround = this.onGround;
    this.onGround = verticalCollision && dy < 0;
    if (Math.abs(rx - dx) > 1e-9) this.vx = 0;
    if (Math.abs(rz - dz) > 1e-9) this.vz = 0;
    if (verticalCollision) this.vy = 0;
    // Entity.checkFallDamage
    let landed = false;
    let fell = 0;
    if (this.onGround) {
      if (this.fallDistance > 0) {
        landed = true;
        fell = this.fallDistance;
      }
      this.fallDistance = 0;
    } else if (ry < 0) {
      this.fallDistance -= ry;
    }
    return { landed, fallDistance: fell, wasOnGround };
  }

  /** Player.maybeBackOffFromEdge: при подкрадывании не сходить с края (шаг 0.05). */
  backOffFromEdge(dx, dz) {
    const w = this.world;
    const b = this.box({});
    const step = 0.05;
    const noSupport = (ox, oz) =>
      !w.boxCollides(b.minX + ox, b.minY - this.stepHeight, b.minZ + oz, b.maxX + ox, b.minY, b.maxZ + oz);
    while (dx !== 0 && noSupport(dx, 0)) {
      if (dx < step && dx >= -step) dx = 0;
      else if (dx > 0) dx -= step;
      else dx += step;
    }
    while (dz !== 0 && noSupport(0, dz)) {
      if (dz < step && dz >= -step) dz = 0;
      else if (dz > 0) dz -= step;
      else dz += step;
    }
    while (dx !== 0 && dz !== 0 && noSupport(dx, dz)) {
      if (dx < step && dx >= -step) dx = 0;
      else if (dx > 0) dx -= step;
      else dx += step;
      if (dz < step && dz >= -step) dz = 0;
      else if (dz > 0) dz -= step;
      else dz += step;
    }
    return [dx, dz];
  }

  /**
   * Один тик движения игрока. input: {dirX, dirZ} — желаемое направление в мире (длина ≤ 1),
   * sprint, sneak, usingItem, jump, slowFalling. Возвращает результат move().
   * Прыжок как в LivingEntity.aiStep: при удержании — не чаще раза в 10 тиков (noJumpDelay),
   * отпускание сбрасывает задержку.
   */
  tickPlayer({ dirX = 0, dirZ = 0, sprint = false, sneak = false, usingItem = false, jump = false, slowFalling = false } = {}) {
    let ix = dirX * PLAYER.inputMagnitude;
    let iz = dirZ * PLAYER.inputMagnitude;
    if (sneak) {
      ix *= PLAYER.sneakingSpeed;
      iz *= PLAYER.sneakingSpeed;
    }
    if (usingItem) {
      ix *= PLAYER.usingItemMultiplier;
      iz *= PLAYER.usingItemMultiplier;
    }
    const sprinting = sprint && !sneak && !usingItem && (dirX !== 0 || dirZ !== 0);
    let jumped = false;
    if (this.noJumpDelay > 0) this.noJumpDelay--;
    if (!jump) this.noJumpDelay = 0;
    else if (this.onGround && this.noJumpDelay === 0) {
      this.vy = PLAYER.jumpVelocity;
      this.noJumpDelay = 10;
      jumped = true;
      if (sprinting) {
        const len = Math.hypot(dirX, dirZ) || 1;
        this.vx += (dirX / len) * PLAYER.sprintJumpBoost;
        this.vz += (dirZ / len) * PLAYER.sprintJumpBoost;
      }
    }
    const slip = PLAYER.groundFriction;
    const speedAttr = PLAYER.movementSpeed * (sprinting ? PLAYER.sprintMultiplier : 1);
    const accel = this.onGround ? speedAttr * (0.21600002 / (slip * slip * slip)) : sprinting ? PLAYER.sprintAirAcceleration : PLAYER.airAcceleration;
    const ilen2 = ix * ix + iz * iz;
    if (ilen2 > 1) {
      const l = Math.sqrt(ilen2);
      ix /= l;
      iz /= l;
    }
    this.vx += ix * accel;
    this.vz += iz * accel;
    const res = this.integrate(sneak, slowFalling, slip);
    res.sprinting = sprinting;
    res.jumped = jumped;
    return res;
  }

  /**
   * Тик моба (LivingEntity.travel + MoveControl): ввод zza = speed вдоль направления, ускорение на земле
   * speed × speed × 0.216/трение³, в воздухе speed × 0.02; прыжок 0.42 не чаще раза в 10 тиков.
   */
  tickMob({ dirX = 0, dirZ = 0, speed = 0, jump = false } = {}) {
    if (this.noJumpDelay > 0) this.noJumpDelay--;
    let jumped = false;
    if (jump && this.onGround && this.noJumpDelay === 0) {
      this.vy = PLAYER.jumpVelocity;
      this.noJumpDelay = 10;
      jumped = true;
    }
    const slip = PLAYER.groundFriction;
    const len = Math.hypot(dirX, dirZ);
    if (len > 1e-9 && speed > 0) {
      const f = this.onGround ? speed * (0.21600002 / (slip * slip * slip)) : PLAYER.airAcceleration;
      const a = Math.min(1, speed) * f;
      this.vx += (dirX / len) * a;
      this.vz += (dirZ / len) * a;
    }
    const res = this.integrate(false, false, slip);
    res.jumped = jumped;
    return res;
  }

  /** Перемещение, затем гравитация (замедленное падение: 0.01 при vy ≤ 0 и сброс высоты падения) и затухание. */
  integrate(sneak, slowFalling, slip) {
    const falling = this.vy <= 0;
    const res = this.move(this.vx, this.vy, this.vz, { sneaking: sneak });
    let g = PLAYER.gravity;
    if (slowFalling && falling) {
      g = Math.min(g, 0.01);
      this.fallDistance = 0;
    }
    this.vy = (this.vy - g) * PLAYER.verticalDrag;
    const f = this.onGround ? slip * 0.91 : PLAYER.airDrag;
    this.vx *= f;
    this.vz *= f;
    return res;
  }

  /** Тик без управления (полёт после отбрасывания, падение). */
  tickPassive() {
    return this.tickPlayer({});
  }
}
