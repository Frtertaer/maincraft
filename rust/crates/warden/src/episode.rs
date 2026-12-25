//! Бой бота с Варденом тик за тиком. Один сид — один и тот же бой.
//!
//! Порядок тика: предметы в руке → снежок → установка блока → копание → движение → здоровье и голод → снаряды →
//! Варден → исход.

use crate::arena::{self, Arena, NoRoom};
use crate::body::{Body, Input};
use crate::bot::Bot;
use crate::geom::{Aabb, Cell, Vec3};
use crate::hearing::{Sound, Source, Vibration};
use crate::items::{dig_ticks, Inventory, Item, Loadout, Tier, Use};
use crate::mechanics::{
    arrow_damage, bow_power, fall_damage, player, Difficulty, Ticks, ARROW, BOW_MIN_POWER, SNOWBALL,
};
use crate::observation::{Action, Foe, Me, Observation, Placement};
use crate::player::{Damage, Effect, Vitals};
use crate::projectile::{launch, look, Hit, Kind, Projectile};
use crate::voxel::{Block, World};
use crate::warden::Warden;
use maincraft_core::math::round;
use maincraft_core::Rng;

/// Усталость от действий (`Player.causeFoodExhaustion`).
mod exhaustion {
    pub const BLOCK_BROKEN: f64 = 0.005;
    pub const JUMP: f64 = 0.05;
    pub const SPRINT_JUMP: f64 = 0.2;
    /// За сотую долю блока бегом.
    pub const SPRINT_CENTIMETER: f64 = 0.001;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Win,
    Death,
    /// Варден закопался.
    Dug,
    Timeout,
}

impl Outcome {
    pub const fn id(self) -> &'static str {
        match self {
            Outcome::Win => "win",
            Outcome::Death => "death",
            Outcome::Dug => "dug",
            Outcome::Timeout => "timeout",
        }
    }
}

/// Условия боя. То, что не задано, следует из сида.
#[derive(Debug, Clone)]
pub struct Setup {
    pub seed: String,
    pub tier: Option<Tier>,
    pub difficulty: Option<Difficulty>,
    pub max_ticks: Ticks,
    /// Варден вызван вопилкой и вылезает из-под земли; иначе уже стоит.
    pub triggered: bool,
}

impl Setup {
    pub fn new(seed: &str) -> Self {
        Self {
            seed: seed.to_string(),
            tier: None,
            difficulty: None,
            max_ticks: 12_000,
            triggered: true,
        }
    }
}

/// Счётчики за бой.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Stats {
    pub arrows_shot: u32,
    pub arrows_hit: u32,
    pub snowballs: u32,
    pub blocks_placed: u32,
    pub blocks_broken: u32,
}

/// Начатое копание.
#[derive(Debug, Clone, Copy)]
struct Mining {
    cell: Cell,
    ticks: f64,
    needed: f64,
}

pub struct Episode {
    pub tier: Tier,
    pub difficulty: Difficulty,
    pub loadout: Loadout,
    pub world: World,
    pub bot: Bot,
    pub items: Inventory,
    pub warden: Warden,
    pub projectiles: Vec<Projectile>,
    pub stats: Stats,
    tick: Ticks,
    max_ticks: Ticks,
    outcome: Option<Outcome>,
    rng: Rng,
    using: Option<(Use, Ticks)>,
    mining: Option<Mining>,
    place_delay: Ticks,
    throw_delay: Ticks,
    break_delay: Ticks,
    yaw: f64,
    pitch: f64,
    /// Пройдено (0.6 за блок) и на какой отметке прозвучит следующий шаг.
    walked: f64,
    next_step: f64,
}

impl Episode {
    pub fn new(setup: &Setup) -> Result<Self, NoRoom> {
        let seed = &setup.seed;
        let rng = |stream: &str| Rng::new(&format!("{stream}:{seed}"));
        let mut choice = rng("setup");
        let tier = setup.tier.unwrap_or_else(|| *choice.pick(&Tier::ALL));
        let difficulty = setup.difficulty.unwrap_or_else(|| {
            if choice.chance(0.5) {
                Difficulty::Normal
            } else {
                Difficulty::Hard
            }
        });
        let Arena {
            world, bot, warden, ..
        } = arena::generate(seed, arena::Options::default())?;
        let loadout = Loadout::random(tier, &mut rng("loadout"));
        Ok(Self {
            tier,
            difficulty,
            bot: Bot {
                body: Body::new(bot, player::WIDTH, player::HEIGHT),
                vitals: Vitals::new(difficulty, &loadout),
                sneaking: false,
            },
            items: loadout.items,
            loadout,
            warden: Warden::new(&world, warden, difficulty, setup.triggered, rng("warden")),
            world,
            projectiles: Vec::new(),
            stats: Stats::default(),
            tick: 0,
            max_ticks: setup.max_ticks,
            outcome: None,
            rng: rng("episode"),
            using: None,
            mining: None,
            place_delay: 0,
            throw_delay: 0,
            break_delay: 0,
            yaw: 0.0,
            pitch: 0.0,
            walked: 0.0,
            next_step: 1.0,
        })
    }

    /// Сколько тиков прошло.
    pub fn ticks(&self) -> Ticks {
        self.tick
    }

    pub fn outcome(&self) -> Option<Outcome> {
        self.outcome
    }

    pub fn observe(&self) -> Observation {
        let Bot { body, vitals, .. } = &self.bot;
        Observation {
            tick: self.tick,
            me: Me {
                feet: body.feet,
                velocity: body.velocity,
                on_ground: body.on_ground,
                eye_y: self.bot.eye().y,
                health: vitals.health,
                absorption: vitals.absorption,
                food: vitals.food,
                items: self.items,
                using: self.using,
                throw_delay: self.throw_delay,
            },
            warden: Foe {
                feet: self.warden.body.feet,
                velocity: self.warden.body.velocity,
                pose: self.warden.pose,
                anger: self.warden.shown_anger,
                charged_at: self.warden.charged_at,
                heard_at: self.warden.heard_at,
                alive: self.warden.is_alive(),
            },
            pickaxe: self.loadout.pickaxe,
        }
    }

    /// Тик боя. После исхода ничего не происходит.
    pub fn step(&mut self, a: &Action) {
        if self.outcome.is_some() {
            return;
        }
        self.yaw = a.yaw.unwrap_or(self.yaw);
        self.pitch = a.pitch.unwrap_or(self.pitch);
        self.place_delay = (self.place_delay - 1).max(0);
        self.throw_delay = (self.throw_delay - 1).max(0);
        self.use_item(a);
        if a.throw_snowball {
            self.throw_snowball();
        }
        if let Some(p) = a.place {
            self.place(p);
        }
        self.dig(a.dig);
        self.walk(a);
        self.bot.vitals.tick();
        self.fly_projectiles();
        self.warden.tick(self.tick, &self.world, &mut self.bot);
        self.tick += 1;
        self.outcome = if self.warden.dead {
            Some(Outcome::Win)
        } else if self.bot.vitals.dead {
            Some(Outcome::Death)
        } else if self.warden.gone {
            Some(Outcome::Dug)
        } else {
            (self.tick >= self.max_ticks).then_some(Outcome::Timeout)
        };
    }

    /// Звук: дойдёт ли он до Вардена, решает его слух.
    fn emit(&mut self, sound: Sound, at: Vec3, source: Source, block: Option<Block>) {
        if !self.warden.is_alive() || self.warden.is_underground() {
            return;
        }
        let vibration = Vibration {
            sound,
            at,
            source,
            sneaking: source == Source::Bot && self.bot.sneaking,
            block,
        };
        let ear = self.warden.eye();
        self.warden
            .ears
            .offer(&self.world, vibration, ear, self.tick);
    }

    // ---------- предметы ----------

    /// Лук, еда и зелья. Сменилось желаемое — начатое бросается; натянутый лук ещё и спускается.
    fn use_item(&mut self, a: &Action) {
        let kept = self
            .using
            .filter(|&(now, _)| Some(now) == a.using || now == Use::Bow && a.release);
        let Some((what, ticks)) = kept.or_else(|| self.start_using(a.using?)) else {
            self.using = None;
            return;
        };
        self.using = Some((what, ticks + 1));
        match what {
            Use::Bow if a.release => {
                self.using = None;
                self.shoot(ticks);
            }
            Use::Bow => {}
            Use::Eat(item) | Use::Drink(item) => {
                if ticks + 1 >= Use::CONSUME_TICKS {
                    self.using = None;
                    self.consume(item, what);
                }
            }
        }
    }

    fn start_using(&self, what: Use) -> Option<(Use, Ticks)> {
        let allowed = match what {
            Use::Bow => self.items.has(Item::Arrow),
            Use::Eat(item) => self.items.has(item) && self.bot.vitals.can_eat(item),
            Use::Drink(item) => self.items.has(item),
        };
        allowed.then_some((what, 0))
    }

    fn consume(&mut self, item: Item, what: Use) {
        self.bot.vitals.consume(item);
        self.items[item] -= 1;
        let sound = match what {
            Use::Drink(_) => Sound::Drink,
            Use::Bow | Use::Eat(_) => Sound::Eat,
        };
        let feet = self.bot.body.feet;
        self.emit(sound, feet, Source::Bot, None);
        self.emit(Sound::ItemFinished, feet, Source::Bot, None);
    }

    fn shoot(&mut self, ticks: Ticks) {
        let power = bow_power(ticks);
        if power < BOW_MIN_POWER || !self.items.has(Item::Arrow) {
            return;
        }
        if !self.loadout.infinity {
            self.items[Item::Arrow] -= 1;
        }
        let arrow = Kind::Arrow {
            power: self.loadout.power,
            crit: power == 1.0,
        };
        self.launch(arrow, power * ARROW.speed);
        self.stats.arrows_shot += 1;
    }

    fn throw_snowball(&mut self) {
        if self.throw_delay > 0 || self.using.is_some() || !self.items.has(Item::Snowball) {
            return;
        }
        self.launch(Kind::Snowball, SNOWBALL.speed);
        self.items[Item::Snowball] -= 1;
        self.throw_delay = player::PLACE_COOLDOWN;
        self.stats.snowballs += 1;
    }

    /// Снаряд вылетает по взгляду и наследует скорость бота (по вертикали — только в воздухе).
    fn launch(&mut self, kind: Kind, speed: f64) {
        let body = &self.bot.body;
        let mut velocity = launch(look(self.yaw, self.pitch), speed, &mut self.rng);
        velocity.x += body.velocity.x;
        velocity.z += body.velocity.z;
        if !body.on_ground {
            velocity.y += body.velocity.y;
        }
        let from = self.bot.eye().up(-player::SHOT_BELOW_EYE);
        self.projectiles.push(Projectile::new(kind, from, velocity));
    }

    fn fly_projectiles(&mut self) {
        let target = self.warden.is_alive().then(|| self.warden.bounds());
        let mut projectiles = std::mem::take(&mut self.projectiles);
        projectiles.retain_mut(|p| {
            let new = p.is_new();
            let hit = p.fly(&self.world, target.as_ref());
            if new {
                self.emit(Sound::Shot, p.at, Source::Bot, None);
            }
            match hit {
                Some(hit) => {
                    self.land(p.kind, hit);
                    false
                }
                None => !p.is_lost(),
            }
        });
        self.projectiles = projectiles;
    }

    fn land(&mut self, kind: Kind, hit: Hit) {
        let (at, block) = match hit {
            Hit::Block(cell) => (cell.center(), Some(self.world.get(cell))),
            Hit::Target { at, speed } => {
                let damage = match kind {
                    Kind::Arrow { power, crit } => arrow_damage(speed, power, crit, &mut self.rng),
                    Kind::Snowball => 0.0,
                };
                let dealt = self.warden.hurt(&self.bot, damage);
                self.stats.arrows_hit += u32::from(dealt > 0.0);
                (at, None)
            }
        };
        self.emit(Sound::ProjectileLanding, at, Source::Projectile, block);
    }

    // ---------- блоки ----------

    fn can_reach(&self, c: Cell) -> bool {
        c.distance_from(self.bot.eye()) <= player::REACH
    }

    fn place(&mut self, Placement { cell, item }: Placement) {
        let Some(block) = item.block().filter(|_| self.items.has(item)) else {
            return;
        };
        let space = Aabb::block(cell);
        let blocked = space.intersects(&self.bot.bounds())
            || self.warden.is_alive() && space.intersects(&self.warden.bounds());
        if self.place_delay > 0
            || self.using.is_some()
            || self.world.get(cell) != Block::Air
            || !self.can_reach(cell)
            || !self.sees_support(cell)
            || blocked
        {
            return;
        }
        self.world.set(cell, block);
        self.items[item] -= 1;
        self.place_delay = player::PLACE_COOLDOWN;
        self.stats.blocks_placed += 1;
        self.emit(Sound::BlockPlaced, cell.center(), Source::Bot, Some(block));
    }

    /// Рядом есть блок, к видимой грани которого можно приставить новый.
    fn sees_support(&self, cell: Cell) -> bool {
        let eye = self.bot.eye();
        Cell::SIDES.into_iter().any(|side| {
            let face = cell.center().along(side, 0.5);
            self.world.is_solid(cell + side)
                && self.world.line_of_sight(eye, face.along(side, -0.002))
        })
    }

    fn dig(&mut self, target: Option<Cell>) {
        if self.break_delay > 0 {
            self.break_delay -= 1;
            return;
        }
        let started = self.mining.take();
        let Some(cell) = target.filter(|_| self.using.is_none()) else {
            return;
        };
        if !self.can_reach(cell) || !self.world.can_target(self.bot.eye(), cell) {
            return;
        }
        let block = self.world.get(cell);
        let Some(needed) = dig_ticks(block, self.loadout.pickaxe, self.bot.body.on_ground) else {
            return;
        };
        let mut mining = started.filter(|m| m.cell == cell).unwrap_or(Mining {
            cell,
            ticks: 0.0,
            needed,
        });
        mining.ticks += 1.0;
        if mining.ticks < mining.needed {
            self.mining = Some(mining);
            return;
        }
        self.world.set(cell, Block::Air);
        if let Some(item) = Item::dropped_by(block) {
            self.items[item] += 1;
        }
        self.bot.vitals.exhaust(exhaustion::BLOCK_BROKEN);
        self.break_delay = player::BREAK_DELAY;
        self.stats.blocks_broken += 1;
        self.emit(Sound::BlockBroken, cell.center(), Source::Bot, Some(block));
    }

    // ---------- движение ----------

    fn walk(&mut self, a: &Action) {
        self.bot.sneaking = a.sneak;
        let from = self.bot.body.feet;
        let moved = self.bot.body.tick_player(
            &self.world,
            Input {
                direction: a.movement.unwrap_or_default(),
                jump: a.jump,
                sprint: a.sprint,
                sneak: a.sneak,
                using_item: self.using.is_some(),
                slow_falling: self.bot.vitals.has(Effect::SlowFalling),
            },
        );
        let feet = self.bot.body.feet;
        let distance = feet.flat_distance(from);
        if moved.sprinting {
            self.bot
                .vitals
                .exhaust(round(distance * 100.0) * exhaustion::SPRINT_CENTIMETER);
        }
        if moved.jumped {
            self.bot.vitals.exhaust(if moved.sprinting {
                exhaustion::SPRINT_JUMP
            } else {
                exhaustion::JUMP
            });
        }
        let below = self.world.get(feet.up(-0.2).cell());
        let ground = (below != Block::Air).then_some(below);
        self.walked += distance * 0.6;
        if self.walked > self.next_step && self.bot.body.on_ground && ground.is_some() {
            self.emit(Sound::Step, feet, Source::Bot, ground);
            self.next_step = self.walked.floor() + 1.0;
        }
        if let Some(height) = moved.landed_from {
            self.emit(Sound::Landing, feet, Source::Bot, ground);
            let hurt = self.bot.vitals.hurt(Damage::Fall, fall_damage(height));
            if hurt.is_some() {
                self.emit(Sound::Hurt, feet, Source::Nobody, None);
            }
        }
    }
}
