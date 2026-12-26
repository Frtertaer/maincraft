//! Сервер протокола моста без транспорта — то же, что modules/bridge/src/hub.js: сессии, роли, каналы, resume,
//! батчи по тику, keyframe, backpressure, команды control.* с ограничением частоты, идемпотентностью и таймаутом.
//! Таймеров нет: время — из `now`, таймауты проверяет [`BridgeHub::sweep`]. Транспорт (show-сервис, тестовая
//! заглушка) даёт соединение [`Conn`].
//!
//! Тик сервера: `hub.tick = N`; [`BridgeHub::world`] и [`BridgeHub::publish`] сколько нужно; [`BridgeHub::flush`] —
//! по одному отправлению каждому клиенту. Сообщения потока (каналы) получают seq при publish и хранятся в кольце
//! канала (resume). Сообщения одному клиенту (welcome, pong, error, control.ack, keyframe) несут seq последнего
//! доставленного ему сообщения потока: так seq у клиента не убывает, а resume не перескакивает через ещё не
//! отправленное.
//!
//! Обработчики control.* ([`Controls`]) отвечают сразу ([`Reply::Ready`]) или позже ([`Reply::Pending`]): тогда
//! хозяин хаба зовёт [`BridgeHub::complete`] с тем же sessionId и requestId, когда ответ готов.

use crate::json;
use crate::protocol::{
    can_write, channel_of, close, decode, encode_batch, encode_envelope, granted_channels, is_mode,
    mode_label, split_keyframe, Limits, ProtocolError, WorldTracker, GATED, MODE_DEFAULT, PROTO,
};
use indexmap::IndexMap;
use serde_json::{Map, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

const BATCH_OVERHEAD: usize = 96;

/// Соединение транспорта: как у браузерного WebSocket — send (false, если соединение уже не открыто), close,
/// bufferedAmount (байт, ещё не отданных в сокет).
pub trait Conn: Send {
    fn send(&mut self, text: &str) -> bool;
    fn close(&mut self, code: u16, reason: &str);
    fn buffered_amount(&self) -> usize;
}

/// Ответ обработчика control.*.
pub enum Reply {
    /// Итог сразу: объект {ok, reason, target?, data?, error?} или любое значение (истинность → ok).
    Ready(Value),
    /// Итог придёт позже: [`BridgeHub::complete`].
    Pending,
}

/// Кто прислал команду.
pub struct ControlCtx<'a> {
    pub role: &'a str,
    pub session_id: &'a str,
    pub request_id: &'a str,
}

/// Обработчики control.* (control.chaos, control.director, control.bot, control.mode).
pub trait Controls {
    fn handles(&self, t: &str) -> bool;
    /// Исполнить команду; Err — исключение хоста (ack host_error с текстом ошибки).
    fn call(&mut self, t: &str, d: &Value, ctx: &ControlCtx) -> Result<Reply, String>;
}

/// Без обработчиков (control.mode хаб решает сам).
pub struct NoControls;

impl Controls for NoControls {
    fn handles(&self, _t: &str) -> bool {
        false
    }

    fn call(&mut self, _t: &str, _d: &Value, _ctx: &ControlCtx) -> Result<Reply, String> {
        Ok(Reply::Ready(Value::Null))
    }
}

/// Результат проверки токена для хаба.
pub struct Verified {
    pub role: String,
    pub jti: Option<String>,
}

pub type Verify = Box<dyn FnMut(Option<&Value>) -> Result<Verified, String> + Send>;
pub type Now = Box<dyn Fn() -> f64 + Send>;
pub type ModeListener = Box<dyn FnMut(&str, &str) -> Result<(), String> + Send>;

pub type ClientId = u64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClientState {
    Hello,
    Ready,
    Closed,
}

pub struct Client {
    conn: Box<dyn Conn>,
    pub state: ClientState,
    pub opened_at: f64,
    pub last_heard: f64,
    pub role: Option<String>,
    /// Номер токена, с которым вошёл клиент: по нему соединение закрывают при отзыве.
    pub jti: Option<String>,
    pub channels: Vec<&'static str>,
    pub session: Option<String>,
    pub last_seq: u64,
    pub need_keyframe: bool,
    pub lagging: bool,
    pub errors: u32,
}

impl Client {
    fn wants(&self, ch: &str) -> bool {
        self.channels.contains(&ch)
    }
}

struct Entry {
    done: bool,
    result: Value,
    at: f64,
}

struct Bucket {
    tokens: f64,
    at: f64,
}

pub struct Session {
    pub id: String,
    pub role: String,
    pub client: Option<ClientId>,
    pub closed_at: Option<f64>,
    pub need_keyframe: bool,
    recent: IndexMap<String, Entry>,
    bucket: Bucket,
}

/// Сообщение потока: seq, канал, тип, готовый текст, тик публикации. Кольца держат тысячи таких текстов, поэтому
/// `Box<str>`: у `String` из `format!` запас вдвое больше самого текста.
pub struct Item {
    pub seq: u64,
    pub ch: &'static str,
    pub t: String,
    pub text: Box<str>,
    pub tick: u64,
}

struct Ring {
    items: VecDeque<Arc<Item>>,
    evicted_max: u64,
}

/// Счётчики хаба (поля /state и summary в том же порядке, что у JS).
#[derive(Default, Clone, Debug)]
pub struct Stats {
    pub connections: u64,
    pub rejected: u64,
    pub published: u64,
    pub frames: u64,
    pub bytes: u64,
    pub keyframes: u64,
    pub skipped_deltas: u64,
    pub replayed: u64,
    pub resumes: u64,
    pub controls: u64,
    pub rate_limited: u64,
    pub duplicates: u64,
    pub timeouts: u64,
    pub errors: u64,
    /// Команды, отклонённые в clean.
    pub clean_refused: u64,
    pub mode_changes: u64,
    /// Закрыто соединений отзывом токенов (поле появляется после первого отзыва).
    pub revoked: Option<u64>,
}

impl Stats {
    pub fn to_map(&self) -> Map<String, Value> {
        let mut m = Map::new();
        for (k, v) in [
            ("connections", self.connections),
            ("rejected", self.rejected),
            ("published", self.published),
            ("frames", self.frames),
            ("bytes", self.bytes),
            ("keyframes", self.keyframes),
            ("skippedDeltas", self.skipped_deltas),
            ("replayed", self.replayed),
            ("resumes", self.resumes),
            ("controls", self.controls),
            ("rateLimited", self.rate_limited),
            ("duplicates", self.duplicates),
            ("timeouts", self.timeouts),
            ("errors", self.errors),
            ("cleanRefused", self.clean_refused),
            ("modeChanges", self.mode_changes),
        ] {
            m.insert(k.into(), Value::from(v));
        }
        if let Some(r) = self.revoked {
            m.insert("revoked".into(), Value::from(r));
        }
        m
    }
}

#[derive(Clone, Debug)]
struct ModeNow {
    mode: &'static str,
    since: f64,
    source: String,
}

/// Настройки хаба.
pub struct HubOptions {
    pub verify: Verify,
    pub now: Now,
    /// Метка запуска сервера: resume только в пределах одного запуска (по умолчанию now() в base36).
    pub epoch: Option<String>,
    pub tick_rate: u32,
    pub limits: Limits,
    /// Дополнительные поля welcome (show-сервис: labels); поля протокола они не перекрывают.
    pub welcome_extra: Map<String, Value>,
}

impl HubOptions {
    pub fn new(verify: Verify, now: Now) -> Self {
        Self {
            verify,
            now,
            epoch: None,
            tick_rate: 20,
            limits: Limits::default(),
            welcome_extra: Map::new(),
        }
    }
}

pub struct BridgeHub {
    verify: Verify,
    now: Now,
    pub epoch: String,
    pub tick_rate: u32,
    pub limits: Limits,
    pub welcome_extra: Map<String, Value>,
    pub tick: u64,
    /// Последний выданный seq.
    pub seq: u64,
    /// Последний seq, ушедший клиентам.
    pub flushed_seq: u64,
    outbox: Vec<Arc<Item>>,
    rings: HashMap<&'static str, Ring>,
    pub world_: WorldTracker,
    kf: u64,
    last_keyframe_tick: Option<u64>,
    pub clients: IndexMap<ClientId, Client>,
    next_client: ClientId,
    pub sessions: IndexMap<String, Session>,
    session_seq: u64,
    pub stats: Stats,
    mode_: ModeNow,
    mode_listener: Option<ModeListener>,
}

impl BridgeHub {
    pub fn new(o: HubOptions) -> Self {
        let now = (o.now)();
        let epoch = o.epoch.unwrap_or_else(|| json::base36(now.max(0.0) as u64));
        Self {
            verify: o.verify,
            now: o.now,
            epoch,
            tick_rate: o.tick_rate,
            limits: o.limits,
            welcome_extra: o.welcome_extra,
            tick: 0,
            seq: 0,
            flushed_seq: 0,
            outbox: Vec::new(),
            rings: HashMap::new(),
            world_: WorldTracker::new(),
            kf: 0,
            last_keyframe_tick: None,
            clients: IndexMap::new(),
            next_client: 1,
            sessions: IndexMap::new(),
            session_seq: 0,
            stats: Stats::default(),
            mode_: ModeNow {
                mode: MODE_DEFAULT,
                since: now,
                source: "default".into(),
            },
            mode_listener: None,
        }
    }

    pub fn now(&self) -> f64 {
        (self.now)()
    }

    // ------------------------------------------------------------------ режим clean | show

    /// Режим при запуске (конфиг, окружение): без публикации и без слушателя.
    pub fn init_mode(&mut self, mode: &str, source: &str) -> Result<(), String> {
        let Some(m) = is_mode(&Value::String(mode.into())) else {
            return Err(format!("режим: clean или show, а не {mode}"));
        };
        self.mode_ = ModeNow {
            mode: m,
            since: self.now(),
            source: source.into(),
        };
        Ok(())
    }

    /// Слушатель смены режима (mode, source): зовётся после публикации mode.state.
    pub fn on_mode(&mut self, listener: ModeListener) {
        self.mode_listener = Some(listener);
    }

    pub fn mode(&self) -> &'static str {
        self.mode_.mode
    }

    pub fn is_show(&self) -> bool {
        self.mode_.mode == "show"
    }

    /// {mode, label, since, source} — то же, что в mode.state.
    pub fn mode_state(&self) -> Value {
        let mut m = Map::new();
        m.insert("mode".into(), Value::from(self.mode_.mode));
        m.insert("label".into(), Value::from(mode_label(self.mode_.mode)));
        m.insert("since".into(), json::num(self.mode_.since));
        m.insert("source".into(), Value::from(self.mode_.source.clone()));
        Value::Object(m)
    }

    /// Сменить режим: публикует mode.state и зовёт слушателя. Тот же режим — ok, changed: false. Неизвестный —
    /// {ok: false, reason: "bad_mode"}.
    pub fn set_mode(&mut self, mode: &Value, source: &str) -> Value {
        let Some(mode) = is_mode(mode) else {
            return reason_only(false, Value::from("bad_mode"));
        };
        let changed = mode != self.mode_.mode;
        let mut error = None;
        if changed {
            self.mode_ = ModeNow {
                mode,
                since: self.now(),
                source: source.into(),
            };
            self.stats.mode_changes += 1;
            let st = self.mode_state();
            let _ = self.publish("mode.state", &st);
            if let Some(l) = self.mode_listener.as_mut() {
                if let Err(e) = l(mode, source) {
                    self.stats.errors += 1;
                    error = Some(e); // режим сменён; ошибка уборки — в ack
                }
            }
        }
        let mut data = match self.mode_state() {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        data.insert("changed".into(), Value::Bool(changed));
        let mut out = Map::new();
        out.insert("ok".into(), Value::Bool(true));
        out.insert("reason".into(), Value::Null);
        out.insert("data".into(), Value::Object(data));
        if let Some(e) = error {
            out.insert("error".into(), Value::String(e));
        }
        Value::Object(out)
    }

    // ------------------------------------------------------------------ транспорт

    /// Новое соединение: ждём hello.
    pub fn open(&mut self, conn: Box<dyn Conn>) -> ClientId {
        let id = self.next_client;
        self.next_client += 1;
        let now = self.now();
        self.clients.insert(
            id,
            Client {
                conn,
                state: ClientState::Hello,
                opened_at: now,
                last_heard: now,
                role: None,
                jti: None,
                channels: Vec::new(),
                session: None,
                last_seq: 0,
                need_keyframe: false,
                lagging: false,
                errors: 0,
            },
        );
        self.stats.connections += 1;
        id
    }

    pub fn client(&self, id: ClientId) -> Option<&Client> {
        self.clients.get(&id)
    }

    /// Текст от клиента.
    pub fn message(&mut self, id: ClientId, text: &str, controls: &mut dyn Controls) {
        let now = self.now();
        let Some(c) = self.clients.get_mut(&id) else {
            return;
        };
        if c.state == ClientState::Closed {
            return;
        }
        c.last_heard = now;
        let hello_state = c.state == ClientState::Hello;
        let m = match decode(text) {
            Ok(m) => m,
            Err(e) => {
                if hello_state {
                    return self.drop_client(id, close::PROTOCOL, e.code);
                }
                return self.error(id, e.code);
            }
        };
        if hello_state {
            return self.hello(id, &m);
        }
        let t = m.get("t").and_then(Value::as_str).unwrap_or("");
        let d = m.get("d").cloned().unwrap_or(Value::Null);
        match t {
            "ping" => {
                let mut p = Map::new();
                p.insert("id".into(), d.get("id").cloned().unwrap_or(Value::Null));
                p.insert("ts".into(), d.get("ts").cloned().unwrap_or(Value::Null));
                p.insert("serverTime".into(), json::num(now));
                self.direct(id, "pong", Value::Object(p), None);
            }
            "control.chaos" | "control.director" | "control.bot" | "control.mode" => {
                self.control(id, t, &d, controls)
            }
            "hello" => self.error(id, "already_hello"),
            _ => self.error(id, "unknown_type"),
        }
    }

    /// Соединение закрыто (любой стороной).
    pub fn closed(&mut self, id: ClientId) {
        let _ = self.closed_take(id);
    }

    /// closed() и вернуть клиента (его соединение ещё нужно закрыть).
    fn closed_take(&mut self, id: ClientId) -> Option<Client> {
        let now = self.now();
        let mut c = self.clients.shift_remove(&id)?;
        if c.state == ClientState::Closed {
            return Some(c);
        }
        c.state = ClientState::Closed;
        if let Some(sid) = &c.session {
            if let Some(s) = self.sessions.get_mut(sid) {
                if s.client == Some(id) {
                    s.client = None;
                    s.closed_at = Some(now);
                    s.need_keyframe = c.need_keyframe;
                }
            }
        }
        Some(c)
    }

    fn drop_client(&mut self, id: ClientId, code: u16, reason: &str) {
        let Some(c) = self.clients.get_mut(&id) else {
            return;
        };
        if c.state == ClientState::Hello {
            self.stats.rejected += 1;
        }
        c.conn.close(code, reason);
        self.closed(id);
    }

    fn hello(&mut self, id: ClientId, m: &Map<String, Value>) {
        if m.get("t").and_then(Value::as_str) != Some("hello") {
            return self.drop_client(id, close::PROTOCOL, "hello_expected");
        }
        let d = m.get("d").cloned().unwrap_or(Value::Null);
        if d.get("proto").and_then(Value::as_str) != Some(PROTO) {
            return self.drop_client(id, close::PROTOCOL, "bad_proto");
        }
        let auth = match (self.verify)(d.get("token")) {
            Ok(a) => a,
            Err(reason) => return self.drop_client(id, close::UNAUTHORIZED, &reason),
        };
        if let Some(r) = d.get("role") {
            if r.as_str() != Some(auth.role.as_str()) {
                return self.drop_client(id, close::UNAUTHORIZED, "role_mismatch");
            }
        }
        let channels = granted_channels(&auth.role, d.get("want"));
        {
            let c = self.clients.get_mut(&id).expect("клиент в hello");
            c.role = Some(auth.role.clone());
            c.jti = auth.jti.clone();
            c.channels = channels;
            c.state = ClientState::Ready;
        }

        // resume: та же сессия этого запуска сервера
        let mut session_id: Option<String> = None;
        let mut resumed = false;
        let mut missed: Vec<&'static str> = Vec::new();
        if let Some(Value::Object(r)) = d.get("resume") {
            if let Some(Value::String(sid)) = r.get("sessionId") {
                let last_seq = r
                    .get("lastSeq")
                    .and_then(json::as_integer)
                    .filter(|x| *x >= 0.0 && *x <= self.flushed_seq as f64)
                    .map(|x| x as u64);
                let found = self
                    .sessions
                    .get(sid)
                    .map(|s| (s.role == auth.role, s.client));
                if let (Some((true, old)), Some(last_seq)) = (found, last_seq) {
                    if let Some(old) = old.filter(|o| *o != id) {
                        // старое соединение ещё числится живым — новое забирает сессию
                        if let Some(mut oc) = self.closed_take(old) {
                            oc.conn
                                .close(close::NORMAL, "сессия продолжена другим соединением");
                        }
                    }
                    session_id = Some(sid.clone());
                    resumed = true;
                    self.stats.resumes += 1;
                    self.clients.get_mut(&id).expect("клиент").last_seq = last_seq;
                }
            }
        }
        let sid = match session_id {
            Some(s) => s,
            None => {
                self.session_seq += 1;
                let sid = format!("{}-{}", self.epoch, self.session_seq);
                let now = self.now();
                self.sessions.insert(
                    sid.clone(),
                    Session {
                        id: sid.clone(),
                        role: auth.role.clone(),
                        client: None,
                        closed_at: None,
                        need_keyframe: false,
                        recent: IndexMap::new(),
                        bucket: Bucket {
                            tokens: self.limits.control_per_sec,
                            at: now,
                        },
                    },
                );
                sid
            }
        };
        let session_need_kf = {
            let s = self.sessions.get_mut(&sid).expect("сессия");
            s.client = Some(id);
            s.closed_at = None;
            s.need_keyframe
        };
        let (client_last_seq, client_channels) = {
            let c = self.clients.get_mut(&id).expect("клиент");
            c.session = Some(sid.clone());
            (c.last_seq, c.channels.clone())
        };

        let mut replay: Vec<Arc<Item>> = Vec::new();
        let mut world_covered = true;
        if resumed {
            for ch in &client_channels {
                let Some(ring) = self.rings.get(ch) else {
                    continue;
                };
                if ring.evicted_max > client_last_seq {
                    if *ch == "world" {
                        world_covered = false;
                    } else {
                        missed.push(ch);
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
            client_channels.contains(&"world") && (!resumed || session_need_kf || !world_covered);
        self.clients.get_mut(&id).expect("клиент").need_keyframe = need_kf;
        if need_kf {
            replay.retain(|it| it.ch != "world");
        }

        // tick у welcome — не позже первого досылаемого сообщения: в соединении и seq, и tick не убывают
        let welcome_tick = replay.first().map_or(self.tick, |it| it.tick);
        let mut w = self.welcome_extra.clone();
        w.insert("sessionId".into(), Value::String(sid));
        w.insert("serverTime".into(), json::num(self.now()));
        w.insert("tickRate".into(), Value::from(self.tick_rate));
        w.insert(
            "keyframeEvery".into(),
            Value::from(self.limits.keyframe_every_ticks),
        );
        w.insert("role".into(), Value::String(auth.role));
        w.insert("mode".into(), Value::from(self.mode_.mode));
        w.insert(
            "channels".into(),
            Value::Array(client_channels.iter().map(|c| Value::from(*c)).collect()),
        );
        w.insert("resumed".into(), Value::Bool(resumed));
        w.insert(
            "missed".into(),
            Value::Array(missed.into_iter().map(Value::from).collect()),
        );
        self.direct(id, "welcome", Value::Object(w), Some(welcome_tick));
        if !replay.is_empty() {
            let items: Vec<(u64, &str)> = replay.iter().map(|it| (it.seq, &*it.text)).collect();
            self.send(id, &items);
            self.stats.replayed += replay.len() as u64;
        }
        if resumed {
            let flushed = self.flushed_seq;
            let c = self.clients.get_mut(&id).expect("клиент");
            c.last_seq = c.last_seq.max(flushed);
        }
    }

    // ------------------------------------------------------------------ сообщения

    /// Сообщение только этому клиенту (сессия, ответы).
    pub fn direct(&mut self, id: ClientId, t: &str, d: Value, tick: Option<u64>) {
        let Some(c) = self.clients.get(&id) else {
            return;
        };
        if c.state != ClientState::Ready && t != "error" {
            return;
        }
        let seq = c.last_seq;
        let text = encode_envelope(t, &d, seq, tick.unwrap_or(self.tick), self.now());
        self.send(id, &[(seq, text.as_str())]);
    }

    fn error(&mut self, id: ClientId, code: &str) {
        self.stats.errors += 1;
        let Some(c) = self.clients.get_mut(&id) else {
            return;
        };
        c.errors += 1;
        if c.errors > self.limits.max_errors {
            return self.drop_client(id, close::PROTOCOL, "too_many_errors");
        }
        let mut d = Map::new();
        d.insert("code".into(), Value::from(code));
        self.direct(id, "error", Value::Object(d), None);
    }

    /// Сообщение потока: seq, кольцо канала, отправка на ближайшем flush.
    pub fn publish(&mut self, t: &str, d: &Value) -> Result<u64, ProtocolError> {
        let ch = match channel_of(t) {
            Some(ch) if ch != "control" => ch,
            _ => {
                return Err(ProtocolError::with(
                    "bad_type",
                    format!("publish: {t} не сообщение потока"),
                ))
            }
        };
        self.seq += 1;
        let seq = self.seq;
        let text = encode_envelope(t, d, seq, self.tick, self.now());
        if text.len() > self.limits.max_frame_bytes - BATCH_OVERHEAD {
            return Err(ProtocolError::with(
                "too_big",
                format!("{t}: {} байт", text.len()),
            ));
        }
        let cap = self.limits.resume_window;
        let ring = self.rings.entry(ch).or_insert_with(|| Ring {
            items: VecDeque::with_capacity(cap.min(4096)),
            evicted_max: 0,
        });
        if ring.items.len() == cap {
            if let Some(front) = ring.items.pop_front() {
                ring.evicted_max = front.seq;
            }
        }
        let item = Arc::new(Item {
            seq,
            ch,
            t: t.to_string(),
            text: text.into_boxed_str(),
            tick: self.tick,
        });
        ring.items.push_back(item.clone());
        self.outbox.push(item);
        self.stats.published += 1;
        Ok(seq)
    }

    /// Полный список сущностей тика: delta относительно прошлого тика (если есть изменения).
    pub fn world<'a, I: IntoIterator<Item = &'a Map<String, Value>>>(
        &mut self,
        list: I,
    ) -> Option<Value> {
        let delta = self.world_.update(list);
        if let Some(d) = &delta {
            if let Err(e) = self.publish("world.delta", d) {
                // в JS исключение уходит хозяину хаба; здесь — счётчик ошибок (delta не помещается в кадр)
                self.stats.errors += 1;
                let _ = e;
            }
        }
        delta
    }

    /// Части keyframe текущего мира (seq — последний выданный: keyframe покрывает весь мир на этот момент).
    fn keyframe_items(&mut self) -> Vec<(u64, String)> {
        self.kf += 1;
        let kf = self.kf;
        let seq = self.seq;
        match split_keyframe(&self.world_.list(), kf, self.limits.max_frame_bytes, 256) {
            Ok(parts) => parts
                .iter()
                .map(|d| {
                    (
                        seq,
                        encode_envelope("world.keyframe", d, seq, self.tick, self.now()),
                    )
                })
                .collect(),
            Err(_) => {
                self.stats.errors += 1;
                Vec::new()
            }
        }
    }

    /// Отправка накопленного за тик: одно сообщение или batch ≤ max_frame_bytes на клиента.
    pub fn flush(&mut self) {
        let periodic = match self.last_keyframe_tick {
            None => true,
            Some(last) => {
                self.tick as i128 - last as i128 >= self.limits.keyframe_every_ticks as i128
            }
        };
        if periodic {
            self.last_keyframe_tick = Some(self.tick);
        }
        let mut kf_items: Option<Vec<(u64, String)>> = None;
        let ids: Vec<ClientId> = self.clients.keys().copied().collect();
        let outbox = std::mem::take(&mut self.outbox);
        for id in ids {
            let (wants_world, congested, need_kf, lagging) = {
                let Some(c) = self.clients.get_mut(&id) else {
                    continue;
                };
                if c.state != ClientState::Ready {
                    continue;
                }
                let wants_world = c.wants("world");
                let congested = c.conn.buffered_amount() > self.limits.backpressure_bytes;
                if congested && wants_world {
                    c.need_keyframe = true;
                    c.lagging = true; // пропуски из-за затора считаются отдельно от ожидания первого keyframe
                }
                (wants_world, congested, c.need_keyframe, c.lagging)
            };
            let mut items: Vec<(u64, &str)> = Vec::new();
            {
                let c = self.clients.get(&id).expect("клиент");
                for it in &outbox {
                    if !c.wants(it.ch) {
                        continue;
                    }
                    if it.t == "world.delta" && need_kf {
                        if lagging {
                            self.stats.skipped_deltas += 1;
                        }
                        continue;
                    }
                    items.push((it.seq, &it.text));
                }
            }
            if wants_world && !congested && (need_kf || periodic) {
                if kf_items.is_none() {
                    kf_items = Some(self.keyframe_items());
                }
                items.extend(kf_items.iter().flatten().map(|(s, t)| (*s, t.as_str())));
                let c = self.clients.get_mut(&id).expect("клиент");
                c.need_keyframe = false;
                c.lagging = false;
                self.stats.keyframes += 1;
            }
            let seq = self.seq;
            self.clients.get_mut(&id).expect("клиент").last_seq = seq;
            if !items.is_empty() {
                self.send(id, &items);
            }
        }
        self.flushed_seq = self.seq;
    }

    /// Отправка сообщений (seq, text) по порядку: одно — как есть, несколько — batch, каждый кадр ≤ max_frame_bytes.
    /// seq батча — наибольший seq в нём (seq у клиента не убывает).
    fn send(&mut self, id: ClientId, items: &[(u64, &str)]) {
        if items.len() == 1 {
            return self.write(id, items[0].1);
        }
        let limit = self.limits.max_frame_bytes - BATCH_OVERHEAD;
        let mut cur: Vec<&str> = Vec::new();
        let mut size = 0usize;
        let mut top = 0u64;
        for (seq, text) in items {
            let n = text.len() + 1;
            if !cur.is_empty() && size + n > limit {
                self.out(id, &cur, top);
                cur.clear();
                size = 0;
                top = 0;
            }
            cur.push(text);
            size += n;
            top = top.max(*seq);
        }
        self.out(id, &cur, top);
    }

    fn out(&mut self, id: ClientId, cur: &[&str], top: u64) {
        match cur.len() {
            0 => {}
            1 => self.write(id, cur[0]),
            _ => {
                let text = encode_batch(cur, top, self.tick, self.now());
                self.write(id, &text);
            }
        }
    }

    fn write(&mut self, id: ClientId, text: &str) {
        let Some(c) = self.clients.get_mut(&id) else {
            return;
        };
        if !c.conn.send(text) {
            return;
        }
        self.stats.frames += 1;
        self.stats.bytes += text.len() as u64;
    }

    // ------------------------------------------------------------------ control.*

    fn control(&mut self, id: ClientId, t: &str, d: &Value, controls: &mut dyn Controls) {
        let request_id = match d.get("requestId") {
            Some(Value::String(r))
                if !r.is_empty() && json::utf16_len(r) <= self.limits.request_id_max =>
            {
                r.clone()
            }
            _ => return self.error(id, "bad_request"),
        };
        let (role, sid) = {
            let c = self.clients.get(&id).expect("клиент");
            (
                c.role.clone().unwrap_or_default(),
                c.session.clone().unwrap_or_default(),
            )
        };
        if !can_write(&role, t) {
            return self.ack(
                &sid,
                &request_id,
                reason_only(false, Value::from("forbidden")),
            );
        }
        let prev = self
            .sessions
            .get(&sid)
            .and_then(|s| s.recent.get(&request_id))
            .map(|e| (e.done, e.result.clone()));
        if let Some((done, result)) = prev {
            self.stats.duplicates += 1;
            if done {
                self.ack(&sid, &request_id, result);
            }
            return; // ещё исполняется — ack придёт, когда будет готов
        }
        // режим переключает сам хаб; в clean команды, меняющие мир, не доходят ни до лимита, ни до обработчиков.
        // Если у control.mode есть обработчик (хаб — прокси show-сервиса), режим решает вышестоящий сервер.
        if t == "control.mode" && !controls.handles("control.mode") {
            let res = self.set_mode(d.get("mode").unwrap_or(&Value::Null), "control");
            return self.settle_now(&sid, &request_id, res);
        }
        if GATED.contains(&t) && !self.is_show() {
            self.stats.clean_refused += 1;
            return self.settle_now(
                &sid,
                &request_id,
                reason_only(false, Value::from("clean_mode")),
            );
        }
        if t == "control.chaos" {
            let now = self.now();
            let per = self.limits.control_per_sec;
            let s = self.sessions.get_mut(&sid).expect("сессия");
            let b = &mut s.bucket;
            b.tokens = per.min(b.tokens + ((now - b.at) / 1000.0) * per);
            b.at = now;
            if b.tokens < 1.0 {
                self.stats.rate_limited += 1;
                return self.ack(
                    &sid,
                    &request_id,
                    reason_only(false, Value::from("rate_limited")),
                );
            }
            b.tokens -= 1.0;
        }
        if !controls.handles(t) {
            return self.ack(
                &sid,
                &request_id,
                reason_only(false, Value::from("unsupported")),
            );
        }
        self.remember(&sid, &request_id);
        self.stats.controls += 1;
        let ctx = ControlCtx {
            role: &role,
            session_id: &sid,
            request_id: &request_id,
        };
        match controls.call(t, d, &ctx) {
            Ok(Reply::Ready(res)) => self.complete(&sid, &request_id, Ok(res)),
            Ok(Reply::Pending) => {}
            Err(e) => self.complete(&sid, &request_id, Err(e)),
        }
    }

    /// Итог команды, ответ на которую был [`Reply::Pending`] (или сразу): ack текущему соединению сессии, если
    /// команда ещё не завершена (таймаутом).
    pub fn complete(&mut self, session_id: &str, request_id: &str, res: Result<Value, String>) {
        let result = match res {
            Ok(v) => normalize_result(&v),
            Err(e) => {
                let mut m = Map::new();
                m.insert("ok".into(), Value::Bool(false));
                m.insert("reason".into(), Value::from("host_error"));
                m.insert("error".into(), Value::String(e));
                Value::Object(m)
            }
        };
        let Some(entry) = self
            .sessions
            .get_mut(session_id)
            .and_then(|s| s.recent.get_mut(request_id))
        else {
            return;
        };
        if entry.done {
            return;
        }
        entry.done = true;
        entry.result = result.clone();
        self.ack(session_id, request_id, result);
    }

    /// Запомнить requestId: повтор вернёт тот же ack и не исполнит команду снова.
    fn remember(&mut self, sid: &str, request_id: &str) {
        let now = self.now();
        let max = self.limits.recent_requests;
        let Some(s) = self.sessions.get_mut(sid) else {
            return;
        };
        s.recent.insert(
            request_id.to_string(),
            Entry {
                done: false,
                result: Value::Null,
                at: now,
            },
        );
        if s.recent.len() > max {
            s.recent.shift_remove_index(0);
        }
    }

    /// Итог, известный сразу (режим, отказ clean_mode): запомнить и подтвердить.
    fn settle_now(&mut self, sid: &str, request_id: &str, res: Value) {
        self.remember(sid, request_id);
        let result = normalize_result(&res);
        if let Some(e) = self
            .sessions
            .get_mut(sid)
            .and_then(|s| s.recent.get_mut(request_id))
        {
            e.done = true;
            e.result = result.clone();
        }
        self.ack(sid, request_id, result);
    }

    /// ack идёт текущему соединению сессии (после переподключения — новому).
    fn ack(&mut self, sid: &str, request_id: &str, result: Value) {
        let Some(cid) = self.sessions.get(sid).and_then(|s| s.client) else {
            return;
        };
        if self.clients.get(&cid).map(|c| c.state) != Some(ClientState::Ready) {
            return;
        }
        let mut d = Map::new();
        d.insert("requestId".into(), Value::from(request_id));
        if let Value::Object(r) = result {
            for (k, v) in r {
                d.insert(k, v);
            }
        }
        self.direct(cid, "control.ack", Value::Object(d), None);
    }

    // ------------------------------------------------------------------ время

    /// Отзыв токенов: закрыть соединения, вошедшие с этими jti (код unauthorized, причина revoked). Продолжить их
    /// сессии нельзя: resume начинается с hello, а там токен проверяется заново. Возвращает число закрытых.
    pub fn revoke(&mut self, jtis: &[String]) -> u64 {
        let ids: Vec<ClientId> = self
            .clients
            .iter()
            .filter(|(_, c)| {
                c.state == ClientState::Ready && c.jti.as_ref().is_some_and(|j| jtis.contains(j))
            })
            .map(|(id, _)| *id)
            .collect();
        for id in &ids {
            self.drop_client(*id, close::UNAUTHORIZED, "revoked");
        }
        let closed = ids.len() as u64;
        self.stats.revoked = Some(self.stats.revoked.unwrap_or(0) + closed);
        closed
    }

    /// Таймауты: hello, молчание клиента, исполнение команд; старые сессии.
    pub fn sweep(&mut self) {
        let now = self.now();
        let l = self.limits.clone();
        let ids: Vec<(ClientId, ClientState, f64, f64)> = self
            .clients
            .iter()
            .map(|(id, c)| (*id, c.state, c.opened_at, c.last_heard))
            .collect();
        for (id, state, opened, heard) in ids {
            if state == ClientState::Hello && now - opened > l.hello_timeout_ms {
                self.drop_client(id, close::TIMEOUT, "hello_timeout");
            } else if state == ClientState::Ready && now - heard > l.timeout_ms {
                self.drop_client(id, close::TIMEOUT, "timeout");
            }
        }
        let sids: Vec<String> = self.sessions.keys().cloned().collect();
        let mut dead = Vec::new();
        for sid in sids {
            let expired: Vec<String> = self.sessions[&sid]
                .recent
                .iter()
                .filter(|(_, e)| !e.done && now - e.at > l.control_timeout_ms)
                .map(|(r, _)| r.clone())
                .collect();
            for rid in expired {
                let result = reason_only(false, Value::from("timeout"));
                if let Some(e) = self
                    .sessions
                    .get_mut(&sid)
                    .and_then(|s| s.recent.get_mut(&rid))
                {
                    e.done = true;
                    e.result = result.clone();
                }
                self.stats.timeouts += 1;
                self.ack(&sid, &rid, result);
            }
            let s = &self.sessions[&sid];
            if s.client.is_none() && s.closed_at.is_some_and(|t| now - t > l.timeout_ms * 4.0) {
                dead.push(sid);
            }
        }
        for sid in dead {
            self.sessions.shift_remove(&sid);
        }
    }

    pub fn summary(&self) -> Value {
        let mut m = Map::new();
        m.insert("clients".into(), Value::from(self.clients.len()));
        m.insert("sessions".into(), Value::from(self.sessions.len()));
        m.insert("seq".into(), Value::from(self.seq));
        m.insert("entities".into(), Value::from(self.world_.entities.len()));
        m.insert("mode".into(), Value::from(self.mode_.mode));
        for (k, v) in self.stats.to_map() {
            m.insert(k, v);
        }
        Value::Object(m)
    }
}

fn reason_only(ok: bool, reason: Value) -> Value {
    let mut m = Map::new();
    m.insert("ok".into(), Value::Bool(ok));
    m.insert("reason".into(), reason);
    Value::Object(m)
}

/// Итог обработчика → {ok, reason, target?, data?, error?} (как normalizeResult в JS).
pub fn normalize_result(res: &Value) -> Value {
    let mut out = Map::new();
    match res {
        Value::Object(m) => {
            let ok = m.get("ok").is_some_and(json::truthy);
            out.insert("ok".into(), Value::Bool(ok));
            let reason = if ok {
                Value::Null
            } else {
                match m.get("reason") {
                    None | Some(Value::Null) => Value::from("failed"),
                    Some(v) => Value::String(json::to_js_string(v)),
                }
            };
            out.insert("reason".into(), reason);
            for k in ["target", "data", "error"] {
                if let Some(v) = m.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
        }
        Value::Array(_) => {
            out.insert("ok".into(), Value::Bool(false));
            out.insert("reason".into(), Value::from("failed"));
        }
        other => {
            out.insert("ok".into(), Value::Bool(json::truthy(other)));
            out.insert("reason".into(), Value::Null);
        }
    }
    Value::Object(out)
}
