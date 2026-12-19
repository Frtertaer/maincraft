/**
 * Характеристики мобов Java Edition 1.21 (сложность Normal) и формулы боя для ИИ-Директора и симулятора.
 *
 * Скорость по земле. Mob.setSpeed(s) задаёт и атрибут скорости, и ввод zza = s (s = атрибут × модификатор цели).
 * LivingEntity.travel даёт ускорение s·min(1, s)·0.216/трение³. При трении блока 0.6 затухание 0.546 за тик,
 * установившийся шаг d = a / (1 − 0.546). Зомби (0.23) — 2.33 блока/с; игрок (0.1, ввод 0.98) — 4.317 блока/с,
 * как в игре.
 *
 * Урон и защита — формулы CombatRules.getDamageAfterAbsorb, взрыв — Explosion (мощность 3, урон
 * ((i² + i)/2)·7·2P + 1 при i = (1 − d/2P)·видимость). Цифры урона и интервалов — из целей ИИ мобов
 * (MeleeAttackGoal 20 тиков, RangedBowAttackGoal 40 на Normal, CrossbowAttackGoal, RangedAttackGoal ведьмы
 * 60 тиков, SwellGoal 30 тиков).
 */

/** Установившаяся скорость моба по земле, блоков за тик. */
export function groundSpeed(attr, modifier = 1) {
  const s = attr * modifier;
  return (s * Math.min(1, s)) / (1 - 0.546);
}

export const PLAYER_SPEED = Object.freeze({
  walk: (0.1 * 0.98) / (1 - 0.546),
  sprint: (0.13 * 0.98) / (1 - 0.546),
  usingItem: (0.1 * 0.98 * 0.2) / (1 - 0.546),
  /** Подкрадывание: ввод × 0.3 (атрибут sneaking_speed), 1.3 блока/с; с предметом в руке — ещё × 0.2. */
  sneak: (0.1 * 0.98 * 0.3) / (1 - 0.546),
});

/**
 * Виды мобов. speedAttr — атрибут movement_speed, chase — модификатор цели атаки; reach — горизонтальная
 * досягаемость центр-центр (ширина/2 + 0.828 + 0.3 у игрока); ranged — дальний бой; cost — цена в бюджете
 * Директора; roles — что моб умеет в контрмерах.
 */
export const MOBS = Object.freeze({
  zombie: { hp: 20, armor: 2, speedAttr: 0.23, chase: 1, height: 1.95, width: 0.6, melee: 3, meleeInterval: 20, cost: 1, roles: ["melee", "tower", "bridge", "breach"] },
  husk: { hp: 20, armor: 2, speedAttr: 0.23, chase: 1, height: 1.95, width: 0.6, melee: 3, meleeInterval: 20, cost: 1, roles: ["melee", "tower", "bridge", "breach"] },
  drowned: { hp: 20, armor: 2, speedAttr: 0.23, chase: 1, height: 1.95, width: 0.6, melee: 3, meleeInterval: 20, cost: 1.5, swimmer: true, roles: ["melee", "swim"] },
  skeleton: {
    hp: 20,
    armor: 0,
    speedAttr: 0.25,
    chase: 1,
    height: 1.99,
    width: 0.6,
    melee: 0,
    cost: 1.5,
    ranged: { range: 15, interval: 40, draw: 20, speed: 1.6, inaccuracy: 6, keepAway: 6 },
    roles: ["ranged"],
  },
  spider: { hp: 16, armor: 0, speedAttr: 0.3, chase: 1, height: 0.9, width: 1.4, melee: 2, meleeInterval: 20, cost: 1.5, climber: true, roles: ["melee", "climb", "fast"] },
  creeper: { hp: 20, armor: 0, speedAttr: 0.25, chase: 1, height: 1.7, width: 0.6, melee: 0, cost: 2.5, explosive: { power: 3, fuse: 30, start: 3, cancel: 7 }, roles: ["breach_explode"] },
  vindicator: { hp: 24, armor: 0, speedAttr: 0.35, chase: 1, height: 1.95, width: 0.6, melee: 13, meleeInterval: 20, cost: 3, axe: true, roles: ["melee", "fast", "axe", "breach"] },
  pillager: {
    hp: 24,
    armor: 0,
    speedAttr: 0.35,
    chase: 1,
    height: 1.95,
    width: 0.6,
    melee: 0,
    cost: 2,
    ranged: { range: 16, interval: 30, draw: 25, speed: 1.6, inaccuracy: 6, keepAway: 5, crit: true },
    roles: ["ranged"],
  },
  witch: {
    hp: 26,
    armor: 0,
    speedAttr: 0.25,
    chase: 1,
    height: 1.95,
    width: 0.6,
    melee: 0,
    cost: 2.5,
    potion: { range: 10, interval: 60, speed: 0.75, inaccuracy: 8, radius: 4 },
    roles: ["ranged"],
  },
  enderman: {
    hp: 40,
    armor: 0,
    speedAttr: 0.3,
    angryAttr: 0.45,
    chase: 1,
    height: 2.9,
    width: 0.6,
    melee: 7,
    meleeInterval: 20,
    cost: 3,
    teleporter: true,
    arrowImmune: true,
    waterHurts: true,
    roles: ["melee", "teleport", "fast"],
  },
});

/** Дальность обнаружения цели (атрибут follow_range). */
export const FOLLOW_RANGE = Object.freeze({
  zombie: 35,
  husk: 35,
  drowned: 35,
  skeleton: 16,
  spider: 16,
  creeper: 16,
  vindicator: 12,
  pillager: 32,
  witch: 16,
  enderman: 64,
});

/** Высота глаз: 0.85 высоты хитбокса (EntityDimensions.eyeHeight по умолчанию). */
export const eyeHeight = (kind) => MOBS[kind].height * 0.85;

/**
 * Скорость в воде относительно суши. Не-пловцы получают ускорение 0.02·ввод при сопротивлении воды 0.8,
 * поэтому зомби в воде почти стоит (около четверти скорости на суше). Утопленник плывёт, игрок — около 0.45.
 */
export const WATER_SPEED = Object.freeze({ walker: 0.25, swimmer: 1, player: 0.45 });

/**
 * Стрела моба (AbstractSkeleton.performRangedAttack, 1.21): скорость 1.6, базовый урон
 * 2 + triangle(0.11 · сложность, 0.57425); урон при попадании ceil(|v| · база). Прицел без упреждения,
 * с поправкой вверх 0.2 на блок горизонтали. Арбалет разбойника стреляет критической стрелой.
 */
export const MOB_ARROW = Object.freeze({ speed: 1.6, baseMode: 2 + 0.11 * 2, baseSpread: 0.57425, lift: 0.2 });
/** Полёт стрел и зелий: гравитация и сопротивление воздуха за тик. */
export const ARROW_PHYSICS = Object.freeze({ gravity: 0.05, drag: 0.99, spread: 0.0172275 });

/**
 * Зелья ведьмы (Witch.performRangedAttack): замедление, если цель дальше 8 и не замедлена; яд, если у цели
 * от 8 здоровья и она не отравлена; слабость вблизи (≤ 3, шанс 0.25); иначе урон. Длительность взрывного зелья —
 * 3/4 обычного, с поправкой на удалённость 1 − d/4 (радиус 4).
 */
export const WITCH_POTIONS = Object.freeze({
  slowness: { duration: 1350, speedMul: 0.85 },
  poison: { duration: 675, interval: 25 },
  weakness: { duration: 1350, meleeBonus: -4 },
  harming: { damage: 6 },
});

/** Скорость моба по земле в блоках за тик (эндермен в погоне — с бонусом злости). */
export function mobSpeed(kind, chasing = true) {
  const m = MOBS[kind];
  const attr = chasing && m.angryAttr ? m.angryAttr : m.speedAttr;
  return groundSpeed(attr, m.chase);
}

/** Горизонтальная досягаемость ближней атаки (центр-центр): ширина/2 + 0.828 (AttackBoundingBox) + 0.3. */
export function meleeReach(kind) {
  return MOBS[kind].width / 2 + Math.sqrt(2.04) - 0.6 + 0.3;
}

/** Урон после брони: CombatRules.getDamageAfterAbsorb. */
export function afterArmor(damage, armor, toughness = 0) {
  const t = 2 + toughness / 4;
  const eff = Math.min(20, Math.max(armor / 5, armor - damage / t));
  return damage * (1 - eff / 25);
}

/** Урон взрыва по сущности на расстоянии dist (Normal), видимость 0..1. */
export function explosionDamage(power, dist, exposure = 1) {
  const r = 2 * power;
  if (dist >= r) return 0;
  const i = (1 - dist / r) * exposure;
  return ((i * i + i) / 2) * 7 * r + 1;
}

/** Время ломания блока, тиков: верный инструмент hardness·1.5/скорость, иначе hardness·5 (секунды × 20). */
export function breakTicks(hardness, toolSpeed = 1, correctTool = false) {
  const sec = correctTool ? (hardness * 1.5) / toolSpeed : hardness * 5;
  return Math.ceil(sec * 20);
}

/** Булыжник киркой из камня (зомби с киркой от плагина Директора). */
export const COBBLE_BREAK_TICKS = breakTicks(2, 4, true);
/** Установка блока мобом (способность плагина): тиков на блок. */
export const PLACE_TICKS = 20;
/** Отключение щита топором: 100 тиков; шанс у моба 0.25 (Mob.maybeDisableShield). */
export const SHIELD_DISABLE = Object.freeze({ ticks: 100, mobChance: 0.25 });
/** Щит действует через 5 тиков после поднятия (Player.isBlocking). */
export const SHIELD_DELAY = 5;
