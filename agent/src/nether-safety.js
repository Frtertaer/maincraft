import { Vec3 } from "vec3";

// Floors the pathfinder may stand on. Liquids and hot blocks are full cubes
// in some registries and empty in others — the name check is the real ban.
const NOT_STANDABLE = new Set([
  "air",
  "cave_air",
  "void_air",
  "lava",
  "water",
  "flowing_lava",
  "flowing_water",
  "fire",
  "soul_fire",
  "magma_block",
]);

const HOT_FEET = new Set(["lava", "flowing_lava", "fire", "soul_fire", "magma_block", "water", "flowing_water"]);

// Step-up block spend order for the shallow-seep hop — blast-firm so a
// ghast fireball can't pop the footing. cobbled_deepslate > basalt >
// blackstone (the witherScreen order; nether-fortress's BLAST_FIRM isn't
// exported, so the list is duplicated here).
const BLAST_FIRM = ["cobbled_deepslate", "basalt", "blackstone"];

export function floorIsStandable(blockBelow) {
  if (!blockBelow || blockBelow.boundingBox !== "block") return false;
  return !NOT_STANDABLE.has(blockBelow.name);
}

function isNetherDimension(bot) {
  return /the_nether/i.test(String(bot?.game?.dimension || ""));
}

// Bridge stock order: blast-proof deepslate first, cobblestone next,
// netherrack last — unshifted weakest-first so the final list reads
// deepslate > cobble > netherrack. A nether scaffold that prefers dirt
// melts under the first ghast fireball; running dry mid-lake is fatal.
function preferDeepslate(movements, bot) {
  const list = movements?.scafoldingBlocks;
  if (!Array.isArray(list)) return;
  for (const name of ["netherrack", "cobblestone", "cobbled_deepslate"]) {
    const id = bot?.registry?.itemsByName?.[name]?.id;
    if (id == null) continue;
    const at = list.indexOf(id);
    if (at > 0) list.splice(at, 1);
    if (at !== 0) list.unshift(id);
  }
}

function applyNetherCosts(movements) {
  if (!movements) return;
  movements.lavaCost = 10000;
  movements.liquidCost = 10000;
  movements.canDig = true;
  // 2, not 3: a legal 3-block drop is a rim hop the pathfinder takes over
  // the lava sea, and parkour/sprint legs skip the floor scan entirely.
  movements.allowParkour = false;
  movements.allowSprinting = false;
  if ("maxDropDown" in movements) movements.maxDropDown = 2;
}

// m2s1c: pathfinder digs via bestHarvestTool — a soft block (basalt,
// netherrack, stone) must never burn iron_pickaxe durability. Blocks that
// genuinely require an iron pick keep the original answer.
const IRON_TIER_BLOCKS = new Set(["gold_ore", "deepslate_gold_ore", "diamond_ore", "deepslate_diamond_ore", "emerald_ore", "deepslate_emerald_ore", "redstone_ore", "deepslate_redstone_ore", "obsidian", "crying_obsidian", "ancient_debris", "raw_gold_block"]);
const IRON_TOOL_RE = /^(iron|diamond|netherite)_/;
const itemName = (item) => String(item?.name || "").toLowerCase().replace(/^minecraft:/, "");
const usedDurability = (item) => Number(item?.durabilityUsed ?? item?.used ?? item?.nbt?.value?.Damage?.value ?? 0);
const stonePickLeft = (item) => (Number(item?.maxDurability || 0) || 131) - usedDurability(item);
export function mostWornStonePickaxe(bot) {
  let best = null, bestLeft = Infinity;
  for (const item of bot?.inventory?.items?.() || []) {
    if (itemName(item) !== "stone_pickaxe") continue;
    const left = stonePickLeft(item);
    if (left > 0 && left < bestLeft) { best = item; bestLeft = left; }
  }
  return best;
}
export function guardNetherHarvestTool(bot) {
  const pf = bot?.pathfinder;
  let installed = false;
  if (pf && typeof pf.bestHarvestTool === "function" && !pf._m2s1cIronGuard) {
    const orig = pf.bestHarvestTool.bind(pf);
    pf.bestHarvestTool = (block) => {
      if (!block) return null;
      if (!isNetherDimension(bot)) return orig(block);
      const tool = orig(block), name = itemName(block);
      if (IRON_TIER_BLOCKS.has(name)) return tool;
      const toolName = itemName(tool);
      if (IRON_TOOL_RE.test(toolName) || toolName === "stone_pickaxe") return mostWornStonePickaxe(bot) || null;
      return tool;
    };
    pf._m2s1cIronGuard = true;
    installed = true;
  }
  if (typeof bot?.dig === "function" && !bot._m2s1cDigGuard) {
    const origDig = bot.dig.bind(bot);
    bot.dig = async (block, ...args) => {
      if (!isNetherDimension(bot) || IRON_TIER_BLOCKS.has(itemName(block))) return origDig(block, ...args);
      const badHeld = () => { const hn = itemName(bot.heldItem); return IRON_TOOL_RE.test(hn) || (/_pickaxe$/.test(hn) && stonePickLeft(bot.heldItem) <= 0); };
      if (badHeld()) {
        const had = !!bot._toolLock;
        bot._toolLock = true;
        try {
          const pick = mostWornStonePickaxe(bot);
          if (pick) try { await bot.equip?.(pick, "hand"); } catch { /* equip refused */ }
        } finally {
          bot._toolLock = had;
        }
      }
      if (badHeld()) throw new Error(`nether harvest guard refused dig (${itemName(block)}) with ${itemName(bot.heldItem) || "empty"}`);
      return origDig(block, ...args);
    };
    bot._m2s1cDigGuard = true;
    installed = true;
  }
  return installed;
}

export function tuneNetherMovements(bot) {
  if (!isNetherDimension(bot)) return false;
  guardNetherHarvestTool(bot);
  const movements = bot?.pathfinder?.movements;
  if (movements) {
    applyNetherCosts(movements);
    const avoid = movements.blocksToAvoid;
    const byName = bot.registry?.blocksByName;
    if (avoid && typeof avoid.add === "function" && byName) {
      for (const name of ["lava", "magma_block"]) {
        const id = byName[name]?.id;
        if (id != null) avoid.add(id);
      }
    }
    preferDeepslate(movements, bot);
  }
  applyNetherCosts(bot?.collectBlock?.movements);
  return true;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function jsonIncludes(value, needle) {
  if (value == null) return false;
  try {
    if (typeof value[Symbol.iterator] === "function" && typeof value.entries === "function" && !Array.isArray(value)) {
      for (const entry of value.entries()) {
        if (jsonIncludes(entry[0], needle) || jsonIncludes(entry[1], needle)) return true;
      }
      return false;
    }
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return typeof text === "string" && text.includes(needle);
  } catch {
    return false;
  }
}

function carriedItems(bot) {
  const seen = new Set();
  const out = [];
  const push = (item) => {
    if (!item || seen.has(item)) return;
    seen.add(item);
    out.push(item);
  };
  try {
    for (const item of bot?.inventory?.items?.() || []) push(item);
  } catch {
    /* inventory mid-swap */
  }
  const slots = bot?.inventory?.slots;
  if (Array.isArray(slots)) {
    for (const item of slots) push(item);
  }
  return out;
}

function findFireResPotion(bot) {
  for (const item of carriedItems(bot)) {
    if (item?.name !== "potion") continue;
    if (jsonIncludes(item.nbt, "fire_resistance") || jsonIncludes(item.components, "fire_resistance") || jsonIncludes(item.componentMap, "fire_resistance")) {
      return item;
    }
  }
  return null;
}

function findCooked(bot) {
  const items = carriedItems(bot);
  return items.find((item) => item?.name === "cooked_porkchop") || items.find((item) => typeof item?.name === "string" && item.name.startsWith("cooked_")) || null;
}

function holdingWater(bot) {
  return /water/i.test(String(bot?.heldItem?.name || ""));
}

async function consumeOnce(bot, item, deadline) {
  const left = () => deadline - Date.now();
  if (!item || left() < 40) return;
  bot._eating = true;
  try {
    if (typeof bot.equip === "function") {
      await Promise.race([
        Promise.resolve(bot.equip(item, "hand")).catch(() => {}),
        sleep(Math.min(700, left())),
      ]);
    }
    if (holdingWater(bot) || typeof bot.consume !== "function" || left() < 40) return;
    let timer;
    let timedOut = false;
    const cap = Math.min(2800, left());
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, cap);
    });
    try {
      await Promise.race([Promise.resolve(bot.consume()).catch(() => {}), timeout]);
    } finally {
      clearTimeout(timer);
      if (timedOut && !holdingWater(bot)) {
        try {
          bot.deactivateItem?.();
        } catch {
          /* already idle */
        }
      }
    }
  } finally {
    bot._eating = false;
  }
}

function isAirName(name) {
  return name === "air" || name === "cave_air" || name === "void_air";
}

function solidPlaceAgainst(block) {
  if (!block || block.boundingBox !== "block") return false;
  return !NOT_STANDABLE.has(block.name);
}

function stillInLava(bot) {
  try {
    if (!bot?.entity) return false;
    if (bot.entity.isInLava) return true;
    const pos = bot.entity.position;
    if (!pos || typeof bot.blockAt !== "function") return false;
    const feet = typeof pos.floored === "function" ? pos.floored() : pos;
    const name = bot.blockAt(feet)?.name;
    return name === "lava" || name === "flowing_lava";
  } catch {
    return false;
  }
}

async function bridgeOut(bot, deadline) {
  if (typeof bot?.placeBlock !== "function" || typeof bot.blockAt !== "function") return;
  const blockItem = carriedItems(bot).find((item) => item?.name === "cobbled_deepslate") || carriedItems(bot).find((item) => item?.name === "cobblestone");
  if (!blockItem) return;
  const pos = bot.entity?.position;
  const feet = typeof pos?.floored === "function" ? pos.floored() : null;
  if (!feet) return;
  if (typeof bot.equip === "function" && Date.now() < deadline) {
    await Promise.race([
      Promise.resolve(bot.equip(blockItem, "hand")).catch(() => {}),
      sleep(Math.min(500, Math.max(40, deadline - Date.now()))),
    ]);
  }
  const held = bot.heldItem?.name || "";
  if (held && held !== blockItem.name) return;
  if (holdingWater(bot)) return;
  // Face-adjacent gaps: four horizontal cells and the one under the feet.
  const dirs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
    [0, -1, 0],
  ];
  const faces = [
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
    [0, 1, 0],
  ];
  let placed = 0;
  for (const [dx, dy, dz] of dirs) {
    if (placed >= 4 || Date.now() >= deadline) break;
    const airPos = feet.offset(dx, dy, dz);
    const air = bot.blockAt(airPos);
    if (!air || !isAirName(air.name)) continue;
    // The new block is the step-up. A solid ceiling here would seal the cell.
    const above = bot.blockAt(airPos.offset(0, 1, 0));
    if (above && above.boundingBox === "block") continue;
    let ref = null;
    let face = null;
    for (const [fx, fy, fz] of faces) {
      const neighbor = bot.blockAt(airPos.offset(fx, fy, fz));
      if (!solidPlaceAgainst(neighbor)) continue;
      ref = neighbor;
      face = new Vec3(-fx, -fy, -fz);
      break;
    }
    if (!ref || !face) continue;
    placed += 1;
    try {
      await Promise.race([
        Promise.resolve(bot.placeBlock(ref, face)).catch(() => {}),
        sleep(Math.min(450, Math.max(40, deadline - Date.now()))),
      ]);
    } catch {
      /* next face */
    }
  }
}

function dryCell(bot) {
  const pos = bot?.entity?.position;
  const feet = typeof pos?.floored === "function" ? pos.floored() : null;
  if (!feet || typeof bot.blockAt !== "function") return null;
  let best = null;
  let bestD = Infinity;
  for (let dx = -4; dx <= 4; dx++) {
    for (let dy = -3; dy <= 4; dy++) {
      for (let dz = -4; dz <= 4; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const dist2 = dx * dx + dy * dy + dz * dz;
        if (dist2 > 16 || dist2 >= bestD) continue;
        const cell = feet.offset(dx, dy, dz);
        const here = bot.blockAt(cell);
        const below = bot.blockAt(cell.offset(0, -1, 0));
        if (!here || !floorIsStandable(below)) continue;
        if (HOT_FEET.has(here.name) || here.boundingBox === "block") continue;
        const head = bot.blockAt(cell.offset(0, 1, 0));
        if (head && head.boundingBox === "block") continue;
        best = cell;
        bestD = dist2;
      }
    }
  }
  return best;
}

function releaseControls(bot) {
  try {
    if (typeof bot?.clearControlStates === "function") {
      bot.clearControlStates();
      return;
    }
  } catch {
    /* fall through */
  }
  for (const key of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) {
    try {
      bot?.setControlState?.(key, false);
    } catch {
      /* ignore */
    }
  }
}

async function stepTowardDry(bot, deadline) {
  if (!stillInLava(bot) || typeof bot.setControlState !== "function") return;
  let cell = dryCell(bot);
  if (!cell) return;
  const aim = () => {
    const p = bot.entity?.position;
    if (!p || !cell) return;
    const dx = cell.x + 0.5 - p.x;
    const dy = cell.y + 0.1 - (p.y || 0);
    const dz = cell.z + 0.5 - p.z;
    const horiz = Math.hypot(dx, dz) || 1;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, horiz);
    try {
      if (typeof bot.look === "function") bot.look(yaw, pitch, true);
      else if (bot.entity) bot.entity.yaw = yaw;
    } catch {
      /* aim is best-effort */
    }
  };
  aim();
  try {
    bot.setControlState("jump", true);
    bot.setControlState("forward", true);
  } catch {
    return;
  }
  for (let i = 0; i < 6; i++) {
    if (Date.now() >= deadline || !stillInLava(bot)) break;
    const fresh = dryCell(bot);
    if (!fresh) break;
    cell = fresh;
    aim();
    await sleep(Math.min(100, Math.max(20, deadline - Date.now())));
  }
  releaseControls(bot);
}

// Shallow-seep hop target (y>=40 — basalt ledges and bridge seeps, not
// the deep sea): the closest cell within a 2-block radius whose feet sit
// at botY or botY+1 over a standable floor. A seep on a ledge always has
// its rim this close; the 4m/16-cell dryCell scan is overkill and slower.
function nearStandableCell(bot) {
  const pos = bot?.entity?.position;
  const feet = typeof pos?.floored === "function" ? pos.floored() : null;
  if (!feet || typeof bot.blockAt !== "function") return null;
  let best = null;
  let bestD = Infinity;
  for (let dy = 0; dy <= 1; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const dist2 = dx * dx + dy * dy + dz * dz;
        if (dist2 > 5 || dist2 >= bestD) continue; // radius 2, plus the +1 hop
        const cell = feet.offset(dx, dy, dz);
        const here = bot.blockAt(cell);
        if (!here || HOT_FEET.has(here.name) || here.boundingBox === "block") continue;
        const head = bot.blockAt(cell.offset(0, 1, 0));
        if (head && head.boundingBox === "block") continue;
        const below = bot.blockAt(cell.offset(0, -1, 0));
        if (!floorIsStandable(below)) continue;
        best = cell;
        bestD = dist2;
      }
    }
  }
  return best;
}

// y>=40 shallow-seep escape: the rim is a hop away — jump+forward at the
// nearest standable cell at this level or one up, put a BLAST_FIRM block
// under the feet as the step-up while moving, and eat a cooked_porkchop
// on the way. No rim inside 2m means fall through to the potion+bridge
// order the deep sea (y<40) still uses unchanged.
async function shallowLavaHop(bot, deadline) {
  if (!stillInLava(bot) || typeof bot.setControlState !== "function") return;
  const cell = nearStandableCell(bot);
  if (!cell) return;
  const aim = () => {
    const p = bot.entity?.position;
    if (!p) return;
    const dx = cell.x + 0.5 - p.x;
    const dy = cell.y + 0.1 - (p.y || 0);
    const dz = cell.z + 0.5 - p.z;
    const horiz = Math.hypot(dx, dz) || 1;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, horiz);
    try {
      if (typeof bot.look === "function") bot.look(yaw, pitch, true);
      else if (bot.entity) bot.entity.yaw = yaw;
    } catch {
      /* aim is best-effort */
    }
  };
  aim();
  try {
    bot.setControlState("jump", true);
    bot.setControlState("forward", true);
  } catch {
    releaseControls(bot);
    return;
  }
  // the step-up: a blast-firm cube under (or at) the feet turns a
  // waist-deep seep into footing — placed while the hop is already moving
  try {
    const item = BLAST_FIRM.map((n) => carriedItems(bot).find((i) => i?.name === n)).find(Boolean);
    const feet = bot.entity?.position?.floored?.();
    if (item && feet && Date.now() < deadline - 700) {
      await Promise.race([
        Promise.resolve(bot.equip(item, "hand")).catch(() => {}),
        sleep(Math.min(450, Math.max(40, deadline - Date.now()))),
      ]);
      const faces = [
        [0, -1, 0],
        [1, 0, 0],
        [-1, 0, 0],
        [0, 0, 1],
        [0, 0, -1],
        [0, 1, 0],
      ];
      for (const dy of [-1, 0]) {
        if (Date.now() >= deadline - 200) break;
        const gapPos = feet.offset(0, dy, 0);
        const gap = bot.blockAt(gapPos);
        if (gap && gap.boundingBox === "block" && !HOT_FEET.has(gap.name)) continue; // already solid
        let ref = null;
        let face = null;
        for (const [fx, fy, fz] of faces) {
          const neighbor = bot.blockAt(gapPos.offset(fx, fy, fz));
          if (!solidPlaceAgainst(neighbor)) continue;
          ref = neighbor;
          face = new Vec3(-fx, -fy, -fz);
          break;
        }
        if (!ref || !face) continue;
        await Promise.race([
          Promise.resolve(bot.placeBlock(ref, face)).catch(() => {}),
          sleep(Math.min(400, Math.max(40, deadline - Date.now()))),
        ]);
        break;
      }
    }
  } catch {
    /* footing is best-effort */
  }
  // Do not spend burn ticks eating here: netherLavaEscape's low-hp food
  // pass runs after the hop, while the hop itself owns every control for
  // the sub-second rim exit.
  for (let i = 0; i < 8; i++) {
    if (Date.now() >= deadline || !stillInLava(bot)) break;
    aim();
    await sleep(Math.min(100, Math.max(20, deadline - Date.now())));
  }
  releaseControls(bot);
}

export async function netherLavaEscape(bot, mcData, log) {
  void mcData;
  const deadline = Date.now() + 7800;
  try {
    log?.("[lava] nether escape no water");
  } catch {
    /* logger is optional */
  }
  try {
    // shallow seep on a ledge/bridge: hop for the rim FIRST — the
    // potion+bridge order below is still the fallback, and the only
    // order the deep sea (y<40) gets
    if (stillInLava(bot) && (bot.entity?.position?.y ?? 0) >= 40) {
      await shallowLavaHop(bot, Math.min(deadline, Date.now() + 3800));
    }
    const potion = findFireResPotion(bot);
    if (potion) await consumeOnce(bot, potion, Math.min(deadline - 2200, Date.now() + 3200));
    if ((bot?.health ?? 20) < 16) {
      const food = findCooked(bot);
      if (food) await consumeOnce(bot, food, Math.min(deadline - 1400, Date.now() + 3000));
    }
    if (stillInLava(bot) && Date.now() < deadline - 800) await bridgeOut(bot, deadline - 700);
    if (Date.now() < deadline) await stepTowardDry(bot, deadline);
  } catch {
    /* escape must return even if a place or bite throws */
  } finally {
    releaseControls(bot);
    if (bot) bot._eating = false;
  }
  const stuck = stillInLava(bot);
  return { ok: !stuck, message: stuck ? "still in lava" : "nether lava escape" };
}

// ---------------------------------------------------------------------------
// iter38 run-47/48/50: step-granular reflexes never got a chance — lava kills
// inside a single step (hp 15 -> 0 within ~3s of contact). The watcher is the
// per-tick layer: O(1) probes only (feet + eye + one cell along the velocity
// vector), no scans, no allocations beyond a reused Vec3. On the FIRST hot
// tick it force-aborts whatever the legs are doing (controls cleared, goal
// nulled) and pins bot._hazardAbort; the step loop consumes the flag and runs
// the rescue. While hot it re-asserts jump so the bot floats up instead of
// waiting for the step to end. The flag clears after 3 consecutive clean
// ticks — the watcher, not the consumer, owns the release so rescue movement
// controls are never fought.
const HOT_TICK = new Set(["lava", "flowing_lava", "fire", "soul_fire"]);

export function installNetherHazardWatcher(bot) {
  if (!bot || bot._hazardWatcherOn) return false;
  bot._hazardWatcherOn = true;
  let cleanTicks = 0;
  const tick = () => {
    try {
      if (!isNetherDimension(bot)) return;
      const pos = bot.entity?.position;
      if (!pos) return;
      const fx = Math.floor(pos.x);
      const fy = Math.floor(pos.y);
      const fz = Math.floor(pos.z);
      let reason = null;
      const feet = bot.blockAt?.(new Vec3(fx, fy, fz));
      if (feet && HOT_TICK.has(feet.name)) reason = "in-lava";
      if (!reason) {
        const eye = bot.blockAt?.(new Vec3(fx, fy + 1, fz));
        if (eye && HOT_TICK.has(eye.name)) reason = "in-lava";
      }
      if (!reason) {
        const vel = bot.entity?.velocity;
        const speed = vel ? Math.hypot(vel.x, vel.z) : 0;
        if (speed > 0.05) {
          const ax = Math.floor(pos.x + (vel.x / speed) * 0.9);
          const az = Math.floor(pos.z + (vel.z / speed) * 0.9);
          if (ax !== fx || az !== fz) {
            const ahead = bot.blockAt?.(new Vec3(ax, fy, az));
            if (ahead && HOT_TICK.has(ahead.name)) {
              reason = "lava-ahead";
            } else if (ahead && (ahead.name === "air" || ahead.boundingBox === "empty")) {
              // The lava-sea lip is often a shallow staircase: feet air, then
              // one or two more air cells, then the y=31 ocean. Probing only
              // fy-1 declares that lip safe until the walker is already over
              // the fluid. Scan the contiguous air shaft three deep; any solid
              // non-hot block ends the fall as ordinary terrain.
              for (const oy of [1, 2, 3]) {
                const below = bot.blockAt?.(new Vec3(ax, fy - oy, az));
                if (below && HOT_TICK.has(below.name)) {
                  reason = "lava-ahead";
                  break;
                }
                if (below && below.boundingBox === "block") break;
              }
            }
          }
        }
      }
      if (reason) {
        cleanTicks = 0;
        if (!bot._hazardAbort) {
          // transition only: force-abort the active step once. Polling bails
          // (safeGoto) handle the rest; re-clearing every tick would fight
          // the rescue's own movement controls.
          try {
            bot.clearControlStates?.();
          } catch {
            /* controls gone */
          }
          try {
            bot.pathfinder?.setGoal?.(null);
          } catch {
            /* pathfinder gone */
          }
        }
        bot._hazardAbort = reason;
        if (reason === "lava-ahead") {
          const vv = bot.entity?.velocity;
          const sp = vv ? Math.hypot(vv.x, vv.z) : 0;
          if (sp > 0.01) bot._hazardVec = { x: vv.x / sp, z: vv.z / sp };
        }
        if (reason === "in-lava") {
          try {
            bot.setControlState?.("jump", true);
            bot._hazardJumpHeld = true;
          } catch {
            /* controls gone */
          }
        }
      } else {
        cleanTicks += 1;
        // Bobbing out of the fluid while still above the lava column is not
        // a completed escape. Hold jump (and the abort) until the boots are
        // on solid non-hot ground; releasing on three clean surface ticks is
        // the same out/in bounce the step reflex just fixed.
        const hotTick = (b) => b && HOT_TICK.has(b.name);
        const feetNow = bot.blockAt?.(new Vec3(fx, fy, fz));
        const headNow = bot.blockAt?.(new Vec3(fx, fy + 1, fz));
        let overHot = hotTick(feetNow) || hotTick(headNow);
        for (let oy = 1; oy <= 3 && !overHot; oy++) {
          const probe = bot.blockAt?.(new Vec3(fx, fy - oy, fz));
          if (hotTick(probe)) overHot = true;
          else if (probe && probe.boundingBox === "block") break;
        }
        const belowNow = bot.blockAt?.(new Vec3(fx, fy - 1, fz));
        const dryFooting =
          bot.entity?.onGround === true &&
          !hotTick(feetNow) &&
          !hotTick(headNow) &&
          belowNow &&
          belowNow.boundingBox === "block" &&
          !hotTick(belowNow);
        if (bot._hazardAbort === "in-lava" && overHot && !dryFooting) {
          cleanTicks = 0;
          try {
            bot.setControlState?.("jump", true);
            bot._hazardJumpHeld = true;
          } catch {
            /* controls gone */
          }
        } else if (bot._hazardAbort && cleanTicks >= 3) {
          bot._hazardAbort = null;
          if (bot._hazardJumpHeld) {
            try {
              bot.setControlState?.("jump", false);
            } catch {
              /* controls gone */
            }
            bot._hazardJumpHeld = false;
          }
        }
      }
    } catch {
      /* the watcher must never throw */
    }
  };
  try {
    bot.on?.("physicsTick", tick);
  } catch {
    /* emitter gone */
  }
  return true;
}

// iter38: tiny burn-aftermath helpers consumed by the main-loop reflex block.
export function isOnFire(bot) {
  const t = bot?.entity?.fireTicks;
  return typeof t === "number" ? t > 0 : !!t;
}

export function lowHp(bot) {
  return (bot?.health ?? 20) <= 15;
}
