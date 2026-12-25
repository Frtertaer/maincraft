//! Ошибки ввода-вывода теми же словами, что у Node: код (ENOENT, EACCES, ENOSPC…) в логе, причина при старте.

use std::io;

/// Код ошибки, как `e.code` в Node.
pub fn code(e: &io::Error) -> String {
    let name = match e.raw_os_error() {
        Some(1) => "EPERM",
        Some(2) => "ENOENT",
        Some(5) => "EIO",
        Some(13) => "EACCES",
        Some(20) => "ENOTDIR",
        Some(21) => "EISDIR",
        Some(24) => "EMFILE",
        Some(28) => "ENOSPC",
        Some(30) => "EROFS",
        Some(98) => "EADDRINUSE",
        Some(99) => "EADDRNOTAVAIL",
        Some(n) => return format!("errno {n}"),
        None => return e.to_string(),
    };
    name.to_string()
}

/// Причина отказа открыть файл.
pub fn open(e: &io::Error, path: &str) -> String {
    let what = match e.kind() {
        io::ErrorKind::NotFound => "no such file or directory",
        io::ErrorKind::PermissionDenied => "permission denied",
        io::ErrorKind::IsADirectory => "illegal operation on a directory",
        _ => return format!("{}: open '{path}'", code(e)),
    };
    format!("{}: {what}, open '{path}'", code(e))
}
