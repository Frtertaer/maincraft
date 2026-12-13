//! Сервер протокола моста без транспорта (порт `modules/bridge/src/hub.js`): сессии, роли, каналы, resume, батчи по
//! тику, keyframe, backpressure, команды control.* с ограничением частоты, идемпотентностью и таймаутом.
//!
//! Таймеров нет: время — из `now()`, таймауты проверяет `sweep()`. Команды, которые надо исполнить снаружи (у
//! show-сервиса — переслать плагину), хаб возвращает как [`Forward`]; итог приходит обратно в [`Hub::finish`].

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use indexmap::IndexMap;
use serde_json::{Map, Value};
use tokio::sync::mpsc;

use crate::protocol::*;

const BATCH_OVERHEAD: usize = 96;

/// Что уходит в сокет клиента.
#[derive(Debug)]
pub enum Out {
    Text(String),
    Close(u16, String),
}

/// Соединение с клиентом: очередь на отправку и счётчик неотправленных байт (аналог bufferedAmount).
#[derive(Clone)]
pub struct Conn {
    pub tx: mpsc::UnboundedSender<Out>,
    pub buffered: Arc<AtomicUsize>,
}

impl Conn {
    pub fn new() -> (Conn, mpsc::UnboundedReceiver<Out>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Conn {
                tx,
                buffered: Arc::new(AtomicUsize::new(0)),
            },
            rx,
        )
    }
    fn send(&self, text: String) -> bool {
        let n = text.len();
        if self.tx.send(Out::Text(text)).is_err() {
            return false;
        }
        self.buffered.fetch_add(n, Ordering::Relaxed);
        true
    }
    fn close(&self, code: u16, reason: &str) {
        let _ = self.tx.send(Out::Close(code, reason.to_string()));
    }
    fn buffered_amount(&self) -> usize {
        self.buffered.load(Ordering::Relaxed)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CState {
    Hello,
    Ready,
    Closed,
}

struct Client {
    conn: Conn,
    state: CState,
    opened_at: i64,
    last_heard: i64,
    role: Option<Role>,
    channels: u16,
    channel_list: Vec<Channel>,
    session: Option<String>,
    last_seq: u64,
    need_keyframe: bool,
    lagging: bool,
    errors: u32,
}

impl Client {
    fn has(&self, ch: Channel) -> bool {
        self.channels & ch.bit() != 0
    }
}

struct Entry {
    done: bool,
    result: Option<Value>,
    at: i64,
}

struct Session {
    id: String,
    role: Role,
    client: Option<u64>,
    closed_at: Option<i64>,
    need_keyframe: bool,
    recent: IndexMap<String, Entry>,
    tokens: f64,
    tokens_at: i64,
}

#[derive(Clone)]
struct Item {
    seq: u64,
    ch: Channel,
    t: &'static str,
    text: Arc<str>,
    tick: i64,
}

struct Ring {
    items: VecDeque<Item>,
    evicted_max: u64,
}

/// Команда, которую исполняет хозяин хаба; итог — `Hub::finish(session, request_id, result)`.
#[derive(Debug, Clone)]
pub struct Forward {
    pub session: String,
    pub request_id: String,
    pub t: String,
    pub d: Map<String, Value>,
    #[allow(dead_code)]
    pub role: Role,
}

pub type Verify = Box<dyn Fn(&str) -> Result<Role, &'static str> + Send>;
pub type Now = Arc<dyn Fn() -> i64 + Send + Sync>;

#[derive(Default, Debug, Clone, serde::Serialize)]
pub struct Stats {
    pub connections: u64,
    pub rejected: u64,
    pub published: u64,
    pub frames: u64,
    pub bytes: u64,
    pub keyframes: u64,
    #[serde(rename = "skippedDeltas")]
    pub skipped_deltas: u64,
    pub replayed: u64,
    pub resumes: u64,
    pub controls: u64,
    #[serde(rename = "rateLimited")]
    pub rate_limited: u64,
    pub duplicates: u64,
    pub timeouts: u64,
    pub errors: u64,
    #[serde(rename = "cleanRefused")]
    pub clean_refused: u64,
    #[serde(rename = "modeChanges")]
    pub mode_changes: u64,
}

pub struct ModeState {
    pub mode: &'static str,
    pub since: i64,
    pub source: String,
}

pub struct Hub {
    verify: Verify,
    now: Now,
    epoch: String,
    pub tick_rate: i64,
    pub tick: i64,
    seq: u64,
    flushed_seq: u64,
    outbox: Vec<Item>,
    rings: HashMap<Channel, Ring>,
    world: WorldTracker,
    kf: u64,
    last_keyframe_tick: i64,
    clients: BTreeMap<u64, Client>,
    sessions: IndexMap<String, Session>,
    session_seq: u64,
    pub stats: Stats,
    mode: ModeState,
    /// Типы control.*, которые исполняет хозяин (у сервиса — плагин наверху).
    handled: Vec<&'static str>,
    /// control.mode только от роли operator (у сервиса всегда, как у моста плагина).
    pub mode_needs_operator: bool,
}

fn mode_static(m: &str) -> &'static str {
    if m == "show" {
        "show"
    } else {
        "clean"
    }
}

impl Hub {
    pub fn new(verify: Verify, now: Now, handled: Vec<&'static str>) -> Hub {
        let t = now();
        Hub {
            verify,
            epoch: to_base36(t as u64),
            now,
            tick_rate: 20,
            tick: 0,
            seq: 0,
            flushed_seq: 0,
            outbox: Vec::new(),
            rings: HashMap::new(),
            world: WorldTracker::default(),
            kf: 0,
            last_keyframe_tick: i64::MIN / 2,
            clients: BTreeMap::new(),
            sessions: IndexMap::new(),
            session_seq: 0,
            stats: Stats::default(),
            mode: ModeState {
                mode: "clean",
                since: t,
                source: "default".into(),
            },
            handled,
            mode_needs_operator: false,
        }
    }

    fn now(&self) -> i64 {
        (self.now)()
    }

    // ------------------------------------------------------------------ режим

    pub fn init_mode(&mut self, mode: &str, source: &str) {
        self.mode = ModeState {
            mode: mode_static(mode),
            since: self.now(),
            source: source.into(),
        };
    }

    pub fn mode(&self) -> &'static str {
        self.mode.mode
    }

    pub fn is_show(&self) -> bool {
        self.mode.mode == "show"
    }

    pub fn mode_state(&self) -> Value {
        let mut m = Map::new();
        m.insert("mode".into(), self.mode.mode.into());
        m.insert("label".into(), mode_label(self.mode.mode).into());
        m.insert("since".into(), self.mode.since.into());
        m.insert("source".into(), self.mode.source.clone().into());
        Value::Object(m)
    }

    /// Сменить режим: публикует mode.state. Ответ как у JS-хаба: {ok, reason, data: {…, changed}}.
    pub fn set_mode(&mut self, mode: &str, source: &str) -> (Value, bool) {
        if !mode_ok(mode) {
            return (
                serde_json::json!({"ok": false, "reason": "bad_mode"}),
                false,
            );
        }
        let changed = mode != self.mode.mode;
        if changed {
            self.mode = ModeState {
                mode: mode_static(mode),
                since: self.now(),
                source: source.into(),
            };
            self.stats.mode_changes += 1;
            let st = self.mode_state();
            let _ = self.publish("mode.state", &st);
        }
        let mut data = self.mode_state().as_object().cloned().unwrap();
        data.insert("changed".into(), changed.into());
        let mut out = Map::new();
        out.insert("ok".into(), true.into());
        out.insert("reason".into(), Value::Null);
        out.insert("data".into(), Value::Object(data));
        (Value::Object(out), changed)
    }

    pub fn client_count(&self) -> usize {
        self.clients.len()
    }

    // ------------------------------------------------------------------ транспорт

    pub fn open(&mut self, id: u64, conn: Conn) {
        let now = self.now();
        self.clients.insert(
            id,
            Client {
                conn,
                state: CState::Hello,
                opened_at: now,
                last_heard: now,
                role: None,
                channels: 0,
                channel_list: vec![],
                session: None,
                last_seq: 0,
                need_keyframe: false,
                lagging: false,
                errors: 0,
            },
        );
        self.stats.connections += 1;
    }

    /// Текст от клиента; команды для хозяина — в ответе.
    pub fn message(&mut self, id: u64, text: &str) -> Vec<Forward> {
        let now = self.now();
        let state = match self.clients.get_mut(&id) {
            Some(c) if c.state != CState::Closed => {
                c.last_heard = now;
                c.state
            }
            _ => return vec![],
        };
        let m = match decode(text) {
            Ok(m) => m,
            Err(e) => {
                if state == CState::Hello {
                    self.drop_client(id, close::PROTOCOL, e.0);
                } else {
                    self.error(id, e.0);
                }
                return vec![];
            }
        };
        if state == CState::Hello {
            self.hello(id, m);
            return vec![];
        }
        let t = m
            .get("t")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        let d = m
            .get("d")
            .and_then(|d| d.as_object())
            .cloned()
            .unwrap_or_default();
        match t.as_str() {
            "ping" => {
                let mut p = Map::new();
                p.insert("id".into(), d.get("id").cloned().unwrap_or(Value::Null));
                p.insert("ts".into(), d.get("ts").cloned().unwrap_or(Value::Null));
                p.insert("serverTime".into(), now.into());
                self.direct(id, "pong", &Value::Object(p), None);
                vec![]
            }
            "control.chaos" | "control.director" | "control.bot" | "control.mode" => {
                self.control(id, &t, d)
            }
            "hello" => {
                self.error(id, "already_hello");
                vec![]
            }
            _ => {
                self.error(id, "unknown_type");
                vec![]
            }
        }
    }

    /// Соединение закрыто (любой стороной).
    pub fn closed(&mut self, id: u64) {
        let now = self.now();
        let c = match self.clients.remove(&id) {
            Some(c) => c,
            None => return,
        };
        if let Some(sid) = &c.session {
            if let Some(s) = self.sessions.get_mut(sid) {
                if s.client == Some(id) {
                    s.client = None;
                    s.closed_at = Some(now);
                    s.need_keyframe = c.need_keyframe;
                }
            }
        }
    }

    fn drop_client(&mut self, id: u64, code: u16, reason: &str) {
        if let Some(c) = self.clients.get(&id) {
            if c.state == CState::Hello {
                self.stats.rejected += 1;
            }
            c.conn.close(code, reason);
        }
        self.closed(id);
    }

    /// Закрыть всех (остановка сервиса).
    pub fn close_all(&mut self, code: u16, reason: &str) {
        let ids: Vec<u64> = self.clients.keys().copied().collect();
        for id in ids {
            if let Some(c) = self.clients.get(&id) {
                c.conn.close(code, reason);
            }
            self.closed(id);
        }
    }

    fn hello(&mut self, id: u64, m: Map<String, Value>) {
        if m.get("t").and_then(|t| t.as_str()) != Some("hello") {
            return self.drop_client(id, close::PROTOCOL, "hello_expected");
        }
        let d = m
            .get("d")
            .and_then(|d| d.as_object())
            .cloned()
            .unwrap_or_default();
        if d.get("proto").and_then(|p| p.as_str()) != Some(PROTO) {
            return self.drop_client(id, close::PROTOCOL, "bad_proto");
        }
        let token = d.get("token").and_then(|t| t.as_str()).unwrap_or("");
        let role = match (self.verify)(token) {
            Ok(r) => r,
            Err(reason) => {
                return self.drop_client(
                    id,
                    close::UNAUTHORIZED,
                    if token.is_empty() {
                        "malformed"
                    } else {
                        reason
                    },
                )
            }
        };
        match d.get("role") {
            None => {}
            Some(Value::String(r)) if r == role.as_str() => {}
            Some(_) => return self.drop_client(id, close::UNAUTHORIZED, "role_mismatch"),
        }
        let channels = granted_channels(role, d.get("want"));
        let now = self.now();
        {
            let c = self.clients.get_mut(&id).unwrap();
            c.role = Some(role);
            c.channels = channels.iter().fold(0, |a, ch| a | ch.bit());
            c.channel_list = channels.clone();
            c.state = CState::Ready;
        }

        // resume: та же сессия этого запуска сервера
        let mut session_id: Option<String> = None;
        let mut resumed = false;
        if let Some(Value::Object(r)) = d.get("resume") {
            if let Some(sid) = r.get("sessionId").and_then(|s| s.as_str()) {
                let last_seq = r
                    .get("lastSeq")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.fract() == 0.0 && *v >= 0.0 && (*v as u64) <= self.flushed_seq)
                    .map(|v| v as u64);
                let ok =
                    self.sessions.get(sid).is_some_and(|s| s.role == role) && last_seq.is_some();
                if ok {
                    let old = self
                        .sessions
                        .get(sid)
                        .and_then(|s| s.client)
                        .filter(|&o| o != id);
                    if let Some(old) = old {
                        if let Some(oc) = self.clients.get(&old) {
                            oc.conn
                                .close(close::NORMAL, "сессия продолжена другим соединением");
                        }
                        self.closed(old);
                    }
                    session_id = Some(sid.to_string());
                    resumed = true;
                    self.stats.resumes += 1;
                    self.clients.get_mut(&id).unwrap().last_seq = last_seq.unwrap();
                }
            }
        }
        let sid = match session_id {
            Some(s) => s,
            None => {
                self.session_seq += 1;
                let sid = format!("{}-{}", self.epoch, self.session_seq);
                self.sessions.insert(
                    sid.clone(),
                    Session {
                        id: sid.clone(),
                        role,
                        client: None,
                        closed_at: None,
                        need_keyframe: false,
                        recent: IndexMap::new(),
                        tokens: LIMITS.control_per_sec,
                        tokens_at: now,
                    },
                );
                sid
            }
        };
        let session_need_kf = {
            let s = self.sessions.get_mut(&sid).unwrap();
            s.client = Some(id);
            s.closed_at = None;
            s.need_keyframe
        };
        let client_last_seq = {
            let c = self.clients.get_mut(&id).unwrap();
            c.session = Some(sid.clone());
            c.last_seq
        };

        let mut replay: Vec<Item> = Vec::new();
        let mut world_covered = true;
        let mut missed: Vec<Value> = Vec::new();
        if resumed {
            for ch in &channels {
                let ring = match self.rings.get(ch) {
                    Some(r) => r,
                    None => continue,
                };
                if ring.evicted_max > client_last_seq {
                    if *ch == Channel::World {
                        world_covered = false;
                    } else {
                        missed.push(ch.as_str().into());
                    }
                    continue;
                }
                for it in &ring.items {
                    if it.seq > client_last_seq && it.seq <= self.flushed_seq {
                        replay.push(it.clone());
                    }
                }
            }
            replay.sort_by_key(|it| it.seq);
        }
        let need_kf =
            channels.contains(&Channel::World) && (!resumed || session_need_kf || !world_covered);
        self.clients.get_mut(&id).unwrap().need_keyframe = need_kf;
        if need_kf {
            replay.retain(|it| it.ch != Channel::World);
        }
        let welcome_tick = replay.first().map(|it| it.tick).unwrap_or(self.tick);
        let mut w = Map::new();
        w.insert("sessionId".into(), sid.clone().into());
        w.insert("serverTime".into(), now.into());
        w.insert("tickRate".into(), self.tick_rate.into());
        w.insert("keyframeEvery".into(), LIMITS.keyframe_every_ticks.into());
        w.insert("role".into(), role.as_str().into());
        w.insert("mode".into(), self.mode.mode.into());
        w.insert(
            "channels".into(),
            Value::Array(channels.iter().map(|c| c.as_str().into()).collect()),
        );
        w.insert("resumed".into(), resumed.into());
        w.insert("missed".into(), Value::Array(missed));
        self.direct(id, "welcome", &Value::Object(w), Some(welcome_tick));
        if !replay.is_empty() {
            self.stats.replayed += replay.len() as u64;
            let items: Vec<(u64, Arc<str>)> =
                replay.iter().map(|it| (it.seq, it.text.clone())).collect();
            self.send(id, &items);
        }
        if resumed {
            let fs = self.flushed_seq;
            let c = self.clients.get_mut(&id).unwrap();
            c.last_seq = c.last_seq.max(fs);
        }
    }

    // ------------------------------------------------------------------ сообщения

    /// Сообщение только этому клиенту (сессия, ответы): seq — последний доставленный ему.
    fn direct(&mut self, id: u64, t: &str, d: &Value, tick: Option<i64>) {
        let now = self.now();
        let tick = tick.unwrap_or(self.tick);
        let c = match self.clients.get(&id) {
            Some(c) => c,
            None => return,
        };
        if c.state != CState::Ready && t != "error" {
            return;
        }
        let text: Arc<str> = envelope_text(t, &d.to_string(), c.last_seq, tick, now).into();
        let seq = c.last_seq;
        self.send(id, &[(seq, text)]);
    }

    fn error(&mut self, id: u64, code: &str) {
        self.stats.errors += 1;
        let over = {
            let c = match self.clients.get_mut(&id) {
                Some(c) => c,
                None => return,
            };
            c.errors += 1;
            c.errors > LIMITS.max_errors
        };
        if over {
            return self.drop_client(id, close::PROTOCOL, "too_many_errors");
        }
        self.direct(id, "error", &serde_json::json!({ "code": code }), None);
    }

    /// Сообщение потока: seq, кольцо канала, отправка на ближайшем flush.
    pub fn publish(&mut self, t: &str, d: &Value) -> Result<u64, ProtocolError> {
        let ch = match channel_of(t) {
            Some(ch) if ch != Channel::Control => ch,
            _ => return Err(ProtocolError("bad_type")),
        };
        let t_static: &'static str = match t {
            "world.keyframe" => "world.keyframe",
            "world.delta" => "world.delta",
            "bot.status" => "bot.status",
            "warden.state" => "warden.state",
            "director.state" => "director.state",
            "persona.update" => "persona.update",
            "chaos.event" => "chaos.event",
            "telemetry.server" => "telemetry.server",
            "mode.state" => "mode.state",
            "donation.event" => "donation.event",
            _ => return Err(ProtocolError("bad_type")),
        };
        let seq = self.seq + 1;
        let text = envelope_text(t, &d.to_string(), seq, self.tick, self.now());
        if text.len() > LIMITS.max_frame_bytes - BATCH_OVERHEAD {
            return Err(ProtocolError("too_big"));
        }
        self.seq = seq;
        let item = Item {
            seq,
            ch,
            t: t_static,
            text: text.into(),
            tick: self.tick,
        };
        let ring = self.rings.entry(ch).or_insert_with(|| Ring {
            items: VecDeque::with_capacity(64),
            evicted_max: 0,
        });
        if ring.items.len() == LIMITS.resume_window {
            if let Some(old) = ring.items.pop_front() {
                ring.evicted_max = old.seq;
            }
        }
        ring.items.push_back(item.clone());
        self.outbox.push(item);
        self.stats.published += 1;
        Ok(seq)
    }

    /// Полный список сущностей тика: delta относительно прошлого тика.
    pub fn world<'a>(
        &mut self,
        list: impl Iterator<Item = &'a Map<String, Value>>,
    ) -> Option<Value> {
        let delta = self.world.update(list);
        if let Some(d) = &delta {
            let _ = self.publish("world.delta", d);
        }
        delta
    }

    fn keyframe_items(&mut self) -> Vec<(u64, Arc<str>)> {
        self.kf += 1;
        let seq = self.seq;
        let list: Vec<Value> = self.world.entities.values().map(|e| e.to_json()).collect();
        let now = self.now();
        let tick = self.tick;
        split_keyframe(&list, self.kf, LIMITS.max_frame_bytes)
            .unwrap_or_default()
            .into_iter()
            .map(|d| {
                (
                    seq,
                    Arc::<str>::from(envelope_text(
                        "world.keyframe",
                        &d.to_string(),
                        seq,
                        tick,
                        now,
                    )),
                )
            })
            .collect()
    }

    /// Отправка накопленного за тик: одно сообщение или batch ≤ maxFrameBytes на клиента.
    pub fn flush(&mut self) {
        let periodic = self.tick - self.last_keyframe_tick >= LIMITS.keyframe_every_ticks;
        if periodic {
            self.last_keyframe_tick = self.tick;
        }
        let mut kf_items: Option<Vec<(u64, Arc<str>)>> = None;
        let ids: Vec<u64> = self.clients.keys().copied().collect();
        let outbox = std::mem::take(&mut self.outbox);
        for id in ids {
            let (wants_world, congested, mut need_kf, mut lagging) = {
                let c = match self.clients.get(&id) {
                    Some(c) if c.state == CState::Ready => c,
                    _ => continue,
                };
                (
                    c.has(Channel::World),
                    c.conn.buffered_amount() > LIMITS.backpressure_bytes,
                    c.need_keyframe,
                    c.lagging,
                )
            };
            if congested && wants_world {
                need_kf = true;
                lagging = true;
            }
            let mut items: Vec<(u64, Arc<str>)> = Vec::new();
            {
                let c = self.clients.get(&id).unwrap();
                for it in &outbox {
                    if !c.has(it.ch) {
                        continue;
                    }
                    if it.t == "world.delta" && need_kf {
                        if lagging {
                            self.stats.skipped_deltas += 1;
                        }
                        continue;
                    }
                    items.push((it.seq, it.text.clone()));
                }
            }
            if wants_world && !congested && (need_kf || periodic) {
                if kf_items.is_none() {
                    kf_items = Some(self.keyframe_items());
                }
                items.extend(kf_items.as_ref().unwrap().iter().cloned());
                need_kf = false;
                lagging = false;
                self.stats.keyframes += 1;
            }
            {
                let seq = self.seq;
                let c = self.clients.get_mut(&id).unwrap();
                c.need_keyframe = need_kf;
                c.lagging = lagging;
                c.last_seq = seq;
            }
            if !items.is_empty() {
                self.send(id, &items);
            }
        }
        self.flushed_seq = self.seq;
    }

    /// Отправка по порядку: одно — как есть, несколько — batch; seq батча — наибольший seq в нём.
    fn send(&mut self, id: u64, items: &[(u64, Arc<str>)]) {
        if items.len() == 1 {
            return self.write(id, items[0].1.to_string());
        }
        let limit = LIMITS.max_frame_bytes - BATCH_OVERHEAD;
        let mut cur: Vec<&str> = Vec::new();
        let mut size = 0usize;
        let mut top = 0u64;
        let mut frames: Vec<String> = Vec::new();
        let now = self.now();
        let tick = self.tick;
        for (seq, text) in items {
            let n = text.len() + 1;
            if !cur.is_empty() && size + n > limit {
                frames.push(if cur.len() == 1 {
                    cur[0].to_string()
                } else {
                    encode_batch(&cur, top, tick, now)
                });
                cur.clear();
                size = 0;
                top = 0;
            }
            cur.push(text);
            size += n;
            top = top.max(*seq);
        }
        if !cur.is_empty() {
            frames.push(if cur.len() == 1 {
                cur[0].to_string()
            } else {
                encode_batch(&cur, top, tick, now)
            });
        }
        for f in frames {
            self.write(id, f);
        }
    }

    fn write(&mut self, id: u64, text: String) {
        let n = text.len() as u64;
        if let Some(c) = self.clients.get(&id) {
            if c.conn.send(text) {
                self.stats.frames += 1;
                self.stats.bytes += n;
            }
        }
    }

    // ------------------------------------------------------------------ control.*

    fn can_write(&self, role: Role, t: &str) -> bool {
        if !role.writes(t) {
            return false;
        }
        !(t == "control.mode" && self.mode_needs_operator && role != Role::Operator)
    }

    fn control(&mut self, id: u64, t: &str, d: Map<String, Value>) -> Vec<Forward> {
        let request_id = match d.get("requestId") {
            Some(Value::String(r))
                if !r.is_empty() && r.chars().count() <= LIMITS.request_id_max =>
            {
                r.clone()
            }
            _ => {
                self.error(id, "bad_request");
                return vec![];
            }
        };
        let (role, sid) = match self.clients.get(&id) {
            Some(c) => (c.role.unwrap(), c.session.clone().unwrap()),
            None => return vec![],
        };
        if !self.can_write(role, t) {
            self.ack(
                &sid,
                &request_id,
                &serde_json::json!({"ok": false, "reason": "forbidden"}),
            );
            return vec![];
        }
        let prev = self.sessions.get(&sid).and_then(|s| {
            s.recent
                .get(&request_id)
                .map(|e| (e.done, e.result.clone()))
        });
        if let Some((done, result)) = prev {
            self.stats.duplicates += 1;
            if done {
                self.ack(&sid, &request_id, &result.unwrap_or(Value::Null));
            }
            return vec![];
        }
        if t == "control.mode" && !self.handled.contains(&"control.mode") {
            let mode = d
                .get("mode")
                .and_then(|m| m.as_str())
                .unwrap_or("")
                .to_string();
            let (res, _) = self.set_mode(&mode, "control");
            self.settle_now(&sid, &request_id, res);
            return vec![];
        }
        if (t == "control.chaos" || t == "control.director") && !self.is_show() {
            self.stats.clean_refused += 1;
            self.settle_now(
                &sid,
                &request_id,
                serde_json::json!({"ok": false, "reason": "clean_mode"}),
            );
            return vec![];
        }
        if t == "control.chaos" {
            let now = self.now();
            let s = self.sessions.get_mut(&sid).unwrap();
            s.tokens = (s.tokens + ((now - s.tokens_at) as f64 / 1000.0) * LIMITS.control_per_sec)
                .min(LIMITS.control_per_sec);
            s.tokens_at = now;
            if s.tokens < 1.0 {
                self.stats.rate_limited += 1;
                self.ack(
                    &sid,
                    &request_id,
                    &serde_json::json!({"ok": false, "reason": "rate_limited"}),
                );
                return vec![];
            }
            s.tokens -= 1.0;
        }
        if !self.handled.contains(&t) {
            self.ack(
                &sid,
                &request_id,
                &serde_json::json!({"ok": false, "reason": "unsupported"}),
            );
            return vec![];
        }
        self.remember(&sid, &request_id);
        self.stats.controls += 1;
        vec![Forward {
            session: sid,
            request_id,
            t: t.to_string(),
            d,
            role,
        }]
    }

    fn remember(&mut self, sid: &str, request_id: &str) {
        let now = self.now();
        if let Some(s) = self.sessions.get_mut(sid) {
            s.recent.insert(
                request_id.to_string(),
                Entry {
                    done: false,
                    result: None,
                    at: now,
                },
            );
            if s.recent.len() > LIMITS.recent_requests {
                s.recent.shift_remove_index(0);
            }
        }
    }

    fn settle_now(&mut self, sid: &str, request_id: &str, res: Value) {
        self.remember(sid, request_id);
        let r = normalize_result(&res);
        if let Some(e) = self
            .sessions
            .get_mut(sid)
            .and_then(|s| s.recent.get_mut(request_id))
        {
            e.done = true;
            e.result = Some(r.clone());
        }
        self.ack(sid, request_id, &r);
    }

    /// Итог команды, отданной хозяину. Поздний итог (после таймаута) не меняет ack.
    pub fn finish(&mut self, sid: &str, request_id: &str, res: &Value) {
        let r = normalize_result(res);
        let fresh = match self
            .sessions
            .get_mut(sid)
            .and_then(|s| s.recent.get_mut(request_id))
        {
            Some(e) if !e.done => {
                e.done = true;
                e.result = Some(r.clone());
                true
            }
            _ => false,
        };
        if fresh {
            self.ack(sid, request_id, &r);
        }
    }

    /// ack идёт текущему соединению сессии (после переподключения — новому).
    fn ack(&mut self, sid: &str, request_id: &str, result: &Value) {
        let client = match self.sessions.get(sid).and_then(|s| s.client) {
            Some(c) => c,
            None => return,
        };
        if self
            .clients
            .get(&client)
            .is_none_or(|c| c.state != CState::Ready)
        {
            return;
        }
        let mut d = Map::new();
        d.insert("requestId".into(), request_id.into());
        if let Value::Object(r) = result {
            for (k, v) in r {
                d.insert(k.clone(), v.clone());
            }
        }
        self.direct(client, "control.ack", &Value::Object(d), None);
    }

    // ------------------------------------------------------------------ время

    /// Таймауты: hello, молчание клиента, исполнение команд; старые сессии.
    pub fn sweep(&mut self) {
        let now = self.now();
        let mut drops = Vec::new();
        for (id, c) in &self.clients {
            if c.state == CState::Hello && now - c.opened_at > LIMITS.hello_timeout_ms as i64 {
                drops.push((*id, "hello_timeout"));
            } else if c.state == CState::Ready && now - c.last_heard > LIMITS.timeout_ms as i64 {
                drops.push((*id, "timeout"));
            }
        }
        for (id, reason) in drops {
            self.drop_client(id, close::TIMEOUT, reason);
        }
        let mut acks = Vec::new();
        let mut dead = Vec::new();
        for (sid, s) in self.sessions.iter_mut() {
            for (rid, e) in s.recent.iter_mut() {
                if !e.done && now - e.at > LIMITS.control_timeout_ms as i64 {
                    e.done = true;
                    let r = serde_json::json!({"ok": false, "reason": "timeout"});
                    e.result = Some(r.clone());
                    acks.push((sid.clone(), rid.clone(), r));
                }
            }
            if s.client.is_none()
                && s.closed_at
                    .is_some_and(|c| now - c > LIMITS.timeout_ms as i64 * 4)
            {
                dead.push(s.id.clone());
            }
        }
        for (sid, rid, r) in acks {
            self.stats.timeouts += 1;
            self.ack(&sid, &rid, &r);
        }
        for sid in dead {
            self.sessions.shift_remove(&sid);
        }
    }
}

/// {ok, reason, target?, data?, error?} как normalizeResult в JS.
pub fn normalize_result(res: &Value) -> Value {
    let mut out = Map::new();
    match res {
        Value::Object(r) => {
            let ok = truthy(r.get("ok"));
            out.insert("ok".into(), ok.into());
            out.insert(
                "reason".into(),
                if ok {
                    Value::Null
                } else {
                    match r.get("reason") {
                        None | Some(Value::Null) => "failed".into(),
                        Some(Value::String(s)) => s.clone().into(),
                        Some(other) => other.to_string().into(),
                    }
                },
            );
            for k in ["target", "data", "error"] {
                if let Some(v) = r.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
        }
        other => {
            out.insert("ok".into(), truthy(Some(other)).into());
            out.insert("reason".into(), Value::Null);
        }
    }
    Value::Object(out)
}

pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

pub fn to_base36(mut n: u64) -> String {
    if n == 0 {
        return "0".into();
    }
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    while n > 0 {
        out.push(digits[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::AtomicI64;

    fn hub(handled: Vec<&'static str>) -> (Hub, Arc<AtomicI64>) {
        let clock = Arc::new(AtomicI64::new(1_000_000));
        let c2 = clock.clone();
        let verify: Verify = Box::new(|t: &str| match t {
            "app" => Ok(Role::App),
            "overlay" => Ok(Role::Overlay),
            "tool" => Ok(Role::Tool),
            "operator" => Ok(Role::Operator),
            _ => Err("bad_signature"),
        });
        (
            Hub::new(
                verify,
                Arc::new(move || c2.load(Ordering::Relaxed)),
                handled,
            ),
            clock,
        )
    }

    fn drain(rx: &mut mpsc::UnboundedReceiver<Out>) -> Vec<Value> {
        let mut out = vec![];
        while let Ok(o) = rx.try_recv() {
            match o {
                Out::Text(t) => {
                    let v: Value = serde_json::from_str(&t).unwrap();
                    if v["t"] == "batch" {
                        out.extend(v["d"].as_array().unwrap().iter().cloned());
                    } else {
                        out.push(v);
                    }
                }
                Out::Close(code, _) => out.push(json!({"closed": code})),
            }
        }
        out
    }

    fn hello(h: &mut Hub, id: u64, token: &str, extra: Value) -> mpsc::UnboundedReceiver<Out> {
        let (conn, rx) = Conn::new();
        h.open(id, conn);
        let mut d = json!({"proto": PROTO, "token": token});
        if let Value::Object(e) = extra {
            for (k, v) in e {
                d[k] = v;
            }
        }
        h.message(id, &json!({"v": 1, "t": "hello", "d": d}).to_string());
        rx
    }

    #[test]
    fn hello_rejects_and_welcomes() {
        let (mut h, _) = hub(vec![]);
        let mut rx = hello(&mut h, 1, "nope", json!({}));
        assert_eq!(drain(&mut rx), vec![json!({"closed": 4401})]);
        let mut rx = hello(&mut h, 2, "overlay", json!({"role": "app"}));
        assert_eq!(drain(&mut rx), vec![json!({"closed": 4401})]);
        let mut rx = hello(&mut h, 3, "overlay", json!({}));
        let m = drain(&mut rx);
        assert_eq!(m[0]["t"], "welcome");
        assert_eq!(m[0]["d"]["mode"], "clean");
        h.flush();
        let m = drain(&mut rx);
        assert_eq!(m[0]["t"], "world.keyframe");
    }

    #[test]
    fn mode_gate_rate_and_duplicates() {
        let (mut h, clock) = hub(vec!["control.chaos"]);
        let mut rx = hello(&mut h, 1, "app", json!({"role": "app"}));
        drain(&mut rx);
        let send = |h: &mut Hub, rid: &str, t: &str, extra: Value| {
            let mut d = json!({"requestId": rid});
            for (k, v) in extra.as_object().unwrap() {
                d[k] = v.clone();
            }
            h.message(1, &json!({"v": 1, "t": t, "d": d}).to_string())
        };
        assert!(send(&mut h, "c1", "control.chaos", json!({"effect": "taunt"})).is_empty());
        assert_eq!(drain(&mut rx)[0]["d"]["reason"], "clean_mode");
        send(&mut h, "m1", "control.mode", json!({"mode": "show"}));
        let m = drain(&mut rx);
        assert!(m
            .iter()
            .any(|x| x["t"] == "control.ack" && x["d"]["data"]["mode"] == "show"));
        let f = send(&mut h, "c2", "control.chaos", json!({"effect": "x"}));
        assert_eq!(f.len(), 1);
        assert!(
            send(&mut h, "c2", "control.chaos", json!({"effect": "x"})).is_empty(),
            "повтор не исполняется"
        );
        h.finish(
            &f[0].session,
            "c2",
            &json!({"ok": false, "reason": "unknown_effect", "requestId": "c2"}),
        );
        send(&mut h, "c2", "control.chaos", json!({"effect": "x"}));
        let acks: Vec<Value> = drain(&mut rx)
            .into_iter()
            .filter(|m| m["t"] == "control.ack")
            .collect();
        assert_eq!(acks.len(), 2);
        assert_eq!(acks[0]["d"], acks[1]["d"]);
        assert_eq!(send(&mut h, "c3", "control.chaos", json!({})).len(), 1);
        assert!(send(&mut h, "c4", "control.chaos", json!({})).is_empty());
        assert_eq!(
            drain(&mut rx).last().unwrap()["d"]["reason"],
            "rate_limited"
        );
        clock.fetch_add(6000, Ordering::Relaxed);
        h.message(1, r#"{"v":1,"t":"ping","d":{"id":1}}"#);
        h.sweep();
        let m = drain(&mut rx);
        assert!(m
            .iter()
            .any(|x| x["d"]["requestId"] == "c3" && x["d"]["reason"] == "timeout"));
    }

    #[test]
    fn operator_only_mode() {
        let (mut h, _) = hub(vec!["control.mode"]);
        h.mode_needs_operator = true;
        let mut rx = hello(&mut h, 1, "app", json!({}));
        drain(&mut rx);
        let f = h.message(
            1,
            r#"{"v":1,"t":"control.mode","d":{"requestId":"a","mode":"show"}}"#,
        );
        assert!(f.is_empty());
        assert_eq!(drain(&mut rx)[0]["d"]["reason"], "forbidden");
        let mut rx2 = hello(&mut h, 2, "operator", json!({}));
        drain(&mut rx2);
        assert_eq!(
            h.message(
                2,
                r#"{"v":1,"t":"control.mode","d":{"requestId":"a","mode":"show"}}"#
            )
            .len(),
            1
        );
    }

    #[test]
    fn resume_replays_only_new() {
        let (mut h, _) = hub(vec![]);
        let mut rx = hello(&mut h, 1, "tool", json!({"want": ["bot"]}));
        let w = drain(&mut rx);
        let sid = w[0]["d"]["sessionId"].as_str().unwrap().to_string();
        h.publish("bot.status", &json!({"n": 1})).unwrap();
        h.flush();
        let got = drain(&mut rx);
        let last = got[0]["seq"].as_u64().unwrap();
        h.closed(1);
        h.publish("bot.status", &json!({"n": 2})).unwrap();
        h.flush();
        let mut rx = hello(
            &mut h,
            2,
            "tool",
            json!({"want": ["bot"], "resume": {"sessionId": sid, "lastSeq": last}}),
        );
        let m = drain(&mut rx);
        assert_eq!(m[0]["d"]["resumed"], true);
        assert_eq!(m.len(), 2);
        assert_eq!(m[1]["d"]["n"], 2);
    }

    #[test]
    fn backpressure_skips_deltas() {
        let (mut h, _) = hub(vec![]);
        let (conn, mut rx) = Conn::new();
        let buffered = conn.buffered.clone();
        h.open(1, conn);
        h.message(
            1,
            &json!({"v":1,"t":"hello","d":{"proto": PROTO, "token": "overlay"}}).to_string(),
        );
        h.flush();
        drain(&mut rx);
        buffered.store(10 << 20, Ordering::Relaxed);
        h.tick = 1;
        h.world(
            [json!({"id": 1, "type": "zombie", "x": 1, "y": 2, "z": 3})
                .as_object()
                .unwrap()]
            .into_iter(),
        );
        h.flush();
        assert!(drain(&mut rx).iter().all(|m| m["t"] != "world.delta"));
        buffered.store(0, Ordering::Relaxed);
        h.tick = 2;
        h.flush();
        assert!(drain(&mut rx).iter().any(|m| m["t"] == "world.keyframe"));
        assert!(h.stats.skipped_deltas >= 1);
    }
}
