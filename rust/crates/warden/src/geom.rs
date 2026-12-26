//! Точки, клетки и боксы. Порядок действий с плавающей точкой — как в модуле на JS: сверка идёт до последнего бита.

use maincraft_core::math::{hypot, max};
use std::ops::{Add, Sub};

/// Клетка с этой координатой: `Math.floor`.
pub fn floor(x: f64) -> i32 {
    x.floor() as i32
}

/// Точка или вектор, в блоках.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    pub fn cell(self) -> Cell {
        Cell::new(floor(self.x), floor(self.y), floor(self.z))
    }

    /// Клетка ног стоящего: высота после сложений бывает на волосок ниже целой.
    pub fn feet_cell(self) -> Cell {
        Cell::new(floor(self.x), floor(self.y + 1e-6), floor(self.z))
    }

    pub fn length2(self) -> f64 {
        self.x * self.x + self.y * self.y + self.z * self.z
    }

    pub fn length(self) -> f64 {
        hypot([self.x, self.y, self.z])
    }

    pub fn distance(self, to: Self) -> f64 {
        (self - to).length()
    }

    /// Тот же вектор единичной длины; нулевой остаётся нулевым.
    pub fn normalized(self) -> Self {
        let length = self.length();
        if length == 0.0 {
            return self;
        }
        Self::new(self.x / length, self.y / length, self.z / length)
    }

    /// `Entity.closerThan`: строго ближе и по горизонтали, и по вертикали.
    pub fn is_within(self, to: Self, (flat, vertical): (f64, f64)) -> bool {
        let d = to - self;
        d.x * d.x + d.z * d.z < flat * flat && d.y * d.y < vertical * vertical
    }

    /// Расстояние по горизонтали.
    pub fn flat_distance(self, to: Self) -> f64 {
        hypot([self.x - to.x, self.z - to.z])
    }

    /// Точка на отрезке до `to`: t = 0 — здесь, 1 — там.
    pub fn lerp(self, to: Self, t: f64) -> Self {
        let d = to - self;
        Self::new(self.x + d.x * t, self.y + d.y * t, self.z + d.z * t)
    }

    pub fn axis(self, axis: Axis) -> f64 {
        match axis {
            Axis::X => self.x,
            Axis::Y => self.y,
            Axis::Z => self.z,
        }
    }

    pub fn with_y(self, y: f64) -> Self {
        Self { y, ..self }
    }

    pub fn up(self, dy: f64) -> Self {
        self.with_y(self.y + dy)
    }

    pub fn scaled(self, k: f64) -> Self {
        Self::new(self.x * k, self.y * k, self.z * k)
    }

    /// Сдвиг на d в сторону side — одного из [`Cell::SIDES`].
    pub fn along(self, side: Cell, d: f64) -> Self {
        let side = side.corner();
        Self::new(
            self.x + side.x * d,
            self.y + side.y * d,
            self.z + side.z * d,
        )
    }
}

impl Add for Vec3 {
    type Output = Self;

    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
}

impl Sub for Vec3 {
    type Output = Self;

    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
}

/// Клетка мира.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Cell {
    pub x: i32,
    pub y: i32,
    pub z: i32,
}

impl Cell {
    /// Шесть соседей по граням — как сдвиги.
    pub const SIDES: [Self; 6] = [
        Self::new(1, 0, 0),
        Self::new(-1, 0, 0),
        Self::new(0, 1, 0),
        Self::new(0, -1, 0),
        Self::new(0, 0, 1),
        Self::new(0, 0, -1),
    ];

    pub const fn new(x: i32, y: i32, z: i32) -> Self {
        Self { x, y, z }
    }

    pub const fn offset(self, dx: i32, dy: i32, dz: i32) -> Self {
        Self::new(self.x + dx, self.y + dy, self.z + dz)
    }

    pub const fn up(self, dy: i32) -> Self {
        self.offset(0, dy, 0)
    }

    pub const fn at_height(self, y: i32) -> Self {
        Self { y, ..self }
    }

    pub fn corner(self) -> Vec3 {
        Vec3::new(f64::from(self.x), f64::from(self.y), f64::from(self.z))
    }

    pub fn center(self) -> Vec3 {
        self.corner() + Vec3::new(0.5, 0.5, 0.5)
    }

    /// Ноги существа, которое стоит посередине клетки.
    pub fn stand(self) -> Vec3 {
        self.center().with_y(f64::from(self.y))
    }

    /// Квадрат расстояния между клетками.
    pub const fn distance2(self, to: Self) -> i32 {
        let (dx, dy, dz) = (self.x - to.x, self.y - to.y, self.z - to.z);
        dx * dx + dy * dy + dz * dz
    }

    /// Расстояние от точки до ближайшей точки блока.
    pub fn distance_from(self, p: Vec3) -> f64 {
        let lo = self.corner();
        let gap = |lo: f64, p: f64| max(max(lo - p, 0.0), p - (lo + 1.0));
        let (dx, dy, dz) = (gap(lo.x, p.x), gap(lo.y, p.y), gap(lo.z, p.z));
        (dx * dx + dy * dy + dz * dz).sqrt()
    }
}

impl Add for Cell {
    type Output = Self;

    fn add(self, o: Self) -> Self {
        self.offset(o.x, o.y, o.z)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    X,
    Y,
    Z,
}

/// Бокс со сторонами вдоль осей.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Aabb {
    pub min: Vec3,
    pub max: Vec3,
}

impl Aabb {
    /// Бокс существа ростом height и шириной width, ноги которого в точке feet.
    pub fn standing(feet: Vec3, width: f64, height: f64) -> Self {
        let h = width / 2.0;
        Self {
            min: Vec3::new(feet.x - h, feet.y, feet.z - h),
            max: Vec3::new(feet.x + h, feet.y + height, feet.z + h),
        }
    }

    /// Середина основания.
    pub fn base(&self) -> Vec3 {
        Vec3::new(
            (self.min.x + self.max.x) / 2.0,
            self.min.y,
            (self.min.z + self.max.z) / 2.0,
        )
    }

    pub fn block(c: Cell) -> Self {
        Self {
            min: c.corner(),
            max: c.offset(1, 1, 1).corner(),
        }
    }

    /// Шире на r по горизонтали и на ry вверх и вниз.
    pub fn grown(self, r: f64, ry: f64) -> Self {
        let d = Vec3::new(r, ry, r);
        Self {
            min: self.min - d,
            max: self.max + d,
        }
    }

    pub fn moved(self, d: Vec3) -> Self {
        Self {
            min: self.min + d,
            max: self.max + d,
        }
    }

    pub fn intersects(&self, o: &Self) -> bool {
        self.min.x < o.max.x
            && self.max.x > o.min.x
            && self.min.y < o.max.y
            && self.max.y > o.min.y
            && self.min.z < o.max.z
            && self.max.z > o.min.z
    }

    /// Доля отрезка, на которой он входит в бокс (0 — начало уже внутри).
    pub fn segment_entry(&self, from: Vec3, to: Vec3) -> Option<f64> {
        let (mut enter, mut exit) = (0.0, 1.0);
        for axis in [Axis::X, Axis::Y, Axis::Z] {
            let o = from.axis(axis);
            let d = to.axis(axis) - o;
            let (lo, hi) = (self.min.axis(axis), self.max.axis(axis));
            if d.abs() < 1e-12 {
                if o < lo || o > hi {
                    return None;
                }
                continue;
            }
            let (a, b) = ((lo - o) / d, (hi - o) / d);
            let (near, far) = if a > b { (b, a) } else { (a, b) };
            if near > enter {
                enter = near;
            }
            if far < exit {
                exit = far;
            }
            if enter > exit {
                return None;
            }
        }
        Some(enter)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segment_meets_the_box_once() {
        let b = Aabb::standing(Vec3::new(5.0, 0.0, 0.0), 2.0, 2.0);
        let y1 = Vec3::new(0.0, 1.0, 0.0);
        assert_eq!(b.segment_entry(y1, Vec3::new(8.0, 1.0, 0.0)), Some(0.5));
        assert_eq!(b.segment_entry(y1, Vec3::new(3.9, 1.0, 0.0)), None);
        assert_eq!(b.segment_entry(b.min, y1), Some(0.0));
    }

    #[test]
    fn distance_to_a_block_is_zero_inside() {
        let c = Cell::new(-1, 2, 0);
        assert_eq!(c.distance_from(c.center()), 0.0);
        assert_eq!(c.distance_from(Vec3::new(3.0, 7.0, 0.5)), 5.0);
    }
}
