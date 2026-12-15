/** Local survival combat. Every movement and attack is a player action. */
import pkgPathfinder from "mineflayer-pathfinder";
import { equipBestWeapon, equipBestShield, pickBestFood } from "./actions.js";

const { goals } = pkgPathfinder;
const BOSS_NAMES = new Set(["ender_dragon", "wither", "warden"]);

export function isBossMobName(name) {
  const n = String(name || "")
    .toLowerCase()
    .replaceAll(" ", "_")
    .replace("minecraft:", "");
  return BOSS_NAMES.has(n);
}

export function mobName(entity) {
  return String(entity?.name || entity?.displayName || "")
    .toLowerCase()
    .replaceAll(" ", "_")
    .replace("minecraft:", "");
}

export async function equipBestBow(bot) {
  for (const name of ["bow", "crossbow"]) {
    const item = bot.inventory.items().find((i) => i.name === name);
    if (!item) continue;
    try {
      await bot.equip(item, "hand");
      return item;
    } catch {
      /* next */
    }
  }
  return null;
}

export function hasArrows(bot) {
  return bot.inventory.items().some((i) => i.name.includes("arrow"));
}

export async function bossCombatTick(bot, target, state, log = () => {}) {
  if (!bot?.entity || !target) return false;
  const name = mobName(target);
  if (!isBossMobName(name)) return false;
  state.lastBoss = name;
  state.bossTicks = (state.bossTicks || 0) + 1;
  if (name === "ender_dragon") return dragonTick(bot, target, state, log);
  if (name === "wither") return witherTick(bot, target, state, log);
  if (name === "warden") return wardenTick(bot, target, state, log);
  return false;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function tryEat(bot, state) {
  const now = Date.now();
  if (now - (state.lastEatAt || 0) < 1800) return;
  if (Number(bot.health) > 14 && Number(bot.food) > 14) return;
  const food = pickBestFood(bot);
  if (!food) return;
  try {
    state.lastEatAt = now;
    await bot.equip(food, "hand");
    await bot.consume();
    state.eats = (state.eats || 0) + 1;
    await equipBestWeapon(bot);
  } catch {
    /* ignore */
  }
}

async function swing(bot, target, state, yOff = 1) {
  const now = Date.now();
  if (now - (state.lastSwing || 0) < 480) return false;
  try {
    bot.pathfinder?.setGoal(null);
    await equipBestWeapon(bot);
    await bot.lookAt(target.position.offset(0, yOff, 0), true);
    await bot.attack(target);
    state.lastSwing = now;
    state.hits = (state.hits || 0) + 1;
    return true;
  } catch {
    return false;
  }
}

// ─── Wither ───────────────────────────────────────────────────
async function witherTick(bot, wither, state, log) {
  const now = Date.now();
  if (!state.witherSeenAt) state.witherSeenAt = now;
  const age = now - state.witherSeenAt;

  // Blue charge invuln ~10s
  if (age < 10500) {
    state.phase = "wither-wait";
    const d = wither.position.distanceTo(bot.entity.position);
    if (d < 18) {
      try {
        bot.setControlState("back", true);
        bot.setControlState("sprint", true);
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  await tryEat(bot, state);
  const dist = wither.position.distanceTo(bot.entity.position);
  state.phase = "wither-melee";

  if (dist > 4.5) {
    try {
      const dx = wither.position.x - bot.entity.position.x;
      const dz = wither.position.z - bot.entity.position.z;
      bot.entity.yaw = Math.atan2(-dx, -dz);
      bot.setControlState("forward", true);
      bot.setControlState("sprint", true);
      bot.pathfinder?.setGoal(new goals.GoalFollow(wither, 1.5), true);
    } catch {
      /* ignore */
    }
  } else {
    try {
      bot.setControlState("forward", false);
      bot.pathfinder?.setGoal(null);
    } catch {
      /* ignore */
    }
    await swing(bot, wither, state, 1.2);
    // quick shield
    try {
      await equipBestShield(bot);
      bot.activateItem(true);
      setTimeout(() => {
        try {
          bot.deactivateItem();
        } catch {
          /* ignore */
        }
      }, 200);
    } catch {
      /* ignore */
    }
  }
  return true;
}

// ─── Warden ───────────────────────────────────────────────────
// Use prebuilt 2-high poke tunnel (bench builds it). Peek → hit → retreat in tunnel.
async function wardenTick(bot, warden, state, log) {
  const now = Date.now();
  await tryEat(bot, state);
  const dist = warden.position.distanceTo(bot.entity.position);

  // Prefer tunnel mouth coords if set by bench via state.tunnelMouth
  const mouth = state.tunnelMouth; // {x,y,z} optional

  // After hit, duck back 2s
  if (state.wardenKiteUntil && now < state.wardenKiteUntil) {
    state.phase = "warden-duck";
    if (mouth) {
      try {
        bot.pathfinder?.setGoal(new goals.GoalNear(mouth.x, mouth.y, mouth.z - 3, 1));
      } catch {
        /* ignore */
      }
    } else {
      hardKite(bot, warden);
    }
    return true;
  }

  // If far, stick toward warden then fight
  if (dist > 5) {
    state.phase = "warden-close";
    try {
      bot.pathfinder?.setGoal(new goals.GoalFollow(warden, 2), true);
      bot.setControlState("sprint", true);
    } catch {
      /* ignore */
    }
    return true;
  }

  // In range: hit then mandatory retreat (sonic boom)
  state.phase = "warden-hit";
  await swing(bot, warden, state, 1.5);
  // double-tap if still close
  if (warden.position.distanceTo(bot.entity.position) < 4) {
    await sleep(500);
    await swing(bot, warden, state, 1.5);
  }
  state.wardenKiteUntil = now + 2200;
  hardKite(bot, warden);
  return true;
}

function hardKite(bot, threat) {
  try {
    bot.pathfinder?.setGoal(null);
    const dx = bot.entity.position.x - threat.position.x;
    const dz = bot.entity.position.z - threat.position.z;
    bot.entity.yaw = Math.atan2(-dx, -dz);
    bot.setControlState("forward", true);
    bot.setControlState("sprint", true);
    bot.setControlState("jump", true);
    setTimeout(() => {
      try {
        bot.setControlState("jump", false);
      } catch {
        /* ignore */
      }
    }, 180);
  } catch {
    /* ignore */
  }
}

// ─── Dragon ───────────────────────────────────────────────────
async function dragonTick(bot, dragon, state, log) {
  // Shooting through a cage or a pillar wastes ammunition. Reposition instead.
  const origin = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const clearRay = point => {
    const delta = point.minus(origin);
    return !bot.world.raycast(origin, delta.unit(), Math.max(0, delta.norm() - 0.4));
  };
  const ranged = hasArrows(bot) && bot.inventory.items().some(i => i.name === "bow");
  const snow = bot.inventory.items().find(i => i.name === "snowball");
  const crystal = findNearest(bot, e => {
    if (mobName(e) !== "end_crystal" || e.position.distanceTo(origin) < 14) return false;
    return clearRay(e.position.offset(0, 0.7, 0)) && (state.avoidUntil?.[e.id] || 0) < Date.now();
  }, ranged ? 65 : 28);
  if (crystal && (ranged || snow)) {
    const point = crystal.position.offset(0, 0.7, 0);
    const dist = point.distanceTo(origin);
    if (state.lastCrystal !== crystal.id) { state.lastCrystal = crystal.id; state.misses = 0; }
    const aim = point.offset(0, dist * dist * (ranged ? 0.0031 : 0.007) + (state.misses % 3 - 1) * 0.35, 0);
    state.phase = "crystal";
    if (ranged) {
      if (!(await shootAt(bot, aim, state))) return true;
    } else {
      await bot.equip(snow, "hand");
      await bot.lookAt(aim, true);
      bot.activateItem();
      await sleep(350);
    }
    if (++state.misses >= 4) {
      (state.avoidUntil ??= {})[crystal.id] = Date.now() + 15000;
      state.misses = 0;
      return false;
    }
    return true;
  }
  const point = dragon.position.offset(0, 1, 0);
  const distance = point.distanceTo(origin);
  if (distance < 4 && clearRay(point)) {
    state.phase = "perched";
    return swing(bot, dragon, state, 1);
  }
  if (ranged && distance <= 52 && clearRay(point)) {
    state.phase = "bow";
    const lead = dragon.velocity?.scaled(Math.min(distance / 3, 12));
    const aim = point.offset(0, 0.0031 * distance * distance, 0);
    await shootAt(bot, lead ? aim.plus(lead) : aim, state);
    return true;
  }
  state.phase = "reposition";
  return false;
}

async function shootAt(bot, point, state, minInterval = 650) {
  const now = Date.now();
  if (now - (state.lastShotAt || 0) < minInterval) return;
  if (!bot.inventory.items().some((i) => i.name === "bow" || i.name === "crossbow")) return;
  try {
    bot.pathfinder?.setGoal(null);
    await equipBestBow(bot);
    await bot.lookAt(point, true);
    bot.activateItem();
    await sleep(1050);
    bot.deactivateItem();
    state.lastShotAt = Date.now();
    state.shots = (state.shots || 0) + 1;
    return true;
  } catch {
    try {
      bot.deactivateItem();
    } catch {
      /* ignore */
    }
  }
}

function findNearest(bot, pred, maxDist) {
  let best = null;
  let bestD = Infinity;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || !pred(e)) continue;
    const d = e.position.distanceTo(bot.entity.position);
    if (d < bestD && d <= maxDist) {
      best = e;
      bestD = d;
    }
  }
  return best;
}
