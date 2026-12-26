//! Выбор места: оценить все и пройти от лучшего к худшему, пока не встретится то, откуда Вардена будет видно.

use super::now::Now;
use super::pillar::{Pillar, PillarCheck, Verdict};
use super::sites::{Kind, Site};
use super::survey::Survey;
use super::Events;
use maincraft_core::math::{hypot, max, min};
use std::cmp::Ordering;

/// Штраф тоннелю, в створ которого Варден не встанет, и готовому месту: стрелять оттуда, скорее всего, не по кому.
const NO_LINE: f64 = 3000.0;

#[derive(Debug, Clone)]
pub struct Choice {
    /// Оценка (меньше — лучше) и номер места в [`Survey::sites`].
    ranked: Vec<(f64, usize)>,
    /// Какое проверяется.
    next: usize,
    check: Option<PillarCheck>,
    /// Сколько столбов взято на проверку.
    pillars: u32,
}

/// Что решено.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Decision {
    Pending,
    Site(Site),
    /// Подходящих мест на арене нет.
    Nowhere,
}

fn by_score(a: &(f64, usize), b: &(f64, usize)) -> Ordering {
    a.partial_cmp(b).expect("оценка — число")
}

impl Choice {
    pub fn new(now: Now, sites: &[Site]) -> Self {
        let scores = sites.iter().map(|site| score(now, site));
        let mut ranked: Vec<_> = scores.zip(0..).collect();
        ranked.sort_unstable_by(by_score);
        Self {
            ranked,
            next: 0,
            check: None,
            pillars: 0,
        }
    }

    /// Проверки одного тика.
    pub fn step(&mut self, now: Now, survey: &mut Survey, events: &mut Events) -> Decision {
        const CHECKS_PER_TICK: usize = 6;
        const MAX_PILLARS: u32 = 24;
        let mut checks = 0;
        while checks < CHECKS_PER_TICK {
            let next = self.ranked.get(self.next);
            let Some(&(score, i)) = next.filter(|_| self.pillars < MAX_PILLARS) else {
                // ни одно не прошло проверку — лучшее по оценке
                let best = self.ranked.first();
                return best.map_or(Decision::Nowhere, |&(_, i)| {
                    Decision::Site(survey.sites()[i])
                });
            };
            let site = survey.sites()[i];
            match site.kind {
                Kind::Tunnel { in_line: None, .. } => {
                    if survey.check_line(i) {
                        return Decision::Site(survey.sites()[i]);
                    }
                    checks += 1 + survey.warden_cells().len() / 4000;
                    events.line_rejected += 1;
                    self.postpone((score + NO_LINE, i));
                }
                Kind::Pillar { height } => {
                    let Some(check) = &mut self.check else {
                        self.check = Some(PillarCheck::new(Pillar {
                            base: site.cell,
                            height,
                        }));
                        self.pillars += 1;
                        checks += 1;
                        continue;
                    };
                    let (feet, min_robust) = (now.warden.feet, now.params.min_robust);
                    let (verdict, cost) = check.step(now.w, survey, feet, min_robust);
                    checks += cost;
                    match verdict {
                        Verdict::Pending => {}
                        Verdict::Good => return Decision::Site(site),
                        Verdict::Bad => {
                            events.rejected += 1;
                            self.next += 1;
                            self.check = None;
                        }
                    }
                }
                Kind::Spot | Kind::Tunnel { .. } => return Decision::Site(site),
            }
        }
        Decision::Pending
    }

    /// Текущее место оказалось хуже: переставить его дальше по новой оценке.
    fn postpone(&mut self, worse: (f64, usize)) {
        self.ranked.remove(self.next);
        let later = &self.ranked[self.next..];
        let shift = later.partition_point(|other| by_score(other, &worse).is_lt());
        self.ranked.insert(self.next + shift, worse);
    }
}

/// Оценка места: время до готовности, шум рядом с Варденом, близость к нему и поправка на вид. Меньше — лучше.
fn score(now: Now, site: &Site) -> f64 {
    /// Тиков на блок пути.
    const TICKS_PER_BLOCK: f64 = 4.0;
    /// Ближе этого Варден стоит прямо на месте столба.
    const OCCUPIED: f64 = 2.2;
    let (p, feet) = (now.params, now.warden.feet);
    let share = |v: f64| min(1.0, max(0.0, v));

    let travel = site.distance * TICKS_PER_BLOCK;
    let center = site.center();
    let distance = hypot([center.x - feet.x, center.z - feet.z]);
    let mut score = p.w_travel * travel + p.w_prep * site.work;
    if site.noise > 0 {
        let loudness = min(1.0, f64::from(site.noise) / 8.0);
        score += p.w_noise * loudness * share((p.noise_radius + 8.0 - distance) / 16.0);
    }
    if !matches!(site.kind, Kind::Pillar { .. }) {
        score += p.w_near * share((20.0 - distance) / 20.0);
    }
    match site.kind {
        Kind::Pillar { .. } => {
            score += p.w_pillar;
            if distance < OCCUPIED {
                score += 2000.0;
            }
        }
        Kind::Tunnel { in_line, .. } => {
            score += p.w_tunnel;
            if in_line == Some(false) {
                score += NO_LINE;
            }
        }
        Kind::Spot => score += p.w_spot + NO_LINE,
    }
    let ready = f64::from(now.tick) + travel + site.work;
    if ready > p.deadline {
        score += 300.0 + 2.0 * (ready - p.deadline);
    }
    score
}
