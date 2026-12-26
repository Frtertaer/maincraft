/**
 * Входы и эталон для проверки паритета фильтра текстов JS ↔ Rust (M17): те же тексты и те же сценарии очереди
 * проходят через modules/moderation и через rust/crates/moderation (maincraft-parity texts | scan | spans | moderator).
 *
 * Тексты: строки из тестов фильтра и список безобидных, образцы, сгенерированные из каждого выражения rules.json
 * (sampleRegex), и всё это же с обходами — похожие буквы, leet, невидимые символы, разрядка, повторы, скрытые буквы.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isSafeText, sanitizeName, sanitizeText } from "../../modules/core/src/text.js";
import { compileBanwords, foldNames, nameKey, scan } from "../../modules/moderation/src/check.js";
import { CLASSIFIER_SYSTEM, fenced, parseClassification } from "../../modules/moderation/src/classifier.js";
import { Moderator } from "../../modules/moderation/src/moderator.js";
import { FOLD_TABLES, skeleton } from "../../modules/moderation/src/normalize.js";
import { NUMBER_TABLES, spokenNumbers } from "../../modules/moderation/src/numerals.js";
import { decide, effectivePolicy, parseAction, parseOverrides } from "../../modules/moderation/src/policy.js";
import { calm, redact, render } from "../../modules/moderation/src/render.js";
import { rulesJson } from "../gen-rust-rules.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RULES = JSON.parse(rulesJson());

// ------------------------------------------------------------------------------------------------ тексты

/** Строки в кавычках из тестов фильтра и безобидные тексты. */
export function corpus() {
  const out = readFileSync(resolve(ROOT, "modules/moderation/test/fixtures/benign.txt"), "utf8").split("\n");
  for (const f of ["rules", "moderator", "policy"]) {
    const src = readFileSync(resolve(ROOT, `modules/moderation/test/${f}.test.mjs`), "utf8");
    for (const m of src.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
      try {
        out.push(JSON.parse(m[0]));
      } catch {
        // литерал с \x или \0 — не JSON, пропускаем
      }
    }
  }
  return [...new Set(out.map((s) => s.trim()).filter(Boolean))];
}

/** Символы, из которых набираются классы выражений. */
const POOL = [..."абвгдежзиклмнопрстуфхцчшщъыьэюяabcdefghijklmnopqrstuvwxyz0123456789 .,:;!?-_+@#$%&*()[]{}<>/\\'\"|=~°′…"];

/** Случайная строка по выражению; условия (границы, просмотры) не проверяются — совпадёт почти всегда. */
export function sampleRegex([source, flags], rng) {
  let i = 0;
  const one = flags.replace("g", "");
  const from = (src) => {
    const re = new RegExp(`^(?:${src})$`, one);
    const list = POOL.filter((c) => re.test(c));
    return () => (list.length ? rng.pick(list) : "");
  };
  const until = (end) => {
    const start = i;
    while (source[i] !== end) i += source[i] === "\\" ? 2 : 1;
    i++;
    return source.slice(start, i);
  };
  const atom = () => {
    const c = source[i++];
    if (c === "(") {
      const look = /^\?<?[=!]/.exec(source.slice(i));
      i += look ? look[0].length : source.startsWith("?:", i) ? 2 : 0;
      const f = alternatives();
      i++;
      return look ? () => "" : f;
    }
    if (c === "[") return from(`[${until("]")}`);
    if (c === "\\") {
      const e = source[i++];
      if (e === "b" || e === "B") return () => "";
      if (e === "p" || e === "P") return from(`\\${e}${until("}")}`);
      if (e === "u") {
        i += 4;
        return () => String.fromCharCode(parseInt(source.slice(i - 4, i), 16));
      }
      return e === "s" ? () => " " : from(`\\${e}`);
    }
    if (c === "^" || c === "$") return () => "";
    return c === "." ? from(".") : () => c;
  };
  const quantified = (f) => {
    const q = /^(?:([*+?])|\{(\d+)(,?)(\d*)\})\??/.exec(source.slice(i));
    if (!q) return f;
    i += q[0].length;
    const min = q[1] ? (q[1] === "+" ? 1 : 0) : Number(q[2]);
    const max = q[1] === "?" ? 1 : q[1] || (q[3] && !q[4]) ? min + 3 : Number(q[4] || q[2]);
    return () => {
      const n = f() === " " ? 1 : rng.int(min, max); // «\s*» в правилах — место пробела между словами
      let s = "";
      for (let k = 0; k < n; k++) s += f();
      return s;
    };
  };
  const sequence = () => {
    const parts = [];
    while (i < source.length && source[i] !== "|" && source[i] !== ")") parts.push(quantified(atom()));
    return () => parts.map((p) => p()).join("");
  };
  const alternatives = () => {
    const list = [sequence()];
    while (source[i] === "|") {
      i++;
      list.push(sequence());
    }
    return () => rng.pick(list)();
  };
  return alternatives()();
}

/** Все выражения правил: {id, text(rng)}. near — по образцу каждой группы, через слово. */
export const RULE_SAMPLES = (() => {
  const out = [];
  for (const L of [RULES.ru, RULES.en]) {
    for (const r of [...L.words, ...L.phrases]) out.push({ id: r.id, target: r.target, text: (rng) => sampleRegex(r.re, rng) });
    for (const r of L.nears) out.push({ id: r.id, text: (rng) => r.res.map((re) => sampleRegex(re, rng)).join(rng.chance(0.3) ? " и " : " ") });
  }
  for (const r of RULES.raws) out.push({ id: r.id, text: (rng) => sampleRegex(r.re, rng) });
  return out;
})();

/** Образец, на котором правило точно срабатывает (в JS): просмотры назад и вперёд генератор не соблюдает. */
function firing(r, rng) {
  for (let k = 0; k < 200; k++) {
    const s = `${r.target ? "ты " : ""}${r.text(rng)}`.toWellFormed();
    if (scan(s).hits.some((h) => h.rule === r.id)) return s;
  }
  throw new Error(`правило ${r.id}: за 200 образцов не сработало ни разу`);
}

/** Похожие символы: буква → чем её подменяют (обратный ход таблиц свёртки). */
const LOOKALIKE = (() => {
  const out = new Map();
  const add = (to, from) => out.set(to, [...(out.get(to) ?? []), from]);
  for (const [from, to] of Object.entries(FOLD_TABLES.homo)) add(to, from);
  for (const [from, to] of Object.entries(FOLD_TABLES.native)) add(to, from);
  for (const t of ["l2c", "c2l", "leetC", "leetL"]) for (const [from, list] of Object.entries(FOLD_TABLES[t])) for (const to of list) add(to, from);
  return out;
})();
const JUNK = ["\u200b", "\u200d", "\u0301", "\u00ad", "\u202e", ".", "-", "_", "·", "/", "\ue000", "\ue105", "😀", "𝐚", "\u2028", "\n", "\t", "\u0000", "٣", "Ⅷ", "ß", "İ", "Σ", "中", "ｘ"];

/** Обход: один случайный приём. */
export function mutate(text, rng) {
  const cs = [...text];
  const at = () => rng.int(0, Math.max(0, cs.length - 1));
  switch (rng.int(0, 10)) {
    case 0:
      return cs.map((c) => (rng.chance(0.4) ? rng.pick(LOOKALIKE.get(c.toLowerCase()) ?? [c]) : c)).join("");
    case 1:
      for (let k = rng.int(1, 4); k > 0; k--) cs.splice(at(), 0, rng.pick(JUNK));
      return cs.join("");
    case 2:
      return cs.filter((c) => c !== " ").join(" ");
    case 3:
      return cs.map((c) => (rng.chance(0.2) ? c.repeat(rng.int(2, 5)) : c)).join("");
    case 4:
      return cs.map((c) => (rng.chance(0.5) ? c.toUpperCase() : c)).join("");
    case 5:
      cs[at()] = rng.pick(["*", "#", "%"]);
      return cs.join("");
    case 6:
      return cs.map((c) => (/[a-z]/.test(c) ? String.fromCodePoint(0x1d41a + c.charCodeAt(0) - 97) : c)).join("");
    case 7:
      return cs.slice(0, at()).join("");
    case 8:
      return cs.join(rng.pick([".", "\u200b", "-", "*"]));
    case 9:
      return text.toUpperCase();
    default:
      return `${text}${rng.pick(["!!!!!!", ", стример", " тебя", " в игре", "…"])}`;
  }
}

/** Тексты: корпус, образцы правил (каждое срабатывает хотя бы раз, потом rounds проходов) и они же с обходами. */
export function genTexts(rng, rounds) {
  const base = corpus();
  const out = [...base];
  if (rounds) for (const r of RULE_SAMPLES) out.push(firing(r, rng));
  for (let k = 0; k < rounds; k++) {
    for (const r of RULE_SAMPLES) {
      let s = r.text(rng);
      if (r.target && rng.chance(0.7)) s = `ты ${s}`;
      if (rng.chance(0.5)) s = `${rng.pick(base).slice(0, 40)} ${s}`;
      if (rng.chance(0.3)) s = `${s} ${rng.pick(base).slice(0, 40)}`;
      if (rng.chance(0.1)) s = `${s} ${rng.pick(BANWORDS)}${rng.pick(["", "а", "у"])}`;
      out.push(s);
      if (k % 2) out.push(mutate(s, rng));
    }
  }
  for (let k = 0; k < rounds * base.length; k++) {
    let s = rng.pick(base);
    for (let m = rng.int(1, 3); m > 0; m--) s = mutate(s, rng);
    out.push(s);
  }
  // одиночный суррогат в UTF-8 не записать: такие строки до Rust не доходят
  return out.map((s) => s.toWellFormed());
}

// ------------------------------------------------------------------------------------------------ эталон

const describe = (v) => [v.action, v.notify && "notify", v.noEvent && "no_event", v.blockDonor && "block_donor", v.repeatBlock && `block@${v.repeatBlock}`].filter(Boolean).join("+");
const attempt = (f) => {
  try {
    return f();
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { error: e.message };
  }
};
const policyOf = (p) => effectivePolicy({ ...p, overrides: parseOverrides(p.overrides) });

/** Классы символов: по цифре на символ (сумма флагов). */
const CLASSES = [/\p{L}/u, /\p{Lu}/u, /\p{N}/u, /\p{Script=Cyrillic}/u, /\p{Script=Latin}/u, /\p{M}/u, /\p{Cf}/u, /\s/u];

/** Операции режима texts: имя → функция от аргументов. */
const TEXT_OPS = {
  skeleton: (s) => skeleton(s).s,
  sanitize: (s, max) => sanitizeText(s, max),
  name: (s) => sanitizeName(s),
  key: (s) => nameKey(s),
  safe: (s) => isSafeText(s),
  calm: (s) => calm(s),
  classes: (s) => [...s].map((c) => CLASSES.reduce((sum, re, k) => sum + (re.test(c) ? 1 << k : 0), 0)),
  numbers: (s) => spokenNumbers(s.split(" ")),
  classification: (s) => parseClassification(s),
  prompt: (s) => [CLASSIFIER_SYSTEM, fenced(s)],
  action: (s) => {
    const a = parseAction(s);
    return a && describe(a);
  },
  overrides: (s) => attempt(() => Object.fromEntries(Object.entries(parseOverrides(s)).map(([k, v]) => [k, describe(v)]))),
  policy: (_, p) => attempt(() => {
    const x = policyOf(p);
    return { table: Object.fromEntries(Object.entries(x.table).map(([k, v]) => [k, describe(v)])), labels: x.labels };
  }),
};

export const textsJs = (ops) => ops.map(([name, ...args]) => TEXT_OPS[name](...args) ?? null);

export function scanJs({ text, names, banwords, policy }) {
  const extra = attempt(() => compileBanwords(banwords));
  if (extra.error) return extra;
  const p = policyOf(policy);
  const s = scan(text, { names: foldNames(names), extra });
  const d = decide(s.hits, p);
  const out = render(text, d.masks, 200);
  const relevant = s.hits.filter((h) => p.table[h.cat].action !== "allow");
  return {
    hits: s.hits,
    words: s.words,
    targeted: s.targeted,
    action: d.action,
    notify: d.notify,
    noEvent: d.noEvent,
    categories: d.categories,
    review: d.review,
    strikes: d.strikes,
    text: out.text,
    say: out.say,
    masked: out.masked,
    calmed: out.calmed,
    redacted: redact(text, relevant, 160),
  };
}

export function spansJs({ text, masks, max }) {
  const r = render(text, masks, max);
  return [r.text, r.say, r.masked, r.calmed];
}

/** Случайный текст из слов-чисел — для numerals. */
export function genNumberWords(rng) {
  const words = [...Object.keys(NUMBER_TABLES.values), ...NUMBER_TABLES.zeroInside, ...Object.keys(NUMBER_TABLES.repeat), NUMBER_TABLES.hundred, NUMBER_TABLES.hundred, "8", "916", "1234567890123", "и", "раз"];
  return Array.from({ length: rng.int(1, 14) }, () => rng.pick(words)).join(" ");
}

export function genPolicy(rng) {
  const all = ["twitch", "youtube", "kick", "vk"];
  const some = (list, p) => list.filter(() => rng.chance(p));
  const cats = RULES.categories.map((c) => c.id);
  const overrides = some(cats, 0.1).map((c) => `${c}=${rng.pick(["allow", "mask", "hold", "drop_text", "drop_text_notify", "drop_text_no_event", "block_donor", "mask+notify", "hold+no_event"])}`);
  return { platforms: some(all, 0.3), adult: rng.chance(0.2), overrides: overrides.join(","), minConfidence: rng.pick([0.7, 0.7, 0.5, 0.9]) };
}

export const NAMES = Object.freeze(["Frtertaer", "Варден Бот", "Стример Вася"]);
export const BANWORDS = Object.freeze(["Петров", "улица Мира", "Hawking", "Нижний-Город"]);

// ------------------------------------------------------------------------------------------------ сценарий очереди

export const DONORS = ["Вася", "Петя", "Hater", "vk.cc/abc", "модератор", "Оля-Котик", "СПАМЕР", "хуй123", "", null, "Frtertaer", "Anna 7", "аnna 7"];

const ANSWERS = [...RULES.categories.map((c) => c.id).filter((c) => c !== "banned"), "none", "none", "none", "none"];

/** Ответ классификатора: чаще — категория с уверенностью, иногда — отказ. */
export function genAnswer(rng) {
  if (!rng.chance(0.85)) return { ok: false, reason: rng.pick(["timeout", "breaker_open", "x".repeat(60)]) };
  return { ok: true, category: rng.pick(ANSWERS), confidence: rng.int(0, 100) / 100, ms: rng.int(0, 900), cached: rng.chance(0.2) };
}

/** Настройки модератора. */
export function genModeratorOptions(rng) {
  return {
    policy: genPolicy(rng),
    classifier: rng.chance(0.5),
    protectedNames: [...NAMES],
    banwords: rng.chance(0.5) ? [...BANWORDS] : [],
    params: {
      ttsDelayMs: rng.pick([20_000, 5000, 0]),
      holdTtlMs: rng.pick([300_000, 30_000]),
      maxPending: rng.pick([200, 5, 2]),
      journalSize: rng.pick([500, 7]),
      donorTextsPerMin: rng.pick([3, 50]),
      strikesToBlock: rng.pick([3, 0, 6]),
      maxLen: rng.pick([200, 40]),
      onError: rng.pick(["hold", "hold", "drop_text"]),
    },
    blocked: rng.chance(0.3) ? [{ key: "спамер", name: "СПАМЕР", at: 5, by: "moderator", reason: null }] : [],
  };
}

/** Случайный сценарий: тексты, ответы классификатора, время, кнопки модератора. */
export function genModeratorTrace(rng, texts, length = 80) {
  const options = genModeratorOptions(rng);
  const ids = Array.from({ length: 24 }, (_, i) => `webhook:${i}`);
  const raid = rng.pick(texts);
  const op = () => {
    const id = rng.pick(ids);
    const donor = rng.pick(DONORS);
    const k = rng.int(0, 21);
    if (k < 9) return { op: "submit", id, text: rng.chance(0.15) ? raid : rng.chance(0.03) ? "  " : rng.pick(texts), donor, source: rng.pick(["webhook", "boosty", null]), meta: { n: rng.int(0, 99) } };
    if (k < 12) return { op: "wait", ms: rng.pick([1, 900, 5000, 20_000, 61_000]) };
    if (k < 14) return { op: "tick" };
    if (k < 17) return { op: "answer", a: genAnswer(rng), n: rng.int(0, 2) };
    if (k === 17) return { op: rng.pick(["approve", "remove"]), id };
    if (k === 18) return rng.chance(0.5) ? { op: "block", id, reason: null } : { op: "block", donor: donor ?? "", reason: rng.pick([null, "грубит"]) };
    if (k === 19) return rng.chance(0.5) ? { op: "unblock", donor: donor ?? "" } : { op: "unblock", key: rng.pick(["спамер", "вася", "нет такого"]) };
    if (k === 20) return rng.chance(0.5) ? { op: "name", donor: donor ?? "" } : { op: "inline", text: rng.pick(texts), checked: rng.chance(0.5) };
    return rng.chance(0.3) ? { op: "note", id, donor, source: "webhook" } : { op: "state" };
  };
  return { options, now: 1_700_000_000_000, ops: [...Array.from({ length }, op), { op: "state" }] };
}

/** Сценарий на Moderator из modules/moderation. */
export async function runModeratorJs({ options, now, ops }) {
  let t = now;
  let ev = [];
  const asked = [];
  const classifier = {
    enabled: true,
    classify: (text) => {
      ev.push({ t: "classify", text });
      return new Promise((done) => asked.push(done));
    },
  };
  const m = new Moderator({
    ...options,
    policy: { ...options.policy, overrides: parseOverrides(options.policy.overrides) },
    classifier: options.classifier ? classifier : null,
    now: () => t,
    onEvent: (e) => ev.push(e),
    onJournal: (e) => ev.push({ t: "journal", e }),
    onBlocklist: (list) => ev.push({ t: "blocklist", list }),
  });
  const run = {
    wait: (o) => void (t += o.ms),
    submit: (o) => m.submit(o),
    tick: () => m.tick(),
    answer: async (o) => {
      const [resolveIt] = asked.splice(o.n, 1);
      resolveIt?.(o.a);
      await new Promise((r) => setImmediate(r));
    },
    approve: (o) => m.approve(o.id, "moderator"),
    remove: (o) => m.remove(o.id, "operator"),
    block: (o) => m.block({ id: o.id ?? null, donor: o.donor ?? null, by: "moderator", reason: o.reason }),
    unblock: (o) => m.unblock({ key: o.key ?? null, donor: o.donor ?? null, by: "moderator" }),
    name: (o) => m.name(o.donor),
    inline: (o) => m.inline(o.text, 90, { checked: o.checked }),
    note: (o) => void m.note({ id: o.id, donor: o.donor, source: o.source, reason: "duplicate" }),
    state: () => ({ queue: m.queue(), status: m.status(), journal: m.journalTail(20), blocklist: m.blocklist() }),
  };
  const out = [];
  for (const o of ops) {
    const r = await run[o.op](o);
    // копия на момент события: модератор дальше меняет те же объекты
    out.push(JSON.parse(JSON.stringify({ r: r ?? null, ev })));
    ev = [];
  }
  return out;
}
