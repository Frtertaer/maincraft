//! Паритет Rust ↔ JS: модули на Rust получают те же входы, что и их двойники на JS, и печатают итог.
//! Сравнивают scripts/test/rust-parity*.test.mjs (входы и эталон — из модулей на JS).
//!
//!   maincraft-parity <режим>   — по строке JSON на вход, по строке JSON на выход
//!
//! Режимы:
//! - `numbers`   — ["<16 hex: биты f64>", …] → [String(x), …]
//! - `math`      — ["<функция Math>", ["<16 hex>", …], …] → ["<16 hex>", …] (см. math)
//! - `stringify` — любой JSON → JSON.stringify(JSON.parse(строка)) (или {"error":"bad_json"})
//! - `token`     — {"verify": {secret, token, now, longTtlSec, revoked}} | {"issue": {secret, claims, now, maxTtlSec}}
//! - `hub`       — {"ops": [...]} → {"out": [[событие, …] на каждую операцию]} (сценарий хаба, см. hub_trace)
//! - `texts`, `scan`, `spans`, `moderator` — фильтр текстов зрителей (см. moderation)
//! - `scan-time` — ["текст", …] → [нс на разбор, …]: замер для scripts/rust-parity/scan-bench.mjs
//! - `rng`, `intake`, `antispam`, `director` — генератор случайных чисел и донаты (см. donations)
//! - `host` — сценарий очереди донатов целиком (см. host)
//! - `dotenv`, `config` — файл .env и настройки show-сервиса (см. show)
//! - `files` — журнал донатов, стоп-лист и журнал модерации на диске (см. files)
//! - `arena`, `episode`, `fight` — арена, бой с Варденом по записанным действиям и бой, который ведёт тактика (см. warden)
//! - `live` — живое соединение DonationAlerts: одна строка на вход, событие на строку, пока не остановят (см. live)

mod donations;
mod files;
mod host;
mod hub_trace;
mod live;
mod moderation;
mod show;
mod warden;

use maincraft_bridge::json;
use maincraft_bridge::token::{issue_token, verify_token, Claims, VerifyOptions};
use maincraft_core::math;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let stdin = io::stdin();
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = line.expect("stdin");
        if line.trim().is_empty() {
            continue;
        }
        let reply = match mode.as_str() {
            "numbers" => numbers(&line),
            "math" => math_calls(&line),
            "stringify" => stringify(&line),
            "token" => token(&line),
            "hub" => hub_trace::run(&line),
            "texts" => moderation::texts(&line),
            "scan" => moderation::scan(&line),
            "scan-time" => moderation::scan_time(&line),
            "spans" => moderation::spans(&line),
            "moderator" => moderation::moderator(&line),
            "rng" => donations::rng(&line),
            "intake" => donations::intake(&line),
            "antispam" => donations::antispam(&line),
            "director" => donations::director(&line),
            "host" => host::run(&line),
            "dotenv" => show::dotenv(&line),
            "config" => show::config(&line),
            "files" => files::run(&line),
            "arena" => warden::arena(&line),
            "episode" => warden::episode(&line),
            "fight" => warden::fight(&line),
            "live" => live::run(&line),
            other => {
                eprintln!("неизвестный режим {other:?}, список — в начале main.rs");
                std::process::exit(2);
            }
        };
        writeln!(out, "{reply}").expect("stdout");
        out.flush().expect("stdout");
    }
}

fn numbers(line: &str) -> String {
    let v: Vec<String> = serde_json::from_str(line).expect("массив строк");
    let out: Vec<String> = v
        .iter()
        .map(|h| json::number(f64::from_bits(u64::from_str_radix(h, 16).expect("16 hex"))))
        .collect();
    json::to_string(&out)
}

/// Имя функции и списки аргументов → результаты битами; любой NaN — «NaN».
fn math_calls(line: &str) -> String {
    let (name, args): (String, Vec<Vec<String>>) =
        serde_json::from_str(line).expect("[имя, аргументы]");
    let f: fn(&[f64]) -> f64 = match name.as_str() {
        "sin" => |x| math::sin(x[0]),
        "cos" => |x| math::cos(x[0]),
        "atan" => |x| math::atan(x[0]),
        "atan2" => |x| math::atan2(x[0], x[1]),
        "exp" => |x| math::exp(x[0]),
        "square" => |x| x[0] * x[0],
        "hypot2" => |x| math::hypot([x[0], x[1]]),
        "hypot3" => |x| math::hypot([x[0], x[1], x[2]]),
        "round" => |x| math::round(x[0]),
        "min" => |x| math::min(x[0], x[1]),
        "max" => |x| math::max(x[0], x[1]),
        other => panic!("нет функции {other}"),
    };
    let float = |h: &String| f64::from_bits(u64::from_str_radix(h, 16).expect("16 hex"));
    let out: Vec<String> = args
        .iter()
        .map(|x| f(&x.iter().map(float).collect::<Vec<_>>()))
        .map(|y| {
            if y.is_nan() {
                "NaN".into()
            } else {
                format!("{:016x}", y.to_bits())
            }
        })
        .collect();
    json::to_string(&out)
}

fn stringify(line: &str) -> String {
    match json::parse(line) {
        Ok(v) => json::to_string(&v),
        Err(_) => json::to_string(&json!({"error": "bad_json"})),
    }
}

fn token(line: &str) -> String {
    let v: Value = serde_json::from_str(line).expect("JSON");
    if let Some(q) = v.get("verify") {
        let secret = q["secret"].as_str().expect("secret");
        let revoked: Vec<String> = q["revoked"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let is_revoked = |j: &str| revoked.iter().any(|r| r == j);
        let o = VerifyOptions {
            long_ttl_sec: q["longTtlSec"].as_i64().unwrap_or(0),
            revoked: Some(&is_revoked),
        };
        let r = verify_token(secret, q.get("token"), q["now"].as_i64().expect("now"), &o);
        let out = match r {
            Ok(a) => {
                json!({"ok": true, "role": a.role, "exp": json::num(a.exp), "sub": a.sub, "jti": a.jti})
            }
            Err(reason) => json!({"ok": false, "reason": reason}),
        };
        return json::to_string(&out);
    }
    let q = &v["issue"];
    let c = &q["claims"];
    let claims = Claims {
        role: c["role"].as_str().unwrap_or("").into(),
        exp: c["exp"].as_i64().expect("exp"),
        sub: c.get("sub").and_then(|s| s.as_str()).map(String::from),
        jti: c.get("jti").and_then(|s| s.as_str()).map(String::from),
    };
    match issue_token(
        q["secret"].as_str().unwrap_or(""),
        &claims,
        q["now"].as_i64().expect("now"),
        q.get("maxTtlSec").and_then(Value::as_i64),
    ) {
        Ok(t) => json::to_string(&json!({"ok": true, "token": t})),
        Err(e) => json::to_string(&json!({"ok": false, "error": e.0})),
    }
}
