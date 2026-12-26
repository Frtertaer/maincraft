//! Донаты show-сервиса: от сырого запроса до решения «что сделать в игре». Сети и часов здесь нет — их даёт сервис.
//!
//! ```text
//! вебхук | DonationAlerts | эмулятор → event (единая схема) → host (тексты, ворота) → director (очередь, лимитер) → действие
//! ```
//!
//! Порт `modules/donations` и `modules/chaos-director` в том объёме, который нужен сервису: без голосований и чата —
//! для них нужны чат площадки и виджет, которых у сервиса нет. Одинаковое поведение двух реализаций проверяет
//! `scripts/test/rust-parity-donations.test.mjs`.

pub mod antispam;
pub mod catalog;
pub mod command;
pub mod director;
pub mod donationalerts;
pub mod event;
pub mod host;
pub mod limiter;
pub mod moment;
pub mod seen;
pub mod webhook;

pub use catalog::Effect;
pub use director::ChaosDirector;
pub use event::{Kind, Rates, Source, ViewerEvent};
pub use host::DonationHost;
pub use moment::Moment;
