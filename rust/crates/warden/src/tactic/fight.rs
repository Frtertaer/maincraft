//! Общее для боя с любой позиции: выстрел, лечение и еда.

use super::now::Now;
use super::shooting::{arrow_shot, Lead};
use super::Events;
use crate::items::{Item, Use};
use crate::mechanics::{player, Ticks};
use crate::observation::Action;
use maincraft_core::math::min;

/// Натянуть лук и выстрелить, если есть чистый выстрел. idle — сколько тиков его уже не было: чем дольше, тем меньше
/// требований к запасу на разброс. Промах стоит одной стрелы, а звук её падения тоже держит гнев Вардена.
pub fn shoot(now: Now, idle: Ticks, events: &mut Events, a: &mut Action) -> bool {
    let (me, p) = (now.me, now.params);
    let min_robust = match idle {
        401.. => 0.0,
        151.. => min(1.0, p.min_robust),
        _ => p.min_robust,
    };
    let lead = (p.aim_lead != 0.0).then(|| Lead {
        velocity: now.memory.warden_velocity(now.warden),
        factor: p.aim_lead,
    });
    let from = me.feet.with_y(me.eye_y - player::SHOT_BELOW_EYE);
    let Some(aim) = arrow_shot(now.w, from, now.warden.feet, lead, min_robust) else {
        return false;
    };
    a.using = Some(Use::Bow);
    a.yaw = Some(aim.yaw);
    a.pitch = Some(aim.pitch);
    if now.is_bow_drawn() {
        a.release = true;
        events.shots += 1;
        events.first_shot_at.get_or_insert(now.tick);
    }
    true
}

/// Лечиться, если здоровья мало, а в безопасности (is_safe) — и поесть. true — тик занят.
pub fn recover(now: Now, is_safe: bool, a: &mut Action) -> bool {
    const HEALING: [Use; 4] = [
        Use::Drink(Item::HealingPotion),
        Use::Eat(Item::GoldenApple),
        Use::Eat(Item::EnchantedGoldenApple),
        Use::Drink(Item::RegenerationPotion),
    ];
    const FOOD: [Use; 3] = [
        Use::Eat(Item::GoldenCarrot),
        Use::Eat(Item::Steak),
        Use::Eat(Item::Bread),
    ];
    let (me, p) = (now.me, now.params);
    let is_hurt = me.health + me.absorption <= p.heal_at;
    let is_hungry = is_safe && f64::from(me.food) <= p.eat_food_below;
    let healing = HEALING.into_iter().filter(|_| is_hurt);
    let food = FOOD.into_iter().filter(|_| is_hungry);
    let has = |u: &Use| matches!(u, Use::Eat(item) | Use::Drink(item) if me.items.has(*item));
    // начатое — доесть
    let started = me.using.map(|(u, _)| u).filter(|&u| u != Use::Bow);
    let choice = started.or_else(|| healing.chain(food).find(has));
    if choice.is_some() {
        a.using = choice;
    }
    choice.is_some()
}
