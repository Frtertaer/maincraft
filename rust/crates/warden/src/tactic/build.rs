//! Постройка позиции: столб под собой или тоннель в скале.

use super::motion::steer;
use super::now::Now;
use super::pillar::Pillar;
use super::sites::Site;
use crate::geom::Cell;
use crate::items::Item;
use crate::observation::{Action, Placement};

/// Как идёт постройка.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    Working,
    /// Построено, осталось встать на место.
    Settling,
    Ready,
}

impl Progress {
    fn settled(is_ready: bool) -> Self {
        if is_ready {
            Progress::Ready
        } else {
            Progress::Settling
        }
    }
}

/// Столб: прыжок — и блок под ноги.
#[derive(Debug, Clone)]
pub struct PillarWork {
    pub pillar: Pillar,
    /// Сколько блоков уже стоит.
    pub built: i32,
}

impl PillarWork {
    pub fn new(pillar: Pillar) -> Self {
        Self { pillar, built: 0 }
    }

    pub fn step(&mut self, now: Now, a: &mut Action) -> Progress {
        let (me, base) = (now.me, self.pillar.base);
        let stands = |k: i32| now.w.is_solid(base.up(k));
        // сервер мог отклонить установку и вернуть воздух
        while self.built > 0 && !stands(self.built - 1) {
            self.built -= 1;
        }
        while self.built < self.pillar.height && stands(self.built) {
            self.built += 1;
        }
        a.sneak = true;
        a.pitch = Some(90.0);
        let top = base.up(self.built);
        let feet = me.feet.y;
        if self.built >= self.pillar.height {
            return Progress::settled(me.on_ground && feet >= f64::from(top.y) - 1e-6);
        }
        a.movement = steer(me, base.stand(), 0.3);
        a.jump = true;
        let is_above = !me.on_ground && feet >= f64::from(top.y + 1);
        let item = Item::BLOCKS.into_iter().find(|&item| me.items.has(item));
        a.place = item
            .filter(|_| is_above)
            .map(|item| Placement { cell: top, item });
        Progress::Working
    }
}

/// Тоннель 1×2: верхний блок, нижний — и шаг вперёд.
#[derive(Debug, Clone)]
pub struct TunnelWork {
    blocks: Vec<Cell>,
    mouth: Cell,
    side: Cell,
    end: Cell,
}

impl TunnelWork {
    pub fn new(site: &Site, side: Cell, length: i32) -> Self {
        let mouth = site.cell;
        let pair = |k: i32| {
            let floor = mouth.offset(side.x * k, 0, side.z * k);
            [floor.up(1), floor]
        };
        Self {
            blocks: (1..=length).flat_map(pair).collect(),
            mouth,
            side,
            end: site.stand(),
        }
    }

    pub fn step(&self, now: Now, a: &mut Action) -> Progress {
        a.sneak = true;
        // с начала каждый раз: сервер мог отклонить ломание и вернуть блок
        let next = self.blocks.iter().position(|&c| now.w.is_solid(c));
        let Some(next) = next else {
            a.movement = steer(now.me, self.end.stand(), 0.4);
            return Progress::settled(a.movement.is_none() && now.me.on_ground);
        };
        let k = next as i32 / 2;
        let before = self.mouth.offset(self.side.x * k, 0, self.side.z * k);
        a.movement = steer(now.me, before.stand(), 0.4);
        a.dig = Some(self.blocks[next]);
        Progress::Working
    }
}
