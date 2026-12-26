//! Столб и его проверка до постройки: будет ли Варден виден с вершины там, где он остановится.
//!
//! Разозлённый Варден идёт в клетку, ближайшую к боту, — у столба это клетки под вершиной. Но путь он ищет частичный (256
//! узлов) и может застрять в другом месте, например под крышей рядом со столбом. Поэтому кроме ближайших клеток
//! проверяются и концы таких путей с разных сторон. Столб годится, если по каждой клетке есть выстрел с края вершины.

use super::shooting::arrow_shot;
use super::survey::Survey;
use crate::geom::{Cell, Vec3};
use crate::mechanics::{player, warden};
use crate::nav::{Node, Pathfinder, Search};
use crate::voxel::World;
use maincraft_core::math::{atan2, cos, max, min, sin};
use std::f64::consts::{FRAC_PI_4, PI};

/// Столб из блоков: на какой клетке стоит и сколько в нём блоков.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pillar {
    pub base: Cell,
    pub height: i32,
}

impl Pillar {
    /// Клетка ног на вершине.
    pub fn top(self) -> Cell {
        self.base.up(self.height)
    }

    /// Занимает ли столб эту клетку.
    fn contains(self, c: Cell) -> bool {
        c.at_height(0) == self.base.at_height(0) && (self.base.y..self.top().y).contains(&c.y)
    }

    /// Точка вершины со сдвигом от середины. Дальше 0.72 бот, подкрадываясь, повис бы за краем.
    pub fn on_top(self, dx: f64, dz: f64) -> Vec3 {
        let limit = |d: f64| max(-0.72, min(0.72, d));
        let top = self.top().stand();
        Vec3::new(top.x + limit(dx), top.y, top.z + limit(dz))
    }

    /// Точка у края вершины в сторону angle.
    pub fn edge(self, angle: f64) -> Vec3 {
        self.on_top(cos(angle) * 1.02, sin(angle) * 1.02)
    }

    /// Есть ли с точки from на вершине выстрел по Вардену в клетке at.
    fn sees(w: &World, from: Vec3, at: Cell, min_robust: f64) -> bool {
        let eye = from.y + player::CROUCH_EYE_HEIGHT - player::SHOT_BELOW_EYE;
        arrow_shot(w, from.with_y(eye), at.stand(), None, min_robust).is_some()
    }
}

/// Точка вокруг столба и ближайшая к ней клетка Вардена: оттуда проверяется, куда приведёт его путь.
#[derive(Debug, Clone, Copy)]
struct RingPoint {
    x: f64,
    z: f64,
    /// Квадрат расстояния до клетки: дальше 4 блоков она не годится.
    distance2: f64,
    cell: Option<Cell>,
}

/// Два прохода по клеткам, куда может прийти Варден: сначала наименьшее расстояние до вершины, потом все почти такие же
/// близкие.
#[derive(Debug, Clone)]
struct Scan {
    pillar: Pillar,
    ring: [RingPoint; 8],
    nearest: f64,
    near: Vec<(f64, Node)>,
    second_pass: bool,
    done: usize,
}

/// Радиус кольца и наибольшее расстояние от его точки до клетки.
const RING: i32 = 12;
const RING_REACH: i32 = 4;

impl Scan {
    fn new(pillar: Pillar) -> Self {
        let top = pillar.top().stand();
        let ring = std::array::from_fn(|i| {
            let angle = 2.0 * PI * i as f64 / 8.0;
            RingPoint {
                x: top.x + cos(angle) * f64::from(RING),
                z: top.z + sin(angle) * f64::from(RING),
                distance2: f64::from(RING_REACH * RING_REACH),
                cell: None,
            }
        });
        Self {
            pillar,
            ring,
            nearest: f64::INFINITY,
            near: Vec::new(),
            second_pass: false,
            done: 0,
        }
    }

    /// Очередные count клеток; true — закончен и второй проход.
    fn step(&mut self, w: &World, cells: &[Cell], count: usize) -> bool {
        let left = &cells[self.done..];
        let chunk = &left[..left.len().min(count)];
        for &c in chunk {
            if self.second_pass {
                self.collect(w, c);
            } else {
                self.measure(c);
            }
        }
        self.done += chunk.len();
        if self.done < cells.len() {
            return false;
        }
        self.done = 0;
        std::mem::replace(&mut self.second_pass, true)
    }

    /// Расстояние до вершины. None — на этом месте будет сам столб.
    fn distance(&self, c: Cell) -> Option<f64> {
        let distance2 = c.distance2(self.pillar.top());
        (!self.pillar.contains(c)).then(|| f64::from(distance2).sqrt())
    }

    fn measure(&mut self, c: Cell) {
        if let Some(d) = self.distance(c) {
            self.nearest = min(self.nearest, d);
        }
        let from_axis = c.at_height(0).distance2(self.pillar.base.at_height(0));
        let (inner, outer) = (RING - RING_REACH, RING + RING_REACH);
        if from_axis <= inner * inner || from_axis >= outer * outer {
            return;
        }
        let at = c.stand();
        for point in &mut self.ring {
            let (dx, dz) = (at.x - point.x, at.z - point.z);
            let distance2 = dx * dx + dz * dz;
            if distance2 < point.distance2 {
                point.distance2 = distance2;
                point.cell = Some(c);
            }
        }
    }

    fn collect(&mut self, w: &World, c: Cell) {
        /// Разница расстояний, при которой Варден может предпочесть и дальнюю клетку.
        const TIE: f64 = 0.3;
        let near = self.distance(c).filter(|&d| d <= self.nearest + TIE);
        self.near.extend(near.map(|d| (d, w.id(c))));
    }

    /// До шести клеток, ближайших к вершине.
    fn rest_nodes(&mut self) -> Vec<Node> {
        const MAX: usize = 6;
        self.near
            .sort_by(|a, b| a.partial_cmp(b).expect("расстояние — число"));
        self.near.iter().take(MAX).map(|&(_, node)| node).collect()
    }
}

/// Клетки, где Варден остановится, когда бот будет на вершине.
pub fn rest_cells(w: &World, cells: &[Cell], pillar: Pillar) -> Vec<Cell> {
    let mut scan = Scan::new(pillar);
    while !scan.step(w, cells, usize::MAX) {}
    let nodes = scan.rest_nodes();
    nodes.into_iter().map(|node| w.cell(node)).collect()
}

/// Выстрелы по найденным клеткам и пути Вардена, которые добавляют новые.
#[derive(Debug, Clone)]
struct Shots {
    nodes: Vec<Node>,
    /// Какая клетка проверяется и с какой точки края.
    node: usize,
    turn: usize,
    /// Откуда проверить путь Вардена к столбу; начатая проверка — где он сейчас и сколько раз уже искал путь.
    starts: std::vec::IntoIter<Node>,
    walk: Option<(Node, u32)>,
}

pub enum Verdict {
    /// Проверено ещё не всё.
    Pending,
    Good,
    /// Есть клетка, по которой нет выстрела.
    Bad,
}

/// Начатая проверка столба. Идёт порциями; их цена — в «проверках»: один выстрел или проход по 1000 клеток.
#[derive(Debug, Clone)]
pub struct PillarCheck {
    pillar: Pillar,
    scan: Scan,
    /// None — клетки ещё ищутся.
    shots: Option<Shots>,
}

impl PillarCheck {
    pub fn new(pillar: Pillar) -> Self {
        Self {
            pillar,
            scan: Scan::new(pillar),
            shots: None,
        }
    }

    /// Очередная порция: что выяснилось и сколько она стоит.
    pub fn step(
        &mut self,
        w: &World,
        survey: &mut Survey,
        warden: Vec3,
        min_robust: f64,
    ) -> (Verdict, usize) {
        const CHUNK: usize = 1000;
        /// Поиск пути стоит двух выстрелов.
        const SEARCH_COST: usize = 2;
        let Some(shots) = &mut self.shots else {
            if self.scan.step(w, survey.warden_cells(), CHUNK) {
                let start = survey.warden_paths.graph.node_at(w, warden);
                self.shots = Some(Shots::new(w, &mut self.scan, start));
            }
            return (Verdict::Pending, 1);
        };
        // сначала — уже известные клетки: плохой столб отпадёт, не дожидаясь поисков пути
        if let Some(&node) = shots.nodes.get(shots.node) {
            return (shots.try_shot(w, self.pillar, w.cell(node), min_robust), 1);
        }
        if shots.follow_warden(w, self.pillar, &mut survey.warden_paths) {
            (Verdict::Pending, SEARCH_COST)
        } else {
            (Verdict::Good, 0)
        }
    }
}

impl Shots {
    fn new(w: &World, scan: &mut Scan, warden: Option<Node>) -> Self {
        let mut starts: Vec<Node> = warden.into_iter().collect();
        for cell in scan.ring.iter().filter_map(|point| point.cell) {
            let node = w.id(cell);
            if !starts.contains(&node) {
                starts.push(node);
            }
        }
        Self {
            nodes: scan.rest_nodes(),
            node: 0,
            turn: 0,
            starts: starts.into_iter(),
            walk: None,
        }
    }

    /// Выстрел с одной из трёх точек края: прямо к Вардену и на 45° в обе стороны.
    fn try_shot(&mut self, w: &World, pillar: Pillar, at: Cell, min_robust: f64) -> Verdict {
        const TURNS: [f64; 3] = [0.0, FRAC_PI_4, -FRAC_PI_4];
        let (top, feet) = (pillar.top().stand(), at.stand());
        let angle = atan2(feet.z - top.z, feet.x - top.x) + TURNS[self.turn];
        if Pillar::sees(w, pillar.edge(angle), at, min_robust) {
            self.node += 1;
            self.turn = 0;
            return Verdict::Pending;
        }
        self.turn += 1;
        if self.turn < TURNS.len() {
            Verdict::Pending
        } else {
            Verdict::Bad
        }
    }

    /// Один поиск пути так, как его ищет Варден. Дошёл до конца — ищет снова оттуда; где встал окончательно — там и
    /// проверить выстрел. false — все пути пройдены.
    fn follow_warden(&mut self, w: &World, pillar: Pillar, finder: &mut Pathfinder) -> bool {
        const MAX_SEARCHES: u32 = 6;
        const MAX_NODES: usize = 12;
        let next = self
            .walk
            .take()
            .or_else(|| self.starts.next().map(|node| (node, 0)));
        let Some((from, searches)) = next else {
            return false;
        };
        let top = pillar.top();
        let route = finder.find(
            w,
            Search {
                start: from,
                goal: w.contains(top).then(|| w.id(top)),
                target: top.stand(),
                max_nodes: warden::PATH_NODES,
                max_range: Some(warden::FOLLOW_RANGE),
                weight: warden::PATH_WEIGHT,
            },
        );
        let end = route.nodes.last().copied().unwrap_or(from);
        if pillar.contains(w.cell(end)) {
            return true;
        }
        if end != from && searches + 1 < MAX_SEARCHES {
            self.walk = Some((end, searches + 1));
        } else if !self.nodes.contains(&end) && self.nodes.len() < MAX_NODES {
            self.nodes.push(end);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::episode::{Episode, Setup};
    use crate::tactic::Params;

    /// Проверка столба до конца — true, если он годится.
    fn is_good(e: &Episode, survey: &mut Survey, pillar: Pillar) -> bool {
        let mut check = PillarCheck::new(pillar);
        loop {
            match check.step(&e.world, survey, e.warden.body.feet, 3.0).0 {
                Verdict::Pending => {}
                Verdict::Good => return true,
                Verdict::Bad => return false,
            }
        }
    }

    /// Рядом с этим столбом — крыша, под которой Варден и застрянет, хотя ближайшие к вершине клетки видны.
    #[test]
    fn the_check_follows_the_warden_into_a_pocket() {
        let e = Episode::new(&Setup::new("dy3083")).expect("арена");
        let o = e.observe();
        let mut survey = Survey::new(&o, &e.world, &Params::default());
        assert!(survey.step(&e.world, &o.me.items, u32::MAX));
        let pillar = Pillar {
            base: Cell::new(35, 7, 42),
            height: 24,
        };
        let rest = rest_cells(&e.world, survey.warden_cells(), pillar);
        assert!(!rest.is_empty());
        for at in rest {
            let (top, feet) = (pillar.top().stand(), at.stand());
            let angle = atan2(feet.z - top.z, feet.x - top.x);
            let mut turns = [0.0, FRAC_PI_4, -FRAC_PI_4].into_iter();
            assert!(turns.any(|turn| Pillar::sees(&e.world, pillar.edge(angle + turn), at, 3.0)));
        }
        assert!(!is_good(&e, &mut survey, pillar));
    }
}
