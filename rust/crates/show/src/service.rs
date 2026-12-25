//! Сервис: состояние под одним замком и задачи вокруг него — HTTP, мост плагина, донаты, таймеры.

use crate::auth::Auth;
use crate::clock::now_ms;
use crate::config::Config;
use crate::core::Core;
use crate::donations::classifier::Classifier;
use crate::donations::{live, Donations, Question};
use crate::{director, http, link, log};
use serde_json::{json, Value};
use std::future::Future;
use std::io;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::process::Child;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinSet;
use tokio::time::{interval, timeout, MissedTickBehavior};

/// Как часто хаб чистит затихших клиентов.
const TICK: Duration = Duration::from_millis(100);
/// Шаг очереди донатов.
const DONATIONS_TICK: Duration = Duration::from_millis(250);
/// Сколько ждать, пока клиенты закроют соединения при остановке.
const STOP_WAIT: Duration = Duration::from_secs(2);

pub struct Service {
    pub cfg: Config,
    pub auth: Arc<Auth>,
    core: Mutex<Core>,
    /// Места для WebSocket: по одному на соединение.
    pub sockets: Arc<Semaphore>,
    /// Классификатор текстов; None — только правила.
    classifier: Option<Classifier>,
    stopping: watch::Sender<bool>,
}

impl Service {
    /// Err — нечитаемы файлы, без которых шоу не начинать.
    pub fn new(cfg: Config, questions: UnboundedSender<Question>) -> Result<Self, String> {
        let auth = Arc::new(Auth::new(&cfg));
        let (d, now) = (&cfg.donations, now_ms());
        let llm = d.moderation.classifier.clone();
        let classifier = llm.filter(|llm| d.enabled && llm.enabled());
        let classifier = classifier.map(Classifier::new);
        let mut donations = None;
        if d.enabled {
            let queue = Donations::open(d, classifier.is_some(), questions, now)?;
            for line in queue.describe(&cfg, classifier.is_some(), now) {
                log::line(&line);
            }
            donations = Some(queue);
        }
        Ok(Self {
            core: Mutex::new(Core::new(&cfg, auth.clone(), donations)),
            sockets: Arc::new(Semaphore::new(cfg.ws_max)),
            classifier,
            stopping: watch::Sender::new(false),
            auth,
            cfg,
        })
    }

    /// Изменить состояние под замком и отдать клиентам, что из этого вышло. Не для кода с `await`.
    ///
    /// Паника в одном запросе не останавливает сервис: замок после неё берётся как есть.
    pub fn with<T>(&self, f: impl FnOnce(&mut Core) -> T) -> T {
        let mut core = self.core.lock().unwrap_or_else(PoisonError::into_inner);
        let out = f(&mut core);
        core.settle();
        out
    }

    /// То же, но паника в f остаётся в ней: один запрос или донат не стоит остальных. None — она случилась.
    pub fn guarded<T>(&self, what: &str, f: impl FnOnce(&mut Core) -> T) -> Option<T> {
        let out = catch_unwind(AssertUnwindSafe(|| self.with(f)));
        if out.is_err() {
            log::line(&format!("внутренняя ошибка: {what}"));
        }
        out.ok()
    }

    /// Станет true, когда сервис останавливается.
    pub fn stopping(&self) -> watch::Receiver<bool> {
        self.stopping.subscribe()
    }

    /// Дождаться остановки сервиса.
    pub async fn stopped(stopping: &mut watch::Receiver<bool>) {
        let _ = stopping.wait_for(|stop| *stop).await;
    }

    /// Счётчики классификатора; None — его нет.
    pub fn classifier_stats(&self) -> Option<Value> {
        self.classifier.as_ref().map(Classifier::stats)
    }

    /// Состояние для GET /state.
    pub fn state(&self, core: &mut Core, with_world: bool) -> Value {
        let mut out = core.state(with_world);
        let donations =
            core.donations(|d, at| d.status(&self.cfg.donations, self.classifier_stats(), at));
        out.insert(
            "donations".into(),
            donations.unwrap_or_else(|| json!({"enabled": false})),
        );
        let tokens = json!({
            "overlayMaxDays": self.cfg.tokens.overlay_max_days,
            "revoked": self.auth.revoked().status(),
            "closedByRevocation": core.hub.stats.revoked.unwrap_or(0),
        });
        out.insert("tokens".into(), tokens);
        Value::Object(out)
    }

    async fn ticks(self: Arc<Self>) {
        let mut every = interval(TICK);
        every.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            self.with(Core::tick);
        }
    }

    async fn donation_ticks(self: Arc<Self>) {
        let mut every = interval(DONATIONS_TICK);
        every.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            self.guarded("шаг очереди донатов", |core| {
                core.donations(|d, at| d.host.tick(at));
            });
        }
    }

    /// Живое соединение DonationAlerts.
    async fn donationalerts(self: Arc<Self>) {
        let cfg = &self.cfg.donations;
        let Some(da) = &cfg.donationalerts else {
            return;
        };
        let on = |event| {
            self.guarded("донат DonationAlerts", |core| {
                core.donations(|d, at| d.donationalerts(event, at));
            });
        };
        live::run(da, &cfg.rates, live::Timing::default(), on).await;
    }

    /// Ответы классификатора: каждый вопрос — своя задача, сколько их идёт сразу, решает клиент LLM.
    async fn classify(self: Arc<Self>, mut questions: UnboundedReceiver<Question>) {
        let mut asked = JoinSet::new();
        while let Some(q) = questions.recv().await {
            while asked.try_join_next().is_some() {}
            let service = self.clone();
            asked.spawn(async move {
                let Some(classifier) = &service.classifier else {
                    return;
                };
                let answer = classifier.classify(&q.text).await;
                service.guarded("решение классификатора", |core| {
                    core.donations(|d, at| d.host.classified(q.ticket, answer, at));
                });
            });
        }
    }

    /// Новый процесс ИИ-Директора; None — Директор выключен.
    fn spawn_director(&self) -> Option<Result<Child, String>> {
        let cfg = self.cfg.director.as_ref()?;
        Some(director::spawn(cfg, &self.cfg.static_root))
    }

    /// Процесс ИИ-Директора: его сообщения — клиентам, состояние — в GET /state.
    async fn direct(self: Arc<Self>, first: Child) {
        let again = || self.spawn_director().expect("Директор включён");
        let on = |event| {
            self.guarded("сообщение Директора", |core| {
                core.director(event)
            });
        };
        let timing = director::Timing::default();
        director::run(first, again, timing, self.stopping(), on).await;
    }

    /// Файл отзыва: дописанный jti закрывает соединения без перезапуска.
    async fn revocations(self: Arc<Self>) {
        let mut every = interval(self.cfg.tokens.revoked_poll);
        every.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            let added = self.auth.revoked().refresh();
            if !added.is_empty() {
                self.with(|core| core.revoke(&added));
            }
        }
    }
}

/// Почему сервис не работает.
pub enum Failed {
    /// Не запустился: занят порт, недоступен адрес, нечитаем файл.
    Start(String),
    /// Остановилась задача, без которой он бесполезен.
    Inside(String),
}

/// Порт занят или адрес недоступен: причина словами Node.
fn listen_error(e: &io::Error, cfg: &Config) -> String {
    let code = crate::io_error::code(e);
    let what = match e.kind() {
        io::ErrorKind::AddrInUse => "address already in use",
        io::ErrorKind::PermissionDenied => "permission denied",
        _ => "address not available",
    };
    format!("listen {code}: {what} {}", authority(&cfg.host, cfg.port))
}

fn authority(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

/// Работать до stop.
///
/// Порт занимается раньше, чем читаются файлы: второй экземпляр на том же порту не тронет журнал донатов первого.
pub async fn run(cfg: Config, stop: impl Future<Output = &'static str>) -> Result<(), Failed> {
    let listener = TcpListener::bind((cfg.host.as_str(), cfg.port))
        .await
        .map_err(|e| Failed::Start(listen_error(&e, &cfg)))?;
    let bound = listener
        .local_addr()
        .map_err(|e| Failed::Start(e.to_string()))?;
    let url = format!("http://{}", authority(&cfg.host, bound.port()));
    let ws_max = u32::try_from(cfg.ws_max).unwrap_or(u32::MAX);
    let (ask, questions) = unbounded_channel();
    let service = Arc::new(Service::new(cfg, ask).map_err(Failed::Start)?);
    let director = service.spawn_director().transpose();
    let director = director.map_err(|why| Failed::Start(format!("Директор: {why}")))?;
    log::line(&format!(
        "show-сервис: {url} (оверлей: {url}/overlay?token=…, REST: {url}/api/v1/health)"
    ));

    // при остановке прощаются сами: мост — кадром закрытия, Директор — со своим процессом
    let mut leaving = JoinSet::new();
    leaving.spawn(link::run(service.clone()));
    if let Some(process) = director {
        leaving.spawn(service.clone().direct(process));
    }
    let mut tasks = JoinSet::new();
    tasks.spawn(http::accept(service.clone(), listener));
    tasks.spawn(service.clone().ticks());
    if service.cfg.tokens.revoked_file.is_some() {
        tasks.spawn(service.clone().revocations());
    }
    let donations = &service.cfg.donations;
    if donations.enabled {
        tasks.spawn(service.clone().donation_ticks());
        if service.classifier.is_some() {
            tasks.spawn(service.clone().classify(questions));
        }
        if donations.donationalerts.is_some() {
            tasks.spawn(service.clone().donationalerts());
        }
    }

    let ended = tokio::select! {
        signal = stop => Ok(signal),
        ended = leaving.join_next() => Err(ended.and_then(Result::err)),
        ended = tasks.join_next() => Err(ended.and_then(Result::err)),
    };
    let signal = ended.map_err(|why| {
        // сами эти задачи не заканчиваются: ошибка в коде. Перезапуск процесса честнее, чем сервис без моста
        let why = why.map_or(String::new(), |e| format!(": {e}"));
        Failed::Inside(format!(
            "внутренняя ошибка, задача сервиса остановилась{why}"
        ))
    })?;
    log::line(&format!("{signal}: останавливаюсь"));
    // порт закрывается сразу: вебхук, пришедший во время остановки, посредник повторит, а не потеряет
    drop(tasks);
    service.stopping.send_replace(true);
    let closed = async {
        // все места свободны — все соединения закрыты
        let _ = service.sockets.acquire_many(ws_max).await;
        while leaving.join_next().await.is_some() {}
    };
    let _ = timeout(STOP_WAIT, closed).await;
    Ok(())
}
