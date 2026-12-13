//! Настройки из окружения (файл .env + переменные процесса), как `modules/show-service/src/config.js`.
//! Ошибки называют переменную, но не значение.

use std::path::PathBuf;

use crate::env::Env;
use crate::protocol::Role;
use crate::token::{secret_ok, MIN_SECRET_BYTES};

pub const SERVICE_NAME: &str = "maincraft-show";
/// Версия протокола сервиса для клиентов: как у Node (`0.1.0`), чтобы сайт и проверки не различали реализации.
pub const SERVICE_VERSION: &str = "0.1.0";
pub const API_PREFIX: &str = "/api/v1";
pub const BRIDGE_PATH: &str = "/api/v1/bridge";

#[derive(Debug)]
pub struct ConfigError(pub String);

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone)]
pub struct UpstreamCfg {
    pub url: String,
    pub token: Option<String>,
    pub secret: Option<String>,
    pub token_ttl_sec: i64,
    /// Роль у моста плагина: operator (выпущенный токен) или роль из готового SHOW_BRIDGE_TOKEN.
    pub role: Role,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub api_secret: String,
    pub upstream: UpstreamCfg,
    pub cors: Vec<String>,
    pub ws_origins: Option<Vec<String>>,
    pub events_keep: usize,
    pub rest_control_per_sec: f64,
    pub static_root: PathBuf,
    /// Кто переключает режим: app (как в Node) или только operator.
    pub mode_role: Role,
    /// Файл долгих ключей оверлея (только чтение, отзыв — удалить строку).
    pub overlay_keys_file: Option<PathBuf>,
    /// Выдача и отзыв ключей оверлея через REST (веб-панель, роль operator).
    pub overlay_keys_manage: bool,
    /// ИИ-Директор (SHOW_DIRECTOR=1): Node-помощник с кодом Директора из modules/, см. director.rs.
    pub director: Option<DirectorCfg>,
}

/// Настройки Директора и помощника. Секретов здесь нет: помощнику уходят только они и переменные LLM.
#[derive(Debug, Clone)]
pub struct DirectorCfg {
    /// Программа Node (имя в PATH или путь).
    pub node: PathBuf,
    /// Скрипт помощника (rust/director-sidecar/sidecar.mjs).
    pub script: PathBuf,
    /// Каталог modules/ с кодом Директора (тот же, что раздаётся как статика).
    pub modules: PathBuf,
    pub seed: String,
    pub labels: bool,
    pub stress_mobs: i64,
    pub max_alive: i64,
    pub llm_deadline_ms: i64,
    pub llm_timeout_ms: i64,
    /// Окружение помощника: PATH, HOME, NODE_*-переменные не передаются; только CE_LLM_* и ключ, который они называют.
    pub child_env: Vec<(String, String)>,
}

/// Переменные LLM, которые помощник читает сам (character-engine/src/llm.js, clientFromEnv).
const LLM_VARS: [&str; 4] = [
    "CE_LLM_PROVIDER",
    "CE_LLM_BASE_URL",
    "CE_LLM_MODEL",
    "CE_LLM_KEY_ENV",
];
const LLM_PROVIDERS: [&str; 4] = ["none", "anthropic", "openai", "ollama"];

fn find_in_path(name: &str, path: Option<&String>) -> Option<PathBuf> {
    if name.contains('/') {
        let p = PathBuf::from(name);
        return p.is_file().then_some(p);
    }
    path?
        .split(':')
        .filter(|d| !d.is_empty())
        .map(|d| PathBuf::from(d).join(name))
        .find(|p| p.is_file())
}

fn director_from_env(env: &Env, modules: &std::path::Path) -> Result<DirectorCfg, ConfigError> {
    let seed = env
        .get("SHOW_DIRECTOR_SEED")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "show".into());
    if seed.chars().count() > 64 {
        return Err(ConfigError(
            "SHOW_DIRECTOR_SEED: не длиннее 64 символов".into(),
        ));
    }
    if !modules.join("show-service/src/director-host.js").is_file() {
        return Err(ConfigError("SHOW_DIRECTOR=1: в каталоге modules/ (SHOW_STATIC_ROOT) нет show-service/src/director-host.js — код Директора нужен помощнику".into()));
    }
    let script = match env.get("SHOW_DIRECTOR_SIDECAR").filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => modules
            .parent()
            .map(|r| r.join("rust/director-sidecar/sidecar.mjs"))
            .unwrap_or_default(),
    };
    if !script.is_file() {
        return Err(ConfigError("SHOW_DIRECTOR_SIDECAR: нет скрипта помощника Директора (rust/director-sidecar/sidecar.mjs)".into()));
    }
    let node_name = env
        .get("SHOW_DIRECTOR_NODE")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "node".into());
    let node = find_in_path(&node_name, env.get("PATH")).ok_or_else(|| {
        ConfigError("SHOW_DIRECTOR=1: не найден Node.js (SHOW_DIRECTOR_NODE или node в PATH); Директор работает в помощнике на Node 22+".into())
    })?;
    let provider = env
        .get("CE_LLM_PROVIDER")
        .filter(|s| !s.is_empty())
        .map(|s| s.as_str())
        .unwrap_or("none");
    if !LLM_PROVIDERS.contains(&provider) {
        return Err(ConfigError(
            "CE_LLM_PROVIDER: none, anthropic, openai или ollama".into(),
        ));
    }
    // помощник падал бы при каждом запуске (LlmClient требует модель): лучше сказать сразу
    if (provider == "openai" || provider == "ollama")
        && env.get("CE_LLM_MODEL").is_none_or(|m| m.is_empty())
    {
        return Err(ConfigError(format!(
            "CE_LLM_PROVIDER={provider}: нужна CE_LLM_MODEL (имя модели)"
        )));
    }
    let mut child_env: Vec<(String, String)> = Vec::new();
    if provider != "none" {
        for k in LLM_VARS {
            if let Some(v) = env.get(k).filter(|s| !s.is_empty()) {
                child_env.push((k.to_string(), v.clone()));
            }
        }
        let key_env = env
            .get("CE_LLM_KEY_ENV")
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| {
                if provider == "openai" {
                    "OPENAI_API_KEY".into()
                } else {
                    "OPUS_API_KEY".into()
                }
            });
        // ключ LLM — не секрет сервиса: SHOW_API_SECRET и секрет моста помощнику не уходят никогда
        if key_env.starts_with("SHOW_") || key_env.starts_with("MAINCRAFT_") {
            return Err(ConfigError(
                "CE_LLM_KEY_ENV: имя переменной с ключом LLM, не секрет сервиса".into(),
            ));
        }
        if let Some(v) = env.get(&key_env).filter(|s| !s.is_empty()) {
            child_env.push((key_env, v.clone()));
        }
    }
    Ok(DirectorCfg {
        node,
        script,
        modules: modules.to_path_buf(),
        seed,
        // дебаг-подписи видны в игре и в OBS: по умолчанию выключены, как у Node-сервиса
        labels: flag(env, "SHOW_DIRECTOR_LABELS", false)?,
        stress_mobs: int(env, "SHOW_DIRECTOR_STRESS", 0, 0, 64)?,
        max_alive: int(env, "SHOW_DIRECTOR_MAX_ALIVE", 30, 1, 64)?,
        llm_deadline_ms: int(env, "SHOW_LLM_DEADLINE_MS", 1500, 100, 60_000)?,
        llm_timeout_ms: int(env, "SHOW_LLM_TIMEOUT_MS", 4000, 200, 60_000)?,
        child_env,
    })
}

fn int(env: &Env, name: &str, def: i64, min: i64, max: i64) -> Result<i64, ConfigError> {
    match env.get(name).map(|s| s.as_str()) {
        None | Some("") => Ok(def),
        Some(raw) => {
            let t = raw.trim();
            let n = t.parse::<i64>().ok().or_else(|| {
                t.parse::<f64>()
                    .ok()
                    .filter(|f| f.fract() == 0.0 && f.abs() < 9e15)
                    .map(|f| f as i64)
            });
            match n {
                Some(n) if n >= min && n <= max => Ok(n),
                _ => Err(ConfigError(format!("{name}: целое от {min} до {max}"))),
            }
        }
    }
}

pub fn flag(env: &Env, name: &str, def: bool) -> Result<bool, ConfigError> {
    match env.get(name).map(|s| s.as_str()) {
        None | Some("") => Ok(def),
        Some(raw) => match raw.to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => Ok(true),
            "0" | "false" | "no" | "off" => Ok(false),
            _ => Err(ConfigError(format!("{name}: 1 или 0"))),
        },
    }
}

fn list(raw: Option<&String>) -> Option<Vec<String>> {
    let items: Vec<String> = raw?
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if items.is_empty() {
        None
    } else {
        Some(items)
    }
}

fn ws_url_ok(u: &str) -> bool {
    let rest = match u.strip_prefix("ws://").or_else(|| u.strip_prefix("wss://")) {
        Some(r) => r,
        None => return false,
    };
    match rest.find('/') {
        Some(p) if p > 0 => {
            !rest[..p].chars().any(char::is_whitespace)
                && !rest[p..].chars().any(char::is_whitespace)
        }
        _ => false,
    }
}

/// Корень статики (modules/ с оверлеем): SHOW_STATIC_ROOT, иначе ./modules, рядом с бинарником или в репозитории.
fn static_root(env: &Env) -> Result<PathBuf, ConfigError> {
    if let Some(p) = env.get("SHOW_STATIC_ROOT").filter(|s| !s.is_empty()) {
        let pb = PathBuf::from(p);
        if !pb.join("stream-overlay").is_dir() {
            return Err(ConfigError(
                "SHOW_STATIC_ROOT: каталог modules/ с stream-overlay/".into(),
            ));
        }
        return pb
            .canonicalize()
            .map_err(|_| ConfigError("SHOW_STATIC_ROOT: каталог не читается".into()));
    }
    let mut candidates = vec![PathBuf::from("modules")];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("modules"));
            candidates.push(dir.join("../share/maincraft-show/modules"));
            candidates.push(dir.join("../../../modules"));
            candidates.push(dir.join("../../../../modules"));
        }
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../modules"));
    for c in candidates {
        if c.join("stream-overlay").is_dir() {
            if let Ok(p) = c.canonicalize() {
                return Ok(p);
            }
        }
    }
    // без оверлея сервис всё равно работает: /m/… отдаст 404
    Ok(PathBuf::from("modules"))
}

pub fn config_from_env(env: &Env) -> Result<Config, ConfigError> {
    let api_secret = env.get("SHOW_API_SECRET").cloned().unwrap_or_default();
    if !secret_ok(&api_secret) {
        return Err(ConfigError(format!(
            "SHOW_API_SECRET: нужен секрет от {MIN_SECRET_BYTES} байт (maincraft-show gen-secret)"
        )));
    }
    let url = env.get("SHOW_BRIDGE_URL").cloned().unwrap_or_default();
    if !ws_url_ok(&url) {
        return Err(ConfigError(
            "SHOW_BRIDGE_URL: адрес моста плагина, например ws://127.0.0.1:8765/bridge".into(),
        ));
    }
    let token = env
        .get("SHOW_BRIDGE_TOKEN")
        .filter(|s| !s.is_empty())
        .cloned();
    let bridge_secret = env
        .get("MAINCRAFT_BRIDGE_SECRET")
        .filter(|s| !s.is_empty())
        .cloned();
    if token.is_none() && bridge_secret.is_none() {
        return Err(ConfigError("нужен SHOW_BRIDGE_TOKEN (токен роли operator) или MAINCRAFT_BRIDGE_SECRET (сервис выпустит токен сам)".into()));
    }
    // с готовым токеном роль берётся из него (с app сервис работает, но control.mode наверху получит forbidden)
    let up_role = match &token {
        Some(t) => crate::token::token_role(t).ok_or_else(|| {
            ConfigError("SHOW_BRIDGE_TOKEN: токен испорчен или с незнакомой ролью".into())
        })?,
        None => Role::Operator,
    };
    if let Some(bs) = &bridge_secret {
        if !secret_ok(bs) {
            return Err(ConfigError(format!(
                "MAINCRAFT_BRIDGE_SECRET: секрет от {MIN_SECRET_BYTES} байт"
            )));
        }
        if *bs == api_secret {
            return Err(ConfigError("SHOW_API_SECRET и MAINCRAFT_BRIDGE_SECRET должны различаться: токен оверлея не должен открывать мост плагина".into()));
        }
    }
    if flag(env, "SHOW_DONATIONS", false)? {
        return Err(ConfigError(
            "SHOW_DONATIONS=1: очередь донатов в Rust-версии ещё не перенесена; запустите её Node-сервисом (scripts/show-service.mjs) или оставьте SHOW_DONATIONS=0".into(),
        ));
    }
    // Режим clean ↔ show меняет только operator, как у Node-сервиса и моста плагина: токен сайта (app) SHOW MODE
    // не включает. Переменная осталась для старых .env: допустимо только operator.
    let mode_role = match env.get("SHOW_MODE_ROLE").map(|s| s.as_str()) {
        None | Some("") | Some("operator") => Role::Operator,
        Some("app") => return Err(ConfigError("SHOW_MODE_ROLE=app больше не поддерживается: режим clean ↔ show меняет только токен operator (как у Node-сервиса и плагина); уберите переменную".into())),
        _ => return Err(ConfigError("SHOW_MODE_ROLE: только operator".into())),
    };
    let overlay_keys_file = env
        .get("SHOW_OVERLAY_KEYS_FILE")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let overlay_keys_manage = flag(env, "SHOW_OVERLAY_KEYS_MANAGE", false)?;
    if overlay_keys_manage && overlay_keys_file.is_none() {
        return Err(ConfigError("SHOW_OVERLAY_KEYS_MANAGE=1: нужен SHOW_OVERLAY_KEYS_FILE (файл, который сервису можно писать)".into()));
    }
    let static_root = static_root(env)?;
    let director = if flag(env, "SHOW_DIRECTOR", false)? {
        Some(director_from_env(env, &static_root)?)
    } else {
        None
    };
    Ok(Config {
        host: env
            .get("SHOW_HTTP_HOST")
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".into()),
        port: int(env, "SHOW_HTTP_PORT", 8790, 0, 65535)? as u16,
        api_secret,
        upstream: UpstreamCfg {
            url,
            token,
            secret: bridge_secret,
            token_ttl_sec: 12 * 3600,
            role: up_role,
        },
        cors: list(env.get("SHOW_CORS_ORIGINS")).unwrap_or_else(|| vec!["*".into()]),
        ws_origins: list(env.get("SHOW_WS_ORIGINS")),
        events_keep: int(env, "SHOW_EVENTS_KEEP", 500, 10, 10_000)? as usize,
        rest_control_per_sec: 2.0,
        static_root,
        mode_role,
        overlay_keys_file,
        overlay_keys_manage,
        director,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Env {
        let mut e = Env::new();
        e.insert("SHOW_API_SECRET".into(), "a".repeat(40));
        e.insert(
            "SHOW_BRIDGE_URL".into(),
            "ws://127.0.0.1:8765/bridge".into(),
        );
        e.insert("MAINCRAFT_BRIDGE_SECRET".into(), "b".repeat(40));
        e
    }

    #[test]
    fn defaults_and_errors() {
        let c = config_from_env(&base()).unwrap();
        assert_eq!(c.port, 8790);
        assert_eq!(c.host, "127.0.0.1");
        assert_eq!(c.cors, vec!["*"]);
        assert_eq!(c.mode_role, Role::Operator);
        assert_eq!(
            c.upstream.role,
            Role::Operator,
            "к плагину — ролью operator, как Node-сервис"
        );
        let mut e = base();
        e.insert("MAINCRAFT_BRIDGE_SECRET".into(), "a".repeat(40));
        let err = config_from_env(&e).unwrap_err().0;
        assert!(err.contains("различаться") && !err.contains(&"a".repeat(40)));
        let mut e = base();
        e.insert("SHOW_HTTP_PORT".into(), "99999".into());
        assert!(config_from_env(&e)
            .unwrap_err()
            .0
            .starts_with("SHOW_HTTP_PORT"));
        let mut e = base();
        e.insert("SHOW_BRIDGE_URL".into(), "http://x/".into());
        assert!(config_from_env(&e).is_err());
        let mut e = base();
        e.remove("MAINCRAFT_BRIDGE_SECRET");
        assert!(config_from_env(&e).is_err());
        let mut e = base();
        e.insert("SHOW_MODE_ROLE".into(), "operator".into());
        assert_eq!(config_from_env(&e).unwrap().mode_role, Role::Operator);
        let mut e = base();
        e.insert("SHOW_OVERLAY_KEYS_MANAGE".into(), "1".into());
        assert!(config_from_env(&e)
            .unwrap_err()
            .0
            .starts_with("SHOW_OVERLAY_KEYS_MANAGE"));
        e.insert("SHOW_OVERLAY_KEYS_FILE".into(), "/tmp/k".into());
        assert!(config_from_env(&e).unwrap().overlay_keys_manage);
        let mut e = base();
        e.insert("SHOW_MODE_ROLE".into(), "app".into());
        assert!(config_from_env(&e).unwrap_err().0.contains("operator"));
        // готовый токен моста: роль из него; мусор — ошибка настроек
        let mut e = base();
        e.remove("MAINCRAFT_BRIDGE_SECRET");
        let now = 1_800_000_000;
        let t =
            crate::token::issue_token(&"c".repeat(40), Role::App, now + 600, None, now).unwrap();
        e.insert("SHOW_BRIDGE_TOKEN".into(), t);
        assert_eq!(config_from_env(&e).unwrap().upstream.role, Role::App);
        e.insert("SHOW_BRIDGE_TOKEN".into(), "мусор".into());
        assert!(config_from_env(&e).is_err());
    }

    #[test]
    fn director_sidecar() {
        let mut e = base();
        let modules = concat!(env!("CARGO_MANIFEST_DIR"), "/../../modules");
        e.insert("SHOW_STATIC_ROOT".into(), modules.into());
        assert!(
            config_from_env(&e).unwrap().director.is_none(),
            "по умолчанию выключен"
        );
        e.insert("SHOW_DIRECTOR".into(), "1".into());
        // Node — любой исполняемый файл: config проверяет только, что он есть
        e.insert("SHOW_DIRECTOR_NODE".into(), "/bin/sh".into());
        let d = config_from_env(&e).unwrap().director.unwrap();
        assert_eq!(d.seed, "show");
        assert!(
            !d.labels,
            "подписи над мобами по умолчанию выключены (эфир)"
        );
        assert_eq!((d.stress_mobs, d.max_alive), (0, 30));
        assert!(d.script.ends_with("rust/director-sidecar/sidecar.mjs"));
        assert!(d.child_env.is_empty(), "без LLM помощнику не уходит ничего");
        // LLM: только переменные CE_LLM_* и ключ, который они называют
        e.insert("CE_LLM_PROVIDER".into(), "openai".into());
        assert!(config_from_env(&e).unwrap_err().0.contains("CE_LLM_MODEL"));
        e.insert("CE_LLM_MODEL".into(), "m".into());
        e.insert("OPENAI_API_KEY".into(), "k".into());
        e.insert("OPUS_API_KEY".into(), "чужой".into());
        let d = config_from_env(&e).unwrap().director.unwrap();
        let keys: Vec<&str> = d.child_env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(
            keys,
            vec!["CE_LLM_PROVIDER", "CE_LLM_MODEL", "OPENAI_API_KEY"]
        );
        e.insert("CE_LLM_KEY_ENV".into(), "MAINCRAFT_BRIDGE_SECRET".into());
        assert!(config_from_env(&e)
            .unwrap_err()
            .0
            .starts_with("CE_LLM_KEY_ENV"));
        e.remove("CE_LLM_KEY_ENV");
        e.insert("SHOW_DIRECTOR_NODE".into(), "/нет/node".into());
        assert!(config_from_env(&e).unwrap_err().0.contains("Node.js"));
    }
}
