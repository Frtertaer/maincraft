/**
 * Входы и эталон для проверки паритета донатов JS ↔ Rust (M17): приём (вебхук, DonationAlerts, команды), антиспам и
 * режиссёр воздействий проходят через modules/donations и modules/chaos-director и через rust/crates/donations
 * (maincraft-parity rng | intake | antispam | director).
 *
 * Сценарии режиссёра — с каталогом show-сервиса (без голосования) и только с тем, что видит сервис: события donation
 * и chaos, очередь, копилки, сверка.
 */
import { Rng } from "../../modules/core/src/rng.js";
import { hasFreeText, parseCommand } from "../../modules/chaos-director/src/commands.js";
import { ChaosDirector } from "../../modules/chaos-director/src/director.js";
import { parseDonationAlerts } from "../../modules/chaos-director/src/adapters/donationalerts.js";
import { AntiSpam } from "../../modules/donations/src/antispam.js";
import { parseWebhook, signWebhook, verifyWebhook } from "../../modules/donations/src/webhook.js";
import { LOCAL_ONLY, SERVICE_CATALOG, commandOnly } from "../../modules/show-service/src/donation-host.js";

// ------------------------------------------------------------------------------------------------ генератор и числа

export function rngJs({ seed, exp, fixed }) {
  const r = new Rng(seed);
  const fork = r.fork("ветка");
  const list = Array.from({ length: 20 }, (_, n) => {
    if (n % 5 === 0) return r.nextU32();
    if (n % 5 === 1) return r.range(-3, 7.5);
    if (n % 5 === 2) return r.int(0, n * 7);
    return n % 5 === 3 ? r.int(-n, 4) : fork.chance(0.5);
  });
  const buf = new DataView(new ArrayBuffer(8));
  const bits = (x) => {
    buf.setFloat64(0, x);
    return buf.getBigUint64(0).toString(16).padStart(16, "0");
  };
  return { rng: list, state: r.state().map((x) => x >>> 0), exp: exp.map((x) => bits(Math.exp(x))), fixed: fixed.map(([x, d]) => +x.toFixed(d)) };
}

// ------------------------------------------------------------------------------------------------ приём

const WORDS = [
  ...["немезида", "Немезис", "угроза", "СТРАХ", "приманка", "warden", "проклятие", "curse", "мутация", "насмешка", "taunt", "голосование", "1", "дракон", ""].map((w) => `!${w}`),
  ...["агрессия", "злая,", "хитрый", "месть!", "стая", "curious", "берсерк", "охотник", "еда", "хотбар", "shuffle", "Гриша", "Кот-Ёж", "спасибо", "за", "стрим!", "😀", "(", ",", "\u00a0", "vk.com/x", "a!угроза", "!!"],
];
export const genMessage = (rng) => Array.from({ length: rng.int(0, 7) }, () => rng.pick(WORDS)).join(rng.pick([" ", " ", "  ", ""]));

/** Донат вебхука: чаще правильный, иногда — с испорченным полем. */
export function genPayload(rng) {
  const one = () => {
    const e = { id: rng.pick([rng.int(1, 1e9), `don-${rng.int(1, 999)}`]), amount: rng.pick([rng.int(1, 5000), rng.int(1, 500000) / 100, "12,50", "1e3"]), user: rng.pick(["Вася", " <b>Оля</b> ", "\u202eзло", "", "a".repeat(50)]), message: genMessage(rng) };
    if (rng.chance(0.4)) e.currency = rng.pick(["USD", "eur", "BITS", "RUB", "ZZZ", "", null, "р", 5]);
    if (rng.chance(0.3)) e.type = rng.pick(["sub", "Donation", "subscription", "gift", null, 1]);
    if (rng.chance(0.4)) e.created_at = rng.pick(["2026-12-25 10:00:00", "2026-12-25T10:00:00Z", "2026-12-25T10:00:00.125+03:00", "2026-12-25T10:00:00", "вчера", "2026-02-30 25:00:00", 5]);
    if (rng.chance(0.2)) e.ts = rng.pick([1_790_000_000_000, "1790000000000", -5, null, "x", 0]);
    if (rng.chance(0.25)) e[rng.pick(["id", "amount", "user", "message", "username", "name"])] = rng.pick([null, true, "", " x ", "a b", -1, 0, 1e9, "NaN", "0x10", { name: "Вложенный" }, ["a"], 7.5]);
    return e;
  };
  const k = rng.int(0, 11);
  if (k === 0) return rng.pick([null, 5, "x", [], {}, { events: [] }, { events: "x" }, { events: Array.from({ length: 21 }, one) }]);
  return k < 4 ? { events: Array.from({ length: rng.int(1, 6) }, () => (rng.chance(0.1) ? rng.pick([null, [], 5]) : one())) } : one();
}

export function genAlert(rng) {
  const d = { id: rng.pick([rng.int(1, 1e9), "77", null, ""]), name: rng.pick(["donation", "Donations", "poll", undefined]), username: rng.pick(["Ivan", null, "<i>"]), message_type: rng.pick(["text", "audio"]), message: genMessage(rng), amount: rng.pick([500, "12.5", null, -5, "x"]), currency: rng.pick(["RUB", "usd", undefined]), created_at: rng.pick(["2026-12-25 10:00:00", undefined, "x"]) };
  return rng.pick([d, { result: { channel: "$alerts:donation_1", data: { seq: 1, data: d } } }, { data: { data: d } }, { id: 1, result: { client: "c" } }]);
}

/** Заголовок подписи: верный, чужой, старый или испорченный. */
export function genSignature(rng) {
  const secret = "s".repeat(40);
  const body = JSON.stringify({ id: rng.int(1, 99), message: genMessage(rng) });
  const ts = 1_790_000_000 + rng.int(-400, 400);
  const good = signWebhook(secret, body, ts);
  const bad = signWebhook("чужой", body, ts);
  const header = rng.pick([good, good, bad, `${bad},${good.split(",")[1]}`, good.toUpperCase(), good.replace(",", " , "), good.slice(0, -1), "t=1", "v1=00", "", " ", null, `t=x,${good}`, `t=0${ts},${good.split(",")[1]}`]);
  return ["verify", secret, header, body, 1_790_000_000];
}

const attempt = (f) => {
  try {
    return f();
  } catch {
    return []; // normalize бросает на негодном донате DonationAlerts: событие не принято
  }
};

const INTAKE = {
  webhook: (body, preset, now) => parseWebhook(body, { preset, now }),
  da: (msg, now) => attempt(() => parseDonationAlerts(msg, { now })),
  verify: (secret, header, body, now) => {
    const r = verifyWebhook(secret, header, body, now);
    return r.ok ? null : r.reason;
  },
  sign: (secret, body, ts) => signWebhook(secret, body, ts),
  command: (text) => {
    // голосований у сервиса нет: такая команда для него — не команда
    const c = parseCommand(text);
    const known = c?.effect && SERVICE_CATALOG[c.effect] ? c : null;
    return { effect: known?.effect ?? null, args: known?.args ?? null, free: hasFreeText(known), only: known ? commandOnly(text) : "" };
  },
};
export const intakeJs = (ops) => ops.map(([name, ...args]) => INTAKE[name](...args));

// ------------------------------------------------------------------------------------------------ антиспам

export function genAntispam(rng) {
  const names = ["Вася", "ВАСЯ ", "Ёжик", "ежик", "Аноним", "Петя"];
  let t = 0;
  const ops = Array.from({ length: 120 }, () => {
    t += rng.pick([0, 0.5, 3, 30]);
    if (rng.chance(0.7)) return ["game", rng.pick(names), rng.int(0, 60), t, rng.int(0, 13)];
    return ["text", rng.pick(names), rng.pick(["Привет", "привет ", "Ещё", "еще", "ку"]), rng.int(0, 60), t];
  });
  const params = { perViewerPerMin: rng.int(1, 4), perMin: rng.int(2, 12), queueMax: 12, minRub: rng.pick([0, 10]), textMinRub: rng.pick([0, 20]), dupWindowSec: rng.pick([0, 120]) };
  return { params, ops };
}

export function antispamJs({ params, ops }) {
  const a = new AntiSpam(params);
  const out = ops.map(([kind, ...x]) => (kind === "game" ? a.gameplay(x[0], x[1], x[2], { queue: x[3] }).reason : a.message(...x).reason));
  return { out, stats: a.stats };
}

// ------------------------------------------------------------------------------------------------ режиссёр

/** Случайный сценарий: донаты, шаги по 0.25 с и больше, ответы хоста, выход текстов, отмены. */
export function genDirectorTrace(rng, length = 260) {
  const ops = [];
  const keys = [];
  const calm = rng.chance(0.5); // спокойный бот: лимитер упирается в паузы и жетоны, а не в ворота риска
  let risk = 0;
  let id = 0;
  let last = 0; // номера заказов — подряд: каких нет, тех режиссёр и не знает
  for (let i = 0; i < length; i++) {
    const k = rng.int(0, 19);
    if (k < 4) {
      const ev = { id: String(rng.chance(0.05) ? id : ++id), source: rng.pick(["webhook", "boosty", "sim", "donationalerts"]), type: rng.pick(["donation", "donation", "sub"]), user: rng.pick(["Вася", "Оля Кот", "Аноним", "кит", "vk.com/x"]), amount: 5, currency: "RUB", value: rng.pick([10, 30, 60, 160, 333.33, 500, 1000, 2500]), message: genMessage(rng), ts: 1 };
      const free = hasFreeText(parseCommand(ev.message));
      keys.push(`${ev.source}:${ev.id}`);
      ops.push({ op: "ingest", dt: rng.pick([0, 0, 0.1]), ev, textWait: free && rng.chance(0.5) });
      last++;
    } else if (k < 14) {
      if (!calm && rng.chance(0.3)) risk = rng.pick([0, 0, 0.1, 0.4, 0.55, 0.7, 0.86, 1]);
      ops.push({ op: "update", dt: rng.pick([0.25, 0.25, 0.25, 1, 3, 3, 10, calm ? 10 : 70]), risk, alive: rng.pick([0, 0, 0, 1, 3]) });
    } else if (k < 17) {
      // ответ хоста — всем, кто мог сейчас исполняться
      for (let n = Math.max(1, last - 12); n <= last + 4; n++) ops.push(rng.chance(0.3) ? { op: "ack", id: n, reason: rng.pick(["no_spawn_point", "timeout"]) } : { op: "ack", id: n, target: rng.pick([null, "зомби"]) });
    } else if (k < 19) {
      if (keys.length) ops.push({ op: "resolve", key: rng.pick(keys.slice(-8)), text: rng.pick([null, "!немезида садизм Тень", "!насмешка ха-ха", "!угроза", "без команды"]) });
    } else {
      ops.push(rng.chance(0.7) ? { op: "cancel", id: rng.int(1, last + 2) } : { op: "cancelAll" });
    }
  }
  return { seed: `parity-${rng.int(0, 1e9)}`, ops };
}

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));

/** Событие режиссёра в том виде, в каком его видит сервис. */
function view(e) {
  if (e.t === "donation") return { ...pick(e, ["t", "id", "viewer", "amount", "currency", "value", "source", "type", "effect", "price", "status"]), chosen: e.chosenBy === "director" };
  const args = e.args && { ...e.args };
  for (const k of LOCAL_ONLY) if (args) delete args[k];
  return {
    ...pick(e, ["t", "id"]),
    status: e.status === "done" ? "executed" : e.status,
    ...pick(e, ["effect", "title", "danger", "donor", "donors", "value", "origin", "reason"]),
    args: args ?? null,
    text: e.status === "telegraph" ? e.text : null,
    ...pick(e, ["inSec", "from", "target"]),
  };
}

export function runDirectorJs({ seed, ops }) {
  const cd = new ChaosDirector({ seed, catalog: SERVICE_CATALOG });
  let t = 0;
  const run = {
    ingest: (o) => void cd.ingest({ ...o.ev, textWait: o.textWait }, t),
    update: (o) => cd.update(t, { risk: o.risk, chaosAlive: o.alive }).map((a) => pick(a, ["id", "effect", "value"])),
    ack: (o) => cd.ack(`o${o.id}`, o.reason ? { ok: false, reason: o.reason } : { ok: true, target: o.target }),
    resolve: (o) => cd.resolveText(o.key, o.text ? (parseCommand(o.text)?.args ?? null) : null, t),
    cancel: (o) => cd.cancel(`o${o.id}`, "clean_mode", t),
    cancelAll: () => cd.cancelAll(t, "donations_off"),
  };
  return ops.map((o) => {
    t += o.dt ?? 0;
    const r = run[o.op](o) ?? null;
    const events = cd.drainEvents().filter((e) => e.t === "donation" || e.t === "chaos");
    const { queue, pools } = cd.snapshot();
    const a = cd.audit();
    return JSON.parse(JSON.stringify({ r, ev: events.map(view), queue, pools, audit: pick(a, ["received", "final", "inFlight", "byState", "value"]) }));
  });
}
