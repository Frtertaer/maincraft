//! Режимы паритета фильтра текстов: `texts` (чистка, имена, числа словами, настройки), `scan` (правила), `moderator`
//! (сценарий очереди). Места — в единицах UTF-16, как в модулях на JS.

use maincraft_bridge::json::{self, num, utf16_len};
use maincraft_moderation::check::{fold_names, name_key, scan as check, Banwords};
use maincraft_moderation::classifier::{parse_classification, prompt, Classification};
use maincraft_moderation::moderator::{
    Answer, Blocked, Event, Millis, OnError, Origin, Params, Refusal, State, Submission, Target,
    Why,
};
use maincraft_moderation::normalize::skeleton;
use maincraft_moderation::numerals::spoken_numbers;
use maincraft_moderation::policy::{decide, Policy, Spec};
use maincraft_moderation::render::{calm, redact, render};
use maincraft_moderation::text::{is_safe_text, sanitize_name, sanitize_text};
use maincraft_moderation::uni;
use maincraft_moderation::{
    parse_overrides, Category, Moderator, ModeratorOptions, Platform, PolicyOptions,
};
use serde_json::{json, Map, Value};
use std::sync::LazyLock;
use std::time::Instant;

pub fn text_of(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x.as_str().map(String::from))
        .collect()
}

fn utf16(text: &str, (a, b): (usize, usize)) -> Value {
    json!([utf16_len(&text[..a]), utf16_len(&text[..b])])
}

/// Место в единицах UTF-16 → в байтах.
fn bytes(text: &str, v: &Value) -> (usize, usize) {
    let at = |i: usize| json::utf16_prefix(text, v[i].as_u64().unwrap_or(0) as usize).len();
    (at(0), at(1))
}

fn spec_json(s: Spec) -> Value {
    json!(s.describe())
}

fn policy_options(v: &Value) -> Result<PolicyOptions, String> {
    let platforms = strings(&v["platforms"]);
    Ok(PolicyOptions {
        platforms: platforms
            .iter()
            .filter_map(|p| Platform::parse(p))
            .collect(),
        adult: v["adult"].as_bool().unwrap_or(false),
        overrides: parse_overrides(text_of(&v["overrides"]))?,
        min_confidence: v["minConfidence"].as_f64().unwrap_or(0.7),
    })
}

/// `[["skeleton", "…"], ["sanitize", "…", 90], …]` → `[итог, …]`.
pub fn texts(line: &str) -> String {
    let ops: Vec<Vec<Value>> = serde_json::from_str(line).expect("список операций");
    json::to_string(&ops.iter().map(|op| one_text(op)).collect::<Vec<_>>())
}

fn one_text(op: &[Value]) -> Value {
    let s = op.get(1).map(text_of).unwrap_or_default();
    let max = op.get(2).and_then(Value::as_u64).unwrap_or(90) as usize;
    match text_of(&op[0]) {
        "skeleton" => skeleton(s).chars.into_iter().collect::<String>().into(),
        "sanitize" => sanitize_text(s, max).into(),
        "name" => sanitize_name(s).into(),
        "key" => name_key(s).into(),
        "safe" => is_safe_text(s).into(),
        "calm" => calm(s).into(),
        "classes" => s.chars().map(classes).collect(),
        "numbers" => {
            let words: Vec<String> = s.split(' ').map(String::from).collect();
            let row = |n: maincraft_moderation::numerals::SpokenNumber| json!({"from": n.from, "to": n.to, "digits": n.digits, "spoken": n.spoken, "counting": n.counting});
            spoken_numbers(&words).into_iter().map(row).collect()
        }
        "classification" => match parse_classification(s) {
            Some(c) => {
                json!({"category": c.category.map_or("none", Category::id), "confidence": num(c.confidence)})
            }
            None => Value::Null,
        },
        "prompt" => {
            let (system, user) = prompt(s);
            json!([system, user])
        }
        "action" => Spec::parse(s).map(spec_json).into(),
        "overrides" => match parse_overrides(s) {
            Ok(list) => list
                .into_iter()
                .map(|(c, s)| (c.id().to_string(), spec_json(s)))
                .collect::<Map<_, _>>()
                .into(),
            Err(e) => json!({"error": e}),
        },
        "policy" => match policy_options(&op[2]).and_then(|o| Policy::new(&o)) {
            Ok(p) => json!({"table": p.describe(), "labels": p.labels()}),
            Err(e) => json!({"error": e}),
        },
        other => panic!("неизвестная операция {other}"),
    }
}

/// Классы символа: сумма флагов; None — в таблицах Unicode этой сборки такого символа ещё нет.
fn classes(c: char) -> Option<u32> {
    static UNASSIGNED: LazyLock<uni::CharSet> =
        LazyLock::new(|| uni::CharSet::from_class(&uni::class(r"\p{Cn}")));
    if UNASSIGNED.has(c) {
        return None;
    }
    let flags = [
        uni::is_letter(c),
        uni::is_upper(c),
        uni::is_number(c),
        uni::is_cyrillic(c),
        uni::is_latin(c),
        uni::is_mark(c),
        uni::is_format(c),
        uni::is_space(c),
    ];
    Some(
        flags
            .iter()
            .enumerate()
            .map(|(k, on)| u32::from(*on) << k)
            .sum(),
    )
}

/// `["текст", …]` → сколько наносекунд занял разбор каждого (после прогона всех для прогрева).
pub fn scan_time(line: &str) -> String {
    let texts: Vec<String> = serde_json::from_str(line).expect("массив строк");
    let time = |text: &String| {
        let at = Instant::now();
        std::hint::black_box(check(text, &[], None));
        at.elapsed().as_nanos() as u64
    };
    texts.iter().for_each(|t| {
        time(t);
    });
    json::to_string(&texts.iter().map(time).collect::<Vec<_>>())
}

/// `{"text", "names", "banwords", "policy"}` → попадания, решение и вид для эфира и журнала.
pub fn scan(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let text = text_of(&q["text"]);
    let names = fold_names(&strings(&q["names"]));
    let banwords = match Banwords::compile(&strings(&q["banwords"])) {
        Ok(b) => b,
        Err(e) => return json::to_string(&json!({"error": e})),
    };
    let policy = policy_options(&q["policy"])
        .and_then(|o| Policy::new(&o))
        .expect("политика");
    let found = check(text, &names, Some(&banwords));
    let d = decide(&found.hits, &policy);
    let hit = |h: &maincraft_moderation::check::Hit| json!({"cat": h.cat.id(), "rule": h.rule, "conf": num(h.conf), "span": h.span.map(|s| utf16(text, s)), "via": h.via});
    let out = render(text, &d.masks, 200);
    let relevant: Vec<_> = found
        .hits
        .iter()
        .filter(|h| policy.forbids(h.cat))
        .collect();
    json::to_string(&json!({
        "hits": found.hits.iter().map(hit).collect::<Vec<_>>(),
        "words": found.words,
        "targeted": found.targeted,
        "action": d.spec.action.id(),
        "notify": d.spec.notify,
        "noEvent": d.spec.no_event,
        "categories": d.categories,
        "review": d.review,
        "strikes": d.strikes,
        "text": out.text,
        "say": out.say,
        "masked": out.masked,
        "calmed": out.calmed,
        "redacted": redact(text, &relevant, 160),
    }))
}

/// `{"text", "masks", "max"}` → render и redact на произвольных местах.
pub fn spans(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let text = text_of(&q["text"]);
    let masks: Vec<(usize, usize)> = q["masks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| bytes(text, m))
        .collect();
    let r = render(text, &masks, q["max"].as_u64().unwrap_or(200) as usize);
    json::to_string(&json!([r.text, r.say, r.masked, r.calmed]))
}

// ------------------------------------------------------------------------------------------------ сценарий очереди

struct Trace {
    m: Moderator<Value>,
    now: Millis,
    /// Вопросы классификатору без ответа.
    asked: Vec<u64>,
}

fn params(v: &Value) -> Params {
    let mut p = Params::default();
    let int = |k: &str, old: i64| v[k].as_i64().unwrap_or(old);
    let size = |k: &str, old: usize| v[k].as_u64().map_or(old, |n| n as usize);
    p.tts_delay = int("ttsDelayMs", p.tts_delay);
    p.hold_ttl = int("holdTtlMs", p.hold_ttl);
    p.classify_timeout = int("classifyTimeoutMs", p.classify_timeout);
    p.max_pending = size("maxPending", p.max_pending);
    p.journal_size = size("journalSize", p.journal_size);
    p.donor_texts_per_min = size("donorTextsPerMin", p.donor_texts_per_min);
    p.max_len = size("maxLen", p.max_len);
    p.strikes_to_block = size("strikesToBlock", p.strikes_to_block as usize) as u32;
    p.on_error = OnError::parse(text_of(&v["onError"])).unwrap_or_default();
    p
}

fn blocked(v: &Value) -> Vec<Blocked> {
    let row = |b: &Value| Blocked {
        key: text_of(&b["key"]).to_string(),
        name: b["name"].as_str().map(String::from),
        at: b["at"].as_i64().unwrap_or(0),
        by: b["by"].as_str().unwrap_or("file").to_string(),
        reason: b["reason"].as_str().map(String::from),
    };
    v.as_array().into_iter().flatten().map(row).collect()
}

pub fn options(o: &Value) -> ModeratorOptions {
    ModeratorOptions {
        policy: policy_options(&o["policy"]).expect("политика"),
        classifier: o["classifier"].as_bool().unwrap_or(false),
        protected_names: strings(&o["protectedNames"]),
        banwords: strings(&o["banwords"]),
        params: params(&o["params"]),
        blocked: blocked(&o["blocked"]),
    }
}

/// Ответ классификатора из сценария.
pub fn answer(a: &Value) -> Result<Answer, String> {
    if a["ok"] != true {
        return Err(a["reason"].as_str().unwrap_or("error").to_string());
    }
    Ok(Answer {
        class: Classification {
            category: Category::parse(text_of(&a["category"])),
            confidence: a["confidence"].as_f64().unwrap_or(0.0),
        },
        ms: a["ms"].as_i64().unwrap_or(0),
        cached: a["cached"].as_bool().unwrap_or(false),
    })
}

/// `{"options": {…}, "now": мс, "ops": [...]}` → `{"out": [{"r": ответ, "ev": [события]}, …]}`.
pub fn moderator(line: &str) -> String {
    let q: Value = serde_json::from_str(line).expect("JSON");
    let mut t = Trace {
        m: Moderator::new(options(&q["options"])).expect("настройки модератора"),
        now: q["now"].as_i64().unwrap_or(0),
        asked: Vec::new(),
    };
    let out: Vec<Value> = q["ops"]
        .as_array()
        .expect("ops")
        .iter()
        .map(|op| t.step(op))
        .collect();
    json::to_string(&json!({ "out": out }))
}

fn done(r: Result<State, Refusal>) -> Value {
    match r {
        Ok(state) => json!({"ok": true, "state": state}),
        Err(why) => json!({"ok": false, "reason": why.id()}),
    }
}

fn keyed(r: Result<String, Refusal>) -> Value {
    match r {
        Ok(key) => json!({"ok": true, "key": key}),
        Err(why) => json!({"ok": false, "reason": why.id()}),
    }
}

impl Trace {
    fn step(&mut self, op: &Value) -> Value {
        let now = self.now;
        let id = text_of(&op["id"]);
        let r = match text_of(&op["op"]) {
            "wait" => {
                self.now += op["ms"].as_i64().unwrap_or(0);
                Value::Null
            }
            "submit" => json!(self.m.submit(
                Submission {
                    id,
                    text: text_of(&op["text"]),
                    donor: op["donor"].as_str(),
                    source: op["source"].as_str(),
                    kind: "donation",
                    meta: op["meta"].clone(),
                },
                now,
            )),
            "tick" => {
                self.m.tick(now);
                Value::Null
            }
            "answer" => {
                self.answer(op, now);
                Value::Null
            }
            "approve" => done(self.m.approve(id, "moderator", now)),
            "remove" => done(self.m.remove(id, "operator", now)),
            "block" => {
                let who = op["id"]
                    .as_str()
                    .map_or_else(|| Target::Donor(text_of(&op["donor"])), Target::Text);
                keyed(self.m.block(
                    who,
                    "moderator",
                    op["reason"].as_str().map(String::from),
                    now,
                ))
            }
            "unblock" => {
                keyed(
                    self.m
                        .unblock(op["key"].as_str(), op["donor"].as_str(), "moderator", now),
                )
            }
            "name" => self.m.name(text_of(&op["donor"])).into(),
            "inline" => self
                .m
                .inline(
                    text_of(&op["text"]),
                    90,
                    op["checked"].as_bool().unwrap_or(false),
                )
                .into(),
            "note" => {
                self.m.note(
                    id,
                    op["donor"].as_str(),
                    op["source"].as_str(),
                    "donation",
                    "duplicate",
                    now,
                );
                Value::Null
            }
            "state" => json!({
                "queue": self.m.queue(now),
                "status": self.m.status(None),
                "journal": self.m.journal_tail(20).collect::<Vec<_>>(),
                "blocklist": self.m.blocklist(),
            }),
            other => panic!("неизвестная операция {other}"),
        };
        let events: Vec<Value> = self
            .m
            .take_events()
            .into_iter()
            .map(|e| self.event(e))
            .collect();
        json!({"r": r, "ev": events})
    }

    fn answer(&mut self, op: &Value, now: Millis) {
        let n = op["n"].as_u64().unwrap_or(0) as usize;
        if n >= self.asked.len() {
            return;
        }
        let ticket = self.asked.remove(n);
        self.m.classified(ticket, answer(&op["a"]), now);
    }

    fn event(&mut self, e: Event<Value>) -> Value {
        let about = |t: &str, o: Origin<Value>| {
            Map::from_iter([
                ("t".to_string(), json!(t)),
                ("id".into(), o.id.into()),
                ("kind".into(), o.kind.into()),
                ("source".into(), o.source.into()),
                ("meta".into(), o.meta),
            ])
        };
        let with = |mut head: Map<String, Value>, rest: Value| {
            head.extend(rest.as_object().cloned().unwrap_or_default());
            Value::Object(head)
        };
        match e {
            Event::Classify { ticket, text } => {
                self.asked.push(ticket);
                json!({"t": "classify", "text": text})
            }
            Event::Verdict { origin, verdict } => with(about("verdict", origin), json!(verdict)),
            Event::Release {
                origin,
                text,
                say,
                by,
            } => with(
                about("release", origin),
                json!({"text": text, "say": say, "by": by}),
            ),
            Event::Final {
                origin,
                state,
                reason,
            } => with(
                about("final", origin),
                json!({"state": state, "reason": reason}),
            ),
            Event::Notice {
                origin,
                why,
                state,
                reason,
                categories,
            } => {
                let mut head = about("notice", origin);
                head.remove("meta");
                let why = if why == Why::Held { "held" } else { "notify" };
                let titles: Vec<&str> = categories.iter().map(|c| c.title()).collect();
                with(
                    head,
                    json!({"why": why, "state": state, "reason": reason, "categories": categories, "titles": titles}),
                )
            }
            Event::Journal(e) => json!({"t": "journal", "e": e}),
            Event::Blocklist(list) => json!({"t": "blocklist", "list": list}),
        }
    }
}
