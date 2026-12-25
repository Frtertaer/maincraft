//! Сервис: состояние под одним замком и задачи вокруг него — HTTP, мост плагина, таймеры.

use crate::auth::Auth;
use crate::config::Config;
use crate::core::Core;
use crate::{http, link, log};
use serde_json::{json, Value};
use std::future::Future;
use std::io;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinSet;
use tokio::time::{interval, timeout, MissedTickBehavior};

/// Как часто хаб чистит затихших клиентов.
const TICK: Duration = Duration::from_millis(100);
/// Сколько ждать, пока клиенты закроют соединения при остановке.
const STOP_WAIT: Duration = Duration::from_secs(2);

pub struct Service {
    pub cfg: Config,
    pub auth: Arc<Auth>,
    core: Mutex<Core>,
    /// Места для WebSocket: по одному на соединение.
    pub sockets: Arc<Semaphore>,
    stopping: watch::Sender<bool>,
}

impl Service {
    pub fn new(cfg: Config) -> Self {
        let auth = Arc::new(Auth::new(&cfg));
        Self {
            core: Mutex::new(Core::new(&cfg, auth.clone())),
            sockets: Arc::new(Semaphore::new(cfg.ws_max)),
            stopping: watch::Sender::new(false),
            auth,
            cfg,
        }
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

    /// Станет true, когда сервис останавливается.
    pub fn stopping(&self) -> watch::Receiver<bool> {
        self.stopping.subscribe()
    }

    /// Дождаться остановки сервиса.
    pub async fn stopped(stopping: &mut watch::Receiver<bool>) {
        let _ = stopping.wait_for(|stop| *stop).await;
    }

    /// Состояние для GET /state.
    pub fn state(&self, core: &Core, with_world: bool) -> Value {
        let mut out = core.state(with_world);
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
    /// Не запустился: занят порт, недоступен адрес.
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
pub async fn run(cfg: Config, stop: impl Future<Output = &'static str>) -> Result<(), Failed> {
    let listener = TcpListener::bind((cfg.host.as_str(), cfg.port))
        .await
        .map_err(|e| Failed::Start(listen_error(&e, &cfg)))?;
    let bound = listener
        .local_addr()
        .map_err(|e| Failed::Start(e.to_string()))?;
    let url = format!("http://{}", authority(&cfg.host, bound.port()));
    log::line(&format!(
        "show-сервис: {url} (оверлей: {url}/overlay?token=…, REST: {url}/api/v1/health)"
    ));

    let ws_max = u32::try_from(cfg.ws_max).unwrap_or(u32::MAX);
    let service = Arc::new(Service::new(cfg));
    let mut link = tokio::spawn(link::run(service.clone()));
    let mut tasks = JoinSet::new();
    tasks.spawn(http::accept(service.clone(), listener));
    tasks.spawn(service.clone().ticks());
    if service.cfg.tokens.revoked_file.is_some() {
        tasks.spawn(service.clone().revocations());
    }

    let ended = tokio::select! {
        signal = stop => Ok(signal),
        ended = &mut link => Err(ended.err()),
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
    service.stopping.send_replace(true);
    // все места свободны — все соединения закрыты
    let closed = async {
        tokio::join!(service.sockets.acquire_many(ws_max), link)
            .0
            .is_ok()
    };
    let _ = timeout(STOP_WAIT, closed).await;
    Ok(())
}
