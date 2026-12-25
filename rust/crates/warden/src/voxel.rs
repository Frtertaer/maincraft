//! Воксельный мир арены: столкновения бокса по осям (как `Entity.collide`), луч по клеткам для видимости и снарядов,
//! перекрытие вибраций шерстью.

use crate::geom::{floor, Aabb, Axis, Cell, Vec3};
use maincraft_core::math::{max, min};

/// Касание гранью — не пересечение.
const EPS: f64 = 1e-7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Block {
    Air,
    Deepslate,
    Bricks,
    Wool,
    Cobbled,
    Bedrock,
    Sculk,
    Shrieker,
}

impl Block {
    const ALL: [Block; 8] = [
        Block::Air,
        Block::Deepslate,
        Block::Bricks,
        Block::Wool,
        Block::Cobbled,
        Block::Bedrock,
        Block::Sculk,
        Block::Shrieker,
    ];

    /// По номеру: они общие с модулем на JS. Незнакомый — бедрок: не сломать и не пройти.
    pub fn from_id(id: u8) -> Self {
        Self::ALL
            .get(usize::from(id))
            .copied()
            .unwrap_or(Block::Bedrock)
    }

    /// Твёрдость; None — ломать нечего или не сломать.
    pub const fn hardness(self) -> Option<f64> {
        match self {
            Block::Deepslate | Block::Shrieker => Some(3.0),
            Block::Bricks | Block::Cobbled => Some(3.5),
            Block::Wool => Some(0.8),
            Block::Sculk => Some(0.2),
            Block::Air | Block::Bedrock => None,
        }
    }

    pub const fn needs_pickaxe(self) -> bool {
        matches!(self, Block::Deepslate | Block::Bricks | Block::Cobbled)
    }

    /// Шерсть глушит вибрации, которые её касаются, и не пропускает чужие
    /// (теги `dampens_vibrations` и `occludes_vibration_signals`). Камень вибрациям не помеха.
    pub const fn muffles(self) -> bool {
        matches!(self, Block::Wool)
    }
}

/// Клетка, в которой остановился луч.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RayHit {
    pub cell: Cell,
    /// Доля отрезка до входа в клетку.
    pub t: f64,
}

/// Первая клетка на отрезке, для которой `stop` ответил «да» (Amanatides — Woo).
pub fn raycast(from: Vec3, to: Vec3, mut stop: impl FnMut(Cell) -> bool) -> Option<RayHit> {
    /// Шаг по оси, доля отрезка на одну клетку и до первой границы.
    fn axis(from: f64, d: f64) -> (i32, f64, f64) {
        let cell = from.floor();
        if d > 0.0 {
            let per_cell = (1.0 / d).abs();
            (1, per_cell, (cell + 1.0 - from) * per_cell)
        } else if d < 0.0 {
            let per_cell = (1.0 / d).abs();
            (-1, per_cell, (from - cell) * per_cell)
        } else {
            (0, f64::INFINITY, f64::INFINITY)
        }
    }

    let d = to - from;
    let (step_x, delta_x, mut next_x) = axis(from.x, d.x);
    let (step_y, delta_y, mut next_y) = axis(from.y, d.y);
    let (step_z, delta_z, mut next_z) = axis(from.z, d.z);
    let end = to.cell();
    let mut cell = from.cell();
    let mut t = 0.0;
    for _ in 0..4096 {
        if stop(cell) {
            return Some(RayHit { cell, t });
        }
        if cell == end {
            return None;
        }
        if next_x < next_y && next_x < next_z {
            t = next_x;
            next_x += delta_x;
            cell.x += step_x;
        } else if next_y < next_z {
            t = next_y;
            next_y += delta_y;
            cell.y += step_y;
        } else {
            t = next_z;
            next_z += delta_z;
            cell.z += step_z;
        }
        if t > 1.0 {
            return None;
        }
    }
    None
}

/// Мир — прямоугольник из блоков. Хранятся их номера, те же байты, что в `World.cells` на JS: их можно копировать целиком.
#[derive(Debug, Clone)]
pub struct World {
    size: Cell,
    blocks: Vec<u8>,
}

impl World {
    pub fn new(size: Cell, fill: Block) -> Self {
        let n = [size.x, size.y, size.z].map(|side| usize::try_from(side).expect("размер мира"));
        Self {
            size,
            blocks: vec![fill as u8; n.iter().product()],
        }
    }

    pub fn size(&self) -> Cell {
        self.size
    }

    /// Номера блоков по номеру клетки: x растёт быстрее всего, затем z, затем y.
    pub fn blocks(&self) -> &[u8] {
        &self.blocks
    }

    pub fn blocks_mut(&mut self) -> &mut [u8] {
        &mut self.blocks
    }

    pub const fn contains(&self, c: Cell) -> bool {
        c.x >= 0
            && c.y >= 0
            && c.z >= 0
            && c.x < self.size.x
            && c.y < self.size.y
            && c.z < self.size.z
    }

    /// Номер клетки. Она должна лежать в мире.
    pub const fn id(&self, c: Cell) -> u32 {
        ((c.y * self.size.z + c.z) * self.size.x + c.x) as u32
    }

    pub const fn cell(&self, id: u32) -> Cell {
        let id = id as i32;
        let row = id / self.size.x;
        Cell::new(id % self.size.x, row / self.size.z, row % self.size.z)
    }

    /// За пределами мира — бедрок: арена замкнута.
    pub fn get(&self, c: Cell) -> Block {
        if self.contains(c) {
            Block::from_id(self.blocks[self.id(c) as usize])
        } else {
            Block::Bedrock
        }
    }

    /// Поставить блок. За пределами мира ничего не меняется.
    pub fn set(&mut self, c: Cell, block: Block) {
        if self.contains(c) {
            let id = self.id(c) as usize;
            self.blocks[id] = block as u8;
        }
    }

    /// Заполнить блоком прямоугольник, границы включительно.
    pub fn fill(&mut self, from: Cell, to: Cell, block: Block) {
        for y in from.y..=to.y {
            for z in from.z..=to.z {
                for x in from.x..=to.x {
                    self.set(Cell::new(x, y, z), block);
                }
            }
        }
    }

    pub fn is_solid(&self, c: Cell) -> bool {
        self.get(c) != Block::Air
    }

    /// Задевает ли бокс твёрдый блок.
    pub fn collides(&self, b: &Aabb) -> bool {
        let cells = |axis| floor(b.min.axis(axis) + EPS)..=floor(b.max.axis(axis) - EPS);
        cells(Axis::Y).any(|y| {
            cells(Axis::Z).any(|z| cells(Axis::X).any(|x| self.is_solid(Cell::new(x, y, z))))
        })
    }

    /// Насколько бокс сдвинется вдоль оси, если хочет сдвинуться на d: до первого твёрдого блока.
    pub fn clip(&self, b: &Aabb, axis: Axis, d: f64) -> f64 {
        if d == 0.0 {
            return 0.0;
        }
        let cells = |axis| floor(b.min.axis(axis) + EPS)..=floor(b.max.axis(axis) - EPS);
        let (across, along) = match axis {
            Axis::X => (cells(Axis::Y), cells(Axis::Z)),
            Axis::Y => (cells(Axis::X), cells(Axis::Z)),
            Axis::Z => (cells(Axis::X), cells(Axis::Y)),
        };
        let wall = |a: i32| {
            across.clone().any(|p| {
                along.clone().any(|q| {
                    self.is_solid(match axis {
                        Axis::X => Cell::new(a, p, q),
                        Axis::Y => Cell::new(p, a, q),
                        Axis::Z => Cell::new(p, q, a),
                    })
                })
            })
        };
        if d > 0.0 {
            let edge = b.max.axis(axis);
            let mut ahead = floor(edge - EPS) + 1..=floor(edge + d - EPS);
            ahead
                .find(|&a| wall(a))
                .map_or(d, |a| max(0.0, min(d, f64::from(a) - edge)))
        } else {
            let edge = b.min.axis(axis);
            let ahead = floor(edge + d + EPS)..=floor(edge + EPS) - 1;
            ahead
                .rev()
                .find(|&a| wall(a))
                .map_or(d, |a| min(0.0, max(d, f64::from(a + 1) - edge)))
        }
    }

    pub fn first_solid(&self, from: Vec3, to: Vec3) -> Option<RayHit> {
        raycast(from, to, |c| self.is_solid(c))
    }

    pub fn line_of_sight(&self, from: Vec3, to: Vec3) -> bool {
        self.first_solid(from, to).is_none()
    }

    /// `VibrationSystem.Listener.isOccluded`: из центра клетки источника идут шесть лучей, сдвинутых на 1e-5 вдоль осей;
    /// вибрация перекрыта, только если все шесть упёрлись в шерсть.
    pub fn vibration_occluded(&self, source: Vec3, listener: Vec3) -> bool {
        let (from, to) = (source.cell().center(), listener.cell().center());
        Cell::SIDES
            .into_iter()
            .all(|side| raycast(from.along(side, 1e-5), to, |c| self.get(c).muffles()).is_some())
    }

    /// Можно ли навести прицел на блок из глаз: хотя бы одна его открытая грань видна.
    pub fn can_target(&self, eye: Vec3, block: Cell) -> bool {
        Cell::SIDES.into_iter().any(|side| {
            let face = block.center().along(side, 0.499);
            !self.is_solid(block + side)
                && raycast(eye, face, |c| c != block && self.is_solid(c)).is_none()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn floor_world() -> World {
        let mut w = World::new(Cell::new(8, 6, 8), Block::Air);
        w.fill(Cell::default(), Cell::new(7, 0, 7), Block::Deepslate);
        w
    }

    #[test]
    fn ids_and_cells_agree() {
        let w = World::new(Cell::new(5, 3, 7), Block::Air);
        for id in 0..w.blocks().len() as u32 {
            assert_eq!(w.id(w.cell(id)), id);
        }
        assert_eq!(w.get(Cell::new(5, 0, 0)), Block::Bedrock);
    }

    #[test]
    fn a_falling_box_stops_at_the_floor() {
        let w = floor_world();
        let b = Aabb::standing(Vec3::new(4.0, 1.3, 4.0), 0.6, 1.8);
        assert_eq!(w.clip(&b, Axis::Y, -1.0), 1.0 - 1.3);
        assert_eq!(w.clip(&b, Axis::X, 0.5), 0.5);
        assert!(!w.collides(&b));
    }

    #[test]
    fn only_wool_muffles() {
        let mut w = floor_world();
        let (a, b) = (Vec3::new(1.5, 2.5, 4.5), Vec3::new(6.5, 2.5, 4.5));
        w.fill(Cell::new(4, 1, 0), Cell::new(4, 5, 7), Block::Bricks);
        assert!(!w.vibration_occluded(a, b) && !w.line_of_sight(a, b));
        w.fill(Cell::new(4, 1, 0), Cell::new(4, 5, 7), Block::Wool);
        assert!(w.vibration_occluded(a, b));
    }
}
