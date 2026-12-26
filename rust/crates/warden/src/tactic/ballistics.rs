//! Полёт снаряда без разброса: во что он попадёт и куда для этого смотреть. Сам полёт — тот же, что в симуляторе.

use crate::geom::{Aabb, Vec3};
use crate::mechanics::{Flight, Ticks};
use crate::projectile::{fly, look, Hit};
use crate::voxel::World;
use maincraft_core::math::{atan2, cos, hypot, sin};
use std::f64::consts::PI;

const DEGREES: f64 = 180.0 / PI;
/// Дольше стрела до цели не летит.
const MAX_FLIGHT: Ticks = 120;

/// Взгляд, при котором снаряд проходит через точку, и время полёта до неё.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Aim {
    pub yaw: f64,
    pub pitch: f64,
    pub ticks: f64,
}

/// Рыскание в сторону (dx, dz), в градусах.
pub fn yaw_to(dx: f64, dz: f64) -> f64 {
    atan2(-dx, dz) * DEGREES
}

/// Скорость снаряда, выпущенного по взгляду.
pub fn aimed(flight: Flight, yaw: f64, pitch: f64) -> Vec3 {
    look(yaw, pitch).scaled(flight.speed)
}

/// Во что попадёт снаряд и на каком тике. None — ни во что за отведённое время.
pub fn trace(
    w: &World,
    flight: Flight,
    mut at: Vec3,
    mut velocity: Vec3,
    target: &Aabb,
    max_ticks: Ticks,
) -> Option<(Hit, Ticks)> {
    (1..=max_ticks).find_map(|tick| {
        fly(w, flight, &mut at, &mut velocity, Some(target)).map(|hit| (hit, tick))
    })
}

/// Попадёт ли в цель раньше, чем в блок.
pub fn reaches(w: &World, flight: Flight, from: Vec3, velocity: Vec3, target: &Aabb) -> bool {
    let end = trace(w, flight, from, velocity, target, MAX_FLIGHT);
    matches!(end, Some((Hit::Target { .. }, _)))
}

/// Высота (от точки вылета) и время, когда снаряд удалился по горизонтали на range. None — не долетел.
fn height_at_range(flight: Flight, pitch: f64, range: f64) -> Option<(f64, f64)> {
    let pitch = pitch / DEGREES;
    let mut along = flight.speed * cos(pitch);
    let mut rise = -flight.speed * sin(pitch);
    let (mut distance, mut height) = (0.0, 0.0);
    for tick in 0..MAX_FLIGHT {
        let (next_distance, next_height) = (distance + along, height + rise);
        if next_distance >= range {
            let part = if along > 0.0 {
                (range - distance) / along
            } else {
                0.0
            };
            let height = height + (next_height - height) * part;
            return Some((height, f64::from(tick) + part));
        }
        (distance, height) = (next_distance, next_height);
        along *= flight.drag;
        rise = rise * flight.drag - flight.gravity;
    }
    None
}

/// Тангаж настильной траектории через точку на расстоянии range и высоте height и время до неё.
/// Делением пополам от 90° вниз (снаряд ниже цели) до 45° вверх (самый дальний полёт).
fn pitch_to(flight: Flight, range: f64, height: f64) -> Option<(f64, f64)> {
    let above = |pitch| {
        height_at_range(flight, pitch, range).map_or(f64::NEG_INFINITY, |(y, _)| y - height)
    };
    let (mut low, mut high) = (90.0, -45.0);
    if above(high) < 0.0 || above(low) > 0.0 {
        return None;
    }
    for _ in 0..40 {
        let middle = (low + high) / 2.0;
        if above(middle) > 0.0 {
            high = middle;
        } else {
            low = middle;
        }
    }
    let pitch = (low + high) / 2.0;
    let ticks = height_at_range(flight, pitch, range).map_or(f64::INFINITY, |(_, ticks)| ticks);
    Some((pitch, ticks))
}

/// Прицел в неподвижную точку. None — не достать.
pub fn aim_at(flight: Flight, from: Vec3, to: Vec3) -> Option<Aim> {
    let d = to - from;
    let range = hypot([d.x, d.z]);
    if range < 0.05 {
        return Some(Aim {
            yaw: 0.0,
            pitch: if to.y < from.y { 90.0 } else { -90.0 },
            ticks: d.y.abs() / flight.speed,
        });
    }
    let (pitch, ticks) = pitch_to(flight, range, d.y)?;
    Some(Aim {
        yaw: yaw_to(d.x, d.z),
        pitch,
        ticks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Cell;
    use crate::mechanics::{ARROW, SNOWBALL};
    use crate::voxel::Block;

    fn field() -> World {
        let mut w = World::new(Cell::new(60, 30, 9), Block::Air);
        w.fill(Cell::default(), Cell::new(59, 0, 8), Block::Deepslate);
        w
    }

    #[test]
    fn an_aimed_shot_reaches_its_target() {
        let w = field();
        let from = Vec3::new(2.5, 20.0, 4.5);
        for (flight, x) in [(ARROW, 40.0), (ARROW, 3.0), (SNOWBALL, 20.0)] {
            let to = Vec3::new(x, 2.0, 5.5);
            let aim = aim_at(flight, from, to).expect("достаёт");
            let target = Aabb::standing(to.up(-0.5), 0.9, 1.0);
            let velocity = aimed(flight, aim.yaw, aim.pitch);
            assert!(reaches(&w, flight, from, velocity, &target), "{x}");
        }
    }

    #[test]
    fn a_wall_stops_the_shot() {
        let mut w = field();
        w.fill(Cell::new(10, 1, 0), Cell::new(10, 29, 8), Block::Bricks);
        let (from, to) = (Vec3::new(2.5, 3.0, 4.5), Vec3::new(20.0, 2.0, 4.5));
        let aim = aim_at(ARROW, from, to).expect("достаёт");
        let velocity = aimed(ARROW, aim.yaw, aim.pitch);
        let target = Aabb::standing(to, 0.9, 2.9);
        assert!(!reaches(&w, ARROW, from, velocity, &target));
    }

    #[test]
    fn too_far_is_out_of_reach() {
        let from = Vec3::default();
        assert_eq!(aim_at(SNOWBALL, from, Vec3::new(500.0, 0.0, 0.0)), None);
        let up = aim_at(ARROW, from, Vec3::new(0.0, 6.0, 0.0)).expect("над головой");
        assert_eq!((up.pitch, up.ticks), (-90.0, 2.0));
    }
}
