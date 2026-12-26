//! Чистый выстрел по Вардену и бросок в точку: решение принимается, только если и снаряд с разбросом долетит.

use super::ballistics::{aim_at, aimed, reaches, trace, yaw_to, Aim};
use crate::geom::{Aabb, Vec3};
use crate::mechanics::{warden, Flight, Ticks, ARROW};
use crate::projectile::Hit;
use crate::voxel::World;
use maincraft_core::math::{hypot, max, min};

/// Бокс Вардена, стоящего в точке feet.
pub fn warden_bounds(feet: Vec3) -> Aabb {
    Aabb::standing(feet, warden::WIDTH, warden::HEIGHT)
}

/// Упреждение: где цель будет через столько тиков.
#[derive(Debug, Clone, Copy)]
pub struct Lead {
    pub velocity: Vec3,
    /// Доля пройденного пути, которой верим.
    pub factor: f64,
}

impl Lead {
    fn after(self, ticks: f64) -> Vec3 {
        let shift = |v: f64| v * ticks * self.factor;
        Vec3::new(shift(self.velocity.x), 0.0, shift(self.velocity.z))
    }
}

/// Выстрел полной натяжкой по Вардену: номинальная траектория попадает раньше, чем в блок, и из четырёх отклонённых
/// на величину разброса попадают не меньше `min_robust`.
pub fn arrow_shot(
    w: &World,
    from: Vec3,
    feet: Vec3,
    lead: Option<Lead>,
    min_robust: f64,
) -> Option<Aim> {
    /// Куда по высоте Вардена целиться: видимое окно бывает узким.
    const HEIGHTS: [f64; 5] = [0.45, 0.25, 0.65, 0.12, 0.85];
    const SPREAD: f64 = 0.55;
    const DEVIATIONS: [(f64, f64); 4] =
        [(SPREAD, 0.0), (-SPREAD, 0.0), (0.0, SPREAD), (0.0, -SPREAD)];

    HEIGHTS.into_iter().find_map(|part| {
        let point = feet.up(part * warden::HEIGHT);
        let mut aim = aim_at(ARROW, from, point)?;
        let mut target = warden_bounds(feet);
        if let Some(lead) = lead {
            aim = aim_at(ARROW, from, point + lead.after(aim.ticks))?;
            target = target.moved(lead.after(aim.ticks));
        }
        let hits = |yaw, pitch| reaches(w, ARROW, from, aimed(ARROW, yaw, pitch), &target);
        if !hits(aim.yaw, aim.pitch) {
            return None;
        }
        if min_robust > 0.0 {
            let steady = DEVIATIONS
                .iter()
                .filter(|&&(yaw, pitch)| hits(aim.yaw + yaw, min(90.0, aim.pitch + pitch)))
                .count();
            if (steady as f64) < min_robust {
                return None;
            }
        }
        Some(aim)
    })
}

/// Бросок снежка или стрелы в точку.
#[derive(Debug, Clone, Copy)]
pub struct Throw {
    pub yaw: f64,
    pub pitch: f64,
    /// Где упадёт.
    pub lands: Vec3,
    /// Насколько промахнётся (высота — с половинным весом); у выбранного броска — в худшем случае разброса.
    pub miss: f64,
    pub hits_warden: bool,
    pub ticks: Ticks,
}

/// Условия броска.
#[derive(Debug, Clone, Copy)]
pub struct Pitching<'a> {
    pub w: &'a World,
    pub flight: Flight,
    pub from: Vec3,
    /// Скорость бросающего: снаряд её наследует.
    pub inherited: Vec3,
    pub warden: Aabb,
    /// Попасть в самого Вардена — успех; иначе такие броски отбрасываются.
    pub may_hit: bool,
}

impl Pitching<'_> {
    /// Лучший бросок в точку to: перебор тангажа от отвесного вниз до навесного вверх, уточнение вокруг лучшего и
    /// проверка разбросом. Бросок впритирку к препятствию проверку не проходит.
    pub fn plan(&self, to: Vec3) -> Option<Throw> {
        /// Разброс броска, градусы.
        const SPREAD: f64 = 0.6;
        const DEVIATIONS: [(f64, f64); 4] = [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)];

        let mut throws = self.candidates(to);
        // сортировка устойчивая: равные остаются в порядке перебора
        throws.sort_by(|a, b| {
            let key = |t: &Throw| (t.miss, t.pitch);
            key(a).partial_cmp(&key(b)).expect("промах — число")
        });
        let mut best: Option<Throw> = None;
        for throw in throws.into_iter().take(4) {
            let worst = DEVIATIONS
                .iter()
                .try_fold(throw.miss, |worst, (yaw, pitch)| {
                    let strayed =
                        self.aim(throw.yaw + yaw * SPREAD, throw.pitch + pitch * SPREAD, to)?;
                    Some(max(worst, strayed.miss))
                });
            if let Some(miss) = worst.filter(|&miss| best.is_none_or(|b| miss < b.miss)) {
                best = Some(Throw { miss, ..throw });
                // почти не хуже, чем без разброса, — дальше не ищем
                if miss <= throw.miss + 1.0 {
                    break;
                }
            }
        }
        best
    }

    fn candidates(&self, to: Vec3) -> Vec<Throw> {
        let mut throws = Vec::with_capacity(50);
        let straight = to - self.from;
        self.sweep(yaw_to(straight.x, straight.z), to, &mut throws);
        let drift = hypot([self.inherited.x, self.inherited.z]);
        if let Some(best) = nearest(&throws).filter(|b| !b.hits_warden && drift > 0.02) {
            // снесло скоростью бросающего: прицелиться настолько же в другую сторону
            let x = to.x - (best.lands.x - to.x) - self.from.x;
            let z = to.z - (best.lands.z - to.z) - self.from.z;
            self.sweep(yaw_to(x, z), to, &mut throws);
        }
        throws
    }

    /// Все тангажи через 8°, затем ±2° и ±4° вокруг лучшего, если он нашёлся при этом рыскании.
    fn sweep(&self, yaw: f64, to: Vec3, throws: &mut Vec<Throw>) {
        for step in 0..=20 {
            throws.extend(self.aim(yaw, f64::from(88 - 8 * step), to));
        }
        let best = nearest(throws).filter(|b| !b.hits_warden && b.yaw == yaw);
        if let Some(best) = best {
            for shift in [-4.0, -2.0, 2.0, 4.0] {
                if best.pitch + shift <= 90.0 {
                    throws.extend(self.aim(yaw, best.pitch + shift, to));
                }
            }
        }
    }

    /// Бросок по взгляду. None — никуда не упал или задел Вардена, а этого нельзя.
    fn aim(&self, yaw: f64, pitch: f64, to: Vec3) -> Option<Throw> {
        /// Дольше брошенный снаряд не летит.
        const MAX_FLIGHT: Ticks = 70;
        let velocity = aimed(self.flight, yaw, min(90.0, pitch)) + self.inherited;
        let (hit, ticks) = trace(
            self.w,
            self.flight,
            self.from,
            velocity,
            &self.warden,
            MAX_FLIGHT,
        )?;
        let (lands, miss, hits_warden) = match hit {
            Hit::Block(cell) => {
                let lands = cell.center();
                let miss = hypot([lands.x - to.x, (lands.y - to.y) * 0.5, lands.z - to.z]);
                (lands, miss, false)
            }
            Hit::Target { .. } if self.may_hit => (self.warden.base(), 0.0, true),
            Hit::Target { .. } => return None,
        };
        Some(Throw {
            yaw,
            pitch,
            lands,
            miss,
            hits_warden,
            ticks,
        })
    }
}

/// Самый точный; из равных — первый.
fn nearest(throws: &[Throw]) -> Option<Throw> {
    throws
        .iter()
        .copied()
        .reduce(|best, t| if t.miss < best.miss { t } else { best })
}
