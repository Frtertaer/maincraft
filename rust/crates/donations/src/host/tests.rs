//! Правила очереди донатов на коротких примерах. Полное совпадение с JS проверяет scripts/test/rust-parity-host.test.mjs.

use super::*;
use crate::event::{Kind, Source};
use maincraft_moderation::moderator::Params;

const NOW: Millis = 1_790_000_000_000;

/// Очередь и сервер вокруг неё: SHOW MODE, связь есть.
struct Show {
    host: DonationHost,
    now: Millis,
    show: bool,
    link: bool,
}

fn donation(id: &str, value: f64, message: &str) -> ViewerEvent {
    ViewerEvent {
        id: id.into(),
        source: Source::Webhook,
        kind: Kind::Donation,
        user: "Оля".into(),
        amount: value,
        currency: "RUB".into(),
        value,
        message: message.into(),
        ts: NOW as f64,
    }
}

impl Show {
    fn new(tts_delay: Millis, before: Option<Before>) -> Self {
        let options = Options {
            trigger_gameplay: true,
            show_text_in_world: true,
            seed: "проверка".into(),
            antispam: antispam::Params::default(),
            moderator: ModeratorOptions {
                params: Params {
                    tts_delay,
                    ..Params::default()
                },
                ..ModeratorOptions::default()
            },
            recover: 300_000,
            tag: "d0".into(),
            before,
        };
        Self {
            host: DonationHost::new(options, NOW).expect("настройки"),
            now: NOW,
            show: true,
            link: true,
        }
    }

    /// Вызвать хост и забрать, что он просит сделать снаружи.
    fn run<T>(&mut self, f: impl FnOnce(&mut DonationHost, &Moment) -> T) -> Vec<Task> {
        let at = Moment {
            now: self.now,
            show: self.show,
            link: self.link,
            telemetry: &Value::Null,
            bot: &Value::Null,
            warden: &Value::Null,
            chaos_alive: 0,
        };
        f(&mut self.host, &at);
        self.host.take_tasks()
    }

    fn pay(&mut self, id: &str, value: f64, message: &str) -> Vec<Task> {
        let ev = donation(id, value, message);
        self.run(|h, at| h.accept(vec![ev], Via::Webhook, at))
    }

    /// Столько секунд по четверти, как в сервисе.
    fn wait(&mut self, seconds: i64) -> Vec<Task> {
        let mut done = Vec::new();
        for _ in 0..seconds * 4 {
            self.now += 250;
            done.extend(self.run(DonationHost::tick));
        }
        done
    }
}

/// Что сделано, коротко: `donation.event queued`, `chaos.event executed`, `command`, `ledger …`.
fn brief(tasks: &[Task]) -> Vec<String> {
    let line = |t: &Task| match t {
        Task::Publish { t, d } => format!("{t} {}", d["status"].as_str().unwrap_or("text")),
        Task::Command { .. } => "command".into(),
        Task::Ledger(Record::Accepted(_)) => "ledger in".into(),
        Task::Ledger(Record::Sent(_)) => "ledger sent".into(),
        Task::Ledger(Record::Closed { status, .. }) => format!("ledger {status}"),
        Task::Log(line) => line.clone(),
        other => format!("{other:?}"),
    };
    let shown = |t: &&Task| !matches!(t, Task::Journal(_));
    tasks.iter().filter(shown).map(line).collect()
}

fn commands(tasks: &[Task]) -> Vec<(OrderId, &Value)> {
    let command = |t| match t {
        &Task::Command { order, ref d, .. } => Some((order, d)),
        _ => None,
    };
    tasks.iter().filter_map(command).collect()
}

#[test]
fn outside_show_mode_a_donation_stays_on_the_overlay() {
    let mut s = Show::new(0, None);
    s.show = false;
    assert_eq!(
        brief(&s.pay("1", 500.0, "!угроза")),
        ["donation.event overlay_only"]
    );
    assert_eq!(brief(&s.wait(60)), [""; 0]);
    let a = s.host.audit();
    assert_eq!((&a["final"], &a["lost"]), (&json!(1), &json!(0)));
}

#[test]
fn the_ledger_knows_of_an_order_before_the_plugin_does() {
    let mut s = Show::new(0, Some(Before::default()));
    let paid = s.pay("1", 500.0, "!угроза");
    assert_eq!(
        brief(&paid)[..3],
        ["ledger in", "donation.event queued", "chaos.event queued"]
    );
    let mut done = paid;
    done.extend(s.wait(20));
    let order = commands(&done)[0].0;
    let steps = brief(&done);
    let at = |what: &str| steps.iter().position(|x| x == what).expect(what);
    assert!(at("ledger sent") < at("command"), "{steps:?}");
    assert_eq!(
        brief(&s.run(|h, at| h.answered(order, &json!({"ok": true}), at))),
        ["chaos.event executed", "ledger executed"]
    );
}

#[test]
fn leaving_show_mode_cancels_everything_at_once() {
    let mut s = Show::new(0, None);
    s.pay("1", 500.0, "!немезида Гриша");
    s.show = false;
    assert_eq!(
        brief(&s.run(DonationHost::mode_changed)),
        [
            "донаты: отменено заказов 1 (CLEAN RUN)",
            "chaos.event cancelled"
        ]
    );
    assert_eq!(brief(&s.wait(60)), [""; 0]);
}

#[test]
fn a_lost_link_keeps_the_queue() {
    let mut s = Show::new(0, None);
    s.pay("1", 500.0, "!немезида Гриша");
    s.link = false;
    assert!(!brief(&s.wait(2)).contains(&"chaos.event cancelled".to_string()));
    assert_eq!(s.host.audit()["inFlight"], 1);
}

#[test]
fn free_text_enters_the_world_only_after_it_was_released() {
    let mut s = Show::new(20_000, None);
    assert!(commands(&s.pay("1", 500.0, "!насмешка ха-ха")).is_empty());
    assert!(commands(&s.wait(19)).is_empty());
    let done = s.wait(10);
    assert!(brief(&done).contains(&"donation.text text".to_string()));
    let commands = commands(&done);
    assert_eq!(commands[0].1["params"]["text"], "ха-ха");
}

#[test]
fn an_order_sent_before_the_restart_is_not_repeated() {
    let pending = |id: &str, at: Millis, sent: bool| Pending {
        ev: donation(id, 500.0, "!угроза"),
        at,
        sent,
    };
    let before = Before {
        seen: ["webhook:1", "webhook:2", "webhook:3"]
            .map(String::from)
            .into(),
        pending: vec![
            pending("1", NOW - 1000, true),
            pending("2", NOW - 1000, false),
            pending("3", NOW - 301_000, false),
        ],
    };
    let mut s = Show::new(0, Some(before));
    s.link = false;
    assert_eq!(brief(&s.wait(10)), [""; 0], "ждёт связи с плагином");
    s.link = true;
    let done = s.wait(1);
    let reasons: Vec<&str> = done
        .iter()
        .filter_map(|t| match t {
            Task::Publish { t, d } if *t == "donation.event" => d["reason"].as_str(),
            _ => None,
        })
        .collect();
    assert_eq!(reasons, [RESTART_UNCONFIRMED, RESTART]);
    assert!(brief(&done).contains(
        &"донаты после перезапуска: заново 1, давно — 1, без подтверждения — 1".to_string()
    ));
    let again = donation("1", 500.0, "!угроза");
    s.run(|h, at| assert_eq!(h.accept(vec![again], Via::Webhook, at).duplicates, 1));
    assert_eq!(s.host.audit()["lost"], 0);
}
