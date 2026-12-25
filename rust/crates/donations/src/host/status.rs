//! Сводка очереди донатов для `GET /state` и вид модератора: счётчики, сверка, очередь.

use super::{DonationHost, Via};
use crate::moment::{Gate, Moment};
use indexmap::IndexMap;
use maincraft_bridge::json::num;
use maincraft_core::math::fixed;
use maincraft_moderation::moderator::Millis;
use serde::Serialize;
use serde_json::{json, Map, Value};

/// Что работает рядом с очередью — для сводки.
#[derive(Debug, Default)]
pub struct Nearby {
    pub webhook: bool,
    pub emulator: bool,
    /// Соединение DonationAlerts; None — выключено.
    pub donationalerts: Option<Map<String, Value>>,
    /// Счётчики классификатора.
    pub classifier: Option<Value>,
    /// Файлы стоп-листа и журнала модерации.
    pub store: Value,
    /// Файл журнала донатов.
    pub ledger: Option<Map<String, Value>>,
}

pub(super) type Counts = IndexMap<String, u64>;

pub(super) fn bump(counts: &mut Counts, key: &str) {
    *counts.entry(key.to_string()).or_default() += 1;
}

#[derive(Debug, Default, Serialize)]
pub(super) struct Intake {
    pub accepted: usize,
    pub duplicates: usize,
    /// Всегда 0: негодное отсеивает разбор, до очереди доходит только [`ViewerEvent`].
    pub invalid: usize,
    pub rejected: Counts,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OverlayOnly {
    pub count: usize,
    pub value: f64,
    pub by_reason: Counts,
}

#[derive(Debug, Default, Serialize)]
pub(super) struct Recovery {
    pub found: usize,
    pub recovered: usize,
    pub restart: usize,
    pub restart_unconfirmed: usize,
}

#[derive(Debug, Default, Serialize)]
pub(super) struct Published {
    pub donation: u64,
    pub chaos: u64,
    pub text: u64,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Stats {
    pub received: usize,
    pub duplicates: usize,
    pub gameplay: u64,
    pub sent: u64,
    pub executed: u64,
    pub failed: Counts,
    pub cancelled: u64,
    pub hidden_text: Counts,
    pub waited_for_classifier: u64,
    pub waited_for_text: u64,
    pub notices: u64,
    pub published: Published,
    /// События плагина о наших командах: вниз вместо них идут свои.
    pub swallowed: u64,
}

impl DonationHost {
    /// Очередь с сырыми текстами (только для ролей operator и moderator), журнал решений и стоп-лист.
    pub fn moderation_view(&self, journal: usize, classifier: Option<Value>, now: Millis) -> Value {
        json!({
            "ok": true,
            "status": self.moderator.status(classifier),
            "queue": self.moderator.queue(now),
            "journal": self.moderator.journal_tail(journal).collect::<Vec<_>>(),
            "blocklist": self.moderator.blocklist(),
        })
    }

    /// Каждый принятый донат (и незакрытый с прошлого запуска) либо закрыт, либо в работе: у режиссёра, у классификатора
    /// или ждёт проведения после перезапуска. lost — донаты, которых нет нигде; обязан быть 0.
    pub(super) fn audit(&self) -> Value {
        let a = self.director.audit();
        let only = &self.overlay_only;
        let waiting = self.waiting.len() + self.recovering.len();
        let received = self.stats.received + self.recovery.found;
        let (closed, in_flight) = (a.closed + only.count, a.in_flight + waiting);
        let mut by_state: IndexMap<&str, usize> =
            a.by_state.iter().map(|(s, n)| (s.id(), *n)).collect();
        for (state, n) in [("overlay_only", only.count), ("waiting", waiting)] {
            if n > 0 {
                by_state.insert(state, n);
            }
        }
        json!({
            "received": received,
            "final": closed,
            "inFlight": in_flight,
            "lost": received as i64 - (closed + in_flight) as i64,
            "byState": by_state,
            "value": num(fixed(a.value + only.value, 2)),
        })
    }

    pub fn status(&self, at: &Moment, near: Nearby) -> Value {
        let with = |mut head: Map<String, Value>, rest: Value| {
            head.extend(rest.as_object().cloned().unwrap_or_default());
            Value::Object(head)
        };
        let enabled = |on: bool| Map::from_iter([("enabled".to_string(), Value::from(on))]);
        let intake = |via: Via| json!(self.intake[via as usize]);
        let queue: Vec<_> = self
            .director
            .queue()
            .into_iter()
            .map(|mut q| {
                q.id = format!("{}-{}", self.tag, q.id);
                q
            })
            .collect();
        let pool = |(e, value, price, n): (crate::Effect, f64, f64, usize)| {
            let pool = json!({"value": num(value), "price": num(price), "contributors": n});
            (e.id().to_string(), pool)
        };
        let moderation = json!({"waitingForClassifier": self.waiting.len(), "store": near.store});
        let moderation = match self.moderator.status(near.classifier) {
            Value::Object(status) => with(status, moderation),
            other => other,
        };
        let recovery = with(Map::new(), json!(self.recovery));
        let ledger = near.ledger.map(|status| {
            let mut recovery = recovery;
            recovery["waiting"] = self.recovering.len().into();
            with(status, json!({ "recovery": recovery }))
        });
        json!({
            "enabled": true,
            "triggerGameplay": self.trigger_gameplay,
            "showTextInWorld": self.show_text_in_world,
            "plugin": at.plugin_flags(),
            "gate": self.gate(at).map_or("open", Gate::id),
            "adapters": {
                "webhook": with(enabled(near.webhook), intake(Via::Webhook)),
                "boosty": with(enabled(near.webhook), intake(Via::Boosty)),
                "emulator": with(enabled(near.emulator), intake(Via::Emulator)),
                "donationalerts": match near.donationalerts {
                    Some(live) => with(live, intake(Via::DonationAlerts)),
                    None => enabled(false).into(),
                },
            },
            "queue": queue,
            "pools": self.director.pools().map(pool).collect::<Map<_, _>>(),
            "audit": self.audit(),
            "overlayOnly": self.overlay_only,
            "antispam": self.antispam.stats(),
            "moderation": moderation,
            "ledger": ledger.unwrap_or_else(|| json!({"file": false})),
            "stats": self.stats,
            "recent": self.recent,
        })
    }
}
