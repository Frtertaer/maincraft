//! Модератор текстов зрителей (M15): всё, что зритель написал в донате или в чат-команде, проходит здесь прежде, чем
//! попасть на экран, в озвучку или в мир.
//!
//! ```text
//! текст → normalize → check (правила) → policy (решение) → классификатор → задержка или модератор → эфир
//! ```
//!
//! Правила, таблицы свёртки и названия категорий — общие с модулем на JS: `rules.json` собирает
//! `scripts/gen-rust-rules.mjs` из `modules/moderation/src`. Одинаковое поведение двух реализаций проверяет
//! `scripts/test/rust-parity-moderation.test.mjs`.

pub mod category;
pub mod check;
pub mod classifier;
pub mod jsre;
pub mod moderator;
pub mod normalize;
pub mod numerals;
pub mod policy;
pub mod render;
pub mod rules;
pub mod text;
pub mod uni;

pub use category::Category;
pub use moderator::{Moderator, ModeratorOptions, Params};
pub use policy::{parse_overrides, Platform, PolicyOptions};
