//! Долгие ключи оверлея (замечание критика №8: адрес в OBS не должен меняться каждый день).
//!
//! Ключ — `ovk_` + 32 случайных байта в base64url. В файле `SHOW_OVERLAY_KEYS_FILE` хранится не ключ, а его
//! SHA-256: строка `<имя> <sha256-hex>`. Ключ даёт только роль overlay (чтение, без команд) и живёт, пока строка
//! есть в файле: отзыв — удалить строку, сервис перечитывает файл сам (не чаще раза в секунду), без перезапуска.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Instant, SystemTime};

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use sha2::{Digest, Sha256};

pub const PREFIX: &str = "ovk_";

pub fn hash_key(key: &str) -> String {
    let d = Sha256::digest(key.as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn new_key() -> String {
    use rand::RngCore;
    let mut b = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    format!("{PREFIX}{}", B64.encode(b))
}

pub fn parse_keys(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut it = line.split_whitespace();
        if let (Some(name), Some(hash)) = (it.next(), it.next()) {
            if hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()) {
                out.insert(hash.to_ascii_lowercase(), name.to_string());
            }
        }
    }
    out
}

struct State {
    by_hash: HashMap<String, String>,
    mtime: Option<SystemTime>,
    checked: Option<Instant>,
}

pub struct OverlayKeys {
    file: Option<PathBuf>,
    state: Mutex<State>,
}

impl OverlayKeys {
    pub fn new(file: Option<PathBuf>) -> OverlayKeys {
        let k = OverlayKeys {
            file,
            state: Mutex::new(State {
                by_hash: HashMap::new(),
                mtime: None,
                checked: None,
            }),
        };
        k.reload(true);
        k
    }

    fn reload(&self, force: bool) {
        let file = match &self.file {
            Some(f) => f,
            None => return,
        };
        let mut st = self.state.lock().unwrap();
        if !force && st.checked.is_some_and(|c| c.elapsed().as_millis() < 1000) {
            return;
        }
        st.checked = Some(Instant::now());
        let mtime = std::fs::metadata(file).and_then(|m| m.modified()).ok();
        if !force && mtime == st.mtime {
            return;
        }
        st.mtime = mtime;
        // нет файла или не читается — ключей нет (все отозваны), сервис работает дальше
        st.by_hash = std::fs::read_to_string(file)
            .map(|t| parse_keys(&t))
            .unwrap_or_default();
    }

    /// Имя ключа, если ключ действует.
    pub fn lookup(&self, key: &str) -> Option<String> {
        if self.file.is_none() || !key.starts_with(PREFIX) || key.len() > 128 {
            return None;
        }
        self.reload(false);
        let h = hash_key(key);
        self.state.lock().unwrap().by_hash.get(&h).cloned()
    }

    pub fn enabled(&self) -> bool {
        self.file.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_and_revoke() {
        let dir = std::env::temp_dir().join(format!("ovk-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("keys");
        let key = new_key();
        std::fs::write(&f, format!("# keys\nobs {}\n", hash_key(&key))).unwrap();
        let k = OverlayKeys::new(Some(f.clone()));
        assert_eq!(k.lookup(&key).as_deref(), Some("obs"));
        assert_eq!(k.lookup(&new_key()), None);
        std::fs::write(&f, "# all revoked\n").unwrap();
        k.reload(true);
        assert_eq!(k.lookup(&key), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
