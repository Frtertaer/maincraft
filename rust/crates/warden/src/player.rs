//! Здоровье, поглощение, эффекты, голод и тотемы игрока. Эффекты — только те, что меняют ход боя с Варденом.
//!
//! Порядок снижения урона — как в `Player.hurt` 1.21.1: сложность → окно неуязвимости (разница с прошлым ударом) →
//! броня → Сопротивление → зачарования → поглощение → здоровье → тотем.

use crate::items::{Item, Loadout};
use crate::mechanics::{after_enchantments, after_resistance, player, Armor, Difficulty, Ticks};
use maincraft_core::math::{max, min};

/// Чем бьёт этот бой.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Damage {
    /// Проходит сквозь броню и зачарования, но не сквозь Сопротивление.
    SonicBoom,
    Melee,
    Fall,
    Starvation,
}

impl Damage {
    pub const ALL: [Damage; 4] = [
        Damage::SonicBoom,
        Damage::Melee,
        Damage::Fall,
        Damage::Starvation,
    ];

    pub const fn id(self) -> &'static str {
        match self {
            Damage::SonicBoom => "sonic_boom",
            Damage::Melee => "mob_attack",
            Damage::Fall => "fall",
            Damage::Starvation => "starve",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    Regeneration,
    Absorption,
    Resistance,
    SlowFalling,
}

const EFFECTS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Active {
    /// Уровень − 1.
    amplifier: i32,
    left: Ticks,
}

/// Голод (`FoodData`).
mod hunger {
    use crate::mechanics::Ticks;

    pub const EXHAUSTION_PER_POINT: f64 = 4.0;
    pub const FAST_REGEN: Ticks = 10;
    pub const SLOW_REGEN: Ticks = 80;
    pub const SLOW_REGEN_FOOD: i32 = 18;
    pub const HEAL_EXHAUSTION: f64 = 6.0;
}

#[derive(Debug, Clone)]
pub struct Vitals {
    difficulty: Difficulty,
    armor: Armor,
    protection: i32,
    feather_falling: i32,
    pub totems: i32,
    pub health: f64,
    pub absorption: f64,
    pub food: i32,
    pub saturation: f64,
    exhaustion: f64,
    food_timer: Ticks,
    effects: [Option<Active>; EFFECTS],
    invulnerable: Ticks,
    last_hurt: f64,
    pub dead: bool,
    /// Снято со здоровья и поглощения, по видам урона ([`Damage::ALL`]).
    pub damage_taken: [f64; Damage::ALL.len()],
    pub totems_used: u32,
    pub lowest_health: f64,
}

impl Vitals {
    pub fn new(difficulty: Difficulty, loadout: &Loadout) -> Self {
        Self {
            difficulty,
            armor: loadout.armor,
            protection: loadout.protection,
            feather_falling: loadout.feather_falling,
            totems: loadout.totems,
            health: player::MAX_HEALTH,
            absorption: 0.0,
            food: 20,
            saturation: 5.0,
            exhaustion: 0.0,
            food_timer: 0,
            effects: [None; EFFECTS],
            invulnerable: 0,
            last_hurt: 0.0,
            dead: false,
            damage_taken: [0.0; Damage::ALL.len()],
            totems_used: 0,
            lowest_health: player::MAX_HEALTH,
        }
    }

    pub fn knockback_resistance(&self) -> f64 {
        self.armor.knockback_resistance
    }

    pub fn has(&self, effect: Effect) -> bool {
        self.effects[effect as usize].is_some()
    }

    /// Более сильный уровень заменяет, равный — только если действует дольше.
    fn add(&mut self, effect: Effect, amplifier: i32, left: Ticks) {
        let slot = &mut self.effects[effect as usize];
        let better = slot.is_none_or(|now| (amplifier, left) > (now.amplifier, now.left));
        if !better {
            return;
        }
        *slot = Some(Active { amplifier, left });
        if effect == Effect::Absorption {
            self.absorption = max(self.absorption, f64::from(4 * (amplifier + 1)));
        }
    }

    fn heal(&mut self, amount: f64) {
        if !self.dead && amount > 0.0 {
            self.health = min(player::MAX_HEALTH, self.health + amount);
        }
    }

    pub fn exhaust(&mut self, amount: f64) {
        self.exhaustion = min(40.0, self.exhaustion + amount);
    }

    pub fn can_eat(&self, item: Item) -> bool {
        item.food()
            .is_some_and(|food| self.food < 20 || food.always_edible)
    }

    /// Доел или допил.
    pub fn consume(&mut self, item: Item) {
        if let Some(food) = item.food() {
            self.food = (self.food + food.nutrition).min(20);
            self.saturation = min(f64::from(self.food), self.saturation + food.saturation);
        }
        match item {
            Item::GoldenApple => {
                self.add(Effect::Regeneration, 1, 100);
                self.add(Effect::Absorption, 0, 2400);
            }
            Item::EnchantedGoldenApple => {
                self.add(Effect::Regeneration, 1, 400);
                self.add(Effect::Absorption, 3, 2400);
                self.add(Effect::Resistance, 0, 6000);
            }
            Item::HealingPotion => self.heal(8.0),
            Item::RegenerationPotion => self.add(Effect::Regeneration, 1, 450),
            Item::SlowFallingPotion => self.add(Effect::SlowFalling, 0, 1800),
            _ => {}
        }
    }

    /// Удар. None — не засчитан (мёртв или неуязвим), Some — сколько снято после всех снижений.
    pub fn hurt(&mut self, kind: Damage, amount: f64) -> Option<f64> {
        if self.dead {
            return None;
        }
        let amount = match kind {
            Damage::SonicBoom | Damage::Melee => self.difficulty.scale(amount),
            Damage::Fall | Damage::Starvation => amount,
        };
        if amount == 0.0 {
            return None;
        }
        let fresh = if self.invulnerable > player::INVULNERABLE_TICKS / 2 {
            if amount <= self.last_hurt {
                return None;
            }
            amount - self.last_hurt
        } else {
            self.invulnerable = player::INVULNERABLE_TICKS;
            amount
        };
        self.last_hurt = amount;
        let dealt = self.reduce(kind, fresh);
        if dealt <= 0.0 {
            return Some(0.0);
        }
        let absorbed = min(self.absorption, dealt);
        self.absorption -= absorbed;
        let wound = dealt - absorbed;
        if wound > 0.0 {
            if kind == Damage::Melee {
                self.exhaust(0.1);
            }
            self.health -= wound;
        }
        self.damage_taken[kind as usize] += dealt;
        if self.health <= 0.0 {
            self.die_or_pop_a_totem();
        }
        self.lowest_health = min(self.lowest_health, self.health);
        Some(dealt)
    }

    fn reduce(&self, kind: Damage, damage: f64) -> f64 {
        let mut damage = damage;
        if kind == Damage::Melee {
            damage = self.armor.absorb(damage);
        }
        let resistance = self.effects[Effect::Resistance as usize];
        damage = after_resistance(damage, resistance.map_or(0, |e| e.amplifier + 1));
        match kind {
            Damage::SonicBoom => damage,
            Damage::Fall => after_enchantments(damage, self.protection + 3 * self.feather_falling),
            Damage::Melee | Damage::Starvation => after_enchantments(damage, self.protection),
        }
    }

    fn die_or_pop_a_totem(&mut self) {
        if self.totems == 0 {
            self.health = 0.0;
            self.dead = true;
            return;
        }
        self.totems -= 1;
        self.totems_used += 1;
        self.health = 1.0;
        self.effects = [None; EFFECTS];
        self.absorption = 0.0;
        self.add(Effect::Regeneration, 1, 900);
        self.add(Effect::Absorption, 1, 100);
    }

    pub fn tick(&mut self) {
        if self.dead {
            return;
        }
        self.invulnerable = (self.invulnerable - 1).max(0);
        self.tick_effects();
        self.tick_hunger();
    }

    fn tick_effects(&mut self) {
        if let Some(regeneration) = self.effects[Effect::Regeneration as usize] {
            let interval = (50 >> regeneration.amplifier).max(1);
            if regeneration.left % interval == 0 {
                self.heal(1.0);
            }
        }
        for slot in &mut self.effects {
            *slot = slot.and_then(|e| {
                (e.left > 1).then_some(Active {
                    left: e.left - 1,
                    ..e
                })
            });
        }
        if !self.has(Effect::Absorption) {
            self.absorption = 0.0;
        }
    }

    fn tick_hunger(&mut self) {
        if self.exhaustion > hunger::EXHAUSTION_PER_POINT {
            self.exhaustion -= hunger::EXHAUSTION_PER_POINT;
            if self.saturation > 0.0 {
                self.saturation = max(self.saturation - 1.0, 0.0);
            } else {
                self.food = (self.food - 1).max(0);
            }
        }
        let wounded = self.health < player::MAX_HEALTH;
        if wounded && self.saturation > 0.0 && self.food >= 20 {
            if self.food_timer_fired(hunger::FAST_REGEN) {
                let spent = min(self.saturation, 6.0);
                self.heal(spent / 6.0);
                self.exhaust(spent);
            }
        } else if wounded && self.food >= hunger::SLOW_REGEN_FOOD {
            if self.food_timer_fired(hunger::SLOW_REGEN) {
                self.heal(1.0);
                self.exhaust(hunger::HEAL_EXHAUSTION);
            }
        } else if self.food <= 0 {
            let floor = match self.difficulty {
                Difficulty::Easy => 10.0,
                Difficulty::Normal => 1.0,
                Difficulty::Hard => 0.0,
            };
            if self.food_timer_fired(hunger::SLOW_REGEN) && self.health > floor {
                self.hurt(Damage::Starvation, 1.0);
            }
        } else {
            self.food_timer = 0;
        }
    }

    fn food_timer_fired(&mut self, interval: Ticks) -> bool {
        self.food_timer += 1;
        let fired = self.food_timer >= interval;
        if fired {
            self.food_timer = 0;
        }
        fired
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::items::Tier;
    use maincraft_core::Rng;

    fn vitals(totems: i32) -> Vitals {
        let iron = Loadout::random(Tier::T0, &mut Rng::new("броня"));
        Vitals::new(Difficulty::Hard, &Loadout { totems, ..iron })
    }

    #[test]
    fn a_totem_saves_once() {
        let mut v = vitals(1);
        v.hurt(Damage::Melee, 60.0);
        assert!(!v.dead && v.health == 1.0 && v.absorption == 8.0);
        for _ in 0..20 {
            v.tick();
        }
        v.hurt(Damage::Melee, 60.0);
        assert!(v.dead && v.totems_used == 1);
    }

    #[test]
    fn only_the_difference_counts_while_invulnerable() {
        let mut v = vitals(0);
        assert_eq!(v.hurt(Damage::Fall, 4.0), Some(4.0));
        assert_eq!(v.hurt(Damage::Fall, 3.0), None);
        assert_eq!(v.hurt(Damage::Fall, 5.0), Some(1.0));
        assert_eq!(v.health, 15.0);
    }

    #[test]
    fn absorption_leaves_with_its_effect() {
        let mut v = vitals(0);
        v.consume(Item::GoldenApple);
        assert_eq!(v.absorption, 4.0);
        for _ in 0..2400 {
            v.tick();
        }
        assert_eq!(v.absorption, 0.0);
    }
}
