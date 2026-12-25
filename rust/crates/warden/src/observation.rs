//! Граница между тактикой и игрой, живой или симулятором: что тактика видит и что решает.

use crate::geom::{Cell, Vec3};
use crate::items::{Inventory, Item, Pickaxe, Use};
use crate::mechanics::Ticks;
use crate::warden::Pose;

/// Всё, кроме блоков: их тактика получает отдельно ([`crate::voxel::World`]).
#[derive(Debug, Clone, Copy)]
pub struct Observation {
    pub tick: Ticks,
    pub me: Me,
    pub warden: Foe,
    /// None — кирки нет.
    pub pickaxe: Option<Pickaxe>,
}

/// Бот.
#[derive(Debug, Clone, Copy)]
pub struct Me {
    pub feet: Vec3,
    pub velocity: Vec3,
    pub on_ground: bool,
    pub eye_y: f64,
    pub health: f64,
    pub absorption: f64,
    pub food: i32,
    pub items: Inventory,
    /// Что в руке используется и сколько тиков.
    pub using: Option<(Use, Ticks)>,
    /// Тиков до следующего броска снежка.
    pub throw_delay: Ticks,
}

/// Варден.
#[derive(Debug, Clone, Copy)]
pub struct Foe {
    pub feet: Vec3,
    pub velocity: Vec3,
    pub pose: Pose,
    pub anger: i32,
    /// Начало последнего заряда Sonic Boom.
    pub charged_at: Option<Ticks>,
    /// Последняя принятая вибрация.
    pub heard_at: Option<Ticks>,
    pub alive: bool,
}

/// Что бот делает в этом тике.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Action {
    /// Куда идти: x и z, длина не больше 1.
    pub movement: Option<(f64, f64)>,
    pub jump: bool,
    pub sneak: bool,
    pub sprint: bool,
    /// Взгляд в градусах: рыскание 0 — на +z, тангаж вниз положительный. None — не менять.
    pub yaw: Option<f64>,
    pub pitch: Option<f64>,
    /// Держать использование предмета; None — отпустить.
    pub using: Option<Use>,
    /// Спустить тетиву.
    pub release: bool,
    pub place: Option<Placement>,
    pub dig: Option<Cell>,
    pub throw_snowball: bool,
}

/// Поставить блок.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub cell: Cell,
    pub item: Item,
}
