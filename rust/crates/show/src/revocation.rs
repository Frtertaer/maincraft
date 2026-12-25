//! Отозванные токены — по номеру токена (jti). Два источника: SHOW_REVOKED_TOKENS (при запуске) и файл
//! SHOW_REVOKED_TOKENS_FILE, который сервис перечитывает сам, когда у файла меняется время или размер: владелец дописал
//! jti — соединения с этим токеном закрываются без перезапуска.
//!
//! В файле по одному jti в строке (можно через запятую или пробел), после `#` — комментарий; непохожее на jti
//! пропускается и считается. Файл пропал или не читается — действует последний прочитанный список: случайное удаление
//! файла не возвращает отозванный токен к жизни.

use crate::log;
use indexmap::IndexSet;
use maincraft_bridge::token::is_token_id;
use maincraft_moderation::uni::is_space;
use serde_json::{json, Value};
use std::time::SystemTime;

/// Текст файла → номера и число непохожих на jti.
fn parse(text: &str) -> (IndexSet<String>, usize) {
    let mut ids = IndexSet::new();
    let mut invalid = 0;
    for line in text.lines() {
        let body = line.split('#').next().unwrap_or_default();
        for item in body
            .split(|c| is_space(c) || c == ',')
            .filter(|s| !s.is_empty())
        {
            if is_token_id(item) {
                ids.insert(item.to_string());
            } else {
                invalid += 1;
            }
        }
    }
    (ids, invalid)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FileState {
    Off,
    Unread,
    Ok,
    Missing,
}

pub struct RevocationList {
    fixed: IndexSet<String>,
    file: Option<String>,
    from_file: IndexSet<String>,
    /// Время изменения и размер прочитанного файла.
    stamp: Option<(SystemTime, u64)>,
    invalid: usize,
    state: FileState,
}

impl RevocationList {
    pub fn new(ids: &[String], file: Option<&str>) -> Self {
        Self {
            fixed: ids.iter().cloned().collect(),
            file: file.map(str::to_string),
            from_file: IndexSet::new(),
            stamp: None,
            invalid: 0,
            state: file.map_or(FileState::Off, |_| FileState::Unread),
        }
    }

    pub fn has(&self, jti: &str) -> bool {
        self.fixed.contains(jti) || self.from_file.contains(jti)
    }

    /// Перечитать файл, если он изменился: номера, отозванные с прошлого раза.
    pub fn refresh(&mut self) -> Vec<String> {
        let Some(file) = &self.file else {
            return Vec::new();
        };
        let stamp = std::fs::metadata(file).and_then(|m| Ok((m.modified()?, m.len())));
        if stamp.as_ref().is_ok_and(|s| Some(*s) == self.stamp) {
            return Vec::new();
        }
        let (stamp, bytes) = match stamp.and_then(|s| Ok((s, std::fs::read(file)?))) {
            Ok(read) => read,
            Err(_) => {
                if self.state != FileState::Missing {
                    log::line(&format!("отзыв токенов: файл {file} не читается — действует последний прочитанный список ({})", self.from_file.len()));
                }
                self.state = FileState::Missing;
                self.stamp = None;
                return Vec::new();
            }
        };
        self.stamp = Some(stamp);
        let (ids, invalid) = parse(&String::from_utf8_lossy(&bytes));
        let added: Vec<String> = ids.iter().filter(|id| !self.has(id)).cloned().collect();
        if invalid > 0 && invalid != self.invalid {
            log::line(&format!(
                "отзыв токенов: {invalid} строк(и) в {file} не похожи на jti и пропущены"
            ));
        }
        if self.state == FileState::Ok || !added.is_empty() {
            log::line(&format!(
                "отзыв токенов: в файле {}, новых {}",
                ids.len(),
                added.len()
            ));
        }
        self.from_file = ids;
        self.invalid = invalid;
        self.state = FileState::Ok;
        added
    }

    pub fn status(&self) -> Value {
        let file = match self.state {
            FileState::Off => "off",
            FileState::Unread => "unread",
            FileState::Ok => "ok",
            FileState::Missing => "missing",
        };
        json!({
            "fromEnv": self.fixed.len(),
            "file": file,
            "fromFile": self.from_file.len(),
            "invalid": self.invalid,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    #[test]
    fn file_format() {
        let (ids, invalid) = parse(
            "# список\nobs-aaaaaaaa, obs-bbbbbbbb  # старый OBS\r\nшум obs-aaaaaaaa\nкороткий\n",
        );
        assert_eq!(
            ids.iter().map(String::as_str).collect::<Vec<_>>(),
            ["obs-aaaaaaaa", "obs-bbbbbbbb"]
        );
        assert_eq!(invalid, 2);
    }

    #[test]
    fn rereads_on_change_and_survives_a_lost_file() {
        let dir = TestDir::new("revocation");
        let file = dir.path("revoked.txt");
        let mut list = RevocationList::new(&["env-token-1".into()], Some(&file));
        assert!(list.refresh().is_empty());
        assert_eq!(list.status()["file"], "missing");

        std::fs::write(&file, "obs-aaaaaaaa\nenv-token-1\n").unwrap();
        assert_eq!(
            list.refresh(),
            ["obs-aaaaaaaa"],
            "номер из окружения уже отозван"
        );
        assert!(list.refresh().is_empty(), "файл не менялся");
        std::fs::write(&file, "obs-aaaaaaaa\nenv-token-1\nobs-bbbbbbbb\n").unwrap();
        assert_eq!(list.refresh(), ["obs-bbbbbbbb"]);

        std::fs::remove_file(&file).unwrap();
        assert!(list.refresh().is_empty());
        assert!(list.has("obs-aaaaaaaa") && list.has("env-token-1") && !list.has("obs-cccccccc"));
        assert_eq!(
            list.status(),
            json!({"fromEnv": 1, "file": "missing", "fromFile": 3, "invalid": 0})
        );
    }
}
