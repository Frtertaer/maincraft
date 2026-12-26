//! Модератор текстов зрителей: конвейер целиком (порт `modules/moderation/src/moderator.js`).
//!
//! правила → решение → классификатор (если включён) → задержка для озвучки или ожидание модератора → эфир; журнал
//! каждого решения с причиной.
//!
//! - drop_text: текст не идёт в эфир; донат, имя и воздействие остаются (`no_event` — воздействие не запускается).
//! - hold: текст ждёт модератора; не дождался — не идёт в эфир (expired).
//! - allow и mask: текст ждёт задержку для озвучки от прихода; модератор может снять его ([`Moderator::remove`]) или
//!   выпустить сразу ([`Moderator::approve`]). Задержка 0 — выходит сразу.
//! - Классификатор включён: проверяется каждый текст, который правила не убрали; ошибка, таймаут, ответ не по
//!   формату — [`OnError`]: без проверки текст в эфир не идёт.
//! - Стоп-лист: повторы (ненависть — со второго раза, любые drop_text — с третьего), ручная блокировка.
//! - Лимит текстов донатера и «рейд» — один и тот же текст от разных донатеров.
//!
//! Сырой текст хранится только в очереди, пока ждёт решения, и показывается только модератору ([`Moderator::queue`]).
//! В журнале — текст, ушедший в эфир, как ушёл; для убранного правилами — вид с категориями вместо найденных мест;
//! для убранного классификатором или модератором, истёкшего и непроверенного — без текста.
//!
//! Здесь только состояние: времени и сети модуль не касается. Время передаёт вызывающий, а всё, что должно случиться
//! снаружи (показать, записать, спросить классификатор), складывается в [`Moderator::take_events`] по порядку.

use crate::category::Category;
use crate::check::{fold_names, name_key, scan, Banwords, Hit, Scan};
use crate::classifier::Classification;
use crate::policy::{decide, Action, Decision, Policy, PolicyOptions, Spec};
use crate::render::{redact, render, Rendered};
use crate::rules::rules;
use crate::text::{head, sanitize_name};
use crate::uni;
use indexmap::IndexMap;
use maincraft_bridge::json::{num, to_number};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{HashSet, VecDeque};

/// Время и промежутки — миллисекунды.
pub type Millis = i64;

/// Что делать с текстом, который классификатор не проверил.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OnError {
    #[default]
    Hold,
    DropText,
}

impl OnError {
    pub const fn id(self) -> &'static str {
        match self {
            OnError::Hold => "hold",
            OnError::DropText => "drop_text",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        [OnError::Hold, OnError::DropText]
            .into_iter()
            .find(|x| x.id() == s)
    }
}

/// Пороги и сроки.
#[derive(Debug, Clone)]
pub struct Params {
    pub tts_delay: Millis,
    pub hold_ttl: Millis,
    pub classify_timeout: Millis,
    /// Уверенность классификатора, с которой его сомнение решает модератор.
    pub uncertain: f64,
    pub journal_size: usize,
    pub max_pending: usize,
    pub donor_texts_per_min: usize,
    /// После скольких убранных текстов донатер попадает в стоп-лист; 0 — никогда.
    pub strikes_to_block: u32,
    pub raid_repeats: usize,
    pub raid_window: Millis,
    pub raid_min_len: usize,
    pub max_len: usize,
    pub max_input: usize,
    pub on_error: OnError,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            tts_delay: 20_000,
            hold_ttl: 300_000,
            classify_timeout: 10_000,
            uncertain: 0.4,
            journal_size: 500,
            max_pending: 200,
            donor_texts_per_min: 3,
            strikes_to_block: 3,
            raid_repeats: 3,
            raid_window: 300_000,
            raid_min_len: 12,
            max_len: 200,
            max_input: 600,
            on_error: OnError::Hold,
        }
    }
}

/// Состояние текста.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Текста нет.
    None,
    /// Ждёт классификатора.
    Classifying,
    /// Ждёт модератора.
    Held,
    /// Ждёт задержки для озвучки.
    Delayed,
    /// В эфире.
    Released,
    /// В эфир не пошёл: правила или классификатор, модератор, истёк.
    Dropped,
    Removed,
    Expired,
}

/// Кто решил, что текста не будет: само решение фильтра или его состояние.
pub const AUTO: &str = "auto";

/// Текст зрителя на входе.
#[derive(Debug, Clone, Default)]
pub struct Submission<'a, M> {
    pub id: &'a str,
    pub text: &'a str,
    pub donor: Option<&'a str>,
    pub source: Option<&'a str>,
    pub kind: &'a str,
    /// Данные хоста: вернутся в событиях об этом тексте.
    pub meta: M,
}

/// Что с текстом сейчас.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub id: String,
    pub state: State,
    #[serde(serialize_with = "action_id")]
    pub action: Option<Action>,
    pub categories: Vec<Category>,
    pub notify: bool,
    /// Воздействие доната не запускать.
    pub no_event: bool,
    /// Текст для экрана и для озвучки — только у вышедшего в эфир.
    pub text: Option<String>,
    pub say: Option<String>,
    /// Вид после правил и классификатора у разрешённого машиной (delayed, released): из него хост берёт команду и её
    /// аргументы для игры; на оверлей и в озвучку он идёт только с release.
    pub checked: Option<String>,
    pub reason: Option<String>,
}

fn action_id<S: serde::Serializer>(a: &Option<Action>, s: S) -> Result<S::Ok, S::Error> {
    a.map(Action::id).serialize(s)
}

/// Что записал классификатор.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Checked {
    Answer {
        category: &'static str,
        confidence: f64,
        ms: i64,
        cached: bool,
    },
    Failed {
        error: String,
    },
}

/// Ответ классификатора хосту.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub class: Classification,
    pub ms: i64,
    pub cached: bool,
}

/// Запись журнала решений: без сырого текста.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct JournalEntry {
    pub seq: u64,
    pub at: Millis,
    pub id: String,
    pub kind: String,
    pub source: Option<String>,
    pub donor: Option<String>,
    pub state: &'static str,
    pub action: Option<&'static str>,
    pub categories: Vec<Category>,
    pub rules: Vec<String>,
    pub reason: Option<String>,
    pub classifier: Option<Checked>,
    pub by: String,
    pub text: Option<String>,
}

/// Донатер в стоп-листе.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Blocked {
    pub key: String,
    pub name: Option<String>,
    pub at: Millis,
    pub by: String,
    pub reason: Option<String>,
}

impl Blocked {
    /// Запись из файла стоп-листа: у правленой руками обязателен только ключ.
    pub fn read(v: &Value) -> Option<Self> {
        let text = |name: &str| v[name].as_str().map(str::to_string);
        let at = to_number(&v["at"]);
        Some(Self {
            key: text("key").filter(|key| !key.is_empty())?,
            name: text("name"),
            at: if at.is_finite() { at as Millis } else { 0 },
            by: text("by").unwrap_or_else(|| "file".into()),
            reason: text("reason"),
        })
    }
}

/// Откуда текст: общее у всех событий о нём.
#[derive(Debug, Clone, PartialEq)]
pub struct Origin<M> {
    pub id: String,
    pub kind: String,
    pub source: Option<String>,
    pub meta: M,
}

/// Повод уведомить модератора.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// Текст ждёт решения.
    Held,
    /// Категория, о которой стример должен знать (угроза, самоповреждение).
    Notify,
}

/// Что должно случиться снаружи.
#[derive(Debug, Clone, PartialEq)]
pub enum Event<M> {
    /// Спросить классификатор; ответ — [`Moderator::classified`] с тем же номером.
    Classify {
        ticket: u64,
        text: String,
    },
    /// Классификатор ответил (или вместо него решил человек, или вышло время): хост решает судьбу воздействия.
    Verdict {
        origin: Origin<M>,
        verdict: Verdict,
    },
    /// Текст выходит в эфир позже ответа `submit`.
    Release {
        origin: Origin<M>,
        text: String,
        say: String,
        by: String,
    },
    /// Текст в эфир не пойдёт (решено позже ответа `submit`).
    Final {
        origin: Origin<M>,
        state: State,
        reason: Option<String>,
    },
    Notice {
        origin: Origin<M>,
        why: Why,
        state: State,
        reason: Option<String>,
        categories: Vec<Category>,
    },
    Journal(JournalEntry),
    /// Стоп-лист изменился.
    Blocklist(Vec<Blocked>),
}

/// Действие модератора не выполнено.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    NotFound,
    /// После масок от текста ничего не осталось.
    NothingLeft,
    NoDonor,
}

impl Refusal {
    pub const fn id(self) -> &'static str {
        match self {
            Refusal::NotFound => "not_found",
            Refusal::NothingLeft => "nothing_left",
            Refusal::NoDonor => "no_donor",
        }
    }
}

/// Кого блокировать: по имени или по тексту в очереди.
#[derive(Debug, Clone, Copy)]
pub enum Target<'a> {
    Donor(&'a str),
    Text(&'a str),
}

/// Текст, который ждёт.
#[derive(Debug, Clone)]
struct Item<M> {
    origin: Origin<M>,
    donor: Option<String>,
    donor_key: String,
    raw: String,
    at: Millis,
    hits: Vec<Hit>,
    /// None — правила этот текст не смотрели (стоп-лист, лимит донатера).
    decision: Option<Decision>,
    state: State,
    reason: Option<String>,
    checked: Option<Checked>,
    out: Option<Rendered>,
    by: String,
    /// Свёрнутый текст: один и тот же у разных написаний.
    text_key: String,
    /// Когда выйдет, истечёт или перестанет ждать классификатора — смотря по состоянию.
    due: Millis,
    /// Номер вопроса классификатору.
    ticket: u64,
}

impl<M> Item<M> {
    fn spec(&self) -> Spec {
        self.decision.as_ref().map(|d| d.spec).unwrap_or_default()
    }

    fn categories(&self) -> &[Category] {
        self.decision.as_ref().map_or(&[], |d| &d.categories)
    }

    /// Вид для эфира.
    fn render(&self, max_len: usize) -> Rendered {
        render(
            &self.raw,
            self.decision.as_ref().map_or(&[], |d| &d.masks),
            max_len,
        )
    }
}

#[derive(Debug, Clone, Default)]
struct Strikes {
    total: u32,
    by_category: IndexMap<Category, u32>,
}

/// Map, помнящий порядок обращений: сверх `limit` забывает самое старое.
#[derive(Debug)]
struct Recent<V> {
    map: IndexMap<String, V>,
    limit: usize,
}

impl<V> Recent<V> {
    fn new(limit: usize) -> Self {
        Self {
            map: IndexMap::new(),
            limit,
        }
    }

    fn take(&mut self, key: &str) -> Option<V> {
        self.map.shift_remove(key)
    }

    fn put(&mut self, key: &str, value: V) {
        self.map.shift_remove(key);
        self.map.insert(key.to_string(), value);
        if self.map.len() > self.limit {
            self.map.shift_remove_index(0);
        }
    }
}

struct Raid {
    at: Millis,
    donors: HashSet<String>,
}

/// Счётчики.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub texts: u64,
    pub none: u64,
    pub released: u64,
    pub dropped: u64,
    pub held: u64,
    pub removed: u64,
    pub expired: u64,
    pub approved: u64,
    pub delayed: u64,
    pub classified: u64,
    pub classifier_errors: u64,
    pub notices: u64,
    pub blocked_donors: u64,
    pub names: u64,
    pub names_hidden: u64,
    pub by_category: IndexMap<Category, u64>,
}

/// Настройки модератора.
#[derive(Debug, Clone, Default)]
pub struct ModeratorOptions {
    pub policy: PolicyOptions,
    /// Классификатор включён: на каждый нужный текст будет [`Event::Classify`].
    pub classifier: bool,
    /// Имена стримера, бота, модераторов: их не взять донатеру.
    pub protected_names: Vec<String>,
    /// Стоп-слова владельца.
    pub banwords: Vec<String>,
    pub params: Params,
    /// Стоп-лист при старте.
    pub blocked: Vec<Blocked>,
}

const LRU: usize = 5000;
const FIRST_PERSON: [&str; 5] = ["я", "это", "am", "im", "is"];

pub struct Moderator<M> {
    p: Params,
    policy: Policy,
    classifier: bool,
    names: Vec<String>,
    name_keys: Vec<String>,
    banwords: Banwords,
    items: IndexMap<String, Item<M>>,
    blocked: IndexMap<String, Blocked>,
    strikes: Recent<Strikes>,
    /// Донатер → моменты текстов за минуту.
    rate: Recent<Vec<Millis>>,
    /// Свёрнутый текст → кто его присылал.
    raids: Recent<Raid>,
    /// Свёрнутые тексты, которые классификатор уже назвал чистыми.
    clean: Recent<()>,
    log: VecDeque<JournalEntry>,
    seq: u64,
    anonymous: u64,
    tickets: u64,
    events: Vec<Event<M>>,
    pub stats: Stats,
}

impl<M: Clone> Moderator<M> {
    pub fn new(o: ModeratorOptions) -> Result<Self, String> {
        crate::check::warm_up();
        let mut name_keys: Vec<String> = Vec::new();
        for key in o
            .protected_names
            .iter()
            .map(|n| name_key(n))
            .filter(|k| k.chars().count() >= 3)
        {
            if !name_keys.contains(&key) {
                name_keys.push(key);
            }
        }
        Ok(Self {
            policy: Policy::new(&o.policy)?,
            classifier: o.classifier,
            names: fold_names(&o.protected_names),
            name_keys,
            banwords: Banwords::compile(&o.banwords)?,
            items: IndexMap::new(),
            blocked: o
                .blocked
                .into_iter()
                .filter(|b| !b.key.is_empty())
                .map(|b| (b.key.clone(), b))
                .collect(),
            strikes: Recent::new(LRU),
            rate: Recent::new(LRU),
            raids: Recent::new(2000),
            clean: Recent::new(500),
            log: VecDeque::new(),
            seq: 0,
            anonymous: 0,
            tickets: 0,
            events: Vec::new(),
            stats: Stats::default(),
            p: o.params,
        })
    }

    pub fn policy(&self) -> &Policy {
        &self.policy
    }

    /// Всё, что должно случиться снаружи с прошлого вызова, по порядку.
    pub fn take_events(&mut self) -> Vec<Event<M>> {
        std::mem::take(&mut self.events)
    }

    fn scan(&self, text: &str) -> Scan {
        scan(text, &self.names, Some(&self.banwords))
    }

    // ------------------------------------------------------------------ имена

    /// Имя зрителя для эфира или None: та же проверка, что у текста, плюс чужие имена (стример, «модератор», площадка)
    /// и стоп-лист. Мягкое попадание имя тоже прячет: имя ждать модератора не может.
    pub fn name(&mut self, raw: &str) -> Option<String> {
        self.stats.names += 1;
        let name = self.allowed_name(raw);
        if name.is_none() {
            self.stats.names_hidden += 1;
        }
        name
    }

    fn allowed_name(&self, raw: &str) -> Option<String> {
        let name = sanitize_name(raw)?;
        let key = name_key(&name);
        if key.is_empty()
            || self.blocked.contains_key(&key)
            || self.blocked.contains_key(&name_key(raw))
        {
            return None;
        }
        let taken = |k: &String| key == *k || (k.chars().count() >= 4 && key.contains(k.as_str()));
        if rules().impersonation_names.contains(&key) || self.name_keys.iter().any(taken) {
            return None;
        }
        // и очищенное имя, и исходное: «vk.cc/abc» после чистки — «vkccabc», а ссылкой было исходное
        (!self.forbidden(&name) && !self.forbidden(head(raw, 64))).then_some(name)
    }

    fn forbidden(&self, text: &str) -> bool {
        self.scan(text)
            .hits
            .iter()
            .any(|h| self.policy.forbids(h.cat))
    }

    /// Имя для журнала, очереди и стоп-листа: то, что можно показать модератору.
    fn safe_name(&self, raw: Option<&str>) -> Option<String> {
        sanitize_name(raw?).filter(|n| !self.forbidden(n))
    }

    // ------------------------------------------------------------------ тексты

    /// Текст зрителя в конвейер. Ответ — что с текстом сейчас; решение, которое придёт позже, — в событиях.
    pub fn submit(&mut self, s: Submission<'_, M>, now: Millis) -> Verdict {
        if let Some(item) = self.items.get(s.id) {
            return verdict(item); // повтор того же id — уже в работе
        }
        let donor_key = s.donor.map(name_key).unwrap_or_default();
        let mut item = Item {
            origin: Origin {
                id: s.id.to_string(),
                kind: s.kind.to_string(),
                source: s.source.map(String::from),
                meta: s.meta,
            },
            donor: s.donor.map(String::from),
            donor_key,
            raw: head(s.text, self.p.max_input).to_string(),
            at: now,
            hits: Vec::new(),
            decision: None,
            state: State::None,
            reason: None,
            checked: None,
            out: None,
            by: AUTO.into(),
            text_key: String::new(),
            due: 0,
            ticket: 0,
        };
        if item.raw.chars().all(uni::is_space) {
            self.stats.none += 1;
            return verdict(&item);
        }
        self.stats.texts += 1;
        let refused = match item.donor_key.as_str() {
            "" => None,
            key if self.blocked.contains_key(key) => Some("blocked_donor"),
            key => (!self.allow_rate(key, now)).then_some("donor_rate"),
        };
        if let Some(reason) = refused {
            return self.close(item, State::Dropped, reason, false, now);
        }

        let found = self.scan(&item.raw);
        item.text_key = found.words.join(" ");
        item.hits = found.hits;
        item.hits.extend(self.impersonation(&found.words));
        item.hits
            .extend(self.raid(&item.text_key, &item.donor_key, now));
        let decision = decide(&item.hits, &self.policy);
        let (action, review, strikes) = (
            decision.spec.action,
            decision.review,
            decision.strikes.clone(),
        );
        self.count(&decision.categories);
        item.decision = Some(decision);
        self.strike(&item, &strikes, now);

        let checked = self.clean.map.contains_key(&item.text_key);
        match action {
            Action::DropText => self.close(item, State::Dropped, "rules", false, now),
            Action::Hold => self.hold(item, "rules", now),
            _ if self.classifier && !checked => self.classify(item, now),
            _ if review && !checked => self.hold(item, "needs_review", now),
            _ => self.schedule(item, false, now),
        }
    }

    /// Текст для мира (насмешка на табличке, имя немезиды): сразу и только по правилам. None — нельзя или нельзя
    /// проверить: мягкое попадание, hold, классификатор этот текст ещё не видел (`checked` — видел весь текст, из
    /// которого взят этот кусок).
    pub fn inline(&self, text: &str, max_len: usize, checked: bool) -> Option<String> {
        let raw = head(text, self.p.max_input);
        let found = self.scan(raw);
        let mut hits = found.hits;
        hits.extend(self.impersonation(&found.words));
        let d = decide(&hits, &self.policy);
        if d.spec.action > Action::Mask || d.review {
            return None;
        }
        if self.classifier && !checked && !self.clean.map.contains_key(&found.words.join(" ")) {
            return None;
        }
        let r = render(raw, &d.masks, max_len);
        (!r.say.is_empty()).then_some(r.text)
    }

    /// Решение не фильтра (антиспам хоста: повтор, донат меньше порога, текст выключен) — тоже в журнал.
    pub fn note(
        &mut self,
        id: &str,
        donor: Option<&str>,
        source: Option<&str>,
        kind: &str,
        reason: &str,
        now: Millis,
    ) {
        self.stats.dropped += 1;
        let donor = self.safe_name(donor);
        self.journal(JournalEntry {
            state: "dropped",
            action: Some(Action::DropText.id()),
            source: source.map(String::from),
            donor,
            reason: Some(reason.to_string()),
            by: "host".into(),
            ..blank_entry(id, kind, now)
        });
    }

    // ------------------------------------------------------------------ попадания от состояния

    /// «я <имя стримера>», «это <имя бота>».
    fn impersonation(&self, words: &[String]) -> Option<Hit> {
        words
            .windows(2)
            .any(|w| FIRST_PERSON.contains(&w[0].as_str()) && self.names.contains(&w[1]))
            .then(|| Hit {
                cat: Category::Impersonation,
                rule: "impersonation.name".into(),
                conf: 0.9,
                span: None,
                via: "names",
            })
    }

    /// Один и тот же текст от нескольких донатеров за окно — рейд ботов.
    fn raid(&mut self, key: &str, donor_key: &str, now: Millis) -> Option<Hit> {
        if key.chars().count() < self.p.raid_min_len {
            return None;
        }
        let fresh = |r: &Raid| now - r.at <= self.p.raid_window;
        let mut raid = self.raids.take(key).filter(fresh).unwrap_or_else(|| Raid {
            at: now,
            donors: HashSet::new(),
        });
        raid.donors.insert(if donor_key.is_empty() {
            self.anonymous += 1;
            format!("anon:{}", self.anonymous)
        } else {
            donor_key.to_string()
        });
        let n = raid.donors.len();
        self.raids.put(key, raid);
        (n >= self.p.raid_repeats).then(|| Hit {
            cat: Category::ScamSpam,
            rule: "scam_spam.raid".into(),
            conf: 0.9,
            span: None,
            via: "state",
        })
    }

    fn allow_rate(&mut self, donor_key: &str, now: Millis) -> bool {
        let mut list = self.rate.take(donor_key).unwrap_or_default();
        list.retain(|at| now - at < 60_000);
        let ok = list.len() < self.p.donor_texts_per_min;
        if ok {
            list.push(now);
        }
        self.rate.put(donor_key, list);
        ok
    }

    fn count(&mut self, categories: &[Category]) {
        for c in categories {
            *self.stats.by_category.entry(*c).or_default() += 1;
        }
    }

    /// Повторы: ненависть (repeat_block) и любые убранные тексты (strikes_to_block) → стоп-лист.
    fn strike(&mut self, item: &Item<M>, cats: &[Category], now: Millis) {
        if item.donor_key.is_empty() || cats.is_empty() {
            return;
        }
        let mut s = self.strikes.take(&item.donor_key).unwrap_or_default();
        s.total += 1;
        let mut block = item.spec().block_donor
            || (self.p.strikes_to_block > 0 && s.total >= self.p.strikes_to_block);
        for c in cats {
            let n = s.by_category.entry(*c).or_default();
            *n += 1;
            block |= self
                .policy
                .spec(*c)
                .repeat_block
                .is_some_and(|limit| *n >= limit);
        }
        self.strikes.put(&item.donor_key, s);
        if block {
            let reason = cats.iter().map(|c| c.id()).collect::<Vec<_>>().join(",");
            self.block_key(
                &item.donor_key,
                item.donor.as_deref(),
                AUTO,
                Some(reason),
                now,
            );
        }
    }

    // ------------------------------------------------------------------ переходы

    /// Новое состояние; уход из classifying — событие Verdict: хост решает, запускать ли отложенное воздействие.
    fn set_state(&mut self, item: &mut Item<M>, state: State) {
        let was = std::mem::replace(&mut item.state, state);
        if was == State::Classifying && state != State::Classifying {
            self.events.push(Event::Verdict {
                origin: item.origin.clone(),
                verdict: verdict(item),
            });
        }
    }

    fn classify(&mut self, mut item: Item<M>, now: Millis) -> Verdict {
        self.tickets += 1;
        item.ticket = self.tickets;
        item.state = State::Classifying;
        item.due = item.at + self.p.classify_timeout;
        let v = verdict(&item);
        let ask = Event::Classify {
            ticket: item.ticket,
            text: item.raw.clone(),
        };
        self.track(item, now);
        self.events.push(ask);
        v
    }

    /// Ответ классификатора на вопрос `ticket`; Err — причина отказа. Запоздалый ответ ничего не меняет.
    pub fn classified(&mut self, ticket: u64, answer: Result<Answer, String>, now: Millis) {
        let waiting = |it: &Item<M>| it.ticket == ticket && it.state == State::Classifying;
        let Some(id) = self
            .items
            .values()
            .find(|it| waiting(it))
            .map(|it| it.origin.id.clone())
        else {
            return;
        };
        let mut item = self
            .items
            .shift_remove(&id)
            .expect("текст только что найден");
        let answer = match answer {
            Ok(a) => a,
            Err(reason) => return self.unchecked(item, head(&reason, 40).to_string(), now),
        };
        let Classification {
            category,
            confidence,
        } = answer.class;
        self.stats.classified += 1;
        item.checked = Some(Checked::Answer {
            category: category.map_or("none", Category::id),
            confidence,
            ms: answer.ms,
            cached: answer.cached,
        });
        let flagged = category.filter(|c| self.policy.forbids(*c));
        if let Some(cat) = flagged.filter(|_| confidence >= self.policy.min_confidence) {
            let decision = item.decision.get_or_insert_default();
            decision.spec = decision.spec.stricter(self.policy.spec(cat));
            if !decision.categories.contains(&cat) {
                decision.categories.push(cat);
            }
            let action = decision.spec.action;
            self.count(&[cat]);
            match action {
                Action::DropText => {
                    self.strike(&item, &[cat], now);
                    self.close(item, State::Dropped, "classifier", true, now);
                }
                Action::Hold => {
                    self.hold(item, "classifier", now);
                }
                // mask: где именно — классификатор не говорит; остальное решает модератор
                _ => {
                    self.hold(item, "classifier_mask", now);
                }
            }
            return;
        }
        if flagged.is_some() && confidence >= self.p.uncertain {
            self.hold(item, "classifier_uncertain", now);
            return;
        }
        if !item.text_key.is_empty() {
            self.clean.put(&item.text_key, ());
        }
        self.schedule(item, true, now);
    }

    /// Классификатор текст не проверил.
    fn unchecked(&mut self, mut item: Item<M>, error: String, now: Millis) {
        self.stats.classifier_errors += 1;
        item.checked = Some(Checked::Failed { error });
        match self.p.on_error {
            OnError::DropText => self.close(item, State::Dropped, "classifier_error", true, now),
            OnError::Hold => self.hold(item, "classifier_error", now),
        };
    }

    /// Разрешено: ждать задержку для озвучки или выйти сразу.
    fn schedule(&mut self, mut item: Item<M>, late: bool, now: Millis) -> Verdict {
        let out = item.render(self.p.max_len);
        let empty = out.say.is_empty();
        item.out = Some(out);
        if empty {
            return self.close(item, State::Dropped, "nothing_left", late, now);
        }
        item.due = item.at + self.p.tts_delay;
        if item.due <= now {
            return self.release(item, AUTO, late, now);
        }
        self.stats.delayed += 1;
        self.set_state(&mut item, State::Delayed);
        let v = verdict(&item);
        self.track(item, now);
        v
    }

    fn hold(&mut self, mut item: Item<M>, reason: &str, now: Millis) -> Verdict {
        item.reason = Some(reason.into());
        item.due = now + self.p.hold_ttl;
        self.stats.held += 1;
        self.set_state(&mut item, State::Held);
        let v = verdict(&item);
        let notices = [Some(Why::Held), item.spec().notify.then_some(Why::Notify)];
        let notices: Vec<_> = notices
            .into_iter()
            .flatten()
            .map(|why| notice(&item, why))
            .collect();
        self.track(item, now);
        self.stats.notices += notices.len() as u64;
        self.events.extend(notices);
        v
    }

    /// В эфир. `late` — позже ответа submit: тогда текст уходит событием, и хост отдаёт его экрану и озвучке.
    fn release(&mut self, mut item: Item<M>, by: &str, late: bool, now: Millis) -> Verdict {
        item.by = by.into();
        self.stats.released += 1;
        self.set_state(&mut item, State::Released);
        self.record(&item, now);
        let v = verdict(&item);
        if late {
            let out = item.out.expect("у вышедшего текста есть вид для эфира");
            self.events.push(Event::Release {
                origin: item.origin,
                text: out.text,
                say: out.say,
                by: item.by,
            });
        }
        v
    }

    /// Финал без эфира: dropped, removed, expired.
    fn close(
        &mut self,
        mut item: Item<M>,
        state: State,
        reason: &str,
        late: bool,
        now: Millis,
    ) -> Verdict {
        item.reason = Some(reason.into());
        match state {
            State::Removed => self.stats.removed += 1,
            State::Expired => self.stats.expired += 1,
            _ => self.stats.dropped += 1,
        }
        self.set_state(&mut item, state);
        self.record(&item, now);
        let v = verdict(&item);
        if item.spec().notify && state == State::Dropped {
            self.stats.notices += 1;
            self.events.push(notice(&item, Why::Notify));
        }
        if late {
            self.events.push(Event::Final {
                origin: item.origin,
                state,
                reason: item.reason,
            });
        }
        v
    }

    /// Очередь ограничена: при переполнении самый старый ждущий текст истекает (в эфир не идёт).
    fn track(&mut self, item: Item<M>, now: Millis) {
        self.items.shift_remove(&item.origin.id);
        self.items.insert(item.origin.id.clone(), item);
        while self.items.len() > self.p.max_pending {
            let Some((_, old)) = self.items.shift_remove_index(0) else {
                return;
            };
            self.close(old, State::Expired, "queue_full", true, now);
        }
    }

    // ------------------------------------------------------------------ время

    /// Выпустить дождавшиеся задержки, закрыть истёкшие, снять зависшие у классификатора.
    pub fn tick(&mut self, now: Millis) {
        let due: Vec<String> = self
            .items
            .values()
            .filter(|it| now >= it.due)
            .map(|it| it.origin.id.clone())
            .collect();
        for id in due {
            let Some(item) = self.items.shift_remove(&id) else {
                continue; // вытеснен из очереди, пока разбирались предыдущие
            };
            match item.state {
                State::Delayed => {
                    self.release(item, AUTO, true, now);
                }
                State::Classifying => self.unchecked(item, "timeout".into(), now),
                _ => {
                    let reason = item.reason.clone().unwrap_or_else(|| "hold_ttl".into());
                    self.close(item, State::Expired, &reason, true, now);
                }
            }
        }
    }

    // ------------------------------------------------------------------ действия модератора

    /// Выпустить текст сейчас (held, delayed или ещё у классификатора): решение человека.
    pub fn approve(&mut self, id: &str, by: &str, now: Millis) -> Result<State, Refusal> {
        let mut item = self.items.shift_remove(id).ok_or(Refusal::NotFound)?;
        let out = item
            .out
            .take()
            .unwrap_or_else(|| item.render(self.p.max_len));
        let empty = out.say.is_empty();
        item.out = Some(out);
        if empty {
            self.close(item, State::Dropped, "nothing_left", true, now);
            return Err(Refusal::NothingLeft);
        }
        self.stats.approved += 1;
        self.release(item, by, true, now);
        Ok(State::Released)
    }

    /// Снять текст одной кнопкой: в эфир он не пойдёт.
    pub fn remove(&mut self, id: &str, by: &str, now: Millis) -> Result<State, Refusal> {
        let mut item = self.items.shift_remove(id).ok_or(Refusal::NotFound)?;
        item.by = by.into();
        self.close(item, State::Removed, "moderator", true, now);
        Ok(State::Removed)
    }

    /// Донатер в стоп-лист: по имени или по его тексту в очереди. Его ждущие тексты снимаются. Ответ — ключ имени.
    pub fn block(
        &mut self,
        who: Target<'_>,
        by: &str,
        reason: Option<String>,
        now: Millis,
    ) -> Result<String, Refusal> {
        let (name, refusal) = match who {
            Target::Donor(name) => (Some(name.to_string()), Refusal::NoDonor),
            Target::Text(id) => (
                self.items.get(id).and_then(|it| it.donor.clone()),
                Refusal::NotFound,
            ),
        };
        let name = name.ok_or(refusal)?;
        let key = name_key(&name);
        if key.is_empty() {
            return Err(refusal);
        }
        self.block_key(&key, Some(&name), by, reason, now);
        Ok(key)
    }

    fn block_key(
        &mut self,
        key: &str,
        name: Option<&str>,
        by: &str,
        reason: Option<String>,
        now: Millis,
    ) {
        let safe = self.safe_name(name);
        let entry = Blocked {
            key: key.to_string(),
            name: safe.clone(),
            at: now,
            by: by.to_string(),
            reason: reason.clone(),
        };
        if self.blocked.insert(key.to_string(), entry).is_none() {
            self.stats.blocked_donors += 1;
        }
        let theirs: Vec<String> = self
            .items
            .values()
            .filter(|it| it.donor_key == key)
            .map(|it| it.origin.id.clone())
            .collect();
        for id in theirs {
            if let Some(mut item) = self.items.shift_remove(&id) {
                item.by = by.into();
                self.close(item, State::Removed, "blocked_donor", true, now);
            }
        }
        self.events.push(Event::Blocklist(self.blocklist()));
        self.journal(JournalEntry {
            state: "blocked",
            donor: safe,
            reason,
            by: by.into(),
            ..blank_entry(&format!("block:{key}"), "block", now)
        });
    }

    /// Убрать из стоп-листа: по ключу из [`Moderator::blocklist`] или по имени. Счётчик нарушений обнуляется.
    pub fn unblock(
        &mut self,
        key: Option<&str>,
        donor: Option<&str>,
        by: &str,
        now: Millis,
    ) -> Result<String, Refusal> {
        let key = match key.filter(|k| self.blocked.contains_key(*k)) {
            Some(k) => k.to_string(),
            None => donor.map(name_key).unwrap_or_default(),
        };
        let entry = self.blocked.shift_remove(&key).ok_or(Refusal::NotFound)?;
        self.strikes.take(&key);
        self.events.push(Event::Blocklist(self.blocklist()));
        let donor = self.safe_name(entry.name.as_deref());
        self.journal(JournalEntry {
            state: "unblocked",
            donor,
            by: by.into(),
            ..blank_entry(&format!("unblock:{key}"), "block", now)
        });
        Ok(key)
    }

    pub fn is_blocked(&self, donor: &str) -> bool {
        self.blocked.contains_key(&name_key(donor))
    }

    // ------------------------------------------------------------------ журнал и состояние

    fn record(&mut self, item: &Item<M>, now: Millis) {
        let relevant: Vec<&Hit> = item
            .hits
            .iter()
            .filter(|h| self.policy.forbids(h.cat))
            .collect();
        let by_rules = matches!(item.reason.as_deref(), Some("rules" | "nothing_left"));
        let judged = matches!(item.checked, Some(Checked::Answer { .. }));
        let text = match &item.out {
            Some(out) if item.state == State::Released => Some(out.text.clone()),
            _ if by_rules && !judged => redact(&item.raw, &relevant, 160),
            _ => None,
        };
        let mut rules: Vec<String> = Vec::new();
        for h in relevant {
            if rules.len() < 8 && !rules.contains(&h.rule) {
                rules.push(h.rule.clone());
            }
        }
        let v = verdict(item);
        let donor = self.safe_name(item.donor.as_deref());
        self.journal(JournalEntry {
            state: state_id(item.state),
            action: v.action.map(Action::id),
            source: item.origin.source.clone(),
            donor,
            categories: v.categories,
            rules,
            reason: item.reason.clone(),
            classifier: item.checked.clone(),
            by: item.by.clone(),
            text,
            ..blank_entry(&item.origin.id, &item.origin.kind, now)
        });
    }

    fn journal(&mut self, mut e: JournalEntry) {
        self.seq += 1;
        e.seq = self.seq;
        self.log.push_back(e.clone());
        while self.log.len() > self.p.journal_size {
            self.log.pop_front();
        }
        self.events.push(Event::Journal(e));
    }

    /// Очередь для модератора: здесь, и только здесь, — сырой текст (его надо прочесть, чтобы решить).
    pub fn queue(&self, now: Millis) -> Value {
        let left = |it: &Item<M>, state: State| (it.state == state).then(|| (it.due - now).max(0));
        let item = |it: &Item<M>| {
            json!({
                "id": it.origin.id,
                "kind": it.origin.kind,
                "source": it.origin.source,
                "donor": self.safe_name(it.donor.as_deref()),
                "state": it.state,
                "reason": it.reason,
                "categories": it.categories(),
                "titles": it.categories().iter().map(|c| c.title()).collect::<Vec<_>>(),
                "text": it.raw,
                "preview": it.out.as_ref().map(|o| &o.text),
                "waitedMs": now - it.at,
                "releaseInMs": left(it, State::Delayed),
                "expiresInMs": left(it, State::Held),
            })
        };
        self.items.values().map(item).collect()
    }

    /// Последние записи журнала, не больше `limit`.
    pub fn journal_tail(&self, limit: usize) -> impl Iterator<Item = &JournalEntry> {
        let n = limit.clamp(1, self.p.journal_size);
        self.log.range(self.log.len().saturating_sub(n)..)
    }

    pub fn blocklist(&self) -> Vec<Blocked> {
        self.blocked.values().cloned().collect()
    }

    /// Сколько текстов ждёт классификатора.
    pub fn classifying(&self) -> usize {
        self.items
            .values()
            .filter(|it| it.state == State::Classifying)
            .count()
    }

    /// Сводка без сырых текстов. `classifier` — счётчики классификатора, если он включён.
    pub fn status(&self, classifier: Option<Value>) -> Value {
        let sec = |ms: Millis| num(ms as f64 / 1000.0);
        let mut check = Map::from_iter([("enabled".to_string(), Value::from(self.classifier))]);
        if self.classifier {
            check.insert("onError".into(), self.p.on_error.id().into());
            if let Some(stats) = classifier {
                check.insert("stats".into(), stats);
            }
        }
        json!({
            "platforms": self.policy.platforms.iter().map(|p| p.id()).collect::<Vec<_>>(),
            "adult": self.policy.adult,
            "minConfidence": num(self.policy.min_confidence),
            "labels": self.policy.labels(),
            "ttsDelaySec": sec(self.p.tts_delay),
            "holdTtlSec": sec(self.p.hold_ttl),
            "maxLen": self.p.max_len,
            "donorTextsPerMin": self.p.donor_texts_per_min,
            "banwords": self.banwords.size,
            "classifier": check,
            "table": self.policy.describe(),
            "pending": self.items.len(),
            "blocked": self.blocked.len(),
            "stats": self.stats,
        })
    }
}

const fn state_id(state: State) -> &'static str {
    match state {
        State::None => "none",
        State::Classifying => "classifying",
        State::Held => "held",
        State::Delayed => "delayed",
        State::Released => "released",
        State::Dropped => "dropped",
        State::Removed => "removed",
        State::Expired => "expired",
    }
}

fn blank_entry(id: &str, kind: &str, at: Millis) -> JournalEntry {
    JournalEntry {
        seq: 0,
        at,
        id: id.to_string(),
        kind: kind.to_string(),
        source: None,
        donor: None,
        state: "none",
        action: None,
        categories: Vec::new(),
        rules: Vec::new(),
        reason: None,
        classifier: None,
        by: AUTO.into(),
        text: None,
    }
}

fn verdict<M>(item: &Item<M>) -> Verdict {
    let released = item.state == State::Released;
    let allowed = released || item.state == State::Delayed;
    let out = |on: bool, pick: fn(&Rendered) -> &String| {
        item.out.as_ref().filter(|_| on).map(|o| pick(o).clone())
    };
    Verdict {
        id: item.origin.id.clone(),
        state: item.state,
        action: item.decision.as_ref().map(|d| d.spec.action),
        categories: item.categories().to_vec(),
        notify: item.spec().notify,
        no_event: item.spec().no_event,
        text: out(released, |o| &o.text),
        say: out(released, |o| &o.say),
        checked: out(allowed, |o| &o.text),
        reason: item.reason.clone(),
    }
}

fn notice<M: Clone>(item: &Item<M>, why: Why) -> Event<M> {
    Event::Notice {
        origin: item.origin.clone(),
        why,
        state: item.state,
        reason: item.reason.clone(),
        categories: item.categories().to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moderator(o: ModeratorOptions) -> Moderator<()> {
        Moderator::new(o).unwrap()
    }

    fn text<'a>(id: &'a str, text: &'a str, donor: &'a str) -> Submission<'a, ()> {
        Submission {
            id,
            text,
            donor: Some(donor),
            source: Some("test"),
            kind: "donation",
            meta: (),
        }
    }

    fn released(events: &[Event<()>]) -> Vec<(&str, &str)> {
        let pick = |e: &'_ Event<()>| matches!(e, Event::Release { .. });
        events
            .iter()
            .filter(|e| pick(e))
            .map(|e| match e {
                Event::Release { origin, text, .. } => (origin.id.as_str(), text.as_str()),
                _ => unreachable!(),
            })
            .collect()
    }

    #[test]
    fn clean_text_waits_for_the_speech_delay_and_can_be_removed() {
        let mut m = moderator(ModeratorOptions::default());
        assert_eq!(
            m.submit(text("a", "Привет, стример!", "Вася"), 0).state,
            State::Delayed
        );
        assert_eq!(
            m.submit(text("b", "Удачи!", "Петя"), 0).state,
            State::Delayed
        );
        assert_eq!(m.remove("b", "moderator", 5), Ok(State::Removed));
        m.tick(19_999);
        assert!(released(&m.take_events()).is_empty());
        m.tick(20_000);
        assert_eq!(released(&m.take_events()), [("a", "Привет, стример!")]);
        assert_eq!(m.remove("a", "moderator", 20_001), Err(Refusal::NotFound));
    }

    #[test]
    fn a_text_the_classifier_never_checked_does_not_reach_the_air() {
        let mut m = moderator(ModeratorOptions {
            classifier: true,
            ..ModeratorOptions::default()
        });
        assert_eq!(
            m.submit(text("a", "Привет!", "Вася"), 0).state,
            State::Classifying
        );
        let Some(Event::Classify { ticket, .. }) = m.take_events().pop() else {
            panic!("вопрос классификатору");
        };
        m.tick(10_000);
        assert!(m
            .take_events()
            .iter()
            .any(|e| matches!(e, Event::Verdict { verdict, .. } if verdict.state == State::Held)));
        let class = Classification {
            category: None,
            confidence: 1.0,
        };
        let late = Answer {
            class,
            ms: 1,
            cached: false,
        };
        m.classified(ticket, Ok(late), 10_001);
        assert!(
            m.take_events().is_empty(),
            "запоздалый ответ ничего не меняет"
        );
        m.tick(400_000);
        assert!(released(&m.take_events()).is_empty());
    }

    #[test]
    fn journal_never_holds_personal_data() {
        let mut m = moderator(ModeratorOptions::default());
        m.submit(text("a", "мой номер +7 999 123-45-67 звони", "Вася"), 0);
        let e = m.journal_tail(1).next().unwrap();
        assert_eq!(
            (e.reason.as_deref(), e.text.as_deref()),
            (Some("rules"), Some("мой номер [pii] звони"))
        );
    }
}
