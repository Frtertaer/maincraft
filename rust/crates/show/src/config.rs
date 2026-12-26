//! Настройки сервиса из окружения (порт `config.js`; таблица переменных — docs/WEB_API.md, раздел 1). Пустое значение —
//! как незаданное. Ошибка называет переменную, но не её значение: там может быть секрет.

use crate::env::Env;
use crate::llm;
use crate::secret::Secret;
use maincraft_bridge::json::{self, string_to_number, utf16_len, utf16_prefix};
use maincraft_bridge::token::{is_token_id, token_role, MIN_SECRET_BYTES};
use maincraft_donations::{antispam, Rates};
use maincraft_moderation::check::Banwords;
use maincraft_moderation::moderator::{self, OnError};
use maincraft_moderation::policy::Policy;
use maincraft_moderation::uni::is_space;
use maincraft_moderation::{parse_overrides, Platform, PolicyOptions};
use serde_json::{Map, Value};
use std::fmt;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const SERVICE_NAME: &str = "maincraft-show";
pub const SERVICE_VERSION: &str = "0.1.0";
/// Хеш исходников, из которых собран бинарник: его передаёт сборка `scripts/build-service.sh`.
pub const SOURCES: Option<&str> = option_env!("MAINCRAFT_SHOW_SOURCES");
pub const API_PREFIX: &str = "/api/v1";
pub const BRIDGE_PATH: &str = "/api/v1/bridge";
/// Команд control.* через REST в секунду на токен.
pub const REST_CONTROL_PER_SEC: f64 = 2.0;
const OVERLAY_PAGE: &str = "stream-overlay/overlay.html";

/// Сервис с такими настройками не запускается: причина одной строкой, код выхода 2.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError(pub String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

type Result<T> = std::result::Result<T, ConfigError>;

fn refuse<T>(why: impl Into<String>) -> Result<T> {
    Err(ConfigError(why.into()))
}

#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    /// Секрет токенов API и оверлея.
    pub api_secret: Secret,
    pub tokens: Tokens,
    pub upstream: Upstream,
    pub cors: Vec<String>,
    /// Откуда браузеры могут открыть WebSocket; None — откуда угодно.
    pub ws_origins: Option<Vec<String>>,
    /// Открытых WebSocket сразу; лишнему — 503.
    pub ws_max: usize,
    pub events_keep: usize,
    /// None — без Директора.
    pub director: Option<Director>,
    pub donations: Donations,
    /// Пометки на оверлее по профилю площадки (Kick: «ИИ»); не зависят от того, включены ли донаты.
    pub labels: Map<String, Value>,
    /// Каталог modules/: оверлей и его модули.
    pub static_root: PathBuf,
}

/// Долгие токены оверлея и отзыв по jti.
#[derive(Debug, Clone)]
pub struct Tokens {
    pub overlay_max_days: i64,
    pub revoked: Vec<String>,
    pub revoked_file: Option<String>,
    pub revoked_poll: Duration,
}

/// Мост плагина.
#[derive(Debug, Clone)]
pub struct Upstream {
    pub url: String,
    pub auth: BridgeAuth,
}

#[derive(Debug, Clone)]
pub enum BridgeAuth {
    /// Готовый токен; роль — из него (с app сервис работает, но режим не переключит).
    Token { token: Secret, role: &'static str },
    /// Секрет моста: сервис сам выпускает токен operator и обновляет его.
    Mint(Secret),
}

/// ИИ-Директор: отдельный процесс на Node (director.rs). Его настройки здесь только проверяются.
#[derive(Debug, Clone)]
pub struct Director {
    /// Программа Node.
    pub node: String,
    /// Окружение процесса: то же, что у сервиса, без секретов, которые Директору не нужны.
    pub env: Vec<(String, Secret)>,
}

/// Секреты сервиса, которых процесс Директора не получает.
const NOT_FOR_DIRECTOR: [&str; 3] = [
    "SHOW_API_SECRET",
    "SHOW_DONATIONS_WEBHOOK_SECRET",
    "DONATIONALERTS_TOKEN",
];

#[derive(Debug, Clone)]
pub struct Donations {
    pub enabled: bool,
    /// Донаты запускают воздействия в игре (только SHOW MODE).
    pub trigger_gameplay: bool,
    /// Текст и ник зрителя могут попасть в мир.
    pub show_text_in_world: bool,
    pub webhook_secret: Option<Secret>,
    pub emulator: bool,
    pub donationalerts: Option<DonationAlerts>,
    pub seed: String,
    pub bot_name: String,
    pub antispam: antispam::Params,
    pub banwords: Vec<String>,
    pub rates: Rates,
    pub ledger_file: Option<String>,
    /// Донат, не закрытый до перезапуска, проводится заново, если он не старше.
    pub recover_sec: i64,
    pub moderation: Moderation,
}

#[derive(Debug, Clone)]
pub struct DonationAlerts {
    pub token: Secret,
    pub api: String,
    pub socket: String,
}

/// Фильтр текстов зрителей.
#[derive(Debug, Clone)]
pub struct Moderation {
    pub policy: PolicyOptions,
    pub params: moderator::Params,
    pub protected_names: Vec<String>,
    /// Классификатор текстов; None — только правила.
    pub classifier: Option<llm::Config>,
    pub blocklist_file: Option<String>,
    pub journal_file: Option<String>,
}

/// Переменные окружения; пустая — как незаданная.
#[derive(Clone, Copy)]
struct Vars<'a>(&'a Env);

impl<'a> Vars<'a> {
    fn get(self, name: &str) -> Option<&'a str> {
        self.0
            .get(name)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    }

    fn secret(self, name: &str) -> Option<Secret> {
        self.get(name).map(Secret::new)
    }

    /// Целое в пределах; тип результата вмещает пределы.
    fn int<T: TryFrom<i64>>(self, name: &str, default: T, range: RangeInclusive<i64>) -> Result<T> {
        let Some(raw) = self.get(name) else {
            return Ok(default);
        };
        let n = string_to_number(raw);
        let ok = n.fract() == 0.0 && n >= *range.start() as f64 && n <= *range.end() as f64;
        T::try_from(n as i64).ok().filter(|_| ok).ok_or_else(|| {
            ConfigError(format!(
                "{name}: целое от {} до {}",
                range.start(),
                range.end()
            ))
        })
    }

    fn number(self, name: &str, default: f64, range: RangeInclusive<f64>) -> Result<f64> {
        let Some(raw) = self.get(name) else {
            return Ok(default);
        };
        let n = string_to_number(raw);
        if range.contains(&n) {
            Ok(n)
        } else {
            refuse(format!(
                "{name}: число от {} до {}",
                range.start(),
                range.end()
            ))
        }
    }

    fn flag(self, name: &str) -> Result<bool> {
        let Some(raw) = self.get(name) else {
            return Ok(false);
        };
        let is = |words: [&str; 4]| words.iter().any(|w| raw.eq_ignore_ascii_case(w));
        if is(["1", "true", "yes", "on"]) {
            Ok(true)
        } else if is(["0", "false", "no", "off"]) {
            Ok(false)
        } else {
            refuse(format!("{name}: 1 или 0"))
        }
    }

    /// Список через запятую: без пустых и пробелов по краям.
    fn list(self, name: &str) -> impl Iterator<Item = &'a str> {
        self.get(name)
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim_matches(is_space))
            .filter(|s| !s.is_empty())
    }

    fn path(self, name: &str) -> Result<Option<String>> {
        match self.get(name) {
            Some(p) if utf16_len(p) > 4096 || p.contains(['\0', '\n']) => {
                refuse(format!("{name}: путь к файлу"))
            }
            p => Ok(p.map(str::to_string)),
        }
    }

    /// Слово из списка, без учёта регистра; не задано — первое.
    fn word<const N: usize>(
        self,
        name: &str,
        words: [&'static str; N],
        hint: &str,
    ) -> Result<&'static str> {
        let raw = self.get(name).unwrap_or(words[0]).to_lowercase();
        words
            .into_iter()
            .find(|w| *w == raw)
            .ok_or_else(|| ConfigError(format!("{name}: {hint}")))
    }

    fn seed(self, name: &str, default: &str) -> Result<String> {
        let seed = self.get(name).unwrap_or(default);
        if utf16_len(seed) > 64 {
            return refuse(format!("{name}: не длиннее 64 символов"));
        }
        Ok(seed.to_string())
    }
}

/// Адрес с одной из схем, хостом и путём (`^схема://[^/\s]+/\S*$`).
fn is_url(url: &str, schemes: [&str; 2]) -> bool {
    let rest = schemes.iter().find_map(|s| url.strip_prefix(s));
    let host_and_path = rest.and_then(|r| r.split_once('/'));
    host_and_path.is_some_and(|(host, _)| !host.is_empty()) && !url.contains(is_space)
}

fn secret_ok(s: &Secret) -> bool {
    s.reveal().len() >= MIN_SECRET_BYTES
}

/// Настройки или причина отказа. Порядок проверок — как в `config.js`: из нескольких ошибок названа та же.
pub fn from_env(env: &Env) -> Result<Config> {
    let v = Vars(env);
    let Some(api_secret) = v.secret("SHOW_API_SECRET").filter(secret_ok) else {
        return refuse(format!(
            "SHOW_API_SECRET: нужен секрет от {MIN_SECRET_BYTES} байт (maincraft-show gen-secret)"
        ));
    };
    let Some(url) = v
        .get("SHOW_BRIDGE_URL")
        .filter(|u| is_url(u, ["ws://", "wss://"]))
    else {
        return refuse("SHOW_BRIDGE_URL: адрес моста плагина, например ws://127.0.0.1:8766/bridge");
    };
    let bridge_secret = v.secret("MAINCRAFT_BRIDGE_SECRET");
    let auth = bridge_auth(v, bridge_secret.as_ref(), &api_secret)?;
    Ok(Config {
        host: v.get("SHOW_HTTP_HOST").unwrap_or("127.0.0.1").to_string(),
        port: v.int("SHOW_HTTP_PORT", 8790, 0..=65_535)?,
        tokens: tokens(v)?,
        upstream: Upstream {
            url: url.to_string(),
            auth,
        },
        cors: match v
            .list("SHOW_CORS_ORIGINS")
            .map(str::to_string)
            .collect::<Vec<_>>()
        {
            list if list.is_empty() => vec!["*".into()],
            list => list,
        },
        ws_origins: Some(v.list("SHOW_WS_ORIGINS").map(str::to_string).collect())
            .filter(|l: &Vec<String>| !l.is_empty()),
        ws_max: v.int("SHOW_WS_MAX", 256, 1..=10_000)?,
        events_keep: v.int("SHOW_EVENTS_KEEP", 500, 10..=10_000)?,
        director: director(v)?,
        donations: donations(v, &api_secret, bridge_secret.as_ref())?,
        labels: labels(v)?,
        static_root: static_root(v)?,
        api_secret,
    })
}

fn bridge_auth(v: Vars, secret: Option<&Secret>, api_secret: &Secret) -> Result<BridgeAuth> {
    let token = v.secret("SHOW_BRIDGE_TOKEN");
    if token.is_none() && secret.is_none() {
        return refuse("нужен SHOW_BRIDGE_TOKEN (токен роли operator) или MAINCRAFT_BRIDGE_SECRET (сервис выпустит токен сам)");
    }
    if let Some(s) = secret {
        if !secret_ok(s) {
            return refuse(format!(
                "MAINCRAFT_BRIDGE_SECRET: секрет от {MIN_SECRET_BYTES} байт"
            ));
        }
        if s == api_secret {
            return refuse("SHOW_API_SECRET и MAINCRAFT_BRIDGE_SECRET должны различаться: токен оверлея не должен открывать мост плагина");
        }
    }
    match (token, secret) {
        (Some(token), _) => match token_role(token.reveal()) {
            Some(role) => Ok(BridgeAuth::Token { token, role }),
            None => refuse("SHOW_BRIDGE_TOKEN: токен испорчен или с незнакомой ролью"),
        },
        (None, Some(s)) => Ok(BridgeAuth::Mint(s.clone())),
        (None, None) => unreachable!("проверено выше"),
    }
}

fn tokens(v: Vars) -> Result<Tokens> {
    let revoked: Vec<String> = v.list("SHOW_REVOKED_TOKENS").map(str::to_string).collect();
    let bad = revoked.iter().filter(|id| !is_token_id(id)).count();
    if bad > 0 {
        return refuse(format!(
            "SHOW_REVOKED_TOKENS: {bad} знач. не похожи на jti (8–64 символа A–Z, a–z, 0–9, _ и -)"
        ));
    }
    Ok(Tokens {
        revoked,
        revoked_file: v.path("SHOW_REVOKED_TOKENS_FILE")?,
        overlay_max_days: v.int("SHOW_OVERLAY_TOKEN_MAX_DAYS", 90, 0..=366)?,
        revoked_poll: Duration::from_millis(v.int("SHOW_REVOKED_POLL_MS", 2000, 100..=60_000)?),
    })
}

fn director(v: Vars) -> Result<Option<Director>> {
    let enabled = v.flag("SHOW_DIRECTOR")?;
    v.seed("SHOW_DIRECTOR_SEED", "show")?;
    let timeout = v.int("SHOW_LLM_TIMEOUT_MS", 4000_u64, 200..=60_000)?;
    if enabled {
        llm_config(v, timeout)?;
    }
    v.flag("SHOW_DIRECTOR_LABELS")?;
    v.int("SHOW_DIRECTOR_STRESS", 0, 0..=64)?;
    v.int("SHOW_DIRECTOR_MAX_ALIVE", 30, 1..=64)?;
    if let Some(style) = v.get("SHOW_DIRECTOR_STYLE") {
        if !matches!(style.trim_matches(is_space), "alien" | "horde") {
            return refuse("SHOW_DIRECTOR_STYLE: alien или horde");
        }
    }
    no_look(v)?;
    v.int("SHOW_DIRECTOR_PROFILE_SEC", 120, 60..=300)?;
    v.int("SHOW_LLM_DEADLINE_MS", 1500, 100..=60_000)?;
    let env = v.0.iter();
    let env = env.filter(|(name, _)| !NOT_FOR_DIRECTOR.contains(&name.as_str()));
    let director = Director {
        node: v.get("SHOW_DIRECTOR_NODE").unwrap_or("node").to_string(),
        env: env
            .map(|(name, value)| (name.clone(), Secret::new(value)))
            .collect(),
    };
    Ok(enabled.then_some(director))
}

/// Зоны без взгляда: JSON-массив {x, z, r} в координатах мира. Ошибка — отказ, а не молча пустой список.
fn no_look(v: Vars) -> Result<()> {
    const NAME: &str = "SHOW_DIRECTOR_NO_LOOK";
    const WORLD: f64 = 30_000_000.0;
    let Some(raw) = v.get(NAME) else {
        return Ok(());
    };
    let Ok(zones) = json::parse(raw) else {
        return refuse(format!("{NAME}: не JSON"));
    };
    let Some(zones) = zones.as_array().filter(|z| z.len() <= 32) else {
        return refuse(format!("{NAME}: массив до 32 зон"));
    };
    for (i, zone) in zones.iter().enumerate() {
        let within = |key: &str, range: RangeInclusive<f64>| {
            zone.get(key)
                .and_then(Value::as_f64)
                .is_some_and(|n| range.contains(&n))
        };
        if !(within("x", -WORLD..=WORLD) && within("z", -WORLD..=WORLD) && within("r", 1.0..=64.0))
        {
            return refuse(format!("{NAME}[{i}]: нужно {{x, z, r}}, r от 1 до 64"));
        }
    }
    Ok(())
}

/// Клиент LLM из CE_LLM_*; None — провайдер не задан.
fn llm_config(v: Vars, timeout_ms: u64) -> Result<Option<llm::Config>> {
    let bad = |why: String| refuse(format!("CE_LLM_*: {why}"));
    let name = v.get("CE_LLM_PROVIDER").unwrap_or("none");
    if name == "none" {
        return Ok(None);
    }
    let Some(provider) = llm::Provider::parse(name) else {
        return bad(format!("неизвестный провайдер: {name}"));
    };
    let Some(model) = v.get("CE_LLM_MODEL").or(provider.default_model()) else {
        return bad(format!("для провайдера {name} нужна модель (model)"));
    };
    let key_var = v.get("CE_LLM_KEY_ENV").unwrap_or(provider.key_var());
    Ok(Some(llm::Config {
        provider,
        base_url: v
            .get("CE_LLM_BASE_URL")
            .unwrap_or(provider.default_url())
            .to_string(),
        model: model.to_string(),
        key: v.secret(key_var),
        timeout: Duration::from_millis(timeout_ms),
    }))
}

fn donations(v: Vars, api_secret: &Secret, bridge_secret: Option<&Secret>) -> Result<Donations> {
    let webhook_secret = v.secret("SHOW_DONATIONS_WEBHOOK_SECRET");
    if let Some(s) = &webhook_secret {
        if !secret_ok(s) {
            return refuse(format!(
                "SHOW_DONATIONS_WEBHOOK_SECRET: секрет от {MIN_SECRET_BYTES} байт"
            ));
        }
        if s == api_secret || Some(s) == bridge_secret {
            return refuse("SHOW_DONATIONS_WEBHOOK_SECRET должен отличаться от SHOW_API_SECRET и MAINCRAFT_BRIDGE_SECRET");
        }
    }
    let api = v
        .get("DONATIONALERTS_API")
        .unwrap_or("https://www.donationalerts.com/api/v1");
    if !is_url(api, ["http://", "https://"]) {
        return refuse("DONATIONALERTS_API: адрес http(s)://…/api/v1");
    }
    let socket = v
        .get("DONATIONALERTS_SOCKET")
        .unwrap_or("wss://centrifugo.donationalerts.com/connection/websocket");
    if !is_url(socket, ["ws://", "wss://"]) {
        return refuse("DONATIONALERTS_SOCKET: адрес ws(s)://…");
    }
    let bot_name = v
        .get("SHOW_DONATIONS_BOT_NAME")
        .or(v.get("MAINCRAFT_STREAMER"))
        .unwrap_or("бот");
    Ok(Donations {
        seed: v.seed("SHOW_DONATIONS_SEED", "donations")?,
        enabled: v.flag("SHOW_DONATIONS")?,
        trigger_gameplay: v.flag("SHOW_DONATIONS_TRIGGER_GAMEPLAY")?,
        show_text_in_world: v.flag("SHOW_DONATIONS_SHOW_TEXT_IN_WORLD")?,
        webhook_secret,
        emulator: v.flag("SHOW_DONATIONS_EMULATOR")?,
        donationalerts: v
            .secret("DONATIONALERTS_TOKEN")
            .map(|token| DonationAlerts {
                token,
                api: api.to_string(),
                socket: socket.to_string(),
            }),
        bot_name: utf16_prefix(bot_name, 32).to_string(),
        antispam: antispam::Params {
            per_viewer_per_min: v.int("SHOW_DONATIONS_PER_VIEWER_PER_MIN", 3, 1..=60)?,
            per_min: v.int("SHOW_DONATIONS_PER_MIN", 20, 1..=600)?,
            queue_max: v.int("SHOW_DONATIONS_QUEUE_MAX", 12, 1..=200)?,
            min_rub: rubles(v, "SHOW_DONATIONS_MIN_RUB")?,
            text_min_rub: rubles(v, "SHOW_DONATIONS_TEXT_MIN_RUB")?,
            dup_window: f64::from(v.int::<u32>("SHOW_DONATIONS_DUP_WINDOW_S", 120, 0..=3600)?),
        },
        banwords: banwords(v)?,
        rates: rates(v)?,
        ledger_file: v.path("SHOW_DONATIONS_LEDGER_FILE")?,
        recover_sec: v.int("SHOW_DONATIONS_RECOVER_SEC", 300, 0..=3600)?,
        moderation: moderation(v)?,
    })
}

fn rubles(v: Vars, name: &str) -> Result<f64> {
    v.int::<u32>(name, 0, 0..=1_000_000).map(f64::from)
}

/// Стоп-слова: каждое — от трёх букв (короче задело бы половину текстов).
fn banwords(v: Vars) -> Result<Vec<String>> {
    let words: Vec<String> = v
        .list("SHOW_DONATIONS_BANWORDS")
        .take(500)
        .map(str::to_string)
        .collect();
    match Banwords::compile(&words) {
        Ok(_) => Ok(words),
        Err(why) => refuse(format!("SHOW_DONATIONS_BANWORDS: {why}")),
    }
}

/// «USD=92,EUR=99» — курсы поверх стандартных.
fn rates(v: Vars) -> Result<Rates> {
    let mut out = Rates::default();
    let Some(raw) = v.get("SHOW_DONATIONS_RATES") else {
        return Ok(out);
    };
    for part in raw.split(',') {
        let rate = part.split_once('=').and_then(|(code, rate)| {
            let (code, rate) = (code.trim_matches(is_space), rate.trim_matches(is_space));
            let code_ok =
                matches!(code.len(), 3 | 4) && code.bytes().all(|b| b.is_ascii_alphabetic());
            let digits = !rate.is_empty() && rate.bytes().all(|b| b.is_ascii_digit() || b == b'.');
            let n = string_to_number(rate);
            (code_ok && digits && n > 0.0 && n <= 1e6).then(|| (code.to_ascii_uppercase(), n))
        });
        let Some((code, rate)) = rate else {
            return refuse("SHOW_DONATIONS_RATES: список вида USD=92,EUR=99");
        };
        out.set(&code, rate);
    }
    Ok(out)
}

fn platforms(v: Vars) -> Result<Vec<Platform>> {
    let mut out: Vec<Platform> = Vec::new();
    for name in v.list("SHOW_MODERATION_PLATFORMS").map(str::to_lowercase) {
        let Some(p) = Platform::parse(&name) else {
            let known = Platform::ALL.map(Platform::id).join(", ");
            return refuse(format!(
                "SHOW_MODERATION_PLATFORMS: неизвестная площадка «{}», можно {known}",
                utf16_prefix(&name, 20)
            ));
        };
        if !out.contains(&p) {
            out.push(p);
        }
    }
    Ok(out)
}

fn labels(v: Vars) -> Result<Map<String, Value>> {
    let options = PolicyOptions {
        platforms: platforms(v)?,
        ..PolicyOptions::default()
    };
    match Policy::new(&options).map(|p| p.labels()) {
        Ok(Value::Object(labels)) => Ok(labels),
        Ok(_) => Ok(Map::new()),
        Err(why) => refuse(why),
    }
}

/// Фильтр текстов: площадки, 18+, задержка, классификатор, стоп-лист и журнал. Классификатор — тот же LLM, что у реплик
/// мобов (CE_LLM_*).
fn moderation(v: Vars) -> Result<Moderation> {
    let overrides = parse_overrides(v.get("SHOW_MODERATION_ACTIONS").unwrap_or_default())
        .or_else(|why| refuse(format!("SHOW_MODERATION_ACTIONS: {why}")))?;
    let mode = v.word(
        "SHOW_MODERATION_CLASSIFIER",
        ["auto", "on", "off"],
        "auto, on или off",
    )?;
    if mode == "on" && v.get("CE_LLM_PROVIDER").unwrap_or("none") == "none" {
        return refuse(
            "SHOW_MODERATION_CLASSIFIER=on: нужен CE_LLM_PROVIDER (или off — только правила)",
        );
    }
    let on_error = v.word(
        "SHOW_MODERATION_CLASSIFIER_ON_ERROR",
        ["hold", "drop_text"],
        "hold или drop_text",
    )?;
    // запрос живёт столько же, сколько ждёт модератор: SHOW_LLM_TIMEOUT_MS — про реплики мобов
    let classify_timeout = v.int(
        "SHOW_MODERATION_CLASSIFIER_TIMEOUT_MS",
        8000_i64,
        500..=30_000,
    )?;
    let classifier = match mode {
        "off" => None,
        _ => llm_config(v, classify_timeout.unsigned_abs())?,
    };
    let protected_names = v
        .list("SHOW_MODERATION_PROTECTED_NAMES")
        .take(50)
        .map(|n| utf16_prefix(n, 40).to_string())
        .collect();
    let platforms = platforms(v)?;
    let adult = v.flag("SHOW_MODERATION_ADULT")?;
    let tts_delay = v.int("SHOW_MODERATION_TTS_DELAY_SEC", 20, 0..=120)?;
    let hold_ttl = v.int("SHOW_MODERATION_HOLD_TTL_SEC", 300, 10..=3600)?;
    let min_confidence = v.number("SHOW_MODERATION_MIN_CONFIDENCE", 0.7, 0.5..=0.99)?;
    let policy = PolicyOptions {
        platforms,
        adult,
        overrides,
        min_confidence,
    };
    let params = moderator::Params {
        tts_delay: tts_delay * 1000,
        hold_ttl: hold_ttl * 1000,
        on_error: OnError::parse(on_error).unwrap_or(OnError::Hold),
        classify_timeout,
        max_len: v.int("SHOW_MODERATION_MAX_LEN", 200, 40..=500)?,
        donor_texts_per_min: v.int("SHOW_MODERATION_DONOR_TEXTS_PER_MIN", 3, 1..=60)?,
        ..moderator::Params::default()
    };
    Ok(Moderation {
        policy,
        params,
        protected_names,
        classifier,
        blocklist_file: v.path("SHOW_MODERATION_BLOCKLIST_FILE")?,
        journal_file: v.path("SHOW_MODERATION_JOURNAL_FILE")?,
    })
}

/// Каталог modules/ с оверлеем: SHOW_STATIC_ROOT, иначе рядом с запуском, с бинарником или выше него (сборка внутри
/// репозитория). Нет оверлея — отказ: сервис, который молча отдаёт OBS 404, хуже незапустившегося.
fn static_root(v: Vars) -> Result<PathBuf> {
    let found = |dir: &Path| {
        dir.join(OVERLAY_PAGE)
            .is_file()
            .then(|| dir.canonicalize().ok())
            .flatten()
    };
    if let Some(dir) = v.get("SHOW_STATIC_ROOT") {
        return found(Path::new(dir)).ok_or_else(|| {
            ConfigError(format!(
                "SHOW_STATIC_ROOT: нет {OVERLAY_PAGE} — нужен каталог modules/ репозитория"
            ))
        });
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let around = exe.ancestors().skip(1).flat_map(|dir| {
        [
            dir.join("modules"),
            dir.join("share/maincraft-show/modules"),
        ]
    });
    std::iter::once(PathBuf::from("modules"))
        .chain(around)
        .find_map(|dir| found(&dir))
        .ok_or_else(|| {
            ConfigError("не найден каталог modules/ с оверлеем: укажите SHOW_STATIC_ROOT".into())
        })
}
