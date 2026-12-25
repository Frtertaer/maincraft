//! Физика тела (`LivingEntity.travel`, `Entity.move`): ускорение от ввода, перемещение с упором в блоки по осям, подъём
//! на ступень, гравитация и затухание, удержание на краю при подкрадывании, высота падения.

use crate::geom::{Aabb, Axis, Vec3};
use crate::mechanics::{motion, player, warden, Ticks};
use crate::voxel::World;
use maincraft_core::math::{hypot, min};

/// Высота ступени, на которую тело заходит без прыжка, — одна у бота и у Вардена.
const STEP_HEIGHT: f64 = player::STEP_HEIGHT;
const _: () = assert!(player::STEP_HEIGHT == warden::STEP_HEIGHT);
/// Насколько сдвиг может отличаться от желаемого и всё ещё не быть упором.
const TOUCH: f64 = 1e-9;
/// Ускорение на земле: скорость × это число (0.216 / трение³).
const GROUND_GRIP: f64 =
    0.216_000_02 / (motion::GROUND_FRICTION * motion::GROUND_FRICTION * motion::GROUND_FRICTION);

#[derive(Debug, Clone)]
pub struct Body {
    /// Точка между ступнями.
    pub feet: Vec3,
    pub velocity: Vec3,
    pub on_ground: bool,
    width: f64,
    height: f64,
    fall_distance: f64,
    jump_delay: Ticks,
}

/// Ввод игрока на один тик.
#[derive(Debug, Clone, Copy, Default)]
pub struct Input {
    /// Куда идти: x и z, длина не больше 1.
    pub direction: (f64, f64),
    pub jump: bool,
    pub sprint: bool,
    pub sneak: bool,
    pub using_item: bool,
    pub slow_falling: bool,
}

/// Что случилось за тик игрока.
#[derive(Debug, Clone, Copy, Default)]
pub struct Moved {
    pub sprinting: bool,
    pub jumped: bool,
    /// С какой высоты приземлился.
    pub landed_from: Option<f64>,
}

impl Body {
    pub fn new(feet: Vec3, width: f64, height: f64) -> Self {
        Self {
            feet,
            velocity: Vec3::default(),
            on_ground: false,
            width,
            height,
            fall_distance: 0.0,
            jump_delay: 0,
        }
    }

    pub fn bounds(&self) -> Aabb {
        Aabb::standing(self.feet, self.width, self.height)
    }

    /// Тик игрока. При зажатом прыжке — прыжок не чаще раза в 10 тиков, отпускание сбрасывает задержку.
    pub fn tick_player(&mut self, w: &World, input: Input) -> Moved {
        let (dx, dz) = input.direction;
        let scale = |v: f64| {
            let mut v = v * player::INPUT_MAGNITUDE;
            if input.sneak {
                v *= player::SNEAKING_SPEED;
            }
            if input.using_item {
                v *= player::USING_ITEM_MULTIPLIER;
            }
            v
        };
        let (mut ix, mut iz) = (scale(dx), scale(dz));
        let moving = dx != 0.0 || dz != 0.0;
        let sprinting = input.sprint && !input.sneak && !input.using_item && moving;
        self.jump_delay = if input.jump {
            (self.jump_delay - 1).max(0)
        } else {
            0
        };
        let jumped = input.jump && self.try_jump();
        if jumped && sprinting {
            let length = hypot([dx, dz]);
            self.velocity.x += dx / length * player::SPRINT_JUMP_BOOST;
            self.velocity.z += dz / length * player::SPRINT_JUMP_BOOST;
        }
        let acceleration = match (self.on_ground, sprinting) {
            (true, true) => player::MOVEMENT_SPEED * player::SPRINT_MULTIPLIER * GROUND_GRIP,
            (true, false) => player::MOVEMENT_SPEED * GROUND_GRIP,
            (false, true) => player::SPRINT_AIR_ACCELERATION,
            (false, false) => motion::AIR_ACCELERATION,
        };
        let length2 = ix * ix + iz * iz;
        if length2 > 1.0 {
            ix /= length2.sqrt();
            iz /= length2.sqrt();
        }
        self.velocity.x += ix * acceleration;
        self.velocity.z += iz * acceleration;
        Moved {
            sprinting,
            jumped,
            landed_from: self.integrate(w, input.sneak, input.slow_falling),
        }
    }

    /// Тик моба: идти вдоль (dx, dz) со скоростью speed.
    pub fn tick_mob(&mut self, w: &World, (dx, dz): (f64, f64), speed: f64, jump: bool) {
        self.jump_delay = (self.jump_delay - 1).max(0);
        if jump {
            self.try_jump();
        }
        let length = hypot([dx, dz]);
        if length > 1e-9 && speed > 0.0 {
            let grip = if self.on_ground {
                speed * GROUND_GRIP
            } else {
                motion::AIR_ACCELERATION
            };
            let acceleration = min(1.0, speed) * grip;
            self.velocity.x += dx / length * acceleration;
            self.velocity.z += dz / length * acceleration;
        }
        self.integrate(w, false, false);
    }

    fn try_jump(&mut self) -> bool {
        let ready = self.on_ground && self.jump_delay == 0;
        if ready {
            self.velocity.y = motion::JUMP_VELOCITY;
            self.jump_delay = motion::JUMP_DELAY;
        }
        ready
    }

    /// Перемещение, затем гравитация и затухание. Возвращает высоту, с которой тело приземлилось.
    fn integrate(&mut self, w: &World, sneak: bool, slow_falling: bool) -> Option<f64> {
        let falling = self.velocity.y <= 0.0;
        let landed_from = self.shift(w, self.velocity, sneak);
        let mut gravity = motion::GRAVITY;
        if slow_falling && falling {
            gravity = motion::SLOW_FALLING_GRAVITY;
            self.fall_distance = 0.0;
        }
        self.velocity.y = (self.velocity.y - gravity) * motion::VERTICAL_DRAG;
        let drag = if self.on_ground {
            motion::GROUND_FRICTION * 0.91
        } else {
            motion::AIR_DRAG
        };
        self.velocity.x *= drag;
        self.velocity.z *= drag;
        landed_from
    }

    /// `Entity.move`: сдвиг с упором в блоки и подъёмом на ступень.
    fn shift(&mut self, w: &World, mut want: Vec3, sneaking: bool) -> Option<f64> {
        if sneaking && self.on_ground && want.y <= 0.0 {
            want = self.back_off_from_edge(w, want);
        }
        let mut got = self.collide(w, want);
        let blocked = |got: Vec3| {
            (
                (got.x - want.x).abs() > TOUCH,
                (got.y - want.y).abs() > TOUCH,
                (got.z - want.z).abs() > TOUCH,
            )
        };
        let supported = self.on_ground || (want.y < 0.0 && got.y != want.y);
        if supported && (blocked(got).0 || blocked(got).2) {
            got = self.step_up(w, want, got);
        }
        self.feet = self.feet + got;
        let (stop_x, stop_y, stop_z) = blocked(got);
        if stop_x {
            self.velocity.x = 0.0;
        }
        if stop_y {
            self.velocity.y = 0.0;
        }
        if stop_z {
            self.velocity.z = 0.0;
        }
        self.on_ground = stop_y && want.y < 0.0;
        if self.on_ground {
            let height = std::mem::take(&mut self.fall_distance);
            return (height > 0.0).then_some(height);
        }
        if got.y < 0.0 {
            self.fall_distance -= got.y;
        }
        None
    }

    /// Упёрлись: подняться на ступень, пройти по горизонтали и опуститься. Если так дальше — это и есть сдвиг.
    fn step_up(&self, w: &World, want: Vec3, flat: Vec3) -> Vec3 {
        let mut probe = self.clone();
        let up = probe.collide(w, Vec3::new(0.0, STEP_HEIGHT, 0.0)).y;
        probe.feet.y += up;
        let side = probe.collide(w, Vec3::new(want.x, 0.0, want.z));
        probe.feet.x += side.x;
        probe.feet.z += side.z;
        let back = Vec3::new(0.0, -up + min(0.0, want.y), 0.0);
        probe.feet.y += probe.collide(w, back).y;
        let length2 = |v: Vec3| v.x * v.x + v.z * v.z;
        if length2(side) > length2(flat) + 1e-12 {
            probe.feet - self.feet
        } else {
            flat
        }
    }

    /// Сдвиг до первого упора: сначала y, затем горизонтальная ось с большим сдвигом.
    fn collide(&self, w: &World, want: Vec3) -> Vec3 {
        let mut b = self.bounds();
        let y = w.clip(&b, Axis::Y, want.y);
        b = b.moved(Vec3::new(0.0, y, 0.0));
        if want.x.abs() >= want.z.abs() {
            let x = w.clip(&b, Axis::X, want.x);
            b = b.moved(Vec3::new(x, 0.0, 0.0));
            Vec3::new(x, y, w.clip(&b, Axis::Z, want.z))
        } else {
            let z = w.clip(&b, Axis::Z, want.z);
            b = b.moved(Vec3::new(0.0, 0.0, z));
            Vec3::new(w.clip(&b, Axis::X, want.x), y, z)
        }
    }

    /// `Player.maybeBackOffFromEdge`: при подкрадывании сдвиг укорачивается, пока под ногами есть опора.
    fn back_off_from_edge(&self, w: &World, want: Vec3) -> Vec3 {
        let b = self.bounds();
        let over_edge = |x: f64, z: f64| {
            let mut under = b.moved(Vec3::new(x, 0.0, z));
            under.min.y = b.min.y - STEP_HEIGHT;
            under.max.y = b.min.y;
            !w.collides(&under)
        };
        let shorter = |d: f64| {
            const STEP: f64 = 0.05;
            if (-STEP..STEP).contains(&d) {
                0.0
            } else if d > 0.0 {
                d - STEP
            } else {
                d + STEP
            }
        };
        let (mut x, mut z) = (want.x, want.z);
        while x != 0.0 && over_edge(x, 0.0) {
            x = shorter(x);
        }
        while z != 0.0 && over_edge(0.0, z) {
            z = shorter(z);
        }
        while x != 0.0 && z != 0.0 && over_edge(x, z) {
            x = shorter(x);
            z = shorter(z);
        }
        Vec3::new(x, want.y, z)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Cell;
    use crate::voxel::Block;

    /// Пол и ступенька в блок высотой от x = 6.
    fn world() -> World {
        let mut w = World::new(Cell::new(12, 8, 6), Block::Air);
        w.fill(Cell::default(), Cell::new(11, 0, 5), Block::Deepslate);
        w.fill(Cell::new(6, 1, 0), Cell::new(11, 1, 5), Block::Deepslate);
        w
    }

    fn bot(x: f64, y: f64) -> Body {
        Body::new(Vec3::new(x, y, 3.0), player::WIDTH, player::HEIGHT)
    }

    fn run(b: &mut Body, w: &World, input: Input, ticks: u32) {
        for _ in 0..ticks {
            b.tick_player(w, input);
        }
    }

    #[test]
    fn a_block_needs_a_jump() {
        let w = world();
        let forward = Input {
            direction: (1.0, 0.0),
            sprint: true,
            ..Input::default()
        };
        let mut b = bot(3.0, 1.0);
        run(&mut b, &w, forward, 60);
        assert!((b.feet.x - 5.7).abs() < 1e-9 && b.on_ground);
        let jump = Input {
            jump: true,
            ..forward
        };
        run(&mut b, &w, jump, 30);
        assert!(b.feet.x > 6.5 && b.feet.y >= 2.0);
    }

    #[test]
    fn sneaking_keeps_the_bot_on_the_edge() {
        let w = world();
        let back = Input {
            direction: (-1.0, 0.0),
            sneak: true,
            ..Input::default()
        };
        let mut b = bot(7.0, 2.0);
        run(&mut b, &w, back, 100);
        assert!(b.on_ground && b.feet.y == 2.0);
        run(
            &mut b,
            &w,
            Input {
                sneak: false,
                ..back
            },
            20,
        );
        assert_eq!(b.feet.y, 1.0);
    }

    #[test]
    fn landing_reports_the_height() {
        let w = world();
        let mut b = bot(2.0, 6.0);
        let heights: Vec<f64> = (0..40)
            .filter_map(|_| b.tick_player(&w, Input::default()).landed_from)
            .collect();
        assert_eq!(heights.len(), 1);
        // последний, неполный тик падения игра не считает
        assert!(heights[0] > 4.0 && heights[0] < 5.0);
    }
}
