//! Тактика боя с Варденом. Идея: стрелять из лука оттуда, где он не достаёт ни ударом, ни Sonic Boom.
//!
//! ```text
//! разведка арены (survey: danger, paths, sites) → выбор места (choice, pillar)
//!   → путь и постройка (position, build) → бой со столба (on_pillar) или из укрытия (in_shelter)
//! ```
//!
//! Пока позиция не готова, бот отвлекает Вардена снежками (noise), а далёкому не даёт закопаться (trip). Прицел —
//! shooting и ballistics. Часов и случайных чисел нет: на одни и те же наблюдения ответ один и тот же.

mod ballistics;
mod build;
mod choice;
mod danger;
mod fight;
mod in_shelter;
mod motion;
mod noise;
mod now;
mod on_pillar;
mod params;
mod paths;
mod pillar;
mod position;
mod shooting;
mod sites;
mod survey;
mod trip;

use crate::mechanics::Ticks;
use crate::observation::{Action, Observation};
use crate::voxel::World;
use choice::{Choice, Decision};
use noise::Noise;
use now::{Memory, Now};
use position::Position;
use survey::Survey;

pub use params::Params;
pub use sites::{Kind, Site};

/// Чем занята тактика.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Survey,
    Choice,
    Approach,
    Build,
    Fight,
}

impl Phase {
    pub const ALL: [Phase; 5] = [
        Phase::Survey,
        Phase::Choice,
        Phase::Approach,
        Phase::Build,
        Phase::Fight,
    ];

    /// Имя, общее с модулем на JS.
    pub const fn id(self) -> &'static str {
        match self {
            Phase::Survey => "analyze",
            Phase::Choice => "verify",
            Phase::Approach => "goto",
            Phase::Build => "build",
            Phase::Fight => "engage",
        }
    }
}

/// Чем занят бот, который воюет из укрытия.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Ждёт выстрела.
    Hold,
    /// Вышел подманить Вардена.
    Lure,
    /// Подходит к застрявшему.
    Advance,
    Retreat,
}

impl Mode {
    pub const ALL: [Mode; 4] = [Mode::Hold, Mode::Lure, Mode::Advance, Mode::Retreat];

    /// Имя, общее с модулем на JS.
    pub const fn id(self) -> &'static str {
        match self {
            Mode::Hold => "hold",
            Mode::Lure => "lure",
            Mode::Advance => "advance",
            Mode::Retreat => "retreat",
        }
    }
}

/// Что произошло за бой: для сводки и отладки, на решения не влияет.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Events {
    pub chosen_at: Option<Ticks>,
    pub ready_at: Option<Ticks>,
    pub first_shot_at: Option<Ticks>,
    pub shots: u32,
    /// Снежки, отвлёкшие Вардена от места работ, и снежки, продлившие срок до закапывания.
    pub distractions: u32,
    pub refreshes: u32,
    /// Подзывы снежком и стрелой.
    pub calls: u32,
    pub arrow_calls: u32,
    /// Выходы, чтобы подманить, их продления и подходы к застрявшему Вардену.
    pub excursions: u32,
    pub lure_extends: u32,
    pub advances: u32,
    pub trips: u32,
    /// Новые пути вместо тех, где бот застрял.
    pub replans: u32,
    /// Отброшенные при выборе столбы и тоннели.
    pub rejected: u32,
    pub line_rejected: u32,
}

impl Events {
    /// С именами из сводки модуля на JS; чего не было — −1.
    pub fn named(&self) -> [(&'static str, f64); 15] {
        let when = |tick: Option<Ticks>| tick.map_or(-1.0, f64::from);
        [
            ("chosenAt", when(self.chosen_at)),
            ("readyAt", when(self.ready_at)),
            ("firstShotAt", when(self.first_shot_at)),
            ("shots", self.shots.into()),
            ("distractions", self.distractions.into()),
            ("refreshes", self.refreshes.into()),
            ("calls", self.calls.into()),
            ("arrowCalls", self.arrow_calls.into()),
            ("excursions", self.excursions.into()),
            ("lureExtends", self.lure_extends.into()),
            ("advances", self.advances.into()),
            ("trips", self.trips.into()),
            ("replans", self.replans.into()),
            ("rejected", self.rejected.into()),
            ("lineRejected", self.line_rejected.into()),
        ]
    }
}

/// Общее для всех стадий боя.
#[derive(Debug, Clone)]
struct Kit {
    survey: Survey,
    noise: Noise,
    events: Events,
}

#[allow(
    clippy::large_enum_variant,
    reason = "стадия у тактики одна, беречь на ней память незачем"
)]
#[derive(Debug, Clone)]
enum Stage {
    Survey,
    Choice(Choice),
    Position(Position),
    /// Подходящего места нет: стрелять оттуда, где застали.
    InTheOpen,
}

#[derive(Debug, Clone)]
pub struct Tactic {
    params: Params,
    memory: Memory,
    kit: Kit,
    stage: Stage,
}

impl Tactic {
    /// o — первое наблюдение. Большие массивы выделяются здесь, до боя.
    pub fn new(o: &Observation, w: &World, params: Params) -> Self {
        Self {
            memory: Memory::new(o),
            kit: Kit {
                survey: Survey::new(o, w, &params),
                noise: Noise::new(),
                events: Events::default(),
            },
            stage: Stage::Survey,
            params,
        }
    }

    /// Решение на один тик.
    pub fn tick(&mut self, o: &Observation, w: &World) -> Action {
        let mut a = Action::default();
        self.memory.update(o);
        if !o.warden.alive {
            return a;
        }
        let now = Now {
            tick: o.tick,
            me: &o.me,
            warden: &o.warden,
            w,
            params: &self.params,
            memory: &self.memory,
        };
        if let Some(next) = self.stage.step(now, &mut self.kit, &mut a) {
            self.stage = next;
        }
        a
    }

    pub fn phase(&self) -> Phase {
        match &self.stage {
            Stage::Survey => Phase::Survey,
            Stage::Choice(_) => Phase::Choice,
            Stage::Position(position) => position.phase(),
            Stage::InTheOpen => Phase::Fight,
        }
    }

    /// None — бот не в укрытии.
    pub fn mode(&self) -> Option<Mode> {
        match &self.stage {
            Stage::Position(position) => position.mode(),
            _ => None,
        }
    }

    /// Выбранное место.
    pub fn site(&self) -> Option<Site> {
        match &self.stage {
            Stage::Position(position) => Some(position.site),
            _ => None,
        }
    }

    /// Сколько мест нашла разведка.
    pub fn sites_found(&self) -> usize {
        self.kit.survey.sites().len()
    }

    pub fn events(&self) -> &Events {
        &self.kit.events
    }
}

impl Stage {
    /// Тик стадии; Some — следующая.
    fn step(&mut self, now: Now, kit: &mut Kit, a: &mut Action) -> Option<Stage> {
        /// Работы разведки за тик.
        const SURVEY_BUDGET: u32 = 300;
        match self {
            Stage::Survey => {
                a.sneak = now.needs_stealth();
                let is_done = kit.survey.step(now.w, &now.me.items, SURVEY_BUDGET);
                is_done.then(|| Stage::Choice(Choice::new(now, kit.survey.sites())))
            }
            Stage::Choice(choice) => {
                a.sneak = now.needs_stealth();
                let next = match choice.step(now, &mut kit.survey, &mut kit.events) {
                    Decision::Pending => return None,
                    Decision::Nowhere => Stage::InTheOpen,
                    Decision::Site(site) => {
                        let route = kit.survey.route_to(now.w, &site);
                        Stage::Position(Position::new(site, route))
                    }
                };
                kit.events.chosen_at = Some(now.tick);
                Some(next)
            }
            Stage::Position(position) => {
                position.step(now, kit, a);
                None
            }
            Stage::InTheOpen => {
                a.sneak = true;
                fight::shoot(now, 0, &mut kit.events, a);
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::episode::{Episode, Outcome, Setup};

    fn fight(seed: &str) -> (Episode, Tactic) {
        let mut e = Episode::new(&Setup::new(seed)).expect("арена");
        let mut tactic = Tactic::new(&e.observe(), &e.world, Params::default());
        while e.outcome().is_none() {
            e.step(&tactic.tick(&e.observe(), &e.world));
        }
        (e, tactic)
    }

    #[test]
    fn wins_from_a_pillar_and_from_a_tunnel() {
        // во втором бою Варден застрял за изгибом: бот выходил его подманить, а потом подошёл сам
        let (e, tactic) = fight("p0");
        assert_eq!(e.outcome(), Some(Outcome::Win));
        assert_eq!(tactic.phase(), Phase::Fight);
        let site = tactic.site().expect("место выбрано");
        assert!(matches!(site.kind, Kind::Pillar { .. }), "{site:?}");
        assert!(tactic.events().shots > 0);

        let (e, tactic) = fight("dev116");
        assert_eq!(e.outcome(), Some(Outcome::Win));
        let site = tactic.site().expect("место выбрано");
        assert!(matches!(site.kind, Kind::Tunnel { .. }), "{site:?}");
        assert!(tactic.events().excursions > 0 && tactic.events().advances > 0);
    }

    #[test]
    fn a_dead_warden_needs_no_tactic() {
        let e = Episode::new(&Setup::new("p0")).expect("арена");
        let mut o = e.observe();
        let mut tactic = Tactic::new(&o, &e.world, Params::default());
        o.warden.alive = false;
        assert_eq!(tactic.tick(&o, &e.world), Action::default());
        assert_eq!(tactic.phase(), Phase::Survey);
    }
}
