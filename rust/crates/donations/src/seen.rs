//! Память ключей `source:id`: повтор доставки (переподключение, повтор вебхука) проводится один раз.

use std::collections::{HashSet, VecDeque};

const KEEP: usize = 100_000;

#[derive(Debug, Default)]
pub struct Seen {
    keys: HashSet<String>,
    /// Порядок прихода: сверх [`KEEP`] забываются самые старые.
    order: VecDeque<String>,
}

impl Seen {
    /// Запомнить ключ. false — он уже был.
    pub fn insert(&mut self, key: &str) -> bool {
        if !self.keys.insert(key.to_string()) {
            return false;
        }
        self.order.push_back(key.to_string());
        if self.order.len() > KEEP {
            if let Some(old) = self.order.pop_front() {
                self.keys.remove(&old);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeats_are_refused_and_the_oldest_keys_are_forgotten() {
        let mut s = Seen::default();
        for i in 0..KEEP + 10 {
            assert!(s.insert(&format!("webhook:{i}")));
        }
        assert!(!s.insert(&format!("webhook:{KEEP}")));
        assert!(s.insert("webhook:5"), "давно забытый");
    }
}
