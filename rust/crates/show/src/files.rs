//! Файлы состояния на диске: права только владельцу; файл целиком — через временный рядом и rename, поэтому
//! полузаписанного не бывает.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

const OWNER_ONLY: u32 = 0o600;

/// Текст файла; None — файла нет.
pub fn read(path: &str) -> io::Result<Option<String>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Создать каталог файла.
pub fn make_dir(path: &str) -> io::Result<()> {
    let dir = Path::new(path).parent();
    dir.map_or(Ok(()), fs::create_dir_all)
}

/// Записать файл целиком.
pub fn replace(path: &str, body: &str) -> io::Result<()> {
    make_dir(path)?;
    let tmp = format!("{path}.tmp-{}", std::process::id());
    let write = || {
        OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(OWNER_ONLY)
            .open(&tmp)?
            .write_all(body.as_bytes())?;
        fs::rename(&tmp, path)
    };
    write().inspect_err(|_| {
        // недописанный файл занимал бы место, которого и так может не быть
        let _ = fs::remove_file(&tmp);
    })
}

/// Дописать в конец.
pub fn append(path: &str, text: &str) -> io::Result<()> {
    OpenOptions::new()
        .append(true)
        .create(true)
        .mode(OWNER_ONLY)
        .open(path)?
        .write_all(text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use std::os::unix::fs::PermissionsExt;

    fn names(dir: &str) -> Vec<String> {
        let list = fs::read_dir(dir).unwrap();
        let name = |e: io::Result<fs::DirEntry>| e.unwrap().file_name().into_string().unwrap();
        list.map(name).collect()
    }

    #[test]
    fn replaced_file_is_whole_and_private() {
        let dir = TestDir::new("files");
        let file = dir.path("новый/state.json");
        assert_eq!(read(&file).unwrap(), None, "нет файла — не ошибка");
        for body in ["длинное старое содержимое", "новое"] {
            replace(&file, body).unwrap();
            assert_eq!(read(&file).unwrap().as_deref(), Some(body));
        }
        append(&file, "+").unwrap();
        assert_eq!(read(&file).unwrap().as_deref(), Some("новое+"));
        let mode = fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, OWNER_ONLY);
        assert_eq!(names(&dir.path("новый")), ["state.json"]);
    }

    #[test]
    fn failed_replace_leaves_nothing_behind() {
        let dir = TestDir::new("files-failed");
        fs::create_dir_all(dir.path("d/занято/внутри")).unwrap();
        assert!(replace(&dir.path("d/занято"), "x").is_err());
        assert_eq!(names(&dir.path("d")), ["занято"]);
    }
}
