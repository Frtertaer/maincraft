//! Шум, которым бот управляет Варденом: снежок в сторону от места работ отвлекает, рядом с Варденом — подзывает, а любой
//! из них откладывает закапывание. Куда снежок не долетает, долетит стрела.

use super::now::Now;
use super::shooting::{warden_bounds, Pitching, Throw};
use super::Events;
use crate::geom::{Cell, Vec3};
use crate::items::{Item, Use};
use crate::mechanics::{player, warden, Flight, Ticks, ARROW, SNOWBALL};
use crate::observation::Action;
use maincraft_core::math::{cos, hypot, min, sin};

/// Точка падения: на сколько блоков от Вардена и с каким поворотом от главного направления (радианы). Варианты
/// пробуются по кругу, по одному за тик.
type Offset = (f64, f64);

const DISTRACT: [Offset; 7] = [
    (8.0, 0.0),
    (8.0, 0.5),
    (8.0, -0.5),
    (5.0, 0.0),
    (11.0, 0.0),
    (5.0, 0.6),
    (5.0, -0.6),
];
const CALL: [Offset; 6] = [
    (9.0, 0.0),
    (6.0, 0.0),
    (12.0, 0.0),
    (9.0, 0.5),
    (9.0, -0.5),
    (3.0, 0.0),
];

/// Натягивается стрела-подзыв.
#[derive(Debug, Clone, Copy)]
struct Draw {
    yaw: f64,
    pitch: f64,
    since: Ticks,
}

#[derive(Debug, Clone)]
pub struct Noise {
    /// Последний бросок или выстрел-подзыв.
    pub thrown_at: Ticks,
    /// Когда Варден услышит последний отвлекающий снежок.
    pub heard_at: Ticks,
    /// Какие варианты следующие.
    distract: usize,
    call: usize,
    rest: usize,
    draw: Option<Draw>,
}

impl Noise {
    pub fn new() -> Self {
        Self {
            thrown_at: -1000,
            heard_at: -1,
            distract: 0,
            call: 0,
            rest: 0,
            draw: None,
        }
    }

    pub fn is_drawing(&self) -> bool {
        self.draw.is_some()
    }

    /// Появился настоящий выстрел — подзывать незачем.
    pub fn stop_drawing(&mut self) {
        self.draw = None;
    }

    // ---------- отвлечь ----------

    /// Пока позиция не готова: Варден подошёл к месту работ или скоро закопается — бросить снежок.
    pub fn cover_work(&mut self, now: Now, site: Vec3, events: &mut Events, a: &mut Action) {
        let p = now.params;
        if now.is_warden_busy() || now.is_warden_hostile() || self.waits(now, p.distract_gap) {
            return;
        }
        let near = now.warden.feet.flat_distance(site) <= p.distract_radius;
        let in_range = now.warden_distance() < warden::PROJECTILE_ANGER_DISTANCE - 1.5;
        let refresh = now.is_warden_leaving() && in_range;
        if (near || refresh) && self.distract(now, site, a) {
            if refresh {
                events.refreshes += 1;
            } else {
                events.distractions += 1;
            }
        }
    }

    /// Снежок за Вардена, в сторону от места работ: он пойдёт к месту падения. true — брошен.
    pub fn distract(&mut self, now: Now, site: Vec3, a: &mut Action) -> bool {
        let (me, foe) = (now.me, now.warden.feet);
        if !me.items.has(Item::Snowball) || me.using.is_some() || me.throw_delay > 0 {
            return false;
        }
        let (dx, dz) = (foe.x - site.x, foe.z - site.z);
        let distance = hypot([dx, dz]);
        let length = if distance == 0.0 { 1.0 } else { distance };
        let to = beside(
            foe,
            (dx / length, dz / length),
            next(&DISTRACT, &mut self.distract),
        );
        let throw = snowball(now, false).plan(to);
        let Some(throw) = throw.filter(|t| is_heard(now, t, 3.5)) else {
            return false;
        };
        let lands = throw.lands;
        if lands.flat_distance(site) < distance + 2.0 {
            return false;
        }
        *a = Action {
            jump: a.jump,
            sprint: a.sprint,
            sneak: true,
            ..Action::default()
        };
        self.throw(now, &throw, a);
        // полёт и путь сигнала: тик на блок
        let signal = now.warden_ear().distance(lands).floor() as Ticks;
        self.heard_at = now.tick + throw.ticks + signal + 2;
        true
    }

    // ---------- подозвать ----------

    /// Снежок в Вардена или рядом с ним, а если не достаёт — стрела. true — тик занят подзывом.
    pub fn call(&mut self, now: Now, events: &mut Events, a: &mut Action) -> bool {
        if self.is_drawing() {
            return self.draw(now, events, a);
        }
        if self.waits(now, now.params.call_gap) {
            return false;
        }
        self.call_by_snowball(now, events, a) || self.call_by_arrow(now, events, a)
    }

    fn call_by_snowball(&mut self, now: Now, events: &mut Events, a: &mut Action) -> bool {
        let (me, foe) = (now.me, now.warden.feet);
        if !me.items.has(Item::Snowball) || me.throw_delay > 0 {
            return false;
        }
        let pitching = snowball(now, true);
        let at_warden = pitching.plan(foe.up(1.4));
        let throw = at_warden.filter(|t| is_heard(now, t, 5.0)).or_else(|| {
            // не достаёт — упасть ближе к боту, но так, чтобы Варден услышал
            let distance = now.warden_distance();
            let length = if distance == 0.0 { 1.0 } else { distance };
            let k = min(10.0, length - 2.0);
            let (dx, dz) = ((me.feet.x - foe.x) / length, (me.feet.z - foe.z) / length);
            let closer = pitching.plan(Vec3::new(foe.x + dx * k, foe.y, foe.z + dz * k));
            closer.filter(|t| is_heard(now, t, 4.0))
        });
        let Some(throw) = throw else {
            return false;
        };
        a.using = None;
        self.throw(now, &throw, a);
        events.calls += 1;
        true
    }

    /// Стрела между Варденом и ботом: спокойный Варден идёт к месту падения.
    fn call_by_arrow(&mut self, now: Now, events: &mut Events, a: &mut Action) -> bool {
        let (me, foe) = (now.me, now.warden.feet);
        let distance = now.warden_distance();
        if !can_draw(now) || !me.on_ground || distance < warden::HEARING_RANGE {
            return false;
        }
        let towards = (
            (me.feet.x - foe.x) / distance,
            (me.feet.z - foe.z) / distance,
        );
        let to = beside(foe, towards, next(&CALL, &mut self.call));
        let throw = arrow(now, true).plan(to);
        let Some(throw) = throw.filter(|t| is_heard(now, t, 4.0)) else {
            return false;
        };
        self.start_draw(now, &throw);
        self.draw(now, events, a)
    }

    /// Подозвать в одну из клеток cells, где Вардена будет видно: сам он застрял в другом месте.
    pub fn call_to(
        &mut self,
        now: Now,
        cells: &[Cell],
        events: &mut Events,
        a: &mut Action,
    ) -> bool {
        if cells.is_empty() || self.is_drawing() || self.waits(now, now.params.call_gap) {
            return false;
        }
        let to = next(cells, &mut self.rest).stand();
        if to.flat_distance(now.warden.feet) < 3.0 {
            return false;
        }
        let by_snowball = now.me.items.has(Item::Snowball) && now.me.throw_delay <= 0;
        let pitching = if by_snowball {
            snowball(now, false)
        } else if can_draw(now) {
            arrow(now, false)
        } else {
            return false;
        };
        let Some(throw) = pitching.plan(to).filter(|t| is_heard(now, t, 3.0)) else {
            return false;
        };
        if by_snowball {
            a.using = None;
            self.throw(now, &throw, a);
            events.calls += 1;
            return true;
        }
        self.start_draw(now, &throw);
        self.draw(now, events, a)
    }

    // ---------- общее ----------

    /// Последний бросок был меньше gap тиков назад.
    fn waits(&self, now: Now, gap: f64) -> bool {
        f64::from(now.tick - self.thrown_at) < gap
    }

    fn throw(&mut self, now: Now, throw: &Throw, a: &mut Action) {
        a.yaw = Some(throw.yaw);
        a.pitch = Some(throw.pitch);
        a.throw_snowball = true;
        self.thrown_at = now.tick;
    }

    fn start_draw(&mut self, now: Now, throw: &Throw) {
        self.draw = Some(Draw {
            yaw: throw.yaw,
            pitch: throw.pitch,
            since: now.tick,
        });
    }

    /// Тянуть тетиву и выстрелить. true — тик занят.
    pub fn draw(&mut self, now: Now, events: &mut Events, a: &mut Action) -> bool {
        let Some(Draw { yaw, pitch, since }) = self.draw else {
            return false;
        };
        a.movement = None;
        a.sprint = false;
        a.using = Some(Use::Bow);
        a.yaw = Some(yaw);
        a.pitch = Some(pitch);
        if now.is_bow_drawn() {
            a.release = true;
            self.draw = None;
            self.thrown_at = now.tick;
            events.arrow_calls += 1;
        } else if f64::from(now.tick - since) > 3.0 * now.params.draw_ticks {
            // что-то мешает натянуть
            self.draw = None;
        }
        true
    }
}

/// Следующий вариант по кругу.
fn next<T: Copy>(options: &[T], cursor: &mut usize) -> T {
    let option = options[*cursor % options.len()];
    *cursor += 1;
    option
}

/// Точка рядом с foe: в направлении along, повёрнутом на угол из варианта.
fn beside(foe: Vec3, (x, z): (f64, f64), (distance, turn): Offset) -> Vec3 {
    let (c, s) = (cos(turn), sin(turn));
    Vec3::new(
        foe.x + (x * c - z * s) * distance,
        foe.y,
        foe.z + (x * s + z * c) * distance,
    )
}

/// Попадёт в Вардена или упадёт не дальше max_miss от цели, там, где он услышит.
fn is_heard(now: Now, throw: &Throw, max_miss: f64) -> bool {
    throw.hits_warden || throw.miss <= max_miss && now.hears(throw.lands, -1.0)
}

/// Есть стрелы, и рука не занята едой.
fn can_draw(now: Now) -> bool {
    let is_free = matches!(now.me.using, None | Some((Use::Bow, _)));
    now.me.items.has(Item::Arrow) && is_free
}

fn pitching(now: Now<'_>, flight: Flight, inherited: Vec3, may_hit: bool) -> Pitching<'_> {
    Pitching {
        w: now.w,
        flight,
        from: now.me.feet.with_y(now.me.eye_y - player::SHOT_BELOW_EYE),
        inherited,
        warden: warden_bounds(now.warden.feet),
        may_hit,
    }
}

/// Снежок наследует скорость бота, по вертикали — только в воздухе.
fn snowball(now: Now<'_>, may_hit: bool) -> Pitching<'_> {
    let velocity = now.me.velocity;
    let inherited = if now.me.on_ground {
        velocity.with_y(0.0)
    } else {
        velocity
    };
    pitching(now, SNOWBALL, inherited, may_hit)
}

/// Стреляет бот стоя.
fn arrow(now: Now<'_>, may_hit: bool) -> Pitching<'_> {
    pitching(now, ARROW, Vec3::default(), may_hit)
}
