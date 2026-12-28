/** Inventory questions and choices: counts, best tool, weapon, armour, food. Names only, never numeric ids. */
import { Clicks } from "./craft.js";
const CLAY = ["", "white_", "orange_", "magenta_", "light_blue_", "yellow_", "lime_", "pink_", "gray_", "light_gray_", "cyan_", "purple_", "blue_", "brown_", "green_", "red_", "black_"].map((p) => `${p}terracotta`);
const FILL = ["cobblestone", "cobbled_deepslate", "netherrack", "dirt", "stone", "deepslate", "andesite", "diorite", "granite", "tuff", "blackstone", "basalt", "end_stone", "calcite", "coarse_dirt", "smooth_basalt", "soul_soil", "nether_bricks", ...CLAY, "sandstone", "red_sandstone", "rooted_dirt", "mud", "packed_mud", "nether_wart_block", "warped_wart_block"];
export const TOOLSTONE = ["blackstone", "cobbled_deepslate", "cobblestone"];
/** Stands against a ghast's ball and makes no pickaxe. */
export const HARD = ["basalt", "smooth_basalt", "nether_bricks", "andesite", "diorite", "granite", "tuff", "deepslate", "stone", "end_stone", ...CLAY];
const WOOD = /_(planks|log|wood)$/;
const ARMOR = { head: ["netherite_helmet", "diamond_helmet", "iron_helmet", "turtle_helmet", "chainmail_helmet", "golden_helmet", "leather_helmet"], torso: ["netherite_chestplate", "diamond_chestplate", "iron_chestplate", "chainmail_chestplate", "golden_chestplate", "leather_chestplate"], legs: ["netherite_leggings", "diamond_leggings", "iron_leggings", "chainmail_leggings", "golden_leggings", "leather_leggings"], feet: ["netherite_boots", "diamond_boots", "iron_boots", "chainmail_boots", "golden_boots", "leather_boots"] };
const WEAPONS = ["netherite_sword", "diamond_sword", "netherite_axe", "diamond_axe", "iron_sword", "iron_axe", "stone_sword", "stone_axe", "wooden_sword", "golden_sword", "wooden_axe", "iron_pickaxe", "stone_pickaxe"];
const JUNK = /^(sand|red_sand|clay_ball|snowball|.*_sapling|.*_seeds|.*_dye|leather|bone|gunpowder|rotten_flesh|spider_eye|.*_leaves|pointed_dripstone|dripstone_block|lapis_lazuli|redstone|raw_copper|emerald|amethyst_shard|moss_.*|glow_.*|poppy|dandelion|.*_tulip|egg|ink_sac|wooden_.*|calcite|.*_wool|quartz|gold_nugget|flint_dup)$/;
/**
 * What the run can use at all. In the badlands six colours of clay filled the bag to the last slot, no stick could be made of ninety logs any
 * more and the run ended with "no materials": what is neither here nor food nor a block to build with goes first, whatever it is called.
 */
const USEFUL = /^(iron|diamond|netherite|stone|golden|chainmail|leather)_(pickaxe|axe|sword|shovel|helmet|chestplate|leggings|boots)$|_(planks|log|wood|stem|hyphae|boat|raft|bed|bucket|arrow|potion|apple)$|^(bucket|stick|coal|charcoal|diamond|iron_ingot|gold_ingot|raw_iron|raw_gold|.*iron_ore|flint|flint_and_steel|fire_charge|obsidian|furnace|crafting_table|shield|blaze_.*|ender_.*|string|feather|arrow|bow|crossbow|torch|soul_torch|gravel|ladder|cobweb|hay_block|potion|glass_bottle|iron_bars|totem_of_undying|elytra)$/;
/** When not even a handful of rubble is left to throw out: the things that will be missed least. */
const LEAST = /^(gravel|glass_bottle|raw_gold|gold_ingot|golden_.*(sword|shovel|hoe|axe|helmet|chestplate|leggings|boots)|torch|soul_torch|cobweb|iron_bars|ladder|stone_sword|stone_shovel|string|charcoal)$/;
const BAD_FOOD = new Set(["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "chicken", "suspicious_stew", "chorus_fruit", "golden_apple", "enchanted_golden_apple"]);

export class Inv {
  constructor(ctx) { this.ctx = ctx; }
  get items() { return this.ctx.bot.inventory.items(); }

  match(what) {
    if (what instanceof RegExp) return (n) => what.test(n);
    if (Array.isArray(what)) { const s = new Set(what); return (n) => s.has(n); }
    return (n) => n === what;
  }
  count(what) {
    const m = this.match(what);
    let c = this.items.reduce((s, i) => s + (m(i.name) ? i.count : 0), 0);
    const off = this.ctx.bot.inventory.slots[45];
    if (off && m(off.name)) c += off.count;
    return c;
  }
  has(what, n = 1) { return this.count(what) >= n; }
  find(what) { const m = this.match(what); return this.items.find((i) => m(i.name)) ?? null; }

  /** bot.reserve: so many blocks of tool stone are not for building (a stage sets it where no new stone is to be had). */
  fill() {
    // against a ghast only stone counts: its ball blows netherrack away, wall and floor alike
    if (this.ctx.hard) { const h = this.find(HARD) ?? (this.count(TOOLSTONE) > 40 ? this.find(TOOLSTONE) : null); if (h) return h; }
    const keep = this.ctx.bot.reserve ?? 0;
    const list = !keep ? FILL : [...FILL.filter((n) => !TOOLSTONE.includes(n)), ...(this.pressed() || this.count(TOOLSTONE) > keep ? TOOLSTONE : [])];
    for (const n of list) { const it = this.find(n); if (it) return it; }
    return this.pressed() ? this.find(WOOD) : null;
  }
  countBlocks() { return this.pressed() ? this.count(FILL) + this.count(WOOD) : this.count(FILL) - Math.min(this.ctx.bot.reserve ?? 0, this.count(TOOLSTONE)); }
  /** With a mob at the throat logs and planks are walls as good as any. */
  pressed() { return !this.ctx.survive.enabled; }

  usesLeft(item) {
    const max = item.maxDurability ?? this.ctx.cells.mc.itemsByName[item.name]?.maxDurability;
    return max ? max - (item.durabilityUsed ?? 0) : Infinity;
  }

  /** Best carried item for a block state: must drop the block if anything can, then fastest, then cheapest. */
  toolFor(state, { mustHarvest = false } = {}) {
    const C = this.ctx.cells;
    let best = null, bestT = C.digTicks(state, null), bestH = C.harvests(state, null);
    // the last good pickaxe is not worn down on plain rock while a stone one is there
    const spare = this.items.find((i) => i.name === "stone_pickaxe" && this.usesLeft(i) > 1);
    const thrifty = spare && C.harvests(state, spare);
    for (const it of this.items) {
      if (thrifty && /^(iron|diamond)_pickaxe$/.test(it.name) && this.usesLeft(it) < 130) continue;
      if (!/_(pickaxe|axe|shovel|sword|hoe)$|^shears$/.test(it.name)) continue;
      if (this.usesLeft(it) <= 1) continue;
      const t = C.digTicks(state, it), h = C.harvests(state, it);
      const better = h !== bestH ? h : t !== bestT ? t < bestT : best && rank(it.name) < rank(best.name);
      if (better) { best = it; bestT = t; bestH = h; }
    }
    if (mustHarvest && !bestH) return undefined;
    return best;
  }

  weapon() { for (const n of WEAPONS) { const it = this.items.find((i) => i.name === n && this.usesLeft(i) > 1); if (it) return it; } return null; }

  foodPoints(item) { return this.ctx.cells.mc.foodsByName?.[item.name]?.foodPoints ?? 0; }
  /** Best thing to eat now. `safe` skips raw chicken, flesh and the apples kept for emergencies. */
  food({ safe = true } = {}) {
    let best = null;
    for (const it of this.items) {
      const p = this.foodPoints(it);
      if (!p || (safe && BAD_FOOD.has(it.name))) continue;
      if (!best || p > this.foodPoints(best)) best = it;
    }
    return best;
  }
  /** Total nourishment carried, in hunger points. */
  foodBank({ skip = {} } = {}) { return this.items.reduce((s, i) => s + (BAD_FOOD.has(i.name) || i.name in skip ? 0 : this.foodPoints(i) * i.count), 0); }

  /** Put on the best armour and shield. Cheap to call often. */
  async wear({ goldFeet = false } = {}) {
    const { bot } = this.ctx;
    for (const [dest, names] of Object.entries(ARMOR)) {
      const slot = bot.getEquipmentDestSlot(dest);
      const on = bot.inventory.slots[slot];
      const order = goldFeet && dest === "feet" ? ["golden_boots", ...names] : names;
      const cur = on ? order.indexOf(on.name) : 99;
      const idx = order.findIndex((n, i) => i < (cur < 0 ? 99 : cur) && this.find(n));
      if (idx >= 0) await this.ctx.quietly("wear", () => bot.equip(this.find(order[idx]), dest));
    }
    if (bot.inventory.slots[45]?.name !== "shield" && this.find("shield")) await this.ctx.quietly("shield", () => bot.equip(this.find("shield"), "off-hand"));
  }
  armorPoints() {
    const P = { leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], iron: [2, 6, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0] };
    return ["head", "torso", "legs", "feet"].reduce((s, d, i) => {
      const it = this.ctx.bot.inventory.slots[this.ctx.bot.getEquipmentDestSlot(d)];
      return s + (it ? P[it.name.split("_")[0]]?.[i] ?? 0 : 0);
    }, 0);
  }
  /**
   * One stack on the ground. The library guesses what a click does, and a table picked up between two of its guesses was in the bag and
   * nobody knew: here the server says after the click what the bag holds.
   */
  async toss(it) {
    const c = this.ctx, { bot } = c;
    if (!bot.supportFeature("stateIdUsed") || bot.currentWindow) return c.quietly("toss", () => bot.tossStack(it), 40);
    return c.quietly("toss", async () => { const k = new Clicks(c, bot.inventory); try { k.click(it.slot, 1, 4); await k.settle(); } finally { k.end(); } }, 80);
  }
  /** Ask the server for the whole bag. */
  async sync() {
    const c = this.ctx, { bot } = c;
    if (!bot.supportFeature("stateIdUsed") || bot.currentWindow) return;
    await c.quietly("sync", async () => { const k = new Clicks(c, bot.inventory); try { await k.settle(); } finally { k.end(); } }, 80);
  }
  /**
   * Which rubble goes first: earth, then what there is too much of. Stone for tools and a stack and a half of rock that a ghast does not
   * blow away stay: the old order threw out the granite and kept ten stacks of netherrack, and bridges of it fell from under two bots.
   */
  rubble(must = false) {
    const rock = this.count(HARD), tool = this.count(TOOLSTONE), soft = this.count("netherrack");
    const worth = (n) => (HARD.includes(n) ? (rock > 96 ? 4 : 1) : TOOLSTONE.includes(n) ? (tool > 320 ? 2 : 0) : n === "netherrack" ? (soft > 128 ? 5 : 1) : 6);
    const list = this.items.filter((i) => FILL.includes(i.name)).sort((a, b) => worth(b.name) - worth(a.name) || a.count - b.count);
    return list[0] && (must || worth(list[0].name) > 1 || this.countBlocks() > 160) ? list[0] : null;
  }
  /** Throw away what the run does not need, so that ore always has a slot. */
  async tidy({ keepFree = 6 } = {}) {
    const { bot } = this.ctx;
    for (let guard = 0; guard < 20 && this.freeSlots() < keepFree; guard++) {
      const junk = this.items.find((i) => JUNK.test(i.name) || (!USEFUL.test(i.name) && !FILL.includes(i.name) && !this.foodPoints(i)) || (i.name === "gravel" && this.count("gravel") - i.count >= 8)) ?? this.spare() ?? (this.countBlocks() > 160 ? this.rubble() : null);
      if (!junk) return false;
      await this.toss(junk);
      await this.ctx.tick(2);
    }
    return true;
  }
  /**
   * n free slots, whatever it costs in rubble. A table put down out of a full bag never came back: the new pickaxe took its slot.
   * Ten tables a run were lost so, wood for forty pickaxes, and one world in three went home because the tools had run out.
   */
  async room(n = 1) {
    if (this.freeSlots() >= n || (await this.tidy({ keepFree: n }))) return true;
    for (let guard = 0; guard < 6 && this.freeSlots() < n; guard++) {
      const least = this.least();
      if (!least) return false;
      await this.toss(least);
      await this.ctx.tick(2);
    }
    return this.freeSlots() >= n;
  }
  /**
   * What goes when nothing in the bag is rubble. The stone for pickaxes was rubble too, and when the netherrack had run out the only one: seventy-four
   * stones flew out for a slot, and the bot with forty logs went home because it had no stone.
   */
  least() {
    const small = (l) => l.sort((a, b) => a.count - b.count)[0], tool = this.count(TOOLSTONE), wood = this.items.filter((i) => WOOD.test(i.name) || /_(stem|hyphae)$/.test(i.name));
    const r = this.rubble(true), spare = r && !(TOOLSTONE.includes(r.name) && tool <= 160);
    return (spare ? r : null) ?? small(this.items.filter((i) => LEAST.test(i.name)))
      ?? (wood.reduce((s, i) => s + i.count * (/_planks$/.test(i.name) ? 1 : 4), 0) > 80 ? small(wood) : null)
      ?? small(this.items.filter((i) => i.name === "coal" && this.count("coal") - i.count >= 16)) ?? (this.freeSlots() < 1 ? r : null);
  }
  /** Worn stone pickaxes beyond three and stations beyond what is ever used at once. */
  spare() {
    const stone = this.items.filter((i) => i.name === "stone_pickaxe").sort((a, b) => this.usesLeft(a) - this.usesLeft(b));
    if (stone.length > 5 || (stone.length > 3 && this.usesLeft(stone[0]) < 40)) return stone[0];
    const tables = this.items.filter((i) => i.name === "crafting_table");
    return tables.length > 1 ? tables[0] : null;
  }
  freeSlots() { return this.ctx.bot.inventory.emptySlotCount(); }
  summary() {
    const m = {};
    for (const i of this.items) m[i.name] = (m[i.name] ?? 0) + i.count;
    return m;
  }
}
const TIER = ["wooden", "golden", "stone", "iron", "diamond", "netherite"];
const rank = (n) => TIER.indexOf(n.split("_")[0]);
