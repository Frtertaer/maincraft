//! Что тактика знает в этом тике и что помнит о Вардене с прошлых.

use super::params::Params;
use crate::geom::Vec3;
use crate::items::Use;
use crate::mechanics::{warden, Ticks};
use crate::nav::{PathTask, Pathfinder, Search};
use crate::observation::{Foe, Me, Observation};
use crate::voxel::World;
use crate::warden::Pose;
use std::collections::VecDeque;

/// Обстановка: наблюдение, мир, числа тактики и память.
#[derive(Debug, Clone, Copy)]
pub struct Now<'a> {
    pub tick: Ticks,
    pub me: &'a Me,
    pub warden: &'a Foe,
    pub w: &'a World,
    pub params: &'a Params,
    pub memory: &'a Memory,
}

impl Now<'_> {
    /// Появляется или закапывается: не слышит и не нападает.
    pub fn is_warden_busy(&self) -> bool {
        matches!(self.warden.pose, Pose::Emerging | Pose::Digging)
    }

    /// Уже идёт к боту: отвлекать и подзывать поздно.
    pub fn is_warden_hostile(&self) -> bool {
        self.warden.anger >= warden::ANGRY || self.warden.pose == Pose::Roaring
    }

    pub fn warden_ear(&self) -> Vec3 {
        self.warden.feet.up(warden::EYE_HEIGHT)
    }

    /// Услышит ли Варден звук в этой точке; margin — поправка к его радиусу слуха.
    pub fn hears(&self, at: Vec3, margin: f64) -> bool {
        self.warden_ear().distance(at) < warden::HEARING_RANGE + margin
    }

    /// Пора ли подкрадываться.
    pub fn needs_stealth(&self) -> bool {
        let margin = self.params.stealth_radius - warden::HEARING_RANGE;
        !self.is_warden_busy() && self.hears(self.me.feet, margin)
    }

    /// До Вардена по горизонтали.
    pub fn warden_distance(&self) -> f64 {
        self.me.feet.flat_distance(self.warden.feet)
    }

    /// Лук натянут полностью.
    pub fn is_bow_drawn(&self) -> bool {
        let drawn = self.params.draw_ticks;
        matches!(self.me.using, Some((Use::Bow, ticks)) if f64::from(ticks) >= drawn)
    }

    /// Варден так давно ничего не слышал, что скоро закопается.
    pub fn is_warden_leaving(&self) -> bool {
        f64::from(self.tick - self.memory.stirred_at) > self.params.deadline
    }

    /// Поиск пути от бота к Вардену, растянутый на тики. None — бот не на опоре.
    pub fn path_to_warden(&self, finder: &Pathfinder, max_nodes: u32) -> Option<PathTask> {
        /// Узлов за тик.
        const CHUNK: u32 = 250;
        /// На сколько блоков ниже Вардена искать опору.
        const DEPTH: i32 = 4;
        let (graph, target) = (finder.graph, self.warden.feet);
        let mut below = (0..=DEPTH).map(|k| target.feet_cell().up(-k));
        let goal = below.find(|&c| graph.standable(self.w, c));
        let search = Search {
            start: graph.node_at(self.w, self.me.feet)?,
            goal: goal.map(|c| self.w.id(c)),
            target,
            max_nodes,
            max_range: None,
            weight: 1.0,
        };
        Some(PathTask::new(search, CHUNK))
    }
}

/// За сколько тиков считается скорость Вардена. Мгновенная не годится: в тупике он ходит туда-обратно, и упреждение
/// уводило бы стрелу к следующему развороту.
const TRACK: usize = 10;

/// Память о Вардене.
#[derive(Debug, Clone)]
pub struct Memory {
    /// Где он был, когда тактику включили.
    pub first_seen: Vec3,
    anger: i32,
    /// Когда он в последний раз злился или слышал помеху: отсюда идёт срок до закапывания.
    pub stirred_at: Ticks,
    /// Где был в последние тики, от старых к новым.
    track: VecDeque<Vec3>,
}

impl Memory {
    pub fn new(o: &Observation) -> Self {
        Self {
            first_seen: o.warden.feet,
            anger: 0,
            stirred_at: 0,
            track: VecDeque::with_capacity(TRACK + 2),
        }
    }

    pub fn update(&mut self, o: &Observation) {
        let foe = &o.warden;
        if foe.anger > self.anger || foe.anger >= warden::ANGRY {
            self.stirred_at = o.tick;
        }
        self.anger = foe.anger;
        if let Some(at) = foe.heard_at {
            self.stirred_at = self.stirred_at.max(at);
        }
        self.track.push_back(foe.feet);
        if self.track.len() > TRACK + 1 {
            self.track.pop_front();
        }
    }

    /// Средняя скорость Вардена по горизонтали.
    pub fn warden_velocity(&self, foe: &Foe) -> Vec3 {
        let ticks = self.track.len().saturating_sub(1);
        match self.track.front() {
            Some(from) if ticks > 0 => {
                let path = foe.feet - *from;
                let ticks = ticks as f64;
                Vec3::new(path.x / ticks, 0.0, path.z / ticks)
            }
            _ => foe.velocity.with_y(0.0),
        }
    }
}
