//! Текст для эфира после решения фильтра: маски, капс, флуд символами, чистка разметки и длина (порт `render.js`).

use crate::check::Hit;
use crate::text::{collapse_spaces, sanitize_text};
use crate::uni;
use std::fmt::Write;

/// Участок исходного текста в байтах, `[начало, конец)`.
pub type Span = (usize, usize);

/// Заглушка маски из области частного использования: её не трогает `sanitize_text`.
const PLACEHOLDER: char = '\u{e000}';
/// Метки участков для журнала: своя у каждого.
const MARKS: std::ops::RangeInclusive<char> = '\u{e100}'..='\u{e1ff}';
pub const MASK: &str = "***";

/// Слить пересекающиеся участки.
pub fn merge_spans(spans: impl IntoIterator<Item = Span>) -> Vec<Span> {
    let mut s: Vec<Span> = spans.into_iter().filter(|(a, b)| b > a).collect();
    s.sort_by_key(|x| x.0);
    let mut out: Vec<Span> = Vec::with_capacity(s.len());
    for x in s {
        match out.last_mut() {
            Some(last) if x.0 <= last.1 => last.1 = last.1.max(x.1),
            _ => out.push(x),
        }
    }
    out
}

/// Символы области частного использования из текста зрителя: пробел, иначе они выдали бы себя за наши метки.
fn push_plain(out: &mut String, s: &str) {
    out.extend(s.chars().map(|c| {
        if matches!(c, '\u{e000}'..='\u{f8ff}') {
            ' '
        } else {
            c
        }
    }));
}

/// Текст, где каждый участок заменён символом `mark(номер)`.
fn replace_spans(text: &str, spans: &[Span], mark: impl Fn(usize) -> char) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (k, &(a, b)) in spans.iter().enumerate() {
        push_plain(&mut out, &text[at..a]);
        out.push(mark(k));
        at = b;
    }
    push_plain(&mut out, &text[at..]);
    out
}

/// Капс и флуд: «ДАВАЙ ДАВАЙ ВАРДЕН!!!!!!» → «Давай давай варден!!!».
pub fn calm(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut run = (None, 0);
    for c in s.chars() {
        run = if run.0 == Some(c) {
            (run.0, run.1 + 1)
        } else {
            (Some(c), 1)
        };
        if run.1 <= 3 {
            out.push(c);
        }
    }
    let letters = out.chars().filter(|c| uni::is_letter(*c)).count();
    let upper = out.chars().filter(|c| uni::is_upper(*c)).count();
    if letters < 12 || (upper as f64) / (letters as f64) < 0.7 {
        return out;
    }
    let lower = out.to_lowercase();
    let Some((at, first)) = lower.char_indices().find(|(_, c)| uni::is_letter(*c)) else {
        return lower;
    };
    let rest = &lower[at + first.len_utf8()..];
    lower[..at]
        .chars()
        .chain(first.to_uppercase())
        .chain(rest.chars())
        .collect()
}

/// Готовый для эфира текст.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rendered {
    /// Для оверлея: замаскированные места — «***».
    pub text: String,
    /// Для озвучки: замаскированные места убраны (синтезатор не читает звёздочки).
    pub say: String,
    pub masked: usize,
    pub calmed: bool,
}

pub fn render(text: &str, masks: &[Span], max_len: usize) -> Rendered {
    let spans = merge_spans(masks.iter().copied());
    let raw = replace_spans(text, &spans, |_| PLACEHOLDER);
    let calmed = calm(&raw);
    let clean = sanitize_text(&calmed, max_len);
    let mut display = String::with_capacity(clean.len());
    let mut say = String::with_capacity(clean.len());
    let mut masked = false;
    for c in clean.chars() {
        if c == PLACEHOLDER {
            if !masked {
                display.push_str(MASK);
                say.push(' ');
            }
        } else {
            display.push(c);
            say.push(c);
        }
        masked = c == PLACEHOLDER;
    }
    let say = collapse_spaces(&say);
    let say = say.trim_start_matches(|c| uni::is_space(c) || ",.;:!?—–-".contains(c));
    Rendered {
        text: display,
        say: say.to_string(),
        masked: spans.len(),
        calmed: calmed != raw,
    }
}

/// Безопасный для журнала вид: участки попаданий заменены названием категории («[pii]»). None — если у какого-то
/// попадания нет участка: тогда текст в журнал не пишется вовсе.
pub fn redact(text: &str, hits: &[&Hit], max_len: usize) -> Option<String> {
    let all: Vec<Span> = hits.iter().map(|h| h.span).collect::<Option<_>>()?;
    let mut spans = merge_spans(all.iter().copied());
    spans.truncate(200);
    let marked = replace_spans(text, &spans, |k| {
        char::from_u32(*MARKS.start() as u32 + k as u32).expect("меток не больше 200")
    });
    let mut out = String::with_capacity(marked.len());
    for c in sanitize_text(&marked, max_len).chars() {
        if !MARKS.contains(&c) {
            out.push(c);
            continue;
        }
        let (a, b) = spans[c as usize - *MARKS.start() as usize];
        let hit = hits.iter().zip(&all).find(|(_, s)| s.0 < b && s.1 > a);
        write!(out, "[{}]", hit.map_or("?", |(h, _)| h.cat.id())).expect("запись в строку");
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_show_stars_on_screen_and_nothing_in_speech() {
        let t = "ну ты и сука, круто";
        let a = t.find("сука").unwrap();
        let r = render(t, &[(a, a + "сука".len())], 200);
        assert_eq!(
            (r.text.as_str(), r.say.as_str(), r.masked),
            ("ну ты и ***, круто", "ну ты и , круто", 1)
        );
        assert_eq!(render("сука", &[(0, 8)], 200).say, "");
    }

    #[test]
    fn caps_and_floods_are_calmed() {
        assert_eq!(calm("ДАВАЙ ДАВАЙ ВАРДЕН!!!!!!"), "Давай давай варден!!!");
        assert_eq!(calm("Привет, МИР"), "Привет, МИР");
    }

    #[test]
    fn viewer_text_cannot_fake_our_marks() {
        assert_eq!(render("а\u{e000}б", &[], 90).text, "а б");
        assert_eq!(redact("а\u{e105}б", &[], 90).as_deref(), Some("а б"));
    }
}
