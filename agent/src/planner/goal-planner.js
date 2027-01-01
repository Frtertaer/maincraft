import { Vec3 } from "vec3"; import { isMagmaThreatActive } from "./magma-standoff.js";
import { MotionControl } from "./control.js";
import { LegacyAdapter } from "./legacy.js";
import { collectSnapshot, FireResistanceTracker } from "./snapshot.js";
import { normalizeStageResult, stageResult, toProgressionResult, STAGE_STATUS, acted, yielded } from "./stage.js";
import { createNetherExpeditionStage } from "../stages/nether/expedition.js";
import { createOverworldPortalStage } from "../stages/overworld/portal.js";
import { hasGravityOverhead, isGravityBlock, isOnOpenSurface } from "../stages/nether/equipment.js";
import { lavaEscape } from "../progression.js";

const SOLO_ROUTE_BACKOFF_MS = 5000;
// m2k2 #3: run #18A emitted 92 `holding migrated scope` beats at 153,16,78
// (relocations = 0) until STALL_DETECTED. Three stationary holds on the same
// module are already a deadlock; the dispatcher must force a recovery step.
const FORCED_TUNNEL_HOLD_LIMIT = 3;
const FORCED_TUNNEL_PROGRESS_METERS = 3;
// m2k6: `portal supply incomplete: stone_pickaxe` sat at 122,19,23 for 135
// beats. Three stationary repeats of the same supply wait are a deadlock, not
// a rest; raise one bounded supply-resolution request and drop the cooldown so
// the module can drop junk / craft / climb in that same cycle.
const SUPPLY_HOLD_STREAK_LIMIT = 3;
const SUPPLY_HOLD_MOVE_METERS = 2;
const SUPPLY_RESOLVE_STREAK_LIMIT = 2;
const SUPPLY_ROUTE_RE = /:(?:portal-supply|supply-stone-pickaxe)(?:$|\+)/;
const LEGIT_LEGACY_PHASES = new Set(["wood", "stone", "iron", "diamond", "stronghold", "end", "dragon"]);
const MIGRATED_MODULE_IDS = new Set(["overworld.portal", "nether.expedition"]);
const LOW_AIR_BUDGET_MS = 11000;
const LOW_AIR_HARD_BUDGET_MS = 4000;
const LOW_AIR_SUBMERGED_STREAK_LIMIT = 2;
const LOW_AIR_SUBMERGED_TIME_MS = 6000;
const LOW_AIR_DIG_MS = 2200;
const LOW_AIR_DIG_CANDIDATES = 3;
const LOW_AIR_REPEAT_M = 1.5;
const LOW_AIR_RETREAT_RADIUS = 3;
// m2h: a retreat target that ends with the head still wet is banned for the
// next few low-air bits instead of being replayed forever (run #14 @133,61,106
// returned ok=true for 133,63,107 six times while hp fell 20 -> 0).
const LOW_AIR_WET_TARGET_BAN_MS = 45000;
const LOW_AIR_CRITICAL_OXYGEN = 6;
const LOW_AIR_CRITICAL_RETREAT_M = 2.5;
// Dirt/grass/clay ceilings come out in well under the 2.2s low-air dig budget
// bare-handed; never spend the expedition iron pickaxe on an emergency pocket.
const EMERGENCY_SOFT_DIG_RE = /^(dirt|grass_block|coarse_dirt|rooted_dirt|dirt_path|farmland|podzol|mycelium|sand|red_sand|gravel|clay|moss_block|snow_block|soul_sand|soul_soil|mud|packed_mud|short_grass|tall_grass|fern|large_fern)$/;
const EMERGENCY_CHEAP_PICK_RE = /^(stone_pickaxe|stone_shovel)$/;

const WATER_BLOCK_RE = /water|bubble_column|kelp|seagrass/;
const AIR_BLOCK_RE = /^(air|cave_air|void_air)$/;
// A full collision box does not always mean suffocation: glass, leaves, ice
// and the other translucent solids hold the player without hurting it.
const SUFFOCATION_SAFE_RE = /glass|leaves|ice|slime_block|honey_block|scaffolding|^(barrier|light(_[0-9]+)?|air|cave_air|void_air|water|bubble_column|kelp|seagrass|fire|soul_fire)$/;
const SEAL_BLOCK_RE = /^(cobblestone|cobbled_deepslate|blackstone|andesite|diorite|granite|stone|dirt)$/;
const EMERGENCY_NO_DIG_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest|furnace|blast_furnace|smoker|obsidian|infested_[a-z0-9_]+)$/;
// m2k4 #18C: a collapsed column must stay banned for the miner as well as the
// planner (equipment.js reads this same table before any dig or tunnel step).
const SUFFOCATION_HAZARD_TTL_MS = 180000;
const SUFFOCATION_HAZARD_MAX_COLUMNS = 128;
const GRAVITY_EVAC_TTL_MS = 60000;
const GRAVITY_EVAC_RADIUS = 3;
const GRAVITY_EVAC_STEP_MS = 900;
const EMERGENCY_FLUID_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/;
// m2k9 #18M: a flooded 1x2 tunnel under a stone cap bobs forever on a blind
// swim-up (run #18M: 150 swim bits, 264s at 164,15,107). The flooded column is
// banned for the miner like an m2k4 collapse column and every lateral step is
// hard-bounded so the reflex never has to cancel a stale step.
const WATER_HAZARD_TTL_MS = 180000;
const WATER_HAZARD_MAX_COLUMNS = 128;
const WATER_ESCAPE_BUDGET_MS = 3500;
const WATER_ESCAPE_STEP_MS = 600;
const WATER_LATERAL_RADIUS = 6;

function emergencySleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emergencyFloorPoint(pos) {
  if (!pos) return null;
  const x = Math.floor(Number(pos.x));
  const y = Math.floor(Number(pos.y));
  const z = Math.floor(Number(pos.z));
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function emergencyBlockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null;
  } catch {
    return null;
  }
}

// A block object whose position does not identify the queried cell is a stale
// read (an old mock returning the same stone for every cell), not evidence of
// a real burial. Real prismarine blocks always carry their own position.
function emergencyBlockMatchesCell(block, x, y, z) {
  const pos = block?.position;
  if (!pos) return false;
  return Math.floor(Number(pos.x)) === Math.floor(x)
    && Math.floor(Number(pos.y)) === Math.floor(y)
    && Math.floor(Number(pos.z)) === Math.floor(z);
}

function emergencyWater(block) {
  return WATER_BLOCK_RE.test(String(block?.name || ""));
}

// Water block-state levels 1..7 are flowing films whose real surface sits
// below the top of the block; treating the whole cube as water kept low-air
// firing forever at the surface of a 1-deep film. Source (0), falling (8)
// and water columns with water above them fill the cube.
function emergencyWaterTop(block) {
  if (!block) return null;
  const name = String(block?.name || "");
  let props = null;
  try {
    props = typeof block?.getProperties === "function" ? block.getProperties() : block?.stateProperties || block?.properties;
  } catch {
    props = null;
  }
  if (!emergencyWater(block)) {
    // Glow lichen/seagrass-style waterlogged cells still drown a head inside
    // them even though the block id is not `water`.
    const waterlogged = props?.waterlogged === true || props?.waterlogged === "true";
    return waterlogged ? 1 : null;
  }
  if (/bubble_column|kelp|seagrass/.test(name)) return 1;
  const level = Number(props?.level);
  if (!Number.isFinite(level) || level <= 0 || level >= 8) return 1;
  return (8 - level) / 9;
}

// m2b34: a waterlogged stair/slab/lichen holds water in its own cell although
// its block id is not `water`; it may never border or fill a dry niche.
function emergencyWaterlogged(block) {
  if (!block) return false;
  let props = null;
  try { props = typeof block.getProperties === "function" ? block.getProperties() : null; } catch { props = null; }
  const state = props || block.stateProperties || block._properties || {};
  return !!(block.waterlogged || block.isWaterlogged || state.waterlogged);
}

function emergencyAir(block) {
  return !!block && AIR_BLOCK_RE.test(String(block.name || ""));
}

function emergencySolid(block) {
  const name = String(block?.name || "");
  return !!block && block.boundingBox === "block" && !emergencyWater(block) && !/lava|fire|magma/.test(name);
}

function emergencySuffocatingBlock(block) {
  if (!block) return false;
  const name = String(block.name || "").replace(/^minecraft:/, "");
  if (SUFFOCATION_SAFE_RE.test(name)) return false;
  return block.boundingBox === "block";
}

const FALLING_HEAD_RE = /^(gravel|sand|red_sand|suspicious_gravel|suspicious_sand|concrete_powder)$/;

const EMERGENCY_HOSTILE_RE = /^(zombie|zombified_piglin|piglin|piglin_brute|skeleton|wither_skeleton|stray|husk|drowned|creeper|spider|cave_spider|witch|pillager|vindicator|blaze|ghast|magma_cube|hoglin|zoglin|silverfish|enderman)$/;

// A wounded bot beside a hostile needs defense even while a portal/equipment
// stage is "working": hp<=10 with a mob inside 10m must win over any waiting
// supply route.
function emergencyHostileNear(bot, radius = 10) {
  const me = bot?.entity?.position;
  if (!me) return false;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity || entity === bot?.entity || !entity.position || entity.isValid === false) continue;
    const name = String(entity.name || "").replace(/^minecraft:/, "").toLowerCase();
    if (!EMERGENCY_HOSTILE_RE.test(name)) continue;
    let distance = Infinity;
    try {
      distance = entity.position.distanceTo(me);
    } catch {
      distance = Math.hypot(
        Number(entity.position.x) - Number(me.x),
        Number(entity.position.y) - Number(me.y),
        Number(entity.position.z) - Number(me.z)
      );
    }
    if (Number.isFinite(distance) && distance <= radius) return true;
  }
  return false;
}

function isTridentDrownedEntity(entity) {
  const name = String(entity?.name || "").replace(/^minecraft:/, "").toLowerCase();
  if (name !== "drowned") return false;
  const held = entity?.heldItem?.name
    || (Array.isArray(entity?.equipment) ? entity.equipment[0]?.name : "")
    || "";
  return /(^|:)trident$/.test(String(held).toLowerCase());
}

function tridentDrownedNear(bot, radius = 14) {
  const me = bot?.entity?.position;
  if (!me) return false;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity || entity === bot?.entity || !entity.position || entity.isValid === false) continue;
    if (!isTridentDrownedEntity(entity)) continue;
    let distance = Infinity;
    try {
      distance = entity.position.distanceTo(me);
    } catch {
      distance = Math.hypot(
        Number(entity.position.x) - Number(me.x),
        Number(entity.position.y) - Number(me.y),
        Number(entity.position.z) - Number(me.z)
      );
    }
    if (Number.isFinite(distance) && distance <= radius) return true;
  }
  return false;
}

function pointDistance(a, b) {
  if (!a || !b) return 0;
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

function dryEscapeCell(bot, cell) {
  const foot = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
  const head = emergencyBlockAt(bot, cell.x, cell.y + 1, cell.z);
  const floor = emergencyBlockAt(bot, cell.x, cell.y - 1, cell.z);
  return emergencyAir(foot) && emergencyAir(head) && emergencySolid(floor);
}

function waterReachable(bot, from, to, radius = WATER_LATERAL_RADIUS) {
  if (!from || !to) return false;
  const ok = (b) => !!b && (emergencyWater(b) || emergencyAir(b));
  const memo = new Map();
  const open = (x, y, z) => { const k = `${x},${y},${z}`; if (!memo.has(k)) memo.set(k, ok(emergencyBlockAt(bot, x, y, z)) && ok(emergencyBlockAt(bot, x, y + 1, z))); return memo.get(k); };
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  // m2b34: FIFO spent the 96-node cap on the open-water shell, so a reachable
  // 4-6m exit was never dequeued. Pop the frontier closest to the goal; dedup
  // on enqueue keeps the search complete inside the same box.
  const h = (x, y, z) => Math.abs(x - to.x) + Math.abs(y - to.y) + Math.abs(z - to.z);
  const seen = new Set([`${from.x},${from.y},${from.z}`]), q = [[from.x, from.y, from.z, h(from.x, from.y, from.z)]];
  while (q.length && seen.size <= 96) {
    q.sort((a, b) => a[3] - b[3]);
    const [x, y, z] = q.shift();
    if (x === to.x && y === to.y && z === to.z) return true;
    for (const [dx, dy, dz] of dirs) {
      const nx = x + dx, ny = y + dy, nz = z + dz, key = `${nx},${ny},${nz}`;
      if (Math.abs(nx - from.x) > radius || Math.abs(nz - from.z) > radius || ny < from.y - 4 || ny > from.y + 4 || seen.has(key) || !open(nx, ny, nz)) continue;
      seen.add(key); q.push([nx, ny, nz, h(nx, ny, nz)]);
    }
  }
  return false;
}

function findDryEscapeCell(bot, extra = null, skip = null, radius = LOW_AIR_RETREAT_RADIUS) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return null;
  const candidates = [];
  const limit = Math.max(1, Math.floor(radius));
  for (let dx = -limit; dx <= limit; dx += 1) {
    for (let dz = -limit; dz <= limit; dz += 1) {
      if (!dx && !dz) continue;
      if (Math.hypot(dx, dz) > radius) continue;
      for (const dy of [0, 1, -1, 2, -2, -3]) {
        const cell = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
        if (skip && skip(cell)) continue;
        if (!dryEscapeCell(bot, cell)) continue;
        if (!waterReachable(bot, feet, cell, Math.max(4, Math.ceil(radius)))) continue;
        candidates.push({ ...cell, score: Math.hypot(dx, dz) + Math.abs(dy) * 0.7 - dy * 0.15 });
      }
    }
  }
  // The dry stair step the bot came from can sit one or two blocks further
  // back than the blind scan; remember and prefer it while it stays dry.
  if (extra && !(skip && skip(extra)) && pointDistance(feet, extra) <= 8 && dryEscapeCell(bot, extra) && waterReachable(bot, feet, extra, 8)) {
    candidates.push({ x: extra.x, y: extra.y, z: extra.z, score: Math.hypot(extra.x - feet.x, extra.z - feet.z) + Math.abs(extra.y - feet.y) * 0.7 - 1 });
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || null;
}

function openWaterColumn(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return false;
  for (let dy = 1; dy <= 8; dy += 1) {
    const block = emergencyBlockAt(bot, feet.x, feet.y + dy, feet.z);
    if (!block) return false;
    if (emergencyWater(block)) continue;
    if (emergencyAir(block)) return true;
    return false;
  }
  return false;
}

// m2h: a surface pond reaches real sky above the bot's own column; a flooded
// shaft or a cave pocket is capped by stone/clay one or two blocks above the
// water. Only the sky column may demand a full surfacing on every swim bit;
// the capped shaft keeps the m2g two-bit dry-stair switch.
function openSkyColumn(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return false;
  for (let dy = 1; dy <= 8; dy += 1) {
    const block = emergencyBlockAt(bot, feet.x, feet.y + dy, feet.z);
    if (!block) return false;
    if (emergencyWater(block) || emergencyAir(block)) continue;
    return false;
  }
  return true;
}

// m2k9: only a true 1x2 tunnel under a solid cap reads as an "unswimmable"
// water column: the head cell is wet and the cap sits directly above it
// (feet.y+2), or one water cell of headroom precedes that cap. An air gap
// above the water (m2g pond/shaft, m2h overhang) is left to the existing
// swim/dry-stair/overhang ladder.
function waterTunnelCapped(bot, feet) {
  if (!feet) return false;
  if (!emergencyWater(emergencyBlockAt(bot, feet.x, feet.y + 1, feet.z))) return false;
  const above = emergencyBlockAt(bot, feet.x, feet.y + 2, feet.z);
  const above2 = emergencyBlockAt(bot, feet.x, feet.y + 3, feet.z);
  if (!above || !above2) return false;
  if (emergencyWater(above) && emergencySolid(above2)) return true;
  return emergencySolid(above) && !emergencyWater(above);
}

// A dry 1x2 stand reachable laterally from a flooded tunnel: feet and head are
// real air, the floor is solid and dry, and the cell above the head is a dry
// cap (solid or air) — never another water cell that would drip back in.
function waterDryStand(bot, cell) {
  const foot = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
  const head = emergencyBlockAt(bot, cell.x, cell.y + 1, cell.z);
  const floor = emergencyBlockAt(bot, cell.x, cell.y - 1, cell.z);
  const ceiling = emergencyBlockAt(bot, cell.x, cell.y + 2, cell.z);
  if (!foot || !head || !floor || !ceiling) return false;
  if (!emergencyAir(foot) || !emergencyAir(head)) return false;
  if (!emergencySolid(floor) || emergencyWater(floor)) return false;
  if (emergencyWater(ceiling)) return false;
  if (!emergencySolid(ceiling) && !emergencyAir(ceiling)) return false;
  for (let dy = 3; dy <= 4; dy += 1) {
    if (emergencyWater(emergencyBlockAt(bot, cell.x, cell.y + dy, cell.z))) return false;
  }
  return true;
}

async function equipEmergencyDigTool(bot, block) {
  const name = String(block?.name || "").replace(/^minecraft:/, ""), soft = EMERGENCY_SOFT_DIG_RE.test(name);
  const items = typeof bot?.inventory?.items === "function" ? bot.inventory.items() : [], norm = (it) => String(it?.name || "").replace(/^minecraft:/, "");
  const tool = soft ? items.find((it) => EMERGENCY_CHEAP_PICK_RE.test(norm(it))) : items.find((it) => norm(it) === "stone_pickaxe");
  if (tool && typeof bot.equip === "function") { try { await bot.equip(tool, "hand"); } catch {} }
  if (/iron_pickaxe/.test(norm(bot?.heldItem))) throw new Error("emergency dig refuses iron_pickaxe");
}

function emergencyDiggable(block) {
  const name = String(block?.name || "");
  return !!block && block.boundingBox === "block" && !emergencyWater(block) && !/lava|fire|magma/.test(name) && !EMERGENCY_NO_DIG_RE.test(name);
}

function emergencyDigCandidates(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return [];
  const out = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [1, 2, 0]) {
      const first = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
      const block = emergencyBlockAt(bot, first.x, first.y, first.z);
      if (!emergencyDiggable(block)) continue;
      const behind = emergencyBlockAt(bot, first.x + dx, first.y, first.z + dz);
      if (emergencyWater(behind) || /lava/.test(String(behind?.name || ""))) continue;
      out.push({ ...first, dx, dz, score: (dy === 1 ? 0 : dy === 2 ? 0.4 : 1) });
    }
  }
  return out.sort((a, b) => a.score - b.score);
}

// A breach is a water cell next to the bot's tunnel that has a solid face to
// place against. Sealing the source above the feet stops the flow instead of
// letting the low-air escape dig deeper into the aquifer.
function emergencySealCandidates(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return [];
  const out = [];
  const faces = [[0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0]];
  // Death @158,14,87: the only dry cell was the air at the top of the water
  // column, and the bot cobbled the cell above its own head (158,16,87) while
  // "sealing a breach". That turned the escape shaft into a lid. Never seal
  // the bot's own column while it still leads upward to air.
  const openColumn = openWaterColumn(bot);
  for (let dy = 0; dy <= 2; dy += 1) {
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!dx && !dz && (dy === 0 || openColumn)) continue;
      const x = feet.x + dx;
      const y = feet.y + dy;
      const z = feet.z + dz;
      const wet = emergencyBlockAt(bot, x, y, z);
      if (!emergencyWater(wet)) continue;
      // Never fill the cell holding the bot's feet/head: that would shove a
      // cobble into the hitbox instead of stopping the inflow.
      if ((x === feet.x && z === feet.z && (y === feet.y || y === feet.y + 1))) continue;
      for (const [fx, fy, fz] of faces) {
        const ref = { x: x + fx, y: y + fy, z: z + fz };
        if (!emergencySolid(emergencyBlockAt(bot, ref.x, ref.y, ref.z))) continue;
        const source = emergencyWaterTop(wet) === 1 ? 0 : 2;
        out.push({ x, y, z, ref, face: { x: -fx, y: -fy, z: -fz }, score: source + Math.abs(dy - 1) * 0.5 });
        break;
      }
    }
  }
  return out.sort((a, b) => a.score - b.score);
}

function boundedEmergencyPromise(promise, timeoutMs, message) {
  const wrapped = Promise.resolve(promise);
  wrapped.catch(() => {});
  let timer = null;
  return Promise.race([
    wrapped,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function normalizeEstimate(raw) {
  if (Number.isFinite(raw)) return { deficit: raw, cost: 1, utility: raw, goal: null };
  const r = raw && typeof raw === "object" ? raw : {};
  const deficit = Number.isFinite(Number(r.deficit)) ? Number(r.deficit) : 0;
  const cost = Math.max(0.001, Number.isFinite(Number(r.cost)) ? Number(r.cost) : 1);
  const utility = Number.isFinite(Number(r.utility)) ? Number(r.utility) : deficit / cost;
  return { ...r, deficit, cost, utility };
}

/**
 * Small utility/goal planner. It scores deficit reduction per unit time,
 * keeps the incumbent on close scores (hysteresis), cool downs repeatedly
 * rejected routes, and treats the legacy progression ladder as exactly one
 * fallback candidate — never as a second concurrent owner.
 */
export class UtilityGoalPlanner {
  constructor({
    modules = [],
    legacyAdapter = null,
    strictUtility = false,
    legitRun = false,
    control = null,
    fireTracker = null,
    detectPhase = null,
    log = () => {},
    hysteresis = 0.12,
    cooldownMs = 45000,
    lowAirBudgetMs = LOW_AIR_BUDGET_MS,
    now = Date.now,
  } = {}) {
    this.modules = [];
    for (const module of modules) this.register(module);
    this.legacyAdapter = legacyAdapter;
    this.strictUtility = strictUtility === true || process.env.CLEAR_PLANNER === "utility";
    this.legitRun = legitRun === true || process.env.LEGIT_RUN === "1";
    this.legacyFallbacks = 0;
    this.control = control || new MotionControl({ now });
    this.fireTracker = fireTracker || new FireResistanceTracker({ now });
    this.detectPhase = detectPhase;
    this.log = log;
    this.hysteresis = Math.max(0, Number(hysteresis) || 0);
    this.cooldownMs = Math.max(1000, Number(cooldownMs) || 45000);
    this.lowAirBudgetMs = Math.max(500, Number(lowAirBudgetMs) || LOW_AIR_BUDGET_MS);
    this.now = now;
    this.bot = null;
    this.mcData = null;
    this.state = null;
    this.combat = null;
    this.lastModuleId = null;
    this.lastModuleAt = 0;
    this.lastEstimate = null;
    this._lastDrySafe = null;
    this._lowAirLast = null;
    this._lowAirRepeats = 0;
    this._lowAirNoRise = 0;
    this._lowAirDigShift = 0;
    this._lowAirSubmergedStreak = 0;
    this._lowAirSubmergedSince = 0;
    this._wetTargetBans = new Map();
    this._routeFailures = new Map();
    this._routeCooldowns = new Map();
    this._routeCooldownMeta = new Map();
    this._lastWait = null;
    this._migratedHolds = 0;
    this._migratedHoldAnchor = null;
    this._forcedTunnelRelocations = 0;
    this._supplyHold = null;
    this._supplyResolveHold = null;
    this._handoffModuleId = null;
    this._plannerLogKey = null;
    this._plannerLogAt = null;
  }

  register(module) {
    if (!module?.id || typeof module.step !== "function") throw new Error("planner module needs id and step()");
    this.modules.push(module);
    return module;
  }

  attach({ bot, mcData, state, combat, generation = null, log = null } = {}) {
    if (bot) this.bot = bot;
    if (mcData) this.mcData = mcData;
    if (state) this.state = state;
    if (combat) this.combat = combat;
    if (log) this.log = log;
    if (generation != null) this.control.setGeneration(Number(generation));
    if (mcData && typeof this.fireTracker.setMcData === "function") this.fireTracker.setMcData(mcData);
    if (this.bot) this.fireTracker.attach(this.bot);
    if (this.combat && typeof this.combat.setOwnershipControl === "function") {
      this.combat.setOwnershipControl(this.control);
    }
    return this;
  }

  handleDisconnect() {
    this.control.abort("connection-lost");
    this.fireTracker.reconnect();
    this._lastSnapshotHp = null;
    if (this.combat && typeof this.combat.releaseFight === "function") {
      try {
        this.combat.releaseFight();
      } catch {
        /* combat may already be down with the socket */
      }
    }
  }

  snapshot(bot = this.bot, state = this.state) {
    return collectSnapshot(bot, state, { fireTracker: this.fireTracker, mcData: this.mcData });
  }

  _phase(bot, state) {
    try {
      if (typeof this.detectPhase === "function") return this.detectPhase(bot);
    } catch {
      /* fall back to state below */
    }
    return state?.phase || bot?._plannerPhase || "wood";
  }

  _headSubmerged(bot = this.bot) {
    const pos = bot?.entity?.position;
    if (!pos) return false;
    const eyeY = Number(pos.y) + Number(bot?.entity?.eyeHeight ?? 1.62);
    const x = Math.floor(Number(pos.x));
    const y = Math.floor(eyeY);
    const z = Math.floor(Number(pos.z));
    const block = emergencyBlockAt(bot, x, y, z);
    const top = emergencyWaterTop(block);
    if (top == null) return false;
    // A water block with water directly above it is a full column; a lone
    // level 1..7 film only reaches partway up the cube.
    if (emergencyWater(emergencyBlockAt(bot, x, y + 1, z))) return true;
    return eyeY < y + top - 1e-4;
  }

  _suffocating(bot = this.bot) {
    const pos = bot?.entity?.position;
    const feet = emergencyFloorPoint(pos);
    if (!feet) return false;
    const eyeY = Number(pos.y) + Number(bot?.entity?.eyeHeight ?? 1.62);
    const eyeCellY = Number.isFinite(eyeY) ? Math.floor(eyeY) : feet.y + 1;
    const eyeBlock = emergencyBlockAt(bot, feet.x, eyeCellY, feet.z);
    const headBlock = emergencyBlockAt(bot, feet.x, feet.y + 1, feet.z);
    // m2k4 #18C: a solid opaque block at the actual eye height is suffocation
    // at any hp, including hp === 20. The old hp<20 gate waited for the first
    // damage tick after a fresh gravel head had already sealed the eyes.
    // A live client is the freshness proof for ordinary stone: an old mock
    // that fills every cell with a fixed stone block is not a burial.
    const liveWorld = !!bot?._client;
    const solidAtEye = (block, y) => {
      if (!emergencySuffocatingBlock(block) || !emergencyBlockMatchesCell(block, feet.x, y, feet.z)) return false;
      const name = String(block.name || "").replace(/^minecraft:/, "");
      return liveWorld || FALLING_HEAD_RE.test(name);
    };
    if (solidAtEye(eyeBlock, eyeCellY) || solidAtEye(headBlock, feet.y + 1)) return true;
    // After a burial the column above can still be collapsing even though the
    // head cell was just cleared. Keep the emergency alive until the bot stands
    // under a ceiling that is really free of gravity blocks/falling entities.
    if (this._gravityEvacActive()) return hasGravityOverhead(bot, feet.x, feet.y, feet.z, 3);
    return false;
  }

  _gravityEvacActive() {
    const evac = this._gravityEvac;
    if (!evac || typeof evac !== "object") return false;
    if (this.now() > Number(evac.until) || 0) {
      this._gravityEvac = null;
      return false;
    }
    return true;
  }

  _suffocationHazardBannedColumn(cell, now = this.now()) {
    const table = this.state?._suffocationHazardCols;
    if (!table || typeof table !== "object" || !cell) return false;
    const key = `${Math.floor(Number(cell.x))},${Math.floor(Number(cell.z))}`;
    const at = Number(table[key]) || 0;
    return !!at && now - at < SUFFOCATION_HAZARD_TTL_MS;
  }

  _recordSuffocationHazard(bot, feet, now = this.now()) {
    const state = this.state;
    if (!state || typeof state !== "object") return 0;
    if (!state._suffocationHazardCols || typeof state._suffocationHazardCols !== "object" || Array.isArray(state._suffocationHazardCols)) {
      state._suffocationHazardCols = {};
    }
    const table = state._suffocationHazardCols;
    const banned = [];
    const ban = (x, z) => {
      const key = `${Math.floor(Number(x))},${Math.floor(Number(z))}`;
      table[key] = now;
      if (!banned.includes(key)) banned.push(key);
    };
    ban(feet.x, feet.z);
    // Only adjacent columns that themselves carry gravity above the same y;
    // banning every neighbouring column would also ban the dry escape cell.
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        if (!dx && !dz) continue;
        for (let dy = 1; dy <= 3; dy += 1) {
          if (isGravityBlock(emergencyBlockAt(bot, feet.x + dx, feet.y + dy, feet.z + dz))) {
            ban(feet.x + dx, feet.z + dz);
            break;
          }
        }
      }
    }
    for (const [key, at] of Object.entries(table)) {
      if (now - (Number(at) || 0) >= SUFFOCATION_HAZARD_TTL_MS) delete table[key];
    }
    const live = Object.entries(table);
    if (live.length > SUFFOCATION_HAZARD_MAX_COLUMNS) {
      live.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
      live.slice(0, live.length - SUFFOCATION_HAZARD_MAX_COLUMNS).forEach(([oldKey]) => delete table[oldKey]);
    }
    state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
    const tunnel = state.memory.ironTunnel && typeof state.memory.ironTunnel === "object" ? state.memory.ironTunnel : {};
    tunnel.hazardCells = tunnel.hazardCells && typeof tunnel.hazardCells === "object" && !Array.isArray(tunnel.hazardCells) ? tunnel.hazardCells : {};
    for (const key of banned) {
      const [x, z] = key.split(",").map(Number);
      tunnel.hazardCells[`${x},${feet.y},${z}`] = now;
    }
    state.memory.ironTunnel = tunnel;
    state._forceTunnelRelocate = true;
    state.memory._forceTunnelRelocate = true;
    state.memory._gravityHazardAt = { x: feet.x, z: feet.z, at: now };
    state._suffocationHazardAt = { x: feet.x, y: feet.y, z: feet.z, at: now };
    state.memory.suffocationHazardBans = (Number(state.memory.suffocationHazardBans) || 0) + banned.length;
    this._gravityEvac = {
      x: feet.x,
      y: feet.y,
      z: feet.z,
      until: now + GRAVITY_EVAC_TTL_MS,
    };
    return banned.length;
  }

  _gravityStandSafe(bot, cell, now = this.now()) {
    const foot = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
    const head = emergencyBlockAt(bot, cell.x, cell.y + 1, cell.z);
    const floor = emergencyBlockAt(bot, cell.x, cell.y - 1, cell.z);
    const ceiling = emergencyBlockAt(bot, cell.x, cell.y + 2, cell.z);
    if (!foot || !head || !floor || !ceiling) return false;
    if (!emergencyAir(foot) || !emergencyAir(head)) return false;
    if (emergencyAir(floor) || emergencyWater(floor)) return false;
    const floorName = String(floor.name || "").replace(/^minecraft:/, "");
    const ceilingName = String(ceiling.name || "").replace(/^minecraft:/, "");
    if (EMERGENCY_FLUID_RE.test(floorName) || EMERGENCY_FLUID_RE.test(ceilingName)) return false;
    if (isGravityBlock(foot) || isGravityBlock(head) || isGravityBlock(floor) || isGravityBlock(ceiling)) return false;
    if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, 3)) return false;
    if (this._suffocationHazardBannedColumn(cell, now)) return false;
    return true;
  }

  _gravityEvacCandidates(bot, feet, now = this.now()) {
    const candidates = [];
    const seen = new Set();
    const consider = (x, y, z, source) => {
      const cell = { x: Math.floor(Number(x)), y: Math.floor(Number(y)), z: Math.floor(Number(z)) };
      if (![cell.x, cell.y, cell.z].every(Number.isFinite)) return;
      if (cell.x === feet.x && cell.y === feet.y && cell.z === feet.z) return;
      const distance = Math.hypot(cell.x - feet.x, cell.z - feet.z);
      if (distance > GRAVITY_EVAC_RADIUS + 0.01) return;
      if (!this._gravityStandSafe(bot, cell, now)) return;
      const key = `${cell.x},${cell.y},${cell.z}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ ...cell, distance, source });
    };
    const trail = this.state?.memory?.ironTunnel?.trail;
    for (const point of Array.isArray(trail) ? trail : []) {
      if (Math.abs(Number(point?.y) - feet.y) > 1) continue;
      const distance = Math.hypot(Number(point?.x) - feet.x, Number(point?.z) - feet.z);
      if (distance < 1 || distance > GRAVITY_EVAC_RADIUS) continue;
      consider(point.x, point.y, point.z, "trail");
    }
    for (let dx = -GRAVITY_EVAC_RADIUS; dx <= GRAVITY_EVAC_RADIUS; dx += 1) {
      for (let dz = -GRAVITY_EVAC_RADIUS; dz <= GRAVITY_EVAC_RADIUS; dz += 1) {
        if (!dx && !dz) continue;
        const distance = Math.hypot(dx, dz);
        if (distance > GRAVITY_EVAC_RADIUS) continue;
        for (const dy of [0, 1, -1]) consider(feet.x + dx, feet.y + dy, feet.z + dz, "ring");
      }
    }
    candidates.sort((a, b) => (a.source === b.source ? 0 : a.source === "trail" ? -1 : 1) || a.distance - b.distance);
    return candidates;
  }

  async _steerGravityEvacuation(bot, token, target, ms = GRAVITY_EVAC_STEP_MS) {
    const pos = bot?.entity?.position;
    if (!pos || !target) return false;
    const centerX = Number(target.x) + 0.5;
    const centerZ = Number(target.z) + 0.5;
    const closeEnough = () => {
      const now = bot?.entity?.position;
      return !!now && Math.hypot(now.x - centerX, now.z - centerZ) <= 0.85 && Math.abs(now.y - Number(target.y)) <= 1.35;
    };
    if (!closeEnough()) {
      const yaw = Math.atan2(-(centerX - Number(pos.x)), -(centerZ - Number(pos.z)));
      try {
        await bot.look?.(yaw, 0, false);
      } catch {
        /* best-effort steering */
      }
      try {
        bot.setControlState?.("forward", true);
        bot.setControlState?.("sprint", true);
        const end = Date.now() + ms;
        while (!closeEnough() && Date.now() < end) {
          this.control.assertOwner(token);
          await emergencySleep(60);
        }
      } finally {
        try {
          bot.setControlState?.("forward", false);
          bot.setControlState?.("sprint", false);
        } catch {
          /* controls may be absent in a mock */
        }
      }
    }
    this.control.assertOwner(token);
    return closeEnough();
  }

  _gravityNichePlan(bot, feet, now = this.now()) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const foot = { x: feet.x + dx, y: feet.y, z: feet.z + dz };
      const head = { x: foot.x, y: foot.y + 1, z: foot.z };
      const ceiling = emergencyBlockAt(bot, foot.x, foot.y + 2, foot.z);
      const floor = emergencyBlockAt(bot, foot.x, foot.y - 1, foot.z);
      const footBlock = emergencyBlockAt(bot, foot.x, foot.y, foot.z);
      const headBlock = emergencyBlockAt(bot, head.x, head.y, head.z);
      if (!ceiling || !floor || !footBlock || !headBlock) continue;
      if (isGravityBlock(ceiling) || isGravityBlock(footBlock) || isGravityBlock(headBlock) || isGravityBlock(floor)) continue;
      if (emergencyAir(floor) || emergencyWater(floor)) continue;
      const floorName = String(floor.name || "").replace(/^minecraft:/, "");
      const ceilingName = String(ceiling.name || "").replace(/^minecraft:/, "");
      if (EMERGENCY_FLUID_RE.test(floorName) || EMERGENCY_FLUID_RE.test(ceilingName)) continue;
      if (hasGravityOverhead(bot, foot.x, foot.y, foot.z, 3)) continue;
      if (this._suffocationHazardBannedColumn(foot, now)) continue;
      let diggable = true;
      for (const [cell, block] of [[foot, footBlock], [head, headBlock]]) {
        if (emergencyAir(block)) continue;
        if (block.boundingBox !== "block" || !emergencyDiggable(block)) {
          diggable = false;
          break;
        }
        for (const [ddx, ddy, ddz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const side = emergencyBlockAt(bot, cell.x + ddx, cell.y + ddy, cell.z + ddz);
          if (!side) {
            diggable = false;
            break;
          }
          const sideName = String(side.name || "").replace(/^minecraft:/, "");
          if (EMERGENCY_FLUID_RE.test(sideName)) {
            diggable = false;
            break;
          }
        }
        if (!diggable) break;
      }
      if (!diggable) continue;
      return { foot, head };
    }
    return null;
  }

  async _evacuateGravityColumn(bot, token, feet, now = this.now()) {
    const candidates = this._gravityEvacCandidates(bot, feet, now);
    for (const target of candidates.slice(0, 4)) {
      const reached = await this._steerGravityEvacuation(bot, token, target);
      if (!reached) continue;
      const at = emergencyFloorPoint(bot?.entity?.position) || target;
      if (this._suffocationHazardBannedColumn(at, now)) continue;
      if (hasGravityOverhead(bot, at.x, at.y, at.z, 3)) continue;
      this._gravityEvac = null;
      return { ok: true, ...at, carved: false };
    }
    const niche = this._gravityNichePlan(bot, feet, now);
    if (niche) {
      for (const cell of [niche.head, niche.foot]) {
        const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (emergencyAir(block)) continue;
        if (!emergencyDiggable(block) || isGravityBlock(block)) return null;
        this.control.assertOwner(token);
        try {
          await equipEmergencyDigTool(bot, block);
          await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
          await boundedEmergencyPromise(bot.dig(block, true), 2600, "emergency gravity niche dig timeout");
        } catch {
          return null;
        } finally {
          try {
            bot.stopDigging?.();
          } catch {
            /* no dig in flight */
          }
        }
      }
      const reached = await this._steerGravityEvacuation(bot, token, niche.foot);
      if (reached) {
        const at = emergencyFloorPoint(bot?.entity?.position) || niche.foot;
        if (!hasGravityOverhead(bot, at.x, at.y, at.z, 3)) {
          this._gravityEvac = null;
          return { ok: true, ...at, carved: true };
        }
      }
    }
    return null;
  }

  _noteDryFoot(bot = this.bot) {
    const feet = emergencyFloorPoint(bot?.entity?.position);
    if (!feet || this._headSubmerged(bot)) return;
    if (!emergencySolid(emergencyBlockAt(bot, feet.x, feet.y - 1, feet.z))) return;
    this._lastDrySafe = { ...feet, at: Date.now() };
  }

  _noteLowAirAttempt(start) {
    const same = !!start && !!this._lowAirLast && pointDistance(start, this._lowAirLast) < LOW_AIR_REPEAT_M;
    this._lowAirRepeats = same ? this._lowAirRepeats + 1 : 0;
    // m2g: swimOpen used to count any 0.1-0.6m bob as success. Run #13
    // @142,55,100 repeated that for 90s while the waterfall dragged the bot
    // back to the same feet block. Compare whole-block heights between
    // consecutive low-air bits: two bits without a full block of rise mean the
    // current owns the cell and vertical swim must yield to a real dry escape.
    const y = start ? Math.floor(Number(start.y)) : null;
    const previousY = this._lowAirLast ? Math.floor(Number(this._lowAirLast.y)) : null;
    if (y != null && previousY != null && y > previousY) this._lowAirNoRise = 0;
    else if (y != null && previousY != null) this._lowAirNoRise = (Number(this._lowAirNoRise) || 0) + 1;
    else this._lowAirNoRise = 0;
    this._lowAirLast = start ? { x: Number(start.x), y: Number(start.y), z: Number(start.z) } : null;
    if (this._lowAirRepeats > 0) this._lowAirDigShift += 1;
    return this._lowAirRepeats;
  }

  _wetTargetKey(target) {
    return `${Math.floor(Number(target.x))},${Math.floor(Number(target.y))},${Math.floor(Number(target.z))}`;
  }

  _wetTargetBanned(target, now = this.now()) {
    const key = this._wetTargetKey(target);
    const until = this._wetTargetBans.get(key);
    if (until == null) return false;
    if (until > now) return true;
    this._wetTargetBans.delete(key);
    return false;
  }

  _banWetTarget(target) {
    this._wetTargetBans.set(this._wetTargetKey(target), this.now() + LOW_AIR_WET_TARGET_BAN_MS);
  }

  _dryFooting(bot = this.bot) {
    const feet = emergencyFloorPoint(bot?.entity?.position);
    if (!feet || this._headSubmerged(bot)) return false;
    return emergencyAir(emergencyBlockAt(bot, feet.x, feet.y, feet.z))
      && emergencySolid(emergencyBlockAt(bot, feet.x, feet.y - 1, feet.z));
  }

  // m2h: a solid cap directly above a water pocket (dirt/grass over the pond
  // bank, stone/clay over a shaft) keeps the head in the last water cell even
  // when the column above looks breathable. Open the cap from below, then bob
  // into the freed air in the same beat. Hand first; never an iron pickaxe.
  async _digEmergencyCeiling(bot, token, t0) {
    if (typeof bot?.dig !== "function") return null;
    const feet = emergencyFloorPoint(bot?.entity?.position);
    if (!feet || !this._headSubmerged(bot)) return null;
    let capStart = null;
    let capCount = 0;
    let opened = false;
    for (let y = feet.y + 1; y <= feet.y + 8; y += 1) {
      const block = emergencyBlockAt(bot, feet.x, y, feet.z);
      const name = String(block?.name || "").replace(/^minecraft:/, "");
      if (!block) return null;
      if (emergencyAir(block)) {
        if (capStart == null) continue;
        opened = true;
        break;
      }
      if (emergencyWater(block)) {
        if (capStart != null) return null;
        continue;
      }
      if (/lava|fire|magma/.test(name) || FALLING_HEAD_RE.test(name)) return null;
      if (!emergencyDiggable(block)) return null;
      if (capStart == null) capStart = y;
      capCount += 1;
      if (capCount > 2) return null;
    }
    if (!opened || capStart == null) return null;
    let dug = 0;
    for (let i = 0; i < capCount; i += 1) {
      if (this._remainingLowAirMs(t0) < 700) break;
      const y = capStart + i;
      const block = emergencyBlockAt(bot, feet.x, y, feet.z);
      if (!emergencyDiggable(block)) break;
      if (!Number.isFinite(this._waterDigCost(bot, [{ x: feet.x, y, z: feet.z }], t0))) break;
      const hadLock = !!bot._toolLock; this.control.assertOwner(token);
      try { bot._toolLock = true;
        await equipEmergencyDigTool(bot, block);
        await bot.lookAt?.(new Vec3(feet.x + 0.5, y + 0.5, feet.z + 0.5), true).catch(() => {});
        await boundedEmergencyPromise(
          bot.dig(block),
          Math.min(LOW_AIR_DIG_MS, this._remainingLowAirMs(t0)),
          "emergency ceiling dig timeout",
        );
        dug += 1;
      } catch {
        break;
      } finally { bot._toolLock = hadLock;
        try {
          bot.stopDigging?.();
        } catch {
          /* no dig in flight */
        }
      }
      if (emergencySolid(emergencyBlockAt(bot, feet.x, y, feet.z))) break;
    }
    if (!dug) return null;
    if (this._headSubmerged(bot) && this._remainingLowAirMs(t0) > 600) {
      await this._swimUpEmergency(bot, token, Math.min(500, this._remainingLowAirMs(t0)));
    }
    if (this._headSubmerged(bot)) return null;
    return { ok: true, x: feet.x, y: capStart, z: feet.z, dug, headDry: true };
  }

  // m2h: floating at the surface of a two-deep pond bobs forever because a
  // released jump sinks straight back. Put one block under the feet (place it
  // into the feet cell while jumping) so the bot stands with its head in air.
  async _pillarEmergency(bot, token, t0) {
    if (typeof bot?.placeBlock !== "function" || !bot?.inventory?.items) return null;
    const feet = emergencyFloorPoint(bot?.entity?.position);
    if (!feet) return null;
    if (!emergencyWater(emergencyBlockAt(bot, feet.x, feet.y, feet.z))) return null;
    const support = emergencyBlockAt(bot, feet.x, feet.y - 1, feet.z);
    if (!emergencySolid(support)) return null;
    if (!emergencyAir(emergencyBlockAt(bot, feet.x, feet.y + 2, feet.z))) return null;
    const item = bot.inventory.items().find((it) => SEAL_BLOCK_RE.test(String(it?.name || "")));
    if (!item || this._remainingLowAirMs(t0) < 600) return null;
    let placed = false;
    this.control.assertOwner(token);
    try {
      await bot.equip?.(item, "hand");
      bot.setControlState?.("jump", true);
      await emergencySleep(120);
      await bot.lookAt?.(new Vec3(feet.x + 0.5, feet.y + 0.5, feet.z + 0.5), true).catch(() => {});
      await boundedEmergencyPromise(
        bot.placeBlock(support, new Vec3(0, 1, 0)),
        Math.min(900, this._remainingLowAirMs(t0)),
        "emergency pillar timeout",
      );
      const now = emergencyBlockAt(bot, feet.x, feet.y, feet.z);
      placed = !!now && !emergencyWater(now);
    } catch {
      placed = false;
    } finally {
      try {
        bot.setControlState?.("jump", false);
      } catch {
        /* controls may be absent in a mock */
      }
    }
    if (!placed) return null;
    if (this._headSubmerged(bot) && this._remainingLowAirMs(t0) > 500) {
      await this._swimUpEmergency(bot, token, Math.min(450, this._remainingLowAirMs(t0)));
    }
    if (this._headSubmerged(bot)) return null;
    return { ok: true, x: feet.x, y: feet.y, z: feet.z, headDry: true };
  }

  _emergencyReason(snapshot, bot = this.bot) {
    if (!snapshot) return null;
    if (snapshot.lava?.feet || snapshot.lava?.head) return "lava-contact";
    // A solid block in the head cell is in-wall suffocation: ~2 hp/s with no
    // knockback and no way for the pathfinder to move out. It outranks
    // low-air, damage-taken and every stage goal (death @140,38,103).
    if (this._suffocating(bot)) return "suffocating";
    // oxygenLevel can stay stale at 2..4 after surfacing; only a head that is
    // actually below the fluid surface is a low-air emergency.
    if (this._headSubmerged(bot)) return "low-air";
    if (this._lastSnapshotHp != null && snapshot.hp > 0 && this._lastSnapshotHp - snapshot.hp >= 2) return "damage-taken";
    if (snapshot.hp > 0 && snapshot.hp <= 4.5) return "critical-hp";
    // A trident-drowned inside 14m outranks any portal/scout beat at any hp:
    // the reflex faces it behind the shield, and walking the trail turns the
    // back on the next throw (run 20261212 @106,75,149: 20 -> 0.5 in 3.5s).
    if (snapshot.hp > 0 && tridentDrownedNear(bot, 14)) return "combat-defense";
    // Keep expedition movement suspended through the next jump, even at full HP.
    const me = bot?.entity?.position;
    if (me && (snapshot.dim ?? bot.game?.dimension) === "the_nether") {
      const wounded = snapshot.hp > 0 && snapshot.hp <= 15;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity || e.isValid === false || e.dead || Number(e.health ?? e.hp ?? 20) <= 0) continue;
        if ((e.name ?? e.mobType) !== "magma_cube") continue;
        const dy = Math.abs(e.position.y - me.y);
        const d = Math.hypot(e.position.x - me.x, dy, e.position.z - me.z);
        if (((d <= 5.5 && dy <= 3.5) || (wounded && d <= 8 && dy <= 4.5)) && isMagmaThreatActive(bot, e, { me, hp: snapshot.hp, lastHurtAt: bot?._combatReflex?._lastHurtAt ?? bot?._combatReflexInstance?._lastHurtAt ?? bot?._lastHurtAt, now: Date.now() })) return "combat-defense";
      }
    }
    // hp=6 with a zombie at 8m inside an active portal errand is a defense
    // emergency, not another portal-supply wait.
    if (snapshot.hp > 0 && snapshot.hp <= 10 && emergencyHostileNear(bot, 10)) return "combat-defense";
    const contact = snapshot.criticalContact;
    const calmPiglin =
      contact?.name === "piglin" &&
      snapshot.armor?.hasGoldHelmet === true &&
      contact.angry !== true &&
      contact.hostile !== true &&
      contact.aggressive !== true &&
      contact.targeted !== true;
    if (contact && !calmPiglin && (contact.distance <= 1.2 || contact.name !== "blaze")) return `critical-contact:${contact.name}`;
    return null;
  }

  async _steerEmergencyEscape(bot, token, target, ms = 720) {
    const pos = bot?.entity?.position;
    if (!pos || !target) return { moved: 0, close: false };
    const start = { x: pos.x, y: pos.y, z: pos.z };
    const center = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
    const closeEnough = () => {
      const now = bot?.entity?.position;
      return !!now && Math.hypot(now.x - center.x, now.z - center.z) <= 0.85 && Math.abs(now.y - center.y) <= 1.35;
    };
    if (!closeEnough()) {
      const dx = center.x - pos.x;
      const dz = center.z - pos.z;
      const yaw = Math.atan2(-dx, -dz);
      try {
        await bot.look?.(yaw, 0, false);
      } catch {
        /* best-effort steering */
      }
      try {
        bot.setControlState?.("jump", Number(target.y) > Math.floor(Number(pos.y)));
        bot.setControlState?.("forward", true);
        bot.setControlState?.("sprint", true);
        const end = Date.now() + ms;
        while (!closeEnough() && Date.now() < end) {
          this.control.assertOwner(token);
          await emergencySleep(60);
        }
      } finally {
        try {
          bot.setControlState?.("forward", false);
          bot.setControlState?.("sprint", false);
          bot.setControlState?.("jump", false);
        } catch {
          /* controls may be absent in a mock */
        }
      }
    }
    const endPos = bot?.entity?.position;
    this.control.assertOwner(token);
    return { moved: pointDistance(start, endPos), close: closeEnough() };
  }

  async _swimUpEmergency(bot, token, ms = 620) {
    const startPos = bot?.entity?.position;
    const start = startPos ? { x: startPos.x, y: startPos.y, z: startPos.z } : null;
    try {
      if (bot.entity?.yaw != null) await bot.look?.(bot.entity.yaw, Math.PI / 2, true).catch(() => {});
      bot.setControlState?.("jump", true);
      const end = Date.now() + ms;
      while (Date.now() < end) {
        this.control.assertOwner(token);
        if (!this._headSubmerged(bot)) break;
        await emergencySleep(60);
      }
    } finally {
      try {
        bot.setControlState?.("jump", false);
      } catch {
        /* controls may be absent in a mock */
      }
    }
    const endPos = bot?.entity?.position;
    this.control.assertOwner(token);
    return pointDistance(start, endPos);
  }

  _remainingLowAirMs(t0) {
    const budget = Math.min(this.lowAirBudgetMs, LOW_AIR_HARD_BUDGET_MS);
    return Math.max(0, budget - (Date.now() - t0));
  }

  async _digEmergencyAirPocket(bot, token, t0, shift = 0) {
    if (typeof bot?.dig !== "function") return null;
    const all = emergencyDigCandidates(bot);
    if (!all.length) return null;
    const ordered = [];
    for (let i = 0; i < all.length; i += 1) ordered.push(all[(i + shift) % all.length]);
    for (const candidate of ordered.slice(0, LOW_AIR_DIG_CANDIDATES)) {
      let dug = 0;
      for (let depth = 1; depth <= 2; depth += 1) {
        const remaining = this._remainingLowAirMs(t0);
        if (remaining < 500) return null;
        const cell = {
          x: candidate.x + candidate.dx * (depth - 1),
          y: candidate.y,
          z: candidate.z + candidate.dz * (depth - 1),
        };
        const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (emergencyAir(block) && !emergencyWater(block)) {
          return { ok: true, x: cell.x, y: cell.y, z: cell.z, dug, connected: true };
        }
        if (!emergencyDiggable(block)) break;
        if (!Number.isFinite(this._waterDigCost(bot, [{ x: cell.x, y: cell.y, z: cell.z }], t0))) break;
        const hadLock = !!bot._toolLock; this.control.assertOwner(token);
        try { bot._toolLock = true;
          // Mineflayer's digTime divides by 5 for an eye in water and again
          // for not being on the ground: without the best tool the 6.5s cap
          // expired forever and the act burned 4x6.5s on one cell. m2h: the
          // emergency only ever picks a cheap wooden/stone/golden pickaxe;
          // dirt/grass/clay comes out bare-handed.
          await equipEmergencyDigTool(bot, block);
          await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
          await boundedEmergencyPromise(bot.dig(block), Math.min(LOW_AIR_DIG_MS, remaining), "emergency air dig timeout");
          dug += 1;
        } catch {
          try {
            bot.stopDigging?.();
          } catch {
            /* no dig in flight */
          }
          break;
        } finally { bot._toolLock = hadLock;
          try {
            bot.stopDigging?.();
          } catch {
            /* no dig in flight */
          }
        }
        const opened = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (emergencyAir(opened) && !emergencyWater(opened)) {
          this.control.assertOwner(token);
          return { ok: true, x: cell.x, y: cell.y, z: cell.z, dug };
        }
        const beyond = emergencyBlockAt(bot, cell.x + candidate.dx, cell.y, cell.z + candidate.dz);
        if (emergencyAir(beyond) && !emergencyWater(beyond)) {
          this.control.assertOwner(token);
          return { ok: true, x: cell.x, y: cell.y, z: cell.z, dug, connected: true };
        }
      }
    }
    return null;
  }

  async _sealWaterBreach(bot, token, t0) {
    if (typeof bot?.placeBlock !== "function" || !bot?.inventory?.items) return null;
    const item = bot.inventory.items().find((it) => SEAL_BLOCK_RE.test(String(it?.name || "")));
    if (!item) return null;
    let placed = 0;
    let first = null;
    for (const cell of emergencySealCandidates(bot).slice(0, 2)) {
      if (this._remainingLowAirMs(t0) < 900) break;
      this.control.assertOwner(token);
      // The previous placement may already have drained this cell.
      if (!emergencyWater(emergencyBlockAt(bot, cell.x, cell.y, cell.z))) continue;
      try {
        await bot.equip?.(item, "hand");
        const ref = emergencyBlockAt(bot, cell.ref.x, cell.ref.y, cell.ref.z);
        if (!ref) continue;
        await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
        await boundedEmergencyPromise(
          bot.placeBlock(ref, new Vec3(cell.face.x, cell.face.y, cell.face.z)),
          Math.min(2600, this._remainingLowAirMs(t0)),
          "emergency seal timeout",
        );
        const now = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (now && !emergencyWater(now)) {
          placed += 1;
          first = first || { x: cell.x, y: cell.y, z: cell.z };
        }
      } catch {
        try {
          bot.stopDigging?.();
        } catch {
          /* no dig in flight */
        }
      }
    }
    if (!placed) return null;
    // A placed seal only ends the emergency when it actually frees the head.
    // Live 20261212_060921: every act returned "sealed water breach" while the
    // head stayed in a source cell, so dig/swim never ran for 28s (15s of air
    // plus 14s of drowning). Report the placement, but let the caller try the
    // next strategy when the eye is still below the surface.
    return { ok: true, placed, headDry: !this._headSubmerged(bot), ...first };
  }

  _waterHazardBannedColumn(cell, now = this.now()) {
    if (!cell) return false;
    const table = this.state?._waterHazardCols;
    if (!table || typeof table !== "object" || Array.isArray(table)) return false;
    const key = `${Math.floor(Number(cell.x))},${Math.floor(Number(cell.z))}`;
    const at = Number(table[key]) || 0;
    return !!at && now - at < WATER_HAZARD_TTL_MS;
  }

  // m2k9: hand the flooded column to the miner exactly like an m2k4 collapse
  // column — state._waterHazardCols for the planner search, and
  // memory.ironTunnel.hazardCells so equipment never digs back into the breach.
  _recordWaterHazard(bot, feet, now = this.now()) {
    const state = this.state;
    if (!state || typeof state !== "object" || !feet) return 0;
    if (!state._waterHazardCols || typeof state._waterHazardCols !== "object" || Array.isArray(state._waterHazardCols)) {
      state._waterHazardCols = {};
    }
    const table = state._waterHazardCols;
    const banned = [];
    const ban = (x, z) => {
      const key = `${Math.floor(Number(x))},${Math.floor(Number(z))}`;
      table[key] = now;
      if (!banned.includes(key)) banned.push(key);
    };
    ban(feet.x, feet.z);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        if (!dx && !dz) continue;
        for (let dy = 0; dy <= 2; dy += 1) {
          if (emergencyWater(emergencyBlockAt(bot, feet.x + dx, feet.y + dy, feet.z + dz))) {
            ban(feet.x + dx, feet.z + dz);
            break;
          }
        }
      }
    }
    for (const [key, at] of Object.entries(table)) {
      if (now - (Number(at) || 0) >= WATER_HAZARD_TTL_MS) delete table[key];
    }
    const live = Object.entries(table);
    if (live.length > WATER_HAZARD_MAX_COLUMNS) {
      live.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
      live.slice(0, live.length - WATER_HAZARD_MAX_COLUMNS).forEach(([oldKey]) => delete table[oldKey]);
    }
    state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
    const tunnel = state.memory.ironTunnel && typeof state.memory.ironTunnel === "object" ? state.memory.ironTunnel : {};
    tunnel.hazardCells = tunnel.hazardCells && typeof tunnel.hazardCells === "object" && !Array.isArray(tunnel.hazardCells) ? tunnel.hazardCells : {};
    for (const key of banned) {
      const [x, z] = key.split(",").map(Number);
      tunnel.hazardCells[`${x},${feet.y},${z}`] = now;
    }
    state.memory.ironTunnel = tunnel;
    state._forceTunnelRelocate = true;
    state.memory._forceTunnelRelocate = true;
    state.memory.waterHazardAt = { x: feet.x, y: feet.y, z: feet.z, at: now };
    state.memory.waterHazardBans = (Number(state.memory.waterHazardBans) || 0) + banned.length;
    return banned.length;
  }

  // Nearest dry 1x2 stand in a 1..6m lateral ring. Only same-level and +1/-1
  // already-reachable stands are considered: an unreachable +2 cell behind a
  // lip belongs to the m2h retreat/overhang ladder (it steers once then bans).
  _waterDryCellPlan(bot, feet, now = this.now()) {
    if (!feet) return null;
    const trail = this.state?.memory?.ironTunnel?.trail;
    const candidates = [];
    for (let radius = 1; radius <= WATER_LATERAL_RADIUS; radius += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dz = -radius; dz <= radius; dz += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
          for (const dy of [0, 1, -1, -2]) {
            const cell = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
            if (this._waterHazardBannedColumn(cell, now)) continue;
            if (this._wetTargetBanned(cell)) continue;
            if (!waterDryStand(bot, cell)) continue;
            if (!waterReachable(bot, feet, cell)) continue;
            let score = Math.hypot(dx, dz) + Math.abs(dy) * 0.9 - dy * 0.1;
            if (Array.isArray(trail) && trail.some((point) => Math.hypot(Number(point?.x) - cell.x, Number(point?.z) - cell.z) < 1.6)) {
              score -= 0.6;
            }
            candidates.push({ ...cell, score });
          }
        }
      }
    }
    candidates.sort((a, b) => a.score - b.score);
    return candidates[0] || null;
  }

  // Bounded manual steering for a 1..4m water exit. Never a goto: a liquidCost
  // pathfinder hangs under water, so this drives look+forward+jump itself and
  // hard-stops at the budget with every control released in finally.
  async _steerWaterLateral(bot, token, target, budgetMs = WATER_ESCAPE_BUDGET_MS) {
    const startPos = bot?.entity?.position;
    const start = startPos ? { x: startPos.x, y: startPos.y, z: startPos.z } : null;
    if (!start || !target) return { moved: 0, close: false, dry: false };
    const centerX = target.x + 0.5;
    const centerZ = target.z + 0.5;
    const closeEnough = () => {
      const now = bot?.entity?.position;
      return !!now && Math.hypot(now.x - centerX, now.z - centerZ) <= 0.9 && Math.abs(now.y - Number(target.y)) <= 1.2;
    };
    const deadline = Date.now() + budgetMs;
    try {
      while (Date.now() < deadline) {
        if (!this._headSubmerged(bot)) break;
        this.control.assertOwner(token);
        const pos = bot?.entity?.position;
        if (!pos) break;
        const dx = centerX - Number(pos.x);
        const dz = centerZ - Number(pos.z);
        if (Math.hypot(dx, dz) > 0.9) {
          const yaw = Math.atan2(-dx, -dz);
          try {
            await bot.look?.(yaw, 0, false);
          } catch {
            /* best-effort steering */
          }
        }
        bot.setControlState?.("jump", Number(target.y) - Math.floor(Number(pos.y)) > 0);
        bot.setControlState?.("forward", true);
        bot.setControlState?.("sprint", true);
        const spanEnd = Math.min(deadline, Date.now() + WATER_ESCAPE_STEP_MS);
        while (Date.now() < spanEnd) {
          await emergencySleep(Math.min(60, Math.max(1, spanEnd - Date.now())));
          if (!this._headSubmerged(bot)) break;
        }
      }
      this.control.assertOwner(token);
      const endPos = bot?.entity?.position;
      return { moved: pointDistance(start, endPos), close: closeEnough(), dry: !this._headSubmerged(bot) };
    } finally {
      try {
        bot.setControlState?.("forward", false);
        bot.setControlState?.("sprint", false);
        bot.setControlState?.("jump", false);
      } catch {
        /* controls may be absent in a mock */
      }
      try {
        bot.pathfinder?.setGoal?.(null);
      } catch {
        /* pathfinder may not be ready */
      }
    }
  }

  _waterWallSides(bot, feet) {
    if (!feet) return 0;
    let wet = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (emergencyWater(emergencyBlockAt(bot, feet.x + dx, feet.y, feet.z + dz))) wet += 1;
    }
    return wet;
  }

  _waterDigCost(bot, cells, t0) {
    if (typeof bot?.digTime !== "function") return 0;
    const ox = Number(bot?.oxygenLevel), hp = Number(bot?.health);
    const cap = Math.min(LOW_AIR_DIG_MS, t0 == null ? LOW_AIR_DIG_MS : this._remainingLowAirMs(t0), Number.isFinite(ox) ? Math.max(0, ox * 750 + (Number.isFinite(hp) ? hp * 500 : 0)) : LOW_AIR_DIG_MS);
    const wet = bot?.entity?.isInWater === true || this._headSubmerged(bot), float = bot?.entity?.onGround === false;
    const items = typeof bot?.inventory?.items === "function" ? bot.inventory.items() : [], norm = (it) => String(it?.name || "").replace(/^minecraft:/, "");
    const held = bot.heldItem;
    let total = 0;
    try {
      for (const cell of cells) {
        const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (!block || emergencyAir(block)) continue;
        const soft = EMERGENCY_SOFT_DIG_RE.test(norm(block));
        // Rate the cut with the best stone tool this trip may equip.
        const tool = items.find((it) => (soft ? EMERGENCY_CHEAP_PICK_RE : /^stone_pickaxe$/).test(norm(it)));
        if (!soft && !tool) return Infinity;
        bot.heldItem = tool || held;
        // bot.digTime already carries the in-water/floating penalty; the old
        // x5x5 turned a real 1.5-2s sandstone cut into Infinity. Clamp a stale
        // cheap estimate by the block's own time under the real flags instead.
        let ms = Number(bot.digTime(block));
        if (!soft && typeof block.digTime === "function") ms = Math.max(ms, Number(block.digTime(tool.type, false, wet, float)));
        if (!Number.isFinite(ms) || (total += ms) > cap) return Infinity;
      }
      return total;
    } finally {
      bot.heldItem = held;
    }
  }

  // Carve a 1x2 dry niche in a non-gravity stone wall. The face toward the
  // bot's own wet column may be water; every other neighbour must be loaded and
  // free of water/lava, so the cut can never breach the aquifer. Stone pick/hand
  // only — the reserved iron pickaxe is never spent.
  _waterNichePlan(bot, feet, now = this.now(), t0 = null) {
    if (!feet) return null;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const shift = ((Number(this._lowAirDigShift) || 0) % 4 + 4) % 4;
    let best = null, bestMs = Infinity;
    for (let i = 0; i < dirs.length; i += 1) {
      const [dx, dz] = dirs[(i + shift) % dirs.length];
      const foot = { x: feet.x + dx, y: feet.y, z: feet.z + dz };
      const head = { x: foot.x, y: foot.y + 1, z: foot.z };
      const ceiling = emergencyBlockAt(bot, foot.x, foot.y + 2, foot.z);
      const floor = emergencyBlockAt(bot, foot.x, foot.y - 1, foot.z);
      const footBlock = emergencyBlockAt(bot, foot.x, foot.y, foot.z);
      const headBlock = emergencyBlockAt(bot, head.x, head.y, head.z);
      if (!ceiling || !floor || !footBlock || !headBlock) continue;
      if (emergencyWaterlogged(footBlock) || emergencyWaterlogged(headBlock) || emergencyWaterlogged(ceiling) || emergencyWaterlogged(floor)) continue;
      if (!emergencySolid(floor) || emergencyWater(floor)) continue;
      if (!emergencySolid(ceiling) || emergencyWater(ceiling)) continue;
      if (isGravityBlock(floor) || isGravityBlock(footBlock) || isGravityBlock(headBlock) || isGravityBlock(ceiling)) continue;
      if (hasGravityOverhead(bot, foot.x, foot.y, foot.z, 3)) continue;
      if (this._waterHazardBannedColumn(foot, now)) continue;
      if (!emergencyAir(footBlock) && (!emergencyDiggable(footBlock) || footBlock.boundingBox !== "block")) continue;
      if (!emergencyAir(headBlock) && (!emergencyDiggable(headBlock) || headBlock.boundingBox !== "block")) continue;
      let safe = true;
      for (const cell of [foot, head]) {
        for (const [ddx, ddy, ddz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const side = emergencyBlockAt(bot, cell.x + ddx, cell.y + ddy, cell.z + ddz);
          if (!side) {
            safe = false;
            break;
          }
          if (cell.x + ddx === feet.x && cell.z + ddz === feet.z) continue;
          if (EMERGENCY_FLUID_RE.test(String(side.name || "").replace(/^minecraft:/, "")) || emergencyWaterlogged(side)) {
            safe = false;
            break;
          }
        }
        if (!safe) break;
      }
      if (!safe) continue;
      const ms = this._waterDigCost(bot, [foot, head], t0);
      if (ms < bestMs) { bestMs = ms; best = { foot, head }; }
    }
    return best;
  }

  // m2k9 #18M: instead of a bare swim-up under a stone cap, exit laterally to
  // the nearest dry stand, or carve a dry niche in a fully walled pocket. When
  // the existing seal/dig/overhang ladder is the right tool this returns null
  // so that ladder (and its bans/steers) runs untouched.
  async _waterEscape(bot, token, t0 = null, until = null) {
    const feet = emergencyFloorPoint(bot?.entity?.position);
    if (!feet) return null;
    if (!waterTunnelCapped(bot, feet)) return null;
    const now = this.now();
    const left = () => Math.max(0, Math.min(WATER_ESCAPE_BUDGET_MS, (until ?? Date.now() + WATER_ESCAPE_BUDGET_MS) - Date.now()));
    if (left() <= 0) return null;
    const target = this._waterDryCellPlan(bot, feet, now);
    const niche = target ? null : (this._waterWallSides(bot, feet) >= 3 ? this._waterNichePlan(bot, feet, now, t0) : null);
    if (!target && !niche) return null;
    const banned = this._recordWaterHazard(bot, feet, now);
    try {
      if (target) {
        const budget = left();
        if (budget <= 0) return null;
        const res = await this._steerWaterLateral(bot, token, target, budget);
        if (res.dry || !this._headSubmerged(bot)) {
          return { ok: true, shifted: res.moved, message: `lateral dry exit ${target.x},${target.y},${target.z} moved=${res.moved.toFixed(1)}; drowned ${banned} cell(s) banned` };
        }
        this._banWetTarget(target);
      }
      if (niche) {
        let carved = 0;
        for (const cell of [niche.head, niche.foot]) {
          const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
          if (!block) return null;
          if (emergencyAir(block)) continue;
          if (!emergencyDiggable(block) || isGravityBlock(block)) return null;
          const hadLock = !!bot._toolLock; this.control.assertOwner(token);
          try { bot._toolLock = true;
            await equipEmergencyDigTool(bot, block);
            await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
            await boundedEmergencyPromise(bot.dig(block, true), Math.min(2600, t0 == null ? 2600 : this._remainingLowAirMs(t0)), "water niche dig timeout");
            carved += 1;
          } catch {
            return null;
          } finally { bot._toolLock = hadLock;
            try {
              bot.stopDigging?.();
            } catch {
              /* no dig in flight */
            }
          }
        }
        const res = await this._steerWaterLateral(bot, token, niche.foot, Math.min(2600, left()));
        if (res.dry || !this._headSubmerged(bot)) {
          return { ok: true, shifted: res.moved, message: `carved dry niche ${niche.foot.x},${niche.foot.y},${niche.foot.z} dug=${carved} moved=${res.moved.toFixed(1)}; drowned ${banned} cell(s) banned` };
        }
      }
      return { ok: false, shifted: 0, message: `water escape blocked; drowned ${banned} cell(s) banned` };
    } finally {
      try {
        bot.setControlState?.("forward", false);
        bot.setControlState?.("sprint", false);
        bot.setControlState?.("jump", false);
      } catch {
        /* controls may be absent in a mock */
      }
      try {
        bot.pathfinder?.setGoal?.(null);
      } catch {
        /* pathfinder may not be ready */
      }
    }
  }

  // m2j11: an open-water column above the head can still be a bay sheet capped
  // by one or two diggable blocks before real sky. Return those cap cells only
  // when the column is loaded, both body cells are water/air, the cap is at
  // most two safe non-gravity blocks and open sky-lit air sits within 6 cells.
  _waterCeilingOpening(bot, feet) {
    if (!feet || feet.y < 54) return null;
    const cap = [];
    for (let dy = 1; dy <= 6; dy += 1) {
      const block = emergencyBlockAt(bot, feet.x, feet.y + dy, feet.z);
      if (!block) return null;
      if (emergencyWater(block)) {
        if (cap.length) return null;
        continue;
      }
      if (emergencyAir(block)) {
        const light = Number(block.skyLight);
        if (!Number.isFinite(light) || light < 15) continue;
        return cap.length <= 2 ? { cells: cap } : null;
      }
      if (cap.length >= 2) return null;
      if (/lava|fire|magma/.test(String(block.name || ""))) return null;
      if (!emergencyDiggable(block) || isGravityBlock(block)) return null;
      cap.push({ x: feet.x, y: feet.y + dy, z: feet.z });
    }
    return null;
  }

  // m2j11 #18U: persistent submersion is the trigger, not a horizontal bob.
  // A bay pocket at y=56..59 moved the bot 2.0m per swim bit while its eyes
  // stayed under water; the old move/rise counters reset on every bob. Once
  // two consecutive low-air bits ended wet or 6s elapsed, take over with the
  // m2k9 evacuator even when openWaterColumn reports a water column above.
  async _forcedWaterEvac(bot, token, t0, until = null) {
    const feet = emergencyFloorPoint(bot?.entity?.position);
    if (!feet) return null;
    const now = this.now();
    const leftEvac = () => Math.min(this._remainingLowAirMs(t0), until == null ? Infinity : Math.max(0, until - Date.now()));
    // (1) nearest dry 1x2 stand within 6m, bounded steering <= 3.5s.
    const target = this._waterDryCellPlan(bot, feet, now);
    if (target) {
      const budget = Math.min(3500, leftEvac());
      if (budget > 150) {
        const res = await this._steerWaterLateral(bot, token, target, budget);
        if (res.dry || !this._headSubmerged(bot)) {
          const banned = this._recordWaterHazard(bot, feet, now);
          return { ok: true, shifted: res.moved, message: `retreated to dry air ${target.x},${target.y},${target.z} moved=${res.moved.toFixed(1)} (forced dry exit); drowned ${banned} cell(s) banned` };
        }
        this._banWetTarget(target);
      }
    }
    // (2) open sky within 6 cells above the water (y>=54): open at most two
    // safe cap blocks, swim through and step onto a dry stand.
    const opening = this._waterCeilingOpening(bot, feet);
    if (opening) {
      let dug = 0;
      for (const cell of opening.cells) {
        if (this._remainingLowAirMs(t0) < 600) break;
        const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (emergencyAir(block) || emergencyWater(block)) continue;
        if (!emergencyDiggable(block) || isGravityBlock(block)) return null;
        // m2b34 Y>=55: the cap cut must fit the remaining air/HP reserve and it
        // owns the tool lock so a slow dig can never overlap another equip.
        if (!Number.isFinite(this._waterDigCost(bot, [cell], t0))) break;
        this.control.assertOwner(token);
        const hadLock = !!bot._toolLock;
        try { bot._toolLock = true;
          await equipEmergencyDigTool(bot, block);
          await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
          await boundedEmergencyPromise(bot.dig(block), Math.min(LOW_AIR_DIG_MS, this._remainingLowAirMs(t0)), "water ceiling dig timeout");
          dug += 1;
        } catch {
          break;
        } finally { bot._toolLock = hadLock;
          try { bot.stopDigging?.(); } catch { /* no dig in flight */ }
        }
      }
      if (this._remainingLowAirMs(t0) > 300) {
        await this._swimUpEmergency(bot, token, Math.min(900, this._remainingLowAirMs(t0)));
      }
      if (!this._headSubmerged(bot)) {
        const at = emergencyFloorPoint(bot?.entity?.position);
        if (at && !this._dryFooting(bot)) {
          const stand = this._waterDryCellPlan(bot, at, this.now());
          if (stand && this._remainingLowAirMs(t0) > 200) {
            await this._steerWaterLateral(bot, token, stand, Math.min(1500, leftEvac()));
          }
        }
        if (!this._headSubmerged(bot)) {
          const banned = this._recordWaterHazard(bot, feet, now);
          return { ok: true, shifted: 0, message: `opened water ceiling dug=${dug}; head in air; drowned ${banned} cell(s) banned` };
        }
      }
    }
    // (3) seal the water breach with a cobble seam and carve a dry 1x2 niche
    // into a stone wall (cheap pick/hand only; never the reserved iron pick).
    if (this._remainingLowAirMs(t0) > 1200) {
      await this._sealWaterBreach(bot, token, t0);
    }
    if (this._remainingLowAirMs(t0) > 700) {
      const niche = this._waterNichePlan(bot, feet, now, t0);
      if (niche) {
        let carved = 0;
        for (const cell of [niche.head, niche.foot]) {
          if (this._remainingLowAirMs(t0) < 500) break;
          const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
          if (!block) return null;
          if (emergencyAir(block)) continue;
          if (!emergencyDiggable(block) || isGravityBlock(block)) return null;
          const hadLock = !!bot._toolLock; this.control.assertOwner(token);
          try { bot._toolLock = true;
            await equipEmergencyDigTool(bot, block);
            await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
            await boundedEmergencyPromise(bot.dig(block), Math.min(LOW_AIR_DIG_MS, this._remainingLowAirMs(t0)), "water niche dig timeout");
            carved += 1;
          } catch {
            break;
          } finally { bot._toolLock = hadLock;
            try { bot.stopDigging?.(); } catch { /* no dig in flight */ }
          }
        }
        // m2b34: an interrupted or timed-out cut leaves the niche solid — never
        // steer the body into a cell that is still blocked.
        if ([niche.head, niche.foot].some((cell) => !emergencyAir(emergencyBlockAt(bot, cell.x, cell.y, cell.z)))) return null;
        const res = await this._steerWaterLateral(bot, token, niche.foot, Math.min(2000, leftEvac()));
        if (res.dry || !this._headSubmerged(bot)) {
          const banned = this._recordWaterHazard(bot, feet, now);
          return { ok: true, shifted: res.moved, message: `forced dry niche ${niche.foot.x},${niche.foot.y},${niche.foot.z} dug=${carved} moved=${res.moved.toFixed(1)}; drowned ${banned} cell(s) banned` };
        }
      }
    }
    return null;
  }

  async _activeLowAirEscape(bot, token) {
    const t0 = Date.now();
    // m2b34: every manoeuvre of this beat shares one window — lateral budget,
    // configured/hard cap and the oxygen/HP reserve (1 air + 2 hp buys only
    // 1750ms, not a fresh 3500ms per strategy); the reserve keeps one tick back.
    const ox = Number(bot?.oxygenLevel), hp = Number(bot?.health);
    const reserve = Number.isFinite(ox) ? Math.max(0, ox * 750 + (Number.isFinite(hp) ? hp * 500 : 0)) : Infinity;
    const limit = Math.min(WATER_ESCAPE_BUDGET_MS, this.lowAirBudgetMs, LOW_AIR_HARD_BUDGET_MS, reserve);
    const windowEnd = t0 + Math.max(0, limit - (reserve < LOW_AIR_HARD_BUDGET_MS ? 100 : 0));
    const windowLeft = () => Math.max(0, windowEnd - Date.now());
    const startPos = bot?.entity?.position;
    const start = startPos ? { x: startPos.x, y: startPos.y, z: startPos.z } : null;
    const repeats = this._noteLowAirAttempt(start);
    const moved = () => Math.max(0, pointDistance(start, bot?.entity?.position));
    const done = (message) => ({ ok: true, message, shifted: moved() });
    const startedSubmerged = this._headSubmerged(bot);
    const oxygenStart = Number(bot?.oxygenLevel);
    const submergedFails = Math.max(0, Number(this._lowAirSubmergedStreak) || 0);
    const submergedElapsed = this._lowAirSubmergedSince ? Date.now() - Number(this._lowAirSubmergedSince) : 0;
    const forceWaterEvac = startedSubmerged
      && (submergedFails >= LOW_AIR_SUBMERGED_STREAK_LIMIT || submergedElapsed >= LOW_AIR_SUBMERGED_TIME_MS);
    try {

    // Two low-air acts that end on the same cell rotate the strategy order:
    // a repeated dig into the same wall must not burn the whole air budget.
    const retreat = async () => {
      const oxygen = Number(bot?.oxygenLevel);
      const hp = Number(bot?.health);
      // m2h: at oxygen<=6 or once drowning damage has started, a retreat to a
      // bank 3-4m away cannot finish before another 2hp/s tick. Only a near
      // dry step is worth steering; the cap/pillar/pocket get the same beat.
      const critical = (Number.isFinite(oxygen) && oxygen <= LOW_AIR_CRITICAL_OXYGEN)
        || (Number.isFinite(hp) && hp < 20);
      const radius = critical ? LOW_AIR_CRITICAL_RETREAT_M : LOW_AIR_RETREAT_RADIUS;
      const target = findDryEscapeCell(bot, this._lastDrySafe, (cell) => this._wetTargetBanned(cell), radius);
      if (!target) return null;
      if (windowLeft() <= 0) return null;
      await this._steerEmergencyEscape(bot, token, target, Math.min(720, Math.max(60, windowLeft() - 100)));
      if (!this._headSubmerged(bot)) {
        return done(`retreated to dry air ${target.x},${target.y},${target.z}`);
      }
      // Run #14 @133,61,106: moved=0.7-0.8 under water made every retreat
      // "ok=true", so retreat stayed first in the stalled order and dig/seal/
      // swimForce never ran while hp fell 20 -> 0. A target that ends with the
      // head still wet is banned and the same act falls through to the next
      // escape instead of replaying it next tick.
      this._banWetTarget(target);
      return null;
    };
    let sealedNow = null;
    const seal = async () => {
      const sealed = await this._sealWaterBreach(bot, token, t0);
      if (!sealed) return null;
      sealedNow = `sealed water breach at ${sealed.x ?? "?"},${sealed.y ?? "?"},${sealed.z ?? "?"}`;
      // Placing a block beside a source does not free the head; keep the act
      // open so dig/swimForce still get their turn in this same budget.
      return sealed.headDry ? done(sealedNow) : null;
    };
    const dig = async () => {
      const dug = await this._digEmergencyAirPocket(bot, token, t0, this._lowAirDigShift);
      return dug?.ok ? done(`dug emergency air pocket at ${dug.x},${dug.y},${dug.z} dug=${dug.dug || 1}`) : null;
    };
    const digCeiling = async () => {
      const dug = await this._digEmergencyCeiling(bot, token, t0);
      return dug?.ok ? done(`dug overhang air above ${dug.x},${dug.y},${dug.z} dug=${dug.dug}`) : null;
    };
    const pillar = async () => {
      const secured = await this._pillarEmergency(bot, token, t0);
      return secured?.ok ? done(`pillared out of water at ${secured.x},${secured.y},${secured.z}`) : null;
    };
    const swimOpen = async () => {
      if (!openWaterColumn(bot) || this._remainingLowAirMs(t0) < 700) return null;
      const strict = openSkyColumn(bot);
      const risen = await this._swimUpEmergency(bot, token, Math.min(620, this._remainingLowAirMs(t0)));
      if (this._headSubmerged(bot)) {
        // m2g @142,55,100: a capped shaft bobs 0.2-0.6m for two bits before
        // the dry stair takes over. Open surface water may not claim the same
        // submerged bob as a surfacing (run #14).
        return !strict && risen >= 0.1 ? done("swimming up toward air") : null;
      }
      // The head is in air, but releasing jump sinks a surface swimmer back
      // into the pond. Secure a stand in this same beat; if the pillar cannot
      // be placed the breath still counts and the next bit retries.
      if (strict && !this._dryFooting(bot)) {
        const secured = await pillar();
        if (secured) return secured;
      }
      return done("swimming up toward air");
    };
    const swimForce = async () => {
      if (this._remainingLowAirMs(t0) < 500) return null;
      const remaining = Math.min(420, this._remainingLowAirMs(t0));
      await this._swimUpEmergency(bot, token, remaining);
      return this._headSubmerged(bot) ? null : done("forcing upward swim for air");
    };
    // An open water column is the one guaranteed way out: swim it before any
    // block placement can close it (the death @158,14,87 lid).
    // m2g: after two low-air bits without a whole block of rise the column is
    // not an exit (run #13 @142,55,100: 0.2-0.6m bobs for 90s). A dry trail or
    // lateral air pocket now outranks the vertical swim.
    // m2h: when the dry trail is unreachable, open the cap above the head and
    // put a block under the feet inside the same emergency budget.
    const stalledVertical = forceWaterEvac || (Number(this._lowAirNoRise) || 0) >= 2;
    // m2k9 #18M: under a true stone-capped flooded tunnel a vertical swim is a
    // loop. The lateral dry exit / dry niche is attempted first so it can ban
    // the flooded column; when it has no exit it returns null and the untouched
    // m2g/m2h seal/dig/overhang ladder below takes the beat.
    const waterEvac = async () => {
      const until = t0 + Math.min(WATER_ESCAPE_BUDGET_MS, this._remainingLowAirMs(t0), windowLeft());
      if (forceWaterEvac) {
        const forced = await this._forcedWaterEvac(bot, token, t0, until);
        if (forced?.ok) return done(forced.message);
      }
      const escape = await this._waterEscape(bot, token, t0, until);
      return escape?.ok ? done(escape.message) : null;
    };
    const capped = waterTunnelCapped(bot, emergencyFloorPoint(bot?.entity?.position));
    const baseOrder = stalledVertical
      ? [retreat, digCeiling, dig, pillar, seal, swimOpen, swimForce]
      : openWaterColumn(bot)
        ? [swimOpen, retreat, digCeiling, dig, pillar, seal, swimForce]
        : repeats > 0
          ? [seal, digCeiling, dig, retreat, pillar, swimOpen, swimForce]
          : [retreat, seal, digCeiling, dig, pillar, swimOpen, swimForce];
    const order = (capped || forceWaterEvac) ? [waterEvac, ...baseOrder] : baseOrder;
    for (const strategy of order) {
      if (windowLeft() < 400 || this._remainingLowAirMs(t0) < 400) break;
      const result = await strategy();
      if (result) return result;
    }
    const shifted = moved();
    return {
      ok: false,
      message: sealedNow ? `${sealedNow}; no dry air route yet` : "no dry air route; continuing upward swim",
      shifted,
    };
    } finally {
      const endedSubmerged = this._headSubmerged(bot);
      const oxygenEnd = Number(bot?.oxygenLevel);
      const oxygenDropped = Number.isFinite(oxygenStart) && Number.isFinite(oxygenEnd) && oxygenEnd < oxygenStart;
      if (endedSubmerged || (startedSubmerged && oxygenDropped)) {
        this._lowAirSubmergedStreak = (Number(this._lowAirSubmergedStreak) || 0) + 1;
        if (!this._lowAirSubmergedSince) this._lowAirSubmergedSince = t0;
      } else {
        this._lowAirSubmergedStreak = 0;
        this._lowAirSubmergedSince = 0;
      }
      try { bot.clearControlStates?.(); } catch { /* controls may be absent in a mock */ }
      try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder may not be ready */ }
    }
  }

  async _breakBodyBlock(bot, token, cell) {
    const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
    if (!emergencySuffocatingBlock(block)) return false;
    this.control.assertOwner(token);
    try {
      await bot.tool?.equipForBlock?.(block);
    } catch {
      /* best-effort tool swap; a hand dig still frees the head */
    }
    try {
      await Promise.resolve(bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true)).catch(() => {});
      await boundedEmergencyPromise(bot.dig(block, true), 2600, "emergency suffocation dig timeout");
      return true;
    } catch {
      return false;
    } finally {
      try {
        bot.stopDigging?.();
      } catch {
        /* no dig in flight */
      }
    }
  }

  // Buried in a falling-block collapse: break the blocks the body/eye sit in,
  // then physically leave the collapsing column. Breaking alone was the #18C
  // bug: the next gravel layer refilled the freed cell while the bot stood in
  // it. Pathfinder cannot help from inside a solid cell, so the escape walks a
  // dry trail cell or carves a 1x2 niche.
  async _suffocatingEscape(bot, token) {
    const pos = bot?.entity?.position;
    const feet = emergencyFloorPoint(pos);
    if (!feet) return acted("emergency suffocating — no feet position", { reason: "suffocating-escape" });
    const now = this.now();
    const hazardColumns = this._recordSuffocationHazard(bot, feet, now);
    const eyeY = Number(pos.y) + Number(bot?.entity?.eyeHeight ?? 1.62);
    const eyeCellY = Number.isFinite(eyeY) ? Math.floor(eyeY) : feet.y + 1;
    const cleared = [];
    for (const y of [...new Set([eyeCellY, feet.y + 1, feet.y])]) {
      const cell = { x: feet.x, y, z: feet.z };
      if (!emergencySuffocatingBlock(emergencyBlockAt(bot, cell.x, cell.y, cell.z))) continue;
      if (await this._breakBodyBlock(bot, token, cell)) cleared.push(`${cell.x},${cell.y},${cell.z}`);
    }
    const danger = hasGravityOverhead(bot, feet.x, feet.y, feet.z, 3);
    const where = cleared.length ? ` at ${cleared.join(" + ")}` : "";
    const banText = hazardColumns ? `; banned ${hazardColumns} collapse column(s)` : "";
    if (!danger) {
      this._gravityEvac = null;
      return acted(`emergency suffocating — broke ${cleared.length} body block(s)${where}${banText}`, {
        reason: "suffocating-escape",
      });
    }
    this.control.assertOwner(token);
    const evacuated = await this._evacuateGravityColumn(bot, token, feet, now);
    if (evacuated?.ok) {
      return acted(
        `emergency suffocating — broke ${cleared.length} body block(s)${where}; evacuated to ${evacuated.x},${evacuated.y},${evacuated.z}${evacuated.carved ? " (carved niche)" : ""}${banText}`,
        { reason: "suffocating-escape" }
      );
    }
    // Never report this rescue as finished while the bot is still under the
    // collapsing column: _gravityEvac keeps the suffocation emergency armed.
    return acted(`emergency suffocating — broke ${cleared.length} body block(s)${where}; gravity column still overhead, evacuation blocked${banText}`, {
      reason: "suffocating-escape",
    });
  }

  async _emergencyStep(bot, reason) {
    const token = this.control.acquire("planner:emergency");
    if (!token) return yielded(`emergency ${reason} — owner busy`, { phase: this._phase(bot, this.state) });
    try {
      this.control.assertOwner(token);
      try {
        bot.pathfinder?.setGoal?.(null);
      } catch {
        /* pathfinder may not be ready */
      }
      try {
        bot.clearControlStates?.();
      } catch {
        /* controls may be absent in a mock */
      }
      if (reason === "low-air") {
        const escape = await this._activeLowAirEscape(bot, token);
        const moved = Number.isFinite(escape?.shifted) ? ` moved=${escape.shifted.toFixed(1)}` : "";
        const msg = `emergency low-air — ${escape?.message || "active water escape"}${moved}`;
        const build = escape?.ok === false ? stageResult(STAGE_STATUS.BLOCKED, msg, { ok: false, phase: this._phase(bot, this.state), reason: "low-air-escape" }) : acted(msg, { phase: this._phase(bot, this.state), reason: "low-air-escape" });
        return build;
      }
      if (reason === "suffocating") {
        const escape = await this._suffocatingEscape(bot, token);
        return acted(escape.message, { phase: this._phase(bot, this.state), reason: "suffocating-escape" });
      }
      if (reason === "lava-contact") {
        const escaped = await lavaEscape(bot, this.mcData, this.log, this.state).catch((err) => ({ ok: false, message: err?.message || String(err) }));
        return acted(`emergency lava-contact — ${escaped?.message || (escaped?.ok ? "out of lava" : "still in lava")}`, {
          phase: this._phase(bot, this.state),
          reason: "lava-escape",
        });
      }
      if (/air/.test(reason)) {
        try {
          bot.setControlState?.("jump", true);
        } catch {
          /* best-effort swim reflex */
        }
      }
      return yielded(`emergency ${reason}`, { phase: this._phase(bot, this.state), reason });
    } finally {
      this.control.release(token);
    }
  }

  _routeKey(module, result) {
    const reason = result?.reason || result?.route || result?.message || "blocked";
    return `${module.id}:${String(reason).slice(0, 80)}`;
  }

  _cooldownActive(module, now) {
    for (const [key, until] of this._routeCooldowns.entries()) {
      if (until <= now) {
        this._routeCooldowns.delete(key);
        this._routeFailures.delete(key);
        this._routeCooldownMeta.delete(key);
      }
    }
    const prefix = `${module.id}:`;
    for (const [key, until] of this._routeCooldowns.entries()) {
      if (key.startsWith(prefix) && until > now) return key;
    }
    return null;
  }

  _waitSignature(bot) {
    const pos = bot?.entity?.position;
    let items = "";
    try {
      items = (bot?.inventory?.items?.() || [])
        .map((it) => `${String(it?.name || "").replace(/^minecraft:/, "")}:${Number(it?.count) || 0}`)
        .sort()
        .join("|");
    } catch {
      items = "";
    }
    return { x: Number(pos?.x) || 0, y: Number(pos?.y) || 0, z: Number(pos?.z) || 0, items };
  }

  _trackMigratedHold(module, bot) {
    const sig = this._waitSignature(bot);
    const prev = this._migratedHoldAnchor;
    const episode = prev && prev.moduleId === module.id ? prev : null;
    // m2k5: a fall is not progress. Run #18D climbed to y=58, slid back to
    // y=55 inside the same stair and the 3m "move" reset the counter every
    // time, so the third stationary hold never arrived and the forced
    // relocation could never fire. Only a new high-water mark counts as
    // ascent progress, and a lateral move only counts at that altitude.
    const climbed = !episode || sig.y > Number(episode.maxY) + 1;
    const levelMove =
      !!episode &&
      sig.y >= Number(episode.maxY) - 1 &&
      Math.hypot(sig.x - episode.x, sig.z - episode.z) >= FORCED_TUNNEL_PROGRESS_METERS;
    if (climbed || levelMove) {
      this._migratedHolds = 1;
      this._migratedHoldAnchor = { moduleId: module.id, x: sig.x, y: sig.y, z: sig.z, maxY: sig.y };
      return { count: this._migratedHolds, moved: climbed ? Infinity : 0, x: sig.x, y: sig.y, z: sig.z };
    }
    episode.maxY = Math.max(Number(episode.maxY) || sig.y, sig.y);
    this._migratedHolds += 1;
    return { count: this._migratedHolds, moved: 0, x: sig.x, y: sig.y, z: sig.z };
  }

  _isSupplyRouteKey(key) {
    return SUPPLY_ROUTE_RE.test(String(key || ""));
  }

  _isSupplyWait(result) {
    return (
      this._isSupplyRouteKey(`:${String(result?.reason || "")}`) ||
      /portal supply incomplete/i.test(String(result?.message || ""))
    );
  }

  _forceSupplyResolve(module, key, state, now, count, sig = null) {
    // The module is runnable; only the short route cooldown is hiding it. Drop
    // that cooldown and ask the supply beat for one clean resolution pass.
    const prevResolve = this._supplyResolveHold;
    const sameResolve =
      !!prevResolve &&
      !!sig &&
      prevResolve.key === key &&
      prevResolve.sig.items === sig.items &&
      Math.hypot(sig.x - prevResolve.sig.x, sig.y - prevResolve.sig.y, sig.z - prevResolve.sig.z) < SUPPLY_HOLD_MOVE_METERS;
    const resolveCount = sameResolve ? Number(prevResolve.count) + 1 : 1;
    if (sig) {
      this._supplyResolveHold = {
        key,
        sig: { ...sig },
        count: resolveCount,
        firstAt: sameResolve ? prevResolve.firstAt : now,
      };
    }
    for (const map of [this._routeCooldowns, this._routeCooldownMeta]) {
      for (const stale of [...map.keys()]) if (stale.startsWith(`${module.id}:`)) map.delete(stale);
    }
    for (const stale of [...this._routeFailures.keys()]) if (stale.startsWith(`${module.id}:`)) this._routeFailures.delete(stale);
    this._lastWait = null;
    this._supplyHold = null;
    if (state && typeof state === "object") {
      state._forceSupplyResolve = true;
      state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
      state.memory._forceSupplyResolve = { at: now, module: module.id, route: key, count };
      state.memory.forcedSupplyResolveRequests = (Number(state.memory.forcedSupplyResolveRequests) || 0) + 1;
    }
    this.log?.(`[planner] forced supply resolve after ${count} stationary supply waits (${key})`);
    if (resolveCount >= SUPPLY_RESOLVE_STREAK_LIMIT) {
      if (state && typeof state === "object") {
        state._forceSupplyBypass = true;
        state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
        state.memory._forceSupplyBypass = { at: now, module: module.id, route: key, count: resolveCount };
        state.memory.supplyBypassRequests = (Number(state.memory.supplyBypassRequests) || 0) + 1;
      }
      this._supplyResolveHold = null;
      this.log?.(`[planner] supply resolve exhausted after ${resolveCount} stationary cycles — requesting bounded bypass (${key})`);
    }
  }

  _forceMigratedRelocate(module, now, state, hold) {
    // The module is runnable and only the short route cooldown is holding it.
    // Drop that cooldown for this module so this very beat executes the forced
    // dry retreat instead of emitting another idle hold.
    for (const map of [this._routeCooldowns, this._routeCooldownMeta]) {
      for (const key of [...map.keys()]) if (key.startsWith(`${module.id}:`)) map.delete(key);
    }
    for (const key of [...this._routeFailures.keys()]) if (key.startsWith(`${module.id}:`)) this._routeFailures.delete(key);
    if (state && typeof state === "object") {
      state._forceTunnelRelocate = true;
      state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
      state.memory._forceTunnelRelocate = true;
      state.memory._forceTunnelRelocateAt = now;
      state.memory._forceTunnelRelocateModule = module.id;
      state.memory.forcedTunnelRelocateRequests = (Number(state.memory.forcedTunnelRelocateRequests) || 0) + 1;
    }
    this._migratedHolds = 0;
    this._migratedHoldAnchor = null;
    this._lastWait = null;
    this._forcedTunnelRelocations += 1;
    this.log?.(
      `[planner] forced tunnel relocation after ${hold.count} stationary holds at ${hold.x},${hold.y},${hold.z} (relocations=${this._forcedTunnelRelocations})`
    );
  }

  _armRouteCooldown(module, result, key, now, { alternativeCount = 0, state = null } = {}) {
    const soloBackoff = alternativeCount === 0;
    const cooldownMs = soloBackoff ? Math.min(this.cooldownMs, SOLO_ROUTE_BACKOFF_MS) : this.cooldownMs;
    this._routeCooldowns.set(key, now + cooldownMs);
    this._routeCooldownMeta.set(key, { since: now, ms: cooldownMs, solo: soloBackoff });
    if (soloBackoff && state && typeof state === "object") {
      state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
      state.memory.routeStrategyHint = {
        module: module.id,
        reason: result?.reason || result?.route || "blocked",
        action: "change-strategy-or-level",
        changeLevel: true,
        at: now,
        backoffMs: cooldownMs,
      };
    }
    this.log?.(`[planner] route cooldown ${key} after ${this._routeFailures.get(key)} refusals backoff=${cooldownMs}ms`);
  }

  // m2k #5: an auxiliary bag-hygiene beat is not progress against the ore
  // route. Run #17's carousel was exactly `unreachable -> drop-junk ->
  // unreachable`: the acted toss cleared the equipment failure streak, so the
  // same vein was retried forever. Only a real economic delta resets it.
  _economyCounts(bot) {
    const counts = {};
    try {
      for (const item of bot?.inventory?.items?.() || []) {
        const name = String(item?.name || "").replace(/^minecraft:/, "");
        if (!/^(raw_iron|iron_ingot|coal|charcoal|iron_chestplate|iron_leggings|stone_pickaxe|iron_pickaxe)$/.test(name)) continue;
        counts[name] = (counts[name] || 0) + (Number(item.count) || 0);
      }
    } catch {
      return null;
    }
    return counts;
  }

  _economyImproved(previous, next) {
    if (!previous || !next) return true;
    const before = (name) => Number(previous[name]) || 0;
    const after = (name) => Number(next[name]) || 0;
    if (after("raw_iron") > before("raw_iron")) return true;
    if (after("iron_ingot") > before("iron_ingot")) return true;
    if (after("coal") + after("charcoal") > before("coal") + before("charcoal")) return true;
    if (after("iron_chestplate") + after("iron_leggings") > before("iron_chestplate") + before("iron_leggings")) return true;
    if (after("stone_pickaxe") + after("iron_pickaxe") > before("stone_pickaxe") + before("iron_pickaxe")) return true;
    return false;
  }

  _isAuxiliaryResult(result) {
    const reason = String(result?.reason || "");
    return reason === "drop-junk" || reason === "junk-drop" || /^drop-junk(?:-|$)/.test(reason);
  }

  _noteResult(module, result, now, { alternativeCount = 0, hasLiveAlt = false, state = null, bot = null } = {}) {
    const economy = bot ? this._economyCounts(bot) : null;
    const previousEconomy = this._economySeen || null;
    if (economy) this._economySeen = economy;
    if (!this._isSupplyWait(result)) this._supplyResolveHold = null;
    if (result?.status !== STAGE_STATUS.BLOCKED) {
      if (result?.status === STAGE_STATUS.WAITING && bot) {
        // m1t R3: a stage may declare a bounded hold (the 15s post-damage
        // defense pause). Three honest beats of that pause are not a deadlock
        // — never accumulate repeatWaitCount or arm a route cooldown over it,
        // or the next beat falls through to another module.
        const pauseUntil = Number(result?.pauseUntil) || 0;
        if (result?.expectedWait === true && (!pauseUntil || now < pauseUntil)) {
          this._lastWait = null;
          return;
        }
        // m2b23: an enter-nether-next handoff bypasses the failure guard only
        // when a live uncooled sibling is actually runnable. Drop the refusal
        // counter and cooldown on this key only then; with no live alternative
        // arm the cooldown so the same wait cannot loop unguarded.
        if (result?.reason === "enter-nether-next") {
          if (hasLiveAlt) {
            this._handoffModuleId = module.id;
            for (const map of [this._routeCooldowns, this._routeCooldownMeta]) {
              for (const stale of [...map.keys()]) if (stale.startsWith(`${module.id}:`)) map.delete(stale);
            }
            for (const stale of [...this._routeFailures.keys()]) if (stale.startsWith(`${module.id}:`)) this._routeFailures.delete(stale);
            this._lastWait = null;
            this._supplyHold = null;
            return;
          }
          const key = this._routeKey(module, result);
          const n = (this._routeFailures.get(key) || 0) + 1;
          this._routeFailures.set(key, n);
          this._armRouteCooldown(module, result, key, now, { alternativeCount, state });
          return;
        }
        // A repeated waiting beat on the same cell with an unchanged bag is a
        // deadlock dressed as a soft status. Keep the failure counter (and arm
        // the same backoff) instead of clearing it every tick.
        const key = this._routeKey(module, result);
        const sig = this._waitSignature(bot);
        // m2k6: track a supply deadlock independently of the short route
        // cooldown. The 2-refusal backoff stops the module after two waits, so
        // the same `portal supply incomplete` repeats forever as 2 waits + 3
        // holds. Three stationary supply signatures across that cycle raise one
        // bounded resolution request and drop the cooldown.
        if (this._isSupplyWait(result)) {
          const supplyPrev = this._supplyHold;
          const sameSupply =
            !!supplyPrev &&
            supplyPrev.key === key &&
            Math.hypot(sig.x - supplyPrev.x, sig.y - supplyPrev.y, sig.z - supplyPrev.z) < SUPPLY_HOLD_MOVE_METERS &&
            sig.items === supplyPrev.items;
          const streak = sameSupply ? Number(supplyPrev.streak) + 1 : 1;
          this._supplyHold = { key, ...sig, streak };
          if (streak >= SUPPLY_HOLD_STREAK_LIMIT) {
            this._forceSupplyResolve(module, key, state, now, streak, sig);
            return;
          }
        }
        const prev = this._lastWait;
        this._lastWait = { key, ...sig };
        const sameRoute = !!prev && prev.key === key;
        const moved = prev ? Math.hypot(sig.x - prev.x, sig.y - prev.y, sig.z - prev.z) : Infinity;
        if (sameRoute && moved < 1.5 && sig.items === prev.items) {
          const n = (this._routeFailures.get(key) || 0) + 1;
          this._routeFailures.set(key, n);
          if (n >= 2) this._armRouteCooldown(module, result, key, now, { alternativeCount, state });
          return;
        }
      }
      // m2k #5: keep the equipment streak across an auxiliary toss that did
      // not move raw_iron / iron_ingot / coal / armor / picks. The toss is
      // still logged and acted; it just is not evidence the route works.
      if (this._isAuxiliaryResult(result) && bot && !this._economyImproved(previousEconomy, economy)) {
        return;
      }
      for (const key of [...this._routeFailures.keys()]) if (key.startsWith(`${module.id}:`)) this._routeFailures.delete(key);
      if (result?.status !== STAGE_STATUS.WAITING) this._supplyHold = null;
      return;
    }
    // m2j9: an underground ascent dead-end is not a dead route while the
    // ascent still owns step-back / lateral-tunnel / restart maneuvers. Only an
    // exhausted ascent may count the refusal and arm the 5s cooldown; a forced
    // escalation also drops a cooldown that already pinned this route.
    if (result?.reason === "surface-ascent-blocked") {
      if (result?.ascentEscalated === true || result?.ascentManeuver) {
        for (const map of [this._routeCooldowns, this._routeCooldownMeta]) {
          for (const stale of [...map.keys()]) if (stale.startsWith(`${module.id}:`)) map.delete(stale);
        }
        for (const stale of [...this._routeFailures.keys()]) if (stale.startsWith(`${module.id}:`)) this._routeFailures.delete(stale);
        this._lastWait = null;
      }
      if (result?.ascentExhausted !== true) return;
    }
    const key = this._routeKey(module, result);
    const n = (this._routeFailures.get(key) || 0) + 1;
    this._routeFailures.set(key, n);
    if (n >= 2) this._armRouteCooldown(module, result, key, now, { alternativeCount, state });
  }

  get legacy_fallbacks() {
    return this.legacyFallbacks;
  }

  _strictModuleErrors(module, ctx) {
    if (this.strictUtility === true || this.legitRun === true || process.env.LEGIT_RUN === "1") return true;
    if (process.env.CLEAR_PLANNER !== "utility") return false;
    if (MIGRATED_MODULE_IDS.has(module?.id)) return true;
    const phase = ctx?.phase ?? null;
    return !!phase && !LEGIT_LEGACY_PHASES.has(phase);
  }

  _failFast(message) {
    const err = new Error(message);
    err.plannerFailFast = true;
    return err;
  }

  _moduleRunnable(module, ctx) {
    try {
      return module.isDone(ctx) !== true && module.canRun(ctx) === true;
    } catch (err) {
      if (this._strictModuleErrors(module, ctx)) throw this._failFast(`planner ${module?.id || "?"} canRun failed: ${err?.message || err}`);
      return false;
    }
  }

  _estimate(module, ctx) {
    try {
      if (typeof module.estimate === "function") return normalizeEstimate(module.estimate(ctx.snapshot, ctx));
      if (typeof module.utility === "function") return normalizeEstimate(module.utility(ctx.snapshot, ctx));
    } catch (err) {
      if (this._strictModuleErrors(module, ctx)) throw this._failFast(`planner ${module?.id || "?"} estimate failed: ${err?.message || err}`);
      return { deficit: 0, cost: 1, utility: 0, goal: null, error: err?.message || String(err) };
    }
    return { deficit: 1, cost: 1, utility: 1, goal: null };
  }

  _rankCandidates(candidates) {
    const scored = candidates.filter((c) => c.estimate.utility > 0 || c.estimate.deficit > 0);
    // m2b23: a module that just handed enter_nether ownership to a sibling
    // must not win hysteresis over the live alternative on the next beat.
    const handoffId = this._handoffModuleId;
    this._handoffModuleId = null;
    if (!handoffId || scored.length <= 1) return scored;
    const alternatives = scored.filter((c) => c.module.id !== handoffId);
    return alternatives.length ? alternatives : scored;
  }

  _choose(candidates) {
    if (!candidates.length) return null;
    const sorted = [...candidates].sort((a, b) => b.estimate.utility - a.estimate.utility);
    const best = sorted[0];
    const incumbent = candidates.find((c) => c.module.id === this.lastModuleId);
    if (incumbent && incumbent.module.id !== best.module.id && incumbent.estimate.utility + this.hysteresis >= best.estimate.utility) {
      return incumbent;
    }
    return best;
  }

  _compactPlannerField(value, fallback = "none") {
    const text = String(value ?? fallback).trim().replace(/\s+/g, "_");
    return (text || fallback).slice(0, 80);
  }

  _plannerResultReason(result) {
    if (result?.reason) return result.reason;
    if (result?.route) return result.route;
    if (result?.milestone) return result.milestone;
    if (result?.status === STAGE_STATUS.ACTED) return result?.message || "acted";
    return "none";
  }

  _logPlannerTransition({ goal, stage, status, reason }, now = this.now()) {
    const compact = {
      goal: this._compactPlannerField(goal, "unlabeled"),
      stage: this._compactPlannerField(stage, "unknown"),
      status: this._compactPlannerField(status, "unknown"),
      reason: this._compactPlannerField(reason, "none"),
    };
    const key = `${compact.goal}|${compact.stage}|${compact.status}|${compact.reason}`;
    const due = this._plannerLogAt == null || now - this._plannerLogAt >= 10000;
    if (key === this._plannerLogKey && !due) return;
    this._plannerLogKey = key;
    this._plannerLogAt = now;
    this.log?.(`[planner] goal=${compact.goal} stage=${compact.stage} status=${compact.status} reason=${compact.reason}`);
  }

  async _legacyStep(bot, mcData, state, log) {
    const phase = this._phase(bot, state);
    const legitPhase = LEGIT_LEGACY_PHASES.has(phase);
    const strict = this.strictUtility === true || this.legitRun === true || process.env.LEGIT_RUN === "1" || process.env.CLEAR_PLANNER === "utility";
    const adapter = this.legacyAdapter;
    if (typeof adapter?.step !== "function") {
      if (strict) throw this._failFast(`strict planner: no legacy adapter in phase ${phase}`);
      return { ok: false, phase, message: "no legacy adapter" };
    }
    if (strict && !legitPhase) throw this._failFast(`strict planner: legacy fallback refused in migrated phase ${phase}`);
    this.legacyFallbacks += 1;
    this.log?.(`[planner] legacy_fallback count=${this.legacyFallbacks} phase=${phase} reason=${legitPhase ? "unmigrated-phase" : "migrated-phase"}`);
    return await adapter.step(bot, mcData, state, log);
  }

  async step(bot = this.bot, mcData = this.mcData, state = this.state, log = this.log) {
    // Integrations may call step() after attach(), or pass a small options
    // object such as { phase }. Treat that object as a hint, never as a bot.
    if (bot && !bot.entity && !bot.inventory && this.bot) {
      bot = this.bot;
      mcData = this.mcData;
      state = this.state;
      log = this.log;
    }
    if (!bot?.entity) return { ok: false, phase: state?.phase || "wood", message: "planner has no entity" };
    if (this.bot !== bot || this.state !== state || this.mcData !== mcData) {
      this.attach({ bot, mcData, state, combat: state?.combat || this.combat, log });
    }
    const phase = this._phase(bot, state);
    const snapshot = collectSnapshot(bot, state, { fireTracker: this.fireTracker, mcData });
    // m2b23: surface admission must be one predicate for both live-bot and
    // snapshot-only stages. Stamp the live surface reading onto the snapshot
    // (and every refreshed snapshot) so portal/expedition estimates agree.
    const markSurface = (snap) => {
      if (snap && String(snap.dimension || "").includes("overworld")) snap._onSurface = isOnOpenSurface(bot);
      return snap;
    };
    markSurface(snapshot);
    // m2k10: propagate the equipment-owned bounded hp-supply bypass into the
    // snapshot so snapshot-only admission checks (portalSupplyDeficits(null, ...))
    // see the same gate the live recovery beat sees.
    const hpBypassUntil = Number(state?.memory?.portalHpBypass?.until) || 0;
    const hpBypassActive = hpBypassUntil > Date.now();
    if (hpBypassActive && snapshot) snapshot._portalHpBypassUntil = hpBypassUntil;
    const armorBypassUntil = Number(state?.memory?.armorSoftBypass?.until) || 0;
    const armorBypassActive = armorBypassUntil > Date.now();
    if (armorBypassActive && snapshot) snapshot._armorSoftBypassUntil = armorBypassUntil;
    const baseCtx = {
      planner: this,
      bot,
      control: this.control,
      fireTracker: this.fireTracker,
      legacyAdapter: this.legacyAdapter,
      combat: state?.combat || this.combat,
      mcData,
      state,
      log,
      phase,
      snapshot,
      refreshSnapshot: () => {
        const next = collectSnapshot(bot, state, { fireTracker: this.fireTracker, mcData });
        if (hpBypassActive && next) next._portalHpBypassUntil = hpBypassUntil;
        if (armorBypassActive && next) next._armorSoftBypassUntil = armorBypassUntil;
        return markSurface(next);
      },
      now: this.now(),
    };

    // Ownership is a property of the migrated goal scope, not of a finished
    // module await. Compute it before emergency handling and before the module
    // await so the first emergency/timeout cannot fall through to brain.step().
    if (state) state.plannerModuleOwned = this.modules.some((module) => this._moduleRunnable(module, baseCtx));

    const emergency = this._emergencyReason(snapshot, bot);
    this._noteDryFoot(bot);
    this._lastSnapshotHp = snapshot.hp;
    if (emergency) {
      const result = await this._emergencyStep(bot, emergency);
      this._logPlannerTransition({ goal: "emergency", stage: "planner.emergency", status: result.status, reason: emergency });
      const emergencyResult = toProgressionResult(result, phase);
      if (result.reason != null) emergencyResult.reason = result.reason;
      return emergencyResult;
    }

    const now = this.now();
    const candidates = [];
    const coolingDown = [];
    for (const module of this.modules) {
      if (!this._moduleRunnable(module, baseCtx)) continue;
      const activeRouteKey = this._cooldownActive(module, now);
      if (activeRouteKey) {
        coolingDown.push({ module, key: activeRouteKey });
        continue;
      }
      candidates.push({ module, estimate: this._estimate(module, baseCtx) });
    }

    let chosen = this._choose(this._rankCandidates(candidates));
    if (!chosen && coolingDown.length) {
      // A migrated module owns its goal even while one route is cooling down.
      // Cooling down must never reopen the old naked progression.js farm path.
      const first = coolingDown[0];
      const until = this._routeCooldowns.get(first.key);
      const meta = this._routeCooldownMeta.get(first.key);
      if (Number.isFinite(until) && meta?.solo !== true) {
        const since = Number.isFinite(meta?.since) ? meta.since : now;
        const soloUntil = since + Math.min(this.cooldownMs, SOLO_ROUTE_BACKOFF_MS);
        if (until > soloUntil) this._routeCooldowns.set(first.key, soloUntil);
      }
      const hold = this._trackMigratedHold(first.module, bot);
      if (hold.count >= FORCED_TUNNEL_HOLD_LIMIT) {
        // Three stationary holds on the same route is a deadlock, not a rest.
        // Arm the forced dry-retreat flag, drop the short cooldown, and run the
        // module now so the same beat can actually move the bot.
        this._forceMigratedRelocate(first.module, now, state, hold);
        // m2k6: a supply route also gets one bounded resolution request, so the
        // same beat drops junk / crafts / climbs instead of repeating the wait.
        if (this._isSupplyRouteKey(first.key)) {
          this._forceSupplyResolve(first.module, first.key, state, now, hold.count, this._waitSignature(bot));
        }
        chosen = { module: first.module, estimate: this._estimate(first.module, baseCtx) };
      } else {
        const result = yielded(`${first.module.id} route cooldown — holding migrated scope`, { phase });
        if (state) state.plannerModuleOwned = true;
        this.lastModuleId = first.module.id;
        this.lastModuleAt = now;
        this._logPlannerTransition({ goal: "route-cooldown", stage: first.module.id, status: result.status, reason: "route-cooldown" }, now);
        return toProgressionResult(result, phase);
      }
    }
    if (!chosen) {
      const legacy = await this._legacyStep(bot, mcData, state, log);
      if (state) state.plannerModuleOwned = false;
      this.lastModuleId = null;
      this.lastEstimate = null;
      this._logPlannerTransition({ goal: "legacy", stage: "legacy", status: legacy?.ok === false ? "blocked" : "acted", reason: "fallback" }, now);
      return legacy;
    }

    const owner = `planner:${chosen.module.id}`;
    const token = this.control.acquire(owner);
    if (!token) {
      return toProgressionResult(yielded(`${chosen.module.id} waiting for movement owner`, { phase }), phase);
    }
    let result;
    try {
      this.control.assertOwner(token);
      if (state) state.plannerModuleOwned = true;
      const stepCtx = { ...baseCtx, token, module: chosen.module, estimate: chosen.estimate };
      result = normalizeStageResult(await chosen.module.step(bot, stepCtx), `${chosen.module.id} empty step`);
      this.control.assertOwner(token);
    } catch (err) {
      result = stageResult(STAGE_STATUS.BLOCKED, `${chosen.module.id} crash: ${err?.message || err}`, {
        phase,
        reason: "crash",
      });
    } finally {
      this.control.release(token);
    }

    const positiveAlternativeCount = candidates.filter(
      (candidate) => candidate.module.id !== chosen.module.id && (candidate.estimate.utility > 0 || candidate.estimate.deficit > 0)
    ).length;
    // Backoff counts from the blocked route finishing, not from the module
    // being chosen: a 60-100s expedition step otherwise spends most of its
    // cooldown while still running and retries the same dead route instantly.
    const finishedAt = this.now();
    this._noteResult(chosen.module, result, finishedAt, { alternativeCount: positiveAlternativeCount, hasLiveAlt: positiveAlternativeCount > 0, state, bot });
    this._logPlannerTransition(
      {
        goal: chosen.estimate?.goal || chosen.module.goals?.[0] || "unlabeled",
        stage: chosen.module.id,
        status: result.status,
        reason: this._plannerResultReason(result),
      },
      now
    );
    if (state) state.plannerModuleOwned = true;
    this.lastModuleId = chosen.module.id;
    this.lastModuleAt = now;
    this.lastEstimate = chosen.estimate;
    const progressionResult = toProgressionResult({ phase, ...result }, phase);
    if (result.reason != null) progressionResult.reason = result.reason;
    return progressionResult;
  }

  /** True while a migrated module is the incumbent; used to keep the old LLM brain out of its body window. */
  shouldSuppressBrain(maxAgeMs = 30000) {
    return !!this.lastModuleId && this.now() - this.lastModuleAt <= maxAgeMs;
  }
}

/**
 * True when the utility planner owns the underground armor_shield_food stage.
 * The bot is already below the surface working the iron band, so the legacy
 * night burrow (and its phaseDiamond descent legs) has nothing to protect.
 * Run 180726 sealed at hp=13 because clear-run's bypass was gated on
 * portalPrepReady (hp>=16); burrowForNight's own looser portalReady gate then
 * ran four phaseDiamond legs, 308.8s of the run, while the bot was mining at
 * Y=-7..-27.
 */
export function utilityOwnsUndergroundPrep(planner, { useUtilityPlanner = false, state = null, phase = null, bot = null } = {}) {
  if (!useUtilityPlanner) return false;
  if (state?.plannerModuleOwned !== true) return false;
  if (String(phase || "") !== "diamond") return false;
  if (planner?.lastModuleId !== "nether.expedition") return false;
  const goal = String(planner?.lastEstimate?.goal || "");
  if (goal && goal !== "armor_shield_food") return false;
  const y = Number(bot?.entity?.position?.y);
  return Number.isFinite(y) && y < 55;
}

const PIPELINE_OWNER_TTL_MS = 150000;
const PIPELINE_OVERWORLD_MODULES = new Set(["overworld.portal", "nether.expedition"]);
const PIPELINE_SUPPLY_GOALS = new Set(["armor_shield_food", "gold_helmet"]);

/**
 * True while the utility planner owns any overworld portal-chain concern:
 * armor/supply recovery (nether.expedition) → ascent → seek-lava-pool →
 * cast-lava-portal → light-portal → enter-nether-portal (overworld.portal).
 * The TTL is refreshed by every real planner step (including surface lava
 * scouting and route-cooldown holds), so the legacy night burrow and the
 * +96 RELOCATE maneuver stay out of a working portal errand. Emergencies are
 * not gated here: the planner's own emergency step runs before any module and
 * the governor's risk checks still own lava/drowning/critical HP.
 */
export function utilityOwnsPortalPipeline(planner, { useUtilityPlanner = false, state = null, phase = null, bot = null, maxAgeMs = PIPELINE_OWNER_TTL_MS } = {}) {
  if (!useUtilityPlanner) return false;
  if (state?.plannerModuleOwned !== true) return false;
  const moduleId = String(planner?.lastModuleId || "");
  if (!PIPELINE_OVERWORLD_MODULES.has(moduleId)) return false;
  if (moduleId === "nether.expedition") {
    const goal = String(planner?.lastEstimate?.goal || "");
    if (goal && !PIPELINE_SUPPLY_GOALS.has(goal)) return false;
  }
  const dim = String(bot?.game?.dimension || bot?.dimension || "");
  if (dim.includes("nether")) return false;
  const now = typeof planner?.now === "function" ? planner.now() : Date.now();
  const age = now - Number(planner?.lastModuleAt || 0);
  if (!(age >= 0 && age <= Math.max(1000, Number(maxAgeMs) || PIPELINE_OWNER_TTL_MS))) return false;
  return true;
}

/**
 * m1t R1: the +96m daytime RELOCATE drives the bot for up to 40s with combat
 * OFF, so a live portal errand pins it no matter how wounded the bot is.
 * `defenseEmergency` only unlocks the emergency/combat-defense reflex (which
 * keeps combat ON); it must never re-enable this trek.
 */
export function relocatePinnedByPortalPipeline(planner, ctx = {}) {
  return utilityOwnsPortalPipeline(planner, ctx);
}

export function createUtilityPlanner({ progressionStep, detectPhase = null, log = () => {}, modules = null, ...opts } = {}) {
  const legacyAdapter = new LegacyAdapter(progressionStep);
  const plannerModules = modules || [createOverworldPortalStage(), createNetherExpeditionStage()];
  return new UtilityGoalPlanner({
    modules: plannerModules,
    legacyAdapter,
    detectPhase,
    log,
    ...opts,
  });
}
