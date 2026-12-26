//! Числа Minecraft Java 1.21.1, от которых зависит бой с Варденом. Откуда каждое — `docs/WARDEN_MECHANICS.md`.
//! Время — в тиках (20 в секунду), расстояния — в блоках.

use maincraft_core::math::{max, min};
use maincraft_core::Rng;

/// Номер тика или длительность в тиках.
pub type Ticks = i32;

pub mod warden {
    use super::Ticks;

    pub const MAX_HEALTH: f64 = 500.0;
    pub const MOVEMENT_SPEED: f64 = 0.3;
    pub const ATTACK_DAMAGE: f64 = 30.0;
    pub const WIDTH: f64 = 0.9;
    pub const HEIGHT: f64 = 2.9;
    pub const EYE_HEIGHT: f64 = 2.9 * 0.85;
    /// Откуда выходит луч Sonic Boom.
    pub const CHEST_HEIGHT: f64 = 1.6;
    pub const STEP_HEIGHT: f64 = 0.6;

    pub const SPEED_IDLE: f64 = 0.5;
    pub const SPEED_INVESTIGATE: f64 = 0.7;
    pub const SPEED_FIGHT: f64 = 1.2;

    pub const EMERGE_TICKS: Ticks = 134;
    pub const ROAR_TICKS: Ticks = 84;
    pub const SNIFF_TICKS: Ticks = 84;
    pub const DIG_TICKS: Ticks = 100;
    /// Столько без прироста гнева и без услышанных помех — и Варден закапывается.
    pub const DIG_COOLDOWN: Ticks = 1200;
    pub const DISTURBANCE_EXPIRY: Ticks = 100;
    pub const SNIFF_COOLDOWN: (Ticks, Ticks) = (100, 200);
    /// Нюх злит, если цель ближе: по горизонтали и по вертикали.
    pub const SNIFF_RANGE: (f64, f64) = (6.0, 20.0);
    /// Зрение: дальше Варден не видит и на открытом месте.
    pub const SIGHT_RANGE: f64 = 16.0;

    pub const MELEE_COOLDOWN: Ticks = 18;
    /// На сколько бокс удара шире тела: `sqrt(2.04) − 0.6`.
    pub fn melee_reach() -> f64 {
        2.04_f64.sqrt() - 0.6
    }
    /// Отбрасывание ударом: само повреждение и `doHurtTarget`.
    pub const HURT_KNOCKBACK: f64 = 0.4;
    pub const MELEE_KNOCKBACK: f64 = 0.75;
    pub const BOOM_COOLDOWN_ON_TARGET: Ticks = 200;

    pub const MAX_ANGER: i32 = 150;
    pub const ANGRY: i32 = 80;
    /// Раз в столько тиков гнев падает на 1, и бот видит его новое значение.
    pub const ANGER_INTERVAL: Ticks = 20;
    pub const DEFAULT_ANGER: i32 = 35;
    pub const PROJECTILE_ANGER: i32 = 10;
    pub const HURT_ANGER: i32 = ANGRY + 20;
    pub const ROAR_ANGER: i32 = 20;
    pub const RECENT_PROJECTILE_TICKS: Ticks = 100;
    /// Снаряд злит, только если его владелец ближе.
    pub const PROJECTILE_ANGER_DISTANCE: f64 = 30.0;
    /// Раненый Варден сразу берёт целью того, кто ближе.
    pub const CLOSE_ATTACKER: f64 = 5.0;

    pub const VIBRATION_COOLDOWN: Ticks = 40;
    pub const HEARING_RANGE: f64 = 16.0;
    pub const SENSOR_RANGE: f64 = 24.0;

    /// Поиск пути: радиус, число узлов и вес эвристики.
    pub const FOLLOW_RANGE: i32 = 16;
    pub const PATH_NODES: u32 = 256;
    pub const PATH_WEIGHT: f64 = 1.5;
    /// Цель ушла дальше корня из этого — путь ищется заново.
    pub const REPATH_DISTANCE2: i32 = 4;
    /// Прогулка: до стольких блоков по горизонтали и по вертикали.
    pub const STROLL_RANGE: (i32, i32) = (10, 7);
    pub const IDLE_WAIT: (Ticks, Ticks) = (30, 60);
}

pub mod sonic_boom {
    use super::Ticks;

    /// Достаёт, если цель ближе: по горизонтали и по вертикали.
    pub const RANGE: (f64, f64) = (15.0, 20.0);
    pub const DURATION: Ticks = 60;
    /// Урон — на этом тике заряда, с повторной проверкой дальности.
    pub const DAMAGE_TICK: Ticks = 34;
    pub const COOLDOWN: Ticks = 40;
    /// Удар в упор откладывает следующий заряд.
    pub const MELEE_COOLDOWN: Ticks = 40;
    pub const DAMAGE: f64 = 10.0;
    pub const KNOCKBACK_XZ: f64 = 2.5;
    pub const KNOCKBACK_Y: f64 = 0.5;
}

/// Появление Вардена у вопилки (`SpawnUtil.trySpawnMob`).
pub mod shrieker {
    pub const SPAWN_ATTEMPTS: u32 = 20;
    pub const SPAWN_RANGE_XZ: i32 = 5;
    pub const SPAWN_RANGE_Y: i32 = 6;
}

pub mod player {
    use super::Ticks;

    pub const WIDTH: f64 = 0.6;
    pub const HEIGHT: f64 = 1.8;
    pub const EYE_HEIGHT: f64 = 1.62;
    pub const CROUCH_HEIGHT: f64 = 1.5;
    pub const CROUCH_EYE_HEIGHT: f64 = 1.27;
    /// Стрела и снежок вылетают чуть ниже глаз.
    pub const SHOT_BELOW_EYE: f64 = 0.1;
    pub const MAX_HEALTH: f64 = 20.0;
    pub const STEP_HEIGHT: f64 = 0.6;

    pub const MOVEMENT_SPEED: f64 = 0.1;
    pub const SPRINT_MULTIPLIER: f64 = 1.3;
    pub const SNEAKING_SPEED: f64 = 0.3;
    pub const USING_ITEM_MULTIPLIER: f64 = 0.2;
    pub const INPUT_MAGNITUDE: f64 = 0.98;
    pub const SPRINT_AIR_ACCELERATION: f64 = 0.026;
    pub const SPRINT_JUMP_BOOST: f64 = 0.2;

    pub const REACH: f64 = 4.5;
    pub const PLACE_COOLDOWN: Ticks = 4;
    /// Пауза между сломанными блоками.
    pub const BREAK_DELAY: Ticks = 5;
    pub const INVULNERABLE_TICKS: Ticks = 20;
}

/// Общее для всех тел.
pub mod motion {
    use super::Ticks;

    pub const JUMP_VELOCITY: f64 = 0.42;
    /// При зажатом прыжке — не чаще.
    pub const JUMP_DELAY: Ticks = 10;
    pub const GRAVITY: f64 = 0.08;
    pub const SLOW_FALLING_GRAVITY: f64 = 0.01;
    pub const VERTICAL_DRAG: f64 = 0.98;
    pub const AIR_DRAG: f64 = 0.91;
    pub const GROUND_FRICTION: f64 = 0.6;
    pub const AIR_ACCELERATION: f64 = 0.02;
}

/// Полёт снаряда.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Flight {
    /// Начальная скорость (у стрелы — при полной натяжке).
    pub speed: f64,
    pub gravity: f64,
    pub drag: f64,
}

pub const ARROW: Flight = Flight {
    speed: 3.0,
    gravity: 0.05,
    drag: 0.99,
};
pub const SNOWBALL: Flight = Flight {
    speed: 1.5,
    gravity: 0.03,
    drag: 0.99,
};
/// Разброс вылета: ± по каждой оси, треугольный.
pub const SHOT_SPREAD: f64 = 0.017_227_5;
/// Снаряд задевает бокс цели, расширенный на столько.
pub const HITBOX_MARGIN: f64 = 0.3;
/// Слабее этой натяжки лук не стреляет.
pub const BOW_MIN_POWER: f64 = 0.1;

/// Сила выстрела после ticks тиков натяжки, 0..1.
pub fn bow_power(ticks: Ticks) -> f64 {
    let f = f64::from(ticks) / 20.0;
    min(1.0, (f * f + 2.0 * f) / 3.0)
}

/// Урон стрелы; при полной натяжке — ещё до половины сверху.
pub fn arrow_damage(speed: f64, power: i32, crit: bool, rng: &mut Rng) -> f64 {
    let base = 2.0 + 0.5 * f64::from(power);
    let damage = max(0.0, speed * base).ceil();
    if crit {
        damage + f64::from(rng.int(0, (damage / 2.0).floor() as i32 + 1))
    } else {
        damage
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Difficulty {
    Easy,
    Normal,
    Hard,
}

impl Difficulty {
    pub const fn id(self) -> &'static str {
        match self {
            Difficulty::Easy => "easy",
            Difficulty::Normal => "normal",
            Difficulty::Hard => "hard",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        [Self::Easy, Self::Normal, Self::Hard]
            .into_iter()
            .find(|d| d.id() == id)
    }

    /// Урон с поправкой на сложность.
    pub fn scale(self, damage: f64) -> f64 {
        match self {
            Difficulty::Easy => min(damage / 2.0 + 1.0, damage),
            Difficulty::Normal => damage,
            Difficulty::Hard => damage * 3.0 / 2.0,
        }
    }
}

/// Броня целым комплектом.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Armor {
    pub points: f64,
    pub toughness: f64,
    pub knockback_resistance: f64,
}

impl Armor {
    pub const IRON: Self = Self {
        points: 15.0,
        toughness: 0.0,
        knockback_resistance: 0.0,
    };
    pub const DIAMOND: Self = Self {
        points: 20.0,
        toughness: 8.0,
        knockback_resistance: 0.0,
    };
    pub const NETHERITE: Self = Self {
        points: 20.0,
        toughness: 12.0,
        knockback_resistance: 0.4,
    };

    /// `CombatRules.getDamageAfterAbsorb`.
    pub fn absorb(self, damage: f64) -> f64 {
        let pierced = self.points - damage / (2.0 + self.toughness / 4.0);
        let effective = min(20.0, max(self.points * 0.2, pierced));
        damage * (1.0 - effective / 25.0)
    }
}

/// Урон после зачарований: очков защиты не больше 20, то есть до 80 %.
pub fn after_enchantments(damage: f64, points: i32) -> f64 {
    damage * (1.0 - f64::from(points.clamp(0, 20)) / 25.0)
}

/// Урон после Сопротивления уровня level (0 — эффекта нет): −20 % за уровень.
pub fn after_resistance(damage: f64, level: i32) -> f64 {
    if level <= 0 {
        return damage;
    }
    max(0.0, damage * (1.0 - f64::from(level.min(5)) * 0.2))
}

pub fn fall_damage(distance: f64) -> f64 {
    max(0.0, (distance - 3.0).ceil())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_draw_is_one_second() {
        assert_eq!(bow_power(20), 1.0);
        assert!(bow_power(2) < BOW_MIN_POWER && bow_power(3) > BOW_MIN_POWER);
    }

    #[test]
    fn warden_melee_kills_through_iron_on_hard() {
        let hit = |d: Difficulty, a: Armor| a.absorb(d.scale(warden::ATTACK_DAMAGE));
        assert!(hit(Difficulty::Hard, Armor::IRON) > player::MAX_HEALTH);
        assert!(hit(Difficulty::Normal, Armor::NETHERITE) < player::MAX_HEALTH);
    }
}
