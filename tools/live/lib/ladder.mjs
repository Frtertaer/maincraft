// Лестница прохождения: вехи, которые стенд видит по событиям сервера, а не по словам бота.
const has = (items, re, n = 1) => (items || []).filter((i) => re.test(i.id)).reduce((s, i) => s + i.count, 0) >= n;

// adv — достижение, о котором объявил сервер; truth — инвентарь из `data get`.
export const LADDER = [
  { id: "wood", title: "дерево", truth: (t) => has(t.items, /_log$|_planks$|^crafting_table$|^wooden_|^stick$/) },
  { id: "stone", title: "каменная кирка", adv: "Getting an Upgrade" },
  { id: "iron", title: "первый слиток", adv: "Acquire Hardware" },
  { id: "iron_pick", title: "железная кирка", adv: "Isn't It Iron Pick" },
  { id: "kit", title: "ведро и огниво", truth: (t) => has(t.items, /^(water_|lava_)?bucket$/) && has(t.items, /^(flint_and_steel|fire_charge)$/) },
  { id: "armor", title: "железная броня и щит", truth: (t) => ["iron_helmet", "iron_chestplate", "iron_leggings", "iron_boots", "shield"].every((n) => has(t.items, new RegExp(`^${n}$`))) },
  { id: "nether", title: "вход в Нижний мир", adv: "We Need to Go Deeper" },
  { id: "nether60", title: "минута в Нижнем мире" }, // ставит стенд: 60 секунд подряд живой в Нижнем мире
  { id: "fortress", title: "крепость", adv: "A Terrible Fortress" },
  { id: "rod", title: "первый стержень", adv: "Into Fire" },
  { id: "rods7", title: "7 стержней", truth: (t) => has(t.items, /^blaze_rod$/, 7) },
  { id: "pearls12", title: "12 жемчужин или глаз", truth: (t) => has(t.items, /^(ender_pearl|ender_eye)$/, 12) },
  { id: "stronghold", title: "портальная крепость", adv: "Eye Spy" },
  { id: "end", title: "вход в Край", adv: "The End?" },
  { id: "dragon", title: "дракон убит", adv: "Free the End" },
];
export const title = (id) => LADDER.find((l) => l.id === id)?.title || id;
export const best = (milestones) => [...LADDER].reverse().find((l) => milestones?.[l.id] != null) || null;
