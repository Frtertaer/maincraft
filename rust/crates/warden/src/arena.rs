//! Арены древнего города, одинаковые для одного сида.
//!
//! Пещера в глубинном сланце: пол с рельефом до двух блоков, потолок в 12–40 блоках над ним, вокруг — 18 блоков скалы.
//! Постройки из кирпича: дома с дверями высотой 2 (Варден не пройдёт) или 3, башни, галереи с лестницей, камеры
//! за коридором 1×2 в скале. В центре вопилка, Варден появляется рядом с ней так же, как в игре.
//!
//! Порядок вызовов генератора случайных чисел — формат данных: на этих аренах тактика обучена и проверена.

use crate::geom::{Aabb, Cell, Vec3};
use crate::mechanics::{shrieker, warden};
use crate::nav::NavGraph;
use crate::voxel::{Block, World};
use maincraft_core::math::round;
use maincraft_core::Rng;
use std::fmt;

/// Толщина скалы вокруг пещеры.
pub const MARGIN: i32 = 18;
/// Радиус кирпичной площади вокруг вопилки.
const PLAZA_RADIUS: i32 = 6;
const FLOOR_BASE: i32 = 6;
const ATTEMPTS: u32 = 8;
const DIRECTIONS: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];

/// Размеры пещеры; None — случайные.
#[derive(Debug, Clone, Copy, Default)]
pub struct Options {
    pub inner_x: Option<i32>,
    pub inner_z: Option<i32>,
    pub ceiling_min: Option<i32>,
    pub ceiling_max: Option<i32>,
}

/// Из чего арена получилась.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Summary {
    pub inner_x: i32,
    pub inner_z: i32,
    pub ceiling_min: i32,
    pub ceiling_max: i32,
    pub houses: u32,
    pub low_doors: u32,
    pub towers: u32,
    pub walkways: u32,
    pub chambers: u32,
    /// Клеток, до которых дойдёт Варден.
    pub warden_reachable: usize,
}

#[derive(Debug, Clone)]
pub struct Arena {
    pub world: World,
    /// Ноги бота и Вардена в начале боя.
    pub bot: Vec3,
    pub warden: Vec3,
    pub shrieker: Cell,
    pub summary: Summary,
}

/// За все попытки не нашлось места Вардену или боту.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoRoom(pub String);

impl fmt::Display for NoRoom {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "арена {}: Вардену и боту не нашлось места за {ATTEMPTS} попыток",
            self.0
        )
    }
}

impl std::error::Error for NoRoom {}

pub fn generate(seed: &str, options: Options) -> Result<Arena, NoRoom> {
    (0..ATTEMPTS)
        .find_map(|attempt| Builder::new(seed, attempt, options).build())
        .ok_or_else(|| NoRoom(seed.to_string()))
}

/// Двумерный шум [0, 1) по решётке с шагом cell.
struct ValueNoise {
    grid: Vec<f64>,
    width: usize,
    cell: f64,
}

impl ValueNoise {
    fn new(rng: &mut Rng, sx: i32, sz: i32, cell: i32) -> Self {
        let nodes = |side: i32| (f64::from(side) / f64::from(cell)).ceil() as usize + 2;
        let width = nodes(sx);
        Self {
            grid: (0..width * nodes(sz)).map(|_| rng.float()).collect(),
            width,
            cell: f64::from(cell),
        }
    }

    fn at(&self, x: i32, z: i32) -> f64 {
        let (fx, fz) = (f64::from(x) / self.cell, f64::from(z) / self.cell);
        let smooth = |t: f64| t * t * (3.0 - 2.0 * t);
        let (tx, tz) = (smooth(fx - fx.floor()), smooth(fz - fz.floor()));
        let i = fz.floor() as usize * self.width + fx.floor() as usize;
        let row = |i: usize| self.grid[i] + (self.grid[i + 1] - self.grid[i]) * tx;
        row(i) * (1.0 - tz) + row(i + self.width) * tz
    }
}

/// Место под постройку: столбцы, границы включительно.
#[derive(Clone, Copy)]
struct Plot {
    x0: i32,
    z0: i32,
    x1: i32,
    z1: i32,
}

impl Plot {
    fn columns(self) -> impl Iterator<Item = (i32, i32)> {
        (self.z0..=self.z1).flat_map(move |z| (self.x0..=self.x1).map(move |x| (x, z)))
    }

    /// Вместе с полем в один блок вокруг.
    fn with_border(self) -> Self {
        Self {
            x0: self.x0 - 1,
            z0: self.z0 - 1,
            x1: self.x1 + 1,
            z1: self.z1 + 1,
        }
    }

    fn is_edge(self, x: i32, z: i32) -> bool {
        x == self.x0 || x == self.x1 || z == self.z0 || z == self.z1
    }
}

/// Столбец пещеры.
#[derive(Clone, Copy, Default)]
struct Column {
    /// Первая свободная клетка над полом и первая над потолком; None — скала.
    span: Option<(i32, i32)>,
    /// Занят постройкой или её полем.
    occupied: bool,
}

struct Builder {
    rng: Rng,
    world: World,
    columns: Vec<Column>,
    relief: ValueNoise,
    ceiling: ValueNoise,
    edge: ValueNoise,
    shrieker: Cell,
    summary: Summary,
}

impl Builder {
    fn new(seed: &str, attempt: u32, o: Options) -> Self {
        let mut rng = Rng::new(&format!("arena:{seed}:{attempt}"));
        let inner_x = o.inner_x.unwrap_or_else(|| rng.int(48, 72));
        let inner_z = o.inner_z.unwrap_or_else(|| rng.int(48, 72));
        let ceiling_min = o.ceiling_min.unwrap_or_else(|| rng.int(12, 20));
        let ceiling_max = o
            .ceiling_max
            .unwrap_or_else(|| (ceiling_min + rng.int(4, 26)).min(40));
        let (sx, sz) = (inner_x + 2 * MARGIN, inner_z + 2 * MARGIN);
        let size = Cell::new(sx, FLOOR_BASE + 3 + ceiling_max + 4, sz);
        let mut world = World::new(size, Block::Deepslate);
        world.fill(
            Cell::default(),
            Cell::new(sx - 1, 0, sz - 1),
            Block::Bedrock,
        );
        let relief = ValueNoise::new(&mut rng, sx, sz, 12);
        let ceiling_cell = rng.int(14, 26);
        let ceiling = ValueNoise::new(&mut rng, sx, sz, ceiling_cell);
        let edge = ValueNoise::new(&mut rng, sx, sz, 9);
        Self {
            rng,
            world,
            columns: vec![Column::default(); (sx * sz) as usize],
            relief,
            ceiling,
            edge,
            shrieker: Cell::default(),
            summary: Summary {
                inner_x,
                inner_z,
                ceiling_min,
                ceiling_max,
                ..Summary::default()
            },
        }
    }

    fn build(mut self) -> Option<Arena> {
        self.carve_cave();
        self.plaza();
        self.scatter((2, 5), 20, Self::house);
        self.scatter((1, 3), 20, Self::tower);
        self.scatter((0, 2), 20, Self::walkway);
        self.scatter((0, 2), 30, Self::chamber);
        self.sculk_patches();
        let warden = spawn_warden(&self.world, self.shrieker, &mut self.rng)?;
        let bot = self.bot_spot(warden)?;
        Some(Arena {
            world: self.world,
            bot,
            warden,
            shrieker: self.shrieker,
            summary: self.summary,
        })
    }

    fn column_index(&self, x: i32, z: i32) -> Option<usize> {
        let size = self.world.size();
        let known = x >= 0 && z >= 0 && x < size.x && z < size.z;
        known.then(|| (z * size.x + x) as usize)
    }

    fn column(&self, x: i32, z: i32) -> Column {
        self.column_index(x, z)
            .map_or_else(Column::default, |i| self.columns[i])
    }

    /// Высота пола; None — здесь скала.
    fn floor(&self, x: i32, z: i32) -> Option<i32> {
        self.column(x, z).span.map(|(floor, _)| floor)
    }

    fn set_floor(&mut self, x: i32, z: i32, y: i32) {
        if let Some(i) = self.column_index(x, z) {
            self.columns[i].span = self.columns[i].span.map(|(_, ceiling)| (y, ceiling));
        }
    }

    fn occupy(&mut self, plot: Plot) {
        for (x, z) in plot.columns() {
            if let Some(i) = self.column_index(x, z) {
                self.columns[i].occupied = true;
            }
        }
    }

    fn fill_column(&mut self, x: i32, z: i32, from: i32, to: i32, block: Block) {
        self.world
            .fill(Cell::new(x, from, z), Cell::new(x, to, z), block);
    }

    /// Случайное число построек; на каждую — до tries попыток.
    fn scatter(&mut self, count: (i32, i32), tries: u32, attempt: fn(&mut Self) -> bool) {
        for _ in 0..self.rng.int(count.0, count.1) {
            for _ in 0..tries {
                if attempt(self) {
                    break;
                }
            }
        }
    }

    /// Случайный участок wd×dp внутри полей арены.
    fn plot(&mut self, wd: i32, dp: i32) -> Plot {
        let size = self.world.size();
        let x0 = self.rng.int(MARGIN, size.x - MARGIN - wd);
        let z0 = self.rng.int(MARGIN, size.z - MARGIN - dp);
        Plot {
            x0,
            z0,
            x1: x0 + wd - 1,
            z1: z0 + dp - 1,
        }
    }

    /// Участок свободен вместе с полем вокруг.
    fn is_free(&self, plot: Plot) -> bool {
        plot.with_border().columns().all(|(x, z)| {
            let c = self.column(x, z);
            c.span.is_some() && !c.occupied
        })
    }

    /// Самый высокий пол и самый низкий потолок свободного участка.
    fn levels(&self, plot: Plot) -> (i32, i32) {
        plot.columns()
            .filter_map(|(x, z)| self.column(x, z).span)
            .fold((0, i32::MAX), |(floor, ceiling), (f, c)| {
                (floor.max(f), ceiling.min(c))
            })
    }

    /// 1. Пещера: сверхэллипс |u|⁴ + |v|⁴ с неровным краем, пол и потолок по шумам.
    ///
    /// V8 возводит в степень с ошибкой в последнем знаке, здесь она другая. Клетку это поменяло бы, только если обе части
    /// сравнения совпали бы до шестнадцатого знака; одинаковость арен проверяет тест паритета.
    fn carve_cave(&mut self) {
        let size = self.world.size();
        let Summary {
            inner_x,
            inner_z,
            ceiling_min,
            ceiling_max,
            ..
        } = self.summary;
        let fourth = |v: f64| (v * v) * (v * v);
        let offset = |i: i32, side: i32, inner: i32| {
            (f64::from(i) + 0.5 - f64::from(side) / 2.0) / (f64::from(inner) / 2.0)
        };
        for z in 0..size.z {
            for x in 0..size.x {
                let (u, v) = (offset(x, size.x, inner_x), offset(z, size.z, inner_z));
                if fourth(u) + fourth(v) > 1.0 - 0.18 * self.edge.at(x, z) {
                    continue;
                }
                let floor = FLOOR_BASE + (self.relief.at(x, z) * 2.99).floor() as i32;
                let height = f64::from(ceiling_min)
                    + f64::from(ceiling_max - ceiling_min) * self.ceiling.at(x, z);
                let ceiling = floor + round(height) as i32;
                self.columns[(z * size.x + x) as usize].span = Some((floor, ceiling));
                self.fill_column(x, z, floor, (ceiling - 1).min(size.y - 2), Block::Air);
            }
        }
    }

    /// 2. Ровная кирпичная площадь с вопилкой в центре.
    fn plaza(&mut self) {
        let size = self.world.size();
        let px = size.x / 2 + self.rng.int(-4, 4);
        let pz = size.z / 2 + self.rng.int(-4, 4);
        let level = FLOOR_BASE + 1;
        let around = |r: i32| Plot {
            x0: px - r,
            z0: pz - r,
            x1: px + r,
            z1: pz + r,
        };
        for (x, z) in around(PLAZA_RADIUS).columns() {
            let far = (x - px).pow(2) + (z - pz).pow(2) > PLAZA_RADIUS.pow(2);
            let Some(floor) = self.floor(x, z).filter(|_| !far) else {
                continue;
            };
            self.fill_column(x, z, floor, level - 1, Block::Bricks);
            self.fill_column(x, z, level, floor - 1, Block::Air);
            self.world.set(Cell::new(x, level - 1, z), Block::Bricks);
            self.set_floor(x, z, level);
        }
        self.shrieker = Cell::new(px, level, pz);
        self.world.set(self.shrieker, Block::Shrieker);
        self.occupy(around(PLAZA_RADIUS + 1));
    }

    /// 3. Дом: стены и крыша из кирпича, одна или две двери.
    fn house(&mut self) -> bool {
        let wd = self.rng.int(5, 9);
        let dp = self.rng.int(5, 9);
        let plot = self.plot(wd, dp);
        if !self.is_free(plot) {
            return false;
        }
        let (floor, ceiling) = self.levels(plot);
        let height = self.rng.int(4, 7).min(ceiling - floor - 3);
        if height < 4 {
            return false;
        }
        for (x, z) in plot.columns() {
            let ground = self.floor(x, z).unwrap_or(floor);
            self.fill_column(x, z, ground, floor - 1, Block::Bricks);
            let inside = if plot.is_edge(x, z) {
                Block::Bricks
            } else {
                Block::Air
            };
            self.fill_column(x, z, floor, floor + height - 1, inside);
            self.world
                .set(Cell::new(x, floor + height, z), Block::Bricks);
            self.set_floor(x, z, floor);
        }
        for _ in 0..self.rng.int(1, 2) {
            self.door(plot, floor);
        }
        self.occupy(plot.with_border());
        self.summary.houses += 1;
        true
    }

    /// Дверь 1×2 — Вардену не пройти — или 2×3.
    fn door(&mut self, plot: Plot, floor: i32) {
        let low = self.rng.chance(0.6);
        let side = self.rng.int(0, 3);
        let (width, height) = if low { (1, 2) } else { (2, 3) };
        let (from, step) = if side < 2 {
            let z = self.rng.int(plot.z0 + 1, plot.z1 - width);
            ((if side == 0 { plot.x0 } else { plot.x1 }, z), (0, 1))
        } else {
            let x = self.rng.int(plot.x0 + 1, plot.x1 - width);
            ((x, if side == 2 { plot.z0 } else { plot.z1 }), (1, 0))
        };
        for i in 0..width {
            let (x, z) = (from.0 + step.0 * i, from.1 + step.1 * i);
            self.fill_column(x, z, floor, floor + height - 1, Block::Air);
        }
        self.summary.low_doors += u32::from(low);
    }

    /// 4. Башня: сплошной кирпичный столб.
    fn tower(&mut self) -> bool {
        let side = self.rng.int(3, 5);
        let plot = self.plot(side, side);
        if !self.is_free(plot) {
            return false;
        }
        let (floor, ceiling) = self.levels(plot);
        let height = self.rng.int(6, 20).min(ceiling - floor - 3);
        if height < 5 {
            return false;
        }
        for (x, z) in plot.columns() {
            self.fill_column(x, z, 1, floor + height - 1, Block::Bricks);
        }
        self.occupy(plot.with_border());
        self.summary.towers += 1;
        true
    }

    /// 5. Галерея шириной 3 на высоте 3–5, к ней — лестница из ступеней по блоку.
    fn walkway(&mut self) -> bool {
        let along_x = self.rng.chance(0.5);
        let length = self.rng.int(10, 18);
        let height = self.rng.int(3, 5);
        let total = length + height;
        let plot = if along_x {
            self.plot(total, 3)
        } else {
            self.plot(3, total)
        };
        if !self.is_free(plot) {
            return false;
        }
        let (floor, ceiling) = self.levels(plot);
        if ceiling - floor < height + 4 {
            return false;
        }
        for (x, z) in plot.columns() {
            let i = if along_x { x - plot.x0 } else { z - plot.z0 };
            let top = floor + (i + 1).min(height);
            self.fill_column(x, z, 1, top - 1, Block::Bricks);
            self.set_floor(x, z, top);
        }
        self.occupy(plot.with_border());
        self.summary.walkways += 1;
        true
    }

    /// 6. Камера в скале: коридор 1×2 от стены пещеры, за ним комната высотой 3.
    fn chamber(&mut self) -> bool {
        let (dx, dz) = DIRECTIONS[self.rng.index(4)];
        let Some((x, z, floor)) = self.wall_from(dx, dz) else {
            return false;
        };
        let corridor = self.rng.int(6, 14);
        let half = self.rng.int(3, 5) / 2;
        let depth = self.rng.int(3, 5);
        let size = self.world.size();
        let ex = x + dx * (corridor + depth + 1);
        let ez = z + dz * (corridor + depth + 1);
        if ex < 3 || ez < 3 || ex > size.x - 4 || ez > size.z - 4 {
            return false;
        }
        for i in 1..=corridor {
            self.fill_column(x + dx * i, z + dz * i, floor, floor + 1, Block::Air);
        }
        for i in corridor + 1..=corridor + depth {
            for j in -half..=half {
                let (across_x, across_z) = if dz != 0 { (j, 0) } else { (0, j) };
                let (rx, rz) = (x + dx * i + across_x, z + dz * i + across_z);
                self.fill_column(rx, rz, floor, floor + 2, Block::Air);
            }
        }
        self.summary.chambers += 1;
        true
    }

    /// Последний столбец пещеры на пути от площади (со случайным сдвигом вбок) к стене и высота его пола;
    /// None — начали уже в скале.
    fn wall_from(&mut self, dx: i32, dz: i32) -> Option<(i32, i32, i32)> {
        let size = self.world.size();
        let (qx, qz) = (self.summary.inner_x / 4, self.summary.inner_z / 4);
        let (mut x, mut z) = (self.shrieker.x, self.shrieker.z);
        if dz != 0 {
            x += self.rng.int(-qx, qx);
        } else {
            z += self.rng.int(-qz, qz);
        }
        x = x.clamp(1, size.x - 2);
        z = z.clamp(1, size.z - 2);
        let mut floor = self.floor(x, z)?;
        while let Some(next) = self.floor(x + dx, z + dz) {
            (x, z, floor) = (x + dx, z + dz, next);
        }
        Some((x, z, floor))
    }

    /// 7. Пятна скалка на полу.
    fn sculk_patches(&mut self) {
        let size = self.world.size();
        for _ in 0..40 {
            let x = self.rng.int(MARGIN, size.x - MARGIN - 1);
            let z = self.rng.int(MARGIN, size.z - MARGIN - 1);
            let Some(floor) = self.floor(x, z).filter(|_| !self.column(x, z).occupied) else {
                continue;
            };
            let ground = Cell::new(x, floor - 1, z);
            if self.world.get(ground) == Block::Deepslate {
                self.world.set(ground, Block::Sculk);
            }
        }
    }

    /// 8. Бот: в 4–10 блоках от вопилки, там, куда может дойти и Варден.
    fn bot_spot(&mut self, warden: Vec3) -> Option<Vec3> {
        let w = &self.world;
        let graph = NavGraph::HUNTING_WARDEN;
        let reachable = graph.reachable(w, graph.node_at(w, warden)?);
        let s = self.shrieker;
        let around = Plot {
            x0: s.x - 10,
            z0: s.z - 10,
            x1: s.x + 10,
            z1: s.z + 10,
        };
        let spots: Vec<Cell> = around
            .columns()
            .filter(|&(x, z)| (16..=100).contains(&((x - s.x).pow(2) + (z - s.z).pow(2))))
            .filter_map(|(x, z)| self.floor(x, z).map(|y| Cell::new(x, y, z)))
            .filter(|&c| NavGraph::BOT.standable(w, c) && reachable[w.id(c) as usize])
            .collect();
        if spots.is_empty() {
            return None;
        }
        self.summary.warden_reachable = reachable.iter().filter(|&&r| r).count();
        Some(self.rng.pick(&spots).stand())
    }
}

/// `SpawnUtil.trySpawnMob`: 20 попыток рядом с вопилкой, на твёрдой опоре, где Варден помещается.
fn spawn_warden(w: &World, shrieker: Cell, rng: &mut Rng) -> Option<Vec3> {
    (0..shrieker::SPAWN_ATTEMPTS).find_map(|_| {
        let r = shrieker::SPAWN_RANGE_XZ;
        let dx = rng.int(-r, r);
        let dz = rng.int(-r, r);
        let top = shrieker.offset(dx, shrieker::SPAWN_RANGE_Y, dz);
        // сверху вниз: первая твёрдая клетка, над которой пусто
        let ground = (1..=2 * shrieker::SPAWN_RANGE_Y + 1)
            .map(|k| top.up(-k))
            .find(|&c| w.is_solid(c) && w.get(c.up(1)) == Block::Air)?;
        let feet = ground.up(1).stand();
        let body = Aabb::standing(feet, warden::WIDTH, warden::HEIGHT);
        (!w.collides(&body)).then_some(feet)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_seed_same_arena() {
        let make = |seed| generate(seed, Options::default()).expect("арена");
        let (a, b, c) = (make("val0"), make("val0"), make("val1"));
        assert_eq!((a.bot, a.warden, a.summary), (b.bot, b.warden, b.summary));
        assert_eq!(a.world.blocks(), b.world.blocks());
        assert_ne!(a.world.blocks(), c.world.blocks());
        assert_eq!(a.world.get(a.shrieker), Block::Shrieker);
    }
}
