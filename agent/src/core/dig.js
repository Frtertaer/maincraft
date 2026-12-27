import { Vec3 } from "vec3";
import pkgPathfinder from "mineflayer-pathfinder";
import { ORE_RE, equipBestTool, bestHarvestPick, guardHarvestTool } from "./equip.js";
import { pickStoneReserveLow, entityInWater } from "./hazards.js";

const { goals } = pkgPathfinder;

function finiteNumber(value, fallback, min = -Infinity, max = Infinity) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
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

function dropVacuumTargets(bot, origin) {
  const targets = [origin.floored().offset(0.5, 0, 0.5)];
  for (const entity of Object.values(bot.entities)) {
    if (!entity?.position || typeof entity.getDroppedItem !== "function") continue;
    try {
      if (!entity.getDroppedItem()) continue;
    } catch {
      continue;
    }
    if (entity.position.distanceTo(origin) > 7) continue;
    if (entityInWater(bot, entity)) continue;
    targets.push(entity.position.floored().offset(0.5, 0, 0.5));
    if (targets.length >= 4) break;
  }
  return targets;
}

// Ore cells that keep failing get a 120s strike-out — run 154222 looped 4
// minutes on one diamond vein: every failed retry looked identical to the
// next scan, so the same unreachable/fist-broken block won it every time.
const ORE_BLACKLIST_MS = 120000;

function oreCellKey(p) {
  return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}

// lazy expiry — a stale entry reads as clear and is dropped on the way out
export function oreBlacklisted(bot, pos) {
  const m = bot._failedOreBlocks;
  if (!m || !pos) return false;
  const k = oreCellKey(pos);
  const exp = m.get(k);
  if (exp == null) return false;
  if (Date.now() < exp) return true;
  m.delete(k);
  return false;
}

// one more failure on an ore cell; at 3 the cell is blacklisted so the next
// scan moves on to a different block instead of re-picking the dead one
export function oreStrike(bot, pos) {
  bot._oreFailCounts = bot._oreFailCounts || new Map();
  bot._failedOreBlocks = bot._failedOreBlocks || new Map();
  const k = oreCellKey(pos);
  const n = (bot._oreFailCounts.get(k) || 0) + 1;
  bot._oreFailCounts.set(k, n);
  if (n >= 3) bot._failedOreBlocks.set(k, Date.now() + ORE_BLACKLIST_MS);
  return n;
}

// canHarvest that can't kill the caller — mirrors the collect filter's
// lenient throw→true so a weird block isn't filtered out by its own check
export function canHarvestType(block, type) {
  try {
    return block.canHarvest(type);
  } catch {
    return true;
  }
}

// At half a heart a 4-block drop is fatal, and parkour onto a tree is how
// the wood gather died at y=73. Full health keeps the normal drop and jump.
// This runs on EVERY executeAction — so it must also keep the nether caps
// setupMovements installs, or the first action after spawn re-arms parkour,
// 1x1 towers and a 4-block drop on a lava-rim walker.
export function tuneFragile(bot) {
  const m = bot.pathfinder?.movements;
  if (!m) return;
  const fragile = (bot.health ?? 20) <= 6;
  const inNether = /nether/i.test(String(bot.game?.dimension || ""));
  m.maxDropDown = fragile ? 1 : inNether ? 2 : 4;
  m.allowParkour = !fragile && !inNether;
  m.allow1by1towers = !fragile && !inNether;
  if (inNether) {
    m.allowFreeMotion = false;
    m.allowSprinting = false;
    m.lavaCost = 10000;
  }
  // A lake step must lose to any land detour inside the search radius.
  // Nether prices lava the same way — 1000 re-opens the lava-sea shortcut.
  m.liquidCost = inNether ? 10000 : 1000;
}

// Live filter over a movements.scafoldingBlocks list. The pool is a list
// of item ids read at path time, so a getter can hide the pick-stone ids
// only while the reserve is actually low — alternatives still in the pool
// keep bridge/tower plans legal, and countScaffoldingItems stops billing
// heads it is no longer allowed to place. Mutations through the property
// (preferDeepslate's splice/unshift) land on the captured base when the
// gate is off and harmlessly drop on the filtered copy when it is on.
export function gateScaffoldReserve(bot, movements) {
  if (!movements || movements._reserveGated || !Array.isArray(movements.scafoldingBlocks)) return;
  const inner = movements.scafoldingBlocks.slice();
  const dropIds = new Set(
    ["cobblestone", "cobbled_deepslate", "blackstone"]
      .map((n) => bot.registry?.itemsByName?.[n]?.id)
      .filter((id) => id != null)
  );
  if (!dropIds.size) return;
  movements._reserveGated = true;
  Object.defineProperty(movements, "scafoldingBlocks", {
    configurable: true,
    enumerable: true,
    get() {
      try {
        if (pickStoneReserveLow(bot)) return inner.filter((id) => !dropIds.has(id));
      } catch {
        /* fall through to the full pool */
      }
      return inner;
    },
    set(v) {
      inner.length = 0;
      if (Array.isArray(v)) inner.push(...v);
    },
  });
}

export async function runDigAction(bot, action, deps = {}) {
  const { goto } = deps || {};
  guardHarvestTool(bot, { netherOnly: false });
        const blockName = action.block || action.name;
        const maxDistance = Number(action.maxDistance ?? 32);
        const timeoutMs = finiteNumber(action.timeoutMs, 20000, 3000, 120000);
        let block = null;
        if (action.x != null) {
          block = bot.blockAt(new Vec3(Number(action.x), Number(action.y), Number(action.z)));
        } else if (blockName) {
          block = bot.findBlock({
            matching: (b) =>
              b &&
              (b.name === blockName || b.name.includes(blockName)) &&
              (!ORE_RE.test(b.name) || !oreBlacklisted(bot, b.position)),
            maxDistance,
          });
        }
        if (!block) return { ok: false, message: `block not found: ${blockName || "coords"}` };
        // a struck-out cell stays dead for 2min — the next scan must move on
        // to fresh ore instead of re-picking the same unreachable cube
        if (ORE_RE.test(block.name) && oreBlacklisted(bot, block.position)) {
          return { ok: false, message: `ore cell blacklisted ${oreCellKey(block.position)}` };
        }
        const isOre = ORE_RE.test(block.name);
        // equip can park forever on a dropped window-transaction ack — bound
        // it; the harvest check below still gates digging with the wrong tool
        await withTimeout(equipBestTool(bot, block), 9000, "equip tool timeout").catch(() => {});
        // equipForBlock is best-effort and left the bot bare-handed on ore
        // (run 154222: the fist still broke the cube, the drop was lost) —
        // on ore, seat the best bag pick that REALLY harvests it
        if (isOre && !block.canHarvest(bot.heldItem?.type ?? null)) {
          const pick = bestHarvestPick(bot, block);
          if (pick) {
            try {
              await withTimeout(bot.equip(pick, "hand"), 6000, "equip pick timeout");
            } catch {
              /* the harvest gate below makes the final call */
            }
          }
        }
        const dist = bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5));
        if (dist > 4.2) {
          try {
            const w = await goto(bot, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 3), Math.min(timeoutMs, 15000));
            if (w?.ok === false) {
              if (isOre) oreStrike(bot, block.position);
              return { ok: false, reason: w.reason, message: `path to dig: ${w.message || w.reason}` };
            }
          } catch (err) {
            if (isOre) oreStrike(bot, block.position);
            return { ok: false, message: `path to dig: ${err.message || err}` };
          }
        }
        block = bot.blockAt(block.position);
        if (!block || block.name === "air") return { ok: false, message: "block gone" };
        // forceDig bypasses the harvest gate for life-or-death tunneling —
        // vanilla still breaks stone bare-handed (slow, no drops), and the
        // starvation-trap escapes dig exactly that kind of hole. A starving
        // bot (food<=5) forces it on every dig so shaftUp/stairwayUp also
        // crack stone by fist — the y=33 pocket's shafts all died to this
        // same gate ("cannot harvest stone with hand").
        const starving = (bot.food ?? 20) <= 5;
        // ...but that hatch is for STONE, never ore: a fist breaks the cube,
        // destroys the drop, and the cell then reads mined-out to every
        // later scan (154222's 4-min diamond loop started exactly like that)
        if (
          ORE_RE.test(block.name) &&
          (action.forceDig || (starving && bot._forceDig)) &&
          !block.canHarvest(bot.heldItem?.type ?? null)
        ) {
          return { ok: false, message: `refusing to fist-mine ${block.name} (needs a real pick)` };
        }
        if (!action.forceDig && !(starving && bot._forceDig) && !block.canHarvest(bot.heldItem?.type ?? null)) {
          return { ok: false, message: `cannot harvest ${block.name} with ${bot.heldItem?.name || "hand"}` };
        }
        const beforeType = block.type;
        try {
          // submerged digging is ~5x slower — a caller budget sized for a dry
          // dig aborts an in-progress underwater one (the flooded-basin dig
          // timeouts all came from this)
          // bare-handed escape digs crack deepslate ~4x slower than a pick —
          // give forceDig (or pickless) digs the stretched budget too
          const noPick = !bot.inventory.items().some((i) => i.name.includes("pickaxe"));
          const digBudget =
            bot.entity.isInWater || action.forceDig || (starving && bot._forceDig) || noPick
              ? Math.min(timeoutMs * 5, 120000)
              : timeoutMs;
          await withTimeout(bot.dig(block), digBudget, `dig ${block.name} timeout`);
        } catch (err) {
          // a timed-out dig leaves mineflayer's blockUpdate listener hanging —
          // stopDigging cancels the abandoned dig and removes it
          try {
            bot.stopDigging();
          } catch {
            /* no dig in flight */
          }
          try {
            bot.pathfinder.setGoal(null);
            bot.clearControlStates();
          } catch {
            /* ignore */
          }
          if (isOre) oreStrike(bot, block.position);
          return { ok: false, message: err.message || String(err) };
        }
        const after = bot.blockAt(block.position);
        if (after?.type === beforeType) {
          if (isOre) oreStrike(bot, block.position);
          return { ok: false, message: `${block.name} was not broken` };
        }
        if (!action.noVacuum) {
          for (const target of dropVacuumTargets(bot, block.position)) {
            try {
              await goto(bot, new goals.GoalNear(target.x, target.y, target.z, 1), 5000);
            } catch {
              /* drop unreachable; leave it */
            }
          }
        }
        return { ok: true, message: `dug ${block.name}` };
}
