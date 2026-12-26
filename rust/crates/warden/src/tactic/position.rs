//! Выбранное место: дойти до него, построить позицию и воевать с неё.

use super::build::{PillarWork, Progress, TunnelWork};
use super::in_shelter::InShelter;
use super::motion::Walk;
use super::now::Now;
use super::on_pillar::OnPillar;
use super::pillar::{rest_cells, Pillar};
use super::sites::{Kind, Site};
use super::trip::Trip;
use super::{Kit, Mode, Phase};
use crate::geom::Cell;
use crate::nav::{Node, Pathfinder, Search};
use crate::observation::Action;

#[derive(Debug, Clone)]
pub struct Position {
    pub site: Site,
    stage: Stage,
    /// Вылазка прерывает путь и постройку; потом они продолжаются с того же места.
    trip: Option<Trip>,
}

#[allow(
    clippy::large_enum_variant,
    reason = "стадия у тактики одна, беречь на ней память незачем"
)]
#[derive(Debug, Clone)]
enum Stage {
    Approach(Walk),
    Pillar(PillarWork),
    Tunnel(TunnelWork),
    OnPillar(OnPillar),
    InShelter(InShelter),
}

impl Position {
    /// route — путь бота до места.
    pub fn new(site: Site, route: Vec<Node>) -> Self {
        Self {
            site,
            stage: Stage::Approach(Walk::new(route)),
            trip: None,
        }
    }

    pub fn phase(&self) -> Phase {
        match self.stage {
            Stage::Approach(_) => Phase::Approach,
            Stage::Pillar(_) | Stage::Tunnel(_) => Phase::Build,
            Stage::OnPillar(_) | Stage::InShelter(_) => Phase::Fight,
        }
    }

    pub fn mode(&self) -> Option<Mode> {
        match &self.stage {
            Stage::InShelter(fight) => Some(fight.mode()),
            _ => None,
        }
    }

    pub fn step(&mut self, now: Now, kit: &mut Kit, a: &mut Action) {
        if self.can_leave() && Trip::is_due(now) {
            self.trip = Trip::start(now, &kit.survey.bot_paths);
            kit.events.trips += u32::from(self.trip.is_some());
        }
        let center = self.site.center();
        if let Some(trip) = &mut self.trip {
            if trip.step(now, center, kit, a) {
                self.trip = None;
            }
            return;
        }
        let progress = match &mut self.stage {
            Stage::Approach(walk) => {
                let stealth = now.needs_stealth();
                let step = walk.step(now.w, now.me, stealth);
                step.apply(now.me, stealth, a);
                if step.stuck {
                    *walk = replan(now, &mut kit.survey.bot_paths, self.site.cell);
                    kit.events.replans += 1;
                }
                if step.done {
                    self.stage = self.build(now, kit);
                }
                Progress::Working
            }
            Stage::Pillar(work) => work.step(now, a),
            Stage::Tunnel(work) => work.step(now, a),
            Stage::OnPillar(fight) => return fight.step(now, kit, a),
            Stage::InShelter(fight) => return fight.step(now, kit, a),
        };
        match progress {
            Progress::Working => kit.noise.cover_work(now, center, &mut kit.events, a),
            Progress::Settling => {}
            Progress::Ready => self.stage = self.fight(now, kit),
        }
    }

    /// Можно ли уйти на вылазку: позиция не готова, и бот ещё не на столбе.
    fn can_leave(&self) -> bool {
        self.trip.is_none()
            && match &self.stage {
                Stage::Approach(_) | Stage::Tunnel(_) => true,
                Stage::Pillar(work) => work.built == 0,
                Stage::OnPillar(_) | Stage::InShelter(_) => false,
            }
    }

    /// Бот на месте: что строить. Готовое место строить не нужно.
    fn build(&self, now: Now, kit: &mut Kit) -> Stage {
        match self.site.kind {
            Kind::Spot => self.fight(now, kit),
            Kind::Pillar { height } => Stage::Pillar(PillarWork::new(Pillar {
                base: self.site.cell,
                height,
            })),
            Kind::Tunnel { side, length, .. } => {
                Stage::Tunnel(TunnelWork::new(&self.site, side, length))
            }
        }
    }

    /// Позиция готова.
    fn fight(&self, now: Now, kit: &mut Kit) -> Stage {
        kit.events.ready_at = Some(now.tick);
        if let Kind::Pillar { height } = self.site.kind {
            let base = self.site.cell;
            let pillar = Pillar { base, height };
            let rest = rest_cells(now.w, kit.survey.warden_cells(), pillar);
            Stage::OnPillar(OnPillar::new(pillar, rest))
        } else {
            let safe = self.site.stand().stand();
            Stage::InShelter(InShelter::new(now, safe))
        }
    }
}

/// Застрял — новый путь до места оттуда, где бот сейчас.
fn replan(now: Now, finder: &mut Pathfinder, to: Cell) -> Walk {
    let goal = now.w.id(to);
    let route = finder.graph.node_at(now.w, now.me.feet).map(|start| {
        let search = Search {
            start,
            goal: Some(goal),
            target: to.stand(),
            max_nodes: 4000,
            max_range: None,
            weight: 1.0,
        };
        finder.find(now.w, search).nodes
    });
    Walk::new(route.unwrap_or_else(|| vec![goal]))
}
