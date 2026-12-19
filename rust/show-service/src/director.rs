//! ИИ-Директор при Rust-сервисе (SHOW_DIRECTOR=1). Логика Директора живёт в modules/ (ai-director,
//! character-engine, show-service/director-host.js) и сейчас меняется в PR #8 (M16, «мобы как Чужой»), поэтому
//! сервис не переписывает её на Rust, а запускает Node-помощника `rust/director-sidecar/sidecar.mjs` с тем же
//! DirectorHost, что у Node-сервиса. Связь — строки JSON через stdin/stdout (протокол — в link.mjs).
//!
//! ```text
//!   плагин ──мир, bot.status, режим──▶ сервис ──world/bot/mode/link──▶ помощник (DirectorHost, 20 Гц)
//!   плагин ◀──control.director (кадр, срез)── сервис ◀──control──────── помощник
//!   оверлеи ◀──director.state, persona.update── сервис ◀──publish────── помощник
//! ```
//!
//! Что держит сервис, а не помощник:
//! - секреты: помощник не получает ни SHOW_API_SECRET, ни секрет моста (окружение очищается), наверх ходит сервис;
//! - CLEAN RUN: control.director от помощника в clean отклоняется (clean_mode), publish не пересылается;
//! - живучесть: помощник упал или завис с закрытым stdout — перезапуск с паузой 0,5→8 с; сервис без Директора
//!   продолжает работать как обычно.

use std::collections::VecDeque;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use crate::config::DirectorCfg;

/// Строка от помощника длиннее — помощник считается сломанным и перезапускается.
pub const MAX_LINE: usize = 1 << 20;
pub const BACKOFF_MIN_MS: u64 = 500;
pub const BACKOFF_MAX_MS: u64 = 8000;
/// Помощник прожил столько — пауза перед следующим перезапуском снова минимальная.
pub const STABLE_AFTER: Duration = Duration::from_secs(30);
/// Мир помощнику — не чаще (цикл DirectorHost 20 Гц).
pub const WORLD_EVERY: Duration = Duration::from_millis(50);
/// Что помощник может отправить вниз оверлеям.
pub const PUBLISH_TYPES: [&str; 2] = ["director.state", "persona.update"];
const ID_MAX: usize = 64;
/// Последних действий Директора в /api/v1/director.
pub const RECENT_KEEP: usize = 30;

/// Изменение настроек из панели (POST /api/v1/director/settings). Пределы — те же, что у переменных SHOW_*.
#[derive(Debug, Default, PartialEq)]
pub struct Patch {
    /// Сначала вернуть всё к значениям из окружения, потом применить остальное.
    pub reset: bool,
    pub paused: Option<bool>,
    pub labels: Option<bool>,
    pub stress_mobs: Option<i64>,
    pub max_alive: Option<i64>,
    pub llm_deadline_ms: Option<i64>,
    pub llm_timeout_ms: Option<i64>,
}

/// Поля, которые оператор меняет без правки конфигов. Зерно, Node, скрипт, провайдер и ключ модели — только в окружении.
pub const SETTINGS_FIELDS: [&str; 7] = [
    "reset",
    "paused",
    "labels",
    "stressMobs",
    "maxAlive",
    "llmDeadlineMs",
    "llmTimeoutMs",
];

/// Разбор тела запроса. Ошибка — (причина, поле): bad_request (пусто), unknown_field, bad_value.
pub fn parse_patch(b: &Map<String, Value>) -> Result<Patch, (&'static str, String)> {
    if b.is_empty() {
        return Err(("bad_request", String::new()));
    }
    let mut p = Patch::default();
    for (k, v) in b {
        let bad = || ("bad_value", k.clone());
        let int = |lo: i64, hi: i64| -> Result<i64, (&'static str, String)> {
            v.as_i64().filter(|n| (lo..=hi).contains(n)).ok_or_else(bad)
        };
        match k.as_str() {
            "reset" => p.reset = v.as_bool().filter(|b| *b).ok_or_else(bad)?,
            "paused" => p.paused = Some(v.as_bool().ok_or_else(bad)?),
            "labels" => p.labels = Some(v.as_bool().ok_or_else(bad)?),
            "stressMobs" => p.stress_mobs = Some(int(0, 64)?),
            "maxAlive" => p.max_alive = Some(int(1, 64)?),
            "llmDeadlineMs" => p.llm_deadline_ms = Some(int(100, 60_000)?),
            "llmTimeoutMs" => p.llm_timeout_ms = Some(int(200, 60_000)?),
            _ => return Err(("unknown_field", k.chars().take(64).collect())),
        }
    }
    Ok(p)
}

/// Настройки, которые видит панель (без путей, окружения и ключей).
pub fn settings_json(cfg: &DirectorCfg) -> Value {
    json!({
        "seed": cfg.seed,
        "labels": cfg.labels,
        "stressMobs": cfg.stress_mobs,
        "maxAlive": cfg.max_alive,
        "llmDeadlineMs": cfg.llm_deadline_ms,
        "llmTimeoutMs": cfg.llm_timeout_ms,
    })
}

/// Сообщение помощника после разбора.
#[derive(Debug, PartialEq)]
pub enum FromSidecar {
    Ready,
    Control {
        id: String,
        d: Map<String, Value>,
    },
    Publish {
        t: &'static str,
        d: Value,
        log: bool,
    },
    Status(Value),
    Log(String),
}

/// Разбор строки помощника. Ошибка — короткая причина для счётчика.
pub fn parse_line(text: &str) -> Result<FromSidecar, &'static str> {
    if text.len() > MAX_LINE {
        return Err("too_long");
    }
    let v: Value = serde_json::from_str(text).map_err(|_| "bad_json")?;
    let m = v.as_object().ok_or("bad_json")?;
    let t = m.get("t").and_then(|t| t.as_str()).ok_or("no_type")?;
    match t {
        "ready" => Ok(FromSidecar::Ready),
        "control" => {
            let id = match m.get("id") {
                Some(Value::String(s)) if !s.is_empty() && s.len() <= ID_MAX => s.clone(),
                _ => return Err("bad_id"),
            };
            let mut d = match m.get("d") {
                Some(Value::Object(d)) => d.clone(),
                _ => return Err("bad_control"),
            };
            d.remove("requestId");
            Ok(FromSidecar::Control { id, d })
        }
        "publish" => {
            let ty = m.get("type").and_then(|t| t.as_str()).unwrap_or("");
            let t = *PUBLISH_TYPES
                .iter()
                .find(|p| **p == ty)
                .ok_or("bad_publish")?;
            let d = match m.get("d") {
                Some(d @ Value::Object(_)) => d.clone(),
                _ => return Err("bad_publish"),
            };
            let log = m.get("log").and_then(|l| l.as_bool()).unwrap_or(true);
            Ok(FromSidecar::Publish { t, d, log })
        }
        "status" => match m.get("d") {
            Some(d @ Value::Object(_)) => Ok(FromSidecar::Status(d.clone())),
            _ => Err("bad_status"),
        },
        "log" => {
            let line = m.get("line").and_then(|l| l.as_str()).ok_or("bad_log")?;
            Ok(FromSidecar::Log(line.chars().take(500).collect()))
        }
        _ => Err("unknown_type"),
    }
}

/// Первое сообщение помощнику: настройки Директора и текущее состояние сервиса.
pub fn init_message(
    cfg: &DirectorCfg,
    paused: bool,
    mode: &str,
    link: bool,
    bot: Option<&Value>,
) -> Value {
    json!({
        "t": "init",
        "cfg": settings_json(cfg),
        "paused": paused,
        "mode": mode,
        "link": link,
        "bot": bot.cloned().unwrap_or(Value::Null),
    })
}

/// События процесса помощника — в ядро сервиса.
pub enum SidecarEvent {
    Line { gen: u64, text: String },
    Exit { gen: u64, how: String },
}

/// Запуск помощника: stdin — канал строк из ядра, stdout — строки в ядро, stderr — в журнал сервиса как есть.
/// Окружение очищено: только PATH (чтобы Node нашёл себя), HOME, MAINCRAFT_MODULES и переменные LLM.
pub fn spawn(
    cfg: &DirectorCfg,
    gen: u64,
    path_env: Option<&str>,
    sink: impl Fn(SidecarEvent) + Send + Sync + 'static,
) -> Result<(mpsc::UnboundedSender<String>, Option<u32>), String> {
    let mut cmd = tokio::process::Command::new(&cfg.node);
    cmd.arg(&cfg.script)
        .env_clear()
        .env("MAINCRAFT_MODULES", &cfg.modules)
        .env("NODE_ENV", "production")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    if let Some(p) = path_env {
        cmd.env("PATH", p);
    }
    if let Ok(h) = std::env::var("HOME") {
        cmd.env("HOME", h);
    }
    for (k, v) in &cfg.child_env {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    let mut stdin = child.stdin.take().ok_or("нет stdin")?;
    let stdout = child.stdout.take().ok_or("нет stdout")?;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(mut line) = rx.recv().await {
            line.push('\n');
            if stdin.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
        // канал закрыт (остановка сервиса или новый помощник) — stdin закрывается, помощник выходит сам
        let _ = stdin.shutdown().await;
    });
    let sink = std::sync::Arc::new(sink);
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::with_capacity(4096);
        let mut broken = None;
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf).await {
                Ok(0) => break,
                Ok(_) => {
                    if buf.len() > MAX_LINE {
                        broken = Some("строка длиннее 1 МиБ");
                        break;
                    }
                    let text = String::from_utf8_lossy(&buf).trim_end().to_string();
                    if !text.is_empty() {
                        sink(SidecarEvent::Line { gen, text });
                    }
                }
                Err(_) => break,
            }
        }
        if broken.is_some() {
            let _ = child.start_kill();
        }
        let how = match tokio::time::timeout(Duration::from_secs(3), child.wait()).await {
            Ok(Ok(st)) => match (st.code(), broken) {
                (_, Some(b)) => b.to_string(),
                (Some(c), None) => format!("код {c}"),
                (None, None) => {
                    use std::os::unix::process::ExitStatusExt;
                    format!("сигнал {}", st.signal().unwrap_or(0))
                }
            },
            Ok(Err(e)) => e.to_string(),
            Err(_) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                "stdout закрыт, процесс завис — остановлен".to_string()
            }
        };
        sink(SidecarEvent::Exit { gen, how });
    });
    Ok((tx, pid))
}

/// Состояние помощника в ядре сервиса.
pub struct Sidecar {
    pub cfg: DirectorCfg,
    /// Настройки из окружения: к ним возвращает {"reset": true}.
    pub boot: DirectorCfg,
    /// Пауза из панели: помощник держит Директора остановленным, сервис не пропускает его кадры.
    pub paused: bool,
    /// Последние действия: запуски и выходы помощника, вкл/выкл сцены, решения оператора.
    pub recent: VecDeque<Value>,
    pub last_active: Option<bool>,
    pub gen: u64,
    pub tx: Option<mpsc::UnboundedSender<String>>,
    pub pid: Option<u32>,
    pub started: Option<Instant>,
    pub restart_at: Option<Instant>,
    pub backoff_ms: u64,
    pub ready: bool,
    pub status: Option<Value>,
    pub world_dirty: bool,
    pub world_sent: Option<Instant>,
    pub last_exit: Option<String>,
    pub stats: SidecarStats,
}

#[derive(Default, Debug)]
pub struct SidecarStats {
    pub starts: u64,
    pub exits: u64,
    pub spawn_failed: u64,
    pub bad_lines: u64,
    pub controls: u64,
    pub clean_refused: u64,
    pub published: u64,
    pub clean_dropped: u64,
    pub publish_failed: u64,
    pub paused_refused: u64,
    pub paused_dropped: u64,
}

impl Sidecar {
    pub fn new(cfg: DirectorCfg) -> Sidecar {
        Sidecar {
            boot: cfg.clone(),
            cfg,
            paused: false,
            recent: VecDeque::new(),
            last_active: None,
            gen: 0,
            tx: None,
            pid: None,
            started: None,
            restart_at: None,
            backoff_ms: BACKOFF_MIN_MS,
            ready: false,
            status: None,
            world_dirty: true,
            world_sent: None,
            last_exit: None,
            stats: SidecarStats::default(),
        }
    }

    pub fn alive(&self) -> bool {
        self.tx.is_some()
    }

    /// Строка помощнику; false — помощника нет.
    pub fn send(&self, v: &Value) -> bool {
        match &self.tx {
            Some(tx) => tx.send(v.to_string()).is_ok(),
            None => false,
        }
    }

    /// Помощник вышел: следующий запуск — через паузу, она растёт, пока помощник падает сразу.
    pub fn exited(&mut self, how: String) {
        self.tx = None;
        self.pid = None;
        self.ready = false;
        self.status = None;
        self.stats.exits += 1;
        self.last_exit = Some(how);
        if self.started.is_some_and(|s| s.elapsed() >= STABLE_AFTER) {
            self.backoff_ms = BACKOFF_MIN_MS;
        }
        self.restart_at = Some(Instant::now() + Duration::from_millis(self.backoff_ms));
        self.backoff_ms = (self.backoff_ms * 2).min(BACKOFF_MAX_MS);
    }

    /// Запись в «последние действия» (at — мс Unix, by — кто из операторов, если это его решение).
    pub fn note(&mut self, at: i64, kind: &str, text: String, by: Option<&str>) {
        let mut v = json!({ "at": at, "kind": kind, "text": text });
        if let Some(b) = by.filter(|b| !b.is_empty()) {
            v["by"] = b.chars().take(64).collect::<String>().into();
        }
        self.recent.push_back(v);
        while self.recent.len() > RECENT_KEEP {
            self.recent.pop_front();
        }
    }

    /// Применить изменение настроек; возвращает имена изменённых полей (пусто — всё и так было так).
    pub fn apply(&mut self, p: &Patch) -> Vec<&'static str> {
        let before = (settings_json(&self.cfg), self.paused);
        if p.reset {
            let (node, script, modules, child_env) = (
                self.cfg.node.clone(),
                self.cfg.script.clone(),
                self.cfg.modules.clone(),
                self.cfg.child_env.clone(),
            );
            self.cfg = DirectorCfg {
                node,
                script,
                modules,
                child_env,
                ..self.boot.clone()
            };
            self.paused = false;
        }
        if let Some(v) = p.paused {
            self.paused = v;
        }
        if let Some(v) = p.labels {
            self.cfg.labels = v;
        }
        if let Some(v) = p.stress_mobs {
            self.cfg.stress_mobs = v;
        }
        if let Some(v) = p.max_alive {
            self.cfg.max_alive = v;
        }
        if let Some(v) = p.llm_deadline_ms {
            self.cfg.llm_deadline_ms = v;
        }
        if let Some(v) = p.llm_timeout_ms {
            self.cfg.llm_timeout_ms = v;
        }
        let after = settings_json(&self.cfg);
        let mut changed: Vec<&'static str> = SETTINGS_FIELDS[2..]
            .iter()
            .copied()
            .filter(|k| before.0[*k] != after[*k])
            .collect();
        if before.1 != self.paused {
            changed.insert(0, "paused");
        }
        changed
    }

    /// Строка помощнику после apply: новые настройки без перезапуска процесса.
    pub fn config_message(&self) -> Value {
        json!({ "t": "config", "cfg": settings_json(&self.cfg), "paused": self.paused })
    }

    /// Какие настройки сейчас отличаются от окружения.
    pub fn changed_from_boot(&self) -> Vec<&'static str> {
        let (a, b) = (settings_json(&self.cfg), settings_json(&self.boot));
        SETTINGS_FIELDS[2..]
            .iter()
            .copied()
            .filter(|k| a[*k] != b[*k])
            .collect()
    }

    /// Провайдер реплик (только имя: адрес и ключ модели наружу не отдаются).
    pub fn llm_provider(&self) -> String {
        self.cfg
            .child_env
            .iter()
            .find(|(k, _)| k == "CE_LLM_PROVIDER")
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| "none".into())
    }

    /// Для /api/v1/director: состояние, настройки и последние действия.
    pub fn report(&self) -> Value {
        let mut v = self.state();
        v["paused"] = self.paused.into();
        v["settings"] = settings_json(&self.cfg);
        v["defaults"] = settings_json(&self.boot);
        v["changed"] = json!(self.changed_from_boot());
        v["llmProvider"] = self.llm_provider().into();
        v["recent"] = Value::Array(self.recent.iter().cloned().collect());
        v
    }

    /// Для /api/v1/state: то, что прислал DirectorHost, и состояние самого помощника.
    pub fn state(&self) -> Value {
        let mut v = match &self.status {
            Some(Value::Object(m)) => m.clone(),
            _ => {
                let mut m = Map::new();
                m.insert("enabled".into(), true.into());
                m.insert("active".into(), false.into());
                m
            }
        };
        let s = &self.stats;
        v.insert(
            "process".into(),
            json!({
                "state": if self.ready { "running" } else if self.alive() { "starting" } else { "restarting" },
                "pid": self.pid,
                "starts": s.starts,
                "exits": s.exits,
                "spawnFailed": s.spawn_failed,
                "lastExit": self.last_exit,
                "badLines": s.bad_lines,
                "controls": s.controls,
                "cleanRefused": s.clean_refused,
                "published": s.published,
                "cleanDropped": s.clean_dropped,
                "publishFailed": s.publish_failed,
                "pausedRefused": s.paused_refused,
                "pausedDropped": s.paused_dropped,
            }),
        );
        Value::Object(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_lines() {
        assert_eq!(parse_line(r#"{"t":"ready"}"#), Ok(FromSidecar::Ready));
        match parse_line(
            r#"{"t":"control","id":"d1","d":{"op":"terrain","requestId":"x"},"timeoutMs":8000}"#,
        ) {
            Ok(FromSidecar::Control { id, d }) => {
                assert_eq!(id, "d1");
                assert!(!d.contains_key("requestId"), "requestId ставит сервис");
                assert_eq!(d["op"], "terrain");
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(
            parse_line(r#"{"t":"control","id":"","d":{}}"#),
            Err("bad_id")
        );
        assert_eq!(
            parse_line(&format!(
                r#"{{"t":"control","id":"{}","d":{{}}}}"#,
                "x".repeat(65)
            )),
            Err("bad_id")
        );
        assert_eq!(
            parse_line(r#"{"t":"control","id":"a","d":[1]}"#),
            Err("bad_control")
        );
        match parse_line(
            r#"{"t":"publish","type":"persona.update","d":{"entityId":3},"log":false}"#,
        ) {
            Ok(FromSidecar::Publish { t, log, .. }) => {
                assert_eq!(t, "persona.update");
                assert!(!log);
            }
            other => panic!("{other:?}"),
        }
        // помощник не может слать вниз ничего, кроме состояния Директора и карточек мобов
        for ty in [
            "chaos.event",
            "mode.state",
            "world.delta",
            "control.ack",
            "donation.event",
        ] {
            assert_eq!(
                parse_line(&format!(r#"{{"t":"publish","type":"{ty}","d":{{}}}}"#)),
                Err("bad_publish"),
                "{ty}"
            );
        }
        assert_eq!(
            parse_line(r#"{"t":"publish","type":"director.state","d":5}"#),
            Err("bad_publish")
        );
        assert!(matches!(
            parse_line(r#"{"t":"status","d":{"active":true}}"#),
            Ok(FromSidecar::Status(_))
        ));
        assert_eq!(parse_line(r#"{"t":"status","d":null}"#), Err("bad_status"));
        match parse_line(&format!(r#"{{"t":"log","line":"{}"}}"#, "я".repeat(900))) {
            Ok(FromSidecar::Log(l)) => assert_eq!(l.chars().count(), 500),
            other => panic!("{other:?}"),
        }
        assert_eq!(parse_line("не json"), Err("bad_json"));
        assert_eq!(parse_line("[1]"), Err("bad_json"));
        assert_eq!(parse_line(r#"{"x":1}"#), Err("no_type"));
        assert_eq!(parse_line(r#"{"t":"exec"}"#), Err("unknown_type"));
        assert_eq!(parse_line(&"x".repeat(MAX_LINE + 1)), Err("too_long"));
    }

    fn cfg() -> DirectorCfg {
        DirectorCfg {
            node: "node".into(),
            script: "s.mjs".into(),
            modules: "modules".into(),
            seed: "s".into(),
            labels: false,
            stress_mobs: 0,
            max_alive: 30,
            llm_deadline_ms: 1500,
            llm_timeout_ms: 4000,
            child_env: vec![],
        }
    }

    #[test]
    fn backoff_and_state() {
        let mut s = Sidecar::new(cfg());
        s.started = Some(Instant::now());
        let mut waits = vec![];
        for _ in 0..6 {
            let before = s.backoff_ms;
            s.exited("код 1".into());
            waits.push(before);
        }
        assert_eq!(waits, vec![500, 1000, 2000, 4000, 8000, 8000]);
        assert_eq!(s.stats.exits, 6);
        let st = s.state();
        assert_eq!(st["enabled"], true);
        assert_eq!(st["active"], false);
        assert_eq!(st["process"]["state"], "restarting");
        assert_eq!(st["process"]["lastExit"], "код 1");
        // прожил дольше STABLE_AFTER — пауза снова минимальная
        s.started = Some(Instant::now() - STABLE_AFTER - Duration::from_secs(1));
        s.exited("код 1".into());
        assert_eq!(s.backoff_ms, BACKOFF_MIN_MS * 2);
        let init = init_message(&s.cfg, false, "show", true, None);
        assert_eq!(init["cfg"]["maxAlive"], 30);
        assert_eq!(init["mode"], "show");
        assert!(init["bot"].is_null());
        assert!(!init.to_string().contains("secret"));
        assert_eq!(init["paused"], false);
    }

    fn body(s: &str) -> Map<String, Value> {
        serde_json::from_str(s).unwrap()
    }

    #[test]
    fn patch_parse() {
        let p = parse_patch(&body(
            r#"{"paused":true,"labels":true,"stressMobs":0,"maxAlive":64,"llmDeadlineMs":100,"llmTimeoutMs":60000}"#,
        ))
        .unwrap();
        assert_eq!(p.paused, Some(true));
        assert_eq!(p.max_alive, Some(64));
        assert_eq!(p.llm_timeout_ms, Some(60_000));
        assert!(parse_patch(&body(r#"{"reset":true}"#)).unwrap().reset);
        assert_eq!(
            parse_patch(&body("{}")),
            Err(("bad_request", String::new()))
        );
        for (b, field) in [
            (r#"{"maxAlive":0}"#, "maxAlive"),
            (r#"{"maxAlive":65}"#, "maxAlive"),
            (r#"{"maxAlive":12.5}"#, "maxAlive"),
            (r#"{"maxAlive":"12"}"#, "maxAlive"),
            (r#"{"stressMobs":-1}"#, "stressMobs"),
            (r#"{"llmDeadlineMs":99}"#, "llmDeadlineMs"),
            (r#"{"llmTimeoutMs":60001}"#, "llmTimeoutMs"),
            (r#"{"paused":"yes"}"#, "paused"),
            (r#"{"labels":1}"#, "labels"),
            (r#"{"reset":false}"#, "reset"),
        ] {
            assert_eq!(
                parse_patch(&body(b)),
                Err(("bad_value", field.to_string())),
                "{b}"
            );
        }
        // зерно, провайдер, ключ и пути из панели не меняются
        for f in [
            "seed",
            "provider",
            "CE_LLM_PROVIDER",
            "node",
            "script",
            "key",
        ] {
            assert_eq!(
                parse_patch(&body(&format!(r#"{{"{f}":"x"}}"#))),
                Err(("unknown_field", f.to_string()))
            );
        }
    }

    #[test]
    fn apply_reset_and_report() {
        let mut c = cfg();
        c.child_env = vec![
            ("CE_LLM_PROVIDER".into(), "anthropic".into()),
            ("CE_LLM_BASE_URL".into(), "https://u:p@llm.example".into()),
            ("OPUS_API_KEY".into(), "sk-test-NEVER-SHOWN".into()),
        ];
        let mut s = Sidecar::new(c);
        let ch = s.apply(&Patch {
            paused: Some(true),
            max_alive: Some(12),
            labels: Some(false),
            ..Patch::default()
        });
        assert_eq!(ch, vec!["paused", "maxAlive"], "labels и так false");
        assert!(s.paused);
        assert_eq!(s.cfg.max_alive, 12);
        assert_eq!(s.changed_from_boot(), vec!["maxAlive"]);
        let m = s.config_message();
        assert_eq!(m["t"], "config");
        assert_eq!(m["paused"], true);
        assert_eq!(m["cfg"]["maxAlive"], 12);
        let init = init_message(&s.cfg, s.paused, "clean", false, None);
        assert_eq!(
            init["paused"], true,
            "после перезапуска помощник остаётся на паузе"
        );
        assert_eq!(init["cfg"]["maxAlive"], 12);
        for i in 0..(RECENT_KEEP + 5) {
            s.note(i as i64, "test", format!("{i}"), Some("owner"));
        }
        let r = s.report();
        assert_eq!(r["recent"].as_array().unwrap().len(), RECENT_KEEP);
        assert_eq!(r["recent"][0]["text"], "5", "старые вытесняются");
        assert_eq!(r["recent"][0]["by"], "owner");
        assert_eq!(r["llmProvider"], "anthropic");
        assert_eq!(r["defaults"]["maxAlive"], 30);
        assert_eq!(r["paused"], true);
        let text = r.to_string();
        assert!(!text.contains("sk-test"), "ключ модели не показывается");
        assert!(
            !text.contains("llm.example"),
            "адрес модели не показывается"
        );
        assert!(!text.contains("s.mjs") && !text.contains("\"node\""));
        let ch = s.apply(&Patch {
            reset: true,
            ..Patch::default()
        });
        assert_eq!(ch, vec!["paused", "maxAlive"]);
        assert!(!s.paused);
        assert_eq!(s.cfg.max_alive, 30);
        assert_eq!(
            s.cfg.child_env.len(),
            3,
            "reset не трогает окружение помощника"
        );
        assert!(s.changed_from_boot().is_empty());
    }
}
