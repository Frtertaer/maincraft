//! Очередь донатов целиком: от принятого доната до команды плагину и событий для оверлея (порт
//! `modules/show-service/src/donation-host.js`).
//!
//! ```text
//! донат → дедупликация → имя и текст (антиспам, модератор) → ворота → режиссёр воздействий → control.chaos → ответ
//! ```
//!
//! Часов, сети и диска здесь нет: время и состояние сервера приходят с каждым вызовом ([`Moment`]), а что сделать
//! снаружи, складывается в [`DonationHost::take_tasks`] по порядку.
//!
//! - **Ворота.** Закрыты, антиспам не пускает или текст требует опасного в реальной жизни — донат только на оверлее
//!   (`overlay_only` с причиной): учтён и показан, в мир не попадает ничего. Закрылись — всё живое в очереди сразу
//!   отменяется: воздействий, которые сработают когда-нибудь потом, не бывает.
//! - **Тексты.** Имя проверяется сразу (нельзя — «Аноним»), текст выходит в эфир после решения модератора и задержки для
//!   озвучки. Пока текст у классификатора, ждёт и воздействие. Свободный текст команды (имя немезиды, насмешка) попадает
//!   в игру не раньше, чем вышел в эфир: до этого режиссёр получает команду без него, а заказ ждёт.
//! - **Перезапуск.** Незакрытый донат из журнала проводится заново, если принят недавно. Заказ, который ушёл в плагин и
//!   остался без ответа, не повторяется: он мог исполниться.

mod cards;
mod status;
#[cfg(test)]
mod tests;

pub use status::Nearby;

use crate::antispam::{self, AntiSpam};
use crate::command::{command_only, parse_command};
use crate::director::{Action, Args, ChaosDirector, Event, OrderId, Secs};
use crate::event::ViewerEvent;
use crate::moment::{Gate, Moment};
use crate::seen::Seen;
use cards::Card;
use indexmap::IndexSet;
use maincraft_bridge::json::{num, utf16_len};
use maincraft_core::math::fixed;
use maincraft_moderation::moderator::{
    self, Answer, Blocked, JournalEntry, Millis, ModeratorOptions, Refusal, State, Submission,
    Target, Verdict, Why, AUTO,
};
use maincraft_moderation::render::MASK;
use maincraft_moderation::text::{head, is_safe_text};
use maincraft_moderation::uni::is_space;
use maincraft_moderation::Moderator;
use serde::Serialize;
use serde_json::{json, Map, Value};
use status::{bump, Intake, OverlayOnly, Recovery, Stats};
use std::collections::{HashMap, HashSet, VecDeque};

/// Сколько ждать связи с плагином, прежде чем проводить донаты с прошлого запуска: без неё все они остались бы только на
/// оверлее.
const RECOVER_WAIT: Millis = 30_000;
/// Длина насмешки в мире, символов.
const WORLD_LINE: usize = 90;
/// Имя зрителя, которое нельзя показать.
const ANONYMOUS: &str = "Аноним";
const RESTART: &str = "restart";
const RESTART_UNCONFIRMED: &str = "restart_unconfirmed";
/// Отказы плагина, после которых повтор бессмыслен: заказ отменяется, а не повторяется и не заменяется.
const FINAL_REFUSALS: [&str; 6] = [
    "clean_mode",
    "donations_off",
    "unknown_effect",
    "unsupported",
    "bad_request",
    "forbidden",
];

/// Через какой приёмник пришёл донат.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    Webhook,
    Boosty,
    Emulator,
    DonationAlerts,
}

/// Донат, который не закрыли до перезапуска.
#[derive(Debug, Clone, PartialEq)]
pub struct Pending {
    pub ev: ViewerEvent,
    /// Когда принят.
    pub at: Millis,
    /// Заказ уходил в плагин.
    pub sent: bool,
}

/// Журнал донатов с прошлых запусков.
#[derive(Debug, Clone, Default)]
pub struct Before {
    /// Ключи принятых донатов, незакрытых тоже: их повтор — дубль.
    pub seen: Vec<String>,
    /// Каждый донат — один раз.
    pub pending: Vec<Pending>,
}

#[derive(Debug, Clone, Default)]
pub struct Options {
    /// Донаты запускают воздействия в игре (только SHOW MODE).
    pub trigger_gameplay: bool,
    /// Текст и имя зрителя могут попасть в мир.
    pub show_text_in_world: bool,
    pub seed: String,
    pub antispam: antispam::Params,
    pub moderator: ModeratorOptions,
    /// Незакрытый донат старше этого после перезапуска не проводится.
    pub recover: Millis,
    /// Метка запуска, с неё начинаются id заказов: иначе оверлей принял бы новый заказ за уже закрытый.
    pub tag: String,
    /// None — журнала донатов нет.
    pub before: Option<Before>,
}

/// Что сделать снаружи.
#[derive(Debug, Clone, PartialEq)]
pub enum Task {
    /// Сообщение оверлеям и сайту и в журнал событий.
    Publish {
        t: &'static str,
        d: Value,
    },
    /// control.chaos плагину; ответ — в [`DonationHost::answered`].
    Command {
        order: OrderId,
        request_id: String,
        d: Value,
    },
    /// Вопрос классификатору; ответ — в [`DonationHost::classified`].
    Classify {
        ticket: u64,
        text: String,
    },
    /// Запись в журнал донатов.
    Ledger(Record),
    /// Запись в журнал модерации.
    Journal(JournalEntry),
    /// Стоп-лист изменился: сохранить целиком.
    Blocklist(Vec<Blocked>),
    Log(String),
}

/// Запись журнала донатов.
#[derive(Debug, Clone, PartialEq)]
pub enum Record {
    Accepted(ViewerEvent),
    /// Заказ этого доната уходит в плагин.
    Sent(String),
    Closed {
        key: String,
        status: &'static str,
    },
}

/// Итог приёма пачки.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Accepted {
    pub accepted: usize,
    pub duplicates: usize,
}

/// Что с текстом доната видит оверлей.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum TextState {
    None,
    /// Текст в карточке доната.
    Shown,
    /// Придёт отдельным donation.text, если модерация его выпустит.
    Pending,
    Hidden,
}

impl From<State> for TextState {
    fn from(s: State) -> Self {
        match s {
            State::None => TextState::None,
            State::Released => TextState::Shown,
            State::Classifying | State::Held | State::Delayed => TextState::Pending,
            State::Dropped | State::Removed | State::Expired => TextState::Hidden,
        }
    }
}

/// Данные доната, которые нужны, когда выйдет его текст.
#[derive(Debug, Clone, Default)]
struct Payment {
    viewer: String,
    amount: f64,
    currency: String,
}

/// Донат на пути от приёма до решения.
#[derive(Debug)]
struct Donation {
    key: String,
    ev: ViewerEvent,
    /// Имя, которое можно показать.
    viewer: String,
    verdict: Option<Verdict>,
    text: TextState,
}

impl Donation {
    /// Текст карточки: у решения он есть, только если уже вышел в эфир.
    fn message(&self) -> &str {
        let text = self.verdict.as_ref().and_then(|v| v.text.as_deref());
        text.unwrap_or_default()
    }
}

pub struct DonationHost {
    trigger_gameplay: bool,
    show_text_in_world: bool,
    recover: Millis,
    tag: String,
    started: Millis,
    journaled: bool,
    seen: Seen,
    antispam: AntiSpam,
    moderator: Moderator<Payment>,
    director: ChaosDirector,
    /// Донаты, чей текст ещё у классификатора.
    waiting: HashMap<String, Donation>,
    /// Донаты, чей текст ушёл сразу в карточке: donation.text для них не нужен.
    in_card: HashSet<String>,
    cards: HashMap<String, Card>,
    /// Заказ → сколько раз его команда уходила: requestId у каждой попытки свой.
    attempts: HashMap<OrderId, u32>,
    /// Донаты у режиссёра, которые в журнале ещё не закрыты.
    open: IndexSet<String>,
    /// Донаты с прошлого запуска, которые ждут связи с плагином.
    recovering: Vec<Pending>,
    recovery: Recovery,
    overlay_only: OverlayOnly,
    intake: [Intake; 4],
    stats: Stats,
    recent: VecDeque<Value>,
    tasks: Vec<Task>,
}

/// Текст для мира: маски фильтра — многоточием, звёздочки съела бы очистка разметки.
fn world_text(text: &str) -> String {
    text.replace(MASK, "…")
}

impl DonationHost {
    /// Err — настройки фильтра текстов не годятся.
    pub fn new(o: Options, now: Millis) -> Result<Self, String> {
        let journaled = o.before.is_some();
        let before = o.before.unwrap_or_default();
        let mut seen = Seen::default();
        for key in &before.seen {
            seen.insert(key);
        }
        Ok(Self {
            trigger_gameplay: o.trigger_gameplay,
            show_text_in_world: o.show_text_in_world,
            recover: o.recover,
            tag: o.tag,
            started: now,
            journaled,
            seen,
            antispam: AntiSpam::new(o.antispam),
            moderator: Moderator::new(o.moderator)?,
            director: ChaosDirector::new(&o.seed),
            waiting: HashMap::new(),
            in_card: HashSet::new(),
            cards: HashMap::new(),
            attempts: HashMap::new(),
            open: IndexSet::new(),
            recovery: Recovery {
                found: before.pending.len(),
                ..Recovery::default()
            },
            recovering: before.pending,
            overlay_only: OverlayOnly::default(),
            intake: Default::default(),
            stats: Stats::default(),
            recent: VecDeque::new(),
            tasks: Vec::new(),
        })
    }

    /// Что сделать снаружи с прошлого вызова. Порядок важен: отметка в журнале донатов — до команды плагину.
    pub fn take_tasks(&mut self) -> Vec<Task> {
        std::mem::take(&mut self.tasks)
    }

    /// Время режиссёра.
    fn time(&self, at: &Moment) -> Secs {
        (at.now - self.started) as f64 / 1000.0
    }

    fn gate(&self, at: &Moment) -> Option<Gate> {
        at.gate(self.trigger_gameplay)
    }

    // ------------------------------------------------------------------ вход

    /// Донаты от приёмника. Воздействие без предупреждения (насмешка) уходит в игру сразу, не дожидаясь [`Self::tick`].
    pub fn accept(&mut self, events: Vec<ViewerEvent>, via: Via, at: &Moment) -> Accepted {
        let received = events.len();
        let fresh: Vec<ViewerEvent> = events
            .into_iter()
            .filter(|e| self.seen.insert(&e.key()))
            .collect();
        let r = Accepted {
            accepted: fresh.len(),
            duplicates: received - fresh.len(),
        };
        let intake = &mut self.intake[via as usize];
        intake.accepted += r.accepted;
        intake.duplicates += r.duplicates;
        self.stats.received += r.accepted;
        self.stats.duplicates += r.duplicates;
        if r.accepted > 0 {
            for ev in fresh {
                self.record(Record::Accepted(ev.clone()));
                self.paid(ev, at);
            }
            self.flush(at);
            if self.gate(at).is_none() {
                self.tick(at);
            }
        }
        r
    }

    /// Приёмник отказал (подпись, разбор): только счётчик.
    pub fn rejected(&mut self, via: Via, reason: &str) {
        bump(&mut self.intake[via as usize].rejected, reason);
    }

    /// Имя и текст доната. Текст ушёл классификатору — донат ждёт его ответа, иначе решение принимается сразу.
    fn paid(&mut self, ev: ViewerEvent, at: &Moment) {
        let mut d = Donation {
            key: ev.key(),
            viewer: self.public_name(&ev.user),
            verdict: None,
            text: TextState::None,
            ev,
        };
        if d.ev.message.chars().any(|c| !is_space(c)) {
            self.check_text(&mut d, at);
        }
        let state = d.verdict.as_ref().map(|v| v.state);
        if state == Some(State::Classifying) {
            self.stats.waited_for_classifier += 1;
            self.waiting.insert(d.key.clone(), d);
        } else {
            self.dispatch(d, at);
        }
    }

    fn public_name(&mut self, raw: &str) -> String {
        self.moderator.name(raw).unwrap_or_else(|| ANONYMOUS.into())
    }

    fn check_text(&mut self, d: &mut Donation, at: &Moment) {
        let (ev, t, now) = (&d.ev, self.time(at), at.now);
        let source = ev.source.id();
        if let Err(why) = self.antispam.message(&d.viewer, &ev.message, ev.value, t) {
            d.text = TextState::Hidden;
            bump(&mut self.stats.hidden_text, why);
            self.moderated(at, |m| {
                m.note(&d.key, Some(&ev.user), Some(source), "donation", why, now);
            });
            return;
        }
        let text = Submission {
            id: &d.key,
            text: &ev.message,
            donor: Some(&ev.user),
            source: Some(source),
            kind: "donation",
            meta: Payment {
                viewer: d.viewer.clone(),
                amount: ev.amount,
                currency: ev.currency.clone(),
            },
        };
        let verdict = self.moderated(at, |m| m.submit(text, now));
        self.judged(d, verdict);
    }

    /// Решение по тексту — в донат.
    fn judged(&mut self, d: &mut Donation, verdict: Verdict) {
        d.text = verdict.state.into();
        if d.text == TextState::Hidden {
            let category = verdict.categories.first().map(|c| c.id());
            let why = category.or(verdict.reason.as_deref());
            bump(&mut self.stats.hidden_text, why.unwrap_or("moderation"));
        }
        d.verdict = Some(verdict);
    }

    /// Имя и текст проверены: очередь режиссёра или только оверлей.
    fn dispatch(&mut self, d: Donation, at: &Moment) {
        if let Some(reason) = self.refusal(&d, at) {
            return self.keep_on_overlay(&d, reason, at);
        }
        self.stats.gameplay += 1;
        let verdict = d.verdict.as_ref();
        let state = verdict.map(|v| v.state);
        // режиссёр получает только то, что уже в эфире: иначе — команду без свободного текста, и заказ ждёт выхода
        // текста (resolve_text)
        let pending = matches!(state, Some(State::Delayed | State::Held));
        let text_wait =
            pending && parse_command(&d.ev.message).is_some_and(|c| c.args.has_free_text());
        self.stats.waited_for_text += u64::from(text_wait);
        let released = verdict.filter(|v| v.state == State::Released);
        let message = match released.and_then(|v| v.checked.as_deref()) {
            Some(checked) => world_text(checked),
            None => command_only(&d.ev.message),
        };
        let card = Card {
            viewer: d.viewer.clone(),
            message: d.message().to_string(),
            text: d.text,
        };
        let ev = ViewerEvent {
            user: d.viewer,
            message,
            ..d.ev
        };
        self.director.ingest(&ev, text_wait, self.time(at));
        if self.journaled {
            self.open.insert(d.key.clone());
        }
        self.cards.insert(d.key, card);
    }

    /// Почему донату нельзя в игру.
    fn refusal(&mut self, d: &Donation, at: &Moment) -> Option<&'static str> {
        if let Some(gate) = self.gate(at) {
            return Some(gate.id());
        }
        if d.verdict.as_ref().is_some_and(|v| v.no_event) {
            return Some("moderation");
        }
        let (t, queue) = (self.time(at), self.director.queue_len());
        self.antispam
            .gameplay(&d.viewer, d.ev.value, t, queue)
            .err()
    }

    /// Донат учтён и показан, но в игру не идёт.
    fn keep_on_overlay(&mut self, d: &Donation, reason: &'static str, at: &Moment) {
        let only = &mut self.overlay_only;
        only.count += 1;
        only.value = fixed(only.value + d.ev.value, 2);
        bump(&mut only.by_reason, reason);
        self.record(Record::Closed {
            key: d.key.clone(),
            status: "overlay_only",
        });
        self.publish_overlay_card(d, reason, at);
    }

    /// Донаты с прошлого запуска. До связи с плагином режим сервера неизвестен: провести их сейчас — значит провести как
    /// в CLEAN RUN.
    fn recover(&mut self, at: &Moment) {
        if self.recovering.is_empty() || (!at.link && at.now - self.started < RECOVER_WAIT) {
            return;
        }
        for p in std::mem::take(&mut self.recovering) {
            let reason = if p.sent {
                self.recovery.restart_unconfirmed += 1;
                RESTART_UNCONFIRMED
            } else if at.now - p.at > self.recover {
                self.recovery.restart += 1;
                RESTART
            } else {
                self.recovery.recovered += 1;
                self.paid(p.ev, at);
                continue;
            };
            let blank = p.ev.message.chars().all(is_space);
            let d = Donation {
                key: p.ev.key(),
                viewer: self.public_name(&p.ev.user),
                verdict: None,
                text: if blank {
                    TextState::None
                } else {
                    TextState::Hidden
                },
                ev: p.ev,
            };
            self.keep_on_overlay(&d, reason, at);
        }
        let r = &self.recovery;
        self.log(format!(
            "донаты после перезапуска: заново {}, давно — {}, без подтверждения — {}",
            r.recovered, r.restart, r.restart_unconfirmed
        ));
        self.flush(at);
    }

    // ------------------------------------------------------------------ тексты

    /// Обратиться к модератору и сразу разобрать, что из этого вышло.
    fn moderated<T>(&mut self, at: &Moment, f: impl FnOnce(&mut Moderator<Payment>) -> T) -> T {
        let out = f(&mut self.moderator);
        for e in self.moderator.take_events() {
            self.moderation_event(e, at);
        }
        out
    }

    fn moderation_event(&mut self, e: moderator::Event<Payment>, at: &Moment) {
        use moderator::Event;
        match e {
            Event::Classify { ticket, text } => self.tasks.push(Task::Classify { ticket, text }),
            Event::Verdict { origin, verdict } => {
                let Some(mut d) = self.waiting.remove(&origin.id) else {
                    return;
                };
                self.judged(&mut d, verdict);
                if d.text == TextState::Shown {
                    self.in_card.insert(origin.id);
                }
                self.dispatch(d, at);
                self.flush(at);
            }
            Event::Release {
                origin,
                text,
                say,
                by,
            } => {
                // заказ ждал этого текста: имя немезиды или насмешка — из него, как он вышел
                let args = parse_command(&world_text(&text)).map(|c| c.args);
                if !self.in_card.remove(&origin.id) {
                    let by = if by == AUTO { AUTO } else { "moderator" };
                    self.publish_text(&origin.id, &origin.meta, &text, &say, by);
                }
                self.director
                    .resolve_text(&origin.id, args.as_ref(), self.time(at));
            }
            Event::Final { origin, .. } => {
                self.director.resolve_text(&origin.id, None, self.time(at));
            }
            Event::Notice {
                origin,
                why,
                reason,
                categories,
                ..
            } => {
                self.stats.notices += 1;
                let what = match why {
                    Why::Notify => "внимание",
                    Why::Held => "ждёт модератора",
                };
                let titles: Vec<&str> = categories.iter().map(|c| c.title()).collect();
                let about = if titles.is_empty() {
                    reason.unwrap_or_else(|| "без категории".into())
                } else {
                    titles.join(", ")
                };
                self.log(format!("модерация: {what} — {} ({about})", origin.id));
            }
            Event::Journal(e) => self.tasks.push(Task::Journal(e)),
            Event::Blocklist(list) => self.tasks.push(Task::Blocklist(list)),
        }
    }

    /// Ответ классификатора; Err — причина отказа.
    pub fn classified(&mut self, ticket: u64, answer: Result<Answer, String>, at: &Moment) {
        self.moderated(at, |m| m.classified(ticket, answer, at.now));
    }

    // ------------------------------------------------------------------ шаг

    /// Раз в четверть секунды: тексты, дождавшиеся срока, ворота, очередь режиссёра.
    pub fn tick(&mut self, at: &Moment) {
        self.recover(at);
        self.moderated(at, |m| m.tick(at.now));
        self.cancel_if_closed(at);
        let t = self.time(at);
        for action in self.director.update(t, at.risk(), at.chaos_alive) {
            self.send(action);
        }
        self.flush(at);
    }

    /// Режим сервера сменился: отменить сразу, не дожидаясь [`Self::tick`].
    pub fn mode_changed(&mut self, at: &Moment) {
        self.cancel_if_closed(at);
    }

    /// Ворота закрыты — в очереди ничего живого. Пропала связь — не повод: она вернётся.
    fn cancel_if_closed(&mut self, at: &Moment) {
        let gate = self.gate(at).filter(|g| *g != Gate::UpstreamDown);
        let Some(gate) = gate.filter(|_| self.director.is_live()) else {
            return;
        };
        let n = self.director.cancel_all(gate.id(), self.time(at));
        self.log(format!("донаты: отменено заказов {n} ({})", gate.title()));
        self.flush(at);
    }

    fn send(&mut self, a: Action) {
        let attempt = self.attempts.entry(a.id).or_default();
        *attempt += 1;
        let request_id = format!("{}-{}-{attempt}", self.tag, a.id);
        self.stats.sent += 1;
        for key in self.director.keys_of(a.id) {
            self.record(Record::Sent(key));
        }
        let params = self.world_params(&a.args);
        self.tasks.push(Task::Command {
            order: a.id,
            request_id,
            d: json!({"effect": a.effect.id(), "params": params, "source": "donation", "amount": num(a.value)}),
        });
    }

    /// Аргументы для плагина: текст и имена — если владелец это разрешил, и ещё раз через фильтр.
    fn world_params(&mut self, args: &Args) -> Value {
        let mut p = args.params();
        if !self.show_text_in_world {
            if let Some(p) = p.as_object_mut() {
                p.retain(|k, _| !matches!(k.as_str(), "text" | "name" | "donor"));
            }
            return p;
        }
        match args {
            Args::Nemesis { name, donor, .. } => {
                p["name"] = self.moderator.name(name).into();
                p["donor"] = self.world_donor(donor);
            }
            Args::Taunt { text, donor } => {
                p["text"] = text.as_deref().and_then(|t| self.world_line(t)).into();
                p["donor"] = self.world_donor(donor);
            }
            _ => {}
        }
        p
    }

    fn world_donor(&mut self, donor: &str) -> Value {
        if donor == ANONYMOUS {
            return Value::Null;
        }
        self.moderator.name(donor).into()
    }

    /// Насмешка из разрешённого текста: ещё раз по правилам, и без «выхода из роли» моба.
    fn world_line(&self, text: &str) -> Option<String> {
        self.moderator
            .inline(text, WORLD_LINE, true)
            .filter(|t| is_safe_text(t))
    }

    /// Ответ плагина на команду.
    pub fn answered(&mut self, order: OrderId, ack: &Value, at: &Moment) {
        if ack["ok"] == true {
            self.stats.executed += 1;
            // заказ могли отменить, пока команда шла: тогда плагин сам убрал всё внесённое
            let target = ack["target"].as_str().map(String::from);
            self.director.ack(order, Ok(target));
            self.flush_with(&ack["data"], at);
            return;
        }
        let reason = ack["reason"].as_str().unwrap_or("failed");
        bump(&mut self.stats.failed, reason);
        if FINAL_REFUSALS.contains(&reason) {
            self.director.cancel(order, reason, self.time(at));
        } else {
            self.director.ack(order, Err(reason));
        }
        self.flush(at);
    }

    /// Это chaos.event плагина на нашу команду: вниз его не пересылать — вместо него идёт свой, с id заказа.
    pub fn owns(&mut self, d: &Value) -> bool {
        let rest = d["id"].as_str().and_then(|id| id.strip_prefix(&self.tag));
        let own = rest.is_some_and(|r| r.starts_with('-'));
        self.stats.swallowed += u64::from(own);
        own
    }

    // ------------------------------------------------------------------ выход

    fn log(&mut self, line: String) {
        self.tasks.push(Task::Log(line));
    }

    fn record(&mut self, r: Record) {
        if self.journaled {
            self.tasks.push(Task::Ledger(r));
        }
    }

    fn flush(&mut self, at: &Moment) {
        self.flush_with(&Value::Null, at);
    }

    /// События режиссёра — оверлею; `shown` — подробности исполнения из ответа плагина.
    fn flush_with(&mut self, shown: &Value, at: &Moment) {
        for e in self.director.take_events() {
            match e {
                Event::Donation(e) => self.publish_card(e, at),
                Event::Order(e) => self.publish_order(&e, shown),
            }
        }
        // закрытые режиссёром донаты — в журнал
        let (director, tasks) = (&self.director, &mut self.tasks);
        self.open.retain(|key| {
            let Some(state) = director.state_of(key).filter(|s| s.is_final()) else {
                return true;
            };
            tasks.push(Task::Ledger(Record::Closed {
                key: key.clone(),
                status: state.id(),
            }));
            false
        });
    }

    // ------------------------------------------------------------------ модератор

    /// Действие модератора: approve и remove (id), block (donor или id), unblock (donor или key). Ответ — тело ответа
    /// REST: `{ok: true, …}` или `{ok: false, reason}`.
    pub fn moderate(
        &mut self,
        action: &str,
        body: &Map<String, Value>,
        by: &str,
        at: &Moment,
    ) -> Value {
        let field = |k: &str| {
            let s = body.get(k).and_then(Value::as_str);
            s.filter(|s| (1..=200).contains(&utf16_len(s)))
        };
        let (id, donor, now) = (field("id"), field("donor"), at.now);
        let state = |r: Result<State, Refusal>| match r {
            Ok(state) => json!({"ok": true, "state": state}),
            Err(why) => refused(why.id()),
        };
        let key = |r: Result<String, Refusal>| match r {
            Ok(key) => json!({"ok": true, "key": key}),
            Err(why) => refused(why.id()),
        };
        let who = id.map(Target::Text).or(donor.map(Target::Donor));
        let r = match (action, id, who) {
            ("approve", Some(id), _) => state(self.moderated(at, |m| m.approve(id, by, now))),
            ("remove", Some(id), _) => state(self.moderated(at, |m| m.remove(id, by, now))),
            ("block", _, Some(who)) => {
                let reason = field("reason").map(|s| head(s, 80).to_string());
                key(self.moderated(at, |m| m.block(who, by, reason, now)))
            }
            ("unblock", _, _) if field("key").is_some() || donor.is_some() => {
                key(self.moderated(at, |m| m.unblock(field("key"), donor, by, now)))
            }
            _ => refused("bad_request"),
        };
        self.flush(at);
        r
    }
}

fn refused(reason: &str) -> Value {
    json!({"ok": false, "reason": reason})
}
