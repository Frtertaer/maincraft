//! Режиссёр воздействий зрителей (порт `modules/chaos-director/src/director.js`, без голосований).
//!
//! Донат → заказ, копилка или дань → [`ChaosDirector::update`] раз в 0.25 с: лимитер → предупреждение → действие для
//! хоста → [`ChaosDirector::ack`]. Деньги не теряются: у каждого доната одна запись, она проходит pooled → queued →
//! telegraph → executing → executed или сразу становится конечной — tribute (донат без команды дешевле
//! [`FREEFORM_MIN`]), cancelled (хост отменил заказ без исполнения).
//!
//! Задержка доната ограничена. Копилка ждёт не дольше [`POOL_MAX`], заказ — [`MAX_WAIT`]: дальше лучшее доступное
//! воздействие или мягкая замена. Отказ хоста — повтор (до [`MAX_RETRIES`]), потом замена; замена ждёт
//! [`SUBSTITUTE_WAIT`] и становится насмешкой, у которой ворот риска нет.
//!
//! Свободный текст доната (имя немезиды, насмешка), который ещё у модератора, заказ ждёт: старт — после
//! [`ChaosDirector::resolve_text`]. В срок ожидания это время не входит — его ограничивает сама модерация.

use crate::catalog::{fill, Archetype, Curse, Effect, Trait};
use crate::command::{parse_command, Command, RawArgs};
use crate::event::{Kind, Source, ViewerEvent};
use crate::limiter::Limiter;
use indexmap::IndexMap;
use maincraft_bridge::json::num;
use maincraft_core::math::fixed;
use maincraft_core::Rng;
use maincraft_moderation::text::{is_safe_text, sanitize_name, sanitize_text};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

/// Время режиссёра, секунды.
pub type Secs = f64;

pub const POOL_MAX: Secs = 180.0;
pub const MAX_WAIT: Secs = 600.0;
pub const SUBSTITUTE_WAIT: Secs = 60.0;
pub const MAX_RETRIES: u32 = 2;
pub const RETRY_AFTER: Secs = 5.0;
pub const FREEFORM_MIN: f64 = 50.0;
/// Во сколько раз немезида живучее своего вида.
const NEMESIS_HP: f64 = 1.5;
/// На сколько всплеск угрозы поднимает угрозу Директора (0..1).
const MENACE_SURGE: f64 = 0.3;
/// Штраф очереди за каждый недавний заказ того же зрителя: никто не занимает её целиком.
const FAIRNESS: Secs = 120.0;
const FAIRNESS_WINDOW: Secs = 600.0;

/// Состояние доната в бухгалтерии.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryState {
    Pooled,
    Queued,
    Telegraph,
    Executing,
    Executed,
    Tribute,
    Cancelled,
}

impl EntryState {
    pub const fn id(self) -> &'static str {
        match self {
            EntryState::Pooled => "pooled",
            EntryState::Queued => "queued",
            EntryState::Telegraph => "telegraph",
            EntryState::Executing => "executing",
            EntryState::Executed => "executed",
            EntryState::Tribute => "tribute",
            EntryState::Cancelled => "cancelled",
        }
    }

    /// Донат закрыт: дальше с ним ничего не случится.
    pub const fn is_final(self) -> bool {
        matches!(
            self,
            EntryState::Executed | EntryState::Tribute | EntryState::Cancelled
        )
    }
}

#[derive(Debug)]
struct Entry {
    user: String,
    value: f64,
    state: EntryState,
    /// Текст доната ещё у модератора.
    text_wait: bool,
}

/// Номер доната в бухгалтерии: записи не удаляются.
type EntryId = usize;

/// Номер заказа; наружу — «o7».
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct OrderId(pub u32);

impl std::fmt::Display for OrderId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "o{}", self.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Queued,
    /// Лимитер (или модерация текста) не пускает; причина — в [`OrderEvent::reason`].
    Deferred,
    Telegraph,
    /// Предупреждение прошло, но боту сейчас слишком опасно.
    Hold,
    Executing,
    Executed,
    Retry,
    Downgraded,
    Cancelled,
}

/// Откуда заказ.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Donation,
    Freeform,
    Pool,
}

/// Что именно сделать: из команды, остальное — от сида.
#[derive(Debug, Clone, PartialEq)]
pub enum Args {
    Nemesis {
        kind: &'static str,
        nature: Trait,
        name: String,
        donor: String,
    },
    MenaceSurge,
    WardenLure {
        distance: f64,
    },
    InventoryCurse(Curse),
    BossMutation(Archetype),
    Taunt {
        text: Option<String>,
        donor: String,
    },
}

impl Args {
    /// Поле params команды control.chaos.
    pub fn params(&self) -> Value {
        let duration = |e: Effect| num(e.spec().duration);
        match self {
            Args::Nemesis {
                kind,
                nature,
                name,
                donor,
            } => {
                json!({"kind": kind, "trait": nature.id(), "name": name, "donor": donor, "hpMul": NEMESIS_HP})
            }
            Args::MenaceSurge => json!({ "amount": MENACE_SURGE }),
            Args::WardenLure { distance } => {
                json!({"distance": num(*distance), "event": "projectile_land"})
            }
            Args::InventoryCurse(c) => {
                json!({"variant": c.id(), "duration": duration(Effect::InventoryCurse)})
            }
            Args::BossMutation(a) => {
                json!({"archetype": a.id(), "duration": duration(Effect::BossMutation)})
            }
            Args::Taunt { text, donor } => json!({"text": text, "donor": donor}),
        }
    }
}

#[derive(Debug)]
struct Order {
    effect: Effect,
    raw: RawArgs,
    args: Option<Args>,
    entries: Vec<EntryId>,
    /// Самый щедрый из донатеров заказа.
    donor: String,
    value: f64,
    created_at: Secs,
    /// Начало отсчёта [`MAX_WAIT`]: после ожидания текста — момент, когда он решён.
    queued_at: Secs,
    /// Чей текст ещё у модератора.
    text_wait: Option<EntryId>,
    origin: Origin,
    status: Status,
    reason: Option<String>,
    not_before: Secs,
    fire_at: Secs,
    tries: u32,
    /// Заказ заменён более мягким в этот момент.
    replaced_at: Option<Secs>,
}

#[derive(Debug)]
struct Pool {
    value: f64,
    /// Цена фиксируется при открытии: взносы не отодвигают цель.
    price: f64,
    since: Secs,
    contributors: Vec<(EntryId, RawArgs)>,
}

/// Действие для хоста.
#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    pub id: OrderId,
    pub effect: Effect,
    pub args: Args,
    pub value: f64,
}

/// Что случилось — для оверлея и сайта.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Donation(DonationEvent),
    Order(OrderEvent),
}

/// Донат принят: в очередь, в копилку или просто поддержка.
#[derive(Debug, Clone, PartialEq)]
pub struct DonationEvent {
    pub key: String,
    pub viewer: String,
    pub amount: f64,
    pub currency: String,
    pub value: f64,
    pub source: Source,
    pub kind: Kind,
    pub state: EntryState,
    pub effect: Option<Effect>,
    pub price: Option<f64>,
    /// Донат был без команды — воздействие выбрал режиссёр.
    pub chosen: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OrderEvent {
    pub id: OrderId,
    pub status: Status,
    pub effect: Effect,
    pub donor: String,
    pub donors: usize,
    pub value: f64,
    pub origin: Origin,
    pub reason: Option<String>,
    pub args: Option<Args>,
    /// Текст предупреждения и через сколько секунд сработает — у telegraph.
    pub warning: Option<(String, Secs)>,
    /// Что было до замены — у downgraded.
    pub from: Option<Effect>,
    /// На ком сработало — у executed.
    pub target: Option<String>,
}

/// Сверка: сколько донатов в каком состоянии и на какую сумму.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Audit {
    pub received: usize,
    pub closed: usize,
    /// Лежат в живом заказе или копилке. Не закрытый и не лежащий — потерян: таких быть не должно.
    pub in_flight: usize,
    pub by_state: IndexMap<EntryState, usize>,
    pub value: f64,
}

/// Заказ для доски очереди.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Queued {
    pub id: String,
    pub effect: &'static str,
    pub status: Status,
    pub reason: Option<String>,
    pub donor: String,
    pub waited: f64,
}

#[derive(Debug)]
pub struct ChaosDirector {
    rng: Rng,
    t: Secs,
    limiter: Limiter,
    ledger: IndexMap<String, Entry>,
    /// Живые заказы по порядку создания.
    orders: IndexMap<OrderId, Order>,
    pools: IndexMap<Effect, Pool>,
    next: u32,
    events: Vec<Event>,
    /// Зритель → когда начинались его заказы.
    started: HashMap<String, Vec<Secs>>,
}

/// Очередь и копилки пусты, но заказ с номером из неё не нашёлся — такого быть не может.
const LIVE: &str = "заказ из очереди жив";

impl ChaosDirector {
    pub fn new(seed: &str) -> Self {
        Self {
            rng: Rng::new(&format!("chaos:{seed}")),
            t: 0.0,
            limiter: Limiter::default(),
            ledger: IndexMap::new(),
            orders: IndexMap::new(),
            pools: IndexMap::new(),
            next: 1,
            events: Vec::new(),
            started: HashMap::new(),
        }
    }

    /// События с прошлого вызова, по порядку.
    pub fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    // ------------------------------------------------------------------ вход

    /// Платный донат. `text_wait` — свободный текст команды ещё у модератора и в сообщении его нет.
    pub fn ingest(&mut self, ev: &ViewerEvent, text_wait: bool, t: Secs) {
        self.t = self.t.max(t);
        let key = ev.key();
        if self.ledger.contains_key(&key) {
            return;
        }
        let mut donation = DonationEvent {
            key: key.clone(),
            viewer: ev.user.clone(),
            amount: ev.amount,
            currency: ev.currency.clone(),
            value: ev.value,
            source: ev.source,
            kind: ev.kind,
            state: EntryState::Tribute,
            effect: None,
            price: None,
            chosen: false,
        };
        let entry = Entry {
            user: ev.user.clone(),
            value: ev.value,
            state: EntryState::Tribute,
            text_wait,
        };
        let (id, _) = self.ledger.insert_full(key, entry);

        if let Some(Command { effect, args }) = parse_command(&ev.message) {
            let price = self.limiter.price(effect, t);
            self.limiter.request(effect, ev.value, t);
            let enough = ev.value >= price;
            donation.effect = Some(effect);
            donation.price = Some(price);
            donation.state = if enough {
                EntryState::Queued
            } else {
                EntryState::Pooled
            };
            self.events.push(Event::Donation(donation));
            if enough {
                self.order(effect, args, vec![id], t, Origin::Donation, Some(id));
            } else {
                self.contribute(effect, id, args, t, price);
            }
            return;
        }
        // донат без команды: воздействие выбирает режиссёр
        if let Some(effect) = (ev.value >= FREEFORM_MIN)
            .then(|| self.choose(ev.value, t))
            .flatten()
        {
            self.limiter.request(effect, ev.value, t);
            donation.effect = Some(effect);
            donation.price = Some(self.limiter.price(effect, t));
            donation.state = EntryState::Queued;
            donation.chosen = true;
            self.events.push(Event::Donation(donation));
            self.order(
                effect,
                RawArgs::default(),
                vec![id],
                t,
                Origin::Freeform,
                None,
            );
            return;
        }
        self.events.push(Event::Donation(donation));
    }

    /// Самое дорогое по карману, чьи ворота риска открыты; закрыты у всех — самое дешёвое.
    fn choose(&self, value: f64, t: Secs) -> Option<Effect> {
        let mut affordable: Vec<Effect> = Effect::ALL
            .into_iter()
            .filter(|e| self.limiter.price(*e, t) <= value)
            .collect();
        affordable.sort_by(|a, b| b.spec().price.total_cmp(&a.spec().price));
        let calm = affordable
            .iter()
            .find(|e| self.limiter.calm(e.spec().danger, t));
        calm.or(affordable.last()).copied()
    }

    /// Взнос в копилку.
    fn contribute(&mut self, effect: Effect, id: EntryId, args: RawArgs, t: Secs, price: f64) {
        let entry = &mut self.ledger[id];
        entry.state = EntryState::Pooled;
        let pool = self.pools.entry(effect).or_insert_with(|| Pool {
            value: 0.0,
            price,
            since: t,
            contributors: Vec::new(),
        });
        pool.value += entry.value;
        pool.contributors.push((id, args));
        if pool.value >= pool.price {
            self.fire_pool(effect, t, Some(effect));
        }
    }

    /// Копилка → заказ `into` (аргументы — от самого крупного взноса); None — дань.
    fn fire_pool(&mut self, effect: Effect, t: Secs, into: Option<Effect>) {
        let Some(pool) = self.pools.shift_remove(&effect) else {
            return;
        };
        let entries: Vec<EntryId> = pool.contributors.iter().map(|(id, _)| *id).collect();
        let Some(into) = into else {
            self.close(&entries, EntryState::Tribute);
            return;
        };
        let top = self.most_generous(&entries);
        let args = pool
            .contributors
            .into_iter()
            .find(|(id, _)| into == effect && Some(*id) == top);
        let text_from = args.is_some().then_some(top).flatten();
        self.order(
            into,
            args.map(|(_, a)| a).unwrap_or_default(),
            entries,
            t,
            Origin::Pool,
            text_from,
        );
    }

    /// Первый из самых крупных донатов.
    fn most_generous(&self, entries: &[EntryId]) -> Option<EntryId> {
        entries.iter().copied().reduce(|a, b| {
            if self.ledger[b].value > self.ledger[a].value {
                b
            } else {
                a
            }
        })
    }

    // ------------------------------------------------------------------ заказы

    /// Новый заказ. `text_from` — донат, чей текст в аргументах: заказ ждёт, пока его проверят.
    fn order(
        &mut self,
        effect: Effect,
        raw: RawArgs,
        entries: Vec<EntryId>,
        t: Secs,
        origin: Origin,
        text_from: Option<EntryId>,
    ) {
        let id = OrderId(self.next);
        self.next += 1;
        self.mark(&entries, EntryState::Queued);
        let free_text = matches!(effect, Effect::Nemesis | Effect::Taunt);
        let donor = self
            .most_generous(&entries)
            .map(|e| self.ledger[e].user.clone())
            .unwrap_or_default();
        let order = Order {
            effect,
            raw,
            args: None,
            donor,
            value: fixed(entries.iter().map(|e| self.ledger[*e].value).sum(), 2),
            entries,
            created_at: t,
            queued_at: t,
            text_wait: text_from.filter(|e| free_text && self.ledger[*e].text_wait),
            origin,
            status: Status::Queued,
            reason: None,
            not_before: t,
            fire_at: 0.0,
            tries: 0,
            replaced_at: None,
        };
        self.orders.insert(id, order);
        self.announce(id, Status::Queued, |_| {});
    }

    fn mark(&mut self, entries: &[EntryId], state: EntryState) {
        for e in entries {
            self.ledger[*e].state = state;
        }
    }

    fn close(&mut self, entries: &[EntryId], state: EntryState) {
        debug_assert!(state.is_final());
        self.mark(entries, state);
    }

    fn resolve_args(&mut self, id: OrderId) -> Args {
        let o = &self.orders[&id];
        let r = &mut self.rng;
        match o.effect {
            Effect::Nemesis => {
                let nature = o.raw.nature.unwrap_or_else(|| *r.pick(Trait::ALL));
                let kind = *r.pick(nature.kinds());
                let name = o
                    .raw
                    .name
                    .as_deref()
                    .and_then(sanitize_name)
                    .or_else(|| sanitize_name(&o.donor));
                Args::Nemesis {
                    kind,
                    nature,
                    name: name.unwrap_or_else(|| "Немезида".into()),
                    donor: o.donor.clone(),
                }
            }
            Effect::MenaceSurge => Args::MenaceSurge,
            Effect::WardenLure => Args::WardenLure {
                distance: fixed(r.range(6.0, 10.0), 1),
            },
            Effect::InventoryCurse => {
                Args::InventoryCurse(o.raw.curse.unwrap_or_else(|| *r.pick(Curse::ALL)))
            }
            Effect::BossMutation => {
                Args::BossMutation(o.raw.archetype.unwrap_or_else(|| *r.pick(Archetype::ALL)))
            }
            Effect::Taunt => Args::Taunt {
                text: Some(sanitize_text(o.raw.text.as_deref().unwrap_or_default(), 90))
                    .filter(|s| is_safe_text(s)),
                donor: o.donor.clone(),
            },
        }
    }

    /// Порядок рассмотрения: время заказа и штраф за недавние заказы того же зрителя.
    fn priority(&self, o: &Order, t: Secs) -> Secs {
        let recent = self.started.get(&o.donor).map_or(0, |l| {
            l.iter().filter(|x| t - **x < FAIRNESS_WINDOW).count()
        });
        o.created_at + recent as f64 * FAIRNESS
    }

    fn ids(&self, wanted: impl Fn(&Order) -> bool) -> Vec<OrderId> {
        self.orders
            .iter()
            .filter(|(_, o)| wanted(o))
            .map(|(id, _)| *id)
            .collect()
    }

    /// Шаг режиссёра: риск бота 0..1 и сколько мобов от зрителей живо. Ответ — что исполнить сейчас.
    pub fn update(&mut self, t: Secs, risk: f64, chaos_alive: u32) -> Vec<Action> {
        self.t = self.t.max(t);
        self.limiter.observe(t, risk);
        let ripe: Vec<(Effect, f64)> = self
            .pools
            .iter()
            .filter(|(_, p)| t - p.since >= POOL_MAX)
            .map(|(e, p)| (*e, p.value))
            .collect();
        for (effect, value) in ripe {
            let into = self.best_affordable(value, t);
            self.fire_pool(effect, t, into);
        }
        self.replace_overdue(t);
        for id in self
            .ids(|o| o.text_wait.is_some() && matches!(o.status, Status::Queued | Status::Deferred))
        {
            self.defer(id, "text_review");
        }
        // старт: по приоритету, пока лимитер пускает; при равном — кто раньше заказал
        let mut ready = self.ids(|o| {
            matches!(o.status, Status::Queued | Status::Deferred)
                && t >= o.not_before
                && o.text_wait.is_none()
        });
        ready.sort_by(|a, b| {
            self.priority(&self.orders[a], t)
                .total_cmp(&self.priority(&self.orders[b], t))
        });
        for id in ready {
            match self.limiter.check(self.orders[&id].effect, t, chaos_alive) {
                Ok(()) => self.start(id, t),
                Err(reason) => self.defer(id, reason),
            }
        }
        self.fire(t)
    }

    /// Заказ ждёт слишком долго: мягкая замена. Насмешка ждёт без предела — ворот риска у неё нет.
    fn replace_overdue(&mut self, t: Secs) {
        let overdue = |o: &Order| {
            let waits = matches!(o.status, Status::Queued | Status::Deferred | Status::Hold);
            let late = match o.replaced_at {
                Some(at) => t - at >= SUBSTITUTE_WAIT,
                None => t - o.queued_at >= MAX_WAIT,
            };
            o.effect != Effect::Taunt && o.text_wait.is_none() && waits && late
        };
        for id in self.ids(overdue) {
            self.downgrade(id, t, "wait");
        }
    }

    /// Срабатывание после предупреждения.
    fn fire(&mut self, t: Secs) -> Vec<Action> {
        let mut out = Vec::new();
        for id in
            self.ids(|o| matches!(o.status, Status::Telegraph | Status::Hold) && t >= o.fire_at)
        {
            let o = &mut self.orders[&id];
            if self.limiter.hold(o.effect) {
                if o.status != Status::Hold {
                    o.status = Status::Hold;
                    self.announce(id, Status::Hold, |_| {});
                }
                continue;
            }
            o.status = Status::Executing;
            out.push(Action {
                id,
                effect: o.effect,
                args: o.args.clone().expect("у начатого заказа есть аргументы"),
                value: o.value,
            });
            let entries = o.entries.clone();
            self.mark(&entries, EntryState::Executing);
            self.announce(id, Status::Executing, |_| {});
        }
        out
    }

    fn defer(&mut self, id: OrderId, reason: &str) {
        let o = self.orders.get_mut(&id).expect(LIVE);
        if o.status == Status::Deferred && o.reason.as_deref() == Some(reason) {
            return;
        }
        o.status = Status::Deferred;
        o.reason = Some(reason.into());
        self.announce(id, Status::Deferred, |_| {});
    }

    fn start(&mut self, id: OrderId, t: Secs) {
        let args = self.resolve_args(id);
        let o = self.orders.get_mut(&id).expect(LIVE);
        let effect = o.effect;
        let spec = effect.spec();
        self.limiter.commit(effect, t);
        let names = args.clone();
        o.args = Some(args);
        o.reason = None;
        o.status = Status::Telegraph;
        o.fire_at = t + spec.telegraph;
        let list = self.started.entry(o.donor.clone()).or_default();
        list.push(t);
        list.retain(|x| t - x < FAIRNESS_WINDOW);
        let (entries, donor) = (o.entries.clone(), o.donor.clone());
        self.mark(&entries, EntryState::Telegraph);
        let field = |k: &str| match (k, &names) {
            ("donor", _) => Some(Value::from(donor.as_str())),
            ("name", Args::Nemesis { name, .. }) => Some(Value::from(name.as_str())),
            _ => None,
        };
        let warning = fill(spec.warning, field);
        self.announce(id, Status::Telegraph, |e| {
            e.warning = Some((warning, spec.telegraph))
        });
    }

    /// Текст доната вышел из окна модератора: `args` — аргументы из вышедшего текста, None — текст в эфир не пошёл.
    /// Заказ или взнос получает из них только свободные поля. Ответ — ждал ли донат текста.
    pub fn resolve_text(&mut self, key: &str, args: Option<&RawArgs>, t: Secs) -> bool {
        let Some((entry, _, state)) = self
            .ledger
            .get_full_mut(key)
            .filter(|(_, _, e)| e.text_wait)
        else {
            return false;
        };
        state.text_wait = false;
        let merge = |effect: Effect, raw: &mut RawArgs| match effect {
            Effect::Nemesis => raw.name = args.and_then(|a| a.name.clone()),
            Effect::Taunt => raw.text = args.and_then(|a| a.text.clone()),
            _ => {}
        };
        for (effect, pool) in &mut self.pools {
            for (_, raw) in pool.contributors.iter_mut().filter(|(id, _)| *id == entry) {
                merge(*effect, raw);
            }
        }
        for o in self
            .orders
            .values_mut()
            .filter(|o| o.text_wait == Some(entry))
        {
            o.text_wait = None;
            merge(o.effect, &mut o.raw);
            o.queued_at = t;
        }
        true
    }

    /// Результат хоста: Ok — на ком сработало, Err — причина отказа (повтор, потом мягкая замена). Ответ — ждал ли
    /// заказ этого результата.
    pub fn ack(&mut self, id: OrderId, result: Result<Option<String>, &str>) -> bool {
        let t = self.t;
        let Some(o) = self
            .orders
            .get_mut(&id)
            .filter(|o| o.status == Status::Executing)
        else {
            return false;
        };
        let reason = match result {
            Ok(target) => {
                self.finish(id, target);
                return true;
            }
            Err(reason) => reason,
        };
        self.limiter.refund(o.effect, t);
        o.tries += 1;
        if o.tries > MAX_RETRIES {
            if o.effect == Effect::Taunt {
                // насмешке некому прозвучать в игре (рядом нет мобов): она остаётся на оверлее
                self.finish(id, Some("overlay".into()));
            } else {
                self.downgrade(id, t, reason);
            }
            return true;
        }
        o.status = Status::Queued;
        o.not_before = t + RETRY_AFTER;
        let entries = o.entries.clone();
        self.mark(&entries, EntryState::Queued);
        self.announce(id, Status::Retry, |e| e.reason = Some(reason.into()));
        true
    }

    fn finish(&mut self, id: OrderId, target: Option<String>) {
        let entries = self.orders[&id].entries.clone();
        self.close(&entries, EntryState::Executed);
        self.announce(id, Status::Executed, |e| e.target = target);
        self.orders.shift_remove(&id);
    }

    /// Отмена без исполнения (CLEAN RUN, донаты выключены на сервере): жетоны опасности возвращаются, кулдаун остаётся.
    pub fn cancel(&mut self, id: OrderId, reason: &str, t: Secs) -> bool {
        let Some(o) = self.orders.get(&id) else {
            return false;
        };
        self.t = self.t.max(t);
        if matches!(
            o.status,
            Status::Telegraph | Status::Hold | Status::Executing
        ) {
            self.limiter.refund(o.effect, t);
        }
        let entries = o.entries.clone();
        self.close(&entries, EntryState::Cancelled);
        self.announce(id, Status::Cancelled, |e| e.reason = Some(reason.into()));
        self.orders.shift_remove(&id);
        true
    }

    /// Отменить всё живое: копилки и заказы. Ответ — сколько было заказов.
    pub fn cancel_all(&mut self, reason: &str, t: Secs) -> usize {
        self.t = self.t.max(t);
        for (_, pool) in std::mem::take(&mut self.pools) {
            let entries: Vec<EntryId> = pool.contributors.iter().map(|(id, _)| *id).collect();
            self.close(&entries, EntryState::Cancelled);
        }
        let ids = self.ids(|_| true);
        for id in &ids {
            self.cancel(*id, reason, t);
        }
        ids.len()
    }

    /// Мягкая замена: опасное → всплеск угрозы, остальное → насмешка.
    fn downgrade(&mut self, id: OrderId, t: Secs, reason: &str) {
        let o = self.orders.get_mut(&id).expect(LIVE);
        let from = o.effect;
        if matches!(o.status, Status::Telegraph | Status::Hold) {
            self.limiter.refund(from, t);
        }
        o.effect = if from.spec().danger >= 2 {
            Effect::MenaceSurge
        } else {
            Effect::Taunt
        };
        o.raw = RawArgs::default();
        o.text_wait = None;
        o.args = None;
        o.tries = 0;
        o.status = Status::Queued;
        o.not_before = t;
        o.replaced_at = Some(t);
        o.reason = Some(reason.into());
        let entries = o.entries.clone();
        self.mark(&entries, EntryState::Queued);
        self.announce(id, Status::Downgraded, |e| e.from = Some(from));
    }

    /// Самое дорогое воздействие по цене не дороже `value`; None — только дань.
    fn best_affordable(&self, value: f64, t: Secs) -> Option<Effect> {
        let affordable = Effect::ALL
            .into_iter()
            .filter(|e| self.limiter.price(*e, t) <= value + 1e-9);
        affordable.reduce(|best, e| {
            if e.spec().price > best.spec().price {
                e
            } else {
                best
            }
        })
    }

    fn announce(&mut self, id: OrderId, status: Status, extra: impl FnOnce(&mut OrderEvent)) {
        let o = &self.orders[&id];
        let mut e = OrderEvent {
            id,
            status,
            effect: o.effect,
            donor: o.donor.clone(),
            donors: o.entries.len(),
            value: o.value,
            origin: o.origin,
            reason: o.reason.clone(),
            args: o.args.clone(),
            warning: None,
            from: None,
            target: None,
        };
        extra(&mut e);
        self.events.push(Event::Order(e));
    }

    // ------------------------------------------------------------------ отчёты

    /// Есть ли что отменять.
    pub fn is_live(&self) -> bool {
        !self.orders.is_empty() || !self.pools.is_empty()
    }

    /// Живых заказов.
    pub fn queue_len(&self) -> usize {
        self.orders.len()
    }

    /// Состояние доната по ключу; None — режиссёр его не видел.
    pub fn state_of(&self, key: &str) -> Option<EntryState> {
        self.ledger.get(key).map(|e| e.state)
    }

    /// Ключи донатов заказа.
    pub fn keys_of(&self, id: OrderId) -> Vec<String> {
        let key = |e: &EntryId| self.ledger.get_index(*e).map(|(k, _)| k.clone());
        self.orders
            .get(&id)
            .into_iter()
            .flat_map(|o| &o.entries)
            .filter_map(key)
            .collect()
    }

    pub fn audit(&self) -> Audit {
        let ordered: usize = self.orders.values().map(|o| o.entries.len()).sum();
        let pooled: usize = self.pools.values().map(|p| p.contributors.len()).sum();
        let mut a = Audit {
            received: self.ledger.len(),
            in_flight: ordered + pooled,
            ..Audit::default()
        };
        for e in self.ledger.values() {
            *a.by_state.entry(e.state).or_default() += 1;
            a.value += e.value;
            a.closed += usize::from(e.state.is_final());
        }
        a.value = fixed(a.value, 2);
        a
    }

    pub fn queue(&self) -> Vec<Queued> {
        let row = |(id, o): (&OrderId, &Order)| Queued {
            id: id.to_string(),
            effect: o.effect.id(),
            status: o.status,
            reason: o.reason.clone(),
            donor: o.donor.clone(),
            waited: fixed(self.t - o.created_at, 1),
        };
        self.orders.iter().map(row).collect()
    }

    /// Копилки: воздействие → собрано, цена, взносов.
    pub fn pools(&self) -> impl Iterator<Item = (Effect, f64, f64, usize)> + '_ {
        self.pools
            .iter()
            .map(|(e, p)| (*e, fixed(p.value, 2), p.price, p.contributors.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paid(id: u32, message: &str, value: f64) -> ViewerEvent {
        ViewerEvent {
            id: id.to_string(),
            source: Source::Webhook,
            kind: Kind::Donation,
            user: format!("u{id}"),
            amount: value,
            currency: "RUB".into(),
            value,
            message: message.into(),
            ts: 1.0,
        }
    }

    /// Хост, который исполняет всё; Err из `host` — отказ.
    fn run(
        cd: &mut ChaosDirector,
        from: f64,
        to: f64,
        risk: f64,
        host: impl Fn(&Action) -> Result<(), &'static str>,
    ) -> Vec<(f64, Action)> {
        let mut out = Vec::new();
        let mut t = from;
        while t < to {
            t += 0.25;
            for a in cd.update(t, risk, 0) {
                cd.ack(a.id, host(&a).map(|()| None));
                out.push((t, a));
            }
        }
        out
    }

    #[test]
    fn spam_of_nemeses_is_spread_out_and_no_donation_is_lost() {
        let mut cd = ChaosDirector::new("spam");
        for i in 0..30 {
            cd.ingest(
                &paid(i, &format!("!немезида агрессия Номер{i}"), 2000.0),
                false,
                0.5,
            );
        }
        let done = run(&mut cd, 0.5, 3600.0, 0.0, |_| Ok(()));
        let nemeses: Vec<f64> = done
            .iter()
            .filter(|(_, a)| a.effect == Effect::Nemesis)
            .map(|(t, _)| *t)
            .collect();
        assert!(nemeses.windows(2).all(|w| w[1] - w[0] >= 40.0));
        assert!(
            matches!(&done[0].1.args, Args::Nemesis { name, nature: Trait::Aggression, .. } if name == "Номер0")
        );
        let a = cd.audit();
        assert_eq!((done.len(), a.received, a.closed), (30, 30, 30));
    }

    #[test]
    fn small_donations_add_up_and_the_largest_names_the_nemesis() {
        let mut cd = ChaosDirector::new("pool");
        cd.ingest(&paid(1, "!немезида хитрость Шнырь", 200.0), true, 1.0);
        cd.ingest(&paid(2, "!немезида садизм Кусь", 150.0), false, 2.0);
        cd.ingest(&paid(3, "!немезида", 160.0), false, 3.0);
        assert!(
            run(&mut cd, 3.0, 30.0, 0.0, |_| Ok(())).is_empty(),
            "текст крупнейшего взноса ещё у модератора"
        );
        let args = RawArgs {
            name: Some("Тень".into()),
            nature: Some(Trait::Sadism),
            ..RawArgs::default()
        };
        assert!(cd.resolve_text("webhook:1", Some(&args), 30.0));
        assert!(!cd.resolve_text("webhook:1", Some(&args), 30.0));
        let done = run(&mut cd, 30.0, 60.0, 0.0, |_| Ok(()));
        assert!(
            matches!(&done[0].1.args, Args::Nemesis { name, nature: Trait::Cunning, .. } if name == "Тень")
        );
        assert_eq!(cd.audit().by_state[&EntryState::Executed], 3);
    }

    #[test]
    fn refused_effect_is_retried_then_replaced_and_clean_run_cancels_the_rest() {
        let mut cd = ChaosDirector::new("fail");
        cd.ingest(&paid(1, "!немезида", 1000.0), false, 0.1);
        cd.ingest(&paid(2, "!насмешка черепаха", 100.0), false, 0.1);
        let host = |a: &Action| {
            if a.effect == Effect::MenaceSurge {
                Ok(())
            } else {
                Err("no_spawn_point")
            }
        };
        let done = run(&mut cd, 0.0, 200.0, 0.0, host);
        assert_eq!(
            done.iter()
                .filter(|(_, a)| a.effect == Effect::Nemesis)
                .count(),
            3
        );
        assert!(done.iter().any(|(_, a)| a.effect == Effect::MenaceSurge));
        assert_eq!(cd.audit().closed, 2);
        cd.ingest(&paid(3, "!приманка", 1000.0), false, 200.0);
        cd.ingest(&paid(4, "!немезида", 100.0), false, 200.0);
        assert!(cd.is_live());
        assert_eq!(cd.cancel_all("clean_mode", 201.0), 1);
        assert_eq!(
            (cd.is_live(), cd.audit().by_state[&EntryState::Cancelled]),
            (false, 2)
        );
    }
}
