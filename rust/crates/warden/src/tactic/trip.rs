//! Вылазка: Варден закапывается через минуту тишины, а позиция ещё не готова, и он слишком далеко, чтобы снежок его
//! разозлил. Тогда бот идёт к нему, бросает снежок и возвращается тем же путём.

use super::motion::Walk;
use super::now::Now;
use super::Kit;
use crate::geom::Vec3;
use crate::items::Item;
use crate::mechanics::{warden, Ticks};
use crate::nav::{PathTask, Pathfinder};
use crate::observation::Action;

/// С такого расстояния снежок продлевает срок до закапывания: владелец ближе 30 блоков, с запасом.
const REFRESH_RANGE: f64 = warden::PROJECTILE_ANGER_DISTANCE - 4.0;
const MAX_TICKS: Ticks = 700;

#[derive(Debug, Clone)]
pub struct Trip {
    started: Ticks,
    leg: Leg,
}

#[derive(Debug, Clone)]
enum Leg {
    /// Ищется путь к Вардену.
    Search(PathTask),
    /// К нему; дошёл, а бросить не выходит — счёт тиков.
    There(Walk, u32),
    /// Снежок в полёте.
    Wait(Walk),
    Back(Walk),
}

impl Trip {
    /// Пора ли: оставшегося срока едва хватит, чтобы дойти.
    pub fn is_due(now: Now) -> bool {
        /// Скорость бега, блоков за тик, и запас на обходы.
        const SPRINT: f64 = 0.28;
        const DETOUR: f64 = 1.5;
        if now.is_warden_busy() || now.is_warden_hostile() {
            return false;
        }
        let distance = now.warden_distance();
        let can_go = now.me.items.has(Item::Snowball) && now.me.on_ground;
        if !can_go || distance < REFRESH_RANGE {
            return false;
        }
        let left = now.memory.stirred_at + warden::DIG_COOLDOWN - now.tick;
        let way = (distance - REFRESH_RANGE + 4.0) / SPRINT * DETOUR + 40.0;
        f64::from(left) < way + now.params.trip_margin
    }

    /// None — бот не на опоре.
    pub fn start(now: Now, finder: &Pathfinder) -> Option<Self> {
        Some(Self {
            started: now.tick,
            leg: Leg::Search(now.path_to_warden(finder, 4000)?),
        })
    }

    /// Тик вылазки; true — закончена. site — место работ: шум должен увести Вардена от него.
    pub fn step(
        &mut self,
        now: Now,
        site: Vec3,
        Kit {
            survey,
            noise,
            events,
        }: &mut Kit,
        a: &mut Action,
    ) -> bool {
        let is_late = now.tick - self.started > MAX_TICKS;
        if (now.is_warden_hostile() || is_late) && !self.turn_back() {
            return true;
        }
        let stealth = now.needs_stealth();
        if let Leg::Search(task) = &mut self.leg {
            a.sneak = stealth;
            match task.poll(&mut survey.bot_paths, now.w) {
                None => return false,
                Some(route) if route.nodes.len() < 2 => return true,
                Some(route) => self.leg = Leg::There(Walk::new(route.nodes), 0),
            }
        }
        match &mut self.leg {
            Leg::Search(_) => {}
            Leg::There(walk, tries) => {
                let in_range = now.warden_distance() < REFRESH_RANGE + 1.0;
                let is_ready = now.tick - noise.thrown_at >= 20;
                if in_range && is_ready && noise.distract(now, site, a) {
                    events.refreshes += 1;
                    self.leg = Leg::Wait(walk.clone());
                    return false;
                }
                let step = walk.step(now.w, now.me, stealth);
                step.apply(now.me, stealth, a);
                if step.is_over() {
                    a.movement = None;
                    *tries += 1;
                    if *tries > 40 {
                        self.turn_back();
                    }
                }
            }
            Leg::Wait(_) => {
                // гнев считается, только если бот близко в тот миг, когда Варден услышал снежок
                a.sneak = true;
                let is_far = now.warden_distance() > REFRESH_RANGE + 2.0;
                if now.tick >= noise.heard_at || is_far {
                    self.turn_back();
                }
            }
            Leg::Back(walk) => {
                let step = walk.step(now.w, now.me, stealth);
                step.apply(now.me, stealth, a);
                return step.is_over();
            }
        }
        false
    }

    /// Назад по пройденному; false — ещё никуда не ушли.
    fn turn_back(&mut self) -> bool {
        match &self.leg {
            Leg::Search(_) => return false,
            Leg::There(walk, _) | Leg::Wait(walk) => self.leg = Leg::Back(walk.back()),
            Leg::Back(_) => {}
        }
        true
    }
}
