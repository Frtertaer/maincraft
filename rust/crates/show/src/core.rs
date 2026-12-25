//! Состояние сервиса: хаб для оверлеев и сайта, связь с плагином, журнал событий, лимиты. Всё синхронно и без сокетов.
//!
//! Хаб — тот же, что у моста (роли, resume, затор, keyframe, лимиты), но:
//! - режим хаба — зеркало режима плагина (welcome.mode и mode.state сверху); control.mode снизу уходит наверх. Пока
//!   плагин не ответил, режим — CLEAN RUN: наверх ничего не уходит;
//! - control.chaos и control.director в CLEAN RUN отсекаются ещё здесь (clean_mode), наверху — второй раз.
//!
//! Мир сверху отдаётся вниз как есть: keyframe и delta строит хаб.

use crate::auth::Auth;
use crate::buckets::Buckets;
use crate::chaos_source;
use crate::clock::now_ms;
use crate::config::{Config, SERVICE_NAME, SERVICE_VERSION};
use crate::events::EventLog;
use crate::log;
use crate::upstream::{Command, Happened, LinkState, Upstream, COMMAND_TIMEOUT_MS};
use maincraft_bridge::hub::{
    BridgeHub, ClientId, ControlCtx, Controls, HubOptions, Reply, Verified,
};
use maincraft_bridge::json::num;
use maincraft_bridge::protocol::{is_mode, PROTO};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use tokio::sync::oneshot;

/// Сообщения плагина, которые уходят вниз как есть.
const FORWARD: [&str; 6] = [
    "bot.status",
    "warden.state",
    "director.state",
    "persona.update",
    "chaos.event",
    "telemetry.server",
];
/// Что из них попадает в журнал событий для REST.
const LOGGED: [&str; 2] = ["chaos.event", "persona.update"];

/// Кому ответ плагина на команду.
#[derive(Debug)]
pub enum ReplyTo {
    /// Запрос REST ждёт на другом конце канала.
    Rest(oneshot::Sender<Value>),
    /// Клиент хаба: его сессия и requestId.
    Hub { session: String, request: String },
}

pub type Link = Upstream<ReplyTo>;

pub fn refusal(reason: &str) -> Value {
    json!({"ok": false, "reason": reason})
}

/// Команды клиентов хаба: проверить и отправить плагину.
struct Plugin {
    link: Link,
}

impl Controls for Plugin {
    fn handles(&self, t: &str) -> bool {
        matches!(t, "control.mode" | "control.chaos" | "control.director")
    }

    fn call(&mut self, t: &str, d: &Value, ctx: &ControlCtx) -> Result<Reply, String> {
        let refuse = |reason| Ok(Reply::Ready(refusal(reason)));
        let (t, d) = match t {
            "control.mode" => match is_mode(&d["mode"]) {
                Some(mode) => ("control.mode", json!({ "mode": mode })),
                None => return refuse("bad_mode"),
            },
            "control.chaos" => match chaos_source::for_upstream(d) {
                Some(d) => ("control.chaos", d),
                None => return refuse("bad_source"),
            },
            _ => {
                let mut d = d.clone();
                if let Some(d) = d.as_object_mut() {
                    d.shift_remove("requestId");
                }
                ("control.director", d)
            }
        };
        let to = ReplyTo::Hub {
            session: ctx.session_id.to_string(),
            request: ctx.request_id.to_string(),
        };
        self.send(t, d, to);
        Ok(Reply::Pending)
    }
}

impl Plugin {
    fn send(&mut self, t: &'static str, d: Value, to: ReplyTo) {
        let command = Command {
            t,
            d,
            to,
            request_id: None,
            timeout_ms: COMMAND_TIMEOUT_MS,
        };
        self.link.control(command, now_ms());
    }
}

pub struct Core {
    pub hub: BridgeHub,
    plugin: Plugin,
    events: EventLog,
    /// Последнее сообщение каждого типа сверху: для REST.
    last: BTreeMap<String, Value>,
    world_dirty: bool,
    pub buckets: Buckets,
    started_at: i64,
}

impl Core {
    pub fn new(cfg: &Config, auth: Arc<Auth>) -> Self {
        let now = now_ms();
        let mut options = HubOptions::new(
            Box::new(move |token| match auth.verify(token) {
                Ok(a) => Ok(Verified {
                    role: a.role,
                    jti: a.jti,
                }),
                Err(reason) => Err(reason.to_string()),
            }),
            Box::new(|| now_ms() as f64),
        );
        options.tick_rate = 20;
        if !cfg.labels.is_empty() {
            options
                .welcome_extra
                .insert("labels".into(), cfg.labels.clone().into());
        }
        let mut hub = BridgeHub::new(options);
        hub.init_mode("clean", "startup")
            .expect("clean — режим протокола");
        Self {
            hub,
            plugin: Plugin {
                link: Upstream::new(cfg.upstream.auth.clone(), now),
            },
            events: EventLog::new(cfg.events_keep),
            last: BTreeMap::new(),
            world_dirty: false,
            buckets: Buckets::default(),
            started_at: now,
        }
    }

    pub fn link(&mut self) -> &mut Link {
        &mut self.plugin.link
    }

    /// Сообщение клиента хаба.
    pub fn client_message(&mut self, id: ClientId, text: &str) {
        self.hub.message(id, text, &mut self.plugin);
    }

    /// Команда от REST: ответ плагина придёт в канал.
    pub fn command(&mut self, t: &'static str, d: Value) -> oneshot::Receiver<Value> {
        let (tx, rx) = oneshot::channel();
        self.plugin.send(t, d, ReplyTo::Rest(tx));
        rx
    }

    /// Раз в 100 мс: затихшие клиенты, команды без ответа.
    pub fn tick(&mut self) {
        self.hub.sweep();
        self.plugin.link.tick(now_ms());
    }

    /// После любого изменения: разобрать, что пришло от плагина, и отдать накопленное клиентам.
    pub fn settle(&mut self) {
        while let Some(happened) = self.plugin.link.pop() {
            match happened {
                Happened::State(state, code) => self.link_state(state, code),
                Happened::Message(msg) => self.plugin_message(&msg),
                Happened::Reply(to, ack) => self.reply(to, ack),
            }
        }
        if self.world_dirty && self.plugin.link.world.ready {
            self.world_dirty = false;
            self.hub.tick += 1;
            self.hub.world(self.plugin.link.world.entities.values());
        }
        self.hub.flush();
    }

    fn reply(&mut self, to: ReplyTo, ack: Value) {
        match to {
            // запрос могли бросить, не дождавшись
            ReplyTo::Rest(tx) => drop(tx.send(ack)),
            ReplyTo::Hub { session, request } => self.hub.complete(&session, &request, Ok(ack)),
        }
    }

    // ---------------------------------------------------------------- сообщения сверху и рассылка вниз

    fn link_state(&mut self, state: LinkState, code: Option<u16>) {
        self.event("service.link", &json!({"state": state.id(), "code": code}));
        let code = code.map_or(String::new(), |c| format!(" (код {c})"));
        log::line(&format!("мост плагина: {}{code}", state.id()));
    }

    fn plugin_message(&mut self, msg: &Value) {
        let (t, d) = (msg["t"].as_str().unwrap_or_default(), &msg["d"]);
        match t {
            "welcome" => self.mirror_mode(&d["mode"], "welcome"),
            "mode.state" => {
                self.mirror_mode(&d["mode"], d["source"].as_str().unwrap_or("upstream"));
            }
            "world.keyframe" | "world.delta" => self.world_dirty = true,
            _ if FORWARD.contains(&t) && d.is_object() => {
                self.last.insert(t.to_string(), d.clone());
                self.publish(t, d, LOGGED.contains(&t));
            }
            _ => {}
        }
    }

    fn mirror_mode(&mut self, mode: &Value, source: &str) {
        if is_mode(mode).is_none() || self.hub.set_mode(mode, source)["data"]["changed"] != true {
            return;
        }
        let state = self.hub.mode_state();
        self.event("mode.state", &state);
        let label = state["label"].as_str().unwrap_or_default();
        log::line(&format!("режим плагина: {label} ({source})"));
    }

    /// Сообщение всем подписанным клиентам и, если logged, в журнал событий.
    pub fn publish(&mut self, t: &str, d: &Value, logged: bool) {
        if let Err(e) = self.hub.publish(t, d) {
            log::line(&format!("сообщение {t} не отправлено: {e}"));
        }
        if logged {
            self.event(t, d);
        }
    }

    pub fn event(&mut self, t: &str, d: &Value) {
        self.events.push(t, d, now_ms());
    }

    /// Токены отозваны: закрыть их соединения.
    pub fn revoke(&mut self, ids: &[String]) {
        let closed = self.hub.revoke(ids);
        self.event(
            "service.tokens",
            &json!({"revoked": ids.len(), "closed": closed}),
        );
        if closed > 0 {
            log::line(&format!("отзыв токенов: закрыто соединений {closed}"));
        }
    }

    // ---------------------------------------------------------------- для REST

    pub fn is_open(&self) -> bool {
        self.plugin.link.is_open()
    }

    /// ok — жива вся цепочка (сервис и мост плагина); сам ответ — 200, пока жив процесс: перезапуск сервиса плагин не
    /// вернёт.
    pub fn health(&self) -> Value {
        json!({
            "ok": self.is_open(),
            "live": true,
            "service": SERVICE_NAME,
            "version": SERVICE_VERSION,
            "uptimeS": (now_ms() - self.started_at + 500).div_euclid(1000),
            "upstream": self.plugin.link.state().id(),
            "mode": self.hub.mode_state(),
            "clients": self.hub.clients.len(),
        })
    }

    /// То же для проверки контейнера: `GET /health` без префикса API.
    pub fn liveness(&self) -> Value {
        json!({
            "ok": true,
            "proto": PROTO,
            "service": SERVICE_NAME,
            "upstream": self.plugin.link.state().id(),
            "mode": self.hub.mode(),
            "clients": self.hub.clients.len(),
        })
    }

    pub fn state(&self, with_world: bool) -> Map<String, Value> {
        let world = &self.plugin.link.world;
        let entities = || world.entities.values().filter(|_| world.ready);
        let mut shown = json!({
            "ready": world.ready,
            "tick": num(world.tick),
            "count": entities().count(),
        });
        if with_world {
            shown["entities"] = entities().cloned().map(Value::Object).collect();
        }
        let last = |t: &str| self.last.get(t).cloned().unwrap_or_default();
        let mut out = Map::new();
        let mut put = |k: &str, v: Value| out.insert(k.into(), v);
        put("mode", self.hub.mode_state());
        put("upstream", self.plugin.link.status());
        put("bot", last("bot.status"));
        put("warden", last("warden.state"));
        put("director", last("director.state"));
        put("telemetry", last("telemetry.server"));
        put("world", shown);
        put("events", json!({"last": self.events.last_id()}));
        put("clients", self.hub.clients.len().into());
        put("donations", json!({"enabled": false}));
        out
    }

    pub fn events_since(&self, after: f64, limit: f64, types: Option<&[&str]>) -> Value {
        self.events.since(after, limit, types)
    }
}
