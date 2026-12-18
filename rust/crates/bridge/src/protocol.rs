//! Bridge Protocol v1 (docs/CLOUD_ARCHITECTURE.md, раздел 5) — то же, что modules/bridge/src/protocol.js.
//!
//! Конверт: `{v: 1, t: "канал.событие", seq, tick, ts, d}`; batch: `{v: 1, t: "batch", seq, tick, ts, d: [конверты]}`.
//! seq — монотонный номер сообщения сервера; у batch — seq его последнего сообщения.

use crate::json;
use indexmap::IndexMap;
use serde_json::{Map, Value};
use std::fmt;

pub const PROTO: &str = "mc-bridge/1";
pub const VERSION: u32 = 1;

/// Пределы протокола (как `LIMITS` в JS); хаб и клиент берут копию и могут её сузить в тестах.
#[derive(Clone, Debug, PartialEq)]
pub struct Limits {
    /// Один кадр WebSocket (UTF-8), keyframe режется на части.
    pub max_frame_bytes: usize,
    /// Сообщений на канал хранится для resume.
    pub resume_window: usize,
    /// keyframe каждые столько тиков (5 с при 20 TPS).
    pub keyframe_every_ticks: u64,
    /// Неотправленных байт у клиента: выше — без world.delta до keyframe.
    pub backpressure_bytes: usize,
    pub ping_every_ms: f64,
    /// Нет ни одного сообщения столько — разрыв.
    pub timeout_ms: f64,
    pub hello_timeout_ms: f64,
    /// Клиент: сокет не открылся за столько — разрыв и переподключение.
    pub connect_timeout_ms: f64,
    pub backoff_min_ms: f64,
    pub backoff_max_ms: f64,
    pub token_max_ttl_sec: i64,
    /// Долгий токен оверлея show-сервиса (с jti, отзывается); плагин его не принимает.
    pub long_token_max_ttl_sec: i64,
    /// control.chaos от одного клиента в секунду.
    pub control_per_sec: f64,
    /// Хост не ответил — ack {ok:false, reason:"timeout"}.
    pub control_timeout_ms: f64,
    pub request_id_max: usize,
    /// Повтор requestId из последних N — тот же ack без повторного исполнения.
    pub recent_requests: usize,
    /// Испорченных сообщений до разрыва.
    pub max_errors: u32,
}

pub const LIMITS: Limits = Limits {
    max_frame_bytes: 64 * 1024,
    resume_window: 2048,
    keyframe_every_ticks: 100,
    backpressure_bytes: 256 * 1024,
    ping_every_ms: 5000.0,
    timeout_ms: 15000.0,
    hello_timeout_ms: 5000.0,
    connect_timeout_ms: 10000.0,
    backoff_min_ms: 500.0,
    backoff_max_ms: 8000.0,
    token_max_ttl_sec: 24 * 3600,
    long_token_max_ttl_sec: 366 * 24 * 3600,
    control_per_sec: 2.0,
    control_timeout_ms: 5000.0,
    request_id_max: 64,
    recent_requests: 256,
    max_errors: 10,
};

impl Default for Limits {
    fn default() -> Self {
        LIMITS
    }
}

/// Коды закрытия соединения (диапазон приложения 4000–4999).
pub mod close {
    pub const NORMAL: u16 = 1000;
    pub const GOING_AWAY: u16 = 1001;
    /// Нет hello, испорченный hello, слишком много испорченных сообщений.
    pub const PROTOCOL: u16 = 4400;
    /// Токен не прошёл.
    pub const UNAUTHORIZED: u16 = 4401;
    /// Нет hello вовремя или клиент замолчал.
    pub const TIMEOUT: u16 = 4408;
}

pub const CHANNELS: [&str; 10] = [
    "world",
    "bot",
    "warden",
    "director",
    "persona",
    "chaos",
    "telemetry",
    "mode",
    "donation",
    "control",
];

/// Режимы сервера: clean — честный забег (только телеметрия и оверлей), show — шоу (Директор, воздействия, донаты).
pub const MODES: [&str; 2] = ["clean", "show"];
/// По умолчанию clean: после перезапуска сервер ничего не меняет в мире, пока владелец не включит show.
pub const MODE_DEFAULT: &str = "clean";
/// Команды, которые в clean отклоняются (clean_mode) до любого обработчика.
pub const GATED: [&str; 2] = ["control.chaos", "control.director"];

pub fn is_mode(v: &Value) -> Option<&'static str> {
    let s = v.as_str()?;
    MODES.iter().copied().find(|m| *m == s)
}

/// Подпись режима для индикатора.
pub fn mode_label(mode: &str) -> &'static str {
    if mode == "show" {
        "SHOW MODE"
    } else {
        "CLEAN RUN"
    }
}

/// Тип сообщения сервера → канал. Сообщения сессии (welcome, pong, error) приходят всем.
pub const SERVER_TYPES: [(&str, &str); 12] = [
    ("world.keyframe", "world"),
    ("world.delta", "world"),
    ("bot.status", "bot"),
    ("warden.state", "warden"),
    ("director.state", "director"),
    ("persona.update", "persona"),
    ("chaos.event", "chaos"),
    ("telemetry.server", "telemetry"),
    ("mode.state", "mode"),
    ("donation.event", "donation"),
    ("donation.text", "donation"),
    ("control.ack", "control"),
];
pub const SESSION_TYPES: [&str; 3] = ["welcome", "pong", "error"];
pub const CLIENT_TYPES: [&str; 6] = [
    "hello",
    "ping",
    "control.chaos",
    "control.director",
    "control.bot",
    "control.mode",
];

/// Роль: что можно читать и какие control.* отправлять.
pub struct Role {
    pub name: &'static str,
    pub read: &'static [&'static str],
    pub write: &'static [&'static str],
}

const APP_WRITE: [&str; 3] = ["control.chaos", "control.director", "control.bot"];
const OPERATOR_WRITE: [&str; 4] = [
    "control.chaos",
    "control.director",
    "control.bot",
    "control.mode",
];

/// overlay только читает; app управляет шоу (воздействия, Директор, бот) — такой токен получает сайт; operator — то же
/// и смена режима clean ↔ show (консоль владельца); tool читает всё, ничего не отправляет; moderator — модератор
/// текстов зрителей (только show-сервис): по мосту видит лишь донаты.
pub const ROLES: [Role; 5] = [
    Role {
        name: "overlay",
        read: &[
            "world", "bot", "warden", "director", "persona", "chaos", "mode", "donation",
        ],
        write: &[],
    },
    Role {
        name: "app",
        read: &CHANNELS,
        write: &APP_WRITE,
    },
    Role {
        name: "operator",
        read: &CHANNELS,
        write: &OPERATOR_WRITE,
    },
    Role {
        name: "tool",
        read: &CHANNELS,
        write: &[],
    },
    Role {
        name: "moderator",
        read: &["mode", "donation"],
        write: &[],
    },
];

/// Роль по имени (только собственные роли протокола: не «toString» и не «__proto__»).
pub fn role(name: &str) -> Option<&'static Role> {
    ROLES.iter().find(|r| r.name == name)
}

/// Ошибка протокола с кодом (bad_json, bad_envelope, bad_version, bad_type, too_big, entity_too_big).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProtocolError {
    pub code: &'static str,
    pub message: String,
}

impl ProtocolError {
    pub fn new(code: &'static str) -> Self {
        Self {
            code,
            message: code.to_string(),
        }
    }

    pub fn with(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ProtocolError {}

/// `^[a-z]+(\.[a-z]+)?$`
fn type_ok(t: &str) -> bool {
    let mut parts = t.split('.');
    let lower = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase());
    match (parts.next(), parts.next(), parts.next()) {
        (Some(a), None, None) => lower(a),
        (Some(a), Some(b), None) => lower(a) && lower(b),
        _ => false,
    }
}

/// Канал типа сообщения сервера; None для сообщений сессии и batch.
pub fn channel_of(t: &str) -> Option<&'static str> {
    SERVER_TYPES
        .iter()
        .find(|(k, _)| *k == t)
        .map(|(_, ch)| *ch)
}

/// Каналы, которые клиент получит: пересечение want с правом роли (control — только тем, кто пишет).
pub fn granted_channels(role_name: &str, want: Option<&Value>) -> Vec<&'static str> {
    let Some(r) = role(role_name) else {
        return Vec::new();
    };
    let asked: Vec<&str> = match want.and_then(Value::as_array) {
        Some(a) if !a.is_empty() => a.iter().filter_map(Value::as_str).collect(),
        _ => r.read.to_vec(),
    };
    CHANNELS
        .iter()
        .copied()
        .filter(|ch| asked.contains(ch) && r.read.contains(ch))
        .filter(|ch| *ch != "control" || !r.write.is_empty())
        .collect()
}

pub fn can_write(role_name: &str, t: &str) -> bool {
    role(role_name).is_some_and(|r| r.write.contains(&t))
}

/// Конверт сообщения сервера, закодированный как `JSON.stringify({v, t, seq, tick, ts, d})`.
pub fn encode_envelope(t: &str, d: &Value, seq: u64, tick: u64, ts: f64) -> String {
    format!(
        "{{\"v\":{VERSION},\"t\":{},\"seq\":{seq},\"tick\":{tick},\"ts\":{},\"d\":{}}}",
        json::quote(t),
        json::number(ts),
        json::to_string(d)
    )
}

/// Батч из уже закодированных сообщений: строки склеиваются без повторной сериализации.
pub fn encode_batch(encoded: &[&str], seq: u64, tick: u64, ts: f64) -> String {
    let mut out = format!(
        "{{\"v\":{VERSION},\"t\":\"batch\",\"seq\":{seq},\"tick\":{tick},\"ts\":{},\"d\":[",
        json::number(ts)
    );
    for (i, e) in encoded.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(e);
    }
    out.push_str("]}");
    out
}

/// Байт в UTF-8 (строки Rust уже в UTF-8).
pub fn utf8_length(s: &str) -> usize {
    s.len()
}

/// Разбор входящего текста: ошибки bad_json, bad_envelope, bad_version, bad_type. batch разворачивает вызывающий.
pub fn decode(text: &str) -> Result<Map<String, Value>, ProtocolError> {
    let v: Value = json::parse(text).map_err(|_| ProtocolError::new("bad_json"))?;
    let Value::Object(m) = v else {
        return Err(ProtocolError::new("bad_envelope"));
    };
    let version_ok = m
        .get("v")
        .and_then(Value::as_f64)
        .is_some_and(|x| x == f64::from(VERSION));
    if !version_ok {
        let shown = m
            .get("v")
            .map(json::to_js_string)
            .unwrap_or_else(|| "undefined".into());
        return Err(ProtocolError::with(
            "bad_version",
            format!("версия {shown}, ожидалась {VERSION}"),
        ));
    }
    let t = m.get("t").and_then(Value::as_str);
    if !t.is_some_and(type_ok) {
        return Err(ProtocolError::new("bad_type"));
    }
    if t == Some("batch") {
        if !m.get("d").is_some_and(Value::is_array) {
            return Err(ProtocolError::with(
                "bad_envelope",
                "batch.d должен быть массивом",
            ));
        }
    } else if !m.get("d").is_some_and(Value::is_object) {
        return Err(ProtocolError::with(
            "bad_envelope",
            "d должен быть объектом",
        ));
    }
    Ok(m)
}

/// Батч → сообщения по порядку (одиночное сообщение — массив из него самого).
pub fn unpack(m: Map<String, Value>) -> Vec<Value> {
    if m.get("t").and_then(Value::as_str) == Some("batch") {
        match m.into_iter().find(|(k, _)| k == "d").map(|(_, v)| v) {
            Some(Value::Array(a)) => a,
            _ => Vec::new(),
        }
    } else {
        vec![Value::Object(m)]
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Сущности мира: {id, type, x, y, z, yaw, hp, maxHp, flags}. Координаты в блоках с 2 знаками, угол в градусах.

pub const ENTITY_FIELDS: [&str; 8] = ["type", "x", "y", "z", "yaw", "hp", "maxHp", "flags"];

/// Пометки сущности (как в снапшоте оверлея); director — моб живого Директора.
pub mod flags {
    pub const NEAR: i32 = 1;
    pub const CHAOS: i32 = 2;
    pub const NEMESIS: i32 = 4;
    pub const HUNTING: i32 = 8;
    pub const DIRECTOR: i32 = 16;
}

/// Ключ сущности: id как в Map JS (1 и "1" — разные ключи).
pub fn entity_key(id: &Value) -> String {
    match id {
        Value::String(s) => format!("s:{s}"),
        Value::Number(n) => format!(
            "n:{}",
            n.as_f64()
                .map(json::number)
                .unwrap_or_else(|| n.to_string())
        ),
        other => format!("o:{}", json::to_string(other)),
    }
}

/// Сущность протокола после округления.
#[derive(Clone, Debug, PartialEq)]
pub struct Entity {
    pub id: Value,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub yaw: f64,
    pub hp: f64,
    pub max_hp: f64,
    pub flags: i32,
}

// `+ 0` в JS превращает -0 в 0: JSON всё равно отдаёт 0, и состояние сервера должно совпадать с клиентским
fn q2(v: f64) -> f64 {
    json::round(v * 100.0) / 100.0 + 0.0
}

fn q1(v: f64) -> f64 {
    json::round(v * 10.0) / 10.0 + 0.0
}

/// `e.f ?? def` с приведением к числу, как `Math.round` делает с аргументом.
fn field_num(e: &Map<String, Value>, k: &str) -> Option<f64> {
    match e.get(k) {
        None | Some(Value::Null) => None,
        Some(v) => Some(json::to_number(v)),
    }
}

impl Entity {
    /// Сущность в виде протокола: округление координат, угла и здоровья (quantizeEntity).
    pub fn quantize(e: &Map<String, Value>) -> Entity {
        let num = |k: &str| e.get(k).map(json::to_number).unwrap_or(f64::NAN);
        let hp = field_num(e, "hp");
        Entity {
            id: e.get("id").cloned().unwrap_or(Value::Null),
            kind: match e.get("type") {
                None => "undefined".into(),
                Some(v) => json::to_js_string(v),
            },
            x: q2(num("x")),
            y: q2(num("y")),
            z: q2(num("z")),
            yaw: q1(field_num(e, "yaw").unwrap_or(0.0)),
            hp: q1(hp.unwrap_or(0.0)),
            max_hp: q1(field_num(e, "maxHp").or(hp).unwrap_or(0.0)),
            flags: json::to_int32(field_num(e, "flags").unwrap_or(0.0)),
        }
    }

    fn get(&self, f: &str) -> Value {
        match f {
            "type" => Value::String(self.kind.clone()),
            "x" => fnum(self.x),
            "y" => fnum(self.y),
            "z" => fnum(self.z),
            "yaw" => fnum(self.yaw),
            "hp" => fnum(self.hp),
            "maxHp" => fnum(self.max_hp),
            "flags" => Value::from(self.flags),
            _ => Value::Null,
        }
    }

    fn same(&self, other: &Entity, f: &str) -> bool {
        // `!==` в JS: NaN не равен ничему
        match f {
            "type" => self.kind == other.kind,
            "x" => self.x == other.x,
            "y" => self.y == other.y,
            "z" => self.z == other.z,
            "yaw" => self.yaw == other.yaw,
            "hp" => self.hp == other.hp,
            "maxHp" => self.max_hp == other.max_hp,
            "flags" => self.flags == other.flags,
            _ => true,
        }
    }

    /// Объект JSON в порядке полей протокола.
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("id".into(), self.id.clone());
        for f in ENTITY_FIELDS {
            m.insert(f.into(), self.get(f));
        }
        Value::Object(m)
    }
}

/// f64 → значение JSON (NaN и бесконечности — null, как в JSON.stringify).
fn fnum(x: f64) -> Value {
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Изменившиеся поля (абсолютные значения: повторное применение безопасно) или None.
pub fn entity_delta(prev: Option<&Entity>, next: &Entity) -> Option<Value> {
    let Some(prev) = prev else {
        return Some(next.to_value());
    };
    let mut out: Option<Map<String, Value>> = None;
    for f in ENTITY_FIELDS {
        if !prev.same(next, f) {
            let m = out.get_or_insert_with(|| {
                let mut m = Map::new();
                m.insert("id".into(), next.id.clone());
                m
            });
            m.insert(f.into(), next.get(f));
        }
    }
    out.map(Value::Object)
}

/// Мир на стороне сервера: из полного списка сущностей тика — delta (изменившиеся поля и gone), текущее состояние
/// для keyframe.
#[derive(Default, Debug)]
pub struct WorldTracker {
    pub entities: IndexMap<String, Entity>,
}

impl WorldTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// `{entities, gone}` или None — ничего не изменилось.
    pub fn update<'a, I: IntoIterator<Item = &'a Map<String, Value>>>(
        &mut self,
        list: I,
    ) -> Option<Value> {
        let mut seen = std::collections::HashSet::new();
        let mut changed = Vec::new();
        for raw in list {
            let e = Entity::quantize(raw);
            let key = entity_key(&e.id);
            seen.insert(key.clone());
            if let Some(d) = entity_delta(self.entities.get(&key), &e) {
                changed.push(d);
            }
            self.entities.insert(key, e);
        }
        let gone: Vec<(String, Value)> = self
            .entities
            .iter()
            .filter(|(k, _)| !seen.contains(*k))
            .map(|(k, e)| (k.clone(), e.id.clone()))
            .collect();
        for (k, _) in &gone {
            self.entities.shift_remove(k);
        }
        if changed.is_empty() && gone.is_empty() {
            return None;
        }
        let mut d = Map::new();
        d.insert("entities".into(), Value::Array(changed));
        d.insert(
            "gone".into(),
            Value::Array(gone.into_iter().map(|(_, id)| id).collect()),
        );
        Some(Value::Object(d))
    }

    pub fn list(&self) -> Vec<Value> {
        self.entities.values().map(Entity::to_value).collect()
    }
}

/// keyframe → части, каждая с конвертом не больше max_bytes. d части: {kf, part, parts, entities}.
/// overhead — запас на конверт (v, t, seq, tick, ts и поля части).
pub fn split_keyframe(
    entities: &[Value],
    kf: u64,
    max_bytes: usize,
    overhead: usize,
) -> Result<Vec<Value>, ProtocolError> {
    let budget = max_bytes.saturating_sub(overhead);
    let mut parts: Vec<Vec<Value>> = Vec::new();
    let mut cur: Vec<Value> = Vec::new();
    let mut size = 2usize;
    for e in entities {
        let n = json::to_string(e).len() + 1;
        if n > budget {
            let id = e.get("id").map(json::to_js_string).unwrap_or_default();
            return Err(ProtocolError::with(
                "entity_too_big",
                format!("сущность {id}: {n} байт"),
            ));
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
        .map(|(part, list)| {
            let mut d = Map::new();
            d.insert("kf".into(), Value::from(kf));
            d.insert("part".into(), Value::from(part));
            d.insert("parts".into(), Value::from(total));
            d.insert("entities".into(), Value::Array(list));
            Value::Object(d)
        })
        .collect())
}

/// Keyframe, собираемый по частям: (id, сущности, сколько частей пришло).
type PendingKeyframe = (Value, IndexMap<String, Map<String, Value>>, u64);

/// Состояние мира на стороне клиента: keyframe по частям, затем delta.
#[derive(Default, Debug, Clone)]
pub struct WorldState {
    pub entities: IndexMap<String, Map<String, Value>>,
    pub tick: f64,
    pending: Option<PendingKeyframe>,
    pub keyframes: u64,
    pub deltas: u64,
    /// Был хотя бы один полный keyframe.
    pub ready: bool,
}

impl WorldState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn apply_keyframe(&mut self, d: &Value, tick: Option<f64>) -> bool {
        let kf = d.get("kf").cloned().unwrap_or(Value::Null);
        let part = d.get("part").cloned().unwrap_or(Value::Null);
        let fresh = part.as_f64() == Some(0.0)
            || self
                .pending
                .as_ref()
                .map_or(true, |(k, _, _)| !strict_eq(k, &kf));
        if fresh {
            self.pending = Some((kf, IndexMap::new(), 0));
        }
        let (_, next, got) = self.pending.as_mut().expect("pending задан выше");
        if part.as_f64() != Some(*got as f64) {
            // часть потерялась — ждём следующий keyframe
            self.pending = None;
            return false;
        }
        if let Some(list) = d.get("entities").and_then(Value::as_array) {
            for e in list {
                if let Value::Object(m) = e {
                    next.insert(entity_key(m.get("id").unwrap_or(&Value::Null)), m.clone());
                }
            }
        }
        *got += 1;
        if d.get("parts").and_then(Value::as_f64) == Some(*got as f64) {
            let (_, next, _) = self.pending.take().expect("pending задан выше");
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

    pub fn apply_delta(&mut self, d: &Value, tick: Option<f64>) -> bool {
        if !self.ready {
            return false; // до первого keyframe delta не к чему применять
        }
        if let Some(list) = d.get("entities").and_then(Value::as_array) {
            for e in list {
                if let Value::Object(m) = e {
                    let key = entity_key(m.get("id").unwrap_or(&Value::Null));
                    match self.entities.get_mut(&key) {
                        Some(cur) => {
                            for (k, v) in m {
                                cur.insert(k.clone(), v.clone());
                            }
                        }
                        None => {
                            self.entities.insert(key, m.clone());
                        }
                    }
                }
            }
        }
        if let Some(gone) = d.get("gone").and_then(Value::as_array) {
            for id in gone {
                self.entities.shift_remove(&entity_key(id));
            }
        }
        self.deltas += 1;
        if let Some(t) = tick {
            self.tick = t;
        }
        true
    }

    pub fn list(&self) -> Vec<Value> {
        self.entities.values().cloned().map(Value::Object).collect()
    }
}

/// `===` для значений JSON: числа сравниваются как числа, объекты и массивы — никогда не равны (разные объекты).
fn strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Null, Value::Null) => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn envelope_and_decode() {
        let text = encode_envelope(
            "chaos.event",
            &json!({"id": "c1", "n": 1.0}),
            5,
            7,
            1_000_000.0,
        );
        assert_eq!(
            text,
            r#"{"v":1,"t":"chaos.event","seq":5,"tick":7,"ts":1000000,"d":{"id":"c1","n":1}}"#
        );
        assert_eq!(decode("{oops").unwrap_err().code, "bad_json");
        assert_eq!(decode("[1]").unwrap_err().code, "bad_envelope");
        assert_eq!(
            decode(r#"{"v":2,"t":"ping","d":{}}"#).unwrap_err().code,
            "bad_version"
        );
        assert_eq!(
            decode(r#"{"v":"1","t":"ping","d":{}}"#).unwrap_err().code,
            "bad_version"
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"Ping","d":{}}"#).unwrap_err().code,
            "bad_type"
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"a.b.c","d":{}}"#).unwrap_err().code,
            "bad_type"
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"ping","d":[]}"#).unwrap_err().code,
            "bad_envelope"
        );
        assert_eq!(
            decode(r#"{"v":1,"t":"batch","d":{}}"#).unwrap_err().code,
            "bad_envelope"
        );
        assert!(decode(r#"{"v":1.0,"t":"control.chaos","d":{"requestId":"x"}}"#).is_ok());
        let b = encode_batch(&[&text, &text], 5, 7, 3.0);
        let msgs = unpack(decode(&b).unwrap());
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1]["d"]["id"], "c1");
    }

    #[test]
    fn roles_and_channels() {
        assert_eq!(
            granted_channels("overlay", Some(&json!(["world", "chaos", "telemetry"]))),
            vec!["world", "chaos"]
        );
        assert_eq!(
            granted_channels("tool", Some(&json!(["telemetry"]))),
            vec!["telemetry"]
        );
        assert!(
            !granted_channels("tool", None).contains(&"control"),
            "tool ничего не пишет — ack не нужны"
        );
        assert!(granted_channels("app", Some(&json!([]))).contains(&"control"));
        assert!(granted_channels("toString", None).is_empty());
        assert!(can_write("operator", "control.mode") && !can_write("app", "control.mode"));
        assert!(!can_write("overlay", "control.chaos"));
        assert_eq!(channel_of("donation.text"), Some("donation"));
        assert_eq!(channel_of("welcome"), None);
    }

    #[test]
    fn quantize_and_delta() {
        let e = Entity::quantize(&obj(
            json!({"id": 7, "type": "zombie", "x": 1.005, "y": -0.001, "z": 2.675, "yaw": -0.04, "hp": 19.95, "flags": 16.7}),
        ));
        assert_eq!(
            json::to_string(&e.to_value()),
            r#"{"id":7,"type":"zombie","x":1,"y":0,"z":2.68,"yaw":0,"hp":20,"maxHp":20,"flags":16}"#
        );
        let mut tr = WorldTracker::new();
        let d = tr
            .update([&obj(
                json!({"id": 1, "type": "zombie", "x": 0, "y": 64, "z": 0}),
            )])
            .unwrap();
        assert_eq!(
            json::to_string(&d),
            r#"{"entities":[{"id":1,"type":"zombie","x":0,"y":64,"z":0,"yaw":0,"hp":0,"maxHp":0,"flags":0}],"gone":[]}"#
        );
        assert!(tr
            .update([&obj(
                json!({"id": 1, "type": "zombie", "x": 0.001, "y": 64, "z": 0})
            )])
            .is_none());
        let d = tr
            .update([
                &obj(json!({"id": 1, "type": "zombie", "x": 0.5, "y": 64, "z": 0})),
                &obj(json!({"id": "2", "type": "pig", "x": 1, "y": 2, "z": 3})),
            ])
            .unwrap();
        assert_eq!(d["entities"][0], json!({"id": 1, "x": 0.5}));
        let d = tr.update(std::iter::empty()).unwrap();
        assert_eq!(d["gone"], json!([1, "2"]));
    }

    #[test]
    fn keyframe_split_and_world_state() {
        let ents: Vec<Value> = (0..300).map(|i| json!({"id": i, "type": "zombie".repeat(20), "x": i, "y": 64, "z": 0, "yaw": 0, "hp": 20, "maxHp": 20, "flags": 0})).collect();
        let parts = split_keyframe(&ents, 3, 4096, 256).unwrap();
        assert!(parts.len() > 1);
        let mut st = WorldState::new();
        for (i, p) in parts.iter().enumerate() {
            assert_eq!(st.apply_keyframe(p, Some(9.0)), i + 1 == parts.len());
            assert!(encode_envelope("world.keyframe", p, 1, 1, 1.0).len() <= 4096);
        }
        assert_eq!(st.list(), ents);
        assert!(st.apply_delta(
            &json!({"entities": [{"id": 0, "x": 5}], "gone": [1]}),
            Some(10.0)
        ));
        assert_eq!(st.list()[0]["x"], 5);
        assert_eq!(st.entities.len(), 299);
        let big = vec![json!({"id": 1, "type": "x".repeat(5000)})];
        assert_eq!(
            split_keyframe(&big, 1, 4096, 256).unwrap_err().code,
            "entity_too_big"
        );
        assert_eq!(
            split_keyframe(&[], 1, 4096, 256).unwrap().len(),
            1,
            "пустой мир — одна пустая часть"
        );
    }
}
