//! Долгие ключи оверлея (замечание критика №8: адрес в OBS не должен меняться каждый день).
//!
//! Ключ — `ovk_` + 32 случайных байта в base64url. В файле `SHOW_OVERLAY_KEYS_FILE` хранится не ключ, а его
//! SHA-256: строка `<имя> <sha256-hex>`. Ключ даёт только роль overlay (чтение, без команд) и живёт, пока строка
//! есть в файле: отзыв — удалить строку, сервис перечитывает файл сам (не чаще раза в секунду), без перезапуска.
//!
//! С `SHOW_OVERLAY_KEYS_MANAGE=1` ключи выдаёт и отзывает и сам сервис (REST `/api/v1/overlay-keys`, только роль
//! operator, для веб-панели): новая строка дописывается в конец, отзыв переписывает файл через временный файл и
//! rename в том же каталоге. Ключ возвращается один раз, в файле по-прежнему только хеш.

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

/// Имя ключа: как у CLI `overlay-key --name`.
pub fn name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Ключ для списка: имя и первые 8 знаков хеша (по ним владелец сверяет строку файла, сам ключ не восстановить).
#[derive(Debug, Clone, PartialEq)]
pub struct KeyInfo {
    pub name: String,
    pub fp: String,
}

#[derive(Debug, PartialEq)]
pub enum KeyErr {
    Off,
    BadName,
    NameTaken,
    Unknown,
    Io(String),
}

impl KeyErr {
    pub fn reason(&self) -> &'static str {
        match self {
            KeyErr::Off => "keys_off",
            KeyErr::BadName => "bad_name",
            KeyErr::NameTaken => "name_taken",
            KeyErr::Unknown => "unknown_key",
            KeyErr::Io(_) => "keys_io",
        }
    }
}

fn list_lines(text: &str) -> Vec<KeyInfo> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut it = line.split_whitespace();
        if let (Some(name), Some(hash)) = (it.next(), it.next()) {
            if hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()) {
                out.push(KeyInfo {
                    name: name.to_string(),
                    fp: hash[..8].to_ascii_lowercase(),
                });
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
    /// Запись файла из API: по одной за раз.
    write: Mutex<()>,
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
            write: Mutex::new(()),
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

    fn read_text(&self) -> Result<String, KeyErr> {
        let file = self.file.as_ref().ok_or(KeyErr::Off)?;
        match std::fs::read_to_string(file) {
            Ok(t) => Ok(t),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
            Err(e) => Err(KeyErr::Io(e.to_string())),
        }
    }

    /// Действующие ключи: имя и отпечаток хеша, в порядке файла.
    pub fn list(&self) -> Result<Vec<KeyInfo>, KeyErr> {
        Ok(list_lines(&self.read_text()?))
    }

    /// Новый ключ с именем `name`: строка дописывается в файл, ключ возвращается один раз.
    pub fn add(&self, name: &str) -> Result<String, KeyErr> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let file = self.file.as_ref().ok_or(KeyErr::Off)?;
        if !name_ok(name) {
            return Err(KeyErr::BadName);
        }
        let _w = self.write.lock().unwrap();
        let text = self.read_text()?;
        if list_lines(&text).iter().any(|k| k.name == name) {
            return Err(KeyErr::NameTaken);
        }
        let key = new_key();
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(file)
            .map_err(|e| KeyErr::Io(e.to_string()))?;
        let sep = if text.is_empty() || text.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        writeln!(f, "{sep}{name} {}", hash_key(&key)).map_err(|e| KeyErr::Io(e.to_string()))?;
        f.sync_all().map_err(|e| KeyErr::Io(e.to_string()))?;
        drop(f);
        self.reload(true);
        Ok(key)
    }

    /// Отзыв: убрать все строки с этим именем. Комментарии и чужие строки остаются как были.
    pub fn revoke(&self, name: &str) -> Result<usize, KeyErr> {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let file = self.file.as_ref().ok_or(KeyErr::Off)?;
        if !name_ok(name) {
            return Err(KeyErr::BadName);
        }
        let _w = self.write.lock().unwrap();
        let text = self.read_text()?;
        let mut removed = 0;
        let mut kept = String::with_capacity(text.len());
        for line in text.lines() {
            let t = line.trim();
            let first = t.split_whitespace().next().unwrap_or("");
            if !t.starts_with('#') && first == name {
                removed += 1;
                continue;
            }
            kept.push_str(line);
            kept.push('\n');
        }
        if removed == 0 {
            return Err(KeyErr::Unknown);
        }
        let dir = file
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("."));
        let base = file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "overlay-keys".into());
        let tmp = dir.join(format!(".{base}.{}.tmp", std::process::id()));
        let res = (|| -> std::io::Result<()> {
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp)?;
            f.write_all(kept.as_bytes())?;
            f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
            f.sync_all()?;
            std::fs::rename(&tmp, file)
        })();
        if let Err(e) = res {
            let _ = std::fs::remove_file(&tmp);
            return Err(KeyErr::Io(e.to_string()));
        }
        self.reload(true);
        Ok(removed)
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

    #[test]
    fn manage_from_api() {
        let dir = std::env::temp_dir().join(format!("ovk-manage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("keys");
        std::fs::write(
            &f,
            "# мои ключи\nold 0000000000000000000000000000000000000000000000000000000000000000",
        )
        .unwrap();
        let k = OverlayKeys::new(Some(f.clone()));
        let key = k.add("obs").unwrap();
        assert_eq!(k.lookup(&key).as_deref(), Some("obs"));
        assert_eq!(k.add("obs"), Err(KeyErr::NameTaken));
        assert_eq!(k.add("bad name"), Err(KeyErr::BadName));
        let names: Vec<String> = k.list().unwrap().into_iter().map(|i| i.name).collect();
        assert_eq!(names, vec!["old", "obs"]);
        assert_eq!(k.list().unwrap()[1].fp, hash_key(&key)[..8]);
        assert_eq!(k.revoke("obs"), Ok(1));
        assert_eq!(k.lookup(&key), None);
        assert_eq!(k.revoke("obs"), Err(KeyErr::Unknown));
        let text = std::fs::read_to_string(&f).unwrap();
        assert!(text.starts_with("# мои ключи\nold "));
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&f).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(OverlayKeys::new(None).add("x"), Err(KeyErr::Off));
        let _ = std::fs::remove_dir_all(dir);
    }
}
