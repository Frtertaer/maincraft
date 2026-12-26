//! `maincraft-show token`: токен роли или готовый адрес оверлея для OBS (порт `scripts/bridge-token.mjs`).

use maincraft_bridge::json::string_to_number;
use maincraft_bridge::protocol::LIMITS;
use maincraft_bridge::token::{is_token_id, issue_token, Claims, LONG_TOKEN_ROLES};
use maincraft_show::args::{Args, Opt};
use maincraft_show::{clock, random};

pub const OPTIONS: [Opt; 6] = [
    Opt::Value("secret-env"),
    Opt::Value("role"),
    Opt::Value("ttl"),
    Opt::Value("sub"),
    Opt::Value("jti"),
    Opt::Value("overlay-url"),
];

const BRIDGE_SECRET: &str = "MAINCRAFT_BRIDGE_SECRET";

/// «12h» → секунды.
fn seconds(ttl: &str) -> Option<i64> {
    let (digits, unit) = ttl.split_at_checked(ttl.len().checked_sub(1)?)?;
    let ok = (1..=7).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit());
    let unit = match unit {
        "s" => 1,
        "m" => 60,
        "h" => 3600,
        "d" => 86_400,
        _ => return None,
    };
    digits.parse::<i64>().ok().filter(|_| ok).map(|n| n * unit)
}

/// Сколько живёт долгий токен оверлея при настройках сервиса, с.
fn long_ttl(role: &str, secret_env: &str) -> Result<i64, String> {
    if !LONG_TOKEN_ROLES.contains(&role) {
        let roles = LONG_TOKEN_ROLES.join(", ");
        return Err(format!(
            "--ttl больше 24 ч — только для роли {roles} (только чтение, OBS)"
        ));
    }
    if secret_env == BRIDGE_SECRET {
        return Err("мост плагина принимает токены не дольше 24 ч; долгий токен оверлея — для show-сервиса: --secret-env SHOW_API_SECRET".into());
    }
    let days = std::env::var("SHOW_OVERLAY_TOKEN_MAX_DAYS").unwrap_or_default();
    let days = if days.is_empty() {
        90.0
    } else {
        string_to_number(&days)
    };
    match days as i64 {
        _ if days.fract() != 0.0 || !(0.0..=366.0).contains(&days) => {
            Err("SHOW_OVERLAY_TOKEN_MAX_DAYS: целое от 0 до 366".into())
        }
        0 => Err("SHOW_OVERLAY_TOKEN_MAX_DAYS=0: сервис принимает токены не дольше 24 ч".into()),
        days => Ok(days * 86_400),
    }
}

/// `http://хост:порт/что угодно` → `http://хост:порт/overlay?token=…`.
fn overlay_url(base: &str, token: &str) -> Option<String> {
    let (scheme, rest) = base.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    let ok = matches!(scheme, "http" | "https")
        && !host.is_empty()
        && !host.contains(char::is_whitespace);
    ok.then(|| format!("{scheme}://{host}/overlay?token={token}"))
}

/// Err — причина одной строкой.
pub fn run(args: &Args) -> Result<(), String> {
    let secret_env = args.get("secret-env").unwrap_or(BRIDGE_SECRET);
    let upper =
        |(i, b): (usize, u8)| b == b'_' || b.is_ascii_uppercase() || (i > 0 && b.is_ascii_digit());
    if secret_env.is_empty() || !secret_env.bytes().enumerate().all(upper) {
        return Err("--secret-env: имя переменной окружения, например SHOW_API_SECRET".into());
    }
    let secret = std::env::var(secret_env)
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            format!("нужен {secret_env} в окружении (новый: maincraft-show gen-secret)")
        })?;
    let role = args.get("role").unwrap_or("overlay");
    let ttl = seconds(args.get("ttl").unwrap_or("12h"))
        .ok_or("--ttl: число и единица s, m, h или d, например 12h или 90d")?;
    let mut jti = args.get("jti").map(str::to_string);
    if jti.as_ref().is_some_and(|j| !is_token_id(j)) {
        return Err("--jti: 8–64 символа A–Z, a–z, 0–9, _ и -".into());
    }
    let mut max_ttl = LIMITS.token_max_ttl_sec;
    if ttl > max_ttl {
        max_ttl = long_ttl(role, secret_env)?;
        // долгий токен без номера не отозвать
        jti.get_or_insert_with(|| format!("obs-{}", random::b64url::<9>()));
    }
    let now = clock::now_ms().div_euclid(1000);
    let claims = Claims {
        role: role.into(),
        exp: now + ttl,
        sub: args.get("sub").map(str::to_string),
        jti: jti.clone(),
    };
    let token = issue_token(&secret, &claims, now, Some(max_ttl)).map_err(|e| e.0)?;
    match args.get("overlay-url").filter(|u| !u.is_empty()) {
        Some(url) => println!(
            "{}",
            overlay_url(url, &token).ok_or("--overlay-url: адрес http(s)://хост:порт")?
        ),
        None => println!("{token}"),
    }
    if let Some(jti) = jti {
        let until = clock::iso((now + ttl) * 1000);
        eprintln!("номер токена (jti): {jti}, действует до {}. Отозвать: строкой {jti} в файле SHOW_REVOKED_TOKENS_FILE (сервис перечитает сам) или в SHOW_REVOKED_TOKENS с перезапуском", &until[..10]);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ttl_and_overlay_url() {
        assert_eq!(seconds("12h"), Some(43_200));
        assert_eq!(seconds("90d"), Some(7_776_000));
        for bad in ["", "h", "12", "1.5h", "-1h", "12345678s", "12ч", "1 h"] {
            assert_eq!(seconds(bad), None, "{bad}");
        }
        assert_eq!(
            overlay_url("http://127.0.0.1:8790/x?y", "a.b").as_deref(),
            Some("http://127.0.0.1:8790/overlay?token=a.b")
        );
        assert_eq!(overlay_url("127.0.0.1:8790", "a.b"), None);
    }
}
