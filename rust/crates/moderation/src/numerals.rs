//! Числа словами: телефон, продиктованный словами, — те же личные данные (порт `numerals.js`; таблицы — общие).
//!
//! Слова-числа подряд собираются в группы, как их произносят: сотни, затем десятки или «-надцать», затем единицы
//! («девятьсот шестнадцать» → 916); что не продолжает группу, начинает следующую («восемь девять» → 89). Счёт и
//! обратный отсчёт — части с постоянным шагом — помечаются `counting`: это не телефон.

use crate::rules::rules;

/// Цепочка чисел в словах фразы.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpokenNumber {
    /// Номера первого и последнего слова.
    pub from: usize,
    pub to: usize,
    pub digits: String,
    /// Сколько в цепочке слов-чисел.
    pub spoken: usize,
    pub counting: bool,
}

/// Что ещё может продолжить группу.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Open {
    /// После сотен — десятки, «-надцать» и единицы.
    Hundreds,
    /// После десятков — единицы.
    Tens,
    Nothing,
}

impl Open {
    fn after(v: u32) -> Self {
        match v {
            100.. => Open::Hundreds,
            20..=99 => Open::Tens,
            _ => Open::Nothing,
        }
    }
}

#[derive(Default)]
struct Run {
    from: usize,
    to: usize,
    digits: String,
    spoken: usize,
    /// Значения частей: в JS это `Number(часть)`, у 12 цифр точность та же.
    parts: Vec<u64>,
    /// Группа, которую ещё произносят: сумма и чем её можно продолжить.
    group: Option<(u32, Open)>,
    /// «double», «triple»: сколько раз повторить следующую цифру.
    repeat: usize,
}

impl Run {
    fn chunk(&mut self, digits: &str) {
        self.digits.push_str(digits);
        self.parts.push(digits.parse().unwrap_or(0));
    }

    fn flush(&mut self) {
        if let Some((v, _)) = self.group.take() {
            self.chunk(&v.to_string());
        }
    }

    fn finish(mut self) -> Option<SpokenNumber> {
        self.flush();
        (self.spoken >= 2).then(|| SpokenNumber {
            counting: progression(&self.parts),
            from: self.from,
            to: self.to,
            digits: self.digits,
            spoken: self.spoken,
        })
    }

    /// Очередное слово-число.
    fn number(&mut self, v: u32) {
        self.spoken += 1;
        if self.repeat > 0 {
            let digits = v.to_string().repeat(self.repeat);
            self.chunk(&digits);
            self.repeat = 0;
            return;
        }
        self.group = Some(match self.group {
            Some((sum, Open::Hundreds)) if v < 100 => (sum + v, Open::after(v)),
            Some((sum, Open::Tens)) if (1..10).contains(&v) => (sum + v, Open::Nothing),
            _ => {
                self.flush();
                (v, Open::after(v))
            }
        });
    }
}

/// Цепочка, к которой относится слово i: начатая раньше или новая.
fn started(run: &mut Option<Run>, i: usize) -> &mut Run {
    let r = run.get_or_insert_with(|| Run {
        from: i,
        ..Run::default()
    });
    r.to = i;
    r
}

/// Три части и больше с постоянным шагом (и нулевым: «ноль ноль ноль…»).
fn progression(parts: &[u64]) -> bool {
    let step = |w: &[u64]| i128::from(w[1]) - i128::from(w[0]);
    parts.len() >= 3 && parts.windows(2).all(|w| step(w) == step(&parts[..2]))
}

/// Цепочки чисел в словах фразы. Цепочки из одних цифр сюда не попадают: их ищут правила по сырому виду.
pub fn spoken_numbers(words: &[String]) -> Vec<SpokenNumber> {
    let t = &rules().numbers;
    let mut out = Vec::new();
    let mut run: Option<Run> = None;
    for (i, w) in words.iter().enumerate() {
        if (1..=12).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_digit()) {
            let r = started(&mut run, i);
            r.flush();
            r.chunk(w);
            r.repeat = 0;
            continue;
        }
        if let Some(&times) = t.repeat.get(w) {
            // «double» без числа следом — обычное слово
            if words
                .get(i + 1)
                .and_then(|next| t.values.get(next))
                .is_some_and(|v| *v < 10)
            {
                let r = started(&mut run, i);
                r.flush();
                r.repeat = times;
            } else {
                out.extend(run.take().and_then(Run::finish));
            }
            continue;
        }
        if *w == t.hundred {
            if let Some(r) = run.as_mut() {
                if let Some((v @ 1..=9, Open::Nothing)) = r.group {
                    r.group = Some((v * 100, Open::Hundreds));
                    r.spoken += 1;
                    r.to = i;
                    continue;
                }
            }
        }
        let zero = || (run.is_some() && t.zero_inside.contains(w)).then_some(0);
        match t.values.get(w).copied().or_else(zero) {
            Some(v) => started(&mut run, i).number(v),
            None => out.extend(run.take().and_then(Run::finish)),
        }
    }
    out.extend(run.and_then(Run::finish));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn digits(s: &str) -> Vec<(String, bool)> {
        let words: Vec<String> = s.split(' ').map(String::from).collect();
        spoken_numbers(&words)
            .into_iter()
            .map(|n| (n.digits, n.counting))
            .collect()
    }

    fn one(s: &str, counting: bool) -> Vec<(String, bool)> {
        vec![(s.to_string(), counting)]
    }

    #[test]
    fn groups_are_spoken_like_people_say_phone_numbers() {
        assert_eq!(digits("восемь девять один шесть пять"), one("89165", false));
        assert_eq!(
            digits("восемь девятьсот шестнадцать сто двадцать три сорок пять"),
            one("891612345", false)
        );
        assert_eq!(
            digits("eight nine hundred sixteen double five oh one"),
            one("89165501", false)
        );
        assert_eq!(digits("8 916 сто двадцать три"), one("8916123", false));
    }

    #[test]
    fn counting_and_single_numbers_are_not_phones() {
        assert_eq!(digits("один два три четыре пять"), one("12345", true));
        assert_eq!(digits("десять девять восемь"), one("1098", true));
        assert!(
            digits("один раз").is_empty()
                && digits("double kill").is_empty()
                && digits("oh one").is_empty()
        );
    }
}
