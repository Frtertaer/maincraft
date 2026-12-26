//! Места для боя: готовая безопасная клетка, столб или тоннель. Перебираются все клетки, куда может прийти бот.

use super::danger::Danger;
use super::paths::Paths;
use crate::geom::{Cell, Vec3};
use crate::items::{dig_ticks, Inventory, Item, Pickaxe};
use crate::nav::Node;
use crate::voxel::World;
use maincraft_core::math::max;
use std::mem;

/// Место для боя.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Site {
    pub kind: Kind,
    /// Клетка, куда бот приходит: в ней он стоит, строит столб или начинает тоннель.
    pub cell: Cell,
    /// Цена пути до неё, в блоках.
    pub distance: f64,
    /// Тиков на постройку.
    pub work: f64,
    /// Сколько при постройке действий, которые Варден может услышать.
    pub noise: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    /// Готовая безопасная клетка.
    Spot,
    /// Столб из блоков под собой.
    Pillar { height: i32 },
    /// Тоннель 1×2 в скале: Варден в него не помещается.
    Tunnel {
        side: Cell,
        length: i32,
        /// Встанет ли Варден напротив устья, чтобы его было видно; None — ещё не проверено.
        in_line: Option<bool>,
    },
}

impl Kind {
    pub const IDS: [&'static str; 3] = ["spot", "pillar", "tunnel"];

    /// Имя, общее с модулем на JS.
    pub const fn id(self) -> &'static str {
        match self {
            Kind::Spot => Self::IDS[0],
            Kind::Pillar { .. } => Self::IDS[1],
            Kind::Tunnel { .. } => Self::IDS[2],
        }
    }

    /// Высота столба, длина тоннеля.
    pub const fn size(self) -> i32 {
        match self {
            Kind::Spot => 0,
            Kind::Pillar { height } => height,
            Kind::Tunnel { length, .. } => length,
        }
    }
}

impl Site {
    /// Середина места работ: отсюда идёт шум.
    pub fn center(&self) -> Vec3 {
        let at = self.cell.stand();
        match self.kind {
            Kind::Tunnel { side, length, .. } => Vec3::new(
                at.x + f64::from(side.x * length) / 2.0,
                at.y,
                at.z + f64::from(side.z * length) / 2.0,
            ),
            Kind::Spot | Kind::Pillar { .. } => at,
        }
    }

    /// Клетка, из которой бот стреляет: вершина столба, конец тоннеля.
    pub fn stand(&self) -> Cell {
        match self.kind {
            Kind::Spot => self.cell,
            Kind::Pillar { height } => self.cell.up(height),
            Kind::Tunnel { side, length, .. } => {
                self.cell.offset(side.x * length, 0, side.z * length)
            }
        }
    }
}

/// Что разведка уже знает об арене.
#[derive(Debug, Clone, Copy)]
pub struct Known<'a> {
    pub w: &'a World,
    pub danger: &'a Danger,
    pub paths: &'a Paths,
    /// Куда может прийти Варден.
    pub reached: &'a [bool],
}

const SIDES: [Cell; 4] = [
    Cell::new(1, 0, 0),
    Cell::new(-1, 0, 0),
    Cell::new(0, 0, 1),
    Cell::new(0, 0, -1),
];
const MAX_PILLAR: i32 = 34;
const MAX_TUNNEL: i32 = 30;

#[derive(Debug, Clone)]
pub struct SiteSearch {
    pickaxe: Option<Pickaxe>,
    /// Блоки для столба: все и отдельно шерсть (её установку не слышно).
    blocks: i32,
    wool: i32,
    /// Сколько клеток уже просмотрено.
    done: usize,
    /// Проверок с последней порции.
    checks: u32,
    /// Сколько найдено столбов каждой высоты.
    pillars: [u32; MAX_PILLAR as usize + 1],
    pub found: Vec<Site>,
}

impl SiteSearch {
    pub fn new(pickaxe: Option<Pickaxe>) -> Self {
        Self {
            pickaxe,
            blocks: 0,
            wool: 0,
            done: 0,
            checks: 0,
            pillars: [0; MAX_PILLAR as usize + 1],
            found: Vec::new(),
        }
    }

    /// Порция — до 16 000 проверок — и её цена; клетки — от ближних к боту к дальним. None — просмотрены все.
    pub fn step(&mut self, known: Known, items: &Inventory) -> Option<u32> {
        const CHUNK: u32 = 16_000;
        const CHECKS_PER_UNIT: u32 = 160;
        if self.done == 0 {
            self.wool = items[Item::Wool];
            self.blocks = Item::BLOCKS.iter().map(|&item| items[item]).sum();
        }
        while self.checks < CHUNK {
            let Some(&node) = known.paths.order.get(self.done) else {
                break;
            };
            self.done += 1;
            self.checks += 10;
            self.examine(known, node);
        }
        let checks = mem::take(&mut self.checks);
        (checks > 0).then(|| checks.div_ceil(CHECKS_PER_UNIT))
    }

    /// Чем может стать клетка: готовым местом, основанием столба, устьем тоннелей.
    fn examine(&mut self, known: Known, node: Node) {
        let cell = known.w.cell(node);
        let spot = Site {
            kind: Kind::Spot,
            cell,
            distance: known.paths.distance(node),
            work: 0.0,
            noise: 0,
        };
        if known.danger.is_safe(cell) {
            self.found.push(spot);
            return;
        }
        if let Some(height) = self.pillar_height(known, cell) {
            self.found.push(Site {
                kind: Kind::Pillar { height },
                work: f64::from(9 * height + 12),
                noise: (height - self.wool).max(0),
                ..spot
            });
        }
        // устье, куда Варден не приходит, — заведомо не в створе
        let in_line = (!known.reached[node as usize]).then_some(false);
        for side in SIDES {
            if let Some((length, work)) = self.tunnel(known, cell, side) {
                self.found.push(Site {
                    kind: Kind::Tunnel {
                        side,
                        length,
                        in_line,
                    },
                    work,
                    noise: 2 * length,
                    ..spot
                });
            }
        }
    }

    /// Высота безопасного столба на клетке. None — не из чего, негде или таких уже хватает: клетки идут от ближних к
    /// дальним, и следующие того же роста только хуже.
    fn pillar_height(&mut self, Known { w, danger, .. }: Known, c: Cell) -> Option<i32> {
        const ENOUGH: u32 = 6;
        let above = danger.safe_top(c);
        let above = above.map_or(3.0, |top| (top - f64::from(c.y)).ceil());
        let height = max(3.0, above) as i32;
        if height > MAX_PILLAR || height > self.blocks {
            return None;
        }
        let mut is_air = |c: Cell| {
            self.checks += 3;
            !w.is_solid(c)
        };
        if !(0..=height + 1).all(|k| is_air(c.up(k))) {
            return None;
        }
        // с края вершины ноги и голова заходят в соседние столбцы
        for dz in -1..=1 {
            for dx in -1..=1 {
                let beside = c.offset(dx, height, dz);
                if (dx, dz) != (0, 0) && !(is_air(beside) && !w.is_solid(beside.up(1))) {
                    return None;
                }
            }
        }
        let found = &mut self.pillars[height as usize];
        *found += 1;
        (*found <= ENOUGH).then_some(height)
    }

    /// Прямой тоннель до первой безопасной клетки: длина и время работы. Пол и потолок должны быть целы.
    fn tunnel(&mut self, known: Known, mouth: Cell, side: Cell) -> Option<(i32, f64)> {
        /// На пару блоков, кроме самого копания: пауза после блока и шаг вперёд.
        const PAUSE: f64 = 10.0 + 5.0;
        let Known { w, danger, .. } = known;
        let wall = mouth + side;
        if !w.is_solid(wall) || !w.is_solid(wall.up(1)) {
            return None;
        }
        let size = w.size();
        let mut work = 0.0;
        for length in 1..=MAX_TUNNEL {
            self.checks += 10;
            let c = mouth.offset(side.x * length, 0, side.z * length);
            let at_edge = c.x <= 0 || c.z <= 0 || c.x >= size.x - 1 || c.z >= size.z - 1;
            if at_edge || !w.contains(c.up(2)) || !w.is_solid(c.up(-1)) || !w.is_solid(c.up(2)) {
                return None;
            }
            let dig = |c: Cell| dig_ticks(w.get(c), self.pickaxe, true);
            work += dig(c)? + dig(c.up(1))? + PAUSE;
            if length >= 2 && danger.is_safe(c) {
                return Some((length, work));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tactic::Params;
    use crate::voxel::Block;

    #[test]
    fn a_tunnel_reaches_the_first_safe_cell_and_is_never_shorter_than_two() {
        let w = World::new(Cell::new(64, 16, 16), Block::Deepslate);
        let mut danger = Danger::new(w.size(), &Params::default());
        danger.add(Cell::new(20, 8, 8));
        while danger.spread().is_some() {}
        let known = Known {
            w: &w,
            danger: &danger,
            paths: &Paths::new(&w),
            reached: &[],
        };
        // Варден не достаёт до x = 37 и дальше
        let lengths = [30, 35, 36].map(|x| {
            let found = SiteSearch::new(None).tunnel(known, Cell::new(x, 8, 8), SIDES[0]);
            found.map(|(length, _)| length)
        });
        assert_eq!(lengths, [Some(7), Some(2), Some(2)]);
    }
}
