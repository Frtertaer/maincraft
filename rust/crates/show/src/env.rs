//! Окружение сервиса: файл .env и переменные процесса поверх него (порт `env.js`). systemd EnvironmentFile, docker -e и
//! ручной запуск ведут себя одинаково.
//!
//! Формат файла: KEY=VALUE построчно; пустые строки и строки с `#` пропускаются, префикс `export ` допускается. Значение
//! без кавычек обрезается и теряет комментарий после ` #`; в '…' — как есть; в "…" — экранирование \n, \t, \", \\.

use crate::io_error;
use maincraft_moderation::uni::is_space;
use std::collections::BTreeMap;

pub type Env = BTreeMap<String, String>;

fn is_key(k: &str) -> bool {
    k.bytes()
        .enumerate()
        .all(|(i, b)| b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit()))
        && !k.is_empty()
}

/// Значение в "…": текст до закрывающей кавычки; None — её нет.
fn double_quoted(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = raw.chars();
    loop {
        match chars.next()? {
            '"' => return Some(out),
            '\\' => out.push(match chars.next()? {
                'n' => '\n',
                't' => '\t',
                c => c,
            }),
            c => out.push(c),
        }
    }
}

/// Значение без кавычек: до комментария (пробел и `#`).
fn unquoted(raw: &str) -> &str {
    let comment = raw
        .char_indices()
        .find(|&(i, c)| is_space(c) && raw[i + c.len_utf8()..].starts_with('#'));
    match comment {
        Some((i, _)) => raw[..i].trim_matches(is_space),
        None => raw,
    }
}

/// Текст .env. Ошибка называет строку, но не печатает значение: там может быть секрет.
pub fn parse(text: &str) -> Result<Env, String> {
    let mut out = Env::new();
    for (i, line) in text.split('\n').enumerate() {
        let bad = |what: &str| format!(".env, строка {}: {what}", i + 1);
        let line = line.trim_matches(is_space);
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line
            .strip_prefix("export ")
            .map_or(line, |l| l.trim_matches(is_space));
        let (key, raw) = line
            .split_once('=')
            .filter(|(k, _)| !k.is_empty())
            .ok_or_else(|| bad("ожидается KEY=VALUE"))?;
        let key = key.trim_matches(is_space);
        if !is_key(key) {
            return Err(bad("недопустимое имя переменной"));
        }
        let raw = raw.trim_matches(is_space);
        let value = match raw.as_bytes().first() {
            Some(b'\'') => raw[1..].split_once('\'').map(|(v, _)| v.to_string()),
            Some(b'"') => double_quoted(&raw[1..]),
            _ => Some(unquoted(raw).to_string()),
        };
        let value = value.ok_or_else(|| bad(&format!("нет закрывающей кавычки у {key}")))?;
        out.insert(key.to_string(), value);
    }
    Ok(out)
}

/// Файл (если указан) и окружение процесса поверх.
pub fn load(file: Option<&str>) -> Result<Env, String> {
    let mut out = match file {
        None => Env::new(),
        Some(path) => {
            let bytes = std::fs::read(path).map_err(|e| io_error::open(&e, path))?;
            parse(&String::from_utf8_lossy(&bytes))?
        }
    };
    out.extend(std::env::vars_os().map(|(k, v)| {
        (
            k.to_string_lossy().into_owned(),
            v.to_string_lossy().into_owned(),
        )
    }));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_quotes_and_comments() {
        let e = parse(concat!(
            "\u{feff}# c\r\n\r\nexport A=1\r\n",
            "B = two # comment\nC='x # y' tail\nD=\"a\\nb\\\"c\\\\\"\nE=\nF=a#b\nG=#x\nH= # пусто\n"
        ))
        .unwrap();
        let get = |k: &str| e[k].as_str();
        assert_eq!((get("A"), get("B"), get("C")), ("1", "two", "x # y"));
        assert_eq!((get("D"), get("E"), get("F")), ("a\nb\"c\\", "", "a#b"));
        assert_eq!(
            (get("G"), get("H")),
            ("#x", "# пусто"),
            "как в JS: комментарий — только после пробела внутри значения"
        );
    }

    #[test]
    fn errors_name_the_line_but_not_the_value() {
        assert_eq!(
            parse("A=1\nSECRET\n").unwrap_err(),
            ".env, строка 2: ожидается KEY=VALUE"
        );
        assert_eq!(
            parse("1A=x").unwrap_err(),
            ".env, строка 1: недопустимое имя переменной"
        );
        for quote in ["S='topsecret", "S=\"topsecret", "S=\"topsecret\\"] {
            assert_eq!(
                parse(quote).unwrap_err(),
                ".env, строка 1: нет закрывающей кавычки у S"
            );
        }
    }
}
