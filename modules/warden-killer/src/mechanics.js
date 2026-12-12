/**
 * Механика Minecraft Java 1.21.1, нужная для боя с Варденом.
 *
 * Источник каждого числа — байткод сервера Paper 1.21.1 build 133 (маппинги Mojang) и ванильные
 * данные из того же jar (теги, типы урона, зачарования). Как получено: paperclip с
 * -Dpaperclip.patchonly=true → versions/1.21.1/paper-1.21.1.jar → javap -c -p -constants.
 * Подробная таблица с классами и методами: docs/WARDEN_MECHANICS.md.
 *
 * Время — в тиках (20 тиков = 1 с), расстояния — в блоках.
 */

export const TPS = 20;

export const WARDEN = Object.freeze({
  // Warden.createAttributes()
  maxHealth: 500,
  movementSpeed: 0.3,
  knockbackResistance: 1.0,
  attackKnockback: 1.5,
  attackDamage: 30,
  // EntityType.WARDEN: sized(0.9, 2.9); глаза 0.85 × высоты (стандарт EntityDimensions)
  width: 0.9,
  height: 2.9,
  eyeHeight: 2.9 * 0.85,
  stepHeight: 0.6, // атрибут step_height по умолчанию: на блок Варден запрыгивает
  // WardenAi
  speedIdle: 0.5,
  speedInvestigate: 0.7,
  speedFight: 1.2,
  meleeCooldown: 18,
  emergeTicks: 134, // ceil(133.6)
  roarTicks: 84,
  sniffTicks: 84, // ceil(83.2)
  digTicks: 100,
  digCooldown: 1200, // без прироста гнева 60 с → закапывается
  disturbanceExpiry: 100,
  // TryToSniff: UniformInt.of(100, 200)
  sniffCooldownMin: 100,
  sniffCooldownMax: 200,
  // Sniffing: гнев от нюха, если цель ближе 6 по горизонтали и 20 по вертикали
  sniffRangeXZ: 6,
  sniffRangeY: 20,
  // Warden
  vibrationCooldown: 40,
  boomCooldownOnTarget: 200, // TIME_TO_USE_MELEE_UNTIL_SONIC_BOOM, setAttackTarget → SonicBoom.setCooldown(200)
  darknessInterval: 120,
  darknessRadius: 20,
  darknessDuration: 260,
  angerTickDelay: 20, // AngerManagement.tick раз в 20 тиков, −1
  angerDecrease: 1,
  defaultAnger: 35,
  projectileAnger: 10,
  onHurtAngerBoost: 20, // hurt → +(ANGRY.min + 20) = +100
  recentProjectileTicks: 100,
  projectileAngerDistance: 30,
  touchCooldown: 20,
  listenerRadius: 16, // Warden$VibrationUser.GAME_EVENT_LISTENER_RANGE
  maxAnger: 150,
  angerAgitated: 40,
  angerAngry: 80,
  roarAngerIncrease: 20,
  // Warden.hurt: цель ставится сразу, если её нет и (source.isDirect() — ближний удар, causing == direct)
  // или атакующий ближе 5 блоков (closerThan(e, 5): 3D, строго меньше). Стрела и снежок не прямые:
  // издалека дают только +100 гнева → рёв 84 тика → setAttackTarget.
  directHitTargetRange: 5,
  chestHeight: 1.6, // EntityAttachment.WARDEN_CHEST: источник луча Sonic Boom
  followRange: 16, // атрибут не переопределён: Mob.createMobAttributes() → 16
  maxVisitedNodes: 256, // PathNavigation: floor(FOLLOW_RANGE × 16)
  pathRegionOffset: 8, // MoveToTargetSink → createPath(pos, 0) → регион followRange + 8
  repathDistanceSq: 4, // MoveToTargetSink: пересчёт пути, если цель сместилась > 2 блоков
  sensorRadius: 24, // WardenEntitySensor: NEAREST_ATTACKABLE в боксе ±24 (без проверки видимости)
  strollRadiusXZ: 10, // RandomStroll.stroll(0.5) → LandRandomPos.getPos(mob, 10, 7)
  strollRadiusY: 7,
  idleWaitMin: 30, // DoNothing(30, 60)
  idleWaitMax: 60,
  meleeKnockback: 0.75, // doHurtTarget: knockback(attackKnockback × 0.5)
  hurtKnockback: 0.4, // LivingEntity.hurt: knockback(0.4) от атакующего
});

export const SONIC_BOOM = Object.freeze({
  // SonicBoom
  rangeXZ: 15, // closerThan(target, 15, 20): строго меньше
  rangeY: 20,
  durationTicks: 60, // ceil(60.0): вся анимация
  damageTick: 34, // ceil(34.0): урон и звук, с повторной проверкой дальности
  cooldown: 40, // после завершения
  meleeResetCooldown: 40, // MeleeAttack → SonicBoom.setCooldown(40)
  baseDamage: 10, // damage_type sonic_boom: scaling "always"
  knockbackHorizontal: 2.5,
  knockbackVertical: 0.5,
  // теги: bypasses_armor, bypasses_enchantments, bypasses_shield (через #bypasses_armor);
  // НЕ входит в bypasses_resistance — Сопротивление урон снижает.
  bypassesArmor: true,
  bypassesEnchantments: true,
  bypassesShield: true,
  bypassesResistance: false,
  clientEventCharge: 62, // broadcastEntityEvent(62) в начале заряда: клиент видит заряд
});

export const SHRIEKER = Object.freeze({
  // SculkShriekerBlockEntity
  spawnAttempts: 20,
  spawnRangeXZ: 5,
  spawnRangeY: 6,
  shriekTicks: 90,
  warningsToSummon: 4,
});

export const PLAYER = Object.freeze({
  arrowSpawnBelowEye: 0.1, // Projectile.shootFromRotation: getEyeY() − 0.1
  width: 0.6,
  height: 1.8,
  eyeHeight: 1.62,
  crouchHeight: 1.5,
  crouchEyeHeight: 1.27,
  maxHealth: 20,
  movementSpeed: 0.1,
  sprintMultiplier: 1.3,
  sneakingSpeed: 0.3, // атрибут player.sneaking_speed
  usingItemMultiplier: 0.2,
  stepHeight: 0.6,
  jumpVelocity: 0.42,
  sprintJumpBoost: 0.2,
  gravity: 0.08,
  verticalDrag: 0.98,
  airDrag: 0.91,
  groundFriction: 0.6, // обычные блоки
  airAcceleration: 0.02,
  sprintAirAcceleration: 0.026,
  inputMagnitude: 0.98,
  blockReach: 4.5,
  placeCooldown: 4, // rightClickDelay
  breakDelay: 5, // destroyDelay между блоками
  invulnerableTicks: 20, // окно сравнения урона — последние 10 тиков
});

export const MOB_MELEE = Object.freeze({
  // Mob.DEFAULT_ATTACK_REACH = sqrt(2.04) − 0.6; getAttackBoundingBox().inflate(reach, 0, reach)
  attackReach: Math.sqrt(2.04) - 0.6,
  requiresLineOfSight: true, // MeleeAttack: цель в NEAREST_VISIBLE_LIVING_ENTITIES
});

export const ARROW = Object.freeze({
  baseDamage: 2.0, // AbstractArrow.ARROW_BASE_DAMAGE
  gravity: 0.05,
  drag: 0.99,
  inaccuracy: 1.0, // BowItem: shoot(..., power * 3.0, 1.0)
  spread: 0.0172275, // Projectile.getMovementToShoot: triangle(0, 0.0172275 * inaccuracy)
  maxSpeed: 3.0,
  hitboxInflate: 0.3,
  // power.json 1.21.1: damage add linear(base 0.5, per_level_above_first 0.5) → +0.5 × уровень
  powerPerLevel: 0.5,
});

export const SNOWBALL = Object.freeze({
  gravity: 0.03,
  drag: 0.99,
  speed: 1.5,
  inaccuracy: 1.0,
});

export const BOW = Object.freeze({
  maxDrawTicks: 20, // BowItem.MAX_DRAW_DURATION
  minPower: 0.1,
});

/** BowItem.getPowerForTime: f = t/20; (f² + 2f)/3, не больше 1. */
export function bowPower(drawTicks) {
  const f = drawTicks / 20;
  return Math.min(1, (f * f + 2 * f) / 3);
}

/** Урон стрелы: ceil(|v| × (2 + 0.5·Power)); крит (полная натяжка) + nextInt(dmg/2 + 2). */
export function arrowDamage(speed, powerLevel, crit, rng) {
  const base = ARROW.baseDamage + ARROW.powerPerLevel * powerLevel;
  let dmg = Math.ceil(Math.max(0, speed * base));
  if (crit) dmg += rng.int(0, Math.floor(dmg / 2) + 1); // nextInt(n) → [0, n−1]
  return dmg;
}

export const DIFFICULTY = Object.freeze({ easy: 1, normal: 2, hard: 3 });

/** Масштаб урона по сложности (Player.hurt для scaling when_caused_by_living_non_player и always). */
export function scaleByDifficulty(amount, difficulty) {
  if (difficulty === "easy") return Math.min(amount / 2 + 1, amount);
  if (difficulty === "hard") return (amount * 3) / 2;
  return amount;
}

/** CombatRules.getDamageAfterAbsorb (1.21): броня и прочность. */
export function damageAfterArmor(damage, armor, toughness) {
  const f = 2 + toughness / 4;
  const f1 = Math.min(20, Math.max(armor * 0.2, armor - damage / f));
  return damage * (1 - f1 / 25);
}

/** CombatRules.getDamageAfterMagicAbsorb: очки защиты зачарований (EPF), не больше 20 → до 80%. */
export function damageAfterEnchantments(damage, epf) {
  return damage * (1 - Math.min(20, Math.max(0, epf)) / 25);
}

/** Эффект Сопротивления: −20% за уровень (amplifier + 1). */
export function damageAfterResistance(damage, resistanceAmplifier) {
  if (resistanceAmplifier < 0) return damage;
  return Math.max(0, damage * (1 - Math.min(5, resistanceAmplifier + 1) * 0.2));
}

/** Урон от падения: ceil(дистанция − 3); тип fall обходит броню, но не Защиту (EPF L) и Невесомость (EPF 3L). */
export function fallDamage(fallDistance) {
  return Math.max(0, Math.ceil(fallDistance - 3));
}

export const ARMOR_TIERS = Object.freeze({
  // очки брони полного комплекта, прочность, сопротивление отбрасыванию
  iron: { armor: 15, toughness: 0, knockbackResistance: 0 },
  diamond: { armor: 20, toughness: 8, knockbackResistance: 0 },
  netherite: { armor: 20, toughness: 12, knockbackResistance: 0.4 },
});

export const FOOD = Object.freeze({
  // nutrition, saturation (= nutrition × modifier × 2)
  bread: { nutrition: 5, saturation: 6.0 },
  steak: { nutrition: 8, saturation: 12.8 },
  golden_carrot: { nutrition: 6, saturation: 14.4 },
  golden_apple: { nutrition: 4, saturation: 9.6, alwaysEdible: true },
  enchanted_golden_apple: { nutrition: 4, saturation: 9.6, alwaysEdible: true },
});

export const EAT_TICKS = 32;
export const DRINK_TICKS = 32;

export const HUNGER = Object.freeze({
  // FoodData
  exhaustionPerPoint: 4.0,
  fastRegenInterval: 10, // food 20 и насыщение > 0: лечит min(sat, 6)/6, расход = столько же exhaustion
  slowRegenInterval: 80, // food ≥ 18: 1 HP за 6 exhaustion
  slowRegenFood: 18,
  healExhaustion: 6.0,
  sprintPerMeter: 0.1,
  jumpExhaustion: 0.05,
  sprintJumpExhaustion: 0.2,
  damageExhaustionMob: 0.1,
});

/** Эффекты: интервал регенерации 50 >> amplifier тиков (Регенерация I — 50, II — 25). */
export function regenInterval(amplifier) {
  return Math.max(1, 50 >> amplifier);
}

export const BLOCK_HARDNESS = Object.freeze({
  deepslate: 3.0,
  cobbled_deepslate: 3.5,
  deepslate_bricks: 3.5,
  wool: 0.8,
  sculk: 0.2,
});

export const PICKAXE_SPEED = Object.freeze({ wooden: 2, stone: 4, iron: 6, diamond: 8, netherite: 9, golden: 12 }); // Tiers.*.speed

/**
 * Время ломания блока в тиках (кирка по камню): урон за тик = speed / hardness / 30 (или /100 без нужного
 * инструмента); speed += Efficiency² + 1; не на земле — ×5 медленнее.
 */
export function breakTicks(hardness, toolSpeed, efficiency, { correctTool = true, onGround = true } = {}) {
  if (hardness < 0) return Infinity;
  if (hardness === 0) return 0;
  let speed = toolSpeed;
  if (correctTool && efficiency > 0) speed += efficiency * efficiency + 1;
  if (!correctTool) speed = 1;
  if (!onGround) speed /= 5;
  const perTick = speed / hardness / (correctTool ? 30 : 100);
  return perTick >= 1 ? 0 : Math.ceil(1 / perTick);
}

/** Entity.closerThan(other, h, v): строго внутри цилиндра. */
export function closerThan(ax, ay, az, bx, by, bz, h, v) {
  const dx = bx - ax;
  const dz = bz - az;
  const dy = by - ay;
  return dx * dx + dz * dz < h * h && dy * dy < v * v;
}

/** Игровые события, которые слышит Варден (тег warden_can_listen), и что глушит подкрадывание. */
export const GAME_EVENTS = Object.freeze({
  STEP: "step",
  HIT_GROUND: "hit_ground",
  BLOCK_PLACE: "block_place",
  BLOCK_DESTROY: "block_destroy",
  PROJECTILE_SHOOT: "projectile_shoot",
  PROJECTILE_LAND: "projectile_land",
  EAT: "eat",
  DRINK: "drink",
  ENTITY_DAMAGE: "entity_damage",
  ITEM_INTERACT_FINISH: "item_interact_finish",
  EQUIP: "equip",
});

// game_event/ignore_vibrations_sneaking
export const IGNORED_WHEN_SNEAKING = new Set(["hit_ground", "projectile_shoot", "step", "swim", "item_interact_start", "item_interact_finish"]);
