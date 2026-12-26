//! Классы символов Unicode: те же множества, что `\p{…}` в регулярных выражениях JavaScript.
//!
//! Таблицы берутся из `regex-syntax` (UCD) и раскладываются в [`CharSet`]: биты для U+0000…U+07FF (латиница и
//! кириллица — почти весь текст чата) и отсортированные диапазоны для остального.

use regex_syntax::hir::{Class, ClassUnicode, HirKind};
use std::sync::LazyLock;

const LOW: u32 = 0x800;

/// Множество символов с быстрой проверкой.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct CharSet {
    low: [u64; (LOW / 64) as usize],
    /// Диапазоны выше U+07FF, по возрастанию.
    high: Vec<(u32, u32)>,
}

impl CharSet {
    pub fn empty() -> Self {
        Self {
            low: [0; (LOW / 64) as usize],
            high: Vec::new(),
        }
    }

    pub fn from_class(class: &ClassUnicode) -> Self {
        let mut set = Self::empty();
        for r in class.ranges() {
            let (a, b) = (r.start() as u32, r.end() as u32);
            for c in a..=b.min(LOW - 1) {
                set.low[(c / 64) as usize] |= 1 << (c % 64);
            }
            if b >= LOW {
                set.high.push((a.max(LOW), b));
            }
        }
        set
    }

    #[inline]
    pub fn has(&self, c: char) -> bool {
        let c = c as u32;
        if c < LOW {
            return self.low[(c / 64) as usize] >> (c % 64) & 1 == 1;
        }
        let i = self.high.partition_point(|&(_, end)| end < c);
        self.high.get(i).is_some_and(|&(start, _)| start <= c)
    }

    /// Все символы множества, если их не больше `max`.
    pub fn few(&self, max: usize) -> Option<Vec<char>> {
        let low = (0..LOW).filter(|c| self.low[(c / 64) as usize] >> (c % 64) & 1 == 1);
        let high = self.high.iter().flat_map(|&(a, b)| a..=b);
        let out: Vec<char> = low
            .chain(high)
            .filter_map(char::from_u32)
            .take(max + 1)
            .collect();
        (out.len() <= max).then_some(out)
    }

    /// Объединение (для множества первых символов выражения).
    pub fn add(&mut self, other: &CharSet) {
        for (a, b) in self.low.iter_mut().zip(other.low) {
            *a |= b;
        }
        self.high.extend_from_slice(&other.high);
        self.high.sort_unstable();
        let mut out: Vec<(u32, u32)> = Vec::with_capacity(self.high.len());
        for &(a, b) in &self.high {
            match out.last_mut() {
                Some(last) if a <= last.1.saturating_add(1) => last.1 = last.1.max(b),
                _ => out.push((a, b)),
            }
        }
        self.high = out;
    }
}

/// Класс по его записи в регулярном выражении: `\p{L}`, `[а-я]`.
pub fn class(pattern: &str) -> ClassUnicode {
    let hir = regex_syntax::parse(pattern).unwrap_or_else(|e| panic!("класс {pattern}: {e}"));
    match hir.into_kind() {
        HirKind::Class(Class::Unicode(c)) => c,
        other => panic!("{pattern} — не класс символов: {other:?}"),
    }
}

macro_rules! property {
    ($(#[$doc:meta])* $name:ident, $set:ident, $pattern:literal) => {
        static $set: LazyLock<CharSet> = LazyLock::new(|| CharSet::from_class(&class($pattern)));
        $(#[$doc])*
        #[inline]
        pub fn $name(c: char) -> bool {
            $set.has(c)
        }
    };
}

property!(/// `\p{L}`: буквы любого алфавита.
    is_letter, LETTER, r"\p{L}");
property!(/// `\p{Lu}`: заглавные буквы.
    is_upper, UPPER, r"\p{Lu}");
property!(/// `\p{N}`: цифры и числа.
    is_number, NUMBER, r"\p{N}");
property!(/// `\p{Script=Cyrillic}`.
    is_cyrillic, CYRILLIC, r"\p{Script=Cyrillic}");
property!(/// `\p{Script=Latin}`.
    is_latin, LATIN, r"\p{Script=Latin}");
property!(/// `\p{M}`: комбинирующие знаки.
    is_mark, MARK, r"\p{M}");
property!(/// `\p{Cf}`: форматирующие символы (нулевая ширина, направление письма).
    is_format, FORMAT, r"\p{Cf}");

/// `\s` в JavaScript: пробелы Unicode, концы строк и BOM (U+0085 — нет, в отличие от `\s` в Rust).
#[inline]
pub fn is_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classes_match_what_javascript_calls_them() {
        assert!(
            is_letter('я')
                && is_letter('z')
                && is_letter('中')
                && !is_letter('7')
                && !is_letter('_')
        );
        assert!(is_number('7') && is_number('Ⅷ') && is_number('²') && !is_number('a'));
        assert!(is_upper('Я') && !is_upper('я'));
        assert!(is_cyrillic('ӏ') && !is_cyrillic('a') && is_latin('ß') && !is_latin('а'));
        assert!(is_mark('\u{301}') && is_format('\u{200b}') && !is_format(' '));
        assert!(
            is_space('\u{feff}')
                && is_space('\u{a0}')
                && !is_space('\u{85}')
                && !is_space('\u{200b}')
        );
    }

    #[test]
    fn union_keeps_ranges_sorted_and_merged() {
        let mut a = CharSet::from_class(&class(r"[a-z\x{4e00}-\x{4e10}]"));
        a.add(&CharSet::from_class(&class(
            r"[0-9\x{900}-\x{910}\x{4e08}-\x{4e20}]",
        )));
        for c in ['a', '5', '\u{905}', '\u{4e00}', '\u{4e20}'] {
            assert!(a.has(c), "{c:?}");
        }
        for c in ['A', '\u{911}', '\u{4e21}', '\u{8ff}'] {
            assert!(!a.has(c), "{c:?}");
        }
    }
}
