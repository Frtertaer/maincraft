//! HTTP и WebSocket на одном порту: REST, статика, проверка контейнера, мост для оверлеев и сайта.

use crate::config::{API_PREFIX, BRIDGE_PATH};
use crate::service::Service;
use crate::{api, log, statics, ws};
use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::Value;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::time::{sleep, timeout};

pub type Response = hyper::Response<Full<Bytes>>;

/// Открытых соединений HTTP сразу (WebSocket после рукопожатия сюда не входит); лишние ждут в очереди ОС.
const MAX_CONNECTIONS: usize = 512;
/// Сколько ждать заголовков следующего запроса.
const HEADER_TIMEOUT: Duration = Duration::from_secs(30);
const BODY_TIMEOUT: Duration = Duration::from_secs(30);
/// Сколько байт сверх предела дочитать, прежде чем ответить 413.
const DISCARD: usize = 1 << 20;

pub async fn accept(service: Arc<Service>, listener: TcpListener) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let slot = slots.clone().acquire_owned().await.expect("не закрывается");
        let io = match listener.accept().await {
            Ok((io, _)) => io,
            Err(e) => {
                // кончились дескрипторы или соединение уже оборвалось: сервис живёт дальше
                log::line(&format!(
                    "соединение не принято: {}",
                    crate::io_error::code(&e)
                ));
                sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let _ = io.set_nodelay(true);
        let service = service.clone();
        tokio::spawn(async move {
            let answer = service_fn(move |req| {
                let service = service.clone();
                async move { Ok::<_, Infallible>(respond(&service, req).await) }
            });
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEADER_TIMEOUT)
                .serve_connection(TokioIo::new(io), answer)
                .with_upgrades()
                .await;
            drop(slot);
        });
    }
}

async fn respond(service: &Arc<Service>, req: Request<Incoming>) -> Response {
    if ws::is_upgrade(req.headers()) {
        return ws::upgrade(service, req);
    }
    let path = req.uri().path();
    let is_api = path
        .strip_prefix(API_PREFIX)
        .is_some_and(|p| p.starts_with('/'));
    if is_api && path != BRIDGE_PATH {
        return api::respond(service, req).await;
    }
    if let Some(res) = statics::respond(service, &req).await {
        return res;
    }
    match req.uri().path() {
        "/health" if req.method() == Method::GET => {
            let mut res = json(StatusCode::OK, &service.with(|core| core.liveness()));
            let plain = HeaderValue::from_static("application/json");
            res.headers_mut().insert(header::CONTENT_TYPE, plain);
            res
        }
        // путь моста без смены протокола
        "/health" | BRIDGE_PATH => {
            let mut res = text(StatusCode::UPGRADE_REQUIRED, "WebSocket only\n");
            let headers = res.headers_mut();
            headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
            headers.insert(header::CONNECTION, HeaderValue::from_static("close"));
            res
        }
        _ => json(
            StatusCode::NOT_FOUND,
            &serde_json::json!({"ok": false, "reason": "not_found"}),
        ),
    }
}

// -------------------------------------------------------------------------------------------------------- ответы

pub fn empty(status: StatusCode) -> Response {
    let mut res = Response::default();
    *res.status_mut() = status;
    res
}

fn with_type(status: StatusCode, body: impl Into<Bytes>, content_type: &'static str) -> Response {
    let mut res = Response::new(Full::new(body.into()));
    *res.status_mut() = status;
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    res
}

pub fn text(status: StatusCode, body: &'static str) -> Response {
    with_type(status, body, "text/plain; charset=utf-8")
}

pub fn json(status: StatusCode, body: &Value) -> Response {
    let body = maincraft_bridge::json::to_string(body);
    with_type(status, body, "application/json; charset=utf-8")
}

pub fn file(body: Vec<u8>, content_type: &'static str) -> Response {
    with_type(StatusCode::OK, body, content_type)
}

/// Тело запроса до max байт; Err — причина отказа и статус.
pub async fn read_body(body: &mut Incoming, max: usize) -> Result<Vec<u8>, (u16, &'static str)> {
    let read = async {
        let mut out: Vec<u8> = Vec::new();
        let mut size = 0;
        while let Some(frame) = body.frame().await {
            let Ok(frame) = frame else {
                return Err((400, "aborted"));
            };
            if let Some(data) = frame.data_ref() {
                size += data.len();
                if size <= max {
                    out.extend_from_slice(data);
                } else if size > max + DISCARD {
                    break;
                }
            }
        }
        if size > max {
            return Err((413, "too_big"));
        }
        Ok(out)
    };
    timeout(BODY_TIMEOUT, read)
        .await
        .unwrap_or(Err((400, "aborted")))
}
