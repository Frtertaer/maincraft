//! Что слышит Варден (`VibrationSystem`).
//!
//! Подкрадывание глушит шаги, приземления и выстрелы; шерсть — всё, что происходит с ней самой, и всё, что она
//! заслоняет. Слышно за 16 блоков от глаз. Звук летит по блоку за тик; пока он летит и ещё 40 тиков после — других
//! Варден не слышит. Из звуков одного тика доходит ближайший, из равноудалённых — с большей частотой.

use crate::geom::Vec3;
use crate::mechanics::{warden, Ticks};
use crate::voxel::{Block, World};

/// Игровые события из тега `warden_can_listen`, которые бывают в этом бою.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sound {
    Step,
    Landing,
    ProjectileLanding,
    Shot,
    /// Доел или допил: событие самого предмета.
    ItemFinished,
    Hurt,
    Drink,
    Eat,
    BlockBroken,
    BlockPlaced,
}

impl Sound {
    /// `VibrationSystem.getGameEventFrequency`.
    const fn frequency(self) -> u8 {
        match self {
            Sound::Step => 1,
            Sound::Landing | Sound::ProjectileLanding => 2,
            Sound::Shot | Sound::ItemFinished => 3,
            Sound::Hurt => 7,
            Sound::Drink | Sound::Eat => 8,
            Sound::BlockBroken => 12,
            Sound::BlockPlaced => 13,
        }
    }

    /// Тег `ignore_vibrations_sneaking`.
    const fn hidden_by_sneaking(self) -> bool {
        matches!(
            self,
            Sound::Step | Sound::Landing | Sound::Shot | Sound::ItemFinished
        )
    }
}

/// От кого звук.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Bot,
    /// Снаряд бота.
    Projectile,
    Nobody,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vibration {
    pub sound: Sound,
    pub at: Vec3,
    pub source: Source,
    pub sneaking: bool,
    /// Блок, с которым это произошло.
    pub block: Option<Block>,
}

#[derive(Debug, Clone, Copy)]
struct Candidate {
    vibration: Vibration,
    distance: f64,
    tick: Ticks,
}

#[derive(Debug, Clone, Default)]
pub struct Ears {
    /// Лучший из звуков этого тика; полетит в следующем.
    candidate: Option<Candidate>,
    /// Летящий звук и сколько тиков ему осталось.
    flying: Option<(Vibration, Ticks)>,
    deaf_until: Ticks,
}

impl Ears {
    /// Услышит ли его Варден, глаза которого в точке ear.
    pub fn offer(&mut self, w: &World, v: Vibration, ear: Vec3, now: Ticks) {
        let muted =
            v.sneaking && v.sound.hidden_by_sneaking() || v.block.is_some_and(Block::muffles);
        let distance2 = (v.at - ear).length2();
        if muted
            || distance2 > warden::HEARING_RANGE * warden::HEARING_RANGE
            || self.flying.is_some()
            || now < self.deaf_until
            || w.vibration_occluded(v.at, ear)
        {
            return;
        }
        let distance = distance2.sqrt();
        let better = self.candidate.is_none_or(|c| {
            let louder = v.sound.frequency() > c.vibration.sound.frequency();
            c.tick == now && (distance < c.distance || distance == c.distance && louder)
        });
        if better {
            self.candidate = Some(Candidate {
                vibration: v,
                distance,
                tick: now,
            });
        }
    }

    /// Тик слуха: звук, который долетел.
    pub fn tick(&mut self, now: Ticks) -> Option<Vibration> {
        if self.flying.is_none() {
            let c = self.candidate.take_if(|c| c.tick < now)?;
            self.flying = Some((c.vibration, c.distance.floor() as Ticks));
        }
        let (vibration, left) = self.flying.as_mut()?;
        *left -= 1;
        if *left > 0 {
            return None;
        }
        let heard = *vibration;
        self.flying = None;
        self.deaf_until = now + warden::VIBRATION_COOLDOWN;
        Some(heard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Cell;

    fn step_at(x: f64) -> Vibration {
        Vibration {
            sound: Sound::Step,
            at: Vec3::new(x, 1.0, 2.5),
            source: Source::Bot,
            sneaking: false,
            block: Some(Block::Deepslate),
        }
    }

    /// На каком тике и откуда услышан один из звуков тика 0, если уши у стены (x = 0.5).
    fn heard(sounds: &[Vibration]) -> Option<(Ticks, f64)> {
        heard_from(0.5, sounds)
    }

    fn heard_from(ear_x: f64, sounds: &[Vibration]) -> Option<(Ticks, f64)> {
        let w = World::new(Cell::new(32, 5, 5), Block::Air);
        let mut ears = Ears::default();
        for &s in sounds {
            ears.offer(&w, s, Vec3::new(ear_x, 1.0, 2.5), 0);
        }
        (0..40).find_map(|tick| ears.tick(tick).map(|v| (tick, v.at.x)))
    }

    #[test]
    fn the_nearest_sound_arrives_a_block_per_tick() {
        assert_eq!(heard(&[step_at(12.5), step_at(8.5)]), Some((8, 8.5)));
        assert_eq!(heard(&[step_at(17.0)]), None);
    }

    #[test]
    fn sneaking_and_wool_are_silent() {
        let quiet = Vibration {
            sneaking: true,
            ..step_at(4.5)
        };
        let wool = Vibration {
            block: Some(Block::Wool),
            ..step_at(4.5)
        };
        assert_eq!(heard(&[quiet, wool]), None);
    }

    /// Порядок громкости — по таблице частот, а не по порядку, в котором звуки прозвучали.
    #[test]
    fn of_equally_distant_sounds_the_louder_one_is_heard() {
        let loudness = [
            Sound::Step,
            Sound::Landing,
            Sound::Shot,
            Sound::Hurt,
            Sound::Eat,
            Sound::BlockBroken,
            Sound::BlockPlaced,
        ];
        // слева и справа от Вардена на одном расстоянии
        let left = |sound| Vibration {
            sound,
            at: Vec3::new(12.5, 1.0, 2.5),
            ..step_at(0.0)
        };
        let right = |sound| Vibration {
            sound,
            at: Vec3::new(20.5, 1.0, 2.5),
            ..step_at(0.0)
        };
        for pair in loudness.windows(2) {
            let [quieter, louder] = [pair[0], pair[1]];
            assert_eq!(
                heard_from(16.5, &[left(quieter), right(louder)]),
                Some((4, 20.5))
            );
            assert_eq!(
                heard_from(16.5, &[right(louder), left(quieter)]),
                Some((4, 20.5))
            );
        }
    }
}
