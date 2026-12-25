//! REST API (`/api/v1/…`), полное описание — docs/WEB_API.md.
//!
//! Токены — те же, что у WebSocket: роль overlay или tool читает, app (сайт) управляет шоу, operator (консоль владельца)
//! — то же и режим clean ↔ show, moderator — тексты зрителей. Заголовок `Authorization: Bearer <токен>`; cookie не
//! используются, поэтому CORS открыт по умолчанию. Тело — JSON до 16 КБ.
//!
//! Порядок проверок у всех маршрутов один ([`ROUTES`]): функция выключена → 404 с причиной; токен и роль → 401 или 403;
//! тело; обработчик (паника в нём — 500 service_error, сервис работает дальше). У вебхука донатов вместо токена —
//! подпись тела.

use crate::clock::now_ms;
use crate::config::{Config, Donations, API_PREFIX, REST_CONTROL_PER_SEC};
use crate::core::{refusal, Core};
use crate::http::{self, Response};
use crate::service::Service;
use crate::{chaos_source, random};
use hyper::body::Incoming;
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, StatusCode};
use maincraft_bridge::json::{self, string_to_number, to_js_string};
use maincraft_bridge::protocol::is_mode;
use maincraft_donations::host::Via;
use maincraft_donations::webhook::{self, Preset, Rejected, SIGNATURE_HEADER};
use maincraft_donations::ViewerEvent;
use maincraft_moderation::uni::is_space;
use serde_json::{json, Map, Value};
use tokio::sync::oneshot;

const MAX_BODY: usize = 16 * 1024;
/// Вебхуки донатов — одно ведро на всех: сервис за прокси, адрес отправителя у всех один.
const WEBHOOK_PER_SEC: f64 = 20.0;
const WEBHOOK_BURST: f64 = 40.0;
/// Действий модератора в секунду на токен. Отдельно от управления игрой: во время рейда тексты снимают пачкой.
const MODERATION_PER_SEC: f64 = 10.0;

/// Токен маршрута.
enum Access {
    /// Без токена.
    Open,
    /// Любая роль с верной подписью.
    Token,
    Roles(&'static [&'static str]),
}

/// Режим меняет только консоль владельца.
const OWNER: Access = Access::Roles(&["operator"]);
/// Шоу управляют сайт и консоль владельца.
const CONTROL: Access = Access::Roles(&["app", "operator"]);
/// Тексты зрителей видят и решают по ним консоль владельца и модератор — не сайт и не оверлей.
const MODERATION: Access = Access::Roles(&["operator", "moderator"]);

/// Что должно быть включено, чтобы маршрут был.
#[derive(Clone, Copy)]
enum Needs {
    Nothing,
    Webhook,
    Emulator,
    Donations,
}

impl Needs {
    /// Чего не хватает.
    fn missing(self, cfg: &Donations) -> Option<&'static str> {
        let (there, reason) = match self {
            Needs::Nothing => return None,
            Needs::Webhook => (cfg.webhook_secret.is_some(), "webhook_off"),
            Needs::Emulator => (cfg.emulator, "emulator_off"),
            Needs::Donations => (true, "moderation_off"),
        };
        (!cfg.enabled || !there).then_some(reason)
    }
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

type Handler = fn(&mut Core, &Call) -> Answer;

enum Run {
    /// Тело — объект JSON.
    Json(Handler),
    /// Тело — подписанные донаты.
    Webhook(Preset),
}

pub struct Route {
    pub method: &'static str,
    pub path: &'static str,
    needs: Needs,
    access: Access,
    run: Run,
}

impl Route {
    const fn new(method: &'static str, path: &'static str, access: Access, run: Run) -> Self {
        Self {
            method,
            path,
            needs: Needs::Nothing,
            access,
            run,
        }
    }

    const fn get(path: &'static str, access: Access, run: Handler) -> Self {
        Self::new("GET", path, access, Run::Json(run))
    }

    const fn post(path: &'static str, access: Access, run: Handler) -> Self {
        Self::new("POST", path, access, Run::Json(run))
    }

    const fn webhook(path: &'static str, preset: Preset) -> Self {
        Self::new("POST", path, Access::Open, Run::Webhook(preset)).needs(Needs::Webhook)
    }

    /// Действие модератора.
    const fn moderation(path: &'static str, run: Handler) -> Self {
        Self::post(path, MODERATION, run).needs(Needs::Donations)
    }

    const fn needs(self, needs: Needs) -> Self {
        Self { needs, ..self }
    }
}

pub static ROUTES: [Route; 13] = [
    Route::get("/health", Access::Open, |core, _| {
        Answer::Now(200, core.health())
    }),
    Route::get("/state", Access::Token, state),
    Route::get("/events", Access::Token, events),
    Route::post("/mode", OWNER, mode),
    Route::post("/chaos", CONTROL, chaos),
    Route::webhook("/donations/webhook", Preset::Generic),
    Route::webhook("/donations/webhook/boosty", Preset::Boosty),
    Route::post("/donations/emulate", CONTROL, emulate).needs(Needs::Emulator),
    Route::get("/moderation", MODERATION, moderation).needs(Needs::Donations),
    Route::moderation("/moderation/approve", |c, call| {
        moderate(c, call, "approve")
    }),
    Route::moderation("/moderation/remove", |c, call| moderate(c, call, "remove")),
    Route::moderation("/moderation/block", |c, call| moderate(c, call, "block")),
    Route::moderation("/moderation/unblock", |c, call| {
        moderate(c, call, "unblock")
    }),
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

fn state(core: &mut Core, call: &Call) -> Answer {
    let with_world = call.query("world") == Some("1");
    Answer::Now(200, call.service.state(core, with_world))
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

/// Верные донаты — в очередь; ответ — сколько принято.
fn accept(core: &mut Core, via: Via, events: Vec<ViewerEvent>, errors: &[Rejected]) -> Answer {
    if events.is_empty() {
        let body = json!({"ok": false, "reason": "bad_request", "errors": errors});
        return Answer::Now(400, body);
    }
    let took = core.donations(|d, at| d.host.accept(events, via, at));
    let took = took.unwrap_or_default();
    let body = json!({
        "ok": true,
        "accepted": took.accepted,
        "duplicates": took.duplicates,
        // негодные отсеял разбор: они в errors
        "invalid": 0,
        "errors": errors,
    });
    Answer::Now(200, body)
}

/// Донат без денег; id можно не давать.
fn emulate(core: &mut Core, call: &Call) -> Answer {
    if !control_allowed(core, call) {
        return refuse(429, "rate_limited");
    }
    let with_id = |e: &Value| {
        let mut e = e.clone();
        if e.is_object() && e["id"].is_null() {
            e["id"] = format!("emu-{}", random::hex(16)).into();
        }
        e
    };
    let payload = match call.field("events") {
        Value::Array(list) => json!({"events": list.iter().map(with_id).collect::<Vec<_>>()}),
        _ => with_id(&call.body.clone().into()),
    };
    let rates = &call.service.cfg.donations.rates;
    let (events, errors) = webhook::parse(&payload, Preset::Emulator, now_ms() as f64, rates);
    let ids: Vec<String> = events.iter().map(ViewerEvent::key).collect();
    let mut answer = accept(core, Via::Emulator, events, &errors);
    if let Answer::Now(200, body) = &mut answer {
        body["ids"] = ids.into();
    }
    answer
}

/// Очередь текстов, журнал решений и стоп-лист.
fn moderation(core: &mut Core, call: &Call) -> Answer {
    let journal = call.limit("journal", 50.0, 500.0) as usize;
    let stats = call.service.classifier_stats();
    let view = core.donations(|d, at| d.host.moderation_view(journal, stats, at.now));
    Answer::Now(200, view.unwrap_or_default())
}

fn moderate(core: &mut Core, call: &Call, action: &str) -> Answer {
    let (bucket, rate) = (format!("moderation:{}", call.caller), MODERATION_PER_SEC);
    if !core.buckets.take(&bucket, rate, rate, now_ms()) {
        return refuse(429, "rate_limited");
    }
    let done = core.donations(|d, at| d.host.moderate(action, &call.body, &call.caller, at));
    let done = done.unwrap_or_default();
    let status = match done["reason"].as_str() {
        None => 200,
        Some("not_found") => 404,
        Some(_) => 400,
    };
    Answer::Now(status, done)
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

async fn raw_body(req: &mut Request<Incoming>) -> Result<Vec<u8>, Answer> {
    let raw = http::read_body(req.body_mut(), MAX_BODY).await;
    raw.map_err(|(status, reason)| refuse(status, reason))
}

/// Тело JSON-объектом; пустое — пустой объект.
async fn body_of(req: &mut Request<Incoming>) -> Result<Map<String, Value>, Answer> {
    let raw = raw_body(req).await?;
    let text = String::from_utf8_lossy(&raw);
    if text.is_empty() {
        return Ok(Map::new());
    }
    match json::parse(&text) {
        Ok(Value::Object(body)) => Ok(body),
        _ => Err(refuse(400, "bad_json")),
    }
}

/// Донаты площадки или посредника. Подписаны байты тела, поэтому подпись проверяется до разбора.
async fn receive_donations(
    service: &Service,
    mut req: Request<Incoming>,
    preset: Preset,
) -> Result<Answer, Answer> {
    let cfg = &service.cfg.donations;
    let secret = cfg.webhook_secret.as_ref();
    let secret = secret.ok_or_else(|| refuse(404, "webhook_off"))?;
    let via = match preset {
        Preset::Boosty => Via::Boosty,
        Preset::Generic | Preset::Emulator => Via::Webhook,
    };
    let reject = |core: &mut Core, reason: &str| {
        core.donations(|d, _| d.host.rejected(via, reason));
    };
    let allowed = service.with(|core| {
        let (rate, burst) = (WEBHOOK_PER_SEC, WEBHOOK_BURST);
        let allowed = core.buckets.take("webhook", rate, burst, now_ms());
        if !allowed {
            reject(core, "rate_limited");
        }
        allowed
    });
    if !allowed {
        return Err(refuse(429, "rate_limited"));
    }
    let body = raw_body(&mut req).await?;
    let headers = req.headers().get_all(SIGNATURE_HEADER).iter();
    let signature: Vec<String> = headers
        .map(|h| h.as_bytes().iter().map(|b| char::from(*b)).collect())
        .collect();
    let now = now_ms();
    let payload = webhook::verify(
        secret.reveal(),
        Some(&signature.join(", ")),
        &body,
        now / 1000,
    )
    .map_err(|why| (401, why))
    .and_then(|()| json::parse(&String::from_utf8_lossy(&body)).map_err(|_| (400, "bad_json")));
    let run = |core: &mut Core| {
        let payload = match payload {
            Ok(payload) => payload,
            Err((status, why)) => {
                reject(core, why);
                return refuse(status, why);
            }
        };
        let (events, errors) = webhook::parse(&payload, preset, now as f64, &cfg.rates);
        if events.is_empty() {
            reject(core, errors.first().map_or("empty", |e| e.reason));
        }
        accept(core, via, events, &errors)
    };
    service
        .guarded("вебхук донатов", run)
        .ok_or_else(|| refuse(500, "service_error"))
}

async fn answer(
    service: &Service,
    mut req: Request<Incoming>,
    route: &Route,
) -> Result<Answer, Answer> {
    if let Some(reason) = route.needs.missing(&service.cfg.donations) {
        return Err(refuse(404, reason));
    }
    let caller = authorize(service, &route.access, req.headers())?;
    let run = match route.run {
        Run::Json(run) => run,
        Run::Webhook(preset) => return receive_donations(service, req, preset).await,
    };
    let query = req.uri().query().unwrap_or_default().as_bytes();
    let query = form_urlencoded::parse(query).into_owned().collect();
    let body = match route.method {
        "GET" => Map::new(),
        _ => body_of(&mut req).await?,
    };
    let call = Call {
        service,
        query,
        caller,
        body,
    };
    service
        .guarded(route.path, |core| run(core, &call))
        .ok_or_else(|| refuse(500, "service_error"))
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    /// Маршруты, названные в документации: метод, пробелы, адрес.
    fn documented() -> BTreeSet<String> {
        let text = include_str!("../../../../docs/WEB_API.md");
        let mut out = BTreeSet::new();
        for (at, _) in text.match_indices(API_PREFIX) {
            let method = text[..at].trim_end_matches([' ', '`']);
            let method = ["GET", "POST"].into_iter().find(|m| method.ends_with(m));
            let path = &text[at + API_PREFIX.len()..];
            let end = path.find(|c: char| !matches!(c, 'a'..='z' | '/' | '-' | '_'));
            let path = &path[..end.unwrap_or(path.len())];
            if let Some(method) = method {
                out.insert(format!("{method} {path}"));
            }
        }
        out
    }

    #[test]
    fn routes_are_those_in_the_documentation() {
        let documented = documented();
        let routes = ROUTES.iter().map(|r| format!("{} {}", r.method, r.path));
        assert_eq!(routes.collect::<BTreeSet<_>>(), documented);
        assert_eq!(documented.len(), ROUTES.len(), "маршрут повторяется");
    }
}
