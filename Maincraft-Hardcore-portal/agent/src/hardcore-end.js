/**
 * End controller. Pathfinding walks on confirmed ground only; the two
 * exceptions (carving a staircase and bridging) are single player actions.
 * Neither a pathfinder callback nor a missing dragon constitutes a win.
 */
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { bossCombatTick, mobName } from "./boss-combat.js";
import { air, center, eyes, floor, mine, visible } from "./hardcore-primitives.js";

const { GoalBlock } = pathfinder.goals;
const result = (message, ok = true) => ({ ok, message });
const solidItem = /^(?:end_stone|cobblestone|cobbled_deepslate|dirt|netherrack|stone|blackstone|andesite|diorite|granite|[a-z_]+_planks)$/;
const dist = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);
const radius = p => Math.hypot(p.x, p.z);
const under = p => p.offset(0, -1, 0);
const here = bot => bot.entity.position.floored();
const clear = (bot, p) => air(bot.blockAt(p)) && air(bot.blockAt(p.offset(0, 1, 0)));
const standing = (bot, p) => floor(bot.blockAt(under(p))) && clear(bot, p);
const active = bot => /^(?:minecraft:)?the_end$/.test(bot.game?.dimension) &&
  bot.entity?.position && bot.isAlive !== false && bot.health > 0;
const observed = (bot, target) => {
  const from = eyes(bot), delta = target.minus(from);
  return delta.norm() < 0.1 || !bot.world.raycast(from, delta.unit(), delta.norm() - 0.05);
};

function dangers(bot) {
  const zones = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e.isValid === false) continue;
    const name = mobName(e);
    if (name !== "area_effect_cloud" && name !== "dragon_fireball") continue;
    if (e.position.distanceTo(bot.entity.position) > 24 ||
        !observed(bot, e.position.offset(0, 0.2, 0))) continue;
    // Cloud radius changes during its lifetime. Read the client's registry
    // instead of assuming a fixed metadata index across protocol versions.
    const index = bot.registry?.entitiesByName?.[name]?.metadataKeys?.indexOf("radius");
    const r = Number(e.metadata?.[index]);
    zones.push({ p: e.position, r: name === "dragon_fireball" ? 9 :
      (Number.isFinite(r) && r > 0 ? Math.min(9, r + 2) : 6) });
  }
  return zones;
}
const margin = (p, zones) => Math.min(12, ...zones.map(z => p.distanceTo(z.p) - z.r));

function stop(bot, end) {
  if (bot.pathfinder.goal) bot.pathfinder.setGoal(null);
  end.job = null;
}

function init(bot) {
  const pf = bot.pathfinder;
  if (pf.goal) pf.setGoal(null);
  bot.clearControlStates();
  const end = { zones: [], blocked: new Map(), turn: 1 };
  // Do not change the survival guard's shared Overworld movement profile.
  const walk = Object.create(pf.movements);
  Object.assign(walk, { canDig: false, scafoldingBlocks: [], allowParkour: false,
    allow1by1towers: false, allowFreeMotion: false, allowSprinting: false,
    infiniteLiquidDropdownDistance: false, maxDropDown: 2,
    exclusionAreasStep: [...(walk.exclusionAreasStep || []), b => {
      if (!b?.position || b.name === "end_gateway" ||
          (b.name === "end_portal" && !end.exit?.equals(b.position))) return 100;
      const d = margin(b.position, end.zones);
      return d >= 0 ? 0 : d < end.startMargin - 0.5 ? 100 : 8;
    }] });
  pf.setMovements(walk);
  return end;
}

function walk(bot, end, target, reason) {
  const goal = new GoalBlock(target.x, target.y, target.z);
  end.job = { target, goal, reason, until: Date.now() + 4800 };
  bot.pathfinder.setGoal(goal);
  return result(reason + " " + target);
}

function travelling(bot, end) {
  const job = end.job;
  if (!job) return false;
  if (job.goal.isEnd(here(bot)) && bot.entity.onGround !== false) stop(bot, end);
  else if (bot.pathfinder.goal !== job.goal || Date.now() > job.until ||
      margin(job.target, end.zones) < Math.min(0, end.startMargin) ||
      !floor(bot.blockAt(under(job.target)))) {
    end.blocked.set(job.target.toString(), Date.now() + 6000);
    end.turn *= -1;
    stop(bot, end);
  }
  return !!end.job;
}

// Pick a local, loaded waypoint. Never aim at an airborne entity's own block.
function waypoint(bot, end, target, reason, escape = false) {
  const p = here(bot);
  let best, score = Infinity;
  for (const [k, until] of end.blocked) if (until <= Date.now()) end.blocked.delete(k);
  for (const n of [7, 4, 2, 1]) for (let i = 0; i < (n < 4 ? 8 : 16); i++) {
    const a = i * Math.PI / (n < 4 ? 4 : 8);
    const col = p.offset(Math.round(n * Math.cos(a)), 0, Math.round(n * Math.sin(a)));
    for (const y of [0, 1, -1, 2, -2, 3, -3]) {
      const q = col.offset(0, y, 0);
      if (end.blocked.has(q.toString()) || !standing(bot, q)) continue;
      const safety = margin(q, end.zones);
      if (escape ? safety <= end.startMargin : safety < 0) continue;
      if (!observed(bot, center(q))) continue;
      const cost = dist(q, target) + Math.abs(y) * 0.35 - (escape ? 3 * safety : 0);
      if (cost < score) { best = q; score = cost; }
      break;
    }
  }
  if (!best) return result("End: no safe visible " + reason + " waypoint", false);
  return walk(bot, end, best, reason);
}

// Only move towards an exposed side face while sneaking, and back away on
// rejection. Do not rely on an inventory decrement to confirm the bridge.
async function bridge(bot, p, dir, end) {
  const q = p.plus(dir), ref = bot.blockAt(under(p));
  const item = bot.inventory.items().find(i => solidItem.test(i.name) && i.count > 0);
  if (!item || !floor(ref) || !air(bot.blockAt(under(q))) || !clear(bot, q))
    return result("End: gap needs blocks and loaded clearance", false);
  const anchor = p.offset(0.5, 0, 0.5);
  const along = () => bot.entity.position.minus(anchor).dot(dir);
  const safe = () => active(bot) && bot.health >= 14 && bot.entity.onGround &&
    floor(bot.blockAt(under(p))) && margin(bot.entity.position, dangers(bot)) >= 0;
  if (!safe()) return result("End: not safe to bridge", false);
  await bot.equip(item, "hand");
  if (!safe()) return result("End: crossing interrupted", false);
  bot.clearControlStates();
  bot.setControlState("sneak", true);
  try {
    await bot.lookAt(q.offset(0.5, -1, 0.5), true);
    for (let i = 0; i < 22 && safe() && along() < 0.57; i++) {
      bot.setControlState("forward", true);
      await bot.waitForTicks(1);
    }
    bot.setControlState("forward", false);
    const face = center(ref.position).plus(dir.scaled(0.5));
    if (!safe()) return result("End: edge crossing interrupted", false);
    await bot.lookAt(face, true);
    await bot.waitForTicks(1);
    const delta = face.minus(eyes(bot));
    const hit = bot.world.raycast(eyes(bot), delta.unit(), delta.norm() + 0.05);
    const expectedFace = dir.x < 0 ? 4 : dir.x > 0 ? 5 : dir.z < 0 ? 2 : 3;
    if (!safe() || along() < 0.54 || along() > 0.81 || !hit?.position?.equals(ref.position) ||
        hit.face !== expectedFace || hit.intersect.distanceTo(face) > 0.05 ||
        !air(bot.blockAt(under(q))) || !clear(bot, q))
      return result("End: no exposed bridge face", false);
    await bot.placeBlock(ref, dir);
    const live = bot.blockAt(under(q));
    const ok = floor(live) && live.name === item.name;
    if (ok) end.lastBridge = q;
    return result(ok ? "End: confirmed bridge block" : "End: unconfirmed bridge block", ok);
  } finally {
    bot.setControlState("forward", false);
    if (active(bot) && bot.entity.onGround && along() > 0.25 && floor(bot.blockAt(under(p)))) {
      await bot.lookAt(under(anchor), true);
      try {
        for (let i = 0; i < 15 && active(bot) && bot.entity.onGround && along() > 0.18; i++) {
          bot.setControlState("forward", true);
          await bot.waitForTicks(1);
        }
      } finally { bot.setControlState("forward", false); }
    }
    if (active(bot) && floor(bot.blockAt(under(here(bot))))) bot.setControlState("sneak", false);
  }
}

async function approach(bot, data, end) {
  const p = here(bot);
  // The main island and exit fountain centre are a game rule, not a seed.
  const dir = Math.abs(p.x) >= Math.abs(p.z) ?
    new Vec3(-Math.sign(p.x), 0, 0) : new Vec3(0, 0, -Math.sign(p.z));
  const q = p.plus(dir);
  for (const dy of [0, 1, -1]) {
    const step = q.offset(0, dy, 0);
    if (standing(bot, step) && (dy !== 1 || air(bot.blockAt(p.offset(0, 2, 0)))) &&
        (dy !== -1 || air(bot.blockAt(q.offset(0, 1, 0)))) && margin(step, end.zones) >= 0)
      return walk(bot, end, step, "End: island approach");
  }
  if (clear(bot, q) && air(bot.blockAt(under(q))) && margin(q, end.zones) >= 0)
    return bridge(bot, p, dir, end);
  // A platform can be embedded in the island. Open the next stair only;
  // never dig below the player or remove the next step's supporting block.
  if (floor(bot.blockAt(q))) {
    for (const b of [p.offset(0, 2, 0), q.offset(0, 1, 0), q.offset(0, 2, 0)]) {
      const block = bot.blockAt(b);
      if (block?.name === "end_stone" && visible(bot, block)) return mine(bot, data, block);
    }
  }
  return result("End: blocked or unloaded approach", false);
}

function exitPortal(bot, data, end) {
  const feet = here(bot);
  const valid = p => {
    const b = bot.blockAt(p);
    return b?.name === "end_portal" && bot.blockAt(under(p))?.name === "bedrock" &&
      air(bot.blockAt(p.offset(0, 1, 0))) && margin(p, end.zones) >= 0 &&
      (p.equals(feet) || observed(bot, center(p)));
  };
  if (valid(feet)) {
    stop(bot, end);
    return result("End: on exit portal, waiting for credits packet");
  }
  if (end.exit && !valid(end.exit)) { stop(bot, end); end.exit = null; }
  if (travelling(bot, end)) return result(end.job.reason);
  const id = data.blocksByName.end_portal.id;
  const portal = bot.findBlocks({ matching: id, maxDistance: 14, count: 32 })
    .find(p => (end.blocked.get(p.toString()) || 0) <= Date.now() && valid(p));
  if (portal) {
    end.exit = portal;
    return walk(bot, end, portal, "End: verified exit portal");
  }
  end.exit = null;
  if (radius(feet) <= 3) return result("End: waiting for exit portal");
  return waypoint(bot, end, new Vec3(0, feet.y, 0), "End: locate fountain");
}

export async function phaseDragon(bot, mcData, state, log = () => {}) {
  if (!active(bot) || state.proof?.invalid || state.proof?.deaths > 0)
    return result("End: inactive or invalid run", false);
  const end = state.end ??= init(bot);
  const p = here(bot), origin = new Vec3(0, p.y, 0);
  end.zones = dangers(bot);
  end.startMargin = margin(p, end.zones);
  if (end.startMargin < 0) {
    if (end.job?.reason !== "End: evade breath") stop(bot, end);
    if (travelling(bot, end)) return result(end.job.reason);
    return waypoint(bot, end, origin, "End: evade breath", true);
  }
  // When the dragon is already dead, take the safe exit even if the food
  // supply is exhausted and passive regeneration is no longer possible.
  if (state.proof?.killAdvancement === true) {
    if (!end.killed) { end.killed = true; stop(bot, end); log("End: kill advancement received"); }
    return exitPortal(bot, mcData, end);
  }
  if (bot.health < 14 || (end.recovering && bot.health < 17)) {
    end.recovering = true;
    stop(bot, end);
    return result("End: pause for survival guard and regeneration");
  }
  end.recovering = false;
  if (travelling(bot, end)) return result(end.job.reason);
  if (!bot.entity.onGround || !floor(bot.blockAt(under(p)))) return result("End: waiting for footing", false);
  if (!end.landed) {
    const support = bot.blockAt(under(p));
    if (end.lastBridge?.equals(p) ||
        (support.name !== "end_stone" && support.name !== "bedrock" && radius(p) > 60))
      return approach(bot, mcData, end);
    // Keep carving if the platform was inside a hill and the stairs have a roof.
    if (radius(p) > 45 && !air(bot.blockAt(p.offset(0, 2, 0)))) return approach(bot, mcData, end);
    end.landed = true;
  }
  if (radius(p) > 45) return waypoint(bot, end, origin, "End: reach arena");
  const dragon = Object.values(bot.entities || {}).find(e => e?.position && e.isValid !== false &&
    mobName(e) === "ender_dragon" && observed(bot, e.position.offset(0, 1, 0)));
  const boss = state.boss ??= {};
  if (dragon && await bossCombatTick(bot, dragon, boss, log))
    return result("End: " + boss.phase);
  // Reposition around the arena for a different sight line. If ammunition is
  // exhausted, approach the fountain for a perch, never chase a flying body.
  const items = bot.inventory.items();
  const ranged = items.some(i => i.name === "snowball") ||
    (items.some(i => i.name === "bow") && items.some(i => i.name.includes("arrow")));
  const r = ranged ? 25 : 3;
  const a = Math.atan2(p.z, p.x) + end.turn * (ranged ? 0.5 : 1.4);
  const target = new Vec3(r * Math.cos(a), p.y, r * Math.sin(a));
  return waypoint(bot, end, target, dragon ? "End: reposition" : "End: reacquire dragon");
}
