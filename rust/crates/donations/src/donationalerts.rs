//! Разбор оповещений DonationAlerts (порт `modules/chaos-director/src/adapters/donationalerts.js`): донат приходит
//! объектом в обёртке Centrifugo. Сеть — у сервиса.

use crate::event::{clean_message, clean_name, Kind, Rates, Source, ViewerEvent};
use crate::webhook::utc_ms;
use maincraft_bridge::json::{to_js_string, to_number, truthy};
use serde_json::Value;

/// Сообщение DonationAlerts → донат; None — служебное сообщение или не донат.
pub fn parse(msg: &Value, now: f64, rates: &Rates) -> Option<ViewerEvent> {
    let d = msg
        .pointer("/result/data/data")
        .or_else(|| msg.pointer("/data/data"))
        .unwrap_or(msg);
    let field = |k: &str| d.get(k).filter(|v| !v.is_null());
    let (id, amount) = (to_js_string(field("id")?), to_number(field("amount")?));
    if field("name").is_some_and(|n| truthy(n) && n != "donation" && n != "Donations") {
        return None;
    }
    if id.is_empty() || !amount.is_finite() || amount < 0.0 {
        return None;
    }
    let text = |k: &str| field(k).map(to_js_string).unwrap_or_default();
    let currency = text("currency").to_uppercase();
    Some(ViewerEvent {
        id,
        source: Source::DonationAlerts,
        kind: Kind::Donation,
        user: clean_name(&text("username")),
        amount,
        value: rates.value_of(amount, &currency),
        currency,
        message: if text("message_type") == "audio" {
            String::new()
        } else {
            clean_message(&text("message"))
        },
        ts: utc_ms(&text("created_at")).unwrap_or(now),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn donation_is_read_from_the_centrifugo_wrapper() {
        let donation = json!({"id": 30530030, "name": "donation", "username": "Ivan", "message_type": "text", "message": "!страх",
            "amount": 500, "currency": "RUB", "is_shown": 0, "created_at": "2019-09-29 09:00:00", "shown_at": null});
        let msg = json!({"result": {"channel": "$alerts:donation_1", "data": {"seq": 7, "data": donation}}});
        let e = parse(&msg, 5.0, &Rates::default()).unwrap();
        assert_eq!(
            (e.key().as_str(), e.value, e.ts),
            ("donationalerts:30530030", 500.0, 1_569_747_600_000.0)
        );
        assert_eq!(
            parse(
                &json!({"id": 1, "result": {"client": "x"}}),
                5.0,
                &Rates::default()
            ),
            None
        );
        assert_eq!(
            parse(
                &json!({"id": 1, "amount": 5, "name": "poll"}),
                5.0,
                &Rates::default()
            ),
            None
        );
    }
}
