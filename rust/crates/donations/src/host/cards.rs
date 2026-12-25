//! Что очередь донатов говорит оверлею: donation.event (ровно раз на донат), donation.text и chaos.event.

use super::{Donation, DonationHost, Payment, Task, TextState, RESTART, RESTART_UNCONFIRMED};
use crate::director::{Args, DonationEvent, EntryState, OrderEvent, Status};
use crate::moment::{Gate, Moment};
use maincraft_bridge::json::num;
use serde_json::{json, Map, Value};

/// Последних донатов в сводке.
const RECENT: usize = 20;
const TRIBUTE: &str = "поддержка стрима";

/// Чем дополнить событие режиссёра о донате.
#[derive(Debug)]
pub(super) struct Card {
    pub viewer: String,
    pub message: String,
    pub text: TextState,
}

impl DonationHost {
    /// Донат, который остался только на оверлее.
    pub(super) fn publish_overlay_card(&mut self, d: &Donation, reason: &str, at: &Moment) {
        let title = match reason {
            "clean_mode" => format!("{TRIBUTE} · {}", Gate::CleanMode.title()),
            RESTART => format!("{TRIBUTE} · перезапуск сервиса"),
            RESTART_UNCONFIRMED => {
                format!("{TRIBUTE} · перезапуск: исполнение не подтверждено")
            }
            _ => TRIBUTE.into(),
        };
        let card = json!({
            "id": d.key,
            "viewer": d.viewer,
            "amount": num(d.ev.amount),
            "currency": d.ev.currency,
            "value": num(d.ev.value),
            "title": title,
            "effect": null,
            "message": d.message(),
            "textState": d.text,
            "status": "overlay_only",
            "reason": reason,
            "source": d.ev.source,
            "type": d.ev.kind,
        });
        self.publish_donation(card, at);
    }

    /// Текст доната вышел в эфир позже карточки.
    pub(super) fn publish_text(&mut self, id: &str, p: &Payment, text: &str, say: &str, by: &str) {
        self.stats.published.text += 1;
        let d = json!({
            "id": id,
            "viewer": p.viewer,
            "amount": num(p.amount),
            "currency": p.currency,
            "message": text,
            "tts": say,
            "by": by,
        });
        self.tasks.push(Task::Publish {
            t: "donation.text",
            d,
        });
    }

    pub(super) fn publish_card(&mut self, e: DonationEvent, at: &Moment) {
        let card = self.cards.remove(&e.key).unwrap_or(Card {
            viewer: e.viewer,
            message: String::new(),
            text: TextState::None,
        });
        let title = match (e.state, e.effect.map(|x| x.spec().title)) {
            (EntryState::Pooled, Some(title)) => format!("в копилку: {title}"),
            (_, Some(title)) if e.chosen => format!("{title} (выбор режиссёра)"),
            (_, Some(title)) => title.into(),
            (_, None) => TRIBUTE.into(),
        };
        let d = json!({
            "id": e.key,
            "viewer": card.viewer,
            "amount": num(e.amount),
            "currency": e.currency,
            "value": num(e.value),
            "title": title,
            "effect": e.effect.map(|x| x.id()),
            "message": card.message,
            "textState": card.text,
            "status": e.state,
            "price": e.price.map(num),
            "chosenBy": e.chosen.then_some("director"),
            "source": e.source,
            "type": e.kind,
        });
        self.publish_donation(d, at);
    }

    /// donation.event — ровно раз на донат.
    fn publish_donation(&mut self, d: Value, at: &Moment) {
        self.stats.published.donation += 1;
        let short = |k: &str| (k.to_string(), d[k].clone());
        let mut row: Map<String, Value> = [
            "id", "viewer", "amount", "currency", "value", "status", "effect", "reason", "source",
        ]
        .map(short)
        .into_iter()
        .collect();
        row.insert("at".into(), at.now.into());
        self.recent.push_back(row.into());
        if self.recent.len() > RECENT {
            self.recent.pop_front();
        }
        self.tasks.push(Task::Publish {
            t: "donation.event",
            d,
        });
    }

    pub(super) fn publish_order(&mut self, e: &OrderEvent, shown: &Value) {
        let mut d = json!({
            "id": format!("{}-{}", self.tag, e.id),
            "source": "donation",
            "effect": e.effect.id(),
            "status": e.status,
            "viewer": e.donor,
            "donors": e.donors,
            "amount": num(e.value),
            "title": e.effect.spec().title,
            "danger": e.effect.spec().danger,
            "reason": e.reason,
            "origin": e.origin,
        });
        if let Some((text, in_sec)) = &e.warning {
            d["inSec"] = num(*in_sec);
            if !text.is_empty() {
                d["text"] = text.as_str().into();
            }
        }
        if let Some(from) = e.from {
            d["from"] = from.id().into();
        }
        if e.status == Status::Executed {
            self.add_result(&mut d, e, shown);
        }
        if matches!(e.status, Status::Executed | Status::Cancelled) {
            self.attempts.remove(&e.id);
        }
        self.stats.published.chaos += 1;
        self.stats.cancelled += u64::from(e.status == Status::Cancelled);
        self.tasks.push(Task::Publish {
            t: "chaos.event",
            d,
        });
    }

    /// Что вышло на самом деле.
    fn add_result(&self, d: &mut Value, e: &OrderEvent, shown: &Value) {
        d["target"] = json!(e.target);
        for k in ["kind", "archetype", "text", "spawned"] {
            if let Some(v) = shown.get(k).filter(|v| !v.is_null()) {
                d[k] = v.clone();
            }
        }
        match &e.args {
            Some(Args::InventoryCurse(curse)) => d["variant"] = curse.id().into(),
            // насмешке не нашлось моба в игре: она звучит только на оверлее
            Some(Args::Taunt {
                text: Some(text), ..
            }) if d.get("text").is_none() && e.target.as_deref() == Some("overlay") => {
                if let Some(text) = self.world_line(text) {
                    d["text"] = text.into();
                }
            }
            _ => {}
        }
    }
}
