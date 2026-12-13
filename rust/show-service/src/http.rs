//! HTTP-сторона сервиса: REST /api/v1/…, WebSocket /api/v1/bridge, /health, статика оверлея.
//! Порядок разбора и ответы — как у Node (`api.js`, `static.js`, `ws-server.js`): сайт, оверлей и проверки не
//! различают реализации.

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::Response;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use tokio::sync::{mpsc, oneshot};

use crate::config::{Config, API_PREFIX, BRIDGE_PATH};
use crate::hub::{Conn, Out};
use crate::keys::{KeyErr, OverlayKeys, PREFIX as KEY_PREFIX};
use crate::protocol::{Role, LIMITS};
use crate::service::{wall_now, Ev, Query, RestControl};
use crate::token::verify_token;

const MAX_BODY: usize = 16 * 1024;
pub const STATIC_PREFIX: &str = "/m/";
pub const OVERLAY_PAGE: &str = "/m/stream-overlay/overlay.html";
/// Веб-панель управления (modules/web-panel): короткий адрес /panel.
pub const PANEL_PAGE: &str = "/m/web-panel/index.html";

pub struct AppState {
    pub cfg: Arc<Config>,
    pub ev: mpsc::UnboundedSender<Ev>,
    pub keys: Arc<OverlayKeys>,
    buckets: Mutex<HashMap<String, (f64, i64)>>,
    next_id: AtomicU64,
}

impl AppState {
    pub fn new(
        cfg: Arc<Config>,
        ev: mpsc::UnboundedSender<Ev>,
        keys: Arc<OverlayKeys>,
    ) -> Arc<AppState> {
        Arc::new(AppState {
            cfg,
            ev,
            keys,
            buckets: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        })
    }
}

/// Проверка токена клиента: HMAC-токен на SHOW_API_SECRET или долгий ключ оверлея (только роль overlay).
pub fn authenticate(
    cfg: &Config,
    keys: &OverlayKeys,
    token: &str,
) -> Result<(Role, String), &'static str> {
    if token.starts_with(KEY_PREFIX) {
        return match keys.lookup(token) {
            Some(name) => Ok((Role::Overlay, format!("key:{name}"))),
            None => Err("bad_signature"),
        };
    }
    let c = verify_token(&cfg.api_secret, token, wall_now() / 1000)?;
    Ok((c.role, c.sub.unwrap_or_default()))
}

pub fn router(st: Arc<AppState>) -> Router {
    Router::new().fallback(handle).with_state(st)
}

fn json_response(
    status: StatusCode,
    body: &Value,
    cors: &[(HeaderValueName, String)],
    head: bool,
) -> Response {
    let text = body.to_string();
    let mut b = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CONTENT_LENGTH, text.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff");
    for (k, v) in cors {
        b = b.header(*k, v.as_str());
    }
    b.body(if head {
        Body::empty()
    } else {
        Body::from(text)
    })
    .unwrap()
}

type HeaderValueName = &'static str;

fn cors_for(cfg: &Config, headers: &HeaderMap) -> Vec<(HeaderValueName, String)> {
    let origin = match headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()) {
        Some(o) => o.to_string(),
        None => return vec![],
    };
    let all = cfg.cors.iter().any(|c| c == "*");
    if !all && !cfg.cors.contains(&origin) {
        return vec![];
    }
    let mut v = vec![
        (
            "access-control-allow-origin",
            if all { "*".to_string() } else { origin },
        ),
        (
            "access-control-allow-headers",
            "authorization, content-type, x-maincraft-signature".to_string(),
        ),
        (
            "access-control-allow-methods",
            "GET, POST, OPTIONS".to_string(),
        ),
        ("access-control-max-age", "600".to_string()),
    ];
    if !all {
        v.push(("vary", "origin".to_string()));
    }
    v
}

pub fn status_for_ack(ack: &Value) -> StatusCode {
    if ack.get("ok").and_then(|o| o.as_bool()) == Some(true) {
        return StatusCode::OK;
    }
    match ack.get("reason").and_then(|r| r.as_str()).unwrap_or("") {
        "bad_mode" | "bad_request" | "bad_source" => StatusCode::BAD_REQUEST,
        "forbidden" => StatusCode::FORBIDDEN,
        "clean_mode" => StatusCode::CONFLICT,
        "rate_limited" => StatusCode::TOO_MANY_REQUESTS,
        "upstream_down" => StatusCode::SERVICE_UNAVAILABLE,
        "timeout" => StatusCode::GATEWAY_TIMEOUT,
        _ => StatusCode::UNPROCESSABLE_ENTITY,
    }
}

/// Разбор строки запроса как URLSearchParams: первое значение каждого имени.
fn query_get(q: Option<&str>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(q.unwrap_or("").as_bytes())
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
}

/// Number(...) из JS для параметров запроса: пусто — 0, мусор — NaN.
fn js_number(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return i64::from_str_radix(h, 16)
            .map(|n| n as f64)
            .unwrap_or(f64::NAN);
    }
    match t {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if t
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-')) =>
        {
            t.parse::<f64>().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

async fn ask(st: &AppState, q: Query) -> Value {
    let (tx, rx) = oneshot::channel();
    if st.ev.send(Ev::Query { q, reply: tx }).is_err() {
        return json!({"ok": false, "reason": "service_error"});
    }
    rx.await
        .unwrap_or_else(|_| json!({"ok": false, "reason": "service_error"}))
}

async fn handle(State(st): State<Arc<AppState>>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let head = method == Method::HEAD;
    let is_upgrade = req.headers().get(header::UPGRADE).is_some();

    if is_upgrade {
        if path != BRIDGE_PATH {
            return plain(StatusCode::NOT_FOUND, "Not Found");
        }
        return ws_upgrade(st, req).await;
    }

    // REST
    if let Some(rest) = path.strip_prefix(API_PREFIX).filter(|r| r.starts_with('/')) {
        if path != BRIDGE_PATH {
            return api(st, req, rest.to_string()).await;
        }
    }
    // статика
    if method == Method::GET || method == Method::HEAD {
        if path == "/overlay" || path == "/overlay/" {
            return overlay_redirect(req.uri().query());
        }
        if path == "/panel" || path == "/panel/" {
            // без параметров: токен панели в адрес не попадает
            return Response::builder()
                .status(StatusCode::FOUND)
                .header(header::LOCATION, PANEL_PAGE)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::empty())
                .unwrap();
        }
        if path.starts_with(STATIC_PREFIX) {
            return serve_static(&st.cfg.static_root, &path, head).await;
        }
    }
    if path != BRIDGE_PATH && path != "/health" {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .body(if head {
                Body::empty()
            } else {
                Body::from(r#"{"ok":false,"reason":"not_found"}"#)
            })
            .unwrap();
    }
    if method == Method::GET && path == "/health" {
        let v = ask(&st, Query::WsHealth).await;
        let text = v.to_string();
        return Response::builder()
            .status(200)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONTENT_LENGTH, text.len())
            .body(Body::from(text))
            .unwrap();
    }
    Response::builder()
        .status(StatusCode::UPGRADE_REQUIRED)
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::UPGRADE, "websocket")
        .header(header::CONNECTION, "close")
        .body(Body::from("WebSocket only\n"))
        .unwrap()
}

fn plain(status: StatusCode, text: &str) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::CONNECTION, "close")
        .body(Body::from(format!("{text}\n")))
        .unwrap()
}

// ---------------------------------------------------------------------- REST

struct Auth {
    role: Role,
    key: String,
    sub: String,
    /// Срок HMAC-токена (Unix, с); у долгого ключа оверлея — нет.
    exp: Option<i64>,
}

fn auth(st: &AppState, headers: &HeaderMap) -> Result<Auth, (StatusCode, &'static str)> {
    let h = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let mut it = h.splitn(2, |c: char| c.is_whitespace());
    let scheme = it.next().unwrap_or("");
    let token = it.next().map(|s| s.trim_start()).unwrap_or("");
    if !scheme.eq_ignore_ascii_case("bearer")
        || token.is_empty()
        || token.chars().any(char::is_whitespace)
    {
        return Err((StatusCode::UNAUTHORIZED, "no_token"));
    }
    match authenticate(&st.cfg, &st.keys, token) {
        Ok((role, sub)) => {
            let exp = if token.starts_with(KEY_PREFIX) {
                None
            } else {
                verify_token(&st.cfg.api_secret, token, wall_now() / 1000)
                    .ok()
                    .map(|c| c.exp)
            };
            Ok(Auth {
                role,
                key: format!("{}:{}", role.as_str(), sub),
                sub,
                exp,
            })
        }
        Err(r) => Err((StatusCode::UNAUTHORIZED, r)),
    }
}

fn allow(st: &AppState, key: &str) -> bool {
    let rate = st.cfg.rest_control_per_sec;
    let t = wall_now();
    let mut m = st.buckets.lock().unwrap();
    if m.len() > 10_000 {
        m.retain(|_, (_, at)| t - *at < 60_000);
    }
    let b = m.entry(key.to_string()).or_insert((rate, t));
    b.0 = (b.0 + ((t - b.1) as f64 / 1000.0) * rate).min(rate);
    b.1 = t;
    if b.0 < 1.0 {
        return false;
    }
    b.0 -= 1.0;
    true
}

enum BodyErr {
    TooBig,
    BadJson,
}

async fn read_json(body: Body) -> Result<Map<String, Value>, BodyErr> {
    let bytes: Bytes = axum::body::to_bytes(body, MAX_BODY)
        .await
        .map_err(|_| BodyErr::TooBig)?;
    if bytes.is_empty() {
        return Ok(Map::new());
    }
    let text = String::from_utf8_lossy(&bytes);
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(m)) => Ok(m),
        _ => Err(BodyErr::BadJson),
    }
}

async fn api(st: Arc<AppState>, req: Request, path: String) -> Response {
    let headers = req.headers().clone();
    let method = req.method().clone();
    let head = method == Method::HEAD;
    let cors = cors_for(&st.cfg, &headers);
    let query = req.uri().query().map(|s| s.to_string());

    if method == Method::OPTIONS {
        let mut b = Response::builder().status(StatusCode::NO_CONTENT);
        for (k, v) in &cors {
            b = b.header(*k, v.as_str());
        }
        return b.body(Body::empty()).unwrap();
    }
    if method == Method::GET && path == "/health" {
        let v = ask(&st, Query::Health).await;
        return json_response(StatusCode::OK, &v, &cors, false);
    }
    if (method == Method::GET || head) && path == "/openapi.yaml" {
        const SPEC: &str = include_str!("../openapi-v1.yaml");
        let mut b = Response::builder()
            .status(200)
            .header(header::CONTENT_TYPE, "application/yaml; charset=utf-8")
            .header(header::CONTENT_LENGTH, SPEC.len())
            .header(header::CACHE_CONTROL, "no-cache")
            .header("x-content-type-options", "nosniff");
        for (k, v) in &cors {
            b = b.header(*k, v.as_str());
        }
        return b
            .body(if head {
                Body::empty()
            } else {
                Body::from(SPEC)
            })
            .unwrap();
    }
    if method == Method::GET && (path == "/state" || path == "/events") {
        if let Err((s, r)) = auth(&st, &headers) {
            return json_response(s, &json!({"ok": false, "reason": r}), &cors, false);
        }
        let v = if path == "/state" {
            ask(
                &st,
                Query::State {
                    world: query_get(query.as_deref(), "world").as_deref() == Some("1"),
                },
            )
            .await
        } else {
            let after = query_get(query.as_deref(), "after")
                .map(|s| js_number(&s))
                .unwrap_or(0.0);
            let limit_raw = query_get(query.as_deref(), "limit")
                .map(|s| js_number(&s))
                .unwrap_or(100.0);
            let limit_raw = if limit_raw.is_nan() || limit_raw == 0.0 {
                100.0
            } else {
                limit_raw
            };
            let limit = limit_raw.clamp(1.0, 200.0);
            let types = query_get(query.as_deref(), "types")
                .filter(|s| !s.is_empty())
                .map(|s| {
                    s.split(',')
                        .map(|x| x.trim().to_string())
                        .filter(|x| !x.is_empty())
                        .collect::<HashSet<String>>()
                });
            ask(
                &st,
                Query::Events {
                    after: if after.is_finite() { after } else { 0.0 },
                    limit: limit as usize,
                    types,
                },
            )
            .await
        };
        return json_response(StatusCode::OK, &v, &cors, false);
    }
    if method == Method::POST && (path == "/mode" || path == "/chaos") {
        let kind = &path[1..];
        let a = match auth(&st, &headers) {
            Ok(a) => a,
            Err((s, r)) => {
                return json_response(s, &json!({"ok": false, "reason": r}), &cors, false)
            }
        };
        // кто может: chaos — app или operator; режим clean ↔ show — только operator (консоль владельца)
        let may = matches!((kind, a.role), (_, Role::Operator) | ("chaos", Role::App));
        if !may {
            return json_response(
                StatusCode::FORBIDDEN,
                &json!({"ok": false, "reason": "forbidden"}),
                &cors,
                false,
            );
        }
        let b = match read_json(req.into_body()).await {
            Ok(b) => b,
            Err(BodyErr::TooBig) => {
                return json_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    &json!({"ok": false, "reason": "too_big"}),
                    &cors,
                    false,
                )
            }
            Err(BodyErr::BadJson) => {
                return json_response(
                    StatusCode::BAD_REQUEST,
                    &json!({"ok": false, "reason": "bad_json"}),
                    &cors,
                    false,
                )
            }
        };
        if kind == "chaos"
            && !b
                .get("effect")
                .and_then(|e| e.as_str())
                .is_some_and(|e| !e.is_empty())
        {
            return json_response(
                StatusCode::BAD_REQUEST,
                &json!({"ok": false, "reason": "bad_request"}),
                &cors,
                false,
            );
        }
        // источник воздействия — до лимита частоты, как в Node: незнакомый — 400 bad_source, плагину ничего
        if kind == "chaos" {
            if let Err(ack) = crate::service::chaos_for_upstream(&b) {
                return json_response(StatusCode::BAD_REQUEST, &ack, &cors, false);
            }
        }
        if !allow(&st, &a.key) {
            return json_response(
                StatusCode::TOO_MANY_REQUESTS,
                &json!({"ok": false, "reason": "rate_limited"}),
                &cors,
                false,
            );
        }
        let c = if kind == "mode" {
            RestControl::Mode(b.get("mode").cloned().unwrap_or(Value::Null))
        } else {
            RestControl::Chaos(b)
        };
        let (tx, rx) = oneshot::channel();
        let ack = if st.ev.send(Ev::Control { c, reply: tx }).is_ok() {
            rx.await
                .unwrap_or_else(|_| json!({"ok": false, "reason": "service_error"}))
        } else {
            json!({"ok": false, "reason": "service_error"})
        };
        return json_response(status_for_ack(&ack), &ack, &cors, false);
    }
    if method == Method::GET && path == "/whoami" {
        let a = match auth(&st, &headers) {
            Ok(a) => a,
            Err((s, r)) => {
                return json_response(s, &json!({"ok": false, "reason": r}), &cors, false)
            }
        };
        let control = matches!(a.role, Role::App | Role::Operator);
        // режим переключает только operator (протокол моста), app — только воздействия
        let mode = a.role == Role::Operator;
        let keys_read = a.role == Role::Operator && st.keys.enabled();
        let dir_on = st.cfg.director.is_some();
        let v = json!({
            "ok": true,
            "role": a.role.as_str(),
            "sub": if a.sub.is_empty() { Value::Null } else { Value::String(a.sub.clone()) },
            "exp": a.exp,
            "modeRole": st.cfg.mode_role.as_str(),
            "can": {
                "mode": mode,
                "chaos": control,
                "overlayKeys": keys_read,
                "overlayKeysManage": keys_read && st.cfg.overlay_keys_manage,
                "director": dir_on && a.role != Role::Overlay,
                "directorManage": dir_on && a.role == Role::Operator,
            },
            "director": { "enabled": dir_on },
            "overlayKeys": { "enabled": st.keys.enabled(), "manage": st.cfg.overlay_keys_manage },
        });
        return json_response(StatusCode::OK, &v, &cors, false);
    }
    if path == "/director" || path == "/director/settings" || path == "/director/restart" {
        return director_api(&st, req, &path, &cors).await;
    }
    if path == "/overlay-keys" || path == "/overlay-keys/revoke" {
        return overlay_keys_api(&st, req, &path, &cors).await;
    }
    if method == Method::POST && path.starts_with("/donations/") {
        return json_response(
            StatusCode::NOT_FOUND,
            &json!({"ok": false, "reason": "webhook_off"}),
            &cors,
            false,
        );
    }
    json_response(
        StatusCode::NOT_FOUND,
        &json!({"ok": false, "reason": "not_found"}),
        &cors,
        head,
    )
}

// ---------------------------------------------------------------------- ИИ-Директор (веб-панель)

/// GET /director — состояние, настройки и последние действия (роли tool, app, operator; не overlay: адрес оверлея
/// лежит в OBS). POST /director/settings {paused, labels, stressMobs, maxAlive, llmDeadlineMs, llmTimeoutMs, reset} и
/// POST /director/restart — только operator. Ключ модели, её адрес, пути и окружение помощника не отдаются.
async fn director_api(
    st: &AppState,
    req: Request,
    path: &str,
    cors: &[(HeaderValueName, String)],
) -> Response {
    let headers = req.headers().clone();
    let method = req.method().clone();
    let a = match auth(st, &headers) {
        Ok(a) => a,
        Err((s, r)) => return json_response(s, &json!({"ok": false, "reason": r}), cors, false),
    };
    let write = match (&method, path) {
        (&Method::GET, "/director") => false,
        (&Method::POST, "/director/settings") | (&Method::POST, "/director/restart") => true,
        _ => {
            return json_response(
                StatusCode::NOT_FOUND,
                &json!({"ok": false, "reason": "not_found"}),
                cors,
                false,
            )
        }
    };
    let allowed = if write {
        a.role == Role::Operator
    } else {
        a.role != Role::Overlay
    };
    if !allowed {
        return json_response(
            StatusCode::FORBIDDEN,
            &json!({"ok": false, "reason": "forbidden"}),
            cors,
            false,
        );
    }
    if !write {
        let v = ask(st, Query::Director).await;
        return json_response(StatusCode::OK, &v, cors, false);
    }
    if st.cfg.director.is_none() {
        return json_response(
            StatusCode::NOT_FOUND,
            &json!({"ok": false, "reason": "director_off"}),
            cors,
            false,
        );
    }
    let b = match read_json(req.into_body()).await {
        Ok(b) => b,
        Err(BodyErr::TooBig) => {
            return json_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                &json!({"ok": false, "reason": "too_big"}),
                cors,
                false,
            )
        }
        Err(BodyErr::BadJson) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                &json!({"ok": false, "reason": "bad_json"}),
                cors,
                false,
            )
        }
    };
    let by = if a.sub.is_empty() {
        "operator".to_string()
    } else {
        a.sub.clone()
    };
    let c = if path == "/director/settings" {
        match crate::director::parse_patch(&b) {
            Ok(patch) => RestControl::DirectorSettings { patch, by },
            Err((reason, field)) => {
                let mut v = json!({"ok": false, "reason": reason});
                if !field.is_empty() {
                    v["field"] = field.into();
                }
                return json_response(StatusCode::BAD_REQUEST, &v, cors, false);
            }
        }
    } else {
        RestControl::DirectorRestart { by }
    };
    if !allow(st, &a.key) {
        return json_response(
            StatusCode::TOO_MANY_REQUESTS,
            &json!({"ok": false, "reason": "rate_limited"}),
            cors,
            false,
        );
    }
    let (tx, rx) = oneshot::channel();
    let ack = if st.ev.send(Ev::Control { c, reply: tx }).is_ok() {
        rx.await
            .unwrap_or_else(|_| json!({"ok": false, "reason": "service_error"}))
    } else {
        json!({"ok": false, "reason": "service_error"})
    };
    let status = if ack.get("ok").and_then(|o| o.as_bool()) == Some(true) {
        StatusCode::OK
    } else if ack.get("reason").and_then(|r| r.as_str()) == Some("director_off") {
        StatusCode::NOT_FOUND
    } else {
        status_for_ack(&ack)
    };
    json_response(status, &ack, cors, false)
}

// ---------------------------------------------------------------------- ключи оверлея (веб-панель)

fn key_err_status(e: &KeyErr) -> StatusCode {
    match e {
        KeyErr::Off | KeyErr::Unknown => StatusCode::NOT_FOUND,
        KeyErr::BadName => StatusCode::BAD_REQUEST,
        KeyErr::NameTaken => StatusCode::CONFLICT,
        KeyErr::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// GET /overlay-keys — список; POST /overlay-keys {name} — новый ключ (один раз в ответе);
/// POST /overlay-keys/revoke {name} — отзыв. Только роль operator; запись — только при SHOW_OVERLAY_KEYS_MANAGE=1.
async fn overlay_keys_api(
    st: &Arc<AppState>,
    req: Request,
    path: &str,
    cors: &[(HeaderValueName, String)],
) -> Response {
    let headers = req.headers().clone();
    let method = req.method().clone();
    let a = match auth(st, &headers) {
        Ok(a) => a,
        Err((s, r)) => return json_response(s, &json!({"ok": false, "reason": r}), cors, false),
    };
    if a.role != Role::Operator {
        return json_response(
            StatusCode::FORBIDDEN,
            &json!({"ok": false, "reason": "forbidden"}),
            cors,
            false,
        );
    }
    if !st.keys.enabled() {
        return json_response(
            StatusCode::NOT_FOUND,
            &json!({"ok": false, "reason": "keys_off"}),
            cors,
            false,
        );
    }
    let write = match (method.clone(), path) {
        (Method::GET, "/overlay-keys") => false,
        (Method::POST, _) => true,
        _ => {
            return json_response(
                StatusCode::NOT_FOUND,
                &json!({"ok": false, "reason": "not_found"}),
                cors,
                false,
            )
        }
    };
    if !write {
        return match st.keys.list() {
            Ok(list) => {
                let keys: Vec<Value> = list
                    .into_iter()
                    .map(|k| json!({"name": k.name, "fp": k.fp}))
                    .collect();
                json_response(
                    StatusCode::OK,
                    &json!({"ok": true, "manage": st.cfg.overlay_keys_manage, "keys": keys}),
                    cors,
                    false,
                )
            }
            Err(e) => {
                if let KeyErr::Io(m) = &e {
                    eprintln!("ключи оверлея: файл не читается: {m}");
                }
                json_response(
                    key_err_status(&e),
                    &json!({"ok": false, "reason": e.reason()}),
                    cors,
                    false,
                )
            }
        };
    }
    if !st.cfg.overlay_keys_manage {
        return json_response(
            StatusCode::FORBIDDEN,
            &json!({"ok": false, "reason": "keys_readonly"}),
            cors,
            false,
        );
    }
    let b = match read_json(req.into_body()).await {
        Ok(b) => b,
        Err(BodyErr::TooBig) => {
            return json_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                &json!({"ok": false, "reason": "too_big"}),
                cors,
                false,
            )
        }
        Err(BodyErr::BadJson) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                &json!({"ok": false, "reason": "bad_json"}),
                cors,
                false,
            )
        }
    };
    let name = b
        .get("name")
        .and_then(|n| n.as_str())
        .unwrap_or("")
        .to_string();
    // свой лимит, отдельный от команд режима и воздействий
    if !allow(st, &format!("keys:{}", a.key)) {
        return json_response(
            StatusCode::TOO_MANY_REQUESTS,
            &json!({"ok": false, "reason": "rate_limited"}),
            cors,
            false,
        );
    }
    let res = if path == "/overlay-keys" {
        st.keys.add(&name).map(|key| {
            let q = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("token", &key)
                .finish();
            json!({"ok": true, "name": name, "key": key, "path": format!("/overlay?{q}")})
        })
    } else {
        st.keys
            .revoke(&name)
            .map(|n| json!({"ok": true, "name": name, "removed": n}))
    };
    match res {
        Ok(v) => {
            println!(
                "{} ключ оверлея «{name}»: {} ({})",
                chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ"),
                if path == "/overlay-keys" {
                    "выдан"
                } else {
                    "отозван"
                },
                a.key
            );
            json_response(StatusCode::OK, &v, cors, false)
        }
        Err(e) => {
            if let KeyErr::Io(m) = &e {
                eprintln!("ключи оверлея: файл не записан: {m}");
            }
            json_response(
                key_err_status(&e),
                &json!({"ok": false, "reason": e.reason()}),
                cors,
                false,
            )
        }
    }
}

// ---------------------------------------------------------------------- статика

fn mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        _ => return None,
    })
}

/// Путь /m/… → файл под root или None (запрещено).
pub fn resolve_static(root: &Path, pathname: &str) -> Option<PathBuf> {
    let rel_enc = pathname.strip_prefix(STATIC_PREFIX)?;
    if !percent_ok(rel_enc) {
        return None;
    }
    let rel = percent_encoding::percent_decode_str(rel_enc)
        .decode_utf8()
        .ok()?
        .into_owned();
    if rel.is_empty() || rel.contains('\0') || rel.contains('\\') {
        return None;
    }
    if rel.split('/').any(|p| {
        p.is_empty()
            || p == "."
            || p == ".."
            || p.starts_with('.')
            || p == "test"
            || p == "node_modules"
    }) {
        return None;
    }
    let file = root.join(&rel);
    mime(&file)?;
    if file.components().any(|c| matches!(c, Component::ParentDir)) || !file.starts_with(root) {
        return None;
    }
    Some(file)
}

/// decodeURIComponent бросает на % без двух шестнадцатеричных цифр.
fn percent_ok(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 >= b.len() || !(b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit()) {
                return false;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    true
}

fn overlay_redirect(query: Option<&str>) -> Response {
    let mut pairs: Vec<(String, String)> =
        url::form_urlencoded::parse(query.unwrap_or("").as_bytes())
            .into_owned()
            .collect();
    if !pairs.iter().any(|(k, _)| k == "source") {
        pairs.push(("source".into(), "live".into()));
    }
    let q = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish();
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, format!("{OVERLAY_PAGE}?{q}"))
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap()
}

async fn serve_static(root: &Path, pathname: &str, head: bool) -> Response {
    let file = match resolve_static(root, pathname) {
        Some(f) => f,
        None => {
            return Response::builder()
                .status(403)
                .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(Body::from("forbidden\n"))
                .unwrap()
        }
    };
    let not_found = || {
        Response::builder()
            .status(404)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(Body::from("not found\n"))
            .unwrap()
    };
    match tokio::fs::metadata(&file).await {
        Ok(m) if m.is_file() => {}
        Ok(_) => return not_found(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return not_found(),
        Err(_) => {
            return Response::builder()
                .status(500)
                .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(Body::from("error\n"))
                .unwrap()
        }
    }
    // ссылка наружу корня не отдаётся
    match tokio::fs::canonicalize(&file).await {
        Ok(real) if real.starts_with(root) => {}
        _ => return not_found(),
    }
    match tokio::fs::read(&file).await {
        Ok(body) => Response::builder()
            .status(200)
            .header(
                header::CONTENT_TYPE,
                mime(&file).unwrap_or("application/octet-stream"),
            )
            .header(header::CONTENT_LENGTH, body.len())
            .header(header::CACHE_CONTROL, "no-cache")
            .header("x-content-type-options", "nosniff")
            .body(if head {
                Body::empty()
            } else {
                Body::from(body)
            })
            .unwrap(),
        Err(_) => not_found(),
    }
}

// ---------------------------------------------------------------------- WebSocket

const WS_READ_BUFFER: usize = 4096;

async fn ws_upgrade(st: Arc<AppState>, req: Request) -> Response {
    let (mut parts, _body) = req.into_parts();
    if parts.method != Method::GET {
        return plain(StatusCode::BAD_REQUEST, "Bad Request");
    }
    if parts
        .headers
        .get(header::SEC_WEBSOCKET_VERSION)
        .map(|v| v.as_bytes())
        != Some(b"13")
    {
        let mut r = plain(StatusCode::UPGRADE_REQUIRED, "Upgrade Required");
        r.headers_mut().insert(
            header::SEC_WEBSOCKET_VERSION,
            HeaderValue::from_static("13"),
        );
        return r;
    }
    if let (Some(allow), Some(origin)) = (
        &st.cfg.ws_origins,
        parts
            .headers
            .get(header::ORIGIN)
            .and_then(|o| o.to_str().ok()),
    ) {
        if !allow.iter().any(|a| a == origin) {
            return plain(StatusCode::FORBIDDEN, "Forbidden");
        }
    }
    let up = match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(u) => u,
        Err(_) => return plain(StatusCode::BAD_REQUEST, "Bad Request"),
    };
    let id = st.next_id.fetch_add(1, Ordering::Relaxed);
    // Входящие от клиентов — hello, ping и команды (сотни байт), поэтому буфер чтения маленький: по умолчанию
    // 128 КиБ выделяются на каждое соединение, и 500 оверлеев съедали 64 МиБ из лимита контейнера в 128 МиБ.
    // Кадр до 64 КиБ всё равно читается целиком (буфер растёт по необходимости).
    up.read_buffer_size(WS_READ_BUFFER)
        .write_buffer_size(0)
        .max_message_size(LIMITS.max_frame_bytes)
        .max_frame_size(LIMITS.max_frame_bytes)
        .on_upgrade(move |socket| client_socket(st, id, socket))
}

async fn client_socket(st: Arc<AppState>, id: u64, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (conn, mut rx) = Conn::new();
    let buffered = conn.buffered.clone();
    let self_tx = conn.tx.clone();
    if st.ev.send(Ev::WsOpen { id, conn }).is_err() {
        return;
    }
    let (closed_tx, mut closed_rx) = oneshot::channel::<()>();
    let writer = tokio::spawn(async move {
        while let Some(o) = rx.recv().await {
            match o {
                Out::Text(t) => {
                    let n = t.len();
                    let ok = sink.send(Message::Text(t.into())).await.is_ok();
                    buffered.fetch_sub(n.min(buffered.load(Ordering::Relaxed)), Ordering::Relaxed);
                    if !ok {
                        break;
                    }
                }
                Out::Close(code, reason) => {
                    let reason: String = truncate_reason(&reason);
                    let _ = sink
                        .send(Message::Close(Some(CloseFrame {
                            code,
                            reason: reason.into(),
                        })))
                        .await;
                    // дождаться ответного кадра (или читателя) не дольше секунды
                    let _ = tokio::time::timeout(Duration::from_secs(1), &mut closed_rx).await;
                    let _ = sink.close().await;
                    break;
                }
            }
        }
    });
    let mut closed_tx = Some(closed_tx);
    while let Some(m) = stream.next().await {
        match m {
            Ok(Message::Text(t)) => {
                if st
                    .ev
                    .send(Ev::WsText {
                        id,
                        text: t.to_string(),
                    })
                    .is_err()
                {
                    break;
                }
            }
            Ok(Message::Binary(_)) => {
                let _ = self_tx.send(Out::Close(1003, "только текст".into()));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(e) => {
                // слишком большое сообщение — 1009, как у Node
                let s = e.to_string();
                if s.contains("too long") || s.contains("Space limit") || s.contains("size") {
                    let _ = self_tx.send(Out::Close(
                        1009,
                        format!("сообщение больше {} байт", LIMITS.max_frame_bytes),
                    ));
                }
                break;
            }
        }
    }
    if let Some(c) = closed_tx.take() {
        let _ = c.send(());
    }
    let _ = st.ev.send(Ev::WsClosed { id });
    // Писатель ждёт, пока закроются все отправители. Свой отпускаем сразу: иначе каждое закрытое клиентом
    // соединение (с буферами) висело ещё 2 с, и при частых переподключениях память росла до сотен МиБ.
    drop(self_tx);
    let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
}

/// Причина закрытия — не длиннее 123 байт (предел кадра закрытия), по границе символа.
fn truncate_reason(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        if out.len() + ch.len_utf8() > 123 {
            break;
        }
        out.push(ch);
    }
    out
}

pub async fn serve(
    listener: tokio::net::TcpListener,
    st: Arc<AppState>,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let app = router(st);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_paths() {
        let root = PathBuf::from("/srv/modules");
        assert_eq!(
            resolve_static(&root, "/m/stream-overlay/overlay.html"),
            Some(root.join("stream-overlay/overlay.html"))
        );
        for bad in [
            "/m/../secret.js",
            "/m/stream-overlay/%2e%2e/x.js",
            "/m/.env.js",
            "/m/x/test/a.js",
            "/m/node_modules/a.js",
            "/m/a//b.js",
            "/m/a.txt",
            "/m/a%5cb.js",
            "/m/a%00.js",
            "/m/%zz.js",
            "/m/",
        ] {
            assert_eq!(resolve_static(&root, bad), None, "{bad}");
        }
    }

    #[test]
    fn overlay_redirect_keeps_query() {
        let r = overlay_redirect(Some("token=a+b&stats=1"));
        assert_eq!(
            r.headers()[header::LOCATION],
            "/m/stream-overlay/overlay.html?token=a+b&stats=1&source=live"
        );
        let r = overlay_redirect(Some("source=demo"));
        assert_eq!(
            r.headers()[header::LOCATION],
            "/m/stream-overlay/overlay.html?source=demo"
        );
        let r = overlay_redirect(None);
        assert_eq!(
            r.headers()[header::LOCATION],
            "/m/stream-overlay/overlay.html?source=live"
        );
    }

    #[test]
    fn ack_status() {
        assert_eq!(status_for_ack(&json!({"ok": true})), StatusCode::OK);
        assert_eq!(
            status_for_ack(&json!({"ok": false, "reason": "clean_mode"})),
            StatusCode::CONFLICT
        );
        assert_eq!(
            status_for_ack(&json!({"ok": false, "reason": "no_room"})),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn numbers_like_js() {
        assert_eq!(js_number(""), 0.0);
        assert_eq!(js_number("12"), 12.0);
        assert!(js_number("abc").is_nan());
        assert_eq!(js_number("0x10"), 16.0);
    }
}
