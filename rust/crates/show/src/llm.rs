//! Клиент LLM для классификатора текстов (порт `character-engine/src/llm.js`): anthropic, openai или ollama.

use crate::secret::Secret;
use std::time::Duration;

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
