//! Нормализация текста зрителя для фильтра (порт `modules/moderation/src/normalize.js`; таблицы — общие).
//!
//! Из строки получаются три вида.
//! - Сырой вид ([`skeleton`]): нижний регистр, NFKD без диакритики, без невидимых символов; карта ведёт обратно в
//!   исходную строку: по ней вырезаются ссылки и маскируются слова.
//! - Слова-кандидаты ([`candidates`]): слово без знаков внутри («х.у.й»), его части, цепочки одиночных букв
//!   («х у й»), пары коротких слов («fu ck»); каждый свёрнут в кириллицу или латиницу, с вариантами.
//! - Фраза ([`phrase`]): основная свёртка слов через пробел — для правил из нескольких слов.
//!
//! Слова собираются только из символов до U+FFFF: в JS единица разбора — UTF-16, и буквы выше U+FFFF, которых NFKD не
//! разложил, там не буквы. Оба фильтра обязаны видеть одно и то же.

use crate::rules::rules;
use crate::uni;
use indexmap::IndexSet;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

/// Больше вариантов свёртки у одного слова не перебирается.
pub const MAX_VARIANTS: usize = 8;
/// Самый длинный хвост цепочки одиночных букв, который проверяется словарём.
pub const MAX_RUN: usize = 24;
const MAX_WILD: usize = 2;
/// Место скрытой буквы в развёрнутом слове.
pub const WILD: char = '*';

/// Удаляются целиком и не разделяют слово: форматирующие и комбинирующие символы, «пустые» буквы-заполнители.
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{180e}' | '\u{2800}'
    ) || uni::is_format(c)
        || uni::is_mark(c)
}

/// Свёртка одного символа без таблицы.
fn fold_slow(c: char) -> String {
    let homo = &rules().fold.homo;
    if let Some(s) = homo.get(&c) {
        return s.clone();
    }
    let lower = c.nfkd().collect::<String>().to_lowercase();
    let folded: String = lower.nfkd().filter(|c| !uni::is_mark(*c)).collect();
    let mut chars = folded.chars();
    match (chars.next(), chars.next()) {
        (Some(one), None) => homo.get(&one).cloned().unwrap_or(folded),
        _ => folded,
    }
}

/// Свёртка U+0080…U+07FF заранее: почти весь текст чата — отсюда.
static FOLDED: LazyLock<Vec<String>> = LazyLock::new(|| {
    (0x80..0x800)
        .map(|c| char::from_u32(c).map(fold_slow).unwrap_or_default())
        .collect()
});

/// Сырой вид строки.
#[derive(Debug, Clone)]
pub struct Skeleton {
    pub chars: Vec<char>,
    /// `map[i]` — байт исходной строки, с которого начался символ `i`; последний — длина строки.
    pub map: Vec<usize>,
}

impl Skeleton {
    /// Участок исходной строки (в байтах) для участка сырого вида.
    pub fn span(&self, (from, to): (usize, usize)) -> (usize, usize) {
        (self.map[from], self.map[to])
    }
}

pub fn skeleton(text: &str) -> Skeleton {
    let mut chars: Vec<char> = Vec::with_capacity(text.len());
    let mut map = Vec::with_capacity(text.len() + 1);
    let mut push = |c: char, at: usize| {
        // пробелы подряд — одним: выражения с двумя `\s*` рядом иначе перебирают их квадратично
        if !uni::is_space(c) || !chars.last().is_some_and(|p| uni::is_space(*p)) {
            chars.push(c);
            map.push(at);
        }
    };
    for (at, c) in text.char_indices() {
        if c.is_ascii() {
            push(c.to_ascii_lowercase(), at);
            continue;
        }
        if is_invisible(c) {
            continue;
        }
        let slow;
        let folded = match FOLDED.get(c as usize - 0x80) {
            Some(s) => s,
            None => {
                slow = fold_slow(c);
                &slow
            }
        };
        folded.chars().for_each(|f| push(f, at));
    }
    map.push(text.len());
    Skeleton { chars, map }
}

// ------------------------------------------------------------------------------------------------ свёртка слова

/// Свёртка слова в кириллицу и/или латиницу.
#[derive(Debug, Clone, Default)]
pub struct Folded {
    /// Варианты: `[кириллица, латиница]`.
    pub variants: [Vec<Vec<char>>; 2],
    pub cyr: usize,
    pub lat: usize,
    pub wild: bool,
    pub primary: Vec<char>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Script {
    Cyrillic,
    Latin,
}

enum Alts<'a> {
    One(char),
    Many(&'a [String]),
}

fn alts(c: char, to: Script) -> Alts<'static> {
    let t = &rules().fold;
    if t.wild.contains(&c) {
        return Alts::One(WILD);
    }
    let table = match (to, uni::is_cyrillic(c), uni::is_latin(c)) {
        (Script::Cyrillic, true, _) => return Alts::One(t.native.get(&c).copied().unwrap_or(c)),
        (Script::Latin, _, true) => return Alts::One(c),
        (Script::Cyrillic, _, true) => &t.l2c,
        (Script::Latin, true, _) => &t.c2l,
        (Script::Cyrillic, ..) => &t.leet_c,
        (Script::Latin, ..) => &t.leet_l,
    };
    table.get(&c).map_or(Alts::One(c), |list| Alts::Many(list))
}

/// Произведение вариантов по символам; первый — из первых альтернатив, всего не больше `max`.
fn expand(word: &[char], to: Script, max: usize) -> Vec<Vec<char>> {
    let mut out = vec![Vec::with_capacity(word.len() + 2)];
    for &c in word {
        match alts(c, to) {
            Alts::One(x) => out.iter_mut().for_each(|p| p.push(x)),
            Alts::Many([one]) => out.iter_mut().for_each(|p| p.extend(one.chars())),
            Alts::Many(list) => {
                out = out
                    .iter()
                    .flat_map(|p| {
                        list.iter()
                            .map(move |x| p.iter().copied().chain(x.chars()).collect())
                    })
                    .take(max)
                    .collect();
            }
        }
    }
    out
}

/// Повторы одного символа от `min` подряд → `keep` штук: `v.replace(/([^*])\1{min-1,}/gu, …)`. Подстановочные знаки
/// не склеиваются.
fn squeeze(v: &[char], min: usize, keep: usize) -> Vec<char> {
    let mut out = Vec::with_capacity(v.len());
    for run in v.chunk_by(|a, b| a == b && *a != WILD) {
        out.extend_from_slice(&run[..if run.len() >= min { keep } else { run.len() }]);
    }
    out
}

/// Формы слова с подстановочными знаками: как есть и без каждого из них — знак мог повторять соседнюю букву
/// («х**й» — «хууй»). Нет форм, если букв мало, чтобы угадать слово.
fn wild_forms(v: Vec<char>) -> Vec<Vec<char>> {
    let stars: Vec<usize> = (0..v.len()).filter(|i| v[*i] == WILD).collect();
    let real = v.len() - stars.len();
    if stars.is_empty() {
        return vec![v];
    }
    if stars.len() > MAX_WILD || real < 2 || real < stars.len() || v.len() > 16 {
        return Vec::new();
    }
    let without = |drop: &[usize]| {
        let kept = v.iter().enumerate().filter(|(i, _)| !drop.contains(i));
        kept.map(|(_, c)| *c).collect::<Vec<char>>()
    };
    let mut out: Vec<Vec<char>> = std::iter::once(without(&[]))
        .chain(stars.iter().map(|i| without(&[*i])))
        .collect();
    if stars.len() > 1 {
        out.push(without(&stars));
    }
    out
}

/// Выражение словарного правила → то же для вариантов с «*»: знак годится вместо любой буквы (`wildSource` в JS).
pub fn wild_source(src: &str) -> String {
    let mut out = String::with_capacity(src.len() * 2);
    let mut rest = src;
    while let Some(c) = rest.chars().next() {
        let through = |close: char| rest.find(close).map_or(rest.len(), |i| i + 1);
        let (len, letter) = match c {
            _ if rest.starts_with(r"\p{L}") => (5, true),
            '\\' => (
                1 + rest[1..].chars().next().map_or(0, char::len_utf8),
                false,
            ),
            '{' => (through('}'), false),
            '[' => (through(']'), false),
            _ => (c.len_utf8(), uni::is_letter(c)),
        };
        let (atom, tail) = rest.split_at(len);
        match (c, letter) {
            ('[', _) => out.extend([&atom[..len - 1], "*]"]),
            (_, true) => out.extend(["[", atom, "*]"]),
            _ => out.push_str(atom),
        }
        rest = tail;
    }
    out
}

fn variants(word: &[char], to: Script) -> Vec<Vec<char>> {
    let mut set = IndexSet::new();
    for w in expand(word, to, MAX_VARIANTS)
        .into_iter()
        .flat_map(wild_forms)
    {
        let collapsed = [squeeze(&w, 3, 2), squeeze(&w, 3, 1), squeeze(&w, 2, 1)];
        for x in std::iter::once(w).chain(collapsed) {
            if !x.is_empty() {
                set.insert(x);
            }
        }
    }
    set.into_iter().collect()
}

/// Свёртка слова (только буквы, цифры, leet): по большинству букв, при равенстве — в оба алфавита.
pub fn fold_word(word: &[char]) -> Folded {
    let mut out = Folded {
        primary: word.to_vec(),
        ..Folded::default()
    };
    for &c in word {
        if uni::is_cyrillic(c) {
            out.cyr += 1;
        } else if uni::is_latin(c) {
            out.lat += 1;
        } else if rules().fold.wild.contains(&c) {
            out.wild = true;
        }
    }
    if out.cyr + out.lat == 0 {
        return out;
    }
    if out.cyr >= out.lat {
        out.variants[0] = variants(word, Script::Cyrillic);
    }
    if out.lat >= out.cyr {
        out.variants[1] = variants(word, Script::Latin);
    }
    out.primary = primary(word, out.cyr >= out.lat);
    out
}

fn primary(word: &[char], cyrillic: bool) -> Vec<char> {
    let to = if cyrillic {
        Script::Cyrillic
    } else {
        Script::Latin
    };
    expand(word, to, 1).swap_remove(0)
}

/// Основная свёртка слова (то же, что `fold_word(word).primary`, без вариантов).
fn fold_primary(word: &[char]) -> Vec<char> {
    let cyr = word.iter().filter(|c| uni::is_cyrillic(**c)).count();
    let lat = word
        .iter()
        .filter(|c| !uni::is_cyrillic(**c) && uni::is_latin(**c))
        .count();
    if cyr + lat == 0 {
        return word.to_vec();
    }
    primary(word, cyr >= lat)
}

// ------------------------------------------------------------------------------------------------ слова и фраза

/// Слово сырого вида: участок без пробелов.
#[derive(Debug, Clone)]
pub struct Token {
    /// Все буквы слова без знаков внутри.
    pub letters: Vec<char>,
    /// Части между знаками препинания, `[начало, конец)` в сыром виде.
    pub parts: Vec<(usize, usize)>,
}

impl Token {
    /// От первой до последней буквы: знаки по краям («й,», «abc!!!») под маску не попадают.
    fn span(&self) -> (usize, usize) {
        (self.parts[0].0, self.parts[self.parts.len() - 1].1)
    }
}

fn is_unit(c: char) -> bool {
    c <= '\u{ffff}' && (uni::is_letter(c) || uni::is_number(c) || rules().fold.leet.contains(&c))
}

pub fn tokens(s: &[char]) -> Vec<Token> {
    let edge = &rules().fold.edge;
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        while i < s.len() && uni::is_space(s[i]) {
            i += 1;
        }
        if i >= s.len() {
            return out;
        }
        let mut parts = Vec::new();
        while i < s.len() && !uni::is_space(s[i]) {
            if !is_unit(s[i]) {
                i += 1;
                continue;
            }
            let mut a = i;
            while i < s.len() && !uni::is_space(s[i]) && is_unit(s[i]) {
                i += 1;
            }
            let mut b = i;
            // «!», «|», «(» и «+» с краю части — скорее знак препинания или команда, чем буква («сука!», «!насмешка»)
            while b - 1 > a && edge.contains(&s[b - 1]) {
                b -= 1;
            }
            while a + 1 < b && edge.contains(&s[a]) {
                a += 1;
            }
            parts.push((a, b));
        }
        let letters = parts.iter().flat_map(|&(a, b)| &s[a..b]).copied().collect();
        out.push(Token { letters, parts });
    }
}

/// Откуда взялся кандидат.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Слово целиком.
    Token,
    /// Часть между знаками.
    Part,
    /// Хвост цепочки одиночных букв («х у й»).
    Run,
    /// Два коротких слова подряд («fu ck»).
    Pair,
}

impl Kind {
    pub const fn id(self) -> &'static str {
        match self {
            Kind::Token => "token",
            Kind::Part => "part",
            Kind::Run => "run",
            Kind::Pair => "pair",
        }
    }
}

/// Кандидат для словарных правил.
#[derive(Debug, Clone)]
pub struct Candidate {
    pub kind: Kind,
    /// Участок сырого вида.
    pub span: (usize, usize),
    /// Где кончается первое слово пары.
    pub boundary: usize,
    /// Цепочка обрезана: правила «корень закрывает слово» не для неё.
    pub cut: bool,
    pub fold: Rc<Folded>,
}

/// Границы цепочек из двух и больше одиночных букв, что начинаются со слова `i`: конец цепочки.
fn single_run(toks: &[Token], i: usize) -> usize {
    i + toks[i..]
        .iter()
        .take_while(|t| t.letters.len() == 1)
        .count()
}

pub fn candidates(s: &[char], toks: &[Token]) -> Vec<Candidate> {
    let mut out = Vec::new();
    // у длинной цепочки «1 и 1 и …» сотни кандидатов, но разных строк среди них — единицы
    let mut folds: HashMap<Vec<char>, Rc<Folded>> = HashMap::new();
    let mut add = |kind, word: &[char], span, boundary, cut| {
        let known = folds.get(word).cloned();
        let fold = known.unwrap_or_else(|| {
            let fold = Rc::new(fold_word(word));
            folds.insert(word.to_vec(), fold.clone());
            fold
        });
        if fold.cyr + fold.lat > 0 {
            out.push(Candidate {
                kind,
                span,
                boundary,
                cut,
                fold,
            });
        }
    };
    for t in toks.iter().filter(|t| !t.letters.is_empty()) {
        add(Kind::Token, &t.letters, t.span(), 0, false);
        if t.parts.len() > 1 {
            for &(a, b) in t.parts.iter().filter(|(a, b)| b - a >= 2) {
                add(Kind::Part, &s[a..b], (a, b), 0, false);
            }
        }
    }
    // цепочки одиночных знаков: «х у й», «n i g g e r», «c у к а»
    let mut i = 0;
    while i < toks.len() {
        let j = single_run(toks, i);
        for k in i..j.saturating_sub(1) {
            // хвост цепочки — не длиннее MAX_RUN букв: корни словарей короче, а длинная цепочка иначе даёт квадрат
            let e = j.min(k + MAX_RUN);
            let word: Vec<char> = toks[k..e].iter().map(|t| t.letters[0]).collect();
            add(
                Kind::Run,
                &word,
                (toks[k].span().0, toks[e - 1].span().1),
                0,
                e < j,
            );
        }
        i = j.max(i + 1);
    }
    // пары коротких слов: «fu ck», «ху й», «бля дь»
    for pair in toks.windows(2) {
        let (a, b) = (&pair[0].letters, &pair[1].letters);
        let (long, short) = (a.len().max(b.len()), a.len().min(b.len()));
        // два одиночных знака — это уже цепочка
        if short == 0 || long > 4 || short > 2 || long == 1 {
            continue;
        }
        let word: Vec<char> = a.iter().chain(b).copied().collect();
        add(
            Kind::Pair,
            &word,
            (pair[0].span().0, pair[1].span().1),
            a.len(),
            false,
        );
    }
    out
}

/// Место слова: во фразе и в сыром виде.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordSpan {
    pub from: usize,
    pub to: usize,
    pub start: usize,
    pub end: usize,
}

/// Фраза: основная свёртка слов через пробел; цепочки одиночных букв склеены, слова без букв (числа) — как есть.
#[derive(Debug, Clone, Default)]
pub struct Phrase {
    pub text: Vec<char>,
    pub spans: Vec<WordSpan>,
}

impl Phrase {
    /// Участок фразы → участок сырого вида (по словам, которых он касается).
    pub fn span(&self, (from, to): (usize, usize)) -> Option<(usize, usize)> {
        let mut touched = self.spans.iter().filter(|s| s.to > from && s.from < to);
        let first = touched.next()?;
        Some((first.start, touched.next_back().unwrap_or(first).end))
    }

    pub fn words(&self) -> impl Iterator<Item = String> + '_ {
        self.spans
            .iter()
            .map(|s| self.text[s.from..s.to].iter().collect())
    }
}

pub fn phrase(toks: &[Token]) -> Phrase {
    let mut out = Phrase::default();
    let mut add = |word: &[char], (start, end): (usize, usize)| {
        if !out.spans.is_empty() {
            out.text.push(' ');
        }
        let from = out.text.len();
        out.text.extend(fold_primary(word));
        out.spans.push(WordSpan {
            from,
            to: out.text.len(),
            start,
            end,
        });
    };
    let mut i = 0;
    while i < toks.len() {
        let j = single_run(toks, i);
        if j - i >= 2 {
            let word: Vec<char> = toks[i..j].iter().map(|t| t.letters[0]).collect();
            add(&word, (toks[i].span().0, toks[j - 1].span().1));
            i = j;
            continue;
        }
        if !toks[i].letters.is_empty() {
            add(&toks[i].letters, toks[i].span());
        }
        i += 1;
    }
    out
}

/// Варианты фразы со схлопнутыми повторами (для «убеееей себяяя»).
pub fn phrase_variants(text: &[char]) -> Vec<Vec<char>> {
    IndexSet::<Vec<char>>::from_iter([text.to_vec(), squeeze(text, 3, 1), squeeze(text, 2, 1)])
        .into_iter()
        .collect()
}

/// Латинский двойник той же длины: кириллица, похожая на латиницу, → латиница («vк.cс» → «vk.cc»).
pub fn latin_twin(s: &[char]) -> Vec<char> {
    let t = &rules().fold;
    s.iter()
        .map(|&c| {
            if !uni::is_cyrillic(c) {
                return c;
            }
            let native = t.native.get(&c).copied().unwrap_or(c);
            let mut twin = t
                .c2l
                .get(&native)
                .map_or("", |list| list[0].as_str())
                .chars();
            match (twin.next(), twin.next()) {
                (Some(one), None) => one,
                _ => c,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sk(s: &str) -> String {
        skeleton(s).chars.iter().collect()
    }

    fn folded(word: &str) -> [Vec<String>; 2] {
        let word: Vec<char> = word.chars().collect();
        fold_word(&word)
            .variants
            .map(|v| v.iter().map(|x| x.iter().collect()).collect())
    }

    #[test]
    fn skeleton_strips_styles_marks_and_invisible_characters() {
        assert_eq!(sk("Ёлка Ｆｕｌｌ 𝐟𝐮𝐧 ху\u{200b}й"), "елка full fun хуи");
        assert_eq!(sk("🇦🇧 ß Σ"), "ab ss o");
    }

    #[test]
    fn map_leads_back_to_the_original_bytes() {
        let text = "аё\u{301}ß!";
        let s = skeleton(text);
        assert_eq!(s.chars, ['а', 'е', 's', 's', '!']);
        assert_eq!(&text[s.span((1, 2)).0..s.span((1, 2)).1], "ё\u{301}");
        assert_eq!(&text[s.span((2, 4)).0..s.span((2, 4)).1], "ß");
        assert_eq!(s.span((0, 5)), (0, text.len()));
    }

    #[test]
    fn words_fold_to_the_alphabet_of_their_majority() {
        assert!(folded("п1зда")[0].contains(&"пизда".to_string()));
        assert!(folded("n1gger")[1].contains(&"nigger".to_string()));
        assert_eq!(folded("f*ck")[1], ["f*ck", "fck"]);
        assert_eq!(folded("х**и")[0], ["х**и", "х*и", "хи"]);
        assert!(
            folded("a***")[1].is_empty(),
            "по одной букве слово не угадать"
        );
        assert!(
            folded("хуууи")[0].contains(&"хуи".to_string()),
            "й свёрнута ещё в сыром виде"
        );
        assert_eq!(folded("12345"), [Vec::<String>::new(), Vec::new()]);
    }

    #[test]
    fn star_stands_for_any_letter_of_a_rule() {
        let cases = [
            (r"^(?:ху[йи]\p{L}*)$", r"^(?:[х*][у*][йи*][\p{L}*]*)$"),
            (r"1488|v2ray\.x{2,3}", r"1488|[v*]2[r*][a*][y*]\.[x*]{2,3}"),
        ];
        for (from, to) in cases {
            assert_eq!(wild_source(from), to);
        }
    }

    #[test]
    fn single_letters_glue_into_one_word_of_the_phrase() {
        let s = skeleton("ну х у й, 12 раз").chars;
        let p = phrase(&tokens(&s));
        assert_eq!(p.text.iter().collect::<String>(), "ну хуи 12 раз");
        assert_eq!(p.span((3, 6)), Some((3, 8)));
        assert_eq!(p.span((6, 7)), None, "пробел между словами — ничьё место");
    }
}
