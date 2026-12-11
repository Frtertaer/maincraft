import { Vec3 } from "vec3";
import { executeAction } from "../../actions.js";
import { armorPoints, ironFuelPick } from "../../insurance.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, done, waiting } from "../../planner/stage.js";
import { carriedItems, countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";

export const EXPEDITION_MIN_ARMOR_POINTS = 13;
export const EXPEDITION_MIN_FOOD_POINTS = 16;
export const GOLD_HELMET_INGOT_COST = 5;

const ARMOR_SLOT = { helmet: "head", chestplate: "torso", leggings: "legs", boots: "feet" };
const ARMOR_COST = { chestplate: 8, leggings: 7, boots: 4, helmet: 5 };
const MATERIAL_TIER = { leather: 1, golden: 2, chainmail: 3, iron: 4, diamond: 5, netherite: 6 };

function itemPoints(item) {
  try {
    return armorPoints([item]);
  } catch {
    return 0;
  }
}

function armorSort(a, b) {
  const points = itemPoints(b) - itemPoints(a);
  if (points) return points;
  return (MATERIAL_TIER[String(b?.name || "").split("_")[0]] || 0) - (MATERIAL_TIER[String(a?.name || "").split("_")[0]] || 0);
}

function inventoryItems(bot) {
  try {
    return bot?.inventory?.items?.() || [];
  } catch {
    return [];
  }
}

function findCarried(bot, name) {
  const wanted = normalizeName(name);
  const slots = bot?.inventory?.slots || [];
  for (const slot of [5, 6, 7, 8, 45]) if (normalizeName(slots[slot]?.name) === wanted) return slots[slot];
  return inventoryItems(bot).find((item) => normalizeName(item.name) === wanted) || null;
}

function hasCarried(bot, name) {
  return !!findCarried(bot, name);
}

function snapshotCounts(snapshot, bot) {
  return snapshot?.inventory?.exact || null;
}

function count(snapshot, bot, name) {
  const counts = snapshotCounts(snapshot, bot);
  if (counts) return Number(counts[normalizeName(name)]) || 0;
  return countExact(bot, name);
}

/** Equipment facts used by every expedition sub-step. */
function strongArmorPieceName(name) {
  return /^(iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/.test(normalizeName(name));
}

export function strongArmorPiecesWorn(snapshot) {
  const slots = snapshot?.armor?.slots || {};
  return [slots.head, slots.torso, slots.legs, slots.feet].filter((piece) => strongArmorPieceName(piece?.name)).length;
}

export function equipmentDeficits(snapshot) {
  const missing = [];
  const armor = Number(snapshot?.armor?.points) || 0;
  const strongPieces = strongArmorPiecesWorn(snapshot);
  const foodPoints = Number(snapshot?.inventory?.foodPoints) || 0;
  // Nether entry needs a real three-of-four metal kit, not three armor
  // points padded out by leather. Diamond/netherite count as iron-or-better.
  if (armor < EXPEDITION_MIN_ARMOR_POINTS || strongPieces < 3) missing.push("armor");
  if (snapshot?.armor?.shieldOffhand !== true) missing.push("shield");
  if (foodPoints < EXPEDITION_MIN_FOOD_POINTS) missing.push("food");
  const coreMissing = [...missing];
  if (snapshot?.armor?.hasGoldHelmet !== true) missing.push("gold_helmet");
  return {
    missing,
    coreMissing,
    ready: missing.length === 0,
    coreReady: coreMissing.length === 0,
    armor,
    strongPieces,
    foodPoints,
  };
}

export function equipmentAdmission(snapshot) {
  const deficits = equipmentDeficits(snapshot);
  return { ok: deficits.ready, reasons: deficits.missing, deficits };
}

/**
 * equipAllArmor's tier ordering is correct in the overworld but disastrous in
 * the Nether: an iron helmet in the bag replaces the one golden piece that
 * keeps piglins calm. This variant keeps a worn golden helmet pinned and
 * deliberately prefers the golden helmet over an equal-points iron helmet.
 */
export async function equipArmorPreservingGold(bot, control = null, token = null) {
  const equipped = [];
  const slots = bot?.inventory?.slots || [];
  const slotIndex = { head: 5, torso: 6, legs: 7, feet: 8 };
  const items = inventoryItems(bot).filter((item) => /_(helmet|chestplate|leggings|boots)$/.test(normalizeName(item?.name)));
  const wornGoldHead = normalizeName(slots[5]?.name) === "golden_helmet";
  for (const [kind, dest] of Object.entries(ARMOR_SLOT)) {
    if (dest === "head" && wornGoldHead) continue;
    const candidates = items.filter((item) => normalizeName(item.name).endsWith(`_${kind}`)).sort(armorSort);
    if (!candidates.length) continue;
    let chosen = candidates[0];
    if (dest === "head") {
      const golden = candidates.find((item) => normalizeName(item.name) === "golden_helmet");
      if (golden) chosen = golden;
    }
    const current = slots[slotIndex[dest]];
    if (current && normalizeName(current.name) === normalizeName(chosen.name)) continue;
    if (dest !== "head" && current && itemPoints(current) >= itemPoints(chosen)) continue;
    // In the Nether the golden helmet is a piglin-admission device, not a
    // downgrade to be avoided: it overrides even diamond/netherite helmets.
    if (dest === "head" && current && normalizeName(current.name) !== "golden_helmet" && normalizeName(chosen.name) !== "golden_helmet" && itemPoints(current) > itemPoints(chosen)) continue;
    await controlled(control, token, async () => {
      await bot.equip(chosen, dest);
    });
    equipped.push({ item: chosen, dest });
  }
  return equipped;
}

async function equipShieldIfCarried(bot, snapshot, control, token) {
  if (snapshot?.armor?.shieldOffhand) return false;
  const shield = inventoryItems(bot).find((item) => normalizeName(item.name) === "shield");
  if (!shield) return false;
  await controlled(control, token, async () => {
    await bot.equip(shield, "off-hand");
  });
  return true;
}

function missingIronArmorPieces(bot) {
  const slots = bot?.inventory?.slots || [];
  const pieces = [
    ["iron_chestplate", slots[6]],
    ["iron_leggings", slots[7]],
    ["iron_boots", slots[8]],
  ];
  const missing = [];
  for (const [name, worn] of pieces) {
    const kind = name.split("_")[1];
    const targetPoints = itemPoints({ name });
    if (itemPoints(worn) >= targetPoints) continue;
    const carriedBetter = inventoryItems(bot).some(
      (item) => normalizeName(item.name).endsWith(`_${kind}`) && itemPoints(item) >= targetPoints
    );
    if (carriedBetter) continue; // equip pass owns this piece
    missing.push({ name, cost: ARMOR_COST[kind], kind });
  }
  return missing;
}

function craftableArmorPiece(bot, snapshot) {
  const ingots = count(snapshot, bot, "iron_ingot");
  return missingIronArmorPieces(bot).find((piece) => ingots >= piece.cost) || null;
}

function blockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

function safeOreCell(bot, block) {
  const p = block?.position;
  if (!p) return false;
  const hazard = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(normalizeName(b?.name));
  if (hazard(blockAt(bot, p.x, p.y, p.z))) return false;
  if (hazard(blockAt(bot, p.x, p.y - 1, p.z))) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (hazard(blockAt(bot, p.x + dx, p.y, p.z + dz))) return false;
  }
  return true;
}

export function findSafeGoldOre(bot, maxDistance = 32) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => /^(nether_gold_ore|gold_ore|deepslate_gold_ore)$/.test(normalizeName(block?.name)) && safeOreCell(bot, block),
      maxDistance,
    });
  } catch {
    return null;
  }
}

function legacyStageResult(result) {
  return result?.ok
    ? acted(result.message || "legacy supply step", { reason: "legacy-supply", milestone: result.milestone, telemetry: result.telemetry })
    : blocked(result?.message || "legacy supply step failed", { reason: "legacy-supply-failed" });
}

/** Hide nether_portal blocks from a legacy supply delegate until the core kit
 * is complete. The legacy phase machine may otherwise run its portal-entering
 * branch as a side effect of an overworld resupply call. */
export function portalSuppressedBot(bot) {
  if (!bot) return bot;
  return new Proxy(bot, {
    get(target, prop, receiver) {
      if (prop === "findBlock") {
        return (opts = {}) => {
          const hit = target.findBlock?.(opts);
          return normalizeName(hit?.name) === "nether_portal" ? null : hit;
        };
      }
      if (prop === "findBlocks") {
        return (opts = {}) => {
          const hits = target.findBlocks?.(opts) || [];
          return hits.filter((pos) => {
            try {
              return normalizeName(target.blockAt?.(pos)?.name) !== "nether_portal";
            } catch {
              return true;
            }
          });
        };
      }
      if (prop === "blockAt") {
        return (...args) => {
          const block = target.blockAt?.(...args);
          if (normalizeName(block?.name) !== "nether_portal") return block;
          return { ...block, name: "air", boundingBox: "empty" };
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

export function goldIngotsCraftableFromNuggets(snapshot, bot) {
  return Math.floor(count(snapshot, bot, "gold_nugget") / 9);
}

export async function craftGoldIngotFromNuggets(bot, ctx) {
  if (goldIngotsCraftableFromNuggets(ctx.snapshot, bot) < 1) return null;
  if (!ctx.mcData?.itemsByName?.gold_ingot) return null;
  const exec = ctx.executeAction || executeAction;
  const crafted = await controlled(ctx.control, ctx.token, async () =>
    exec(bot, { type: "craft", item: "gold_ingot", count: 1 }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))
  );
  return crafted?.ok ? crafted : null;
}

const RAW_IRON_INPUTS = ["raw_iron", "iron_ore", "deepslate_iron_ore"];
const COBBLE_INPUTS = ["cobblestone", "cobbled_deepslate", "blackstone"];
const FURNACE_BLOCK_RE = /^(furnace|blast_furnace|smoker)$/;
const IRON_ORE_RE = /^(iron_ore|deepslate_iron_ore)$/;
const COAL_ORE_RE = /^(coal_ore|deepslate_coal_ore)$/;
const IRON_TUNNEL_DIRECTIONS = [
  { name: "N", dx: 0, dz: -1 },
  { name: "E", dx: 1, dz: 0 },
  { name: "S", dx: 0, dz: 1 },
  { name: "W", dx: -1, dz: 0 },
];
const IRON_TUNNEL_MIN_Y = 14;
const IRON_TUNNEL_MAX_Y = 24;
const IRON_TUNNEL_TARGET_Y = 16;
const IRON_TUNNEL_DESCENT_DONE_Y = 20;
const IRON_TUNNEL_CELLS_PER_STEP = 16;
const IRON_DESCEND_CELLS_PER_STEP = 4;
const JUNK_DROP_SLOT_THRESHOLD = 26;
const JUNK_DROP_ALL_RE = /^(granite|diorite|andesite|tuff|dirt|gravel|sand|clay_ball|cobbled_deepslate|raw_copper|wheat_seeds|rotten_flesh)$/;
const COBBLESTONE_KEEP = 64;
const FLINT_KEEP = 2;
const PROBE_UNSAFE_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/;
const PROBE_NO_DIG_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest|furnace|blast_furnace|smoker|infested_[a-z0-9_]+)$/;

async function runEquipmentAction(bot, ctx, action) {
  const exec = ctx.executeAction || executeAction;
  return await controlled(ctx.control, ctx.token, async () => {
    try {
      return await exec(bot, action, ctx.mcData);
    } catch (err) {
      return { ok: false, message: err?.message || String(err) };
    }
  });
}

function countAny(snapshot, bot, names) {
  return names.reduce((sum, name) => sum + count(snapshot, bot, name), 0);
}

function countInventoryRegex(bot, re) {
  return inventoryItems(bot).reduce((sum, item) => sum + (re.test(normalizeName(item?.name)) ? item.count || 0 : 0), 0);
}

function shieldStillMissing(bot, snapshot) {
  return snapshot?.armor?.shieldOffhand !== true && !hasCarried(bot, "shield");
}

function plankCraftFromLog(bot) {
  const logItem = inventoryItems(bot).find((item) => /(?:_log|_wood)$/.test(normalizeName(item?.name)));
  if (!logItem) return null;
  return `${normalizeName(logItem.name).replace(/_(log|wood)$/, "")}_planks`;
}

function findPlacedBlock(bot, re, maxDistance = 16) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => re.test(normalizeName(block?.name)),
      maxDistance,
    });
  } catch {
    return null;
  }
}

async function ensureCraftingTable(bot, ctx) {
  if (findPlacedBlock(bot, /^crafting_table$/, 16)) return true;
  let tableCarried = countExact(bot, "crafting_table") > 0;
  if (!tableCarried) {
    if (countInventoryRegex(bot, /_planks$/) < 4) {
      const plankName = plankCraftFromLog(bot);
      if (!plankName) return false;
      const needed = Math.max(1, 4 - countInventoryRegex(bot, /_planks$/));
      const planks = await runEquipmentAction(bot, ctx, { type: "craft", item: plankName, count: needed });
      if (!planks?.ok) return false;
    }
    if (countInventoryRegex(bot, /_planks$/) >= 4) {
      const table = await runEquipmentAction(bot, ctx, { type: "craft", item: "crafting_table", count: 1 });
      if (!table?.ok) return false;
      tableCarried = true;
    }
  }
  if (!tableCarried) return false;
  const placed = await runEquipmentAction(bot, ctx, { type: "place", item: "crafting_table", face: "top" });
  return placed?.ok === true;
}

async function craftEquipmentItem(bot, ctx, itemName, countNeeded = 1) {
  const first = await runEquipmentAction(bot, ctx, { type: "craft", item: itemName, count: countNeeded });
  if (first?.ok) return first;
  const tableReady = await ensureCraftingTable(bot, ctx).catch(() => false);
  if (!tableReady) return first;
  return await runEquipmentAction(bot, ctx, { type: "craft", item: itemName, count: countNeeded });
}

function cobbleCount(snapshot, bot) {
  return countAny(snapshot, bot, COBBLE_INPUTS);
}

async function ensureFurnace(bot, ctx) {
  const existing = findPlacedBlock(bot, FURNACE_BLOCK_RE, 24);
  if (existing) return { ok: true, block: existing, placed: false, crafted: false };
  let furnaceCarried = countExact(bot, "furnace") > 0;
  let craftedNow = false;
  if (!furnaceCarried) {
    if (cobbleCount(ctx.snapshot, bot) < 8) {
      return { ok: false, reason: "cobble-shortage", message: "need 8 cobblestone for furnace" };
    }
    const crafted = await craftEquipmentItem(bot, ctx, "furnace", 1);
    if (!crafted?.ok) {
      return { ok: false, reason: "furnace-craft-failed", message: crafted?.message || "furnace craft failed" };
    }
    furnaceCarried = true;
    craftedNow = true;
  }
  if (!furnaceCarried) {
    return { ok: false, reason: "furnace-missing", message: "furnace did not enter inventory" };
  }
  const placed = await runEquipmentAction(bot, ctx, { type: "place", item: "furnace", face: "top" });
  if (!placed?.ok) {
    return { ok: false, reason: "furnace-place-failed", message: placed?.message || "furnace placement failed" };
  }
  const block = findPlacedBlock(bot, FURNACE_BLOCK_RE, 10);
  if (block?.position && ctx.state && typeof ctx.state === "object") {
    ctx.state._plannerTemporaryFurnace = { x: block.position.x, y: block.position.y, z: block.position.z };
  }
  return { ok: true, block, placed: true, crafted: craftedNow };
}

function rawIronInput(snapshot, bot) {
  let total = 0;
  let first = null;
  for (const name of RAW_IRON_INPUTS) {
    const n = count(snapshot, bot, name);
    total += n;
    if (!first && n > 0) first = { name, count: n };
  }
  return { ...(first || { name: "raw_iron", count: 0 }), total };
}

function directIronFuel(bot, ctx) {
  const items = carriedItems(bot);
  const reserve = { planks: 0, sticks: 0 };
  if (shieldStillMissing(bot, ctx?.snapshot)) reserve.planks += 6;
  if (!findPlacedBlock(bot, /^crafting_table$/, 16) && countExact(bot, "crafting_table") < 1) reserve.planks += 4;
  return ironFuelPick(items, reserve);
}

function findSafeOre(bot, re, maxDistance = 32) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => re.test(normalizeName(block?.name)) && safeOreCell(bot, block),
      maxDistance,
    });
  } catch {
    return null;
  }
}

export function findSafeIronOre(bot, maxDistance = 32) {
  return findSafeOre(bot, IRON_ORE_RE, maxDistance);
}

async function mineOreStep(bot, ctx, ore, label) {
  const dug = await runEquipmentAction(bot, ctx, {
    type: "mine",
    x: ore.position.x,
    y: ore.position.y,
    z: ore.position.z,
    timeoutMs: 12000,
  });
  const reason = label === "iron-ore" ? "mine-iron-ore" : label === "coal-ore" ? "mine-coal-ore" : `mine-${label}`;
  return dug?.ok
    ? acted(`mining ${label} at ${ore.position.x},${ore.position.y},${ore.position.z}`, { phase: "nether_prep", reason })
    : blocked(`${label} dig failed: ${dug?.message || "no route"}`, { reason: `${label}-unreachable` });
}

async function smeltIronIfPossible(bot, ctx, deficit) {
  const snapshot = ctx.snapshot;
  const input = rawIronInput(snapshot, bot);
  const ingots = count(snapshot, bot, "iron_ingot");
  if (input.total < 1 || ingots >= deficit) return null;
  const fuel = directIronFuel(bot, ctx);
  if (!fuel) return { unmet: "fuel" };
  const furnace = await ensureFurnace(bot, ctx);
  if (!furnace.ok) {
    if (furnace.reason === "cobble-shortage") return { unmet: "cobble", message: furnace.message };
    return blocked(`furnace unavailable: ${furnace.message || furnace.reason}`, { reason: furnace.reason || "furnace-unavailable" });
  }
  if (furnace.placed) {
    return acted(`${furnace.crafted ? "crafted" : "placed"} furnace for iron smelting`, {
      phase: "nether_prep",
      reason: "craft-furnace",
    });
  }
  const fuelSmelts = Math.max(1, Math.floor((fuel.cap || 0) * (fuel.count || 0) + 1e-9));
  const batch = Math.max(1, Math.min(input.count, deficit - ingots, 4, fuelSmelts));
  const pos = furnace.block?.position;
  const action = {
    type: "smelt",
    input: input.name,
    output: "iron_ingot",
    fuel: fuel.name,
    count: batch,
    timeoutMs: batch * 11000 + 15000,
  };
  if (pos) Object.assign(action, { x: pos.x, y: pos.y, z: pos.z });
  const smelted = await runEquipmentAction(bot, ctx, action);
  let reclaimed = false;
  const temporary = ctx.state?._plannerTemporaryFurnace;
  const temporaryAtPos = !!(pos && temporary && temporary.x === pos.x && temporary.y === pos.y && temporary.z === pos.z);
  if ((furnace.placed || temporaryAtPos) && pos) {
    const dig = await runEquipmentAction(bot, ctx, { type: "dig", x: pos.x, y: pos.y, z: pos.z, timeoutMs: 10000 });
    reclaimed = dig?.ok === true;
    if (reclaimed && temporaryAtPos) delete ctx.state._plannerTemporaryFurnace;
  }
  if (smelted?.ok) {
    return acted(`${smelted.message || `smelted ${input.name}`}${reclaimed ? "; furnace reclaimed" : ""}`, {
      phase: "nether_prep",
      reason: "smelt-iron",
      milestone: "EXPEDITION_IRON_SMELT",
    });
  }
  return blocked(`iron smelt failed: ${smelted?.message || "no result"}`, { reason: "iron-smelt-failed" });
}

function isAirBlock(block) {
  return !block || ["air", "cave_air", "void_air"].includes(normalizeName(block.name));
}

function flooredEntityPosition(pos) {
  if (!pos) return null;
  if (typeof pos.floored === "function") return pos.floored();
  const x = Math.floor(Number(pos.x));
  const y = Math.floor(Number(pos.y));
  const z = Math.floor(Number(pos.z));
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function tunnelHazardReason(name) {
  const normalized = normalizeName(name);
  if (/lava/.test(normalized)) return "lava";
  if (/water/.test(normalized)) return "water";
  if (/^(fire|soul_fire)$/.test(normalized)) return "fire";
  return normalized || "hazard";
}

function ironTunnelMemory(state) {
  const holder = state && typeof state === "object" ? state : {};
  holder.memory = holder.memory && typeof holder.memory === "object" ? holder.memory : {};
  let tunnel = holder.memory.ironTunnel;
  if (!tunnel || typeof tunnel !== "object") {
    tunnel = { dirIndex: 0, distance: 0, rotations: 0, targetY: IRON_TUNNEL_TARGET_Y, visited: {}, caveBlocked: {} };
    holder.memory.ironTunnel = tunnel;
  }
  const rawDir = Number(tunnel.dirIndex);
  tunnel.dirIndex = Number.isFinite(rawDir) ? ((Math.floor(rawDir) % IRON_TUNNEL_DIRECTIONS.length) + IRON_TUNNEL_DIRECTIONS.length) % IRON_TUNNEL_DIRECTIONS.length : 0;
  tunnel.distance = Math.max(0, Number(tunnel.distance) || 0);
  tunnel.rotations = Math.max(0, Number(tunnel.rotations) || 0);
  tunnel.targetY = IRON_TUNNEL_TARGET_Y;
  tunnel.visited = tunnel.visited && typeof tunnel.visited === "object" && !Array.isArray(tunnel.visited) ? tunnel.visited : {};
  tunnel.caveBlocked = tunnel.caveBlocked && typeof tunnel.caveBlocked === "object" && !Array.isArray(tunnel.caveBlocked) ? tunnel.caveBlocked : {};
  return tunnel;
}

function rotateIronTunnel(tunnel) {
  tunnel.dirIndex = (tunnel.dirIndex + 1) % IRON_TUNNEL_DIRECTIONS.length;
  tunnel.rotations = (tunnel.rotations || 0) + 1;
}

function tunnelCellVisitKey(pos) {
  const x = Math.floor(Number(pos?.x));
  const z = Math.floor(Number(pos?.z));
  return [x, z].every(Number.isFinite) ? `cell:${x},${z}` : null;
}

function markIronTunnelVisited(tunnel, pos, dir = null) {
  const x = Math.floor(Number(pos?.x));
  const z = Math.floor(Number(pos?.z));
  if (![x, z].every(Number.isFinite)) return;
  const cellKey = tunnelCellVisitKey(pos);
  if (!cellKey) return;
  tunnel.visited[cellKey] = 1;
  tunnel.visited[`chunk:${Math.floor(x / 16)},${Math.floor(z / 16)}`] = 1;
  if (dir) {
    const axis = dir.dx ? "ew" : "ns";
    const fixed = dir.dx ? z : x;
    const along = dir.dx ? x : z;
    tunnel.visited[`corridor:${axis}:${fixed}:${Math.floor(along / 16)}`] = 1;
  }
}

function ironTunnelCellVisited(tunnel, pos) {
  const key = tunnelCellVisitKey(pos);
  return !!(key && tunnel.visited?.[key]);
}

function caveTargetKey(pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  return [x, y, z].every(Number.isFinite) ? `${x},${y},${z}` : null;
}

function caveAirOpenness(bot, pos) {
  let open = 0;
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        if (!dx && !dy && !dz) continue;
        const neighbor = blockAt(bot, pos.x + dx, pos.y + dy, pos.z + dz);
        if (neighbor && isAirBlock(neighbor)) open += 1;
      }
    }
  }
  return open;
}

function caveCavityBlockMatches(bot, me, blockedTargets, tunnelMemory, block) {
  if (!block || !isAirBlock(block)) return false;
  const p = block.position;
  const x = Math.floor(Number(p?.x));
  const y = Math.floor(Number(p?.y));
  const z = Math.floor(Number(p?.z));
  if (![x, y, z].every(Number.isFinite) || y >= 48) return false;
  const key = caveTargetKey({ x, y, z });
  if (key && blockedTargets?.[key]) return false;
  if (tunnelMemory && ironTunnelCellVisited(tunnelMemory, { x, z })) return false;
  if (me && Math.hypot(x - me.x, y - me.y, z - me.z) < 4) return false;
  return caveAirOpenness(bot, { x, y, z }) >= 7;
}

function findOpenCaveCavity(bot, maxDistance = 16, blockedTargets = {}, tunnelMemory = null) {
  const me = flooredEntityPosition(bot?.entity?.position);
  if (typeof bot?.findBlocks === "function") {
    let positions = [];
    try {
      positions = bot.findBlocks({
        matching: (block) => !!block && isAirBlock(block),
        maxDistance,
        count: 512,
      }) || [];
    } catch {
      positions = [];
    }
    for (const pos of positions) {
      const block = blockAt(bot, pos.x, pos.y, pos.z);
      if (caveCavityBlockMatches(bot, me, blockedTargets, tunnelMemory, block)) return block;
    }
  }
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => caveCavityBlockMatches(bot, me, blockedTargets, tunnelMemory, block),
      maxDistance,
    });
  } catch {
    return null;
  }
}

function tunnelCellCheck(bot, foot) {
  const head = { x: foot.x, y: foot.y + 1, z: foot.z };
  const floor = { x: foot.x, y: foot.y - 1, z: foot.z };
  const blocks = {};
  for (const [key, cell] of [["foot", foot], ["head", head], ["floor", floor]]) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { safe: false, reason: "unloaded", message: `unloaded tunnel cell ${cell.x},${cell.y},${cell.z}` };
    blocks[key] = block;
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name)) {
      const reason = tunnelHazardReason(name);
      return { safe: false, reason, message: `${reason} in tunnel cell ${cell.x},${cell.y},${cell.z}` };
    }
  }
  if (isAirBlock(blocks.floor)) {
    return { safe: false, reason: "open-drop", message: `open drop ahead at ${foot.x},${foot.y},${foot.z}` };
  }
  const ceiling = blockAt(bot, foot.x, foot.y + 2, foot.z);
  if (!ceiling) return { safe: false, reason: "unloaded", message: `unloaded tunnel ceiling ${foot.x},${foot.y + 2},${foot.z}` };
  const ceilingName = normalizeName(ceiling.name);
  if (PROBE_UNSAFE_RE.test(ceilingName)) {
    const reason = tunnelHazardReason(ceilingName);
    return { safe: false, reason, message: `${reason} above tunnel cell ${foot.x},${foot.y},${foot.z}` };
  }
  for (const [key, cell] of [["foot", foot], ["head", head]]) {
    const block = blocks[key];
    if (!isAirBlock(block) && PROBE_NO_DIG_RE.test(normalizeName(block.name))) {
      return { safe: false, reason: "no-dig", message: `impassable ${normalizeName(block.name)} at ${cell.x},${cell.y},${cell.z}` };
    }
  }
  for (const base of [foot, head]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = base.x + dx;
      const z = base.z + dz;
      const side = blockAt(bot, x, base.y, z);
      if (!side) return { safe: false, reason: "unloaded", message: `unloaded tunnel side ${x},${base.y},${z}` };
      const name = normalizeName(side.name);
      if (PROBE_UNSAFE_RE.test(name)) {
        const reason = tunnelHazardReason(name);
        return { safe: false, reason, message: `${reason} beside tunnel cell ${x},${base.y},${z}` };
      }
    }
  }
  return { safe: true };
}

async function digTunnelTarget(bot, ctx, foot) {
  let dug = 0;
  const head = { x: foot.x, y: foot.y + 1, z: foot.z };
  for (const cell of [head, foot]) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { ok: false, reason: "unloaded", message: `unloaded tunnel block ${cell.x},${cell.y},${cell.z}` };
    if (isAirBlock(block)) continue;
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name) || PROBE_NO_DIG_RE.test(name)) {
      return { ok: false, reason: "no-dig", message: `cannot dig ${name} at ${cell.x},${cell.y},${cell.z}` };
    }
    const mined = await runEquipmentAction(bot, ctx, { type: "mine", x: cell.x, y: cell.y, z: cell.z, timeoutMs: 12000, noVacuum: true });
    if (!mined?.ok) return { ok: false, reason: "dig-failed", message: mined?.message || "tunnel dig failed" };
    dug += 1;
  }
  return { ok: true, dug };
}

async function tryIronTunnelCell(bot, ctx, dir, cur, descending, memory) {
  const foot = { x: cur.x + dir.dx, y: cur.y - (descending ? 1 : 0), z: cur.z + dir.dz };
  if (foot.y < IRON_TUNNEL_MIN_Y) return { ok: false, rotate: false, reason: "iron-band-too-deep", message: "iron tunnel would leave the 14..24 band" };
  if (ironTunnelCellVisited(memory, foot)) {
    return { ok: false, rotate: true, reason: "visited-corridor", message: `visited tunnel corridor ${foot.x},${foot.z}` };
  }
  const check = tunnelCellCheck(bot, foot);
  if (!check.safe) return { ok: false, rotate: check.reason !== "unloaded", reason: check.reason, message: check.message };
  const dug = await digTunnelTarget(bot, ctx, foot);
  if (!dug.ok) return { ok: false, rotate: false, reason: dug.reason || "dig-failed", message: dug.message || "tunnel dig failed" };
  const moved = await runEquipmentAction(bot, ctx, { type: "goto", x: foot.x, y: foot.y, z: foot.z, range: 0, timeoutMs: 8000 });
  if (!moved?.ok) return { ok: false, rotate: false, reason: "move-failed", message: moved?.message || "tunnel move failed", dug: dug.dug };
  return { ok: true, foot, dug: dug.dug };
}

async function driveIronTunnel(bot, ctx, me, descending) {
  const memory = ironTunnelMemory(ctx.state || {});
  const maxCells = descending ? IRON_DESCEND_CELLS_PER_STEP : IRON_TUNNEL_CELLS_PER_STEP;
  const cur = { x: me.x, y: me.y, z: me.z };
  markIronTunnelVisited(memory, cur);
  let advanced = 0;
  let dug = 0;
  let rotations = 0;
  let lastFailure = null;
  let interruptedOre = null;

  while (advanced < maxCells) {
    let cellAdvanced = false;
    for (let attempt = 0; attempt < IRON_TUNNEL_DIRECTIONS.length; attempt += 1) {
      const dir = IRON_TUNNEL_DIRECTIONS[memory.dirIndex % IRON_TUNNEL_DIRECTIONS.length];
      const trial = await tryIronTunnelCell(bot, ctx, dir, cur, descending, memory);
      if (trial.ok) {
        cur.x = trial.foot.x;
        cur.y = trial.foot.y;
        cur.z = trial.foot.z;
        advanced += 1;
        dug += trial.dug || 0;
        memory.distance = (memory.distance || 0) + 1;
        markIronTunnelVisited(memory, trial.foot, dir);
        cellAdvanced = true;
        break;
      }
      dug += trial.dug || 0;
      lastFailure = trial;
      if (!trial.rotate) break;
      rotateIronTunnel(memory);
      rotations += 1;
    }
    if (!cellAdvanced) break;
    if (advanced % 4 === 0) {
      interruptedOre = findSafeIronOre(bot, 32);
      if (interruptedOre?.position) break;
    }
    if (junkDropPlan(bot).length) break;
  }

  if (interruptedOre?.position) return await mineOreStep(bot, ctx, interruptedOre, "iron-ore");

  const dir = IRON_TUNNEL_DIRECTIONS[memory.dirIndex % IRON_TUNNEL_DIRECTIONS.length];
  const reason = descending ? "descend-iron-band" : "tunnel-iron-band";
  if (advanced > 0) {
    const mode = descending ? "descending" : "tunneling";
    return acted(`${mode} iron band ${dir.name} +${advanced}m y=${cur.y} dug=${dug} distance=${memory.distance}${rotations ? ` rotations=${rotations}` : ""}`, {
      phase: "nether_prep",
      reason,
    });
  }
  if (dug > 0) {
    return acted(`iron band tunnel partially opened y=${cur.y} dug=${dug}`, { phase: "nether_prep", reason });
  }
  if (lastFailure && !lastFailure.rotate) {
    return waiting(`iron tunnel ${descending ? "descent" : "advance"} failed: ${lastFailure.message || lastFailure.reason}`, {
      phase: "nether_prep",
      reason,
    });
  }
  return blocked(`iron tunnel unavailable: ${lastFailure?.message || lastFailure?.reason || "no safe direction"}`, { reason: "no-safe-iron-tunnel" });
}

async function seekOpenCaveStep(bot, ctx, memory) {
  const cavity = findOpenCaveCavity(bot, 16, memory.caveBlocked, memory);
  if (!cavity?.position) return null;
  const pos = cavity.position;
  const key = caveTargetKey(pos);
  const moved = await runEquipmentAction(bot, ctx, {
    type: "goto",
    x: pos.x,
    y: pos.y,
    z: pos.z,
    range: 2,
    timeoutMs: 15000,
  });
  if (!moved?.ok) {
    if (key) memory.caveBlocked[key] = 1;
    return null;
  }
  return acted(`moving to open cave cavity ${pos.x},${pos.y},${pos.z}`, {
    phase: "nether_prep",
    reason: "seek-cave-iron",
  });
}

async function ironTunnelBandStep(bot, ctx) {
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!me) return blocked("iron tunnel unavailable: no position", { reason: "no-position" });
  if (me.y < IRON_TUNNEL_MIN_Y) return blocked("iron scout unavailable: below the 14..24 iron band", { reason: "iron-band-too-deep" });
  const memory = ironTunnelMemory(ctx.state || {});
  if (me.y > IRON_TUNNEL_MAX_Y) memory.descending = true;
  if (me.y <= IRON_TUNNEL_DESCENT_DONE_Y) memory.descending = false;
  if (memory.descending !== true) {
    const cave = await seekOpenCaveStep(bot, ctx, memory);
    if (cave) return cave;
  }
  return await driveIronTunnel(bot, ctx, me, memory.descending === true);
}

function occupiedInventorySlots(bot) {
  return inventoryItems(bot).filter((item) => item?.name).length;
}

function junkDropPlan(bot) {
  if (occupiedInventorySlots(bot) < JUNK_DROP_SLOT_THRESHOLD) return [];
  const items = inventoryItems(bot);
  const plan = [];
  for (const item of items) {
    const name = normalizeName(item?.name);
    const count = Math.max(0, Number(item?.count) || 0);
    if (count > 0 && JUNK_DROP_ALL_RE.test(name)) plan.push({ type: "drop", item: name, count });
  }
  const cobble = items.filter((item) => normalizeName(item?.name) === "cobblestone");
  let excess = cobble.reduce((sum, item) => sum + (Number(item?.count) || 0), 0) - COBBLESTONE_KEEP;
  for (const stack of cobble) {
    if (excess <= 0) break;
    const count = Math.min(Math.max(0, Number(stack?.count) || 0), excess);
    if (count > 0) {
      plan.push({ type: "drop", item: "cobblestone", count });
      excess -= count;
    }
  }
  const flint = items.filter((item) => normalizeName(item?.name) === "flint");
  let flintExcess = flint.reduce((sum, item) => sum + (Number(item?.count) || 0), 0) - FLINT_KEEP;
  for (const stack of flint) {
    if (flintExcess <= 0) break;
    const count = Math.min(Math.max(0, Number(stack?.count) || 0), flintExcess);
    if (count > 0) {
      plan.push({ type: "drop", item: "flint", count });
      flintExcess -= count;
    }
  }
  return plan;
}

async function dropJunkIfNeeded(bot, ctx) {
  const plan = junkDropPlan(bot);
  if (!plan.length) return null;
  const dropped = [];
  const failed = [];
  for (const action of plan) {
    const result = await runEquipmentAction(bot, ctx, action);
    if (result?.ok) dropped.push(`${action.item}x${action.count}`);
    else failed.push(`${action.item}:${result?.message || "drop failed"}`);
  }
  if (!dropped.length) return blocked(`junk drop failed: ${failed.join("; ") || "no result"}`, { reason: "drop-junk-failed" });
  return acted(`dropped tunnel junk ${dropped.join("+")}${failed.length ? `; failed ${failed.join(";")}` : ""}`, {
    phase: "nether_prep",
    reason: "drop-junk",
  });
}

function hasIronTunnelPick(bot) {
  return inventoryItems(bot).some((item) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(normalizeName(item?.name)));
}

async function equipCraftedArmorPiece(bot, ctx, itemName) {
  const kind = normalizeName(itemName).split("_")[1];
  const dest = ARMOR_SLOT[kind];
  if (!dest) return false;
  const carried = inventoryItems(bot).find((item) => normalizeName(item?.name) === normalizeName(itemName));
  if (!carried) return false;
  try {
    await controlled(ctx.control, ctx.token, async () => {
      await bot.equip(carried, dest);
    });
    return true;
  } catch {
    return false;
  }
}

async function craftShieldOrReport(bot, ctx) {
  const crafted = await craftEquipmentItem(bot, ctx, "shield", 1);
  return crafted?.ok
    ? acted("crafted shield", { phase: "nether_prep", reason: "craft-shield", milestone: "EXPEDITION_SHIELD" })
    : blocked(`shield craft failed: ${crafted?.message || "no result"}`, { reason: "shield-craft-failed" });
}

async function overworldIronArmorStep(bot, ctx) {
  const snapshot = ctx.snapshot;
  const missingPieces = missingIronArmorPieces(bot);
  const needsShield = shieldStillMissing(bot, snapshot);
  if (!missingPieces.length && !needsShield) return null;
  const deficit = missingPieces.reduce((sum, piece) => sum + piece.cost, 0) + (needsShield ? 1 : 0);
  const ingots = count(snapshot, bot, "iron_ingot");

  if (needsShield && ingots >= 1) {
    const planks = countInventoryRegex(bot, /_planks$/);
    if (planks >= 6) return await craftShieldOrReport(bot, ctx);
    const plankName = plankCraftFromLog(bot);
    if (plankName && ctx.mcData?.itemsByName?.[plankName]) {
      const crafted = await craftEquipmentItem(bot, ctx, plankName, Math.max(1, 6 - planks));
      return crafted?.ok
        ? acted(`crafted ${plankName} for shield`, { phase: "nether_prep", reason: "craft-shield-planks" })
        : blocked(`shield plank craft failed: ${crafted?.message || "no result"}`, { reason: "shield-plank-craft-failed" });
    }
  }

  const piece = craftableArmorPiece(bot, snapshot);
  if (piece && ctx.mcData?.itemsByName?.[piece.name]) {
    const crafted = await craftEquipmentItem(bot, ctx, piece.name, 1);
    if (crafted?.ok) {
      const equipped = await equipCraftedArmorPiece(bot, ctx, piece.name);
      return acted(`crafted ${piece.name}${equipped ? "; equipped" : ""}`, { phase: "nether_prep", reason: "craft-armor", milestone: "EXPEDITION_ARMOR" });
    }
    return blocked(`${piece.name} craft failed: ${crafted?.message || "no result"}`, { reason: "armor-craft-failed" });
  }

  const smelt = await smeltIronIfPossible(bot, ctx, deficit);
  if (smelt && !smelt.unmet) return smelt;
  if (smelt?.unmet === "fuel") {
    const coal = findSafeOre(bot, COAL_ORE_RE, 32);
    if (coal?.position) return await mineOreStep(bot, ctx, coal, "coal-ore");
  }

  const ore = findSafeIronOre(bot, 32);
  if (ore?.position) {
    const junkDrop = await dropJunkIfNeeded(bot, ctx);
    if (junkDrop) return junkDrop;
    return await mineOreStep(bot, ctx, ore, "iron-ore");
  }

  if (!hasIronTunnelPick(bot)) {
    return blocked("iron armor short and no stone-or-better pickaxe", { reason: "iron-pick-missing" });
  }
  const junkDrop = await dropJunkIfNeeded(bot, ctx);
  if (junkDrop) return junkDrop;
  return await ironTunnelBandStep(bot, ctx);
}

/**
 * One equipment/supply beat. It first uses what is already carried, then
 * crafts the cheapest missing prepared-kit piece. Overworld iron armor
 * resupply is owned by this stage — mining, smelting and armor/shield crafts
 * never delegate back into the legacy diamond ladder. Inside the Nether it
 * never opens the old blaze farm path: a hard lack of kit is reported as
 * blocked so the expedition can retreat/resupply instead.
 */
export async function equipmentStep(bot, ctx) {
  const snapshot = ctx.snapshot;
  const control = ctx.control;
  const token = ctx.token;
  const state = ctx.state || {};
  const mcData = ctx.mcData;
  const log = ctx.log;
  const before = equipmentDeficits(snapshot);
  if (before.ready) {
    state.plannerMetrics = state.plannerMetrics || {};
    if (!state.plannerMetrics.preparationDoneAt) state.plannerMetrics.preparationDoneAt = Date.now();
    return done(`equipment ready armor=${before.armor} food=${before.foodPoints}`, { reason: "equipment-ready" });
  }

  const armorEquip = await equipArmorPreservingGold(bot, control, token).catch(() => []);
  if (armorEquip.length) {
    return acted(`equipped armor ${armorEquip.map((x) => x.item.name).join("+")}`, { phase: "nether_prep", reason: "equip-armor" });
  }
  if (await equipShieldIfCarried(bot, snapshot, control, token).catch(() => false)) {
    return acted("equipped shield", { phase: "nether_prep", reason: "equip-shield" });
  }

  const missingGold = snapshot?.armor?.hasGoldHelmet !== true && !hasCarried(bot, "golden_helmet");
  if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
    const nuggetCraft = await craftGoldIngotFromNuggets(bot, ctx);
    if (nuggetCraft?.ok) return acted("crafted gold_ingot from 9 nuggets", { phase: "nether_prep", reason: "craft-gold-ingot", milestone: "GOLD_NUGGET_SMELT" });
  }
  if (missingGold && count(snapshot, bot, "gold_ingot") >= GOLD_HELMET_INGOT_COST && mcData?.itemsByName?.golden_helmet) {
    const crafted = await controlled(control, token, async () =>
      executeAction(bot, { type: "craft", item: "golden_helmet", count: 1 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
    );
    if (crafted?.ok) return acted("crafted golden_helmet", { phase: "nether_prep", reason: "craft-gold-helmet", milestone: "GOLD_HELMET" });
  }

  const foodMissing = before.foodPoints < EXPEDITION_MIN_FOOD_POINTS;
  if (foodMissing && (bot.food ?? 20) < 18 && count(snapshot, bot, "cooked_beef") + count(snapshot, bot, "cooked_porkchop") + count(snapshot, bot, "bread") > 0) {
    const ate = await controlled(control, token, async () =>
      executeAction(bot, { type: "eat", timeoutMs: 8000 }, mcData).catch(() => ({ ok: false }))
    );
    if (ate?.ok) return acted("ate expedition ration", { phase: "nether_prep", reason: "eat-ration" });
  }

  const inNether = isNetherDimension(snapshot?.dimension);
  if (inNether) {
    const piece = craftableArmorPiece(bot, snapshot);
    if (piece && mcData?.itemsByName?.[piece.name]) {
      const crafted = await craftEquipmentItem(bot, ctx, piece.name, 1);
      if (crafted?.ok) {
        const equipped = await equipCraftedArmorPiece(bot, ctx, piece.name);
        return acted(`crafted ${piece.name}${equipped ? "; equipped" : ""}`, { phase: "nether_prep", reason: "craft-armor", milestone: "EXPEDITION_ARMOR" });
      }
      return blocked(`${piece.name} craft failed: ${crafted?.message || "no result"}`, { reason: "armor-craft-failed" });
    }
    if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
      const ore = findSafeGoldOre(bot, 32);
      if (ore?.position) {
        const dug = await controlled(control, token, async () =>
          executeAction(bot, { type: "dig", x: ore.position.x, y: ore.position.y, z: ore.position.z, timeoutMs: 12000 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
        );
        return dug?.ok
          ? acted("mining safe gold ore", { phase: "nether_prep", reason: "mine-gold-ore" })
          : blocked(`gold ore dig failed: ${dug?.message || "no route"}`, { reason: "gold-ore-unreachable" });
      }
      return blocked("gold helmet missing and no safe gold ore", { reason: "gold-shortage" });
    }
    return blocked(`expedition kit incomplete: ${before.missing.join("+")}`, { reason: "kit-shortage" });
  }

  const ironSupply = await overworldIronArmorStep(bot, ctx);
  if (ironSupply) return ironSupply;

  if (!before.coreReady) {
    return waiting(`holding overworld armor preparation armor=${before.armor} missing=${before.coreMissing.join("+") || "none"}`, {
      phase: "nether_prep",
      reason: "armor-prep-hold",
    });
  }

  if (ctx.legacyAdapter) {
    const legacy = await ctx.legacyAdapter.step(bot, mcData, state, log);
    return legacyStageResult(legacy);
  }
  return waiting(`waiting for expedition kit ${before.missing.join("+")}`, { phase: "nether_prep", reason: "kit-waiting" });
}

export function needsOverworldResupply(snapshot) {
  const d = equipmentDeficits(snapshot);
  return isNetherDimension(snapshot?.dimension) && d.coreMissing.length > 0;
}
