//! Show-сервис: один процесс на Linux-сервере без GUI между мостом плагина Paper и всем, что смотрит или управляет через
//! web, — оверлеем в OBS (Browser Source) и сайтом. Порт `modules/show-service` на Rust: те же настройки, адреса, ответы
//! и события (docs/WEB_API.md).
//!
//! ```text
//! плагин Paper ──ws, одна сессия──▶ link ▶ upstream ─▶ core (хаб) ──ws /api/v1/bridge──▶ оверлеи, сайт
//!                                                        │   └─ REST /api/v1/… , статика /overlay и /m/…
//!                                                        └─ команды наверх: control.mode, control.chaos, …
//! вебхук, эмулятор, DonationAlerts ──▶ donations (очередь, фильтр текстов) ──▶ core: события оверлея, control.chaos
//! ИИ-Директор — отдельный процесс Node (director), своя сессия с плагином ──строки JSON──▶ core: события оверлея
//! ```
//!
//! Состояние — в [`core::Core`], синхронно и под одним замком ([`service::Service::with`]); сокеты, таймеры и файлы —
//! вокруг него. Замок никогда не держится через `await`.

pub mod api;
pub mod args;
pub mod auth;
pub mod buckets;
pub mod chaos_source;
pub mod clock;
pub mod config;
pub mod core;
pub mod director;
pub mod donations;
pub mod env;
pub mod events;
pub mod fetch;
pub mod files;
pub mod http;
pub mod io_error;
pub mod link;
pub mod llm;
pub mod log;
pub mod net;
pub mod random;
pub mod revocation;
pub mod secret;
pub mod service;
pub mod statics;
#[cfg(test)]
mod test_dir;
pub mod upstream;
pub mod ws;
