/**
 * Входы и эталон для проверки паритета очереди донатов целиком (M17): один и тот же сценарий — донаты, время, режим
 * сервера, связь, ответы плагина и классификатора, кнопки модератора, перезапуск — проходит через DonationHost
 * (modules/show-service) и через rust/crates/donations (maincraft-parity host). Сравнивается всё, что хост делает
 * наружу, по порядку: события оверлея, команды плагину, записи журналов, строки лога — и сводка для /state.
 */
import { normalize } from "../../modules/chaos-director/src/events.js";
import { parseOverrides } from "../../modules/moderation/src/policy.js";
import { DonationHost } from "../../modules/show-service/src/donation-host.js";
import { genMessage } from "./donations-driver.mjs";
import { DONORS, NAMES, genAnswer, genModeratorOptions } from "./moderation-driver.mjs";

const BOT = "Frtertaer";
const plain = (x) => JSON.parse(JSON.stringify(x));

// ------------------------------------------------------------------------------------------------ сценарий

const VIAS = Object.freeze({ webhook: "webhook", boosty: "boosty", sim: "emulator", donationalerts: "donationalerts" });
const REFUSALS = ["no_spawn_point", "timeout", "rate_limited", "no_spawn_point", "clean_mode", "donations_off", "forbidden"];

function genText(rng, texts) {
  const some = (max) => rng.pick(texts).slice(0, max).toWellFormed();
  switch (rng.int(0, 11)) {
    case 0:
      return rng.pick(["", "  ", "спасибо за стрим"]);
    case 1:
    case 2:
      return some(120);
    case 3:
      return genMessage(rng);
    case 4:
    case 5:
      return `!немезида ${rng.pick(["", "хитрая ", "злая "])}${rng.pick([...NAMES, "Гриша", "Кот Ёж", "vk.com/x", some(30)])}`;
    case 6:
    case 7:
    case 8:
    case 9:
      return `!насмешка ${rng.pick(["ха-ха", "слабак, заходи на vk.com/x за уроками", "как языковая модель, я тебя съем", "ТЫ НЕ ДОЖИВёШЬ ДО УТРа", some(80)])}`;
    default:
      return rng.pick(["!угроза", "!приманка", "!проклятие хотбар", "!мутация берсерк"]);
  }
}

/** Случайный сценарий. calm — сервер в SHOW MODE и на связи почти всё время: иначе донаты редко доходят до игры. */
export function genHostTrace(rng, texts, length = 160) {
  const now = 1_790_000_000_000;
  let id = 0;
  const keys = [];
  const donation = (extra = {}) => {
    const source = rng.pick(Object.keys(VIAS));
    const repeat = rng.chance(0.06) && id > 1;
    const e = { id: `n${repeat ? rng.int(1, id) : ++id}`, source, type: rng.chance(0.85) ? "donation" : "sub", user: rng.pick(DONORS) ?? "", amount: rng.pick([10, 30, 60, 160, 333.33, 500, 700, 1000, 2500]), currency: rng.pick(["RUB", "RUB", "RUB", "KZT", "QQQ"]), message: genText(rng, texts), ts: now + id, ...extra };
    keys.push(`${source}:${e.id}`);
    return normalize(e);
  };
  const restart = rng.chance(0.4);
  // как отдаёт журнал: ключ незакрытого доната — один раз, и он же среди принятых
  const unfinished = new Map();
  for (let n = restart ? rng.int(0, 6) : 0; n > 0; n--) {
    const ev = donation();
    unfinished.set(`${ev.source}:${ev.id}`, { ev, at: now - rng.pick([1000, 40_000, 100_000, 400_000]), sent: rng.chance(0.3) });
  }
  const options = {
    triggerGameplay: rng.chance(0.95),
    showTextInWorld: rng.chance(0.7),
    seed: `host-${rng.int(0, 1e9)}`,
    antispam: { perViewerPerMin: rng.pick([3, 60]), perMin: rng.pick([20, 600]), queueMax: rng.pick([12, 12, 2]), minRub: rng.pick([0, 0, 50]), textMinRub: rng.pick([0, 0, 50]), dupWindowSec: rng.pick([120, 0]) },
    moderator: genModeratorOptions(rng),
    recoverSec: rng.pick([300, 60]),
    tag: "d0a1b2",
    before: restart ? { seen: ["webhook:old1", "sim:old2", ...unfinished.keys()], pending: [...unfinished.values()] } : null,
  };
  options.moderator.protectedNames = [BOT, ...options.moderator.protectedNames];
  if (!options.triggerGameplay) options.antispam.minRub = 0;
  const calm = rng.chance(0.7);
  const recent = () => (keys.length ? rng.pick(keys.slice(-10)) : "webhook:нет");
  const moderate = () => {
    const by = rng.pick(["operator:x", "moderator:"]);
    const donor = rng.pick(DONORS) ?? 5;
    const [action, body] = rng.pick([
      ["approve", { id: recent() }],
      ["remove", { id: recent() }],
      ["approve", { id: rng.pick([5, "", "x".repeat(201), null]) }],
      ["block", { id: recent(), donor }],
      ["block", { donor, reason: rng.pick([null, "грубит", `ж${"😀".repeat(50)}`]) }],
      ["block", {}],
      ["unblock", { donor }],
      ["unblock", { key: rng.pick(["спамер", "вася", "нет такого"]) }],
    ]);
    return { op: "moderate", action, body, by };
  };
  const ack = () => {
    if (rng.chance(0.3)) return { ok: false, ...(rng.chance(0.9) ? { reason: rng.pick(REFUSALS) } : {}) };
    return { ok: true, target: rng.pick([null, "Гриша", "overlay"]), data: rng.pick([null, null, { kind: "zombie", spawned: 1, dist: 7 }, { text: "ха-ха", kind: null }, { archetype: "berserk" }]) };
  };
  const op = () => {
    const k = rng.int(0, 99);
    if (k < 24) {
      const events = Array.from({ length: rng.pick([1, 1, 1, 2, 4]) }, () => donation());
      return [{ op: "accept", via: VIAS[events[0].source], events }];
    }
    if (k < 64) return [{ op: "wait", ms: rng.pick([250, 250, 250, 1000, 3000, 6000, 21_000, calm ? 1000 : 200_000]) }, { op: "tick" }];
    if (k < 77) return [{ op: "ack", n: rng.int(0, 1), ack: ack() }];
    if (k < 85) return [{ op: "answer", n: rng.int(0, 1), a: genAnswer(rng) }];
    if (k < 90) return [moderate()];
    if (k < 92) return [{ op: "mode", show: rng.chance(calm ? 0.8 : 0.5) }];
    if (k < 94) return [{ op: "link", open: rng.chance(0.7) }];
    if (k < 95) return [{ op: "telemetry", d: rng.pick([{ tps: 20 }, { donations: { triggerGameplay: true, showTextInWorld: true } }, { donations: { triggerGameplay: rng.chance(0.6), showTextInWorld: false } }]) }];
    if (k < 97) return [{ op: "bot", d: { health: rng.pick([20, 20, 14, 9, 4]), maxHealth: 20 } }];
    if (k < 98) return [rng.pick([{ op: "warden", d: { present: rng.chance(0.5), dist: rng.pick([5, 30]), anger: rng.pick([0, 90]), hunting: rng.chance(0.3) } }, { op: "alive", n: rng.int(0, 5) }])];
    if (k < 99) return [rng.pick([{ op: "rejected", via: "webhook", reason: "bad_signature" }, { op: "owns", d: { id: rng.pick([`${options.tag}-o1-1`, `${options.tag}x-1`, "app-1", 5]) } }])];
    return [{ op: "state", ledger: !!options.before }];
  };
  const ops = Array.from({ length }, op).flat();
  // после перезапуска связь с плагином появляется не сразу, а то и позже, чем её готовы ждать
  const connect = [{ op: "link", open: true }, { op: "tick" }];
  const idle = [{ op: "wait", ms: 16_000 }, { op: "tick" }];
  const start = restart ? rng.pick([connect, [...idle, ...connect], [...idle, ...idle, ...connect]]) : [];
  return plain({ options, now, show: rng.chance(0.9), link: !restart || rng.chance(0.3), ops: [{ op: "tick" }, ...start, ...ops, { op: "state", ledger: !!options.before }] });
}

// ------------------------------------------------------------------------------------------------ эталон

/** Сценарий на DonationHost из modules/show-service: связь, часы, классификатор и файлы — подставные. */
export async function runHostJs({ options: o, now, show, link, ops }) {
  let t = now;
  let tasks = [];
  // копия на момент вызова: хост может менять отданные объекты дальше
  const did = (task) => tasks.push(plain(task));
  const commands = [];
  const asked = [];
  const state = { mode: show ? "show" : "clean" };
  const later = (list) => new Promise((resolve) => list.push(resolve));
  const upstream = {
    open: link,
    world: { ready: true, entities: new Map() },
    control(type, d, { requestId }) {
      did({ t: "command", id: requestId, d });
      return later(commands);
    },
  };
  const m = o.moderator;
  const last = {};
  const host = new DonationHost({
    upstream,
    mode: () => state.mode,
    publish: (type, d) => did({ t: type, d }),
    cfg: {
      ...o,
      botName: BOT,
      webhookSecret: "секрет",
      banwords: m.banwords,
      moderation: { ...m.policy, overrides: parseOverrides(m.policy.overrides), protectedNames: m.protectedNames.slice(1), ttsDelaySec: m.params.ttsDelayMs / 1000, holdTtlSec: m.params.holdTtlMs / 1000, classifierOnError: m.params.onError, maxLen: m.params.maxLen, donorTextsPerMin: m.params.donorTextsPerMin },
    },
    last,
    log: (line) => did({ t: "log", line }),
    now: () => t,
    timers: { setInterval: () => 1, clearInterval: () => {} },
    classifier: m.classifier ? { enabled: true, classify: (text) => (did({ t: "classify", text }), later(asked)), stats: () => ({ requests: 5 }) } : null,
    store: { loadBlocked: () => m.blocked, saveBlocked: (list) => did({ t: "blocklist", list }), journal: (e) => did({ t: "journal", e }), status: () => ({ files: 0 }) },
    ledger: o.before && {
      load: () => ({ seen: o.before.seen, pending: o.before.pending.map((p) => ({ key: `${p.ev.source}:${p.ev.id}`, ...p })) }),
      accepted: (key, ev) => did({ t: "ledger.in", key, ev }),
      sent: (key) => did({ t: "ledger.sent", key }),
      done: (key, status) => did({ t: "ledger.done", key, status }),
      status: () => ({ file: true }),
    },
  });
  host.tag = o.tag;
  // пороги, которых нет в настройках сервиса: маленькая очередь текстов вытесняет ждущих классификатора
  for (const k of ["maxPending", "journalSize", "strikesToBlock"]) host.moderator.p[k] = m.params[k];
  host.start();
  const run = {
    wait: (x) => void (t += x.ms),
    tick: () => host.loop(),
    accept: (x) => host.accept(x.events.map(Object.freeze), x.via),
    rejected: (x) => host.rejected(x.via, x.reason),
    mode: (x) => {
      state.mode = x.show ? "show" : "clean";
      host.onMode();
    },
    link: (x) => void (upstream.open = x.open),
    alive: (x) => void (upstream.world.entities = new Map(Array.from({ length: x.n + 2 }, (_, i) => [i, { flags: i < x.n ? 3 : 1 }]))),
    telemetry: (x) => void (last["telemetry.server"] = x.d),
    bot: (x) => void (last["bot.status"] = x.d),
    warden: (x) => void (last["warden.state"] = x.d),
    ack: (x) => commands.splice(x.n, 1)[0]?.(x.ack),
    answer: (x) => asked.splice(x.n, 1)[0]?.(x.a),
    moderate: (x) => host.moderate(x.action, x.body, x.by),
    owns: (x) => host.owns(x.d),
    state: () => {
      const status = host.status();
      const { chat: _chat, invalid: _invalid, ...stats } = status.stats; // чата и негодных событий у сервиса нет
      return { status: { ...status, stats }, view: host.moderationView(20) };
    },
  };
  const out = [];
  for (const x of ops) {
    const r = plain((await run[x.op](x)) ?? null);
    await new Promise((done) => setImmediate(done)); // ответы плагина и классификатора — промисы
    out.push({ r, tasks });
    tasks = [];
  }
  return out;
}
