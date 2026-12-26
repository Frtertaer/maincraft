//! Правила фильтра. Источник один — `modules/moderation/src/rules.js`; `scripts/gen-rust-rules.mjs` выписывает
//! собранные выражения в `rules.json`, здесь файл вшит в программу и разобран один раз.

use crate::category::Category;
use crate::jsre::Regex;
use crate::normalize::wild_source;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::LazyLock;

/// `[исходник, флаги]` регулярного выражения JavaScript.
#[derive(Deserialize)]
struct Source(String, String);

impl Source {
    fn compile(&self) -> Regex {
        Regex::new(&self.0, &self.1).unwrap_or_else(|e| panic!("rules.json: {e}"))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    categories: Vec<CategoryRow>,
    target_words: Vec<String>,
    target_stems: Vec<String>,
    impersonation_names: Vec<String>,
    text: TextRow,
    date_like: Source,
    classifier_system: String,
    fold: FoldTables,
    numbers: NumberTables,
    ru: LangRow,
    en: LangRow,
    raws: Vec<RawRow>,
}

#[derive(Deserialize)]
struct CategoryRow {
    id: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextRow {
    url: Source,
    mention: Source,
    profanity: Source,
    out_of_role: Source,
}

#[derive(Deserialize)]
struct LangRow {
    words: Vec<WordRow>,
    phrases: Vec<WordRow>,
    nears: Vec<NearRow>,
}

#[derive(Deserialize)]
struct WordRow {
    id: String,
    cat: String,
    conf: f64,
    target: bool,
    untargeted: Option<f64>,
    #[serde(default)]
    end: bool,
    re: Source,
}

#[derive(Deserialize)]
struct NearRow {
    id: String,
    cat: String,
    conf: f64,
    window: usize,
    mark: Option<usize>,
    ordered: bool,
    res: Vec<Source>,
    soft: Option<Source>,
}

#[derive(Deserialize)]
struct RawRow {
    id: String,
    cat: String,
    conf: f64,
    view: View,
    valid: Option<Valid>,
    re: Source,
}

/// Таблицы свёртки букв (normalize.rs).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldTables {
    /// Похожие символы других алфавитов, которых NFKD не раскладывает.
    pub homo: HashMap<char, String>,
    /// Кириллица, которая выглядит как другая кириллица.
    pub native: HashMap<char, char>,
    /// Латиница в кириллическом слове.
    pub l2c: HashMap<char, Vec<String>>,
    /// Кириллица в латинском слове.
    pub c2l: HashMap<char, Vec<String>>,
    /// Цифры и знаки вместо букв: в кириллице и в латинице.
    pub leet_c: HashMap<char, Vec<String>>,
    pub leet_l: HashMap<char, Vec<String>>,
    /// Знаки, которые внутри слова стоят вместо букв; скрытые буквы; знаки, что с краю слова — пунктуация.
    pub leet: Vec<char>,
    pub wild: Vec<char>,
    pub edge: Vec<char>,
}

/// Числа словами (numerals.rs).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NumberTables {
    pub values: HashMap<String, u32>,
    pub zero_inside: Vec<String>,
    pub repeat: HashMap<String, usize>,
    pub hundred: String,
}

/// На каком виде текста ищет правило «по всему тексту».
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum View {
    /// Сырой вид: нижний регистр без диакритики и невидимых символов.
    Raw,
    /// Латинский двойник («vк.cс» → «vk.cc»).
    Lat,
    Both,
}

/// Уверенность по самому совпадению.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Valid {
    #[serde(rename = "cardConf")]
    Card,
    #[serde(rename = "phoneConf")]
    Phone,
}

/// Уверенность правила: с адресатом («ты», «стример») и без него. None — без адресата не срабатывает.
#[derive(Debug, Clone, Copy)]
pub struct Confidence {
    conf: f64,
    untargeted: Option<f64>,
}

impl Confidence {
    pub fn fixed(conf: f64) -> Self {
        Self {
            conf,
            untargeted: Some(conf),
        }
    }

    pub fn of(self, targeted: bool) -> Option<f64> {
        if targeted {
            Some(self.conf)
        } else {
            self.untargeted
        }
    }
}

/// Правило на одно слово или на фразу.
#[derive(Debug, Clone)]
pub struct WordRule {
    pub id: String,
    pub cat: Category,
    pub conf: Confidence,
    /// Корень закрывает слово целиком (выражение кончается на `$`).
    pub end: bool,
    pub re: Regex,
    /// То же для вариантов слова с «*» (у правил на фразу нет).
    pub wild: Option<Regex>,
}

/// Признаки в окне слов, в любом порядке.
#[derive(Debug)]
pub struct NearRule {
    pub id: String,
    pub cat: Category,
    pub conf: f64,
    pub window: usize,
    pub mark: Option<usize>,
    pub ordered: bool,
    pub res: Vec<Regex>,
    pub soft: Option<Regex>,
}

/// Правило по всему тексту: ссылки, почта, телефоны, карты.
#[derive(Debug)]
pub struct RawRule {
    pub id: String,
    pub cat: Category,
    pub conf: f64,
    pub view: View,
    pub valid: Option<Valid>,
    pub re: Regex,
}

#[derive(Debug)]
pub struct Lang {
    pub words: Vec<WordRule>,
    pub phrases: Vec<WordRule>,
    pub nears: Vec<NearRule>,
}

/// Собранные правила.
#[derive(Debug)]
pub struct Rules {
    /// Названия категорий в порядке [`Category::ALL`].
    pub titles: Vec<String>,
    pub target_words: Vec<String>,
    pub target_stems: Vec<String>,
    pub impersonation_names: Vec<String>,
    pub url: Regex,
    pub mention: Regex,
    pub profanity: Regex,
    pub out_of_role: Regex,
    pub date_like: Regex,
    /// Запрос классификатору.
    pub classifier_system: String,
    pub fold: FoldTables,
    pub numbers: NumberTables,
    /// Русские и английские словари.
    pub langs: [Lang; 2],
    pub raws: Vec<RawRule>,
}

static RULES: LazyLock<Rules> = LazyLock::new(load);

/// Правила процесса; первый вызов собирает их (десятки миллисекунд — зовите при старте).
pub fn rules() -> &'static Rules {
    &RULES
}

fn category(id: &str) -> Category {
    Category::parse(id).unwrap_or_else(|| panic!("rules.json: неизвестная категория {id}"))
}

/// Правила на слово; `wild` — ещё и выражения для слов с «*».
fn words(rows: Vec<WordRow>, wild: bool) -> Vec<WordRule> {
    rows.into_iter()
        .map(|r| WordRule {
            cat: category(&r.cat),
            conf: Confidence {
                conf: r.conf,
                untargeted: if r.target { r.untargeted } else { Some(r.conf) },
            },
            end: r.end,
            re: r.re.compile(),
            wild: wild.then(|| Source(wild_source(&r.re.0), r.re.1.clone()).compile()),
            id: r.id,
        })
        .collect()
}

fn lang(row: LangRow) -> Lang {
    Lang {
        words: words(row.words, true),
        phrases: words(row.phrases, false),
        nears: row
            .nears
            .into_iter()
            .map(|r| NearRule {
                cat: category(&r.cat),
                conf: r.conf,
                window: r.window,
                mark: r.mark,
                ordered: r.ordered,
                res: r.res.iter().map(Source::compile).collect(),
                soft: r.soft.as_ref().map(Source::compile),
                id: r.id,
            })
            .collect(),
    }
}

fn load() -> Rules {
    let file: File =
        serde_json::from_str(include_str!("../rules.json")).expect("rules.json разбирается");
    let ids: Vec<&str> = file.categories.iter().map(|c| c.id.as_str()).collect();
    let known: Vec<&str> = Category::ALL.iter().map(|c| c.id()).collect();
    assert_eq!(ids, known, "категории rules.json и category.rs");
    Rules {
        titles: file.categories.into_iter().map(|c| c.title).collect(),
        target_words: file.target_words,
        target_stems: file.target_stems,
        impersonation_names: file.impersonation_names,
        url: file.text.url.compile(),
        mention: file.text.mention.compile(),
        profanity: file.text.profanity.compile(),
        out_of_role: file.text.out_of_role.compile(),
        date_like: file.date_like.compile(),
        classifier_system: file.classifier_system,
        fold: file.fold,
        numbers: file.numbers,
        langs: [lang(file.ru), lang(file.en)],
        raws: file
            .raws
            .into_iter()
            .map(|r| RawRule {
                cat: category(&r.cat),
                conf: r.conf,
                view: r.view,
                valid: r.valid,
                re: r.re.compile(),
                id: r.id,
            })
            .collect(),
    }
}
