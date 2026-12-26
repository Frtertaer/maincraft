//! Стоп-лист и журнал модерации на диске (порт `moderation-store.js`, файлы те же).
//!
//! - Стоп-лист — JSON-массив, пишется целиком. Испорченный — отказ при запуске: шоу, которое молча потеряло стоп-лист,
//!   хуже незапустившегося.
//! - Журнал — JSON Lines, запись на решение; вырос до предела — становится `<имя>.1` (хранится один прошлый), начинается
//!   новый. Сырых текстов в записях нет.
//!
//! Ошибка диска шоу не останавливает: строка в лог (одна на вид ошибки подряд) и счётчик в `GET /state`.

use crate::{files, io_error, log};
use maincraft_bridge::json::{self, utf16_len};
use maincraft_moderation::moderator::Blocked;
use maincraft_moderation::uni::is_space;
use serde::Serialize;
use serde_json::ser::{PrettyFormatter, Serializer};
use serde_json::{json, Value};
use std::io;

pub const JOURNAL_MAX_BYTES: u64 = 5 << 20;
const BLOCKLIST_MAX: usize = 10_000;
const MAX_KEY: usize = 64;

#[derive(Debug, Default)]
struct Stats {
    journal_written: u64,
    journal_rotated: u64,
    journal_errors: u64,
    blocklist_saved: u64,
    blocklist_errors: u64,
    blocklist_loaded: usize,
}

#[derive(Debug, Default)]
pub struct Store {
    blocklist: Option<String>,
    journal: Option<String>,
    journal_max: u64,
    /// Размер журнала; None — узнать перед записью.
    journal_bytes: Option<u64>,
    last_error: Option<String>,
    stats: Stats,
}

impl Store {
    pub fn new(blocklist: Option<String>, journal: Option<String>, journal_max: u64) -> Self {
        Self {
            blocklist,
            journal,
            journal_max,
            ..Self::default()
        }
    }

    fn failed(&mut self, what: &str, e: &io::Error) {
        let error = format!("модерация: {what}: {}", io_error::code(e));
        if self.last_error.as_ref() != Some(&error) {
            log::line(&error);
        }
        self.last_error = Some(error);
    }

    /// Стоп-лист из файла; нет файла — пустой.
    pub fn load_blocked(&mut self) -> Result<Vec<Blocked>, String> {
        let Some(file) = &self.blocklist else {
            return Ok(Vec::new());
        };
        let refuse = |why: &str| format!("стоп-лист {file}: {why}");
        let text = files::read(file)
            .map_err(|e| refuse(&io_error::code(&e)))?
            .unwrap_or_default();
        if text.chars().all(is_space) {
            return Ok(Vec::new());
        }
        let Value::Array(list) = json::parse(&text).map_err(|_| refuse("не JSON"))? else {
            return Err(refuse("нужен JSON-массив"));
        };
        let list: Vec<Blocked> = list
            .iter()
            .filter_map(Blocked::read)
            .filter(|b| utf16_len(&b.key) <= MAX_KEY)
            .take(BLOCKLIST_MAX)
            .collect();
        self.stats.blocklist_loaded = list.len();
        Ok(list)
    }

    /// Записать стоп-лист целиком.
    pub fn save_blocked(&mut self, list: &[Blocked]) {
        let Some(file) = &self.blocklist else {
            return;
        };
        let mut body = Vec::new();
        let mut pretty = Serializer::with_formatter(&mut body, PrettyFormatter::with_indent(b" "));
        let list = &list[..list.len().min(BLOCKLIST_MAX)];
        list.serialize(&mut pretty).expect("строки и числа");
        body.push(b'\n');
        match files::replace(file, &String::from_utf8_lossy(&body)) {
            Ok(()) => self.stats.blocklist_saved += 1,
            Err(e) => {
                self.stats.blocklist_errors += 1;
                self.failed("blocklistErrors", &e);
            }
        }
    }

    /// Дописать решение в журнал.
    pub fn journal(&mut self, entry: &impl Serialize) {
        let line = json::to_string(entry) + "\n";
        if let Err(e) = self.append(&line) {
            self.journal_bytes = None;
            self.stats.journal_errors += 1;
            self.failed("journalErrors", &e);
        }
    }

    fn append(&mut self, line: &str) -> io::Result<()> {
        let Some(file) = &self.journal else {
            return Ok(());
        };
        let mut size = match self.journal_bytes {
            Some(size) => size,
            None => {
                files::make_dir(file)?;
                std::fs::metadata(file).map_or(0, |m| m.len())
            }
        };
        let more = line.len() as u64;
        if size > 0 && size + more > self.journal_max {
            std::fs::rename(file, format!("{file}.1"))?;
            size = 0;
            self.stats.journal_rotated += 1;
        }
        files::append(file, line)?;
        self.journal_bytes = Some(size + more);
        self.stats.journal_written += 1;
        Ok(())
    }

    pub fn status(&self) -> Value {
        let s = &self.stats;
        json!({
            "blocklistFile": self.blocklist.is_some(),
            "journalFile": self.journal.is_some(),
            "journalWritten": s.journal_written,
            "journalRotated": s.journal_rotated,
            "journalErrors": s.journal_errors,
            "blocklistSaved": s.blocklist_saved,
            "blocklistErrors": s.blocklist_errors,
            "blocklistLoaded": s.blocklist_loaded,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use std::fs;

    fn blocked(key: &str) -> Blocked {
        Blocked {
            key: key.into(),
            name: Some(key.to_uppercase()),
            at: 1_790_000_000_000,
            by: "operator:x".into(),
            reason: None,
        }
    }

    #[test]
    fn block_list_survives_a_restart() {
        let dir = TestDir::new("blocklist");
        let file = dir.path("blocklist.json");
        let mut store = Store::new(Some(file.clone()), None, JOURNAL_MAX_BYTES);
        assert_eq!(store.load_blocked(), Ok(vec![]), "файла ещё нет");
        let list = [blocked("вася"), blocked("петя")];
        store.save_blocked(&list);
        assert_eq!(store.load_blocked().unwrap(), list);

        // правленый руками: обязателен только ключ, негодные записи пропускаются
        fs::write(&file, r#"[{"key": "маша"}, {"name": "без ключа"}, 5]"#).unwrap();
        let keys = store.load_blocked().unwrap().into_iter().map(|b| b.key);
        assert_eq!(keys.collect::<Vec<_>>(), ["маша"]);
        for (text, why) in [("[", "не JSON"), ("{}", "нужен JSON-массив")] {
            fs::write(&file, text).unwrap();
            let refused = Err(format!("стоп-лист {file}: {why}"));
            assert_eq!(store.load_blocked(), refused);
        }
    }

    #[test]
    fn journal_keeps_one_previous_file() {
        let dir = TestDir::new("journal");
        let file = dir.path("journal.jsonl");
        let mut store = Store::new(None, Some(file.clone()), 20);
        for seq in 1..=5 {
            store.journal(&json!({"seq": seq}));
        }
        // запись — 10 байт, в файл помещаются две
        let read = |path: &str| fs::read_to_string(path).unwrap();
        assert_eq!(read(&file), "{\"seq\":5}\n");
        assert_eq!(read(&format!("{file}.1")), "{\"seq\":3}\n{\"seq\":4}\n");
        assert_eq!(store.status()["journalRotated"], 2);
    }
}
