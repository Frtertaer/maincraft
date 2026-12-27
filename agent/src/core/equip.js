// Single source of truth for pickaxe selection, tool wear, and harvest guards.
// Leaf module — no internal imports.

const TOOL_MAX_USES = {
  wooden: 59, golden: 32, stone: 131, iron: 250, diamond: 1561, netherite: 2031, shield: 336,
};
const WEAPON_RESERVE_USES = 48;

// Stone-family host rock is cheap-pick work at every depth. The iron pick
// stays reserved for blocks a stone pick cannot harvest (diamond, emerald,
// gold, redstone, obsidian). run_20261119_132437 ground the only iron pick
// on soft stone y=70→38; run_20261120_135123 did the same on deepslate
// y=0→-54, then the missing pick climbed into lava. Stone harvests deepslate.
const SOFT_STONE_RE = /^(stone|cobblestone|mossy_cobblestone|granite|diorite|andesite|tuff|calcite|dripstone_block|deepslate|cobbled_deepslate|polished_deepslate|chiseled_deepslate|deepslate_bricks|deepslate_tiles|cracked_deepslate_bricks|cracked_deepslate_tiles|smooth_basalt|basalt|blackstone|netherrack|magma_block|nether_gold_ore|nether_quartz_ore|nether_bricks|red_nether_bricks|nether_brick_stairs|red_nether_brick_stairs|nether_brick_fence|nether_brick_wall|nether_brick_slab|red_nether_brick_slab)$/;
const IRON_HARVEST_RE = /(diamond_ore|emerald_ore|gold_ore|redstone_ore|ancient_debris|obsidian)/;
function softStoneDig(block) {
  if (!block) return false;
  const name = block.name || "";
  if (IRON_HARVEST_RE.test(name)) return false;
  return SOFT_STONE_RE.test(name);
}

const ORE_RE = /(_ore$|^(obsidian|crying_obsidian)$)/;
const IRON_TIER_BLOCKS = new Set(["gold_ore", "deepslate_gold_ore", "diamond_ore", "deepslate_diamond_ore", "emerald_ore", "deepslate_emerald_ore", "redstone_ore", "deepslate_redstone_ore", "obsidian", "crying_obsidian", "ancient_debris", "raw_gold_block"]);
const IRON_TOOL_RE = /^(iron|diamond|netherite)_/;
const itemName = (item) => String(item?.name || "").toLowerCase().replace(/^minecraft:/, "");
function isNetherDimension(bot) {
  return /the_nether/i.test(String(bot?.game?.dimension || ""));
}

/** Remaining uses of a tool, reading durabilityUsed/used/NBT Damage alike. */
export function toolRemainingUses(item) {
  const name = String(item?.name || "");
  const material = name.split("_")[0];
  const max = Number(item?.maxDurability) || TOOL_MAX_USES[material] || 131;
  const used = item?.durabilityUsed ?? item?.used ?? item?.nbt?.value?.Damage?.value;
  if (used != null) return Math.max(0, max - Number(used));
  if (item?.durability != null) return Number(item.durability);
  return max;
}

export function mostWornStonePickaxe(bot) {
  let best = null, bestLeft = Infinity;
  for (const item of bot?.inventory?.items?.() || []) {
    if (itemName(item) !== "stone_pickaxe") continue;
    const left = toolRemainingUses(item);
    if (left > 0 && left < bestLeft) { best = item; bestLeft = left; }
  }
  return best;
}

// Universal pick-tier rule: ordinary rock never spends a precious pick when
// any cheaper pick can harvest it. minecraft-data's canHarvest is the source
// of truth when available; the small tier fallback covers mock blocks and the
// vanilla ore requirements (stone for coal/iron/copper/lapis, iron for
// gold/redstone/diamond/emerald, diamond for obsidian-grade cells).
const PICK_TIER_BY_MATERIAL = { golden_pickaxe: 0, wooden_pickaxe: 0, stone_pickaxe: 1, iron_pickaxe: 2, diamond_pickaxe: 3, netherite_pickaxe: 4 };
const PICK_COST_RANK = { stone_pickaxe: 0, wooden_pickaxe: 1, golden_pickaxe: 2, iron_pickaxe: 3, diamond_pickaxe: 4, netherite_pickaxe: 5 };
const PICK_NEED_DIAMOND_RE = /^(obsidian|crying_obsidian|ancient_debris|respawn_anchor)$/;
const PICK_NEED_IRON_RE = /^(?:deepslate_)?(?:diamond|emerald|gold|redstone)_ore$/;
const PICK_NEED_STONE_RE = /^(?:deepslate_)?(?:coal|iron|copper|lapis)_ore$/;

export function requiredPickTier(blockOrName) {
  const name = String(typeof blockOrName === "string" ? blockOrName : blockOrName?.name || "");
  if (PICK_NEED_DIAMOND_RE.test(name)) return 3;
  if (PICK_NEED_IRON_RE.test(name)) return 2;
  if (PICK_NEED_STONE_RE.test(name)) return 1;
  return 0;
}

export function pickHarvestsBlock(item, blockOrName) {
  const name = String(item?.name || "");
  if (!/_pickaxe$/.test(name)) return false;
  if ((PICK_TIER_BY_MATERIAL[name] ?? 0) < requiredPickTier(blockOrName)) return false;
  const block = typeof blockOrName === "object" ? blockOrName : null;
  if (block && typeof block.canHarvest === "function" && item?.type != null) {
    try {
      return !!block.canHarvest(item.type);
    } catch {
      /* fall back to the tier rule */
    }
  }
  return true;
}

export function cheapestAdequatePickFromItems(items, blockOrName) {
  const seen = new Set();
  const picks = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !/_pickaxe$/.test(String(item.name || ""))) continue;
    const id = item.slot != null ? `s${item.slot}` : item;
    if (seen.has(id)) continue;
    seen.add(id);
    if (toolRemainingUses(item) <= 0) continue;
    if (!pickHarvestsBlock(item, blockOrName)) continue;
    picks.push(item);
  }
  if (isSoftBlock(blockOrName)) {
    const stones = picks.filter((item) => itemName(item) === "stone_pickaxe");
    if (stones.length) {
      stones.sort(
        (a, b) =>
          toolRemainingUses(a) - toolRemainingUses(b) ||
          (b.durabilityUsed ?? 0) - (a.durabilityUsed ?? 0)
      );
      return stones[0];
    }
  }
  picks.sort((a, b) =>
    (PICK_COST_RANK[a.name] ?? 90) - (PICK_COST_RANK[b.name] ?? 90) ||
    (b.durabilityUsed ?? 0) - (a.durabilityUsed ?? 0)
  );
  return picks[0] || null;
}

export function cheapestAdequatePick(bot, blockOrName) {
  let items = [];
  try {
    items = bot.inventory?.items?.() || [];
  } catch {
    items = [];
  }
  return cheapestAdequatePickFromItems(items, blockOrName);
}

function sameHeldItem(held, item) {
  if (!held || !item) return false;
  if (held === item) return true;
  if (held.name !== item.name) return false;
  return held.slot == null || item.slot == null || held.slot === item.slot;
}

export async function equipBestTool(bot, block) {
  // Respect an active _toolLock: the combat reflex owns the hand while it
  // carves with the locked stone pick — never swap it out from under them.
  if (bot?._toolLock) return;
  // best-effort: pickaxe / axe / shovel by name. For pick work choose the
  // cheapest working pick that can actually harvest the block BEFORE
  // delegating to mineflayer-tool — its speed-ranking otherwise prefers
  // diamond/netherite and grinds portal-grade tools on ordinary
  // netherrack/blackstone/basalt. Soft blocks always spend the most worn
  // working stone pickaxe when one exists.
  const name = block?.name || "";
  let prefer = "pickaxe";
  if (/log|wood|plank|leaves|bamboo/.test(name)) prefer = "axe";
  if (/dirt|sand|gravel|clay|soul|grass|mud|snow|farmland/.test(name)) prefer = "shovel";
  if (prefer === "pickaxe") {
    const adequate = cheapestAdequatePick(bot, block);
    if (adequate) {
      if (sameHeldItem(bot.heldItem, adequate)) return;
      try {
        await withTimeout(bot.equip(adequate, "hand"), 6000, "equip adequate pick");
        return;
      } catch {
        /* fall through to the generic best-tool path */
      }
    }
  }
  try {
    if (bot.tool?.equipForBlock) {
      await withTimeout(bot.tool.equipForBlock(block, { requireHarvest: true }), 8000, "equipForBlock timeout");
      if (prefer === "pickaxe") {
        // Keep the requireHarvest routing (ores need it), then correct the
        // seated tool to the cheapest adequate pick: mineflayer-tool ranks
        // speed and can otherwise leave diamond on iron-tier/ordinary ore.
        const adequate = cheapestAdequatePick(bot, block);
        if (adequate && !sameHeldItem(bot.heldItem, adequate)) {
          try {
            await withTimeout(bot.equip(adequate, "hand"), 6000, "equip adequate pick");
          } catch {
            /* the plugin's harvest-valid choice remains acceptable */
          }
        }
      }
      return;
    }
  } catch {
    /* fallthrough */
  }
  let tool = null;
  if (prefer === "pickaxe") {
    const picks = bot.inventory.items().filter((i) => /_pickaxe$/.test(i.name) && toolRemainingUses(i) > 0);
    const adequate = cheapestAdequatePickFromItems(picks, block);
    if (adequate) {
      tool = adequate;
    } else {
      const needsDiamond = requiredPickTier(block) >= 3;
      const needsIron = !needsDiamond && requiredPickTier(block) >= 2;
      const order = needsDiamond
        ? ["diamond", "netherite", "iron", "stone", "wooden", "golden"]
        : needsIron
          ? ["iron", "diamond", "netherite", "stone", "wooden", "golden"]
          : ["stone", "wooden", "golden", "iron", "diamond", "netherite"];
      picks.sort((a, b) => {
        const ra = order.indexOf(a.name.split("_")[0]);
        const rb = order.indexOf(b.name.split("_")[0]);
        return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || (b.durabilityUsed ?? 0) - (a.durabilityUsed ?? 0);
      });
      tool = picks.find((i) => needsDiamond || !/^(diamond|netherite)_pickaxe$/.test(i.name) || toolRemainingUses(i) > 256) || null;
    }
  } else {
    tool = bot.inventory.items().find((i) => i.name.includes(prefer));
  }
  if (tool) {
    try {
      await withTimeout(bot.equip(tool, "hand"), 6000, "equip timeout");
    } catch {
      /* ignore */
    }
  }
}

// the bag pick that REALLY harvests this block — equipForBlock is
// best-effort and demonstrably left the bot bare-handed on diamond ore (a
// fist still breaks the cube, the drop is just destroyed). For diamond-tier
// ore canHarvest already rejects stone/hand, so preference order only picks
// among real harvesters: diamond>netherite>iron, like phaseDiamond's entry.
export function bestHarvestPick(bot, blocks) {
  const list = Array.isArray(blocks) ? blocks : [blocks];
  let best = null;
  for (const block of list) {
    const pick = cheapestAdequatePick(bot, block);
    if (!pick) continue;
    if (!best || (PICK_COST_RANK[pick.name] ?? 90) < (PICK_COST_RANK[best.name] ?? 90)) best = pick;
  }
  return best;
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function isSoftBlock(blockOrName) {
  const block = typeof blockOrName === "object" ? blockOrName : { name: String(blockOrName || "") };
  return requiredPickTier(blockOrName) < 2 || softStoneDig(block);
}

function exemptFromStoneDowngrade(block) {
  const name = itemName(block);
  return IRON_TIER_BLOCKS.has(name) || !isSoftBlock(block);
}

// NBT-aware harvest guard: idempotent, Overworld-passthrough when netherOnly.
// Never lets iron/diamond/netherite wear on soft blocks while a working stone
// pickaxe exists; restores bot._toolLock in try/finally around any swap.
export function guardHarvestTool(bot, opts = null) {
  const netherOnly = opts?.netherOnly !== false;
  const pf = bot?.pathfinder;
  let installed = false;
  if (pf && typeof pf.bestHarvestTool === "function") {
    if (!pf._harvestGuardInstalled) {
      const orig = pf.bestHarvestTool.bind(pf);
      pf._harvestGuardInstalled = true;
      pf._harvestGuardNetherOnly = netherOnly;
      pf.bestHarvestTool = (block) => {
        if (!block) return null;
        if (pf._harvestGuardNetherOnly && !isNetherDimension(bot)) return orig(block);
        const tool = orig(block);
        if (exemptFromStoneDowngrade(block)) return tool;
        const toolName = itemName(tool);
        if (IRON_TOOL_RE.test(toolName) || toolName === "stone_pickaxe") {
          const stone = mostWornStonePickaxe(bot);
          if (stone) return stone;
          return pf._harvestGuardNetherOnly ? null : tool;
        }
        return tool;
      };
      installed = true;
    } else if (!netherOnly && pf._harvestGuardNetherOnly) {
      pf._harvestGuardNetherOnly = false;
    }
  }
  if (typeof bot?.dig === "function") {
    if (!bot._harvestDigGuardInstalled) {
      const origDig = bot.dig.bind(bot);
      bot._harvestDigGuardInstalled = true;
      bot._harvestDigGuardNetherOnly = netherOnly;
      bot.dig = async (block, ...args) => {
        if (block == null) return origDig(block, ...args);
        if (bot._harvestDigGuardNetherOnly && !isNetherDimension(bot)) return origDig(block, ...args);
        if (exemptFromStoneDowngrade(block)) return origDig(block, ...args);
        const badHeld = () => {
          const hn = itemName(bot.heldItem);
          return IRON_TOOL_RE.test(hn) || (/_pickaxe$/.test(hn) && toolRemainingUses(bot.heldItem) <= 0);
        };
        const had = !!bot._toolLock;
        if (badHeld()) {
          const pick = mostWornStonePickaxe(bot);
          bot._toolLock = true;
          try {
            if (pick) try { await bot.equip?.(pick, "hand"); } catch { /* equip refused */ }
          } finally {
            bot._toolLock = had;
          }
        }
        if (badHeld()) {
          const pick = mostWornStonePickaxe(bot);
          if (bot._harvestDigGuardNetherOnly || pick) {
            throw new Error(`nether harvest guard refused dig (${itemName(block)}) with ${itemName(bot.heldItem) || "empty"}`);
          }
          return origDig(block, ...args);
        }
        return origDig(block, ...args);
      };
      installed = true;
    } else if (!netherOnly && bot._harvestDigGuardNetherOnly) {
      bot._harvestDigGuardNetherOnly = false;
    }
  }
  return installed;
}

export { ORE_RE, IRON_TIER_BLOCKS, softStoneDig };
