//! Антиспам очереди донатов (порт `modules/donations/src/antispam.js`). Деньги не теряются: донат, который антиспам не
//! пустил в игру, учтён и показан на оверлее — в игру он только не попадает.

use indexmap::IndexMap;
use maincraft_moderation::text::collapse_spaces;

/// Сколько зрителей и текстов помнить.
const KEEP: usize = 5000;
const WINDOW: f64 = 60.0;

#[derive(Debug, Clone)]
pub struct Params {
    /// Воздействий в игре от одного зрителя и от всех донатов за минуту.
    pub per_viewer_per_min: usize,
    pub per_min: usize,
    /// Живых заказов в очереди; сверх — только оверлей.
    pub queue_max: usize,
    pub min_rub: f64,
    /// Текст на оверлее — от этой суммы; тот же текст от того же зрителя за `dup_window` секунд не повторяется.
    pub text_min_rub: f64,
    pub dup_window: f64,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            per_viewer_per_min: 3,
            per_min: 20,
            queue_max: 12,
            min_rub: 0.0,
            text_min_rub: 0.0,
            dup_window: 120.0,
        }
    }
}

/// Счётчики: пропущено и отказы по причинам.
pub type Stats = IndexMap<&'static str, u64>;

#[derive(Debug)]
pub struct AntiSpam {
    p: Params,
    /// Зритель → моменты его воздействий за минуту.
    by_viewer: IndexMap<String, Vec<f64>>,
    all: Vec<f64>,
    /// Зритель и текст → когда показан.
    texts: IndexMap<(String, String), f64>,
    stats: Stats,
}

/// Зритель или текст без учёта регистра, ё и лишних пробелов.
fn fold(s: &str) -> String {
    collapse_spaces(&s.to_lowercase().replace('ё', "е"))
}

fn remember<K: std::hash::Hash + Eq, V>(map: &mut IndexMap<K, V>, key: K, value: V) {
    map.shift_remove(&key);
    map.insert(key, value);
    if map.len() > KEEP {
        map.shift_remove_index(0);
    }
}

impl AntiSpam {
    pub fn new(p: Params) -> Self {
        let reasons = [
            "allowed",
            "below_min",
            "queue_full",
            "rate_viewer",
            "rate_global",
            "text_below_min",
            "duplicate_text",
        ];
        Self {
            p,
            by_viewer: IndexMap::new(),
            all: Vec::new(),
            texts: IndexMap::new(),
            stats: reasons.into_iter().map(|r| (r, 0)).collect(),
        }
    }

    pub fn stats(&self) -> &Stats {
        &self.stats
    }

    fn count<T>(&mut self, reason: &'static str, result: T) -> T {
        *self.stats.entry(reason).or_default() += 1;
        result
    }

    /// Можно ли донату запустить воздействие в игре; разрешение занимает место в окнах. `queue` — живых заказов.
    pub fn gameplay(
        &mut self,
        viewer: &str,
        value: f64,
        t: f64,
        queue: usize,
    ) -> Result<(), &'static str> {
        let refused = self.refuse(viewer, value, t, queue);
        self.count(refused.unwrap_or("allowed"), refused.map_or(Ok(()), Err))
    }

    fn refuse(&mut self, viewer: &str, value: f64, t: f64, queue: usize) -> Option<&'static str> {
        if value < self.p.min_rub {
            return Some("below_min");
        }
        if queue >= self.p.queue_max {
            return Some("queue_full");
        }
        let key = fold(viewer);
        let mut mine = self.by_viewer.get(&key).cloned().unwrap_or_default();
        mine.retain(|x| t - x < WINDOW);
        if mine.len() >= self.p.per_viewer_per_min {
            return Some("rate_viewer");
        }
        self.all.retain(|x| t - x < WINDOW);
        if self.all.len() >= self.p.per_min {
            return Some("rate_global");
        }
        mine.push(t);
        remember(&mut self.by_viewer, key, mine);
        self.all.push(t);
        None
    }

    /// Показывать ли текст доната на оверлее; Err — почему нет.
    pub fn message(
        &mut self,
        viewer: &str,
        text: &str,
        value: f64,
        t: f64,
    ) -> Result<(), &'static str> {
        if value < self.p.text_min_rub {
            return self.count("text_below_min", Err("text_below_min"));
        }
        let key = (fold(viewer), fold(text));
        if self
            .texts
            .get(&key)
            .is_some_and(|at| t - at < self.p.dup_window)
        {
            return self.count("duplicate_text", Err("duplicate_text"));
        }
        remember(&mut self.texts, key, t);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_are_per_viewer_and_global() {
        let mut a = AntiSpam::new(Params {
            per_min: 4,
            min_rub: 10.0,
            ..Params::default()
        });
        assert_eq!(a.gameplay("Вася", 5.0, 0.0, 0), Err("below_min"));
        assert_eq!(a.gameplay("Вася", 50.0, 0.0, 12), Err("queue_full"));
        for name in ["Вася", "вася", " ВАСЯ "] {
            assert_eq!(a.gameplay(name, 50.0, 1.0, 0), Ok(()));
        }
        assert_eq!(a.gameplay("Вася", 50.0, 60.0, 0), Err("rate_viewer"));
        assert_eq!(a.gameplay("Петя", 50.0, 2.0, 0), Ok(()));
        assert_eq!(a.gameplay("Оля", 50.0, 3.0, 0), Err("rate_global"));
        assert_eq!(a.gameplay("Вася", 50.0, 61.0, 0), Ok(()));
        assert_eq!(a.stats()["allowed"], 5);
    }

    #[test]
    fn the_same_text_is_shown_once_per_window() {
        let mut a = AntiSpam::new(Params::default());
        assert_eq!(a.message("Вася", "Привет  всём", 1.0, 0.0), Ok(()));
        assert_eq!(
            a.message("вася", "привет всем", 1.0, 119.0),
            Err("duplicate_text")
        );
        assert_eq!(a.message("вася", "привет всем", 1.0, 120.0), Ok(()));
    }
}
