//! Донат в единой схеме (порт `modules/chaos-director/src/events.js`): дальше адаптеров идёт только [`ViewerEvent`].

use indexmap::IndexMap;
use maincraft_core::math::fixed;
use maincraft_moderation::text::{collapse_spaces, head};
use serde::{Deserialize, Serialize};

/// Откуда донат.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    DonationAlerts,
    Boosty,
    Webhook,
    Sim,
}

impl Source {
    pub const fn id(self) -> &'static str {
        match self {
            Source::DonationAlerts => "donationalerts",
            Source::Boosty => "boosty",
            Source::Webhook => "webhook",
            Source::Sim => "sim",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Donation,
    /// Подписка: платная, как донат.
    Sub,
}

/// Донат или подписка зрителя. Порядок полей — как в журнале донатов на диске.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViewerEvent {
    pub id: String,
    pub source: Source,
    #[serde(rename = "type")]
    pub kind: Kind,
    /// Имя, очищенное от управляющих символов и разметки; пустое — «Аноним».
    pub user: String,
    pub amount: f64,
    pub currency: String,
    /// Ценность в рублях: по ней сравниваются цены каталога.
    pub value: f64,
    pub message: String,
    /// Когда, мс Unix.
    pub ts: f64,
}

impl ViewerEvent {
    /// Ключ дедупликации.
    pub fn key(&self) -> String {
        format!("{}:{}", self.source.id(), self.id)
    }
}

/// Курсы к рублю: код валюты → рублей за единицу.
#[derive(Debug, Clone, PartialEq)]
pub struct Rates(IndexMap<String, f64>);

impl Default for Rates {
    fn default() -> Self {
        let list = [
            ("RUB", 1.0),
            ("USD", 90.0),
            ("EUR", 98.0),
            ("GBP", 114.0),
            ("UAH", 2.2),
            ("KZT", 0.18),
            ("BYN", 27.0),
            ("BITS", 0.9),
        ];
        Self(list.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

impl Rates {
    pub fn set(&mut self, currency: &str, rate: f64) {
        self.0.insert(currency.to_string(), rate);
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, f64)> {
        self.0.iter().map(|(code, rate)| (code.as_str(), *rate))
    }

    /// Ценность суммы в рублях; неизвестная валюта — 0: донат дойдёт, но ничего не купит.
    pub fn value_of(&self, amount: f64, currency: &str) -> f64 {
        if !amount.is_finite() || amount <= 0.0 {
            return 0.0;
        }
        self.0
            .get(&currency.to_uppercase())
            .map_or(0.0, |rate| fixed(amount * rate, 2))
    }
}

const MAX_NAME: usize = 32;
const MAX_MESSAGE: usize = 300;

/// Управляющие символы, направление письма и невидимые разделители.
fn is_control(c: char) -> bool {
    matches!(c, '\0'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{feff}')
}

/// Имя зрителя: без управляющих символов, угловых скобок и лишних пробелов.
pub fn clean_name(s: &str) -> String {
    let kept: String = s
        .chars()
        .filter(|c| !is_control(*c) && !matches!(c, '<' | '>' | '`'))
        .collect();
    let name = collapse_spaces(&kept);
    if name.is_empty() {
        return "Аноним".into();
    }
    head(&name, MAX_NAME).to_string()
}

/// Текст сообщения: без управляющих символов и угловых скобок.
pub fn clean_message(s: &str) -> String {
    let kept: String = s
        .chars()
        .filter(|c| !matches!(c, '<' | '>'))
        .map(|c| if is_control(c) { ' ' } else { c })
        .collect();
    head(&collapse_spaces(&kept), MAX_MESSAGE).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_messages_are_cleaned() {
        assert_eq!(clean_name(" <b>Вася\u{200b}\n </b> "), "bВася /b");
        assert_eq!(clean_name("\u{202e}\n"), "Аноним");
        assert_eq!(clean_message("раз\u{0}два <три>"), "раз два три");
        assert_eq!(clean_message(&"я".repeat(400)).chars().count(), 300);
    }

    #[test]
    fn value_is_in_roubles_by_the_owners_rates() {
        let mut r = Rates::default();
        assert_eq!(r.value_of(5.0, "usd"), 450.0);
        assert_eq!(
            (r.value_of(5.0, "XXX"), r.value_of(-1.0, "RUB")),
            (0.0, 0.0)
        );
        r.set("USD", 100.5);
        assert_eq!(
            r.value_of(1.01, "USD"),
            101.5,
            "1.01 × 100.5 в double чуть меньше 101.505 — как toFixed в JS"
        );
    }
}
