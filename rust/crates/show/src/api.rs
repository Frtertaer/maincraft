//! REST API (`/api/v1/…`), полное описание — docs/WEB_API.md.
//!
//! Токены — те же, что у WebSocket: роль overlay или tool читает, app (сайт) управляет шоу, operator (консоль владельца)
//! — то же и режим clean ↔ show, moderator — тексты зрителей. Заголовок `Authorization: Bearer <токен>`; cookie не
//! используются, поэтому CORS открыт по умолчанию. Тело — JSON до 16 КБ.
//!
//! Порядок проверок у всех маршрутов один ([`ROUTES`]): функция выключена → 404 с причиной; токен и роль → 401 или 403;
//! тело; обработчик (паника в нём — 500 service_error, сервис работает дальше).

use crate::clock::now_ms;
use crate::config::{Config, API_PREFIX, REST_CONTROL_PER_SEC};
use crate::core::{refusal, Core};
use crate::http::{self, Response};
use crate::service::Service;
use crate::{chaos_source, log};
use hyper::body::Incoming;
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, StatusCode};
use maincraft_bridge::json::{self, string_to_number, to_js_string};
use maincraft_bridge::protocol::is_mode;
use maincraft_moderation::uni::is_space;
use serde_json::{json, Map, Value};
use std::panic::{catch_unwind, AssertUnwindSafe};
use tokio::sync::oneshot;

const MAX_BODY: usize = 16 * 1024;

/// Кто меняет режим: только консоль владельца.
const MODE_ROLES: &[&str] = &["operator"];
/// Кто управляет шоу: сайт и консоль владельца.
const CONTROL_ROLES: &[&str] = &["app", "operator"];

/// Токен маршрута.
enum Access {
    /// Без токена.
    Open,
    /// Любая роль с верной подписью.
    Token,
    Roles(&'static [&'static str]),
}

/// Ответ обработчика.
enum Answer {
    Now(u16, Value),
    /// Команда ушла плагину: ответ — его ack.
    Ack(oneshot::Receiver<Value>),
}

/// Запрос после всех проверок.
struct Call<'a> {
    service: &'a Service,
    query: Vec<(String, String)>,
    /// `роль:sub` — ключ лимита.
    caller: String,
    body: Map<String, Value>,
}

impl Call<'_> {
    fn query(&self, name: &str) -> Option<&str> {
        self.query
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    /// Число из адреса, как `Number()` в JavaScript.
    fn number(&self, name: &str) -> Option<f64> {
        self.query(name).map(string_to_number)
    }

    /// Сколько записей отдать: ноль и не число — как не задано.
    fn limit(&self, name: &str, default: f64, max: f64) -> f64 {
        let asked = self.number(name).filter(|n| !n.is_nan() && *n != 0.0);
        asked.unwrap_or(default).clamp(1.0, max)
    }

    fn field(&self, name: &str) -> &Value {
        self.body.get(name).unwrap_or(&Value::Null)
    }
}

pub struct Route {
    pub method: &'static str,
    pub path: &'static str,
    access: Access,
    run: fn(&mut Core, &Call) -> Answer,
}

pub static ROUTES: [Route; 5] = [
    Route {
        method: "GET",
        path: "/health",
        access: Access::Open,
        run: |core, _| Answer::Now(200, core.health()),
    },
    Route {
        method: "GET",
        path: "/state",
        access: Access::Token,
        run: |core, call| {
            let with_world = call.query("world") == Some("1");
            Answer::Now(200, call.service.state(core, with_world))
        },
    },
    Route {
        method: "GET",
        path: "/events",
        access: Access::Token,
        run: events,
    },
    Route {
        method: "POST",
        path: "/mode",
        access: Access::Roles(MODE_ROLES),
        run: mode,
    },
    Route {
        method: "POST",
        path: "/chaos",
        access: Access::Roles(CONTROL_ROLES),
        run: chaos,
    },
];

fn refuse(status: u16, reason: &str) -> Answer {
    Answer::Now(status, refusal(reason))
}

/// Отказ команды → HTTP-статус; тело — ack как есть.
fn status_for(ack: &Value) -> u16 {
    if ack["ok"] == true {
        return 200;
    }
    match ack["reason"].as_str().unwrap_or_default() {
        "bad_mode" | "bad_request" | "bad_source" => 400,
        "forbidden" => 403,
        "clean_mode" => 409,
        "rate_limited" => 429,
        "upstream_down" => 503,
        "timeout" => 504,
        // сервер разобрал команду и отказал: нет места, нет Вардена, неизвестное воздействие…
        _ => 422,
    }
}

fn events(core: &mut Core, call: &Call) -> Answer {
    let after = call.number("after").filter(|n| n.is_finite());
    let limit = call.limit("limit", 100.0, 200.0);
    let types: Option<Vec<&str>> = call.query("types").filter(|t| !t.is_empty()).map(|t| {
        t.split(',')
            .map(|s| s.trim_matches(is_space))
            .filter(|s| !s.is_empty())
            .collect()
    });
    Answer::Now(
        200,
        core.events_since(after.unwrap_or(0.0), limit, types.as_deref()),
    )
}

/// Управление игрой: 2 команды в секунду на токен.
fn control_allowed(core: &mut Core, call: &Call) -> bool {
    let rate = REST_CONTROL_PER_SEC;
    core.buckets.take(&call.caller, rate, rate, now_ms())
}

fn mode(core: &mut Core, call: &Call) -> Answer {
    if !control_allowed(core, call) {
        return refuse(429, "rate_limited");
    }
    match is_mode(call.field("mode")) {
        Some(mode) => Answer::Ack(core.command("control.mode", json!({ "mode": mode }))),
        None => refuse(400, "bad_mode"),
    }
}

fn chaos(core: &mut Core, call: &Call) -> Answer {
    if call.field("effect").as_str().is_none_or(str::is_empty) {
        return refuse(400, "bad_request");
    }
    let Some(d) = chaos_source::for_upstream(&Value::Object(call.body.clone())) else {
        return refuse(400, "bad_source");
    };
    if !control_allowed(core, call) {
        return refuse(429, "rate_limited");
    }
    // режим проверяется и здесь: в CLEAN RUN команда не уходит наверх вовсе
    if !core.hub.is_show() {
        return refuse(409, "clean_mode");
    }
    Answer::Ack(core.command("control.chaos", d))
}

// -------------------------------------------------------------------------------------------------- запрос и ответ

/// Токен из `Authorization: Bearer …`.
fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, rest) = value.split_at_checked(6)?;
    let token = rest.trim_start_matches(is_space);
    let ok = scheme.eq_ignore_ascii_case("bearer")
        && token.len() < rest.len()
        && !token.is_empty()
        && !token.contains(is_space);
    ok.then_some(token)
}

/// Ключ лимита (`роль:sub`) или отказ.
fn authorize(service: &Service, access: &Access, headers: &HeaderMap) -> Result<String, Answer> {
    if matches!(access, Access::Open) {
        return Ok(String::new());
    }
    let token = bearer(headers).ok_or_else(|| refuse(401, "no_token"))?;
    let auth = service
        .auth
        .verify(Some(&Value::from(token)))
        .map_err(|reason| refuse(401, reason))?;
    if matches!(access, Access::Roles(roles) if !roles.contains(&auth.role.as_str())) {
        return Err(refuse(403, "forbidden"));
    }
    let sub = match &auth.sub {
        Value::Null => String::new(),
        sub => to_js_string(sub),
    };
    Ok(format!("{}:{sub}", auth.role))
}

/// Тело JSON-объектом; пустое — пустой объект.
async fn body_of(body: &mut Incoming) -> Result<Map<String, Value>, Answer> {
    let raw = http::read_body(body, MAX_BODY)
        .await
        .map_err(|(status, reason)| refuse(status, reason))?;
    let text = String::from_utf8_lossy(&raw);
    if text.is_empty() {
        return Ok(Map::new());
    }
    match json::parse(&text) {
        Ok(Value::Object(body)) => Ok(body),
        _ => Err(refuse(400, "bad_json")),
    }
}

async fn answer(
    service: &Service,
    mut req: Request<Incoming>,
    route: &Route,
) -> Result<Answer, Answer> {
    let caller = authorize(service, &route.access, req.headers())?;
    let query = req.uri().query().unwrap_or_default().as_bytes();
    let query = form_urlencoded::parse(query).into_owned().collect();
    let body = match route.method {
        "GET" => Map::new(),
        _ => body_of(req.body_mut()).await?,
    };
    let call = Call {
        service,
        query,
        caller,
        body,
    };
    let run = AssertUnwindSafe(|| service.with(|core| (route.run)(core, &call)));
    catch_unwind(run).map_err(|_| {
        log::line(&format!(
            "ошибка в обработчике {} {}",
            route.method, route.path
        ));
        refuse(500, "service_error")
    })
}

fn cors(cfg: &Config, headers: &HeaderMap) -> Vec<(HeaderName, HeaderValue)> {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return Vec::new();
    };
    let all = cfg.cors.iter().any(|o| o == "*");
    if !all && !cfg.cors.iter().any(|o| o.as_bytes() == origin.as_bytes()) {
        return Vec::new();
    }
    let allow = HeaderValue::from_static("authorization, content-type, x-maincraft-signature");
    let mut out = vec![
        (header::ACCESS_CONTROL_ALLOW_HEADERS, allow),
        (
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, OPTIONS"),
        ),
        (
            header::ACCESS_CONTROL_MAX_AGE,
            HeaderValue::from_static("600"),
        ),
    ];
    if all {
        out.push((
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        ));
    } else {
        out.push((header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone()));
        out.push((header::VARY, HeaderValue::from_static("origin")));
    }
    out
}

/// Запрос к `/api/v1/…`, кроме моста.
pub async fn respond(service: &Service, req: Request<Incoming>) -> Response {
    let cors = cors(&service.cfg, req.headers());
    let mut res = if req.method() == Method::OPTIONS {
        http::empty(StatusCode::NO_CONTENT)
    } else {
        let path = &req.uri().path()[API_PREFIX.len()..];
        let route = ROUTES
            .iter()
            .find(|r| r.path == path && r.method == req.method().as_str());
        let answer = match route {
            Some(route) => answer(service, req, route).await.unwrap_or_else(|e| e),
            None => refuse(404, "not_found"),
        };
        let (status, body) = match answer {
            Answer::Now(status, body) => (status, body),
            Answer::Ack(ack) => {
                let ack = ack.await.unwrap_or_else(|_| refusal("host_error"));
                (status_for(&ack), ack)
            }
        };
        let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let mut res = http::json(status, &body);
        let headers = res.headers_mut();
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        res
    };
    res.headers_mut().extend(cors);
    res
}
