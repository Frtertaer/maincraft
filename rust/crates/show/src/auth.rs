//! Токены сервиса: подписаны SHOW_API_SECRET, а не секретом моста — токен оверлея не открывает плагин. Оверлею можно жить
//! дольше 24 ч (SHOW_OVERLAY_TOKEN_MAX_DAYS), любой токен с jti отзывается.

use crate::clock;
use crate::config::Config;
use crate::revocation::RevocationList;
use crate::secret::Secret;
use maincraft_bridge::token::{self, VerifyOptions};
use serde_json::Value;
use std::sync::{Mutex, MutexGuard, PoisonError};

pub struct Auth {
    secret: Secret,
    long_ttl_sec: i64,
    revoked: Mutex<RevocationList>,
}

impl Auth {
    pub fn new(cfg: &Config) -> Self {
        let t = &cfg.tokens;
        let mut revoked = RevocationList::new(&t.revoked, t.revoked_file.as_deref());
        revoked.refresh();
        Self {
            secret: cfg.api_secret.clone(),
            long_ttl_sec: t.overlay_max_days * 86_400,
            revoked: Mutex::new(revoked),
        }
    }

    pub fn revoked(&self) -> MutexGuard<'_, RevocationList> {
        self.revoked.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Err — причина отказа: malformed, bad_signature, expired, too_long, bad_role, revoked.
    pub fn verify(&self, token: Option<&Value>) -> Result<token::Auth, &'static str> {
        let revoked = |jti: &str| self.revoked().has(jti);
        let options = VerifyOptions {
            long_ttl_sec: self.long_ttl_sec,
            revoked: Some(&revoked),
        };
        token::verify_token(
            self.secret.reveal(),
            token,
            clock::now_ms().div_euclid(1000),
            &options,
        )
    }
}
