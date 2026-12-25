//! Команда в тексте доната (порт `modules/chaos-director/src/commands.js`): первое слово с «!» в любом месте
//! сообщения, аргументы — до следующей команды. «!немезида хитрость Гриша», «!проклятие хотбар», «!насмешка текст».

use crate::catalog::{Archetype, Curse, Effect, Trait};
use maincraft_moderation::text::head;
use maincraft_moderation::uni;

const EFFECT_WORDS: [(Effect, &[&str]); 6] = [
    (Effect::Nemesis, &["немезида", "немезис", "nemesis"]),
    (
        Effect::MenaceSurge,
        &["угроза", "страх", "паника", "menace", "panic", "fear"],
    ),
    (
        Effect::WardenLure,
        &["приманка", "варден", "lure", "warden"],
    ),
    (Effect::InventoryCurse, &["проклятие", "подмена", "curse"]),
    (Effect::BossMutation, &["мутация", "mutation", "mutate"]),
    (Effect::Taunt, &["насмешка", "дразнилка", "taunt"]),
];

const TRAIT_WORDS: [(Trait, &[&str]); 8] = [
    (
        Trait::Aggression,
        &[
            "агрессия",
            "агрессивный",
            "агрессивная",
            "злой",
            "злая",
            "aggression",
            "aggressive",
        ],
    ),
    (
        Trait::Cunning,
        &["хитрость", "хитрый", "хитрая", "cunning", "sly"],
    ),
    (
        Trait::Sadism,
        &["садизм", "садист", "садистка", "sadism", "sadist"],
    ),
    (
        Trait::Vengefulness,
        &[
            "месть",
            "мстительность",
            "мститель",
            "мстительный",
            "revenge",
            "vengeful",
        ],
    ),
    (
        Trait::Cowardice,
        &["трусость", "трус", "трусиха", "coward", "cowardice"],
    ),
    (Trait::Thrill, &["азарт", "азартный", "thrill", "reckless"]),
    (
        Trait::Teamwork,
        &["стая", "командность", "вожак", "pack", "teamwork"],
    ),
    (
        Trait::Curiosity,
        &["любопытство", "любопытный", "curious", "curiosity"],
    ),
];

const MUTATION_WORDS: [(Archetype, &[&str]); 3] = [
    (Archetype::Berserker, &["берсерк", "berserk", "berserker"]),
    (Archetype::Stalker, &["сталкер", "stalker"]),
    (
        Archetype::FoodHunter,
        &["охотник", "еда", "голод", "food", "hunter", "food_hunter"],
    ),
];

const CURSE_WORDS: [(Curse, &[&str]); 2] = [
    (
        Curse::RottenFood,
        &["еда", "гниль", "тухлятина", "food", "rotten"],
    ),
    (
        Curse::ShuffleHotbar,
        &["хотбар", "перемешать", "путаница", "hotbar", "shuffle"],
    ),
];

/// Аргументы команды. Имя немезиды и текст насмешки — свободный текст зрителя: словарём их не проверить, и они
/// попадают в мир и на оверлей. Остальное — слова из словарей.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawArgs {
    pub nature: Option<Trait>,
    pub archetype: Option<Archetype>,
    pub curse: Option<Curse>,
    pub name: Option<String>,
    pub text: Option<String>,
}

impl RawArgs {
    pub fn has_free_text(&self) -> bool {
        self.name.is_some() || self.text.is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    pub effect: Effect,
    pub args: RawArgs,
}

fn norm(s: &str) -> String {
    s.to_lowercase().replace('ё', "е")
}

fn lookup<K: Copy>(table: &[(K, &[&str])], word: &str) -> Option<K> {
    table
        .iter()
        .find(|(_, words)| words.contains(&word))
        .map(|(k, _)| *k)
}

/// Слово аргумента по словарю: без регистра и знаков препинания.
fn argument<K: Copy>(table: &[(K, &[&str])], word: &str) -> Option<K> {
    let keep = |c: &char| uni::is_letter(*c) || uni::is_number(*c) || matches!(c, '_' | '-');
    lookup(table, &norm(word).chars().filter(keep).collect::<String>())
}

/// Первое слово команды и текст после него.
fn command_word(text: &str) -> Option<(&str, &str)> {
    let word = |c: char| uni::is_letter(c) || uni::is_number(c) || c == '_';
    let edge = |c: char| uni::is_space(c) || matches!(c, ',' | '.' | ';' | ':' | '(' | ')');
    text.match_indices('!').find_map(|(at, _)| {
        let before = text[..at].chars().next_back();
        let tail = &text[at + 1..];
        let end = tail.find(|c| !word(c)).unwrap_or(tail.len());
        (before.is_none_or(edge) && end > 0).then(|| tail.split_at(end))
    })
}

pub fn parse_command(message: &str) -> Option<Command> {
    let (word, tail) = command_word(message)?;
    let effect = lookup(&EFFECT_WORDS, &norm(word))?;
    let mut rest: Vec<&str> = tail
        .split(uni::is_space)
        .filter(|w| !w.is_empty())
        .take_while(|w| !w.starts_with('!'))
        .collect();
    let mut args = RawArgs::default();
    let free = |rest: &[&str], max: usize| {
        Some(head(&rest.join(" "), max).to_string()).filter(|s| !s.is_empty())
    };
    match effect {
        Effect::Nemesis => {
            if let Some(i) = rest
                .iter()
                .position(|w| argument(&TRAIT_WORDS, w).is_some())
            {
                args.nature = argument(&TRAIT_WORDS, rest.remove(i));
            }
            args.name = free(&rest, 40);
        }
        Effect::BossMutation => {
            args.archetype = rest.iter().find_map(|w| argument(&MUTATION_WORDS, w))
        }
        Effect::InventoryCurse => args.curse = rest.iter().find_map(|w| argument(&CURSE_WORDS, w)),
        Effect::Taunt => args.text = free(&rest, 200),
        Effect::MenaceSurge | Effect::WardenLure => {}
    }
    Some(Command { effect, args })
}

/// Команда без свободного текста: «!немезида хитрость Гриша» → «!немезида хитрость». Остаются слова словарей.
pub fn command_only(message: &str) -> String {
    let Some(Command { effect, args }) = parse_command(message) else {
        return String::new();
    };
    fn first<K: Copy + PartialEq>(table: &[(K, &[&'static str])], key: K) -> Option<&'static str> {
        table
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, words)| words[0])
    }
    let extra = args
        .nature
        .and_then(|k| first(&TRAIT_WORDS, k))
        .or_else(|| args.archetype.and_then(|k| first(&MUTATION_WORDS, k)))
        .or_else(|| args.curse.and_then(|k| first(&CURSE_WORDS, k)));
    let word = first(&EFFECT_WORDS, effect).unwrap_or_default();
    match extra {
        Some(extra) => format!("!{word} {extra}"),
        None => format!("!{word}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_is_found_anywhere_with_its_arguments() {
        let c = parse_command("Привет! !Немезида, хитрая Гриша Кот !угроза").unwrap();
        assert_eq!(
            (c.effect, c.args.nature, c.args.name.as_deref()),
            (Effect::Nemesis, Some(Trait::Cunning), Some(", Гриша Кот"))
        );
        assert_eq!(
            parse_command("(!проклятие ХОТБАР!)").unwrap().args.curse,
            Some(Curse::ShuffleHotbar)
        );
        assert_eq!(parse_command("а!угроза"), None);
        assert_eq!(
            parse_command("!голосование"),
            None,
            "голосований у сервиса нет"
        );
        assert_eq!(
            parse_command("!! !страх").unwrap().effect,
            Effect::MenaceSurge
        );
    }

    #[test]
    fn command_only_drops_free_text() {
        assert_eq!(command_only("!немезида хитрая Гриша"), "!немезида хитрость");
        assert_eq!(command_only("ку !насмешка ха-ха"), "!насмешка");
        assert_eq!(command_only("просто так"), "");
    }
}
