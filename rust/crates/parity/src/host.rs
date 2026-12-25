//! Режим `host`: сценарий очереди донатов show-сервиса целиком — приём, тексты, ворота, команды плагину, перезапуск.

use crate::moderation::{answer, options, text_of};
use maincraft_bridge::json;
use maincraft_donations::antispam;
use maincraft_donations::director::OrderId;
use maincraft_donations::host::{
    Before, DonationHost, Nearby, Options, Pending, Record, Task, Via,
};
use maincraft_donations::{Moment, ViewerEvent};
use serde_json::{json, Map, Value};

struct Trace {
    host: DonationHost,
    now: i64,
    show: bool,
    link: bool,
    telemetry: Value,
    bot: Value,
    warden: Value,
    alive: u32,
    /// Команды плагину и вопросы классификатору без ответа.
    commands: Vec<OrderId>,
    asked: Vec<u64>,
}

fn event(v: &Value) -> ViewerEvent {
    serde_json::from_value(v.clone()).expect("донат")
}

fn before(v: &Value) -> Option<Before> {
    let pending = |p: &Value| Pending {
        ev: event(&p["ev"]),
        at: p["at"].as_i64().expect("at"),
        sent: p["sent"] == true,
    };
    v.is_object().then(|| Before {
        seen: v["seen"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|k| text_of(k).to_string())
            .collect(),
        pending: v["pending"]
            .as_array()
            .into_iter()
            .flatten()
            .map(pending)
            .collect(),
    })
}

fn host_options(o: &Value) -> Options {
    let spam = &o["antispam"];
    let size = |k: &str| spam[k].as_u64().expect("параметр антиспама") as usize;
    let number = |k: &str| spam[k].as_f64().expect("параметр антиспама");
    Options {
        trigger_gameplay: o["triggerGameplay"] == true,
        show_text_in_world: o["showTextInWorld"] == true,
        seed: text_of(&o["seed"]).to_string(),
        antispam: antispam::Params {
            per_viewer_per_min: size("perViewerPerMin"),
            per_min: size("perMin"),
            queue_max: size("queueMax"),
            min_rub: number("minRub"),
            text_min_rub: number("textMinRub"),
            dup_window: number("dupWindowSec"),
        },
        moderator: options(&o["moderator"]),
        recover: o["recoverSec"].as_i64().expect("recoverSec") * 1000,
        tag: text_of(&o["tag"]).to_string(),
        before: before(&o["before"]),
    }
}

fn via(v: &Value) -> Via {
    match text_of(v) {
        "webhook" => Via::Webhook,
        "boosty" => Via::Boosty,
        "emulator" => Via::Emulator,
        _ => Via::DonationAlerts,
    }
}

/// `{"options": {…}, "now": мс, "ops": [...]}` → `{"out": [{"r": ответ, "tasks": [что сделать снаружи]}, …]}`.
pub fn run(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let now = q["now"].as_i64().expect("now");
    let mut t = Trace {
        host: DonationHost::new(host_options(&q["options"]), now).expect("настройки очереди"),
        now,
        show: q["show"] == true,
        link: q["link"] == true,
        telemetry: Value::Null,
        bot: Value::Null,
        warden: Value::Null,
        alive: 0,
        commands: Vec::new(),
        asked: Vec::new(),
    };
    let ops = q["ops"].as_array().expect("ops");
    let out: Vec<Value> = ops.iter().map(|op| t.step(op)).collect();
    json::to_string(&json!({ "out": out }))
}

impl Trace {
    fn step(&mut self, op: &Value) -> Value {
        // состояние сервера меняется до вызова
        match text_of(&op["op"]) {
            "wait" => self.now += op["ms"].as_i64().expect("ms"),
            "mode" => self.show = op["show"] == true,
            "link" => self.link = op["open"] == true,
            "alive" => self.alive = op["n"].as_u64().unwrap_or(0) as u32,
            "telemetry" => self.telemetry = op["d"].clone(),
            "bot" => self.bot = op["d"].clone(),
            "warden" => self.warden = op["d"].clone(),
            _ => {}
        }
        let at = Moment {
            now: self.now,
            show: self.show,
            link: self.link,
            telemetry: &self.telemetry,
            bot: &self.bot,
            warden: &self.warden,
            chaos_alive: self.alive,
        };
        let host = &mut self.host;
        let n = op["n"].as_u64().unwrap_or(0) as usize;
        let r = match text_of(&op["op"]) {
            "tick" => {
                host.tick(&at);
                Value::Null
            }
            "mode" => {
                host.mode_changed(&at);
                Value::Null
            }
            "accept" => {
                let events = op["events"].as_array().expect("events").iter();
                let r = host.accept(events.map(event).collect(), via(&op["via"]), &at);
                json!({"accepted": r.accepted, "duplicates": r.duplicates, "invalid": 0})
            }
            "rejected" => {
                host.rejected(via(&op["via"]), text_of(&op["reason"]));
                Value::Null
            }
            "ack" => {
                if n < self.commands.len() {
                    host.answered(self.commands.remove(n), &op["ack"], &at);
                }
                Value::Null
            }
            "answer" => {
                if n < self.asked.len() {
                    host.classified(self.asked.remove(n), answer(&op["a"]), &at);
                }
                Value::Null
            }
            "moderate" => {
                let body = op["body"].as_object().expect("body");
                host.moderate(text_of(&op["action"]), body, text_of(&op["by"]), &at)
            }
            "owns" => host.owns(&op["d"]).into(),
            "state" => {
                let near = Nearby {
                    webhook: true,
                    emulator: false,
                    donationalerts: None,
                    classifier: Some(json!({"requests": 5})),
                    store: json!({"files": 0}),
                    ledger: (op["ledger"] == true)
                        .then(|| Map::from_iter([("file".to_string(), json!(true))])),
                };
                let view = host.moderation_view(20, Some(json!({"requests": 5})), at.now);
                json!({"status": host.status(&at, near), "view": view})
            }
            _ => Value::Null,
        };
        let tasks: Vec<Value> = self
            .host
            .take_tasks()
            .into_iter()
            .map(|t| self.task(t))
            .collect();
        json!({"r": r, "tasks": tasks})
    }

    fn task(&mut self, t: Task) -> Value {
        match t {
            Task::Publish { t, d } => json!({"t": t, "d": d}),
            Task::Command {
                order,
                request_id,
                d,
            } => {
                self.commands.push(order);
                json!({"t": "command", "id": request_id, "d": d})
            }
            Task::Classify { ticket, text } => {
                self.asked.push(ticket);
                json!({"t": "classify", "text": text})
            }
            Task::Ledger(Record::Accepted(ev)) => {
                json!({"t": "ledger.in", "key": ev.key(), "ev": ev})
            }
            Task::Ledger(Record::Sent(key)) => json!({"t": "ledger.sent", "key": key}),
            Task::Ledger(Record::Closed { key, status }) => {
                json!({"t": "ledger.done", "key": key, "status": status})
            }
            Task::Journal(e) => json!({"t": "journal", "e": e}),
            Task::Blocklist(list) => json!({"t": "blocklist", "list": list}),
            Task::Log(line) => json!({"t": "log", "line": line}),
        }
    }
}
