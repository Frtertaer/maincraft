//! Разведка арены: где бот недосягаем для Вардена и как туда попасть.
//!
//! По порядку: куда может прийти Варден → что он оттуда достаёт (danger) → куда и за сколько дойдёт бот (paths) →
//! какие из этих клеток годятся для боя (sites).
//!
//! Работа поделена на порции с ценой, и за тик делается ограниченное число единиц. Цена считается по операциям, а не
//! по часам, поэтому решение не зависит от скорости машины.

use super::danger::Danger;
use super::params::Params;
use super::paths::Paths;
use super::sites::{Kind, Known, Site, SiteSearch};
use crate::geom::{Cell, Vec3};
use crate::items::Inventory;
use crate::nav::{NavGraph, Node, Pathfinder, Steps};
use crate::observation::Observation;
use crate::voxel::World;
use std::mem;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// Куда может прийти Варден.
    Reach,
    /// Эти клетки — в карту опасности.
    Mark,
    /// Проходы по ней.
    Danger,
    /// Пути бота до всех клеток.
    Paths,
    Sites,
    /// Координаты клеток Вардена — для проверок уже найденных мест.
    Cells,
    Done,
}

#[derive(Debug, Clone)]
pub struct Survey {
    /// Где бот и Варден были в начале.
    bot: Vec3,
    warden: Vec3,
    pub bot_paths: Pathfinder,
    pub warden_paths: Pathfinder,
    stage: Stage,
    /// Сколько клеток Вардена этап уже прошёл.
    done: usize,
    steps: Steps,
    /// Узлы, куда может прийти Варден, в порядке обхода.
    reach: Vec<Node>,
    reached: Vec<bool>,
    cells: Vec<Cell>,
    danger: Danger,
    paths: Paths,
    search: SiteSearch,
}

impl Survey {
    pub fn new(o: &Observation, w: &World, params: &Params) -> Self {
        let columns = (w.size().x * w.size().z) as usize;
        Self {
            bot: o.me.feet,
            warden: o.warden.feet,
            bot_paths: Pathfinder::new(NavGraph::BOT, w),
            warden_paths: Pathfinder::new(NavGraph::HUNTING_WARDEN, w),
            stage: Stage::Reach,
            done: 0,
            steps: Steps::default(),
            reach: Vec::with_capacity(columns),
            reached: vec![false; w.blocks().len()],
            cells: Vec::with_capacity(columns),
            danger: Danger::new(w.size(), params),
            paths: Paths::new(w),
            search: SiteSearch::new(o.pickaxe),
        }
    }

    /// Сделать работы на budget единиц (последняя порция может выйти за него). true — разведка закончена.
    pub fn step(&mut self, w: &World, items: &Inventory, budget: u32) -> bool {
        let mut used = 0;
        while used < budget {
            match self.portion(w, items) {
                Some(cost) => used += cost,
                None => return true,
            }
        }
        false
    }

    /// Порция работы и её цена. None — всё сделано.
    fn portion(&mut self, w: &World, items: &Inventory) -> Option<u32> {
        loop {
            let (cost, next) = match self.stage {
                Stage::Reach => (self.explore(w), Stage::Mark),
                Stage::Mark => (self.mark(w), Stage::Danger),
                Stage::Danger => (self.danger.spread(), Stage::Paths),
                Stage::Paths => {
                    let graph = self.bot_paths.graph;
                    (self.paths.spread(w, graph, self.bot), Stage::Sites)
                }
                Stage::Sites => {
                    let known = Known {
                        w,
                        danger: &self.danger,
                        paths: &self.paths,
                        reached: &self.reached,
                    };
                    (self.search.step(known, items), Stage::Cells)
                }
                Stage::Cells => (self.unpack(w), Stage::Done),
                Stage::Done => return None,
            };
            if cost.is_some() {
                return cost;
            }
            self.stage = next;
            self.done = 0;
        }
    }

    /// Обход в ширину от Вардена.
    fn explore(&mut self, w: &World) -> Option<u32> {
        const CHUNK: usize = 250;
        let graph = self.warden_paths.graph;
        if self.reach.is_empty() {
            let start = graph.node_at(w, self.warden)?;
            self.reach.push(start);
            self.reached[start as usize] = true;
        }
        while let Some(&node) = self.reach.get(self.done) {
            graph.expand(w, node, &mut self.steps);
            for (next, _) in self.steps.iter() {
                if !mem::replace(&mut self.reached[next as usize], true) {
                    self.reach.push(next);
                }
            }
            self.done += 1;
            if self.done.is_multiple_of(CHUNK) {
                return Some(CHUNK as u32 / 2);
            }
        }
        None
    }

    fn mark(&mut self, w: &World) -> Option<u32> {
        const CHUNK: usize = 1000;
        // последняя порция — неполная, хотя бы и пустая; после неё done уже за концом
        let left = self.reach.get(self.done..)?;
        let chunk = &left[..left.len().min(CHUNK)];
        for &node in chunk {
            self.danger.add(w.cell(node));
        }
        self.done += CHUNK;
        Some(if chunk.len() == CHUNK { 100 } else { 50 })
    }

    fn unpack(&mut self, w: &World) -> Option<u32> {
        const CHUNK: usize = 2000;
        let left = &self.reach[self.done..];
        let chunk = &left[..left.len().min(CHUNK)];
        self.cells.extend(chunk.iter().map(|&node| w.cell(node)));
        self.done += chunk.len();
        (!chunk.is_empty()).then_some(60)
    }

    // ---------- что выяснилось ----------

    /// Клетки, куда может прийти Варден. Есть, когда разведка закончена.
    pub fn warden_cells(&self) -> &[Cell] {
        &self.cells
    }

    /// Безопасна ли клетка ног.
    pub fn is_safe(&self, c: Cell) -> bool {
        self.danger.is_safe(c)
    }

    pub fn sites(&self) -> &[Site] {
        &self.search.found
    }

    /// Маршрут бота от начала боя до клетки места.
    pub fn route_to(&self, w: &World, site: &Site) -> Vec<Node> {
        self.paths.route_to(w.id(site.cell))
    }

    /// Встанет ли Варден в створ тоннеля. Он идёт в клетку, ближайшую к боту; стрелять вдоль тоннеля можно, только
    /// если ближайшая к его концу — устье.
    pub fn check_line(&mut self, site: usize) -> bool {
        let site = &mut self.search.found[site];
        let (mouth, end) = (site.cell, site.stand());
        let Kind::Tunnel {
            length, in_line, ..
        } = &mut site.kind
        else {
            return true;
        };
        let length2 = *length * *length;
        let is_farther = |&c: &Cell| c == mouth || c.distance2(end) > length2;
        let clear = self.cells.iter().all(is_farther);
        *in_line = Some(clear);
        clear
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::episode::{Episode, Setup};
    use crate::mechanics::sonic_boom;
    use crate::nav::Search;

    fn start(seed: &str) -> (Episode, Survey) {
        let e = Episode::new(&Setup::new(seed)).expect("арена");
        let survey = Survey::new(&e.observe(), &e.world, &Params::default());
        (e, survey)
    }

    fn finished(seed: &str) -> (Episode, Survey) {
        let (e, mut survey) = start(seed);
        assert!(survey.step(&e.world, &e.observe().me.items, u32::MAX));
        (e, survey)
    }

    #[test]
    fn slicing_the_work_does_not_change_the_result() {
        let (_, whole) = finished("t-slice");
        let (e, mut sliced) = start("t-slice");
        let items = e.observe().me.items;
        let ticks = (1..)
            .find(|_| sliced.step(&e.world, &items, 37))
            .expect("закончится");
        assert!(ticks > 50, "{ticks}");
        assert!(!whole.sites().is_empty());
        assert_eq!(whole.sites(), sliced.sites());
        assert_eq!(whole.warden_cells(), sliced.warden_cells());
    }

    #[test]
    fn a_portion_never_overruns_a_tick() {
        let (e, mut survey) = start("t-budget");
        let items = e.observe().me.items;
        let mut portions = 0;
        while let Some(cost) = survey.portion(&e.world, &items) {
            assert!((1..=200).contains(&cost), "{cost}");
            portions += 1;
        }
        assert!(portions > 20, "{portions}");
    }

    #[test]
    fn sites_are_out_of_reach_from_everywhere() {
        let gap = |a: i32, b: i32| (f64::from((a - b).abs()) - 0.5).max(0.0);
        // запасы Params::default() — по блоку
        let (radius, height) = (sonic_boom::RANGE.0 + 1.0, sonic_boom::RANGE.1 as i32 + 1);
        let (mut pillars, mut tunnels) = (0, 0);
        for seed in ["t-safe-1", "t-safe-2", "t-safe-3", "t-safe-4"] {
            let (_, survey) = finished(seed);
            let near = |at: Cell| {
                let in_circle = move |c: &&Cell| {
                    let (dx, dz) = (gap(c.x, at.x), gap(c.z, at.z));
                    dx * dx + dz * dz < radius * radius
                };
                survey.warden_cells().iter().filter(in_circle)
            };
            for site in survey.sites() {
                let at = site.stand();
                if let Kind::Pillar { .. } = site.kind {
                    pillars += 1;
                    // с края вершины бот свисает над соседними столбцами
                    for (dx, dz) in (-1..=1).flat_map(|dx| (-1..=1).map(move |dz| (dx, dz))) {
                        let below = |c: &Cell| at.y - c.y >= height;
                        assert!(near(at.offset(dx, 0, dz)).all(below), "{seed}: {site:?}");
                    }
                    continue;
                }
                tunnels += i32::from(site.kind != Kind::Spot);
                let below = near(at).all(|c| at.y - c.y >= height);
                let above = near(at).all(|c| c.y - at.y >= height);
                assert!(below || above, "{seed}: {site:?}");
            }
        }
        assert!(pillars > 0 && tunnels > 0);
    }

    /// Где встанет Варден, идущий к боту в конце тоннеля.
    fn warden_stops_at(e: &Episode, survey: &mut Survey, target: Cell) -> Cell {
        let (w, finder) = (&e.world, &mut survey.warden_paths);
        let start = finder.graph.node_at(w, e.warden.body.feet);
        let search = Search {
            start: start.expect("Варден на опоре"),
            goal: None,
            target: target.stand(),
            max_nodes: u32::MAX,
            max_range: None,
            weight: 1.0,
        };
        w.cell(*finder.find(w, search).nodes.last().expect("путь"))
    }

    #[test]
    fn a_tunnel_in_line_brings_the_warden_to_its_mouth() {
        let mut clear = 0;
        for seed in ["t-line-1", "t-line-2", "t-line-3", "t-line-4"] {
            let (e, mut survey) = finished(seed);
            for i in 0..survey.sites().len() {
                let site = survey.sites()[i];
                let is_open = matches!(site.kind, Kind::Tunnel { in_line: None, .. });
                if is_open && survey.check_line(i) {
                    clear += 1;
                    let stop = warden_stops_at(&e, &mut survey, site.stand());
                    assert_eq!(stop, site.cell, "{seed}");
                }
            }
        }
        assert!(clear > 0);
    }
}
