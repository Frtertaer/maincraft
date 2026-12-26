//! Бот глазами мира: поза, бокс и удары Вардена.

use crate::body::Body;
use crate::geom::{Aabb, Vec3};
use crate::mechanics::{player, sonic_boom, warden};
use crate::player::{Damage, Vitals};
use maincraft_core::math::{hypot, min};

#[derive(Debug, Clone)]
pub struct Bot {
    pub body: Body,
    pub vitals: Vitals,
    pub sneaking: bool,
}

impl Bot {
    /// Присел: в воздухе подкрадывание роста не меняет.
    fn is_crouching(&self) -> bool {
        self.sneaking && self.body.on_ground
    }

    pub fn eye(&self) -> Vec3 {
        self.body.feet.up(if self.is_crouching() {
            player::CROUCH_EYE_HEIGHT
        } else {
            player::EYE_HEIGHT
        })
    }

    /// Бокс, в который попадают удары и который мешает ставить блоки.
    pub fn bounds(&self) -> Aabb {
        let height = if self.is_crouching() {
            player::CROUCH_HEIGHT
        } else {
            player::HEIGHT
        };
        Aabb::standing(self.body.feet, player::WIDTH, height)
    }

    /// Удар Вардена, стоящего в точке from. Засчитан ли.
    pub fn take_melee(&mut self, from: Vec3) -> bool {
        let hurt = self
            .vitals
            .hurt(Damage::Melee, warden::ATTACK_DAMAGE)
            .is_some();
        if hurt {
            self.knock_back(warden::HURT_KNOCKBACK, from);
            self.knock_back(warden::MELEE_KNOCKBACK, from);
        }
        hurt
    }

    /// Луч Sonic Boom вдоль единичного вектора direction.
    pub fn take_sonic_boom(&mut self, from: Vec3, direction: Vec3) {
        let hurt = self.vitals.hurt(Damage::SonicBoom, sonic_boom::DAMAGE);
        if hurt.is_none() {
            return;
        }
        self.knock_back(warden::HURT_KNOCKBACK, from);
        let k = 1.0 - self.vitals.knockback_resistance();
        let v = &mut self.body.velocity;
        v.x += direction.x * sonic_boom::KNOCKBACK_XZ * k;
        v.y += direction.y * sonic_boom::KNOCKBACK_Y * k;
        v.z += direction.z * sonic_boom::KNOCKBACK_XZ * k;
    }

    /// `LivingEntity.knockback`: прочь от точки from.
    fn knock_back(&mut self, strength: f64, from: Vec3) {
        let strength = strength * (1.0 - self.vitals.knockback_resistance());
        if strength <= 0.0 {
            return;
        }
        let feet = self.body.feet;
        let (mut x, mut z) = (from.x - feet.x, from.z - feet.z);
        if x * x + z * z < 1e-5 {
            (x, z) = (0.01, 0.0);
        }
        let length = hypot([x, z]);
        let v = &mut self.body.velocity;
        v.x = v.x / 2.0 - x / length * strength;
        v.z = v.z / 2.0 - z / length * strength;
        if self.body.on_ground {
            v.y = min(0.4, v.y / 2.0 + strength);
        }
    }
}
