//! Режимы паритета донатов: `rng` (генератор и exp), `intake` (вебхук, DonationAlerts, команды), `antispam` и
//! `director` (сценарии очереди).

use maincraft_bridge::json::{self, num};
use maincraft_core::math::{exp, fixed};
use maincraft_core::Rng;
use maincraft_donations::antispam::{AntiSpam, Params};
use maincraft_donations::command::{command_only, parse_command, RawArgs};
use maincraft_donations::director::{
    Args, ChaosDirector, DonationEvent, Event, OrderEvent, OrderId,
};
use maincraft_donations::webhook::{self, Preset};
use maincraft_donations::{donationalerts, Rates, ViewerEvent};
use serde_json::{json, Map, Value};

fn text_of(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn number(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

fn ops(line: &str) -> Vec<Value> {
    serde_json::from_str(line).expect("список операций")
}

/// `{"seed", "exp": [...]}` → первые числа генератора, его ветки и exp в битах.
pub fn rng(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let mut r = Rng::new(text_of(&q["seed"]));
    let mut fork = r.fork("ветка");
    let list: Vec<Value> = (0..20)
        .map(|n| match n % 4 {
            0 => json!(r.next_u32()),
            1 => num(r.range(-3.0, 7.5)),
            2 => json!(r.index(n * 7 + 1)),
            _ => json!(fork.chance(0.5)),
        })
        .collect();
    let bits = |x: &Value| format!("{:016x}", exp(number(x)).to_bits());
    let fixed: Vec<Value> = q["fixed"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|x| num(fixed(number(&x[0]), number(&x[1]) as u32)))
        .collect();
    let exps: Vec<String> = q["exp"]
        .as_array()
        .into_iter()
        .flatten()
        .map(bits)
        .collect();
    json::to_string(&json!({"rng": list, "state": r.state(), "exp": exps, "fixed": fixed}))
}

fn event_json(e: &ViewerEvent) -> Value {
    json!(e)
}

fn args_json(a: &RawArgs) -> Value {
    let mut m = Map::new();
    let list = [
        ("trait", a.nature.map(|x| x.id().to_string())),
        ("archetype", a.archetype.map(|x| x.id().to_string())),
        ("variant", a.curse.map(|x| x.id().to_string())),
        ("name", a.name.clone()),
        ("text", a.text.clone()),
    ];
    m.extend(
        list.into_iter()
            .filter_map(|(k, v)| Some((k.to_string(), Value::from(v?)))),
    );
    m.into()
}

/// Операции приёма: `["webhook", тело, пресет, время]`, `["da", сообщение, время]`, `["verify", секрет, заголовок,
/// тело, время]`, `["sign", секрет, тело, время]`, `["command", текст]`.
pub fn intake(line: &str) -> String {
    let rates = Rates::default();
    let one = |op: &Value| match text_of(&op[0]) {
        "webhook" => {
            let preset = Preset::parse(text_of(&op[2])).expect("пресет");
            let (events, errors) = webhook::parse(&op[1], preset, number(&op[3]), &rates);
            json!({"events": events.iter().map(event_json).collect::<Vec<_>>(), "errors": errors})
        }
        "da" => json!(donationalerts::parse(&op[1], number(&op[2]), &rates)
            .iter()
            .map(event_json)
            .collect::<Vec<_>>()),
        "verify" => {
            let body = text_of(&op[3]).as_bytes();
            json!(
                webhook::verify(text_of(&op[1]), op[2].as_str(), body, number(&op[4]) as i64).err()
            )
        }
        "sign" => json!(webhook::sign(
            text_of(&op[1]),
            text_of(&op[2]).as_bytes(),
            number(&op[3]) as u64
        )),
        "command" => {
            let s = text_of(&op[1]);
            let c = parse_command(s);
            json!({
                "effect": c.as_ref().map(|c| c.effect.id()),
                "args": c.as_ref().map(|c| args_json(&c.args)),
                "free": c.is_some_and(|c| c.args.has_free_text()),
                "only": command_only(s),
            })
        }
        other => panic!("неизвестная операция {other}"),
    };
    json::to_string(&ops(line).iter().map(one).collect::<Vec<_>>())
}

/// `{"params", "ops": [["game", зритель, сумма, время, очередь] | ["text", зритель, текст, сумма, время]]}`.
pub fn antispam(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let p = &q["params"];
    let size = |k: &str| p[k].as_u64().expect("параметр антиспама") as usize;
    let mut a = AntiSpam::new(Params {
        per_viewer_per_min: size("perViewerPerMin"),
        per_min: size("perMin"),
        queue_max: size("queueMax"),
        min_rub: number(&p["minRub"]),
        text_min_rub: number(&p["textMinRub"]),
        dup_window: number(&p["dupWindowSec"]),
    });
    let mut one = |op: &Value| match text_of(&op[0]) {
        "game" => a
            .gameplay(
                text_of(&op[1]),
                number(&op[2]),
                number(&op[3]),
                number(&op[4]) as usize,
            )
            .err(),
        _ => a
            .message(
                text_of(&op[1]),
                text_of(&op[2]),
                number(&op[3]),
                number(&op[4]),
            )
            .err(),
    };
    let out: Vec<_> = q["ops"]
        .as_array()
        .expect("ops")
        .iter()
        .map(&mut one)
        .collect();
    json::to_string(&json!({"out": out, "stats": a.stats()}))
}

/// Аргументы заказа — как в событиях режиссёра на JS.
fn order_args(e: &OrderEvent, args: &Args) -> Value {
    let duration = num(e.effect.spec().duration);
    match args {
        Args::Nemesis {
            kind,
            nature,
            name,
            donor,
        } => json!({"kind": kind, "trait": nature.id(), "name": name, "donor": donor}),
        Args::MenaceSurge => json!({"amount": 0.3}),
        Args::WardenLure { distance } => {
            json!({"distance": num(*distance), "event": "projectile_land"})
        }
        Args::InventoryCurse(c) => {
            json!({"variant": c.id(), "variantTitle": c.title(), "duration": duration})
        }
        Args::BossMutation(a) => {
            json!({"archetype": a.id(), "archetypeTitle": a.title(), "duration": duration})
        }
        Args::Taunt { text, donor } => json!({"text": text, "donor": donor}),
    }
}

fn donation_json(e: DonationEvent) -> Value {
    json!({
        "t": "donation",
        "id": e.key,
        "viewer": e.viewer,
        "amount": num(e.amount),
        "currency": e.currency,
        "value": num(e.value),
        "source": e.source,
        "type": e.kind,
        "effect": e.effect.map(|x| x.id()),
        "price": e.price.map(num),
        "status": e.state,
        "chosen": e.chosen,
    })
}

fn order_json(e: &OrderEvent) -> Value {
    json!({
        "t": "chaos",
        "id": e.id.to_string(),
        "status": e.status,
        "effect": e.effect.id(),
        "title": e.effect.spec().title,
        "danger": e.effect.spec().danger,
        "donor": e.donor,
        "donors": e.donors,
        "value": num(e.value),
        "origin": e.origin,
        "reason": e.reason,
        "args": e.args.as_ref().map(|a| order_args(e, a)),
        "text": e.warning.as_ref().map(|w| &w.0),
        "inSec": e.warning.as_ref().map(|w| num(w.1)),
        "from": e.from.map(|x| x.id()),
        "target": e.target,
    })
}

struct Trace {
    cd: ChaosDirector,
    t: f64,
}

/// `{"seed", "ops": [...]}` → ответ, события и состояние на каждую операцию.
pub fn director(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let mut tr = Trace {
        cd: ChaosDirector::new(text_of(&q["seed"])),
        t: 0.0,
    };
    let out: Vec<Value> = q["ops"]
        .as_array()
        .expect("ops")
        .iter()
        .map(|op| tr.step(op))
        .collect();
    json::to_string(&json!({ "out": out }))
}

impl Trace {
    fn step(&mut self, op: &Value) -> Value {
        let id = || OrderId(op["id"].as_u64().unwrap_or(0) as u32);
        self.t += number(&op["dt"]);
        let t = self.t;
        let r = match text_of(&op["op"]) {
            "ingest" => {
                let ev: ViewerEvent = serde_json::from_value(op["ev"].clone()).expect("донат");
                self.cd.ingest(&ev, op["textWait"] == true, t);
                Value::Null
            }
            "update" => {
                let list = self
                    .cd
                    .update(t, number(&op["risk"]), number(&op["alive"]) as u32);
                list.iter().map(|a| json!({"id": a.id.to_string(), "effect": a.effect.id(), "value": num(a.value)})).collect()
            }
            "ack" => {
                let result = match op["reason"].as_str() {
                    Some(reason) => Err(reason),
                    None => Ok(op["target"].as_str().map(String::from)),
                };
                self.cd.ack(id(), result).into()
            }
            "resolve" => {
                let args = op["text"].as_str().and_then(parse_command).map(|c| c.args);
                self.cd
                    .resolve_text(text_of(&op["key"]), args.as_ref(), t)
                    .into()
            }
            "cancel" => self.cd.cancel(id(), "clean_mode", t).into(),
            "cancelAll" => self.cd.cancel_all("donations_off", t).into(),
            other => panic!("неизвестная операция {other}"),
        };
        let events: Vec<Value> = self
            .cd
            .take_events()
            .into_iter()
            .map(|e| match e {
                Event::Donation(e) => donation_json(e),
                Event::Order(e) => order_json(&e),
            })
            .collect();
        let a = self.cd.audit();
        let pools: Map<String, Value> = self
            .cd
            .pools()
            .map(|(e, value, price, n)| {
                (
                    e.id().to_string(),
                    json!({"value": num(value), "price": num(price), "contributors": n}),
                )
            })
            .collect();
        json!({
            "r": r,
            "ev": events,
            "queue": self.cd.queue(),
            "pools": pools,
            "audit": {"received": a.received, "final": a.closed, "byState": a.by_state, "value": num(a.value)},
        })
    }
}
