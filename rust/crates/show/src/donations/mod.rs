//! Донаты в сервисе: очередь ([`DonationHost`]) и то, что ей нужно снаружи, — файлы, классификатор, DonationAlerts.
//! Что она просит сделать, выполняет [`crate::core::Core::settle`].

pub mod classifier;
pub mod ledger;
pub mod live;
pub mod store;

use crate::config;
use crate::log;
use crate::random;
use ledger::{Ledger, Limits};
use maincraft_donations::host::{Before, DonationHost, Nearby, Options, Via};
use maincraft_donations::Moment;
use maincraft_moderation::moderator::ModeratorOptions;
use maincraft_moderation::Platform;
use serde_json::Value;
use store::{Store, JOURNAL_MAX_BYTES};
use tokio::sync::mpsc::UnboundedSender;

/// Вопрос классификатору о тексте доната.
#[derive(Debug)]
pub struct Question {
    pub ticket: u64,
    pub text: String,
}

pub struct Donations {
    pub host: DonationHost,
    pub ledger: Option<Ledger>,
    pub store: Store,
    pub questions: UnboundedSender<Question>,
    live: Option<live::Status>,
}

impl Donations {
    /// Прочитать стоп-лист и журнал донатов. Err — без них шоу не начинать.
    pub fn open(
        cfg: &config::Donations,
        classifier: bool,
        questions: UnboundedSender<Question>,
        now: i64,
    ) -> Result<Self, String> {
        let m = &cfg.moderation;
        let mut store = Store::new(
            m.blocklist_file.clone(),
            m.journal_file.clone(),
            JOURNAL_MAX_BYTES,
        );
        let blocked = store.load_blocked()?;
        let (ledger, before): (Option<Ledger>, Option<Before>) = match &cfg.ledger_file {
            Some(file) => Ledger::load(file, Limits::default(), now)
                .map(|(ledger, before)| (Some(ledger), Some(before)))?,
            None => (None, None),
        };
        let own_name = std::iter::once(cfg.bot_name.clone());
        let host = DonationHost::new(
            Options {
                trigger_gameplay: cfg.trigger_gameplay,
                show_text_in_world: cfg.show_text_in_world,
                seed: cfg.seed.clone(),
                antispam: cfg.antispam.clone(),
                moderator: ModeratorOptions {
                    policy: m.policy.clone(),
                    classifier,
                    protected_names: own_name.chain(m.protected_names.iter().cloned()).collect(),
                    banwords: cfg.banwords.clone(),
                    params: m.params.clone(),
                    blocked,
                },
                recover: cfg.recover_sec * 1000,
                tag: format!("d{}", random::hex(6)),
                before,
            },
            now,
        )?;
        Ok(Self {
            host,
            ledger,
            store,
            questions,
            live: cfg.donationalerts.is_some().then(|| live::Status::new(now)),
        })
    }

    /// Что случилось с соединением DonationAlerts.
    pub fn donationalerts(&mut self, event: live::Event, at: &Moment) {
        if let Some(status) = &mut self.live {
            status.happened(&event, at.now);
        }
        match event {
            live::Event::Connecting => {}
            live::Event::Subscribed => log::line("DonationAlerts: подписка на донаты есть"),
            live::Event::Donation(e) => {
                self.host.accept(vec![e], Via::DonationAlerts, at);
            }
            live::Event::Lost { reason, retry } => {
                let retry = retry.as_secs_f64();
                log::line(&format!("{reason}; повтор через {retry:.1} с"));
            }
        }
    }

    pub fn status(&self, cfg: &config::Donations, classifier: Option<Value>, at: &Moment) -> Value {
        let near = Nearby {
            webhook: cfg.webhook_secret.is_some(),
            emulator: cfg.emulator,
            donationalerts: self.live.as_ref().map(|live| live.shown(at.now)),
            classifier,
            store: self.store.status(),
            ledger: self.ledger.as_ref().map(Ledger::status),
        };
        self.host.status(at, near)
    }

    /// Что включено — в лог при запуске.
    pub fn describe(&self, cfg: &config::Config, classifier: bool, now: i64) -> [String; 2] {
        let yes = |on: bool| if on { "да" } else { "нет" };
        let has = |on: bool| if on { "есть" } else { "нет" };
        let (d, m) = (&cfg.donations, &cfg.donations.moderation);
        let queue = format!(
            "донаты: очередь включена; в игру — {}, текст в мире — {}; вебхук {}, DonationAlerts {}, эмулятор {}",
            if d.trigger_gameplay { "да (только SHOW MODE)" } else { "нет" },
            yes(d.show_text_in_world),
            has(d.webhook_secret.is_some()),
            has(d.donationalerts.is_some()),
            has(d.emulator),
        );
        let platforms = m.policy.platforms.iter().copied().map(Platform::id);
        let platforms = platforms.collect::<Vec<_>>().join("+");
        let view = self.host.moderation_view(0, None, now);
        let moderation = format!(
            "модерация: площадки {}{}; задержка текста {} с; классификатор {}; стоп-лист {}{}",
            if platforms.is_empty() {
                "без профиля (ядро)"
            } else {
                &platforms
            },
            if m.policy.adult { ", 18+" } else { "" },
            m.params.tts_delay / 1000,
            if classifier {
                format!("есть (ошибка → {})", m.params.on_error.id())
            } else {
                "нет (только правила)".to_string()
            },
            view["status"]["blocked"],
            if cfg.labels.contains_key("ai") {
                "; на оверлее пометка «ИИ»"
            } else {
                ""
            },
        );
        [queue, moderation]
    }
}
