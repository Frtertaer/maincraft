//! Последние события сервиса для `GET /api/v1/events`: кольцо с растущим id. Сайт спрашивает с `after=<последний id>` и
//! получает только новое; если after старше кольца, `oldest` показывает, что часть потеряна.

use maincraft_bridge::json::num;
use serde_json::{json, Value};
use std::collections::VecDeque;

struct Event {
    id: u64,
    t: String,
    json: Value,
}

pub struct EventLog {
    keep: usize,
    items: VecDeque<Event>,
    last: u64,
}

impl EventLog {
    pub fn new(keep: usize) -> Self {
        Self {
            keep,
            items: VecDeque::new(),
            last: 0,
        }
    }

    pub fn push(&mut self, t: &str, d: &Value, now: i64) {
        self.last += 1;
        let id = self.last;
        self.items.push_back(Event {
            id,
            t: t.to_string(),
            json: json!({"id": id, "at": now, "t": t, "d": d}),
        });
        if self.items.len() > self.keep {
            self.items.pop_front();
        }
    }

    pub fn last_id(&self) -> u64 {
        self.last
    }

    /// События с id больше after, не больше limit; types — только эти типы.
    pub fn since(&self, after: f64, limit: f64, types: Option<&[&str]>) -> Value {
        let mut events: Vec<&Value> = Vec::new();
        for e in &self.items {
            if (e.id as f64) <= after || types.is_some_and(|list| !list.contains(&e.t.as_str())) {
                continue;
            }
            events.push(&e.json);
            if events.len() as f64 >= limit {
                break;
            }
        }
        json!({
            "events": events,
            "last": self.last,
            "oldest": self.items.front().map(|e| num(e.id as f64)),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_keeps_ids_and_shows_the_loss() {
        let mut log = EventLog::new(3);
        assert_eq!(
            log.since(0.0, 100.0, None),
            json!({"events": [], "last": 0, "oldest": null})
        );
        for (i, t) in ["a", "b", "a", "b", "a"].iter().enumerate() {
            log.push(t, &json!({ "n": i }), 10);
        }
        let ids = |v: Value| -> Vec<u64> {
            v["events"]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| e["id"].as_u64().unwrap())
                .collect()
        };
        assert_eq!(ids(log.since(0.0, 100.0, None)), [3, 4, 5]);
        assert_eq!(ids(log.since(3.0, 1.0, None)), [4]);
        assert_eq!(ids(log.since(0.0, 100.0, Some(&["b"]))), [4]);
        let all = log.since(5.0, 100.0, None);
        assert_eq!((&all["last"], &all["oldest"]), (&json!(5), &json!(3)));
    }
}
