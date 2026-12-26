//! Журнал донатов на диске: ключи дедупликации и незакрытые донаты переживают перезапуск сервиса (порт
//! `donation-ledger.js`; файл тот же — сервис на Node и этот читают журналы друг друга).
//!
//! JSON Lines, запись на событие:
//! - `in` — донат принят, с самим донатом: по нему он проводится заново;
//! - `seen` — только ключ: донат закрыт, файл сжат;
//! - `sent` — заказ доната уходит в плагин, исполнен ли — неизвестно до ответа;
//! - `done` — донат закрыт.
//!
//! При запуске и когда файл вырос вдвое, он переписывается: остаются ключи не старше суток и незакрытые донаты, поэтому
//! текст доната лежит на диске, только пока донат не закрыт. Испорченная строка пропускается; нечитаемый файл — отказ при
//! запуске: сервис, который молча забыл ключи, проведёт повтор вебхука как второй донат. Ошибка записи шоу не
//! останавливает: следующая запись сначала переписывает файл из памяти, и пропущенное в нём снова есть.

use crate::{files, io_error, log};
use indexmap::IndexMap;
use maincraft_bridge::json::{self, utf16_len};
use maincraft_donations::host::{Before, Pending, Record};
use serde_json::{json, Value};
use std::io;

const MAX_KEY: usize = 200;

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Сколько помнить ключ, мс: с запасом к окну подписи вебхука и к повторам DonationAlerts.
    pub retention: i64,
    pub max_keys: usize,
    /// Файл меньше этого не сжимается.
    pub max_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            retention: 86_400_000,
            max_keys: 100_000,
            max_bytes: 4 << 20,
        }
    }
}

#[derive(Debug, Default)]
struct Stats {
    loaded_keys: usize,
    loaded_pending: usize,
    corrupt: u64,
    written: u64,
    compactions: u64,
    errors: u64,
}

#[derive(Debug)]
pub struct Ledger {
    file: String,
    limits: Limits,
    /// Ключ → когда принят, в порядке приёма.
    seen: IndexMap<String, i64>,
    pending: IndexMap<String, Pending>,
    bytes: usize,
    compacted_bytes: usize,
    /// Запись не удалась: в памяти больше, чем в файле, а он мог кончиться обрывком строки.
    behind: bool,
    last_error: Option<String>,
    stats: Stats,
}

fn line(record: &Value) -> String {
    json::to_string(record) + "\n"
}

impl Ledger {
    /// Прочитать файл, забыть старое, сжать.
    pub fn load(file: &str, limits: Limits, now: i64) -> Result<(Self, Before), String> {
        let text = files::read(file)
            .map_err(|e| format!("журнал донатов {file}: {}", io_error::code(&e)))?
            .unwrap_or_default();
        let mut ledger = Self {
            file: file.to_string(),
            limits,
            seen: IndexMap::new(),
            pending: IndexMap::new(),
            bytes: 0,
            compacted_bytes: 0,
            behind: false,
            last_error: None,
            stats: Stats::default(),
        };
        for line in text.split('\n').filter(|line| !line.is_empty()) {
            if ledger.read(line).is_none() {
                ledger.stats.corrupt += 1;
            }
        }
        ledger.prune(now);
        ledger.stats.loaded_keys = ledger.seen.len();
        ledger.stats.loaded_pending = ledger.pending.len();
        ledger.compact();
        let before = Before {
            seen: ledger.seen.keys().cloned().collect(),
            pending: ledger.pending.values().cloned().collect(),
        };
        Ok((ledger, before))
    }

    /// Строка файла; None — испорчена.
    fn read(&mut self, line: &str) -> Option<()> {
        let record = json::parse(line).ok()?;
        let key = record["key"].as_str()?;
        let at = record["at"].as_f64()? as i64;
        if key.is_empty() || utf16_len(key) > MAX_KEY {
            return None;
        }
        match record["k"].as_str()? {
            "in" => {
                // ключ помним, даже если донат испорчен: его повтор — всё равно повтор
                self.remember(key, at);
                let ev = serde_json::from_value(record["ev"].clone()).ok()?;
                let sent = false;
                self.pending
                    .insert(key.to_string(), Pending { ev, at, sent });
            }
            "seen" => {
                self.seen.entry(key.to_string()).or_insert(at);
            }
            "sent" => {
                if let Some(p) = self.pending.get_mut(key) {
                    p.sent = true;
                }
            }
            "done" => {
                self.pending.shift_remove(key);
            }
            _ => return None,
        }
        Some(())
    }

    /// Запомнить ключ последним.
    fn remember(&mut self, key: &str, at: i64) {
        self.seen.shift_remove(key);
        self.seen.insert(key.to_string(), at);
    }

    /// Забыть ключи старше срока и сверх предела, старые первыми; ключи незакрытых донатов — никогда.
    fn prune(&mut self, now: i64) {
        let old = now - self.limits.retention;
        let mut left = self.seen.len();
        let mut fresh = false;
        self.seen.retain(|key, at| {
            fresh |= left <= self.limits.max_keys && *at >= old;
            let keep = fresh || self.pending.contains_key(key);
            left -= usize::from(!keep);
            keep
        });
    }

    fn fail(&mut self, e: &io::Error) {
        self.stats.errors += 1;
        self.behind = true;
        let error = format!("журнал донатов: {}", io_error::code(e));
        if self.last_error.as_ref() != Some(&error) {
            log::line(&error);
        }
        self.last_error = Some(error);
    }

    /// Переписать файл из памяти. false — не удалось.
    fn compact(&mut self) -> bool {
        let mut body = String::new();
        for (key, at) in &self.seen {
            if !self.pending.contains_key(key) {
                body += &line(&json!({"k": "seen", "key": key, "at": at}));
            }
        }
        for (key, p) in &self.pending {
            body += &line(&json!({"k": "in", "key": key, "at": p.at, "ev": p.ev}));
            if p.sent {
                body += &line(&json!({"k": "sent", "key": key, "at": p.at}));
            }
        }
        if let Err(e) = files::replace(&self.file, &body) {
            self.fail(&e);
            return false;
        }
        self.bytes = body.len();
        self.compacted_bytes = body.len();
        self.behind = false;
        self.stats.compactions += 1;
        true
    }

    fn append(&mut self, record: &Value, now: i64) {
        if self.behind && self.compact() {
            return;
        }
        let start = if self.behind { "\n" } else { "" };
        let text = format!("{start}{}", line(record));
        match files::append(&self.file, &text) {
            Ok(()) => {
                self.bytes += text.len();
                self.stats.written += 1;
            }
            Err(e) => self.fail(&e),
        }
        if self.bytes > self.limits.max_bytes.max(2 * self.compacted_bytes) {
            self.prune(now);
            self.compact();
        }
    }

    pub fn write(&mut self, record: Record, now: i64) {
        match record {
            Record::Accepted(ev) => {
                let key = ev.key();
                self.remember(&key, now);
                let record = json!({"k": "in", "key": key, "at": now, "ev": ev});
                let (at, sent) = (now, false);
                self.pending.insert(key, Pending { ev, at, sent });
                self.append(&record, now);
                if self.seen.len() > self.limits.max_keys {
                    self.prune(now);
                }
            }
            Record::Sent(key) => {
                // повтор команды ничего не меняет: после перезапуска донат всё равно не повторять
                if let Some(p) = self.pending.get_mut(&key).filter(|p| !p.sent) {
                    p.sent = true;
                    self.append(&json!({"k": "sent", "key": key, "at": now}), now);
                }
            }
            Record::Closed { key, status } => {
                if self.pending.shift_remove(&key).is_some() {
                    let record = json!({"k": "done", "key": key, "at": now, "status": status});
                    self.append(&record, now);
                }
            }
        }
    }

    pub fn status(&self) -> Value {
        let s = &self.stats;
        json!({
            "file": true,
            "keys": self.seen.len(),
            "pending": self.pending.len(),
            "bytes": self.bytes,
            "loadedKeys": s.loaded_keys,
            "loadedPending": s.loaded_pending,
            "corrupt": s.corrupt,
            "written": s.written,
            "compactions": s.compactions,
            "errors": s.errors,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use maincraft_donations::{Kind, Source, ViewerEvent};
    use std::fs;

    const NOW: i64 = 1_790_000_000_000;

    fn donation(id: &str) -> ViewerEvent {
        ViewerEvent {
            source: Source::Webhook,
            id: id.into(),
            kind: Kind::Donation,
            user: "Зритель".into(),
            amount: 100.0,
            currency: "RUB".into(),
            value: 100.0,
            message: "!угроза".into(),
            ts: NOW as f64,
        }
    }

    fn open(file: &str, now: i64) -> (Ledger, Before) {
        Ledger::load(file, Limits::default(), now).unwrap()
    }

    fn done(id: &str) -> Record {
        let key = format!("webhook:{id}");
        let status = "executed";
        Record::Closed { key, status }
    }

    /// Незакрытые донаты: номер и ушёл ли заказ в плагин.
    fn unfinished(before: &Before) -> Vec<(&str, bool)> {
        let list = before.pending.iter();
        list.map(|p| (p.ev.id.as_str(), p.sent)).collect()
    }

    #[test]
    fn restart_returns_what_was_not_finished() {
        let dir = TestDir::new("ledger");
        let file = dir.path("ledger.jsonl");
        let (mut ledger, before) = open(&file, NOW);
        assert!(before.seen.is_empty() && before.pending.is_empty());
        for id in ["1", "2", "3"] {
            ledger.write(Record::Accepted(donation(id)), NOW);
        }
        ledger.write(Record::Sent("webhook:2".into()), NOW);
        ledger.write(done("1"), NOW);

        let (_, before) = open(&file, NOW + 1000);
        assert_eq!(before.seen, ["webhook:1", "webhook:2", "webhook:3"]);
        assert_eq!(unfinished(&before), [("2", true), ("3", false)]);
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!(text.matches("Зритель").count(), 2, "закрытый — только ключ");
    }

    #[test]
    fn torn_line_does_not_swallow_the_next_record() {
        let dir = TestDir::new("ledger-torn");
        let file = dir.path("ledger.jsonl");
        open(&file, NOW)
            .0
            .write(Record::Accepted(donation("1")), NOW);
        files::append(&file, "{\"k\":\"done\",\"key\":\"web").unwrap();

        let (mut ledger, before) = open(&file, NOW);
        assert_eq!(unfinished(&before), [("1", false)]);
        assert_eq!(ledger.status()["corrupt"], 1);
        ledger.write(Record::Accepted(donation("2")), NOW);
        assert_eq!(
            unfinished(&open(&file, NOW).1),
            [("1", false), ("2", false)]
        );
    }

    #[test]
    fn record_missed_by_a_full_disk_is_written_later() {
        let dir = TestDir::new("ledger-disk");
        let file = dir.path("state/ledger.jsonl");
        let (mut ledger, _) = open(&file, NOW);
        ledger.write(Record::Accepted(donation("1")), NOW);
        // каталога нет, и создать его нельзя
        fs::remove_dir_all(dir.path("state")).unwrap();
        fs::write(dir.path("state"), "").unwrap();
        ledger.write(Record::Accepted(donation("2")), NOW);
        assert_eq!(ledger.status()["errors"], 1);
        fs::remove_file(dir.path("state")).unwrap();
        ledger.write(done("1"), NOW);
        assert_eq!(unfinished(&open(&file, NOW).1), [("2", false)]);
    }

    #[test]
    fn old_and_extra_keys_go_but_unfinished_donations_stay() {
        let dir = TestDir::new("ledger-limits");
        let file = dir.path("ledger.jsonl");
        let limits = Limits {
            retention: 60_000,
            max_keys: 2,
            max_bytes: 1,
        };
        let load = |now| Ledger::load(&file, limits, now).unwrap();
        let (mut ledger, _) = load(NOW);
        for id in ["незакрытый", "a", "b", "c"] {
            ledger.write(Record::Accepted(donation(id)), NOW);
        }
        for id in ["a", "b", "c"] {
            ledger.write(done(id), NOW);
        }
        let seen = |now| load(now).1.seen;
        assert_eq!(seen(NOW), ["webhook:незакрытый", "webhook:c"]);
        assert_eq!(seen(NOW + 60_001), ["webhook:незакрытый"]);
    }

    #[test]
    fn unreadable_file_refuses_to_start() {
        let dir = TestDir::new("ledger-refused");
        let file = dir.path("ledger.jsonl");
        fs::create_dir(&file).unwrap();
        let why = Ledger::load(&file, Limits::default(), NOW).unwrap_err();
        assert_eq!(why, format!("журнал донатов {file}: EISDIR"));
    }
}
