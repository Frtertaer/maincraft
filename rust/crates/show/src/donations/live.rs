//! DonationAlerts вживую (порт `chaos-director/net/donationalerts.js` и `donations/src/da-live.js`): OAuth → WebSocket
//! Centrifugo v2 → подписка на канал донатов. Оборвалось — пауза (1 с, 2 с, 4 с… до минуты, с разбросом) и снова.
//!
//! Протокол — как у официального клиента centrifuge-js 2.8:
//! - ответы и донаты, готовые вместе, сервер кладёт в один кадр, по JSON в строке;
//! - раз в 25 с тишины клиент шлёт ping; за 5 с не пришло ничего — соединение мертво: сокет об этом не узнает, а донаты
//!   молча перестали бы приходить;
//! - отказ приходит полем error, снятая сервером подписка — сообщением типа 3.
//!
//! Токен стримера не попадает ни в состояние, ни в лог: ошибки называют только путь API и код.

use crate::clock::now_ms;
use crate::config::DonationAlerts;
use crate::fetch::{self, Failure};
use crate::net::{self, Socket};
use crate::random;
use futures_util::{SinkExt, StreamExt};
use hyper::header::AUTHORIZATION;
use hyper::Method;
use maincraft_bridge::json::{self, to_js_string, utf16_prefix};
use maincraft_donations::{donationalerts, Rates, ViewerEvent};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::Message;

/// Методы Centrifugo v2; подключение — без метода.
const SUBSCRIBE: u8 = 1;
const PING: u8 = 7;
/// Тип сообщения: сервер снял подписку.
const UNSUBSCRIBED: u8 = 3;
/// Соединение оборвалось без кадра закрытия; в кадре нет кода.
const ABNORMAL: u16 = 1006;
const NO_CODE: u16 = 1005;
const MAX_ANSWER: usize = 1 << 20;
const MAX_ERROR: usize = 120;

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Сколько ждать подписки.
    pub connect: Duration,
    pub retry_min: Duration,
    pub retry_max: Duration,
    /// Сколько тишины до ping и сколько ждать после него.
    pub ping: Duration,
    pub pong: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            connect: Duration::from_secs(15),
            retry_min: Duration::from_secs(1),
            retry_max: Duration::from_secs(60),
            ping: Duration::from_secs(25),
            pong: Duration::from_secs(5),
        }
    }
}

impl Timing {
    /// Пауза перед повтором; spread от 0 до 1 — чтобы не бить в API одновременно со всеми.
    fn pause(&self, attempt: u32, spread: f64) -> Duration {
        let pause = self.retry_min * 2_u32.pow(attempt.min(16));
        pause.min(self.retry_max).mul_f64(0.75 + 0.5 * spread)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Connecting,
    Subscribed,
    Donation(ViewerEvent),
    /// Не подключились или связь потеряна.
    Lost {
        reason: String,
        retry: Duration,
    },
}

/// Состояние соединения для `GET /state`.
#[derive(Debug, Clone)]
pub struct Status {
    state: &'static str,
    since: i64,
    retry_at: Option<i64>,
    last_error: Option<String>,
    connects: u64,
    subscribed: u64,
    received: u64,
    failures: u64,
}

impl Status {
    pub const fn new(now: i64) -> Self {
        Self {
            state: "idle",
            since: now,
            retry_at: None,
            last_error: None,
            connects: 0,
            subscribed: 0,
            received: 0,
            failures: 0,
        }
    }

    pub fn happened(&mut self, event: &Event, now: i64) {
        self.state = match event {
            Event::Connecting => {
                self.connects += 1;
                self.retry_at = None;
                "connecting"
            }
            Event::Subscribed => {
                self.subscribed += 1;
                self.last_error = None;
                "subscribed"
            }
            Event::Donation(_) => {
                self.received += 1;
                return;
            }
            Event::Lost { reason, retry } => {
                self.failures += 1;
                self.last_error = Some(reason.clone());
                self.retry_at = Some(now + retry.as_millis() as i64);
                "retrying"
            }
        };
        self.since = now;
    }

    pub fn shown(&self, now: i64) -> Value {
        json!({
            "enabled": true,
            "state": self.state,
            "since": self.since,
            "nextRetryInMs": self.retry_at.map(|at| (at - now).max(0)),
            "lastError": self.last_error,
            "connects": self.connects,
            "subscribed": self.subscribed,
            // после каждой неудачи — повтор
            "reconnects": self.failures,
            "received": self.received,
            "failures": self.failures,
        })
    }
}

/// Подключаться и получать донаты, пока будущее не бросят.
pub async fn run(
    cfg: &DonationAlerts,
    rates: &Rates,
    timing: Timing,
    mut on: impl FnMut(Event) + Send,
) {
    let mut attempt = 0;
    loop {
        on(Event::Connecting);
        let opening = Session::open(cfg, rates, timing, &mut on);
        let reason = match timeout(timing.connect, opening).await {
            Ok(Ok(mut session)) => {
                attempt = 0;
                on(Event::Subscribed);
                session.donations(&mut on).await
            }
            Ok(Err(why)) => why,
            Err(_) => ours("таймаут подключения"),
        };
        let retry = timing.pause(attempt, random::unit());
        attempt += 1;
        let reason = utf16_prefix(&reason, MAX_ERROR).to_string();
        on(Event::Lost { reason, retry });
        sleep(retry).await;
    }
}

fn ours(why: &str) -> String {
    format!("DonationAlerts: {why}")
}

/// Запрос к REST API.
async fn call(
    cfg: &DonationAlerts,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let headers = [(AUTHORIZATION, format!("Bearer {}", cfg.token.reveal()))];
    let url = format!("{}{path}", cfg.api);
    let answer = fetch::json(method, &url, &headers, body, MAX_ANSWER).await;
    answer.map_err(|why| {
        let why = match why {
            Failure::Network(code) => code,
            Failure::Status(status) => format!("HTTP {status}"),
            Failure::TooLarge => "слишком длинный ответ".into(),
            Failure::NotJson => "ответ не JSON".into(),
        };
        format!("DonationAlerts {path}: {why}")
    })
}

/// Одно подключение. Ошибка любого шага — его конец.
struct Session<'a> {
    socket: Socket,
    rates: &'a Rates,
    timing: Timing,
    channel: String,
    subscribed: bool,
    /// Сообщения уже принятого кадра.
    queue: VecDeque<Value>,
    last_id: u64,
}

impl<'a> Session<'a> {
    async fn open(
        cfg: &DonationAlerts,
        rates: &'a Rates,
        timing: Timing,
        on: &mut (impl FnMut(Event) + Send),
    ) -> Result<Self, String> {
        let user = call(cfg, Method::GET, "/user/oauth", None).await?;
        let user = &user["data"];
        let token = user["socket_connection_token"].as_str();
        let token = token
            .filter(|_| !user["id"].is_null())
            .ok_or("DonationAlerts /user/oauth: нет id или токена сокета")?;
        let socket = net::websocket(&cfg.socket).await;
        let mut session = Self {
            socket: socket.map_err(|why| ours(&format!("ошибка сокета ({why})")))?,
            rates,
            timing,
            channel: format!("$alerts:donation_{}", to_js_string(&user["id"])),
            subscribed: false,
            queue: VecDeque::new(),
            last_id: 0,
        };
        let hello = json!({"params": {"token": token}});
        let hello = session.command(hello, on).await?;
        let ask = json!({"channels": [session.channel], "client": hello["client"]});
        let granted = call(cfg, Method::POST, "/centrifuge/subscribe", Some(&ask)).await?;
        let mut granted = granted["channels"].as_array().into_iter().flatten();
        let grant = granted
            .find(|c| c["channel"] == session.channel)
            .ok_or_else(|| ours("нет токена канала"))?;
        let params = json!({"channel": session.channel, "token": grant["token"]});
        let subscribe = json!({"params": params, "method": SUBSCRIBE});
        session.command(subscribe, on).await?;
        session.subscribed = true;
        Ok(session)
    }

    async fn send(&mut self, mut command: Value) -> Result<u64, String> {
        self.last_id += 1;
        command["id"] = self.last_id.into();
        let text = Message::text(json::to_string(&command));
        match self.socket.send(text).await {
            Ok(()) => Ok(self.last_id),
            Err(_) => Err(self.closed(ABNORMAL)),
        }
    }

    /// Команда и ответ на неё. Донат, пришедший раньше ответа, не теряется.
    async fn command(
        &mut self,
        command: Value,
        on: &mut (impl FnMut(Event) + Send),
    ) -> Result<Value, String> {
        let id = self.send(command).await?;
        loop {
            let mut msg = self.next().await?;
            if !msg["error"].is_null() {
                let code = to_js_string(&msg["error"]["code"]);
                return Err(ours(&format!("отказ Centrifugo (код {code})")));
            }
            if msg["id"] == id {
                return Ok(msg["result"].take());
            }
            self.push(&msg, on)?;
        }
    }

    /// Отдавать донаты до конца соединения; возвращает его причину.
    async fn donations(&mut self, on: &mut (impl FnMut(Event) + Send)) -> String {
        loop {
            let msg = self.next().await;
            if let Err(why) = msg.and_then(|msg| self.push(&msg, on)) {
                return why;
            }
        }
    }

    /// Сообщение сервера: донат, конец подписки или что-то служебное.
    fn push(&self, msg: &Value, on: &mut impl FnMut(Event)) -> Result<(), String> {
        let result = &msg["result"];
        if result["channel"] != self.channel {
            return Ok(());
        }
        if result["type"] == UNSUBSCRIBED {
            return Err(ours("сервер снял подписку"));
        }
        if let Some(e) = donationalerts::parse(msg, now_ms() as f64, self.rates) {
            on(Event::Donation(e));
        }
        Ok(())
    }

    async fn next(&mut self) -> Result<Value, String> {
        loop {
            if let Some(msg) = self.queue.pop_front() {
                return Ok(msg);
            }
            let frame = match timeout(self.timing.ping, self.socket.next()).await {
                Ok(frame) => frame,
                Err(_) => {
                    self.send(json!({"method": PING})).await?;
                    timeout(self.timing.pong, self.socket.next())
                        .await
                        .map_err(|_| ours("сервер не отвечает"))?
                }
            };
            match frame {
                Some(Ok(Message::Text(text))) => {
                    let lines = text.split('\n');
                    self.queue
                        .extend(lines.filter_map(|line| json::parse(line).ok()));
                }
                Some(Ok(Message::Close(frame))) => {
                    return Err(self.closed(frame.map_or(NO_CODE, |f| f.code.into())));
                }
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return Err(self.closed(ABNORMAL)),
            }
        }
    }

    fn closed(&self, code: u16) -> String {
        let early = if self.subscribed {
            ""
        } else {
            " до подписки"
        };
        ours(&format!("сокет закрыт{early} (код {code})"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_doubles_up_to_a_minute() {
        let pause = |attempt, spread| Timing::default().pause(attempt, spread).as_secs_f64();
        assert_eq!([0, 1, 2, 5].map(|n| pause(n, 0.5)), [1.0, 2.0, 4.0, 32.0]);
        assert_eq!([6, 40, u32::MAX].map(|n| pause(n, 0.5)), [60.0; 3]);
        assert_eq!((pause(0, 0.0), pause(0, 1.0)), (0.75, 1.25));
    }

    #[test]
    fn status_tells_when_the_next_attempt_is() {
        let mut status = Status::new(0);
        assert_eq!(status.shown(5)["state"], "idle");
        status.happened(&Event::Connecting, 10);
        let reason = ours("сервер не отвечает");
        let retry = Duration::from_millis(1500);
        status.happened(&Event::Lost { reason, retry }, 100);
        let shown = status.shown(600);
        assert_eq!(shown["state"], "retrying");
        assert_eq!(
            (&shown["since"], &shown["nextRetryInMs"]),
            (&json!(100), &json!(1000))
        );
        assert_eq!(status.shown(9999)["nextRetryInMs"], 0);

        status.happened(&Event::Connecting, 1600);
        let shown = status.shown(1600);
        assert_eq!(shown["nextRetryInMs"], Value::Null);
        assert_eq!(shown["lastError"], "DonationAlerts: сервер не отвечает");
        status.happened(&Event::Subscribed, 1700);
        let shown = status.shown(1800);
        assert_eq!(
            (&shown["state"], &shown["since"]),
            (&json!("subscribed"), &json!(1700))
        );
        assert_eq!(
            (&shown["lastError"], &shown["failures"]),
            (&Value::Null, &json!(1))
        );
    }
}
