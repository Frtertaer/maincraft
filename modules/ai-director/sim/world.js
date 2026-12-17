/**
 * Мир симулятора «Охотник против бота» (20 тиков/с): бот-игрок, мобы Директора, снаряды, блоки, эффекты.
 *
 * Физика и бой — по формулам Java Edition 1.21 из src/mobs.js. Мир сам проверяет все ограничения, поэтому
 * Директор не может сжульничать:
 * - скорость вида, замедление в воде, ступени, столкновения, ширина прохода (паук не лезет в дверь 1×1);
 * - лазание пауков (0.2 блока за тик), падение и урон от высоты у бота;
 * - досягаемость удара: бокс атаки моба (+0.828 по горизонтали), пересечение по вертикали, линия видимости;
 *   перезарядка атак, натяжение лука, заряд арбалета;
 * - время ломания и установки блоков, фитиль крипера (SwellGoal), перезарядка телепорта.
 *
 * Ресурсы бота тоже честные: стрелы, блоки, еда (голод, насыщение, истощение, регенерация FoodData), щит
 * с задержкой 5 тиков и отключением топором, отбрасывание. Стрелы и зелья летят по тикам с гравитацией
 * и сопротивлением воздуха и попадают в первое тело на пути (свои тоже). Эффекты зелий ведьмы: замедление,
 * яд (магия: мимо брони и щита), слабость, урон. Подкрадывание (act.sneak): ввод × 0.3, 1.3 блока/с, шаги без шума.
 *
 * Честность ближнего боя (M16) — правило мира, а не только мозга: удар моба проходит, только если перед ним моб
 * стоял и предупреждал (приказ telegraph) не меньше TELEGRAPH.min тиков (0.5 с); после этого TELEGRAPH.window
 * тиков он «заряжен» на один удар. Взгляд моба (facing) — по приказу look или по ходу движения; по нему считается
 * конус зрения. Освещённость клетки бота (grid.light) идёт в зрение мобов.
 */
import { Rng } from "../../core/src/rng.js";
import { SOLID, WATER, LAVA } from "../src/grid.js";
import {
  MOBS,
  mobSpeed,
  meleeReach,
  afterArmor,
  explosionDamage,
  eyeHeight,
  PLAYER_SPEED,
  WATER_SPEED,
  MOB_ARROW,
  ARROW_PHYSICS,
  WITCH_POTIONS,
  COBBLE_BREAK_TICKS,
  PLACE_TICKS,
  SHIELD_DISABLE,
  SHIELD_DELAY,
} from "../src/mobs.js";

export const BOT = Object.freeze({
  hp: 20,
  armor: 15, // железный комплект: 2 + 6 + 5 + 2
  width: 0.6,
  height: 1.8,
  eye: 1.62,
  reach: 3, // entity_interaction_range
  swordDamage: 7, // алмазный меч
  swordCooldown: 13, // 20 / 1.6 атаки в секунду
  swordKnockback: 1.5, // блоков: отбрасывание 0.4 за тик в воздухе ≈ 1.5–2.5 блока
  bowDraw: 20,
  arrowSpeed: 3,
  arrowBase: 2,
  eatTicks: 32,
  steakFood: 8,
  steakSaturation: 12.8,
  placeCooldown: 4,
  pillarStepTicks: 7, // прыжок (0.42) и блок под себя в верхней точке
});

/**
 * Еда: стейк (питательность 8, насыщение 12.8) и гнилая плоть (4 и 0.8; с вероятностью 0.8 — Голод I на 30 с,
 * истощение 0.005 за тик) — её подкладывает проклятие хаоса.
 */
export const FOODS = Object.freeze({
  steak: Object.freeze({ food: BOT.steakFood, saturation: BOT.steakSaturation, hunger: null }),
  rotten_flesh: Object.freeze({ food: 4, saturation: 0.8, hunger: Object.freeze({ chance: 0.8, ticks: 600, exhaustion: 0.005 }) }),
});

/** Предупреждение перед ударом ближнего боя: стоять и предупреждать min тиков, потом window тиков на один удар. */
export const TELEGRAPH = Object.freeze({ min: 10, window: 14 });

/** Отбрасывание игрока ударом моба (LivingEntity.knockback 0.4): около двух блоков. */
const MOB_KNOCKBACK = 2;
/** Отбрасывание атакующего, когда удар принят на щит. */
const SHIELD_KNOCKBACK = 1;
/** Смещение взрывом: скорость (1 − d/2P)·видимость, в воздухе ≈ 4 блока на единицу скорости. */
const BLAST_PUSH = 4;
const ARROW_LIFE = 60;
const UNDEAD = new Set(["zombie", "husk", "drowned", "skeleton"]);

const tri = (rng, mode, dev) => mode + dev * (rng.float() - rng.float());

export class Mob {
  constructor(id, kind, x, z, y = 0, opts = {}) {
    const m = MOBS[kind];
    this.id = id;
    this.kind = kind;
    this.x = x;
    this.z = z;
    this.y = y;
    this.vx = 0;
    this.vz = 0;
    this.maxHp = m.hp * (opts.hpMul ?? 1);
    this.hp = this.maxHp;
    this.armor = m.armor + (opts.armorBonus ?? 0);
    this.alive = true;
    this.attackCd = 0;
    this.rangedCd = 0;
    this.drawT = 0;
    this.fuse = 0;
    this.ignited = false;
    this.ability = null;
    this.teleportCd = 0;
    this.climbing = false;
    this.damageDealt = 0;
    this.spawnTick = 0;
    this.facing = opts.facing ?? 0;
    this.tag = opts.tag ?? null;
    this.windup = 0;
    this.armedUntil = -1;
  }
}

export class Bot {
  constructor(x, z, loadout = {}) {
    this.x = x;
    this.z = z;
    this.y = 0;
    this.vx = 0;
    this.vz = 0;
    this.facing = 0;
    this.hp = BOT.hp;
    this.alive = true;
    this.food = 20;
    this.saturation = 5;
    this.exhaustion = 0;
    this.foodTimer = 0;
    this.arrows = loadout.arrows ?? 64;
    this.blocks = loadout.blocks ?? 64;
    this.steaks = loadout.steaks ?? 16;
    this.hasShield = loadout.shield ?? true;
    this.blocking = false;
    this.blockT = 0;
    this.shieldDisabledUntil = 0;
    this.attackCd = 0;
    this.drawT = 0;
    this.eatT = 0;
    this.placeCd = 0;
    this.pillarT = 0;
    this.sprinting = false;
    this.sneaking = false;
    this.invisible = false;
    this.light = 15;
    this.lastHurtTick = -1e9;
    this.lastHitBy = null;
    this.lastHitTick = -1e9;
    this.effects = { slowness: 0, poison: 0, weakness: 0, hunger: 0 };
    this.foodKind = "steak"; // что лежит в слоте еды (проклятие хаоса меняет на гнилую плоть)
    this.stats = {
      damageTaken: 0,
      damageDealt: 0,
      kills: 0,
      killCost: 0,
      arrowsShot: 0,
      arrowsHit: 0,
      blocksPlaced: 0,
      steaksEaten: 0,
      blocked: 0,
      falls: 0,
      fallDamage: 0,
      shieldDisabled: 0,
      poisonDamage: 0,
    };
  }

  get shieldUp() {
    return this.blocking && this.blockT >= SHIELD_DELAY;
  }
}

export class World {
  /**
   * @param {object} o
   * @param {import("../src/grid.js").Grid} o.grid
   * @param {string} o.seed
   * @param {{x: number, z: number}} o.botStart
   * @param {object} [o.loadout] {arrows, blocks, steaks, shield}
   * @param {boolean} [o.immortal] только для стресс-теста Директора: при смерти бот сразу встаёт с полным
   *   здоровьем на том же месте (событие bot_revived), чтобы сцена не кончалась
   */
  constructor({ grid, seed, botStart, loadout, immortal = false }) {
    this.grid = grid;
    this.immortal = immortal;
    this.rng = new Rng(`world:${seed}`);
    this.tick = 0;
    this.bot = new Bot(botStart.x, botStart.z, loadout);
    const h0 = grid.heightAt(botStart.x, botStart.z);
    this.bot.y = h0 === SOLID ? 0 : h0;
    this.mobs = [];
    this.byId = new Map();
    this.projectiles = [];
    this.events = [];
    this.noises = [];
    this.nextId = 1;
    this.mobStats = { spawned: 0, died: 0, removed: 0, damageToBot: 0, abilityUses: {}, byKind: {}, telegraphs: 0, armedHits: 0, unarmedRefused: 0, throughWallRefused: 0 };
  }

  // ------------------------------------------------------------------ сущности

  /** Появление моба (место выбирает Директор, мир проверяет только проходимость пола). */
  spawn(kind, x, z, opts = {}) {
    const i = this.grid.cellAt(x, z);
    if (i < 0 || !this.passable(i, { kind }) || this.grid.h[i] !== 0 || this.grid.liquid[i]) return null;
    // взгляд при появлении — случайный: моб не знает, где игрок
    const m = new Mob(this.nextId++, kind, x, z, 0, { ...opts, facing: opts.facing ?? this.rng.range(-Math.PI, Math.PI) });
    m.spawnTick = this.tick;
    this.mobs.push(m);
    this.byId.set(m.id, m);
    this.mobStats.spawned++;
    const k = (this.mobStats.byKind[kind] ??= { spawned: 0, died: 0, damage: 0 });
    k.spawned++;
    return m;
  }

  emit(e) {
    this.events.push({ tick: this.tick, ...e });
  }

  noise(x, z, radius, kind, y = 0) {
    this.noises.push({ x, y, z, radius, kind, tick: this.tick });
  }

  /** Убрать моба без смерти (охотник ушёл в тень, за пределы прогрузки). */
  remove(id) {
    const m = this.byId.get(id);
    if (!m || !m.alive) return false;
    m.alive = false;
    m.removed = true;
    this.byId.delete(id);
    this.mobs = this.mobs.filter((x) => x !== m);
    this.mobStats.removed++;
    this.emit({ type: "mob_removed", id });
    return true;
  }

  /** Можно ли занять клетку i (моб — по своему виду; null — бот). */
  passable(i, mob) {
    const g = this.grid;
    if (i < 0) return false;
    const h = g.h[i];
    if (h === SOLID) return false;
    const climber = mob && MOBS[mob.kind].climber;
    if (g.window[i] && !climber) return false;
    if (g.liquid[i] === LAVA) return false;
    if (mob && MOBS[mob.kind].waterHurts && g.liquid[i] === WATER) return false;
    if (climber && h === 0 && g.narrow(i)) return false;
    return true;
  }

  // ------------------------------------------------------------------ передвижение

  /** Пересёкся бы бокс моба m в точке (x, z) с ботом: мобы не проходят сквозь игрока. */
  blockedByBot(m, x, z) {
    const b = this.bot;
    if (!b.alive) return false;
    const r = (MOBS[m.kind].width + BOT.width) / 2;
    if (Math.abs(b.x - x) >= r || Math.abs(b.z - z) >= r) return false;
    if (m.y >= b.y + BOT.height || b.y >= m.y + MOBS[m.kind].height) return false;
    // уже пересекаются (столкнуло отбрасывание): можно двигаться, не сближаясь
    return Math.hypot(b.x - x, b.z - z) < Math.hypot(b.x - m.x, b.z - m.z);
  }

  /**
   * Шаг моба к направлению (dx, dz) длиной speed (блоков за тик) со скольжением вдоль препятствий.
   * Ступень в 1 блок проходится (прыжок), выше — только паук карабкается со скоростью 0.2 блока за тик.
   */
  moveEntity(e, dx, dz, speed, mob) {
    const g = this.grid;
    const climber = MOBS[mob.kind].climber;
    const cur = g.cellAt(e.x, e.z);
    let sp = speed;
    if (cur >= 0 && g.liquid[cur] === WATER && e.y <= 0) sp *= MOBS[mob.kind].swimmer ? WATER_SPEED.swimmer : WATER_SPEED.walker;
    const nx = e.x + dx * sp;
    const nz = e.z + dz * sp;
    const tryMove = (tx, tz) => {
      const j = g.cellAt(tx, tz);
      if (j < 0) return false;
      if (this.blockedByBot(mob, tx, tz)) return false;
      if (j === cur) {
        e.x = tx;
        e.z = tz;
        return true;
      }
      if (!this.passable(j, mob)) return false;
      if (this.bot.alive && this.bot.y >= 1 && g.cellAt(this.bot.x, this.bot.z) === j) return false;
      const h = g.h[j];
      const rise = h - e.y;
      if (rise > 1.01) {
        if (climber && h <= 6) {
          e.y = Math.min(h, e.y + 0.2);
          mob.climbing = true;
          return true;
        }
        return false;
      }
      e.x = tx;
      e.z = tz;
      if (rise > 0) e.y = h;
      return true;
    };
    let moved = tryMove(nx, nz) || tryMove(nx, e.z) || tryMove(e.x, nz);
    if (!moved && climber) {
      // упёрся в столб (в том числе в столб с ботом наверху): карабкается вверх у стены
      const ahead = g.cellAt(e.x + dx * 0.8, e.z + dz * 0.8);
      if (ahead >= 0 && ahead !== cur && g.h[ahead] !== SOLID && g.h[ahead] <= 6 && g.h[ahead] > e.y) {
        e.y = Math.min(g.h[ahead], e.y + 0.2);
        mob.climbing = true;
        moved = true;
      }
    }
    this.settle(e, mob);
    return moved;
  }

  /** Опора под сущностью — столб клетки; если столб стал ниже — падение (у бота урон ceil(высота − 3)). */
  settle(e, mob) {
    const g = this.grid;
    const i = g.cellAt(e.x, e.z);
    if (i < 0) return;
    const floor = g.h[i] === SOLID ? e.y : g.h[i];
    if (mob && MOBS[mob.kind].climber && mob.climbing) {
      // паук держится на стене, пока рядом есть столб не ниже его
      if (e.y <= floor + 1e-6 || !this.nextToColumn(e.x, e.z, e.y)) {
        mob.climbing = false;
        e.y = floor;
      }
      return;
    }
    if (e.y > floor + 1e-6) {
      const drop = e.y - floor;
      e.y = floor;
      if (!mob) {
        this.bot.stats.falls++;
        const dmg = g.liquid[i] === WATER ? 0 : Math.ceil(drop - 3);
        this.emit({ type: "bot_fell", drop: +drop.toFixed(2) });
        if (dmg > 0) {
          this.bot.stats.fallDamage += dmg;
          // урон от падения засчитывается мобу, сбившему игрока не раньше 2 с назад (как в игре)
          const by = this.tick - this.bot.lastHitTick <= 40 ? this.byId.get(this.bot.lastHitBy) ?? null : null;
          this.hurtBot(dmg, by, "fall");
        }
      }
    } else if (e.y < floor) e.y = floor;
  }

  nextToColumn(x, z, y) {
    const g = this.grid;
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        if (!ox && !oz) continue;
        if (!g.inside(cx + ox, cz + oz)) continue;
        const h = g.h[g.idx(cx + ox, cz + oz)];
        if (h !== SOLID && h >= y - 0.05 && h > 0) return true;
      }
    }
    return false;
  }

  separateMobs() {
    const ms = this.mobs;
    for (let a = 0; a < ms.length; a++) {
      const A = ms[a];
      if (!A.alive) continue;
      for (let b = a + 1; b < ms.length; b++) {
        const B = ms[b];
        if (!B.alive) continue;
        const dx = B.x - A.x;
        const dz = B.z - A.z;
        const min = (MOBS[A.kind].width + MOBS[B.kind].width) / 2;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min || d2 < 1e-9 || Math.abs(A.y - B.y) > 1.5) continue;
        const d = Math.sqrt(d2);
        const push = Math.min(0.15, (min - d) / 2);
        const ux = dx / d;
        const uz = dz / d;
        this.nudge(A, -ux * push, -uz * push);
        this.nudge(B, ux * push, uz * push);
      }
    }
  }

  nudge(m, dx, dz) {
    const j = this.grid.cellAt(m.x + dx, m.z + dz);
    if (j >= 0 && this.passable(j, m) && this.grid.h[j] <= m.y + 0.01 && !this.blockedByBot(m, m.x + dx, m.z + dz)) {
      m.x += dx;
      m.z += dz;
      this.settle(m, m);
    }
  }

  /**
   * Отбрасывание шагами по 0.25 блока: останавливается у стены; если пол новой клетки ниже — падение
   * (так игрока сбивают со столба).
   */
  push(e, ux, uz, dist, mob = null) {
    const g = this.grid;
    let left = dist;
    while (left > 1e-6) {
      const s = Math.min(0.25, left);
      left -= s;
      const tx = e.x + ux * s;
      const tz = e.z + uz * s;
      const j = g.cellAt(tx, tz);
      if (j < 0 || !this.passable(j, mob) || g.h[j] > e.y + 0.01) break;
      if (mob && this.blockedByBot(mob, tx, tz)) break;
      e.x = tx;
      e.z = tz;
      if (g.h[j] < e.y - 1e-6) {
        if (mob) mob.climbing = false;
        this.settle(e, mob);
        break;
      }
    }
  }

  // ------------------------------------------------------------------ урон

  /** Щит закрывает переднюю полусферу, если поднят дольше 5 тиков и не отключён. */
  shieldCovers(from) {
    const b = this.bot;
    if (!from || !b.shieldUp || !b.hasShield) return false;
    return Math.cos(b.facing) * (from.x - b.x) + Math.sin(b.facing) * (from.z - b.z) > 0;
  }

  /** Урон боту: щит спереди блокирует ближний бой, стрелы и взрывы; броня снижает всё, кроме магии и падения. */
  hurtBot(amount, source, type, from = null) {
    const b = this.bot;
    if (!b.alive || amount <= 0) return 0;
    if ((type === "melee" || type === "arrow" || type === "explosion") && this.shieldCovers(from)) {
      b.stats.blocked++;
      this.emit({ type: "bot_blocked", by: source?.id ?? null, damage: +amount.toFixed(3), via: type });
      if (type === "melee" && source) {
        if (MOBS[source.kind].axe && this.rng.chance(SHIELD_DISABLE.mobChance)) {
          b.shieldDisabledUntil = this.tick + SHIELD_DISABLE.ticks;
          b.blocking = false;
          b.blockT = 0;
          b.stats.shieldDisabled++;
          this.emit({ type: "shield_disabled", by: source.id });
        }
        const d = Math.hypot(source.x - b.x, source.z - b.z) || 1;
        this.push(source, (source.x - b.x) / d, (source.z - b.z) / d, SHIELD_KNOCKBACK, source);
      }
      return 0;
    }
    const dmg = type === "magic" || type === "fall" ? amount : afterArmor(amount, BOT.armor);
    b.hp -= dmg;
    b.stats.damageTaken += dmg;
    b.exhaustion += 0.1;
    b.lastHurtTick = this.tick;
    if (source && type !== "fall") {
      b.lastHitBy = source.id;
      b.lastHitTick = this.tick;
    }
    if (source) {
      source.damageDealt += dmg;
      this.mobStats.damageToBot += dmg;
      this.mobStats.byKind[source.kind].damage += dmg;
    }
    this.emit({ type: "bot_hurt", by: source?.id ?? null, amount: +dmg.toFixed(3), via: type, hp: +Math.max(0, b.hp).toFixed(3) });
    if (b.hp <= 0 && this.immortal) {
      b.hp = BOT.hp;
      b.stats.revived = (b.stats.revived ?? 0) + 1;
      this.emit({ type: "bot_revived", by: source?.id ?? null, via: type });
    } else if (b.hp <= 0) {
      b.hp = 0;
      b.alive = false;
      b.blocking = false;
      this.emit({ type: "bot_died", by: source?.id ?? null, via: type });
    }
    return dmg;
  }

  hurtMob(m, amount, byBot, type) {
    if (!m.alive || amount <= 0) return 0;
    const dmg = Math.min(m.hp, type === "magic" ? amount : afterArmor(amount, m.armor));
    m.hp -= dmg;
    if (byBot) this.bot.stats.damageDealt += dmg;
    this.emit({ type: "mob_hurt", id: m.id, amount: +dmg.toFixed(3), byBot, via: type });
    if (m.hp <= 1e-9) this.killMob(m, byBot, type);
    return dmg;
  }

  killMob(m, byBot, via) {
    m.alive = false;
    m.hp = 0;
    this.mobStats.died++;
    this.mobStats.byKind[m.kind].died++;
    if (byBot) {
      this.bot.stats.kills++;
      this.bot.stats.killCost += MOBS[m.kind].cost;
    }
    this.emit({ type: "mob_died", id: m.id, kind: m.kind, byBot, via, x: m.x, z: m.z });
  }

  // ------------------------------------------------------------------ бой мобов

  /** Бокс атаки моба (+0.828 по горизонтали, по вертикали без расширения) пересекает хитбокс бота, бот виден. */
  canMelee(m) {
    const b = this.bot;
    if (!b.alive) return false;
    const spec = MOBS[m.kind];
    if (!spec.melee) return false;
    const reach = meleeReach(m.kind);
    if (Math.abs(b.x - m.x) >= reach || Math.abs(b.z - m.z) >= reach) return false;
    if (!(m.y < b.y + BOT.height && b.y < m.y + spec.height)) return false;
    const ey = m.y + eyeHeight(m.kind);
    return this.grid.los(m.x, ey, m.z, b.x, b.y + BOT.eye, b.z) || this.grid.los(m.x, ey, m.z, b.x, b.y + 0.5, b.z);
  }

  mobMelee(m) {
    if (m.attackCd > 0) return false;
    if (!this.canMelee(m)) {
      // в досягаемости, но сквозь стену — удара нет (мир не даёт бить без линии видимости)
      const spec = MOBS[m.kind];
      const b = this.bot;
      if (spec.melee && b.alive && Math.abs(b.x - m.x) < meleeReach(m.kind) && Math.abs(b.z - m.z) < meleeReach(m.kind)) this.mobStats.throughWallRefused++;
      return false;
    }
    if (this.tick > m.armedUntil) {
      this.mobStats.unarmedRefused++; // без предупреждения удара нет
      return false;
    }
    const spec = MOBS[m.kind];
    m.attackCd = spec.meleeInterval;
    m.armedUntil = -1;
    m.windup = 0;
    this.mobStats.armedHits++;
    const dealt = this.hurtBot(spec.melee, m, "melee", m);
    if (dealt > 0) {
      const b = this.bot;
      const d = Math.hypot(b.x - m.x, b.z - m.z) || 1;
      if (b.alive) this.push(b, (b.x - m.x) / d, (b.z - m.z) / d, MOB_KNOCKBACK, null);
    }
    return true;
  }

  /**
   * Лук скелета и арбалет разбойника: натяжение draw тиков, пока цель видна, выстрел без упреждения
   * (поправка вверх 0.2 на блок горизонтали), потом пауза interval тиков.
   */
  mobShoot(m) {
    const spec = MOBS[m.kind].ranged;
    const b = this.bot;
    if (!spec || !b.alive || m.rangedCd > 0) return false;
    const eye = m.y + eyeHeight(m.kind);
    const d = Math.hypot(b.x - m.x, b.z - m.z);
    const see = d <= spec.range && this.grid.los(m.x, eye, m.z, b.x, b.y + BOT.eye, b.z);
    if (see) m.lastSaw = this.tick;
    if (!see) {
      // RangedBowAttackGoal: тетива держится до 60 тиков после потери цели, выстрел — только при видимости
      if (m.drawT > 0 && this.tick - (m.lastSaw ?? -1e9) <= 60) {
        if (m.drawT < spec.draw) m.drawT++;
        return true;
      }
      if (this.tick - (m.lastSaw ?? -1e9) > 60) m.drawT = 0;
      if (m.drawT === 0 && this.tick - (m.lastSaw ?? -1e9) <= 60) {
        m.drawT = 1;
        return true;
      }
      return false;
    }
    m.drawT++;
    if (m.drawT < spec.draw) return true;
    m.drawT = 0;
    m.rangedCd = spec.interval;
    const sy = eye - 0.1;
    const dy = b.y + BOT.height / 3 - sy;
    const base = tri(this.rng, MOB_ARROW.baseMode, MOB_ARROW.baseSpread);
    this.launch(m, m.x, sy, m.z, b.x - m.x, dy + d * MOB_ARROW.lift, b.z - m.z, spec.speed, spec.inaccuracy, { kind: "arrow", base, crit: !!spec.crit });
    this.noise(m.x, m.z, 8, "mob_bow");
    return true;
  }

  /** Зелье ведьмы: выбор по состоянию цели, бросок с упреждением на тик (скорость 0.75, разброс 8). */
  mobPotion(m) {
    const spec = MOBS[m.kind].potion;
    const b = this.bot;
    if (!spec || !b.alive || m.rangedCd > 0) return false;
    const eye = m.y + eyeHeight(m.kind);
    const d = Math.hypot(b.x - m.x, b.z - m.z);
    if (d > spec.range || !this.grid.los(m.x, eye, m.z, b.x, b.y + BOT.eye, b.z)) return false;
    m.rangedCd = spec.interval;
    let potion = "harming";
    if (d >= 8 && b.effects.slowness <= 0) potion = "slowness";
    else if (b.hp >= 8 && b.effects.poison <= 0) potion = "poison";
    else if (d <= 3 && b.effects.weakness <= 0 && this.rng.chance(0.25)) potion = "weakness";
    const sy = eye - 0.1;
    const dy = b.y + BOT.eye - 1.1 - sy;
    this.launch(m, m.x, sy, m.z, b.x + b.vx - m.x, dy + d * 0.2, b.z + b.vz - m.z, spec.speed, spec.inaccuracy, { kind: "potion", potion, radius: spec.radius });
    return true;
  }

  /**
   * Крипер (SwellGoal): фитиль растёт, пока цель ближе 7 и видна (начинает — ближе 3), иначе убывает;
   * поджог по приказу (способность плагина, как огниво) — фитиль только растёт. Взрыв на 30-м тике.
   */
  mobExplode(m, ignite) {
    const spec = MOBS[m.kind].explosive;
    const b = this.bot;
    if (!spec) return false;
    if (ignite) m.ignited = true;
    let dir = -1;
    if (m.ignited) dir = 1;
    else if (b.alive) {
      const d = Math.hypot(b.x - m.x, b.y - m.y, b.z - m.z);
      if (m.fuse > 0 || d < spec.start) {
        const see = this.grid.los(m.x, m.y + eyeHeight(m.kind), m.z, b.x, b.y + BOT.eye, b.z);
        dir = d > spec.cancel || !see ? -1 : 1;
      }
    }
    m.fuse = Math.max(0, m.fuse + dir);
    if (m.fuse >= spec.fuse) {
      m.alive = false;
      this.explode(m.x, m.y, m.z, spec.power, m);
      m.hp = 0;
      this.mobStats.died++;
      this.mobStats.byKind[m.kind].died++;
      this.emit({ type: "mob_died", id: m.id, kind: m.kind, byBot: false, via: "exploded", x: m.x, z: m.z });
      return true;
    }
    return m.fuse > 0;
  }

  /** Видимая из точки взрыва доля хитбокса: 9 лучей к точкам бокса (3 высоты × 3 смещения поперёк). */
  exposure(x, y, z, e, width, height) {
    const g = this.grid;
    const dx = e.x - x;
    const dz = e.z - z;
    const d = Math.hypot(dx, dz) || 1;
    const px = (-dz / d) * (width / 2);
    const pz = (dx / d) * (width / 2);
    let seen = 0;
    for (const fy of [0.1, 0.5, 0.9]) {
      for (const s of [-1, 0, 1]) {
        if (g.los(x, y + 0.05, z, e.x + px * s, e.y + height * fy, e.z + pz * s)) seen++;
      }
    }
    return seen / 9;
  }

  /**
   * Взрыв (Explosion, 1.21): сначала урон и отбрасывание сущностей (по блокам до взрыва), потом блоки.
   * Булыжник (стойкость 6): луч силы P·(0.7..1.3) теряет 0.75 за блок пути и 2.115 в самом блоке, поэтому
   * блок рушится на расстоянии d < (сила − 2.115)/0.75. В модели высот рушатся только верхние блоки столба:
   * выбитый снизу блок оставил бы висящий верх, который по-прежнему держит игрока.
   */
  explode(x, y, z, power, source) {
    const g = this.grid;
    const R = 2 * power;
    const b = this.bot;
    if (b.alive) {
      const dist = Math.hypot(b.x - x, b.y - y, b.z - z);
      if (dist < R) {
        const exp = this.exposure(x, y, z, b, BOT.width, BOT.height);
        const covered = this.shieldCovers({ x, z });
        this.hurtBot(explosionDamage(power, dist, exp), source, "explosion", { x, z });
        const knock = (1 - dist / R) * exp;
        if (b.alive && !covered && knock > 0) {
          const hd = Math.hypot(b.x - x, b.z - z) || 1;
          this.push(b, (b.x - x) / hd, (b.z - z) / hd, BLAST_PUSH * knock, null);
        }
      }
    }
    for (const m of this.mobs) {
      if (!m.alive || m === source) continue;
      const dist = Math.hypot(m.x - x, m.y - y, m.z - z);
      if (dist >= R) continue;
      const exp = this.exposure(x, y, z, m, MOBS[m.kind].width, MOBS[m.kind].height);
      this.hurtMob(m, explosionDamage(power, dist, exp), false, "explosion");
      const hd = Math.hypot(m.x - x, m.z - z) || 1;
      if (m.alive) this.push(m, (m.x - x) / hd, (m.z - z) / hd, BLAST_PUSH * (1 - dist / R) * exp, m);
    }
    let destroyed = 0;
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    for (let ox = -3; ox <= 3; ox++) {
      for (let oz = -3; oz <= 3; oz++) {
        if (!g.inside(cx + ox, cz + oz)) continue;
        const i = g.idx(cx + ox, cz + oz);
        for (let k = 0; k < 4 && g.breakable(i) > 0; k++) {
          const top = g.h[i] - 0.5;
          const d = Math.hypot(cx + ox + 0.5 - x, top - y, cz + oz + 0.5 - z);
          const f0 = power * (0.7 + 0.6 * this.rng.float());
          if (d >= (f0 - 2.115) / 0.75) break;
          g.breakBlock(i);
          destroyed++;
        }
      }
    }
    this.emit({ type: "explosion", by: source?.id ?? null, x, z, destroyed });
    this.noise(x, z, 24, "explosion");
    if (b.alive) this.settle(b, null);
    for (const m of this.mobs) if (m.alive) this.settle(m, m);
  }

  /** Вылет снаряда: направление + треугольный разброс 0.0172275·inaccuracy по осям, × скорость. */
  launch(owner, x, y, z, dx, dy, dz, speed, inaccuracy, extra) {
    const len = Math.hypot(dx, dy, dz) || 1;
    const s = ARROW_PHYSICS.spread * inaccuracy;
    const r = this.rng;
    const vx = (dx / len + s * (r.float() - r.float())) * speed;
    const vy = (dy / len + s * (r.float() - r.float())) * speed;
    const vz = (dz / len + s * (r.float() - r.float())) * speed;
    this.projectiles.push({ owner, x, y, z, vx, vy, vz, life: ARROW_LIFE, ...extra });
  }

  /** Полёт снарядов: отрезок тика проверяется на тела и блоки; потом v·0.99 и гравитация 0.05. */
  stepProjectiles() {
    const g = this.grid;
    const keep = [];
    for (const p of this.projectiles) {
      const x1 = p.x + p.vx;
      const y1 = p.y + p.vy;
      const z1 = p.z + p.vz;
      const hit = this.firstBody(p, p.x, p.y, p.z, x1, y1, z1);
      const clear = g.los(p.x, p.y, p.z, x1, y1, z1) && y1 >= 0;
      if (hit && (clear || hit.t <= this.blockT(p, x1, y1, z1))) {
        this.impact(p, hit.e, p.x + p.vx * hit.t, p.y + p.vy * hit.t, p.z + p.vz * hit.t);
        continue;
      }
      if (!clear) {
        if (p.kind === "potion") {
          const t = this.blockT(p, x1, y1, z1);
          this.splash(p, null, p.x + p.vx * t, Math.max(0, p.y + p.vy * t), p.z + p.vz * t);
        }
        continue;
      }
      p.x = x1;
      p.y = y1;
      p.z = z1;
      p.vx *= ARROW_PHYSICS.drag;
      p.vy = p.vy * ARROW_PHYSICS.drag - ARROW_PHYSICS.gravity;
      p.vz *= ARROW_PHYSICS.drag;
      if (--p.life > 0) keep.push(p);
    }
    this.projectiles = keep;
  }

  /** Доля отрезка снаряда до первого блока или пола (бисекция по линии видимости). */
  blockT(p, x1, y1, z1) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 10; k++) {
      const mid = (lo + hi) / 2;
      const y = p.y + (y1 - p.y) * mid;
      if (y >= 0 && this.grid.los(p.x, p.y, p.z, p.x + (x1 - p.x) * mid, y, p.z + (z1 - p.z) * mid)) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  /** Первое тело на отрезке снаряда (хитбокс, расширенный на 0.3); владелец себя не задевает. */
  firstBody(p, x0, y0, z0, x1, y1, z1) {
    const b = this.bot;
    let best = null;
    let bt = Infinity;
    if (p.owner !== b && b.alive) {
      const t = segmentCylinder(x0, y0, z0, x1, y1, z1, b.x, b.y, b.z, BOT.width / 2 + 0.3, BOT.height);
      if (t != null && t < bt) {
        bt = t;
        best = b;
      }
    }
    for (const m of this.mobs) {
      if (!m.alive || m === p.owner) continue;
      const t = segmentCylinder(x0, y0, z0, x1, y1, z1, m.x, m.y, m.z, MOBS[m.kind].width / 2 + 0.3, MOBS[m.kind].height);
      if (t != null && t < bt) {
        bt = t;
        best = m;
      }
    }
    return best ? { e: best, t: bt } : null;
  }

  /** Попадание: стрела — ceil(|v|·база) (+крит), зелье — всплеск; эндермен уклоняется телепортом. */
  impact(p, e, x, y, z) {
    const b = this.bot;
    if (p.kind === "potion") {
      this.splash(p, e, x, y, z);
      return;
    }
    const speed = Math.hypot(p.vx, p.vy, p.vz);
    let dmg = Math.ceil(speed * p.base);
    if (p.crit) dmg += this.rng.int(0, Math.floor(dmg / 2) + 1);
    if (e === b) {
      this.hurtBot(dmg, p.owner, "arrow", p.owner);
      return;
    }
    if (MOBS[e.kind].arrowImmune) {
      this.teleportRandom(e, "dodge");
      return;
    }
    const byBot = p.owner === b;
    if (byBot) b.stats.arrowsHit++;
    this.hurtMob(e, dmg, byBot, "arrow");
  }

  /** Всплеск зелья: радиус 4, сила 1 − d/4 (прямое попадание — 1). Зелье урона лечит нежить. */
  splash(p, direct, x, y, z) {
    const b = this.bot;
    const factor = (e) => {
      if (e === direct) return 1;
      const d = Math.hypot(e.x - x, e.y - y, e.z - z);
      return d < p.radius ? 1 - d / p.radius : 0;
    };
    if (b.alive) {
      const f = factor(b);
      if (f > 0) this.applyPotion(p, f);
    }
    if (p.potion === "harming") {
      for (const m of this.mobs) {
        if (!m.alive || m === p.owner) continue;
        const f = factor(m);
        if (f <= 0) continue;
        const amount = Math.floor(f * WITCH_POTIONS.harming.damage + 0.5);
        if (UNDEAD.has(m.kind)) m.hp = Math.min(m.maxHp, m.hp + amount);
        else this.hurtMob(m, amount, false, "magic");
      }
    }
    this.emit({ type: "potion_splash", by: p.owner?.id ?? null, potion: p.potion, x, z });
  }

  applyPotion(p, f) {
    const b = this.bot;
    if (p.potion === "harming") {
      const amount = Math.floor(f * WITCH_POTIONS.harming.damage + 0.5);
      if (amount > 0) this.hurtBot(amount, p.owner, "magic");
      return;
    }
    const dur = Math.floor(f * WITCH_POTIONS[p.potion].duration + 0.5);
    if (dur > 20) {
      b.effects[p.potion] = Math.max(b.effects[p.potion], dur);
      this.emit({ type: "bot_effect", effect: p.potion, ticks: dur, by: p.owner?.id ?? null });
    }
  }

  /** Случайный телепорт эндермена (уклонение от стрелы, вода): до 64 попыток в квадрате ±32. */
  teleportRandom(m, reason) {
    for (let k = 0; k < 64; k++) {
      const x = m.x + this.rng.range(-32, 32);
      const z = m.z + this.rng.range(-32, 32);
      const j = this.grid.cellAt(x, z);
      if (j >= 0 && this.grid.standable(j) && this.grid.liquid[j] === 0) {
        m.x = Math.floor(x) + 0.5;
        m.z = Math.floor(z) + 0.5;
        m.y = 0;
        m.climbing = false;
        this.emit({ type: "teleport", id: m.id, reason });
        return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------------ способности Директора

  /**
   * Способность моба по приказу Директора (плагин): tower — блок под себя; place — блок в соседнюю клетку
   * (в жидкость — засыпает её); break — сломать верхний блок соседнего столба, если он в досягаемости
   * (уровень блока от ног − 1 до ног + 2); teleport — эндермен на свободную сухую клетку не дальше 32.
   * Время честное: PLACE_TICKS и COBBLE_BREAK_TICKS на блок, перезарядка телепорта 40 тиков.
   */
  mobAbility(m, a) {
    const g = this.grid;
    const roles = MOBS[m.kind].roles;
    if (a.type === "teleport") {
      if (!roles.includes("teleport") || m.teleportCd > 0) return false;
      const j = a.cell;
      if (j < 0 || !g.standable(j) || g.liquid[j]) return false;
      const x = (j % g.w) + 0.5;
      const z = Math.floor(j / g.w) + 0.5;
      if (Math.hypot(x - m.x, z - m.z) > 32 || this.blockedByBot(m, x, z)) return false;
      m.x = x;
      m.z = z;
      m.y = 0;
      m.teleportCd = 40;
      this.count("teleport");
      this.emit({ type: "teleport", id: m.id, reason: "order" });
      return true;
    }
    const need = a.type === "break" ? COBBLE_BREAK_TICKS : PLACE_TICKS;
    const role = a.type === "break" ? "breach" : a.type === "tower" ? "tower" : "bridge";
    if (!roles.includes(role)) return false;
    const here = g.cellAt(m.x, m.z);
    const target = a.type === "tower" ? here : a.cell;
    if (target < 0) return false;
    if (a.type === "tower") {
      if (g.h[target] >= 4 || g.liquid[target] || (this.bot.alive && g.cellAt(this.bot.x, this.bot.z) === target)) return false;
    } else {
      const tx = (target % g.w) + 0.5;
      const tz = Math.floor(target / g.w) + 0.5;
      if (target === here || Math.max(Math.abs(tx - m.x), Math.abs(tz - m.z)) > 1.6) return false;
      if (a.type === "break") {
        if (g.breakable(target) <= 0) return false;
        const level = g.h[target] - 1;
        if (level > m.y + 2 || level < m.y - 1) return false;
      } else {
        if (!g.liquid[target] && g.h[target] !== 0) return false;
        if (this.mobs.some((o) => o.alive && o !== m && g.cellAt(o.x, o.z) === target)) return false;
        if (this.bot.alive && g.cellAt(this.bot.x, this.bot.z) === target) return false;
      }
    }
    if (!m.ability || m.ability.type !== a.type || m.ability.cell !== target) m.ability = { type: a.type, cell: target, t: 0 };
    m.ability.t++;
    if (m.ability.t < need) return true;
    m.ability = null;
    if (a.type === "break") {
      g.breakBlock(target);
      this.count("break");
      this.emit({ type: "block_broken", by: m.id, cell: target });
      if (this.bot.alive) this.settle(this.bot, null);
    } else if (a.type === "tower") {
      g.placeBlock(target);
      m.y = g.h[target];
      this.count("tower");
      this.emit({ type: "block_placed", by: m.id, cell: target, tower: true });
    } else {
      g.placeBlock(target);
      this.count("bridge");
      this.emit({ type: "block_placed", by: m.id, cell: target });
    }
    return true;
  }

  count(name) {
    this.mobStats.abilityUses[name] = (this.mobStats.abilityUses[name] ?? 0) + 1;
  }

  // ------------------------------------------------------------------ шаг мира

  /**
   * Тик мира. Приказы мобам — от Директора, действие бота — от политики бота (sim/bot.js).
   * @param {Map<number, object>} orders {dir: {x, z}|null, speedMul, attack, shoot, explode, ability}
   * @param {object} act действие бота
   */
  step(orders, act) {
    this.tick++;
    this.events = [];
    this.noises = [];
    const b = this.bot;
    if (b.alive) this.stepEffects();
    if (b.alive) this.stepBot(act ?? {});
    const g = this.grid;
    for (const m of this.mobs) {
      if (!m.alive) continue;
      if (m.attackCd > 0) m.attackCd--;
      if (m.rangedCd > 0) m.rangedCd--;
      if (m.teleportCd > 0) m.teleportCd--;
      const spec = MOBS[m.kind];
      const cell = g.cellAt(m.x, m.z);
      if (spec.waterHurts && cell >= 0 && g.liquid[cell] === WATER) {
        this.hurtMob(m, 1, false, "magic");
        if (m.alive) this.teleportRandom(m, "water");
      }
      if (cell >= 0 && g.liquid[cell] === LAVA) this.hurtMob(m, 4, false, "magic");
      if (!m.alive) continue;
      const o = orders.get(m.id);
      m.vx = 0;
      m.vz = 0;
      if (!o) {
        if (spec.explosive) this.mobExplode(m, false);
        if (m.alive && spec.climber && m.climbing) this.settle(m, m);
        continue;
      }
      let busy = false;
      if (o.ability) busy = this.mobAbility(m, o.ability) && o.ability.type !== "teleport";
      else m.ability = null;
      if (spec.explosive) busy = this.mobExplode(m, !!o.explode) || busy;
      if (!m.alive) continue;
      const x0 = m.x;
      const z0 = m.z;
      let moved = false;
      if (!busy && o.dir && o.speedMul > 0 && !o.telegraph) {
        const drawing = m.drawT > 0;
        this.moveEntity(m, o.dir.x, o.dir.z, mobSpeed(m.kind, o.speedMul >= 0.99) * Math.min(1, o.speedMul) * (drawing ? 0.5 : 1), m);
        m.facing = Math.atan2(o.dir.z, o.dir.x);
        moved = true;
      } else if (spec.climber && m.climbing) this.settle(m, m);
      if (o.look != null && Number.isFinite(o.look)) m.facing = o.look;
      m.vx = m.x - x0;
      m.vz = m.z - z0;
      // предупреждение: стоять и рычать TELEGRAPH.min тиков — потом окно на один удар
      if (o.telegraph && !moved) {
        if (++m.windup === 1) {
          this.mobStats.telegraphs++;
          this.emit({ type: "telegraph", id: m.id });
        }
        if (m.windup >= TELEGRAPH.min) m.armedUntil = this.tick + TELEGRAPH.window;
      } else if (this.tick > m.armedUntil) m.windup = 0;
      if (o.attack) this.mobMelee(m);
      if (o.shoot) {
        if (spec.ranged) this.mobShoot(m);
        else if (spec.potion) this.mobPotion(m);
      } else m.drawT = 0;
    }
    this.separateMobs();
    this.stepProjectiles();
    if (b.alive) this.stepHunger();
    if (this.mobs.some((m) => !m.alive)) {
      for (const m of this.mobs) if (!m.alive) this.byId.delete(m.id);
      this.mobs = this.mobs.filter((m) => m.alive);
    }
  }

  /** Эффекты зелий: яд — 1 урон магией каждые 25 тиков, не ниже 1 HP. */
  stepEffects() {
    const b = this.bot;
    const e = b.effects;
    if (e.poison > 0) {
      if (e.poison % WITCH_POTIONS.poison.interval === 0 && b.hp > 1) {
        const dmg = Math.min(1, b.hp - 1);
        b.stats.poisonDamage += dmg;
        this.hurtBot(dmg, null, "magic");
      }
      e.poison--;
    }
    if (e.slowness > 0) e.slowness--;
    if (e.weakness > 0) e.weakness--;
    // Голод (MobEffects.HUNGER I): истощение 0.005 за тик
    if (e.hunger > 0) {
      b.exhaustion += FOODS.rotten_flesh.hunger.exhaustion;
      e.hunger--;
    }
  }

  /** Действие бота: еда, щит, лук, меч, блоки, движение. */
  stepBot(a) {
    const b = this.bot;
    const g = this.grid;
    if (b.attackCd > 0) b.attackCd--;
    if (b.placeCd > 0) b.placeCd--;
    if (b.shieldDisabledUntil > this.tick) {
      b.blocking = false;
      b.blockT = 0;
    }
    if (a.facing != null) b.facing = a.facing;
    if (a.eat && b.steaks > 0 && b.food < 20) {
      b.blocking = false;
      b.drawT = 0;
      b.eatT++;
      if (b.eatT >= BOT.eatTicks) {
        b.eatT = 0;
        b.steaks--;
        const f = FOODS[b.foodKind] ?? FOODS.steak;
        b.food = Math.min(20, b.food + f.food);
        b.saturation = Math.min(b.food, b.saturation + f.saturation);
        if (f.hunger && this.rng.chance(f.hunger.chance)) b.effects.hunger = Math.max(b.effects.hunger, f.hunger.ticks);
        b.stats.steaksEaten++;
      }
    } else b.eatT = 0;
    const canShield = b.hasShield && b.shieldDisabledUntil <= this.tick && b.eatT === 0;
    if (a.block && canShield) {
      b.blocking = true;
      b.blockT++;
    } else {
      b.blocking = false;
      b.blockT = 0;
    }
    // лук: натяжение и выпуск по направлению прицела политики (разброс 1.0, как у игрока)
    if (a.draw && b.arrows > 0 && b.eatT === 0 && !b.blocking) {
      b.drawT++;
      if (a.release && a.aim) {
        const f = b.drawT / 20;
        const power = Math.min(1, (f * f + 2 * f) / 3);
        if (power >= 0.1) {
          this.launch(b, b.x, b.y + BOT.eye - 0.1, b.z, a.aim.x, a.aim.y, a.aim.z, BOT.arrowSpeed * power, 1, { kind: "arrow", base: BOT.arrowBase, crit: power >= 1 });
          b.arrows--;
          b.stats.arrowsShot++;
          this.noise(b.x, b.z, 12, "bow", b.y);
        }
        b.drawT = 0;
      }
    } else b.drawT = 0;
    // меч: от глаз до ближайшей точки хитбокса моба не дальше 3, моб виден
    if (a.attack != null && b.attackCd === 0 && b.eatT === 0 && !b.blocking && b.drawT === 0) {
      const m = this.byId.get(a.attack);
      if (m && m.alive && this.inSwordReach(m)) {
        b.attackCd = BOT.swordCooldown;
        b.exhaustion += 0.1;
        const dmg = Math.max(0, BOT.swordDamage + (b.effects.weakness > 0 ? WITCH_POTIONS.weakness.meleeBonus : 0));
        this.hurtMob(m, dmg, true, "melee");
        if (m.alive) {
          const d = Math.hypot(m.x - b.x, m.z - b.z) || 1;
          this.push(m, (m.x - b.x) / d, (m.z - b.z) / d, BOT.swordKnockback, m);
        }
        this.noise(b.x, b.z, 8, "melee", b.y);
      }
    }
    // блоки: столб (прыжок и блок под себя) или блок в соседнюю клетку
    if (a.pillar && b.blocks > 0) {
      b.pillarT++;
      if (b.pillarT >= BOT.pillarStepTicks) {
        b.pillarT = 0;
        b.exhaustion += 0.05;
        const i = g.cellAt(b.x, b.z);
        const occupied = this.mobs.some((m) => m.alive && g.cellAt(m.x, m.z) === i && m.y <= b.y + 1);
        if (!occupied && !g.liquid[i] && g.placeBlock(i)) {
          b.blocks--;
          b.stats.blocksPlaced++;
          b.y = g.h[i];
          this.noise(b.x, b.z, 10, "place", b.y);
          this.emit({ type: "bot_placed", cell: i });
        }
      }
    } else b.pillarT = 0;
    if (a.place != null && b.blocks > 0 && b.placeCd === 0) {
      const j = a.place;
      const occupied = this.mobs.some((m) => m.alive && g.cellAt(m.x, m.z) === j) || g.cellAt(b.x, b.z) === j;
      if (!occupied && g.placeBlock(j)) {
        b.blocks--;
        b.placeCd = BOT.placeCooldown;
        b.stats.blocksPlaced++;
        this.noise(b.x, b.z, 10, "place", b.y);
        this.emit({ type: "bot_placed", cell: j });
      }
    }
    const x0 = b.x;
    const z0 = b.z;
    b.sprinting = false;
    b.sneaking = !!a.sneak;
    if (a.move && !a.pillar) {
      const slow = b.eatT > 0 || b.drawT > 0 || b.blocking;
      b.sprinting = !!a.sprint && !slow && !b.sneaking && b.food > 6;
      let speed = slow ? PLAYER_SPEED.usingItem : b.sprinting ? PLAYER_SPEED.sprint : PLAYER_SPEED.walk;
      // подкрадывание: ввод × 0.3 поверх всего остального (с предметом в руке — 0.2 × 0.3)
      if (b.sneaking) speed *= PLAYER_SPEED.sneak / PLAYER_SPEED.walk;
      if (b.effects.slowness > 0) speed *= WITCH_POTIONS.slowness.speedMul;
      this.moveBot(a.move.x, a.move.z, speed);
    } else this.settle(b, null);
    b.vx = b.x - x0;
    b.vz = b.z - z0;
    const dist = Math.hypot(b.vx, b.vz);
    if (b.sprinting) {
      b.exhaustion += 0.1 * dist;
      this.noise(b.x, b.z, 8, "sprint", b.y);
    } else if (dist > 0.05 && !b.sneaking) this.noise(b.x, b.z, 4, "step", b.y); // крадущийся шагает беззвучно
    b.light = g.lightAt(b.x, b.z);
  }

  /** Шаг бота: ступень 1 блок, вода (×0.45), мобы — препятствия (кроме тех, с кем уже пересёкся). */
  moveBot(dx, dz, speed) {
    const b = this.bot;
    const g = this.grid;
    const blocked = (tx, tz) => {
      for (const m of this.mobs) {
        if (!m.alive) continue;
        const r = (MOBS[m.kind].width + BOT.width) / 2;
        if (Math.abs(m.x - tx) >= r || Math.abs(m.z - tz) >= r) continue;
        if (m.y >= b.y + BOT.height || b.y >= m.y + MOBS[m.kind].height) continue;
        if (Math.hypot(m.x - tx, m.z - tz) < Math.hypot(m.x - b.x, m.z - b.z)) return true;
      }
      return false;
    };
    const cur = g.cellAt(b.x, b.z);
    let sp = speed;
    if (cur >= 0 && g.liquid[cur] === WATER && b.y <= 0) sp *= WATER_SPEED.player;
    const tryMove = (tx, tz) => {
      if (blocked(tx, tz)) return false;
      const j = g.cellAt(tx, tz);
      if (j < 0) return false;
      if (j !== cur) {
        if (!this.passable(j, null)) return false;
        if (g.h[j] - b.y > 1.01) return false;
        if (g.h[j] > b.y) b.y = g.h[j];
      }
      b.x = tx;
      b.z = tz;
      return true;
    };
    const nx = b.x + dx * sp;
    const nz = b.z + dz * sp;
    if (!tryMove(nx, nz) && !tryMove(nx, b.z)) tryMove(b.x, nz);
    this.settle(b, null);
  }

  /** Досягаемость меча: от глаз бота до ближайшей точки хитбокса моба не дальше 3 блоков, моб виден. */
  inSwordReach(m) {
    const b = this.bot;
    const spec = MOBS[m.kind];
    const hw = spec.width / 2;
    const ey = b.y + BOT.eye;
    const px = Math.max(m.x - hw, Math.min(b.x, m.x + hw));
    const py = Math.max(m.y, Math.min(ey, m.y + spec.height));
    const pz = Math.max(m.z - hw, Math.min(b.z, m.z + hw));
    if (Math.hypot(px - b.x, py - ey, pz - b.z) > BOT.reach) return false;
    return this.grid.los(b.x, ey, b.z, m.x, m.y + spec.height * 0.5, m.z) || this.grid.los(b.x, ey, b.z, m.x, m.y + eyeHeight(m.kind), m.z);
  }

  /**
   * Голод и регенерация (FoodData.tick): истощение > 4 → −1 насыщения (или еды); при полной еде и насыщении —
   * лечение насыщение/6 (до 1) каждые 10 тиков; при еде ≥ 18 — 1 HP каждые 80 тиков; при пустой еде — урон.
   */
  stepHunger() {
    const b = this.bot;
    if (b.exhaustion > 4) {
      b.exhaustion -= 4;
      if (b.saturation > 0) b.saturation = Math.max(0, b.saturation - 1);
      else b.food = Math.max(0, b.food - 1);
    }
    const hurt = b.hp < BOT.hp;
    if (b.saturation > 0 && hurt && b.food >= 20) {
      if (++b.foodTimer >= 10) {
        const f = Math.min(b.saturation, 6);
        b.hp = Math.min(BOT.hp, b.hp + f / 6);
        b.exhaustion += f;
        b.foodTimer = 0;
      }
    } else if (b.food >= 18 && hurt) {
      if (++b.foodTimer >= 80) {
        b.hp = Math.min(BOT.hp, b.hp + 1);
        b.exhaustion += 6;
        b.foodTimer = 0;
      }
    } else if (b.food <= 0) {
      if (++b.foodTimer >= 80) {
        if (b.hp > 1) this.hurtBot(1, null, "magic");
        b.foodTimer = 0;
      }
    } else b.foodTimer = 0;
  }

  /** Сводка тика для Директора: свои мобы, шумы и события; бот — только для органов чувств и подсказок. */
  view() {
    return { tick: this.tick, bot: this.bot, mobs: this.mobs, noises: this.noises, events: this.events, grid: this.grid };
  }
}

/**
 * Пересечение отрезка (x0,y0,z0)→(x1,y1,z1) с вертикальным цилиндром: центр (cx, cz), радиус r,
 * высота от cy до cy + h (с запасом 0.3, как у расширенного хитбокса). Возвращает t ∈ [0, 1] входа или null.
 */
export function segmentCylinder(x0, y0, z0, x1, y1, z1, cx, cy, cz, r, h) {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const fx = x0 - cx;
  const fz = z0 - cz;
  const a = dx * dx + dz * dz;
  const bq = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  let tIn;
  let tOut;
  if (a < 1e-12) {
    if (c > 0) return null;
    tIn = 0;
    tOut = 1;
  } else {
    const disc = bq * bq - 4 * a * c;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    tIn = Math.max(0, (-bq - s) / (2 * a));
    tOut = Math.min(1, (-bq + s) / (2 * a));
    if (tOut < 0 || tIn > 1 || tIn > tOut) return null;
  }
  const lo = cy - 0.3;
  const hi = cy + h + 0.3;
  const dy = y1 - y0;
  let a0 = tIn;
  let a1 = tOut;
  if (Math.abs(dy) < 1e-12) {
    if (y0 < lo || y0 > hi) return null;
  } else {
    let s0 = (lo - y0) / dy;
    let s1 = (hi - y0) / dy;
    if (s0 > s1) [s0, s1] = [s1, s0];
    a0 = Math.max(a0, s0);
    a1 = Math.min(a1, s1);
    if (a0 > a1) return null;
  }
  return a0;
}
