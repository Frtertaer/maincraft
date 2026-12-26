//! Режиссёрский лимитер анти-фрустрации (порт `modules/chaos-director/src/limiter.js`): не даёт заспамить ботом смерть
//! за секунду, но держит напряжение. Всё — арифметика от времени режиссёра (секунды) и риска бота (0..1):
//!
//! 1. Кулдаун воздействия растёт со стрессом — средним риском за последние полминуты.
//! 2. Пауза между опасными (класс ≥ 2) — не меньше [`GAP`].
//! 3. Ведро жетонов опасности: общий потолок «урона от зрителей» в минуту.
//! 4. Ворота риска: воздействие класса d начинается, только если риск держится ниже [`RISK_GATE`]`[d]` не меньше
//!    [`CALM`] секунд; перед самым срабатыванием риск должен быть ниже [`HOLD_RISK`].
//! 5. Цена растёт со спросом и остывает.

use crate::catalog::Effect;
use maincraft_core::math::exp;

pub const GAP: f64 = 10.0;
pub const CALM: f64 = 3.0;
pub const RISK_GATE: [f64; 4] = [f64::INFINITY, 0.85, 0.65, 0.5];
pub const HOLD_RISK: f64 = 0.8;
const BUCKET: f64 = 4.0;
const REFILL_PER_SEC: f64 = 1.0 / 15.0;
/// Сколько жетонов тратит воздействие каждого класса опасности.
const TOKENS: [f64; 4] = [0.0, 0.5, 1.0, 2.0];
const DEMAND_TAU: f64 = 90.0;
const PRICE_ALPHA: f64 = 0.15;
const PRICE_MAX_MUL: f64 = 3.0;
const PRICE_STEP: f64 = 10.0;
const STRESS_TAU: f64 = 30.0;
const COOLDOWN_GAMMA: f64 = 1.0;
/// Сколько мобов от зрителей может жить сразу (для немезид).
const MAX_ALIVE: u32 = 3;

fn decay(v: f64, dt: f64, tau: f64) -> f64 {
    if dt > 0.0 {
        v * exp(-dt / tau)
    } else {
        v
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct PerEffect {
    /// Когда началось в последний раз.
    last: Option<f64>,
    /// Спрос в долях базовой цены и когда он посчитан.
    demand: Option<(f64, f64)>,
}

#[derive(Debug)]
pub struct Limiter {
    effects: [PerEffect; Effect::ALL.len()],
    last_danger: Option<f64>,
    tokens: f64,
    tokens_at: f64,
    stress: f64,
    stress_at: f64,
    risk: f64,
    /// Класс опасности → с какого момента риск ниже ворот; None — сейчас выше.
    calm_since: [Option<f64>; 4],
}

impl Default for Limiter {
    fn default() -> Self {
        Self {
            effects: Default::default(),
            last_danger: None,
            tokens: BUCKET,
            tokens_at: 0.0,
            stress: 0.0,
            stress_at: 0.0,
            risk: 0.0,
            calm_since: [Some(0.0); 4],
        }
    }
}

impl Limiter {
    /// Новая оценка риска бота в момент `t`.
    pub fn observe(&mut self, t: f64, risk: f64) {
        let r = if risk.is_nan() {
            0.0
        } else {
            risk.clamp(0.0, 1.0)
        };
        let dt = (t - self.stress_at).max(0.0);
        let k = 1.0 - exp(-dt / STRESS_TAU);
        self.stress += (r - self.stress) * k;
        self.stress_at = t;
        self.refill(t);
        for (since, gate) in self.calm_since.iter_mut().zip(RISK_GATE).skip(1) {
            *since = if r < gate { since.or(Some(t)) } else { None };
        }
        self.risk = r;
    }

    fn refill(&mut self, t: f64) {
        let dt = (t - self.tokens_at).max(0.0);
        self.tokens = BUCKET.min(self.tokens + dt * REFILL_PER_SEC);
        self.tokens_at = t;
    }

    /// Запрос зрителя (покупка или взнос в копилку) поднимает спрос.
    pub fn request(&mut self, effect: Effect, value: f64, t: f64) {
        let demand = &mut self.effects[effect as usize].demand;
        let (v, at) = demand.unwrap_or((0.0, t));
        *demand = Some((
            decay(v, t - at, DEMAND_TAU) + value.max(0.0) / effect.spec().price,
            t,
        ));
    }

    /// Текущая цена воздействия, ₽.
    pub fn price(&self, effect: Effect, t: f64) -> f64 {
        let demand = self.effects[effect as usize]
            .demand
            .map_or(0.0, |(v, at)| decay(v, t - at, DEMAND_TAU));
        let mul = PRICE_MAX_MUL.min(1.0 + PRICE_ALPHA * demand);
        ((effect.spec().price * mul) / PRICE_STEP - 1e-9).ceil() * PRICE_STEP
    }

    /// Держится ли риск ниже ворот класса `danger` дольше выдержки.
    pub fn calm(&self, danger: u8, t: f64) -> bool {
        danger == 0 || self.calm_since[danger as usize].is_some_and(|since| t - since >= CALM)
    }

    /// Можно ли начать воздействие сейчас; Err — причина отказа.
    pub fn check(&mut self, effect: Effect, t: f64, chaos_alive: u32) -> Result<(), &'static str> {
        let e = effect.spec();
        self.refill(t);
        let since = |at: Option<f64>| at.map_or(f64::INFINITY, |at| t - at);
        if since(self.effects[effect as usize].last)
            < e.cooldown * (1.0 + COOLDOWN_GAMMA * self.stress)
        {
            return Err("cooldown");
        }
        if e.danger >= 2 && since(self.last_danger) < GAP {
            return Err("gap");
        }
        if !self.calm(e.danger, t) {
            return Err("risk");
        }
        if self.tokens + 1e-9 < TOKENS[e.danger as usize] {
            return Err("tokens");
        }
        if effect == Effect::Nemesis && chaos_alive >= MAX_ALIVE {
            return Err("capacity");
        }
        Ok(())
    }

    /// Воздействие началось: кулдаун, пауза, жетоны.
    pub fn commit(&mut self, effect: Effect, t: f64) {
        let danger = effect.spec().danger;
        self.refill(t);
        self.effects[effect as usize].last = Some(t);
        if danger >= 2 {
            self.last_danger = Some(t);
        }
        self.tokens -= TOKENS[danger as usize];
    }

    /// Воздействие не состоялось: жетоны возвращаются, кулдаун остаётся.
    pub fn refund(&mut self, effect: Effect, t: f64) {
        self.refill(t);
        self.tokens = BUCKET.min(self.tokens + TOKENS[effect.spec().danger as usize]);
    }

    /// Держать ли опасное перед самым срабатыванием: риск подскочил за время предупреждения.
    pub fn hold(&self, effect: Effect) -> bool {
        effect.spec().danger >= 2 && self.risk >= HOLD_RISK
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dangerous_effects_wait_for_cooldown_gap_and_calm() {
        let mut l = Limiter::default();
        l.observe(0.0, 0.0);
        l.observe(5.0, 0.0);
        assert_eq!(l.check(Effect::Nemesis, 5.0, 0), Ok(()));
        assert_eq!(l.check(Effect::Nemesis, 5.0, 3), Err("capacity"));
        l.commit(Effect::Nemesis, 5.0);
        assert_eq!(l.check(Effect::Nemesis, 6.0, 0), Err("cooldown"));
        assert_eq!(l.check(Effect::WardenLure, 6.0, 0), Err("gap"));
        assert_eq!(
            l.check(Effect::MenaceSurge, 6.0, 0),
            Ok(()),
            "паника не ждёт паузы"
        );
        l.observe(16.0, 0.6);
        assert_eq!(l.check(Effect::WardenLure, 16.0, 0), Err("risk"));
        assert!(!l.hold(Effect::WardenLure));
        l.observe(17.0, 0.9);
        assert!(l.hold(Effect::WardenLure) && !l.hold(Effect::Taunt));
    }

    #[test]
    fn price_follows_demand_and_cools_down() {
        let mut l = Limiter::default();
        assert_eq!(l.price(Effect::Nemesis, 0.0), 500.0);
        for i in 0..10 {
            l.request(Effect::Nemesis, 500.0, f64::from(i));
        }
        assert!(l.price(Effect::Nemesis, 10.0) > 1000.0);
        assert!(l.price(Effect::Nemesis, 600.0) <= 510.0);
        assert_eq!(l.price(Effect::WardenLure, 10.0), 350.0);
    }
}
