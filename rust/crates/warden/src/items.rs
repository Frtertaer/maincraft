//! Предметы бота и его экипировка по уровням.

use crate::mechanics::{Armor, Ticks};
use crate::voxel::Block;
use maincraft_core::Rng;
use std::ops::{Index, IndexMut};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Item {
    Arrow,
    Snowball,
    Wool,
    CobbledDeepslate,
    DeepslateBricks,
    Bread,
    Steak,
    GoldenCarrot,
    GoldenApple,
    EnchantedGoldenApple,
    HealingPotion,
    RegenerationPotion,
    SlowFallingPotion,
}

/// Сытость и насыщение от еды.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Food {
    pub nutrition: i32,
    pub saturation: f64,
    /// Можно есть и сытым.
    pub always_edible: bool,
}

impl Item {
    pub const ALL: [Item; 13] = [
        Item::Arrow,
        Item::Snowball,
        Item::Wool,
        Item::CobbledDeepslate,
        Item::DeepslateBricks,
        Item::Bread,
        Item::Steak,
        Item::GoldenCarrot,
        Item::GoldenApple,
        Item::EnchantedGoldenApple,
        Item::HealingPotion,
        Item::RegenerationPotion,
        Item::SlowFallingPotion,
    ];

    /// Из чего строить, в порядке выбора: шерсть бесшумна.
    pub const BLOCKS: [Item; 3] = [Item::Wool, Item::CobbledDeepslate, Item::DeepslateBricks];

    /// Имя, общее с модулем на JS. Зелья названы по действию и уровню.
    pub const fn id(self) -> &'static str {
        match self {
            Item::Arrow => "arrow",
            Item::Snowball => "snowball",
            Item::Wool => "wool",
            Item::CobbledDeepslate => "cobbled_deepslate",
            Item::DeepslateBricks => "deepslate_bricks",
            Item::Bread => "bread",
            Item::Steak => "steak",
            Item::GoldenCarrot => "golden_carrot",
            Item::GoldenApple => "golden_apple",
            Item::EnchantedGoldenApple => "enchanted_golden_apple",
            Item::HealingPotion => "potion_healing_2",
            Item::RegenerationPotion => "potion_regeneration_2",
            Item::SlowFallingPotion => "potion_slow_falling",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|item| item.id() == id)
    }

    /// Какой блок ставит предмет.
    pub const fn block(self) -> Option<Block> {
        match self {
            Item::Wool => Some(Block::Wool),
            Item::CobbledDeepslate => Some(Block::Cobbled),
            Item::DeepslateBricks => Some(Block::Bricks),
            _ => None,
        }
    }

    /// Что выпадает из сломанного блока (без шёлкового касания).
    pub const fn dropped_by(block: Block) -> Option<Self> {
        match block {
            Block::Deepslate | Block::Cobbled => Some(Item::CobbledDeepslate),
            Block::Bricks => Some(Item::DeepslateBricks),
            Block::Wool => Some(Item::Wool),
            _ => None,
        }
    }

    pub const fn food(self) -> Option<Food> {
        let (nutrition, saturation, always_edible) = match self {
            Item::Bread => (5, 6.0, false),
            Item::Steak => (8, 12.8, false),
            Item::GoldenCarrot => (6, 14.4, false),
            Item::GoldenApple | Item::EnchantedGoldenApple => (4, 9.6, true),
            _ => return None,
        };
        Some(Food {
            nutrition,
            saturation,
            always_edible,
        })
    }
}

/// Сколько чего в инвентаре.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Inventory([i32; Item::ALL.len()]);

impl Inventory {
    pub fn with(items: &[(Item, i32)]) -> Self {
        let mut inventory = Self::default();
        for &(item, count) in items {
            inventory[item] = count;
        }
        inventory
    }

    pub fn has(&self, item: Item) -> bool {
        self[item] > 0
    }
}

impl Index<Item> for Inventory {
    type Output = i32;

    fn index(&self, item: Item) -> &i32 {
        &self.0[item as usize]
    }
}

impl IndexMut<Item> for Inventory {
    fn index_mut(&mut self, item: Item) -> &mut i32 {
        &mut self.0[item as usize]
    }
}

/// Что бот делает предметом в руке.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Use {
    Bow,
    Eat(Item),
    Drink(Item),
}

impl Use {
    /// Сколько тиков есть или пить.
    pub const CONSUME_TICKS: Ticks = 32;

    pub const ALL: [Use; 9] = [
        Use::Bow,
        Use::Eat(Item::Bread),
        Use::Eat(Item::Steak),
        Use::Eat(Item::GoldenCarrot),
        Use::Eat(Item::GoldenApple),
        Use::Eat(Item::EnchantedGoldenApple),
        Use::Drink(Item::HealingPotion),
        Use::Drink(Item::RegenerationPotion),
        Use::Drink(Item::SlowFallingPotion),
    ];

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|u| u.id() == id)
    }

    /// Имя, общее с модулем на JS: `bow`, `eat:<предмет>`, `drink:<предмет>`.
    pub fn id(self) -> String {
        match self {
            Use::Bow => "bow".to_string(),
            Use::Eat(item) => format!("eat:{}", item.id()),
            Use::Drink(item) => format!("drink:{}", item.id()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pickaxe {
    /// `Tiers.*.speed`.
    pub speed: f64,
    /// Уровень Эффективности.
    pub efficiency: i32,
}

impl Pickaxe {
    /// По материалу; незнакомый копает как рукой.
    pub fn new(material: &str, efficiency: i32) -> Self {
        let speed = match material {
            "wooden" => 2.0,
            "stone" => 4.0,
            "iron" => 6.0,
            "diamond" => 8.0,
            "netherite" => 9.0,
            "golden" => 12.0,
            _ => 1.0,
        };
        Self { speed, efficiency }
    }

    /// Тиков на блок, для которого кирка — нужный инструмент (`Player.getDestroySpeed`).
    fn dig_ticks(self, hardness: f64, on_ground: bool) -> f64 {
        let mut speed = self.speed;
        if self.efficiency > 0 {
            speed += f64::from(self.efficiency * self.efficiency + 1);
        }
        if !on_ground {
            speed /= 5.0;
        }
        let per_tick = speed / hardness / 30.0;
        if per_tick >= 1.0 {
            0.0
        } else {
            (1.0 / per_tick).ceil()
        }
    }
}

/// Сколько тиков ломать блок; None — нечего или нельзя. Без кирки камень поддаётся втрое с лишним хуже.
pub fn dig_ticks(block: Block, pickaxe: Option<Pickaxe>, on_ground: bool) -> Option<f64> {
    let hardness = block.hardness()?;
    let by_hand = |k: f64| (k * hardness / if on_ground { 1.0 } else { 0.2 }).ceil();
    Some(match pickaxe {
        _ if !block.needs_pickaxe() => by_hand(30.0),
        Some(p) => p.dig_ticks(hardness, on_ground),
        None => by_hand(100.0),
    })
}

/// Уровень экипировки.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tier {
    /// Железо, лук, снежки, шерсть.
    T0,
    /// Алмаз с Защитой, золотые яблоки, до одного тотема.
    T1,
    /// Незерит, Сила V с Бесконечностью, зелья, тотемы.
    T2,
}

impl Tier {
    pub const ALL: [Tier; 3] = [Tier::T0, Tier::T1, Tier::T2];

    pub const fn id(self) -> &'static str {
        match self {
            Tier::T0 => "T0",
            Tier::T1 => "T1",
            Tier::T2 => "T2",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.id() == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Loadout {
    pub armor: Armor,
    /// Сумма уровней Защиты по четырём предметам.
    pub protection: i32,
    pub feather_falling: i32,
    /// Уровень Силы.
    pub power: i32,
    pub infinity: bool,
    /// None — кирки нет: камень ломается рукой.
    pub pickaxe: Option<Pickaxe>,
    pub totems: i32,
    pub items: Inventory,
}

impl Loadout {
    /// Комплект уровня tier; количества — от генератора.
    pub fn random(tier: Tier, rng: &mut Rng) -> Self {
        let common = [
            (Item::Snowball, 16),
            (Item::Wool, 64),
            (Item::CobbledDeepslate, 64),
        ];
        match tier {
            Tier::T0 => {
                let power = rng.int(0, 2);
                let mut items = Inventory::with(&common);
                items[Item::Arrow] = rng.int(96, 192);
                items[Item::Steak] = 16;
                items[Item::GoldenApple] = rng.int(0, 2);
                Self {
                    armor: Armor::IRON,
                    protection: 0,
                    feather_falling: 0,
                    power,
                    infinity: false,
                    pickaxe: Some(Pickaxe::new("iron", 0)),
                    totems: 0,
                    items,
                }
            }
            Tier::T1 => {
                let protection = rng.int(2, 4) * 4;
                let feather_falling = rng.int(0, 4);
                let power = rng.int(2, 4);
                let pickaxe = Pickaxe::new("diamond", rng.int(2, 5));
                let totems = rng.int(0, 1);
                let mut items = Inventory::with(&common);
                items[Item::Arrow] = rng.int(128, 256);
                items[Item::GoldenCarrot] = 24;
                items[Item::GoldenApple] = rng.int(2, 5);
                Self {
                    armor: Armor::DIAMOND,
                    protection,
                    feather_falling,
                    power,
                    infinity: false,
                    pickaxe: Some(pickaxe),
                    totems,
                    items,
                }
            }
            Tier::T2 => {
                let totems = rng.int(1, 3);
                let mut items = Inventory::with(&common);
                items[Item::Arrow] = 1;
                items[Item::GoldenCarrot] = 32;
                items[Item::GoldenApple] = rng.int(4, 8);
                items[Item::EnchantedGoldenApple] = rng.int(1, 2);
                items[Item::HealingPotion] = rng.int(2, 4);
                items[Item::RegenerationPotion] = rng.int(1, 2);
                items[Item::SlowFallingPotion] = rng.int(1, 2);
                Self {
                    armor: Armor::NETHERITE,
                    protection: 16,
                    feather_falling: 4,
                    power: 5,
                    infinity: true,
                    pickaxe: Some(Pickaxe::new("netherite", 5)),
                    totems,
                    items,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip() {
        for item in Item::ALL {
            assert_eq!(Item::from_id(item.id()), Some(item));
        }
        for using in Use::ALL {
            assert_eq!(Use::from_id(&using.id()), Some(using));
        }
        assert_eq!(Use::from_id("eat:arrow"), None);
    }

    #[test]
    fn everything_edible_can_be_eaten() {
        for item in Item::ALL {
            let is_listed = Use::ALL.contains(&Use::Eat(item));
            assert_eq!(is_listed, item.food().is_some(), "{item:?}");
        }
    }

    #[test]
    fn stone_yields_to_a_pickaxe() {
        let iron = Some(Pickaxe::new("iron", 0));
        assert_eq!(dig_ticks(Block::Deepslate, iron, true), Some(15.0));
        assert_eq!(dig_ticks(Block::Deepslate, iron, false), Some(75.0));
        assert_eq!(dig_ticks(Block::Deepslate, None, true), Some(300.0));
        assert_eq!(dig_ticks(Block::Wool, iron, true), Some(24.0));
        assert_eq!(dig_ticks(Block::Bedrock, iron, true), None);
    }

    #[test]
    fn better_tiers_carry_more() {
        let make = |t| Loadout::random(t, &mut Rng::new("loadout"));
        let [t0, t1, t2] = Tier::ALL.map(make);
        assert!(t0.protection < t1.protection && t1.protection <= t2.protection);
        assert!(t2.infinity && t2.totems > 0 && t2.items.has(Item::HealingPotion));
    }
}
