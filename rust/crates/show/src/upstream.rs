//! Мост плагина Paper: клиент Bridge Protocol v1 без сокета и часов (порт `bridge/src/client.js` и `upstream.js`).
//! Сокет ведёт `link.rs`: сообщает сюда об открытии, сообщениях и разрыве, отправляет то, что отсюда пришло в канал.
//!
//! - hello с токеном, ролью и каналами; при переподключении — resume. Без resume мир сбрасывается и ждёт keyframe.
//! - Роль operator: через сервис режим переключает консоль владельца. Токен — готовый или выпущенный здесь из секрета
//!   моста; выпущенный обновляется на середине срока и уходит в следующее подключение.
//! - Команда без связи — сразу `upstream_down`: пользователь сайта должен узнать это сейчас, а не после таймаута.
//!   Команды, на которые не успел прийти ответ, после переподключения уходят снова с тем же requestId: плагин не
//!   исполнит их дважды.
//! - 4401 и 4400 — не переподключаться: токен или протокол сами не исправятся.

use crate::config::BridgeAuth;
use indexmap::IndexMap;
use maincraft_bridge::json::{self, as_integer, base36, num};
use maincraft_bridge::protocol::{close, decode, unpack, WorldState, LIMITS, PROTO, VERSION};
use maincraft_bridge::token::{issue_token, Claims};
use serde_json::{json, Map, Value};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;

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
const TOKEN_TTL_SEC: i64 = 12 * 3600;
/// Сколько ждать ответа плагина: вдвое дольше, чем он сам даёт своему обработчику.
pub const COMMAND_TIMEOUT_MS: i64 = LIMITS.control_timeout_ms as i64 * 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkState {
    Idle,
    Connecting,
    Open,
    Reconnecting,
    /// Токен моста не подошёл: переподключаться бесполезно.
    Unauthorized,
    ProtocolError,
    Stopped,
}

impl LinkState {
    pub const fn id(self) -> &'static str {
        match self {
            LinkState::Idle => "idle",
            LinkState::Connecting => "connecting",
            LinkState::Open => "open",
            LinkState::Reconnecting => "reconnecting",
            LinkState::Unauthorized => "unauthorized",
            LinkState::ProtocolError => "protocol_error",
            LinkState::Stopped => "stopped",
        }
    }
}

/// Что произошло; R — кому отвечать на команду.
#[derive(Debug, PartialEq)]
pub enum Happened<R> {
    /// Новое состояние связи и код закрытия.
    State(LinkState, Option<u16>),
    /// Сообщение плагина, батч уже разобран.
    Message(Value),
    /// Итог команды без requestId.
    Reply(R, Value),
}

/// Команда control.* плагину.
pub struct Command<R> {
    pub t: &'static str,
    pub d: Value,
    pub to: R,
    /// Свой номер: по нему очередь донатов узнаёт события плагина на свои команды.
    pub request_id: Option<String>,
    pub timeout_ms: i64,
}

struct Pending<R> {
    t: &'static str,
    d: Value,
    to: R,
    deadline: i64,
}

pub struct Upstream<R> {
    auth: BridgeAuth,
    /// Выпущенный токен и до какой секунды он действует.
    minted: Option<(String, i64)>,
    state: LinkState,
    since: i64,
    wire: Option<UnboundedSender<String>>,
    session: Option<String>,
    last_seq: f64,
    pub world: WorldState,
    backoff_ms: i64,
    heard_at: i64,
    pings: u64,
    pending: IndexMap<String, Pending<R>>,
    commands: u64,
    reconnects: u64,
    resumed: u64,
    messages: u64,
    rtt_ms: Option<i64>,
    happened: VecDeque<Happened<R>>,
}

fn refusal(reason: &str) -> Value {
    json!({"ok": false, "reason": reason})
}

impl<R> Upstream<R> {
    pub fn new(auth: BridgeAuth, now: i64) -> Self {
        let mut up = Self {
            auth,
            minted: None,
            state: LinkState::Idle,
            since: now,
            wire: None,
            session: None,
            last_seq: 0.0,
            world: WorldState::new(),
            backoff_ms: LIMITS.backoff_min_ms as i64,
            heard_at: now,
            pings: 0,
            pending: IndexMap::new(),
            commands: 0,
            reconnects: 0,
            resumed: 0,
            messages: 0,
            rtt_ms: None,
            happened: VecDeque::new(),
        };
        up.renew_token(now);
        up
    }

    pub fn state(&self) -> LinkState {
        self.state
    }

    pub fn is_open(&self) -> bool {
        self.state == LinkState::Open
    }

    pub fn pop(&mut self) -> Option<Happened<R>> {
        self.happened.pop_front()
    }

    fn role(&self) -> &'static str {
        match &self.auth {
            BridgeAuth::Token { role, .. } => role,
            BridgeAuth::Mint(_) => "operator",
        }
    }

    fn enter(&mut self, state: LinkState, code: Option<u16>, now: i64) {
        self.state = state;
        self.since = now;
        self.happened.push_back(Happened::State(state, code));
    }

    fn renew_token(&mut self, now: i64) {
        let BridgeAuth::Mint(secret) = &self.auth else {
            return;
        };
        let now_sec = now.div_euclid(1000);
        let fresh = |(_, exp): &(String, i64)| exp - now_sec > TOKEN_TTL_SEC / 2;
        if self.minted.as_ref().is_some_and(fresh) {
            return;
        }
        let exp = now_sec + TOKEN_TTL_SEC;
        let claims = Claims {
            role: "operator".into(),
            exp,
            sub: Some("show-service".into()),
            jti: None,
        };
        let token = issue_token(secret.reveal(), &claims, now_sec, None)
            .expect("секрет и срок проверены в config.rs");
        self.minted = Some((token, exp));
    }

    fn token(&self) -> &str {
        match (&self.auth, &self.minted) {
            (BridgeAuth::Token { token, .. }, _) => token.reveal(),
            (BridgeAuth::Mint(_), Some((token, _))) => token,
            (BridgeAuth::Mint(_), None) => unreachable!("токен выпущен в new"),
        }
    }

    // ---------------------------------------------------------------- соединение

    pub fn connecting(&mut self, now: i64) {
        self.enter(LinkState::Connecting, None, now);
    }

    /// Сокет открыт: представиться. Открытой связь считается после welcome.
    pub fn connected(&mut self, wire: UnboundedSender<String>, now: i64) {
        self.wire = Some(wire);
        self.heard_at = now;
        let mut hello = json!({
            "proto": PROTO,
            "token": self.token(),
            "role": self.role(),
            "want": WANT,
        });
        if let Some(id) = &self.session {
            hello["resume"] = json!({"sessionId": id, "lastSeq": num(self.last_seq)});
        }
        self.raw("hello", hello);
    }

    /// Соединение закрыто: через сколько подключаться снова; None — не подключаться.
    pub fn closed(&mut self, code: u16, now: i64) -> Option<Duration> {
        self.wire = None;
        let fatal = match code {
            close::UNAUTHORIZED => Some((LinkState::Unauthorized, "unauthorized")),
            close::PROTOCOL => Some((LinkState::ProtocolError, "protocol")),
            _ => None,
        };
        if let Some((state, reason)) = fatal {
            self.enter(state, Some(code), now);
            self.refuse_pending(reason);
            return None;
        }
        let delay = self.backoff_ms;
        self.backoff_ms = (delay * 2).min(LIMITS.backoff_max_ms as i64);
        self.reconnects += 1;
        self.enter(LinkState::Reconnecting, Some(code), now);
        Some(Duration::from_millis(delay.unsigned_abs()))
    }

    /// Сервис останавливается: ответить всем, кто ждёт.
    pub fn stop(&mut self, now: i64) {
        self.wire = None;
        self.refuse_pending("stopped");
        self.enter(LinkState::Stopped, None, now);
    }

    fn refuse_pending(&mut self, reason: &str) {
        for (_, p) in self.pending.drain(..) {
            self.happened
                .push_back(Happened::Reply(p.to, refusal(reason)));
        }
    }

    fn raw(&self, t: &str, d: Value) {
        if let Some(wire) = &self.wire {
            let _ = wire.send(json::to_string(&json!({"v": VERSION, "t": t, "d": d})));
        }
    }

    /// Раз в ping_every_ms: ping; false — плагин молчит дольше timeout_ms, соединение мертво.
    pub fn ping(&mut self, now: i64) -> bool {
        if (now - self.heard_at) as f64 > LIMITS.timeout_ms {
            return false;
        }
        self.pings += 1;
        self.raw("ping", json!({"id": self.pings, "ts": now}));
        true
    }

    /// Команды без ответа дольше срока и обновление токена.
    pub fn tick(&mut self, now: i64) {
        self.renew_token(now);
        while let Some(i) = self.pending.values().position(|p| p.deadline <= now) {
            if let Some((_, p)) = self.pending.shift_remove_index(i) {
                self.happened
                    .push_back(Happened::Reply(p.to, refusal("timeout")));
            }
        }
    }

    // ---------------------------------------------------------------- сообщения и команды

    pub fn receive(&mut self, text: &str, now: i64) {
        self.heard_at = now;
        let Ok(envelope) = decode(text) else {
            return;
        };
        for msg in unpack(envelope) {
            self.handle(msg, now);
        }
    }

    fn handle(&mut self, msg: Value, now: i64) {
        self.messages += 1;
        let (t, d) = (msg["t"].as_str().unwrap_or_default(), &msg["d"]);
        let tick = msg["tick"].as_f64();
        let seq = as_integer(&msg["seq"]);
        self.last_seq = seq.map_or(self.last_seq, |s| s.max(self.last_seq));
        match t {
            "welcome" => self.welcome(d, seq, now),
            "world.keyframe" => {
                self.world.apply_keyframe(d, tick);
            }
            "world.delta" => {
                self.world.apply_delta(d, tick);
            }
            "control.ack" => {
                let id = d["requestId"].as_str().unwrap_or_default();
                if let Some(p) = self.pending.shift_remove(id) {
                    let mut ack = d.as_object().cloned().unwrap_or_default();
                    ack.shift_remove("requestId");
                    self.happened
                        .push_back(Happened::Reply(p.to, Value::Object(ack)));
                }
            }
            "pong" => {
                if let Some(ts) = d["ts"].as_f64() {
                    self.rtt_ms = Some(now - ts as i64);
                }
            }
            _ => {}
        }
        self.happened.push_back(Happened::Message(msg));
    }

    fn welcome(&mut self, d: &Value, seq: Option<f64>, now: i64) {
        if d["resumed"] == true {
            self.resumed += 1;
        } else {
            self.world = WorldState::new();
            self.last_seq = seq.unwrap_or(0.0);
        }
        self.session = d["sessionId"].as_str().map(str::to_string);
        self.backoff_ms = LIMITS.backoff_min_ms as i64;
        self.enter(LinkState::Open, None, now);
        for (id, p) in &self.pending {
            self.raw(p.t, with_id(&p.d, id));
        }
    }

    pub fn control(&mut self, c: Command<R>, now: i64) {
        if !self.is_open() {
            let reply = Happened::Reply(c.to, refusal("upstream_down"));
            self.happened.push_back(reply);
            return;
        }
        let id = c.request_id.unwrap_or_else(|| {
            self.commands += 1;
            let stamp = base36(now.unsigned_abs());
            format!("{}-{stamp}-{}", self.role(), self.commands)
        });
        self.raw(c.t, with_id(&c.d, &id));
        let pending = Pending {
            t: c.t,
            d: c.d,
            to: c.to,
            deadline: now + c.timeout_ms,
        };
        self.pending.insert(id, pending);
    }

    /// Для /health и /state: без адреса, токена и секрета.
    pub fn status(&self) -> Value {
        json!({
            "state": self.state.id(),
            "role": self.role(),
            "since": self.since,
            "rttMs": self.rtt_ms,
            "reconnects": self.reconnects,
            "resumed": self.resumed,
            "messages": self.messages,
            "tokenExp": self.minted.as_ref().map(|(_, exp)| exp),
        })
    }
}

fn with_id(d: &Value, id: &str) -> Value {
    let mut out: Map<String, Value> = d.as_object().cloned().unwrap_or_default();
    out.insert("requestId".into(), id.into());
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secret::Secret;
    use maincraft_bridge::protocol::encode_envelope;
    use maincraft_bridge::token::{verify_token, VerifyOptions};
    use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

    const SECRET: &str = "unit-test-bridge-secret-0123456789-abcdef";
    const NOW: i64 = 1_800_000_000_000;

    type Up = Upstream<&'static str>;

    fn up() -> Up {
        Upstream::new(BridgeAuth::Mint(Secret::new(SECRET)), NOW)
    }

    fn sent(rx: &mut UnboundedReceiver<String>) -> Vec<Value> {
        std::iter::from_fn(|| rx.try_recv().ok())
            .map(|s| serde_json::from_str(&s).unwrap())
            .collect()
    }

    fn drain(u: &mut Up) -> Vec<Happened<&'static str>> {
        std::iter::from_fn(|| u.pop()).collect()
    }

    fn say(u: &mut Up, t: &str, d: Value, seq: u64, now: i64) {
        u.receive(&encode_envelope(t, &d, seq, 0, now as f64), now);
    }

    fn open(u: &mut Up, resumed: bool, seq: u64, now: i64) -> UnboundedReceiver<String> {
        let (tx, rx) = unbounded_channel();
        u.connecting(now);
        u.connected(tx, now);
        let welcome = json!({"sessionId": "s1", "resumed": resumed, "mode": "show"});
        say(u, "welcome", welcome, seq, now);
        rx
    }

    fn command(to: &'static str) -> Command<&'static str> {
        Command {
            t: "control.chaos",
            d: json!({"effect": "taunt"}),
            to,
            request_id: None,
            timeout_ms: COMMAND_TIMEOUT_MS,
        }
    }

    #[test]
    fn hello_welcome_and_resume() {
        let mut u = up();
        let mut rx = open(&mut u, false, 1, NOW);
        let hello = &sent(&mut rx)[0];
        assert_eq!((&hello["v"], &hello["t"]), (&json!(1), &json!("hello")));
        assert_eq!(hello["d"]["role"], "operator");
        assert_eq!(hello["d"].get("resume"), None);
        let auth = verify_token(
            SECRET,
            Some(&hello["d"]["token"]),
            NOW / 1000,
            &VerifyOptions::default(),
        );
        assert_eq!(auth.unwrap().role, "operator");
        assert!(u.is_open());
        let states: Vec<_> = drain(&mut u)
            .into_iter()
            .filter_map(|h| match h {
                Happened::State(s, _) => Some(s.id()),
                _ => None,
            })
            .collect();
        assert_eq!(states, ["connecting", "open"]);

        say(&mut u, "bot.status", json!({"health": 5}), 7, NOW);
        assert_eq!(u.closed(1006, NOW), Some(Duration::from_millis(500)));
        let mut rx = open(&mut u, true, 8, NOW + 600);
        assert_eq!(
            sent(&mut rx)[0]["d"]["resume"],
            json!({"sessionId": "s1", "lastSeq": 7})
        );
        assert_eq!(u.status()["resumed"], 1);
    }

    #[test]
    fn commands_survive_a_reconnect_and_time_out() {
        let mut u = up();
        u.control(command("early"), NOW);
        assert_eq!(
            drain(&mut u),
            [Happened::Reply("early", refusal("upstream_down"))]
        );

        let mut rx = open(&mut u, false, 1, NOW);
        u.control(command("first"), NOW);
        u.control(command("second"), NOW);
        let first = sent(&mut rx)[1]["d"]["requestId"].clone();
        u.closed(1006, NOW + 10);
        let mut rx = open(&mut u, true, 2, NOW + 600);
        let again = sent(&mut rx);
        assert_eq!(again.len(), 3, "hello и обе команды без ответа");
        assert_eq!(again[1]["d"]["requestId"], first);

        drain(&mut u);
        let ack = json!({"requestId": first, "ok": true, "target": "zombie"});
        say(&mut u, "control.ack", ack, 3, NOW + 700);
        assert_eq!(
            drain(&mut u)[0],
            Happened::Reply("first", json!({"ok": true, "target": "zombie"}))
        );
        u.tick(NOW + COMMAND_TIMEOUT_MS - 1);
        assert_eq!(drain(&mut u), []);
        u.tick(NOW + COMMAND_TIMEOUT_MS);
        assert_eq!(
            drain(&mut u),
            [Happened::Reply("second", refusal("timeout"))]
        );
    }

    #[test]
    fn bad_token_ends_the_link_and_backoff_grows() {
        let mut u = up();
        let delays: Vec<u128> = (0..6)
            .map(|_| u.closed(1006, NOW).unwrap().as_millis())
            .collect();
        assert_eq!(delays, [500, 1000, 2000, 4000, 8000, 8000]);
        let _rx = open(&mut u, false, 1, NOW);
        assert_eq!(
            u.closed(1006, NOW).unwrap().as_millis(),
            500,
            "после welcome — сначала"
        );
        let _rx = open(&mut u, false, 1, NOW);
        u.control(command("waiting"), NOW);
        drain(&mut u);
        assert_eq!(u.closed(close::UNAUTHORIZED, NOW), None);
        assert_eq!(
            drain(&mut u),
            [
                Happened::State(LinkState::Unauthorized, Some(4401)),
                Happened::Reply("waiting", refusal("unauthorized")),
            ]
        );
    }

    #[test]
    fn silence_and_token_renewal() {
        let mut u = up();
        let mut rx = open(&mut u, false, 1, NOW);
        sent(&mut rx);
        assert!(u.ping(NOW + 5000));
        assert_eq!(sent(&mut rx)[0]["d"], json!({"id": 1, "ts": NOW + 5000}));
        say(
            &mut u,
            "pong",
            json!({"id": 1, "ts": NOW + 5000}),
            2,
            NOW + 5012,
        );
        assert_eq!(u.status()["rttMs"], 12);
        assert!(!u.ping(NOW + 5012 + 15_001));

        let exp = u.status()["tokenExp"].clone();
        u.tick(NOW + 5 * 3_600_000);
        assert_eq!(u.status()["tokenExp"], exp, "до середины срока — тот же");
        u.tick(NOW + 7 * 3_600_000);
        assert_eq!(u.status()["tokenExp"], NOW / 1000 + (7 + 12) * 3600);
    }
}
