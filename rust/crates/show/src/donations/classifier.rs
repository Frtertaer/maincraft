//! Классификатор текстов зрителей: вопрос LLM, ответ — категория и уверенность (порт `LlmClassifier`).

use crate::llm;
use indexmap::IndexMap;
use maincraft_moderation::classifier::{parse_classification, question, system, MAX_TOKENS};
use maincraft_moderation::moderator::Answer;
use maincraft_moderation::Category;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard, PoisonError};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counters {
    requests: u64,
    ok: u64,
    failed: u64,
    bad_format: u64,
    by_category: IndexMap<&'static str, u64>,
}

pub struct Classifier {
    llm: llm::Client,
    counters: Mutex<Counters>,
}

impl Classifier {
    pub fn new(cfg: llm::Config) -> Self {
        Self {
            llm: llm::Client::new(cfg, system(), MAX_TOKENS),
            counters: Mutex::default(),
        }
    }

    fn counters(&self) -> MutexGuard<'_, Counters> {
        self.counters.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Err — причина отказа: без проверки текст в эфир не идёт, что с ним делать, решает модератор.
    pub async fn classify(&self, text: &str) -> Result<Answer, String> {
        self.counters().requests += 1;
        let reply = self.llm.ask(&question(text)).await;
        let mut counters = self.counters();
        let answer = reply.and_then(|reply| match parse_classification(&reply.text) {
            Some(class) => Ok(Answer {
                class,
                ms: reply.ms,
                cached: reply.cached,
            }),
            None => {
                counters.bad_format += 1;
                Err("bad_format".to_string())
            }
        });
        match &answer {
            Ok(a) => {
                counters.ok += 1;
                let category = a.class.category.map_or("none", Category::id);
                *counters.by_category.entry(category).or_default() += 1;
            }
            Err(_) => counters.failed += 1,
        }
        answer
    }

    pub fn stats(&self) -> Value {
        let mut out = json!(*self.counters());
        out["llm"] = self.llm.stats().into();
        out
    }
}
