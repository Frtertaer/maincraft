//! Режимы боя с Варденом: арены, симулятор и тактика. Состояния сверяются по SHA-256, до последнего бита.

use maincraft_warden::arena::{self, Options};
use maincraft_warden::episode::{Episode, Setup};
use maincraft_warden::flat::{self, index_in, status};
use maincraft_warden::geom::{Cell, Vec3};
use maincraft_warden::items::{Item, Tier, Use};
use maincraft_warden::mechanics::Difficulty;
use maincraft_warden::observation::{Action, Placement};
use maincraft_warden::player::Damage;
use maincraft_warden::tactic::{Params, Tactic};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn cell_json(c: Cell) -> Value {
    json!([c.x, c.y, c.z])
}

fn point_json(p: Vec3) -> Value {
    json!([p.x, p.y, p.z])
}

/// {"seed", "options"} → арена: хеш блоков, размеры, места бота, Вардена и вопилки, сводка.
pub fn arena(line: &str) -> String {
    let v: Value = serde_json::from_str(line).expect("JSON");
    let option = |name: &str| v["options"][name].as_i64().map(|n| n as i32);
    let options = Options {
        inner_x: option("innerX"),
        inner_z: option("innerZ"),
        ceiling_min: option("ceilMin"),
        ceiling_max: option("ceilMax"),
    };
    let a = match arena::generate(v["seed"].as_str().expect("seed"), options) {
        Ok(a) => a,
        Err(why) => return json!({ "error": why.to_string() }).to_string(),
    };
    let s = a.summary;
    json!({
        "blocks": hex(Sha256::digest(a.world.blocks())),
        "size": cell_json(a.world.size()),
        "bot": point_json(a.bot),
        "warden": point_json(a.warden),
        "shrieker": cell_json(a.shrieker),
        "meta": {
            "innerX": s.inner_x,
            "innerZ": s.inner_z,
            "ceilMin": s.ceiling_min,
            "ceilMax": s.ceiling_max,
            "houses": s.houses,
            "lowDoors": s.low_doors,
            "towers": s.towers,
            "walkways": s.walkways,
            "chambers": s.chambers,
            "wardenReachable": s.warden_reachable,
        },
    })
    .to_string()
}

/// {"seed", "tier", "difficulty", "maxTicks", "triggered", "actions", "trace"} → исход, счётчики, хеш состояний всех
/// тиков и хеш мира; с trace — и сами состояния, чтобы найти первый тик, на котором бои разошлись.
pub fn episode(line: &str) -> String {
    let v: Value = serde_json::from_str(line).expect("JSON");
    let mut e = Episode::new(&setup(&v)).expect("арена");
    let mut log = StateLog::new(v["trace"] == true);
    for a in v["actions"].as_array().expect("actions") {
        e.step(&action(a));
        log.record(&state(&e));
    }
    let mut out = summary(&e);
    log.write_to(&mut out);
    Value::Object(out).to_string()
}

/// То же, но играет тактика: вместо действий — "params", числа тактики по именам. В состояние каждого тика входят и
/// действие, и стадия, а в итог — сводка тактики.
pub fn fight(line: &str) -> String {
    let v: Value = serde_json::from_str(line).expect("JSON");
    let mut e = Episode::new(&setup(&v)).expect("арена");
    let mut tactic = Tactic::new(&e.observe(), &e.world, params(&v["params"]));
    let mut log = StateLog::new(v["trace"] == true);
    while e.outcome().is_none() {
        let a = tactic.tick(&e.observe(), &e.world);
        e.step(&a);
        log.record(&[&status(&tactic)[..], &flat::action(&a), &state(&e)].concat());
    }
    let mut out = summary(&e);
    out.insert("plan".into(), plan(&tactic));
    log.write_to(&mut out);
    Value::Object(out).to_string()
}

fn params(v: &Value) -> Params {
    let given = v.as_object().expect("params");
    let mut params = Params::default();
    let mut used = 0;
    for (value, name) in params.values_mut().zip(Params::NAMES) {
        if let Some(number) = given.get(*name).and_then(Value::as_f64) {
            *value = number;
            used += 1;
        }
    }
    assert_eq!(used, given.len(), "незнакомый параметр");
    params
}

fn setup(v: &Value) -> Setup {
    let text = |name: &str| v[name].as_str();
    Setup {
        tier: text("tier").map(|id| Tier::from_id(id).expect("tier")),
        difficulty: text("difficulty").map(|id| Difficulty::from_id(id).expect("difficulty")),
        max_ticks: v["maxTicks"].as_i64().expect("maxTicks") as i32,
        triggered: v["triggered"] == true,
        ..Setup::new(text("seed").expect("seed"))
    }
}

/// Действие в том виде, в каком его отдаёт контроллер на JS.
fn action(v: &Value) -> Action {
    let on = |name: &str| v[name] == true;
    let cell = |c: &Value| {
        let side = |name: &str| c[name].as_i64().expect("клетка") as i32;
        Cell::new(side("x"), side("y"), side("z"))
    };
    let some = |name: &str| Some(&v[name]).filter(|x| !x.is_null());
    Action {
        movement: some("move").map(|m| (m[0].as_f64().expect("x"), m[1].as_f64().expect("z"))),
        jump: on("jump"),
        sneak: on("sneak"),
        sprint: on("sprint"),
        yaw: v["yaw"].as_f64(),
        pitch: v["pitch"].as_f64(),
        using: v["use"].as_str().map(|id| Use::from_id(id).expect("use")),
        release: on("release"),
        place: some("place").map(|p| Placement {
            cell: cell(p),
            item: Item::from_id(p["item"].as_str().expect("item")).expect("item"),
        }),
        dig: some("dig").map(cell),
        throw_snowball: on("throwSnowball"),
    }
}

fn summary(e: &Episode) -> Map<String, Value> {
    let damage: Map<String, Value> = Damage::ALL
        .iter()
        .map(|&kind| (kind.id().into(), e.bot.vitals.damage_taken[kind as usize]))
        .filter(|&(_, dealt)| dealt > 0.0)
        .map(|(kind, dealt)| (kind, dealt.into()))
        .collect();
    let v = json!({
        "tier": e.tier.id(),
        "difficulty": e.difficulty.id(),
        "outcome": e.outcome().map(|o| o.id()),
        "ticks": e.ticks(),
        "hp": e.bot.vitals.health,
        "lowestHp": e.bot.vitals.lowest_health,
        "damageBySource": damage,
        "totemsUsed": e.bot.vitals.totems_used,
        "wardenHp": e.warden.health,
        "arrowsShot": e.stats.arrows_shot,
        "arrowsHit": e.stats.arrows_hit,
        "snowballs": e.stats.snowballs,
        "blocksPlaced": e.stats.blocks_placed,
        "blocksBroken": e.stats.blocks_broken,
        "world": hex(Sha256::digest(e.world.blocks())),
    });
    match v {
        Value::Object(fields) => fields,
        _ => unreachable!("json! с фигурными скобками — объект"),
    }
}

/// Хеш состояний по тикам.
struct StateLog {
    hash: Sha256,
    states: Option<Vec<Vec<f64>>>,
}

impl StateLog {
    fn new(trace: bool) -> Self {
        Self {
            hash: Sha256::new(),
            states: trace.then(Vec::new),
        }
    }

    fn record(&mut self, state: &[f64]) {
        for x in state {
            self.hash.update(x.to_le_bytes());
        }
        if let Some(states) = &mut self.states {
            states.push(state.to_vec());
        }
    }

    fn write_to(self, out: &mut Map<String, Value>) {
        out.insert("digest".into(), hex(self.hash.finalize()).into());
        if let Some(states) = self.states {
            out.insert("states".into(), json!(states));
        }
    }
}

/// Сводка тактики — как `WardenController.planSummary()`.
fn plan(tactic: &Tactic) -> Value {
    let site = tactic.site();
    let mut plan = json!({
        "type": site.map_or("none", |s| s.kind.id()),
        "site": site.map(|s| cell_json(s.cell)),
        "size": site.map_or(0, |s| s.kind.size()),
        "candidates": tactic.sites_found(),
    });
    for (name, value) in tactic.events().named() {
        plan[name] = json!(value);
    }
    plan
}

/// Всё, что видно снаружи; порядок — как в scripts/rust-parity/warden-driver.mjs.
fn state(e: &Episode) -> Vec<f64> {
    let o = e.observe();
    let mut out = Vec::with_capacity(80);
    let point = |out: &mut Vec<f64>, p: Vec3| out.extend([p.x, p.y, p.z]);
    let tick = |t: Option<i32>| t.map_or(-1.0, f64::from);
    point(&mut out, o.me.feet);
    point(&mut out, o.me.velocity);
    out.extend([
        f64::from(u8::from(o.me.on_ground)),
        o.me.eye_y,
        o.me.health,
        o.me.absorption,
        f64::from(o.me.food),
        e.bot.vitals.saturation,
        f64::from(e.bot.vitals.totems),
        f64::from(o.me.throw_delay),
    ]);
    out.extend(Item::ALL.map(|item| f64::from(o.me.items[item])));
    let using = o.me.using;
    out.push(index_in(&Use::ALL, using.map(|(using, _)| using)));
    out.push(tick(using.map(|(_, ticks)| ticks)));
    point(&mut out, o.warden.feet);
    point(&mut out, o.warden.velocity);
    out.extend([
        o.warden.pose as u8 as f64,
        f64::from(o.warden.anger),
        e.warden.health,
        tick(o.warden.charged_at),
        tick(o.warden.heard_at),
        f64::from(u8::from(o.warden.alive)),
    ]);
    for p in &e.projectiles {
        point(&mut out, p.at);
        point(&mut out, p.velocity);
    }
    out
}
