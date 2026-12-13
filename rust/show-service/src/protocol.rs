//! Bridge Protocol v1 (`docs/CLOUD_ARCHITECTURE.md` §5, `modules/bridge/src/protocol.js`): конверт, каналы, роли,
//! пределы, сущности мира. Здесь же — состояние мира у клиента (keyframe по частям, затем delta).

use indexmap::IndexMap;
use serde_json::{Map, Value};

pub const PROTO: &str = "mc-bridge/1";
pub const VERSION: i64 = 1;

pub struct Limits {
    pub max_frame_bytes: usize,
    pub resume_window: usize,
    pub keyframe_every_ticks: i64,
    pub backpressure_bytes: usize,
    pub ping_every_ms: u64,
    pub timeout_ms: u64,
    pub hello_timeout_ms: u64,
    pub connect_timeout_ms: u64,
    pub backoff_min_ms: u64,
    pub backoff_max_ms: u64,
    pub token_max_ttl_sec: i64,
    pub control_per_sec: f64,
    pub control_timeout_ms: u64,
    pub request_id_max: usize,
    pub recent_requests: usize,
    pub max_errors: u32,
}

pub const LIMITS: Limits = Limits {
    max_frame_bytes: 64 * 1024,
    resume_window: 2048,
    keyframe_every_ticks: 100,
    backpressure_bytes: 256 * 1024,
    ping_every_ms: 5000,
    timeout_ms: 15000,
    hello_timeout_ms: 5000,
    connect_timeout_ms: 10000,
    backoff_min_ms: 500,
    backoff_max_ms: 8000,
    token_max_ttl_sec: 24 * 3600,
    control_per_sec: 2.0,
    control_timeout_ms: 5000,
    request_id_max: 64,
    recent_requests: 256,
    max_errors: 10,
};

pub mod close {
    pub const NORMAL: u16 = 1000;
    pub const GOING_AWAY: u16 = 1001;
    pub const PROTOCOL: u16 = 4400;
    pub const UNAUTHORIZED: u16 = 4401;
    pub const TIMEOUT: u16 = 4408;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Channel {
    World,
    Bot,
    Warden,
    Director,
    Persona,
    Chaos,
    Telemetry,
    Mode,
    Donation,
    Control,
}

pub const CHANNELS: [Channel; 10] = [
    Channel::World,
    Channel::Bot,
    Channel::Warden,
    Channel::Director,
    Channel::Persona,
    Channel::Chaos,
    Channel::Telemetry,
    Channel::Mode,
    Channel::Donation,
    Channel::Control,
];

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Channel::World => "world",
            Channel::Bot => "bot",
            Channel::Warden => "warden",
            Channel::Director => "director",
            Channel::Persona => "persona",
            Channel::Chaos => "chaos",
            Channel::Telemetry => "telemetry",
            Channel::Mode => "mode",
            Channel::Donation => "donation",
            Channel::Control => "control",
        }
    }
    #[allow(dead_code)]
    pub fn parse(s: &str) -> Option<Channel> {
        CHANNELS.iter().copied().find(|c| c.as_str() == s)
    }
    pub fn bit(self) -> u16 {
        1 << (self as u16)
    }
}

/// Тип сообщения сервера → канал. Сообщения сессии (welcome, pong, error) приходят всем.
pub fn channel_of(t: &str) -> Option<Channel> {
    Some(match t {
        "world.keyframe" | "world.delta" => Channel::World,
        "bot.status" => Channel::Bot,
        "warden.state" => Channel::Warden,
        "director.state" => Channel::Director,
        "persona.update" => Channel::Persona,
        "chaos.event" => Channel::Chaos,
        "telemetry.server" => Channel::Telemetry,
        "mode.state" => Channel::Mode,
        "donation.event" => Channel::Donation,
        "control.ack" => Channel::Control,
        _ => return None,
    })
}

pub const CONTROL_TYPES: [&str; 4] = [
    "control.chaos",
    "control.director",
    "control.bot",
    "control.mode",
];

/// Режимы сервера: clean — честный забег, show — шоу.
pub const MODES: [&str; 2] = ["clean", "show"];

pub fn mode_ok(m: &str) -> bool {
    MODES.contains(&m)
}

pub fn mode_label(mode: &str) -> &'static str {
    if mode == "show" {
        "SHOW MODE"
    } else {
        "CLEAN RUN"
    }
}

/// Роли. `operator` — только у сервиса (Rust): всё, что app, плюс единственная роль, которой можно переключать
/// режим, если `SHOW_MODE_ROLE=operator`. Плагин эту роль не знает и не должен: сервис ходит к нему ролью app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    Overlay,
    App,
    Tool,
    Operator,
}

impl Role {
    pub fn parse(s: &str) -> Option<Role> {
        Some(match s {
            "overlay" => Role::Overlay,
            "app" => Role::App,
            "tool" => Role::Tool,
            "operator" => Role::Operator,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Overlay => "overlay",
            Role::App => "app",
            Role::Tool => "tool",
            Role::Operator => "operator",
        }
    }
    pub fn reads(self, ch: Channel) -> bool {
        match self {
            Role::Overlay => !matches!(ch, Channel::Telemetry | Channel::Control),
            _ => true,
        }
    }
    /// Может ли роль слать команду (без учёта ограничения режима, см. `Hub::can_write`).
    pub fn writes(self, t: &str) -> bool {
        matches!(self, Role::App | Role::Operator) && CONTROL_TYPES.contains(&t)
    }
    pub fn writes_any(self) -> bool {
        matches!(self, Role::App | Role::Operator)
    }
}

/// Каналы клиента: пересечение want с правом роли (control — только тем, кто пишет), в порядке CHANNELS.
pub fn granted_channels(role: Role, want: Option<&Value>) -> Vec<Channel> {
    let asked: Option<Vec<&str>> = match want {
        Some(Value::Array(a)) if !a.is_empty() => {
            Some(a.iter().filter_map(|v| v.as_str()).collect())
        }
        _ => None,
    };
    CHANNELS
        .iter()
        .copied()
        .filter(|ch| asked.as_ref().is_none_or(|a| a.contains(&ch.as_str())))
        .filter(|ch| role.reads(*ch))
        .filter(|ch| *ch != Channel::Control || role.writes_any())
        .collect()
}

/// Конверт сообщения сервера; `d` — уже готовый JSON.
pub fn envelope_text(t: &str, d_json: &str, seq: u64, tick: i64, ts: i64) -> String {
    format!(
        "{{\"v\":1,\"t\":{},\"seq\":{seq},\"tick\":{tick},\"ts\":{ts},\"d\":{d_json}}}",
        Value::String(t.to_string())
    )
}

pub fn encode_batch(encoded: &[&str], seq: u64, tick: i64, ts: i64) -> String {
    let mut s =
        format!("{{\"v\":1,\"t\":\"batch\",\"seq\":{seq},\"tick\":{tick},\"ts\":{ts},\"d\":[");
    for (i, e) in encoded.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(e);
    }
    s.push_str("]}");
    s
}

#[derive(Debug, PartialEq)]
pub struct ProtocolError(pub &'static str);

fn type_ok(t: &str) -> bool {
    let mut parts = t.split('.');
    let first = parts.next().unwrap_or("");
    let second = parts.next();
    if parts.next().is_some() {
        return false;
    }
    let lower = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase());
    lower(first) && second.is_none_or(lower)
}

/// Разбор входящего текста: bad_json, bad_envelope, bad_version, bad_type.
pub fn decode(text: &str) -> Result<Map<String, Value>, ProtocolError> {
    let v: Value = serde_json::from_str(text).map_err(|_| ProtocolError("bad_json"))?;
    let m = match v {
        Value::Object(m) => m,
        _ => return Err(ProtocolError("bad_envelope")),
    };
    if m.get("v").and_then(|v| v.as_f64()) != Some(1.0) {
        return Err(ProtocolError("bad_version"));
    }
    let t = match m.get("t") {
        Some(Value::String(t)) if type_ok(t) => t.clone(),
        _ => return Err(ProtocolError("bad_type")),
    };
    if t == "batch" {
        if !m.get("d").is_some_and(|d| d.is_array()) {
            return Err(ProtocolError("bad_envelope"));
        }
    } else if !m.get("d").is_some_and(|d| d.is_object()) {
        return Err(ProtocolError("bad_envelope"));
    }
    Ok(m)
}

/// Батч → сообщения по порядку.
pub fn unpack(m: Map<String, Value>) -> Vec<Map<String, Value>> {
    if m.get("t").and_then(|t| t.as_str()) == Some("batch") {
        match m.get("d") {
            Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_object().cloned()).collect(),
            _ => vec![],
        }
    } else {
        vec![m]
    }
}

/// Число как в JSON.stringify: целые без «.0», -0 → 0.
pub fn num(v: f64) -> Value {
    if v.is_finite() && v.fract() == 0.0 && v.abs() < 9.0e15 {
        Value::from(v as i64)
    } else if v.is_finite() {
        Value::from(v)
    } else {
        Value::Null
    }
}

/// Math.round из JS: ближайшее целое, половина — вверх.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn q2(v: f64) -> f64 {
    js_round(v * 100.0) / 100.0 + 0.0
}
fn q1(v: f64) -> f64 {
    js_round(v * 10.0) / 10.0 + 0.0
}

pub const ENTITY_FIELDS: [&str; 8] = ["type", "x", "y", "z", "yaw", "hp", "maxHp", "flags"];

/// Сущность протокола: {id, type, x, y, z, yaw, hp, maxHp, flags}.
#[derive(Debug, Clone, PartialEq)]
pub struct Entity {
    pub id: i64,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub yaw: f64,
    pub hp: f64,
    pub max_hp: f64,
    pub flags: i64,
}

fn f(o: &Map<String, Value>, k: &str) -> Option<f64> {
    o.get(k).and_then(|v| v.as_f64())
}

impl Entity {
    /// Из объекта сущности (как пришёл от плагина) — с округлением координат, угла и здоровья.
    pub fn quantize(o: &Map<String, Value>) -> Option<Entity> {
        let id = f(o, "id")?;
        let kind = match o.get("type") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => "undefined".into(),
        };
        let hp = f(o, "hp");
        Some(Entity {
            id: id as i64,
            kind,
            x: q2(f(o, "x").unwrap_or(0.0)),
            y: q2(f(o, "y").unwrap_or(0.0)),
            z: q2(f(o, "z").unwrap_or(0.0)),
            yaw: q1(f(o, "yaw").unwrap_or(0.0)),
            hp: q1(hp.unwrap_or(0.0)),
            max_hp: q1(f(o, "maxHp").or(hp).unwrap_or(0.0)),
            flags: f(o, "flags").map(|v| (v as i64) as i32 as i64).unwrap_or(0),
        })
    }

    fn field(&self, name: &str) -> Value {
        match name {
            "type" => Value::String(self.kind.clone()),
            "x" => num(self.x),
            "y" => num(self.y),
            "z" => num(self.z),
            "yaw" => num(self.yaw),
            "hp" => num(self.hp),
            "maxHp" => num(self.max_hp),
            "flags" => Value::from(self.flags),
            _ => Value::Null,
        }
    }

    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("id".into(), Value::from(self.id));
        for k in ENTITY_FIELDS {
            m.insert(k.into(), self.field(k));
        }
        Value::Object(m)
    }

    /// Изменившиеся поля относительно prev (абсолютные значения) или None.
    pub fn delta(prev: Option<&Entity>, next: &Entity) -> Option<Value> {
        let prev = match prev {
            None => return Some(next.to_json()),
            Some(p) => p,
        };
        let mut out: Option<Map<String, Value>> = None;
        for k in ENTITY_FIELDS {
            let (a, b) = (prev.field(k), next.field(k));
            if a != b {
                let o = out.get_or_insert_with(|| {
                    let mut m = Map::new();
                    m.insert("id".into(), Value::from(next.id));
                    m
                });
                o.insert(k.into(), b);
            }
        }
        out.map(Value::Object)
    }
}

/// Мир на стороне сервера: из полного списка сущностей тика — delta (изменившиеся поля и gone).
#[derive(Default)]
pub struct WorldTracker {
    pub entities: IndexMap<i64, Entity>,
}

impl WorldTracker {
    pub fn update<'a>(
        &mut self,
        list: impl Iterator<Item = &'a Map<String, Value>>,
    ) -> Option<Value> {
        let mut seen = std::collections::HashSet::new();
        let mut changed = Vec::new();
        for raw in list {
            let e = match Entity::quantize(raw) {
                Some(e) => e,
                None => continue,
            };
            seen.insert(e.id);
            if let Some(d) = Entity::delta(self.entities.get(&e.id), &e) {
                changed.push(d);
            }
            self.entities.insert(e.id, e);
        }
        let gone: Vec<i64> = self
            .entities
            .keys()
            .copied()
            .filter(|id| !seen.contains(id))
            .collect();
        for id in &gone {
            self.entities.shift_remove(id);
        }
        if changed.is_empty() && gone.is_empty() {
            return None;
        }
        let mut m = Map::new();
        m.insert("entities".into(), Value::Array(changed));
        m.insert(
            "gone".into(),
            Value::Array(gone.into_iter().map(Value::from).collect()),
        );
        Some(Value::Object(m))
    }
}

/// keyframe → части, каждая с конвертом не больше max_bytes.
pub fn split_keyframe(
    entities: &[Value],
    kf: u64,
    max_bytes: usize,
) -> Result<Vec<Value>, ProtocolError> {
    let budget = max_bytes.saturating_sub(256);
    let mut parts: Vec<Vec<Value>> = Vec::new();
    let mut cur: Vec<Value> = Vec::new();
    let mut size = 2usize;
    for e in entities {
        let n = e.to_string().len() + 1;
        if n > budget {
            return Err(ProtocolError("entity_too_big"));
        }
        if !cur.is_empty() && size + n > budget {
            parts.push(std::mem::take(&mut cur));
            size = 2;
        }
        cur.push(e.clone());
        size += n;
    }
    parts.push(cur);
    let total = parts.len();
    Ok(parts
        .into_iter()
        .enumerate()
        .map(|(i, list)| {
            let mut m = Map::new();
            m.insert("kf".into(), Value::from(kf));
            m.insert("part".into(), Value::from(i));
            m.insert("parts".into(), Value::from(total));
            m.insert("entities".into(), Value::Array(list));
            Value::Object(m)
        })
        .collect())
}

/// Сущности мира по id: объекты как пришли (порядок вставки).
pub type Entities = IndexMap<i64, Map<String, Value>>;

/// Мир у клиента: keyframe по частям, затем delta. Сущности — объекты как пришли (порядок вставки).
#[derive(Default)]
pub struct WorldState {
    pub entities: Entities,
    pub tick: i64,
    /// (номер keyframe, собранные части, сколько частей пришло)
    pending: Option<(i64, Entities, i64)>,
    pub keyframes: u64,
    pub deltas: u64,
    pub ready: bool,
}

fn ent_id(o: &Map<String, Value>) -> Option<i64> {
    o.get("id").and_then(|v| v.as_f64()).map(|v| v as i64)
}

impl WorldState {
    pub fn apply_keyframe(&mut self, d: &Map<String, Value>, tick: Option<i64>) -> bool {
        let kf = d.get("kf").and_then(|v| v.as_i64()).unwrap_or(-1);
        let part = d.get("part").and_then(|v| v.as_i64()).unwrap_or(-1);
        let parts = d.get("parts").and_then(|v| v.as_i64()).unwrap_or(1);
        if part == 0 || self.pending.as_ref().is_none_or(|p| p.0 != kf) {
            self.pending = Some((kf, IndexMap::new(), 0));
        }
        let p = self.pending.as_mut().unwrap();
        if p.2 != part {
            self.pending = None;
            return false;
        }
        if let Some(Value::Array(list)) = d.get("entities") {
            for e in list {
                if let Some(o) = e.as_object() {
                    if let Some(id) = ent_id(o) {
                        p.1.insert(id, o.clone());
                    }
                }
            }
        }
        p.2 += 1;
        if p.2 == parts {
            let (_, next, _) = self.pending.take().unwrap();
            self.entities = next;
            self.keyframes += 1;
            self.ready = true;
            if let Some(t) = tick {
                self.tick = t;
            }
            return true;
        }
        false
    }

    pub fn apply_delta(&mut self, d: &Map<String, Value>, tick: Option<i64>) -> bool {
        if !self.ready {
            return false;
        }
        if let Some(Value::Array(list)) = d.get("entities") {
            for e in list {
                if let Some(o) = e.as_object() {
                    if let Some(id) = ent_id(o) {
                        match self.entities.get_mut(&id) {
                            Some(cur) => {
                                for (k, v) in o {
                                    cur.insert(k.clone(), v.clone());
                                }
                            }
                            None => {
                                self.entities.insert(id, o.clone());
                            }
                        }
                    }
                }
            }
        }
        if let Some(Value::Array(gone)) = d.get("gone") {
            for g in gone {
                if let Some(id) = g.as_f64() {
                    self.entities.shift_remove(&(id as i64));
                }
            }
        }
        self.deltas += 1;
        if let Some(t) = tick {
            self.tick = t;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn decode_rules() {
        assert!(decode("{").is_err());
        assert_eq!(decode("[]").unwrap_err(), ProtocolError("bad_envelope"));
        assert_eq!(
            decode(r#"{"v":2,"t":"ping","d":{}}"#).unwrap_err(),
            ProtocolError("bad_version")
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"Ping","d":{}}"#).unwrap_err(),
            ProtocolError("bad_type")
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"control.console.x","d":{}}"#).unwrap_err(),
            ProtocolError("bad_type")
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"ping","d":[]}"#).unwrap_err(),
            ProtocolError("bad_envelope")
        );
        assert!(decode(r#"{"v":1,"t":"batch","d":[]}"#).is_ok());
        assert!(decode(r#"{"v":1,"t":"control.console","d":{}}"#).is_ok());
    }

    #[test]
    fn rounding_like_js() {
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.5), 3.0);
        let e = Entity::quantize(json!({"id": 1, "type": "zombie", "x": 1.005, "y": -0.004, "z": 3.333333, "yaw": 90.04}).as_object().unwrap()).unwrap();
        assert_eq!(
            e.to_json().to_string(),
            r#"{"id":1,"type":"zombie","x":1,"y":0,"z":3.33,"yaw":90,"hp":0,"maxHp":0,"flags":0}"#
        );
    }

    #[test]
    fn tracker_and_state() {
        let mut t = WorldTracker::default();
        let a = json!({"id": 7, "type": "player", "x": 0, "y": 64, "z": 0});
        let b = json!({"id": 8, "type": "zombie", "x": 1, "y": 64, "z": 0});
        let d = t
            .update([a.as_object().unwrap(), b.as_object().unwrap()].into_iter())
            .unwrap();
        assert_eq!(d["entities"].as_array().unwrap().len(), 2);
        assert!(t
            .update([a.as_object().unwrap(), b.as_object().unwrap()].into_iter())
            .is_none());
        let a2 = json!({"id": 7, "type": "player", "x": 0.5, "y": 64, "z": 0});
        let d = t.update([a2.as_object().unwrap()].into_iter()).unwrap();
        assert_eq!(
            d.to_string(),
            r#"{"entities":[{"id":7,"x":0.5}],"gone":[8]}"#
        );
        let list: Vec<Value> = t.entities.values().map(|e| e.to_json()).collect();
        let parts = split_keyframe(&list, 1, LIMITS.max_frame_bytes).unwrap();
        let mut ws = WorldState::default();
        assert!(ws.apply_keyframe(parts[0].as_object().unwrap(), Some(5)));
        assert!(ws.apply_delta(
            json!({"entities": [{"id": 9, "type": "x"}], "gone": [7]})
                .as_object()
                .unwrap(),
            Some(6)
        ));
        assert_eq!(ws.entities.keys().copied().collect::<Vec<_>>(), vec![9]);
    }

    #[test]
    fn keyframe_split_respects_frame() {
        let list: Vec<Value> = (0..3000).map(|i| json!({"id": i, "type": "zombie_villager_long_name", "x": 1.25, "y": 64, "z": -3.5, "yaw": 0, "hp": 20, "maxHp": 20, "flags": 0})).collect();
        let parts = split_keyframe(&list, 3, LIMITS.max_frame_bytes).unwrap();
        assert!(parts.len() > 1);
        for p in &parts {
            assert!(
                envelope_text("world.keyframe", &p.to_string(), 1, 1, 1).len()
                    <= LIMITS.max_frame_bytes
            );
        }
    }

    #[test]
    fn roles_and_channels() {
        let ch = granted_channels(Role::Overlay, None);
        assert!(!ch.contains(&Channel::Telemetry) && !ch.contains(&Channel::Control));
        let ch = granted_channels(Role::Tool, Some(&json!(["telemetry"])));
        assert_eq!(ch, vec![Channel::Telemetry]);
        assert!(granted_channels(Role::App, None).contains(&Channel::Control));
        assert!(!granted_channels(Role::Tool, None).contains(&Channel::Control));
    }
}
