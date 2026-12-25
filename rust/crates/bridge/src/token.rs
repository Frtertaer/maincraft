//! Токены моста: HMAC-SHA256 общим секретом сервера — то же, что modules/bridge/src/token.js и
//! maincraft.bridge.protocol.Tokens в плагине.
//!
//! Формат: base64url(JSON {role, exp[, sub][, jti]}) + "." + base64url(HMAC-SHA256(secret, первая часть)).
//! Подписывается сама строка base64url, поэтому JSON не нужно приводить к канонической форме. exp — секунды Unix.
//! jti — необязательный номер токена (8–64 символа base64url): по нему токен отзывают. Дольше 24 ч живёт только
//! токен оверлея с jti и только там, где это разрешили (`long_ttl_sec`, show-сервис).

use crate::json;
use crate::protocol::{role, LIMITS};
use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Map, Value};
use sha2::Sha256;

pub const MIN_SECRET_BYTES: usize = 32;
/// Допуск расхождения часов при проверке «срок не больше 24 ч».
const SKEW_SEC: i64 = 60;
/// Роли, которым можно выпустить токен дольше 24 ч (с jti): только чтение для оверлея OBS.
pub const LONG_TOKEN_ROLES: [&str; 1] = ["overlay"];

/// jti: 8–64 символа A–Z, a–z, 0–9, _ и - (так его пишут в список отзыва).
pub fn is_token_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(b64url_char)
}

fn b64url_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

/// Ошибка выпуска токена (как RangeError в JS: секрет, роль, срок, jti).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenError(pub String);

impl std::fmt::Display for TokenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TokenError {}

pub fn check_secret(secret: &str) -> Result<(), TokenError> {
    if secret.len() < MIN_SECRET_BYTES {
        return Err(TokenError(format!(
            "секрет моста должен быть строкой от {MIN_SECRET_BYTES} байт"
        )));
    }
    Ok(())
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// base64url без выравнивания (как Buffer.toString("base64url") в Node).
pub fn b64url_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        let chars = chunk.len() + 1;
        for i in 0..chars {
            out.push(B64[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

/// base64url как Buffer.from(s, "base64url") в Node: лишние биты последнего символа и неполная группа
/// отбрасываются, недопустимые символы пропускаются.
pub fn b64url_decode(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

fn mac(secret: &str, payload: &str) -> Hmac<Sha256> {
    let mut m =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC принимает ключ любой длины");
    m.update(payload.as_bytes());
    m
}

fn sign(secret: &str, payload: &str) -> String {
    b64url_encode(&mac(secret, payload).finalize().into_bytes())
}

/// Что выпустить.
#[derive(Debug, Clone, Default)]
pub struct Claims {
    pub role: String,
    pub exp: i64,
    pub sub: Option<String>,
    pub jti: Option<String>,
}

/// Выпустить токен. `max_ttl_sec` — сколько может жить токен оверлея с jti (сверх 24 ч); по умолчанию 24 ч.
pub fn issue_token(
    secret: &str,
    c: &Claims,
    now_sec: i64,
    max_ttl_sec: Option<i64>,
) -> Result<String, TokenError> {
    check_secret(secret)?;
    if role(&c.role).is_none() {
        return Err(TokenError(format!("неизвестная роль {}", c.role)));
    }
    if c.exp <= now_sec {
        return Err(TokenError("exp должен быть целым и в будущем".into()));
    }
    if let Some(j) = &c.jti {
        if !is_token_id(j) {
            return Err(TokenError("jti: 8–64 символа A–Z, a–z, 0–9, _ и -".into()));
        }
    }
    let ttl = c.exp - now_sec;
    if ttl > LIMITS.token_max_ttl_sec {
        if !LONG_TOKEN_ROLES.contains(&c.role.as_str()) || c.jti.is_none() {
            return Err(TokenError(
                "срок токена больше 24 ч: дольше живёт только токен оверлея с jti".into(),
            ));
        }
        let max = max_ttl_sec
            .unwrap_or(LIMITS.token_max_ttl_sec)
            .min(LIMITS.long_token_max_ttl_sec);
        if ttl > max {
            return Err(TokenError(format!(
                "срок токена оверлея больше {} сут",
                (max / 86400).max(1)
            )));
        }
    }
    let mut claims = Map::new();
    claims.insert("role".into(), Value::String(c.role.clone()));
    claims.insert("exp".into(), Value::from(c.exp));
    if let Some(s) = &c.sub {
        claims.insert("sub".into(), Value::String(s.clone()));
    }
    if let Some(j) = &c.jti {
        claims.insert("jti".into(), Value::String(j.clone()));
    }
    let payload = b64url_encode(json::to_string(&Value::Object(claims)).as_bytes());
    let sig = sign(secret, &payload);
    Ok(format!("{payload}.{sig}"))
}

/// Проверенный токен.
#[derive(Debug, Clone, PartialEq)]
pub struct Auth {
    pub role: String,
    pub exp: f64,
    /// sub как есть (в токенах, выпущенных здесь, — строка).
    pub sub: Value,
    pub jti: Option<String>,
}

/// Настройки проверки: сколько может жить токен оверлея с jti (0 — как у плагина, только 24 ч) и список отзыва.
#[derive(Default)]
pub struct VerifyOptions<'a> {
    pub long_ttl_sec: i64,
    pub revoked: Option<&'a dyn Fn(&str) -> bool>,
}

/// Проверить токен. Ошибка — причина: malformed, bad_signature, expired, too_long, bad_role, revoked.
pub fn verify_token(
    secret: &str,
    token: Option<&Value>,
    now_sec: i64,
    o: &VerifyOptions,
) -> Result<Auth, &'static str> {
    check_secret(secret).expect("секрет проверяет конфиг до первого токена");
    let Some(Value::String(token)) = token else {
        return Err("malformed");
    };
    if json::utf16_len(token) > 1024 {
        return Err("malformed");
    }
    let (Some(dot), Some(last)) = (token.find('.'), token.rfind('.')) else {
        return Err("malformed");
    };
    if dot == 0 || dot != last {
        return Err("malformed");
    }
    let payload = &token[..dot];
    let sig = &token[dot + 1..];
    if payload.is_empty()
        || sig.is_empty()
        || !payload.bytes().all(b64url_char)
        || !sig.bytes().all(b64url_char)
    {
        return Err("malformed");
    }
    let got = b64url_decode(sig);
    // verify_slice сравнивает за постоянное время и сам проверяет длину
    if mac(secret, payload).verify_slice(&got).is_err() {
        return Err("bad_signature");
    }
    let text = String::from_utf8_lossy(&b64url_decode(payload)).into_owned();
    let Ok(Value::Object(claims)) = json::parse(&text) else {
        return Err("malformed");
    };
    let Some(exp) = claims.get("exp").and_then(json::as_integer) else {
        return Err("malformed");
    };
    let jti = match claims.get("jti") {
        None => None,
        Some(Value::String(j)) if is_token_id(j) => Some(j.clone()),
        Some(_) => return Err("malformed"),
    };
    let Some(r) = claims.get("role").and_then(Value::as_str).and_then(role) else {
        return Err("bad_role");
    };
    let now = now_sec as f64;
    if exp <= now {
        return Err("expired");
    }
    let ttl = exp - now;
    if ttl > (LIMITS.token_max_ttl_sec + SKEW_SEC) as f64 {
        let long_max = o.long_ttl_sec.min(LIMITS.long_token_max_ttl_sec) + SKEW_SEC;
        let long_ok = LONG_TOKEN_ROLES.contains(&r.name) && jti.is_some() && ttl <= long_max as f64;
        if !long_ok {
            return Err("too_long");
        }
    }
    if let (Some(j), Some(revoked)) = (&jti, o.revoked) {
        if revoked(j) {
            return Err("revoked");
        }
    }
    Ok(Auth {
        role: r.name.to_string(),
        exp,
        sub: claims.get("sub").cloned().unwrap_or(Value::Null),
        jti,
    })
}

/// Роль из токена без проверки подписи (её проверяет плагин): show-сервис узнаёт, с какой ролью он ходит наверх.
pub fn token_role(token: &str) -> Option<&'static str> {
    let payload = token.split('.').next()?;
    let text = String::from_utf8_lossy(&b64url_decode(payload)).into_owned();
    let v: Value = serde_json::from_str(&text).ok()?;
    role(v.get("role")?.as_str()?).map(|r| r.name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SECRET: &str = "test-secret-0123456789-abcdefghij";
    const NOW: i64 = 1_700_000_000;

    fn claims(role: &str, exp: i64) -> Claims {
        Claims {
            role: role.into(),
            exp,
            ..Default::default()
        }
    }

    fn verify(tok: &str, now: i64) -> Result<Auth, &'static str> {
        verify_token(SECRET, Some(&json!(tok)), now, &VerifyOptions::default())
    }

    #[test]
    fn issue_and_verify() {
        let t = issue_token(
            SECRET,
            &Claims {
                sub: Some("site".into()),
                ..claims("app", NOW + 600)
            },
            NOW,
            None,
        )
        .unwrap();
        let a = verify(&t, NOW).unwrap();
        assert_eq!(a.role, "app");
        assert_eq!(a.sub, json!("site"));
        assert_eq!(a.jti, None);
        assert_eq!(verify(&t, NOW + 600), Err("expired"));
        assert_eq!(
            verify_token(
                "other-secret-0123456789-abcdefghij",
                Some(&json!(t)),
                NOW,
                &VerifyOptions::default()
            ),
            Err("bad_signature")
        );
        let (p, s) = t.split_once('.').unwrap();
        assert_eq!(verify(&format!("{p}.{s}.x"), NOW), Err("malformed"));
        assert_eq!(verify(&format!(".{s}"), NOW), Err("malformed"));
        assert_eq!(verify(&format!("{p}.{s}="), NOW), Err("malformed"));
        assert_eq!(
            verify_token(SECRET, Some(&json!(5)), NOW, &VerifyOptions::default()),
            Err("malformed")
        );
        assert_eq!(
            verify_token(SECRET, None, NOW, &VerifyOptions::default()),
            Err("malformed")
        );
        assert!(issue_token(SECRET, &claims("toString", NOW + 60), NOW, None).is_err());
        assert!(issue_token("short", &claims("app", NOW + 60), NOW, None).is_err());
    }

    #[test]
    fn long_tokens_only_for_overlay_with_jti() {
        let day = 86400;
        assert!(
            issue_token(
                SECRET,
                &claims("overlay", NOW + 2 * day),
                NOW,
                Some(90 * day)
            )
            .is_err(),
            "без jti"
        );
        let j = Some("obs-main-0001".to_string());
        assert!(issue_token(
            SECRET,
            &Claims {
                jti: j.clone(),
                ..claims("app", NOW + 2 * day)
            },
            NOW,
            Some(90 * day)
        )
        .is_err());
        assert!(issue_token(
            SECRET,
            &Claims {
                jti: j.clone(),
                ..claims("overlay", NOW + 91 * day)
            },
            NOW,
            Some(90 * day)
        )
        .is_err());
        let t = issue_token(
            SECRET,
            &Claims {
                jti: j.clone(),
                ..claims("overlay", NOW + 30 * day)
            },
            NOW,
            Some(90 * day),
        )
        .unwrap();
        assert_eq!(
            verify(&t, NOW),
            Err("too_long"),
            "по умолчанию — как у плагина"
        );
        let revoked = |x: &str| x == "obs-main-0001";
        let long = VerifyOptions {
            long_ttl_sec: 90 * day,
            revoked: None,
        };
        assert_eq!(
            verify_token(SECRET, Some(&json!(t)), NOW, &long)
                .unwrap()
                .jti,
            j
        );
        let with_revoked = VerifyOptions {
            long_ttl_sec: 90 * day,
            revoked: Some(&revoked),
        };
        assert_eq!(
            verify_token(SECRET, Some(&json!(t)), NOW, &with_revoked),
            Err("revoked")
        );
        assert_eq!(token_role(&t), Some("overlay"));
    }

    #[test]
    fn base64url_like_node() {
        for n in 0..40 {
            let data: Vec<u8> = (0..n).map(|i| (i * 37 + 11) as u8).collect();
            assert_eq!(b64url_decode(&b64url_encode(&data)), data);
        }
        assert_eq!(b64url_encode(b"\xfb\xff"), "-_8");
        // Node отбрасывает лишние биты последнего символа: подпись с другим хвостом даёт те же байты
        assert_eq!(b64url_decode("-_8"), b64url_decode("-_9"));
        assert_eq!(b64url_decode("QUJD"), b"ABC");
        assert_eq!(b64url_decode("QUJDR"), b"ABC");
    }
}
