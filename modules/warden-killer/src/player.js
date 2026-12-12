/**
 * Состояние игрока: здоровье, поглощение, эффекты, голод, тотем, окно неуязвимости.
 * Порядок расчёта урона как в Player.hurt → LivingEntity.hurt → actuallyHurt (1.21.1):
 *   масштаб по сложности (scaling типа урона) → окно неуязвимости 10 тиков (разница с lastHurt) →
 *   броня (если не bypasses_armor) → Сопротивление (если не bypasses_resistance) →
 *   зачарования EPF (если не bypasses_enchantments) → поглощение → здоровье → тотем бессмертия.
 */
import {
  PLAYER,
  HUNGER,
  FOOD,
  scaleByDifficulty,
  damageAfterArmor,
  damageAfterEnchantments,
  damageAfterResistance,
  regenInterval,
} from "./mechanics.js";

/** Типы урона: теги обхода и масштабирование (data/minecraft/damage_type + tags/damage_type). */
export const DAMAGE_TYPES = Object.freeze({
  sonic_boom: { scaling: "always", bypassesArmor: true, bypassesEnchantments: true, bypassesResistance: false, exhaustion: 0 },
  mob_attack: { scaling: "when_caused_by_living_non_player", bypassesArmor: false, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0.1 },
  // fall: scaling when_caused_by_living_non_player, но причинителя нет → без масштаба; в no_knockback
  fall: { scaling: "when_caused_by_living_non_player", bypassesArmor: true, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0 },
  starve: { scaling: "never", bypassesArmor: true, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0 },
  // опасности хардкора (песочница hardcore-governor): лава и огонь — тег is_fire, on_fire — в bypasses_armor
  lava: { scaling: "when_caused_by_living_non_player", bypassesArmor: false, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0.1, fire: true },
  in_fire: { scaling: "when_caused_by_living_non_player", bypassesArmor: false, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0.1, fire: true },
  on_fire: { scaling: "when_caused_by_living_non_player", bypassesArmor: true, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0, fire: true },
  // пустота: каждый тик, мимо окна неуязвимости (bypasses_cooldown), брони, зачарований и Сопротивления
  out_of_world: { scaling: "never", bypassesArmor: true, bypassesEnchantments: true, bypassesResistance: true, bypassesCooldown: true, exhaustion: 0 },
  explosion: { scaling: "always", bypassesArmor: false, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0.1 },
  arrow: { scaling: "when_caused_by_living_non_player", bypassesArmor: false, bypassesEnchantments: false, bypassesResistance: false, exhaustion: 0.1 },
});

/** Эффекты еды и зелий (Foods, Potions 1.21.1). duration в тиках, amp — уровень − 1. */
export const CONSUMABLE_EFFECTS = Object.freeze({
  golden_apple: [
    { id: "regeneration", amp: 1, duration: 100 },
    { id: "absorption", amp: 0, duration: 2400 },
  ],
  enchanted_golden_apple: [
    { id: "regeneration", amp: 1, duration: 400 },
    { id: "absorption", amp: 3, duration: 2400 },
    { id: "resistance", amp: 0, duration: 6000 },
    { id: "fire_resistance", amp: 0, duration: 6000 },
  ],
  potion_healing_2: [{ id: "instant_health", amp: 1, duration: 1 }],
  potion_regeneration_2: [{ id: "regeneration", amp: 1, duration: 450 }],
  potion_slow_falling: [{ id: "slow_falling", amp: 0, duration: 1800 }],
});

export class PlayerState {
  /**
   * @param {object} opts
   * @param {"easy"|"normal"|"hard"} opts.difficulty
   * @param {{armor:number,toughness:number,knockbackResistance:number}} opts.armor
   * @param {number} opts.protection суммарный уровень Защиты по четырём предметам (EPF = уровень)
   * @param {number} opts.featherFalling уровень Невесомости (EPF ×3 для падения)
   */
  constructor({ difficulty = "normal", armor = { armor: 0, toughness: 0, knockbackResistance: 0 }, protection = 0, featherFalling = 0, totems = 0 } = {}) {
    this.difficulty = difficulty;
    this.armor = armor;
    this.protection = protection;
    this.featherFalling = featherFalling;
    this.totems = totems; // во второй руке, по одному
    this.health = PLAYER.maxHealth;
    this.absorption = 0;
    this.food = 20;
    this.saturation = 5;
    this.exhaustion = 0;
    this.foodTimer = 0;
    this.effects = new Map(); // id → {amp, ticks}
    this.invulnerableTime = 0;
    this.lastHurt = 0;
    this.dead = false;
    this.stats = { damageTaken: {}, hits: {}, healed: 0, totemsUsed: 0, lowestHealth: PLAYER.maxHealth };
  }

  get knockbackResistance() {
    return this.armor.knockbackResistance;
  }

  hasEffect(id) {
    return this.effects.has(id);
  }

  effectAmp(id) {
    const e = this.effects.get(id);
    return e ? e.amp : -1;
  }

  /** LivingEntity.addEffect: более сильный уровень заменяет, при равном — более долгий. */
  addEffect(id, amp, duration) {
    if (id === "instant_health") {
      this.heal(4 << amp);
      return;
    }
    const cur = this.effects.get(id);
    if (!cur || amp > cur.amp || (amp === cur.amp && duration > cur.ticks)) {
      this.effects.set(id, { amp, ticks: duration });
      if (id === "absorption") this.absorption = Math.max(this.absorption, 4 * (amp + 1));
    }
  }

  heal(amount) {
    if (this.dead || amount <= 0) return;
    const before = this.health;
    this.health = Math.min(PLAYER.maxHealth, this.health + amount);
    this.stats.healed += this.health - before;
  }

  addExhaustion(x) {
    this.exhaustion = Math.min(40, this.exhaustion + x);
  }

  /** Можно ли съесть (FoodData.needsFood или canAlwaysEat). */
  canEat(item) {
    const f = FOOD[item];
    if (!f) return item.startsWith("potion_");
    return this.food < 20 || f.alwaysEdible === true;
  }

  /** Завершение еды/питья: сытость, насыщение (не выше сытости), эффекты. */
  consume(item) {
    const f = FOOD[item];
    if (f) {
      this.food = Math.min(20, this.food + f.nutrition);
      this.saturation = Math.min(this.food, this.saturation + f.saturation);
    }
    for (const e of CONSUMABLE_EFFECTS[item] ?? []) this.addEffect(e.id, e.amp, e.duration);
  }

  /**
   * Урон. source: {type, amount, causedByLivingNonPlayer}. Возвращает {hurt, dealt, totem}.
   * dealt — сколько снято со здоровья и поглощения после всех снижений.
   */
  hurt(source) {
    if (this.dead) return { hurt: false, dealt: 0, totem: false };
    const t = DAMAGE_TYPES[source.type];
    let amount = source.amount;
    const scales = t.scaling === "always" || (t.scaling === "when_caused_by_living_non_player" && source.causedByLivingNonPlayer);
    if (scales) amount = scaleByDifficulty(amount, this.difficulty);
    if (amount === 0) return { hurt: false, dealt: 0, totem: false };
    if (t.fire && this.hasEffect("fire_resistance")) return { hurt: false, dealt: 0, totem: false };
    let applied;
    if (t.bypassesCooldown) {
      applied = amount;
    } else if (this.invulnerableTime > PLAYER.invulnerableTicks / 2) {
      if (amount <= this.lastHurt) return { hurt: false, dealt: 0, totem: false };
      applied = amount - this.lastHurt;
      this.lastHurt = amount;
    } else {
      this.lastHurt = amount;
      this.invulnerableTime = PLAYER.invulnerableTicks;
      applied = amount;
    }
    let dmg = applied;
    if (!t.bypassesArmor) dmg = damageAfterArmor(dmg, this.armor.armor, this.armor.toughness);
    if (!t.bypassesResistance) dmg = damageAfterResistance(dmg, this.effectAmp("resistance"));
    if (dmg <= 0) return { hurt: true, dealt: 0, totem: false };
    if (!t.bypassesEnchantments) {
      let epf = this.protection;
      if (source.type === "fall") epf += 3 * this.featherFalling;
      dmg = damageAfterEnchantments(dmg, epf);
    }
    const fromAbsorption = Math.min(this.absorption, dmg);
    this.absorption -= fromAbsorption;
    const toHealth = dmg - fromAbsorption;
    if (toHealth > 0) {
      this.addExhaustion(t.exhaustion);
      this.health -= toHealth;
    }
    this.stats.damageTaken[source.type] = (this.stats.damageTaken[source.type] ?? 0) + dmg;
    this.stats.hits[source.type] = (this.stats.hits[source.type] ?? 0) + 1;
    let totem = false;
    if (this.health <= 0) {
      if (this.totems > 0) {
        // LivingEntity.checkTotemDeathProtection (1.21.1)
        this.totems--;
        this.stats.totemsUsed++;
        this.health = 1;
        this.effects.clear();
        this.absorption = 0;
        this.addEffect("regeneration", 1, 900);
        this.addEffect("absorption", 1, 100);
        this.addEffect("fire_resistance", 0, 800);
        totem = true;
      } else {
        this.health = 0;
        this.dead = true;
      }
    }
    this.stats.lowestHealth = Math.min(this.stats.lowestHealth, this.health);
    return { hurt: true, dealt: dmg, totem };
  }

  /** Тик эффектов, неуязвимости и голода (LivingEntity.tickEffects + FoodData.tick). */
  tick() {
    if (this.dead) return;
    if (this.invulnerableTime > 0) this.invulnerableTime--;
    for (const [id, e] of this.effects) {
      if (id === "regeneration") {
        const iv = regenInterval(e.amp);
        if (e.ticks % iv === 0) this.heal(1);
      }
      e.ticks--;
      if (e.ticks <= 0) {
        this.effects.delete(id);
        if (id === "absorption") this.absorption = 0;
      }
    }
    // FoodData.tick
    if (this.exhaustion > HUNGER.exhaustionPerPoint) {
      this.exhaustion -= HUNGER.exhaustionPerPoint;
      if (this.saturation > 0) this.saturation = Math.max(this.saturation - 1, 0);
      else this.food = Math.max(this.food - 1, 0);
    }
    const hurt = this.health < PLAYER.maxHealth;
    if (this.saturation > 0 && hurt && this.food >= 20) {
      if (++this.foodTimer >= HUNGER.fastRegenInterval) {
        const f = Math.min(this.saturation, 6);
        this.heal(f / 6);
        this.addExhaustion(f);
        this.foodTimer = 0;
      }
    } else if (this.food >= HUNGER.slowRegenFood && hurt) {
      if (++this.foodTimer >= HUNGER.slowRegenInterval) {
        this.heal(1);
        this.addExhaustion(HUNGER.healExhaustion);
        this.foodTimer = 0;
      }
    } else if (this.food <= 0) {
      if (++this.foodTimer >= HUNGER.slowRegenInterval) {
        const can = this.health > 10 || this.difficulty === "hard" || (this.health > 1 && this.difficulty === "normal");
        if (can) this.hurt({ type: "starve", amount: 1 });
        this.foodTimer = 0;
      }
    } else {
      this.foodTimer = 0;
    }
  }
}
