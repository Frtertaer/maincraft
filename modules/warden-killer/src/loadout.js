/**
 * Экипировка по уровням: T0 — железо, лук, снежки, шерсть; T1 — алмаз с Защитой, золотые яблоки, до одного тотема;
 * T2 — незерит, Сила V с Бесконечностью, зелья, зачарованные яблоки, тотемы. Конкретные количества — от сида.
 */
import { ARMOR_TIERS } from "./mechanics.js";

export const TIERS = ["T0", "T1", "T2"];

/**
 * @param {"T0"|"T1"|"T2"} tier
 * @param {import("../../core/src/rng.js").Rng} rng
 */
export function makeLoadout(tier, rng) {
  if (tier === "T0") {
    return {
      tier,
      armorName: "iron",
      armor: ARMOR_TIERS.iron,
      protection: 0,
      featherFalling: 0,
      bow: { power: rng.int(0, 2), infinity: false },
      pickaxe: { tier: "iron", efficiency: 0 },
      totems: 0,
      items: {
        arrow: rng.int(96, 192),
        snowball: 16,
        wool: 64,
        cobbled_deepslate: 64,
        steak: 16,
        golden_apple: rng.int(0, 2),
      },
    };
  }
  if (tier === "T1") {
    const prot = rng.int(2, 4);
    return {
      tier,
      armorName: "diamond",
      armor: ARMOR_TIERS.diamond,
      protection: prot * 4,
      featherFalling: rng.int(0, 4),
      bow: { power: rng.int(2, 4), infinity: false },
      pickaxe: { tier: "diamond", efficiency: rng.int(2, 5) },
      totems: rng.int(0, 1),
      items: {
        arrow: rng.int(128, 256),
        snowball: 16,
        wool: 64,
        cobbled_deepslate: 64,
        golden_carrot: 24,
        golden_apple: rng.int(2, 5),
      },
    };
  }
  return {
    tier: "T2",
    armorName: "netherite",
    armor: ARMOR_TIERS.netherite,
    protection: 16,
    featherFalling: 4,
    bow: { power: 5, infinity: true },
    pickaxe: { tier: "netherite", efficiency: 5 },
    totems: rng.int(1, 3),
    items: {
      arrow: 1,
      snowball: 16,
      wool: 64,
      cobbled_deepslate: 64,
      golden_carrot: 32,
      golden_apple: rng.int(4, 8),
      enchanted_golden_apple: rng.int(1, 2),
      potion_healing_2: rng.int(2, 4),
      potion_regeneration_2: rng.int(1, 2),
      potion_slow_falling: rng.int(1, 2),
    },
  };
}
