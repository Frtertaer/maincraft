/**
 * Песочница опасностей хардкора: детерминированный оффлайн-мир для проверки Hardcore Governor.
 *
 * Механика 1.21 (сложность «тяжело», как в хардкоре):
 * - тело игрока и мобов — warden-killer/body.js (гравитация 0.08, сопротивление 0.98, ступень 0.6, высота падения);
 * - здоровье, поглощение, броня, эффекты, голод, тотем — warden-killer/player.js (порядок урона LivingEntity.hurt);
 * - падение: ceil(высота − 3) при приземлении не в воду; вход в воду обнуляет высоту падения, лава — делит пополам;
 * - лава: урон lava 4 (окно неуязвимости 10 тиков), поджог на 15 с; горение: on_fire 1 раз в 20 тиков вне лавы,
 *   вода тушит; Огнестойкость отменяет урон огнём; пустота (ниже y = 0 при voidBelow): out_of_world 4 каждый тик;
 * - в жидкости: ускорение 0.02, сопротивление 0.8/0.5, прыжок всплывает на 0.04 за тик, у берега выпрыгивание 0.3;
 * - пока ест или пьёт, бот не бьёт, не ломает и не ставит (как в клиенте); ведро и блок — задержка 4 тика;
 * - удар моба и попадание стрелы отбрасывают на 0.4 (LivingEntity.knockback); взрыв крипера (сила 3):
 *   урон floor((i² + i)/2 · 7 · 2P + 1), i = (1 − d/2P) · открытость, отбрасывание i;
 * - еда и зелья — 32 тика с замедлением; блоки ломаются за breakTicks (железная кирка); лава и вода затекают
 *   в выкопанную клетку через 30 и 5 тиков; ведро воды ставит и забирает источник лучом из глаз (4.5 до грани
 *   опоры или поверхности воды, как BucketItem.use); блок ставится кликом по грани твёрдого соседа (не жидкости).
 * Мобы: зомби (ближний бой 3), скелет (стрела 4, держит дистанцию 4–12, первый выстрел — после 20 тиков натяжения
 * лука), крипер (SwellGoal: начинает раздуваться
 * ближе 3 блоков и стоит на месте, продолжает в пределах 7 при видимости, взрыв на 30-м тике). Мобы обходят лаву,
 * пустоту и обрывы глубже 3 блоков, но отбрасывание может их туда сбросить. Упрощения: взрыв не ломает блоки,
 * жидкости не растекаются вбок (только падают вниз), мобы идут к игроку по прямой без поиска пути.
 */
import { World, AIR, DEEPSLATE, COBBLED, BEDROCK, BLOCKS } from "../../warden-killer/src/voxel.js";
import { Body } from "../../warden-killer/src/body.js";
import { PlayerState } from "../../warden-killer/src/player.js";
import { PLAYER, FOOD, EAT_TICKS, DRINK_TICKS, breakTicks, PICKAXE_SPEED, MOB_MELEE, HUNGER } from "../../warden-killer/src/mechanics.js";
import { Rng } from "../../core/src/rng.js";
import { bucketAim } from "../src/terrain.js";

export const FLUID = Object.freeze({ NONE: 0, WATER: 1, LAVA: 2 });

export const HAZARD = Object.freeze({
  lavaDamage: 4,
  lavaFireTicks: 300,
  onFireEvery: 20,
  voidDamage: 4,
  waterDrag: 0.8,
  lavaDrag: 0.5,
  fluidGravity: 0.02,
  swimUp: 0.04,
  fluidAccel: 0.02,
  flowDelay: Object.freeze({ [FLUID.WATER]: 5, [FLUID.LAVA]: 30 }),
  swordDamage: 6,
  swordCooldown: 13,
  playerReach: 3,
  blockReach: 4.5,
  ironArmor: Object.freeze({ armor: 15, toughness: 0, knockbackResistance: 0 }),
  knockback: 0.4,
});

export const HMOBS = Object.freeze({
  zombie: { hp: 20, speed: 0.23, width: 0.6, height: 1.95, melee: 3, interval: 20 },
  skeleton: { hp: 20, speed: 0.25, width: 0.6, height: 1.99, arrow: 4, interval: 20, near: 4, far: 12, range: 15 },
  creeper: { hp: 20, speed: 0.25, width: 0.6, height: 1.7, fuse: 30, start: 3, cancel: 7, power: 3 },
});

/** Предметы, которые съедаются или выпиваются (32 тика). */
const DRINKS = Object.freeze({ potion_fire_resistance: [{ id: "fire_resistance", amp: 0, duration: 3600 }] });

const fl = Math.floor;

/** Воксельный мир с открытым низом: ниже y = 0 — пустота (воздух), а не бедрок за границей. */
class HazardVoxels extends World {
  constructor(sx, sy, sz, voidBelow) {
    super(sx, sy, sz, AIR);
    this.voidBelow = voidBelow;
  }

  get(x, y, z) {
    if (y < 0 && this.voidBelow) return AIR;
    return super.get(x, y, z);
  }
}

export class HazardWorld {
  /**
   * @param {object} o
   * @param {number} o.sx
   * @param {number} o.sy
   * @param {number} o.sz
   * @param {string} o.seed
   * @param {boolean} [o.voidBelow] ниже y = 0 — пустота (иначе бедрок)
   */
  constructor({ sx, sy, sz, seed, voidBelow = false }) {
    this.vox = new HazardVoxels(sx, sy, sz, voidBelow);
    this.fluid = new Uint8Array(sx * sy * sz);
    this.voidBelow = voidBelow;
    this.rng = new Rng(`hazard:${seed}`);
    this.tick = 0;
    this.mobs = [];
    this.nextMob = 1;
    this.flows = []; // {x, y, z, fluid, at}
    this.events = [];
    this.player = null;
    this.version = 0; // растёт при любой смене блока или жидкости (кеш местности Governor сверяется с ней)
    this.view = { blockAt: (x, y, z) => this.blockAt(x, y, z) }; // классы клеток, как их видит Governor
  }

  // ------------------------------------------------------------------ блоки и жидкости

  fluidAt(x, y, z) {
    if (!this.vox.inBounds(x, y, z)) return FLUID.NONE;
    return this.fluid[this.vox.idx(x, y, z)];
  }

  setFluid(x, y, z, f) {
    if (!this.vox.inBounds(x, y, z)) return;
    this.version++;
    this.fluid[this.vox.idx(x, y, z)] = f;
    if (f !== FLUID.NONE) this.vox.set(x, y, z, AIR);
  }

  setBlock(x, y, z, b) {
    if (!this.vox.inBounds(x, y, z)) return;
    this.version++;
    this.vox.set(x, y, z, b);
    if (b !== AIR) this.fluid[this.vox.idx(x, y, z)] = FLUID.NONE;
  }

  /** Что в клетке: для Governor (terrain.blockAt) и тестов. */
  blockAt(x, y, z) {
    const X = fl(x);
    const Y = fl(y);
    const Z = fl(z);
    if (Y < 0) return this.voidBelow ? "void" : "solid";
    if (!this.vox.inBounds(X, Y, Z)) return "solid";
    const f = this.fluid[this.vox.idx(X, Y, Z)];
    if (f === FLUID.LAVA) return "lava";
    if (f === FLUID.WATER) return "water";
    return this.vox.solid(X, Y, Z) ? "solid" : "air";
  }

  /** Жидкость, которую пересекает бокс тела (лава важнее воды). */
  fluidIn(body) {
    const b = body.box({});
    let out = FLUID.NONE;
    for (let y = fl(b.minY); y <= fl(b.maxY - 1e-6); y++) {
      for (let x = fl(b.minX); x <= fl(b.maxX - 1e-6); x++) {
        for (let z = fl(b.minZ); z <= fl(b.maxZ - 1e-6); z++) {
          const f = this.fluidAt(x, y, z);
          if (f === FLUID.LAVA) return FLUID.LAVA;
          if (f === FLUID.WATER) out = FLUID.WATER;
        }
      }
    }
    return out;
  }

  /** Entity.isFree: бокс тела, поднятый на dy, не задевает блоков и жидкостей. */
  boxFree(body, dy) {
    const b = body.box({});
    const y0 = b.minY + dy;
    const y1 = b.maxY + dy;
    if (this.vox.boxCollides(b.minX, y0, b.minZ, b.maxX, y1, b.maxZ)) return false;
    for (let y = fl(y0); y <= fl(y1 - 1e-6); y++) {
      for (let x = fl(b.minX); x <= fl(b.maxX - 1e-6); x++) {
        for (let z = fl(b.minZ); z <= fl(b.maxZ - 1e-6); z++) if (this.fluidAt(x, y, z) !== FLUID.NONE) return false;
      }
    }
    return true;
  }

  // ------------------------------------------------------------------ сущности

  /**
   * Игрок: железная броня, железный меч и кирка, инвентарь, тотем во второй руке по желанию.
   * @param {object} o {x, y, z, inventory, offhand, food, saturation, hp}
   */
  addPlayer({ x, y, z, inventory = {}, offhand = null, food = 20, saturation = 5, hp = 20 }) {
    const body = new Body(this.vox, { x, y, z });
    const ps = new PlayerState({ difficulty: "hard", armor: HAZARD.ironArmor, totems: offhand === "totem_of_undying" ? 1 : 0 });
    ps.food = food;
    ps.saturation = saturation;
    ps.health = hp;
    this.player = {
      body,
      ps,
      inv: { totem_of_undying: 0, water_bucket: 0, bucket: 0, cobblestone: 0, steak: 0, bread: 0, golden_apple: 0, potion_fire_resistance: 0, ...inventory },
      offhand,
      fireTicks: 0,
      using: null, // {item, ticks}
      digging: null, // {x, y, z, ticks, need}
      attackCd: 0,
      placeCd: 0,
      inFluid: FLUID.NONE,
      // замедление ×0.2 при еде — в физике клиента (LocalPlayer); у Mineflayer его нет, адаптер даёт его сам
      // долей тиков с нажатием, поэтому мок-бот (adapter/simbot.js) выключает его здесь
      slowUse: true,
      deathCause: null,
      lastDamage: null,
      stats: { damage: {}, totemsUsed: 0, falls: 0, maxFall: 0, eaten: 0, placed: 0, dug: 0, kills: 0, waterPlaced: 0, burnedTicks: 0, inLavaTicks: 0 },
    };
    return this.player;
  }

  addMob(kind, x, y, z) {
    const spec = HMOBS[kind];
    const body = new Body(this.vox, { x, y, z, width: spec.width, height: spec.height, stepHeight: 0.6 });
    // скелет стреляет не раньше, чем натянет лук (RangedBowAttackGoal: 20 тиков), зомби может ударить сразу
    const cd = this.rng.int(0, spec.interval ?? 20);
    const m = { id: this.nextMob++, kind, body, hp: spec.hp, cd: kind === "skeleton" ? spec.interval : cd, swell: 0, swellDir: -1, alive: true, lavaCd: 0 };
    this.mobs.push(m);
    return m;
  }

  emit(e) {
    this.events.push({ tick: this.tick, ...e });
  }

  /** Урон игроку с учётом тотема во второй руке и записью причины. */
  hurtPlayer(source, from = null) {
    const p = this.player;
    if (p.ps.dead) return null;
    p.ps.totems = p.offhand === "totem_of_undying" ? 1 : 0;
    const r = p.ps.hurt(source);
    if (r.dealt > 0) {
      p.stats.damage[source.type] = +((p.stats.damage[source.type] ?? 0) + r.dealt).toFixed(3);
      p.lastDamage = source.type;
    }
    if (r.totem) {
      p.offhand = null;
      p.stats.totemsUsed++;
      this.emit({ type: "totem", cause: source.type });
    }
    if (r.hurt && from && !source.noKnockback) this.knockPlayer(HAZARD.knockback, from.x, from.z);
    if (p.ps.dead && !p.deathCause) {
      p.deathCause = source.type;
      this.emit({ type: "death", cause: source.type });
    }
    return r;
  }

  /** LivingEntity.knockback: v = v/2 − dir·s, на земле vy = min(0.4, vy/2 + s). */
  knockPlayer(strength, fromX, fromZ) {
    const b = this.player.body;
    let x = fromX - b.x;
    let z = fromZ - b.z;
    if (x * x + z * z < 1e-5) {
      x = 0.01;
      z = 0;
    }
    const l = Math.hypot(x, z);
    b.vx = b.vx / 2 - (x / l) * strength;
    b.vz = b.vz / 2 - (z / l) * strength;
    if (b.onGround) b.vy = Math.min(0.4, b.vy / 2 + strength);
  }

  // ------------------------------------------------------------------ шаг

  /**
   * Тик мира. action — действие игрока на этот тик:
   *   {move: {x, z}, sprint, sneak, jump, attack: mobId, dig: {x, y, z}, place: {x, y, z},
   *    use: {item: "water_bucket"|"bucket", x, y, z}, eat: item, equip: {offhand: item}}
   */
  step(action = {}) {
    this.tick++;
    const p = this.player;
    if (p && !p.ps.dead) this.stepPlayer(action);
    this.stepFlows();
    this.stepMobs();
    if (p && !p.ps.dead) {
      p.ps.totems = p.offhand === "totem_of_undying" ? 1 : 0;
      const before = p.ps.health;
      p.ps.tick();
      if (p.offhand === "totem_of_undying" && p.ps.totems === 0) {
        p.offhand = null;
        p.stats.totemsUsed++;
        this.emit({ type: "totem", cause: "starve" });
      }
      if (p.ps.dead && !p.deathCause) {
        p.deathCause = "starve";
        this.emit({ type: "death", cause: "starve" });
      } else if (p.ps.health < before && p.ps.food <= 0) p.lastDamage = "starve";
    }
  }

  stepPlayer(a) {
    const p = this.player;
    const b = p.body;
    const ps = p.ps;
    if (p.attackCd > 0) p.attackCd--;
    if (p.placeCd > 0) p.placeCd--;
    // вторая рука: тотем из инвентаря
    if (a.equip?.offhand && a.equip.offhand !== p.offhand) {
      const item = a.equip.offhand;
      if ((p.inv[item] ?? 0) > 0) {
        if (p.offhand) p.inv[p.offhand] = (p.inv[p.offhand] ?? 0) + 1;
        p.inv[item]--;
        p.offhand = item;
      }
    }
    // еда и питьё: пока предмет используется, атака, ломание и правый клик недоступны (Minecraft.handleKeybinds)
    const eating = a.eat && (p.inv[a.eat] ?? 0) > 0 && (DRINKS[a.eat] || ps.canEat(a.eat));
    if (eating) {
      if (!p.using || p.using.item !== a.eat) p.using = { item: a.eat, ticks: 0 };
      p.using.ticks++;
      p.digging = null;
      const need = DRINKS[a.eat] ? DRINK_TICKS : EAT_TICKS;
      if (p.using.ticks >= need) {
        p.inv[a.eat]--;
        if (DRINKS[a.eat]) for (const e of DRINKS[a.eat]) ps.addEffect(e.id, e.amp, e.duration);
        else ps.consume(a.eat);
        p.stats.eaten++;
        p.using = null;
      }
    } else {
      p.using = null;
      // ведро и блок — правый клик с задержкой rightClickDelay
      if (a.use && p.placeCd === 0 && this.useBucket(a.use)) p.placeCd = PLAYER.placeCooldown;
      if (a.place && p.placeCd === 0 && p.inv.cobblestone > 0) this.placeBlock(a.place);
      if (a.dig) this.dig(a.dig);
      else p.digging = null;
      // удар мечом
      if (a.attack != null && p.attackCd === 0) {
        const m = this.mobs.find((x) => x.id === a.attack && x.alive);
        if (m && this.inReach(m)) {
          p.attackCd = HAZARD.swordCooldown;
          ps.addExhaustion(0.1);
          this.hurtMob(m, HAZARD.swordDamage, b);
        }
      }
    }
    // движение
    const fluid = this.fluidIn(b);
    p.inFluid = fluid;
    const dir = a.move ?? { x: 0, z: 0 };
    const sprint = !!a.sprint && ps.food > 6 && !p.using;
    const x0 = b.x;
    const z0 = b.z;
    let res;
    if (fluid !== FLUID.NONE) {
      // плавание (LivingEntity.travel в жидкости): слабое ускорение (×0.2 с предметом в руке), сильное
      // сопротивление, всплытие прыжком; у берега — выпрыгивание vy = 0.3, если бокс выше на 0.6 свободен
      const len = Math.hypot(dir.x, dir.z);
      const k = p.using && p.slowUse ? PLAYER.usingItemMultiplier : 1;
      if (len > 1e-9) {
        b.vx += (dir.x / Math.max(1, len)) * HAZARD.fluidAccel * k;
        b.vz += (dir.z / Math.max(1, len)) * HAZARD.fluidAccel * k;
      }
      if (a.jump) b.vy += HAZARD.swimUp;
      const y0 = b.y;
      res = b.move(b.vx, b.vy, b.vz);
      const drag = fluid === FLUID.WATER ? HAZARD.waterDrag : HAZARD.lavaDrag;
      b.vx *= drag;
      b.vz *= drag;
      b.vy = b.vy * drag - HAZARD.fluidGravity;
      if (b.horizontalCollision && this.boxFree(b, b.vy + 0.6 - (b.y - y0))) b.vy = 0.3;
    } else {
      res = b.tickPlayer({ dirX: dir.x, dirZ: dir.z, sprint, sneak: !!a.sneak, usingItem: !!p.using && p.slowUse, jump: !!a.jump });
      if (res.jumped) ps.addExhaustion(sprint ? HUNGER.sprintJumpExhaustion : HUNGER.jumpExhaustion);
    }
    if (sprint) ps.addExhaustion(HUNGER.sprintPerMeter * Math.hypot(b.x - x0, b.z - z0));
    // жидкость после движения: вода обнуляет высоту падения и тушит, лава делит высоту пополам
    const after = this.fluidIn(b);
    if (after === FLUID.WATER) {
      b.fallDistance = 0;
      p.fireTicks = 0;
    } else if (after === FLUID.LAVA) b.fallDistance *= 0.5;
    if (res.landed && after !== FLUID.WATER) {
      p.stats.falls++;
      p.stats.maxFall = Math.max(p.stats.maxFall, res.fallDistance);
      const dmg = Math.ceil(res.fallDistance - 3);
      if (dmg > 0) this.hurtPlayer({ type: "fall", amount: dmg });
    }
    // пустота, лава, огонь
    if (this.voidBelow && b.y < 0) this.hurtPlayer({ type: "out_of_world", amount: HAZARD.voidDamage });
    if (after === FLUID.LAVA) {
      p.stats.inLavaTicks++;
      this.hurtPlayer({ type: "lava", amount: HAZARD.lavaDamage });
      if (!ps.hasEffect("fire_resistance")) p.fireTicks = Math.max(p.fireTicks, HAZARD.lavaFireTicks);
    } else if (p.fireTicks > 0) {
      p.stats.burnedTicks++;
      if (p.fireTicks % HAZARD.onFireEvery === 0) this.hurtPlayer({ type: "on_fire", amount: 1 });
      p.fireTicks--;
    }
    if (ps.hasEffect("fire_resistance")) p.fireTicks = 0;
  }

  inReach(m) {
    const b = this.player.body;
    const s = HMOBS[m.kind];
    const ey = b.y + PLAYER.eyeHeight;
    const hw = s.width / 2;
    const px = Math.max(m.body.x - hw, Math.min(b.x, m.body.x + hw));
    const py = Math.max(m.body.y, Math.min(ey, m.body.y + s.height));
    const pz = Math.max(m.body.z - hw, Math.min(b.z, m.body.z + hw));
    return Math.hypot(px - b.x, py - ey, pz - b.z) <= HAZARD.playerReach && this.vox.lineOfSight(b.x, ey, b.z, m.body.x, m.body.y + s.height * 0.85, m.body.z);
  }

  reachable(x, y, z) {
    const b = this.player.body;
    return Math.hypot(x + 0.5 - b.x, y + 0.5 - (b.y + PLAYER.eyeHeight), z + 0.5 - b.z) <= HAZARD.blockReach;
  }

  /**
   * Ведро (BucketItem.use): луч из глаз длиной 4.5 по взгляду. Вылить — луч упирается в грань твёрдого соседа
   * клетки (жидкости луч не останавливают), набрать — в поверхность источника; клиент целится в ближайшую такую
   * точку (terrain.bucketAim). Нет точки в досягаемости — ведро не срабатывает.
   */
  useBucket({ item, x, y, z }) {
    const p = this.player;
    const b = p.body;
    if (!bucketAim(this.view, b.x, b.y + PLAYER.eyeHeight, b.z, x, y, z, { fill: item === "water_bucket", reach: HAZARD.blockReach })) return false;
    if (item === "water_bucket" && p.inv.water_bucket > 0 && !this.vox.solid(x, y, z) && this.fluidAt(x, y, z) === FLUID.NONE) {
      this.setFluid(x, y, z, FLUID.WATER);
      p.inv.water_bucket--;
      p.inv.bucket++;
      p.stats.waterPlaced++;
      this.emit({ type: "water_placed", x, y, z });
      return true;
    }
    if (item === "bucket" && p.inv.bucket > 0 && this.fluidAt(x, y, z) === FLUID.WATER) {
      this.setFluid(x, y, z, FLUID.NONE);
      p.inv.bucket--;
      p.inv.water_bucket++;
      return true;
    }
    return false;
  }

  /**
   * Блок ставится в пустую клетку или в жидкость, кликом по грани твёрдого соседа (луч выбора блока клиента идёт
   * сквозь жидкости — к воде и лаве блок не приставить), не внутрь сущности.
   */
  placeBlock({ x, y, z }) {
    const p = this.player;
    if (!this.vox.inBounds(x, y, z) || this.vox.solid(x, y, z) || !this.reachable(x, y, z)) return false;
    const support = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ].some(([dx, dy, dz]) => this.vox.solid(x + dx, y + dy, z + dz));
    if (!support) return false;
    const inside = (body) => {
      const b = body.box({});
      return b.maxX > x && b.minX < x + 1 && b.maxY > y && b.minY < y + 1 && b.maxZ > z && b.minZ < z + 1;
    };
    if (inside(p.body) || this.mobs.some((m) => m.alive && inside(m.body))) return false;
    this.setBlock(x, y, z, COBBLED);
    p.inv.cobblestone--;
    p.placeCd = PLAYER.placeCooldown;
    p.stats.placed++;
    return true;
  }

  dig({ x, y, z }) {
    const p = this.player;
    const block = this.vox.get(x, y, z);
    if (block === AIR || block === BEDROCK || !this.reachable(x, y, z)) {
      p.digging = null;
      return;
    }
    if (!p.digging || p.digging.x !== x || p.digging.y !== y || p.digging.z !== z) {
      const need = breakTicks(BLOCKS[block].hardness, PICKAXE_SPEED.iron, 0, { onGround: p.body.onGround });
      p.digging = { x, y, z, ticks: 0, need };
    }
    p.digging.ticks++;
    if (p.digging.ticks < p.digging.need) return;
    this.setBlock(x, y, z, AIR);
    p.digging = null;
    p.stats.dug++;
    this.emit({ type: "dug", x, y, z });
    // жидкость из соседней клетки (сверху и сбоку) затекает в выкопанную
    for (const [dx, dy, dz] of [
      [0, 1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]) {
      const f = this.fluidAt(x + dx, y + dy, z + dz);
      if (f !== FLUID.NONE) {
        this.flows.push({ x, y, z, fluid: f, at: this.tick + HAZARD.flowDelay[f] });
        break;
      }
    }
  }

  stepFlows() {
    if (!this.flows.length) return;
    const due = this.flows.filter((f) => f.at <= this.tick);
    this.flows = this.flows.filter((f) => f.at > this.tick);
    for (const f of due) {
      if (this.vox.solid(f.x, f.y, f.z)) continue;
      this.setFluid(f.x, f.y, f.z, f.fluid);
      this.emit({ type: "flow", fluid: f.fluid === FLUID.LAVA ? "lava" : "water", x: f.x, y: f.y, z: f.z });
      // поток падает вниз, пока под ним пусто
      if (!this.vox.solid(f.x, f.y - 1, f.z) && f.y > 0 && this.fluidAt(f.x, f.y - 1, f.z) === FLUID.NONE) this.flows.push({ x: f.x, y: f.y - 1, z: f.z, fluid: f.fluid, at: this.tick + HAZARD.flowDelay[f.fluid] });
    }
  }

  hurtMob(m, amount, from) {
    m.hp -= amount;
    if (from) {
      let x = from.x - m.body.x;
      let z = from.z - m.body.z;
      const l = Math.hypot(x, z) || 1;
      x /= l;
      z /= l;
      m.body.vx = m.body.vx / 2 - x * HAZARD.knockback;
      m.body.vz = m.body.vz / 2 - z * HAZARD.knockback;
      if (m.body.onGround) m.body.vy = Math.min(0.4, m.body.vy / 2 + HAZARD.knockback);
    }
    if (m.hp <= 0 && m.alive) {
      m.alive = false;
      if (from === this.player.body) this.player.stats.kills++;
      this.emit({ type: "mob_died", id: m.id, kind: m.kind });
    }
  }

  // ------------------------------------------------------------------ мобы

  /** Безопасна ли для моба клетка впереди: не лава, не пустота, не обрыв глубже 3. */
  mobSafe(x, z, y) {
    const X = fl(x);
    const Z = fl(z);
    let Y = fl(y + 0.01);
    if (this.vox.solid(X, Y, Z)) return this.vox.solid(X, Y + 1, Z) ? false : true; // ступень
    for (let d = 0; d <= 4; d++) {
      const yy = Y - d;
      if (yy < 0) return !this.voidBelow;
      if (this.fluidAt(X, yy, Z) === FLUID.LAVA) return false;
      if (this.fluidAt(X, yy, Z) === FLUID.WATER) return true;
      if (this.vox.solid(X, yy - 1, Z)) return d <= 3;
    }
    return false;
  }

  /** Впереди по ходу ступень в 1 блок: твёрдое на уровне ног, сверху две свободные клетки. */
  stepAhead(b, mx, mz) {
    const l = Math.hypot(mx, mz) || 1;
    const X = fl(b.x + (mx / l) * 0.6);
    const Z = fl(b.z + (mz / l) * 0.6);
    const Y = fl(b.y + 0.01);
    return this.vox.solid(X, Y, Z) && !this.vox.solid(X, Y + 1, Z) && !this.vox.solid(X, Y + 2, Z);
  }

  stepMobs() {
    const p = this.player;
    for (const m of this.mobs) {
      if (!m.alive) continue;
      const spec = HMOBS[m.kind];
      const b = m.body;
      // опасности для моба
      const f = this.fluidIn(b);
      if (f === FLUID.LAVA) {
        if (m.lavaCd <= 0) {
          m.hp -= HAZARD.lavaDamage;
          m.lavaCd = 10;
        }
        if (m.hp <= 0) {
          m.alive = false;
          this.emit({ type: "mob_died", id: m.id, kind: m.kind, via: "lava" });
          continue;
        }
      }
      if (m.lavaCd > 0) m.lavaCd--;
      if (this.voidBelow && b.y < -2) {
        m.alive = false;
        continue;
      }
      if (!p || p.ps.dead) {
        b.tickMob({});
        continue;
      }
      const pb = p.body;
      const dx = pb.x - b.x;
      const dz = pb.z - b.z;
      const dist = Math.hypot(dx, dz);
      const ux = dist > 1e-6 ? dx / dist : 0;
      const uz = dist > 1e-6 ? dz / dist : 0;
      let mx = 0;
      let mz = 0;
      if (m.kind === "skeleton") {
        if (dist > spec.far) [mx, mz] = [ux, uz];
        else if (dist < spec.near) [mx, mz] = [-ux, -uz];
      } else if (m.kind === "creeper" && m.swellDir > 0) [mx, mz] = [0, 0]; // SwellGoal держит MOVE
      else if (dist > 0.6) [mx, mz] = [ux, uz];
      if ((mx || mz) && !this.mobSafe(b.x + mx * 0.8, b.z + mz * 0.8, b.y)) [mx, mz] = [0, 0];
      // прыжок — только на ступень в 1 блок (путь моба через стену в 2+ блока не идёт, MoveControl не прыгает)
      const blocked = b.horizontalCollision && b.onGround && (mx || mz) && this.stepAhead(b, mx, mz);
      b.tickMob({ dirX: mx, dirZ: mz, speed: spec.speed, jump: blocked });
      if (m.cd > 0) m.cd--;
      const ey = b.y + spec.height * 0.85;
      const los = this.vox.lineOfSight(b.x, ey, b.z, pb.x, pb.y + PLAYER.eyeHeight, pb.z);
      if (m.kind === "zombie") {
        const reach = spec.width / 2 + MOB_MELEE.attackReach + PLAYER.width / 2;
        const vertical = b.y < pb.y + PLAYER.height && pb.y < b.y + spec.height;
        if (m.cd === 0 && Math.abs(dx) < reach && Math.abs(dz) < reach && vertical && los) {
          m.cd = spec.interval;
          this.hurtPlayer({ type: "mob_attack", amount: spec.melee, causedByLivingNonPlayer: true }, b);
        }
      } else if (m.kind === "skeleton") {
        const d3 = Math.hypot(dx, pb.y - b.y, dz);
        if (m.cd === 0 && los && d3 <= spec.range) {
          m.cd = spec.interval;
          const pHit = Math.min(0.95, Math.max(0.3, 1.05 - d3 / 25));
          if (this.rng.chance(pHit)) this.hurtPlayer({ type: "arrow", amount: spec.arrow, causedByLivingNonPlayer: true }, b);
          else this.emit({ type: "arrow_missed", id: m.id });
        }
      } else if (m.kind === "creeper") {
        // Creeper.SwellGoal: включается ближе 3 блоков (или уже раздуваясь), гаснет дальше 7 или без видимости
        const d3 = Math.hypot(dx, pb.y - b.y, dz);
        if (m.swellDir > 0 || d3 < spec.start) m.swellDir = d3 > spec.cancel || !los ? -1 : 1;
        m.swell = Math.max(0, m.swell + m.swellDir);
        if (m.swell >= spec.fuse) this.explode(m);
      }
    }
    if (this.mobs.some((m) => !m.alive)) this.mobs = this.mobs.filter((m) => m.alive);
  }

  /** Взрыв (Explosion.explode, урон сущностям): открытость по трём точкам тела. */
  explode(m) {
    m.alive = false;
    const P = HMOBS.creeper.power;
    const cx = m.body.x;
    const cy = m.body.y + 0.85;
    const cz = m.body.z;
    this.emit({ type: "explosion", id: m.id, x: +cx.toFixed(2), y: +cy.toFixed(2), z: +cz.toFixed(2) });
    const p = this.player;
    if (!p || p.ps.dead) return;
    const b = p.body;
    const d = Math.hypot(b.x - cx, b.y - cy, b.z - cz) / (2 * P);
    if (d > 1) return;
    let seen = 0;
    for (const h of [0.1, 0.9, 1.7]) if (this.vox.lineOfSight(cx, cy, cz, b.x, b.y + h, b.z)) seen++;
    const exposure = seen / 3;
    const impact = (1 - d) * exposure;
    if (impact <= 0) return;
    const dmg = Math.floor(((impact * impact + impact) / 2) * 7 * 2 * P + 1);
    this.hurtPlayer({ type: "explosion", amount: dmg, causedByLivingNonPlayer: true, noKnockback: true });
    const l = Math.hypot(b.x - cx, b.y + PLAYER.eyeHeight - cy, b.z - cz) || 1;
    b.vx += ((b.x - cx) / l) * impact;
    b.vy += ((b.y + PLAYER.eyeHeight - cy) / l) * impact;
    b.vz += ((b.z - cz) / l) * impact;
  }

  // ------------------------------------------------------------------ снимок для Governor

  /** RiskSnapshot: то, что адаптер собирает у живого бота (Mineflayer) — без доступа к внутренностям мира. */
  snapshot() {
    const p = this.player;
    const b = p.body;
    const ps = p.ps;
    const effects = {};
    for (const [id, e] of ps.effects) effects[id] = e.ticks;
    return {
      tick: this.tick,
      difficulty: "hard",
      player: {
        x: b.x,
        y: b.y,
        z: b.z,
        vx: b.vx,
        vy: b.vy,
        vz: b.vz,
        onGround: b.onGround,
        fallDistance: b.fallDistance,
        hp: ps.health,
        absorption: ps.absorption,
        food: ps.food,
        saturation: ps.saturation,
        armor: HAZARD.ironArmor.armor,
        toughness: HAZARD.ironArmor.toughness,
        fireTicks: p.fireTicks,
        inLava: p.inFluid === FLUID.LAVA,
        inWater: p.inFluid === FLUID.WATER,
        effects,
        offhand: p.offhand,
        using: p.using ? p.using.item : null,
        width: PLAYER.width,
      },
      inventory: { ...p.inv },
      threats: this.mobs
        .filter((m) => m.alive && Math.hypot(m.body.x - b.x, m.body.z - b.z) <= 32)
        .map((m) => ({
          id: m.id,
          kind: m.kind,
          x: m.body.x,
          y: m.body.y,
          z: m.body.z,
          hp: m.hp,
          fuse: m.kind === "creeper" ? m.swell : 0,
          los: this.vox.lineOfSight(m.body.x, m.body.y + HMOBS[m.kind].height * 0.85, m.body.z, b.x, b.y + PLAYER.eyeHeight, b.z),
        })),
      terrain: {
        blockAt: (x, y, z) => this.blockAt(x, y, z),
        // тиков копки клетки лучшим инструментом стоя на земле (адаптер берёт bot.digTime)
        digTicks: (x, y, z) => {
          const k = this.vox.get(x, y, z);
          return k === AIR ? 0 : k === BEDROCK ? Infinity : breakTicks(BLOCKS[k].hardness, PICKAXE_SPEED.iron, 0, { onGround: true });
        },
        minY: this.voidBelow ? 0 : -Infinity,
        version: this.version,
      },
    };
  }
}

export { AIR, DEEPSLATE, COBBLED, BEDROCK };
