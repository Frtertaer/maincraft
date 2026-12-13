//! Последние события сервиса для REST (/api/v1/events): кольцо с растущим id, как `events.js`.

use std::collections::{HashSet, VecDeque};

use serde_json::{json, Value};

pub struct EventLog {
    keep: usize,
    items: VecDeque<Value>,
    ids: VecDeque<u64>,
    types: VecDeque<String>,
    pub next_id: u64,
}

impl EventLog {
    pub fn new(keep: usize) -> EventLog {
        EventLog {
            keep,
            items: VecDeque::new(),
            ids: VecDeque::new(),
            types: VecDeque::new(),
            next_id: 1,
        }
    }

    pub fn push(&mut self, t: &str, d: Value, at: i64) {
        let id = self.next_id;
        self.next_id += 1;
        self.items
            .push_back(json!({ "id": id, "at": at, "t": t, "d": d }));
        self.ids.push_back(id);
        self.types.push_back(t.to_string());
        if self.items.len() > self.keep {
            self.items.pop_front();
            self.ids.pop_front();
            self.types.pop_front();
        }
    }

    pub fn last(&self) -> u64 {
        self.next_id - 1
    }

    pub fn since(&self, after: f64, limit: usize, types: Option<&HashSet<String>>) -> Value {
        let mut events = Vec::new();
        for i in 0..self.items.len() {
            if (self.ids[i] as f64) <= after {
                continue;
            }
            if let Some(ts) = types {
                if !ts.contains(&self.types[i]) {
                    continue;
                }
            }
            events.push(self.items[i].clone());
            if events.len() >= limit {
                break;
            }
        }
        json!({ "events": events, "last": self.last(), "oldest": self.ids.front().copied() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_and_cursor() {
        let mut l = EventLog::new(10);
        for i in 0..15 {
            l.push(if i % 2 == 0 { "a" } else { "b" }, json!({ "i": i }), i);
        }
        let r = l.since(0.0, 100, None);
        assert_eq!(r["oldest"], 6);
        assert_eq!(r["last"], 15);
        assert_eq!(r["events"].as_array().unwrap().len(), 10);
        let only: HashSet<String> = ["b".to_string()].into();
        let r = l.since(12.0, 100, Some(&only));
        assert_eq!(
            r["events"]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| e["id"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            vec![14]
        );
        assert_eq!(EventLog::new(10).since(0.0, 5, None)["oldest"], Value::Null);
    }
}
