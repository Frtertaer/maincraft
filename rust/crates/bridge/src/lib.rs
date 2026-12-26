//! Bridge Protocol v1 (mc-bridge/1) на Rust: то же, что modules/bridge на JS и мост Paper-плагина на Java.
//!
//! - [`protocol`] — конверт, каналы, роли, пределы, сущности мира (keyframe и delta);
//! - [`token`] — HMAC-токены (выпуск и проверка, отзыв по jti, долгие токены оверлея);
//! - [`hub`] — сервер протокола без транспорта: сессии, resume, батчи, backpressure, control.*;
//! - [`json`] — JSON и числа как в JS (одинаковые байты у модулей на JS и на Rust).
pub mod hub;
pub mod json;
pub mod protocol;
pub mod token;
