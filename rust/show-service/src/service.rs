//! Ядро сервиса: один поток событий (как событийный цикл Node), который владеет хабом для оверлея и сайта,
//! связью с плагином, журналом событий и последними сообщениями плагина. HTTP, WebSocket и сокет плагина только
//! передают сюда события и ждут ответы — блокировок в логике нет, порядок сообщений тот же, что у Node-сервиса.
//!
//! ```text
//!   плагин Paper ──ws, роль app, одна сессия──▶ Upstream ──▶ хаб сервиса ──ws /api/v1/bridge──▶ оверлеи, сайт
//!                                                  │              └─ REST /api/v1/…, статика /overlay и /m/…
//!                                                  └─ команды наверх: control.mode, control.chaos, control.director
//! ```

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;

use crate::config::{Config, SERVICE_NAME, SERVICE_VERSION};
use crate::director::{self, FromSidecar, Sidecar, SidecarEvent};
use crate::events::EventLog;
use crate::hub::{to_base36, Conn, Forward, Hub, Now};
use crate::protocol::*;
use crate::token::issue_token;

/// Сообщения сверху, которые сервис пересылает вниз как есть.
const FORWARD: [&str; 6] = [
    "bot.status",
    "warden.state",
    "director.state",
    "persona.update",
    "chaos.event",
    "telemetry.server",
];
/// Что попадает в журнал событий для REST.
const LOGGED: [&str; 2] = ["chaos.event", "persona.update"];
/// Источник воздействия (chaos-source.js): команды владельца app, site, director; зрители donation, chat, vote.
/// Строго из списка, с учётом регистра: от него зависит, применит ли плагин флаги донатов.
pub const CHAOS_SOURCES: [&str; 6] = ["app", "site", "director", "donation", "chat", "vote"];
const WANT: [&str; 8] = [
    "world",
    "bot",
    "warden",
    "director",
    "persona",
    "chaos",
    "telemetry",
    "mode",
];

pub enum Query {
    Health,
    WsHealth,
    State {
        world: bool,
    },
    Events {
        after: f64,
        limit: usize,
        types: Option<HashSet<String>>,
    },
    /// GET /api/v1/director: состояние, настройки и последние действия Директора.
    Director,
}

pub enum RestControl {
    Mode(Value),
    Chaos(Map<String, Value>),
    /// POST /api/v1/director/settings (только operator), by — sub токена.
    DirectorSettings {
        patch: director::Patch,
        by: String,
    },
    /// POST /api/v1/director/restart (только operator).
    DirectorRestart {
        by: String,
    },
}

pub enum Ev {
    WsOpen {
        id: u64,
        conn: Conn,
    },
    WsText {
        id: u64,
        text: String,
    },
    WsClosed {
        id: u64,
    },
    UpOpen {
        gen: u64,
        tx: mpsc::UnboundedSender<UpOut>,
    },
    UpText {
        gen: u64,
        text: String,
    },
    UpClosed {
        gen: u64,
        code: u16,
        reason: String,
    },
    Query {
        q: Query,
        reply: oneshot::Sender<Value>,
    },
    Control {
        c: RestControl,
        reply: oneshot::Sender<Value>,
    },
    Shutdown {
        reply: oneshot::Sender<()>,
    },
    /// Строка или выход помощника Директора (director.rs).
    Sidecar(SidecarEvent),
}

pub enum UpOut {
    Text(String),
    Close(u16, String),
}

enum Reply {
    Rest(oneshot::Sender<Value>),
    Hub {
        session: String,
        request_id: String,
    },
    /// Команда помощника Директора: ответ уходит ему, если это всё ещё тот же процесс (gen).
    Director {
        gen: u64,
        id: String,
    },
    /// op clear после паузы из панели: итог — в последние действия Директора.
    DirectorClear,
}

struct PendingCtl {
    t: String,
    d: Map<String, Value>,
    reply: Reply,
    deadline: Instant,
}

#[derive(Default)]
struct UpStats {
    connects: u64,
    welcomes: u64,
    resumed: u64,
    reconnects: u64,
    messages: u64,
    frames: u64,
    errors: u64,
    rtt_ms: Option<i64>,
    acks: u64,
    resent: u64,
    seq_backwards: u64,
}

/// Клиент моста плагина (порт `BridgeClient` + `Upstream`): hello, resume, мир, ping, переподключение, команды.
struct Upstream {
    url: String,
    token: String,
    role: Role,
    secret: Option<String>,
    ttl: i64,
    token_exp: Option<i64>,
    refresh_at: Option<Instant>,
    state: &'static str,
    since: i64,
    gen: u64,
    tx: Option<mpsc::UnboundedSender<UpOut>>,
    socket_open: bool,
    session_id: Option<String>,
    last_seq: u64,
    world: WorldState,
    backoff: u64,
    reconnect_at: Option<Instant>,
    connect_deadline: Option<Instant>,
    ping_at: Option<Instant>,
    last_heard: Instant,
    pending: IndexMap<String, PendingCtl>,
    request_seq: u64,
    ping_seq: u64,
    stopped: bool,
    stats: UpStats,
}

pub struct Core {
    now: Now,
    started_at: i64,
    hub: Hub,
    up: Upstream,
    events: EventLog,
    last: HashMap<String, Value>,
    world_dirty: bool,
    flush_soon: bool,
    ev_tx: mpsc::UnboundedSender<Ev>,
    log: Arc<dyn Fn(&str) + Send + Sync>,
    /// ИИ-Директор (SHOW_DIRECTOR=1): Node-помощник, см. director.rs.
    director: Option<Sidecar>,
}

pub fn wall_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// control.chaos снизу → наверх: только поля протокола; источник обязателен и только из списка, иначе
/// `bad_source` (как chaosForUpstream в chaos-source.js: сервис источник не придумывает).
pub fn chaos_for_upstream(d: &Map<String, Value>) -> Result<Map<String, Value>, Value> {
    let source = match d.get("source").and_then(|s| s.as_str()) {
        Some(s) if CHAOS_SOURCES.contains(&s) => s,
        _ => return Err(json!({"ok": false, "reason": "bad_source"})),
    };
    let mut out = Map::new();
    out.insert(
        "effect".into(),
        d.get("effect").cloned().unwrap_or(Value::Null),
    );
    out.insert(
        "params".into(),
        match d.get("params") {
            Some(Value::Object(p)) => Value::Object(p.clone()),
            _ => Value::Object(Map::new()),
        },
    );
    out.insert("source".into(), source.into());
    if let Some(a) = d.get("amount").and_then(|a| a.as_f64()) {
        if a.is_finite() && a >= 0.0 {
            out.insert("amount".into(), d.get("amount").unwrap().clone());
        }
    }
    Ok(out)
}

impl Core {
    pub fn new(
        cfg: Arc<Config>,
        verify: crate::hub::Verify,
        ev_tx: mpsc::UnboundedSender<Ev>,
        log: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> Core {
        let now: Now = Arc::new(wall_now);
        let mut hub = Hub::new(
            verify,
            now.clone(),
            vec!["control.mode", "control.chaos", "control.director"],
        );
        hub.mode_needs_operator = cfg.mode_role == Role::Operator;
        // пока плагин не ответил, сервис считает режим CLEAN RUN: ничего не уходит наверх до welcome
        hub.init_mode("clean", "startup");
        let t = now();
        let mut up = Upstream {
            url: cfg.upstream.url.clone(),
            token: String::new(),
            role: cfg.upstream.role,
            secret: cfg.upstream.secret.clone(),
            ttl: cfg.upstream.token_ttl_sec,
            token_exp: None,
            refresh_at: None,
            state: "idle",
            since: t,
            gen: 0,
            tx: None,
            socket_open: false,
            session_id: None,
            last_seq: 0,
            world: WorldState::default(),
            backoff: LIMITS.backoff_min_ms,
            reconnect_at: None,
            connect_deadline: None,
            ping_at: None,
            last_heard: Instant::now(),
            pending: IndexMap::new(),
            request_seq: 0,
            ping_seq: 0,
            stopped: true,
            stats: UpStats::default(),
        };
        up.token = match &cfg.upstream.token {
            Some(tok) => tok.clone(),
            None => String::new(),
        };
        let mut core = Core {
            events: EventLog::new(cfg.events_keep),
            now,
            started_at: t,
            hub,
            up,
            last: HashMap::new(),
            world_dirty: false,
            flush_soon: false,
            ev_tx,
            log,
            director: cfg.director.clone().map(Sidecar::new),
        };
        if core.up.token.is_empty() {
            core.up.token = core.mint();
        }
        core
    }

    fn now(&self) -> i64 {
        (self.now)()
    }

    /// Новый токен роли operator из секрета моста (через сервис режим переключает консоль владельца).
    fn mint(&mut self) -> String {
        let secret = match &self.up.secret {
            Some(s) => s.clone(),
            None => return self.up.token.clone(),
        };
        let now_sec = self.now() / 1000;
        let exp = now_sec + self.up.ttl;
        self.up.token_exp = Some(exp);
        issue_token(&secret, Role::Operator, exp, Some("show-service"), now_sec).unwrap_or_default()
    }

    pub fn start(&mut self) {
        self.up.stopped = false;
        if self.up.secret.is_some() {
            let every = (self.up.ttl / 2).max(60) as u64;
            self.up.refresh_at = Some(Instant::now() + Duration::from_secs(every));
        }
        self.connect();
        if self.director.is_some() {
            self.dir_spawn();
        }
    }

    // ------------------------------------------------------------------ события

    /// Обработать событие; false — пора остановиться.
    pub fn on_event(&mut self, ev: Ev) -> bool {
        match ev {
            Ev::WsOpen { id, conn } => self.hub.open(id, conn),
            Ev::WsText { id, text } => {
                let fwd = self.hub.message(id, &text);
                for f in fwd {
                    self.dispatch(f);
                }
                self.flush_soon = true;
            }
            Ev::WsClosed { id } => self.hub.closed(id),
            Ev::UpOpen { gen, tx } => self.up_open(gen, tx),
            Ev::UpText { gen, text } => {
                if gen == self.up.gen {
                    self.up_receive(&text);
                }
            }
            Ev::UpClosed { gen, code, reason } => {
                if gen == self.up.gen
                    && (self.up.socket_open
                        || self.up.tx.is_some()
                        || self.up.connect_deadline.is_some())
                {
                    self.up.tx = None;
                    self.up.socket_open = false;
                    self.up_closed(code, &reason);
                }
            }
            Ev::Query { q, reply } => {
                let v = self.query(q);
                let _ = reply.send(v);
            }
            Ev::Control { c, reply } => self.rest_control(c, reply),
            Ev::Shutdown { reply } => {
                self.stop();
                let _ = reply.send(());
                return false;
            }
            Ev::Sidecar(SidecarEvent::Line { gen, text }) => self.dir_line(gen, &text),
            Ev::Sidecar(SidecarEvent::Exit { gen, how }) => self.dir_exit(gen, how),
        }
        if self.flush_soon {
            self.flush_soon = false;
            self.flush();
        }
        true
    }

    /// Таймер 50 мс: таймеры связи с плагином; каждый второй раз — sweep и flush хаба.
    pub fn on_tick(&mut self, pump: bool) {
        self.up_timers();
        self.dir_timers();
        if pump {
            self.hub.sweep();
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.world_dirty && self.up.world.ready {
            self.world_dirty = false;
            self.hub.tick += 1;
            let list: Vec<&Map<String, Value>> = self.up.world.entities.values().collect();
            let delta = {
                let hub = &mut self.hub;
                hub.world(list.into_iter())
            };
            let _ = delta;
        }
        self.hub.flush();
    }

    fn log(&self, line: &str) {
        (self.log)(line)
    }

    fn mirror_mode(&mut self, mode: Option<&str>, source: &str) {
        let mode = match mode {
            Some(m) if mode_ok(m) => m.to_string(),
            _ => return,
        };
        let (_, changed) = self.hub.set_mode(&mode, source);
        if changed {
            self.dir_send(&json!({ "t": "mode", "mode": self.hub.mode() }));
            let st = self.hub.mode_state();
            let at = self.now();
            self.events.push("mode.state", st.clone(), at);
            self.log(&format!(
                "режим плагина: {} ({source})",
                st["label"].as_str().unwrap_or("")
            ));
        }
    }

    /// Сообщение плагина после разбора (как onMessage сервиса на Node).
    fn on_upstream(&mut self, msg: &Map<String, Value>) {
        let t = msg.get("t").and_then(|t| t.as_str()).unwrap_or("");
        let d = msg.get("d");
        match t {
            "welcome" => {
                let m = d
                    .and_then(|d| d.get("mode"))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string());
                self.mirror_mode(m.as_deref(), "welcome");
            }
            "mode.state" => {
                let m = d
                    .and_then(|d| d.get("mode"))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string());
                let src = d
                    .and_then(|d| d.get("source"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("upstream")
                    .to_string();
                self.mirror_mode(m.as_deref(), &src);
            }
            "world.keyframe" | "world.delta" => {
                self.world_dirty = true;
                if let Some(dir) = &mut self.director {
                    dir.world_dirty = true;
                }
            }
            _ => {
                if FORWARD.contains(&t) {
                    if let Some(Value::Object(obj)) = d {
                        let dv = Value::Object(obj.clone());
                        if t == "bot.status" {
                            self.dir_send(&json!({ "t": "bot", "d": dv }));
                        }
                        self.last.insert(t.to_string(), dv.clone());
                        if let Err(e) = self.hub.publish(t, &dv) {
                            self.log(&format!("сообщение плагина {t} не переслано: {}", e.0));
                        }
                        if LOGGED.contains(&t) {
                            let at = self.now();
                            self.events.push(t, dv, at);
                        }
                    }
                }
            }
        }
        self.flush_soon = true;
    }

    /// Команда от клиента хаба (WS) — наверх.
    fn dispatch(&mut self, f: Forward) {
        let reply = Reply::Hub {
            session: f.session.clone(),
            request_id: f.request_id.clone(),
        };
        match f.t.as_str() {
            "control.mode" => {
                let mode = f.d.get("mode").and_then(|m| m.as_str()).unwrap_or("");
                if mode_ok(mode) {
                    let mut d = Map::new();
                    d.insert("mode".into(), mode.into());
                    self.up_control("control.mode", d, reply);
                } else {
                    self.hub.finish(
                        &f.session,
                        &f.request_id,
                        &json!({"ok": false, "reason": "bad_mode"}),
                    );
                }
            }
            "control.chaos" => match chaos_for_upstream(&f.d) {
                Ok(d) => self.up_control("control.chaos", d, reply),
                Err(ack) => self.hub.finish(&f.session, &f.request_id, &ack),
            },
            // Директор сервиса ведёт мобов сам: чужие кадры перебили бы его сцену (как у Node-сервиса)
            "control.director" if self.director.is_some() => self.hub.finish(
                &f.session,
                &f.request_id,
                &json!({"ok": false, "reason": "service_director"}),
            ),
            "control.director" => {
                let mut d = f.d.clone();
                d.remove("requestId");
                self.up_control("control.director", d, reply);
            }
            _ => self.hub.finish(
                &f.session,
                &f.request_id,
                &json!({"ok": false, "reason": "unsupported"}),
            ),
        }
    }

    fn rest_control(&mut self, c: RestControl, reply: oneshot::Sender<Value>) {
        match c {
            RestControl::Mode(mode) => match mode.as_str().filter(|m| mode_ok(m)) {
                Some(m) => {
                    let mut d = Map::new();
                    d.insert("mode".into(), m.into());
                    self.up_control("control.mode", d, Reply::Rest(reply));
                }
                None => {
                    let _ = reply.send(json!({"ok": false, "reason": "bad_mode"}));
                }
            },
            RestControl::Chaos(b) => {
                // режим проверяется и здесь: в CLEAN RUN команда мира не уходит наверх вовсе
                if !self.hub.is_show() {
                    let _ = reply.send(json!({"ok": false, "reason": "clean_mode"}));
                } else {
                    match chaos_for_upstream(&b) {
                        Ok(d) => self.up_control("control.chaos", d, Reply::Rest(reply)),
                        Err(ack) => {
                            let _ = reply.send(ack);
                        }
                    }
                }
            }
            RestControl::DirectorSettings { patch, by } => {
                let v = self.director_settings(&patch, &by);
                let _ = reply.send(v);
            }
            RestControl::DirectorRestart { by } => {
                let v = self.director_restart(&by);
                let _ = reply.send(v);
            }
        }
    }

    /// Настройки Директора из панели: помощнику — config (без перезапуска процесса); пауза в SHOW MODE —
    /// плагину op clear, чтобы мобы без Директора не остались в мире.
    fn director_settings(&mut self, patch: &director::Patch, by: &str) -> Value {
        let at = self.now();
        let show_link = self.hub.is_show() && self.up.state == "open";
        let dir = match &mut self.director {
            Some(d) => d,
            None => return json!({"ok": false, "reason": "director_off"}),
        };
        let was_paused = dir.paused;
        let changed = dir.apply(patch);
        let data = json!({
            "changed": changed,
            "paused": dir.paused,
            "settings": director::settings_json(&dir.cfg),
        });
        if changed.is_empty() {
            return json!({"ok": true, "data": data});
        }
        dir.send(&dir.config_message());
        let text = if patch.reset {
            "настройки из окружения".to_string()
        } else {
            let s = &dir.cfg;
            let mut parts = vec![];
            for k in &changed {
                parts.push(match *k {
                    "paused" => (if dir.paused {
                        "пауза"
                    } else {
                        "снова работает"
                    })
                    .to_string(),
                    "labels" => format!("подписи: {}", if s.labels { "да" } else { "нет" }),
                    "stressMobs" => format!("стресс-мобов {}", s.stress_mobs),
                    "maxAlive" => format!("мобов до {}", s.max_alive),
                    "llmDeadlineMs" => format!("ждать реплику {} мс", s.llm_deadline_ms),
                    "llmTimeoutMs" => format!("таймаут модели {} мс", s.llm_timeout_ms),
                    other => other.to_string(),
                });
            }
            parts.join(", ")
        };
        dir.note(at, "operator", text.clone(), Some(by));
        let paused_now = dir.paused && !was_paused;
        self.events.push("director.settings", json!({ "by": by, "changed": changed, "paused": data["paused"], "settings": data["settings"] }), at);
        self.log(&format!("Директор: оператор {by}: {text}"));
        if paused_now && show_link {
            let mut d = Map::new();
            d.insert("op".into(), "clear".into());
            self.up_control("control.director", d, Reply::DirectorClear);
        }
        json!({"ok": true, "data": data})
    }

    /// Перезапуск помощника по кнопке: старый процесс закрывается (stdin), новый — сразу, без паузы.
    fn director_restart(&mut self, by: &str) -> Value {
        let at = self.now();
        let dir = match &mut self.director {
            Some(d) => d,
            None => return json!({"ok": false, "reason": "director_off"}),
        };
        dir.send(&json!({ "t": "stop" }));
        dir.tx = None;
        dir.pid = None;
        dir.ready = false;
        dir.status = None;
        dir.last_active = None;
        dir.backoff_ms = director::BACKOFF_MIN_MS;
        dir.note(at, "operator", "перезапуск помощника".into(), Some(by));
        self.events
            .push("director.restart", json!({ "by": by }), at);
        self.log(&format!("Директор: оператор {by}: перезапуск помощника"));
        self.dir_spawn();
        let starts = self.director.as_ref().map(|d| d.stats.starts).unwrap_or(0);
        json!({"ok": true, "data": { "starts": starts }})
    }

    fn resolve(&mut self, reply: Reply, ack: Value) {
        match reply {
            Reply::Rest(tx) => {
                let _ = tx.send(ack);
            }
            Reply::Hub {
                session,
                request_id,
            } => {
                self.hub.finish(&session, &request_id, &ack);
                self.flush_soon = true;
            }
            Reply::Director { gen, id } => {
                if self.director.as_ref().is_some_and(|d| d.gen == gen) {
                    self.dir_send(&json!({ "t": "ack", "id": id, "res": ack }));
                }
            }
            Reply::DirectorClear => {
                let at = self.now();
                let text = if ack.get("ok").and_then(|o| o.as_bool()) == Some(true) {
                    match ack
                        .get("data")
                        .and_then(|d| d.get("removed"))
                        .and_then(|r| r.as_i64())
                    {
                        Some(n) => format!("плагин убрал мобов Директора: {n}"),
                        None => "плагин убрал мобов Директора".to_string(),
                    }
                } else {
                    format!(
                        "плагин не убрал мобов Директора: {}",
                        ack.get("reason").and_then(|r| r.as_str()).unwrap_or("?")
                    )
                };
                if let Some(dir) = &mut self.director {
                    dir.note(at, "plugin", text, None);
                }
            }
        }
    }

    // ------------------------------------------------------------------ запросы REST

    fn up_status(&self) -> Value {
        json!({
            "state": self.up.state,
            "role": self.up.role.as_str(),
            "since": self.up.since,
            "rttMs": self.up.stats.rtt_ms,
            "reconnects": self.up.stats.reconnects,
            "resumed": self.up.stats.resumed,
            "messages": self.up.stats.messages,
            "tokenExp": self.up.token_exp,
        })
    }

    fn query(&self, q: Query) -> Value {
        match q {
            Query::Health => json!({
                "ok": self.up.state == "open",
                "live": true,
                "service": SERVICE_NAME,
                "version": SERVICE_VERSION,
                "uptimeS": crate::protocol::js_round((self.now() - self.started_at) as f64 / 1000.0) as i64,
                "upstream": self.up.state,
                "mode": self.hub.mode_state(),
                "clients": self.hub.client_count(),
                "impl": "rust",
            }),
            Query::WsHealth => json!({
                "ok": true,
                "proto": PROTO,
                "service": SERVICE_NAME,
                "upstream": self.up.state,
                "mode": self.hub.mode(),
                "clients": self.hub.client_count(),
            }),
            Query::State { world } => {
                let entities: Vec<Value> = if self.up.world.ready {
                    self.up
                        .world
                        .entities
                        .values()
                        .map(|e| Value::Object(e.clone()))
                        .collect()
                } else {
                    vec![]
                };
                let mut w = Map::new();
                w.insert("ready".into(), self.up.world.ready.into());
                w.insert("tick".into(), self.up.world.tick.into());
                w.insert("count".into(), entities.len().into());
                if world {
                    w.insert("entities".into(), Value::Array(entities));
                }
                let get = |k: &str| self.last.get(k).cloned().unwrap_or(Value::Null);
                let mut st = json!({
                    "mode": self.hub.mode_state(),
                    "upstream": self.up_status(),
                    "bot": get("bot.status"),
                    "warden": get("warden.state"),
                    "director": get("director.state"),
                    "telemetry": get("telemetry.server"),
                    "world": Value::Object(w),
                    "events": { "last": self.events.last() },
                    "clients": self.hub.client_count(),
                    "donations": { "enabled": false },
                });
                if let Some(dir) = &self.director {
                    st["directorHost"] = dir.state();
                }
                st
            }
            Query::Director => match &self.director {
                Some(dir) => {
                    let mut v = dir.report();
                    v["ok"] = true.into();
                    v
                }
                None => json!({"ok": true, "enabled": false}),
            },
            Query::Events {
                after,
                limit,
                types,
            } => self.events.since(after, limit, types.as_ref()),
        }
    }

    // ------------------------------------------------------------------ связь с плагином

    fn set_up_state(&mut self, state: &'static str, code: Option<u16>) {
        self.up.state = state;
        self.up.since = self.now();
        self.dir_send(&json!({ "t": "link", "open": state == "open" }));
        let at = self.now();
        self.events
            .push("service.link", json!({ "state": state, "code": code }), at);
        match code {
            Some(c) => self.log(&format!("мост плагина: {state} (код {c})")),
            None => self.log(&format!("мост плагина: {state}")),
        }
    }

    fn connect(&mut self) {
        if self.up.stopped {
            return;
        }
        self.up.stats.connects += 1;
        self.set_up_state("connecting", None);
        self.up.gen += 1;
        self.up.socket_open = false;
        self.up.tx = None;
        self.up.connect_deadline =
            Some(Instant::now() + Duration::from_millis(LIMITS.connect_timeout_ms));
        let gen = self.up.gen;
        let url = self.up.url.clone();
        let ev = self.ev_tx.clone();
        tokio::spawn(upstream_socket(gen, url, ev));
    }

    fn up_open(&mut self, gen: u64, tx: mpsc::UnboundedSender<UpOut>) {
        if gen != self.up.gen || self.up.stopped {
            let _ = tx.send(UpOut::Close(close::NORMAL, String::new()));
            return;
        }
        self.up.connect_deadline = None;
        self.up.socket_open = true;
        self.up.tx = Some(tx);
        self.up.last_heard = Instant::now();
        let mut hello = Map::new();
        hello.insert("proto".into(), PROTO.into());
        hello.insert("token".into(), self.up.token.clone().into());
        hello.insert("role".into(), self.up.role.as_str().into());
        hello.insert(
            "want".into(),
            Value::Array(WANT.iter().map(|w| Value::from(*w)).collect()),
        );
        if let Some(sid) = &self.up.session_id {
            hello.insert(
                "resume".into(),
                json!({ "sessionId": sid, "lastSeq": self.up.last_seq }),
            );
        }
        self.raw("hello", Value::Object(hello));
        self.up.ping_at = Some(Instant::now() + Duration::from_millis(LIMITS.ping_every_ms));
    }

    fn raw(&mut self, t: &str, d: Value) -> bool {
        match (&self.up.tx, self.up.socket_open) {
            (Some(tx), true) => {
                let text = json!({ "v": VERSION, "t": t, "d": d }).to_string();
                tx.send(UpOut::Text(text)).is_ok()
            }
            _ => false,
        }
    }

    fn up_receive(&mut self, text: &str) {
        self.up.last_heard = Instant::now();
        self.up.stats.frames += 1;
        let m = match decode(text) {
            Ok(m) => m,
            Err(_) => {
                self.up.stats.errors += 1;
                return;
            }
        };
        for msg in unpack(m) {
            self.up_handle(msg);
        }
    }

    fn up_handle(&mut self, msg: Map<String, Value>) {
        self.up.stats.messages += 1;
        let t = msg
            .get("t")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        let seq = msg.get("seq").and_then(|s| s.as_u64());
        if let Some(s) = seq {
            if s < self.up.last_seq && t != "welcome" {
                self.up.stats.seq_backwards += 1;
            }
            if s > self.up.last_seq {
                self.up.last_seq = s;
            }
        }
        let tick = msg.get("tick").and_then(|t| t.as_i64());
        let empty = Map::new();
        let d = msg
            .get("d")
            .and_then(|d| d.as_object())
            .unwrap_or(&empty)
            .clone();
        match t.as_str() {
            "welcome" => {
                self.up.stats.welcomes += 1;
                if d.get("resumed").and_then(|r| r.as_bool()) == Some(true) {
                    self.up.stats.resumed += 1;
                } else {
                    self.up.world = WorldState::default();
                    self.up.last_seq = seq.unwrap_or(0);
                }
                self.up.session_id = d
                    .get("sessionId")
                    .and_then(|s| s.as_str())
                    .map(|s| s.to_string());
                self.up.backoff = LIMITS.backoff_min_ms;
                self.set_up_state("open", None);
                // неподтверждённые команды — снова, с тем же requestId
                let resend: Vec<(String, String, Map<String, Value>)> = self
                    .up
                    .pending
                    .iter()
                    .map(|(k, p)| (k.clone(), p.t.clone(), p.d.clone()))
                    .collect();
                for (rid, pt, mut pd) in resend {
                    pd.insert("requestId".into(), rid.into());
                    if self.raw(&pt, Value::Object(pd)) {
                        self.up.stats.resent += 1;
                    }
                }
            }
            "world.keyframe" => {
                self.up.world.apply_keyframe(&d, tick);
            }
            "world.delta" => {
                self.up.world.apply_delta(&d, tick);
            }
            "control.ack" => {
                let rid = d
                    .get("requestId")
                    .and_then(|r| r.as_str())
                    .unwrap_or("")
                    .to_string();
                if let Some(p) = self.up.pending.shift_remove(&rid) {
                    self.up.stats.acks += 1;
                    let mut ack = d.clone();
                    ack.remove("requestId");
                    self.resolve(p.reply, Value::Object(ack));
                }
            }
            "pong" => {
                if let Some(ts) = d.get("ts").and_then(|t| t.as_f64()) {
                    self.up.stats.rtt_ms = Some(self.now() - ts as i64);
                }
            }
            "error" => self.up.stats.errors += 1,
            _ => {}
        }
        self.on_upstream(&msg);
    }

    fn up_closed(&mut self, code: u16, reason: &str) {
        self.up.ping_at = None;
        self.up.connect_deadline = None;
        self.up.reconnect_at = None;
        if self.up.stopped {
            return;
        }
        if code == close::UNAUTHORIZED || code == close::PROTOCOL {
            self.up.stopped = true;
            let why = if code == close::UNAUTHORIZED {
                "unauthorized"
            } else {
                "protocol"
            };
            let pend: Vec<PendingCtl> = self.up.pending.drain(..).map(|(_, p)| p).collect();
            for p in pend {
                self.resolve(p.reply, json!({"ok": false, "reason": why}));
            }
            self.set_up_state(
                if code == close::UNAUTHORIZED {
                    "unauthorized"
                } else {
                    "protocol_error"
                },
                Some(code),
            );
            let _ = reason;
            return;
        }
        let delay = self.up.backoff;
        self.up.backoff = (self.up.backoff * 2).min(LIMITS.backoff_max_ms);
        self.up.stats.reconnects += 1;
        self.set_up_state("reconnecting", Some(code));
        self.up.reconnect_at = Some(Instant::now() + Duration::from_millis(delay));
    }

    /// Бросить текущий сокет (не открылся вовремя или замолчал) и уйти на переподключение.
    fn drop_socket(&mut self, code: u16, reason: &str, close_code: u16) {
        if let Some(tx) = self.up.tx.take() {
            let _ = tx.send(UpOut::Close(close_code, reason.into()));
        }
        self.up.gen += 1;
        self.up.socket_open = false;
        self.up_closed(code, reason);
    }

    fn up_timers(&mut self) {
        let now = Instant::now();
        if let Some(at) = self.up.reconnect_at {
            if now >= at {
                self.up.reconnect_at = None;
                self.connect();
            }
        }
        if let Some(at) = self.up.connect_deadline {
            if now >= at && !self.up.socket_open {
                self.up.connect_deadline = None;
                self.drop_socket(1006, "connect_timeout", close::NORMAL);
            }
        }
        if let Some(at) = self.up.ping_at {
            if now >= at && self.up.socket_open {
                if now.duration_since(self.up.last_heard).as_millis() as u64 > LIMITS.timeout_ms {
                    self.drop_socket(close::TIMEOUT, "timeout", close::TIMEOUT);
                } else {
                    self.up.ping_seq += 1;
                    let ts = self.now();
                    let id = self.up.ping_seq;
                    self.raw("ping", json!({ "id": id, "ts": ts }));
                    self.up.ping_at = Some(now + Duration::from_millis(LIMITS.ping_every_ms));
                }
            }
        }
        if let Some(at) = self.up.refresh_at {
            if now >= at {
                self.up.token = self.mint();
                let every = (self.up.ttl / 2).max(60) as u64;
                self.up.refresh_at = Some(now + Duration::from_secs(every));
            }
        }
        let expired: Vec<String> = self
            .up
            .pending
            .iter()
            .filter(|(_, p)| now >= p.deadline)
            .map(|(k, _)| k.clone())
            .collect();
        for rid in expired {
            if let Some(p) = self.up.pending.shift_remove(&rid) {
                self.resolve(p.reply, json!({"ok": false, "reason": "timeout"}));
            }
        }
    }

    /// Команда наверх. Без связи — сразу отказ upstream_down: пользователь сайта сразу узнаёт, что сервер недоступен.
    fn up_control(&mut self, t: &str, d: Map<String, Value>, reply: Reply) {
        if self.up.state != "open" {
            return self.resolve(reply, json!({"ok": false, "reason": "upstream_down"}));
        }
        self.up.request_seq += 1;
        let rid = format!(
            "app-{}-{}",
            to_base36(self.now() as u64),
            self.up.request_seq
        );
        let mut sent = d.clone();
        sent.insert("requestId".into(), rid.clone().into());
        self.up.pending.insert(
            rid,
            PendingCtl {
                t: t.to_string(),
                d,
                reply,
                deadline: Instant::now() + Duration::from_millis(LIMITS.control_timeout_ms * 2),
            },
        );
        self.raw(t, Value::Object(sent));
    }

    // ------------------------------------------------------------------ помощник Директора

    fn dir_send(&self, v: &Value) {
        if let Some(dir) = &self.director {
            dir.send(v);
        }
    }

    fn dir_spawn(&mut self) {
        let ev = self.ev_tx.clone();
        let path = std::env::var("PATH").ok();
        let mode = self.hub.mode();
        let link = self.up.state == "open";
        let bot = self.last.get("bot.status").cloned();
        let dir = match &mut self.director {
            Some(d) => d,
            None => return,
        };
        dir.gen += 1;
        dir.restart_at = None;
        dir.ready = false;
        dir.status = None;
        dir.world_dirty = true;
        let gen = dir.gen;
        let res = director::spawn(&dir.cfg, gen, path.as_deref(), move |e| {
            let _ = ev.send(Ev::Sidecar(e));
        });
        match res {
            Ok((tx, pid)) => {
                dir.tx = Some(tx);
                dir.pid = pid;
                dir.started = Some(Instant::now());
                dir.stats.starts += 1;
                dir.send(&director::init_message(
                    &dir.cfg,
                    dir.paused,
                    mode,
                    link,
                    bot.as_ref(),
                ));
                let n = dir.stats.starts;
                let at = (self.now)();
                dir.note(
                    at,
                    "process",
                    format!(
                        "помощник запущен (запуск {n}{})",
                        if dir.paused { ", на паузе" } else { "" }
                    ),
                    None,
                );
                self.log(&format!(
                    "Директор: помощник запущен (pid {}, запуск {n})",
                    pid.map(|p| p.to_string()).unwrap_or_else(|| "?".into())
                ));
            }
            Err(e) => {
                dir.stats.spawn_failed += 1;
                dir.exited(format!("не запустился: {e}"));
                let at = (self.now)();
                dir.note(at, "process", format!("помощник не запустился: {e}"), None);
                let wait = dir
                    .restart_at
                    .map(|a| a.saturating_duration_since(Instant::now()).as_millis())
                    .unwrap_or(0);
                self.log(&format!(
                    "Директор: помощник не запустился ({e}); повтор через {wait} мс"
                ));
            }
        }
    }

    fn dir_exit(&mut self, gen: u64, how: String) {
        let dir = match &mut self.director {
            Some(d) if d.gen == gen => d,
            _ => return,
        };
        dir.exited(how.clone());
        dir.last_active = None;
        let at = (self.now)();
        dir.note(at, "process", format!("помощник вышел: {how}"), None);
        let wait = dir
            .restart_at
            .map(|a| a.saturating_duration_since(Instant::now()).as_millis())
            .unwrap_or(0);
        self.log(&format!(
            "Директор: помощник вышел ({how}); перезапуск через {wait} мс"
        ));
    }

    fn dir_timers(&mut self) {
        let (restart, send_world) = match &self.director {
            Some(d) => (
                d.restart_at.is_some_and(|a| Instant::now() >= a),
                d.ready
                    && d.world_dirty
                    && d.world_sent
                        .is_none_or(|t| t.elapsed() >= director::WORLD_EVERY),
            ),
            None => return,
        };
        if restart {
            self.dir_spawn();
            return;
        }
        if send_world {
            let w = &self.up.world;
            let entities: Vec<Value> = if w.ready {
                w.entities
                    .values()
                    .map(|e| Value::Object(e.clone()))
                    .collect()
            } else {
                vec![]
            };
            let msg =
                json!({ "t": "world", "ready": w.ready, "tick": w.tick, "entities": entities });
            if let Some(dir) = &mut self.director {
                dir.world_dirty = false;
                dir.world_sent = Some(Instant::now());
                dir.send(&msg);
            }
        }
    }

    fn dir_line(&mut self, gen: u64, text: &str) {
        match &self.director {
            Some(d) if d.gen == gen => {}
            _ => return,
        }
        let msg = match director::parse_line(text) {
            Ok(m) => m,
            Err(why) => {
                let dir = self.director.as_mut().unwrap();
                dir.stats.bad_lines += 1;
                if dir.stats.bad_lines <= 3 {
                    self.log(&format!("Директор: непонятная строка помощника ({why})"));
                }
                return;
            }
        };
        match msg {
            FromSidecar::Ready => {
                let dir = self.director.as_mut().unwrap();
                dir.ready = true;
                dir.world_dirty = true;
            }
            FromSidecar::Status(v) => {
                let at = self.now();
                let dir = self.director.as_mut().unwrap();
                let active = v.get("active").and_then(|a| a.as_bool());
                if active.is_some() && active != dir.last_active {
                    if dir.last_active.is_some() || active == Some(true) {
                        let text = if active == Some(true) {
                            "сцена началась (SHOW MODE, стример на сервере)".to_string()
                        } else {
                            "сцена остановлена".to_string()
                        };
                        dir.note(at, "scene", text, None);
                    }
                    dir.last_active = active;
                }
                dir.status = Some(v);
            }
            FromSidecar::Log(line) => self.log(&line),
            FromSidecar::Control { id, d } => {
                let reply = Reply::Director { gen, id };
                // пауза из панели: помощник мог ещё не получить config
                if self.director.as_ref().unwrap().paused {
                    self.director.as_mut().unwrap().stats.paused_refused += 1;
                    return self.resolve(reply, json!({"ok": false, "reason": "director_paused"}));
                }
                // второй рубеж CLEAN RUN: помощник мог ещё не узнать о смене режима
                if !self.hub.is_show() {
                    self.director.as_mut().unwrap().stats.clean_refused += 1;
                    return self.resolve(reply, json!({"ok": false, "reason": "clean_mode"}));
                }
                self.director.as_mut().unwrap().stats.controls += 1;
                self.up_control("control.director", d, reply);
            }
            FromSidecar::Publish { t, d, log } => {
                if self.director.as_ref().unwrap().paused {
                    self.director.as_mut().unwrap().stats.paused_dropped += 1;
                    return;
                }
                if !self.hub.is_show() {
                    self.director.as_mut().unwrap().stats.clean_dropped += 1;
                    return;
                }
                match self.hub.publish(t, &d) {
                    Ok(_) => {
                        self.director.as_mut().unwrap().stats.published += 1;
                        if log {
                            let at = self.now();
                            self.events.push(t, d, at);
                        }
                        self.flush_soon = true;
                    }
                    Err(e) => {
                        let dir = self.director.as_mut().unwrap();
                        dir.stats.publish_failed += 1;
                        if dir.stats.publish_failed <= 3 {
                            self.log(&format!("Директор: {t} не отправлен ({})", e.0));
                        }
                    }
                }
            }
        }
    }

    fn stop(&mut self) {
        if let Some(dir) = &mut self.director {
            dir.send(&json!({ "t": "stop" }));
            dir.tx = None; // stdin закрывается: помощник выходит сам, а при остановке рантайма — kill_on_drop
            dir.restart_at = None;
            dir.gen += 1; // его выход — уже не повод перезапускать
        }
        self.up.stopped = true;
        if let Some(tx) = self.up.tx.take() {
            let _ = tx.send(UpOut::Close(close::NORMAL, "клиент закрыт".into()));
        }
        let pend: Vec<PendingCtl> = self.up.pending.drain(..).map(|(_, p)| p).collect();
        for p in pend {
            self.resolve(p.reply, json!({"ok": false, "reason": "stopped"}));
        }
        self.up.state = "stopped";
        self.hub
            .close_all(close::GOING_AWAY, "сервер останавливается");
    }
}

/// Сокет к плагину: открыть, читать, писать; всё — событиями в ядро.
async fn upstream_socket(gen: u64, url: String, ev: mpsc::UnboundedSender<Ev>) {
    let cfg = WebSocketConfig::default()
        .max_message_size(Some(4 << 20))
        .max_frame_size(Some(4 << 20));
    let ws = match tokio_tungstenite::connect_async_with_config(url.as_str(), Some(cfg), true).await
    {
        Ok((ws, _)) => ws,
        Err(e) => {
            let reason = match &e {
                tokio_tungstenite::tungstenite::Error::Http(r) => format!("http {}", r.status()),
                other => other.to_string().chars().take(120).collect(),
            };
            let _ = ev.send(Ev::UpClosed {
                gen,
                code: 1006,
                reason,
            });
            return;
        }
    };
    let (mut sink, mut stream) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<UpOut>();
    if ev.send(Ev::UpOpen { gen, tx }).is_err() {
        return;
    }
    let writer = tokio::spawn(async move {
        while let Some(o) = rx.recv().await {
            match o {
                UpOut::Text(t) => {
                    if sink.send(Message::Text(t.into())).await.is_err() {
                        break;
                    }
                }
                UpOut::Close(code, reason) => {
                    let _ = sink
                        .send(Message::Close(Some(CloseFrame {
                            code: CloseCode::from(code),
                            reason: reason.into(),
                        })))
                        .await;
                    let _ = tokio::time::timeout(Duration::from_secs(1), sink.close()).await;
                    break;
                }
            }
        }
    });
    let mut code = 1006u16;
    let mut reason = String::new();
    while let Some(m) = stream.next().await {
        match m {
            Ok(Message::Text(t)) => {
                if ev
                    .send(Ev::UpText {
                        gen,
                        text: t.to_string(),
                    })
                    .is_err()
                {
                    break;
                }
            }
            Ok(Message::Close(f)) => {
                if let Some(f) = f {
                    code = u16::from(f.code);
                    reason = f.reason.to_string();
                } else {
                    code = 1005;
                }
                break;
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = ev.send(Ev::UpClosed { gen, code, reason });
    // дать писателю отправить ответный кадр закрытия
    let _ = tokio::time::timeout(Duration::from_secs(1), writer).await;
}

/// Цикл ядра: события и таймер 50 мс.
pub async fn run_core(mut core: Core, mut rx: mpsc::UnboundedReceiver<Ev>) {
    core.start();
    let mut iv = tokio::time::interval(Duration::from_millis(50));
    iv.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut n: u64 = 0;
    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Some(ev) => { if !core.on_event(ev) { break; } }
                    None => break,
                }
            }
            _ = iv.tick() => {
                n += 1;
                core.on_tick(n.is_multiple_of(2));
            }
        }
    }
}
