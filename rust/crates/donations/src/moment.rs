//! Что сервис знает о сервере Minecraft в момент вызова: из этого очередь донатов решает, можно ли сейчас трогать игру.

use maincraft_moderation::moderator::Millis;
use serde_json::Value;

/// Часы и сервер глазами сервиса.
#[derive(Debug, Clone, Copy)]
pub struct Moment<'a> {
    /// мс Unix.
    pub now: Millis,
    /// Сервер в SHOW MODE. До ответа плагина — нет.
    pub show: bool,
    /// Связь с плагином есть.
    pub link: bool,
    /// Последние telemetry.server, bot.status и warden.state плагина; ещё не приходили — null.
    pub telemetry: &'a Value,
    pub bot: &'a Value,
    pub warden: &'a Value,
    /// Живых мобов, которых призвали зрители.
    pub chaos_alive: u32,
}

/// Флаги донатов в самом плагине: он проверяет их ещё раз.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginFlags {
    pub trigger_gameplay: bool,
    pub show_text_in_world: bool,
}

/// Почему ни один донат сейчас не может тронуть игру.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    CleanMode,
    /// Выключено здесь: SHOW_DONATIONS_TRIGGER_GAMEPLAY.
    GameplayOff,
    /// Выключено в плагине.
    DonationsOff,
    UpstreamDown,
}

impl Gate {
    pub const fn id(self) -> &'static str {
        match self {
            Gate::CleanMode => "clean_mode",
            Gate::GameplayOff => "gameplay_off",
            Gate::DonationsOff => "donations_off",
            Gate::UpstreamDown => "upstream_down",
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Gate::CleanMode => "CLEAN RUN",
            Gate::GameplayOff => "только оверлей",
            Gate::DonationsOff => "донаты выключены на сервере",
            Gate::UpstreamDown => "нет связи с сервером",
        }
    }
}

impl Moment<'_> {
    /// Флаги плагина; None — он их не сообщает.
    pub fn plugin_flags(&self) -> Option<PluginFlags> {
        let flags = self.telemetry.get("donations")?.as_object()?;
        let on = |k: &str| flags.get(k) == Some(&Value::Bool(true));
        Some(PluginFlags {
            trigger_gameplay: on("triggerGameplay"),
            show_text_in_world: on("showTextInWorld"),
        })
    }

    /// None — ворота открыты. `trigger_gameplay` — флаг самого сервиса.
    pub fn gate(&self, trigger_gameplay: bool) -> Option<Gate> {
        if !self.show {
            Some(Gate::CleanMode)
        } else if !trigger_gameplay {
            Some(Gate::GameplayOff)
        } else if self.plugin_flags().is_some_and(|f| !f.trigger_gameplay) {
            Some(Gate::DonationsOff)
        } else if !self.link {
            Some(Gate::UpstreamDown)
        } else {
            None
        }
    }

    /// Риск смерти стримера 0..1 по здоровью и Вардену: опасное ждёт, пока он выкрутится. Оценка грубая и нарочно с
    /// запасом: прогноза у сервиса нет.
    pub fn risk(&self) -> f64 {
        let number = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64);
        let mut risk: f64 = 0.0;
        if let (Some(hp), Some(max)) = (number(self.bot, "health"), number(self.bot, "maxHealth")) {
            if max > 0.0 {
                risk = match hp / max {
                    f if f <= 0.25 => 0.9,
                    f if f <= 0.5 => 0.6,
                    f if f <= 0.75 => 0.3,
                    _ => 0.0,
                };
            }
        }
        let warden = self.warden;
        if warden.is_object() && warden["present"] != false {
            if warden["hunting"] == true {
                risk = risk.max(0.9);
            } else if number(warden, "dist").is_some_and(|d| d < 12.0) {
                risk = risk.max(0.7);
            } else if number(warden, "anger").is_some_and(|a| a >= 80.0) {
                risk = risk.max(0.6);
            }
        }
        risk
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOTHING: Value = Value::Null;

    fn show<'a>(telemetry: &'a Value, bot: &'a Value, warden: &'a Value) -> Moment<'a> {
        Moment {
            now: 0,
            show: true,
            link: true,
            telemetry,
            bot,
            warden,
            chaos_alive: 0,
        }
    }

    #[test]
    fn the_first_closed_gate_names_the_reason() {
        let off = json!({"donations": {"triggerGameplay": false, "showTextInWorld": true}});
        let open = show(&NOTHING, &NOTHING, &NOTHING);
        assert_eq!(open.gate(true), None);
        assert_eq!(open.gate(false), Some(Gate::GameplayOff));
        let closed = Moment {
            show: false,
            link: false,
            ..show(&off, &NOTHING, &NOTHING)
        };
        assert_eq!(closed.gate(true), Some(Gate::CleanMode));
        let closed = Moment {
            show: true,
            ..closed
        };
        assert_eq!(closed.gate(true), Some(Gate::DonationsOff));
        assert_eq!(
            Moment {
                link: false,
                ..open
            }
            .gate(true),
            Some(Gate::UpstreamDown)
        );
    }

    #[test]
    fn risk_is_the_worst_of_health_and_the_warden() {
        let risk = |bot: Value, warden: Value| show(&NOTHING, &bot, &warden).risk();
        assert_eq!(risk(Value::Null, Value::Null), 0.0);
        assert_eq!(
            risk(json!({"health": 9, "maxHealth": 20}), Value::Null),
            0.6
        );
        assert_eq!(risk(json!({"health": 9, "maxHealth": 0}), Value::Null), 0.0);
        let near = json!({"present": true, "dist": 11.9, "anger": 100, "hunting": false});
        assert_eq!(
            risk(json!({"health": 5, "maxHealth": 20}), near.clone()),
            0.9
        );
        assert_eq!(risk(Value::Null, near), 0.7);
        assert_eq!(risk(Value::Null, json!({"hunting": true, "dist": 40})), 0.9);
        assert_eq!(
            risk(Value::Null, json!({"present": false, "hunting": true})),
            0.0
        );
        assert_eq!(risk(Value::Null, json!({"dist": 40, "anger": 80})), 0.6);
    }
}
