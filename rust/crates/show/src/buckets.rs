//! Лимиты запросов: ведро с жетонами на ключ.

use std::collections::HashMap;

#[derive(Debug)]
struct Bucket {
    tokens: f64,
    at: i64,
}

#[derive(Debug, Default)]
pub struct Buckets(HashMap<String, Bucket>);

impl Buckets {
    /// Взять жетон: per_sec в секунду, запас — burst.
    pub fn take(&mut self, key: &str, per_sec: f64, burst: f64, now: i64) -> bool {
        if !self.0.contains_key(key) {
            let full = Bucket {
                tokens: burst,
                at: now,
            };
            self.0.insert(key.to_string(), full);
        }
        let b = self.0.get_mut(key).expect("только что добавлено");
        b.tokens = burst.min(b.tokens + (now - b.at) as f64 / 1000.0 * per_sec);
        b.at = now;
        if b.tokens < 1.0 {
            return false;
        }
        b.tokens -= 1.0;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refills_and_keeps_keys_apart() {
        let mut b = Buckets::default();
        let mut take = |key: &str, now| b.take(key, 2.0, 2.0, now);
        assert!(take("a", 0) && take("a", 0) && !take("a", 0));
        assert!(take("b", 0));
        assert!(!take("a", 400) && take("a", 500) && !take("a", 500));
        assert!(take("a", 60_000) && take("a", 60_000) && !take("a", 60_000));
    }
}
