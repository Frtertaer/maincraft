//! Запрос к чужому JSON API — DonationAlerts, LLM. Соединение на каждый запрос. Перенаправления не выполняются: ключ из
//! заголовка не должен уйти на другой адрес. Срок задаёт вызвавший; брошенный запрос закрывает соединение.

use crate::net;
use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
use hyper::body::Bytes;
use hyper::client::conn::http1;
use hyper::header::{self, HeaderName, HeaderValue};
use hyper::{Method, Request, Uri};
use hyper_util::rt::TokioIo;
use maincraft_bridge::json;
use serde_json::Value;
use tokio::task::JoinSet;

/// Почему ответа нет.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// Не соединились или соединение оборвалось: код ошибки, без адреса.
    Network(String),
    Status(u16),
    TooLarge,
    NotJson,
}

/// Ответ 2xx до max байт. С body — запрос с телом JSON.
pub async fn json(
    method: Method,
    url: &str,
    headers: &[(HeaderName, String)],
    body: Option<&Value>,
    max: usize,
) -> Result<Value, Failure> {
    let uri: Uri = url.parse().map_err(|_| network("неверный адрес"))?;
    let request = request(method, &uri, headers, body)?;
    let io = net::connect(&uri).await.map_err(Failure::Network)?;
    let broken = |_| network("соединение оборвалось");
    let (mut sender, connection) = http1::handshake(TokioIo::new(io)).await.map_err(broken)?;
    let mut driver = JoinSet::new();
    driver.spawn(connection);
    let answer = sender.send_request(request).await.map_err(broken)?;
    if !answer.status().is_success() {
        return Err(Failure::Status(answer.status().as_u16()));
    }
    let body = Limited::new(answer.into_body(), max).collect().await;
    let body = body.map_err(|e| match e.is::<LengthLimitError>() {
        true => Failure::TooLarge,
        false => network("соединение оборвалось"),
    })?;
    json::parse(&String::from_utf8_lossy(&body.to_bytes())).map_err(|_| Failure::NotJson)
}

fn network(why: &str) -> Failure {
    Failure::Network(why.to_string())
}

fn request(
    method: Method,
    uri: &Uri,
    headers: &[(HeaderName, String)],
    body: Option<&Value>,
) -> Result<Request<Full<Bytes>>, Failure> {
    let host = uri.authority().map_or("", |a| a.as_str());
    let host = host.rsplit('@').next().unwrap_or(host);
    let mut request = Request::builder()
        .method(method)
        .uri(uri.path_and_query().map_or("/", |p| p.as_str()))
        .header(header::HOST, host)
        .header(header::USER_AGENT, net::AGENT)
        .header(header::ACCEPT, "application/json");
    if body.is_some() {
        request = request.header(header::CONTENT_TYPE, "application/json");
    }
    for (name, value) in headers {
        let mut value = HeaderValue::from_str(value).map_err(|_| network("неверный ключ"))?;
        value.set_sensitive(true);
        request = request.header(name, value);
    }
    let body = body.map(json::to_string).unwrap_or_default();
    request
        .body(Full::new(Bytes::from(body)))
        .map_err(|_| network("неверный адрес"))
}
