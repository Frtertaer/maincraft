//! Токены моста и API: HMAC-SHA256, как `modules/bridge/src/token.js` и `Tokens.java` плагина.
//!
//! Формат: base64url(JSON {role, exp[, sub]}) + "." + base64url(HMAC-SHA256(secret, первая часть)). Подписывается
//! сама строка base64url, поэтому каноническая форма JSON не нужна: токен, выпущенный Node, проверяет Rust, и наоборот.

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

use crate::protocol::{Role, LIMITS};

pub const MIN_SECRET_BYTES: usize = 32;
const SKEW_SEC: i64 = 60;

type HmacSha256 = Hmac<Sha256>;

fn sign(secret: &str, payload: &str) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(payload.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Claims {
    pub role: Role,
    pub exp: i64,
    pub sub: Option<String>,
}

/// Роль из токена моста без проверки подписи (её проверяет плагин), как tokenRole в upstream.js.
pub fn token_role(token: &str) -> Option<Role> {
    let payload = token.split('.').next()?;
    let raw = B64.decode(payload.trim_end_matches('=')).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    Role::parse(v.get("role")?.as_str()?)
}

pub fn secret_ok(s: &str) -> bool {
    s.len() >= MIN_SECRET_BYTES
}

/// Выпуск токена. Ошибка — текст для человека.
pub fn issue_token(
    secret: &str,
    role: Role,
    exp: i64,
    sub: Option<&str>,
    now_sec: i64,
) -> Result<String, String> {
    if !secret_ok(secret) {
        return Err(format!(
            "секрет должен быть строкой от {MIN_SECRET_BYTES} байт"
        ));
    }
    if exp <= now_sec {
        return Err("exp должен быть целым и в будущем".into());
    }
    if exp - now_sec > LIMITS.token_max_ttl_sec {
        return Err("срок токена больше 24 ч".into());
    }
    let mut claims = serde_json::Map::new();
    claims.insert("role".into(), role.as_str().into());
    claims.insert("exp".into(), exp.into());
    if let Some(s) = sub {
        claims.insert("sub".into(), s.into());
    }
    let payload = B64.encode(serde_json::Value::Object(claims).to_string());
    let sig = B64.encode(sign(secret, &payload));
    Ok(format!("{payload}.{sig}"))
}

fn b64url_chars(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

/// Проверка: Ok(claims) или Err(reason): malformed, bad_signature, expired, too_long, bad_role.
pub fn verify_token(secret: &str, token: &str, now_sec: i64) -> Result<Claims, &'static str> {
    if token.len() > 1024 {
        return Err("malformed");
    }
    let dot = match token.find('.') {
        Some(d) if d > 0 && Some(d) == token.rfind('.') => d,
        _ => return Err("malformed"),
    };
    let payload = &token[..dot];
    let sig = &token[dot + 1..];
    if !b64url_chars(payload) || !b64url_chars(sig) {
        return Err("malformed");
    }
    let want = sign(secret, payload);
    // как Buffer.from(…, "base64url") в Node: «=» в конце и хвостовые биты не мешают
    let got =
        match base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(sig.trim_end_matches('=')) {
            Ok(g) => g,
            Err(_) => lenient_decode(sig),
        };
    if got.len() != want.len() || !bool::from(subtle::ConstantTimeEq::ct_eq(&got[..], &want[..])) {
        return Err("bad_signature");
    }
    let raw = B64
        .decode(payload)
        .unwrap_or_else(|_| lenient_decode(payload));
    let claims: serde_json::Value = match serde_json::from_slice(&raw) {
        Ok(v) => v,
        Err(_) => return Err("malformed"),
    };
    let obj = match claims.as_object() {
        Some(o) => o,
        None => return Err("malformed"),
    };
    let exp = match obj.get("exp").and_then(|e| e.as_f64()) {
        Some(e) if e.fract() == 0.0 && e.is_finite() => e as i64,
        _ => return Err("malformed"),
    };
    let role = match obj
        .get("role")
        .and_then(|r| r.as_str())
        .and_then(Role::parse)
    {
        Some(r) => r,
        None => return Err("bad_role"),
    };
    if exp <= now_sec {
        return Err("expired");
    }
    if exp - now_sec > LIMITS.token_max_ttl_sec + SKEW_SEC {
        return Err("too_long");
    }
    let sub = match obj.get("sub") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        Some(other) => Some(other.to_string()),
    };
    Ok(Claims { role, exp, sub })
}

/// base64url с «неправильными» хвостовыми битами (Node такие принимает).
fn lenient_decode(s: &str) -> Vec<u8> {
    let cfg = base64::engine::GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent);
    let eng = base64::engine::GeneralPurpose::new(&base64::alphabet::URL_SAFE, cfg);
    eng.decode(s).unwrap_or_default()
}

/// Новый секрет: 48 случайных байт в base64url (как `bridge-token.mjs --gen-secret`).
pub fn gen_secret() -> String {
    use rand::RngCore;
    let mut b = [0u8; 48];
    rand::rngs::OsRng.fill_bytes(&mut b);
    B64.encode(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    const S: &str = "show-test-api-secret-0123456789-abcdefghijk";

    #[test]
    fn roundtrip_and_reasons() {
        let now = 1_800_000_000;
        let t = issue_token(S, Role::Overlay, now + 600, Some("obs"), now).unwrap();
        let c = verify_token(S, &t, now).unwrap();
        assert_eq!(c.role, Role::Overlay);
        assert_eq!(c.sub.as_deref(), Some("obs"));
        assert_eq!(verify_token(S, &t, now + 601), Err("expired"));
        assert_eq!(
            verify_token("other-secret-0123456789-0123456789-xx", &t, now),
            Err("bad_signature")
        );
        assert_eq!(verify_token(S, "abc", now), Err("malformed"));
        assert_eq!(verify_token(S, "a.b.c", now), Err("malformed"));
        assert!(issue_token(S, Role::App, now + 25 * 3600, None, now).is_err());
    }

    /// Токен, выпущенный Node (modules/bridge/src/token.js) тем же секретом: формат совпадает байт в байт.
    #[test]
    fn node_compatible_format() {
        let now = 1_800_000_000;
        let t = issue_token(S, Role::App, now + 600, Some("site-admin"), now).unwrap();
        let payload = t.split('.').next().unwrap();
        let json = String::from_utf8(B64.decode(payload).unwrap()).unwrap();
        assert_eq!(
            json,
            format!(
                "{{\"role\":\"app\",\"exp\":{},\"sub\":\"site-admin\"}}",
                now + 600
            )
        );
    }
}
