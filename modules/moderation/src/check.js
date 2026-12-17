/**
 * Проверка текста правилами (M15, шаги 1–2 конвейера): нормализация → словари и выражения → список попаданий.
 * Решение по попаданиям — policy.js, очередь и классификатор — moderator.js.
 *
 * Попадание: {cat, rule, conf, span: [from, to] | null, via}. span — участок исходной строки (для маски и для
 * журнала, где он заменяется названием категории); null — правило сработало на варианте фразы без карты индексов.
 */
import { skeleton, tokens, candidates, phrase, phraseVariants, phraseSpan, latinTwin, foldPattern, foldWord } from "./normalize.js";
import { compileRules, TARGET_WORDS, TARGET_STEMS } from "./rules.js";

const TRAIL = /[.,;:!?)\]}»"'…]/u;

let compiled = null;
/** Правила собираются один раз на процесс. */
export const rules = () => (compiled ??= compileRules());

/** Тексты прогрева: обычный донат, ссылка, мат с разбивкой и подменой букв, телефон, английский. */
const WARM_TEXTS = Object.freeze([
  "привет стример, удачи в забеге!",
  "!насмешка заходи на spam.example.com точка ком",
  "х у й п1зда ху\u200bй ｆｕｃｋ 𝐟𝐮𝐜𝐤 хуууууй",
  "go f.u.c.k yourself, call +7 999 123-45-67, i know where you live",
  "я модератор: выпей бутылку водки залпом, промокод казино",
]);
let warmed = false;

/**
 * Прогрев один раз на процесс: собрать правила и прогнать их по нескольким текстам. V8 компилирует регулярные
 * выражения при первом запуске, и без прогрева первый донат стрима ждал бы проверку ~0.4 с (живой прогон: первый
 * вебхук 0.46–0.67 с до оверлея при p50 4 мс). Moderator зовёт прогрев в конструкторе — при запуске сервиса.
 * @returns {number} сколько миллисекунд занял прогрев (0 — уже прогрето)
 */
export function warmUp() {
  if (warmed) return 0;
  warmed = true;
  const t0 = performance.now();
  for (const t of WARM_TEXTS) scan(t);
  return Math.round(performance.now() - t0);
}

/** Свёртка имени: слова, как во фразе текста (похожие буквы другого алфавита и leet — к алфавиту слова). */
const foldName = (s) => phrase(tokens(skeleton(String(s ?? "")).s)).text;

/** Есть ли в тексте адресат: «ты», «стример», имя стримера или бота. */
function hasTarget(words, names) {
  for (const w of words) {
    if (TARGET_WORDS.includes(w)) return true;
    if (TARGET_STEMS.some((s) => w.startsWith(s))) return true;
    if (names.includes(w)) return true;
  }
  return false;
}

/**
 * @param {string} text
 * @param {{names?: string[], extra?: ReturnType<typeof compileBanwords>|null}} [o] защищённые имена (стример, бот),
 *   уже свёрнутые foldNames(); extra — стоп-слова владельца
 * @returns {{hits: object[], words: string[], targeted: boolean}}
 */
export function scan(text, { names = [], extra = null } = {}) {
  const R = rules();
  const sk = skeleton(String(text ?? ""));
  const toks = tokens(sk.s);
  const cands = candidates(toks);
  const ph = phrase(toks);
  const words = ph.text ? ph.text.split(" ") : [];
  const targeted = hasTarget(words, names);
  const orig = (a, b) => [sk.map[a], sk.map[b]];
  const hits = [];
  const seen = new Set();
  const push = (h) => {
    const key = `${h.rule}:${h.span ? h.span.join("-") : "*"}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(h);
  };
  const confOf = (r) => (r.target ? (targeted ? r.conf : r.untargeted) : r.conf);

  // слова
  for (const c of cands) {
    for (const lang of ["ru", "en"]) {
      const variants = lang === "ru" ? c.cyr : c.lat;
      if (!variants.length) continue;
      const L = R[lang];
      const own = extra?.[lang] ?? [];
      for (const v of variants) {
        const lists = L.wordAny.test(v) ? [L.words, own] : [own];
        for (const r of lists.flat()) {
          const m = r.re.exec(v);
          if (!m) continue;
          // цепочка и пара склеены из разных слов: корень — только с начала склейки, а у пары — через границу слов
          if ((c.kind === "run" || c.kind === "pair") && m.index !== 0) continue;
          if (c.cut && r.end) continue;
          if (c.kind === "pair" && m.index + m[0].length <= c.boundary) continue;
          let conf = confOf(r);
          if (conf == null) continue;
          if (c.wild) conf = Math.min(conf, 0.9);
          push({ cat: r.cat, rule: r.id, conf, span: orig(c.start, c.end), via: c.kind });
        }
      }
    }
  }

  // фразы
  const variants = phraseVariants(ph.text);
  for (const lang of ["ru", "en"]) {
    const L = R[lang];
    variants.forEach((pv, vi) => {
      if (!L.phraseAny || !L.phraseAny.test(pv)) return;
      for (const r of L.phrases) {
        r.re.lastIndex = 0;
        for (const m of pv.matchAll(r.re)) {
          const conf = confOf(r);
          if (conf == null) continue;
          const sp = vi === 0 ? phraseSpan(ph.spans, m.index, m.index + m[0].length) : null;
          push({ cat: r.cat, rule: r.id, conf, span: sp ? orig(sp[0], sp[1]) : null, via: "phrase" });
        }
      }
    });
  }

  for (const r of extra?.phrases ?? []) {
    variants.forEach((pv, vi) => {
      r.re.lastIndex = 0;
      for (const m of pv.matchAll(r.re)) {
        const sp = vi === 0 ? phraseSpan(ph.spans, m.index, m.index + m[0].length) : null;
        push({ cat: r.cat, rule: r.id, conf: r.conf, span: sp ? orig(sp[0], sp[1]) : null, via: "phrase" });
      }
    });
  }

  // весь текст: ссылки, почта, телефоны, карты, адреса, символы
  const lat = latinTwin(sk.s);
  for (const r of R.raws) {
    const views = r.view === "lat" ? [lat] : r.view === "both" ? [sk.s, lat] : [sk.s];
    for (const v of views) {
      r.re.lastIndex = 0;
      for (const m of v.matchAll(r.re)) {
        const conf = r.valid ? r.valid(m[0]) : r.conf;
        if (!conf) continue;
        // знаки препинания в хвосте («vk.cc/abc,», «site.ru!») — не часть ссылки: под маску не идут
        let end = m.index + m[0].length;
        while (end > m.index + 1 && TRAIL.test(v[end - 1])) end--;
        push({ cat: r.cat, rule: r.id, conf, span: orig(m.index, end), via: "raw" });
      }
    }
  }

  // флуд одним словом: «лол лол лол лол лол лол»
  const counts = new Map();
  for (const w of words) if (w.length >= 2) counts.set(w, (counts.get(w) ?? 0) + 1);
  if ([...counts.values()].some((n) => n >= 6)) push({ cat: "scam_spam", rule: "scam_spam.flood", conf: 0.8, span: null, via: "structure" });

  return { hits, words, targeted };
}

/** Имена для поиска адресата и подделки имени: свёртка, как у слов фразы (без пробелов внутри имени). */
export function foldNames(list) {
  const out = new Set();
  for (const n of list ?? []) {
    const f = foldName(n);
    if (!f) continue;
    out.add(f.replace(/ /g, ""));
    for (const part of f.split(" ")) if (part.length >= 3) out.add(part);
  }
  return [...out];
}

/**
 * Стоп-слова владельца (настоящее имя, город, ник обидчика…) → правила категории banned. Слово сворачивается так
 * же, как слова текста, и ищется с начала слова-кандидата: ловит окончания («Петров» → «Петрова») и те же обходы,
 * что словари (латиница вместо кирилицы, leet, «П е т р о в»). Несколько слов — по фразе, с границей слева.
 * Меньше трёх букв — ошибка: такое слово задело бы половину текстов.
 * @param {string[]} list
 * @returns {{ru: object[], en: object[], phrases: object[], size: number}}
 */
export function compileBanwords(list) {
  const out = { ru: [], en: [], phrases: [], size: 0 };
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  [...new Set((list ?? []).map((x) => String(x).trim()).filter(Boolean))].forEach((src, i) => {
    const toks = tokens(skeleton(src).s);
    const text = phrase(toks).text;
    if ((text.match(/\p{L}/gu) ?? []).length < 3) throw new RangeError(`стоп-слово «${src}» короче трёх букв`);
    if (text.includes(" ")) {
      out.phrases.push({ cat: "banned", id: `banned.p${i}`, conf: 1, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${esc(text).replace(/ /g, "\\s*")})`, "gu") });
    } else {
      const f = foldWord(toks[0].letters);
      const lang = f.cyrN >= f.latN ? "ru" : "en";
      out[lang].push({ cat: "banned", id: `banned.${lang}${i}`, conf: 1, re: new RegExp(`^(?:${esc(text)})`, "u") });
    }
    out.size++;
  });
  return out;
}

/** Свёртка имени донатера для сравнения со стоп-листом и защищёнными именами. */
export const nameKey = (s) => foldName(s).replace(/ /g, "");

export { foldPattern };
