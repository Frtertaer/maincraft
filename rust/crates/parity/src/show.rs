//! Настройки show-сервиса: переменные окружения → те же поля, что у `configFromEnv`, или причина отказа.

use maincraft_bridge::json::{num, to_string};
use maincraft_show::config::{self, BridgeAuth, Config, Donations};
use maincraft_show::env::{self, Env};
use maincraft_show::llm;
use serde_json::{json, Value};

/// Текст .env → переменные или ошибка.
pub fn dotenv(line: &str) -> String {
    let text: String = serde_json::from_str(line).expect("строка");
    let out = match env::parse(&text) {
        Ok(env) => json!(env),
        Err(why) => json!({ "error": why }),
    };
    to_string(&out)
}

pub fn config(line: &str) -> String {
    let env: Env = serde_json::from_str(line).expect("переменные");
    let out = match config::from_env(&env) {
        Ok(cfg) => shown(&cfg),
        Err(why) => json!({"error": why.to_string()}),
    };
    to_string(&out)
}

fn shown(c: &Config) -> Value {
    let (token, secret) = match &c.upstream.auth {
        BridgeAuth::Token { token, .. } => (Some(token.reveal()), None),
        BridgeAuth::Mint(secret) => (None, Some(secret.reveal())),
    };
    json!({
        "http": {"host": c.host, "port": c.port},
        "apiSecret": c.api_secret.reveal(),
        "tokens": {
            "overlayMaxDays": c.tokens.overlay_max_days,
            "revoked": c.tokens.revoked,
            "revokedFile": c.tokens.revoked_file,
            "revokedPollMs": c.tokens.revoked_poll.as_millis() as u64,
        },
        "upstream": {"url": c.upstream.url, "token": token, "secret": secret},
        "cors": c.cors,
        "wsOrigins": c.ws_origins,
        "wsMax": c.ws_max,
        "eventsKeep": c.events_keep,
        "director": c.director.is_some(),
        "donations": donations(&c.donations),
        "labels": c.labels,
    })
}

fn donations(d: &Donations) -> Value {
    let (m, a) = (&d.moderation, &d.antispam);
    json!({
        "enabled": d.enabled,
        "triggerGameplay": d.trigger_gameplay,
        "showTextInWorld": d.show_text_in_world,
        "webhookSecret": d.webhook_secret.as_ref().map(|s| s.reveal()),
        "emulator": d.emulator,
        "da": d.donationalerts.as_ref().map(|da| json!({
            "token": da.token.reveal(), "api": da.api, "socketUrl": da.socket,
        })),
        "seed": d.seed,
        "botName": d.bot_name,
        "antispam": {
            "perViewerPerMin": a.per_viewer_per_min,
            "perMin": a.per_min,
            "queueMax": a.queue_max,
            "minRub": num(a.min_rub),
            "textMinRub": num(a.text_min_rub),
            "dupWindowSec": num(a.dup_window),
        },
        "banwords": d.banwords,
        "rates": d.rates.iter().map(|(k, v)| (k.to_string(), num(v))).collect::<serde_json::Map<_, _>>(),
        "ledgerFile": d.ledger_file,
        "recoverSec": d.recover_sec,
        "moderation": {
            "platforms": m.policy.platforms.iter().map(|p| p.id()).collect::<Vec<_>>(),
            "adult": m.policy.adult,
            "ttsDelaySec": m.params.tts_delay / 1000,
            "holdTtlSec": m.params.hold_ttl / 1000,
            "minConfidence": num(m.policy.min_confidence),
            "overrides": m.policy.overrides.iter().map(|(c, s)| (c.id().to_string(), json!(s.describe()))).collect::<serde_json::Map<_, _>>(),
            "classifierOnError": m.params.on_error.id(),
            "classifierTimeoutMs": m.params.classify_timeout,
            "protectedNames": m.protected_names,
            "maxLen": m.params.max_len,
            "donorTextsPerMin": m.params.donor_texts_per_min,
            "blocklistFile": m.blocklist_file,
            "journalFile": m.journal_file,
            "llm": m.classifier.as_ref().map(llm),
        },
    })
}

fn llm(c: &llm::Config) -> Value {
    json!({
        "provider": c.provider.id(),
        "baseUrl": c.base_url,
        "model": c.model,
        "apiKey": c.key.as_ref().map(|k| k.reveal()),
        "timeoutMs": c.timeout.as_millis() as u64,
    })
}
