/**
 * Детерминированный эпизод «бот против Вардена» в 20 TPS.
 *
 * Порядок тика: решение контроллера по наблюдению → использование предметов (лук, еда, зелья, снежок) →
 * установка и ломание блоков → движение игрока (шаги, приземления, урон от падения) → эффекты и голод →
 * снаряды (попадания, projectile_shoot/land) → тик Вардена (вибрации, мозг, движение) → исход.
 * Все случайности — из сидированных генераторов; одинаковый сид даёт одинаковый эпизод.
 */
import { Rng } from "../../core/src/rng.js";
import { PLAYER, WARDEN, SONIC_BOOM, BOW, SNOWBALL, PICKAXE_SPEED, EAT_TICKS, DRINK_TICKS, HUNGER, bowPower, breakTicks, fallDamage } from "./mechanics.js";
import { Body } from "./body.js";
import { PlayerState } from "./player.js";
import { Warden } from "./warden.js";
import { Projectile, shootVelocity, lookVector } from "./projectiles.js";
import { generateArena } from "./arena.js";
import { makeLoadout, TIERS } from "./loadout.js";
import { BLOCKS, AIR, WOOL, COBBLED, BRICKS, DEEPSLATE, entityBox, boxesIntersect } from "./voxel.js";

export const OUTCOME = Object.freeze({ WIN: "win", DEATH: "death", TIMEOUT: "timeout", DUG: "dug" });

/** Какой предмет выпадает из блока (без шёлкового касания). */
const DROPS = { [DEEPSLATE]: "cobbled_deepslate", [COBBLED]: "cobbled_deepslate", [BRICKS]: "deepslate_bricks", [WOOL]: "wool" };
/** Какой блок ставит предмет. */
export const PLACEABLE = { wool: WOOL, cobbled_deepslate: COBBLED, deepslate_bricks: BRICKS };

const FOOD_ITEMS = new Set(["steak", "bread", "golden_carrot", "golden_apple", "enchanted_golden_apple"]);

/** Расстояние от точки до AABB блока. */
function pointBlockDist(px, py, pz, bx, by, bz) {
  const dx = Math.max(bx - px, 0, px - (bx + 1));
  const dy = Math.max(by - py, 0, py - (by + 1));
  const dz = Math.max(bz - pz, 0, pz - (bz + 1));
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export class Episode {
  /**
   * @param {object} o
   * @param {string|number} o.seed
   * @param {"T0"|"T1"|"T2"} [o.tier]
   * @param {"normal"|"hard"} [o.difficulty]
   * @param {number} [o.maxTicks]
   */
  constructor({ seed, tier, difficulty, maxTicks = 12000, arena = null, recordLog = false } = {}) {
    this.seed = `${seed}`;
    const pick = new Rng(`setup:${this.seed}`);
    this.tier = tier ?? TIERS[pick.int(0, TIERS.length - 1)];
    this.difficulty = difficulty ?? (pick.chance(0.5) ? "normal" : "hard");
    this.arena = arena ?? generateArena(this.seed);
    this.world = this.arena.world;
    this.rng = new Rng(`episode:${this.seed}`);
    this.maxTicks = maxTicks;
    this.tick = 0;
    this.loadout = makeLoadout(this.tier, new Rng(`loadout:${this.seed}`));
    const [bx, by, bz] = this.arena.bot;
    this.body = new Body(this.world, { x: bx, y: by, z: bz });
    this.state = new PlayerState({
      difficulty: this.difficulty,
      armor: this.loadout.armor,
      protection: this.loadout.protection,
      featherFalling: this.loadout.featherFalling,
      totems: this.loadout.totems,
    });
    this.inv = { ...this.loadout.items };
    const [wx, wy, wz] = this.arena.warden;
    this.warden = new Warden(this.world, { x: wx, y: wy, z: wz, rng: new Rng(`warden:${this.seed}`), id: 1, difficulty: this.difficulty });
    this.projectiles = [];
    this.using = null;
    this.sneaking = false;
    this.mining = null;
    this.destroyDelay = 0;
    this.placeDelay = 0;
    this.throwDelay = 0;
    this.moveDist = 0;
    this.nextStep = 1;
    this.yaw = 0;
    this.pitch = 0;
    this.outcome = null;
    this.outcomeTick = -1;
    this.recordLog = recordLog;
    this.eventLog = [];
    this.stats = {
      arrowsShot: 0,
      arrowsHit: 0,
      arrowDamage: 0,
      snowballs: 0,
      snowballHits: 0,
      blocksPlaced: { wool: 0, cobbled_deepslate: 0, deepslate_bricks: 0 },
      blocksBroken: 0,
      mined: {},
      eaten: {},
      events: {},
      heardEvents: 0,
      boomsTaken: 0,
      meleeTaken: 0,
      fallDamage: 0,
      controllerMs: [],
      firstTargetTick: -1,
      firstAngryTick: -1,
    };
    const ep = this;
    this.player = {
      get x() {
        return ep.body.x;
      },
      get y() {
        return ep.body.y;
      },
      get z() {
        return ep.body.z;
      },
      eyeY() {
        return ep.eyeY();
      },
      box() {
        return ep.playerBox();
      },
      targetable() {
        return !ep.state.dead;
      },
    };
    this._pbox = {};
  }

  eyeY() {
    return this.body.y + (this.sneaking && this.body.onGround ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight);
  }

  playerBox() {
    const h = this.sneaking && this.body.onGround ? PLAYER.crouchHeight : PLAYER.height;
    return entityBox(this.body.x, this.body.y, this.body.z, PLAYER.width, h, this._pbox);
  }

  // ---------- хозяин для Вардена ----------
  lineOfSight(ax, ay, az, bx, by, bz) {
    return this.world.lineOfSight(ax, ay, az, bx, by, bz);
  }

  logEvent(e) {
    if (e.type === "anger" && this.stats.firstAngryTick < 0 && this.warden.anger >= WARDEN.angerAngry) this.stats.firstAngryTick = this.tick;
    if (e.type === "target" && this.stats.firstTargetTick < 0) this.stats.firstTargetTick = this.tick;
    if (this.recordLog) this.eventLog.push({ t: this.tick, ...e });
  }

  /** LivingEntity.knockback(strength, x, z): v = v/2 − dir·s; на земле vy = min(0.4, vy/2 + s). */
  knockback(strength, fromX, fromZ) {
    const s = strength * (1 - this.state.knockbackResistance);
    if (s <= 0) return;
    let x = fromX - this.body.x;
    let z = fromZ - this.body.z;
    if (x * x + z * z < 1e-5) {
      x = 0.01;
      z = 0;
    }
    const l = Math.hypot(x, z);
    this.body.vx = this.body.vx / 2 - (x / l) * s;
    this.body.vz = this.body.vz / 2 - (z / l) * s;
    if (this.body.onGround) this.body.vy = Math.min(0.4, this.body.vy / 2 + s);
  }

  wardenMelee(w) {
    const r = this.state.hurt({ type: "mob_attack", amount: WARDEN.attackDamage, causedByLivingNonPlayer: true });
    this.stats.meleeTaken++;
    this.logEvent({ type: "melee", dealt: r.dealt, hp: this.state.health });
    if (r.hurt) {
      this.knockback(WARDEN.hurtKnockback, w.x, w.z);
      this.knockback(WARDEN.meleeKnockback, w.x, w.z);
      w.body.vx *= 0.6;
      w.body.vz *= 0.6;
    }
  }

  wardenSonicBoom(w, dx, dy, dz) {
    const r = this.state.hurt({ type: "sonic_boom", amount: SONIC_BOOM.baseDamage });
    this.stats.boomsTaken++;
    this.logEvent({ type: "boom", dealt: r.dealt, hp: this.state.health });
    if (r.hurt) {
      this.knockback(WARDEN.hurtKnockback, w.x, w.z);
      const k = 1 - this.state.knockbackResistance;
      this.body.vx += dx * SONIC_BOOM.knockbackHorizontal * k;
      this.body.vy += dy * SONIC_BOOM.knockbackVertical * k;
      this.body.vz += dz * SONIC_BOOM.knockbackHorizontal * k;
    }
  }

  wardenDarkness(w) {
    const dx = this.body.x - w.x;
    const dy = this.body.y - w.y;
    const dz = this.body.z - w.z;
    if (dx * dx + dy * dy + dz * dz >= WARDEN.darknessRadius * WARDEN.darknessRadius) return;
    const cur = this.state.effects.get("darkness");
    if (!cur || cur.ticks < 200) this.state.effects.set("darkness", { amp: 0, ticks: WARDEN.darknessDuration });
  }

  // ---------- вибрации ----------
  emit(type, x, y, z, { source = "player", projectileOwner = null, affectedBlock = null } = {}) {
    this.stats.events[type] = (this.stats.events[type] ?? 0) + 1;
    const w = this.warden;
    if (w.dead || w.removed) return;
    const ev = { type, x, y, z, source, projectileOwner, sneaking: source === "player" && this.sneaking, affectedBlock };
    const canHear = !w.isDiggingOrEmerging();
    if (w.listener.offer(this.world, ev, w.x, w.eyeY(), w.z, canHear, this.tick)) this.stats.heardEvents++;
  }

  // ---------- действия игрока ----------
  canReach(bx, by, bz) {
    return pointBlockDist(this.body.x, this.eyeY(), this.body.z, bx, by, bz) <= PLAYER.blockReach;
  }

  /** Видна ли клетка из глаз: хотя бы к одной открытой грани отрезок не пересекает другие твёрдые клетки. */
  canTargetBlock(bx, by, bz) {
    const ex = this.body.x;
    const ey = this.eyeY();
    const ez = this.body.z;
    const w = this.world;
    const faces = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    for (const [fx, fy, fz] of faces) {
      if (w.solid(bx + fx, by + fy, bz + fz)) continue;
      const px = bx + 0.5 + fx * 0.499;
      const py = by + 0.5 + fy * 0.499;
      const pz = bz + 0.5 + fz * 0.499;
      const hit = w.traverse(ex, ey, ez, px, py, pz, (x, y, z) => !(x === bx && y === by && z === bz) && w.solid(x, y, z));
      if (!hit) return true;
    }
    return false;
  }

  tryPlace(p) {
    if (this.placeDelay > 0 || this.using) return false;
    const item = p.item;
    const block = PLACEABLE[item];
    if (block === undefined || !(this.inv[item] > 0)) return false;
    const { x, y, z } = p;
    const w = this.world;
    if (!w.inBounds(x, y, z) || w.get(x, y, z) !== AIR) return false;
    if (!this.canReach(x, y, z)) return false;
    let support = false;
    for (const [dx, dy, dz] of [
      [0, -1, 0],
      [0, 1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]) {
      if (!w.solid(x + dx, y + dy, z + dz)) continue;
      // грань опоры, обращённая к новой клетке, должна быть видна
      const px = x + 0.5 + dx * 0.5;
      const py = y + 0.5 + dy * 0.5;
      const pz = z + 0.5 + dz * 0.5;
      const ox = px - dx * 0.002;
      const oy = py - dy * 0.002;
      const oz = pz - dz * 0.002;
      const hit = w.traverse(this.body.x, this.eyeY(), this.body.z, ox, oy, oz, (cx, cy, cz) => w.solid(cx, cy, cz));
      if (!hit) {
        support = true;
        break;
      }
    }
    if (!support) return false;
    const nb = { minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 };
    if (boxesIntersect(nb, this.playerBox()) || (!this.warden.removed && !this.warden.dead && boxesIntersect(nb, this.warden.box({})))) return false;
    w.set(x, y, z, block);
    this.inv[item]--;
    this.placeDelay = PLAYER.placeCooldown;
    this.stats.blocksPlaced[item] = (this.stats.blocksPlaced[item] ?? 0) + 1;
    this.emit("block_place", x + 0.5, y + 0.5, z + 0.5, { affectedBlock: block });
    return true;
  }

  stepDig(d) {
    if (this.destroyDelay > 0) {
      this.destroyDelay--;
      return;
    }
    if (!d || this.using) {
      this.mining = null;
      return;
    }
    const { x, y, z } = d;
    const w = this.world;
    const b = w.get(x, y, z);
    const props = BLOCKS[b];
    if (!w.inBounds(x, y, z) || !props.solid || props.hardness < 0 || !this.canReach(x, y, z) || !this.canTargetBlock(x, y, z)) {
      this.mining = null;
      return;
    }
    if (!this.mining || this.mining.x !== x || this.mining.y !== y || this.mining.z !== z) {
      const pk = this.loadout.pickaxe;
      const needed = props.pickaxe
        ? breakTicks(props.hardness, PICKAXE_SPEED[pk.tier], pk.efficiency, { correctTool: true, onGround: this.body.onGround })
        : Math.ceil((30 * props.hardness) / (this.body.onGround ? 1 : 0.2));
      this.mining = { x, y, z, progress: 0, needed };
    }
    this.mining.progress++;
    if (this.mining.progress >= this.mining.needed) {
      w.set(x, y, z, AIR);
      const drop = DROPS[b];
      if (drop) {
        this.inv[drop] = (this.inv[drop] ?? 0) + 1;
        this.stats.mined[drop] = (this.stats.mined[drop] ?? 0) + 1;
      }
      this.state.addExhaustion(0.005);
      this.stats.blocksBroken++;
      this.emit("block_destroy", x + 0.5, y + 0.5, z + 0.5, { affectedBlock: b });
      this.mining = null;
      this.destroyDelay = PLAYER.breakDelay;
    }
  }

  stepUse(a) {
    const want = a.use ?? null;
    // смена/отмена использования
    if (this.using && want !== this.using.key && !(this.using.kind === "bow" && a.release)) this.using = null;
    if (!this.using && want) {
      if (want === "bow") {
        if ((this.inv.arrow ?? 0) > 0) this.using = { key: want, kind: "bow", ticks: 0 };
      } else {
        const [kind, item] = want.split(":");
        if ((this.inv[item] ?? 0) > 0 && (kind === "drink" || (FOOD_ITEMS.has(item) && this.state.canEat(item)))) {
          this.using = { key: want, kind, item, ticks: 0 };
        }
      }
    }
    if (!this.using) return;
    const u = this.using;
    if (u.kind === "bow") {
      if (a.release) {
        this.using = null;
        const power = bowPower(u.ticks);
        if (power < BOW.minPower || (this.inv.arrow ?? 0) <= 0) return;
        if (!this.loadout.bow.infinity) this.inv.arrow--;
        const [dx, dy, dz] = lookVector(this.yaw, this.pitch);
        const v = shootVelocity(dx, dy, dz, power * 3, 1.0, this.rng);
        const ey = this.eyeY() - PLAYER.arrowSpawnBelowEye;
        this.projectiles.push(
          new Projectile("arrow", {
            x: this.body.x,
            y: ey,
            z: this.body.z,
            vx: v[0] + this.body.vx,
            vy: v[1] + (this.body.onGround ? 0 : this.body.vy),
            vz: v[2] + this.body.vz,
            crit: power === 1,
            power: this.loadout.bow.power,
          }),
        );
        this.stats.arrowsShot++;
        return;
      }
      u.ticks++;
      return;
    }
    u.ticks++;
    const need = u.kind === "drink" ? DRINK_TICKS : EAT_TICKS;
    if (u.ticks >= need) {
      this.state.consume(u.item);
      this.inv[u.item]--;
      this.stats.eaten[u.item] = (this.stats.eaten[u.item] ?? 0) + 1;
      this.emit(u.kind === "drink" ? "drink" : "eat", this.body.x, this.body.y, this.body.z);
      this.emit("item_interact_finish", this.body.x, this.body.y, this.body.z);
      this.using = null;
    }
  }

  throwSnowball() {
    if (this.throwDelay > 0 || this.using || !(this.inv.snowball > 0)) return false;
    const [dx, dy, dz] = lookVector(this.yaw, this.pitch);
    const v = shootVelocity(dx, dy, dz, SNOWBALL.speed, SNOWBALL.inaccuracy, this.rng);
    this.projectiles.push(
      new Projectile("snowball", {
        x: this.body.x,
        y: this.eyeY() - PLAYER.arrowSpawnBelowEye,
        z: this.body.z,
        vx: v[0] + this.body.vx,
        vy: v[1] + (this.body.onGround ? 0 : this.body.vy),
        vz: v[2] + this.body.vz,
      }),
    );
    this.inv.snowball--;
    this.throwDelay = PLAYER.placeCooldown;
    this.stats.snowballs++;
    return true;
  }

  stepMovement(a) {
    const b = this.body;
    const x0 = b.x;
    const z0 = b.z;
    const mv = a.move;
    this.sneaking = !!a.sneak;
    const res = b.tickPlayer({
      dirX: mv ? mv[0] : 0,
      dirZ: mv ? mv[1] : 0,
      sprint: !!a.sprint,
      sneak: this.sneaking,
      usingItem: !!this.using,
      jump: !!a.jump,
      slowFalling: this.state.hasEffect("slow_falling"),
    });
    const hd = Math.hypot(b.x - x0, b.z - z0);
    if (res.sprinting) this.state.addExhaustion(Math.round(hd * 100) * 0.001);
    if (res.jumped) this.state.addExhaustion(res.sprinting ? HUNGER.sprintJumpExhaustion : HUNGER.jumpExhaustion);
    // Entity.move: шаг — каждые 1/0.6 блока пройденного пути, только на опоре
    this.moveDist += hd * 0.6;
    if (this.moveDist > this.nextStep && b.onGround) {
      const below = this.world.get(Math.floor(b.x), Math.floor(b.y - 0.2), Math.floor(b.z));
      if (below !== AIR) {
        this.emit("step", b.x, b.y, b.z, { affectedBlock: below });
        this.nextStep = Math.floor(this.moveDist) + 1;
      }
    }
    if (res.landed) {
      const below = this.world.get(Math.floor(b.x), Math.floor(b.y - 0.2), Math.floor(b.z));
      this.emit("hit_ground", b.x, b.y, b.z, { affectedBlock: below === AIR ? null : below });
      const dmg = fallDamage(res.fallDistance);
      if (dmg > 0) {
        const r = this.state.hurt({ type: "fall", amount: dmg });
        this.stats.fallDamage += r.dealt;
        this.logEvent({ type: "fall", dealt: r.dealt, hp: this.state.health });
        if (r.hurt) this.emit("entity_damage", b.x, b.y, b.z, { source: null });
      }
    }
  }

  stepProjectiles() {
    const w = this.warden;
    const targets = w.dead || w.removed ? [] : [{ entity: "warden", box: w.box({}) }];
    for (const p of this.projectiles) {
      const out = p.step(this.world, targets);
      if (out.shootEvent) this.emit("projectile_shoot", p.x, p.y, p.z);
      if (!out.hit) continue;
      const h = out.hit;
      if (h.type === "entity") {
        if (p.kind === "arrow") {
          const dmg = p.damage(h.speed, this.rng);
          const r = w.hurt(this, dmg, { direct: false });
          if (r.dealt > 0) {
            this.stats.arrowsHit++;
            this.stats.arrowDamage += r.dealt;
          }
          this.logEvent({ type: "arrow-hit", dmg: r.dealt, invulnerable: !!r.invulnerable, hp: w.health });
        } else {
          w.hurt(this, 0, { direct: false });
          this.stats.snowballHits++;
        }
        this.emit("projectile_land", h.x, h.y, h.z, { source: "projectile", projectileOwner: "player" });
      } else {
        this.emit("projectile_land", h.bx + 0.5, h.by + 0.5, h.bz + 0.5, { source: "projectile", projectileOwner: "player", affectedBlock: h.block });
      }
    }
    if (this.projectiles.some((p) => p.done)) this.projectiles = this.projectiles.filter((p) => !p.done);
  }

  /** Наблюдение для контроллера: только то, что бот видит в игре. */
  observe() {
    const b = this.body;
    return {
      tick: this.tick,
      me: {
        x: b.x,
        y: b.y,
        z: b.z,
        vx: b.vx,
        vy: b.vy,
        vz: b.vz,
        onGround: b.onGround,
        eyeY: this.eyeY(),
        sneaking: this.sneaking,
        health: this.state.health,
        absorption: this.state.absorption,
        food: this.state.food,
        saturation: this.state.saturation,
        effects: this.state.effects,
        totems: this.state.totems,
        inv: this.inv,
        using: this.using,
        mining: this.mining,
        placeDelay: this.placeDelay,
        destroyDelay: this.destroyDelay,
        throwDelay: this.throwDelay,
      },
      warden: this.warden.observe(),
      world: this.world,
      difficulty: this.difficulty,
      loadout: this.loadout,
      shrieker: this.arena.shrieker,
    };
  }

  /** Один тик с действием контроллера. */
  step(a) {
    if (this.outcome) return;
    if (a.yaw !== undefined) this.yaw = a.yaw;
    if (a.pitch !== undefined) this.pitch = a.pitch;
    if (this.placeDelay > 0) this.placeDelay--;
    if (this.throwDelay > 0) this.throwDelay--;
    this.stepUse(a);
    if (a.throwSnowball) this.throwSnowball();
    if (a.place) this.tryPlace(a.place);
    this.stepDig(a.dig);
    this.stepMovement(a);
    this.state.tick();
    this.stepProjectiles();
    this.warden.tick(this);
    this.tick++;
    if (this.warden.dead) this.finish(OUTCOME.WIN);
    else if (this.state.dead) this.finish(OUTCOME.DEATH);
    else if (this.warden.removed) this.finish(OUTCOME.DUG);
    else if (this.tick >= this.maxTicks) this.finish(OUTCOME.TIMEOUT);
  }

  finish(o) {
    this.outcome = o;
    this.outcomeTick = this.tick;
  }
}

/**
 * Прогон эпизода с контроллером. makeController(obs0) → {tick(obs) → action}.
 * Возвращает сводку: исход, время, ресурсы, урон, производительность контроллера.
 */
export function runEpisode({ seed, tier, difficulty, maxTicks = 12000, makeController, recordLog = false, timing = false }) {
  const ep = new Episode({ seed, tier, difficulty, maxTicks, recordLog });
  const ctl = makeController(ep.observe(), ep);
  const times = timing ? [] : null;
  const now = timing ? () => performance.now() : null;
  while (!ep.outcome) {
    const obs = ep.observe();
    let a;
    if (timing) {
      const t0 = now();
      a = ctl.tick(obs);
      times.push(now() - t0);
    } else a = ctl.tick(obs);
    ep.step(a ?? {});
  }
  return summarize(ep, ctl, times);
}

const total = (o) => Object.values(o).reduce((x, y) => x + y, 0);

/**
 * Сводка эпизода. Счётчики — числа (суммы); разбивки по источнику/предмету — в полях *By*.
 * itemsUsed — чистый расход стартового набора по предметам (только убыль), itemsGained — чистый прирост
 * (добыча при копании больше, чем потрачено); валовые траты — arrowsShot, snowballs, blocksPlaced, eaten.
 */
export function summarize(ep, ctl, times) {
  const s = ep.stats;
  const used = {};
  const gained = {};
  for (const k of new Set([...Object.keys(ep.loadout.items), ...Object.keys(ep.inv)])) {
    const d = (ep.loadout.items[k] ?? 0) - (ep.inv[k] ?? 0);
    if (d > 0) used[k] = d;
    else if (d < 0) gained[k] = -d;
  }
  let timing = null;
  if (times && times.length) {
    const sorted = Float64Array.from(times).sort();
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    timing = { p50: q(0.5), p99: q(0.99), max: sorted[sorted.length - 1], mean: times.reduce((x, y) => x + y, 0) / times.length };
  }
  const damageBySource = { ...ep.state.stats.damageTaken };
  return {
    seed: ep.seed,
    tier: ep.tier,
    difficulty: ep.difficulty,
    outcome: ep.outcome,
    ticks: ep.tick,
    killTick: ep.outcome === OUTCOME.WIN ? ep.outcomeTick : null,
    hp: ep.state.health,
    lowestHp: ep.state.stats.lowestHealth,
    damageTaken: total(damageBySource),
    damageBySource,
    totemsUsed: ep.state.stats.totemsUsed,
    wardenHp: ep.warden.health,
    arrowsShot: s.arrowsShot,
    arrowsHit: s.arrowsHit,
    snowballs: s.snowballs,
    blocksPlaced: total(s.blocksPlaced),
    blocksPlacedByItem: { ...s.blocksPlaced },
    blocksBroken: s.blocksBroken,
    minedByItem: { ...s.mined },
    eaten: total(s.eaten),
    eatenByItem: { ...s.eaten },
    itemsUsed: used,
    itemsGained: gained,
    boomsTaken: s.boomsTaken,
    meleeTaken: s.meleeTaken,
    fallDamage: s.fallDamage,
    firstAngryTick: s.firstAngryTick,
    firstTargetTick: s.firstTargetTick,
    plan: ctl?.planSummary?.() ?? null,
    timing,
  };
}
