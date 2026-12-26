//! Стрелы и снежки в полёте (`AbstractArrow.tick`, `ThrowableProjectile.tick`).
//!
//! За тик снаряд проходит отрезок, равный скорости; если он упёрся в блок или задел цель, полёт закончен. Иначе скорость
//! убывает на 1 %, а вертикальная ещё и на гравитацию.

use crate::geom::{Aabb, Cell, Vec3};
use crate::mechanics::{Flight, Ticks, ARROW, HITBOX_MARGIN, SHOT_SPREAD, SNOWBALL};
use crate::voxel::World;
use maincraft_core::math::{cos, sin};
use maincraft_core::Rng;
use std::f64::consts::PI;

/// Дольше стрела летит, только если ушла за пределы арены.
const MAX_AGE: Ticks = 400;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Arrow {
        /// Уровень Силы на луке.
        power: i32,
        /// Полная натяжка.
        crit: bool,
    },
    Snowball,
}

impl Kind {
    pub const fn flight(self) -> Flight {
        match self {
            Kind::Arrow { .. } => ARROW,
            Kind::Snowball => SNOWBALL,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Hit {
    /// Точка попадания и скорость снаряда.
    Target {
        at: Vec3,
        speed: f64,
    },
    Block(Cell),
}

#[derive(Debug, Clone)]
pub struct Projectile {
    pub kind: Kind,
    pub at: Vec3,
    pub velocity: Vec3,
    age: Ticks,
}

impl Projectile {
    pub fn new(kind: Kind, at: Vec3, velocity: Vec3) -> Self {
        Self {
            kind,
            at,
            velocity,
            age: 0,
        }
    }

    /// Ещё не летел: в первом тике раздаётся звук выстрела.
    pub fn is_new(&self) -> bool {
        self.age == 0
    }

    pub fn is_lost(&self) -> bool {
        self.age > MAX_AGE
    }

    /// Тик полёта. target — бокс цели.
    pub fn fly(&mut self, w: &World, target: Option<&Aabb>) -> Option<Hit> {
        self.age += 1;
        let flight = self.kind.flight();
        fly(w, flight, &mut self.at, &mut self.velocity, target)
    }
}

/// Тик полёта: либо попадание, либо новое место и скорость.
pub fn fly(
    w: &World,
    flight: Flight,
    at: &mut Vec3,
    velocity: &mut Vec3,
    target: Option<&Aabb>,
) -> Option<Hit> {
    let to = *at + *velocity;
    let block = w.first_solid(*at, to);
    let entry = target.and_then(|b| b.grown(HITBOX_MARGIN, HITBOX_MARGIN).segment_entry(*at, to));
    if let Some(t) = entry.filter(|&t| block.is_none_or(|b| t <= b.t)) {
        return Some(Hit::Target {
            at: at.lerp(to, t),
            speed: velocity.length(),
        });
    }
    if let Some(block) = block {
        return Some(Hit::Block(block.cell));
    }
    *at = to;
    velocity.x *= flight.drag;
    velocity.y = velocity.y * flight.drag - flight.gravity;
    velocity.z *= flight.drag;
    None
}

/// Направление взгляда: рыскание 0 — на +z, тангаж вниз положительный, в градусах.
pub fn look(yaw: f64, pitch: f64) -> Vec3 {
    let (yaw, pitch) = (yaw * PI / 180.0, pitch * PI / 180.0);
    Vec3::new(-sin(yaw) * cos(pitch), -sin(pitch), cos(yaw) * cos(pitch))
}

/// Скорость вылета с разбросом (`Projectile.getMovementToShoot`).
pub fn launch(look: Vec3, speed: f64, rng: &mut Rng) -> Vec3 {
    let d = look.normalized();
    let mut scatter = |v: f64| {
        let triangle = rng.float() - rng.float();
        (v + SHOT_SPREAD * triangle) * speed
    };
    let (x, y, z) = (scatter(d.x), scatter(d.y), scatter(d.z));
    Vec3::new(x, y, z)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voxel::Block;

    fn world() -> World {
        let mut w = World::new(Cell::new(40, 10, 5), Block::Air);
        w.fill(Cell::new(30, 0, 0), Cell::new(30, 9, 4), Block::Bricks);
        w
    }

    fn shoot(target: Option<Aabb>) -> Option<Hit> {
        let w = world();
        let arrow = Kind::Arrow {
            power: 0,
            crit: false,
        };
        let from = Vec3::new(1.0, 5.0, 2.5);
        let mut p = Projectile::new(arrow, from, look(-90.0, 0.0));
        p.velocity.x *= 3.0;
        (0..40).find_map(|_| p.fly(&w, target.as_ref()))
    }

    #[test]
    fn an_arrow_drops_until_it_meets_the_wall() {
        let Some(Hit::Block(cell)) = shoot(None) else {
            panic!("мимо стены");
        };
        assert!(cell.x == 30 && cell.y < 5);
    }

    #[test]
    fn the_target_in_front_of_the_wall_is_hit() {
        let target = Aabb::standing(Vec3::new(28.0, 3.0, 2.5), 0.9, 2.9);
        let Some(Hit::Target { at, speed }) = shoot(Some(target)) else {
            panic!("мимо цели");
        };
        assert!((at.x - (28.0 - 0.45 - 0.3)).abs() < 1e-9);
        assert!(speed > 2.5 && speed < 3.0);
    }
}
