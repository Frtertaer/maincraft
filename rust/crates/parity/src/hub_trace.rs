//! Сценарий хаба для проверки паритета: та же последовательность операций, что у драйвера на JS
//! (scripts/rust-parity/hub-driver.mjs), и тот же журнал событий соединений.
//!
//! Первая операция — config: {modeProxy, limits, epoch, welcomeExtra, tickRate}. Дальше:
//! open, msg {c, text}, closed {c}, buffered {c, n}, tick {n}, world {list}, publish {t, d}, flush, sweep,
//! advance {ms}, setMode {mode, source}, initMode {mode, source}, revoke {jtis}, resolve {n, result}, summary.
//! События: ["open", c], ["send", c, text], ["close", c, code, reason], ["result", v], ["error", code].

use maincraft_bridge::hub::{
    BridgeHub, ClientId, Conn, ControlCtx, Controls, HubOptions, Reply, Verified,
};
use maincraft_bridge::json;
use maincraft_bridge::protocol::Limits;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

type Log = Arc<Mutex<Vec<Value>>>;

struct FakeConn {
    id: u64,
    log: Log,
    closed: Arc<Mutex<bool>>,
    buffered: Arc<Mutex<usize>>,
}

impl Conn for FakeConn {
    fn send(&mut self, text: &str) -> bool {
        if *self.closed.lock().unwrap() {
            return false;
        }
        self.log
            .lock()
            .unwrap()
            .push(json!(["send", self.id, text]));
        true
    }

    fn close(&mut self, code: u16, reason: &str) {
        let mut c = self.closed.lock().unwrap();
        if *c {
            return;
        }
        *c = true;
        self.log
            .lock()
            .unwrap()
            .push(json!(["close", self.id, code, reason]));
    }

    fn buffered_amount(&self) -> usize {
        *self.buffered.lock().unwrap()
    }
}

struct TraceControls {
    mode_proxy: bool,
    pending: Vec<(String, String)>,
}

impl Controls for TraceControls {
    fn handles(&self, t: &str) -> bool {
        match t {
            "control.chaos" | "control.director" => true,
            "control.mode" => self.mode_proxy,
            _ => false,
        }
    }

    fn call(&mut self, t: &str, d: &Value, ctx: &ControlCtx) -> Result<Reply, String> {
        let pend = |me: &mut Self| {
            me.pending
                .push((ctx.session_id.to_string(), ctx.request_id.to_string()));
            Ok(Reply::Pending)
        };
        match t {
            "control.chaos" => match d.get("effect").and_then(Value::as_str).unwrap_or("") {
                "ok" => Ok(Reply::Ready(
                    json!({"ok": true, "reason": null, "target": "zombie#7", "secret": "не уходит клиенту"}),
                )),
                "fail" => Ok(Reply::Ready(
                    json!({"ok": false, "reason": "unknown_effect"}),
                )),
                "boom" => Err("хост упал".into()),
                "slow" => pend(self),
                "num" => Ok(Reply::Ready(json!(5))),
                "zero" => Ok(Reply::Ready(json!(0))),
                "arr" => Ok(Reply::Ready(json!([]))),
                "rnum" => Ok(Reply::Ready(json!({"ok": false, "reason": 42}))),
                "rarr" => Ok(Reply::Ready(json!({"ok": 0, "reason": ["a", null, 1]}))),
                "data" => Ok(Reply::Ready(
                    json!({"ok": "yes", "data": {"x": 1.5}, "error": null}),
                )),
                _ => Ok(Reply::Ready(json!({"ok": false}))),
            },
            "control.director" => {
                if d.get("slow").is_some_and(json::truthy) {
                    pend(self)
                } else {
                    Ok(Reply::Ready(
                        json!({"ok": true, "data": d.get("data").cloned().unwrap_or(Value::Null)}),
                    ))
                }
            }
            "control.mode" => pend(self),
            _ => Ok(Reply::Ready(Value::Null)),
        }
    }
}

fn limits_from(v: Option<&Value>) -> Limits {
    let mut l = Limits::default();
    let Some(Value::Object(m)) = v else { return l };
    let u = |k: &str| m.get(k).and_then(Value::as_u64);
    let f = |k: &str| m.get(k).and_then(Value::as_f64);
    if let Some(x) = u("maxFrameBytes") {
        l.max_frame_bytes = x as usize;
    }
    if let Some(x) = u("resumeWindow") {
        l.resume_window = x as usize;
    }
    if let Some(x) = u("keyframeEveryTicks") {
        l.keyframe_every_ticks = x;
    }
    if let Some(x) = u("backpressureBytes") {
        l.backpressure_bytes = x as usize;
    }
    if let Some(x) = f("timeoutMs") {
        l.timeout_ms = x;
    }
    if let Some(x) = f("helloTimeoutMs") {
        l.hello_timeout_ms = x;
    }
    if let Some(x) = f("controlPerSec") {
        l.control_per_sec = x;
    }
    if let Some(x) = f("controlTimeoutMs") {
        l.control_timeout_ms = x;
    }
    if let Some(x) = u("requestIdMax") {
        l.request_id_max = x as usize;
    }
    if let Some(x) = u("recentRequests") {
        l.recent_requests = x as usize;
    }
    if let Some(x) = u("maxErrors") {
        l.max_errors = x as u32;
    }
    l
}

fn tokens() -> HashMap<&'static str, (&'static str, Option<&'static str>)> {
    HashMap::from([
        ("tok-app", ("app", None)),
        ("tok-operator", ("operator", None)),
        ("tok-overlay", ("overlay", None)),
        ("tok-tool", ("tool", None)),
        ("tok-mod", ("moderator", None)),
        ("tok-obs-a", ("overlay", Some("obs-a-000001"))),
        ("tok-obs-b", ("overlay", Some("obs-b-000002"))),
    ])
}

pub fn run(line: &str) -> String {
    let input: Value = serde_json::from_str(line).expect("сценарий JSON");
    let ops = input["ops"].as_array().expect("ops").clone();
    let cfg = ops
        .first()
        .filter(|o| o["op"] == "config")
        .cloned()
        .unwrap_or_else(|| json!({"op": "config"}));

    let clock = Arc::new(Mutex::new(1_000_000.0f64));
    let revoked: Arc<Mutex<HashSet<String>>> = Arc::default();
    let table = tokens();
    let rv = revoked.clone();
    let verify = Box::new(move |tok: Option<&Value>| -> Result<Verified, String> {
        let Some(Value::String(t)) = tok else {
            return Err("malformed".into());
        };
        let Some((role, jti)) = table.get(t.as_str()) else {
            return Err("bad_signature".into());
        };
        if let Some(j) = jti {
            if rv.lock().unwrap().contains(*j) {
                return Err("revoked".into());
            }
        }
        Ok(Verified {
            role: role.to_string(),
            jti: jti.map(String::from),
        })
    });
    let ck = clock.clone();
    let mut o = HubOptions::new(verify, Box::new(move || *ck.lock().unwrap()));
    o.epoch = Some(
        cfg.get("epoch")
            .and_then(Value::as_str)
            .unwrap_or("e1")
            .to_string(),
    );
    o.limits = limits_from(cfg.get("limits"));
    if let Some(t) = cfg.get("tickRate").and_then(Value::as_u64) {
        o.tick_rate = t as u32;
    }
    if let Some(Value::Object(m)) = cfg.get("welcomeExtra") {
        o.welcome_extra = m.clone();
    }
    let mut hub = BridgeHub::new(o);
    let log: Log = Arc::default();
    let mut ctl = TraceControls {
        mode_proxy: cfg.get("modeProxy").is_some_and(json::truthy),
        pending: Vec::new(),
    };
    let mut conns: HashMap<u64, (ClientId, Arc<Mutex<usize>>)> = HashMap::new();
    let mut next = 1u64;
    let mut out = Vec::new();

    for op in ops.iter().skip(1) {
        let kind = op["op"].as_str().unwrap_or("");
        let cid = |op: &Value| op["c"].as_u64().unwrap_or(0);
        match kind {
            "open" => {
                let id = next;
                next += 1;
                let buffered = Arc::new(Mutex::new(0usize));
                let conn = FakeConn {
                    id,
                    log: log.clone(),
                    closed: Arc::default(),
                    buffered: buffered.clone(),
                };
                let hid = hub.open(Box::new(conn));
                conns.insert(id, (hid, buffered));
                log.lock().unwrap().push(json!(["open", id]));
            }
            "msg" => {
                if let Some((hid, _)) = conns.get(&cid(op)) {
                    hub.message(*hid, op["text"].as_str().unwrap_or(""), &mut ctl);
                }
            }
            "closed" => {
                if let Some((hid, _)) = conns.get(&cid(op)) {
                    hub.closed(*hid);
                }
            }
            "buffered" => {
                if let Some((_, b)) = conns.get(&cid(op)) {
                    *b.lock().unwrap() = op["n"].as_u64().unwrap_or(0) as usize;
                }
            }
            "tick" => hub.tick = op["n"].as_u64().unwrap_or(0),
            "world" => {
                let list: Vec<Map<String, Value>> = op["list"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|e| e.as_object().cloned()).collect())
                    .unwrap_or_default();
                let d = hub.world(list.iter());
                log.lock().unwrap().push(json!(["result", d]));
            }
            "publish" => {
                let r = hub.publish(op["t"].as_str().unwrap_or(""), &op["d"]);
                let ev = match r {
                    Ok(seq) => json!(["result", seq]),
                    Err(e) => json!(["error", e.code]),
                };
                log.lock().unwrap().push(ev);
            }
            "flush" => hub.flush(),
            "sweep" => hub.sweep(),
            "advance" => *clock.lock().unwrap() += op["ms"].as_f64().unwrap_or(0.0),
            "setMode" => {
                let r = hub.set_mode(&op["mode"], op["source"].as_str().unwrap_or("test"));
                log.lock().unwrap().push(json!(["result", r]));
            }
            "initMode" => {
                let r = hub.init_mode(
                    op["mode"].as_str().unwrap_or(""),
                    op["source"].as_str().unwrap_or("test"),
                );
                log.lock().unwrap().push(json!(["result", r.is_ok()]));
            }
            "revoke" => {
                let jtis: Vec<String> = op["jtis"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| x.as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                revoked.lock().unwrap().extend(jtis.iter().cloned());
                let n = hub.revoke(&jtis);
                log.lock().unwrap().push(json!(["result", n]));
            }
            "resolve" => {
                let n = op["n"].as_u64().unwrap_or(0) as usize;
                if let Some((sid, rid)) = ctl.pending.get(n).cloned() {
                    hub.complete(&sid, &rid, Ok(op["result"].clone()));
                }
            }
            "summary" => {
                let s = hub.summary();
                log.lock().unwrap().push(json!(["result", s]));
            }
            _ => log
                .lock()
                .unwrap()
                .push(json!(["error", format!("unknown op {kind}")])),
        }
        out.push(Value::Array(std::mem::take(&mut *log.lock().unwrap())));
    }
    json::to_string(&json!({ "out": out }))
}
