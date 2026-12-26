//! Варден 1.21.1: мозг, гнев, слух и ходьба.
//!
//! Мозг повторяет `Brain.tick`: истёкшие воспоминания стираются, затем сенсор, запуск поведений текущего занятия и тик
//! уже начатых. Занятие следует из воспоминаний, по старшинству: появление → закапывание → рёв → бой → проверка шума →
//! нюх → прогулка. Рёв, нюх и заряд Sonic Boom идут до конца, даже если занятие сменилось.

use crate::body::Body;
use crate::bot::Bot;
use crate::geom::{Aabb, Cell, Vec3};
use crate::hearing::{Ears, Source, Vibration};
use crate::mechanics::{player, sonic_boom, warden as rules, Difficulty, Ticks};
use crate::nav::{NavGraph, Node, Pathfinder, Search};
use crate::voxel::World;
use maincraft_core::math::max;
use maincraft_core::Rng;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pose {
    Standing,
    Emerging,
    Digging,
    Roaring,
    Sniffing,
}

impl Pose {
    pub const ALL: [Pose; 5] = [
        Pose::Standing,
        Pose::Emerging,
        Pose::Digging,
        Pose::Roaring,
        Pose::Sniffing,
    ];

    pub const fn id(self) -> &'static str {
        match self {
            Pose::Standing => "standing",
            Pose::Emerging => "emerging",
            Pose::Digging => "digging",
            Pose::Roaring => "roaring",
            Pose::Sniffing => "sniffing",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Activity {
    Emerge,
    Dig,
    Roar,
    Fight,
    Investigate,
    Sniff,
    Idle,
}

#[derive(Debug, Clone, Copy)]
enum Memory {
    Emerging,
    /// Пока есть — Варден не закапывается.
    DigCooldown,
    RoarTarget,
    AttackTarget,
    /// Место шума — в [`Warden::noise`].
    Disturbance,
    Sniffing,
    SniffCooldown,
    NearestAttackable,
    RecentProjectile,
    AttackCooldown,
    BoomCooldown,
    /// До удара заряженного Sonic Boom.
    BoomDelay,
    /// Удар уже был.
    BoomDone,
}

const MEMORIES: usize = Memory::BoomDone as usize + 1;
const FOREVER: Ticks = Ticks::MAX;

/// Воспоминания: сколько тиков осталось каждому.
#[derive(Debug, Clone, Default)]
struct Memories([Option<Ticks>; MEMORIES]);

impl Memories {
    fn has(&self, m: Memory) -> bool {
        self.0[m as usize].is_some()
    }

    fn set(&mut self, m: Memory, left: Ticks) {
        self.0[m as usize] = Some(left);
    }

    fn erase(&mut self, m: Memory) {
        self.0[m as usize] = None;
    }

    /// Начало тика: истёкшие стираются (`ExpirableValue`).
    fn fade(&mut self) {
        for slot in &mut self.0 {
            *slot = match *slot {
                Some(FOREVER) => Some(FOREVER),
                Some(left) if left > 0 => Some(left - 1),
                _ => None,
            };
        }
    }
}

/// Поведения с длительностью.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Behavior {
    Emerge,
    Dig,
    Roar,
    Sniff,
    SonicBoom,
}

/// Куда Варден идёт.
#[derive(Debug, Clone, Copy)]
struct Walk {
    to: Cell,
    speed: f64,
    /// Пришёл, если до цели не больше стольких клеток (сумма по осям).
    close_enough: i32,
}

/// Найденный путь.
#[derive(Debug, Clone)]
struct Route {
    nodes: Vec<Node>,
    next: usize,
    /// Куда вёл, когда его искали, и с какой скоростью.
    to: Cell,
    speed: f64,
}

#[derive(Debug, Clone)]
pub struct Warden {
    pub body: Body,
    pub ears: Ears,
    rng: Rng,
    difficulty: Difficulty,
    age: Ticks,
    pub health: f64,
    invulnerable: Ticks,
    last_hurt: f64,
    anger: i32,
    /// Гнев, который видит бот: сервер сообщает его раз в 20 тиков.
    pub shown_anger: i32,
    memories: Memories,
    noise: Cell,
    pub pose: Pose,
    activity: Activity,
    /// Начатые поведения и тик, после которого они заканчиваются, — в порядке начала.
    running: Vec<(Behavior, Ticks)>,
    idle_until: Ticks,
    sensor_phase: Ticks,
    paths: Pathfinder,
    walk: Option<Walk>,
    route: Option<Route>,
    pub dead: bool,
    /// Закопался и исчез.
    pub gone: bool,
    /// Когда начат последний заряд Sonic Boom и когда принята последняя вибрация: бот видит и то и другое.
    pub charged_at: Option<Ticks>,
    pub heard_at: Option<Ticks>,
}

impl Warden {
    /// triggered — вызван вопилкой и вылезает из-под земли; иначе уже стоит, как после `/summon`.
    pub fn new(
        w: &World,
        feet: Vec3,
        difficulty: Difficulty,
        triggered: bool,
        mut rng: Rng,
    ) -> Self {
        let mut memories = Memories::default();
        memories.set(Memory::DigCooldown, rules::DIG_COOLDOWN);
        if triggered {
            memories.set(Memory::Emerging, rules::EMERGE_TICKS);
        }
        let sensor_phase = rng.int(0, 19);
        Self {
            body: Body::new(feet, rules::WIDTH, rules::HEIGHT),
            ears: Ears::default(),
            rng,
            difficulty,
            age: 0,
            health: rules::MAX_HEALTH,
            invulnerable: 0,
            last_hurt: 0.0,
            anger: 0,
            shown_anger: 0,
            memories,
            noise: Cell::default(),
            pose: if triggered {
                Pose::Emerging
            } else {
                Pose::Standing
            },
            activity: if triggered {
                Activity::Emerge
            } else {
                Activity::Idle
            },
            running: Vec::new(),
            idle_until: -1,
            sensor_phase,
            paths: Pathfinder::new(NavGraph::HUNTING_WARDEN, w),
            walk: None,
            route: None,
            dead: false,
            gone: false,
            charged_at: None,
            heard_at: None,
        }
    }

    pub fn is_alive(&self) -> bool {
        !self.dead && !self.gone
    }

    /// Появляется или закапывается: неуязвим и ничего не слышит.
    pub fn is_underground(&self) -> bool {
        matches!(self.pose, Pose::Digging | Pose::Emerging)
    }

    pub fn eye(&self) -> Vec3 {
        self.body.feet.up(rules::EYE_HEIGHT)
    }

    pub fn bounds(&self) -> Aabb {
        self.body.bounds()
    }

    pub fn tick(&mut self, now: Ticks, w: &World, bot: &mut Bot) {
        if !self.is_alive() {
            return;
        }
        self.age += 1;
        self.invulnerable = (self.invulnerable - 1).max(0);
        if let Some(vibration) = self.ears.tick(now) {
            self.hear(now, &vibration, bot);
        }
        self.memories.fade();
        self.sense(bot);
        self.start_behaviors(now, w, bot);
        self.tick_behaviors(now, bot);
        if self.age % rules::ANGER_INTERVAL == 0 {
            let calmer = if bot.vitals.dead { 0 } else { self.anger - 1 };
            self.anger = calmer.max(0);
            self.shown_anger = self.anger;
        }
        self.choose_activity();
        self.navigate(w);
    }

    // ---------- гнев и внешние воздействия ----------

    fn is_angry(&self) -> bool {
        self.anger >= rules::ANGRY
    }

    fn postpone_digging(&mut self) {
        if self.memories.has(Memory::DigCooldown) {
            self.memories.set(Memory::DigCooldown, rules::DIG_COOLDOWN);
        }
    }

    fn enrage(&mut self, bot: &Bot, amount: i32) {
        if !bot.vitals.dead {
            self.postpone_digging();
            self.anger = (self.anger + amount).min(rules::MAX_ANGER);
        }
    }

    fn attack(&mut self) {
        self.memories.erase(Memory::RoarTarget);
        self.memories.set(Memory::AttackTarget, FOREVER);
        self.memories
            .set(Memory::BoomCooldown, rules::BOOM_COOLDOWN_ON_TARGET);
    }

    /// Проверить шум. Разозлённому не до того.
    fn investigate(&mut self, at: Cell) {
        if self.is_angry() || self.memories.has(Memory::AttackTarget) {
            return;
        }
        self.postpone_digging();
        self.memories
            .set(Memory::SniffCooldown, rules::SNIFF_COOLDOWN.0);
        self.memories
            .set(Memory::Disturbance, rules::DISTURBANCE_EXPIRY);
        self.noise = at;
        self.stop_walking();
    }

    /// `Warden$VibrationUser.onReceiveVibration`.
    fn hear(&mut self, now: Ticks, v: &Vibration, bot: &Bot) {
        self.heard_at = Some(now);
        let mut place = v.at.cell();
        let feet = bot.body.feet;
        match v.source {
            Source::Bot => self.enrage(bot, rules::DEFAULT_ANGER),
            Source::Projectile => {
                const FAR: f64 = rules::PROJECTILE_ANGER_DISTANCE;
                let near = (feet - self.body.feet).length2() < FAR * FAR;
                let again = self.memories.has(Memory::RecentProjectile);
                if near && again {
                    // второй снаряд подряд выдаёт стрелка
                    if !bot.vitals.dead {
                        place = feet.cell();
                    }
                    self.enrage(bot, rules::DEFAULT_ANGER);
                } else if near {
                    self.enrage(bot, rules::PROJECTILE_ANGER);
                }
                self.memories
                    .set(Memory::RecentProjectile, rules::RECENT_PROJECTILE_TICKS);
            }
            Source::Nobody => {}
        }
        if v.source != Source::Nobody || self.anger == 0 {
            self.investigate(place);
        }
    }

    /// Попадание снаряда бота: сколько здоровья снято.
    pub fn hurt(&mut self, bot: &Bot, amount: f64) -> f64 {
        if !self.is_alive() || self.is_underground() {
            return 0.0;
        }
        if self.invulnerable <= 10 {
            self.invulnerable = 20;
            self.last_hurt = 0.0;
        }
        // в окне неуязвимости считается только превышение над прошлым ударом
        let dealt = max(0.0, amount - self.last_hurt);
        self.last_hurt = max(self.last_hurt, amount);
        self.health = max(0.0, self.health - dealt);
        self.dead = self.health == 0.0;
        self.enrage(bot, rules::HURT_ANGER);
        const CLOSE: f64 = rules::CLOSE_ATTACKER;
        let close = (bot.body.feet - self.body.feet).length2() < CLOSE * CLOSE;
        if close && !self.memories.has(Memory::AttackTarget) {
            self.attack();
        }
        dealt
    }

    // ---------- мозг ----------

    /// `WardenEntitySensor`, раз в 20 тиков: бот в боксе ±24. Видимость сенсору не нужна.
    fn sense(&mut self, bot: &Bot) {
        if (self.age + self.sensor_phase) % 20 != 0 {
            return;
        }
        const R: f64 = rules::SENSOR_RANGE;
        const FLAT: f64 = R + (rules::WIDTH / 2.0 + player::WIDTH / 2.0);
        let (me, p) = (self.body.feet, bot.body.feet);
        let near = (p.x - me.x).abs() < FLAT
            && (p.z - me.z).abs() < FLAT
            && p.y < me.y + rules::HEIGHT + R
            && p.y + player::HEIGHT > me.y - R;
        if near && !bot.vitals.dead {
            self.memories.set(Memory::NearestAttackable, FOREVER);
        } else {
            self.memories.erase(Memory::NearestAttackable);
        }
    }

    fn is_running(&self, b: Behavior) -> bool {
        self.running.iter().any(|&(running, _)| running == b)
    }

    /// Запуск поведений текущего занятия.
    fn start_behaviors(&mut self, now: Ticks, w: &World, bot: &mut Bot) {
        let standing = self.walk.is_none();
        match self.activity {
            Activity::Emerge => {
                if standing && self.memories.has(Memory::Emerging) {
                    self.start(now, Behavior::Emerge, rules::EMERGE_TICKS, bot);
                }
            }
            Activity::Dig => {
                if standing && !self.memories.has(Memory::AttackTarget) {
                    self.start(now, Behavior::Dig, rules::DIG_TICKS, bot);
                }
            }
            Activity::Roar => {
                if self.memories.has(Memory::RoarTarget) && !self.memories.has(Memory::AttackTarget)
                {
                    self.start(now, Behavior::Roar, rules::ROAR_TICKS, bot);
                }
            }
            Activity::Fight => self.fight(now, w, bot),
            Activity::Investigate => {
                self.pick_a_roar_target(bot);
                self.go_to_the_noise();
            }
            Activity::Sniff => {
                self.pick_a_roar_target(bot);
                if standing
                    && self.memories.has(Memory::Sniffing)
                    && !self.memories.has(Memory::AttackTarget)
                {
                    self.start(now, Behavior::Sniff, rules::SNIFF_TICKS, bot);
                }
            }
            Activity::Idle => {
                self.pick_a_roar_target(bot);
                self.try_to_sniff();
                self.stroll_or_wait(now, w);
            }
        }
    }

    /// Начать поведение, если оно ещё не идёт.
    fn start(&mut self, now: Ticks, b: Behavior, duration: Ticks, bot: &Bot) {
        if self.is_running(b) || b == Behavior::Dig && !self.body.on_ground {
            return;
        }
        self.running.push((b, now + duration));
        match b {
            Behavior::Emerge => self.pose = Pose::Emerging,
            Behavior::Dig => self.pose = Pose::Digging,
            Behavior::Roar => {
                self.stop_walking();
                self.pose = Pose::Roaring;
                self.enrage(bot, rules::ROAR_ANGER);
            }
            Behavior::Sniff => {}
            Behavior::SonicBoom => {
                self.memories
                    .set(Memory::AttackCooldown, sonic_boom::DURATION);
                self.memories
                    .set(Memory::BoomDelay, sonic_boom::DAMAGE_TICK);
                self.charged_at = Some(now);
            }
        }
    }

    /// `Behavior.tickOrStop` для всех начатых.
    fn tick_behaviors(&mut self, now: Ticks, bot: &mut Bot) {
        let mut i = 0;
        while let Some(&(b, end)) = self.running.get(i) {
            let roar_failed =
                b == Behavior::Roar && (bot.vitals.dead || !self.memories.has(Memory::RoarTarget));
            if now > end || roar_failed {
                self.running.remove(i);
                self.stop(b, bot);
            } else {
                if b == Behavior::SonicBoom {
                    self.tick_sonic_boom(bot);
                }
                i += 1;
            }
        }
    }

    fn stop(&mut self, b: Behavior, bot: &Bot) {
        match b {
            Behavior::Emerge => self.leave_pose(Pose::Emerging),
            Behavior::Dig => self.gone = self.pose == Pose::Digging,
            Behavior::Roar => {
                self.leave_pose(Pose::Roaring);
                if self.memories.has(Memory::RoarTarget) {
                    self.attack();
                }
            }
            Behavior::Sniff => {
                self.leave_pose(Pose::Sniffing);
                self.memories.erase(Memory::Sniffing);
                self.finish_sniffing(bot);
            }
            Behavior::SonicBoom => self
                .memories
                .set(Memory::BoomCooldown, sonic_boom::COOLDOWN),
        }
    }

    fn leave_pose(&mut self, pose: Pose) {
        if self.pose == pose {
            self.pose = Pose::Standing;
        }
    }

    fn finish_sniffing(&mut self, bot: &Bot) {
        if bot.vitals.dead || !self.memories.has(Memory::NearestAttackable) {
            return;
        }
        let feet = bot.body.feet;
        if self.body.feet.is_within(feet, rules::SNIFF_RANGE) {
            self.enrage(bot, rules::DEFAULT_ANGER);
        }
        if !self.memories.has(Memory::Disturbance) {
            self.investigate(feet.cell());
        }
    }

    fn pick_a_roar_target(&mut self, bot: &Bot) {
        let taken =
            self.memories.has(Memory::RoarTarget) || self.memories.has(Memory::AttackTarget);
        if !taken && self.is_angry() && !bot.vitals.dead {
            self.memories.set(Memory::RoarTarget, FOREVER);
        }
    }

    fn try_to_sniff(&mut self) {
        if self.memories.has(Memory::SniffCooldown)
            || !self.memories.has(Memory::NearestAttackable)
            || self.memories.has(Memory::Disturbance)
        {
            return;
        }
        let (min, max) = rules::SNIFF_COOLDOWN;
        let cooldown = self.rng.int(min, max);
        self.memories.set(Memory::Sniffing, FOREVER);
        self.memories.set(Memory::SniffCooldown, cooldown);
        self.stop_walking();
        self.pose = Pose::Sniffing;
        self.idle_until = -1;
    }

    /// `RunOne`: две прогулки к одному ожиданию.
    fn stroll_or_wait(&mut self, now: Ticks, w: &World) {
        if self.memories.has(Memory::Sniffing) || now <= self.idle_until {
            return;
        }
        let stroll = self.rng.int(0, 2) < 2;
        if stroll && self.walk.is_none() {
            if let Some(to) = self.random_place(w) {
                self.walk = Some(Walk {
                    to,
                    speed: rules::SPEED_IDLE,
                    close_enough: 0,
                });
                return;
            }
        }
        self.idle_until = now + self.rng.int(rules::IDLE_WAIT.0, rules::IDLE_WAIT.1);
    }

    /// `LandRandomPos.getPos`: до 10 попыток; из камня — вверх, из воздуха — вниз на опору.
    fn random_place(&mut self, w: &World) -> Option<Cell> {
        let (flat, vertical) = rules::STROLL_RANGE;
        let top = w.size().y;
        for _ in 0..10 {
            let dx = self.rng.int(-flat, flat);
            let dy = self.rng.int(-vertical, vertical);
            let dz = self.rng.int(-flat, flat);
            let mut c = self.body.feet.feet_cell().offset(dx, dy, dz);
            if !w.contains(c.at_height(c.y.max(0))) {
                continue;
            }
            while c.y < top && w.is_solid(c) {
                c.y += 1;
            }
            if c.y >= top {
                continue;
            }
            if let Some(node) = self.paths.graph.node_at(w, c.stand()) {
                return Some(w.cell(node));
            }
        }
        None
    }

    fn go_to_the_noise(&mut self) {
        let near = self.noise.distance2(self.body.feet.feet_cell()) < 4;
        if near || self.walk.is_some() || !self.memories.has(Memory::Disturbance) {
            return;
        }
        let dx = self.rng.int(-1, 1);
        let dz = self.rng.int(-1, 1);
        self.walk = Some(Walk {
            to: self.noise.offset(dx, 0, dz),
            speed: rules::SPEED_INVESTIGATE,
            close_enough: 2,
        });
    }

    // ---------- бой ----------

    /// Глаза в глаза, не дальше 16 блоков, и сенсор уже заметил бота.
    fn sees(&self, w: &World, bot: &Bot) -> bool {
        const FAR: f64 = rules::SIGHT_RANGE;
        self.memories.has(Memory::NearestAttackable)
            && (bot.body.feet - self.body.feet).length2() <= FAR * FAR
            && w.line_of_sight(self.eye(), bot.eye())
    }

    fn fight(&mut self, now: Ticks, w: &World, bot: &mut Bot) {
        self.postpone_digging();
        if !self.memories.has(Memory::AttackTarget) {
            return;
        }
        if bot.vitals.dead || !self.is_angry() {
            self.memories.erase(Memory::AttackTarget);
            if bot.vitals.dead {
                self.anger = 0;
            }
            return;
        }
        let me = self.body.feet;
        let reach = self.bounds().grown(rules::melee_reach(), 0.0);
        let can_hit = reach.intersects(&bot.bounds()) && self.sees(w, bot);
        if can_hit {
            self.stop_walking();
        } else {
            self.walk = Some(Walk {
                to: bot.body.feet.feet_cell(),
                speed: rules::SPEED_FIGHT,
                close_enough: 0,
            });
        }
        if !self.memories.has(Memory::BoomCooldown)
            && me.is_within(bot.body.feet, sonic_boom::RANGE)
        {
            self.start(now, Behavior::SonicBoom, sonic_boom::DURATION, bot);
        }
        if can_hit && !self.memories.has(Memory::AttackCooldown) {
            self.memories
                .set(Memory::BoomCooldown, sonic_boom::MELEE_COOLDOWN);
            if bot.take_melee(me) {
                self.body.velocity.x *= 0.6;
                self.body.velocity.z *= 0.6;
            }
            self.memories
                .set(Memory::AttackCooldown, rules::MELEE_COOLDOWN);
        }
    }

    /// Удар — через 34 тика после начала заряда, если бот всё ещё близко. Стены лучу не мешают.
    fn tick_sonic_boom(&mut self, bot: &mut Bot) {
        if self.memories.has(Memory::BoomDelay) || self.memories.has(Memory::BoomDone) {
            return;
        }
        self.memories.set(
            Memory::BoomDone,
            sonic_boom::DURATION - sonic_boom::DAMAGE_TICK,
        );
        let me = self.body.feet;
        if self.memories.has(Memory::AttackTarget)
            && !bot.vitals.dead
            && me.is_within(bot.body.feet, sonic_boom::RANGE)
        {
            let direction = (bot.eye() - me.up(rules::CHEST_HEIGHT)).normalized();
            bot.take_sonic_boom(me, direction);
        }
    }

    fn choose_activity(&mut self) {
        let has = |m| self.memories.has(m);
        let next = if has(Memory::Emerging) {
            Activity::Emerge
        } else if has(Memory::RoarTarget) {
            Activity::Roar
        } else if !has(Memory::DigCooldown) {
            Activity::Dig
        } else if has(Memory::AttackTarget) {
            Activity::Fight
        } else if has(Memory::Disturbance) {
            Activity::Investigate
        } else if has(Memory::Sniffing) {
            Activity::Sniff
        } else {
            Activity::Idle
        };
        if next == self.activity {
            return;
        }
        // вместе с занятием уходит и воспоминание, которое его вызвало
        let cause = match self.activity {
            Activity::Emerge => Some(Memory::Emerging),
            Activity::Roar => Some(Memory::RoarTarget),
            Activity::Fight => Some(Memory::AttackTarget),
            Activity::Investigate => Some(Memory::Disturbance),
            Activity::Sniff => Some(Memory::Sniffing),
            Activity::Dig | Activity::Idle => None,
        };
        if let Some(memory) = cause {
            self.memories.erase(memory);
        }
        self.activity = next;
    }

    // ---------- ходьба ----------

    fn stop_walking(&mut self) {
        self.walk = None;
        self.route = None;
    }

    fn has_arrived(&self, walk: Walk) -> bool {
        let at = self.body.feet.feet_cell();
        let d = (walk.to.x - at.x).abs() + (walk.to.y - at.y).abs() + (walk.to.z - at.z).abs();
        d <= walk.close_enough
    }

    /// `Mob.getMaxFallDistance`: без цели 3 блока, с целью — пока хватает здоровья.
    fn max_drop(&self) -> i32 {
        if !self.memories.has(Memory::AttackTarget) {
            return 3;
        }
        let easier = match self.difficulty {
            Difficulty::Easy => 2,
            Difficulty::Normal => 1,
            Difficulty::Hard => 0,
        };
        let spare = (self.health - rules::MAX_HEALTH * 0.33).trunc() as i32 - easier * 4;
        spare.max(0) + 3
    }

    fn find_route(&mut self, w: &World, walk: Walk) -> Option<Route> {
        let start = self.paths.graph.node_at(w, self.body.feet)?;
        self.paths.graph.max_drop = self.max_drop();
        let found = self.paths.find(
            w,
            Search {
                start,
                goal: w.contains(walk.to).then(|| w.id(walk.to)),
                target: walk.to.stand(),
                max_nodes: rules::PATH_NODES,
                max_range: Some(rules::FOLLOW_RANGE),
                weight: rules::PATH_WEIGHT,
            },
        );
        Some(Route {
            nodes: found.nodes,
            next: 1,
            to: walk.to,
            speed: walk.speed,
        })
    }

    /// `MoveToTargetSink`: найти путь, обновить, если цель ушла, забыть, когда пришёл.
    fn update_route(&mut self, w: &World) {
        let Some(walk) = self.walk else {
            self.route = None;
            return;
        };
        let arrived = self.has_arrived(walk);
        match &self.route {
            None => {
                if !arrived {
                    self.route = self.find_route(w, walk).filter(|r| r.next < r.nodes.len());
                }
                if self.route.is_none() {
                    self.walk = None;
                }
            }
            Some(route) if arrived || route.next >= route.nodes.len() => self.stop_walking(),
            Some(route) if walk.to.distance2(route.to) > rules::REPATH_DISTANCE2 => {
                if let Some(fresh) = self.find_route(w, walk) {
                    self.route = Some(fresh);
                }
            }
            Some(_) => {}
        }
    }

    /// `PathNavigation.followThePath` и `MoveControl`: шаг к следующему узлу.
    fn navigate(&mut self, w: &World) {
        self.update_route(w);
        let frozen = self.is_underground() || self.pose == Pose::Roaring;
        let me = self.body.feet;
        let (mut direction, mut speed, mut jump) = ((0.0, 0.0), 0.0, false);
        if let Some(route) = self.route.as_mut().filter(|_| !frozen) {
            const CLOSE: f64 = rules::WIDTH / 2.0;
            let passed = route.nodes.get(route.next).is_some_and(|&node| {
                let at = w.cell(node).stand();
                (me.x - at.x).abs() < CLOSE
                    && (me.z - at.z).abs() < CLOSE
                    && (me.y - at.y).abs() < 1.0
            });
            route.next += usize::from(passed);
            if let Some(&node) = route.nodes.get(route.next) {
                let d = w.cell(node).stand() - me;
                let flat2 = d.x * d.x + d.z * d.z;
                if flat2 + d.y * d.y >= 2.5e-7 {
                    direction = (d.x, d.z);
                    speed = route.speed * rules::MOVEMENT_SPEED;
                    jump = d.y > rules::STEP_HEIGHT && flat2 < 1.0;
                }
            }
        }
        self.body.tick_mob(w, direction, speed, jump);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voxel::Block;

    /// `Mob.getMaxFallDistance`: чем слабее Варден и чем легче сложность, тем меньше он прыгает за целью.
    #[test]
    fn a_wounded_warden_avoids_deep_drops() {
        let w = World::new(Cell::new(5, 8, 5), Block::Air);
        let drop = |difficulty, health, hunting| {
            let feet = Vec3::new(2.5, 1.0, 2.5);
            let mut warden = Warden::new(&w, feet, difficulty, false, Rng::new("прыжок"));
            warden.health = health;
            if hunting {
                warden.memories.set(Memory::AttackTarget, FOREVER);
            }
            warden.max_drop()
        };
        let hunting = |health| {
            [Difficulty::Easy, Difficulty::Normal, Difficulty::Hard].map(|d| drop(d, health, true))
        };
        assert_eq!(hunting(500.0), [330, 334, 338]);
        assert_eq!(hunting(175.5), [5, 9, 13]);
        assert_eq!(hunting(100.0), [3, 3, 3]);
        assert_eq!(drop(Difficulty::Hard, 500.0, false), 3);
    }
}
