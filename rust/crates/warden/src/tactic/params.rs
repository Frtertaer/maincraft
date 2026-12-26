//! Числа тактики: запасы, пороги и веса в оценке позиций. Их подобрало обучение на JS
//! (`scripts/bench/warden-train.mjs`); в каких границах оно ищет, знает только оно.

macro_rules! params {
    ($($(#[$doc:meta])* $field:ident = $name:literal, $default:literal, $trained:literal;)*) => {
        #[derive(Debug, Clone, Copy, PartialEq)]
        pub struct Params {
            $($(#[$doc])* pub $field: f64,)*
        }

        impl Params {
            /// Имена в файле весов, по порядку полей.
            pub const NAMES: &'static [&'static str] = &[$($name),*];

            /// Обученные значения — те же, что в `modules/warden-killer/weights/warden-tactics.json` (сверяет тест).
            pub const TRAINED: Self = Self { $($field: $trained,)* };

            /// Значения в порядке [`Params::NAMES`].
            pub fn values_mut(&mut self) -> impl Iterator<Item = &mut f64> {
                [$(&mut self.$field),*].into_iter()
            }
        }

        impl Default for Params {
            /// Значения до обучения.
            fn default() -> Self {
                Self { $($field: $default,)* }
            }
        }
    };
}

params! {
    // поле, имя, до обучения, после
    /// Запас к дальности Sonic Boom по горизонтали.
    margin_h = "marginH", 1.0, 0.386;
    /// И по вертикали.
    margin_v = "marginV", 1.0, 0.373;
    /// Ближе этого к Вардену бот подкрадывается.
    stealth_radius = "stealthRadius", 19.0, 19.537;
    /// Веса оценки позиции: путь, постройка, шум рядом с Варденом (и его радиус), близость к Вардену, вид позиции.
    w_travel = "wTravel", 1.0, 1.066;
    w_prep = "wPrep", 1.0, 0.833;
    w_noise = "wNoise", 300.0, 238.85;
    noise_radius = "noiseRadius", 20.0, 19.81;
    w_near = "wNear", 60.0, 103.192;
    w_pillar = "wPillar", 0.0, 138.351;
    w_tunnel = "wTunnel", 0.0, 44.686;
    w_spot = "wSpot", 0.0, -94.681;
    /// К какому тику позиция должна быть готова; он же — сколько тиков без шума Варден ещё не закопается.
    deadline = "deadline", 1000.0, 1023.0;
    /// Варден ближе этого к месту работ — отвлечь снежком, но не чаще, чем раз в `distract_gap` тиков.
    distract_radius = "distractRadius", 18.0, 20.105;
    distract_gap = "distractGap", 140.0, 139.0;
    /// Пороги здоровья и сытости, с которых бот лечится и ест.
    heal_at = "healAt", 10.0, 8.0;
    eat_food_below = "eatFoodBelow", 16.0, 18.0;
    /// Сколько тиков без выстрела ждать, прежде чем подманивать; на сколько блоков от позиции отходить.
    lure_delay = "lureDelay", 40.0, 29.0;
    lure_max_dist = "lureMaxDist", 26.0, 22.241;
    /// Тиков между подзывами.
    call_gap = "callGap", 60.0, 54.0;
    /// С каким запасом тиков идти к далёкому Вардену, чтобы он не закопался.
    trip_margin = "tripMargin", 200.0, 72.223;
    /// Доля упреждения.
    aim_lead = "aimLead", 1.0, 0.824;
    /// Тиков натяжки лука.
    draw_ticks = "drawTicks", 20.0, 20.0;
    /// Из четырёх отклонённых траекторий столько должны попасть.
    min_robust = "minRobust", 3.0, 3.0;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trained_values_match_the_weights_file() {
        let file = include_str!("../../../../../modules/warden-killer/weights/warden-tactics.json");
        let file: serde_json::Value = serde_json::from_str(file).expect("JSON");
        let weights = file["params"].as_object().expect("params");
        assert_eq!(weights.len(), Params::NAMES.len());
        let mut trained = Params::TRAINED;
        for (name, value) in Params::NAMES.iter().zip(trained.values_mut()) {
            assert_eq!(weights[*name].as_f64(), Some(*value), "{name}");
        }
    }
}
