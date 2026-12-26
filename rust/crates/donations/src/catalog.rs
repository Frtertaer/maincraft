//! Каталог воздействий зрителей (порт `modules/chaos-director/src/catalog.js`, без голосования).
//!
//! Ни одно воздействие не наносит урон само: опасность создают мобы и обстановка, которые бот может переиграть.

use maincraft_bridge::json::to_js_string;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Effect {
    Taunt,
    MenaceSurge,
    InventoryCurse,
    BossMutation,
    WardenLure,
    Nemesis,
}

/// Воздействие: цена, опасность, сроки и тексты.
#[derive(Debug)]
pub struct Spec {
    pub title: &'static str,
    /// Базовая цена, ₽; текущая растёт со спросом (limiter).
    pub price: f64,
    /// 0 нет, 1 низкая (паника), 2 средняя, 3 высокая (может убить, если наложить).
    pub danger: u8,
    /// Базовый кулдаун, с.
    pub cooldown: f64,
    /// За сколько секунд предупреждать.
    pub telegraph: f64,
    /// Сколько длится, с; 0 — мгновенное.
    pub duration: f64,
    /// Текст предупреждения с полями в фигурных скобках.
    pub warning: &'static str,
}

impl Effect {
    pub const ALL: [Effect; 6] = [
        Effect::Taunt,
        Effect::MenaceSurge,
        Effect::InventoryCurse,
        Effect::BossMutation,
        Effect::WardenLure,
        Effect::Nemesis,
    ];

    pub const fn id(self) -> &'static str {
        match self {
            Effect::Taunt => "taunt",
            Effect::MenaceSurge => "menace_surge",
            Effect::InventoryCurse => "inventory_curse",
            Effect::BossMutation => "boss_mutation",
            Effect::WardenLure => "warden_lure",
            Effect::Nemesis => "nemesis",
        }
    }

    pub const fn spec(self) -> &'static Spec {
        match self {
            Effect::Taunt => &Spec {
                title: "Насмешка",
                price: 50.0,
                danger: 0,
                cooldown: 2.0,
                telegraph: 0.0,
                duration: 0.0,
                warning: "",
            },
            Effect::MenaceSurge => &Spec {
                title: "Всплеск угрозы",
                price: 150.0,
                danger: 1,
                cooldown: 20.0,
                telegraph: 2.0,
                duration: 0.0,
                warning: "{donor} будит Директора…",
            },
            Effect::InventoryCurse => &Spec {
                title: "Проклятие инвентаря",
                price: 250.0,
                danger: 2,
                cooldown: 60.0,
                telegraph: 3.0,
                duration: 45.0,
                warning: "{donor} шепчет проклятие над рюкзаком…",
            },
            Effect::BossMutation => &Spec {
                title: "Мутация босса",
                price: 300.0,
                danger: 2,
                cooldown: 45.0,
                telegraph: 3.0,
                duration: 90.0,
                warning: "{donor} вливает в босса что-то странное…",
            },
            Effect::WardenLure => &Spec {
                title: "Приманка для Вардена",
                price: 350.0,
                danger: 3,
                cooldown: 45.0,
                telegraph: 5.0,
                duration: 0.0,
                warning: "{donor} бросает что-то звонкое в темноту…",
            },
            Effect::Nemesis => &Spec {
                title: "Немезида",
                price: 500.0,
                danger: 3,
                cooldown: 40.0,
                telegraph: 6.0,
                duration: 0.0,
                warning: "{donor} призывает немезиду «{name}»…",
            },
        }
    }
}

macro_rules! words {
    ($(#[$doc:meta])* $name:ident { $($variant:ident = $id:literal, $title:literal;)+ }) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum $name { $($variant),+ }

        impl $name {
            pub const ALL: &[$name] = &[$($name::$variant),+];

            pub const fn id(self) -> &'static str {
                match self { $($name::$variant => $id),+ }
            }

            pub const fn title(self) -> &'static str {
                match self { $($name::$variant => $title),+ }
            }
        }
    };
}

words!(/// Черта немезиды.
Trait {
    Aggression = "aggression", "агрессия";
    Cunning = "cunning", "хитрость";
    Sadism = "sadism", "садизм";
    Vengefulness = "vengefulness", "мстительность";
    Cowardice = "cowardice", "трусость";
    Thrill = "thrill", "азарт";
    Teamwork = "teamwork", "стая";
    Curiosity = "curiosity", "любопытство";
});

words!(/// Характер, который мутация даёт боссу.
Archetype {
    Berserker = "berserker", "Берсерк";
    Stalker = "stalker", "Сталкер";
    FoodHunter = "food_hunter", "Охотник за едой";
});

words!(/// Что делает проклятие с инвентарём.
Curse {
    RottenFood = "rotten_food", "еда сгнила";
    ShuffleHotbar = "shuffle_hotbar", "хотбар перепутан";
});

impl Trait {
    /// Какой моб становится немезидой с этой чертой.
    pub const fn kinds(self) -> &'static [&'static str] {
        match self {
            Trait::Aggression => &["vindicator", "zombie", "husk"],
            Trait::Cunning => &["spider", "enderman", "creeper"],
            Trait::Sadism => &["witch", "skeleton", "pillager"],
            Trait::Vengefulness => &["enderman", "vindicator"],
            Trait::Cowardice => &["skeleton", "witch"],
            Trait::Thrill => &["creeper", "spider"],
            Trait::Teamwork => &["pillager", "zombie"],
            Trait::Curiosity => &["spider", "enderman"],
        }
    }
}

/// Подставить `{поля}` в текст; неизвестное поле остаётся как есть.
pub fn fill(text: &str, field: impl Fn(&str) -> Option<Value>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, tail)) = rest.split_once('{') {
        out.push_str(before);
        let word = tail
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .unwrap_or(tail.len());
        let closed = word > 0 && tail[word..].starts_with('}');
        match closed.then(|| field(&tail[..word])).flatten() {
            Some(v) => {
                out.push_str(&to_js_string(&v));
                rest = &tail[word + 1..];
            }
            None => {
                out.push('{');
                rest = tail;
            }
        }
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dangerous_effects_warn_and_texts_are_filled() {
        for e in Effect::ALL {
            let s = e.spec();
            assert!(s.danger < 2 || s.telegraph >= 3.0, "{}", s.title);
        }
        let field = |k: &str| match k {
            "donor" => Some(Value::from("A")),
            "n" => Some(Value::from(7.0)),
            _ => None,
        };
        assert_eq!(
            fill("{donor} — {n} {x} {} {donor", field),
            "A — 7 {x} {} {donor"
        );
    }
}
