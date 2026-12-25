//! Режим `files`: журнал донатов, стоп-лист и журнал модерации на настоящих файлах.
//!
//! Вход — `{"dir", "limits", "ops"}`, dir — пустой каталог только для этого сценария. Выход — на каждую операцию её ответ,
//! сводки и содержимое файлов. Лог при этом идёт в тот же stdout, строками со временем: их отделяет `rustLogged`.

use maincraft_donations::host::Record;
use maincraft_moderation::moderator::Blocked;
use maincraft_show::donations::ledger::{Ledger, Limits};
use maincraft_show::donations::store::Store;
use serde_json::{json, Value};
use std::fs;

struct Files {
    /// Каталог файлов; лежит в каталоге сценария, чтобы сценарий мог его испортить.
    state: String,
    limits: Limits,
    journal_max: u64,
    ledger: Option<Ledger>,
    store: Store,
}

fn text(v: &Value) -> String {
    v.as_str().expect("строка").to_string()
}

fn number(v: &Value) -> i64 {
    v.as_i64().expect("целое")
}

impl Files {
    fn path(&self, name: &str) -> String {
        format!("{}/{name}", self.state)
    }

    fn open(&mut self, now: i64) -> Value {
        let blocklist = Some(self.path("blocklist.json"));
        let journal = Some(self.path("journal.jsonl"));
        self.store = Store::new(blocklist, journal, self.journal_max);
        self.ledger = None;
        let blocked = match self.store.load_blocked() {
            Ok(blocked) => blocked,
            Err(why) => return json!({ "error": why }),
        };
        match Ledger::load(&self.path("ledger.jsonl"), self.limits, now) {
            Ok((ledger, before)) => {
                self.ledger = Some(ledger);
                let pending = before.pending.iter();
                let pending = pending.map(|p| json!({"at": p.at, "ev": p.ev, "sent": p.sent}));
                let pending: Vec<_> = pending.collect();
                json!({"blocked": blocked, "seen": before.seen, "pending": pending})
            }
            Err(why) => json!({ "error": why }),
        }
    }

    fn write(&mut self, record: Record, now: i64) {
        self.ledger.as_mut().expect("open").write(record, now);
    }

    fn step(&mut self, op: &Value) -> Value {
        let now = || number(&op["now"]);
        match op["op"].as_str().expect("op") {
            "open" => return self.open(now()),
            "in" => {
                let ev = serde_json::from_value(op["ev"].clone()).expect("донат");
                self.write(Record::Accepted(ev), now());
            }
            "sent" => self.write(Record::Sent(text(&op["key"])), now()),
            "done" => {
                let status = if op["status"] == "tribute" {
                    "tribute"
                } else {
                    "executed"
                };
                let key = text(&op["key"]);
                self.write(Record::Closed { key, status }, now());
            }
            "block" => {
                let list = op["list"].as_array().expect("список").iter();
                let list: Vec<_> = list.filter_map(Blocked::read).collect();
                self.store.save_blocked(&list);
            }
            "journal" => self.store.journal(&op["entry"]),
            // порча: другое содержимое, хвост в конце; каталог на месте файла, файл на месте каталога; всё снова в порядке
            "put" => fs::write(self.path(&text(&op["file"])), text(&op["text"])).expect("запись"),
            "tail" => {
                let mut content = fs::read(self.path(&text(&op["file"]))).unwrap_or_default();
                content.extend(text(&op["text"]).bytes());
                fs::write(self.path(&text(&op["file"])), content).expect("запись");
            }
            "dir" => {
                let path = self.path(&text(&op["file"]));
                let _ = fs::remove_file(&path);
                let _ = fs::remove_dir_all(&path);
                fs::create_dir_all(format!("{path}/занято")).expect("каталог");
            }
            "gone" => {
                let _ = fs::remove_dir_all(&self.state);
                fs::write(&self.state, "").expect("запись");
            }
            "fix" => {
                let _ = fs::remove_file(&self.state);
                let _ = fs::remove_dir_all(&self.state);
                fs::create_dir_all(&self.state).expect("каталог");
            }
            other => panic!("нет операции {other}"),
        }
        Value::Null
    }

    fn shown(&self, reply: Value) -> Value {
        let names = [
            "ledger.jsonl",
            "blocklist.json",
            "journal.jsonl",
            "journal.jsonl.1",
        ];
        let files = names.map(|name| fs::read_to_string(self.path(name)).ok());
        let ledger = self.ledger.as_ref().map(Ledger::status);
        json!({"reply": reply, "ledger": ledger, "store": self.store.status(), "files": files})
    }
}

pub fn run(line: &str) -> String {
    let trace: Value = serde_json::from_str(line).expect("сценарий");
    let limits = &trace["limits"];
    let mut files = Files {
        state: format!("{}/state", text(&trace["dir"])),
        limits: Limits {
            retention: number(&limits["retentionSec"]) * 1000,
            max_keys: number(&limits["maxKeys"]) as usize,
            max_bytes: number(&limits["maxBytes"]) as usize,
        },
        journal_max: number(&limits["journalMaxBytes"]) as u64,
        ledger: None,
        store: Store::default(),
    };
    let ops = trace["ops"].as_array().expect("операции").iter();
    let out: Vec<Value> = ops
        .map(|op| {
            let reply = files.step(op);
            files.shown(reply)
        })
        .collect();
    maincraft_bridge::json::to_string(&out)
}
