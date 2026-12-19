/**
 * Оценка риска смерти бота (Система B, чистая математика, детерминированно).
 *
 * Риск — функция ожидаемого урона E за горизонт H = 3 с против запаса здоровья (здоровье + поглощение):
 *   risk = 1 − exp(−k · E / ehp), k = 1.7  (E = ehp/2 → 0.57, E = ehp → 0.82).
 * E складывается из угроз и среды, по формулам 1.21 на сложности «тяжело»:
 * - ближний бой: удары, успевающие за H (время подхода по скорости моба), урон × 1.5 (сложность) после брони;
 * - стрелы: H / интервал × вероятность попадания по дистанции, урон × 1.5 после брони;
 * - крипер: взрыв floor((i² + i)/2 · 7 · 2P + 1), i = 1 − d/2P, × 1.5, после брони — если запал успеет догореть;
 * - Варден ближе 20 блоков: удар 30 × 1.5 и звуковой удар 10 × 1.5 мимо брони;
 * - лава: 4 каждые 10 тиков после брони; горение: 1 в секунду мимо брони; падение: ceil(высота − 3) мимо брони,
 *   вода — 0, пустота — бесконечность; голод 0: 1 HP в 4 с (на «тяжело» убивает).
 * Плюс нижние пороги: голод ≤ 6 (нет бега и регенерации) — не ниже 0.15, голод 0 — не ниже 0.3, здоровье ≤ 6 при
 * враге ближе 16 — не ниже 0.45; неизбежная смерть (пустота, смертельное падение без ведра) — 0.99.
 * Уровни: safe < 0.25 ≤ caution < 0.5 ≤ danger < 0.75 ≤ critical.
 */
import { dropBelow, nearestCell, fallDamage } from "./terrain.js";

export { fallDamage };

export const GOV = Object.freeze({
  horizon: 3,
  riskK: 1.7,
  levels: Object.freeze([0.25, 0.5, 0.75]),
  lowHp: 8,
  criticalHp: 6,
  hungryFood: 6,
  eatFood: 14,
  totemRisk: 0.35,
  fallKeepHp: 8,
  fallMaxDamage: 3,
  lavaEdge: 1.5,
  creeperFlee: 6,
  creeperClose: 3.5,
  swordDamage: 6,
  attackTicks: 13,
  blockReach: 4.5,
  eyeHeight: 1.62,
  meleeReach: 1.43,
  eatClear: 6,
  probeTicks: 8,
  walkSpeed: 0.216,
  sprintSpeed: 0.28,
});

/**
 * Профили угроз: урон до сложности, интервал атаки (с), скорость (блоков/с), дальность.
 * climb — может достать сверху/снизу (паук, эндермен телепортом), reachUp — на сколько блоков выше себя бьёт,
 * height — рост (глаза на 0.85 роста: линия видимости для выстрела и раздувания крипера).
 */
export const THREATS = Object.freeze({
  zombie: { melee: 3, interval: 1, speed: 2.33, reachUp: 1.8, height: 1.95 },
  husk: { melee: 3, interval: 1, speed: 2.33, reachUp: 1.8, height: 1.95 },
  drowned: { melee: 3, interval: 1, speed: 2.33, reachUp: 1.8, height: 1.95 },
  zombie_villager: { melee: 3, interval: 1, speed: 2.33, reachUp: 1.8, height: 1.95 },
  spider: { melee: 2, interval: 1, speed: 3.0, reachUp: 1.8, climb: true, height: 0.9 },
  cave_spider: { melee: 2, interval: 1, speed: 3.0, reachUp: 1.8, climb: true, height: 0.5 },
  vindicator: { melee: 13, interval: 1, speed: 3.4, reachUp: 1.8, height: 1.95 },
  piglin_brute: { melee: 13, interval: 1, speed: 3.4, reachUp: 1.8, height: 1.95 },
  enderman: { melee: 7, interval: 1, speed: 3.0, reachUp: 2.9, climb: true, height: 2.9 },
  skeleton: { ranged: 4, interval: 1, range: 15, speed: 2.75, height: 1.99 },
  stray: { ranged: 4, interval: 1, range: 15, speed: 2.75, height: 1.99 },
  pillager: { ranged: 4, interval: 1.5, range: 8, speed: 3.4, height: 1.95 },
  witch: { ranged: 6, interval: 3, range: 8, speed: 2.4, magic: true, height: 1.95 },
  blaze: { ranged: 5, interval: 3, range: 16, speed: 2.3, fire: true, height: 1.8 },
  creeper: { explosive: 3, fuse: 30, start: 3, cancel: 7, speed: 2.75, height: 1.7 },
  warden: { melee: 30, interval: 0.9, speed: 3.5, reachUp: 3, boom: 10, boomRange: 15, boomInterval: 2, height: 2.9 },
});

export const LEVELS = Object.freeze(["safe", "caution", "danger", "critical"]);

/** Масштаб урона по сложности (DamageSource scaling): «тяжело» — ×1.5. */
export function scaleHard(amount) {
  return (amount * 3) / 2;
}

/** CombatRules.getDamageAfterAbsorb (1.21). */
export function afterArmor(damage, armor, toughness = 0) {
  const f = 2 + toughness / 4;
  const f1 = Math.min(20, Math.max(armor * 0.2, armor - damage / f));
  return damage * (1 - f1 / 25);
}

/** Урон взрыва силы P на расстоянии d (открытость exposure), до сложности и брони. */
export function explosionDamage(d, power = 3, exposure = 1) {
  const r = d / (2 * power);
  if (r > 1) return 0;
  const i = (1 - r) * exposure;
  if (i <= 0) return 0;
  return Math.floor(((i * i + i) / 2) * 7 * 2 * power + 1);
}

/** Сколько урона от падения допустимо при запасе ehp. */
export function fallBudget(ehp) {
  return Math.max(0, Math.min(GOV.fallMaxDamage, Math.floor(ehp - GOV.fallKeepHp)));
}

export function levelOf(risk) {
  const [a, b, c] = GOV.levels;
  return risk < a ? "safe" : risk < b ? "caution" : risk < c ? "danger" : "critical";
}

/** Прогноз приземления падающего бота: высота, урон, куда. */
export function predictLanding(snap) {
  const p = snap.player;
  const drop = dropBelow(snap.terrain, p.x, p.y, p.z);
  const total = (p.fallDistance ?? 0) + drop.depth;
  let damage = 0;
  if (drop.landing === "void" || drop.landing === "unknown") damage = Infinity;
  else if (drop.landing === "solid" || drop.landing === "fire") damage = fallDamage(total);
  else if (drop.landing === "lava") damage = fallDamage(total / 2) + 8;
  return { ...drop, total, damage };
}

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * @param {object} snap RiskSnapshot (см. README модуля)
 * @returns {{risk, level, ehp, expected, ttd, factors, flags}}
 */
export function assess(snap) {
  const p = snap.player;
  const H = GOV.horizon;
  const armor = p.armor ?? 0;
  const tough = p.toughness ?? 0;
  const ehp = Math.max(0, p.hp + (p.absorption ?? 0));
  const effects = p.effects ?? {};
  const fireRes = (effects.fire_resistance ?? 0) > 0;
  const factors = {};
  const add = (k, v) => {
    if (v > 0) factors[k] = (factors[k] ?? 0) + v;
  };
  const flags = { inLava: !!p.inLava, onFire: (p.fireTicks ?? 0) > 0 && !fireRes, falling: false, landing: null, creeper: null, nearLava: Infinity, hostilesNear: 0, meleeNear: 0 };
  let certain = false;
  for (const t of snap.threats ?? []) {
    const prof = THREATS[t.kind];
    if (!prof || (t.hp ?? 1) <= 0) continue;
    const d = dist2(t, p);
    const d3 = dist3(t, p);
    if (d3 <= 16) flags.hostilesNear++;
    if (prof.melee != null && prof.boom == null) {
      const dy = p.y - t.y;
      const canReach = prof.climb || (dy < (prof.reachUp ?? 1.8) && dy > -2.5);
      if (canReach) {
        if (d <= 4) flags.meleeNear++;
        const tReach = Math.max(0, d - GOV.meleeReach) / prof.speed;
        const hits = d <= GOV.meleeReach ? 1 + Math.floor(H / prof.interval) : tReach < H ? 1 + Math.floor((H - tReach) / prof.interval) : 0;
        add("melee", hits * afterArmor(scaleHard(prof.melee), armor, tough));
      }
    }
    if (prof.ranged != null && t.los !== false && d3 <= prof.range) {
      const pHit = Math.min(0.95, Math.max(0.3, 1.05 - d3 / 25));
      const dmg = prof.magic ? scaleHard(prof.ranged) : afterArmor(scaleHard(prof.ranged), armor, tough);
      add("ranged", (H / prof.interval) * pHit * dmg);
    }
    if (prof.explosive != null) {
      const lit = (t.fuse ?? 0) > 0;
      const tBoom = lit ? (prof.fuse - t.fuse) / 20 : Math.max(0, d3 - prof.start + 0.5) / prof.speed + prof.fuse / 20;
      // SwellGoal: незажжённый крипер раздувается только ближе start; бот выше него на start и больше — даже под
      // ботом крипер ближе не подойдёт (лезть не умеет), взрыва не будет
      const reach = lit || p.y - t.y < prof.start;
      if (reach && tBoom <= H) {
        const exposure = t.los === false ? 0.5 : 1;
        const dmg = afterArmor(scaleHard(explosionDamage(d3, t.power ?? prof.explosive, exposure)), armor, tough);
        add("explosion", lit ? dmg : dmg * 0.6);
      }
      // крипер, который видит бота в пределах 6 блоков, или горящий вплотную (запал гаснет без видимости)
      if ((t.los !== false && d3 <= GOV.creeperFlee) || (lit && d3 <= prof.start)) {
        if (!flags.creeper || d3 < flags.creeper.d) flags.creeper = { id: t.id, d: d3, fuse: t.fuse ?? 0, lit, los: t.los !== false, hp: t.hp ?? 20, x: t.x, y: t.y, z: t.z };
      }
    }
    if (prof.boom != null && d3 <= 20) {
      add("warden", d <= 3 ? afterArmor(scaleHard(prof.melee), armor, tough) * 2 : 0);
      if (d3 <= prof.boomRange) add("warden", scaleHard(prof.boom) * Math.max(1, H / prof.boomInterval));
    }
  }
  // среда
  if (p.inLava && !fireRes) add("lava", (H * 20 / 10) * afterArmor(4, armor, tough));
  if (flags.onFire && !p.inLava && !p.inWater) add("fire", Math.min(p.fireTicks, H * 20) / 20);
  if (!p.onGround && !p.inWater && (p.vy ?? 0) < -0.1) {
    flags.falling = true;
    const land = predictLanding(snap);
    flags.landing = land;
    if (land.damage === Infinity) certain = true;
    else add("fall", land.damage);
  }
  if (p.food <= 0) add("starve", H / 4);
  if ((effects.wither ?? 0) > 0) add("wither", H / 2);
  flags.nearLava = nearestCell(snap.terrain, p.x, p.y, p.z, new Set(["lava"]), 2);
  const expected = Object.values(factors).reduce((a, b) => a + b, 0);
  let risk = ehp > 0 ? 1 - Math.exp((-GOV.riskK * expected) / Math.max(1, ehp)) : 1;
  if (certain) risk = Math.max(risk, 0.99);
  if (p.food <= GOV.hungryFood) risk = Math.max(risk, p.food <= 0 ? 0.3 : 0.15);
  if (p.hp <= GOV.criticalHp && flags.hostilesNear > 0) risk = Math.max(risk, 0.45);
  risk = Math.min(1, risk);
  const dps = expected / H;
  return {
    risk: +risk.toFixed(4),
    level: levelOf(risk),
    ehp: +ehp.toFixed(3),
    expected: +expected.toFixed(3),
    ttd: certain ? 0 : dps > 0 ? +(ehp / dps).toFixed(2) : Infinity,
    factors,
    flags,
  };
}
