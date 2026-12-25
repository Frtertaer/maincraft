//! ИИ-Директор рядом с сервисом: отдельный процесс Node под присмотром.
//!
//! Директор (Система B) и личности мобов (Система A) остаются на JavaScript. Процесс
//! (`modules/show-service/src/director-process.js`) сам подключается к мосту плагина и ведёт мобов, а сервису пишет
//! строки JSON: сообщения для оверлеев, строки лога и раз в секунду — своё состояние.
//!
//! Упал, завис или не запустился — новый запуск с растущей паузой; оверлеи, сайт и донаты этого не замечают. Мобов
//! пропавшего Директора убирает плагин (кадров нет дольше orphan-seconds) или следующий Директор. Остановка — закрытый
//! stdin: так процесс завершается и тогда, когда сам сервис убит.

use crate::config;
use crate::service::Service;
use maincraft_bridge::json;
use serde_json::{json, Map, Value};
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::watch;
use tokio::time::{sleep, timeout, Instant};

/// Программа процесса в каталоге modules/.
const SCRIPT: &str = "show-service/src/director-process.js";
/// Сколько символов показать из строки, которая не по протоколу.
const STRAY_LINE: usize = 300;

/// Паузы и сроки; в тестах — короче.
#[derive(Clone, Copy)]
pub struct Timing {
    /// Процесс молчит дольше — завис: состояние он шлёт раз в секунду.
    pub silence: Duration,
    /// Пауза перед новым запуском растёт вдвое от retry_min до retry_max.
    pub retry_min: Duration,
    pub retry_max: Duration,
    /// Проработал столько — следующая пауза снова короткая.
    pub stable: Duration,
    /// Сколько ждать завершения после закрытого stdin.
    pub stop: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            silence: Duration::from_secs(15),
            retry_min: Duration::from_secs(1),
            retry_max: Duration::from_secs(30),
            stable: Duration::from_secs(60),
            stop: Duration::from_secs(2),
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Event {
    Started {
        pid: u32,
    },
    /// Сообщение оверлеям и сайту; logged — и в журнал событий.
    Message {
        t: String,
        d: Value,
        logged: bool,
    },
    Line(String),
    Status {
        status: Map<String, Value>,
        link: Value,
    },
    /// Процесса больше нет; новый — после паузы.
    Ended {
        why: String,
        pause: Duration,
    },
}

/// Строка процесса. Не по протоколу (чужой `console.log`) — строка лога.
fn parse(line: &str) -> Event {
    let stray = || Event::Line(line.chars().take(STRAY_LINE).collect());
    let Ok(Value::Object(mut said)) = json::parse(line) else {
        return stray();
    };
    let mut take = |key: &str| said.remove(key).unwrap_or_default();
    match (take("t"), take("status"), take("line")) {
        (Value::String(t), _, _) => Event::Message {
            t,
            d: take("d"),
            logged: take("log") == true,
        },
        (_, Value::Object(status), _) => Event::Status {
            status,
            link: take("link"),
        },
        (_, _, Value::String(line)) => Event::Line(line),
        _ => stray(),
    }
}

/// Директор для GET /state: что он последним сказал о себе и что известно о процессе.
pub struct View {
    status: Map<String, Value>,
    link: Value,
    running: bool,
    restarts: u32,
}

impl Default for View {
    fn default() -> Self {
        Self {
            status: silent(Value::Null),
            link: Value::Null,
            running: false,
            restarts: 0,
        }
    }
}

impl View {
    pub fn started(&mut self) {
        self.running = true;
    }

    pub fn status(&mut self, status: Map<String, Value>, link: Value) {
        (self.status, self.link) = (status, link);
    }

    pub fn ended(&mut self, why: &str) {
        (self.status, self.link) = (silent(why.into()), Value::Null);
        self.running = false;
        self.restarts += 1;
    }

    pub fn shown(&self) -> Value {
        let mut out = self.status.clone();
        let process = json!({
            "running": self.running,
            "restarts": self.restarts,
            "link": self.link,
        });
        out.insert("process".into(), process);
        out.into()
    }
}

/// Состояние, пока процесс о себе не сказал.
fn silent(last_error: Value) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("enabled".into(), true.into());
    out.insert("active".into(), false.into());
    out.insert("lastError".into(), last_error);
    out
}

/// Запустить процесс. Err — почему не вышло: нет программы или файлов Директора.
pub fn spawn(cfg: &config::Director, modules: &Path) -> Result<Child, String> {
    let script = modules.join(SCRIPT);
    if !script.is_file() {
        return Err(format!("в каталоге modules/ нет {SCRIPT}"));
    }
    let env = cfg.env.iter().map(|(name, value)| (name, value.reveal()));
    Command::new(&cfg.node)
        .arg(script)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| {
            let (code, node) = (crate::io_error::code(&e), &cfg.node);
            format!(
                "не запускается {node} ({code}) — нужен Node 22, путь к нему — SHOW_DIRECTOR_NODE"
            )
        })
}

/// Держать процесс, пока сервис не остановится; first — уже запущенный.
pub async fn run(
    first: Child,
    again: impl Fn() -> Result<Child, String>,
    timing: Timing,
    mut stop: watch::Receiver<bool>,
    mut on: impl FnMut(Event),
) {
    let mut process = Ok(first);
    let mut pause = timing.retry_min;
    loop {
        let since = Instant::now();
        let ended = match process {
            Ok(child) => attend(child, timing, &mut stop, &mut on).await,
            Err(why) => Some(why),
        };
        let Some(why) = ended else {
            return;
        };
        if since.elapsed() >= timing.stable {
            pause = timing.retry_min;
        }
        on(Event::Ended { why, pause });
        tokio::select! {
            () = sleep(pause) => {}
            () = Service::stopped(&mut stop) => return,
        }
        pause = (pause * 2).min(timing.retry_max);
        process = again();
    }
}

/// Слушать процесс до его конца. Some — почему его больше нет; None — остановлен вместе с сервисом.
async fn attend(
    mut child: Child,
    timing: Timing,
    stop: &mut watch::Receiver<bool>,
    on: &mut impl FnMut(Event),
) -> Option<String> {
    let pid = child.id().unwrap_or_default();
    on(Event::Started { pid });
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take().expect("stdout — труба");
    let mut lines = BufReader::new(stdout).lines();
    let mut silence = timing.silence;
    loop {
        tokio::select! {
            line = timeout(silence, lines.next_line()) => match line {
                Ok(Ok(Some(line))) => on(parse(&line)),
                // stdout закрыт: завершается сам
                Ok(_) => break,
                Err(_) => {
                    let _ = child.kill().await;
                    return stdin.map(|_| "процесс завис".into());
                }
            },
            // закрытый stdin просит завершиться; последние строки ещё придут
            () = Service::stopped(stop), if stdin.is_some() => {
                stdin = None;
                silence = timing.stop;
            }
        }
    }
    let stopped = stdin.take().is_none();
    let how = match timeout(timing.stop, child.wait()).await {
        Ok(Ok(status)) => how(status),
        Ok(Err(e)) => e.to_string(),
        Err(_) => {
            let _ = child.kill().await;
            "сам не вышел".into()
        }
    };
    (!stopped).then(|| format!("процесс завершился ({how})"))
}

fn how(status: ExitStatus) -> String {
    match (status.code(), status.signal()) {
        (Some(code), _) => format!("код {code}"),
        (None, signal) => format!("сигнал {}", signal.unwrap_or_default()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secret::Secret;
    use crate::test_dir::TestDir;
    use std::sync::Mutex;

    /// Процесс — сценарий оболочки на месте Node: протокол и присмотр от языка не зависят.
    struct Stage {
        dir: TestDir,
        cfg: config::Director,
        events: Mutex<Vec<Event>>,
    }

    const FAST: Timing = Timing {
        silence: Duration::from_millis(400),
        retry_min: Duration::from_millis(20),
        retry_max: Duration::from_millis(80),
        stable: Duration::from_secs(60),
        stop: Duration::from_millis(300),
    };

    impl Stage {
        fn new(script: &str) -> Self {
            let dir = TestDir::new("director");
            let file = dir.path(SCRIPT);
            std::fs::create_dir_all(Path::new(&file).parent().unwrap()).unwrap();
            std::fs::write(&file, script).unwrap();
            let env = [("PATH", "/usr/bin:/bin"), ("DIR", &dir.path(""))];
            let env = env.map(|(k, v)| (k.to_string(), Secret::new(v)));
            Self {
                cfg: config::Director {
                    node: "/bin/sh".into(),
                    env: env.into(),
                },
                dir,
                events: Mutex::default(),
            }
        }

        fn spawn(&self) -> Result<Child, String> {
            spawn(&self.cfg, Path::new(&self.dir.path("")))
        }

        /// Держать процесс, пока enough не скажет, что событий достаточно; потом остановить.
        async fn run(&self, timing: Timing, enough: impl Fn(&[Event]) -> bool) -> Vec<Event> {
            let stop = watch::Sender::new(false);
            let on = |event| {
                let mut events = self.events.lock().unwrap();
                events.push(event);
                if enough(&events) {
                    stop.send_replace(true);
                }
            };
            let first = self.spawn().unwrap();
            let run = run(first, || self.spawn(), timing, stop.subscribe(), on);
            timeout(Duration::from_secs(20), run)
                .await
                .expect("события пришли, и процесс остановлен");
            std::mem::take(&mut self.events.lock().unwrap())
        }
    }

    fn ended(events: &[Event]) -> Vec<(&str, u128)> {
        let ended = events.iter().filter_map(|e| match e {
            Event::Ended { why, pause } => Some((why.as_str(), pause.as_millis())),
            _ => None,
        });
        ended.collect()
    }

    fn started(events: &[Event]) -> usize {
        let started = |e: &&Event| matches!(e, Event::Started { .. });
        events.iter().filter(started).count()
    }

    #[test]
    fn lines_of_the_process() {
        let message = |logged| Event::Message {
            t: "director.state".into(),
            d: json!({"alive": 3}),
            logged,
        };
        let line = |text: &str| Event::Line(text.into());
        for (said, want) in [
            (
                r#"{"t":"director.state","d":{"alive":3},"log":false}"#,
                message(false),
            ),
            (
                r#"{"t":"director.state","d":{"alive":3},"log":true}"#,
                message(true),
            ),
            (r#"{"line":"Директор: прогрет"}"#, line("Директор: прогрет")),
            ("отладка без JSON", line("отладка без JSON")),
            ("[1]", line("[1]")),
            (r#"{"status":5}"#, line(r#"{"status":5}"#)),
            ("", line("")),
        ] {
            assert_eq!(parse(said), want, "{said}");
        }
        let status = parse(r#"{"status":{"active":true},"link":"open"}"#);
        let Event::Status { status, link } = status else {
            panic!("{status:?}");
        };
        assert_eq!(
            (status["active"].as_bool(), link),
            (Some(true), "open".into())
        );
        assert_eq!(parse(&"ы".repeat(1000)), line(&"ы".repeat(STRAY_LINE)));
    }

    #[test]
    fn state_for_rest() {
        let mut view = View::default();
        let process = |running, restarts, link: Value| json!({"running": running, "restarts": restarts, "link": link});
        assert_eq!(
            view.shown(),
            json!({"enabled": true, "active": false, "lastError": null, "process": process(false, 0, Value::Null)})
        );
        view.started();
        let said = json!({"enabled": true, "active": true, "lastError": null});
        view.status(said.as_object().unwrap().clone(), "open".into());
        assert_eq!(
            view.shown(),
            json!({"enabled": true, "active": true, "lastError": null, "process": process(true, 0, "open".into())})
        );
        view.ended("процесс завис");
        assert_eq!(
            view.shown(),
            json!({"enabled": true, "active": false, "lastError": "процесс завис", "process": process(false, 1, Value::Null)})
        );
    }

    #[tokio::test]
    async fn stops_with_the_service_through_stdin() {
        let stage = Stage::new("echo раз; cat; echo два");
        let events = stage.run(FAST, |e| e.len() == 2).await;
        // последние строки дошли; остановка — не падение
        let line = |text: &str| Event::Line(text.into());
        assert_eq!(events[1..], [line("раз"), line("два")]);
    }

    #[tokio::test]
    async fn starts_again_with_a_growing_pause() {
        let stage = Stage::new("echo '{\"line\":\"жив\"}'; exit 3");
        let events = stage.run(FAST, |e| ended(e).len() == 5).await;
        let why = "процесс завершился (код 3)";
        let want = [20, 40, 80, 80, 80].map(|pause| (why, pause));
        assert_eq!(ended(&events), want);
        assert_eq!(started(&events), 5);
        // долго проработал — пауза снова короткая
        let stable = Timing {
            stable: Duration::ZERO,
            ..FAST
        };
        let events = stage.run(stable, |e| ended(e).len() == 3).await;
        assert_eq!(ended(&events), [20, 20, 20].map(|pause| (why, pause)));
    }

    #[tokio::test]
    async fn a_silent_or_stubborn_process_is_killed() {
        let stage = Stage::new("echo $$ >> \"$DIR/pids\"; exec sleep 60");
        let events = stage.run(FAST, |e| ended(e).len() == 2).await;
        assert_eq!(
            ended(&events),
            [("процесс завис", 20), ("процесс завис", 40)]
        );
        // закрыл вывод, но сам не выходит
        let stubborn = Stage::new("echo $$ >> \"$DIR/pids\"; exec sleep 60 >&-");
        let events = stubborn.run(FAST, |e| ended(e).len() == 1).await;
        assert_eq!(ended(&events), [("процесс завершился (сам не вышел)", 20)]);
        // остановка сервиса просьбой не ограничивается
        let deaf = Stage::new("echo $$ | tee \"$DIR/pids\"; exec sleep 60");
        let events = deaf.run(FAST, |e| e.len() == 2).await;
        assert_eq!(events.len(), 2, "{events:?}");
        for stage in [stage, stubborn, deaf] {
            for pid in std::fs::read_to_string(stage.dir.path("pids"))
                .unwrap()
                .lines()
            {
                let alive = Path::new("/proc").join(pid).join("exe").exists();
                assert!(!alive, "процесс {pid} не остался");
            }
        }
    }

    #[tokio::test]
    async fn refuses_to_start_without_node_or_its_files() {
        let mut stage = Stage::new("");
        stage.cfg.node = "/нет/такого/node".into();
        assert_eq!(
            stage.spawn().unwrap_err(),
            "не запускается /нет/такого/node (ENOENT) — нужен Node 22, путь к нему — SHOW_DIRECTOR_NODE"
        );
        std::fs::remove_file(stage.dir.path(SCRIPT)).unwrap();
        assert_eq!(
            stage.spawn().unwrap_err(),
            "в каталоге modules/ нет show-service/src/director-process.js"
        );
    }

    #[test]
    fn secrets_of_the_service_stay_with_it() {
        let modules = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../modules");
        let secret = |of: &str| of.repeat(40);
        let env = [
            ("SHOW_API_SECRET", secret("a")),
            ("SHOW_DONATIONS_WEBHOOK_SECRET", secret("b")),
            ("DONATIONALERTS_TOKEN", secret("c")),
            ("MAINCRAFT_BRIDGE_SECRET", secret("d")),
            ("SHOW_BRIDGE_URL", "ws://127.0.0.1:9/bridge".into()),
            ("SHOW_STATIC_ROOT", modules.into()),
            ("SHOW_DIRECTOR", "1".into()),
        ];
        let env = env.map(|(name, value)| (name.to_string(), value));
        let director = config::from_env(&env.into()).unwrap().director.unwrap();
        let given: Vec<&str> = director.env.iter().map(|(name, _)| name.as_str()).collect();
        let needed = [
            "MAINCRAFT_BRIDGE_SECRET",
            "SHOW_BRIDGE_URL",
            "SHOW_DIRECTOR",
            "SHOW_STATIC_ROOT",
        ];
        assert_eq!(given, needed);
        assert_eq!(director.node, "node");
    }

    #[tokio::test]
    async fn gets_its_settings_and_no_more() {
        let stage = Stage::new("env | sort | tr '\\n' ' '; echo; cat");
        let events = stage.run(FAST, |e| e.len() == 2).await;
        let Event::Line(env) = &events[1] else {
            panic!("{events:?}");
        };
        // PWD и подобное добавляет сама оболочка
        assert!(env.contains("DIR=") && env.contains("PATH=/usr/bin:/bin"));
        assert!(!env.contains("HOME=") && !env.contains("CARGO"), "{env}");
    }
}
