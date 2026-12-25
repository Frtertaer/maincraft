//! Ошибки ввода-вывода теми же словами, что у Node: код (ENOENT, EACCES, ENOSPC…) в логе, причина при старте.

use std::io;

/// Ошибки Linux, которые бывают у файлов и сокетов.
const NAMES: [(i32, &str); 24] = [
    (1, "EPERM"),
    (2, "ENOENT"),
    (5, "EIO"),
    (12, "ENOMEM"),
    (13, "EACCES"),
    (16, "EBUSY"),
    (17, "EEXIST"),
    (20, "ENOTDIR"),
    (21, "EISDIR"),
    (23, "ENFILE"),
    (24, "EMFILE"),
    (27, "EFBIG"),
    (28, "ENOSPC"),
    (30, "EROFS"),
    (36, "ENAMETOOLONG"),
    (39, "ENOTEMPTY"),
    (98, "EADDRINUSE"),
    (99, "EADDRNOTAVAIL"),
    (101, "ENETUNREACH"),
    (104, "ECONNRESET"),
    (110, "ETIMEDOUT"),
    (111, "ECONNREFUSED"),
    (113, "EHOSTUNREACH"),
    (122, "EDQUOT"),
];

/// Код ошибки, как `e.code` в Node.
pub fn code(e: &io::Error) -> String {
    let Some(errno) = e.raw_os_error() else {
        return e.to_string();
    };
    let known = NAMES.iter().find(|(n, _)| *n == errno);
    known.map_or_else(|| format!("errno {errno}"), |(_, name)| name.to_string())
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
