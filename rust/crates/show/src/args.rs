//! Параметры командной строки, строго (порт `scripts/lib/cli.mjs`): опечатка в параметре не должна молча менять
//! поведение. `--имя значение` или `--имя=значение`; `-h` и `--help` — справка.

use std::collections::HashMap;

/// Параметр команды.
pub enum Opt {
    /// С обязательным значением.
    Value(&'static str),
    Flag(&'static str),
}

#[derive(Debug, Default)]
pub struct Args {
    values: HashMap<&'static str, String>,
    pub help: bool,
}

impl Args {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str)
    }

    pub fn has(&self, name: &str) -> bool {
        self.values.contains_key(name)
    }
}

/// Err — причина одной строкой.
pub fn parse(argv: &[String], options: &[Opt]) -> Result<Args, String> {
    let mut out = Args::default();
    let mut rest = argv.iter();
    while let Some(arg) = rest.next() {
        let Some(long) = arg.strip_prefix("--").filter(|a| !a.is_empty()) else {
            match arg.as_str() {
                "-h" => out.help = true,
                _ if arg.len() > 1 && arg.starts_with('-') && arg != "--" => {
                    return Err(format!("неизвестный параметр: {arg}"));
                }
                _ => return Err(format!("лишний аргумент: {arg}")),
            }
            continue;
        };
        let (name, given) = match long.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (long, None),
        };
        let known = options.iter().find_map(|o| match o {
            Opt::Value(n) if *n == name => Some((*n, true)),
            Opt::Flag(n) if *n == name => Some((*n, false)),
            _ => None,
        });
        match (known.or((name == "help").then_some(("help", false))), given) {
            (None, _) => return Err(format!("неизвестный параметр: --{name}")),
            (Some((_, false)), Some(_)) => return Err(format!("--{name} — без значения")),
            (Some(("help", _)), None) => out.help = true,
            (Some((name, false)), None) => {
                out.values.insert(name, String::new());
            }
            (Some((name, true)), given) => {
                let value = match given {
                    Some(v) => v.to_string(),
                    // следующий параметр — не значение: `--env --port 1` забыл файл
                    None => rest
                        .next()
                        .filter(|v| !v.starts_with('-') || v.len() == 1)
                        .cloned()
                        .ok_or_else(|| format!("нет значения у --{name}"))?,
                };
                out.values.insert(name, value);
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(argv: &str) -> Result<Args, String> {
        let argv: Vec<String> = argv.split_whitespace().map(str::to_string).collect();
        parse(
            &argv,
            &[Opt::Value("env"), Opt::Value("port"), Opt::Flag("quiet")],
        )
    }

    #[test]
    fn values_flags_and_help() {
        let a = run("--env a.env --port=5 --quiet").unwrap();
        assert_eq!((a.get("env"), a.get("port")), (Some("a.env"), Some("5")));
        assert!(a.has("quiet") && !a.help);
        assert!(run("-h").unwrap().help && run("--env x --help").unwrap().help);
        assert_eq!(run("--env a --env b").unwrap().get("env"), Some("b"));
    }

    #[test]
    fn mistakes_are_named() {
        for (argv, why) in [
            ("--prot 5", "неизвестный параметр: --prot"),
            ("-p", "неизвестный параметр: -p"),
            ("--env", "нет значения у --env"),
            ("--env --port 5", "нет значения у --env"),
            ("--quiet=1", "--quiet — без значения"),
            ("--help=1", "--help — без значения"),
            ("extra", "лишний аргумент: extra"),
        ] {
            assert_eq!(run(argv).unwrap_err(), why, "{argv}");
        }
    }
}
