//! `maincraft-show` — show-сервис одной командой и токены для него. Справка — `--help` (тексты — `usage/`).
//!
//! Код выхода: 0 — готово или штатная остановка; 1 — внутренняя ошибка; 2 — неверные параметры, настройки или занятый
//! порт.

mod token;

use maincraft_show::args::{self, Args, Opt};
use maincraft_show::{config, env, random, service};
use std::process::ExitCode;
use tokio::signal::unix::{signal, SignalKind};

const USAGE: &str = include_str!("usage/serve.txt");
const TOKEN_USAGE: &str = include_str!("usage/token.txt");

fn fail(why: &str) -> ExitCode {
    eprintln!("{why}");
    ExitCode::from(2)
}

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let (command, rest) = match argv.first().map(String::as_str) {
        Some(c @ ("serve" | "token" | "gen-secret")) => (c, &argv[1..]),
        _ => ("serve", &argv[..]),
    };
    let (options, usage): (&[Opt], _) = match command {
        "token" => (&token::OPTIONS, TOKEN_USAGE),
        "gen-secret" => (&[], TOKEN_USAGE),
        _ => (
            &[
                Opt::Value("env"),
                Opt::Value("host"),
                Opt::Value("port"),
                Opt::Flag("version"),
            ],
            USAGE,
        ),
    };
    let args = match args::parse(rest, options) {
        Ok(args) => args,
        Err(why) => return fail(&format!("{why} (--help — справка)")),
    };
    if args.help {
        print!("{usage}");
        return ExitCode::SUCCESS;
    }
    match command {
        "gen-secret" => {
            println!("{}", random::b64url::<48>());
            ExitCode::SUCCESS
        }
        "token" => match token::run(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(why) => fail(&why),
        },
        _ if args.has("version") => {
            print_version();
            ExitCode::SUCCESS
        }
        _ => serve(&args),
    }
}

/// `maincraft-show 0.1.0 (исходники 1a2b…)`; без скобок — собран не `scripts/build-service.sh`.
fn print_version() {
    print!("{} {}", config::SERVICE_NAME, config::SERVICE_VERSION);
    match config::SOURCES {
        Some(sources) => println!(" (исходники {sources})"),
        None => println!(),
    }
}

fn settings(args: &Args) -> Result<config::Config, String> {
    let mut env = env::load(args.get("env"))?;
    for (name, option) in [("SHOW_HTTP_HOST", "host"), ("SHOW_HTTP_PORT", "port")] {
        if let Some(value) = args.get(option).filter(|v| !v.is_empty()) {
            env.insert(name.into(), value.into());
        }
    }
    config::from_env(&env).map_err(|e| e.to_string())
}

fn serve(args: &Args) -> ExitCode {
    let cfg = match settings(args) {
        Ok(cfg) => cfg,
        Err(why) => return fail(&format!("show-сервис не запущен: {why}")),
    };
    // вся работа с состоянием — под одним замком: больше потоков не ускорят
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build();
    let runtime = match runtime {
        Ok(runtime) => runtime,
        Err(e) => return fail(&format!("show-сервис не запущен: {e}")),
    };
    let result = runtime.block_on(async { service::run(cfg, stop_signal()).await });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(service::Failed::Start(why)) => fail(&format!("show-сервис не запущен: {why}")),
        Err(service::Failed::Inside(why)) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

/// SIGINT или SIGTERM.
async fn stop_signal() -> &'static str {
    let (Ok(mut int), Ok(mut term)) = (
        signal(SignalKind::interrupt()),
        signal(SignalKind::terminate()),
    ) else {
        return std::future::pending().await;
    };
    tokio::select! {
        _ = int.recv() => "SIGINT",
        _ = term.recv() => "SIGTERM",
    }
}
