//! Режим `live`: клиент DonationAlerts против двойника. Вход — `{"api", "socket", "token", "timing"}`, выход — строка на
//! событие, пока процесс не остановят.

use maincraft_show::config::DonationAlerts;
use maincraft_show::donations::live::{self, Event, Timing};
use maincraft_show::secret::Secret;
use serde_json::{json, Value};
use std::time::Duration;

pub fn run(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let text = |name: &str| q[name].as_str().expect("строка").to_string();
    let ms = |name: &str| Duration::from_millis(q["timing"][name].as_u64().expect("мс"));
    let cfg = DonationAlerts {
        token: Secret::new(text("token")),
        api: text("api"),
        socket: text("socket"),
    };
    let timing = Timing {
        connect: ms("connect"),
        retry_min: ms("retryMin"),
        retry_max: ms("retryMax"),
        ping: ms("ping"),
        pong: ms("pong"),
    };
    let on = |event| {
        let shown = match event {
            Event::Connecting => json!({"t": "connecting"}),
            Event::Subscribed => json!({"t": "subscribed"}),
            Event::Donation(ev) => json!({"t": "donation", "ev": ev}),
            Event::Lost { reason, .. } => json!({"t": "lost", "reason": reason}),
        };
        println!("{shown}");
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();
    let rates = Default::default();
    runtime
        .expect("tokio")
        .block_on(live::run(&cfg, &rates, timing, on));
    String::new()
}
