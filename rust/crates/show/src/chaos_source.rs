//! Источник воздействия (поле source у control.chaos) — кто его заказал: от него зависит, применит ли плагин флаги
//! донатов (командой владельца он считает только app, site и director, остальное — зрители). Сервис источник не
//! придумывает: пустой, незнакомый или иначе написанный — отказ `bad_source`, а не «site» по умолчанию.

use maincraft_bridge::json::num;
use serde_json::{Map, Value};

/// Команды владельца.
pub const OWNER: [&str; 3] = ["app", "site", "director"];
/// Воздействия от зрителей.
pub const VIEWER: [&str; 3] = ["donation", "chat", "vote"];

fn is_source(s: &str) -> bool {
    OWNER.contains(&s) || VIEWER.contains(&s)
}

/// control.chaos снизу → наверх: только поля протокола. None — источник не из списка.
pub fn for_upstream(d: &Value) -> Option<Value> {
    let source = d.get("source")?.as_str().filter(|s| is_source(s))?;
    let mut out = Map::new();
    if let Some(effect) = d.get("effect") {
        out.insert("effect".into(), effect.clone());
    }
    let params = d.get("params").filter(|p| p.is_object());
    out.insert(
        "params".into(),
        params.cloned().unwrap_or_else(|| Map::new().into()),
    );
    out.insert("source".into(), source.into());
    if let Some(amount) = d
        .get("amount")
        .and_then(Value::as_f64)
        .filter(|a| *a >= 0.0)
    {
        out.insert("amount".into(), num(amount));
    }
    Some(out.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn source_is_exact_and_extra_fields_are_dropped() {
        for bad in [
            json!({"effect": "taunt"}),
            json!({"effect": "taunt", "source": ""}),
            json!({"effect": "taunt", "source": "Donation"}),
            json!({"effect": "taunt", "source": 5}),
        ] {
            assert_eq!(for_upstream(&bad), None);
        }
        let d = json!({"effect": "taunt", "source": "site", "amount": 150, "params": {"a": 1}, "requestId": "r", "x": 2});
        assert_eq!(
            for_upstream(&d),
            Some(json!({"effect": "taunt", "params": {"a": 1}, "source": "site", "amount": 150}))
        );
        let odd = json!({"source": "chat", "params": [1], "amount": -5});
        assert_eq!(
            for_upstream(&odd),
            Some(json!({"params": {}, "source": "chat"}))
        );
    }
}
