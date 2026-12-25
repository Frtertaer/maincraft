//! Действия фильтра, ядро категорий и профили площадок (порт `policy.js`).
//!
//! Строгость: allow < mask < hold < drop_text, флаги складываются. Профиль площадки, мультистрим и переопределения
//! владельца только ужесточают ядро: итог по каждой категории — самое строгое из всех источников.

use crate::category::Category;
use crate::check::Hit;
use crate::render::Span;
use indexmap::IndexSet;
use serde_json::{Map, Value};

/// Что сделать с текстом, по возрастанию строгости.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub enum Action {
    /// Показать и озвучить.
    #[default]
    Allow,
    /// Плохие места — звёздочками, остальное идёт.
    Mask,
    /// Ждёт модератора; не дождался — в эфир не идёт.
    Hold,
    /// Не показывать и не озвучивать; донат, имя и воздействие остаются.
    DropText,
}

impl Action {
    pub const fn id(self) -> &'static str {
        match self {
            Action::Allow => "allow",
            Action::Mask => "mask",
            Action::Hold => "hold",
            Action::DropText => "drop_text",
        }
    }
}

/// Действие с флагами.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Spec {
    pub action: Action,
    /// Уведомить модератора.
    pub notify: bool,
    /// Воздействие в игре не запускается.
    pub no_event: bool,
    /// Донатер — в стоп-лист.
    pub block_donor: bool,
    /// С какого повтора донатер попадает в стоп-лист.
    pub repeat_block: Option<u32>,
}

impl Spec {
    const fn new(action: Action) -> Self {
        Self {
            action,
            notify: false,
            no_event: false,
            block_donor: false,
            repeat_block: None,
        }
    }

    const fn notify(mut self) -> Self {
        self.notify = true;
        self
    }

    const fn no_event(mut self) -> Self {
        self.no_event = true;
        self
    }

    const fn repeat_block(mut self, times: u32) -> Self {
        self.repeat_block = Some(times);
        self
    }

    /// Самое строгое из двух; `repeat_block` — меньшее (раньше в стоп-лист).
    pub fn stricter(self, other: Self) -> Self {
        Self {
            action: self.action.max(other.action),
            notify: self.notify || other.notify,
            no_event: self.no_event || other.no_event,
            block_donor: self.block_donor || other.block_donor,
            repeat_block: self
                .repeat_block
                .into_iter()
                .chain(other.repeat_block)
                .min(),
        }
    }

    /// «drop_text», «drop_text_notify», «block_donor», «mask»… и сочетания через «+». None — строка не разобрана.
    pub fn parse(s: &str) -> Option<Self> {
        let s = s.to_lowercase();
        let mut parts = s
            .split('+')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .peekable();
        parts.peek()?;
        parts.try_fold(Self::default(), |spec, p| {
            let add = match p {
                "allow" => Self::new(Action::Allow),
                "mask" => Self::new(Action::Mask),
                "hold" => Self::new(Action::Hold),
                "drop_text" => Self::new(Action::DropText),
                "drop_text_notify" => Self::new(Action::DropText).notify(),
                "drop_text_no_event" => Self::new(Action::DropText).no_event(),
                "block_donor" => Self {
                    block_donor: true,
                    ..Self::new(Action::DropText)
                },
                "notify" => Self::default().notify(),
                "no_event" => Self::default().no_event(),
                _ => return None,
            };
            Some(spec.stricter(add))
        })
    }

    /// Запись для сводки: «drop_text+notify+block@2».
    pub fn describe(&self) -> String {
        let mut out = self.action.id().to_string();
        for (on, name) in [
            (self.notify, "+notify"),
            (self.no_event, "+no_event"),
            (self.block_donor, "+block_donor"),
        ] {
            if on {
                out.push_str(name);
            }
        }
        if let Some(n) = self.repeat_block {
            out.push_str(&format!("+block@{n}"));
        }
        out
    }
}

/// Ядро для всех площадок — таблица из спецификации владельца.
const fn core(cat: Category) -> Spec {
    use Action::{Allow, DropText, Hold, Mask};
    match cat {
        Category::Hate => Spec::new(DropText).repeat_block(2),
        Category::Harassment
        | Category::Sexual
        | Category::Pii
        | Category::Gambling
        | Category::ScamSpam
        | Category::Banned => Spec::new(DropText),
        Category::SelfHarm | Category::ViolenceThreat => Spec::new(DropText).notify(),
        Category::RealWorldDare => Spec::new(DropText).no_event(),
        Category::Links | Category::OtherPlatforms | Category::Profanity => Spec::new(Mask),
        Category::Impersonation => Spec::new(Hold),
        Category::VpnAds => Spec::new(Allow),
    }
}

/// Площадка: что добавить к ядру.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Platform {
    Twitch,
    Youtube,
    Kick,
    Vk,
}

impl Platform {
    pub const ALL: [Platform; 4] = [
        Platform::Twitch,
        Platform::Youtube,
        Platform::Kick,
        Platform::Vk,
    ];

    pub const fn id(self) -> &'static str {
        match self {
            Platform::Twitch => "twitch",
            Platform::Youtube => "youtube",
            Platform::Kick => "kick",
            Platform::Vk => "vk",
        }
    }

    pub fn parse(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.id() == id)
    }

    const fn extra(self, cat: Category) -> Option<Spec> {
        use Action::DropText;
        match (self, cat) {
            (Platform::Twitch, Category::RealWorldDare) => {
                Some(Spec::new(DropText).no_event().notify())
            }
            (Platform::Twitch, Category::OtherPlatforms)
            | (Platform::Youtube, Category::Links)
            | (Platform::Vk, Category::VpnAds) => Some(Spec::new(DropText)),
            (Platform::Twitch | Platform::Youtube | Platform::Vk, Category::Gambling)
            | (Platform::Youtube, Category::ScamSpam) => Some(Spec::new(DropText).repeat_block(2)),
            _ => None,
        }
    }

    /// Kick требует помечать реалистичный ИИ-контент.
    const fn needs_ai_label(self) -> bool {
        matches!(self, Platform::Kick)
    }
}

/// «links=drop_text,profanity=drop_text+notify» → пары; ошибка — понятным текстом.
pub fn parse_overrides(raw: &str) -> Result<Vec<(Category, Spec)>, String> {
    let mut out: Vec<(Category, Spec)> = Vec::new();
    for part in raw.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        let pair = part
            .split_once('=')
            .map(|(k, v)| (k.trim_end(), v.trim_start()));
        let allowed = |s: &str, more: &str| {
            !s.is_empty()
                && s.chars()
                    .all(|c| c.is_ascii_lowercase() || c == '_' || more.contains(c))
        };
        let (cat, action) = pair
            .filter(|(k, v)| allowed(k, "") && allowed(v, "+"))
            .and_then(|(k, v)| Some((Category::parse(k)?, v)))
            .ok_or_else(|| format!("неизвестная категория в «{part}»"))?;
        let spec = Spec::parse(action).ok_or_else(|| format!("неизвестное действие в «{part}»"))?;
        match out.iter_mut().find(|(c, _)| *c == cat) {
            Some(old) => old.1 = spec,
            None => out.push((cat, spec)),
        }
    }
    Ok(out)
}

/// Настройки, из которых собирается таблица.
#[derive(Debug, Clone)]
pub struct PolicyOptions {
    /// Включённые площадки (несколько — мультистрим).
    pub platforms: Vec<Platform>,
    /// Канал с меткой 18+: мат без оскорблений разрешён.
    pub adult: bool,
    pub overrides: Vec<(Category, Spec)>,
    /// Порог уверенности, 0.5…0.99.
    pub min_confidence: f64,
}

impl Default for PolicyOptions {
    fn default() -> Self {
        Self {
            platforms: Vec::new(),
            adult: false,
            overrides: Vec::new(),
            min_confidence: 0.7,
        }
    }
}

/// Действующая таблица.
#[derive(Debug, Clone)]
pub struct Policy {
    pub platforms: Vec<Platform>,
    pub adult: bool,
    pub min_confidence: f64,
    table: Vec<Spec>,
}

impl Policy {
    pub fn new(o: &PolicyOptions) -> Result<Self, String> {
        if !(0.5..=0.99).contains(&o.min_confidence) {
            return Err("порог уверенности — от 0.5 до 0.99".into());
        }
        let platforms: Vec<Platform> = IndexSet::<Platform>::from_iter(o.platforms.iter().copied())
            .into_iter()
            .collect();
        let spec = |cat: Category| {
            let mut spec = core(cat);
            if cat == Category::Profanity && o.adult {
                spec.action = Action::Allow;
            }
            let profiles = platforms.iter().filter_map(|p| p.extra(cat));
            let owner = o
                .overrides
                .iter()
                .filter(|(c, _)| *c == cat)
                .map(|(_, s)| *s);
            profiles.chain(owner).fold(spec, Spec::stricter)
        };
        Ok(Self {
            table: Category::ALL.iter().copied().map(spec).collect(),
            platforms,
            adult: o.adult,
            min_confidence: o.min_confidence,
        })
    }

    pub fn spec(&self, cat: Category) -> Spec {
        self.table[cat as usize]
    }

    /// Нарушение ли это при таких настройках (VPN вне VK и мат на 18+ — нет).
    pub fn forbids(&self, cat: Category) -> bool {
        self.spec(cat).action != Action::Allow
    }

    /// Пометка «ИИ» на оверлее: хотя бы одна площадка её требует.
    pub fn needs_ai_label(&self) -> bool {
        self.platforms.iter().any(|p| p.needs_ai_label())
    }

    /// `labels` для welcome и сводки: `{"ai": true}` или `{}`.
    pub fn labels(&self) -> Value {
        let mut out = Map::new();
        if self.needs_ai_label() {
            out.insert("ai".into(), true.into());
        }
        Value::Object(out)
    }

    /// Таблица для сводки: категория → запись действия.
    pub fn describe(&self) -> Value {
        Category::ALL
            .iter()
            .map(|c| (c.id().to_string(), Value::from(self.spec(*c).describe())))
            .collect::<Map<_, _>>()
            .into()
    }
}

/// Решение по попаданиям.
#[derive(Debug, Clone, Default)]
pub struct Decision {
    pub spec: Spec,
    pub categories: Vec<Category>,
    /// Места под маску.
    pub masks: Vec<Span>,
    /// Есть мягкие попадания, а жёсткие текст не убрали: спросить классификатор или модератора.
    pub review: bool,
    /// Категории, за которые считаются повторы.
    pub strikes: Vec<Category>,
}

/// Жёсткие попадания (уверенность не ниже порога) дают действие сразу, мягкие — повод спросить.
pub fn decide(hits: &[Hit], policy: &Policy) -> Decision {
    let (hard, soft): (Vec<&Hit>, Vec<&Hit>) =
        hits.iter().partition(|h| h.conf >= policy.min_confidence);
    let mut spec = Spec::default();
    let mut categories = IndexSet::new();
    for h in &hard {
        let s = policy.spec(h.cat);
        if s.action == Action::Allow && !s.notify && !s.no_event && !s.block_donor {
            continue; // категория разрешена
        }
        spec = spec.stricter(s);
        categories.insert(h.cat);
    }
    // маска нужна, только если итог — mask: места категорий с действием mask (мат, ссылки)
    let masked =
        |h: &&&Hit| spec.action == Action::Mask && policy.spec(h.cat).action == Action::Mask;
    Decision {
        spec,
        masks: hard.iter().filter(masked).filter_map(|h| h.span).collect(),
        review: spec.action < Action::DropText && soft.iter().any(|h| policy.forbids(h.cat)),
        strikes: categories
            .iter()
            .copied()
            .filter(|c| policy.spec(*c).action == Action::DropText)
            .collect(),
        categories: categories.into_iter().collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_and_overrides_only_tighten_the_core() {
        let weak = parse_overrides("hate=allow, links = hold").unwrap();
        let p = Policy::new(&PolicyOptions {
            platforms: vec![Platform::Vk, Platform::Twitch, Platform::Vk],
            overrides: weak,
            ..PolicyOptions::default()
        })
        .unwrap();
        assert_eq!(p.spec(Category::Hate).describe(), "drop_text+block@2");
        assert_eq!(p.spec(Category::Links).describe(), "hold");
        assert_eq!(p.spec(Category::VpnAds).describe(), "drop_text");
        assert_eq!(
            p.spec(Category::RealWorldDare).describe(),
            "drop_text+notify+no_event"
        );
        assert_eq!(p.platforms, [Platform::Vk, Platform::Twitch]);
    }

    #[test]
    fn bad_settings_are_explained() {
        assert!(parse_overrides("dragons=mask")
            .unwrap_err()
            .contains("неизвестная категория в «dragons=mask»"));
        assert!(parse_overrides("links=burn")
            .unwrap_err()
            .contains("неизвестное действие в «links=burn»"));
        let bad = PolicyOptions {
            min_confidence: 1.0,
            ..PolicyOptions::default()
        };
        assert!(Policy::new(&bad).is_err());
    }
}
