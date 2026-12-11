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
    ? acted(result.message || "legacy supply step", { milestone: result.milestone, telemetry: result.telemetry })
    : blocked(result?.message || "legacy supply step failed");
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
const IRON_PROBE_DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const IRON_PROBE_MAX_STEPS = 12;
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
  if (existing) return { ok: true, block: existing, placed: false };
  let furnaceCarried = countExact(bot, "furnace") > 0;
  if (!furnaceCarried) {
    if (cobbleCount(ctx.snapshot, bot) < 8) {
      return { ok: false, reason: "cobble-shortage", message: "need 8 cobblestone for furnace" };
    }
    const crafted = await craftEquipmentItem(bot, ctx, "furnace", 1);
    if (!crafted?.ok) {
      return { ok: false, reason: "furnace-craft-failed", message: crafted?.message || "furnace craft failed" };
    }
    furnaceCarried = true;
  }
  if (!furnaceCarried) {
    return { ok: false, reason: "furnace-missing", message: "furnace did not enter inventory" };
  }
  const placed = await runEquipmentAction(bot, ctx, { type: "place", item: "furnace", face: "top" });
  if (!placed?.ok) {
    return { ok: false, reason: "furnace-place-failed", message: placed?.message || "furnace placement failed" };
  }
  return { ok: true, block: findPlacedBlock(bot, FURNACE_BLOCK_RE, 10), placed: true };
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
  return dug?.ok
    ? acted(`mining ${label} at ${ore.position.x},${ore.position.y},${ore.position.z}`, { phase: "nether_prep" })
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
  if (furnace.placed && pos) {
    const dig = await runEquipmentAction(bot, ctx, { type: "dig", x: pos.x, y: pos.y, z: pos.z, timeoutMs: 10000 });
    reclaimed = dig?.ok === true;
  }
  if (smelted?.ok) {
    return acted(`${smelted.message || `smelted ${input.name}`}${reclaimed ? "; furnace reclaimed" : ""}`, {
      phase: "nether_prep",
      milestone: "EXPEDITION_IRON_SMELT",
    });
  }
  return blocked(`iron smelt failed: ${smelted?.message || "no result"}`, { reason: "iron-smelt-failed" });
}

function isAirBlock(block) {
  return !block || ["air", "cave_air", "void_air"].includes(normalizeName(block.name));
}

function probeCellSafe(bot, pos) {
  const checks = [
    [pos.x, pos.y, pos.z],
    [pos.x, pos.y - 1, pos.z],
    [pos.x, pos.y + 1, pos.z],
    [pos.x + 1, pos.y, pos.z],
    [pos.x - 1, pos.y, pos.z],
    [pos.x, pos.y, pos.z + 1],
    [pos.x, pos.y, pos.z - 1],
  ];
  for (const [x, y, z] of checks) {
    if (PROBE_UNSAFE_RE.test(normalizeName(blockAt(bot, x, y, z)?.name))) return false;
  }
  const block = blockAt(bot, pos.x, pos.y, pos.z);
  return !!block && !PROBE_NO_DIG_RE.test(normalizeName(block.name));
}

function probeStateFor(state, me) {
  let probe = state._plannerIronProbe;
  const expired = !probe || probe.expiresAt < Date.now() || Math.hypot(me.x - probe.originX, me.z - probe.originZ) > 48;
  if (expired) {
    const serial = state._plannerIronProbeSerial || 0;
    probe = {
      dir: serial % IRON_PROBE_DIRECTIONS.length,
      steps: 0,
      rotations: 0,
      originX: me.x,
      originZ: me.z,
      expiresAt: Date.now() + 180000,
    };
    state._plannerIronProbeSerial = serial + 1;
    state._plannerIronProbe = probe;
  }
  return probe;
}

function rotateIronProbe(probe) {
  probe.dir = (probe.dir + 1) % IRON_PROBE_DIRECTIONS.length;
  probe.steps = 0;
  probe.rotations = (probe.rotations || 0) + 1;
}

function ironProbeAction(bot, state) {
  const pos = bot?.entity?.position;
  if (!pos) return { reason: "no-position" };
  const me = typeof pos.floored === "function"
    ? pos.floored()
    : { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  if (me.y < 16) return { reason: "iron-band-too-deep" };
  const probe = probeStateFor(state, me);
  for (let attempt = 0; attempt < IRON_PROBE_DIRECTIONS.length; attempt += 1) {
    if ((probe.rotations || 0) >= IRON_PROBE_DIRECTIONS.length) return { reason: "no-safe-iron-probe" };
    const [dx, dz] = IRON_PROBE_DIRECTIONS[probe.dir % IRON_PROBE_DIRECTIONS.length];
    const descending = me.y > 24;
    const footY = descending ? me.y - 1 : me.y;
    if (footY < 16) return { reason: "iron-band-too-deep" };
    const foot = { x: me.x + dx, y: footY, z: me.z + dz };
    const head = { x: foot.x, y: foot.y + 1, z: foot.z };
    let digTarget = null;
    let rotate = false;
    const digOrder = descending ? [head, foot] : [foot, head];
    for (const cell of digOrder) {
      const block = blockAt(bot, cell.x, cell.y, cell.z);
      if (!block) {
        rotate = true;
        break;
      }
      if (!isAirBlock(block)) {
        if (probeCellSafe(bot, cell)) digTarget = cell;
        else rotate = true;
        break;
      }
    }
    if (digTarget) {
      return {
        probe,
        mode: "dig",
        action: { type: "mine", x: digTarget.x, y: digTarget.y, z: digTarget.z, timeoutMs: 12000 },
      };
    }
    if (rotate) {
      rotateIronProbe(probe);
      continue;
    }
    const floor = blockAt(bot, foot.x, foot.y - 1, foot.z);
    if (!floor || isAirBlock(floor) || PROBE_UNSAFE_RE.test(normalizeName(floor.name))) {
      rotateIronProbe(probe);
      continue;
    }
    return {
      probe,
      mode: "step",
      action: { type: "goto", x: foot.x, y: foot.y, z: foot.z, range: 0, timeoutMs: 8000 },
    };
  }
  return { reason: "no-safe-iron-probe" };
}

function noteIronProbeResult(probe, ok) {
  if (!probe) return;
  if (ok) {
    probe.steps = (probe.steps || 0) + 1;
    probe.rotations = 0;
    if (probe.steps >= IRON_PROBE_MAX_STEPS) rotateIronProbe(probe);
  } else {
    rotateIronProbe(probe);
  }
}

function hasIronProbePick(bot) {
  return inventoryItems(bot).some((item) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(normalizeName(item?.name)));
}

async function craftShieldOrReport(bot, ctx) {
  const crafted = await craftEquipmentItem(bot, ctx, "shield", 1);
  return crafted?.ok
    ? acted("crafted shield", { phase: "nether_prep", milestone: "EXPEDITION_SHIELD" })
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
        ? acted(`crafted ${plankName} for shield`, { phase: "nether_prep" })
        : blocked(`shield plank craft failed: ${crafted?.message || "no result"}`, { reason: "shield-plank-craft-failed" });
    }
  }

  const piece = craftableArmorPiece(bot, snapshot);
  if (piece && ctx.mcData?.itemsByName?.[piece.name]) {
    const crafted = await craftEquipmentItem(bot, ctx, piece.name, 1);
    return crafted?.ok
      ? acted(`crafted ${piece.name}`, { phase: "nether_prep", milestone: "EXPEDITION_ARMOR" })
      : blocked(`${piece.name} craft failed: ${crafted?.message || "no result"}`, { reason: "armor-craft-failed" });
  }

  const smelt = await smeltIronIfPossible(bot, ctx, deficit);
  if (smelt && !smelt.unmet) return smelt;
  if (smelt?.unmet === "fuel") {
    const coal = findSafeOre(bot, COAL_ORE_RE, 32);
    if (coal?.position) return await mineOreStep(bot, ctx, coal, "coal-ore");
  }

  const ore = findSafeIronOre(bot, 32);
  if (ore?.position) return await mineOreStep(bot, ctx, ore, "iron-ore");

  if (!hasIronProbePick(bot)) {
    return blocked("iron armor short and no stone-or-better pickaxe", { reason: "iron-pick-missing" });
  }
  const plan = ironProbeAction(bot, ctx.state || {});
  if (!plan?.action) {
    return blocked(`iron scout unavailable: ${plan?.reason || "no-safe-iron-probe"}`, { reason: plan?.reason || "no-safe-iron-probe" });
  }
  const scouted = await runEquipmentAction(bot, ctx, plan.action);
  noteIronProbeResult(plan.probe, scouted?.ok === true);
  return scouted?.ok
    ? acted(`scouting iron band y=${plan.action.y} (${plan.mode})`, { phase: "nether_prep" })
    : waiting(`iron scout ${plan.mode} failed: ${scouted?.message || "no route"}`, { phase: "nether_prep" });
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
    return done(`equipment ready armor=${before.armor} food=${before.foodPoints}`);
  }

  const armorEquip = await equipArmorPreservingGold(bot, control, token).catch(() => []);
  if (armorEquip.length) {
    return acted(`equipped armor ${armorEquip.map((x) => x.item.name).join("+")}`, { phase: "nether_prep" });
  }
  if (await equipShieldIfCarried(bot, snapshot, control, token).catch(() => false)) {
    return acted("equipped shield", { phase: "nether_prep" });
  }

  const missingGold = snapshot?.armor?.hasGoldHelmet !== true && !hasCarried(bot, "golden_helmet");
  if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
    const nuggetCraft = await craftGoldIngotFromNuggets(bot, ctx);
    if (nuggetCraft?.ok) return acted("crafted gold_ingot from 9 nuggets", { phase: "nether_prep", milestone: "GOLD_NUGGET_SMELT" });
  }
  if (missingGold && count(snapshot, bot, "gold_ingot") >= GOLD_HELMET_INGOT_COST && mcData?.itemsByName?.golden_helmet) {
    const crafted = await controlled(control, token, async () =>
      executeAction(bot, { type: "craft", item: "golden_helmet", count: 1 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
    );
    if (crafted?.ok) return acted("crafted golden_helmet", { phase: "nether_prep", milestone: "GOLD_HELMET" });
  }

  const foodMissing = before.foodPoints < EXPEDITION_MIN_FOOD_POINTS;
  if (foodMissing && (bot.food ?? 20) < 18 && count(snapshot, bot, "cooked_beef") + count(snapshot, bot, "cooked_porkchop") + count(snapshot, bot, "bread") > 0) {
    const ate = await controlled(control, token, async () =>
      executeAction(bot, { type: "eat", timeoutMs: 8000 }, mcData).catch(() => ({ ok: false }))
    );
    if (ate?.ok) return acted("ate expedition ration", { phase: "nether_prep" });
  }

  const inNether = isNetherDimension(snapshot?.dimension);
  if (inNether) {
    const piece = craftableArmorPiece(bot, snapshot);
    if (piece && mcData?.itemsByName?.[piece.name]) {
      const crafted = await craftEquipmentItem(bot, ctx, piece.name, 1);
      return crafted?.ok
        ? acted(`crafted ${piece.name}`, { phase: "nether_prep", milestone: "EXPEDITION_ARMOR" })
        : blocked(`${piece.name} craft failed: ${crafted?.message || "no result"}`, { reason: "armor-craft-failed" });
    }
    if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
      const ore = findSafeGoldOre(bot, 32);
      if (ore?.position) {
        const dug = await controlled(control, token, async () =>
          executeAction(bot, { type: "dig", x: ore.position.x, y: ore.position.y, z: ore.position.z, timeoutMs: 12000 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
        );
        return dug?.ok ? acted("mining safe gold ore", { phase: "nether_prep" }) : blocked(`gold ore dig failed: ${dug?.message || "no route"}`);
      }
      return blocked("gold helmet missing and no safe gold ore", { reason: "gold-shortage" });
    }
    return blocked(`expedition kit incomplete: ${before.missing.join("+")}`, { reason: "kit-shortage" });
  }

  const ironSupply = await overworldIronArmorStep(bot, ctx);
  if (ironSupply) return ironSupply;

  if (ctx.legacyAdapter) {
    // Before the 3/4-metal + shield + food core is complete the legacy
    // adapter is a supply worker only. Its portal scanner is masked so a
    // resupply call cannot cross dimensions with an underprepared kit.
    const legacyBot = before.coreReady ? bot : portalSuppressedBot(bot);
    const legacy = await ctx.legacyAdapter.step(legacyBot, mcData, state, log);
    if (!before.coreReady && isNetherDimension(bot?.game?.dimension)) {
      return blocked("legacy supply entered the nether before core kit readiness", { reason: "premature-portal" });
    }
    return legacyStageResult(legacy);
  }
  return waiting(`waiting for expedition kit ${before.missing.join("+")}`, { phase: "nether_prep" });
}

export function needsOverworldResupply(snapshot) {
  const d = equipmentDeficits(snapshot);
  return isNetherDimension(snapshot?.dimension) && d.coreMissing.length > 0;
}
