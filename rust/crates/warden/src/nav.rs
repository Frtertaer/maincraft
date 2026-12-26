//! Навигация по клеткам для существа высотой H клеток (бот — 2, Варден — 3: рост 2.9).
//!
//! Узел — клетка ног: под ней твёрдый блок, а она и H − 1 клеток над ней свободны. Переходы: четыре стороны на том же
//! уровне; диагонали, если свободны обе соседние стороны; подъём на блок прыжком; шаг с края до опоры не глубже
//! `max_drop`. До недостижимой цели путь ведёт в ближайший к ней узел, как `PathNavigation` у мобов.
//!
//! Порядок соседей и правила кучи при равных ключах — часть поведения: от них зависит, какой из равных путей выбран.

use crate::geom::{Cell, Vec3};
use crate::voxel::World;
use std::f64::consts::SQRT_2;

/// Узел — номер клетки мира ([`World::id`]).
pub type Node = u32;
/// «Нет узла» в массивах предков.
pub const NO_NODE: Node = Node::MAX;

/// Доплата за подъём на блок и за каждый блок падения; шаг стоит 1.
const UP_COST: f64 = 0.5;
const DROP_COST: f64 = 0.2;

const SIDES: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
const DIAGONALS: [(i32, i32); 4] = [(1, 1), (1, -1), (-1, 1), (-1, -1)];

/// Двоичная куча (ключ, узел). Стандартная не подходит: при равных ключах порядок выдачи должен быть как в JS.
#[derive(Debug, Clone, Default)]
pub struct MinHeap {
    items: Vec<(f64, Node)>,
}

impl MinHeap {
    pub fn with_capacity(n: usize) -> Self {
        Self {
            items: Vec::with_capacity(n),
        }
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }

    pub fn push(&mut self, node: Node, key: f64) {
        let mut i = self.items.len();
        self.items.push((key, node));
        while i > 0 {
            let parent = (i - 1) / 2;
            if self.items[parent].0 <= key {
                break;
            }
            self.items[i] = self.items[parent];
            i = parent;
        }
        self.items[i] = (key, node);
    }

    pub fn pop(&mut self) -> Option<Node> {
        let last = self.items.pop()?;
        let Some(&(_, top)) = self.items.first() else {
            return Some(last.1);
        };
        let n = self.items.len();
        let mut i = 0;
        loop {
            let mut child = 2 * i + 1;
            if child >= n {
                break;
            }
            if child + 1 < n && self.items[child + 1].0 < self.items[child].0 {
                child += 1;
            }
            if self.items[child].0 >= last.0 {
                break;
            }
            self.items[i] = self.items[child];
            i = child;
        }
        self.items[i] = last;
        Some(top)
    }
}

/// Переходы из узла: соседи и цены.
#[derive(Debug, Clone, Default)]
pub struct Steps {
    list: [(Node, f64); 8],
    len: usize,
}

impl Steps {
    fn push(&mut self, node: Node, cost: f64) {
        self.list[self.len] = (node, cost);
        self.len += 1;
    }

    pub fn iter(&self) -> impl Iterator<Item = (Node, f64)> + '_ {
        self.list[..self.len].iter().copied()
    }
}

/// Как ходит существо.
#[derive(Debug, Clone, Copy)]
pub struct NavGraph {
    /// Свободных клеток над опорой.
    pub height: i32,
    /// С какой высоты спрыгивает.
    pub max_drop: i32,
}

impl NavGraph {
    pub const BOT: Self = Self {
        height: 2,
        max_drop: 3,
    };
    /// Варден с целью: спрыгнет с любой высоты арены.
    pub const HUNTING_WARDEN: Self = Self {
        height: 3,
        max_drop: 64,
    };

    /// Помещается ли существо: H клеток, начиная с этой, свободны.
    fn fits(&self, w: &World, c: Cell) -> bool {
        (0..self.height).all(|k| !w.is_solid(c.up(k)))
    }

    pub fn standable(&self, w: &World, c: Cell) -> bool {
        w.contains(c) && w.is_solid(c.up(-1)) && self.fits(w, c)
    }

    /// Соседи узла.
    pub fn expand(&self, w: &World, node: Node, out: &mut Steps) {
        out.len = 0;
        let c = w.cell(node);
        for (dx, dz) in SIDES {
            let side = c.offset(dx, 0, dz);
            if !w.contains(side) {
                continue;
            }
            if self.standable(w, side) {
                out.push(w.id(side), 1.0);
                continue;
            }
            // подъём: рядом опора на нашем уровне, над ней место, над нами — клетка для прыжка
            let above = side.up(1);
            if w.is_solid(side) && self.standable(w, above) && !w.is_solid(c.up(self.height)) {
                out.push(w.id(above), 1.0 + UP_COST);
                continue;
            }
            if self.fits(w, side) {
                let mut land = side.up(-1);
                while land.y > 0 && !w.is_solid(land.up(-1)) && c.y - land.y <= self.max_drop {
                    land.y -= 1;
                }
                let drop = c.y - land.y;
                if drop <= self.max_drop && w.is_solid(land.up(-1)) && self.fits(w, land) {
                    out.push(w.id(land), 1.0 + DROP_COST * f64::from(drop));
                }
            }
        }
        for (dx, dz) in DIAGONALS {
            let corner = c.offset(dx, 0, dz);
            if w.contains(corner)
                && self.standable(w, corner)
                && self.fits(w, c.offset(dx, 0, 0))
                && self.fits(w, c.offset(0, 0, dz))
            {
                out.push(w.id(corner), SQRT_2);
            }
        }
    }

    /// Узел под ногами: та же клетка, а если существо в воздухе — ближайшая опора ниже.
    pub fn node_at(&self, w: &World, feet: Vec3) -> Option<Node> {
        let mut c = feet.feet_cell();
        if !w.contains(c.at_height(c.y.max(0))) {
            return None;
        }
        for _ in 0..64 {
            if c.y <= 0 {
                return None;
            }
            if self.standable(w, c) {
                return Some(w.id(c));
            }
            if w.is_solid(c.up(-1)) && !self.fits(w, c) {
                return None;
            }
            c.y -= 1;
        }
        None
    }

    /// Все узлы, до которых можно дойти: по клеткам мира — достижима ли.
    pub fn reachable(&self, w: &World, start: Node) -> Vec<bool> {
        let mut seen = vec![false; w.blocks().len()];
        let mut queue = vec![start];
        let mut steps = Steps::default();
        seen[start as usize] = true;
        while let Some(node) = queue.pop() {
            self.expand(w, node, &mut steps);
            for (next, _) in steps.iter() {
                if !std::mem::replace(&mut seen[next as usize], true) {
                    queue.push(next);
                }
            }
        }
        seen
    }
}

/// Куда искать путь и когда остановиться.
#[derive(Debug, Clone, Copy)]
pub struct Search {
    pub start: Node,
    /// Узел, на котором поиск закончен.
    pub goal: Option<Node>,
    /// Точка, расстояние до которой — эвристика; к ней же ведёт частичный путь.
    pub target: Vec3,
    /// Сколько узлов раскрыть, не больше.
    pub max_nodes: u32,
    /// Дальше от старта соседи не раскрываются (`FOLLOW_RANGE`).
    pub max_range: Option<i32>,
    /// Вес эвристики.
    pub weight: f64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Route {
    /// Узлы от старта до цели или до ближайшего к ней.
    pub nodes: Vec<Node>,
    pub reached: bool,
}

/// Начатый поиск.
#[derive(Debug, Clone)]
struct Progress {
    search: Search,
    generation: u32,
    best: Node,
    best_distance: f64,
    expanded: u32,
    /// Узел закрыт, но ещё не раскрыт: на нём поиск остановился в прошлый раз.
    pending: Option<Node>,
}

/// A* с массивами на весь мир: память выделена заранее, в тиках боя — только счёт.
#[derive(Debug, Clone)]
pub struct Pathfinder {
    pub graph: NavGraph,
    cost: Vec<f64>,
    parent: Vec<Node>,
    /// Номер поиска, который записал cost и parent (вместо очистки массивов).
    stamp: Vec<u32>,
    closed: Vec<u32>,
    generation: u32,
    heap: MinHeap,
    steps: Steps,
}

fn distance_to(c: Cell, target: Vec3) -> f64 {
    (c.stand() - target).length2().sqrt()
}

impl Pathfinder {
    pub fn new(graph: NavGraph, w: &World) -> Self {
        let n = w.blocks().len();
        Self {
            graph,
            cost: vec![0.0; n],
            parent: vec![NO_NODE; n],
            stamp: vec![0; n],
            closed: vec![0; n],
            generation: 0,
            heap: MinHeap::with_capacity(1024),
            steps: Steps::default(),
        }
    }

    pub fn find(&mut self, w: &World, search: Search) -> Route {
        let mut progress = self.begin(w, search);
        while !self.advance(w, &mut progress, u32::MAX) {}
        self.finish(&progress)
    }

    fn begin(&mut self, w: &World, search: Search) -> Progress {
        self.generation = self.generation.checked_add(1).unwrap_or_else(|| {
            self.stamp.fill(0);
            self.closed.fill(0);
            1
        });
        self.heap.clear();
        self.open(search.start, NO_NODE, 0.0);
        let distance = distance_to(w.cell(search.start), search.target);
        self.heap.push(search.start, search.weight * distance);
        Progress {
            search,
            generation: self.generation,
            best: search.start,
            best_distance: distance,
            expanded: 0,
            pending: None,
        }
    }

    fn open(&mut self, node: Node, parent: Node, cost: f64) {
        let i = node as usize;
        self.stamp[i] = self.generation;
        self.cost[i] = cost;
        self.parent[i] = parent;
    }

    /// Раскрыть узлы до очередного кратного chunk; true — поиск закончен.
    fn advance(&mut self, w: &World, p: &mut Progress, chunk: u32) -> bool {
        if let Some(node) = p.pending.take() {
            if self.visit(w, p, node) {
                return true;
            }
        }
        while p.expanded < p.search.max_nodes {
            let Some(node) = self.heap.pop() else {
                return true;
            };
            if self.closed[node as usize] == p.generation {
                continue;
            }
            self.closed[node as usize] = p.generation;
            p.expanded += 1;
            if p.expanded.is_multiple_of(chunk) {
                p.pending = Some(node);
                return false;
            }
            if self.visit(w, p, node) {
                return true;
            }
        }
        true
    }

    /// Раскрыть закрытый узел; true — это цель.
    fn visit(&mut self, w: &World, p: &mut Progress, node: Node) -> bool {
        let c = w.cell(node);
        let distance = distance_to(c, p.search.target);
        if distance < p.best_distance {
            p.best_distance = distance;
            p.best = node;
        }
        if Some(node) == p.search.goal {
            p.best = node;
            return true;
        }
        if let Some(range) = p.search.max_range {
            if c.distance2(w.cell(p.search.start)) >= range * range {
                return false;
            }
        }
        let cost = self.cost[node as usize];
        let mut steps = std::mem::take(&mut self.steps);
        self.graph.expand(w, node, &mut steps);
        for (next, step) in steps.iter() {
            let i = next as usize;
            let total = cost + step;
            if self.closed[i] == p.generation
                || (self.stamp[i] == p.generation && total >= self.cost[i])
            {
                continue;
            }
            self.open(next, node, total);
            let ahead = distance_to(w.cell(next), p.search.target);
            self.heap.push(next, total + p.search.weight * ahead);
        }
        self.steps = steps;
        false
    }

    fn finish(&self, p: &Progress) -> Route {
        Route {
            nodes: walk_back(&self.parent, p.best),
            reached: Some(p.best) == p.search.goal,
        }
    }
}

/// Маршрут из массива предков: от корня до узла.
pub fn walk_back(parent: &[Node], to: Node) -> Vec<Node> {
    let mut nodes = vec![to];
    let mut at = parent[to as usize];
    while at != NO_NODE {
        nodes.push(at);
        at = parent[at as usize];
    }
    nodes.reverse();
    nodes
}

/// Поиск пути, растянутый на тики. Пока он не закончен, тот же [`Pathfinder`] ничего другого не ищет.
#[derive(Debug, Clone)]
pub struct PathTask {
    search: Search,
    chunk: u32,
    progress: Option<Progress>,
}

impl PathTask {
    /// chunk — узлов за вызов.
    pub fn new(search: Search, chunk: u32) -> Self {
        Self {
            search,
            chunk,
            progress: None,
        }
    }

    /// Очередная порция; Some — путь готов.
    pub fn poll(&mut self, finder: &mut Pathfinder, w: &World) -> Option<Route> {
        let mut progress = match self.progress.take() {
            Some(p) => p,
            None => finder.begin(w, self.search),
        };
        if finder.advance(w, &mut progress, self.chunk) {
            return Some(finder.finish(&progress));
        }
        self.progress = Some(progress);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voxel::Block;

    /// Ровный пол 12×12, стена поперёк с проёмом у края.
    fn room() -> World {
        let mut w = World::new(Cell::new(12, 8, 12), Block::Air);
        w.fill(Cell::default(), Cell::new(11, 0, 11), Block::Deepslate);
        w.fill(Cell::new(6, 1, 0), Cell::new(6, 7, 10), Block::Bricks);
        w
    }

    fn search(w: &World, from: Cell, to: Cell) -> Search {
        Search {
            start: w.id(from),
            goal: Some(w.id(to)),
            target: to.stand(),
            max_nodes: 5000,
            max_range: None,
            weight: 1.0,
        }
    }

    #[test]
    fn heap_returns_keys_in_order() {
        let mut heap = MinHeap::default();
        for (node, key) in [5.0, 1.0, 4.0, 1.0, 3.0].into_iter().enumerate() {
            heap.push(node as u32, key);
        }
        let order: Vec<_> = std::iter::from_fn(|| heap.pop()).collect();
        assert_eq!(order, [1, 3, 4, 2, 0]);
    }

    #[test]
    fn a_split_search_finds_the_same_route() {
        let w = room();
        let s = search(&w, Cell::new(2, 1, 2), Cell::new(10, 1, 2));
        let mut finder = Pathfinder::new(NavGraph::BOT, &w);
        let whole = finder.find(&w, s);
        assert!(whole.reached && whole.nodes.len() > 9, "обход через проём");
        let mut task = PathTask::new(s, 7);
        let split = std::iter::repeat_with(|| task.poll(&mut finder, &w)).find_map(|r| r);
        assert_eq!(split, Some(whole));
    }

    #[test]
    fn an_unreachable_goal_gives_the_nearest_node() {
        let mut w = room();
        w.fill(Cell::new(6, 1, 11), Cell::new(6, 7, 11), Block::Bricks);
        let mut finder = Pathfinder::new(NavGraph::BOT, &w);
        let route = finder.find(&w, search(&w, Cell::new(2, 1, 5), Cell::new(10, 1, 5)));
        assert!(!route.reached);
        assert_eq!(
            route.nodes.last().map(|&n| w.cell(n)),
            Some(Cell::new(5, 1, 5))
        );
    }

    #[test]
    fn tall_warden_does_not_fit_a_low_door() {
        let mut w = room();
        w.fill(Cell::new(6, 3, 11), Cell::new(6, 7, 11), Block::Bricks);
        let start = w.id(Cell::new(2, 1, 2));
        let far = w.id(Cell::new(10, 1, 2)) as usize;
        assert!(NavGraph::BOT.reachable(&w, start)[far]);
        assert!(!NavGraph::HUNTING_WARDEN.reachable(&w, start)[far]);
    }
}
