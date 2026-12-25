//! Регулярные выражения с семантикой JavaScript — ровно то подмножество, на котором написаны правила фильтра.
//!
//! Правила общие для Node и Rust: `rules.json` получен из `modules/moderation/src/rules.js`, и сработать они обязаны
//! одинаково. Готовые движки этого не дают: в `regex` нет просмотра назад и вперёд (на нём стоят границы слов
//! кириллицы: `\b` в JS видит только ASCII), а `\d`, `\w`, `\s` и `\b` значат другое. Поэтому здесь — разбор
//! выражения и поиск с возвратами в том же порядке, что у JS: левая ветка раньше правой, жадный повтор — от длинного к
//! короткому. Текст — `&[char]`, места — номера символов.
//!
//! Поддержано: литералы, классы, `\d \w \s \b \p{…}`, группы, альтернативы, жадные и ленивые повторы, `^`, `$`,
//! просмотр вперёд и назад; флаги `i`, `s`, `u`, `g`. Всё остальное — ошибка разбора: выражение, которое здесь понято
//! иначе, чем в JS, хуже непонятого.

use crate::uni::{self, CharSet};
use regex_syntax::hir::{ClassUnicode, ClassUnicodeRange};
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::sync::{Arc, LazyLock, Mutex};

#[derive(Debug, Clone)]
enum Node {
    Char(char),
    Set(Arc<CharSet>),
    Start,
    End,
    /// `\b` и `\B` (negative): по ASCII, как в JS; с флагами `iu` буквы слова — ещё «ſ» и знак кельвина.
    Boundary {
        negative: bool,
        folded: bool,
    },
    Ahead {
        negative: bool,
        node: Box<Node>,
    },
    Behind {
        negative: bool,
        node: Box<Node>,
    },
    Cat(Vec<Node>),
    Alt(Alt),
    Repeat {
        node: Box<Node>,
        min: usize,
        max: usize,
        greedy: bool,
    },
}

/// Альтернатива. В правилах бывают сотни веток (окончания доменов, корни слов), поэтому рядом — указатель: по символу
/// текста сразу видно, какие ветки вообще могут с него начаться.
#[derive(Debug, Clone)]
struct Alt {
    list: Vec<Node>,
    /// По возрастанию символа; None — какая-то ветка начинается с любой буквы или пустая.
    index: Option<Vec<(char, Vec<u16>)>>,
}

impl Alt {
    /// Больше разных первых символов у ветки — указатель не окупается.
    const FEW: usize = 40;

    fn new(list: Vec<Node>) -> Self {
        let index = Self::index(&list);
        Self { list, index }
    }

    fn index(list: &[Node]) -> Option<Vec<(char, Vec<u16>)>> {
        let mut index: BTreeMap<char, Vec<u16>> = BTreeMap::new();
        for (n, node) in (0_u16..).zip(list) {
            let mut first = CharSet::empty();
            if first_set(node, &mut first) {
                return None;
            }
            for c in first.few(Self::FEW)? {
                index.entry(c).or_default().push(n);
            }
        }
        Some(index.into_iter().collect())
    }

    /// Номера веток, которые могут начаться с символа `next`, по порядку; None — указателя нет, пробовать все.
    fn starting_with(&self, next: Option<&char>) -> Option<&[u16]> {
        let index = self.index.as_ref()?;
        let at = next.and_then(|c| index.binary_search_by_key(c, |(first, _)| *first).ok());
        Some(at.map_or(&[], |at| &index[at].1))
    }
}

/// Ошибка разбора выражения.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

/// Собранное выражение.
#[derive(Debug, Clone)]
pub struct Regex {
    node: Node,
    /// С какого символа может начаться совпадение (None — с любого или пустое).
    first: Option<CharSet>,
    /// Начинается с `^`: пробовать только нулевую позицию.
    anchored: bool,
}

impl Regex {
    /// `source` и `flags` — как у `RegExp` в JavaScript.
    pub fn new(source: &str, flags: &str) -> Result<Self, Error> {
        if let Some(bad) = flags.chars().find(|c| !"gimsu".contains(*c)) {
            return Err(Error(format!("флаг {bad} не поддержан: /{source}/")));
        }
        if flags.contains('m') {
            return Err(Error(format!("флаг m не поддержан: /{source}/")));
        }
        let mut p = Parser {
            src: source.chars().collect(),
            i: 0,
            ignore_case: flags.contains('i'),
            unicode: flags.contains('u'),
            dot_all: flags.contains('s'),
        };
        let node = p
            .alternatives()
            .and_then(|n| {
                if p.i == p.src.len() {
                    Ok(n)
                } else {
                    p.fail("лишняя )")
                }
            })
            .map_err(|e| Error(format!("{e} в /{source}/{flags}")))?;
        let mut first = CharSet::empty();
        let nullable = first_set(&node, &mut first);
        let anchored = matches!(&node, Node::Start)
            || matches!(&node, Node::Cat(v) if matches!(v.first(), Some(Node::Start)));
        Ok(Self {
            node,
            first: (!nullable).then_some(first),
            anchored,
        })
    }

    /// Первое совпадение не раньше позиции `from`: `[начало, конец)`.
    pub fn find_at(&self, text: &[char], from: usize) -> Option<(usize, usize)> {
        let last = if self.anchored { 0 } else { text.len() };
        for start in from..=last {
            if let Some(first) = &self.first {
                if !text.get(start).is_some_and(|c| first.has(*c)) {
                    continue;
                }
            }
            let mut end = 0;
            if step::<false>(&self.node, text, start, &mut |e| {
                end = e;
                true
            }) {
                return Some((start, end));
            }
        }
        None
    }

    pub fn find(&self, text: &[char]) -> Option<(usize, usize)> {
        self.find_at(text, 0)
    }

    pub fn is_match(&self, text: &[char]) -> bool {
        self.find(text).is_some()
    }

    /// Все совпадения по порядку, без перекрытий, — как `String.prototype.matchAll`.
    pub fn find_iter<'a>(&'a self, text: &'a [char]) -> impl Iterator<Item = (usize, usize)> + 'a {
        let mut at = 0;
        std::iter::from_fn(move || {
            if at > text.len() {
                return None;
            }
            let (a, b) = self.find_at(text, at)?;
            at = if b > a { b } else { b + 1 };
            Some((a, b))
        })
    }
}

/// Экранировать строку для выражения: `s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")`.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if ".*+?^${}()|[]\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

// ------------------------------------------------------------------------------------------------ поиск

/// Позиция через `n` символов по ходу чтения (BACK — справа налево); None — за краем текста.
fn ahead<const BACK: bool>(t: &[char], i: usize, n: usize) -> Option<usize> {
    if BACK {
        i.checked_sub(n)
    } else {
        i.checked_add(n).filter(|j| *j <= t.len())
    }
}

/// Символ, который читается с позиции `i`, если он подходит, — и позиция за ним.
fn one<const BACK: bool>(ok: &dyn Fn(char) -> bool, t: &[char], i: usize) -> Option<usize> {
    let j = ahead::<BACK>(t, i, 1)?;
    ok(t[i.min(j)]).then_some(j)
}

/// Узел `n` с позиции `i`; `k` — что дальше. true — нашлось (и дальше искать не надо). BACK — внутри просмотра назад:
/// там JS читает выражение и текст справа налево.
fn step<const BACK: bool>(
    n: &Node,
    t: &[char],
    i: usize,
    k: &mut dyn FnMut(usize) -> bool,
) -> bool {
    match n {
        Node::Char(c) => one::<BACK>(&|x| x == *c, t, i).is_some_and(k),
        Node::Set(s) => one::<BACK>(&|x| s.has(x), t, i).is_some_and(k),
        Node::Start => i == 0 && k(i),
        Node::End => i == t.len() && k(i),
        Node::Boundary { negative, folded } => {
            let word = |j: Option<usize>| {
                j.and_then(|j| t.get(j))
                    .is_some_and(|c| is_word(*c, *folded))
            };
            (word(i.checked_sub(1)) != word(Some(i))) != *negative && k(i)
        }
        Node::Ahead { negative, node } => {
            step::<false>(node, t, i, &mut |_| true) != *negative && k(i)
        }
        Node::Behind { negative, node } => {
            step::<true>(node, t, i, &mut |_| true) != *negative && k(i)
        }
        Node::Cat(list) => cat::<BACK>(list, t, i, k),
        Node::Alt(alt) => {
            // указатель — по первым символам, а просмотр назад читает ветки с конца
            match alt.starting_with(t.get(i)).filter(|_| !BACK) {
                Some(ids) => ids
                    .iter()
                    .any(|n| step::<BACK>(&alt.list[usize::from(*n)], t, i, k)),
                None => alt.list.iter().any(|x| step::<BACK>(x, t, i, k)),
            }
        }
        Node::Repeat {
            node,
            min,
            max,
            greedy,
        } => match node.as_ref() {
            Node::Char(c) => run::<BACK>(&|x| x == *c, (*min, *max, *greedy), t, i, k),
            Node::Set(s) => run::<BACK>(&|x| s.has(x), (*min, *max, *greedy), t, i, k),
            other => repeat::<BACK>(other, (*min, *max, *greedy), t, i, k),
        },
    }
}

fn cat<const BACK: bool>(
    list: &[Node],
    t: &[char],
    i: usize,
    k: &mut dyn FnMut(usize) -> bool,
) -> bool {
    let split = if BACK {
        list.split_last()
    } else {
        list.split_first()
    };
    match split {
        None => k(i),
        Some((only, [])) => step::<BACK>(only, t, i, k),
        Some((next, rest)) => step::<BACK>(next, t, i, &mut |j| cat::<BACK>(rest, t, j, k)),
    }
}

/// Повтор одного символа или класса: сначала — сколько есть подряд, потом выбор длины без рекурсии.
fn run<const BACK: bool>(
    ok: &dyn Fn(char) -> bool,
    (min, max, greedy): (usize, usize, bool),
    t: &[char],
    i: usize,
    k: &mut dyn FnMut(usize) -> bool,
) -> bool {
    let mut have = 0;
    let mut at = i;
    while have < max {
        let Some(j) = one::<BACK>(ok, t, at) else {
            break;
        };
        at = j;
        have += 1;
    }
    let mut try_length = |n: usize| ahead::<BACK>(t, i, n).is_some_and(&mut *k);
    if greedy {
        (min..=have).rev().any(&mut try_length)
    } else {
        (min..=have).any(&mut try_length)
    }
}

/// Повтор группы. Пустой повтор сверх обязательных не считается (как в ECMAScript, RepeatMatcher).
fn repeat<const BACK: bool>(
    n: &Node,
    (min, max, greedy): (usize, usize, bool),
    t: &[char],
    i: usize,
    k: &mut dyn FnMut(usize) -> bool,
) -> bool {
    if max == 0 {
        return k(i);
    }
    let rest = |min: usize| (min, if max == usize::MAX { max } else { max - 1 }, greedy);
    if min > 0 {
        return step::<BACK>(n, t, i, &mut |j| repeat::<BACK>(n, rest(min - 1), t, j, k));
    }
    if greedy {
        step::<BACK>(n, t, i, &mut |j| {
            j != i && repeat::<BACK>(n, rest(0), t, j, k)
        }) || k(i)
    } else {
        k(i) || step::<BACK>(n, t, i, &mut |j| {
            j != i && repeat::<BACK>(n, rest(0), t, j, k)
        })
    }
}

fn is_word(c: char, folded: bool) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || (folded && matches!(c, '\u{17f}' | '\u{212a}'))
}

/// Собрать множество первых символов; true — узел может совпасть с пустой строкой.
fn first_set(n: &Node, out: &mut CharSet) -> bool {
    match n {
        Node::Char(c) => {
            out.add(&CharSet::from_class(&single(*c)));
            false
        }
        Node::Set(s) => {
            out.add(s);
            false
        }
        Node::Start
        | Node::End
        | Node::Boundary { .. }
        | Node::Ahead { .. }
        | Node::Behind { .. } => true,
        Node::Cat(list) => list.iter().all(|x| first_set(x, out)),
        Node::Alt(alt) => {
            let mut nullable = false;
            for x in &alt.list {
                nullable |= first_set(x, out); // первые символы нужны от каждой ветки
            }
            nullable
        }
        Node::Repeat { node, min, .. } => first_set(node, out) || *min == 0,
    }
}

// ------------------------------------------------------------------------------------------------ разбор

fn single(c: char) -> ClassUnicode {
    ClassUnicode::new([ClassUnicodeRange::new(c, c)])
}

/// Одинаковые классы (`\p{L}` встречается в правилах тысячи раз) — одна таблица на всех.
fn intern(class: &ClassUnicode) -> Arc<CharSet> {
    static CACHE: LazyLock<Mutex<HashMap<CharSet, Arc<CharSet>>>> = LazyLock::new(Default::default);
    let set = CharSet::from_class(class);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = cache.get(&set) {
        return s.clone();
    }
    let shared = Arc::new(set.clone());
    cache.insert(set, shared.clone());
    shared
}

struct Parser {
    src: Vec<char>,
    i: usize,
    ignore_case: bool,
    unicode: bool,
    dot_all: bool,
}

impl Parser {
    fn fail<T>(&self, why: impl fmt::Display) -> Result<T, Error> {
        Err(Error(format!("{why} (символ {})", self.i)))
    }

    fn peek(&self) -> Option<char> {
        self.src.get(self.i).copied()
    }

    fn eat(&mut self, s: &str) -> bool {
        let n = s.chars().count();
        let hit = self.src.len() >= self.i + n
            && self.src[self.i..self.i + n].iter().copied().eq(s.chars());
        if hit {
            self.i += n;
        }
        hit
    }

    fn alternatives(&mut self) -> Result<Node, Error> {
        let mut list = vec![self.sequence()?];
        while self.eat("|") {
            list.push(self.sequence()?);
        }
        Ok(if list.len() == 1 {
            list.remove(0)
        } else {
            Node::Alt(Alt::new(list))
        })
    }

    fn sequence(&mut self) -> Result<Node, Error> {
        let mut list = Vec::new();
        while !matches!(self.peek(), None | Some('|' | ')')) {
            let atom = self.atom()?;
            list.push(self.quantified(atom)?);
        }
        Ok(if list.len() == 1 {
            list.remove(0)
        } else {
            Node::Cat(list)
        })
    }

    fn quantified(&mut self, node: Node) -> Result<Node, Error> {
        let (min, max) = match self.peek() {
            Some('*') => (0, usize::MAX),
            Some('+') => (1, usize::MAX),
            Some('?') => (0, 1),
            Some('{') => {
                self.i += 1;
                let min = self.integer()?;
                let max = if !self.eat(",") {
                    min
                } else if self.peek() == Some('}') {
                    usize::MAX
                } else {
                    self.integer()?
                };
                if self.peek() != Some('}') || max < min {
                    return self.fail("повтор {n,m}");
                }
                (min, max)
            }
            _ => return Ok(node),
        };
        self.i += 1;
        if matches!(
            node,
            Node::Start
                | Node::End
                | Node::Boundary { .. }
                | Node::Ahead { .. }
                | Node::Behind { .. }
        ) {
            return self.fail("повтор условия");
        }
        let greedy = !self.eat("?");
        Ok(Node::Repeat {
            node: Box::new(node),
            min,
            max,
            greedy,
        })
    }

    fn integer(&mut self) -> Result<usize, Error> {
        let from = self.i;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.i += 1;
        }
        match self.src[from..self.i].iter().collect::<String>().parse() {
            Ok(n) => Ok(n),
            Err(_) => self.fail("ожидалось число"),
        }
    }

    fn atom(&mut self) -> Result<Node, Error> {
        if self.eat("(") {
            return self.group();
        }
        if self.eat("[") {
            let class = self.class()?;
            return Ok(Node::Set(intern(&class)));
        }
        if self.eat("\\") {
            if matches!(self.peek(), Some('b' | 'B')) {
                let negative = self.peek() == Some('B');
                self.i += 1;
                return Ok(Node::Boundary {
                    negative,
                    folded: self.ignore_case && self.unicode,
                });
            }
            let class = self.escape()?;
            return Ok(self.node_of(class));
        }
        let Some(c) = self.peek() else {
            return self.fail("пусто");
        };
        self.i += 1;
        Ok(match c {
            '^' => Node::Start,
            '$' => Node::End,
            '.' => {
                let mut end_of_line = ClassUnicode::empty();
                if !self.dot_all {
                    for c in ['\n', '\r', '\u{2028}', '\u{2029}'] {
                        end_of_line.push(ClassUnicodeRange::new(c, c));
                    }
                }
                end_of_line.negate();
                Node::Set(intern(&end_of_line))
            }
            '*' | '+' | '?' | '{' | '}' | ']' => {
                self.i -= 1;
                return self.fail(format_args!("{c} без пары"));
            }
            c => {
                let class = self.folded(single(c));
                self.node_of(class)
            }
        })
    }

    /// Класс из одного символа — литерал.
    fn node_of(&self, class: ClassUnicode) -> Node {
        match class.ranges() {
            [r] if r.start() == r.end() => Node::Char(r.start()),
            _ => Node::Set(intern(&class)),
        }
    }

    fn group(&mut self) -> Result<Node, Error> {
        let look: fn(Box<Node>) -> Node = if self.eat("?:") {
            |node| *node
        } else if self.eat("?=") {
            |node| Node::Ahead {
                negative: false,
                node,
            }
        } else if self.eat("?!") {
            |node| Node::Ahead {
                negative: true,
                node,
            }
        } else if self.eat("?<=") {
            |node| Node::Behind {
                negative: false,
                node,
            }
        } else if self.eat("?<!") {
            |node| Node::Behind {
                negative: true,
                node,
            }
        } else if self.peek() == Some('?') {
            return self.fail("группа (?…) не поддержана");
        } else {
            |node| *node // обычная группа: номера групп правилам не нужны
        };
        let node = self.alternatives()?;
        if !self.eat(")") {
            return self.fail("нет )");
        }
        Ok(look(Box::new(node)))
    }

    /// Содержимое `[…]` после открывающей скобки.
    fn class(&mut self) -> Result<ClassUnicode, Error> {
        let negated = self.eat("^");
        let mut out = ClassUnicode::empty();
        loop {
            let Some(c) = self.peek() else {
                return self.fail("нет ]");
            };
            self.i += 1;
            if c == ']' {
                break;
            }
            let item = if c == '\\' {
                self.escape()?
            } else {
                self.folded(single(c))
            };
            // диапазон a-z: по обе стороны — по одному символу; «-» с краю или после класса — сам дефис
            let ranged =
                self.peek() == Some('-') && self.src.get(self.i + 1).is_some_and(|c| *c != ']');
            if !ranged {
                out.union(&item);
                continue;
            }
            self.i += 1;
            let a = if c == '\\' { self.literal(&item)? } else { c };
            let b = match self.peek() {
                Some('\\') => {
                    self.i += 1;
                    let item = self.escape()?;
                    self.literal(&item)?
                }
                Some(b) => {
                    self.i += 1;
                    b
                }
                None => return self.fail("нет ]"),
            };
            if b < a {
                return self.fail("диапазон наоборот");
            }
            out.union(&self.folded(ClassUnicode::new([ClassUnicodeRange::new(a, b)])));
        }
        if negated {
            out.negate();
        }
        Ok(out)
    }

    fn literal(&self, class: &ClassUnicode) -> Result<char, Error> {
        match class.ranges() {
            [r] if r.start() == r.end() => Ok(r.start()),
            _ => self.fail("край диапазона — не один символ"),
        }
    }

    /// То, что после `\`, как множество символов.
    fn escape(&mut self) -> Result<ClassUnicode, Error> {
        let Some(c) = self.peek() else {
            return self.fail("\\ в конце");
        };
        self.i += 1;
        let mut class = match c {
            'd' | 'D' => uni::class("[0-9]"),
            'w' | 'W' => self.folded(uni::class("[0-9A-Za-z_]")),
            's' | 'S' => uni::class(
                r"[\t\n\x0b\x0c\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]",
            ),
            'p' | 'P' => {
                if !self.unicode || !self.eat("{") {
                    return self.fail("\\p{…} — только с флагом u");
                }
                let from = self.i;
                while self.peek().is_some_and(|c| c != '}') {
                    self.i += 1;
                }
                let name: String = self.src[from..self.i].iter().collect();
                if !self.eat("}")
                    || !["L", "Lu", "N", "M", "Cf", "Script=Cyrillic", "Script=Latin"]
                        .contains(&name.as_str())
                {
                    return self.fail(format_args!("свойство \\p{{{name}}} не поддержано"));
                }
                let mut class = uni::class(&format!(r"\p{{{name}}}"));
                if c == 'P' {
                    class.negate(); // сначала дополнение, потом свёртка регистра — порядок ECMAScript для флагов iu
                }
                return Ok(self.folded(class));
            }
            'n' => single('\n'),
            'r' => single('\r'),
            't' => single('\t'),
            'u' => {
                let hex: String = if self.eat("{") {
                    let from = self.i;
                    while self.peek().is_some_and(|c| c != '}') {
                        self.i += 1;
                    }
                    self.i += 1;
                    self.src[from..(self.i - 1).min(self.src.len())]
                        .iter()
                        .collect()
                } else {
                    let to = (self.i + 4).min(self.src.len());
                    let hex = self.src[self.i..to].iter().collect();
                    self.i = to;
                    hex
                };
                match u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                    Some(c) => self.folded(single(c)),
                    None => return self.fail(format_args!("\\u{hex}")),
                }
            }
            c if "^$\\.*+?()[]{}|/-".contains(c) => single(c),
            c => return self.fail(format_args!("\\{c} не поддержан")),
        };
        if matches!(c, 'D' | 'W' | 'S') {
            class.negate();
        }
        Ok(class)
    }

    /// Флаг `i`: с `u` — простая свёртка регистра Unicode, без `u` — у правил бывает только ASCII.
    fn folded(&self, mut class: ClassUnicode) -> ClassUnicode {
        if !self.ignore_case {
            return class;
        }
        if self.unicode {
            class.case_fold_simple();
            return class;
        }
        let mut other = ClassUnicode::empty();
        for r in class.ranges() {
            for c in ('a'..='z')
                .chain('A'..='Z')
                .filter(|c| r.start() <= *c && *c <= r.end())
            {
                let c = if c.is_ascii_lowercase() {
                    c.to_ascii_uppercase()
                } else {
                    c.to_ascii_lowercase()
                };
                other.push(ClassUnicodeRange::new(c, c));
            }
        }
        class.union(&other);
        class
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chars(s: &str) -> Vec<char> {
        s.chars().collect()
    }

    /// Все совпадения строками.
    fn all(source: &str, flags: &str, text: &str) -> Vec<String> {
        let t = chars(text);
        Regex::new(source, flags)
            .unwrap()
            .find_iter(&t)
            .map(|(a, b)| t[a..b].iter().collect())
            .collect()
    }

    #[test]
    fn first_branch_wins_even_when_a_longer_one_exists() {
        assert_eq!(all("a|ab", "", "ab"), ["a"]);
        assert_eq!(all("(?:a|ab)(?![a-z])", "", "ab a"), ["ab", "a"]);
    }

    #[test]
    fn greedy_and_lazy_repeats_choose_length_like_js() {
        assert_eq!(all("<.+>", "", "<a><b>"), ["<a><b>"]);
        assert_eq!(all("<.+?>", "", "<a><b>"), ["<a>", "<b>"]);
        assert_eq!(all("(?:ab){1,2}?c?", "", "ababc"), ["ab", "abc"]);
        assert_eq!(
            all("(?:a?)*b", "", "aab"),
            ["aab"],
            "пустой повтор не зацикливается"
        );
        assert_eq!(all("x*", "", "axb"), ["", "x", "", ""]);
    }

    #[test]
    fn word_classes_are_ascii_and_cyrillic_edges_need_lookaround() {
        assert_eq!(all(r"\w+", "u", "привет abc_1"), ["abc_1"]);
        assert_eq!(
            all(r"\bab\b", "", "яabя ab"),
            ["ab", "ab"],
            "для JS кириллица — не буква слова"
        );
        assert_eq!(
            all(
                r"(?<![\p{L}\p{N}])кот(?![\p{L}\p{N}])",
                "gu",
                "скот кот, коты"
            ),
            ["кот"]
        );
        assert_eq!(all(r"\d", "u", "٣4"), ["4"], "арабские цифры — не \\d");
        assert_eq!(all(r"\s", "u", "\u{85}\u{feff}"), ["\u{feff}"]);
    }

    #[test]
    fn lookbehind_reads_right_to_left() {
        let not_a_server = r"(?<!(?:server|ip)\s*)address";
        assert_eq!(all(not_a_server, "u", "his address"), ["address"]);
        assert!(all(not_a_server, "u", "server  address, ipaddress").is_empty());
        assert_eq!(all(r"(?<=a{2,3})b", "", "ab aab aaaab"), ["b", "b"]);
        assert_eq!(all(r"(?<=^x+?)y", "", "xxy ay"), ["y"]);
        assert_eq!(all(r"(?<!(?:ab)*c)d", "", "cd ababd ababcd"), ["d"]);
        assert_eq!(
            all(r"(?<=(?=ab)a)b", "", "ab cb"),
            ["b"],
            "внутри просмотра назад — просмотр вперёд"
        );
    }

    #[test]
    fn classes_ranges_and_edge_dashes() {
        assert_eq!(all(r"[\p{N}_.-]+", "u", "a-1.2_b"), ["-1.2_"]);
        assert_eq!(all(r"[[(<]x[\])>]", "u", "[x] (x) {x}"), ["[x]", "(x)"]);
        assert_eq!(all(r"[^\p{L}]+", "u", "аб12-в"), ["12-"]);
        assert_eq!(all(r"[а-в]+", "u", "абвг"), ["абв"]);
        assert_eq!(all(r"\u0430\u{431}", "u", "аб"), ["аб"]);
    }

    #[test]
    fn ignore_case_folds_unicode_only_with_the_u_flag() {
        assert_eq!(all("сук[аи]", "iu", "СУКА суки"), ["СУКА", "суки"]);
        assert_eq!(
            all("[a-c]+k", "i", "aBCK abc\u{212a}"),
            ["aBCK"],
            "без u знак кельвина — не k"
        );
        assert_eq!(all("k", "iu", "\u{212a}"), ["\u{212a}"]);
        assert_eq!(
            all(r"\w\b", "iu", "a\u{17f}"),
            ["\u{17f}"],
            "с iu «ſ» — буква слова"
        );
        assert_eq!(all(r"\w\b", "i", "a\u{17f}"), ["a"]);
    }

    #[test]
    fn anchors_and_boundaries_hold() {
        assert_eq!(all("^(?:сук)$", "u", "сук"), ["сук"]);
        assert!(all("^(?:сук)$", "u", "сука").is_empty());
        assert!(all("^б", "u", "аб").is_empty());
        assert_eq!(all(r"\Bb", "", "ab b"), ["b"]);
    }

    #[test]
    fn unknown_syntax_is_an_error_not_a_guess() {
        for (source, flags) in [
            (r"(?<name>a)", "u"),
            (r"(a)\1", "u"),
            (r"\p{Emoji}", "u"),
            (r"\p{L}", ""),
            ("a{2,1}", ""),
            ("a", "y"),
            ("a", "m"),
            ("(a", ""),
            ("a)", ""),
            ("[a", ""),
            ("*a", ""),
        ] {
            assert!(Regex::new(source, flags).is_err(), "/{source}/{flags}");
        }
    }

    #[test]
    fn escape_makes_any_text_literal() {
        let s = "a.b*(c)[d]{1}|^$\\?+";
        assert_eq!(all(&escape(s), "u", s), [s]);
    }
}
