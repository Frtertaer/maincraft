//! Пути бота от начала боя до всех клеток, куда он может прийти: дерево Дейкстры.

use crate::geom::Vec3;
use crate::nav::{walk_back, MinHeap, NavGraph, Node, Steps, NO_NODE};
use crate::voxel::World;
use std::mem;

#[derive(Debug, Clone)]
pub struct Paths {
    /// Одинарная точность — как в модуле на JS: от неё зависит, какой из почти равных путей выбран.
    distance: Vec<f32>,
    parent: Vec<Node>,
    closed: Vec<bool>,
    heap: MinHeap,
    steps: Steps,
    /// Клетки от ближних к дальним.
    pub order: Vec<Node>,
}

impl Paths {
    pub fn new(w: &World) -> Self {
        let cells = w.blocks().len();
        let columns = (w.size().x * w.size().z) as usize;
        Self {
            distance: vec![f32::INFINITY; cells],
            parent: vec![NO_NODE; cells],
            closed: vec![false; cells],
            heap: MinHeap::with_capacity(4096),
            steps: Steps::default(),
            order: Vec::with_capacity(columns),
        }
    }

    /// Очередные клетки и цена этой работы. None — пройдены все. from — откуда идёт бот.
    pub fn spread(&mut self, w: &World, graph: NavGraph, from: Vec3) -> Option<u32> {
        const CHUNK: usize = 200;
        if self.order.is_empty() {
            let start = graph.node_at(w, from)?;
            self.distance[start as usize] = 0.0;
            self.heap.push(start, 0.0);
        }
        while let Some(node) = self.heap.pop() {
            if mem::replace(&mut self.closed[node as usize], true) {
                continue;
            }
            self.order.push(node);
            let here = self.distance(node);
            graph.expand(w, node, &mut self.steps);
            for (next, step) in self.steps.iter() {
                let (total, best) = (here + step, &mut self.distance[next as usize]);
                if total < f64::from(*best) {
                    *best = total as f32;
                    self.parent[next as usize] = node;
                    self.heap.push(next, total);
                }
            }
            if self.order.len().is_multiple_of(CHUNK) {
                return Some(CHUNK as u32 / 2);
            }
        }
        None
    }

    /// Цена пути до клетки, в блоках.
    pub fn distance(&self, to: Node) -> f64 {
        f64::from(self.distance[to as usize])
    }

    pub fn route_to(&self, to: Node) -> Vec<Node> {
        walk_back(&self.parent, to)
    }
}
