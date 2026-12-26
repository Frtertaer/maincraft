//! Движение бота: встать в точку и пройти маршрут по клеткам.

use crate::geom::Vec3;
use crate::mechanics::Ticks;
use crate::nav::Node;
use crate::observation::{Action, Me};
use crate::voxel::World;
use maincraft_core::math::{hypot, min};

/// Узел пройден, если до его центра меньше этого.
const PASSED: f64 = 0.45;
/// Столько тиков без приближения — застрял.
const STUCK_AFTER: Ticks = 25;

/// Куда жать, чтобы прийти в точку: вдали — в полную силу, ближе slow — слабее. None — уже там.
pub fn steer(me: &Me, to: Vec3, slow: f64) -> Option<(f64, f64)> {
    let (dx, dz) = (to.x - me.feet.x, to.z - me.feet.z);
    let distance = hypot([dx, dz]);
    if distance < 0.03 {
        return None;
    }
    let k = min(1.0, distance / slow) / distance;
    Some((dx * k, dz * k))
}

/// Управление на один тик пути.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Step {
    pub movement: Option<(f64, f64)>,
    pub jump: bool,
    pub sneak: bool,
    pub sprint: bool,
    pub done: bool,
    pub stuck: bool,
}

impl Step {
    pub fn is_over(self) -> bool {
        self.done || self.stuck
    }

    /// Перенести в действие. Крадущийся бот подкрадывается и в прыжке: приземление тоже слышно.
    pub fn apply(self, me: &Me, stealth: bool, a: &mut Action) {
        a.movement = self.movement;
        a.jump = self.jump;
        a.sneak = self.sneak || !me.on_ground && stealth;
        a.sprint = self.sprint;
    }
}

/// Идёт по узлам маршрута к последнему.
#[derive(Debug, Clone)]
pub struct Walk {
    route: Vec<Node>,
    /// К какому узлу идёт.
    next: usize,
    /// Ближе всего к нему был и сколько тиков назад.
    nearest: f64,
    stalled: Ticks,
}

impl Walk {
    /// Маршрут — хотя бы одна клетка — начинается с той, где бот стоит.
    pub fn new(route: Vec<Node>) -> Self {
        Self {
            next: usize::from(route.len() > 1),
            route,
            nearest: f64::INFINITY,
            stalled: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.route.len()
    }

    /// Назад по пройденной части.
    pub fn back(&self) -> Self {
        let passed = self.route.len().min(self.next + 1);
        Self::new(self.route[..passed].iter().rev().copied().collect())
    }

    /// Маршрут стал длиннее; пройденное остаётся пройденным.
    pub fn extend(&mut self, route: Vec<Node>) {
        let next = self.next.min(route.len() - 1);
        *self = Self {
            next,
            ..Self::new(route)
        };
    }

    /// Тик пути: крадучись или бегом.
    pub fn step(&mut self, w: &World, me: &Me, stealth: bool) -> Step {
        let last = self.route.len() - 1;
        self.skip_passed(w, me, last);
        let to = w.cell(self.route[self.next]).stand();
        let distance = to.flat_distance(me.feet);
        let at_last = self.next == last;
        let mut step = Step {
            sneak: stealth,
            ..Step::default()
        };
        if at_last && distance < 0.2 && is_level(me, to) {
            step.done = true;
            return step;
        }
        step.sprint = !stealth && !(at_last && distance < 1.5);
        step.stuck = self.is_stuck(distance);
        step.movement = steer(me, to, if at_last { 0.6 } else { 0.25 });
        let rise = to.y - me.feet.y;
        if me.on_ground {
            step.jump = rise > 0.5 && distance < 1.2;
            if stealth && rise < -0.5 {
                // с края не сойти, подкрадываясь: на блок вниз — прыжком, глубже — шагом в полный рост
                if rise > -1.5 {
                    step.jump = distance < 1.1;
                } else {
                    step.sneak = false;
                }
            }
        }
        step
    }

    fn skip_passed(&mut self, w: &World, me: &Me, last: usize) {
        let passed = |i: usize| {
            let at = w.cell(self.route[i]).stand();
            let (dx, dz) = (at.x - me.feet.x, at.z - me.feet.z);
            dx * dx + dz * dz < PASSED * PASSED && is_level(me, at)
        };
        let from = self.next;
        let mut next = from;
        while next < last {
            next += if passed(next + 1) {
                2
            } else if passed(next) {
                1
            } else {
                break;
            };
        }
        if next != from {
            self.next = next.min(last);
            self.nearest = f64::INFINITY;
            self.stalled = 0;
        }
    }

    fn is_stuck(&mut self, distance: f64) -> bool {
        if distance < self.nearest - 0.05 {
            self.nearest = distance;
            self.stalled = 0;
            return false;
        }
        self.stalled += 1;
        self.stalled > STUCK_AFTER
    }
}

/// Стоит на той же высоте.
fn is_level(me: &Me, at: Vec3) -> bool {
    me.on_ground && (me.feet.y - at.y).abs() < 0.5
}
