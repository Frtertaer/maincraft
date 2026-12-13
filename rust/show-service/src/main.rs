//! maincraft-show — show-сервис Maincraft на Rust: мост к плагину Paper, REST + WebSocket API v1, оверлей OBS.
//!
//!   maincraft-show [serve] [--env <файл .env>] [--host 127.0.0.1] [--port 8790]
//!   maincraft-show token --role overlay|app|tool|operator [--ttl 12h] [--sub obs] [--secret-env SHOW_API_SECRET]
//!                        [--env <файл>] [--overlay-url http://127.0.0.1:8790]
//!   maincraft-show gen-secret
//!   maincraft-show overlay-key --name obs [--file /etc/maincraft/overlay-keys] [--overlay-url http://…]
//!
//! Секреты в лог не пишутся. SIGINT/SIGTERM — штатная остановка: клиентам 1001, мост плагина закрывается.

mod config;
mod director;
mod env;
mod events;
mod http;
mod hub;
mod keys;
mod protocol;
mod service;
mod token;

use std::io::Write;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};

use crate::config::{config_from_env, Config};
use crate::protocol::{Role, LIMITS};

fn stamp() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

fn log_line(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{} {}", stamp(), line);
    let _ = out.flush();
}

struct Args(Vec<String>);

impl Args {
    fn opt(&self, name: &str) -> Option<String> {
        let flag = format!("--{name}");
        let i = self.0.iter().position(|a| *a == flag)?;
        self.0.get(i + 1).cloned()
    }
    fn has(&self, name: &str) -> bool {
        let flag = format!("--{name}");
        self.0.contains(&flag)
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("{msg}");
    std::process::exit(2);
}

fn main() {
    let all: Vec<String> = std::env::args().skip(1).collect();
    let (cmd, rest) = match all.first().map(|s| s.as_str()) {
        Some("serve") | Some("token") | Some("gen-secret") | Some("overlay-key") | Some("help")
        | Some("--help") | Some("-h") => (all[0].clone(), all[1..].to_vec()),
        _ => ("serve".to_string(), all),
    };
    let args = Args(rest);
    match cmd.as_str() {
        "gen-secret" => println!("{}", token::gen_secret()),
        "token" => cmd_token(&args),
        "overlay-key" => cmd_overlay_key(&args),
        "serve" => cmd_serve(&args),
        _ => {
            println!("{}", include_str!("usage.txt"));
        }
    }
}

fn parse_ttl(s: &str) -> Option<i64> {
    let (num, unit) = s.split_at(s.len().checked_sub(1)?);
    let n: i64 = num
        .parse()
        .ok()
        .filter(|_| !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()))?;
    Some(
        n * match unit {
            "s" => 1,
            "m" => 60,
            "h" => 3600,
            _ => return None,
        },
    )
}

fn overlay_url(base: &str, param: &str, value: &str) -> String {
    match url::Url::parse(base).and_then(|b| b.join("/overlay")) {
        Ok(mut u) => {
            u.query_pairs_mut().append_pair(param, value);
            u.to_string()
        }
        Err(_) => fail("--overlay-url: адрес сервиса, например http://127.0.0.1:8790"),
    }
}

fn cmd_token(args: &Args) {
    let secret_env = args
        .opt("secret-env")
        .unwrap_or_else(|| "SHOW_API_SECRET".into());
    if secret_env.is_empty()
        || !secret_env
            .bytes()
            .enumerate()
            .all(|(i, b)| b == b'_' || b.is_ascii_uppercase() || (i > 0 && b.is_ascii_digit()))
    {
        fail("--secret-env: имя переменной окружения, например SHOW_API_SECRET");
    }
    let env = env::load_env(args.opt("env").as_deref()).unwrap_or_else(|e| fail(&e.to_string()));
    let secret = env
        .get(&secret_env)
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| {
            fail(&format!(
                "нужен {secret_env} в окружении (новый: maincraft-show gen-secret)"
            ))
        });
    let role_s = args.opt("role").unwrap_or_else(|| "overlay".into());
    let role =
        Role::parse(&role_s).unwrap_or_else(|| fail("--role: overlay, app, tool или operator"));
    let ttl = parse_ttl(&args.opt("ttl").unwrap_or_else(|| "12h".into()))
        .unwrap_or_else(|| fail("--ttl: число и единица s, m или h, например 12h"));
    let now = service::wall_now() / 1000;
    let sub = args.opt("sub");
    let tok = token::issue_token(&secret, role, now + ttl, sub.as_deref(), now)
        .unwrap_or_else(|e| fail(&e));
    match args.opt("overlay-url") {
        Some(base) => println!("{}", overlay_url(&base, "token", &tok)),
        None => println!("{tok}"),
    }
}

fn cmd_overlay_key(args: &Args) {
    let name = args
        .opt("name")
        .unwrap_or_else(|| fail("--name: имя ключа, например obs (буквы, цифры, - и _)"));
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        fail("--name: имя ключа, например obs (буквы, цифры, - и _)");
    }
    let key = keys::new_key();
    let line = format!("{name} {}", keys::hash_key(&key));
    match args.opt("file") {
        Some(file) => {
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .mode(0o600)
                .open(&file)
                .unwrap_or_else(|e| fail(&format!("{file}: {e}")));
            writeln!(f, "{line}").unwrap_or_else(|e| fail(&format!("{file}: {e}")));
            eprintln!("в {file} добавлена строка ключа «{name}»; отзыв — удалить её");
        }
        None => eprintln!("строка для файла SHOW_OVERLAY_KEYS_FILE (отзыв — удалить её):\n{line}"),
    }
    match args.opt("overlay-url") {
        Some(base) => println!("{}", overlay_url(&base, "token", &key)),
        None => println!("{key}"),
    }
}

fn load_config(args: &Args) -> Config {
    let mut env = env::load_env(args.opt("env").as_deref())
        .unwrap_or_else(|e| fail(&format!("show-сервис не запущен: {e}")));
    if let Some(h) = args.opt("host") {
        env.insert("SHOW_HTTP_HOST".into(), h);
    }
    if let Some(p) = args.opt("port") {
        env.insert("SHOW_HTTP_PORT".into(), p);
    }
    config_from_env(&env).unwrap_or_else(|e| fail(&format!("show-сервис не запущен: {e}")))
}

fn cmd_serve(args: &Args) {
    if args.has("help") {
        println!("{}", include_str!("usage.txt"));
        return;
    }
    let cfg = Arc::new(load_config(args));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("tokio");
    let code = rt.block_on(run(cfg));
    rt.shutdown_timeout(Duration::from_secs(1));
    std::process::exit(code);
}

async fn run(cfg: Arc<Config>) -> i32 {
    let log: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(log_line);
    let keys = Arc::new(keys::OverlayKeys::new(cfg.overlay_keys_file.clone()));
    let listener = match tokio::net::TcpListener::bind((cfg.host.as_str(), cfg.port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("show-сервис не запущен: {}:{}: {e}", cfg.host, cfg.port);
            return 2;
        }
    };
    let addr = listener.local_addr().expect("addr");
    let (ev_tx, ev_rx) = mpsc::unbounded_channel();
    let verify = {
        let cfg = cfg.clone();
        let keys = keys.clone();
        Box::new(move |tok: &str| http::authenticate(&cfg, &keys, tok).map(|(r, _)| r))
            as hub::Verify
    };
    let core = service::Core::new(cfg.clone(), verify, ev_tx.clone(), log.clone());
    let core_task = tokio::spawn(service::run_core(core, ev_rx));
    let st = http::AppState::new(cfg.clone(), ev_tx.clone(), keys.clone());

    let host = if addr.ip().is_ipv6() {
        format!("[{}]", addr.ip())
    } else {
        addr.ip().to_string()
    };
    let http_url = format!("http://{host}:{}", addr.port());
    log(&format!("show-сервис (rust): {http_url} (оверлей: {http_url}/overlay?token=…, REST: {http_url}/api/v1/health)"));
    if keys.enabled() {
        log("долгие ключи оверлея: включены");
    }
    let _ = LIMITS;

    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let server = tokio::spawn(http::serve(listener, st, async move {
        let _ = stop_rx.await;
    }));

    let sig = wait_signal().await;
    log(&format!("{sig}: останавливаюсь"));
    let (tx, rx) = oneshot::channel();
    if ev_tx.send(service::Ev::Shutdown { reply: tx }).is_ok() {
        let _ = tokio::time::timeout(Duration::from_secs(2), rx).await;
    }
    let _ = stop_tx.send(());
    let _ = tokio::time::timeout(Duration::from_secs(3), server).await;
    let _ = tokio::time::timeout(Duration::from_secs(1), core_task).await;
    0
}

async fn wait_signal() -> &'static str {
    use tokio::signal::unix::{signal, SignalKind};
    let mut term = signal(SignalKind::terminate()).expect("SIGTERM");
    let mut int = signal(SignalKind::interrupt()).expect("SIGINT");
    tokio::select! {
        _ = term.recv() => "SIGTERM",
        _ = int.recv() => "SIGINT",
    }
}
