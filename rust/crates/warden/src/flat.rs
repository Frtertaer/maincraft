//! Наблюдение, действие и сводка числами: так тактика обменивается с JS через WebAssembly и так её сверяют с модулем
//! на JS. Предметы, позы, стадии — номером в списке из [`names`]; чего нет — −1.
//!
//! Второй конец — `modules/warden-killer/wasm/controller.js`: порядок чисел там и здесь один.

use crate::geom::{Cell, Vec3};
use crate::items::{Inventory, Item, Pickaxe, Use};
use crate::mechanics::Ticks;
use crate::observation::{Action, Foe, Me, Observation};
use crate::tactic::{Events, Kind, Mode, Params, Phase, Tactic};
use crate::warden::Pose;

/// Списки имён в JSON. Экранировать нечего: в именах только латиница, цифры, `_` и `:`.
pub fn names() -> String {
    let list = |name: &str, ids: &[&str]| format!("\"{name}\":[\"{}\"]", ids.join("\",\""));
    let lists = [
        list("params", Params::NAMES),
        list("items", &Item::ALL.map(Item::id)),
        list(
            "uses",
            &Use::ALL.map(Use::id).each_ref().map(String::as_str),
        ),
        list("poses", &Pose::ALL.map(Pose::id)),
        list("phases", &Phase::ALL.map(Phase::id)),
        list("modes", &Mode::ALL.map(Mode::id)),
        list("sites", &Kind::IDS),
        list("events", &Events::default().named().map(|(name, _)| name)),
    ];
    format!("{{{}}}", lists.join(","))
}

/// Номер в списке; −1 — нет такого.
pub fn index_in<T: PartialEq>(all: &[T], what: Option<T>) -> f64 {
    let i = what.and_then(|what| all.iter().position(|one| *one == what));
    i.map_or(-1.0, |i| i as f64)
}

/// Читает числа по порядку.
struct Numbers<'a>(std::slice::Iter<'a, f64>);

impl Numbers<'_> {
    fn number(&mut self) -> f64 {
        *self.0.next().expect("чисел меньше, чем нужно")
    }

    fn int(&mut self) -> i32 {
        self.number() as i32
    }

    fn flag(&mut self) -> bool {
        self.number() != 0.0
    }

    fn point(&mut self) -> Vec3 {
        let (x, y, z) = (self.number(), self.number(), self.number());
        Vec3::new(x, y, z)
    }

    fn tick(&mut self) -> Option<Ticks> {
        Some(self.int()).filter(|&t| t >= 0)
    }

    fn one_of<T: Copy>(&mut self, all: &[T]) -> Option<T> {
        let i = usize::try_from(self.int()).ok()?;
        all.get(i).copied()
    }
}

/// Наблюдение; порядок чисел — тот, в котором они здесь читаются.
pub fn observation(numbers: &[f64]) -> Observation {
    read_observation(&mut Numbers(numbers.iter()))
}

/// Начало боя: первое наблюдение, а за ним числа тактики. NaN — значение по умолчанию.
pub fn beginning(numbers: &[f64]) -> (Observation, Params) {
    let mut n = Numbers(numbers.iter());
    let first = read_observation(&mut n);
    let mut params = Params::default();
    for value in params.values_mut() {
        let given = n.number();
        if !given.is_nan() {
            *value = given;
        }
    }
    (first, params)
}

fn read_observation(n: &mut Numbers) -> Observation {
    let tick = n.int();
    let me = Me {
        feet: n.point(),
        velocity: n.point(),
        on_ground: n.flag(),
        eye_y: n.number(),
        health: n.number(),
        absorption: n.number(),
        food: n.int(),
        throw_delay: n.int(),
        using: {
            let (using, ticks) = (n.one_of(&Use::ALL), n.int());
            using.map(|u| (u, ticks))
        },
        items: Inventory::with(&Item::ALL.map(|item| (item, n.int()))),
    };
    let warden = Foe {
        feet: n.point(),
        velocity: n.point(),
        pose: n.one_of(&Pose::ALL).unwrap_or(Pose::Standing),
        anger: n.int(),
        charged_at: n.tick(),
        heard_at: n.tick(),
        alive: n.flag(),
    };
    let (speed, efficiency) = (n.number(), n.int());
    Observation {
        tick,
        me,
        warden,
        pickaxe: (speed > 0.0).then_some(Pickaxe { speed, efficiency }),
    }
}

fn flag(on: bool) -> f64 {
    f64::from(u8::from(on))
}

fn corner(c: Option<Cell>) -> [f64; 3] {
    let Vec3 { x, y, z } = c.unwrap_or_default().corner();
    [x, y, z]
}

/// Действие. Перед тем, чего может не быть, — признак, есть ли оно; если нет, то дальше нули.
pub fn action(a: &Action) -> [f64; 21] {
    let (move_x, move_z) = a.movement.unwrap_or_default();
    let [place_x, place_y, place_z] = corner(a.place.map(|p| p.cell));
    let [dig_x, dig_y, dig_z] = corner(a.dig);
    [
        flag(a.movement.is_some()),
        move_x,
        move_z,
        flag(a.jump),
        flag(a.sneak),
        flag(a.sprint),
        flag(a.yaw.is_some()),
        a.yaw.unwrap_or_default(),
        flag(a.pitch.is_some()),
        a.pitch.unwrap_or_default(),
        index_in(&Use::ALL, a.using),
        flag(a.release),
        flag(a.throw_snowball),
        index_in(&Item::ALL, a.place.map(|p| p.item)),
        place_x,
        place_y,
        place_z,
        flag(a.dig.is_some()),
        dig_x,
        dig_y,
        dig_z,
    ]
}

/// Чем занята тактика: стадия, режим в укрытии, вид выбранного места.
pub fn status(tactic: &Tactic) -> [f64; 3] {
    [
        index_in(&Phase::ALL, Some(tactic.phase())),
        index_in(&Mode::ALL, tactic.mode()),
        index_in(&Kind::IDS, tactic.site().map(|site| site.kind.id())),
    ]
}

/// Сводка: клетка и размер выбранного места (нет его — нули), сколько мест нашла разведка, счётчики событий.
pub fn summary(tactic: &Tactic) -> Vec<f64> {
    let site = tactic.site();
    let mut numbers = corner(site.map(|site| site.cell)).to_vec();
    numbers.push(site.map_or(0, |site| site.kind.size()).into());
    numbers.push(tactic.sites_found() as f64);
    numbers.extend(tactic.events().named().map(|(_, value)| value));
    numbers
}
