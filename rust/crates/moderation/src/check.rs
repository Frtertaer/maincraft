//! Проверка текста правилами: нормализация → словари и выражения → список попаданий (порт `check.js`).
//! Решение по попаданиям — policy.rs, очередь — moderator.rs.

use crate::category::Category;
use crate::jsre::{escape, Regex};
use crate::normalize::{
    candidates, fold_word, latin_twin, phrase, phrase_variants, skeleton, tokens, wild_source,
    Candidate, Kind, Phrase, Skeleton, WILD,
};
use crate::numerals::spoken_numbers;
use crate::render::Span;
use crate::rules::{rules, Confidence, Lang, NearRule, Valid, View, WordRule};
use crate::uni;
use indexmap::IndexSet;
use std::collections::{HashMap, HashSet};

/// Попадание правила.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub cat: Category,
    pub rule: String,
    pub conf: f64,
    /// Участок исходного текста (байты); None — правило сработало на варианте фразы без карты мест.
    pub span: Option<Span>,
    /// Что совпало: слово, фраза, вид текста.
    pub via: &'static str,
}

/// Итог проверки.
#[derive(Debug, Clone, Default)]
pub struct Scan {
    pub hits: Vec<Hit>,
    /// Слова фразы.
    pub words: Vec<String>,
    /// Есть адресат: «ты», «стример», имя стримера или бота.
    pub targeted: bool,
}

/// Сколько совпадений одной группы правила near берётся в перебор (флуд одним словом не раздувает его).
const NEAR_MAX: usize = 8;

/// Собрать правила заранее: иначе первый донат ждал бы их сборки.
pub fn warm_up() {
    scan("прогрев", &[], None);
}

// ------------------------------------------------------------------------------------------------ признаки в окне

/// Правило near на варианте фразы: по совпадению из каждой группы, без перекрытий, от первого до последнего — не
/// больше `window` слов. Возвращает участок фразы (для группы mark — только её место).
fn near_match(text: &[char], r: &NearRule) -> Option<(usize, usize)> {
    let mut lists: Vec<Vec<(usize, usize)>> = Vec::with_capacity(r.res.len());
    for re in &r.res {
        let found: Vec<_> = re
            .find_iter(text)
            .filter(|(a, b)| b > a)
            .take(NEAR_MAX)
            .collect();
        if found.is_empty() {
            return None;
        }
        lists.push(found);
    }
    // номер слова по смещению: слова фразы разделены одним пробелом
    let word_at = |off: usize| text[..off].iter().filter(|c| **c == ' ').count();
    let words: Vec<Vec<(usize, usize)>> = lists
        .iter()
        .map(|list| {
            list.iter()
                .map(|&(a, b)| (word_at(a), word_at(a.max(b - 1))))
                .collect()
        })
        .collect();
    let mut pick = Vec::with_capacity(lists.len());
    if !pick_one_each(&lists, &words, r, &mut pick) {
        return None;
    }
    let chosen = |k: usize| lists[k][pick[k]];
    if let Some(k) = r.mark {
        return Some(chosen(k));
    }
    let from = (0..lists.len()).map(|k| chosen(k).0).min()?;
    let to = (0..lists.len()).map(|k| chosen(k).1).max()?;
    Some((from, to))
}

fn pick_one_each(
    lists: &[Vec<(usize, usize)>],
    words: &[Vec<(usize, usize)>],
    r: &NearRule,
    pick: &mut Vec<usize>,
) -> bool {
    let g = pick.len();
    if g == lists.len() {
        let chosen = || words.iter().zip(pick.iter()).map(|(w, i)| w[*i]);
        let first = chosen().map(|w| w.0).min().unwrap_or(0);
        let last = chosen().map(|w| w.1).max().unwrap_or(0);
        return last - first <= r.window;
    }
    for (i, &(a, b)) in lists[g].iter().enumerate() {
        let mut before = lists.iter().zip(pick.iter()).map(|(list, i)| list[*i]);
        let out_of_order = r.ordered && g > 0 && a < lists[g - 1][pick[g - 1]].1;
        if out_of_order || before.any(|(c, d)| a < d && c < b) {
            continue;
        }
        pick.push(i);
        if pick_one_each(lists, words, r, pick) {
            return true;
        }
        pick.pop();
    }
    false
}

// ------------------------------------------------------------------------------------------------ проверка

/// Есть ли в тексте адресат.
fn has_target(words: &[String], names: &[String]) -> bool {
    let r = rules();
    words.iter().any(|w| {
        r.target_words.contains(w)
            || r.target_stems.iter().any(|s| w.starts_with(s))
            || names.contains(w)
    })
}

/// Проход по одному тексту: виды текста и собранные попадания (одно правило на одном месте — одно попадание).
struct Pass<'a> {
    sk: &'a Skeleton,
    ph: &'a Phrase,
    targeted: bool,
    seen: HashSet<(String, Option<Span>)>,
    hits: Vec<Hit>,
}

impl Pass<'_> {
    fn push(
        &mut self,
        cat: Category,
        rule: &str,
        conf: f64,
        span: Option<Span>,
        via: &'static str,
    ) {
        if self.seen.insert((rule.to_string(), span)) {
            self.hits.push(Hit {
                cat,
                rule: rule.to_string(),
                conf,
                span,
                via,
            });
        }
    }

    /// Участок фразы → участок исходного текста; только для основной свёртки (`variant` 0): у остальных карты нет.
    fn phrase_span(&self, variant: usize, at: (usize, usize)) -> Option<Span> {
        if variant > 0 {
            return None;
        }
        self.ph.span(at).map(|s| self.sk.span(s))
    }

    fn word(&mut self, c: &Candidate, variant: &[char], r: &WordRule) {
        let starred = c.fold.wild && variant.contains(&WILD);
        let re = if starred {
            r.wild.as_ref()
        } else {
            Some(&r.re)
        };
        let Some((from, to)) = re.and_then(|re| re.find(variant)) else {
            return;
        };
        // цепочка и пара склеены из разных слов: корень — только с начала склейки, а у пары — через границу слов
        let glued = matches!(c.kind, Kind::Run | Kind::Pair);
        if (glued && from != 0) || (c.cut && r.end) || (c.kind == Kind::Pair && to <= c.boundary) {
            return;
        }
        if let Some(conf) = r.conf.of(self.targeted) {
            let conf = if c.fold.wild { conf.min(0.9) } else { conf };
            self.push(r.cat, &r.id, conf, Some(self.sk.span(c.span)), c.kind.id());
        }
    }

    fn phrases<'r>(
        &mut self,
        list: impl Iterator<Item = &'r WordRule>,
        variant: usize,
        text: &[char],
    ) {
        for r in list {
            let Some(conf) = r.conf.of(self.targeted) else {
                continue;
            };
            for at in r.re.find_iter(text) {
                self.push(r.cat, &r.id, conf, self.phrase_span(variant, at), "phrase");
            }
        }
    }

    fn near(&mut self, lang: &Lang, variants: &[Vec<char>]) {
        for r in &lang.nears {
            // хватит первого варианта фразы, где правило сработало
            let found = variants
                .iter()
                .enumerate()
                .find_map(|(vi, text)| near_match(text, r).map(|at| (vi, text, at)));
            let Some((vi, text, at)) = found else {
                continue;
            };
            // «в игре», «in minecraft» в тексте — может быть игровое задание: мягко
            let soft = r.soft.as_ref().is_some_and(|re| re.is_match(text));
            let conf = if soft { r.conf.min(0.6) } else { r.conf };
            self.push(r.cat, &r.id, conf, self.phrase_span(vi, at), "near");
        }
    }

    /// Телефон словами: «восемь девять один шесть…».
    fn numerals(&mut self, words: &[String]) {
        for run in spoken_numbers(words) {
            if run.digits.len() < 7 || run.counting {
                continue;
            }
            let at = (self.ph.spans[run.from].from, self.ph.spans[run.to].to);
            let long = run.digits.len() >= 10;
            let (rule, conf) = if long {
                ("pii.spoken", 0.9)
            } else {
                ("pii.spoken_short", 0.6)
            };
            self.push(
                Category::Pii,
                rule,
                conf,
                self.phrase_span(0, at),
                "numerals",
            );
        }
    }

    /// Весь текст: ссылки, почта, телефоны, карты, адреса, символы.
    fn raws(&mut self) {
        let sk = self.sk;
        let twin = latin_twin(&sk.chars);
        for r in &rules().raws {
            let views: &[&[char]] = match r.view {
                View::Raw => &[&sk.chars],
                View::Lat => &[&twin],
                View::Both => &[&sk.chars, &twin],
            };
            for v in views {
                for (from, to) in r.re.find_iter(v) {
                    let conf = r
                        .valid
                        .map_or(r.conf, |check| valid_conf(check, &v[from..to]));
                    if conf == 0.0 {
                        continue;
                    }
                    // знаки препинания в хвосте («vk.cc/abc,», «site.ru!») — не часть ссылки: под маску не идут
                    let mut end = to;
                    while end > from + 1 && ".,;:!?)]}»\"'…".contains(v[end - 1]) {
                        end -= 1;
                    }
                    self.push(r.cat, &r.id, conf, Some(sk.span((from, end))), "raw");
                }
            }
        }
    }

    /// Флуд одним словом: «лол лол лол лол лол лол».
    fn flood(&mut self, words: &[String]) {
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for w in words.iter().filter(|w| w.chars().count() >= 2) {
            *counts.entry(w).or_default() += 1;
        }
        if counts.values().any(|n| *n >= 6) {
            self.push(
                Category::ScamSpam,
                "scam_spam.flood",
                0.8,
                None,
                "structure",
            );
        }
    }
}

/// Проверить текст. `names` — защищённые имена, уже свёрнутые [`fold_names`]; `extra` — стоп-слова владельца.
pub fn scan(text: &str, names: &[String], extra: Option<&Banwords>) -> Scan {
    let sk = skeleton(text);
    let toks = tokens(&sk.chars);
    let ph = phrase(&toks);
    let words: Vec<String> = ph.words().collect();
    let targeted = has_target(&words, names);
    let mut pass = Pass {
        sk: &sk,
        ph: &ph,
        targeted,
        seen: HashSet::new(),
        hits: Vec::new(),
    };
    let langs = &rules().langs;
    for c in &candidates(&sk.chars, &toks) {
        for (li, lang) in langs.iter().enumerate() {
            let own = extra.map_or(&[][..], |e| &e.words[li]);
            for v in &c.fold.variants[li] {
                for r in lang.words.iter().chain(own) {
                    pass.word(c, v, r);
                }
            }
        }
    }
    let variants = phrase_variants(&ph.text);
    for lang in langs {
        for (vi, text) in variants.iter().enumerate() {
            pass.phrases(lang.phrases.iter(), vi, text);
        }
    }
    for lang in langs {
        pass.near(lang, &variants);
    }
    pass.numerals(&words);
    for r in extra.map_or(&[][..], |e| &e.phrases) {
        for (vi, text) in variants.iter().enumerate() {
            pass.phrases(std::iter::once(r), vi, text);
        }
    }
    pass.raws();
    pass.flood(&words);
    Scan {
        hits: pass.hits,
        words,
        targeted,
    }
}

/// Уверенность по самому совпадению: номер карты — по Луну, дата — не телефон.
fn valid_conf(check: Valid, found: &[char]) -> f64 {
    match check {
        Valid::Card => {
            let digits: Vec<u32> = found.iter().filter_map(|c| c.to_digit(10)).collect();
            if luhn(&digits) {
                1.0
            } else {
                0.85
            }
        }
        Valid::Phone if rules().date_like.is_match(found) => 0.0,
        Valid::Phone => 0.8,
    }
}

fn luhn(digits: &[u32]) -> bool {
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(i, &d)| match i % 2 {
            0 => d,
            _ if d > 4 => d * 2 - 9,
            _ => d * 2,
        })
        .sum();
    sum.is_multiple_of(10)
}

// ------------------------------------------------------------------------------------------------ имена и стоп-слова

/// Свёртка имени: слова, как во фразе текста.
fn fold_name(name: &str) -> String {
    phrase(&tokens(&skeleton(name).chars))
        .text
        .into_iter()
        .collect()
}

/// Свёртка имени донатера для сравнения со стоп-листом и защищёнными именами.
pub fn name_key(name: &str) -> String {
    fold_name(name).replace(' ', "")
}

/// Имена для поиска адресата и подделки имени: целиком и по частям от трёх букв.
pub fn fold_names<S: AsRef<str>>(list: &[S]) -> Vec<String> {
    let mut out = IndexSet::new();
    for name in list {
        let f = fold_name(name.as_ref());
        if f.is_empty() {
            continue;
        }
        out.insert(f.replace(' ', ""));
        out.extend(
            f.split(' ')
                .filter(|p| p.chars().count() >= 3)
                .map(String::from),
        );
    }
    out.into_iter().collect()
}

/// Стоп-слова владельца (настоящее имя, город, ник обидчика…) — правила категории banned.
#[derive(Debug, Clone, Default)]
pub struct Banwords {
    /// Слова: ищутся с начала кандидата и ловят окончания («Петров» → «Петрова»).
    words: [Vec<WordRule>; 2],
    /// Из нескольких слов: ищутся по фразе, с границей слева.
    phrases: Vec<WordRule>,
    pub size: usize,
}

impl Banwords {
    /// Слово короче трёх букв — ошибка: оно задело бы половину текстов.
    pub fn compile<S: AsRef<str>>(list: &[S]) -> Result<Self, String> {
        let mut out = Self::default();
        let unique: IndexSet<&str> = list
            .iter()
            .map(|s| s.as_ref().trim_matches(uni::is_space))
            .filter(|s| !s.is_empty())
            .collect();
        for (i, src) in unique.into_iter().enumerate() {
            let toks = tokens(&skeleton(src).chars);
            let text: String = phrase(&toks).text.into_iter().collect();
            if text.chars().filter(|c| uni::is_letter(*c)).count() < 3 {
                return Err(format!("стоп-слово «{src}» короче трёх букв"));
            }
            let compile = |source: &str, flags: &str| {
                Regex::new(source, flags).expect("экранированный текст — верное выражение")
            };
            let rule = |id: String, re: Regex, wild: Option<Regex>| WordRule {
                id,
                cat: Category::Banned,
                conf: Confidence::fixed(1.0),
                end: false,
                re,
                wild,
            };
            // «Нижний-Город» пишут и «Нижний Город»
            let apart = src.replace(|c| matches!(c, '-' | '\u{2010}'..='\u{2015}'), " ");
            let apart: String = phrase(&tokens(&skeleton(&apart).chars))
                .text
                .iter()
                .collect();
            if apart.contains(' ') {
                let body = escape(&apart).replace(' ', r"\s*");
                let re = compile(&format!(r"(?<![\p{{L}}\p{{N}}])(?:{body})"), "gu");
                out.phrases.push(rule(format!("banned.p{i}"), re, None));
            }
            if !text.contains(' ') {
                let f = fold_word(&toks[0].letters);
                let (li, lang) = if f.cyr >= f.lat { (0, "ru") } else { (1, "en") };
                let body = format!("^(?:{})", escape(&text));
                let wild = compile(&wild_source(&body), "u");
                let id = format!("banned.{lang}{i}");
                out.words[li].push(rule(id, compile(&body, "u"), Some(wild)));
            }
            out.size += 1;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cats(text: &str) -> Vec<&'static str> {
        let set: IndexSet<&str> = scan(text, &[], None)
            .hits
            .iter()
            .map(|h| h.cat.id())
            .collect();
        set.into_iter().collect()
    }

    #[test]
    fn obfuscated_words_links_and_phones_are_found_with_their_place() {
        assert_eq!(cats("ну ты и х.у.й"), ["profanity"]);
        assert_eq!(cats("звони +7 999 123-45-67"), ["pii"]);
        let text = "Заходи на spam.example.com, жду";
        let s = scan(text, &[], None);
        let (a, b) = s.hits[0].span.unwrap();
        assert_eq!(
            (s.hits[0].cat, &text[a..b]),
            (Category::Links, "spam.example.com")
        );
        assert!(cats("привет стример, удачи в забеге!").is_empty());
    }

    #[test]
    fn owner_banwords_catch_endings_and_spacing() {
        let b = Banwords::compile(&["Петров", " Петров ", "улица Мира"]).unwrap();
        assert_eq!(b.size, 2);
        for text in [
            "передай Петрову",
            "п е т р о в",
            "живёт на улице мира, улица мира",
        ] {
            let hits = scan(text, &[], Some(&b)).hits;
            assert!(hits.iter().any(|h| h.cat == Category::Banned), "{text}");
        }
        assert!(Banwords::compile(&["ок"])
            .unwrap_err()
            .contains("короче трёх букв"));
    }

    #[test]
    fn card_numbers_are_checked_by_luhn() {
        assert!(luhn(&[4, 5, 3, 9, 1, 4, 8, 8, 0, 3, 4, 3, 6, 4, 6, 7]));
        assert!(!luhn(&[4, 5, 3, 9, 1, 4, 8, 8, 0, 3, 4, 3, 6, 4, 6, 8]));
    }
}
