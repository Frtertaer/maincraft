//! Сокет моста плагина: подключиться, представиться, читать до разрыва, подождать, снова подключиться. Все решения
//! (пауза, повтор команд, конец по 4401) — в `upstream.rs`.

use crate::clock::now_ms;
use crate::net;
use crate::service::Service;
use futures_util::{SinkExt, StreamExt};
use hyper::Uri;
use maincraft_bridge::protocol::{close, LIMITS};
use std::future::pending;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc::unbounded_channel;
use tokio::sync::watch;
use tokio::time::{interval_at, sleep, timeout, Instant};
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{client_async_with_config, WebSocketStream};

type Socket = WebSocketStream<Box<dyn net::Stream>>;

/// Соединение оборвалось без кадра закрытия.
const ABNORMAL: u16 = 1006;
/// Кадры плагина — до 64 КиБ; запас на чужую реализацию моста.
const MAX_MESSAGE: usize = 1 << 20;
const CLOSE_WAIT: Duration = Duration::from_secs(1);

const fn ms(x: f64) -> Duration {
    Duration::from_millis(x as u64)
}

/// До остановки сервиса.
pub async fn run(service: Arc<Service>) {
    let mut stop = service.stopping();
    loop {
        let code = connection(&service, &mut stop).await;
        if *stop.borrow() {
            break;
        }
        let pause = service.with(|core| core.link().closed(code, now_ms()));
        let wait = async {
            match pause {
                Some(pause) => sleep(pause).await,
                // токен не подошёл: сервис живёт дальше и показывает это в health
                None => pending().await,
            }
        };
        tokio::select! {
            () = wait => {}
            () = Service::stopped(&mut stop) => break,
        }
    }
    service.with(|core| core.link().stop(now_ms()));
}

/// Одно соединение: код, с которым оно закончилось.
async fn connection(service: &Service, stop: &mut watch::Receiver<bool>) -> u16 {
    service.with(|core| core.link().connecting(now_ms()));
    let opened = tokio::select! {
        opened = timeout(ms(LIMITS.connect_timeout_ms), open(&service.cfg.upstream.url)) => opened,
        () = Service::stopped(stop) => return close::NORMAL,
    };
    match opened {
        Ok(Ok(socket)) => talk(service, socket, stop).await,
        _ => ABNORMAL,
    }
}

async fn open(url: &str) -> Result<Socket, String> {
    let uri: Uri = url.parse().map_err(|_| "адрес".to_string())?;
    let io = net::connect(&uri).await?;
    let config = WebSocketConfig::default()
        .read_buffer_size(16 * 1024)
        .write_buffer_size(0)
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let (socket, _) = client_async_with_config(uri, io, Some(config))
        .await
        .map_err(|e| e.to_string())?;
    Ok(socket)
}

async fn talk(service: &Service, mut socket: Socket, stop: &mut watch::Receiver<bool>) -> u16 {
    let (tx, mut outgoing) = unbounded_channel();
    service.with(|core| core.link().connected(tx, now_ms()));
    let every = ms(LIMITS.ping_every_ms);
    let mut ping = interval_at(Instant::now() + every, every);
    let mut code = ABNORMAL;
    loop {
        tokio::select! {
            frame = socket.next() => match frame {
                Some(Ok(Message::Text(text))) => {
                    service.with(|core| core.link().receive(&text, now_ms()));
                }
                // ответный кадр закрытия уходит при следующем чтении
                Some(Ok(Message::Close(frame))) => code = frame.map_or(1005, |f| f.code.into()),
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return code,
            },
            Some(text) = outgoing.recv() => {
                let sent = timeout(ms(LIMITS.timeout_ms), socket.send(Message::text(text))).await;
                if !matches!(sent, Ok(Ok(()))) {
                    return code;
                }
            }
            _ = ping.tick() => {
                if !service.with(|core| core.link().ping(now_ms())) {
                    return finish(socket, close::TIMEOUT, "тишина").await;
                }
            }
            () = Service::stopped(stop) => {
                return finish(socket, close::NORMAL, "клиент закрыт").await;
            }
        }
    }
}

async fn finish(mut socket: Socket, code: u16, reason: &'static str) -> u16 {
    let frame = CloseFrame {
        code: code.into(),
        reason: reason.into(),
    };
    let _ = timeout(CLOSE_WAIT, socket.close(Some(frame))).await;
    code
}
