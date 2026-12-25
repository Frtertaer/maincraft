//! Категории нарушений. Порядок и id — как в rules.js; названия для модератора лежат в rules.json.

use crate::rules::rules;

macro_rules! categories {
    ($($name:ident = $id:literal),+ $(,)?) => {
        /// Категория нарушения.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum Category { $($name),+ }

        impl Category {
            pub const ALL: &'static [Category] = &[$(Category::$name),+];

            pub const fn id(self) -> &'static str {
                match self { $(Category::$name => $id),+ }
            }

            pub fn parse(id: &str) -> Option<Self> {
                match id { $($id => Some(Category::$name),)+ _ => None }
            }
        }
    };
}

categories! {
    Hate = "hate",
    Harassment = "harassment",
    Sexual = "sexual",
    SelfHarm = "self_harm",
    ViolenceThreat = "violence_threat",
    Pii = "pii",
    Links = "links",
    Gambling = "gambling",
    ScamSpam = "scam_spam",
    OtherPlatforms = "other_platforms",
    RealWorldDare = "real_world_dare",
    Impersonation = "impersonation",
    Profanity = "profanity",
    VpnAds = "vpn_ads",
    Banned = "banned",
}

impl Category {
    /// Название для модератора: «личные данные», «ссылка».
    pub fn title(self) -> &'static str {
        &rules().titles[self as usize]
    }
}

impl serde::Serialize for Category {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.id())
    }
}
