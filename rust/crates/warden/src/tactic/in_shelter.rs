//! Бой из тоннеля или готового места: ждать выстрела в безопасной клетке; если Варден не идёт — выйти и подманить его, а
//! если застрял — подойти на расстояние, где Sonic Boom ещё не достаёт.

use super::fight::{recover, shoot};
use super::motion::{steer, Walk};
use super::now::Now;
use super::{Events, Kit, Mode};
use crate::geom::Vec3;
use crate::items::Use;
use crate::mechanics::{sonic_boom, warden, Ticks};
use crate::nav::{Node, PathTask};
use crate::observation::Action;
use crate::voxel::World;
use maincraft_core::math::hypot;

/// Ближе этого Варден опасен, даже если ещё спокоен.
const TOO_CLOSE: f64 = 7.0;
/// Узлов на поиск пути к Вардену.
const MAX_NODES: u32 = 2500;

#[derive(Debug, Clone)]
pub struct InShelter {
    /// Безопасная точка.
    safe: Vec3,
    state: State,
    /// Тиков без выстрела.
    idle: Ticks,
    /// Начатый поиск пути. Поиск для подхода переживает отступление.
    search: Option<Search>,
    /// Где Варден стоит и с какого тика.
    parked: (Vec3, Ticks),
    /// Когда закончился последний подход.
    advanced_at: Option<Ticks>,
}

#[derive(Debug, Clone)]
enum State {
    /// Ждать в безопасной точке.
    Hold,
    Lure(Lure),
    Advance(Advance),
    /// Назад: по пройденному пути, а если никуда не уходил — прямо.
    Retreat(Option<Walk>),
}

#[derive(Debug, Clone)]
enum Search {
    /// И сколько блоков пути пройти.
    Lure(PathTask, f64),
    Advance(PathTask),
}

impl InShelter {
    pub fn new(now: Now, safe: Vec3) -> Self {
        Self {
            safe,
            state: State::Hold,
            idle: 0,
            search: None,
            parked: (now.memory.first_seen, 0),
            advanced_at: None,
        }
    }

    pub fn mode(&self) -> Mode {
        match self.state {
            State::Hold => Mode::Hold,
            State::Lure(_) => Mode::Lure,
            State::Advance(_) => Mode::Advance,
            State::Retreat(_) => Mode::Retreat,
        }
    }

    pub fn step(&mut self, now: Now, kit: &mut Kit, a: &mut Action) {
        /// Сдвинулся меньше — всё ещё стоит.
        const PARKED: f64 = 0.6;
        a.sneak = true;
        let foe = now.warden.feet;
        let is_exposed = !kit.survey.is_safe(now.me.feet.feet_cell());
        if foe.flat_distance(self.parked.0) > PARKED {
            self.parked = (foe, now.tick);
        }
        if self.is_in_danger(now, is_exposed) {
            self.retreat(now);
        }
        if matches!(self.state, State::Retreat(_)) {
            self.step_back(now, is_exposed, &mut kit.events, a);
            return;
        }
        if recover(now, !is_exposed, a) {
            return;
        }
        if now.is_warden_busy() {
            a.movement = steer(now.me, self.safe, 0.4);
            return;
        }
        let can_shoot = !is_exposed || now.warden_distance() >= TOO_CLOSE;
        if can_shoot && shoot(now, self.idle, &mut kit.events, a) {
            self.idle = 0;
            return;
        }
        self.idle += 1;
        match self.state {
            State::Lure(_) => self.step_lure(now, kit, a),
            State::Advance(_) => self.step_advance(now, a),
            State::Hold | State::Retreat(_) => self.hold(now, kit, a),
        }
    }

    // ---------- отступление ----------

    fn is_in_danger(&self, now: Now, is_exposed: bool) -> bool {
        let charged_at = now.warden.charged_at;
        let is_charging = charged_at.is_some_and(|at| now.tick - at <= sonic_boom::DAMAGE_TICK);
        let distance = now.warden_distance();
        match &self.state {
            State::Hold | State::Lure(_) => {
                is_exposed && (is_charging || now.is_warden_hostile() || distance < TOO_CLOSE)
            }
            State::Advance(advance) => {
                let moved = now.warden.feet.flat_distance(advance.from);
                is_charging || distance < safe_distance(now) - 1.0 || moved > 1.0
            }
            State::Retreat(_) => false,
        }
    }

    fn retreat(&mut self, now: Now) {
        let back = match &self.state {
            State::Lure(lure) => Some(lure.walk.back()),
            State::Advance(advance) => {
                self.advanced_at = Some(now.tick);
                Some(advance.walk.back())
            }
            State::Hold | State::Retreat(_) => None,
        };
        self.state = State::Retreat(back);
        self.search.take_if(|s| matches!(s, Search::Lure(..)));
    }

    fn step_back(&mut self, now: Now, is_exposed: bool, events: &mut Events, a: &mut Action) {
        let is_over = if let State::Retreat(Some(walk)) = &mut self.state {
            let step = walk.step(now.w, now.me, false);
            step.apply(now.me, false, a);
            step.is_over()
        } else {
            a.sneak = false;
            a.movement = steer(now.me, self.safe, 0.4);
            a.sprint = a.movement.is_some();
            a.movement.is_none()
        };
        if is_over || !is_exposed {
            self.state = State::Hold;
            self.idle = 0;
        }
        if !is_exposed && shoot(now, self.idle, events, a) {
            a.movement = None;
        }
    }

    // ---------- ожидание ----------

    fn hold(&mut self, now: Now, kit: &mut Kit, a: &mut Action) {
        a.movement = steer(now.me, self.safe, 0.3);
        let is_in_place = a.movement.is_none();
        if is_in_place {
            a.using = Some(Use::Bow);
        }
        if now.is_warden_hostile() {
            self.plan_advance(now, kit, is_in_place);
        } else {
            self.plan_lure(now, kit);
        }
    }

    /// Варден не идёт или скоро закопается — найти к нему путь и выйти.
    fn plan_lure(&mut self, now: Now, Kit { survey, events, .. }: &mut Kit) {
        /// Насколько дальше идти, если Варден вот-вот закопается.
        const FURTHER: f64 = 20.0;
        let is_leaving = now.is_warden_leaving();
        if !is_leaving && f64::from(self.idle) <= now.params.lure_delay {
            self.search = None;
            return;
        }
        let finder = &mut survey.bot_paths;
        if !matches!(self.search, Some(Search::Lure(..))) {
            let further = if is_leaving { FURTHER } else { 0.0 };
            let length = now.params.lure_max_dist + further;
            let task = now.path_to_warden(finder, MAX_NODES);
            self.search = task.map(|task| Search::Lure(task, length));
        }
        let Some(Search::Lure(task, length)) = &mut self.search else {
            return;
        };
        let Some(route) = task.poll(finder, now.w) else {
            return;
        };
        if let Some(lure) = Lure::new(now.w, route.nodes, *length) {
            self.state = State::Lure(lure);
            events.excursions += 1;
        }
        self.search = None;
    }

    /// Разозлённый Варден застрял, а выстрела давно нет — найти к нему путь и подойти.
    fn plan_advance(&mut self, now: Now, kit: &mut Kit, is_in_place: bool) {
        /// Сколько тиков Варден должен стоять, сколько — не быть выстрела, и пауза между подходами.
        const PARKED_FOR: Ticks = 40;
        const IDLE_FOR: Ticks = 60;
        const PAUSE: Ticks = 200;
        let finder = &mut kit.survey.bot_paths;
        let is_parked = now.tick - self.parked.1 >= PARKED_FOR;
        if let Some(Search::Advance(task)) = &mut self.search {
            let Some(route) = task.poll(finder, now.w) else {
                return;
            };
            self.search = None;
            let advance = Advance::new(now, route.nodes).filter(|_| is_parked);
            if let Some(advance) = advance {
                self.state = State::Advance(advance);
                kit.events.advances += 1;
            } else {
                self.advanced_at = Some(now.tick);
            }
            return;
        }
        let has_paused = self.advanced_at.is_none_or(|at| now.tick - at > PAUSE);
        let is_due = is_in_place && is_parked && self.idle > IDLE_FOR && has_paused;
        let is_far = now.warden_distance() >= safe_distance(now) + 2.0;
        let task = (is_due && is_far).then(|| now.path_to_warden(finder, MAX_NODES));
        self.search = task.flatten().map(Search::Advance);
    }

    // ---------- вне укрытия ----------

    fn step_lure(&mut self, now: Now, Kit { noise, events, .. }: &mut Kit, a: &mut Action) {
        /// Столько тиков в конце пути ждать, прежде чем пройти дальше и прежде чем вернуться.
        const EXTEND_AFTER: Ticks = 24;
        const GIVE_UP_AFTER: Ticks = 160;
        let State::Lure(lure) = &mut self.state else {
            return;
        };
        if now.is_warden_hostile() {
            self.retreat(now);
            return;
        }
        let stealth = now.needs_stealth();
        let step = lure.walk.step(now.w, now.me, stealth);
        step.apply(now.me, stealth, a);
        if !step.is_over() {
            return;
        }
        a.movement = None;
        if lure.waited == 0 {
            lure.arrived_at = now.tick;
        }
        lure.waited += 1;
        if !noise.call(now, events, a) {
            a.using = Some(Use::Bow);
        }
        let has_called = noise.is_drawing() || noise.thrown_at >= lure.arrived_at;
        if step.done && lure.waited > EXTEND_AFTER && !has_called && lure.extend(now) {
            events.lure_extends += 1;
        } else if lure.waited > GIVE_UP_AFTER {
            self.retreat(now);
        }
    }

    fn step_advance(&mut self, now: Now, a: &mut Action) {
        /// Столько тиков ждать выстрела в конце пути.
        const GIVE_UP_AFTER: Ticks = 100;
        let State::Advance(advance) = &mut self.state else {
            return;
        };
        let step = advance.walk.step(now.w, now.me, false);
        step.apply(now.me, false, a);
        if !step.is_over() {
            return;
        }
        a.movement = None;
        a.sprint = false;
        a.sneak = true;
        a.using = Some(Use::Bow);
        advance.waited += 1;
        if advance.waited > GIVE_UP_AFTER {
            self.retreat(now);
        }
    }
}

/// Расстояние, с которого бот успеет уйти от Sonic Boom: Варден бегает не быстрее него.
fn safe_distance(now: Now) -> f64 {
    const HEAD_START: f64 = 6.0;
    sonic_boom::RANGE.0 + now.params.margin_h + HEAD_START
}

/// Выход навстречу Вардену: чистый выстрел может открыться на любом шаге, а в конце пути Вардена подзывают.
#[derive(Debug, Clone)]
struct Lure {
    /// Путь до самого Вардена; бот проходит только начало.
    route: Vec<Node>,
    /// Сколько блоков пройти.
    length: f64,
    walk: Walk,
    /// Сколько раз прошёл дальше намеченного.
    extended: u32,
    /// Тиков в конце пути, и когда туда пришёл.
    waited: Ticks,
    arrived_at: Ticks,
}

impl Lure {
    /// None — идти некуда.
    fn new(w: &World, route: Vec<Node>, length: f64) -> Option<Self> {
        let walk = Walk::new(beginning(w, &route, length).to_vec());
        (walk.len() > 1).then_some(Self {
            walk,
            route,
            length,
            extended: 0,
            waited: 0,
            arrived_at: 0,
        })
    }

    /// С конца пути не подозвать (мешает стена) — пройти ещё немного, но не вплотную к Вардену. false — некуда.
    fn extend(&mut self, now: Now) -> bool {
        const MAX_TIMES: u32 = 3;
        const BLOCKS: f64 = 6.0;
        if self.extended >= MAX_TIMES {
            return false;
        }
        let length = self.length + BLOCKS * f64::from(self.extended + 1);
        let longer = beginning(now.w, &self.route, length);
        let passed = self.walk.len();
        let more = far_steps(now, &longer[passed..], warden::HEARING_RANGE + 3.0);
        if more == 0 {
            return false;
        }
        self.walk.extend(longer[..passed + more].to_vec());
        self.extended += 1;
        self.waited = 0;
        true
    }
}

/// Подход к застрявшему Вардену: издалека дуга стрелы задевает потолок тоннеля.
#[derive(Debug, Clone)]
struct Advance {
    walk: Walk,
    /// Где Варден стоял. Сдвинется — назад.
    from: Vec3,
    waited: Ticks,
}

impl Advance {
    /// None — и первый шаг уже слишком близко.
    fn new(now: Now, mut route: Vec<Node>) -> Option<Self> {
        let steps = far_steps(now, &route[1..], safe_distance(now));
        route.truncate(1 + steps);
        (steps > 0).then(|| Self {
            walk: Walk::new(route),
            from: now.warden.feet,
            waited: 0,
        })
    }
}

/// Начало пути не длиннее length блоков, считая подъёмы и спуски.
fn beginning<'a>(w: &World, route: &'a [Node], length: f64) -> &'a [Node] {
    let mut passed = 0.0;
    let steps = route.windows(2).take_while(|pair| {
        let step = w.cell(pair[1]).corner() - w.cell(pair[0]).corner();
        passed += hypot([step.x, step.z]) + step.y.abs();
        passed <= length
    });
    &route[..=steps.count()]
}

/// Сколько первых клеток пути не ближе distance к Вардену.
fn far_steps(now: Now, route: &[Node], distance: f64) -> usize {
    let foe = now.warden.feet;
    let is_far = |node: &&Node| now.w.cell(**node).stand().flat_distance(foe) >= distance;
    route.iter().take_while(is_far).count()
}
