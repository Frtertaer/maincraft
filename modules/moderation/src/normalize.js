/**
 * Нормализация текста зрителя для фильтра (M15, шаг 1 конвейера). Система B: чистые функции, без сети и LLM.
 *
 * Из строки получаются три вида.
 * - Сырой вид (skeleton): нижний регистр, NFKD без диакритики (ё → е, й → и, полноширинные, «математические» и
 *   обведённые буквы → обычные), без невидимых символов (нулевой ширины, направление письма, комбинирующие знаки),
 *   пробелы подряд — одним.
 *   Карта индексов ведёт обратно в исходную строку: по ней вырезаются ссылки и маскируются слова. На нём ищутся
 *   ссылки, почта, телефоны, карты.
 * - Слова-кандидаты: слово без знаков внутри («х.у.й» → «хуи»), его части между знаками, цепочки одиночных
 *   букв («х у й», «n i g g e r»), пары коротких слов («fu ck»). Каждый кандидат свёрнут в кириллицу или латиницу —
 *   по большинству букв (при равенстве в обе): похожие буквы и leet приводятся к одному виду («xуй» → «хуи»,
 *   «п1зда» → «пизда», «N1gger» → «nigger»), неоднозначные дают несколько вариантов (до MAX_VARIANTS). Плюс
 *   варианты со схлопнутыми повторами («хуууй» → «хуи», «niggggger» → «nigger»).
 * - Фраза: основная свёртка слов через пробел — для правил из нескольких слов («убей себя»).
 *
 * «*», «#», «%» внутри слова — подстановочный знак (самоцензура «f*ck», «п**да»), не больше двух на слово: в варианте
 * он остаётся «*», а правила для таких вариантов принимают его за любую букву (wildSource).
 *
 * Время — линейное от длины текста: проверка идёт на потоке событий сервиса, и донат не должен его останавливать.
 */

/** Удаляются целиком (не разделяют слово): форматирующие и комбинирующие символы, «пустые» буквы-заполнители. */
const INVISIBLE = /[\p{Cf}\p{M}\u115F\u1160\u3164\uFFA0\u180E\u2800]/u; // U+034F (соединитель графем) — уже в \p{M}
const CYR = /\p{Script=Cyrillic}/u;
const LAT = /\p{Script=Latin}/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;
const SPACE = /\s/u;
/** Знаки, которые внутри слова стоят вместо букв (leet) или вместо скрытой буквы. */
const LEET = new Set(["@", "$", "!", "|", "€", "+", "(", "*", "#", "%"]);
const WILD = new Set(["*", "#", "%"]);
/** Leet-знаки, которые с краю слова считаются пунктуацией. */
const EDGE = new Set(["!", "|", "(", "+"]);

export const MAX_VARIANTS = 8;
/** Самый длинный хвост цепочки одиночных букв, который проверяется словарём. */
export const MAX_RUN = 24;
const MAX_WILD = 2;

/** Похожие символы других алфавитов и стилей, которых NFKD не раскладывает. */
const HOMO = (() => {
  const m = {
    // греческие
    α: "a", β: "b", γ: "y", δ: "d", ε: "e", ζ: "z", η: "n", θ: "o", ι: "i", κ: "k", λ: "l", μ: "u", ν: "v", ξ: "e", ο: "o", π: "n", ρ: "p", σ: "o", ς: "c", τ: "t", υ: "u", φ: "f", χ: "x", ψ: "w", ω: "w",
    // латиница с «нестандартными» формами
    ı: "i", ȷ: "j", ł: "l", ø: "o", đ: "d", ħ: "h", ŧ: "t", ƀ: "b", ɑ: "a", ɡ: "g", ɩ: "i", ʏ: "y", ß: "ss", æ: "ae", œ: "oe", þ: "p", ð: "d", ŋ: "n", ſ: "s",
    // малые прописные
    ᴀ: "a", ʙ: "b", ᴄ: "c", ᴅ: "d", ᴇ: "e", ꜰ: "f", ɢ: "g", ʜ: "h", ɪ: "i", ᴊ: "j", ᴋ: "k", ʟ: "l", ᴍ: "m", ɴ: "n", ᴏ: "o", ᴘ: "p", ǫ: "q", ʀ: "r", ꜱ: "s", ᴛ: "t", ᴜ: "u", ᴠ: "v", ᴡ: "w", ᴢ: "z",
    // армянские и прочие двойники
    օ: "o", ս: "u", հ: "h", ց: "g",
    "×": "x", "∗": "*", "＊": "*", "•": ".", "·": ".", "․": ".", "‧": ".", "。": ".", "｡": ".",
  };
  // региональные индикаторы 🇦…🇿 и «негативные» буквы-эмодзи 🅰…🆉, 🅐…🅩 → a…z
  for (let i = 0; i < 26; i++) {
    const c = String.fromCharCode(97 + i);
    m[String.fromCodePoint(0x1f1e6 + i)] = c;
    m[String.fromCodePoint(0x1f170 + i)] = c;
    m[String.fromCodePoint(0x1f150 + i)] = c;
  }
  return m;
})();

const fold1Cache = new Map();
/** Один символ → свёрнутая строка (0…n символов). */
function fold1(ch) {
  let f = fold1Cache.get(ch);
  if (f !== undefined) return f;
  f = HOMO[ch] ?? ch.normalize("NFKD").toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
  if (f.length === 1 && HOMO[f]) f = HOMO[f];
  if (fold1Cache.size < 8192) fold1Cache.set(ch, f);
  return f;
}

/**
 * Сырой вид строки.
 * @param {string} text
 * @returns {{s: string, map: number[]}} map[i] — индекс в исходной строке, с которого начался символ i (плюс
 *   map[s.length] — длина исходной строки)
 */
export function skeleton(text) {
  const chars = [];
  const map = [];
  let i = 0;
  for (const ch of String(text ?? "")) {
    const at = i;
    i += ch.length;
    if (INVISIBLE.test(ch)) continue;
    for (const c of fold1(ch)) {
      if (SPACE.test(c) && chars.length && SPACE.test(chars.at(-1))) continue;
      chars.push(c);
      for (let k = 0; k < c.length; k++) map.push(at); // индексы — в единицах UTF-16, как у самой строки
    }
  }
  map.push(i);
  return { s: chars.join(""), map };
}

// --------------------------------------------------------------------------------------------- свёртка слова

/** Кириллица, которая выглядит или читается как другая кириллица (украинская, македонская и т. п.). */
const CYR_NATIVE = { і: "и", ї: "и", є: "е", ґ: "г", ј: "и", ѕ: "с", ԁ: "д", ӏ: "л", һ: "х", ԛ: "к", ԝ: "ш", ҳ: "х", ё: "е", й: "и" };
/** Латиница в кириллическом слове: сначала зрительный двойник, затем звук. */
const L2C = {
  a: ["а"], b: ["б", "в", "ь"], c: ["с"], d: ["д"], e: ["е"], f: ["ф"], g: ["г", "д"], h: ["н", "х"], i: ["и"], j: ["и"], k: ["к"], l: ["л"], m: ["м"], n: ["п", "н"], o: ["о"],
  p: ["р", "п"], q: ["к"], r: ["г", "р"], s: ["с"], t: ["т"], u: ["и", "у"], v: ["в"], w: ["ш"], x: ["х"], y: ["у"], z: ["з"],
};
/** Кириллица в латинском слове. */
const C2L = {
  а: ["a"], б: ["b"], в: ["b", "v"], г: ["r", "g"], д: ["d"], е: ["e"], ж: ["zh"], з: ["z"], и: ["u", "i"], к: ["k"], л: ["l"], м: ["m"], н: ["h", "n"], о: ["o"], п: ["n", "p"],
  р: ["p", "r"], с: ["c", "s"], т: ["t"], у: ["y", "u"], ф: ["f"], х: ["x", "h"], ц: ["c"], ч: ["ch"], ш: ["w", "sh"], щ: ["sh"], ъ: [""], ы: ["y"], ь: ["b", ""], э: ["e"], ю: ["yu"], я: ["ya", "r"],
  і: ["i"], ї: ["i"], є: ["e"], ј: ["j"], ѕ: ["s"], ԁ: ["d"], һ: ["h"], ԛ: ["q"], ԝ: ["w"],
};
const LEET_C = { 0: ["о"], 1: ["и", "л"], 3: ["з", "е"], 4: ["ч", "а"], 6: ["б"], 8: ["в"], "@": ["а"], $: ["с"], "!": ["и"], "|": ["и", "л"], "€": ["е"], "(": ["с"], "+": ["т"] };
const LEET_L = { 0: ["o"], 1: ["i", "l"], 2: ["z"], 3: ["e"], 4: ["a"], 5: ["s"], 6: ["g", "b"], 7: ["t"], 8: ["b"], 9: ["g"], "@": ["a"], $: ["s"], "!": ["i"], "|": ["i", "l"], "€": ["e"], "(": ["c"], "+": ["t"] };

/** Таблицы свёртки: их же берёт порт на Rust (scripts/gen-rust-rules.mjs). */
export const FOLD_TABLES = Object.freeze({ homo: HOMO, native: CYR_NATIVE, l2c: L2C, c2l: C2L, leetC: LEET_C, leetL: LEET_L, leet: [...LEET], wild: [...WILD], edge: [...EDGE] });

function altsCyr(c) {
  if (WILD.has(c)) return ["*"];
  if (CYR.test(c)) return [CYR_NATIVE[c] ?? c];
  if (LAT.test(c)) return L2C[c] ?? [c];
  return LEET_C[c] ?? [c];
}

function altsLat(c) {
  if (WILD.has(c)) return ["*"];
  if (LAT.test(c)) return [c];
  if (CYR.test(c)) return C2L[c] ?? [c];
  return LEET_L[c] ?? [c];
}

const letters = new Map();
/** Символ слова: какой он азбуки и во что сворачивается в каждой. Считается один раз на символ. */
function letter(c) {
  let k = letters.get(c);
  if (!k) {
    k = { isCyr: CYR.test(c), isLat: LAT.test(c), isWild: WILD.has(c), cyr: altsCyr(c), lat: altsLat(c) };
    if (letters.size < 8192) letters.set(c, k);
  }
  return k;
}

/**
 * Декартово произведение вариантов по символам; первый вариант — из первых альтернатив, всего не больше max.
 * @param {string} str
 * @param {"cyr"|"lat"} to в какую азбуку
 */
function expand(str, to, max = MAX_VARIANTS) {
  let out = [""];
  for (const c of str) {
    const a = letter(c)[to];
    if (a.length === 1) {
      for (let i = 0; i < out.length; i++) out[i] += a[0];
      continue;
    }
    const next = [];
    for (const p of out) for (const x of a) if (next.length < max) next.push(p + x);
    out = next;
  }
  return out;
}

/** Повторы одного символа от min подряд → keep штук. Подстановочные знаки не склеиваются. */
function squeeze(v, min, keep) {
  let out = "";
  let from = 0;
  for (let i = 0, j; i < v.length; i = j) {
    for (j = i + 1; j < v.length && v[j] === v[i]; j++);
    if (j - i < min || v[i] === "*") continue;
    out += v.slice(from, i + keep);
    from = j;
  }
  return from ? out + v.slice(from) : v;
}

/** Слово как есть, тройные буквы — двумя и одной, все повторы — одной. */
const collapse = (v) => [v, squeeze(v, 3, 2), squeeze(v, 3, 1), squeeze(v, 2, 1)];

/**
 * Формы слова с подстановочными знаками: как есть и без каждого из них — знак мог повторять соседнюю букву
 * («х**й» — «хууй»). Нет форм, если букв мало, чтобы угадать слово.
 */
function wildForms(v) {
  const n = (v.match(/\*/g) ?? []).length;
  if (!n) return [v];
  const real = v.length - n;
  if (n > MAX_WILD || real < 2 || real < n || v.length > 16) return [];
  const [a, b] = [v.indexOf("*"), v.lastIndexOf("*")];
  const without = (i, s = v) => s.slice(0, i) + s.slice(i + 1);
  return n === 1 ? [v, without(a)] : [v, without(a), without(b), without(a, without(b))];
}

/**
 * Выражение словарного правила → то же для вариантов с «*»: знак годится вместо любой буквы. В словарных правилах
 * есть только буквы, классы букв, `\p{L}`, группы и повторы — просмотров, обратных ссылок и `[^…]` нет.
 */
export const wildSource = (src) =>
  src.replace(/\\p\{L\}|\\.|\[([^\]]*)\]|\{[^}]*\}|\p{L}/gu, (m, set) => {
    if (set !== undefined) return `[${set}*]`;
    return m === "\\p{L}" || !/[\\{]/.test(m) ? `[${m}*]` : m;
  });

/**
 * Свёртка слова (только буквы, цифры, leet) в кириллицу и/или латиницу.
 * @returns {{cyr: string[], lat: string[], cyrN: number, latN: number, wild: boolean, primary: string}}
 */
export function foldWord(str) {
  let cyrN = 0;
  let latN = 0;
  let wild = false;
  for (const c of str) {
    const k = letter(c);
    if (k.isCyr) cyrN++;
    else if (k.isLat) latN++;
    else if (k.isWild) wild = true;
  }
  const out = { cyr: [], lat: [], cyrN, latN, wild, primary: str };
  if (cyrN + latN === 0) return out;
  const variants = (to) => {
    const set = new Set();
    for (const v of expand(str, to)) for (const w of wildForms(v)) for (const x of collapse(w)) if (x) set.add(x);
    return [...set];
  };
  if (cyrN >= latN) out.cyr = variants("cyr");
  if (latN >= cyrN) out.lat = variants("lat");
  out.primary = expand(str, cyrN >= latN ? "cyr" : "lat", 1)[0] ?? str;
  return out;
}

// --------------------------------------------------------------------------------------------- слова и фраза

const isUnit = (c) => LETTER.test(c) || DIGIT.test(c) || LEET.has(c);

/**
 * Слова сырого вида: участки без пробелов; внутри — части между знаками препинания.
 * @param {string} s сырой вид
 * @returns {{start: number, end: number, letters: string, parts: {str: string, start: number, end: number}[]}[]}
 */
export function tokens(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && SPACE.test(s[i])) i++;
    if (i >= s.length) break;
    const start = i;
    while (i < s.length && !SPACE.test(s[i])) i++;
    const end = i;
    const parts = [];
    let p = start;
    while (p < end) {
      while (p < end && !isUnit(s[p])) p++;
      if (p >= end) break;
      const ps = p;
      while (p < end && isUnit(s[p])) p++;
      // «!», «|», «(» и «+» с краю части — скорее знак препинания или команда, чем буква («сука!», «!насмешка»)
      let a = ps;
      let b = p;
      while (b - 1 > a && EDGE.has(s[b - 1])) b--;
      while (a + 1 < b && EDGE.has(s[a])) a++;
      parts.push({ str: s.slice(a, b), start: a, end: b });
    }
    out.push({ start, end, letters: parts.map((x) => x.str).join(""), parts });
  }
  return out;
}

/**
 * Кандидаты для словарных правил.
 * kind: token — слово целиком; part — часть между знаками; run — хвост цепочки одиночных букв («х у й»);
 * pair — два коротких слова подряд («fu ck»), boundary — где кончается первое.
 */
export function candidates(toks) {
  const out = [];
  const folds = new Map(); // у длинной цепочки «1 и 1 и …» сотни кандидатов, но разных строк среди них — единицы
  const add = (kind, str, start, end, boundary = 0, cut = false) => {
    let f = folds.get(str);
    if (!f) folds.set(str, (f = foldWord(str)));
    if (f.cyrN + f.latN === 0) return;
    out.push({ kind, str, start, end, boundary, cut, ...f });
  };
  // участок слова — от первой до последней буквы: знаки по краям («й,», «abc!!!») под маску не попадают
  const from = (t) => t.parts[0].start;
  const to = (t) => t.parts[t.parts.length - 1].end;
  for (const t of toks) {
    if (!t.letters) continue;
    add("token", t.letters, from(t), to(t));
    if (t.parts.length > 1) for (const p of t.parts) if (p.str.length >= 2) add("part", p.str, p.start, p.end);
  }
  // цепочки одиночных знаков: «х у й», «n i g g e r», «c у к а»
  let i = 0;
  while (i < toks.length) {
    if (toks[i].letters.length !== 1) {
      i++;
      continue;
    }
    let j = i;
    while (j < toks.length && toks[j].letters.length === 1) j++;
    if (j - i >= 2) {
      for (let k = i; k < j - 1; k++) {
        // хвост цепочки — не длиннее MAX_RUN букв: корни словарей короче, а длинная цепочка иначе даёт квадрат
        const e = Math.min(j, k + MAX_RUN);
        const str = toks
          .slice(k, e)
          .map((x) => x.letters)
          .join("");
        add("run", str, from(toks[k]), to(toks[e - 1]), 0, e < j); // обрезан — правила «корень закрывает слово» не для него
      }
    }
    i = j;
  }
  // пары коротких слов: «fu ck», «ху й», «бля дь»
  for (let k = 0; k + 1 < toks.length; k++) {
    const a = toks[k].letters;
    const b = toks[k + 1].letters;
    if (!a || !b || a.length > 4 || b.length > 4 || Math.min(a.length, b.length) > 2) continue;
    if (a.length === 1 && b.length === 1) continue; // это уже цепочка
    add("pair", a + b, from(toks[k]), to(toks[k + 1]), a.length);
  }
  return out;
}

/**
 * Фраза: основная свёртка слов через пробел; цепочки одиночных букв склеены. Слова без букв (числа) — как есть.
 * @returns {{text: string, spans: {from: number, to: number, start: number, end: number}[]}} spans: участок фразы
 *   [from, to) → участок сырого вида [start, end)
 */
export function phrase(toks) {
  const words = [];
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (t.letters.length === 1) {
      let j = i;
      while (j < toks.length && toks[j].letters.length === 1) j++;
      if (j - i >= 2) {
        const str = toks
          .slice(i, j)
          .map((x) => x.letters)
          .join("");
        words.push({ w: foldWord(str).primary, start: t.parts[0].start, end: toks[j - 1].parts.at(-1).end });
        i = j;
        continue;
      }
    }
    if (t.letters) words.push({ w: foldWord(t.letters).primary, start: t.parts[0].start, end: t.parts.at(-1).end });
    i++;
  }
  const spans = [];
  let text = "";
  for (const w of words) {
    if (text) text += " ";
    spans.push({ from: text.length, to: text.length + w.w.length, start: w.start, end: w.end });
    text += w.w;
  }
  return { text, spans };
}

/** Варианты фразы со схлопнутыми повторами (для «убеееей себяяя»). */
export function phraseVariants(text) {
  return [...new Set([text, squeeze(text, 3, 1), squeeze(text, 2, 1)])];
}

/** Участок фразы → участок сырого вида (по словам, которых он касается). */
export function phraseSpan(spans, from, to) {
  let start = null;
  let end = null;
  for (const s of spans) {
    if (s.to <= from || s.from >= to) continue;
    if (start === null) start = s.start;
    end = s.end;
  }
  return start === null ? null : [start, end];
}

/**
 * Латинский двойник сырого вида той же длины (кириллица, похожая на латиницу, → латиница; leet в адресах не
 * трогается): «vк.cс» → «vk.cc». Для поиска ссылок, написанных вперемешку.
 */
export function latinTwin(s) {
  let out = "";
  for (const c of s) {
    const a = CYR.test(c) ? C2L[CYR_NATIVE[c] ?? c] : null;
    out += a && a[0].length === 1 ? a[0] : c;
  }
  return out;
}

/** Свёртка строки-образца словаря: ё → е, й → и (как в сыром виде). */
export const foldPattern = (src) => src.replace(/ё/g, "е").replace(/й/g, "и").replace(/Ё/g, "Е").replace(/Й/g, "И");
