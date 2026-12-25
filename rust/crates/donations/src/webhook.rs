//! Вебхук донатов (порт `modules/donations/src/webhook.js`): подпись HMAC-SHA256 и разбор тела. HTTP — у сервиса.
//!
//! Подпись — заголовок `X-Maincraft-Signature: t=<unix-секунды>,v1=<hex>`, где hex = HMAC-SHA256(секрет, `t.тело`) по
//! байтам тела как они пришли. Время отсекает повтор старого запроса, повтор свежего — дедупликация по ключу доната.
//! Подписей v1 может быть несколько (смена секрета без простоя): подходит любая.
//!
//! Тело — донат или пачка `{"events": [...]}`; поля доната описаны в `docs/WEB_API.md`. Ценность в рублях считает
//! сервис: поле value из тела не принимается, иначе отправитель сам назначит цену.

use crate::event::{clean_message, clean_name, Kind, Rates, Source, ViewerEvent};
use hmac::{Hmac, KeyInit, Mac};
use maincraft_bridge::json::{as_integer, string_to_number, to_js_string, to_number};
use maincraft_moderation::text::head;
use maincraft_moderation::uni::is_space;
use serde::Serialize;
use serde_json::Value;
use sha2::Sha256;

pub const SIGNATURE_HEADER: &str = "x-maincraft-signature";
/// Насколько время подписи может расходиться с часами сервиса, с.
pub const TOLERANCE_SEC: i64 = 300;
pub const MAX_BATCH: usize = 20;
pub const MAX_AMOUNT: f64 = 10_000_000.0;

/// Откуда вебхук: чем помечать донат.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Preset {
    #[default]
    Generic,
    /// У Boosty нет публичного API: донат присылает посредник владельца в том же формате.
    Boosty,
    Emulator,
}

impl Preset {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "generic" => Some(Preset::Generic),
            "boosty" => Some(Preset::Boosty),
            "emulator" => Some(Preset::Emulator),
            _ => None,
        }
    }

    const fn source(self) -> Source {
        match self {
            Preset::Generic => Source::Webhook,
            Preset::Boosty => Source::Boosty,
            Preset::Emulator => Source::Sim,
        }
    }
}

fn mac(secret: &str, ts: u64, body: &[u8]) -> Hmac<Sha256> {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC принимает ключ любой длины");
    mac.update(format!("{ts}.").as_bytes());
    mac.update(body);
    mac
}

/// Значение заголовка подписи.
pub fn sign(secret: &str, body: &[u8], ts: u64) -> String {
    let hex: String = mac(secret, ts, body)
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("t={ts},v1={hex}")
}

fn hex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0; 32];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

/// Проверить подпись; Err — причина отказа: `no_signature`, `bad_signature`, `stale`.
pub fn verify(
    secret: &str,
    header: Option<&str>,
    body: &[u8],
    now_sec: i64,
) -> Result<(), &'static str> {
    let header = header
        .filter(|h| !h.chars().all(is_space))
        .ok_or("no_signature")?;
    let mut ts: Option<u64> = None;
    let mut signatures = Vec::new();
    for (k, v) in header.split(',').filter_map(|part| part.split_once('=')) {
        let v = v.trim_matches(is_space);
        match k.trim_matches(is_space) {
            "t" if (1..=12).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit()) => {
                ts = v.parse().ok()
            }
            "v1" => signatures.extend(hex32(v)),
            _ => {}
        }
    }
    let ts = ts
        .filter(|_| !signatures.is_empty())
        .ok_or("bad_signature")?;
    if (now_sec - ts as i64).abs() > TOLERANCE_SEC {
        return Err("stale");
    }
    let good = mac(secret, ts, body);
    let matches = signatures
        .iter()
        .any(|s| good.clone().verify_slice(s).is_ok());
    matches.then_some(()).ok_or("bad_signature")
}

/// «2026-12-25 10:00:00», «2026-12-25T10:00:00.5Z», «…+03:00» → мс Unix. Без пояса — UTC, как пишет DonationAlerts.
pub fn utc_ms(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    let num = |from: usize, len: usize| -> Option<i64> {
        let part = b.get(from..from + len)?;
        part.iter()
            .all(u8::is_ascii_digit)
            .then(|| part.iter().fold(0, |n, d| n * 10 + i64::from(d - b'0')))
    };
    let at = |i: usize, want: &[u8]| b.get(i).is_some_and(|c| want.contains(c));
    if !(at(4, b"-") && at(7, b"-") && at(10, b" T") && at(13, b":") && at(16, b":")) {
        return None;
    }
    let (y, mo, d) = (num(0, 4)?, num(5, 2)?, num(8, 2)?);
    let (h, mi, sec) = (num(11, 2)?, num(14, 2)?, num(17, 2)?);
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let month_days = match mo {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if y < 1970 || !(1..=month_days).contains(&d) || h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    let mut rest = &s[19..];
    let mut ms = 0.0;
    if let Some(tail) = rest.strip_prefix('.') {
        let n = tail.bytes().take_while(u8::is_ascii_digit).count();
        ms = (tail.get(..n.min(3))?.parse::<f64>().ok()? * [0.0, 100.0, 10.0, 1.0][n.min(3)])
            .floor();
        rest = &tail[n..];
    }
    let zone = match rest.as_bytes() {
        [] | [b'Z'] => 0,
        [sign @ (b'+' | b'-'), ..] => {
            let start = s.len() - rest.len() + 1;
            let colon = usize::from(at(start + 2, b":"));
            if s.len() != start + 4 + colon {
                return None;
            }
            let minutes = num(start, 2)? * 60 + num(start + 2 + colon, 2)?;
            if *sign == b'+' {
                minutes
            } else {
                -minutes
            }
        }
        _ => return None,
    };
    // дни от 1970-01-01 (алгоритм civil_from_days Говарда Хиннанта)
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * ((mo + 9) % 12) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    let at = (((days * 24 + h) * 60 + mi - zone) * 60 + sec) as f64 * 1000.0 + ms;
    (at > 0.0).then_some(at)
}

fn user_of(e: &Value) -> &str {
    let names = [&e["user"], &e["username"], &e["name"], &e["user"]["name"]];
    names
        .into_iter()
        .filter_map(Value::as_str)
        .find(|s| !s.chars().all(is_space))
        .unwrap_or_default()
}

fn ts_of(e: &Value, now: f64) -> f64 {
    let ts = e.get("ts").filter(|v| !v.is_null()).map(to_number);
    ts.filter(|n| n.is_finite() && *n > 0.0)
        .or_else(|| utc_ms(e["created_at"].as_str()?))
        .unwrap_or(now)
}

/// Один донат из тела; Err — причина отказа.
pub fn parse_event(
    e: &Value,
    preset: Preset,
    now: f64,
    rates: &Rates,
) -> Result<ViewerEvent, &'static str> {
    if !e.is_object() {
        return Err("not_object");
    }
    let field = |k: &str| e.get(k).filter(|v| !v.is_null());
    let id = match field("id") {
        Some(Value::String(s)) => s.trim_matches(is_space).to_string(),
        Some(v)
            if v.is_number()
                && as_integer(v).is_some_and(|n| n.abs() < 9_007_199_254_740_992.0) =>
        {
            to_js_string(v)
        }
        _ => String::new(),
    };
    let id_ok = |b: u8| b.is_ascii_alphanumeric() || b"_.:-".contains(&b);
    if !(1..=80).contains(&id.len()) || !id.bytes().all(id_ok) {
        return Err("bad_id");
    }
    let kind = match field("type")
        .map(|v| to_js_string(v).to_lowercase())
        .as_deref()
    {
        None | Some("donation") => Kind::Donation,
        Some("sub" | "subscription") => Kind::Sub,
        Some(_) => return Err("bad_type"),
    };
    let amount = match field("amount") {
        Some(Value::String(s)) if !s.chars().all(is_space) => {
            string_to_number(&s.replacen(',', ".", 1))
        }
        Some(v @ Value::Number(_)) => to_number(v),
        _ => f64::NAN,
    };
    if !(amount > 0.0 && amount <= MAX_AMOUNT) {
        return Err("bad_amount");
    }
    let currency = field("currency")
        .filter(|v| *v != "")
        .map_or_else(|| "RUB".into(), |v| to_js_string(v).to_uppercase());
    if currency != "BITS"
        && !(currency.len() == 3 && currency.bytes().all(|b| b.is_ascii_uppercase()))
    {
        return Err("bad_currency");
    }
    Ok(ViewerEvent {
        id,
        source: preset.source(),
        kind,
        user: clean_name(user_of(e)),
        amount,
        value: rates.value_of(amount, &currency),
        currency,
        message: clean_message(head(e["message"].as_str().unwrap_or_default(), 1000)),
        ts: ts_of(e, now),
    })
}

/// Почему донат из пачки не принят.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Rejected {
    pub index: usize,
    pub reason: &'static str,
}

/// Тело вебхука → донаты и ошибки по номерам.
pub fn parse(
    payload: &Value,
    preset: Preset,
    now: f64,
    rates: &Rates,
) -> (Vec<ViewerEvent>, Vec<Rejected>) {
    let refuse = |reason| (Vec::new(), vec![Rejected { index: 0, reason }]);
    if !payload.is_object() {
        return refuse("not_object");
    }
    let one = [payload.clone()];
    let list = payload["events"].as_array().map_or(&one[..], Vec::as_slice);
    if list.is_empty() {
        return refuse("empty");
    }
    if list.len() > MAX_BATCH {
        return refuse("too_many");
    }
    let (mut events, mut errors) = (Vec::new(), Vec::new());
    for (index, e) in list.iter().enumerate() {
        match parse_event(e, preset, now, rates) {
            Ok(ev) => events.push(ev),
            Err(reason) => errors.push(Rejected { index, reason }),
        }
    }
    (events, errors)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn signature_is_bound_to_body_time_and_secret() {
        let secret = "s".repeat(40);
        let h = sign(&secret, b"{}", 1000);
        assert_eq!(verify(&secret, Some(&h), b"{}", 1299), Ok(()));
        assert_eq!(
            verify(
                &secret,
                Some(&format!("{h},v1={}", "0".repeat(64))),
                b"{}",
                1000
            ),
            Ok(())
        );
        assert_eq!(
            verify(&secret, Some(&h), b"{ }", 1000),
            Err("bad_signature")
        );
        assert_eq!(
            verify("другой", Some(&h), b"{}", 1000),
            Err("bad_signature")
        );
        assert_eq!(verify(&secret, Some(&h), b"{}", 1301), Err("stale"));
        assert_eq!(
            verify(&secret, Some("t=1000"), b"{}", 1000),
            Err("bad_signature")
        );
        assert_eq!(verify(&secret, None, b"{}", 1000), Err("no_signature"));
    }

    #[test]
    fn time_is_read_with_or_without_a_zone() {
        let noon = 1_798_200_000_000.0;
        for s in [
            "2026-12-25 12:00:00",
            "2026-12-25T12:00:00Z",
            "2026-12-25T15:00:00+03:00",
            "2026-12-25T07:30:00-0430",
        ] {
            assert_eq!(utc_ms(s), Some(noon), "{s}");
        }
        assert_eq!(utc_ms("2026-12-25T12:00:00.25Z"), Some(noon + 250.0));
        assert_eq!(utc_ms("1970-01-01 00:00:01"), Some(1000.0));
        assert_eq!(utc_ms("2024-02-29 00:00:01"), Some(1_709_164_801_000.0));
        for s in [
            "",
            "вчера",
            "2026-13-01 00:00:00",
            "2026-02-29 00:00:00",
            "1969-12-31 23:59:59",
            "2026-12-25",
            "2026-12-25 12:00:00 MSK",
        ] {
            assert_eq!(utc_ms(s), None, "{s}");
        }
    }

    #[test]
    fn body_is_one_donation_or_a_batch() {
        let rates = Rates::default();
        let (ok, bad) = parse(
            &json!({"id": 7, "amount": "1,5", "currency": "usd", "value": 1e9}),
            Preset::Boosty,
            9.0,
            &rates,
        );
        assert_eq!(
            (ok[0].key().as_str(), ok[0].value, ok[0].ts, bad.len()),
            ("boosty:7", 135.0, 9.0, 0)
        );
        let batch = json!({"events": [{"id": "a", "amount": 5}, {"id": "a b", "amount": 5}, {"id": "c", "amount": 0}, 5]});
        let (ok, bad) = parse(&batch, Preset::Generic, 9.0, &rates);
        assert_eq!(
            (ok.len(), bad.iter().map(|r| r.reason).collect::<Vec<_>>()),
            (1, vec!["bad_id", "bad_amount", "not_object"])
        );
        assert_eq!(
            parse(&json!({"events": []}), Preset::Generic, 9.0, &rates).1[0].reason,
            "empty"
        );
    }
}
