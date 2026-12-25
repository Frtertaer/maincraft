//! Клиент LLM для классификатора текстов (порт `character-engine/src/llm.js`): anthropic, openai или ollama.
//!
//! Запрос живёт не дольше timeout: ответ — текст или причина отказа. Тот же вопрос за 10 минут — ответ из кеша; сразу
//! идут два запроса, ещё 16 ждут, в минуту — не больше 20; после трёх поломок подряд запросы останавливаются
//! ([`Breaker`]). Ключ — только в заголовке запроса: ни в счётчиках, ни в причинах его нет.

use crate::clock::now_ms;
use crate::fetch::{self, Failure};
use crate::secret::Secret;
use hyper::header::{HeaderName, AUTHORIZATION};
use hyper::Method;
use indexmap::IndexMap;
use maincraft_moderation::uni::is_space;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use tokio::time::timeout;

const MAX_CONCURRENT: usize = 2;
const MAX_QUEUE: usize = 16;
const MAX_PER_MINUTE: usize = 20;
const CACHE_SIZE: usize = 256;
const CACHE_TTL: i64 = 10 * 60_000;
/// Ответ классификатора — десятки байт; длиннее этого — не ответ.
const MAX_ANSWER: usize = 65_536;
const TEMPERATURE: f64 = 0.9;
/// Запас max_tokens на размышления: они считаются в тот же предел, что и ответ.
const THINKING_TOKENS: u32 = 1024;
/// Claude до версии 4.6: размышляет только по просьбе, температуру принимает, параметра effort не знает.
const OLD_CLAUDE: [&str; 3] = ["claude-3", "claude-haiku-4", "claude-sonnet-4-5"];
/// По скольким последним ответам считать задержку.
const LATENCIES: usize = 512;

/// Модель отказалась отвечать на этот текст. Сервис при этом исправен.
const REFUSAL: &str = "refusal";
const TIMEOUT: &str = "timeout";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Anthropic,
    OpenAi,
    Ollama,
}

impl Provider {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "anthropic" => Some(Provider::Anthropic),
            "openai" => Some(Provider::OpenAi),
            "ollama" => Some(Provider::Ollama),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Provider::Anthropic => "anthropic",
            Provider::OpenAi => "openai",
            Provider::Ollama => "ollama",
        }
    }

    pub const fn default_url(self) -> &'static str {
        match self {
            Provider::Anthropic => "https://api.anthropic.com",
            Provider::OpenAi => "https://api.openai.com",
            Provider::Ollama => "http://127.0.0.1:11434",
        }
    }

    pub const fn default_model(self) -> Option<&'static str> {
        match self {
            Provider::Anthropic => Some("claude-haiku-5-5"),
            Provider::OpenAi | Provider::Ollama => None,
        }
    }

    /// Переменная с ключом, если CE_LLM_KEY_ENV не задан.
    pub const fn key_var(self) -> &'static str {
        match self {
            Provider::OpenAi => "OPENAI_API_KEY",
            Provider::Anthropic | Provider::Ollama => "OPUS_API_KEY",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub provider: Provider,
    pub base_url: String,
    pub model: String,
    pub key: Option<Secret>,
    pub timeout: Duration,
}

impl Config {
    /// Локальной модели ключ не нужен, остальным без него обращаться незачем.
    pub fn enabled(&self) -> bool {
        self.provider == Provider::Ollama || self.key.is_some()
    }

    /// Путь, заголовки и тело запроса.
    fn request(
        &self,
        system: &str,
        question: &str,
        max_tokens: u32,
    ) -> (&'static str, Vec<(HeaderName, String)>, Value) {
        let key = self.key.as_ref().map_or("", Secret::reveal);
        let user = json!({"role": "user", "content": question});
        let chat = json!([{"role": "system", "content": system}, user]);
        match self.provider {
            Provider::Anthropic => {
                let headers = vec![
                    (HeaderName::from_static("x-api-key"), key.to_string()),
                    (
                        HeaderName::from_static("anthropic-version"),
                        "2023-06-01".to_string(),
                    ),
                ];
                let mut body = json!({"model": self.model, "max_tokens": max_tokens});
                if thinks(&self.model) {
                    body["max_tokens"] = (max_tokens + THINKING_TOKENS).into();
                    body["output_config"] = json!({"effort": "low"});
                } else {
                    body["temperature"] = TEMPERATURE.into();
                }
                body["system"] = system.into();
                body["messages"] = json!([user]);
                ("/v1/messages", headers, body)
            }
            Provider::OpenAi => (
                "/v1/chat/completions",
                vec![(AUTHORIZATION, format!("Bearer {key}"))],
                json!({
                    "model": self.model,
                    "max_tokens": max_tokens,
                    "temperature": TEMPERATURE,
                    "messages": chat,
                }),
            ),
            Provider::Ollama => (
                "/api/chat",
                Vec::new(),
                json!({
                    "model": self.model,
                    "stream": false,
                    "messages": chat,
                    "options": {"num_predict": max_tokens, "temperature": TEMPERATURE},
                }),
            ),
        }
    }

    /// Текст из ответа или причина, почему его нет.
    fn answer(&self, data: &Value) -> Result<String, &'static str> {
        let text = |v: &Value| v.as_str().map(str::to_string);
        let answer = match self.provider {
            Provider::Anthropic if data["stop_reason"] == REFUSAL => return Err(REFUSAL),
            Provider::Anthropic => data["content"].as_array().map(|blocks| {
                let texts = blocks.iter().filter(|b| b["type"] == "text");
                texts.filter_map(|b| b["text"].as_str()).collect()
            }),
            Provider::OpenAi => text(&data["choices"][0]["message"]["content"]),
            Provider::Ollama => text(&data["message"]["content"]),
        };
        answer
            .filter(|t: &String| !t.chars().all(is_space))
            .ok_or("empty")
    }
}

/// Модели Claude, которые размышляют без просьбы и на температуру, отличную от 1, отвечают 400: им вместо неё — малое
/// усилие и запас длины. Остальным — старым Claude и чужим моделям за таким же адресом — обычный запрос.
fn thinks(model: &str) -> bool {
    model.contains("claude") && !OLD_CLAUDE.iter().any(|old| model.contains(old))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Gate {
    Closed,
    Open,
    /// Идёт один пробный запрос.
    HalfOpen,
}

/// Предохранитель: после трёх поломок подряд запросы не идут полминуты, потом — один пробный. Не вышло — передышка вдвое
/// длиннее, до пяти минут.
#[derive(Debug)]
struct Breaker {
    gate: Gate,
    failures: u32,
    cooldown: i64,
    open_until: i64,
}

impl Breaker {
    const FAILURES: u32 = 3;
    const COOLDOWN: i64 = 30_000;
    const MAX_COOLDOWN: i64 = 300_000;

    const fn new() -> Self {
        Self {
            gate: Gate::Closed,
            failures: 0,
            cooldown: Self::COOLDOWN,
            open_until: 0,
        }
    }

    /// Пропустить ли запрос; Some(true) — он пробный.
    fn admit(&mut self, now: i64) -> Option<bool> {
        match self.gate {
            Gate::Closed => Some(false),
            Gate::Open if now >= self.open_until => {
                self.gate = Gate::HalfOpen;
                Some(true)
            }
            Gate::Open | Gate::HalfOpen => None,
        }
    }

    /// Пробный запрос так и не ушёл: пробным станет следующий.
    fn cancel_trial(&mut self) {
        self.gate = Gate::Open;
    }

    fn success(&mut self) {
        *self = Self::new();
    }

    /// true — запросы остановлены.
    fn failure(&mut self, now: i64) -> bool {
        self.failures += 1;
        match self.gate {
            Gate::Closed if self.failures < Self::FAILURES => return false,
            Gate::Open => return false,
            Gate::Closed => {}
            Gate::HalfOpen => self.cooldown = Self::MAX_COOLDOWN.min(self.cooldown * 2),
        }
        self.gate = Gate::Open;
        self.open_until = now + self.cooldown;
        true
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counters {
    requests: u64,
    ok: u64,
    failed: u64,
    timeouts: u64,
    cache_hits: u64,
    /// Не отправлены: частота, очередь, предохранитель.
    rejected: IndexMap<String, u64>,
    /// Отправлены, но без ответа.
    reasons: IndexMap<String, u64>,
    breaker_opened: u64,
    max_in_flight: usize,
}

fn bump(counts: &mut IndexMap<String, u64>, reason: &str) {
    *counts.entry(reason.to_string()).or_default() += 1;
}

#[derive(Debug)]
struct State {
    breaker: Breaker,
    /// Вопрос → ответ и когда получен; последний спрошенный — в конце.
    cache: IndexMap<String, (String, i64)>,
    /// Когда ушли запросы последней минуты.
    sent: VecDeque<i64>,
    queued: usize,
    latencies: VecDeque<f64>,
    counters: Counters,
}

impl State {
    fn new() -> Self {
        Self {
            breaker: Breaker::new(),
            cache: IndexMap::new(),
            sent: VecDeque::new(),
            queued: 0,
            latencies: VecDeque::new(),
            counters: Counters::default(),
        }
    }

    fn cached(&mut self, question: &str, now: i64) -> Option<String> {
        let (text, at) = self.cache.shift_remove(question)?;
        if now - at > CACHE_TTL {
            return None;
        }
        self.cache.insert(question.to_string(), (text.clone(), at));
        self.counters.cache_hits += 1;
        Some(text)
    }

    /// Можно ли послать ещё один запрос; Ok(true) — он пробный.
    fn admit(&mut self, slot_free: bool, now: i64) -> Result<bool, &'static str> {
        while self.sent.front().is_some_and(|at| *at <= now - 60_000) {
            self.sent.pop_front();
        }
        if self.sent.len() >= MAX_PER_MINUTE {
            return Err("rate_limited");
        }
        let trial = self.breaker.admit(now).ok_or("breaker_open")?;
        if !slot_free && self.queued >= MAX_QUEUE {
            if trial {
                self.breaker.cancel_trial();
            }
            return Err("queue_full");
        }
        self.queued += 1;
        Ok(trial)
    }

    fn reject(&mut self, reason: &str) -> String {
        bump(&mut self.counters.rejected, reason);
        reason.to_string()
    }

    fn finished(&mut self, question: &str, answer: &Result<String, String>, ms: f64, now: i64) {
        match answer {
            Ok(text) => {
                self.breaker.success();
                self.counters.ok += 1;
                if self.latencies.len() == LATENCIES {
                    self.latencies.pop_front();
                }
                self.latencies.push_back(ms);
                self.cache.insert(question.to_string(), (text.clone(), now));
                if self.cache.len() > CACHE_SIZE {
                    self.cache.shift_remove_index(0);
                }
            }
            Err(why) => {
                // иначе трёх таких текстов подряд от зрителей хватило бы, чтобы отключить модель для всех
                if why == REFUSAL {
                    self.breaker.success();
                } else if self.breaker.failure(now) {
                    self.counters.breaker_opened += 1;
                }
                self.counters.failed += 1;
                self.counters.timeouts += u64::from(why == TIMEOUT);
                bump(&mut self.counters.reasons, why);
            }
        }
    }

    fn latency(&self) -> Value {
        let mut sorted: Vec<f64> = self.latencies.iter().copied().collect();
        if sorted.is_empty() {
            return Value::Null;
        }
        sorted.sort_by(f64::total_cmp);
        let percentile = |p: f64| {
            let rank = p * (sorted.len() - 1) as f64;
            let (lo, hi) = (sorted[rank.floor() as usize], sorted[rank.ceil() as usize]);
            let ms = lo + (hi - lo) * rank.fract();
            (ms * 10.0).round() / 10.0
        };
        json!({"p50": percentile(0.5), "p95": percentile(0.95), "n": sorted.len()})
    }
}

/// Ответ модели.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub text: String,
    pub ms: i64,
    pub cached: bool,
}

/// Один и тот же вид вопросов: системная часть и длина ответа — общие.
pub struct Client {
    cfg: Config,
    system: &'static str,
    max_tokens: u32,
    slots: Semaphore,
    state: Mutex<State>,
}

impl Client {
    pub fn new(cfg: Config, system: &'static str, max_tokens: u32) -> Self {
        Self {
            cfg,
            system,
            max_tokens,
            slots: Semaphore::new(MAX_CONCURRENT),
            state: Mutex::new(State::new()),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Err — причина отказа одним словом.
    pub async fn ask(&self, question: &str) -> Result<Reply, String> {
        let trial = {
            let (mut s, now) = (self.state(), now_ms());
            if let Some(text) = s.cached(question, now) {
                let (ms, cached) = (0, true);
                return Ok(Reply { text, ms, cached });
            }
            let slot_free = self.slots.available_permits() > 0;
            s.admit(slot_free, now).map_err(|why| s.reject(why))?
        };
        let slot = self.slots.acquire().await.expect("не закрывается");
        {
            let mut s = self.state();
            s.queued -= 1;
            // пока вопрос ждал, запросы могли остановить
            if !trial && s.breaker.gate == Gate::Open {
                return Err(s.reject("breaker_open"));
            }
            s.sent.push_back(now_ms());
            s.counters.requests += 1;
            let in_flight = MAX_CONCURRENT - self.slots.available_permits();
            s.counters.max_in_flight = s.counters.max_in_flight.max(in_flight);
        }
        let started = Instant::now();
        let answer = timeout(self.cfg.timeout, self.send(question)).await;
        drop(slot);
        let answer = answer.unwrap_or_else(|_| Err(TIMEOUT.to_string()));
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        self.state().finished(question, &answer, ms, now_ms());
        answer.map(|text| Reply {
            text,
            ms: ms.round() as i64,
            cached: false,
        })
    }

    async fn send(&self, question: &str) -> Result<String, String> {
        let (path, headers, body) = self.cfg.request(self.system, question, self.max_tokens);
        let url = format!("{}{path}", self.cfg.base_url.trim_end_matches('/'));
        let data = fetch::json(Method::POST, &url, &headers, Some(&body), MAX_ANSWER)
            .await
            .map_err(|why| match why {
                Failure::Network(_) => "network".to_string(),
                Failure::Status(status) => format!("http_{status}"),
                Failure::TooLarge => "too_large".to_string(),
                Failure::NotJson => "bad_json".to_string(),
            })?;
        self.cfg.answer(&data).map_err(str::to_string)
    }

    pub fn stats(&self) -> Map<String, Value> {
        let s = self.state();
        let head = json!({
            "provider": self.cfg.provider.id(),
            "model": self.cfg.model,
            "enabled": true,
            "breaker": s.breaker.gate,
            "inFlight": MAX_CONCURRENT - self.slots.available_permits(),
            "queued": s.queued,
            "cacheSize": s.cache.len(),
        });
        let tail = json!({"latencyMs": s.latency()});
        [head, json!(s.counters), tail]
            .into_iter()
            .filter_map(|part| match part {
                Value::Object(part) => Some(part),
                _ => None,
            })
            .flatten()
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "sk-offline-placeholder-not-a-key";

    fn config(provider: Provider, model: &str) -> Config {
        Config {
            provider,
            base_url: provider.default_url().into(),
            model: model.into(),
            key: Some(Secret::new(KEY)),
            timeout: Duration::from_secs(1),
        }
    }

    #[test]
    fn requests_follow_the_provider() {
        let chat = json!([{"role": "system", "content": "S"}, {"role": "user", "content": "U"}]);
        let ask = |provider| {
            let (path, headers, body) = config(provider, "m").request("S", "U", 60);
            let headers = headers
                .iter()
                .map(|(name, value)| format!("{name}: {value}"));
            (path, headers.collect::<Vec<_>>(), body)
        };
        let (path, headers, body) = ask(Provider::Anthropic);
        assert_eq!(path, "/v1/messages");
        assert_eq!(
            headers,
            [
                format!("x-api-key: {KEY}"),
                "anthropic-version: 2023-06-01".into()
            ]
        );
        let user = json!([{"role": "user", "content": "U"}]);
        let rest = json!({"model": "m", "max_tokens": 60, "temperature": 0.9, "system": "S", "messages": user});
        assert_eq!(body, rest);

        let (path, headers, body) = ask(Provider::OpenAi);
        assert_eq!(path, "/v1/chat/completions");
        assert_eq!(headers, [format!("authorization: Bearer {KEY}")]);
        let rest = json!({"model": "m", "max_tokens": 60, "temperature": 0.9, "messages": chat});
        assert_eq!(body, rest);

        let (path, headers, body) = ask(Provider::Ollama);
        assert_eq!((path, headers.len()), ("/api/chat", 0));
        let options = json!({"num_predict": 60, "temperature": 0.9});
        let rest = json!({"model": "m", "stream": false, "messages": chat, "options": options});
        assert_eq!(body, rest);
    }

    #[test]
    fn thinking_models_get_effort_and_room_instead_of_temperature() {
        let body = |model| config(Provider::Anthropic, model).request("S", "U", 60).2;
        for model in [
            "claude-haiku-5-5",
            "claude-opus-4-6",
            "anthropic.claude-opus-5",
        ] {
            let body = body(model);
            assert_eq!(body["max_tokens"], 1084, "{model}");
            assert_eq!(body["output_config"], json!({"effort": "low"}));
            assert_eq!(body.get("temperature"), None);
        }
        for model in ["claude-haiku-4-5", "claude-3-7-sonnet-latest", "свой-шлюз"] {
            let body = body(model);
            assert_eq!(
                (&body["max_tokens"], &body["temperature"]),
                (&json!(60), &json!(0.9))
            );
            assert_eq!(body.get("output_config"), None, "{model}");
        }
    }

    #[test]
    fn answers_and_refusals() {
        let read = |provider, data: Value| config(provider, "m").answer(&data);
        let block = |kind: &str, text: &str| json!({"type": kind, "text": text});
        let blocks = json!([
            block("thinking", "?"),
            block("text", "а"),
            block("text", "б")
        ]);
        assert_eq!(
            read(Provider::Anthropic, json!({"content": blocks})),
            Ok("аб".into())
        );
        let refused = json!({"stop_reason": "refusal", "content": [block("text", "нет")]});
        assert_eq!(read(Provider::Anthropic, refused), Err(REFUSAL));
        let choices = json!({"choices": [{"message": {"content": "в"}}]});
        assert_eq!(read(Provider::OpenAi, choices), Ok("в".into()));
        assert_eq!(
            read(Provider::Ollama, json!({"message": {"content": "г"}})),
            Ok("г".into())
        );
        for provider in [Provider::Anthropic, Provider::OpenAi, Provider::Ollama] {
            for data in [
                json!(null),
                json!({"error": "x"}),
                json!({"message": {"content": " \n"}}),
            ] {
                assert_eq!(read(provider, data), Err("empty"));
            }
        }
    }

    /// Один запрос от допуска до ответа; Err — не отправлен.
    fn send(s: &mut State, answer: Result<&str, &str>, now: i64) -> Result<bool, &'static str> {
        let trial = s.admit(true, now)?;
        s.queued -= 1;
        s.sent.push_back(now);
        let answer = answer.map(str::to_string).map_err(str::to_string);
        s.finished("вопрос", &answer, 100.0, now);
        Ok(trial)
    }

    #[test]
    fn three_failures_stop_requests_and_one_trial_resumes_them() {
        let (mut s, mut now) = (State::new(), 0);
        for _ in 0..3 {
            assert_eq!(send(&mut s, Err("network"), now), Ok(false));
        }
        // передышка: 30 с, после неудачной пробы — вдвое длиннее, но не больше пяти минут
        for pause in [30_000, 60_000, 120_000, 240_000, 300_000, 300_000] {
            assert_eq!(send(&mut s, Ok("да"), now + pause - 1), Err("breaker_open"));
            now += pause;
            assert_eq!(send(&mut s, Err(TIMEOUT), now), Ok(true));
        }
        assert_eq!((s.counters.breaker_opened, s.counters.timeouts), (7, 6));
        now += 300_000;
        assert_eq!(send(&mut s, Ok("да"), now), Ok(true));
        for _ in 0..2 {
            assert_eq!(
                send(&mut s, Err("network"), now),
                Ok(false),
                "счёт с начала"
            );
        }
        // отказ модели отвечать на текст — не поломка
        for _ in 0..5 {
            assert_eq!(send(&mut s, Err(REFUSAL), now), Ok(false));
        }
        assert_eq!(s.breaker.gate, Gate::Closed);
    }

    #[test]
    fn requests_per_minute_and_queue_are_limited() {
        let mut s = State::new();
        for i in 0..MAX_PER_MINUTE as i64 {
            assert_eq!(send(&mut s, Ok("да"), i), Ok(false));
        }
        assert_eq!(send(&mut s, Ok("да"), 59_999), Err("rate_limited"));
        assert_eq!(
            send(&mut s, Ok("да"), 60_000),
            Ok(false),
            "первому запросу минута"
        );

        let mut s = State::new();
        for _ in 0..MAX_QUEUE {
            assert_eq!(s.admit(false, 0), Ok(false));
        }
        assert_eq!(s.admit(false, 0), Err("queue_full"));
        // очередь полна, а запросы стояли: пробным станет следующий
        s.breaker.gate = Gate::Open;
        assert_eq!(s.admit(false, 0), Err("queue_full"));
        assert_eq!(s.admit(true, 0), Ok(true));
        assert_eq!(s.admit(true, 0), Err("breaker_open"), "проба одна");
    }

    #[test]
    fn repeated_question_is_answered_from_the_cache() {
        let mut s = State::new();
        let answer = Ok("ответ".to_string());
        for i in 0..CACHE_SIZE {
            s.finished(&i.to_string(), &answer, 100.0, 0);
        }
        assert_eq!(s.cached("0", CACHE_TTL).as_deref(), Some("ответ"));
        s.finished("новый", &answer, 100.0, CACHE_TTL);
        assert_eq!(s.cached("1", CACHE_TTL), None, "вытеснен давно спрошенный");
        assert!(s.cached("0", CACHE_TTL).is_some());
        assert_eq!(
            s.cached("0", CACHE_TTL + 1),
            None,
            "срок — от ответа, а не от вопроса"
        );
        assert_eq!(s.counters.cache_hits, 2);
    }
}
