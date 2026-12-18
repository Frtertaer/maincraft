//! Файл .env: KEY=VALUE построчно, как `modules/show-service/src/env.js`. Переменные окружения процесса сильнее
//! файла (systemd EnvironmentFile, docker -e и ручной запуск ведут себя одинаково).
//!
//! Формат: пустые строки и строки с # пропускаются; префикс `export ` допускается; значение без кавычек обрезается и
//! теряет комментарий после ` #`; в '…' — как есть; в "…" — экранирование \n, \t, \", \\.

use std::collections::BTreeMap;

pub type Env = BTreeMap<String, String>;

#[derive(Debug)]
pub struct EnvError(pub String);

impl std::fmt::Display for EnvError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn key_ok(k: &str) -> bool {
    let mut it = k.chars();
    match it.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    it.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Текст .env → словарь. Ошибка называет строку, но не печатает значение (там может быть секрет).
pub fn parse_env(text: &str) -> Result<Env, EnvError> {
    let mut out = Env::new();
    for (i, raw_line) in text.split('\n').enumerate() {
        let n = i + 1;
        let mut line = raw_line.strip_suffix('\r').unwrap_or(raw_line).trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("export ") {
            line = rest.trim();
        }
        let eq = match line.find('=') {
            Some(p) if p > 0 => p,
            _ => return Err(EnvError(format!(".env, строка {n}: ожидается KEY=VALUE"))),
        };
        let key = line[..eq].trim();
        if !key_ok(key) {
            return Err(EnvError(format!(
                ".env, строка {n}: недопустимое имя переменной"
            )));
        }
        let raw = line[eq + 1..].trim();
        let value = if let Some(rest) = raw.strip_prefix('\'') {
            match rest.find('\'') {
                Some(end) => rest[..end].to_string(),
                None => {
                    return Err(EnvError(format!(
                        ".env, строка {n}: нет закрывающей кавычки у {key}"
                    )))
                }
            }
        } else if let Some(rest) = raw.strip_prefix('"') {
            let mut v = String::new();
            let mut chars = rest.chars();
            let mut closed = false;
            while let Some(c) = chars.next() {
                if c == '\\' {
                    match chars.next() {
                        Some('n') => v.push('\n'),
                        Some('t') => v.push('\t'),
                        Some(o) => v.push(o),
                        None => {
                            v.push('\\');
                            break;
                        }
                    }
                } else if c == '"' {
                    closed = true;
                    break;
                } else {
                    v.push(c);
                }
            }
            if !closed {
                return Err(EnvError(format!(
                    ".env, строка {n}: нет закрывающей кавычки у {key}"
                )));
            }
            v
        } else {
            // комментарий: пробельный символ и #
            let bytes: Vec<char> = raw.chars().collect();
            let mut cut = bytes.len();
            for j in 1..bytes.len() {
                if bytes[j] == '#' && bytes[j - 1].is_whitespace() {
                    cut = j - 1;
                    break;
                }
            }
            bytes[..cut].iter().collect::<String>().trim().to_string()
        };
        out.insert(key.to_string(), value);
    }
    Ok(out)
}

/// Окружение сервиса: файл (если указан) и окружение процесса поверх.
pub fn load_env(file: Option<&str>) -> Result<Env, EnvError> {
    let mut out = match file {
        Some(path) => {
            let text =
                std::fs::read_to_string(path).map_err(|e| EnvError(format!("{path}: {e}")))?;
            parse_env(&text)?
        }
        None => Env::new(),
    };
    for (k, v) in std::env::vars() {
        out.insert(k, v);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats() {
        let e = parse_env(
            "# c\n\nexport A=1\nB = two # comment\nC='x # y'\nD=\"a\\nb\\\"c\"\nE=\nF=a#b\n",
        )
        .unwrap();
        assert_eq!(e["A"], "1");
        assert_eq!(e["B"], "two");
        assert_eq!(e["C"], "x # y");
        assert_eq!(e["D"], "a\nb\"c");
        assert_eq!(e["E"], "");
        assert_eq!(e["F"], "a#b");
    }

    #[test]
    fn errors_do_not_print_values() {
        let err = parse_env("SECRET\n").unwrap_err().0;
        assert!(err.contains("строка 1"));
        let err = parse_env("S='topsecret\n").unwrap_err().0;
        assert!(!err.contains("topsecret"));
        assert!(parse_env("1A=x").is_err());
    }
}
