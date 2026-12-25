//! WebSocket для оверлеев и сайта: `/api/v1/bridge` на том же порту, что REST. Кадры разбирает tungstenite, протокол —
//! хаб; здесь рукопожатие, коды закрытия и очередь исходящего.

use crate::http::{empty, Response};
use crate::service::Service;
use futures_util::future::{select, Either};
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use hyper::body::Incoming;
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::upgrade::Upgraded;
use hyper::{Method, Request, StatusCode};
use hyper_util::rt::TokioIo;
use maincraft_bridge::hub::{ClientId, Conn};
use maincraft_bridge::protocol::{close, LIMITS};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::sync::{Notify, OwnedSemaphorePermit};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::WebSocketStream;

type Io = TokioIo<Upgraded>;
type Socket = WebSocketStream<Io>;

/// Сколько ждать ответный кадр закрытия.
const CLOSE_WAIT: Duration = Duration::from_secs(1);
/// Причина закрытия в кадре: не длиннее 123 байт.
const MAX_REASON: usize = 123;

mod code {
    pub const PROTOCOL: u16 = 1002;
    pub const UNSUPPORTED: u16 = 1003;
    pub const NOT_UTF8: u16 = 1007;
    pub const TOO_BIG: u16 = 1009;
}

fn token_in(headers: &HeaderMap, name: header::HeaderName, token: &str) -> bool {
    headers
        .get_all(name)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|t| t.trim().eq_ignore_ascii_case(token))
}

/// Запрос на смену протокола: любой, не только верный WebSocket.
pub fn is_upgrade(headers: &HeaderMap) -> bool {
    headers.contains_key(header::UPGRADE) && token_in(headers, header::CONNECTION, "upgrade")
}

/// Ключ клиента: base64 от 16 байт.
fn is_key(key: &str) -> bool {
    key.strip_suffix("==").is_some_and(|k| {
        k.len() == 22
            && k.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
    })
}

/// Проверить рукопожатие: ключ и место для соединения или отказ.
fn admit(
    service: &Service,
    req: &Request<Incoming>,
) -> Result<(String, OwnedSemaphorePermit), Response> {
    let headers = req.headers();
    let text = |name| {
        headers
            .get(name)
            .and_then(|v: &HeaderValue| v.to_str().ok())
    };
    if req.uri().path() != crate::config::BRIDGE_PATH {
        return Err(refuse(StatusCode::NOT_FOUND));
    }
    let websocket = text(header::UPGRADE).is_some_and(|u| u.eq_ignore_ascii_case("websocket"));
    if req.method() != Method::GET || !websocket {
        return Err(refuse(StatusCode::BAD_REQUEST));
    }
    if text(header::SEC_WEBSOCKET_VERSION) != Some("13") {
        let mut res = refuse(StatusCode::UPGRADE_REQUIRED);
        let version = HeaderValue::from_static("13");
        res.headers_mut()
            .insert(header::SEC_WEBSOCKET_VERSION, version);
        return Err(res);
    }
    let Some(key) = text(header::SEC_WEBSOCKET_KEY).filter(|k| is_key(k)) else {
        return Err(refuse(StatusCode::BAD_REQUEST));
    };
    if let (Some(allowed), Some(origin)) = (&service.cfg.ws_origins, headers.get(header::ORIGIN)) {
        if !allowed.iter().any(|a| a.as_bytes() == origin.as_bytes()) {
            return Err(refuse(StatusCode::FORBIDDEN));
        }
    }
    let Ok(slot) = service.sockets.clone().try_acquire_owned() else {
        let mut res = refuse(StatusCode::SERVICE_UNAVAILABLE);
        res.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("5"));
        return Err(res);
    };
    Ok((key.to_string(), slot))
}

fn refuse(status: StatusCode) -> Response {
    let mut res = empty(status);
    res.headers_mut()
        .insert(header::CONNECTION, HeaderValue::from_static("close"));
    res
}

/// Ответ на запрос WebSocket; само соединение живёт в своей задаче.
pub fn upgrade(service: &Arc<Service>, mut req: Request<Incoming>) -> Response {
    let (key, slot) = match admit(service, &req) {
        Ok(admitted) => admitted,
        Err(refusal) => return refusal,
    };
    let service = service.clone();
    let upgraded = hyper::upgrade::on(&mut req);
    tokio::spawn(async move {
        if let Ok(io) = upgraded.await {
            serve(&service, TokioIo::new(io)).await;
        }
        drop(slot);
    });
    let mut res = empty(StatusCode::SWITCHING_PROTOCOLS);
    let headers = res.headers_mut();
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    let accept = HeaderValue::from_str(&derive_accept_key(key.as_bytes()));
    headers.insert(header::SEC_WEBSOCKET_ACCEPT, accept.expect("base64"));
    res
}

enum Out {
    Text(String),
    Close(u16, String),
}

/// Соединение глазами хаба: отправка — в очередь, пишет в сокет задача клиента.
#[derive(Clone)]
struct Outbox {
    tx: UnboundedSender<Out>,
    /// Байт в очереди: по ним хаб видит, что клиент не успевает.
    queued: Arc<AtomicUsize>,
    closing: Arc<Closing>,
}

#[derive(Default)]
struct Closing {
    started: AtomicBool,
    signal: Notify,
}

impl Closing {
    fn is_started(&self) -> bool {
        self.started.load(Relaxed)
    }

    /// true — закрытие начал этот вызов.
    fn start(&self) -> bool {
        let first = !self.started.swap(true, Relaxed);
        if first {
            self.signal.notify_one();
        }
        first
    }
}

impl Conn for Outbox {
    fn send(&mut self, text: &str) -> bool {
        if self.closing.is_started() {
            return false;
        }
        self.queued.fetch_add(text.len(), Relaxed);
        self.tx.send(Out::Text(text.to_string())).is_ok()
    }

    fn close(&mut self, code: u16, reason: &str) {
        if self.closing.start() {
            let mut end = reason.len().min(MAX_REASON);
            while !reason.is_char_boundary(end) {
                end -= 1;
            }
            let _ = self.tx.send(Out::Close(code, reason[..end].to_string()));
        }
    }

    fn buffered_amount(&self) -> usize {
        self.queued.load(Relaxed)
    }
}

/// Клиент хаба: место в хабе освобождается, как бы ни закончилась задача.
struct Client<'a> {
    service: &'a Service,
    id: ClientId,
}

impl Drop for Client<'_> {
    fn drop(&mut self) {
        self.service.with(|core| core.hub.closed(self.id));
    }
}

async fn serve(service: &Service, io: Io) {
    let config = WebSocketConfig::default()
        .read_buffer_size(4096)
        .write_buffer_size(0)
        .max_message_size(Some(LIMITS.max_frame_bytes))
        .max_frame_size(Some(LIMITS.max_frame_bytes));
    let socket = Socket::from_raw_socket(io, Role::Server, Some(config)).await;
    let (mut sink, mut stream) = socket.split();
    let (tx, outgoing) = unbounded_channel();
    let outbox = Outbox {
        tx,
        queued: Arc::default(),
        closing: Arc::default(),
    };
    let client = Client {
        service,
        id: service.with(|core| core.hub.open(Box::new(outbox.clone()))),
    };
    let talk = async {
        let read = std::pin::pin!(read(&client, &mut stream, outbox.clone()));
        let write = std::pin::pin!(write(&mut sink, outgoing, &outbox));
        match select(read, write).await {
            // собеседник ушёл сам; если закрываем мы, кадр закрытия ещё в очереди
            Either::Left(((), write)) if outbox.closing.is_started() => write.await,
            Either::Left(_) => {}
            // кадр закрытия ушёл: ждём ответный
            Either::Right(((), read)) => read.await,
        }
    };
    let give_up = async {
        outbox.closing.signal.notified().await;
        sleep(CLOSE_WAIT).await;
    };
    let mut stopping = service.stopping();
    let stop = async {
        Service::stopped(&mut stopping).await;
        outbox
            .clone()
            .close(close::GOING_AWAY, "сервер останавливается");
        std::future::pending::<()>().await;
    };
    tokio::select! {
        () = talk => {}
        () = give_up => {}
        () = stop => {}
    }
    drop(client);
    if let Ok(socket) = sink.reunite(stream) {
        let _ = timeout(CLOSE_WAIT, linger(socket.into_inner())).await;
    }
}

/// До конца потока. Нарушение протокола — закрыть с кодом; дальше разбирать нечего.
async fn read(client: &Client<'_>, stream: &mut SplitStream<Socket>, mut outbox: Outbox) {
    while let Some(frame) = stream.next().await {
        let (code, why) = match frame {
            Ok(Message::Text(text)) => {
                if !outbox.closing.is_started() {
                    client
                        .service
                        .with(|core| core.client_message(client.id, &text));
                }
                continue;
            }
            Ok(Message::Binary(_)) => (code::UNSUPPORTED, "только текст".to_string()),
            Ok(_) => continue,
            Err(Error::Capacity(_)) => (
                code::TOO_BIG,
                format!("сообщение больше {} байт", LIMITS.max_frame_bytes),
            ),
            Err(Error::Utf8(_)) => (code::NOT_UTF8, "текст не UTF-8".to_string()),
            Err(Error::Protocol(e)) => (code::PROTOCOL, e.to_string()),
            Err(_) => return,
        };
        outbox.close(code, &why);
    }
}

/// До кадра закрытия или ошибки записи.
async fn write(
    sink: &mut SplitSink<Socket, Message>,
    mut outgoing: UnboundedReceiver<Out>,
    outbox: &Outbox,
) {
    while let Some(out) = outgoing.recv().await {
        match out {
            Out::Text(text) => {
                let bytes = text.len();
                let sent = sink.send(Message::text(text)).await;
                outbox.queued.fetch_sub(bytes, Relaxed);
                if sent.is_err() {
                    break;
                }
            }
            Out::Close(code, reason) => {
                let frame = CloseFrame {
                    code: code.into(),
                    reason: reason.into(),
                };
                let _ = sink.send(Message::Close(Some(frame))).await;
                break;
            }
        }
    }
    outbox.closing.start();
}

/// Дочитать, что собеседник успел прислать: закрыть сокет с непрочитанным — значит оборвать его, не дав прочесть кадр
/// закрытия.
async fn linger(mut io: Io) {
    let mut sink = [0; 4096];
    if io.shutdown().await.is_ok() {
        while matches!(io.read(&mut sink).await, Ok(n) if n > 0) {}
    }
}
