//! Фильтр текста для стрима (порт `modules/core/src/text.js`; выражения — общие, из rules.json).
//!
//! Длины — в единицах UTF-16, как у оверлея и модулей на JS.

use crate::rules::rules;
use crate::uni;
use maincraft_bridge::json::{utf16_len, utf16_prefix};
use std::borrow::Cow;

/// Длина строки на экране по умолчанию.
pub const MAX_TEXT: usize = 90;
/// Длина имени донатера.
pub const MAX_NAME: usize = 24;

/// Начало строки не длиннее `max` единиц UTF-16; символ вне BMP (эмодзи) пополам не режет.
pub use maincraft_bridge::json::utf16_prefix as head;

/// Обрезает строку по границе слова (если она не слишком рано) и ставит «…».
pub fn clip(s: &str, max: usize) -> Cow<'_, str> {
    if utf16_len(s) <= max {
        return s.into();
    }
    let cut = utf16_prefix(s, max - 1);
    let short = match cut.rfind(' ') {
        Some(at) if utf16_len(&cut[..at]) as f64 > max as f64 * 0.6 => &cut[..at],
        _ => cut,
    };
    format!("{short}…").into()
}

fn is_invisible(c: char) -> bool {
    matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

fn is_control(c: char) -> bool {
    matches!(c, '\0'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}')
}

/// Пробелы подряд → один обычный, по краям — ни одного.
pub fn collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for word in s.split(uni::is_space).filter(|w| !w.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// Чистит текст для стрима: без невидимых и управляющих символов, разметки и кавычек по краям, не длиннее `max`.
pub fn sanitize_text(text: &str, max: usize) -> String {
    let s: String = text
        .chars()
        .filter(|c| !is_invisible(*c) && !"*_`#~|<>[]{}\\".contains(*c))
        .map(|c| if is_control(c) { ' ' } else { c })
        .collect();
    let edge = |c: char| uni::is_space(c) || "\"'«»„“”‘’".contains(c);
    let s = s
        .trim_start_matches(|c| edge(c) || matches!(c, '—' | '–' | '-'))
        .trim_end_matches(edge);
    clip(&collapse_spaces(s), max).into_owned()
}

/// Можно ли показать текст на стриме: без ссылок, упоминаний, мата и выхода из роли.
pub fn is_safe_text(text: &str) -> bool {
    let r = rules();
    let t: Vec<char> = text.chars().collect();
    !t.iter().all(|c| uni::is_space(*c))
        && ![&r.url, &r.mention, &r.profanity, &r.out_of_role]
            .iter()
            .any(|re| re.is_match(&t))
}

/// Имя от донатера: буквы, цифры, пробел, дефис, подчёркивание. Ссылка или упоминание в исходном тексте — сразу None:
/// иначе «vk.com/x» после чистки стал бы именем «vkcomx».
pub fn sanitize_name(name: &str) -> Option<String> {
    let t: Vec<char> = name.chars().collect();
    if rules().url.is_match(&t) || rules().mention.is_match(&t) {
        return None;
    }
    let clean: String = t
        .into_iter()
        .filter(|c| uni::is_letter(*c) || uni::is_number(*c) || matches!(c, ' ' | '_' | '-'))
        .collect();
    let clean = collapse_spaces(&clean);
    let s = head(&clean, MAX_NAME).trim_end();
    (!s.is_empty() && is_safe_text(s)).then(|| s.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_cleaned_and_clipped_at_a_word() {
        assert_eq!(
            sanitize_text("— «Привет,\u{200b} *мир*»\n\n ", 90),
            "Привет, мир"
        );
        assert_eq!(sanitize_text("раз два три четыре", 12), "раз два три…");
        assert_eq!(sanitize_text("длинноеслово", 6), "длинн…");
        assert_eq!(
            sanitize_text("ааааа😀б", 7),
            "ааааа…",
            "половины эмодзи не бывает"
        );
        assert_eq!(sanitize_text(" \"«» ", 90), "");
    }

    #[test]
    fn names_with_links_mentions_and_profanity_are_refused() {
        for bad in ["vk.com/x", "@channel", "хуй123", "", "   ", "!!!", "я ии"] {
            assert_eq!(sanitize_name(bad), None, "{bad}");
        }
        assert_eq!(
            sanitize_name(" Оля-Котик_7 ♥ ").as_deref(),
            Some("Оля-Котик_7")
        );
        assert_eq!(
            sanitize_name(&"а".repeat(40)).map(|s| s.chars().count()),
            Some(24)
        );
    }
}
