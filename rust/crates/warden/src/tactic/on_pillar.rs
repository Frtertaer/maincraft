//! Бой с вершины столба: стрелять с края вниз, а если Вардена не видно — обойти край и подозвать его.

use super::fight::{recover, shoot};
use super::motion::steer;
use super::now::Now;
use super::pillar::Pillar;
use super::Kit;
use crate::geom::{Cell, Vec3};
use crate::items::Use;
use crate::mechanics::Ticks;
use crate::observation::Action;
use maincraft_core::math::{atan2, hypot, round};
use std::f64::consts::{FRAC_PI_4, PI};

#[derive(Debug, Clone)]
pub struct OnPillar {
    pillar: Pillar,
    /// Где Варден должен остановиться: по этим клеткам выстрел проверен.
    rest: Vec<Cell>,
    /// Тиков без выстрела.
    idle: Ticks,
    /// Точка вершины, где бот стоит.
    at: Vec3,
}

impl OnPillar {
    pub fn new(pillar: Pillar, rest: Vec<Cell>) -> Self {
        Self {
            pillar,
            rest,
            idle: 0,
            at: pillar.top().stand(),
        }
    }

    pub fn step(&mut self, now: Now, kit: &mut Kit, a: &mut Action) {
        let me = now.me;
        let top = self.pillar.top().stand();
        a.sneak = true;
        if recover(now, me.feet.y >= top.y - 0.5, a) || now.is_warden_busy() {
            return;
        }
        if shoot(now, self.idle, &mut kit.events, a) {
            self.idle = 0;
            kit.noise.stop_drawing();
            return;
        }
        self.idle += 1;
        if kit.noise.draw(now, &mut kit.events, a) {
            return;
        }
        self.choose_edge(now, top);
        // держать лук натянутым: выстрел может открыться в любой тик
        a.movement = steer(me, self.at, 0.2).filter(|_| self.at.flat_distance(me.feet) > 0.12);
        if a.movement.is_none() {
            a.using = Some(Use::Bow);
        }
        let is_late = f64::from(self.idle) > now.params.lure_delay;
        if is_late && !now.is_warden_hostile() && self.call(now, kit, a) {
            a.movement = None;
        }
    }

    /// Встать на край со стороны Вардена, чтобы стрела шла вниз мимо столба. Долго нет выстрела (Варден за выступом) —
    /// обходить край, начиная с ближних к нему точек.
    fn choose_edge(&mut self, now: Now, top: Vec3) {
        /// С какого тика без выстрела обходить и сколько тиков стоять на каждой точке.
        const SEARCH_AFTER: Ticks = 40;
        const DWELL: Ticks = 25;
        /// Порядок обхода: повороты по 45°.
        const TURNS: [i32; 8] = [0, 1, -1, 2, -2, 3, -3, 4];
        let (dx, dz) = (now.warden.feet.x - top.x, now.warden.feet.z - top.z);
        let distance = hypot([dx, dz]);
        if distance <= 0.25 {
            return;
        }
        self.at = if self.idle > SEARCH_AFTER {
            let towards = round(atan2(dz, dx) / FRAC_PI_4) as i32;
            let step = (self.idle - SEARCH_AFTER) / DWELL;
            let turn = TURNS[step as usize % TURNS.len()];
            self.pillar.edge(f64::from(towards + turn) * PI / 4.0)
        } else {
            self.pillar
                .on_top(dx / distance * 0.75, dz / distance * 0.75)
        };
    }

    /// Подозвать к столбу, а если Варден застрял рядом — туда, где его будет видно.
    fn call(&self, now: Now, Kit { noise, events, .. }: &mut Kit, a: &mut Action) -> bool {
        noise.call(now, events, a) || noise.call_to(now, &self.rest, events, a)
    }
}
