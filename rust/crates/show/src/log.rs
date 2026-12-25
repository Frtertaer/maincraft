//! Лог сервиса: строка со временем в stdout (systemd и docker забирают его сами). Секретов в строках нет.

use crate::clock;
use std::io::Write;

pub fn line(text: &str) {
    let mut out = std::io::stdout().lock();
    // читатель лога ушёл (`| head`) — сервису из-за этого не падать
    let _ = writeln!(out, "{} {text}", clock::iso(clock::now_ms())).and_then(|()| out.flush());
}
