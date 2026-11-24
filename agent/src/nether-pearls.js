/**
 * Warped-forest enderman roof, one-ingot piglin barter, and the portal
 * walk home. phasePearls / phaseNetherBlaze call these; null means
 * "not this step". No progression.js import — that file owns the ladder.
 */
import { Vec3 } from "vec3";
import { executeAction } from "./actions.js";
import { cellHazard, lavaGoal, standableFloor } from "./nether-fortress.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WARPED_ROOF = new Set(["warped_nylium", "warped_stem", "warped_wart_block"]);
const BARTER_LOOT = new Set([
  "ender_pearl",
  "potion",
  "obsidian",
  "crying_obsidian",
  "string",
  "gravel",
  "fire_charge",
]);

function itemName(it) {
  return String(it?.name || "").toLowerCase().replace(/^minecraft:/, "");
}

function entityName(e) {
  return String(e?.name || e?.displayName || "")
    .toLowerCase()
    .replaceAll(" ", "_")
    .replace(/^minecraft:/, "");
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") return a.distanceTo(b);
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

function inNether(bot) {
  return String(bot?.game?.dimension || "").toLowerCase().includes("nether");
}

function blockAt(bot, x, y, z) {
  if (typeof bot?.blockAt !== "function") return null;
  try {
    return bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

function carriedItems(bot) {
  const out = [];
  const seen = new Set();
  const push = (it) => {
    if (!it || !it.name) return;
    if (seen.has(it)) return;
    if (it.slot != null) {
      const key = `slot:${it.slot}`;
      if (seen.has(key)) return;
      seen.add(key);
    }
    seen.add(it);
    out.push(it);
  };
  try {
    for (const it of bot?.inventory?.items?.() || []) push(it);
  } catch {
    /* window mid-close */
  }
  const slots = bot?.inventory?.slots;
  if (slots) {
    for (const s of [5, 6, 7, 8]) push(slots[s]);
  }
  return out;
}

function countName(bot, name) {
  let n = 0;
  for (const it of carriedItems(bot)) {
    if (itemName(it) === name) n += it.count || 0;
  }
  return n;
}

function findCarried(bot, name) {
  return carriedItems(bot).find((it) => itemName(it) === name) || null;
}

function isHazardName(name) {
  const n = String(name || "").toLowerCase().replace(/^minecraft:/, "");
  return n === "lava" || n === "fire" || n === "soul_fire" || n === "magma_block";
}

function isSolidBlock(block) {
  if (!block?.name) return false;
  if (block.boundingBox === "empty") return false;
  if (block.boundingBox === "block") return true;
  return !/^(air|cave_air|void_air|water|lava|fire|soul_fire|nether_portal|short_grass|tall_grass|grass|fern|vine|dead_bush|snow)$/.test(itemName(block));
}

function isStandableFloor(block) {
  return !!block && block.boundingBox === "block" && !isHazardName(block.name);
}

function floorUnder(bot, pos) {
  if (!pos) return null;
  return blockAt(bot, pos.x, Math.floor(pos.y) - 1, pos.z);
}

function goalFloorHot(bot, pos) {
  if (!pos) return false;
  const below = blockAt(bot, pos.x, Math.floor(Number(pos.y)) - 1, pos.z);
  return isHazardName(below?.name);
}

// A recorded portal column can be stale by the walk home — its floor is
// basalt one leg and open lava the next. The goto used to trust
// goalFloorHot alone (one block under the goal); now the column vets like
// a safeGoto cell: enterable (no lava/void in the body column or the cells
// under it) with a real standable floor inside the probe — the portal
// block itself is open to these checks, so the floor scan runs below the
// column until something solid answers.
function goalWalkable(bot, pos) {
  if (!pos) return false;
  if (goalFloorHot(bot, pos)) return false;
  if (typeof bot?.blockAt !== "function") return true; // approachStandable's soft pass
  const x = Math.floor(Number(pos.x));
  const y = Math.floor(Number(pos.y));
  const z = Math.floor(Number(pos.z));
  if (cellHazard(bot, x, y, z) || lavaGoal(bot, x, y, z)) return false;
  for (let dy = 1; dy <= 4; dy++) {
    if (standableFloor(blockAt(bot, x, y - dy, z))) return true;
  }
  return false;
}

function dropStandable(bot, pos) {
  if (!pos) return false;
  const cell = blockAt(bot, pos.x, pos.y, pos.z);
  if (isHazardName(cell?.name)) return false;
  return isStandableFloor(floorUnder(bot, pos));
}

function approachStandable(bot, pos) {
  if (!pos) return false;
  if (typeof bot?.blockAt !== "function") return true;
  const feet = blockAt(bot, pos.x, pos.y, pos.z);
  if (isHazardName(feet?.name)) return false;
  return isStandableFloor(floorUnder(bot, pos));
}

function feetOf(bot) {
  const p = bot?.entity?.position;
  if (!p) return null;
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}

function nearestEntity(bot, pred, maxDist) {
  const me = bot?.entity?.position;
  if (!me) return null;
  let best = null;
  let bestD = Infinity;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity) continue;
    if (!pred(e)) continue;
    const d = dist(me, e.position);
    if (d <= maxDist && d < bestD) {
      best = e;
      bestD = d;
    }
  }
  return best;
}

function nearestEnderman(bot, maxDist, skipLava = false) {
  return nearestEntity(bot, (e) => {
    if (entityName(e) !== "enderman") return false;
    if (skipLava && standingInLava(bot, e)) return false;
    return true;
  }, maxDist);
}

function standingInLava(bot, entity) {
  if (!entity) return false;
  if (entity.isInLava === true) return true;
  if (!entity.position) return false;
  const feet = blockAt(bot, entity.position.x, entity.position.y, entity.position.z);
  const below = floorUnder(bot, entity.position);
  return itemName(feet) === "lava" || itemName(below) === "lava";
}

function findNamedBlock(bot, pred, maxDistance) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({ matching: (b) => !!(b && pred(b)), maxDistance }) || null;
  } catch {
    return null;
  }
}

function asPos(v) {
  if (v == null) return null;
  if (typeof v === "string") {
    try {
      return asPos(JSON.parse(v));
    } catch {
      return null;
    }
  }
  if (Array.isArray(v)) {
    const hit = v.find((p) => p && /nether/i.test(String(p.dim || ""))) || v.find((p) => p && Number.isFinite(Number(p?.x)));
    return hit ? asPos(hit) : null;
  }
  if (typeof v !== "object") return null;
  if (Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y)) && Number.isFinite(Number(v.z))) {
    return { x: Number(v.x), y: Number(v.y), z: Number(v.z) };
  }
  const inner = v.pos || v.position || v.netherPortalPos || v.portal || null;
  if (!inner || inner === v) return null;
  return asPos(inner);
}

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    let timer;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    timer = setTimeout(() => finish(reject, new Error("timeout")), ms);
    Promise.resolve(p).then(
      (v) => finish(resolve, v),
      (e) => finish(reject, e)
    );
  });
}

function raceConsume(bot) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve("timeout"), 2800);
  });
  const consumeP = Promise.resolve()
    .then(() => (typeof bot.consume === "function" ? bot.consume() : Promise.reject(new Error("no consume"))))
    .then(() => "done")
    .catch(() => "error");
  return Promise.race([consumeP, timeout]).then((outcome) => {
    if (outcome === "timeout") {
      try {
        const r = bot.deactivateItem?.();
        if (r && typeof r.then === "function") r.catch(() => {});
      } catch {
        /* already idle */
      }
    }
    return outcome;
  }).finally(() => clearTimeout(timer));
}

async function equipHand(bot, item, ms = 2000) {
  if (!item || typeof bot?.equip !== "function") return false;
  try {
    await withTimeout(bot.equip(item, "hand"), ms);
    return true;
  } catch {
    return false;
  }
}

function stopWalking(bot) {
  try {
    bot.pathfinder?.setGoal(null);
  } catch {
    /* no pathfinder */
  }
  try {
    bot.clearControlStates?.();
  } catch {
    /* already clear */
  }
}

function roofMaterial(bot) {
  return findCarried(bot, "cobbled_deepslate") || findCarried(bot, "cobblestone") || null;
}

async function buildRoof(bot, feet, deadline) {
  const mat = roofMaterial(bot);
  if (!mat) return;
  const cells = endermanRoofCells(feet);
  for (const cell of cells) {
    if (Date.now() > deadline - 8000) return;
    const there = blockAt(bot, cell.x, cell.y, cell.z);
    if (isSolidBlock(there)) continue;
    const support = blockAt(bot, cell.x, cell.y - 1, cell.z);
    if (!isSolidBlock(support)) continue;
    if (itemName(bot.heldItem) !== itemName(mat)) {
      const ok = await equipHand(bot, mat, 1500);
      if (!ok) return;
    }
    const budget = Math.min(1500, deadline - Date.now() - 7000);
    if (budget < 200) return;
    try {
      await withTimeout(bot.placeBlock(support, new Vec3(0, 1, 0)), budget);
    } catch {
      /* refused or out of reach — leave the gap */
    }
  }
}

async function eatPorkIfHurt(bot) {
  if ((bot?.health ?? 20) >= 14) return;
  const pork = findCarried(bot, "cooked_porkchop");
  if (!pork) return;
  bot._eating = true;
  try {
    await equipHand(bot, pork, 2000);
    await raceConsume(bot);
  } finally {
    bot._eating = false;
  }
}

function anySword(bot) {
  return findCarried(bot, "iron_sword") || carriedItems(bot).find((it) => /_sword$/.test(itemName(it))) || null;
}

async function pickupMatching(bot, mcData, nameOk, radius, deadline) {
  const me = bot?.entity?.position;
  if (!me) return;
  const drops = Object.values(bot.entities || {}).filter((e) => {
    if (!e?.position || e === bot.entity) return false;
    const kind = entityName(e);
    if (kind !== "item" && !nameOk(kind)) return false;
    if (dist(me, e.position) > radius) return false;
    let name = "";
    try {
      name = itemName(e.getDroppedItem?.());
    } catch {
      name = "";
    }
    if (!name && e.item) name = itemName(e.item);
    if (!name && kind !== "item") name = kind;
    return nameOk(name);
  });
  for (const d of drops) {
    if (Date.now() > deadline) return;
    if (!dropStandable(bot, d.position)) continue;
    const timeoutMs = Math.min(4000, Math.max(400, deadline - Date.now()));
    await executeAction(
      bot,
      { type: "goto", x: d.position.x, y: d.position.y, z: d.position.z, range: 1, timeoutMs },
      mcData
    ).catch(() => ({}));
  }
}

// Endermen are 3 blocks tall. A roof at feet.y+2 leaves a 2-high gap
// (air at feet.y and feet.y+1) they cannot path into.
export function endermanRoofCells(feet) {
  const x = Number(feet?.x) || 0;
  const y = Number(feet?.y) || 0;
  const z = Number(feet?.z) || 0;
  const cells = [];
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      cells.push({ x: x + dx, y: y + 2, z: z + dz });
    }
  }
  return cells;
}

export function pearlStockReady(botLikeCounts) {
  const rods = Number(botLikeCounts?.rods) || 0;
  const pearls = Number(botLikeCounts?.pearls) || 0;
  return rods >= 7 && pearls >= 12;
}

export async function endermanRoofStep(bot, mcData, state, log) {
  if (!inNether(bot)) return null;
  if (countName(bot, "ender_pearl") >= 12) return null;
  const enderman = nearestEnderman(bot, 40, false);
  const warped = findNamedBlock(bot, (b) => WARPED_ROOF.has(itemName(b)), 24);
  if (!enderman && !warped) return null;

  const deadline = Date.now() + 19000;
  const feet = feetOf(bot);
  if (feet) {
    await buildRoof(bot, feet, deadline);
    const standMs = Math.min(6000, Math.max(800, deadline - Date.now() - 6000));
    await executeAction(
      bot,
      { type: "goto", x: feet.x, y: feet.y, z: feet.z, range: 0.4, timeoutMs: standMs },
      mcData
    ).catch(() => ({}));
  }
  stopWalking(bot);
  await eatPorkIfHurt(bot);

  const foe = nearestEnderman(bot, 40, true);
  if (foe?.position) {
    const eye = typeof foe.position.offset === "function"
      ? foe.position.offset(0, 2.5, 0)
      : new Vec3(foe.position.x, foe.position.y + 2.5, foe.position.z);
    try {
      await bot.lookAt?.(eye, true);
    } catch {
      /* stare missed — still hold the roof */
    }
    await equipHand(bot, anySword(bot), 1500);
    const fightUntil = Math.min(deadline - 2500, Date.now() + 8000);
    while (Date.now() < fightUntil && (bot.health ?? 20) >= 10) {
      const live = nearestEnderman(bot, 40, true);
      if (!live?.position || standingInLava(bot, live)) break;
      stopWalking(bot);
      const aim = typeof live.position.offset === "function"
        ? live.position.offset(0, 2.5, 0)
        : new Vec3(live.position.x, live.position.y + 2.5, live.position.z);
      try {
        await bot.lookAt?.(aim, true);
      } catch {
        /* keep swinging from the cell */
      }
      try {
        await Promise.resolve(bot.attack?.(live));
      } catch {
        /* swing missed */
      }
      await sleep(450);
    }
  }

  await pickupMatching(bot, mcData, (n) => n === "ender_pearl", 6, deadline);
  const n = countName(bot, "ender_pearl");
  log?.(`[pearls] enderman roof pearls=${n}`);
  return { ok: true, phase: "pearls", message: `enderman roof pearls=${n}`, milestone: n > 0 ? "PEARL" : "ENDERMAN" };
}

export async function barterPocketStep(bot, mcData, state, log) {
  if (!inNether(bot)) return null;
  if (countName(bot, "ender_pearl") >= 12) return null;
  const piglin = nearestEntity(bot, (e) => entityName(e) === "piglin", 16);
  if (!piglin?.position) return null;
  const wornGold = [5, 6, 7, 8].some((s) => /^golden_/.test(itemName(bot?.inventory?.slots?.[s])));
  if (!wornGold) return null;
  const ingot = findCarried(bot, "gold_ingot");
  if (!ingot || countName(bot, "gold_ingot") < 1) return null;

  if (approachStandable(bot, piglin.position)) {
    await executeAction(
      bot,
      { type: "goto", x: piglin.position.x, y: piglin.position.y, z: piglin.position.z, range: 3, timeoutMs: 8000 },
      mcData
    ).catch(() => ({}));
  }
  // One ingot. A tossed stack barters once and the piglin pockets the rest.
  try {
    await bot.toss(ingot.type, null, 1);
  } catch {
    /* admire never started */
  }
  await sleep(6000);
  await pickupMatching(
    bot,
    mcData,
    (n) => BARTER_LOOT.has(n),
    8,
    Date.now() + 8000
  );
  const n = countName(bot, "ender_pearl");
  log?.(`[pearls] barter pearls=${n}`);
  return { ok: true, phase: "pearls", message: `barter pearls=${n}`, milestone: "BARTER" };
}

export async function returnToOverworld(bot, mcData, state, log) {
  const rods = countName(bot, "blaze_rod");
  const pearls = countName(bot, "ender_pearl");
  if (!pearlStockReady({ rods, pearls })) return null;
  if (!inNether(bot)) return null;

  let goal = asPos(state?.netherPortalPos);
  if (!goal) {
    // nether-guard.js is written in parallel and may not be on disk yet.
    try {
      const mod = await import("./nether-guard.js");
      if (typeof mod.loadNetherPortalPos === "function") {
        goal = asPos(await mod.loadNetherPortalPos());
      }
    } catch {
      goal = null;
    }
  }
  if (!goal) {
    const near = findNamedBlock(bot, (b) => itemName(b) === "nether_portal", 64);
    goal = near?.position ? asPos(near.position) : null;
  }

  if (goal && goalWalkable(bot, goal)) {
    await executeAction(
      bot,
      { type: "goto", x: goal.x, y: goal.y, z: goal.z, range: 2, timeoutMs: 20000 },
      mcData
    ).catch(() => ({}));
  }

  let portal = findNamedBlock(bot, (b) => itemName(b) === "nether_portal", 8);
  const hasFlint = countName(bot, "flint_and_steel") > 0;
  const hasCharge = countName(bot, "fire_charge") > 0;
  if (!portal && (hasFlint || hasCharge)) {
    const obs = findNamedBlock(bot, (b) => itemName(b) === "obsidian", 16);
    if (obs?.position) {
      await executeAction(
        bot,
        {
          type: "use_block",
          block: "obsidian",
          item: hasFlint ? "flint_and_steel" : "fire_charge",
          x: obs.position.x,
          y: obs.position.y,
          z: obs.position.z,
        },
        mcData
      ).catch(() => ({}));
      await sleep(400);
      portal = findNamedBlock(bot, (b) => itemName(b) === "nether_portal", 8);
    }
  }

  const portalPos = portal?.position ? asPos(portal.position) : null;
  if (portalPos && goalWalkable(bot, portalPos)) {
    await executeAction(
      bot,
      { type: "goto", x: portalPos.x, y: portalPos.y, z: portalPos.z, range: 0.5, timeoutMs: 8000 },
      mcData
    ).catch(() => ({}));
    const until = Date.now() + 12000;
    while (Date.now() < until && inNether(bot)) {
      await sleep(400);
    }
  }

  const stillNether = inNether(bot);
  log?.(`[pearls] ${stillNether ? "portal return pending" : "returned to overworld"}`);
  const out = {
    ok: !stillNether,
    phase: "pearls",
    message: stillNether ? "portal return pending" : "returned to overworld",
  };
  if (!stillNether) out.milestone = "OVERWORLD";
  return out;
}
