//! Тактика боя с Варденом и симулятор, на котором она обучена и проверена (порт `modules/warden-killer`).
//!
//! ```text
//! мир и тела (voxel, body) → Варден (warden) и бот → наблюдение → тактика → действие → следующий тик
//! ```
//!
//! Файлов, сети и часов здесь нет; случайные числа — только из генератора с сидом. Решения совпадают с модулем на JS
//! до последнего бита: это проверяет `scripts/test/rust-parity-warden.test.mjs`.

pub mod arena;
pub mod body;
pub mod bot;
pub mod episode;
pub mod flat;
pub mod geom;
pub mod hearing;
pub mod items;
pub mod mechanics;
pub mod nav;
pub mod observation;
pub mod player;
pub mod projectile;
pub mod tactic;
pub mod voxel;
pub mod warden;
