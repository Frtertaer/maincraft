/**
 * Deterministic survival progression toward "beat Minecraft".
 * No /give gear. Uses Mineflayer skills; Opus can advise but skills drive the path.
 */
import pkgPathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { executeAction, equipBestWeapon } from "./actions.js";
import { bossCombatTick, isBossMobName, mobName } from "./boss-combat.js";
import { phaseFromItems, itemsToMap, ledgerRecord, ledgerLoad, readiness, armorPoints, intersectRays, perpendicularPoint, sitesLoad, sitesAdd, sweepTarget, strategyLoad, deathClusters, fortressKind, netherBiomeSteer, frameNeedsEye, blazeIntent, pearlIntent, endKitCrafts } from "./insurance.js";

const { goals } = pkgPathfinder;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PHASES = [
  "wood",
  "stone",
  "iron",
  "food_armor",
  "diamond",
  "portal",
  "nether",
  "blaze",
  "pearls",
  "eyes",
  "stronghold",
  "end",
  "dragon",
  "clear",
];

// While a container window is open the server sends slot updates to that
// window — bot.inventory (window 0) silently drifts (crafts look like they
// produce nothing, items appear missing). The open window's inventory
// range is the fresh view; prefer it for counting.
export function inventoryItems(bot) {
  const win = bot.currentWindow;
  if (
    win &&
    win !== bot.inventory &&
    typeof win.inventoryStart === "number" &&
    win.inventoryStart < (win.slots?.length || 0)
  ) {
    return win.slots.slice(win.inventoryStart).filter(Boolean);
  }
  return bot.inventory.items();
}

export function countItem(bot, pred) {
  let n = 0;
  for (const it of inventoryItems(bot)) {
    if (typeof pred === "string") {
      if (it.name === pred || it.name.includes(pred)) n += it.count;
    } else if (pred(it)) n += it.count;
  }
  return n;
}

export function hasAny(bot, names) {
  return names.some((n) => countItem(bot, n) > 0);
}

export function detectPhase(bot) {
  const dim = String(bot.game?.dimension || "");
  const inEnd = /end/i.test(dim);
  const dragon = inEnd && Object.values(bot.entities || {}).some((e) => /dragon/i.test(mobName(e)));
  // Exit fountain only. The stronghold portal is a different dimension, so a
  // loaded end_portal block while we are in the_end means the dragon is dead.
  const exitPortal = inEnd && !!bot.findBlock?.({ matching: (b) => b?.name === "end_portal", maxDistance: 128 });
  return phaseFromItems(itemsToMap(bot.inventory.items()), dim, dragon, { exitPortal });
}

// Wear every armor piece carried — crafted plates used to sit in the pocket
// (and drop on death) without ever counting toward defense.
export async function equipAllArmor(bot) {
  const slot = { helmet: "head", chestplate: "torso", leggings: "legs", boots: "feet" };
  const tier = { leather: 1, golden: 2, chainmail: 3, iron: 4, diamond: 5, netherite: 6 };
  const worn = (s) => bot.inventory.slots[{ head: 5, torso: 6, legs: 7, feet: 8 }[s]];
  for (const [kind, dest] of Object.entries(slot)) {
    const cands = bot.inventory.items().filter((i) => i.name.endsWith(`_${kind}`) && tier[i.name.split("_")[0]]);
    if (!cands.length) continue;
    cands.sort((x, y) => tier[y.name.split("_")[0]] - tier[x.name.split("_")[0]]);
    const cur = worn(dest);
    if (cur && tier[cur.name.split("_")[0]] >= tier[cands[0].name.split("_")[0]]) continue;
    try {
      await pt(bot.equip(cands[0], dest), 6000, "equip armor");
    } catch { /* next tick */ }
  }
}

// Armor before depth: chest(8) → legs(7) → helmet(5) → boots(4), keeping
// `reserve` ingots for the bucket/flint the portal edge needs.
export async function craftSpareArmor(bot, mcData, reserve = 3) {
  const order = [["iron_chestplate", 8], ["iron_leggings", 7], ["iron_helmet", 5], ["iron_boots", 4]];
  const wornOrHeld = (n) => hasAny(bot, [n]) || [5, 6, 7, 8].some((i) => bot.inventory.slots[i]?.name === n);
  let made = 0;
  for (const [name, cost] of order) {
    if (wornOrHeld(name)) continue;
    if (countItem(bot, "iron_ingot") < cost + reserve) break;
    await ensureTable(bot, mcData).catch(() => {});
    const r = await ensureCraft(bot, mcData, name, 1).catch(() => ({ ok: false }));
    if (r?.ok) made += 1;
  }
  if (made) await equipAllArmor(bot);
  return made;
}

/**
 * Run one progression step. Returns { ok, phase, message, milestone? }
 */
export async function progressionStep(bot, mcData, state, log = () => {}) {
  if (!bot?.entity) return { ok: false, phase: "?", message: "no entity" };
  const phase = detectPhase(bot);
  state.phase = phase;
  state.steps = (state.steps || 0) + 1;

  // passive edge-scan: record whatever the scout can already see (surface
  // lava, ravines, exposed ore, village blocks, ruined-portal obsidian) so
  // later nodes route to found coords instead of re-discovering. Self-throttled
  edgeScan(bot, state);

  // Always tick boss if present
  const boss = Object.values(bot.entities).find((e) => e && e !== bot.entity && isBossMobName(mobName(e)));
  if (boss) {
    state.allowStickTp = false; // fair clear: no op stick
    await bossCombatTick(bot, boss, state.boss || (state.boss = { allowStickTp: false }), log);
    return { ok: true, phase, message: `boss fight ${mobName(boss)}` };
  }

  try {
    // drowning first — nothing else matters while the air bar empties:
    // progression steps keep running (strip spins, flee paths) as the bot
    // stands underwater. Swim for air before any phase logic. Deep water
    // = under-feet is water too (can't stand) — 1-deep wading is normal
    // travel. The head-only check missed the real trap: treading at the
    // surface with no ledge — head in air, feet swimming, nowhere to land.
    {
      const feetP = bot.entity.position.floored();
      const headW = bot.blockAt(feetP.offset(0, 1, 0));
      const underW = bot.blockAt(feetP.offset(0, -1, 0));
      const wetCell = (b) => /water|bubble_column|kelp|seagrass/.test(String(b?.name || ""));
      if (!bot.entity.vehicle && (wetCell(headW) || wetCell(underW))) {
        const wasDeep = bot.entity.position.y < 48;
        const sw = await surfaceForAir(bot, mcData, log, state);
        // head above water but still treading an open lake = the next wander
        // step just steers around the water until a drowned arrives. Route to
        // a dry shore cell while the air is full — the drowned@(-18,62,31)
        // kill came from exactly this resurface-then-wander cycle
        if (sw.ok) {
          // every next goal step (wood prereq, food hunt) re-entered the same
          // lake: "surfaced for air" alternated 8x in 30s and the old cycle
          // ended in a drowning. Third surfacing inside 2min = a water region —
          // spend a real swim budget for shore and mark the basin
          const nowW = Date.now();
          state.wetSurf = (state.wetSurf || []).filter((t) => nowW - t < 120000);
          state.wetSurf.push(nowW);
          const f2 = bot.entity.position.floored();
          if (state.wetSurf.length >= 3) {
            state.wetSurf = [];
            state.floodZone = { x: f2.x, z: f2.z, r: 60 };
            log?.("[water] repeated surfacing — swimming for real shore, basin marked");
            const landed = await swimToLand(bot, mcData, log, 45000, state).catch(() => false);
            if (landed) return { ok: true, phase, message: "water region — swam to land" };
          } else if (wetCell(bot.blockAt(f2.offset(0, -1, 0)))) {
            await swimToLand(bot, mcData, log, 10000, state).catch(() => {});
          }
        }
        if (sw.ok && wasDeep) {
          // a flooded aquifer just refills the same column — hop laterally so
          // the next descend digs dry ground
          const p = bot.entity.position.floored();
          const dirs = [
            [24, 0],
            [-24, 0],
            [0, 24],
            [0, -24],
          ];
          const [wx, wz] = dirs[Math.floor(Math.random() * dirs.length)];
          await executeAction(
            bot,
            { type: "goto", x: p.x + wx, y: p.y, z: p.z + wz, range: 3, timeoutMs: 12000 },
            mcData
          ).catch(() => {});
        }
        if (!sw.ok) {
          state.submergedFails = (state.submergedFails || 0) + 1;
          // one failed column probe already says "open water, not a flooded
          // shaft" — three probes spent ~4min treading before swimming for
          // land, and drowned mobs farm that whole window
          if (state.submergedFails >= 1) {
            // repeated surface failures = a flooded REGION, not a column:
            // swim hard for land and mark the basin so descends and
            // relocations stop probing columns into it
            const fz = bot.entity.position.floored();
            state.floodZone = { x: fz.x, z: fz.z, r: 60 };
            const landed = await swimToLand(bot, mcData, log, 20000, state).catch(() => false);
            if (landed && bot.entity.position.y > 48) {
              state.submergedFails = 0;
              return { ok: true, phase, message: "flood basin — swam to land" };
            }
            // "Land" at y=31 was still the flooded cave. A zombie finished
            // the bot there. Dig up toward daylight instead of another lap.
            if (bot.entity.position.y < 50) {
              await stairwayUp(bot, mcData, 12, log).catch(() => {});
              return {
                ok: true,
                phase,
                message: `leaving cave water y=${Math.floor(bot.entity.position.y)}`,
              };
            }
          }
        } else {
          state.submergedFails = 0;
        }
        return { ok: true, phase, message: sw.ok ? "surfaced for air" : "still submerged" };
      }
    }
    if ((bot.health ?? 20) < 12 && (bot.food ?? 20) < 18) {
      const hasFood = bot.inventory.items().some((i) => EDIBLE_FOOD.test(i.name) || SAFE_RAW.test(i.name));
      if (hasFood) {
        await ensureFed(bot, mcData, log, state).catch(() => {});
        return { ok: true, phase, message: `healing hp=${Math.round(bot.health)} food=${bot.food}` };
      }
    }
    // A stone stair at food 3 is the starve-while-mining death. Eat or hunt
    // before the next dig; the iron descent already banks food, stone did not.
    // A miss must not lock the step: with no chicken in range this returned
    // "eat first food=6" every 2s and the iron roam never started.
    if ((bot.food ?? 20) <= 6) {
      const missAge = Date.now() - (state?._eatMissAt || 0);
      const desperate = (bot.food ?? 20) <= 4;
      const yNow = bot.entity?.position.y ?? 0;
      // On the surface, two steps hunt and the third chops. Both in one
      // step blew the time budget and the pillar never found a chicken.
      const surfaceStarve = desperate && yNow >= 60;
      if (surfaceStarve && state) state._starveSteps = (state._starveSteps || 0) + 1;
      const gatherTurn = surfaceStarve && !!state && state._starveSteps % 3 === 0;
      if (gatherTurn) {
        if (state) state._eatMissAt = Date.now();
        log?.(`[food] surface starve (food=${bot.food}) — gathering wood`);
      } else if (desperate || missAge > 20000) {
        const before = bot.food ?? 0;
        await ensureFed(bot, mcData, log, state).catch(() => {});
        const after = bot.food ?? 0;
        if (after > before || after > 6) {
          if (state) state._eatMissAt = 0;
          return { ok: true, phase, message: `eat first food=${after}` };
        }
        if (state) state._eatMissAt = Date.now();
        // Food can fall from 6 to 2 during the hunt. The flag was sampled
        // before that, so iron started a second hunt and the step hit 100s.
        if (desperate || after <= 4) {
          const yAfter = bot.entity?.position.y ?? 0;
          if (after <= 4 && yAfter >= 60 && state) {
            state._starveSteps = (state._starveSteps || 0) + 1;
            if (state._starveSteps % 3 === 0) {
              log?.(`[food] surface starve (food=${after}) — gathering wood`);
            } else {
              return { ok: true, phase, message: `eat first food=${after}` };
            }
          } else {
            return { ok: true, phase, message: `eat first food=${after}` };
          }
        } else {
          log?.(`[food] nothing in reach (food=${after}) — phase continues`);
        }
      }
    }
    // Wood is the universal prerequisite for the surface toolchain — a
    // leftover pick can push detectPhase past wood with zero logs in
    // inventory, and then nothing craftable is ever reachable.
    if (["stone", "iron", "diamond", "food_armor"].includes(phase)) {
      const logs = countItem(bot, CRAFTABLE_LOG);
      const planks = countItem(bot, (i) => i.name.includes("planks"));
      const sticks = countItem(bot, "stick");
      // A pick already mines cobble. Holding the phase for 4 logs sent this
      // run into a cave (shot by a skeleton at y=45) instead of the surface stone.
      const woodOk = hasPickaxe(bot) && (sticks >= 2 || logs + planks >= 1);
      if (!woodOk && logs + planks < 4) {
        const y0 = bot.entity.position.y;
        const rr = await punchNearbyLogs(bot, mcData, 4, state);
        if (bot.entity && y0 - bot.entity.position.y > 8) {
          await stairwayUp(bot, mcData, 16, log).catch(() => {});
          return { ok: true, phase, message: "wood prereq: climbed out of cave" };
        }
        if (!rr.ok) {
          // tree visible but unreachable (cliff/lava spawn) — walk toward the
          // nearest log so the next attempt searches a different space.
          // Never toward one inside the death ring — that pull is how the
          // bot re-walks into the camp that killed it
          const cz = campZonesFor(bot, state);
          const t = bot.findBlock({
            matching: (b) => {
              const bp = b?.position ?? b;
              return b && WOOD_SRC.test(b.name) && bp && bp.y > bot.entity.position.y - 6 && !posInCamp(bp, cz);
            },
            maxDistance: 48,
          });
          if (t) {
            await executeAction(
              bot,
              { type: "goto", x: t.position.x, y: t.position.y, z: t.position.z, range: 6, timeoutMs: 15000 },
              mcData
            ).catch(() => {});
          } else {
            // nothing visible either — walk to a remembered productive log
            // site (dead cells/camp zones skipped). Underground the path
            // never reaches a surface site, so ascend to daylight first.
            const p0 = bot.entity.position.floored();
            const underground = (() => {
              try {
                return (bot.blockAt(p0)?.skyLight ?? 15) < 4;
              } catch {
                return false;
              }
            })();
            if (underground) {
              // the pathfinder can't leave a sealed cave — staircase up
              // through rock until sky, then walk the log sites
              await stairwayUp(bot, mcData, 14, log);
            }
            // every remembered site filtered out (flood basin, death ring) =
            // the bot stood in a treeless field forever; walk to new ground
            const went = await gotoLogSite(bot, mcData, state, bot.entity.position.floored());
            if (!went) await wander(bot, mcData, 56).catch(() => {});
          }
        }
        return {
          ok: rr.ok,
          phase,
          message: rr.ok ? "wood prereq" : `wood prereq: ${rr.message || "no logs"}`,
        };
      }
    }
    switch (phase) {
      case "wood":
        return await phaseWood(bot, mcData, state, log);
      case "stone":
        return await phaseStone(bot, mcData, state, log);
      case "iron":
        return await phaseIron(bot, mcData, state, log);
      case "food_armor":
      case "diamond":
        return await phaseDiamond(bot, mcData, state, log);
      case "portal":
        return await phasePortal(bot, mcData, state, log);
      case "nether":
      case "blaze":
        return await phaseNetherBlaze(bot, mcData, state, log);
      case "pearls":
        return await phasePearls(bot, mcData, state, log);
      case "eyes":
        return await phaseEyes(bot, mcData, state, log);
      case "stronghold":
        return await phaseStronghold(bot, mcData, state, log);
      case "end":
      case "dragon":
        return await phaseDragon(bot, mcData, state, log);
      case "clear":
        return await phaseExitPortal(bot, mcData, state, log);
      default:
        return { ok: false, phase, message: `unknown phase ${phase}` };
    }
  } catch (err) {
    log?.(`[progression] ${phase} crash: ${err?.stack || err}`);
    return { ok: false, phase, message: err?.message || String(err) };
  }
}

// stripped logs can't be crafted into planks in vanilla — they must not
// count as craft material (they still count as solid blocks for pillaring)
const CRAFTABLE_LOG = (i) =>
  (i.name.endsWith("_log") || i.name.endsWith("_stem") || i.name.endsWith("_wood")) &&
  !i.name.startsWith("stripped_");

// Punchable wood sources in the world: logs + stems + all-bark variants +
// bamboo. On 1.21 a `_log|_stem` matcher is a blind edge — bamboo, `*_wood`
// and `*_hyphae` all craft to planks, so a bamboo jungle scanned as "no
// trees" and starved the whole bootstrap (this seed's nearest cover IS
// jungle). Bamboo plants give bamboo → bamboo_block → planks.
const WOOD_SRC = /(_log|_stem|_wood|_hyphae)$|^bamboo$|^bamboo_block$/;
// a forest/canopy read — wood sources plus leaf cover (bamboo jungle too)
const TREE = /(_log|_stem|_wood|_hyphae|leaves)$|^bamboo$|^bamboo_block$/;

function plankNameFromLog(logName) {
  const n = String(logName || "");
  if (n.includes("spruce")) return "spruce_planks";
  if (n.includes("birch")) return "birch_planks";
  if (n.includes("jungle")) return "jungle_planks";
  if (n.includes("acacia")) return "acacia_planks";
  if (n.includes("dark_oak")) return "dark_oak_planks";
  if (n.includes("mangrove")) return "mangrove_planks";
  if (n.includes("cherry")) return "cherry_planks";
  if (n.includes("pale_oak")) return "pale_oak_planks";
  return "oak_planks";
}

function hasPickaxe(bot) {
  return bot.inventory.items().some((i) => /_pickaxe$/.test(i.name) || i.name.includes("pickaxe"));
}

// a wooden pickaxe (59 uses) dies a few levels into a real descent and
// underground there's no way to remake it without a table+logs — the bot
// ends stranded mid-shaft with fists against stone (the y=58 stall). Only a
// stone-tier+ pick (132+ uses) survives a staircase to iron, OR a carried
// recraft kit (crafting_table + cobble + stick-source) that can lay a table
// and rebuild one on the spot when the held pick breaks.
function hasDurablePick(bot) {
  return bot.inventory.items().some((i) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name));
}
function canRecraftPickHere(bot) {
  const items = bot.inventory.items();
  const table = items.some((i) => i.name === "crafting_table");
  const cobble = items.some((i) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name) && i.count >= 3);
  const stickSource =
    items.some((i) => i.name === "stick" && i.count >= 2) ||
    items.some((i) => /_planks$/.test(i.name) && i.count >= 2) ||
    items.some((i) => WOOD_SRC.test(i.name));
  return table && cobble && stickSource;
}

// best pickaxe the inventory supports: stone when the cobble-family is
// around, wooden otherwise. Without one every stone column reads undiggable
// and the whole burrow/descend machinery stalls — recraft on the spot.
async function ensurePickaxe(bot, mcData) {
  const held = bot.inventory.items().find((i) => /_pickaxe$/.test(i.name) || i.name.includes("pickaxe"));
  const hasStone = bot.inventory.items().some((i) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name) && i.count >= 3);
  // a failed recraft retries the whole plank/stick/table chain — each pass
  // runs several world findBlock scans (solid CPU work). Callers in dig and
  // burrow loops invoke this every iteration, so a naked underground bot
  // burned minutes of near-uninterrupted scan time — enough sync starvation
  // to stall keepalives and get the client timed out of the server. Cool
  // down failed attempts so the scans run at most once per ~20s
  if (bot._pickFailAt && Date.now() - bot._pickFailAt < 20000) {
    // a synchronous return would let the caller's loop spin in pure
    // microtasks — the same starvation with cheaper iterations. Suspend on a
    // real timer so the event loop keeps keepalives and ticks flowing
    await sleep(800);
    return held
      ? { ok: true, message: "pickaxe held" }
      : { ok: false, message: "pickaxe recraft cooling down" };
  }
  // a wood/gold pickaxe underground is a dead tool — stone and every ore
  // refuse it, and short-circuiting on "a pickaxe exists" left the bot
  // unable to dig any burrow or shaft while holding cobble for a stone
  // one. Upgrade instead of returning early
  if (held && (!/^(wooden|golden)_pickaxe$/.test(held.name) || !hasStone))
    return { ok: true, message: "pickaxe held" };
  // a pickaxe head costs 3 planks and the 2 sticks cost 2 more — topping up
  // to 3 first leaves 1 plank after the stick craft (missing materials).
  // A stone head uses cobble, so an upgrade skips the head's 3 planks
  const needSticks = countItem(bot, "stick") < 2;
  // the whole ladder is planks: head 3 + sticks 2 + a fresh table 4 when
  // none is near. Counting only planks lies when logs are gone (the naked
  // respawn at 4 planks: sticks eat 2 -> pickaxe and table both impossible
  // forever) — forage a log first when total wood can't cover the chain.
  // Sealed pockets can't forage, so they skip straight to the craft attempt
  const needTable =
    countItem(bot, "crafting_table") < 1 &&
    !bot.findBlock?.({ matching: (b) => b?.name === "crafting_table", maxDistance: 8 });
  const plankNeed = (held ? 0 : 3) + (needSticks ? 2 : 0) + (needTable ? 4 : 0);
  const wood = countItem(bot, (i) => i.name.includes("planks")) + countItem(bot, CRAFTABLE_LOG) * 4;
  if (!bot._inShelter && wood < plankNeed) await punchNearbyLogs(bot, mcData, 3).catch(() => null);
  if (plankNeed > 0) await ensurePlanks(bot, mcData, Math.max(needSticks ? 5 : 3, plankNeed));
  if (needSticks) await ensureCraft(bot, mcData, "stick", 4).catch(() => null);
  // the 2x2 stick craft hits the stale-inventory "missing ingredient" class
  // (8 oak planks held, both attempts failed, no pickaxe for the night):
  // let the server resend slots and try once more before giving up
  if (needSticks && countItem(bot, "stick") < 2) {
    await sleep(1500);
    await ensureCraft(bot, mcData, "stick", 4).catch(() => null);
  }
  if (hasStone) {
    const r = await ensureCraft(bot, mcData, "stone_pickaxe", 1).catch((e) => ({ ok: false, message: String(e?.message || e) }));
    if (r.ok) {
      bot._pickFailAt = 0;
      return r;
    }
    bot._pickFailAt = Date.now();
  }
  if (held) return { ok: true, message: "pickaxe held" };
  const r = await ensureCraft(bot, mcData, "wooden_pickaxe", 1).catch((e) => ({ ok: false, message: String(e?.message || e) }));
  if (!r?.ok) bot._pickFailAt = Date.now();
  else bot._pickFailAt = 0;
  return r;
}

// mineflayer calls that wait on server acks (equip/placeBlock) can hang
// forever when the ack packet is lost — race every such call against a timer
function pt(promise, timeoutMs, what, onTimeout = null) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        try {
          onTimeout?.();
        } catch {
          /* cleanup best-effort */
        }
        reject(new Error(`${what} timeout`));
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function findHostile(bot, range) {
  return Object.values(bot.entities || {}).find((e) => {
    if (!e?.position || e === bot.entity) return false;
    const n = String(e.name || e.displayName || "").toLowerCase();
    const hostile =
      e.kind === "Hostile mobs" && e.name !== "enderman" ||
      /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n);
    return hostile && e.position.distanceTo(bot.entity.position) < range;
  });
}

// Potential-field escape heading: every hostile within 40m pushes an
// away-vector weighted by closeness, so the sprint curves around the whole
// pack — sprinting directly away from the NEAREST hostile aims you into
// the second-nearest (the skeleton that killed on a pillar exit while the
// flee bore off the zombie)
function fleeYaw(bot) {
  const p = bot.entity.position;
  let ax = 0;
  let az = 0;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity) continue;
    const n = String(e.name || e.displayName || "").toLowerCase();
    const hostile =
      (e.kind === "Hostile mobs" && e.name !== "enderman") ||
      /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n);
    if (!hostile) continue;
    const dx = p.x - e.position.x;
    const dz = p.z - e.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 40 || d < 0.001) continue;
    const w = (40 - d) / d;
    ax += (dx / d) * w;
    az += (dz / d) * w;
  }
  if (!ax && !az) return bot.entity.yaw;
  return Math.atan2(-ax, -az);
}

const HAND_DIGGABLE =
  /^(dirt|coarse_dirt|rooted_dirt|dirt_path|grass_block|farmland|podzol|mycelium|sand|red_sand|gravel|clay|mud|muddy_mangrove_roots|snow|snow_block|soul_soil|soul_sand|moss_block|pale_moss_block|.*_log|.*_planks|.*_leaves)$/;

// terrain the bot can actually break with what it carries — mineflayer's
// b.diggable doesn't account for harvestTools, so check by name class: a
// small set is always hand-breakable, everything else needs a pickaxe
function diggableBlock(bot, b) {
  if (!b || /air|lava|water|magma_block|bedrock|cave_air|void_air/.test(b.name)) return false;
  if (HAND_DIGGABLE.test(b.name)) return true;
  return bot.inventory.items().some((i) => /pickaxe/.test(i.name)) && isDiggableStone(b.name);
}

async function ensureCraft(bot, mcData, item, count = 1) {
  const r = await executeAction(bot, { type: "craft", item, count }, mcData);
  // a 3x3 craft only fails on "no table in world" — the caller usually
  // carries a crafting_table in the bag. Place one through ensureTable
  // (walks to an existing table or hangs one on any solid face, sealed
  // pockets included) and retry the craft once
  if (!r.ok && /need crafting_table in world/i.test(String(r.message || "")) && item !== "crafting_table") {
    const t = await ensureTable(bot, mcData).catch(() => ({ ok: false }));
    if (t.ok) return executeAction(bot, { type: "craft", item, count }, mcData);
    return { ok: false, message: `${r.message} (place table: ${t.message || "failed"})` };
  }
  return r;
}

// Torch supply: coal|charcoal + sticks → 4 torches per coal. Crafts only the
// deficit toward `want`; sticks are cut from planks when short. The whole
// spawn-proofing plan (home, pockets, mine shafts) hangs on keeping a torch
// stock — a lit cell can never spawn a mob.
async function ensureTorches(bot, mcData, want = 8) {
  const have = countItem(bot, (i) => i.name === "torch");
  if (have >= want) return { ok: true, have };
  if (countItem(bot, (i) => i.name === "coal" || i.name === "charcoal") < 1) {
    return { ok: false, have, message: "no coal" };
  }
  if (countItem(bot, (i) => i.name === "stick") < 1) {
    await ensureSticks(bot, mcData, 4).catch(() => {});
  }
  const sticks = countItem(bot, (i) => i.name === "stick");
  if (sticks < 1) return { ok: false, have, message: "no sticks" };
  const fuel = countItem(bot, (i) => i.name === "coal" || i.name === "charcoal");
  const target = Math.min(Math.max(4, want - have + 4), fuel * 4, sticks * 4, 16);
  const cr = await ensureCraft(bot, mcData, "torch", target).catch(() => ({ ok: false }));
  return { ok: cr.ok !== false, have: countItem(bot, (i) => i.name === "torch"), message: cr.message };
}

// Opportunistic coal: a vein within reach while a pickaxe exists is free
// fuel AND torch stock — dig the nearest `n` cells on the way past instead
// of walking by. Skipped entirely without a pickaxe (bare hands get no drop).
async function snagCoal(bot, mcData, n = 2, maxDist = 14) {
  if (!bot.inventory.items().some((i) => /pickaxe/.test(i.name))) return 0;
  let got = 0;
  for (let i = 0; i < n; i++) {
    const ore = bot.findBlock({
      matching: (b) => b && /^(coal_ore|deepslate_coal_ore)$/.test(b.name || ""),
      maxDistance: maxDist,
    });
    if (!ore) break;
    const dg = await executeAction(
      bot,
      { type: "dig", x: ore.position.x, y: ore.position.y, z: ore.position.z, timeoutMs: 15000 },
      mcData
    ).catch(() => ({ ok: false }));
    if (!dg.ok) break;
    got++;
  }
  return got;
}

// Spawn-proof an area: torch the darkest floor cells around the bot. A cell
// counts as dark when its combined light <8 (vanilla needs light>0 to block
// spawns; 8 leaves margin for torch falloff). Only cells a top-face place
// can reach get lit; the caller picks when (idle moments: sealed pocket,
// home fortification, shaft landings).
async function lightArea(bot, mcData, log, radius = 6, maxTorches = 4) {
  if (!bot.inventory.items().some((i) => i.name === "torch")) return 0;
  const me = bot.entity.position.floored();
  const isAirN = (b) => !b || /^(air|cave_air|void_air)$/.test(b.name);
  const cand = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        const cell = bot.blockAt(me.offset(dx, dy, dz));
        if (!cell || cell.name !== "air") continue;
        if ((cell.light ?? 0) >= 8 || (cell.skyLight ?? 0) >= 8) continue;
        const floor = bot.blockAt(me.offset(dx, dy - 1, dz));
        if (isAirN(floor) || /lava|water|magma|fire|torch|lantern/.test(floor.name)) continue;
        const head = bot.blockAt(me.offset(dx, dy + 1, dz));
        if (head && head.name !== "air") continue;
        cand.push({
          x: me.x + dx,
          y: me.y + dy,
          z: me.z + dz,
          l: Math.max(cell.light ?? 0, cell.skyLight ?? 0),
        });
      }
    }
  }
  cand.sort((a, b) => a.l - b.l);
  let lit = 0;
  for (const c of cand) {
    if (lit >= maxTorches) break;
    if (!bot.inventory.items().some((i) => i.name === "torch")) break;
    const p = await executeAction(
      bot,
      { type: "place", item: "torch", x: c.x, y: c.y, z: c.z, face: "top", timeoutMs: 8000 },
      mcData
    ).catch(() => ({ ok: false }));
    if (p.ok) lit++;
  }
  if (lit) log?.(`[light] placed ${lit} torch(es) — area spawn-proofed`);
  return lit;
}

async function ensureSticks(bot, mcData, min = 4) {
  if (countItem(bot, "stick") >= min) return { ok: true, message: "have sticks" };
  if (countItem(bot, (i) => i.name.includes("planks")) < 2) {
    const pl = await ensurePlanks(bot, mcData, 4);
    if (!pl.ok && countItem(bot, (i) => i.name.includes("planks")) < 2) {
      return { ok: false, message: pl.message || "need planks for sticks" };
    }
  }
  const cr = await ensureCraft(bot, mcData, "stick", Math.max(4, min));
  if (!cr.ok && countItem(bot, "stick") < 2) return { ok: false, message: `sticks: ${cr.message}` };
  return { ok: true, message: "sticks ready" };
}

async function ensurePlanks(bot, mcData, min = 8) {
  if (countItem(bot, (i) => i.name.includes("planks")) >= min) return { ok: true };
  const logItem = bot.inventory.items().find((i) => CRAFTABLE_LOG(i));
  if (!logItem) return { ok: false, message: "no logs for planks" };
  const plank = plankNameFromLog(logItem.name);
  // 1 log → 4 planks; craft enough
  const need = Math.max(1, Math.ceil((min - countItem(bot, (i) => i.name.includes("planks"))) / 4));
  return ensureCraft(bot, mcData, plank, Math.min(need * 4, 32));
}

// pick the table back up — a speedrun carries its station; leaving it
// behind means every later 3x3 craft hunts a stale unreachable table
async function pullTable(bot, mcData) {
  const t = bot.findBlock({ matching: (b) => b?.name === "crafting_table", maxDistance: 6 });
  if (!t) return;
  try {
    await executeAction(
      bot,
      { type: "dig", x: t.position.x, y: t.position.y, z: t.position.z, timeoutMs: 8000 },
      mcData
    );
    // dig leaves the table as a drop — walk onto the cell to vacuum it, or it
    // despawns and the next stop re-crafts a new table (the litter the
    // stream showed: dig without collect is exactly how tables multiply)
    await executeAction(
      bot,
      { type: "goto", x: t.position.x, y: t.position.y, z: t.position.z, range: 1.5, timeoutMs: 5000 },
      mcData
    ).catch(() => {});
  } catch {
    /* keep it for the next craft */
  }
}

// ── stash: a chest with spare progression gear ────────────────────────────
// Deaths wipe inventory but not the world — surplus beyond a survival keep-
// set goes into a chest; after a death the bot walks back and withdraws it.
const STASH_KEEP_COUNT = [
  [/_pickaxe$/, 1],
  [/_sword$/, 1],
  [/_axe$/, 1],
  [/_shovel$/, 1],
  [/^(crafting_table|furnace|chest|shield|torch|bucket|water_bucket|compass)$/, 1],
  // Dragon kit stays in the pocket. Unlisted names are fully stashed, which
  // used to bank every eye, the bow, and the flint-and-steel before the
  // stronghold and the fight.
  [/^ender_eye$/, 16],
  [/^(bow|crossbow|flint_and_steel)$/, 1],
  [/_bed$/, 6],
  [/^arrow$/, 64],
  [/^(gold_ingot|raw_gold)$/, 16],
  [/^gold_nugget$/, 64],
  [/^(stick|bone|string|feather|flint)$/, 16],
  [WOOD_SRC, 8],
  [/_planks$/, 8],
  [/^(cobblestone|cobbled_deepslate|dirt|sand|gravel|netherrack|blackstone)$/, 24],
  [/^(raw_iron|iron_ingot|raw_gold|gold_ingot|coal|charcoal|raw_copper|copper_ingot)$/, 4],
  // Progression items must stay in hand at their craft batch — a keep of 1
  // buried every diamond/obsidian/pearl/rod in the chest, so countItem could
  // never reach the craft gates (diamond<5, obsidian<10, eyes) and the run
  // could never advance past iron no matter how much it had banked
  [/^diamond$/, 5],
  [/^(emerald|lapis_lazuli|redstone|quartz)$/, 8],
  [/^obsidian$/, 14],
  [/^ender_pearl$/, 16],
  [/^(blaze_rod|blaze_powder)$/, 16],
  [/^(bread|cooked_beef|cooked_porkchop|cooked_chicken|cooked_mutton|cooked_cod|cooked_salmon|baked_potato|golden_carrot)$/, 6],
];

function stashKeepCount(name) {
  for (const [re, n] of STASH_KEEP_COUNT) if (re.test(name)) return n;
  return 0; // unlisted junk → fully storable
}

// stash chests outlive the process (the world persists) — keep their
// positions on disk so a restart/respawn can still find them
const STASH_FILE = path.resolve(__dirname, "../../logs/stash.json");

export function stashLoadFile(bot) {
  try {
    const a = JSON.parse(fs.readFileSync(STASH_FILE, "utf8"));
    const all = Array.isArray(a) ? a.filter((p) => p && Number.isFinite(p.x)) : [];
    // entries are tagged with the world-spawn they were recorded under —
    // a world swap keeps the file but moves every coordinate meaning, so
    // foreign-spawn entries get dropped instead of walked-to-nowhere
    const sp = bot?.spawnPoint;
    if (!sp || !all.some((p) => p.sx != null)) return all;
    return all.filter((p) => p.sx == null || Math.hypot(p.sx - sp.x, p.sz - sp.z) < 32);
  } catch {
    return [];
  }
}

// lit portal positions outlive the process — a death or restart must reuse
// the standing portal instead of re-mining 10 obsidian for a new frame
const PORTAL_SITE_FILE = path.resolve(__dirname, "../../logs/portal-sites.json");

export function portalSitesLoadFile(bot) {
  try {
    const a = JSON.parse(fs.readFileSync(PORTAL_SITE_FILE, "utf8"));
    const all = Array.isArray(a) ? a.filter((p) => p && Number.isFinite(p.x)) : [];
    const sp = bot?.spawnPoint;
    if (!sp || !all.some((p) => p.sx != null)) return all;
    return all.filter((p) => p.sx == null || Math.hypot(p.sx - sp.x, p.sz - sp.z) < 32);
  } catch {
    return [];
  }
}

function portalSiteRecord(pos, bot) {
  try {
    const list = portalSitesLoadFile(bot);
    if (list.some((p) => Math.hypot(p.x - pos.x, p.z - pos.z) < 16)) return;
    const sp = bot?.spawnPoint;
    const dim = String(bot?.game?.dimension || "");
    list.push({ x: pos.x, y: pos.y, z: pos.z, ...(dim ? { dim } : {}), ...(sp ? { sx: Math.round(sp.x), sz: Math.round(sp.z) } : {}) });
    fs.mkdirSync(path.dirname(PORTAL_SITE_FILE), { recursive: true });
    fs.writeFileSync(PORTAL_SITE_FILE, JSON.stringify(list.slice(-8)));
  } catch {
    /* non-fatal */
  }
}

// last death spot — the dropped kit despawns ~5min after the chunk unloads,
// so the record is deliberately short-lived; spawn-tagged like the rest
const CORPSE_FILE = path.resolve(__dirname, "../../logs/corpse.json");

export function corpseLoadFile(bot) {
  try {
    const p = JSON.parse(fs.readFileSync(CORPSE_FILE, "utf8"));
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.t)) return null;
    if (Date.now() - p.t >= 240000) return null;
    const sp = bot?.spawnPoint;
    if (sp && p.sx != null && Math.hypot(p.sx - sp.x, p.sz - sp.z) >= 32) return null;
    return p;
  } catch {
    return null;
  }
}

export function corpseSaveFile(bot, corpse) {
  try {
    if (!corpse) {
      fs.rmSync(CORPSE_FILE, { force: true });
      return;
    }
    const sp = bot?.spawnPoint;
    const rec = { ...corpse, ...(sp ? { sx: Math.round(sp.x), sz: Math.round(sp.z) } : {}) };
    fs.mkdirSync(path.dirname(CORPSE_FILE), { recursive: true });
    fs.writeFileSync(CORPSE_FILE, JSON.stringify(rec));
  } catch {
    /* non-fatal */
  }
}

// remembered productive log grounds — persisted like stash sites so a
// process restart keeps the compass instead of re-blind-wandering
const LOG_SITE_FILE = path.resolve(__dirname, "../../logs/log-sites.json");
// beds this bot placed+claimed: the "steal a placed bed" scan (72m) used to
// dig the bot's own spawn anchor once it roamed >12m away, and the next
// death respawned at the camped world spawn
const MY_BEDS_FILE = path.resolve(__dirname, "../../logs/my-beds.json");
function myBeds() {
  try {
    const a = JSON.parse(fs.readFileSync(MY_BEDS_FILE, "utf8"));
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}
export function myBedRecord(pos) {
  try {
    const a = myBeds().filter((b) => Math.hypot(b.x - pos.x, b.z - pos.z) > 2 || Math.abs(b.y - pos.y) > 2);
    a.push({ x: pos.x, y: pos.y, z: pos.z, t: Date.now() });
    fs.writeFileSync(MY_BEDS_FILE, JSON.stringify(a.slice(-12)));
  } catch {
    /* best effort */
  }
}
export function isMyBed(pos) {
  return myBeds().some((b) => Math.abs(b.x - pos.x) <= 1 && Math.abs(b.y - pos.y) <= 1 && Math.abs(b.z - pos.z) <= 1);
}

export function logSitesLoadFile(bot) {
  try {
    const a = JSON.parse(fs.readFileSync(LOG_SITE_FILE, "utf8"));
    const all = Array.isArray(a) ? a.filter((p) => p && Number.isFinite(p.x)) : [];
    const sp = bot?.spawnPoint;
    if (!sp || !all.some((p) => p.sx != null)) return all;
    return all.filter((p) => p.sx == null || Math.hypot(p.sx - sp.x, p.sz - sp.z) < 32);
  } catch {
    return [];
  }
}

function logSiteRecord(pos, bot, state) {
  try {
    state.logSites = state.logSites || [];
    if (state.logSites.some((s) => Math.hypot(s.x - pos.x, s.z - pos.z) < 24)) return;
    state.logSites.push({ x: pos.x, y: pos.y, z: pos.z });
    if (state.logSites.length > 8) state.logSites.shift();
    const list = logSitesLoadFile(bot);
    if (!list.some((p) => Math.hypot(p.x - pos.x, p.z - pos.z) < 24)) {
      const sp = bot?.spawnPoint;
      list.push({ x: pos.x, y: pos.y, z: pos.z, ...(sp ? { sx: Math.round(sp.x), sz: Math.round(sp.z) } : {}) });
      fs.mkdirSync(path.dirname(LOG_SITE_FILE), { recursive: true });
      fs.writeFileSync(LOG_SITE_FILE, JSON.stringify(list.slice(-16)));
    }
  } catch {
    /* non-fatal */
  }
}

// remembered death spots + the mob camp they cluster around — persisted
// like log sites so a process restart keeps steering clear of the kill
// ring instead of wandering back into it
const DEATH_ZONE_FILE = path.resolve(__dirname, "../../logs/death-zones.json");
const DEATH_ZONE_FRESH_MS = 30 * 60 * 1000;

export function deathZonesLoadFile(bot) {
  try {
    const o = JSON.parse(fs.readFileSync(DEATH_ZONE_FILE, "utf8"));
    const sp = bot?.spawnPoint;
    const same = (p) => !sp || p.sx == null || Math.hypot(p.sx - sp.x, p.sz - sp.z) < 32;
    const live = (p) => same(p) && Date.now() - p.t < DEATH_ZONE_FRESH_MS;
    const pts = Array.isArray(o?.pts) ? o.pts.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.t) && live(p)) : [];
    const camp = o?.camp && Number.isFinite(o.camp.x) && Number.isFinite(o.camp.t) && live(o.camp) ? o.camp : null;
    return { pts, camp };
  } catch {
    return { pts: [], camp: null };
  }
}

// merged camp ring: in-memory death points + camp + the persisted set —
// every gather/pull target inside it is a re-death trap, so navigation and
// collection reject them uniformly instead of re-walking the kill ring
export function campZonesFor(bot, state) {
  const dzFile = deathZonesLoadFile(bot) || { pts: [], camp: null };
  return [
    ...(state?._deathPts || []),
    state?.campZone,
    ...(dzFile.pts || []),
    dzFile.camp,
  ].filter((c) => c && Number.isFinite(c.x) && Number.isFinite(c.z));
}

// bed-anchor hazard: the short-lived camp ring plus every persistent
// multi-death cluster from the strategy ledger
export function bedHazardZones(bot, state) {
  let cl = [];
  try {
    cl = deathClusters(strategyLoad(bot).deaths);
  } catch {
    /* ledger optional */
  }
  return [...campZonesFor(bot, state), ...cl];
}

export function posInCamp(pos, zones, r = 120) {
  return zones.some((c) => Math.hypot(c.x - pos.x, c.z - pos.z) < r);
}

// === Scout — chunk-biome map (strategy-doc edge layer) ===
// The scout reads chunk BIOMES, not blocks: a forest/jungle biome is visible
// from the chunk edge even when no trunk is in view, so "wood is that way" is
// known ~100m before a single log renders. A `_log|_stem` block scan alone is
// a blind edge — a bamboo jungle (plank source is the bamboo itself) reads as
// "no trees". Probes sit ~96-128m out, inside loaded-chunk range (~±128).

let _biomeById = null;
export function biomeNameAt(bot, x, y, z) {
  try {
    const reg = bot?.registry?.biomes;
    if (!reg) return null;
    if (!_biomeById) {
      _biomeById = {};
      for (const [k, v] of Object.entries(reg)) {
        if (v && v.id != null) _biomeById[v.id] = v.name || k;
        else if (typeof v === "number") _biomeById[v] = k;
      }
    }
    for (const yy of [y, 64, 80, 48]) {
      const blk = bot.blockAt(new Vec3(x, yy, z));
      const bid = blk?.biome?.id ?? blk?.biome;
      if (bid != null && _biomeById[bid]) return _biomeById[bid];
      if (blk?.biome?.name) return blk.biome.name;
    }
  } catch {}
  return null;
}

// biome → what the strategy graph can pull from it
export function biomeKind(name) {
  const n = String(name || "").toLowerCase();
  if (!n) return "unknown";
  if (/forest|jungle|taiga|grove|swamp|wooded|birch|bamboo|cherry|mangrove|old_growth|dark|savanna/.test(n)) return "trees";
  if (/plains|meadow|sunflower/.test(n)) return "village"; // villages + sparse oaks
  if (/desert|badlands|mesa/.test(n)) return "village";   // villages + badlands gold — no wood
  if (/ocean|beach|river|shore|deep_/.test(n)) return "water";
  if (/ice|frozen|snowy(?!_taiga)|peaks?|stony|gravelly|dripstone|deep_dark|basalt|nether|end|void|mushroom/.test(n)) return "barren";
  return "unknown";
}

// ring probe: sample the biome 8 ways at ~96m and ~128m, classify each sector,
// and fold into one direction vector toward the nearest sector of `kind`.
// Records each observation in state.biomeMap (32m-sector → kind) so repeated
// scouts build a coverage map and a dead sector stops getting re-probed.
export function scoutBiomes(bot, state, kind = "trees") {
  const p = bot.entity.position.floored();
  state.biomeMap = state.biomeMap || {};
  const sector = (x, z) => `${Math.round(x / 32)},${Math.round(z / 32)}`;
  const bearings = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    bearings.push([Math.cos(a), Math.sin(a)]);
  }
  let vx = 0,
    vz = 0,
    found = false;
  for (const [bx, bz] of bearings) {
    for (const r of [96, 128]) {
      const x = p.x + bx * r;
      const z = p.z + bz * r;
      const biome = biomeNameAt(bot, x, p.y, z);
      const k = biomeKind(biome);
      state.biomeMap[sector(x, z)] = { kind: k, biome: biome || null, t: Date.now() };
      if (k === kind) {
        const w = r === 96 ? 1.4 : 1.0; // nearer sector weighs more
        vx += bx * w;
        vz += bz * w;
        found = true;
      } else if (k !== "unknown") {
        // known-barren sector pushes the vector away a touch
        vx -= bx * 0.3;
        vz -= bz * 0.3;
      }
    }
  }
  if (!found) return null;
  const n = Math.hypot(vx, vz) || 1;
  return [vx / n, vz / n];
}

// === Edge memory — strategy-graph's "remember what the scout found" ===
// Every structure the bot physically sees is recorded with coords so a later
// node routes to it instead of re-discovering: village (food/beds/iron),
// lavaPool (obsidian without mining to -54), ravine/cave (iron descent),
// ore (exposed veins), portal (ruined — free obsidian frame). Coordinates of
// found things are legal memory; hardcoded "east 470m" is not — the record
// only exists because something was actually seen.
const SITE_KINDS = ["village", "lava", "cave", "ore", "portal", "ship", "stronghold", "fortress", "bastion", "ruin"];
export function siteRecord(bot, state, kind, pos, meta = null) {
  if (!state || !pos || !Number.isFinite(pos.x)) return;
  state.sites = state.sites || {};
  const list = (state.sites[kind] = state.sites[kind] || []);
  if (list.some((s) => Math.hypot(s.x - pos.x, s.z - pos.z) < 24)) return;
  list.push({ x: Math.round(pos.x), y: Math.round(pos.y ?? 64), z: Math.round(pos.z), t: Date.now(), ...(meta ? { m: meta } : {}) });
  if (list.length > 16) list.shift();
}
export function nearestSite(bot, state, kind, maxD = 1e9, minD = 0) {
  const p = bot.entity.position;
  return (state?.sites?.[kind] || [])
    .map((s) => ({ s, d: Math.hypot(s.x - p.x, s.z - p.z) }))
    .filter((e) => e.d >= minD && e.d <= maxD)
    .sort((a, b) => a.d - b.d)[0]?.s || null;
}
// passive scan — every few steps the bot records what's already rendered:
// surface lava (portal edge), open ravines/caves (iron edge), exposed ore,
// village blocks, ruined-portal crying obsidian. Cheap: findBlocks on loaded
// chunks only.
export function edgeScan(bot, state) {
  try {
    const p = bot.entity.position.floored();
    if (state._edgeScanAt && Date.now() - state._edgeScanAt < 12000) return;
    state._edgeScanAt = Date.now();
    const scan = (re, kind, maxD = 48) => {
      try {
        const hits = bot.findBlocks?.({ matching: (b) => b && re.test(b.name || ""), maxDistance: maxD, count: 3 }) || [];
        for (const pos of hits.slice(0, 3)) siteRecord(bot, state, kind, pos);
      } catch {}
    };
    scan(/^lava$|^flowing_lava$/, "lava", 48);
    scan(/crying_obsidian|gilded_blackstone|^gold_block$/, "portal", 48);
    scan(/^(iron_ore|deepslate_iron_ore|gold_ore|deepslate_gold_ore|coal_ore|deepslate_coal_ore)$/, "ore", 40);
    scan(/^hay_block$|^composter$|^bell$|^lectern$|_table$/, "village", 96);
  } catch {}
}

// unit vector toward the nearest remembered productive anchor — a log site,
// the home burrow, or a stash chest — that sits outside every kill ring.
// Used to steer escapes and treks toward ground that actually feeds, not
// just "away from the mob". Returns null when nothing qualifies.
export function fertileDir(bot, state) {
  const p = bot.entity.position;
  const anchors = [];
  if (state?.home) anchors.push(state.home);
  for (const s of state?.logSites || []) anchors.push(s);
  if (state?.stash) anchors.push(state.stash);
  for (const s of stashLoadFile(bot) || []) anchors.push(s);
  const dead = state?.deadLogCells || {};
  const cellKey = (x, z) => `${Math.round(x / 32)},${Math.round(z / 32)}`;
  const near = anchors
    .filter((a) => a && Number.isFinite(a.x))
    .map((a) => ({ a, d: Math.hypot(a.x - p.x, a.z - p.z) }))
    .filter(
      (e) =>
        e.d > 40 &&
        !dead[cellKey(e.a.x, e.a.z)] &&
        !(state?.campZone && Math.hypot(e.a.x - state.campZone.x, e.a.z - state.campZone.z) < 150) &&
        !(
          state?.deadZone &&
          Date.now() < state.deadZone.until &&
          Math.hypot(e.a.x - state.deadZone.x, e.a.z - state.deadZone.z) < state.deadZone.r
        )
    )
    .sort((a, b) => a.d - b.d)[0]?.a;
  if (!near) return null;
  const n = Math.hypot(near.x - p.x, near.z - p.z) || 1;
  return [(near.x - p.x) / n, (near.z - p.z) / n];
}

export function deathZonesSaveFile(bot, pts, camp) {
  try {
    const sp = bot?.spawnPoint;
    const tag = sp ? { sx: Math.round(sp.x), sz: Math.round(sp.z) } : {};
    fs.mkdirSync(path.dirname(DEATH_ZONE_FILE), { recursive: true });
    fs.writeFileSync(DEATH_ZONE_FILE, JSON.stringify({
      pts: (pts || []).slice(-24).map((p) => ({
        x: Math.round(p.x),
        y: Number.isFinite(p.y) ? Math.round(p.y) : undefined,
        z: Math.round(p.z),
        t: p.t,
        ...tag,
      })),
      ...(camp ? { camp: { x: Math.round(camp.x), z: Math.round(camp.z), t: camp.t || Date.now(), ...tag } } : {}),
    }));
  } catch {
    /* non-fatal */
  }
}

// the home room: a restart forgets the pocket but the bed claim and the
// floor chest stay in the world — persist it so a reconnect keeps the
// respawn fast-path
const HOME_FILE = path.resolve(__dirname, "../../logs/home.json");

export function homeLoadFile() {
  try {
    const h = JSON.parse(fs.readFileSync(HOME_FILE, "utf8"));
    return h && Number.isFinite(h.x) ? h : null;
  } catch {
    return null;
  }
}

export function homeSaveFile(h) {
  try {
    fs.mkdirSync(path.dirname(HOME_FILE), { recursive: true });
    fs.writeFileSync(HOME_FILE, JSON.stringify(h));
  } catch {
    /* non-fatal */
  }
}

// a stash that opened empty is dead weight: starving raids re-walked the
// same chest 50m+ twice in 6min because nothing retires the point
function stashRemove(pos, bot) {
  try {
    const list = stashLoadFile(bot).filter(
      (p) => !(Math.abs(p.x - pos.x) < 2 && Math.abs(p.z - pos.z) < 2)
    );
    fs.mkdirSync(path.dirname(STASH_FILE), { recursive: true });
    fs.writeFileSync(STASH_FILE, JSON.stringify(list.slice(-40)));
  } catch {
    /* non-fatal */
  }
}

function stashRecord(pos, bot) {
  try {
    const list = stashLoadFile(bot);
    if (!list.some((p) => Math.abs(p.x - pos.x) < 2 && Math.abs(p.y - pos.y) < 2 && Math.abs(p.z - pos.z) < 2)) {
      const sp = bot?.spawnPoint;
      list.push({ x: pos.x, y: pos.y, z: pos.z, t: Date.now(), ...(sp ? { sx: Math.round(sp.x), sz: Math.round(sp.z) } : {}) });
      fs.mkdirSync(path.dirname(STASH_FILE), { recursive: true });
      fs.writeFileSync(STASH_FILE, JSON.stringify(list.slice(-40)));
    }
  } catch {
    /* non-fatal */
  }
}

async function stashFindOrPlaceChest(bot, mcData, state) {
  // recorded stash position first — verify it still holds a chest
  if (state?.stash) {
    const b = bot.blockAt(new Vec3(state.stash.x, state.stash.y, state.stash.z));
    if (b && b.name === "chest") {
      // a loaded-but-distant chest made every deposit an "open chest timeout"
      // (openChest never walks). Walk in when close, else bank another time
      const d = b.position.distanceTo(bot.entity.position);
      if (d <= 4.5) return b;
      if (d > 48) return null;
      await executeAction(
        bot,
        { type: "goto", x: b.position.x, y: b.position.y, z: b.position.z, range: 2, timeoutMs: 20000 },
        mcData
      ).catch(() => {});
      return b.position.distanceTo(bot.entity.position) <= 4.5 ? b : null;
    }
    state.stash = null; // chest is gone — forget and re-place below
  }
  // a chest from an earlier run near enough to inspect (blockAt needs loaded chunks)
  const feet0 = bot.entity.position.floored();
  for (const p of stashLoadFile(bot)) {
    const d = Math.hypot(p.x - feet0.x, p.z - feet0.z);
    if (d > 24) continue;
    const b = bot.blockAt(new Vec3(p.x, p.y, p.z));
    if (b?.name === "chest") {
      if (state) state.stash = b.position;
      return b;
    }
  }
  const near = bot.findBlock?.({ matching: (b) => b?.name === "chest", maxDistance: 8 });
  if (near) {
    if (state) state.stash = near.position.floored();
    stashRecord(near.position.floored(), bot);
    return near;
  }
  if (countItem(bot, "chest") < 1) {
    await ensurePlanks(bot, mcData, 8);
    // a chest needs a full ring of 8 — ensurePlanks reports ok for a partial
    // convert, so trust the real count or ensureCraft throws missing-ingredient
    if (countItem(bot, (i) => i.name.includes("planks")) < 8) return null;
    const cr = await ensureCraft(bot, mcData, "chest", 1);
    if (!cr.ok) return null;
  }
  // place adjacent on a solid support, like the table does
  const feet = bot.entity.position.floored();
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const support = bot.blockAt(feet.offset(dx, -1, dz));
    const cell = bot.blockAt(feet.offset(dx, 0, dz));
    if (!support || support.name === "air" || !cell || !/air|snow|grass$/.test(cell.name)) continue;
    const r = await executeAction(
      bot,
      { type: "place", item: "chest", x: cell.position.x, y: cell.position.y, z: cell.position.z, face: "top", timeoutMs: 8000 },
      mcData
    );
    if (r.ok) {
      await sleep(200);
      const b = bot.blockAt(cell.position);
      if (b?.name === "chest") {
        if (state) state.stash = b.position;
        stashRecord(b.position, bot);
        return b;
      }
    }
  }
  return null;
}

const STASH_FOOD = /^(bread|cooked_beef|cooked_porkchop|cooked_chicken|cooked_mutton|cooked_cod|cooked_salmon|baked_potato|golden_carrot)$/;

export async function stashDeposit(bot, mcData, log, state) {
  try {
    // bed materials are not surplus while no bed is claimed anywhere — a
    // stashed bed item never reaches the pocket. But on a kill field the
    // wool→bed chain almost never completes in one life: hand-held wool dies
    // with the bot, so a 2-fleece run loses the whole hunt to the corpse.
    // Bank the wool below the 3-stack bed craft instead — stashRecover brings
    // it back on respawn, so partial fleece accumulates across lives until a
    // 3rd sheep + planks lands the bed claim that frees the respawn for good.
    // Once ≥3 wool is held it stays in hand for the imminent craft.
    // a claim 250m back is no bed for tonight: the sheep run hunts fleece
    // for a local one while this banked it — 3 wool in, 3 wool out, no bed
    const hm = state?.home;
    const bp = bot.entity?.position;
    const bedless = !hm?.claimed || (bp && Number.isFinite(hm.x) && Math.hypot(hm.x - bp.x, hm.z - bp.z) > 120);
    const woolHeld = bedless ? countItem(bot, (i) => /(?:^|_)wool$/.test(i.name)) : 0;
    // keep counts are per item NAME, not per stack: tools never stack, so a
    // per-slot `count > keep` test never banked a spare pickaxe — the second
    // stone_pickaxe died in the bag with the first one
    const keptBy = {};
    const giveOf = (i) => {
      const k = stashKeepCount(i.name);
      const have = keptBy[i.name] || 0;
      const keepHere = Math.max(0, Math.min(i.count, k - have));
      keptBy[i.name] = have + keepHere;
      return i.count - keepHere;
    };
    const surplus = [];
    for (const i of bot.inventory.items()) {
      if (bedless && /_bed$/.test(i.name) && !/bedrock/.test(i.name)) continue;
      if (bedless && /(?:^|_)wool$/.test(i.name) && woolHeld >= 3) continue;
      const give = giveOf(i);
      if (give > 0) surplus.push({ item: i, give });
    }
    // one-time "restart kit" per world: planks+sticks+table+food in the chest
    // is enough to re-craft the whole wood toolkit standing at the chest —
    // a death then costs a walk home, not a naked forest trek with fists
    const items = bot.inventory.items();
    const countOf = (re) => items.filter((i) => re.test(i.name)).reduce((n, i) => n + i.count, 0);
    const kitDue =
      state &&
      !state.stashKitDone &&
      countOf(/_planks$/) + countOf(WOOD_SRC) * 4 >= 16 &&
      countOf(/^stick$/) >= 4 &&
      items.some((i) => i.name === "crafting_table");
    if (!surplus.length && !kitDue) return { ok: true, message: "nothing to stash" };
    const chestBlock = await stashFindOrPlaceChest(bot, mcData, state);
    if (!chestBlock) return { ok: false, message: "no chest" };
    const chest = await pt(bot.openChest(chestBlock), 8000, "open chest");
    let moved = 0;
    try {
      for (const { item, give } of surplus) {
        await pt(chest.deposit(item.type, item.metadata, give), 8000, "deposit");
        moved += give;
      }
      if (kitDue) {
        // the kit needs real planks — convert logs first if the stack is thin
        if (countOf(/_planks$/) < 8) await ensurePlanks(bot, mcData, 16).catch(() => {});
        let kitMoved = 0;
        // food is the point of the starvation raid — bank up to 4 portions
        // whenever ≥2 are held (keep the rest to eat). Requiring ≥6 before
        // depositing meant most chests held tools but zero food
        const foodWant = Math.min(4, Math.max(0, countOf(STASH_FOOD) - 2));
        for (const [re, want] of [
          [/_planks$/, 8],
          [/^stick$/, 4],
          [/^crafting_table$/, 1],
          [STASH_FOOD, foodWant],
        ]) {
          let left = want;
          for (const it of bot.inventory.items().filter((i) => re.test(i.name))) {
            if (left <= 0) break;
            const g = Math.min(left, it.count);
            if (g <= 0) continue;
            await pt(chest.deposit(it.type, it.metadata, g), 8000, "kit deposit");
            left -= g;
            kitMoved += g;
            moved += g;
          }
        }
        if (kitMoved >= 12) state.stashKitDone = `${chestBlock.position.x},${chestBlock.position.z}`;
      }
      try { ledgerRecord(bot, chestBlock.position, chest.containerItems()); } catch { /* ledger best-effort */ }
    } finally {
      chest.close();
    }
    log?.(`[stash] stored ${moved} items @${chestBlock.position.x},${chestBlock.position.y},${chestBlock.position.z}`);
    return { ok: true, message: `stashed ${moved}` };
  } catch (err) {
    return { ok: false, message: `stash: ${err?.message || err}` };
  }
}

// The only food source that is self-sufficient on ANY seed: a wheat row
// tilled beside water. Every other pipeline needs mobs, a village, or a
// stocked chest — a barren basin fails all three at once (speedrun6 sat
// at food=0 for hours with seeds and dirt in reach). Tending is cheap:
// harvest mature → replant → bread → eat; lay out a plot only when seeds
// and water are already close.
async function farmTend(bot, mcData, log, state) {
  let ate = false;
  // 1) harvest mature crops in reach (wheat/carrots/potatoes age 7,
  //    beetroots 3 — same maturity rule as the village raid)
  try {
    const mature = (bot.findBlocks({
      matching: (b) => {
        if (!b) return false;
        const age = b._properties?.age;
        if (b.name === "wheat" || b.name === "carrots" || b.name === "potatoes") return age >= 7;
        if (b.name === "beetroots") return age >= 3;
        return false;
      },
      maxDistance: 45,
      count: 10,
    }) || []).map((p) => bot.blockAt(p)).filter(Boolean);
    const seedFor = { wheat: "wheat_seeds", carrots: "carrot", potatoes: "potato", beetroots: "beetroot_seeds" };
    for (const cb of mature) {
      const g = await executeAction(
        bot,
        { type: "goto", x: cb.position.x, y: cb.position.y, z: cb.position.z, range: 2, timeoutMs: 12000 },
        mcData
      ).catch(() => ({ ok: false }));
      if (!g.ok) continue;
      const seedName = seedFor[cb.name];
      await executeAction(
        bot,
        { type: "dig", x: cb.position.x, y: cb.position.y, z: cb.position.z, timeoutMs: 6000 },
        mcData
      ).catch(() => null);
      await sleep(350);
      // replant on the same spot — a farm only pays once it stays planted
      const seed = bot.inventory.items().find((i) => i.name === seedName);
      const soil = bot.blockAt(cb.position.offset(0, -1, 0));
      if (seed && soil && soil.name === "farmland") {
        try {
          await bot.equip(seed, "hand");
          await pt(bot.activateBlock(soil), 4000);
        } catch { /* replant best-effort */ }
      }
    }
    if (mature.length) log?.(`[food] farm harvest x${mature.length}`);
  } catch { /* scan best-effort */ }
  // 2) wheat → bread → eat (a table is needed — ensureCraft places one)
  try {
    const hayHeld = countItem(bot, (i) => i.name === "hay_block");
    if (hayHeld > 0) {
      await ensureCraft(bot, mcData, "wheat", hayHeld).catch(() => ({ ok: false }));
    }
    const wheat = countItem(bot, (i) => i.name === "wheat");
    if (wheat >= 3 && bot.food < 18) {
      const bc = await ensureCraft(bot, mcData, "bread", Math.floor(wheat / 3)).catch(() => ({ ok: false }));
      if (bc.ok) {
        const f = bot.inventory.items().find((i) => i.name === "bread");
        if (f) {
          const e = await executeAction(bot, { type: "eat", item: "bread", timeoutMs: 12000 }, mcData).catch(() => ({ ok: false }));
          if (e.ok) {
            ate = true;
            log?.(`[food] farm bread (food=${bot.food})`);
          }
        }
      }
    }
  } catch { /* bread best-effort */ }
  // 3) seed collection: grass in reach drops wheat_seeds ~1/8 of the time —
  //    cheap to strip while starving near the plot (60s cooldown)
  if (!bot.inventory.items().some((i) => /_seeds$/.test(i.name)) && Date.now() - (state.farmSeedAt || 0) > 60000) {
    try {
      const grass = bot.findBlocks({
        matching: (b) => b && /^(short_grass|tall_grass|grass)$/.test(b.name),
        maxDistance: 24,
        count: 10,
      }) || [];
      if (grass.length) {
        state.farmSeedAt = Date.now();
        for (const gp of grass.slice(0, 8)) {
          await executeAction(bot, { type: "goto", x: gp.x, y: gp.y, z: gp.z, range: 2, timeoutMs: 8000 }, mcData).catch(() => ({ ok: false }));
          await executeAction(bot, { type: "dig", x: gp.x, y: gp.y, z: gp.z, timeoutMs: 4000 }, mcData).catch(() => null);
        }
        if (bot.inventory.items().some((i) => /_seeds$/.test(i.name))) log?.(`[food] farm: seeds gathered`);
      }
    } catch { /* grass best-effort */ }
  }
  // 4) plant: seeds in hand + a tillable block within 4 of water. Hoeing
  //    and planting both go through activateBlock with the item held.
  const seeds = bot.inventory.items().find((i) => /_seeds$/.test(i.name));
  if (seeds && Date.now() - (state.farmPlantAt || 0) > 120000) {
    try {
      const water = bot.findBlocks({ matching: (b) => b && b.name === "water", maxDistance: 40, count: 1 })?.[0];
      const soils = (bot.findBlocks({
        matching: (b) => b && /^(dirt|grass_block|coarse_dirt|rooted_dirt|farmland)$/.test(b.name),
        maxDistance: 40,
        count: 60,
      }) || []).map((p) => bot.blockAt(p)).filter(Boolean);
      const plantable = (b) => {
        const above = bot.blockAt(b.position.offset(0, 1, 0));
        return (
          b.name !== "farmland" &&
          /air|short_grass|tall_grass|fern/.test(above?.name || "") &&
          // crops grow at light ≥9 from ANY source — a torch-lit pocket is as
          // good as daylight, and the sealed room never spawns a trampler
          Math.max(above?.light ?? 0, above?.skyLight ?? 0) >= 9
        );
      };
      const byDist = (a, b) =>
        a.position.distanceSquared(bot.entity.position) - b.position.distanceSquared(bot.entity.position);
      const site =
        (water
          ? soils
              .filter(
                (b) =>
                  plantable(b) &&
                  Math.abs(b.position.x - water.x) <= 4 &&
                  Math.abs(b.position.z - water.z) <= 4 &&
                  b.position.y >= water.y - 1 &&
                  b.position.y <= water.y + 1
              )
              .sort(byDist)[0]
          : null) || soils.filter(plantable).sort(byDist)[0]; // dry farmland grows too — slower, but a starving bot takes it
      let planted = false;
      {
        if (site) {
          const g = await executeAction(
            bot,
            { type: "goto", x: site.position.x, y: site.position.y, z: site.position.z, range: 3, timeoutMs: 12000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (g.ok) {
            if (!bot.inventory.items().some((i) => /_hoe$/.test(i.name))) {
              await ensurePlanks(bot, mcData, 2).catch(() => null);
              await ensureCraft(bot, mcData, "wooden_hoe", 1).catch(() => ({ ok: false }));
            }
            const hoe = bot.inventory.items().find((i) => /_hoe$/.test(i.name));
            if (hoe) {
              try {
                await bot.equip(hoe, "hand");
                await pt(bot.activateBlock(site), 5000);
              } catch { /* till best-effort */ }
            }
            const tilled = bot.blockAt(site.position);
            if (tilled && tilled.name === "farmland") {
              try {
                const s = bot.inventory.items().find((i) => /_seeds$/.test(i.name));
                if (s) {
                  await bot.equip(s, "hand");
                  await pt(bot.activateBlock(tilled), 5000);
                  state.farm = { x: site.position.x, y: site.position.y, z: site.position.z };
                  state.farmPlantAt = Date.now();
                  planted = true;
                  log?.(`[food] farm plot tilled @${site.position.x},${site.position.z}`);
                }
              } catch { /* plant best-effort */ }
            }
          }
        }
        // pocket farm: no reachable tillable soil (sealed stone room) — put an
        // inventory dirt block on the floor as a raised bed. Torch light ≥9
        // grows wheat here, and the sealed pocket is the one permanently
        // spawn-proofed cell on the map: free bread forever.
        if (!planted && bot.food != null && bot.food <= 6) {
          if (countItem(bot, (i) => i.name === "dirt") === 0) {
            // no dirt carried — dig one block of dirt/grass within reach; every
            // soil variant digs to a dirt item and is soft enough for fists
            const src = soils
              .filter((b) => b && b.name !== "farmland")
              .sort(byDist)
              .slice(0, 4);
            for (const d of src) {
              const dg = await executeAction(
                bot,
                { type: "goto", x: d.position.x, y: d.position.y, z: d.position.z, range: 3, timeoutMs: 8000 },
                mcData
              ).catch(() => ({ ok: false }));
              if (!dg.ok) continue;
              await executeAction(bot, { type: "dig", x: d.position.x, y: d.position.y, z: d.position.z, forceDig: true, timeoutMs: 8000 }, mcData).catch(() => null);
              await pt(new Promise((r) => setTimeout(r, 900)), 2000);
              if (countItem(bot, (i) => i.name === "dirt") > 0) break;
            }
          }
          if (countItem(bot, (i) => i.name === "dirt") > 0) {
            const f = bot.entity.position.floored();
          const spots = [
            [1, 0], [-1, 0], [0, 1], [0, -1],
            [1, 1], [-1, -1], [1, -1], [-1, 1],
            [2, 0], [0, 2], [-2, 0], [0, -2],
          ];
          for (const [ox, oz] of spots) {
            const cell = bot.blockAt(f.offset(ox, 0, oz));
            const under = bot.blockAt(f.offset(ox, -1, oz));
            const head = bot.blockAt(f.offset(ox, 1, oz));
            if (!(cell && cell.name === "air" && head && head.name === "air")) continue;
            if (!(under && !/air|water|lava/.test(under.name))) continue;
            const pd = await executeAction(
              bot,
              { type: "place", item: "dirt", x: cell.position.x, y: cell.position.y, z: cell.position.z, face: "top", timeoutMs: 6000 },
              mcData
            ).catch(() => ({ ok: false }));
            if (!pd.ok) continue;
            const fresh = bot.blockAt(cell.position);
            if (!fresh || fresh.name !== "dirt") continue;
            if (!bot.inventory.items().some((i) => /_hoe$/.test(i.name))) {
              await ensurePlanks(bot, mcData, 2).catch(() => null);
              await ensureCraft(bot, mcData, "wooden_hoe", 1).catch(() => ({ ok: false }));
            }
            const hoe2 = bot.inventory.items().find((i) => /_hoe$/.test(i.name));
            if (hoe2) {
              try {
                await bot.equip(hoe2, "hand");
                await pt(bot.activateBlock(fresh), 5000);
              } catch { /* till best-effort */ }
              const tilled2 = bot.blockAt(cell.position);
              if (tilled2 && tilled2.name === "farmland") {
                try {
                  const s2 = bot.inventory.items().find((i) => /_seeds$/.test(i.name));
                  if (s2) {
                    await bot.equip(s2, "hand");
                    await pt(bot.activateBlock(tilled2), 5000);
                    state.farm = { x: cell.position.x, y: cell.position.y, z: cell.position.z };
                    state.farmPlantAt = Date.now();
                    log?.(`[food] pocket farm plot @${cell.position.x},${cell.position.z}`);
                  }
                } catch { /* plant best-effort */ }
              }
            }
            break;
          }
          }
        }
      }
    } catch { /* site scan best-effort */ }
  }
  return { ate };
}

export async function stashRecover(bot, mcData, log, state, opts = {}) {
  try {
    // candidates: the live state's stash, plus every disk-recorded chest —
    // restarts drop state.stash but the chests are still in the world
    const me = bot.entity.position;
    const cands = [];
    if (state?.stash) cands.push({ x: state.stash.x, y: state.stash.y, z: state.stash.z });
    for (const p of stashLoadFile(bot)) {
      if (!cands.some((c) => Math.abs(c.x - p.x) < 2 && Math.abs(c.z - p.z) < 2)) cands.push(p);
    }
    const near = cands
      .map((p) => ({ p, d: Math.hypot(p.x - me.x, p.z - me.z) }))
      .filter((e) => e.d <= 300)
      .sort((a, b) => a.d - b.d);
    // starving: the ledger knows which chest holds the meat — the nearest
    // one (cobble/andesite) fed nothing while 6 porkchops sat 60m further
    if (opts.preferFood) {
      const FOOD = /^(bread|cooked_\w+|baked_potato|golden_carrot|apple|carrot|potato|melon_slice|pumpkin_pie|cookie|beef|porkchop|mutton|chicken|rabbit|cod|salmon|rotten_flesh)$/;
      const led = ledgerLoad(bot) || [];
      const hasFood = (p) =>
        led.some((e) => Math.abs(e.x - p.x) < 2 && Math.abs(e.z - p.z) < 2 && Object.keys(e.items || {}).some((k) => FOOD.test(k)));
      near.sort((a, b) => (hasFood(b.p) ? 1 : 0) - (hasFood(a.p) ? 1 : 0) || a.d - b.d);
    }
    near.splice(4);
    if (!near.length) return { ok: false, message: "no stash" };
    let took = 0;
    // an unreachable chest keeps its point and gets re-raided every food
    // window forever — two consecutive reach/open failures retires it the
    // same way an empty chest does (the @33,184 kit re-raided 4x in 25min)
    if (state) state._stashMiss = state._stashMiss || {};
    const stashKey = (p) => `${Math.round(p.x)},${Math.round(p.z)}`;
    const kill = (p) => {
      stashRemove(p, bot);
      ledgerRecord(bot, p, []);
      if (!state) return;
      delete state._stashMiss[stashKey(p)];
      if (state.stash && Math.abs(state.stash.x - p.x) < 2 && Math.abs(state.stash.z - p.z) < 2) state.stash = null;
    };
    const miss = (p) => {
      if (!state) return;
      const k = stashKey(p);
      state._stashMiss[k] = (state._stashMiss[k] || 0) + 1;
      if (state._stashMiss[k] >= 2) kill(p);
    };
    for (const { p } of near) {
      try {
        await executeAction(
          bot,
          { type: "goto", x: p.x + 0.5, y: p.y, z: p.z + 0.5, range: 2, timeoutMs: 30000 },
          mcData
        );
      } catch {
        // sealed inside a burrow plug: the chest is OURS, buried in soft
        // ground — tunnel toward it cell by cell instead of calling the
        // stash empty (the @0,-219 kit 10m away that read "stashes empty")
        if (Math.hypot(p.x - me.x, p.z - me.z) < 24) {
          for (let i = 0; i < 14; i++) {
            const mm = bot.entity.position.floored();
            const tx = Math.abs(p.x - mm.x) >= Math.abs(p.z - mm.z) ? Math.sign(p.x - mm.x) : 0;
            const tz = tx ? 0 : Math.sign(p.z - mm.z);
            if (!tx && !tz) break;
            let dug = true;
            for (const c of [mm.offset(tx, 1, tz), mm.offset(tx, 0, tz), mm.offset(tx, 2, tz)]) {
              const b = bot.blockAt(c);
              if (!b || /air|cave_air|void_air/.test(b.name)) continue;
              if (!diggableBlock(bot, b)) {
                dug = false;
                break;
              }
              const d = await executeAction(bot, { type: "dig", x: c.x, y: c.y, z: c.z, timeoutMs: 6000 }, mcData).catch(() => ({ ok: false }));
              if (!d.ok) {
                dug = false;
                break;
              }
            }
            if (!dug) break;
            const g = await executeAction(
              bot,
              { type: "goto", x: mm.x + tx, y: mm.y, z: mm.z + tz, range: 0, timeoutMs: 4000 },
              mcData
            ).catch(() => ({ ok: false }));
            if (!g.ok) break;
          }
        }
        try {
          await executeAction(
            bot,
            { type: "goto", x: p.x + 0.5, y: p.y, z: p.z + 0.5, range: 2, timeoutMs: 12000 },
            mcData
          );
        } catch {
          miss(p);
          continue; // unreachable — try the next chest
        }
      }
      try {
        const b = bot.blockAt(new Vec3(p.x, p.y, p.z));
        if (!b || b.name !== "chest") {
          kill(p); // chest itself is gone — the point is provably dead
          continue;
        }
        // a chest sealed behind rock reads via blockAt but the server
        // refuses the open (no LOS/reach) — pt() times it out, and without
        // this inner catch ONE bad chest aborted the whole raid (the
        // "open chest timeout" that killed two starvation raids in a row,
        // each 90s+ at food=0)
        const chest = await pt(bot.openChest(b), 8000, "open chest");
        try {
          const items = chest.containerItems();
          for (const item of items) {
            await pt(chest.withdraw(item.type, item.metadata, item.count), 8000, "withdraw");
            took += item.count;
          }
          // empty or drained — retire the point. Without this the next
          // starvation raid re-walks 50m+ to the same proven-empty chest
          // (the @-54,-94 stash was raided twice in 6min, both empty)
          stashRemove(p, bot);
          try { ledgerRecord(bot, b.position, chest.containerItems()); } catch { /* ledger best-effort */ }
        } finally {
          chest.close();
        }
      } catch {
        miss(p);
        continue; // unreadable chest — next candidate
      }
    }
    if (state?.stash) {
      const b = bot.blockAt(new Vec3(state.stash.x, state.stash.y, state.stash.z));
      if (!b || b.name !== "chest") state.stash = null;
    }
    if (took > 0) log?.(`[stash] recovered ${took} items`);
    return took > 0 ? { ok: true, message: `recovered ${took}` } : { ok: false, message: "stashes empty" };
  } catch (err) {
    return { ok: false, message: `recover: ${err?.message || err}` };
  }
}

async function ensureTable(bot, mcData) {
  // Reachable table is enough (mineflayer craft range ~4)
  const near = bot.findBlock({ matching: (b) => b?.name === "crafting_table", maxDistance: 4 });
  if (near) return { ok: true, message: "table nearby", block: near };

  // Try walking to a farther table; if path fails, place a new one at feet
  const mid = bot.findBlock({ matching: (b) => b?.name === "crafting_table", maxDistance: 24 });
  if (mid) {
    const walk = await executeAction(
      bot,
      {
        type: "goto",
        x: mid.position.x,
        y: mid.position.y,
        z: mid.position.z,
        range: 2,
        timeoutMs: 12000,
      },
      mcData
    );
    const again = bot.findBlock({ matching: (b) => b?.name === "crafting_table", maxDistance: 4 });
    if (again) return { ok: true, message: "reached table", block: again };
    // fall through: place a local table if far one is blocked
  }

  if (countItem(bot, "crafting_table") < 1) {
    const pl = await ensurePlanks(bot, mcData, 4);
    if (!pl.ok && countItem(bot, (i) => i.name.includes("planks")) < 4) {
      return { ok: false, message: pl.message || "need planks for table" };
    }
    const cr = await ensureCraft(bot, mcData, "crafting_table", 1);
    if (!cr.ok) return { ok: false, message: `craft table: ${cr.message}` };
  }

  // Place on top of a solid block adjacent to feet (not floating air)
  const feet = bot.entity.position.floored();
  const under = bot.blockAt(feet.offset(0, -1, 0));
  const supportCandidates = [];
  if (under && under.name !== "air") supportCandidates.push(under);
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
    [2, 0],
    [-2, 0],
    [0, 2],
    [0, -2],
  ]) {
    for (const dy of [0, -1, 1, -2]) {
      const solid = bot.blockAt(feet.offset(dx, dy, dz));
      if (!solid || solid.name === "air" || solid.name === "cave_air") continue;
      if (solid.boundingBox && solid.boundingBox !== "block") continue;
      const abovePos = solid.position.offset(0, 1, 0);
      const above = bot.blockAt(abovePos);
      if (above && (above.name === "air" || above.name === "cave_air" || above.name === "snow")) {
        supportCandidates.push(solid);
      }
    }
  }

  // standing on a lone pillar/log/edge with no neighbor support — step off
  // to a random nearby cell and rescan once
  if (supportCandidates.length === 0) {
    for (const [dx, dz] of [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [-2, -2]]) {
      const spot = feet.offset(dx, -1, dz);
      await executeAction(
        bot,
        { type: "goto", x: spot.x, y: spot.y, z: spot.z, range: 1, timeoutMs: 5000 },
        mcData
      ).catch(() => {});
      const f2 = bot.entity.position.floored();
      const u2 = bot.blockAt(f2.offset(0, -1, 0));
      if (u2 && u2.name !== "air") {
        for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const solid = bot.blockAt(f2.offset(ax, -1, az));
          if (!solid || solid.name === "air" || solid.name === "cave_air") continue;
          if (solid.boundingBox && solid.boundingBox !== "block") continue;
          const above = bot.blockAt(solid.position.offset(0, 1, 0));
          if (above && (above.name === "air" || above.name === "cave_air" || above.name === "snow")) {
            supportCandidates.push(solid);
          }
        }
        if (supportCandidates.length) break;
      }
    }
  }
  // still nothing — a ±3m hop never leaves water or a cliff face; jump to
  // real ground ~12m out and rescan once more
  if (supportCandidates.length === 0) {
    const f0 = bot.entity.position.floored();
    const [hx, hz] = pickDryDir(bot, [[12, 0], [-12, 0], [0, 12], [0, -12]]);
    await executeAction(
      bot,
      { type: "goto", x: f0.x + hx, y: f0.y, z: f0.z + hz, range: 3, timeoutMs: 15000 },
      mcData
    ).catch(() => {});
    const f2 = bot.entity.position.floored();
    for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const solid = bot.blockAt(f2.offset(ax, -1, az));
      if (!solid || solid.name === "air" || solid.name === "cave_air") continue;
      if (solid.boundingBox && solid.boundingBox !== "block") continue;
      const above = bot.blockAt(solid.position.offset(0, 1, 0));
      if (above && (above.name === "air" || above.name === "cave_air" || above.name === "snow")) {
        supportCandidates.push(solid);
      }
    }
  }

  let lastMsg = "no solid support";
  for (const solid of supportCandidates) {
    const target = solid.position.offset(0, 1, 0);
    // skip placing inside the bot's feet cell if possible
    if (target.x === feet.x && target.y === feet.y && target.z === feet.z) continue;
    const r = await executeAction(
      bot,
      {
        type: "place",
        item: "crafting_table",
        x: target.x,
        y: target.y,
        z: target.z,
        face: "top",
      },
      mcData
    );
    lastMsg = r.message;
    // place may report success even if findBlock lags a tick
    if (r.ok || /placed crafting_table/i.test(String(r.message || ""))) {
      await sleep(200);
      const b = bot.findBlock({ matching: (bl) => bl?.name === "crafting_table", maxDistance: 4 });
      if (b) return { ok: true, message: r.message, block: b };
    }
  }

  // sealed-pocket fallback: a sealed 1x1 has no top-face spot anywhere — the
  // only free cells are air gaps BEHIND walls (below floor level, beside the
  // feet). A table can still hang on a side or bottom face into such a gap:
  // scan nearby air cells and place against any solid neighbor face.
  // face = direction from the reference block TO the target cell
  const FACE_NAMES = [
    [[0, -1, 0], "top"],
    [[0, 1, 0], "bottom"],
    [[1, 0, 0], "west"],
    [[-1, 0, 0], "east"],
    [[0, 0, 1], "north"],
    [[0, 0, -1], "south"],
  ];
  for (const dx of [-1, 0, 1, -2, 2]) {
    for (const dz of [-1, 0, 1, -2, 2]) {
      if (dx === 0 && dz === 0) continue;
      for (const dy of [-1, -2, 1]) {
        const cell = bot.blockAt(feet.offset(dx, dy, dz));
        if (!cell || !/^(air|cave_air|void_air|snow)$/.test(cell.name)) continue;
        if (cell.position.x === feet.x && cell.position.y === feet.y && cell.position.z === feet.z) continue;
        for (const [off, faceName] of FACE_NAMES) {
          const ref = bot.blockAt(cell.position.offset(off[0], off[1], off[2]));
          if (!ref || /^(air|cave_air|void_air|water|lava|snow|tall_grass)$/.test(ref.name)) continue;
          if (ref.boundingBox && ref.boundingBox !== "block") continue;
          const r = await executeAction(
            bot,
            { type: "place", item: "crafting_table", x: cell.position.x, y: cell.position.y, z: cell.position.z, face: faceName },
            mcData
          );
          lastMsg = r.message;
          if (r.ok || /placed crafting_table/i.test(String(r.message || ""))) {
            await sleep(200);
            const b = bot.findBlock({ matching: (bl) => bl?.name === "crafting_table", maxDistance: 5 });
            if (b) return { ok: true, message: r.message, block: b };
          }
        }
      }
    }
  }

  // last resort: let actions.js auto-pick a neighbor of feet
  const auto = await executeAction(bot, { type: "place", item: "crafting_table" }, mcData);
  await sleep(200);
  const b =
    bot.findBlock({ matching: (bl) => bl?.name === "crafting_table", maxDistance: 4 }) ||
    null;
  if (auto.ok || b) return { ok: true, message: auto.message, block: b };
  return { ok: false, message: `place table failed: ${lastMsg || auto.message}` };
}

const FACES = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

function isExposedFace(bot, pos) {
  if (!pos) return false;
  return FACES.some(([dx, dy, dz]) => {
    const nb = bot.blockAt(pos.offset(dx, dy, dz));
    return nb && (nb.boundingBox === "empty" || /air|water|grass|fern|flower|sapling|snow|vine/.test(nb.name));
  });
}

// Mines a walkable staircase down `levels` — each step clears the 2-cell doorway
// of the cell one block ahead-and-below (in any of 4 horizontal dirs, skipping
// lava/water and ≥4-block drops) then steps down into it.
async function stairDown(bot, mcData, levels = 9, log = null, path = null) {
  const dirs = [
    [0, 1],
    [1, 0],
    [0, -1],
    [-1, 0],
  ];
  // infested_* blocks are monster eggs — digging one releases a silverfish,
  // and a weak bot mid-staircase loses the swarm trade. Route the doorway
  // around them instead of breaking them (the y40 infested-stone death)
  const dangerous = (b) => b && /lava|water|magma_block|bedrock|^infested_/.test(b.name);
  let dug = 0;
  let supersededRetries = 0;
  let fluidStuck = false;
  const stairT0 = Date.now();
  for (let k = 0; k < levels; k++) {
    // One staircase used to hold the whole clear-run step for hours, so a
    // broken pick was never recrafted. Return within 75s and let the loop
    // eat, fight, and make a new pick.
    if (Date.now() - stairT0 > 75000) {
      log?.(`[stairDown] time budget dug=${dug}`);
      break;
    }
    const p = bot.entity.position.floored();
    let stepped = false;
    let superseded = false;
    const why = [];
    for (const [dx, dz] of dirs) {
      // reject if the landing floor is dangerous or a ≥4-block drop
      const floor1 = bot.blockAt(p.offset(dx, -2, dz));
      const floor2 = bot.blockAt(p.offset(dx, -3, dz));
      const floor3 = bot.blockAt(p.offset(dx, -4, dz));
      const tag = `d${dx},${dz}`;
      if (dangerous(floor1) || dangerous(floor2) || dangerous(floor3)) {
        why.push(`${tag}:lava@${floor1?.name === "air" ? "f2" : "f1"}`);
        continue;
      }
      if (floor1?.name === "air" && floor2?.name === "air" && floor3?.name === "air") {
        why.push(`${tag}:drop`);
        continue;
      }
      // don't dig into a mob's lap. Entities load through walls, so a naive
      // radius counts every pack sealed behind stone — in a dense cave all
      // four dirs stay "mob"-flagged forever while the bot is actually safe.
      // Only block on mobs THROUGH the doorway (forward-projected) or close
      // enough to be standing inside the door cell itself.
      const door = p.offset(dx, 0, dz);
      const ambush = Object.values(bot.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || e.displayName || "").toLowerCase();
        const hostile =
          (e.kind === "Hostile mobs" && e.name !== "enderman") ||
          /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n);
        if (!hostile) return false;
        const dist = e.position.distanceTo(door);
        if (dist < 4) return true; // inside/near the door cell itself
        if (dist > 10) return false;
        // forward-projected: the mob is on the far side of the doorway wall —
        // opening this dir connects our corridor to its airspace
        const fwd = (e.position.x - door.x) * dx + (e.position.z - door.z) * dz;
        return fwd > 0.5;
      });
      if (ambush) {
        why.push(`${tag}:mob`);
        continue;
      }
      // Reject a dir whose doorway is a hole ≥3 deep — door and two cells
      // below it all air means a cliff edge or cave mouth, not a slope.
      // Flat ground has a solid cell at -1 and is fine to step.
      const doorAir = (dy) => {
        const c = bot.blockAt(p.offset(dx, dy, dz));
        return !c || /air|cave_air|void_air/.test(c.name);
      };
      if (doorAir(0) && doorAir(-1) && doorAir(-2)) {
        why.push(`${tag}:open`);
        continue;
      }
      // clear the doorway column: headroom (+1), feet (0), floor (-1) —
      // without +1 a solid ceiling leaves a 1-high slot the pathfinder
      // can never enter (the goto-timeout loop seen on mountain slopes)
      let blocked = false;
      for (const dy of [1, 0, -1]) {
        const blk = bot.blockAt(p.offset(dx, dy, dz));
        if (!blk || blk.name === "air") continue;
        if (dangerous(blk)) {
          blocked = true;
          why.push(`${tag}:cell${dy}=${blk.name}`);
          break;
        }
        const dig = await executeAction(
          bot,
          { type: "dig", x: blk.position.x, y: blk.position.y, z: blk.position.z, timeoutMs: 10000 },
          mcData
        );
        if (!dig.ok) {
          blocked = true;
          why.push(`${tag}:dig${dy}=${dig.message}`);
          break;
        }
      }
      if (blocked) continue;
      // target the actual landing cell: first solid floor below the doorway
      // (a GoalNear at the doorway mid-air cell is unreachable when the floor
      // drops 2+, which is exactly what "pathfinder timeout" was)
      let landY = null;
      for (let dy = -2; dy >= -4; dy--) {
        const b = bot.blockAt(p.offset(dx, dy, dz));
        if (b && b.name !== "air" && !/lava|water|magma_block|bedrock/.test(b.name)) {
          landY = b.position.y + 1;
          break;
        }
      }
      if (landY == null) {
        why.push(`${tag}:no-floor`);
        continue;
      }
      const stepIn = await executeAction(
        bot,
        { type: "goto", x: p.x + dx + 0.5, y: landY, z: p.z + dz + 0.5, range: 0.7, timeoutMs: 6000 },
        mcData
      );
      if (stepIn.ok) {
        stepped = true;
        dug += 1;
        path?.push({ x: p.x + dx, y: p.y - 1, z: p.z + dz });
        // landed in a mob's lap — bail the staircase so the step ends and the
        // combat reflex fights before we dig the next level down
        if (findHostile(bot, 7)) {
          log?.(`[stairDown] ambush at landing ${p.x + dx},${landY},${p.z + dz} — breaking`);
          break;
        }
        // seal the stair behind us — a 1-high doorway slot is a walkable
        // path mobs follow down (the skeleton-at-y29 lesson). Hang a block
        // on the ceiling face of the doorway head cell. Fire-and-forget:
        // placeBlock's 5s blockUpdate wait stalls every step while the
        // placement itself usually lands anyway.
        const filler = bot.inventory
          .items()
          .find((i) => !!mcData.blocksByName[i.name]);
        const ceil = bot.blockAt(p.offset(dx, 2, dz));
        if (filler && ceil && ceil.name !== "air") {
          try {
            await pt(bot.equip(filler, "hand"), 8000, "equip");
            await Promise.race([bot.placeBlock(ceil, new Vec3(0, -1, 0)).catch(() => {}), sleep(900)]);
          } catch {
            /* sealing is best-effort */
          }
        }
        break;
      }
      if (/superseded/i.test(String(stepIn.message || ""))) superseded = true;
      why.push(`${tag}:goto=${stepIn.message}`);
    }
    if (!stepped) {
      if (superseded && supersededRetries < 4) {
        // Combat (or another mover) stole the pathfinder — yield a moment and
        // retry this level instead of giving up the staircase.
        supersededRetries += 1;
        log?.(`[stairDown] superseded at ${p.x},${p.y},${p.z} k=${k} — yielding (retry ${supersededRetries})`);
        await new Promise((r) => setTimeout(r, 700));
        k -= 1;
        continue;
      }
      // overhang trap: every direction is a cliff — dig straight down through
      // the block under our feet (guarded: never into lava/water/deep falls)
      const under = bot.blockAt(p.offset(0, -1, 0));
      if (under && under.name !== "air" && !dangerous(under) && diggableBlock(bot, under)) {
        let landY = null;
        let landDangerous = false;
        for (let dy = -2; dy >= -5; dy--) {
          const b = bot.blockAt(p.offset(0, dy, 0));
          if (b && b.name !== "air") {
            if (dangerous(b)) landDangerous = true;
            else landY = b.position.y;
            break;
          }
        }
        // a safe column over a lava-FLUSH floor is still a death pit — the
        // drop lands one step from magma and the first walk in is the kill
        // (iron death @13,60,-52 after a clean vertical dig into a lava ring)
        if (landY != null && !landDangerous) {
          // feet AND head level: a lava face seeping at landY+2 never shows
          // up in the feet scan — the drop lands the bot's head inside it
          // (the unmarked death at (101,61,159) 4s after a clean dig)
          for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            for (const hy of [1, 2]) {
              const nb = bot.blockAt(new Vec3(p.x + nx, landY + hy, p.z + nz));
              if (nb && dangerous(nb)) {
                landDangerous = true;
                break;
              }
            }
            if (landDangerous) break;
          }
        }
        if (landY != null && !landDangerous && !findHostile(bot, 8)) {
          // gravel/sand above or below invalidates the target mid-swing —
          // retry "Digging aborted" like the burrow shaft dig does
          let dig = null;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            dig = await executeAction(
              bot,
              { type: "dig", x: under.position.x, y: under.position.y, z: under.position.z, timeoutMs: 10000 },
              mcData
            );
            if (dig.ok || !/abort/i.test(String(dig?.message || ""))) break;
            await sleep(250);
          }
          if (dig?.ok) {
            await sleep(400); // let gravity settle the drop
            dug += 1;
            log?.(`[stairDown] vertical dig at ${p.x},${p.y},${p.z} → y~${landY}`);
            continue;
          }
          why.push(`vert:dig=${dig?.message}`);
        } else {
          why.push(`vert:${landY == null ? "deep" : landDangerous ? "danger" : "mob"}`);
        }
      } else {
        why.push(`vert:${under?.name ?? "air"}`);
      }
      // water/lava named in any direction's failure means the staircase sits
      // in a flooded region — the caller escalates relocation distance for
      // this, digs>0 or not (digging 'progress' in a swamp still drowns)
      fluidStuck = why.some((w) => /water|lava/.test(w));
      log?.(`[stairDown] stuck at ${p.x},${p.y},${p.z} k=${k} dug=${dug} :: ${why.join(" | ")}`);
      break;
    }
  }
  return { digs: dug, fluid: fluidStuck };
}

// Place a shore step into the water beside a wall face so a treading bot
// gets a landing to climb onto. executeAction's place refuses water targets
// (its occupied check only allows air cells), but vanilla allows waterlog
// placement — go through bot.placeBlock directly.
async function placeShoreStep(bot, mcData) {
  const isCube = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
  const SEAL_BAD =
    /furnace|chest|barrel|table|bed$|sign|skull|_head$|banner|campfire|piston|observer|dispenser|dropper|hopper|jukebox|note_block|beehive|bee_nest|spawner|shulker|ender|tnt|lectern|lodestone|respawn_anchor|bell|grindstone|stonecutter|loom|smithing|fletching|cartography|command_block|structure|jigsaw|portal|chorus|slime_block|honey|magma|ice$|snow$|pointed|conduit|beacon|composter|cauldron|brewing|enchanting|sculk|frame|soul_campfire|decorated_pot|trial|vault|crafter/;
  const item = bot.inventory.items().find(
    (i) =>
      isCube(i) &&
      !SEAL_BAD.test(i.name) &&
      // gravity blocks sink through the column instead of holding the step
      !/sand$|gravel|concrete_powder|anvil|scaffold|snow$|snow_layer|tnt|red_sand/.test(i.name)
  );
  if (!item) return false;
  const p = bot.entity.position.floored();
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    const target = p.offset(dx, 0, dz);
    const tB = bot.blockAt(target);
    if (!/water|bubble_column/.test(String(tB?.name || ""))) continue;
    for (const [ox, oy, oz, fx, fy, fz] of [
      [0, -1, 0, 0, 1, 0],
      [1, 0, 0, -1, 0, 0],
      [-1, 0, 0, 1, 0, 0],
      [0, 0, 1, 0, 0, -1],
      [0, 0, -1, 0, 0, 1],
    ]) {
      const ref = bot.blockAt(target.offset(ox, oy, oz));
      if (!ref || ref.boundingBox !== "block") continue;
      if (ref.position.distanceTo(bot.entity.position) > 4.0) continue;
      try {
        await pt(bot.equip(item, "hand"), 4000, "equip");
        if (bot.heldItem?.name !== item.name) continue;
        await pt(bot.placeBlock(ref, new Vec3(fx, fy, fz)), 5000, "shore place");
        const placed = bot.blockAt(target);
        if (placed && placed.name !== "air") return true;
      } catch {
        /* next face */
      }
    }
  }
  return false;
}

// Swim up out of water: hold jump to rise, and once the head is out seek a
// climbable lip (a solid top at the water line). No lip = a flooded pocket
// or deep pool — place a shore step against a wall face, or drift toward
// the next probe direction until a shore scan finds land.
async function surfaceForAir(bot, mcData, log, state = null) {
  const t0 = Date.now();
  let dirIdx = 0;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const WET = /water|bubble_column|kelp|seagrass/;
  const PASS = /air|cave_air|void_air|water|bubble_column|kelp|seagrass|snow|snow_layer|grass|fern|vine|tall_grass|short_grass/;
  // climbable lip: a solid block whose top is at or ~1 above the water line
  // with passable room for the body — a jump from the surface grabs it
  const banned = new Set();
  let lastShore = null;
  const findShore = () => {
    const p = bot.entity.position.floored();
    let best = null;
    let bestD = 1e9;
    for (let dx = -4; dx <= 4; dx += 1) {
      for (let dz = -4; dz <= 4; dz += 1) {
        if (!dx && !dz) continue;
        for (let dy = -2; dy <= 1; dy += 1) {
          const b = bot.blockAt(p.offset(dx, dy, dz));
          if (!b || b.boundingBox !== "block" || WET.test(b.name)) continue;
          const a1 = bot.blockAt(b.position.offset(0, 1, 0));
          const a2 = bot.blockAt(b.position.offset(0, 2, 0));
          if (!a1 || !a2 || !PASS.test(a1.name) || !PASS.test(a2.name)) continue;
          // a submerged floor is not a shore: the pond bed one cell over
          // (water on top) won this scan and the bot swam at it for 5 restarts
          // at HP 1 while a dry lip sat 1 block west
          if (WET.test(a1.name)) continue;
          if (banned.has(`${b.position.x},${b.position.y},${b.position.z}`)) continue;
          // the lip can't be a wall — reject tops the swim can't mount
          if (b.position.y + 1 - bot.entity.position.y > 1.4) continue;
          const d = Math.hypot(dx, dz);
          if (d < bestD) {
            bestD = d;
            best = b.position;
          }
        }
      }
    }
    return best;
  };
  const stalled = stallWatch(bot);
  try {
    while (Date.now() - t0 < 30000) {
      if (stalled()) {
        if (lastShore) banned.add(`${lastShore.x},${lastShore.y},${lastShore.z}`);
        await swimUnstick(bot, mcData, log);
      }
      const feet = bot.entity.position.floored();
      const head = bot.blockAt(feet.offset(0, 1, 0));
      const under = bot.blockAt(feet.offset(0, -1, 0));
      const headWet = WET.test(String(head?.name || ""));
      const swimming = WET.test(String(under?.name || ""));
      if (!headWet && !swimming) return { ok: true };
      const shore = findShore();
      lastShore = shore;
      if (shore) {
        // a lip exists — swim at it; close in with a sprint-jump to mount
        const cx = shore.x + 0.5;
        const cz = shore.z + 0.5;
        const dx = cx - bot.entity.position.x;
        const dz = cz - bot.entity.position.z;
        bot.look(Math.atan2(-dx, -dz), 0, true);
        bot.setControlState("jump", true);
        bot.setControlState("forward", true);
        bot.setControlState("sprint", Math.hypot(dx, dz) < 2.4);
        await sleep(280);
        continue;
      }
      if (!headWet) {
        // head in air, no lip — try a placed step into the water beside a
        // wall face, else drift toward the next probe direction
        if (await placeShoreStep(bot, mcData)) {
          await sleep(200);
          continue;
        }
        // the shore is past this scan's 4m reach — a lake can span 30m+.
        // Treading + blind direction probes is the drowning-pool death
        // (three "still submerged" timeouts on speedrun6): steer for the
        // wide-ring dry-column scan instead, same target swimToLand uses
        const landed = await swimToLand(bot, mcData, log, 8000, state).catch(() => false);
        if (landed) continue;
        const [dx, dz] = dirs[dirIdx % 4];
        dirIdx += 1;
        bot.look(Math.atan2(-dx, -dz), 0, true);
        bot.setControlState("forward", true);
        bot.setControlState("jump", false);
        bot.setControlState("sprint", false);
        await sleep(400);
        continue;
      }
      const above = bot.blockAt(feet.offset(0, 2, 0));
      if (above && !/water|bubble_column|air|cave_air|kelp|seagrass/.test(above.name)) {
        // ceiling overhead — a flooded cavity roofs onto dry rock more often
        // than it opens to a shore, so dig straight through when the block
        // gives; only drift sideways for bedrock/lava
        if (diggableBlock(bot, above)) {
          const dg = await executeAction(
            bot,
            { type: "dig", x: above.position.x, y: above.position.y, z: above.position.z, timeoutMs: 8000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (dg.ok) continue;
        }
        const [dx, dz] = dirs[dirIdx % 4];
        dirIdx += 1;
        bot.look(Math.atan2(-dx, -dz), -1.2, true);
      } else {
        // open above — rise straight up
        bot.look(bot.entity.yaw, -1.4, true);
      }
      bot.setControlState("jump", true);
      bot.setControlState("forward", true);
      await sleep(280);
    }
    return { ok: false };
  } finally {
    bot.setControlState("jump", false);
    bot.setControlState("forward", false);
    bot.setControlState("sprint", false);
  }
}

// Strip-mine a 1x2 tunnel `steps` long: dig head+feet cells ahead, step in,
// collect any ore vein now visible in the tunnel walls. Never opens into
// caves — a bad cell ahead rotates the tunnel 90° instead.
async function stripMine(bot, mcData, steps = 20, log = null, preferDir = null) {
  let dirs = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  if (preferDir) dirs = [preferDir, ...dirs.filter(([x, z]) => !(x === preferDir[0] && z === preferDir[1]))];
  let dirIdx = 0;
  let [dx, dz] = dirs[dirIdx];
  const bad = (b) => !b || /air|lava|water|magma_block|bedrock/.test(b.name);
  let mined = 0;
  let oreHits = 0;
  let spins = 0;
  const mobNear = (cell) =>
    Object.values(bot.entities || {}).some((e) => {
      if (!e?.position || e === bot.entity) return false;
      const n = String(e.name || e.displayName || "").toLowerCase();
      return (
        (e.kind === "Hostile mobs" && e.name !== "enderman" ||
          /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n)) &&
        e.position.distanceTo(cell) < 10
      );
    });
  const nearestHostile = (maxD) => {
    let best = null;
    let bd = maxD;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity) continue;
      const n = String(e.name || e.displayName || "").toLowerCase();
      if (
        !(e.kind === "Hostile mobs" && e.name !== "enderman" ||
          /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n))
      )
        continue;
      const d = e.position.distanceTo(bot.entity.position);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  };
  // wall off the tunnel mouth between us and the mob: two stacked blocks
  // in the adjacent open cell on the mob's side. The strip then digs away
  // from it instead of spinning on the ambush forever
  const sealToward = async (mobPos) => {
    const f = bot.entity.position.floored();
    const vx = mobPos.x - (f.x + 0.5);
    const vz = mobPos.z - (f.z + 0.5);
    const order = [
      [Math.sign(vx), 0],
      [0, Math.sign(vz)],
      [Math.sign(vx), Math.sign(vz)],
      [-Math.sign(vx), 0],
      [0, -Math.sign(vz)],
    ];
    const isSolidItem = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
    for (const [sx, sz] of order) {
      if (!sx && !sz) continue;
      const cell = bot.blockAt(f.offset(sx, 0, sz));
      const below = bot.blockAt(f.offset(sx, -1, sz));
      if (!cell || !below || below.name === "air") continue;
      if (cell.name !== "air") continue; // already walled
      const solid = (bot.inventory.items().find((i) => isSolidItem(i) && !/wool$|_log$|planks$/.test(i.name)) || bot.inventory.items().find(isSolidItem));
      if (!solid) return false;
      try {
        await pt(bot.equip(solid, "hand"), 6000, "equip-seal");
        await pt(bot.placeBlock(below, new Vec3(0, 1, 0)), 8000, "seal");
        const above = bot.blockAt(f.offset(sx, 1, sz));
        const base = bot.blockAt(f.offset(sx, 0, sz));
        if (above?.name === "air" && base && base.name !== "air") {
          const solid2 = (bot.inventory.items().find((i) => isSolidItem(i) && !/wool$|_log$|planks$/.test(i.name)) || bot.inventory.items().find(isSolidItem));
          if (solid2) {
            await pt(bot.equip(solid2, "hand"), 6000, "equip-seal2").catch(() => {});
            await pt(bot.placeBlock(base, new Vec3(0, 1, 0)), 8000, "seal2").catch(() => {});
          }
        }
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };
  let sealTried = 0;
  // a flooded aquifer returns water on every face — each rotation just moves
  // the bot through more drowned territory while walling buys seconds. Count
  // water-blocked faces and bail the whole strip once it's clearly a flood;
  // holding one cell in a drowned cave is slower death than retreating up the
  // staircase it came down
  let waterHits = 0;
  const stripT0 = Date.now();
  for (let i = 0; i < steps; i++) {
    // A camper tunnel held the whole clear-run for 8 hours (18 blocks, the
    // 4h budget never got checked because this step never returned).
    if (Date.now() - stripT0 > 90000) {
      log?.(`[stripMine] time budget mined=${mined}`);
      break;
    }
    const p = bot.entity.position.floored();
    // submerged head = drowning — a flooded aquifer returns mined=0 on every
    // direction and the caller loop spins while the air bar empties. Bail so
    // the iron phase can swim for air and relocate the mine
    const headB = bot.blockAt(p.offset(0, 1, 0));
    if (/water|bubble_column/.test(String(headB?.name || ""))) {
      log?.("[stripMine] submerged — bailing for air");
      break;
    }
    // the strip killer is a mob walking up the 1x2 shaft from behind while
    // the digger faces a wall — check the tunnel, not just the next cell:
    // wall it off at distance, swing when it's already in melee
    const close = nearestHostile(7);
    if (close) {
      if (close.position.distanceTo(bot.entity.position) > 2.6) {
        if (await sealToward(close.position)) {
          log?.(`[stripMine] walled ${close.name} mid-tunnel @${Math.round(close.position.distanceTo(bot.entity.position))}m`);
          continue;
        }
      } else {
        const w = bot.inventory.items().find((it) => /sword|_axe/.test(it.name));
        if (w) {
          try {
            await pt(bot.equip(w, "hand"), 5000, "eq");
            await pt(bot.attack(close), 6000, "atk");
          } catch {
            /* swung and missed — reflex/night cycle handles the rest */
          }
        }
      }
    }
    // a pickaxe broke mid-strip — stop hand-tapping stone and recraft one
    // on the spot (log+sticks or cobble+sticks are usually in the bag);
    // bail only when even that fails
    if (!hasPickaxe(bot)) {
      const pk = await ensurePickaxe(bot, mcData).catch((e) => ({ ok: false, message: String(e?.message || e) }));
      if (!pk?.ok) {
        // bare hands still clear a dirt tunnel — only bail when every face
        // needs a pick. A lockdown escape through a dirt bank has to stay
        // available to a naked respawn with no wood in reach
        const handDig = (b) =>
          b &&
          /dirt|grass_block|sand|gravel|clay|mud|snow|podzol|mycelium|coarse_dirt|rooted_dirt|farmland|moss_block|soul_sand|soul_soil|_leaves/.test(
            b.name || ""
          );
        const canHand = dirs.some(([tx, tz]) => {
          const f = bot.blockAt(p.offset(tx, 0, tz));
          const h = bot.blockAt(p.offset(tx, 1, tz));
          return handDig(f) || handDig(h);
        });
        if (!canHand) {
          log?.(`[stripMine] pickaxe gone and not recraftable (${pk?.message || "?"}) — bailing`);
          break;
        }
      }
    }
    const floor = bot.blockAt(p.offset(dx, -1, dz));
    const f1 = bot.blockAt(p.offset(dx, 0, dz));
    const h1 = bot.blockAt(p.offset(dx, 1, dz));
    // bad() treats air/liquid as bad — an open cell ahead is a cave mouth,
    // and a mob standing near the step cell is an ambush; both rotate
    if (bad(f1) || bad(h1) || !floor || /lava|water|air/.test(floor.name) || mobNear(p.offset(dx, 0, dz))) {
      // water-blocked: a flooded face or a drowned guarding the cell counts
      // toward a flood bail — dry bad cells (air mouths, undiggable) don't
      if (
        /water|bubble_column/.test(String(f1?.name || "")) ||
        /water|bubble_column/.test(String(h1?.name || "")) ||
        /water|bubble_column/.test(String(floor?.name || "")) ||
        /drowned/.test(String(nearestHostile(7)?.name || ""))
      ) {
        waterHits += 1;
        if (waterHits >= 6) {
          log?.("[stripMine] flooded aquifer — bailing out of the tunnel");
          break;
        }
      }
      // fissure traverse: if the cells ahead are open air but each has a
      // solid floor and a diggable wall resumes within 12 blocks, walk
      // across and keep stripping on the far side — a 4-cell cap spun
      // forever inside a wide cave room where every direction was air
      if ((bad(f1) || bad(h1)) && !mobNear(p.offset(dx, 0, dz))) {
        let gapLen = 0;
        let farSide = null;
        for (let k = 1; k <= 12; k++) {
          const cf = bot.blockAt(p.offset(dx * k, -1, dz * k));
          const c0 = bot.blockAt(p.offset(dx * k, 0, dz * k));
          const c1 = bot.blockAt(p.offset(dx * k, 1, dz * k));
          if (!cf || /lava|water|air/.test(cf.name)) break; // no floor — don't walk
          // same-level crossing only — a floor 3+ lower is a ravine slope:
          // crossing those walked the strip down into deep-dark territory
          if (Math.abs(cf.position.y - (p.y - 1)) > 2) break;
          if (!bad(c0) || !bad(c1)) {
            farSide = k; // wall resumes at cell k
            break;
          }
          gapLen = k;
        }
        if (farSide && gapLen >= 1 && !mobNear(p.offset(dx * gapLen, 0, dz * gapLen))) {
          const tx = p.x + dx * gapLen + 0.5;
          const tz = p.z + dz * gapLen + 0.5;
          const hop = await executeAction(
            bot,
            { type: "goto", x: tx, y: p.y, z: tz, range: 0.7, timeoutMs: 6000 + gapLen * 2000 },
            mcData
          );
          if (hop.ok) {
            i -= 1;
            continue;
          }
        }
      }
      dirIdx = (dirIdx + 1) % 4;
      [dx, dz] = dirs[dirIdx];
      i -= 1;
      spins += 1;
      if (spins > 12) {
        // every direction is an open mouth or a camper — wall the mob's
        // side once and give the strip a few more rotations in the rest
        const mob = nearestHostile(12);
        if (mob && sealTried < 2 && (await sealToward(mob.position))) {
          sealTried += 1;
          log?.(`[stripMine] walled off ${mob.name} @${Math.round(mob.position.distanceTo(bot.entity.position))}m — digging away`);
          spins = 6;
          continue;
        }
        break;
      }
      continue;
    }
    spins = 0;
    let dug = true;
    for (const dy of [0, 1]) {
      const c = bot.blockAt(p.offset(dx, dy, dz));
      if (c && c.name !== "air") {
        const d = await executeAction(
          bot,
          { type: "dig", x: c.position.x, y: c.position.y, z: c.position.z, timeoutMs: 10000 },
          mcData
        );
        if (!d.ok) {
          dug = false;
          break;
        }
      }
    }
    if (!dug) {
      dirIdx = (dirIdx + 1) % 4;
      [dx, dz] = dirs[dirIdx];
      i -= 1;
      spins += 1;
      if (spins > 12) break;
      continue;
    }
    const step = await executeAction(
      bot,
      { type: "goto", x: p.x + dx + 0.5, y: p.y, z: p.z + dz + 0.5, range: 0.7, timeoutMs: 6000 },
      mcData
    );
    if (!step.ok) break;
    mined += 1;
    // light the tunnel behind: a dark 1x2 shaft is the spawn cell the
    // "mob up the shaft" killer uses — torch every ~6 steps keeps the whole
    // strip unspawnable and the torches also mark the way back to the stair
    if (mined % 6 === 0) {
      await ensureTorches(bot, mcData, 6).catch(() => {});
      const f2 = bot.entity.position.floored();
      const head2 = bot.blockAt(f2.offset(0, 1, 0));
      if (head2 && (head2.light ?? 0) < 8 && (head2.skyLight ?? 0) < 8) {
        // wall torch on either side of the 1x2 (floor-top would get
        // trampled out on the return walk); fall back to floor-top
        let lit2 = false;
        for (const [wx, wz] of [[dx === 0 ? 1 : 0, dz === 0 ? 0 : 1], [dx === 0 ? -1 : 0, dz === 0 ? 0 : -1]]) {
          const wallB = bot.blockAt(f2.offset(wx, 0, wz));
          const airC = bot.blockAt(f2);
          if (wallB && !/air|water|lava/.test(wallB.name) && airC && airC.name === "air") {
            // ref = target.minus(direction): a wall at +x attaches the torch
            // to that block's WEST face → face "west", not "east"
            const face = wx === 1 ? "west" : wx === -1 ? "east" : wz === 1 ? "north" : "south";
            const tp2 = await executeAction(
              bot,
              { type: "place", item: "torch", x: f2.x, y: f2.y, z: f2.z, face, timeoutMs: 5000 },
              mcData
            ).catch(() => ({ ok: false }));
            if (tp2.ok) {
              lit2 = true;
              break;
            }
          }
        }
        if (!lit2) {
          await executeAction(
            bot,
            { type: "place", item: "torch", x: f2.x, y: f2.y, z: f2.z, face: "top", timeoutMs: 5000 },
            mcData
          ).catch(() => {});
        }
      }
    }
    // collect ore veins visible in the freshly dug tunnel walls — tight
    // radius so it only mines into stone, never walks into open caves
    for (const ore of [
      "iron_ore",
      "deepslate_iron_ore",
      "coal_ore",
      "deepslate_coal_ore",
      "copper_ore",
      "gold_ore",
      "deepslate_gold_ore",
      "redstone_ore",
      "deepslate_redstone_ore",
      "lapis_ore",
      "deepslate_lapis_ore",
      "diamond_ore",
      "deepslate_diamond_ore",
    ]) {
      const vein = bot.findBlock({ matching: (b) => b?.name === ore, maxDistance: 4 });
      if (vein) {
        const r = await executeAction(
          bot,
          { type: "collect", block: ore, count: 4, maxDistance: 5, timeoutMs: 15000 },
          mcData
        );
        if (r.ok) oreHits += 1;
      }
    }
  }
  log?.(`[stripMine] mined=${mined} oreHits=${oreHits} y=${Math.floor(bot.entity.position.y)}`);
  return { mined, oreHits, flooded: waterHits >= 6 };
}

// Night survival: dig a straight 1x1 shaft down (~8s, no walkable path for
// mobs to follow), cap the opening with one block, wait for dawn, then pillar
// back out. Returns true when it burrowed.
// pick the flee direction with the least water and jungle canopy along the
// path — drowned rivers and tree trunks are where flee-and-burrow dies
export function pickDryDir(bot, dirs, bias = null) {
  const feet = bot.entity.position.floored();
  let best = dirs[0];
  let bestScore = Infinity;
  for (const [dx, dz] of dirs) {
    const sx = Math.sign(dx);
    const sz = Math.sign(dz);
    const leg = Math.max(Math.abs(dx), Math.abs(dz));
    // measure the dry runway: how far this leg stays out of water. Legs now
    // scale past 200m and drowned kill in any river the sprint crosses, so
    // score = distance to the first water cell along the whole leg (all-wet
    // picks the longest dry stretch instead of blindly diving in). The scan
    // must follow the column DOWN to the real walk surface — lakes sit at
    // y≈62 while plateau ground runs y≈70-93, so a fixed -3..0 band sees air
    // on the rim and calls a lake basin dry (every drowned flee-death)
    let runway = leg + 1;
    // scan the whole flee leg, not just the first 90m: legs run 210m and a
    // lake at ~100-150m scored 'dry' until the bot was already descending
    // into it with the spider behind (spawn-basin kills #3-5)
    const scanCap = Math.min(leg, 170);
    for (let step = 6; step <= scanCap; step += 6) {
      let wet = false;
      let cliff = false;
      for (let dy = 0; dy >= -20; dy--) {
        const b = bot.blockAt(feet.offset(sx * step, dy, sz * step));
        if (!b) continue;
        if (/water|kelp|seagrass|ice|bubble/.test(b.name)) {
          wet = true;
          break;
        }
        if (dy < 0 && b.boundingBox === "block") {
          // a >7-block fall mid-flee is a ravine ticket: the landing survives
          // physically but whatever waits down there finishes the job (the
          // creeper at the 709,43 cave floor was death #2 of that chain)
          if (dy <= -7) cliff = true;
          break; // walk surface — deeper is under it
        }
      }
      if (wet || cliff) {
        runway = step;
        break;
      }
    }
    // dense forest slows the sprint — prefer open water-free ground
    let trees = 0;
    for (const step of [8, 16, 24]) {
      const b = bot.blockAt(feet.offset(sx * step, -1, sz * step));
      if (b && TREE.test(b.name)) trees += 1;
    }
    // a dry leg that runs through a mob cluster re-aggros mid-sprint — the
    // zombie waiting at (111,-50) scored zero on water but killed anyway.
    // Cap the runway at the first hostile standing in this leg's corridor,
    // same as water: proj = distance along the leg, blocked when the mob is
    // within ~7m of the leg line
    const ul = Math.hypot(dx, dz) || 1;
    const ux = dx / ul;
    const uz = dz / ul;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity) continue;
      const n = String(e.name || "").toLowerCase();
      if (!/zombie|skeleton|creeper|spider|husk|drowned|stray|pillager|vex|slime|witch|zoglin|zombified/.test(n)) continue;
      const rx = e.position.x - bot.entity.position.x;
      const rz = e.position.z - bot.entity.position.z;
      const proj = rx * ux + rz * uz;
      if (proj < 4 || proj > scanCap) continue;
      const perp = Math.abs(rx * uz - rz * ux);
      if (perp > 7) continue;
      if (proj < runway) runway = Math.max(1, Math.floor(proj));
    }
    let score = -runway * 10 + trees;
    // optional directional pull (e.g. toward fertile ground): a small bonus so
    // an escape that also heads somewhere useful beats an equally-dry corridor
    // that runs the wrong way. ~40m of runway worth — never overrides a much
    // longer dry corridor into the water/a wall for the sake of the heading.
    if (bias) {
      const bn = Math.hypot(dx, dz) || 1;
      score -= ((dx / bn) * bias[0] + (dz / bn) * bias[1]) * 400;
    }
    if (score < bestScore) {
      bestScore = score;
      best = [dx, dz];
    }
  }
  return best;
}

// Out in open water every shelter is impossible — a riser cell is water,
// a shaft is water, a pocket wall is water. Scan outward rings for the
// nearest column whose surface is dry solid with air above, then swim at it
// with the same look+jump+forward steering surfaceForAir uses on lips
// Swim stall: pressing forward with zero horizontal travel for 3s means the
// hitbox is wedged on a block the client believes is there — a 2-high lip
// it straddles, or a ghost block from a refused place. Live: x=-150.023
// held to 14 digits for 6+ minutes of "still submerged" in a 2-deep pond.
function stallWatch(bot, ms = 3000) {
  let ref = bot.entity.position.clone();
  let t = Date.now();
  return () => {
    const q = bot.entity.position;
    if (Math.hypot(q.x - ref.x, q.z - ref.z) > 0.25) {
      ref = q.clone();
      t = Date.now();
      return false;
    }
    if (Date.now() - t < ms) return false;
    ref = q.clone();
    t = Date.now();
    return true;
  };
}

// dig every client-solid cell touching the widened hitbox: a real dirt lip
// opens into a 1-high step, a ghost block gets corrected by the server ack
async function swimUnstick(bot, mcData, log) {
  const p = bot.entity.position;
  let dug = 0;
  for (let x = Math.floor(p.x - 0.7); x <= Math.floor(p.x + 0.7); x++)
    for (let z = Math.floor(p.z - 0.7); z <= Math.floor(p.z + 0.7); z++)
      for (let y = Math.floor(p.y); y <= Math.floor(p.y) + 2; y++) {
        const b = bot.blockAt(new Vec3(x, y, z));
        if (!b || b.boundingBox !== "block" || !diggableBlock(bot, b)) continue;
        const r = await executeAction(bot, { type: "dig", x, y, z, timeoutMs: 5000 }, mcData).catch(() => ({ ok: false }));
        if (r.ok) dug += 1;
      }
  log?.(`[water] swim stalled @${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)} — cleared ${dug} wedge cells`);
  return dug;
}

export async function swimToLand(bot, mcData, log, ms = 40000, state = null) {
  const t0 = Date.now();
  const stalled = stallWatch(bot);
  const banned = new Set();
  let lastBest = null;
  while (Date.now() - t0 < ms) {
    if (stalled()) {
      if (lastBest) banned.add(`${lastBest.x},${lastBest.y},${lastBest.z}`);
      await swimUnstick(bot, mcData, log);
    }
    const p = bot.entity.position.floored();
    const inCell = bot.blockAt(p);
    const underCell = bot.blockAt(p.offset(0, -1, 0));
    // bobbing at the surface reads feet=air while still swimming — "landed"
    // only when the cell below the feet is dry solid too
    if (
      inCell &&
      inCell.name !== "water" &&
      !/kelp|seagrass|bubble/.test(inCell.name) &&
      underCell &&
      underCell.name !== "water" &&
      !/kelp|seagrass|bubble/.test(underCell.name)
    )
      return true;
    // The shoreline scan must pick a cell the bot can actually climb onto
    // from water: its top face ≤ ~1 above the surface plane AND water beside
    // it at the same level. The old 5m grid skipped the near shore entirely
    // and ignored height — on speedrun7 it kept aiming at a 2-block
    // snow+grass cliff and treaded water forever ("still submerged").
    let surfY = p.y;
    for (let dy = 0; dy <= 10; dy++) {
      const c = bot.blockAt(p.offset(0, dy, 0));
      if (c && /water|kelp|seagrass|bubble/.test(c.name)) surfY = p.y + dy;
      else break;
    }
    const isWet = (b) => b && /water|kelp|seagrass|bubble/.test(String(b.name));
    let best = null;
    let bestD = 1e9;
    for (let dx = -15; dx <= 15; dx += 1) {
      for (let dz = -15; dz <= 15; dz += 1) {
        if (!dx && !dz) continue;
        for (let dy = -2; dy <= 1; dy += 1) {
          const b = bot.blockAt(new Vec3(p.x + dx * 2, surfY + dy, p.z + dz * 2));
          if (!b || b.boundingBox !== "block" || isWet(b)) continue;
          if (banned.has(`${b.position.x},${b.position.y},${b.position.z}`)) continue;
          const a1 = bot.blockAt(b.position.offset(0, 1, 0));
          const a2 = bot.blockAt(b.position.offset(0, 2, 0));
          if (!a1 || !a2 || !/air|cave_air|void_air|snow|grass|fern|tall_grass|short_grass/.test(a1.name)) continue;
          if (b.position.y > surfY + 1) continue;
          const waterSide = [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ].some(([ox, oz]) => isWet(bot.blockAt(b.position.offset(ox, 0, oz))));
          if (!waterSide) continue;
          const d = Math.hypot(dx * 2, dz * 2) + (b.position.y - surfY) * 6;
          if (d < bestD) {
            bestD = d;
            best = b.position;
          }
        }
      }
    }
    if (!best) {
      // nothing dry in scan range — a fixed heading can spin in a bay or
      // swim straight back out to sea. Steer for the nearest proven-dry
      // anchor (logSite/home/stash) when we know one; only fall back to the
      // current heading when the whole map is still blank.
      const fd = state ? fertileDir(bot, state) : null;
      if (fd) {
        bot.look(Math.atan2(-fd[0], -fd[1]), 0, true);
      }
      bot.setControlState("jump", true);
      bot.setControlState("forward", true);
      bot.setControlState("sprint", true);
      await sleep(400);
      continue;
    }
    lastBest = best;
    const dx = best.x + 0.5 - bot.entity.position.x;
    const dz = best.z + 0.5 - bot.entity.position.z;
    bot.look(Math.atan2(-dx, -dz), 0, true);
    bot.setControlState("jump", true);
    bot.setControlState("forward", true);
    bot.setControlState("sprint", Math.hypot(dx, dz) > 3);
    await sleep(320);
  }
  bot.setControlState("jump", false);
  bot.setControlState("sprint", false);
  return false;
}

// Steer to a point on/under water the way swimToLand steers for shore —
// item drops float on the surface, so look+jump+forward+sprint closes on
// them where the pathfinder refuses to enter water at all
async function steerSwimTo(bot, x, z, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const dx = x + 0.5 - bot.entity.position.x;
    const dz = z + 0.5 - bot.entity.position.z;
    if (Math.hypot(dx, dz) < 1.6) break;
    bot.look(Math.atan2(-dx, -dz), 0, true);
    bot.setControlState("jump", true);
    bot.setControlState("forward", true);
    bot.setControlState("sprint", Math.hypot(dx, dz) > 3);
    await sleep(220);
  }
  bot.setControlState("jump", false);
  bot.setControlState("sprint", false);
}

// ── home: a sealed pocket is already the safest room on the map — sink a
// chest into the deep floor (the kit survives every death) and claim a bed
// at the deep end (respawn lands INSIDE the seal), and every later death
// wakes up behind the wall instead of the camped world spawn. The burrow
// the runner already digs becomes a permanent base for ~1 craft.
async function fortifyPocket(bot, mcData, log, state, pocketDeep, sealedCells, px, pz) {
  if (!state || !pocketDeep) return false;
  const deep = { x: Math.floor(pocketDeep.x), y: pocketDeep.y, z: Math.floor(pocketDeep.z) };
  let chestOk = false;
  try {
    const nearChest = bot.findBlock?.({ matching: (b) => b && b.name === "chest", maxDistance: 5 });
    if (!nearChest) {
      if (countItem(bot, "chest") < 1) {
        await ensurePlanks(bot, mcData, 8).catch(() => {});
        if (countItem(bot, (i) => i.name.includes("planks")) >= 8)
          await ensureCraft(bot, mcData, "chest", 1).catch(() => {});
      }
      if (countItem(bot, "chest") >= 1) {
        const floor = bot.blockAt(new Vec3(deep.x, deep.y - 1, deep.z));
        const cell = bot.blockAt(new Vec3(deep.x, deep.y, deep.z));
        if (floor && floor.name !== "air" && !/lava|water/.test(floor.name) && cell?.name === "air") {
          await executeAction(bot, { type: "dig", x: deep.x, y: deep.y - 1, z: deep.z, timeoutMs: 10000 }, mcData).catch(() => {});
          // the dig was usually under the bot's own feet at the corridor's
          // deep end — it drops into the hole and the server refuses a block
          // placed inside its hitbox. Step one cell back toward the mouth.
          const feetNow = bot.entity.position.floored();
          if (feetNow.x === deep.x && feetNow.z === deep.z && feetNow.y <= deep.y) {
            await executeAction(
              bot,
              { type: "goto", x: deep.x - px + 0.5, y: deep.y, z: deep.z - pz + 0.5, range: 0.5, timeoutMs: 5000 },
              mcData
            ).catch(() => {});
          }
          const p = await executeAction(
            bot,
            { type: "place", item: "chest", x: deep.x, y: deep.y - 1, z: deep.z, face: "top", timeoutMs: 8000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (p.ok && bot.blockAt(new Vec3(deep.x, deep.y - 1, deep.z))?.name === "chest") {
            stashRecord({ x: deep.x, y: deep.y - 1, z: deep.z }, bot);
            state.stash = { x: deep.x, y: deep.y - 1, z: deep.z };
            chestOk = true;
            log?.("[home] chest sunk into the pocket floor");
          }
        }
      }
    } else chestOk = true;
  } catch {
    /* chest is best-effort */
  }
  if (chestOk) await stashDeposit(bot, mcData, log, state).catch(() => {});
  // bed head at the deepest cell, foot one back toward the plug — vanilla's
  // respawn scan finds air on top of the bed inside the 2-tall corridor, so
  // the anchor lands the bot inside the seal. If the head's floor became
  // the chest, shift the whole bed one cell toward the plug
  let bedOk = false;
  const bedIt = bot.inventory.items().find((i) => /_bed$/.test(i.name) && !/bedrock/.test(i.name));
  const homeHot = posInCamp(deep, bedHazardZones(bot, state), 100);
  if (bedIt && homeHot) log?.("[home] pocket sits in a kill ring — bed stays in the bag");
  if (bedIt && !state.home?.claimed && !homeHot) {
    try {
      const clear = (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name === "air";
      const solid = (x, y, z) => {
        const b = bot.blockAt(new Vec3(x, y, z));
        return b && !/air|water|lava/.test(b.name);
      };
      let hx = deep.x, hz = deep.z, fx = deep.x - px, fz = deep.z - pz;
      if (!solid(hx, deep.y - 1, hz)) {
        hx = fx; hz = fz; fx = deep.x - 2 * px; fz = deep.z - 2 * pz;
      }
      if (
        clear(hx, deep.y, hz) && clear(hx, deep.y + 1, hz) &&
        clear(fx, deep.y, fz) && clear(fx, deep.y + 1, fz) &&
        solid(hx, deep.y - 1, hz) && solid(fx, deep.y - 1, fz)
      ) {
        // the bed's foot lands on the far side of the player's facing —
        // face toward the plug so the foot doesn't overshoot the corridor
        await bot.look(Math.atan2(px, pz), 0, true).catch(() => {});
        const pl = await executeAction(
          bot,
          { type: "place", item: bedIt.name, x: hx, y: deep.y, z: hz, face: "top", timeoutMs: 8000 },
          mcData
        ).catch(() => ({ ok: false }));
        if (pl.ok) {
          const bb = bot.findBlock?.({ matching: (b) => b && b.name.endsWith("_bed"), maxDistance: 6 });
          if (bb) {
            await pt(Promise.resolve(bot.activateBlock(bb)), 6000, "claim bed").catch(() => {});
            bedOk = true;
            log?.(`[home] bed claimed inside the seal @${hx},${deep.y},${hz}`);
            myBedRecord(bb.position);
          }
        }
      }
    } catch {
      /* bed is best-effort */
    }
  }
  if (chestOk || bedOk) {
    state.home = {
      x: deep.x,
      y: deep.y,
      z: deep.z,
      dir: [px, pz],
      seal: (sealedCells || []).map((c) => ({ x: c.x, y: c.y, z: c.z })),
      claimed: bedOk,
      at: Date.now(),
    };
    homeSaveFile(state.home);
    // a claimed pocket is the base — spawn-proof it while we sit here:
    // coal+sticks → torches on the darkest floor cells of room and mouth
    await ensureTorches(bot, mcData, 8).catch(() => {});
    await lightArea(bot, mcData, log, 5, 4).catch(() => 0);
    return true;
  }
  return false;
}

export async function burrowForNight(bot, mcData, log, force = false, _depth = 0, state = null) {
  const burrowDiedAt0 = state?._diedAt || 0;
  const tod = bot.time?.timeOfDay;
  if (!force && (tod == null || tod < 12541)) return false;
  // sheltering is impossible while swimming — every riser cell is water.
  // Get to shore first; only then does the column/pocket search mean anything
  const inCell = bot.blockAt(bot.entity.position.floored());
  const underCell = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
  // 1-deep wading over solid ground (the flooded flats around spawn) is not
  // open water — surfacing there just burned the whole shelter window
  const deepWater = /water|kelp|seagrass|bubble/.test(underCell?.name || "") || underCell?.boundingBox !== "block";
  if ((inCell?.name === "water" || /kelp|seagrass/.test(inCell?.name || "")) && deepWater) {
    // surfaceForAir, not swimToLand: underground a flooded cave has no
    // shore within reach — the land swim drowned the bot at y=13. Climb a
    // ceiling/air pocket first; the land scan stays as its fallback
    log?.("[burrow] in open water — surfacing for air");
    await surfaceForAir(bot, mcData, log, state).catch(() => {});
  }
  // a creeper inside ~16m outranges the whole prep window: the separation
  // sprint buys ~4s, then the bot stands still punching logs for 60s while
  // it re-approaches. Abort prep so the loop sprints again instead of
  // building into the blast — two spawn-camp deaths came from exactly this.
  const nearestCreeper = () => {
    let bomb = null;
    let dist = Infinity;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity) continue;
      if (!/creeper/.test(String(e.name || "").toLowerCase())) continue;
      const d = e.position.distanceTo(bot.entity.position);
      if (d < dist) {
        dist = d;
        bomb = e;
      }
    }
    return { bomb, dist };
  };
  // 16m is the slow-prep abort (punching logs, pillaring). Fuse range is ~3m.
  const creeperClose = () => nearestCreeper().dist < 16;
  // Food at 0 cannot sprint, and a creeper matches walk speed. Aborting every
  // burrow inside 16m just orbits the same creeper all night. Inside fuse
  // range, bail. Between 6 and 16, drop a 2-high wall on the cell toward it
  // and keep digging behind that wall.
  {
    const { bomb, dist } = nearestCreeper();
    if (bomb && dist < 6) {
      log?.("[burrow] creeper closing — aborting prep");
      return false;
    }
    if (bomb && dist < 16) {
      const me = bot.entity.position;
      const adx = bomb.position.x - me.x;
      const adz = bomb.position.z - me.z;
      const wx = Math.abs(adx) >= Math.abs(adz) ? Math.sign(adx) || 1 : 0;
      const wz = wx === 0 ? Math.sign(adz) || 1 : 0;
      const feetW = bot.entity.position.floored();
      const cubeName = () => {
        const hit = bot.inventory.items().find((i) => {
          if (mcData.blocksByName[i.name]?.boundingBox !== "block") return false;
          return /^(dirt|grass_block|coarse_dirt|podzol|rooted_dirt|mud|cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|netherrack|sand|gravel)$/.test(i.name) ||
            /_planks$/.test(i.name);
        });
        return hit?.name || null;
      };
      if (!cubeName()) {
        const side = bot.blockAt(feetW.offset(-wx || 1, 0, wx ? 0 : -wz || 1));
        if (side && /dirt|grass_block|sand|gravel|podzol|coarse_dirt|mud/.test(side.name)) {
          await executeAction(
            bot,
            { type: "dig", x: side.position.x, y: side.position.y, z: side.position.z, timeoutMs: 4000, forceDig: true },
            mcData
          ).catch(() => {});
          await sleep(350);
        }
      }
      const item = cubeName();
      let placed = 0;
      if (item) {
        for (const dy of [0, 1]) {
          const cell = bot.blockAt(feetW.offset(wx, dy, wz));
          if (!cell || !/^(air|cave_air|void_air)$/.test(cell.name)) continue;
          const r = await executeAction(
            bot,
            { type: "place", item, x: cell.position.x, y: cell.position.y, z: cell.position.z, face: "top", timeoutMs: 4000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (r.ok) placed++;
        }
      }
      if (placed) log?.(`[burrow] walled creeper @${dist.toFixed(0)}m (${placed})`);
    }
  }
  // a failed dig leaves the bot standing exposed — relocate to a different
  // patch of ground and try the whole burrow again instead of giving up
  let triedLogs = false;
  // bare-handed underground nothing can ever seal: every wall is undiggable
  // and no soft site scans. The only ground a bare hand can still burrow
  // into is surface dirt — climb to a skylit block first
  const climbToDaylight = async () => {
    const sky = bot.findBlocks({
      matching: (b) => {
        const bb = b?.position ? b : bot.blockAt(b);
        return bb && (bb.skyLight ?? 0) >= 8;
      },
      maxDistance: 56,
      count: 1,
    });
    if (!sky.length) return false;
    try {
      await executeAction(
        bot,
        { type: "goto", x: sky[0].x + 0.5, y: sky[0].y + 1, z: sky[0].z + 0.5, range: 2, timeoutMs: 20000 },
        mcData
      );
      return true;
    } catch {
      return false;
    }
  };
  const retryElsewhere = async (why) => {
    if (_depth >= 4) return false;
    log?.(`[burrow] ${why} — relocating`);
    const p = bot.entity.position.floored();
    // empty-handed on hard ground: nothing diggable and no blocks to
    // pillar with — every relocate repeats the same failure. Punch a few
    // logs once: logs count as solid for the pillar fallback and craft
    // into planks/sticks on the spot.
    if (!triedLogs) {
      triedLogs = true;
      const hasMat = bot.inventory
        .items()
        .some((i) => !!mcData.blocksByName[i.name]);
      if (!hasMat) {
        try {
          await punchNearbyLogs(bot, mcData, 4, null);
        } catch {
          /* no tree in reach — fall through to the relocate */
        }
      }
    }
    const bareHands = !bot.inventory.items().some((i) => /pickaxe/.test(i.name));
    const headSky =
      bot.blockAt(bot.entity.position.floored().offset(0, 1, 0))?.skyLight ?? 0;
    if (
      _depth >= 2 &&
      bareHands &&
      headSky < 4 &&
      Date.now() - (state?._burrowSurfacedAt || 0) > 600000
    ) {
      if (state) state._burrowSurfacedAt = Date.now();
      log?.("[burrow] bare-handed underground — climbing to daylight");
      await climbToDaylight();
    }
    // a bare-handed bot can only shelter in soft ground — head for the
    // nearest diggable surface block instead of wandering blindly
    let target = null;
    try {
      const campsHere = state ? campZonesFor(bot, state) : [];
      const hostilesNear = Object.values(bot.entities || {}).filter((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || "").toLowerCase();
        return (
          (e.kind === "Hostile mobs" && e.name !== "enderman") ||
          /zombie|skeleton|creeper|spider|husk|drowned|stray|slime|phantom|pillager|vex|witch/.test(n)
        );
      });
      const soft = bot.findBlocks({
        matching: (b) => {
          const bb = b?.position ? b : bot.blockAt(b);
          if (!bb || bb.name === "air" || /leaves|_log|water|lava/.test(bb.name)) return false;
          // a diggable site inside a kill ring or within trident/bow range of a
          // camper is the relocate-death: the build spends ~15-30s in the open
          // where it landed. Only seal where the ground is diggable AND quiet
          if (campsHere.length && posInCamp(bb.position, campsHere)) return false;
          if (hostilesNear.some((h) => h.position.distanceTo(bb.position) < 26)) return false;
          const a1 = bot.blockAt(bb.position.offset(0, 1, 0));
          const a2 = bot.blockAt(bb.position.offset(0, 2, 0));
          if (a1?.name !== "air" || a2?.name !== "air") return false;
          // two diggable cells below too — grass-over-stone tops dig one
          // layer then stall on the same mountain that just failed
          if (!(diggable(bb) && diggable(bot.blockAt(bb.position.offset(0, -1, 0))) && diggable(bot.blockAt(bb.position.offset(0, -2, 0))))) return false;
          // at least one side carves a depth-2 pocket — a diggable column
          // ringed by stone walls is a guaranteed seal(undiggable) fail —
          // OR one staircase direction for the pillar fallback: bridge cell
          // walkable, riser air-or-clearable. Bare-handed on a stone hillside
          // every riser is stone and the pillar looped "riser-blocked" forever
          const pocketDir = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) =>
            [1, 2].every((i) =>
              [1, 2].every((dy) =>
                diggable(bot.blockAt(bb.position.offset(dx * i, dy, dz * i)))
              )
            )
          );
          if (pocketDir) return true;
          return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => {
            const fl = bot.blockAt(bb.position.offset(dx, -1, dz));
            const br = bot.blockAt(bb.position.offset(dx, 0, dz));
            const ri = bot.blockAt(bb.position.offset(dx, 1, dz));
            if (!fl || fl.name === "air" || /water|lava/.test(fl.name)) return false;
            if (!br || !/air|short_grass|tall_grass|snow_layer/.test(br.name)) return false;
            return ri && (ri.name === "air" || diggable(ri));
          });
        },
        maxDistance: 40,
        count: 6,
      });
      if (soft.length) target = soft[0];
    } catch {
      /* find failed — fall back to directional wander */
    }
    if (target) {
      // a pathfinder goto while a shooter is in range is the relocate death —
      // it stands still planning then walks at 4.3m/s. Sprint the leg instead:
      // instant, ~5.6m/s, and slides off obstacles. Only when clear is the
      // (slower, precise) walk worth it
      const danger = Object.values(bot.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || "").toLowerCase();
        const hostile =
          e.kind === "Hostile mobs" && e.name !== "enderman" ||
          /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n);
        return hostile && e.position.distanceTo(bot.entity.position) < 34;
      });
      if (danger) {
        const yaw = Math.atan2(-(target.x - bot.entity.position.x), -(target.z - bot.entity.position.z));
        bot.setControlState("sprint", true);
        bot.setControlState("forward", true);
        const ts = Date.now();
        while (Date.now() - ts < 5000) {
          bot.look(yaw + (Math.random() - 0.5) * 0.5, 0, true);
          bot.setControlState("jump", Date.now() % 700 < 350);
          await sleep(260);
        }
        bot.setControlState("jump", false);
        bot.setControlState("forward", false);
        bot.setControlState("sprint", false);
      } else {
        try {
          await executeAction(
            bot,
            { type: "goto", x: target.x + 0.5, y: target.y + 1, z: target.z + 0.5, range: 1, timeoutMs: 15000 },
            mcData
          );
        } catch {
          /* move didn't land — try the burrow from wherever we are */
        }
      }
    } else {
      // memory beats a blind hop: spots where logs were punched before
      // grew on diggable dirt — walk toward the closest one when in reach
      const site = (state?.logSites || [])
        .map((s) => ({ s, d: Math.hypot(s.x - p.x, s.z - p.z) }))
        .filter((e) => e.d > 24 && e.d < 160)
        .sort((a, b) => a.d - b.d)[0]?.s;
      if (site) {
        try {
          await executeAction(
            bot,
            { type: "goto", x: site.x + 0.5, y: site.y, z: site.z + 0.5, range: 3, timeoutMs: 12000 + _depth * 8000 },
            mcData
          );
        } catch {
          /* move didn't land — try the burrow from wherever we are */
        }
      } else {
        // a bare-handed bot on rock has no shelter option but soft ground —
        // 18m hops never leave a mountain ridge; escalate the wander with
        // depth so each failure travels meaningfully farther
        const hop = 18 + _depth * 24;
        const dirs = [
          [hop, 0],
          [-hop, 0],
          [0, hop],
          [0, -hop],
        ];
        const [rx, rz] = pickDryDir(bot, dirs);
        try {
          await executeAction(
            bot,
            { type: "goto", x: p.x + rx + 0.5, y: p.y, z: p.z + rz + 0.5, range: 3, timeoutMs: 12000 + _depth * 8000 },
            mcData
          );
        } catch {
          /* move didn't land — try the burrow from wherever we are */
        }
      }
    }
    // the landing spot matters more than the dig attempt: a hostile standing
    // at the new site kills the bot mid-carve every time. Keep hopping
    // instead of burrowing under the camper — bounded: a camper that
    // follows forever must not recurse forever
    state = state || {};
    state._camperHops = state._camperHops || 0;
    const camperNow = findHostile(bot, 12);
    // stand-and-fight: an armed bot at sane hp turns the tables instead of
    // hopping forever — a melee camper inside ~6m is a 2-crit kill with a
    // stone axe, and every naked flee-to-death on a mob-dense seed came from
    // running this exact situation. Shooters excluded: trading arrows with a
    // skeleton loses. One shot per site — a failed fight still hops/flees.
    if (
      camperNow &&
      !state._camperFought &&
      Number(bot.health) > 10 &&
      bot.inventory.items().some((i) => /sword|_axe/.test(i.name)) &&
      /zombie|spider|husk|zombie_villager|drowned|silverfish|creeper|enderman|piglin|wolf|bee/.test(String(camperNow.name || "").toLowerCase()) &&
      camperNow.position.distanceTo(bot.entity.position) < 7
    ) {
      state._camperFought = true;
      log?.(`[burrow] camper ${camperNow.name} in reach — counter-attacking instead of hopping`);
      const f = await executeAction(
        bot,
        { type: "combat", mob: camperNow.name, maxDistance: 10, timeoutMs: 14000, fleeAtHealth: 6 },
        mcData
      ).catch(() => ({ ok: false }));
      if (f.ok) {
        log?.(`[burrow] camper down — burrowing on its spot`);
        state._camperHops = 0;
      } else {
        log?.(`[burrow] counter-attack failed (${f.message || "?"}) — back to hopping`);
      }
    }
    if (camperNow && state._camperHops < 3) {
      state._camperHops += 1;
      log?.("[burrow] camper followed — keep hopping");
      return retryElsewhere("camper at site");
    }
    // hops never lose a follower — the only way to break contact is to
    // out-sprint it (zombie 2.3m/s vs sprint ~5.6). Hard sprint, then try
    // the burrow again at the far site; digging in place with a mob inside
    // reach is exactly the mid-carve death loop
    if (camperNow && !state._camperFled) {
      state._camperFled = true;
      log?.("[burrow] camper sticky — hard sprint to break contact");
      try {
        const away = bot.entity.position.minus(camperNow.position);
        const yaw = Math.atan2(-away.x, -away.z);
        bot.setControlState("sprint", true);
        bot.setControlState("forward", true);
        const t0 = Date.now();
        while (Date.now() - t0 < 10000) {
          bot.look(yaw, 0, true);
          bot.setControlState("jump", Date.now() % 800 < 400);
          await sleep(160);
        }
        bot.setControlState("forward", false);
        bot.setControlState("sprint", false);
        bot.setControlState("jump", false);
      } catch {
        /* best effort — retry wherever we landed */
      }
      state._camperHops = 0;
      return retryElsewhere("fled camper");
    }
    if (camperNow && state._camperFled) {
      return { ok: false, reason: "camper kept up through the flee" };
    }
    return burrowForNight(bot, mcData, log, force, _depth + 1, state);
  };
  // re-fetched lazily — a bare-handed start has nothing, but digging the
  // pocket itself drops dirt/blocks that can then seal the doorway
  // only full-cube blocks can carry a pillar or a doorway wall — torches,
  // saplings and other "empty" bounding-box items place but support nothing
  const isCube = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
  // seal/pillar material: prefer real terrain blocks. Tile entities and
  // interactables (furnace, chest, workbenches, bed, tnt) are full cubes but
  // place unreliably — oriented placement gets refused or silently dropped
  const SEAL_BAD =
    /furnace|chest|barrel|table|bed$|sign|skull|_head$|banner|campfire|piston|observer|dispenser|dropper|hopper|jukebox|note_block|beehive|bee_nest|spawner|shulker|ender|tnt|lectern|lodestone|respawn_anchor|bell|grindstone|stonecutter|loom|smithing|fletching|cartography|command_block|structure|jigsaw|portal|chorus|slime_block|honey|magma|ice$|snow$|pointed|conduit|beacon|composter|cauldron|brewing|enchanting|sculk|frame|soul_campfire|decorated_pot|trial|vault|crafter/;
  const SEAL_RANK = [
    /^(dirt|grass_block|coarse_dirt|podzol|rooted_dirt|mud|clay|sand|red_sand|gravel)$/,
    /^(cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|netherrack|blackstone|basalt|sandstone|red_sandstone|dirt_path)$/,
    /bricks?$|terracotta|concrete$/,
    /_log$|_stem$|_wood$|_hyphae$|planks/,
  ];
  const refreshSolid = () => {
    // always re-find: items() hands out fresh objects, the old ref's count
    // never updates — a fully-consumed stack would still look usable
    const items = bot.inventory.items().filter(isCube);
    for (const re of SEAL_RANK) {
      const m = items.find((i) => re.test(i.name) && !SEAL_BAD.test(i.name));
      if (m) {
        solid = m;
        return solid;
      }
    }
    // wool is the bed (3 black wool went into a shaft cap while the
    // bot held planks for the bed) — only when nothing else is left
    solid = items.find((i) => !SEAL_BAD.test(i.name) && !/wool$/.test(i.name)) ||
      items.find((i) => !SEAL_BAD.test(i.name)) || items[0] || null;
    return solid;
  };
  let solid = null;
  refreshSolid();
  const danger = (b) => !b || /air|lava|water|magma_block|bedrock/.test(b.name);
  // diggable = terrain the bot can actually break with what it carries —
  // mineflayer's b.diggable doesn't account for harvestTools, so check by
  // name class: a small set is always hand-breakable, everything else
  // (stone/ore/bricks) needs a pickaxe in inventory
  const diggable = (b) => diggableBlock(bot, b);
  // safe() = usable daylight and no hostile within 28 (creepers/spiders
  // don't burn, spawn-campers outlast sunrise; a crawler at ~20m still
  // sprints in and kills the exit — 16m was too small to hold through)
  const safe = () => {
    const t = bot.time?.timeOfDay;
    // null time = unread clock, not daytime — a stale time read once let
    // the bot unseal at true night straight into the camper it hid from.
    // tod 9500-12541 is the last ~2.5min of day: unsealing there buys
    // seconds of light then throws the bot into the dusk mob wave — hold
    // the shelter through the night and release at the real dawn instead
    if (t == null || t >= 9500) return false;
    // tod 0-600 is the first 30s of dawn. The night pack is still standing
    // and an unarmed exit walks into it (zombie at tod=14).
    if (t < 600) return false;
    return !Object.values(bot.entities || {}).some((e) => {
      if (!e?.position || e === bot.entity) return false;
      const n = String(e.name || e.displayName || "").toLowerCase();
      const hostile =
        e.kind === "Hostile mobs" && e.name !== "enderman" ||
        /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n);
      if (!hostile) return false;
      // cave mobs 25-30 blocks BELOW the pocket (zombie y35, skeleton y31 vs
      // bot y61) kept the 3D <40m test true all day and the hold burned the
      // whole morning — a mob that far down can't reach a surface pocket
      const me = bot.entity.position;
      const dy = Math.abs(e.position.y - me.y);
      const dh = Math.hypot(e.position.x - me.x, e.position.z - me.z);
      if (dy > 10 && dh > 8) return false;
      // A cave skeleton does not burn. "No line of sight" was the seal wall,
      // and opening it at 1 hp is the shot at y=42. Hold while one is near.
      const ranged = /skeleton|stray|pillager|witch/.test(n);
      if (me.y < 60 && ranged && dh < 24 && dy < 12) return true;
      const d = e.position.distanceTo(me);
      if (d < 16) return true;
      if (d >= 40) return false;
      // 16-40m: only an exit-blocker when it can see the exit line — a
      // drowned in the basin lake or a zombie sealed behind cave walls
      // holds the pocket for the whole day otherwise; releasing at dawn
      // out-runs it anyway. canSeeBlock on the head cell is the LOS proxy
      // (mineflayer has no canSeeEntity)
      const head = bot.blockAt(e.position.floored().offset(0, 1, 0)) || bot.blockAt(e.position.floored());
      return head ? (bot.canSeeBlock?.(head) ?? true) : true;
    });
  };
  // Standing on jungle canopy: every candidate column below is leaves —
  // drop through the foliage to the real ground first (leaves break
  // instantly even by hand)
  for (let i = 0; i < 18; i++) {
    const p = bot.entity.position.floored();
    const under = bot.blockAt(p.offset(0, -1, 0));
    if (!under || !/leaves$/.test(under.name)) break;
    const d = await executeAction(
      bot,
      { type: "dig", x: under.position.x, y: under.position.y, z: under.position.z, timeoutMs: 4000 },
      mcData
    );
    if (!d.ok) break;
    await sleep(120);
  }
  // Bare-handed respawn: nothing to cap/brim/pillar with — every downstream
  // shelter dies mid-build (solids<8 and no pick means stone ground is
  // untouchable too). One bounded log punch buys all of it back — run it
  // BEFORE the pickaxe recraft so the wood can become planks+sticks+pick.
  const solidsHere = () =>
    bot.inventory.items().reduce((n, i) => n + (mcData.blocksByName[i.name] ? i.count : 0), 0);
  if (solidsHere() < 8) {
    // soft ground is its own shelter material: the grave digs 3 dirt out of
    // the column it stands on and caps with one of them — zero inventory.
    // A stone-surfaced respawn can't do that, so only there does the bare
    // fist go punch a log while the camper closes (the spawn-camp deaths
    // all died standing in the punch, not the dig)
    const SOFTGROUND =
      /^(dirt|grass_block|coarse_dirt|podzol|rooted_dirt|mud|clay|sand|red_sand|gravel|farmland|dirt_path|mycelium|snow_block|soul_sand|soul_soil|mangrove_roots|moss_block)$|leaves$/;
    const fp = bot.entity.position.floored();
    const softNear = [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ].some(([dx, dz]) => {
      try {
        return SOFTGROUND.test(bot.blockAt(fp.offset(dx, -1, dz))?.name || "");
      } catch {
        return false;
      }
    });
    if (!softNear) {
      // stone underfoot: the fist can't dig its own grave here and punching a
      // log for lid material is ~25s standing still (a mob on the fuse kills
      // inside that window). If diggable dirt sits within ~26m, walking there
      // and grave-digging (~5s, moving) beats the punch outright
      const softFar = bot.findBlock({
        matching: (b) => b && SOFTGROUND.test(b.name || ""),
        maxDistance: 26,
        // the shaft goes to -6 — surface dirt over stone still won't dig
        useExtraInfo: (b) =>
          SOFTGROUND.test(bot.blockAt(b.position.offset(0, -1, 0))?.name || "") &&
          SOFTGROUND.test(bot.blockAt(b.position.offset(0, -2, 0))?.name || ""),
      });
      if (softFar && !creeperClose()) {
        log?.("[burrow] stone underfoot — walking to diggable dirt for the grave");
        await executeAction(
          bot,
          {
            type: "goto",
            x: softFar.position.x,
            y: softFar.position.y + 1,
            z: softFar.position.z,
            range: 0,
            timeoutMs: 15000,
          },
          mcData
        ).catch(() => {});
      } else {
        const trunk = bot.findBlock({
          matching: (b) => b && WOOD_SRC.test(b.name || ""),
          // one log is the whole recovery ladder (table→planks→sticks→pick), so
          // scan far — a 90m walk beats sealing forever naked when the basin
          // around spawn has been logged out
          maxDistance: 90,
        });
        if (trunk) {
          if (creeperClose()) {
            log?.("[burrow] creeper closing — aborting prep");
            return false;
          }
          log?.("[burrow] bare-handed — punching a log for shelter material");
          await pt(punchNearbyLogs(bot, mcData, 4, state), 25000, "log punch").catch(() => null);
        }
      }
    }
  }
  // a broken pickaxe makes every stone column undiggable underground —
  // recraft before scanning so y<0 depth isn't mistaken for unworkable ground
  if (creeperClose()) {
    log?.("[burrow] creeper closing — aborting prep");
    return false;
  }
  // recraft also upgrades: a held WOODEN pickaxe with cobble in the bag is
  // a fragile descent tool — ensurePickaxe swaps it to stone before the
  // night shift ever trusts it with the staircase (the y=58 break)
  const woodenHeld = bot.inventory.items().some((i) => /^(wooden|golden)_pickaxe$/.test(i.name));
  const cobbleForStone = bot.inventory.items().some((i) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name) && i.count >= 3);
  // fast-bail on a naked respawn: a pickaxe needs a table (4 planks) which
  // needs a log — with zero logs/planks/table reach there is nothing to
  // recraft from, so skip the sure-fail attempt instead of burning the window
  const canMakePick =
    countItem(bot, CRAFTABLE_LOG) >= 1 ||
    countItem(bot, (i) => i.name.includes("planks")) >= 4 ||
    !!bot.findBlock?.({ matching: (b) => b && b.name === "crafting_table", maxDistance: 6 });
  if ((!hasPickaxe(bot) || (woodenHeld && cobbleForStone)) && (cobbleForStone || canMakePick)) {
    const pk = await ensurePickaxe(bot, mcData).catch((e) => ({ ok: false, message: String(e?.message || e) }));
    if (pk?.ok) log?.("[burrow] recrafted pickaxe — stone diggable again");
    else log?.(`[burrow] pickaxe recraft failed: ${pk?.message || "?"}`);
  }
  // a sealed night is the safest place on a hostile seed to come up armed —
  // bare fists lose every mob trade at hp<20, and a wooden sword (2 planks +
  // 1 stick) turns the dawn exit into something that fights a zombie for its
  // flesh instead of starving to it. Run the full chain on whatever logs the
  // log-punch above left in the bag; a table is already up from the recraft.
  if (
    !hasAny(bot, ["wooden_sword", "stone_sword", "iron_sword", "diamond_sword", "netherite_sword", "wooden_axe", "stone_axe", "iron_axe", "diamond_axe", "netherite_axe"]) &&
    (countItem(bot, CRAFTABLE_LOG) >= 1 || countItem(bot, (i) => i.name.includes("planks")) >= 3)
  ) {
    await ensurePlanks(bot, mcData, 4).catch(() => {});
    if (countItem(bot, "stick") < 1) await ensureCraft(bot, mcData, "stick", 4).catch(() => {});
    const wpn =
      countItem(bot, "cobblestone") >= 3 || countItem(bot, "cobbled_deepslate") >= 3
        ? await ensureCraft(bot, mcData, "stone_sword", 1).catch(() => ({ ok: false }))
        : await ensureCraft(bot, mcData, "wooden_sword", 1).catch(() => ({ ok: false }));
    if (wpn?.ok) log?.("[burrow] crafted a weapon — exits armed");
  }
  // Try up to 9 candidate spots for a dig-down column: here, then east, west,
  // south, north at 3 and 6 blocks — the ground must be solid to -6.
  let entry = bot.entity.position.floored();
  let spot = null;
  for (const [mx, mz] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3], [6, 0], [-6, 0], [0, 6], [0, -6]]) {
    const p = bot.entity.position.floored();
    const under = bot.blockAt(p.offset(0, -1, 0));
    if (danger(under)) {
      if (mx || mz) {
        try {
          await executeAction(
            bot,
            { type: "goto", x: p.x + mx + 0.5, y: p.y, z: p.z + mz + 0.5, range: 0.6, timeoutMs: 5000 },
            mcData
          );
        } catch {
          /* can't move — next candidate */
        }
      }
      continue;
    }
    // the shaft digs only 3 cells (-1..-3) and lands on a floor at -4 —
    // demanding diggable to -6 rejected most plains columns (stone starts
    // at -4/-5) and forced the slow pillar path. -1..-3 must be diggable;
    // -4 must merely exist and be non-dangerous. Logs/leaves are a tree
    // trunk, not ground.
    let solidCol = true;
    for (let dy = -1; dy >= -4; dy--) {
      const b = bot.blockAt(p.offset(0, dy, 0));
      const ok = dy >= -3 ? diggable(b) : b && b.name !== "air" && !danger(b);
      if (!ok || TREE.test(b?.name || "")) {
        solidCol = false;
        break;
      }
    }
    // the shaft is capped only on top — an open cell beside it at depth is a
    // sideways doorway: a cave sharing the shaft wall lets mobs melee through
    // it. The zombie that killed inside a 'sealed' shelter dropped in exactly
    // this way — every lateral cell down the shaft must stay solid
    if (solidCol) {
      const LAT_OPEN = /air|cave_air|void_air|water|bubble|kelp|seagrass|lava/;
      for (const [qx, qz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (const dy of [-1, -2, -3]) {
          const s = bot.blockAt(p.offset(qx, dy, qz));
          if (!s || LAT_OPEN.test(s.name)) {
            solidCol = false;
            break;
          }
        }
        if (!solidCol) break;
      }
    }
    if (solidCol) {
      spot = bot.entity.position.floored();
      break;
    }
    if (mx || mz) {
      try {
        await executeAction(
          bot,
          { type: "goto", x: p.x + mx + 0.5, y: p.y, z: p.z + mz + 0.5, range: 0.6, timeoutMs: 5000 },
          mcData
        );
      } catch {
        /* next candidate */
      }
    }
  }
  // wall-carve only works when a diggable wall actually exists next to the
  // bot — on open rocky ground (bare hands vs stone) every carve cell is
  // air or undiggable and the pocket is guaranteed to fail; in that case the
  // pillar fallback is the only shelter that needs no digging
  const wallViable = () => {
    const p = bot.entity.position.floored();
    for (const [px, pz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let ok = true;
      for (let i = 1; i <= 2; i++) {
        if (
          !diggable(bot.blockAt(p.offset(px * i, 0, pz * i))) ||
          !diggable(bot.blockAt(p.offset(px * i, 1, pz * i)))
        ) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  };
  let dug = 0;
  let needsShaft = true;
  if (!spot && refreshSolid() && wallViable()) {
    // no diggable column — we're deep in a tunnel or on undiggable floor.
    // The tunnel wall itself is the burrow: carve a sideways pocket at
    // ground level (all diggable stone) instead of digging a shaft first
    spot = bot.entity.position.floored();
    needsShaft = false;
    log?.("[burrow] no safe column — carving into tunnel wall");
  }
  if (!spot) {
    // a pillar is NOT cover from a ranged camper — a skeleton shoots you off
    // the top before it finishes. With a shooter in range the only working
    // move is to keep sprinting and break line of sight (arrows whiff a
    // sprint-jumping target past ~25m); a melee-only camp is what pillars beat
    const rangedNear = Object.values(bot.entities || {}).some(
      (e) =>
        e?.position &&
        (e.kind === "Hostile mobs" && e.name !== "enderman" || /skeleton|stray|witch|pillager|drowned|phantom|blaze|ghast|shulker/.test(String(e.name || ""))) &&
        /skeleton|stray|witch|pillager|drowned|phantom|blaze|ghast|shulker/.test(String(e.name || "")) &&
        e.position.distanceTo(bot.entity.position) < 36
    );
    if (rangedNear) {
      // A wall on the shooter's bearing breaks its line of sight in ~2s —
      // cheap enough to try before fleeing (which loses on open plains: the
      // skeleton just tracks and shoots the running target). If the wall
      // can't go up we keep the old answer and stay mobile.
      const shooter = Object.values(bot.entities || {}).find(
        (e) =>
          e?.position &&
          /skeleton|stray|witch|pillager|drowned|phantom|blaze|ghast|shulker/.test(String(e.name || "")) &&
          e.position.distanceTo(bot.entity.position) < 36
      );
      let walled = false;
      if (shooter) {
        const feet0 = bot.entity.position.floored();
        const vx = shooter.position.x - bot.entity.position.x;
        const vz = shooter.position.z - bot.entity.position.z;
        const [bx, bz] = Math.abs(vx) >= Math.abs(vz) ? [Math.sign(vx) || 1, 0] : [0, Math.sign(vz) || 1];
        let solid0 = refreshSolid();
        if (!solid0) {
          // empty hands can't wall — but a bare hand still breaks dirt in
          // ~1s, so harvest a few cells at our feet for wall material first
          // (the skeleton-shot pillar deaths all had solid0=null here)
          for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) {
            if (refreshSolid()) break;
            const c = bot.blockAt(feet0.offset(ox, -1, oz));
            if (!c || !HAND_DIGGABLE.test(c.name)) continue;
            await executeAction(
              bot,
              { type: "dig", x: c.position.x, y: c.position.y, z: c.position.z, timeoutMs: 4000 },
              mcData
            ).catch(() => ({ ok: false }));
          }
          solid0 = refreshSolid();
        }
        if (solid0) {
          try {
            await pt(bot.equip(solid0, "hand"), 6000, "equip-wall");
            for (let t = 0; t < 10 && !bot.heldItem; t += 1) await sleep(80);
            if (bot.heldItem) {
              for (let dy = 0; dy < 3; dy += 1) {
                const ref = bot.blockAt(feet0.offset(bx * 2, dy - 1, bz * 2));
                const dst = bot.blockAt(feet0.offset(bx * 2, dy, bz * 2));
                if (!ref || ref.name === "air" || !dst || dst.name !== "air") continue;
                const okPlace = await executeAction(
                  bot,
                  { type: "place", item: solid0.name, x: dst.position.x, y: dst.position.y, z: dst.position.z, timeoutMs: 3000 },
                  mcData
                ).catch(() => ({ ok: false }));
                if (!okPlace.ok) break;
                walled = true;
              }
            }
          } catch {
            /* wall best-effort */
          }
        }
      }
      log?.(
        walled
          ? "[burrow] LOS wall up vs ranged camper — holding behind it"
          : "[burrow] no wall vs ranged camper — not pillaring into the shot"
      );
      if (walled && state) state._shooterFlees = 0;
      if (walled) {
        // The pillar climb is a clean crossbow shot. Stay at ground level
        // behind the wall until the shooter leaves or a short hold ends.
        const holdT = Date.now();
        while (Date.now() - holdT < 20000) {
          const still = Object.values(bot.entities || {}).some(
            (e) =>
              e?.position &&
              /skeleton|stray|witch|pillager|drowned|phantom|blaze|ghast|shulker/.test(String(e.name || "")) &&
              e.position.distanceTo(bot.entity.position) < 36
          );
          if (!still) break;
          await sleep(400);
        }
        return true;
      }
      if (!walled) {
        // The pathfinder goto here blocked the event loop for hours: the
        // 22s timeout never ran. Walk on controls for five seconds instead.
        const ex = bot.entity.position;
        const sx = ex.x - (shooter?.position.x ?? ex.x);
        const sz = ex.z - (shooter?.position.z ?? ex.z);
        const n = Math.hypot(sx, sz) || 1;
        if (state) state._shooterFlees = (state._shooterFlees || 0) + 1;
        log?.(`[burrow] no wall vs shooter — stepping away (${state?._shooterFlees || 1})`);
        const yaw = Math.atan2(-(sx / n), -(sz / n));
        try { bot.pathfinder?.setGoal(null); } catch { /* already clear */ }
        bot.look(yaw, 0, true);
        bot.setControlState("forward", true);
        bot.setControlState("sprint", (bot.food ?? 0) > 6);
        bot.setControlState("jump", true);
        const fleeT = Date.now();
        while (Date.now() - fleeT < 5000) {
          bot.look(yaw, 0, true);
          await sleep(200);
        }
        bot.clearControlStates();
        return false;
      }
    }
    // a pillar needs open sky — under a solid lid every riser comes back
    // "no headroom" and each relocate just finds another roofed column.
    // Bare-handed the lid can't be dug through either (stone-tier needs a
    // pickaxe), so the only shelter left is the surface: climb to daylight
    // first instead of looping doomed pillar attempts underground
    {
      const feetC = bot.entity.position.floored();
      let lid = null;
      for (let dy = 2; dy <= 7 && !lid; dy += 1) {
        const b = bot.blockAt(feetC.offset(0, dy, 0));
        if (b && !/air|cave_air|void_air|water|bubble_column|snow|tall_grass|grass|fern|vine|ladder/.test(b.name)) lid = b;
      }
      const pickless = !bot.inventory.items().some((i) => /pickaxe/.test(i.name));
      if (lid && pickless && !diggable(lid)) {
        log?.(`[burrow] ${lid.name} lid overhead — pillar impossible, climbing out`);
        if (await climbToDaylight()) return retryElsewhere("surfaced to daylight");
        log?.("[burrow] no way to the surface — no shelter possible here");
        return false;
      }
    }
    // last resort: pillar up where we stand — mobs can't climb 6+ blocks.
    // A pillager just shot the bot off this exact pillar. Refuse it while
    // any ranged mob can still see the climb.
    const shooterStill = Object.values(bot.entities || {}).some(
      (e) =>
        e?.position &&
        /skeleton|stray|witch|pillager|drowned|phantom|blaze|ghast|shulker/.test(String(e.name || "")) &&
        e.position.distanceTo(bot.entity.position) < 36
    );
    if (shooterStill) {
      log?.("[burrow] ranged camper — refusing the pillar");
      return false;
    }
    log?.("[burrow] no safe column — pillaring up");
    // refuge takes ~12 solids; raw logs are 1 block each. Crafting them to
    // planks (2x2, no table) quadruples the build budget on the spot
    const solidsCount = () =>
      bot.inventory.items().reduce((n, i) => n + (mcData.blocksByName[i.name] ? i.count : 0), 0);
    if (solidsCount() < 12 && countItem(bot, CRAFTABLE_LOG) >= 1) {
      try {
        await ensurePlanks(bot, mcData, 12);
      } catch {
        /* craft desync — pillar on raw logs if it comes to that */
      }
    }
    // a naked bot (post-death, fresh spawn) owns nothing to place — mine a
    // few hand-diggable terrain blocks right here and pillar with those
    const SOFT = /^(dirt|grass_block|sand|red_sand|gravel|farmland|dirt_path|mycelium|podzol|snow_block|clay|mud|coarse_dirt|rooted_dirt|soul_sand|soul_soil|mangrove_roots)$|leaves$/;
    const grabSoft = async () => {
      const feet = bot.entity.position.floored();
      const cands = [];
      for (let dx = -3; dx <= 3; dx += 1) {
        for (let dz = -3; dz <= 3; dz += 1) {
          for (let dy = -2; dy <= 1; dy += 1) {
            const b = bot.blockAt(feet.offset(dx, dy, dz));
            if (b && SOFT.test(b.name)) cands.push(b);
          }
        }
      }
      // prefer blocks NOT under our feet (digging the ground out drops us)
      cands.sort((a, b) => {
        const ua = a.position.y >= feet.y ? 1 : 0;
        const ub = b.position.y >= feet.y ? 1 : 0;
        return ub - ua || a.position.distanceSquared(feet) - b.position.distanceSquared(feet);
      });
      for (const b of cands.slice(0, 14)) {
        if (solidsCount() >= 14) break;
        try {
          await pt(bot.dig(b), 8000, "dig-soft", () => bot.stopDigging());
        } catch {
          /* keep grabbing the rest */
        }
        await sleep(250); // let the drop land in the pickup radius
      }
    };
    if (solidsCount() < 12) {
      await grabSoft();
      // bare stone yields nothing — the fist can't dig gravel. Walk to the
      // nearest dirt patch (same rule the grave path uses) and scavenge
      // there, or every pillar attempt starts empty and fails the same way
      if (solidsCount() < 12) {
        const softFar = bot.findBlock({ matching: (b) => b && SOFT.test(b.name || ""), maxDistance: 26 });
        if (softFar) {
          log?.("[burrow] no soft ground here — walking to a dirt patch for pillar material");
          await executeAction(
            bot,
            { type: "goto", x: softFar.position.x, y: softFar.position.y + 1, z: softFar.position.z, range: 1, timeoutMs: 12000 },
            mcData
          ).catch(() => {});
          await grabSoft();
        }
      }
    }
    let raised = 0;
    for (let i = 0; i < 7 && refreshSolid(); i++) {
      let ref = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
      if (!ref || ref.name === "air") {
        // burrow can trigger mid-hop/mid-knockback — the cell under the feet
        // is air until we land; wait briefly for grounding before giving up
        const waitGround = Date.now();
        while ((!ref || ref.name === "air") && Date.now() - waitGround < 2500) {
          await sleep(150);
          ref = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
        }
      }
      if (!ref || ref.name === "air") {
        log?.(`[burrow] pillar err: no ground under feet (inWater=${Boolean(bot.entity.isInWater)})`);
        break;
      }
      if (ref.name === "water" || /bubble_column|kelp|seagrass/.test(ref.name)) {
        // treading water: nothing stacks on a water surface — swim for a dry
        // column first, then the retry pillars on real ground. Bare-handed on
        // a lake under a camper this was burning 20s+ per refused attempt
        log?.("[burrow] feet in water — swimming for land before pillar");
        await swimToLand(bot, mcData, log, 20000, state).catch(() => {});
        break;
      }
      try {
        // fences/walls/panes seal a doorway fine, but their collision tops sit
        // ~1.5 blocks up — the jump-place window (feet ≥ ref+2) can't clear it
        // and every riser comes back "still air". Swap to a real cube first;
        // if nothing stackable remains the pillar would only burn the hop cap
        const NO_PILLAR = /_fence$|_fence_gate$|_wall$|_pane$|_bars$|_door$/;
        if (solid && NO_PILLAR.test(solid.name)) {
          const alt = bot.inventory
            .items()
            .find((i) => isCube(i) && !SEAL_BAD.test(i.name) && !NO_PILLAR.test(i.name));
          if (alt) solid = alt;
          else {
            log?.(`[burrow] pillar err: only ${solid.name} left — not stackable`);
            break;
          }
        }
        await pt(bot.equip(solid, "hand"), 8000, "equip");
        // equip resolves on the client switch — the held slot can still read
        // null server-side for a beat (or the chosen stack ran dry). Verify
        // the hand really holds a block before offering the place packet.
        for (let t = 0; t < 12 && !bot.heldItem; t += 1) await sleep(100);
        if (!bot.heldItem) {
          const solid2 = refreshSolid();
          if (solid2) await pt(bot.equip(solid2, "hand"), 6000, "re-equip").catch(() => {});
          for (let t = 0; t < 12 && !bot.heldItem; t += 1) await sleep(100);
        }
        if (!bot.heldItem) {
          log?.(`[burrow] pillar err: held slot empty after equip`);
          break;
        }
        // the server refuses a placement whose cell our body still
        // intersects — legal only once feet clear the destination block's
        // top (ref.y+2). Jump, place at apex, retry while the hop window
        // stays open instead of giving up on a single mistimed attempt
        // can't pillar where there's no room to clear the destination cell —
        // a ceiling (or tree canopy over water) pins the body inside it.
        // Sidestep to open sky inside this same attempt instead of burning
        // a whole relocate on a site that's 2 blocks from clear.
        const PASSABLE = /air|cave_air|water|bubble_column|snow|tall_grass|grass|fern|vine|ladder/;
        const headroom = bot.blockAt(bot.entity.position.floored().offset(0, 2, 0));
        if (headroom && !PASSABLE.test(headroom.name)) {
          // a soft lid overhead (dirt/gravel/leaves) — dig through it
          // instead of relocating: two digs open the shaft the pillar needs
          let foundSky = false;
          if (diggable(headroom)) {
            try {
              await pt(bot.dig(headroom), 9000, "dig-lid", () => bot.stopDigging());
              const h3 = bot.blockAt(bot.entity.position.floored().offset(0, 3, 0));
              if (h3 && !PASSABLE.test(h3.name) && diggable(h3)) {
                await pt(bot.dig(h3), 9000, "dig-lid2", () => bot.stopDigging());
              }
              const h2 = bot.blockAt(bot.entity.position.floored().offset(0, 2, 0));
              foundSky = PASSABLE.test(h2?.name || "");
            } catch {
              /* dig refused — fall through to the sidestep scan */
            }
          }
          for (const [sx, sz] of foundSky ? [] : [[2, 0], [-2, 0], [0, 2], [0, -2], [3, 0], [-3, 0]]) {
            const f = bot.entity.position.floored();
            try {
              await executeAction(
                bot,
                { type: "goto", x: f.x + sx + 0.5, y: f.y, z: f.z + sz + 0.5, range: 0.8, timeoutMs: 5000 },
                mcData
              );
            } catch {
              /* blocked — try the next side */
            }
            const f2 = bot.entity.position.floored();
            const clear =
              PASSABLE.test(bot.blockAt(f2.offset(0, 2, 0))?.name || "") &&
              PASSABLE.test(bot.blockAt(f2.offset(0, 3, 0))?.name || "");
            if (clear) {
              ref = bot.blockAt(f2.offset(0, -1, 0));
              if (ref && ref.name !== "air") {
                foundSky = true;
                break;
              }
            }
          }
          if (!foundSky) {
            log?.(`[burrow] pillar err: no headroom (${headroom.name} overhead)`);
            break;
          }
        }
        // swimming up in water is a slow constant float (~0.25 m/s), not a
        // ballistic hop — the lift needs far longer and never reaches
        // velocity~0, so the apex wait doesn't apply in water. At the surface
        // the feet cell reads air — check the entity flag, not the block
        const inWater = Boolean(bot.entity.isInWater) ||
          /water|bubble_column/.test(
            String(bot.blockAt(bot.entity.position.floored())?.name || "") +
              " " +
              String(bot.blockAt(bot.entity.position.floored().offset(0, -1, 0))?.name || "")
          );
        let placed = false;
        // a mob within melee lands knockback mid-hop and the razor window
        // never lands — skip the timed place entirely and staircase instead
        const mobAdjacent = Object.values(bot.entities || {}).some(
          (e) =>
            e?.position &&
            e !== bot.entity &&
            (e.kind === "Hostile mobs" && e.name !== "enderman" ||
              /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex|piglin/.test(
                String(e.name || "")
              )) &&
            e.position.distanceTo(bot.entity.position) < 5
        );
        for (let attempt = 0; attempt < (mobAdjacent ? 0 : 3) && !placed; attempt++) {
          if (creeperClose()) {
            // a bomb walked up mid-build — bail so the reflex can kite it;
            // resuming here is just placing into the blast
            log?.("[burrow] creeper closing — abandoning the pillar");
            return false;
          }
          // keep hopping and offer the place on EVERY tick the body is legal:
          // the clear window (feet ≥ ref.y+2) is ~0.15s per jump and offer
          // latency lands most single-shot attempts below it — polling each
          // hop gives several windows per attempt instead of one
          bot.setControlState("jump", true);
          const liftCap = inWater ? 8000 : 2600;
          const lift = Date.now();
          let gaveUp = false;
          while (Date.now() - lift < liftCap) {
            // predictive window: vel is blocks/tick and the server applies
            // the entity-intersection check ~2-3 ticks after the packet —
            // offer when the apply-time position (feet + vel*2.5 minus
            // ~0.25 of gravity decay) clears the destination cell's top
            const vy = bot.entity.velocity?.y ?? 0;
            const feetNow = bot.entity.position.y;
            // the server applies the place 1-3 ticks after the packet: the
            // real feet must already clear the new block's top or it lands
            // inside the body and the server silently refuses ("still air").
            // The old prediction (feet+vy*2.5) offered mid-rise — the bot
            // fell back into the cell before apply and ate 3 refusals/riser
            if (vy > 0.05 && feetNow >= ref.position.y + 2.0) {
              try {
                await pt(bot.placeBlock(ref, new Vec3(0, 1, 0)), 8000, "placeBlock");
                placed = true;
                break;
              } catch (pe) {
                const feetB = bot.blockAt(bot.entity.position.floored());
                log?.(
                  `[burrow] place refused: ref=${ref.name}@${ref.position.y} dest=${bot.blockAt(ref.position.offset(0, 1, 0))?.name} ` +
                    `feet=${feetB?.name}@${bot.entity.position.y.toFixed(2)} vel=${bot.entity.velocity?.y?.toFixed(2)} ` +
                    `held=${bot.heldItem?.name} eye=${bot.entity.eyeHeight?.toFixed(2)} (${pe?.message || pe})`
                );
                if (!inWater) gaveUp = true; // refusal mid-air — re-hop next attempt
                break;
              }
            }
            await sleep(40);
          }
          bot.setControlState("jump", false);
          if (placed) break;
          if (gaveUp || bot.entity.position.y < ref.position.y + 1.5) {
            if (bot.entity.position.y < ref.position.y + 1.5) break; // never lifted
          }
          await sleep(150);
        }
        if (!placed) {
          // straight pillar keeps hitting the razor-window refusal — switch
          // to a staircase: bridge+riser placements are all ADJACENT cells,
          // which the body can never intersect, so no timing is involved.
          // Each iteration is +1 height / +1 horizontal.
          const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
          let climbed = 0;
          let stairWhy = "";
          const stairTrail = [];
          // the fallback runs right after failed jump attempts — the bot can
          // still be airborne with the cell under its feet reading air. Wait
          // to land, then use the column we were pillaring on as the stand
          const grounded = Date.now();
          while (Date.now() - grounded < 2000) {
            const below = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
            if (below && below.name !== "air" && !bot.entity.velocity?.y) break;
            if (below && below.name !== "air") break;
            await sleep(120);
          }
          for (let level = 0; level + raised < 6; level++) {
            if (creeperClose()) {
              log?.("[burrow] creeper closing — abandoning the staircase");
              return false;
            }
            if (!refreshSolid()) {
              // out of blocks mid-climb: the staircase's own lower steps are
              // slated for cutting anyway — dig one back and re-place it one
              // level up. Free height; stops the "ran dry at +4" abort that
              // leaves the bot in melee reach. Never touch steps within 2
              // of the feet: the block under us must not drop out
              let got = false;
              const fy = bot.entity.position.floored().y;
              for (const tp of stairTrail) {
                if (tp.y > fy - 2) continue;
                const tb = bot.blockAt(tp);
                if (!tb || tb.name === "air" || !diggable(tb)) continue;
                try {
                  await pt(bot.dig(tb), 7000, "trail-harvest", () => bot.stopDigging());
                  got = true;
                } catch {
                  /* unreachable from up here — try the next step */
                }
                if (got) break;
              }
              if (!got) break;
              await sleep(250); // let the drop land in the pickup radius
              if (!refreshSolid()) break;
            }
            let done = false;
            for (let di = 0; di < 4 && !done; di++) {
              const [dx, dz] = dirs[(di + level) % 4];
              const feet = bot.entity.position.floored();
              let stand = bot.blockAt(feet.offset(0, -1, 0));
              if ((!stand || stand.name === "air") && ref && ref.name !== "air") {
                // drifted off the column edge mid-hop — pillar on from the ref
                stand = ref;
              }
              if (!stand || stand.name === "air") {
                stairWhy = "no-stand";
                break;
              }
              const bridgePos = stand.position.offset(dx, 0, dz);
              const bridgeCell = bot.blockAt(bridgePos);
              let riserCell = bot.blockAt(bridgePos.offset(0, 1, 0));
              // on slopes the riser cell is often terrain — clear it by hand
              // instead of skipping the direction outright
              if (riserCell && riserCell.name !== "air" && diggable(riserCell)) {
                try {
                  await pt(bot.dig(riserCell), 8000, "stair-clear", () => bot.stopDigging());
                  await sleep(150);
                  riserCell = bot.blockAt(bridgePos.offset(0, 1, 0));
                } catch {
                  /* leave blocked */
                }
              }
              if (!bridgeCell || !riserCell || riserCell.name !== "air") {
                stairWhy = `riser-blocked(${riserCell?.name || "?"})`;
                continue;
              }
              if (
                bridgeCell.name === "air" ||
                /^(cave_air|void_air|water|bubble_column|tall_grass|short_grass|grass|fern|large_fern|snow|vine|seagrass|dead_bush|fire|soul_fire)$|_bush$|_flower$|_sapling$|dandelion|poppy|cornflower|daisy|mushroom/.test(
                  bridgeCell.name
                )
              ) {
                const s1 = refreshSolid();
                if (!s1) {
                  stairWhy = "no-solid";
                  break;
                }
                await pt(bot.equip(s1, "hand"), 6000, "equip").catch(() => {});
                try {
                  await pt(bot.placeBlock(stand, new Vec3(dx, 0, dz)), 7000, "stair-bridge");
                  stairTrail.push(bridgePos.clone());
                } catch (be) {
                  stairWhy = `bridge-refused(${be?.message || be})`;
                  continue;
                }
                await sleep(150);
              }
              const riserBase = bot.blockAt(bridgePos);
              if (!riserBase || riserBase.name === "air") {
                stairWhy = "bridge-missing";
                continue;
              }
              const s2 = refreshSolid();
              if (!s2) {
                stairWhy = "no-solid2";
                break;
              }
              await pt(bot.equip(s2, "hand"), 6000, "equip").catch(() => {});
              try {
                await pt(bot.placeBlock(riserBase, new Vec3(0, 1, 0)), 7000, "stair-riser");
                stairTrail.push(riserBase.position.offset(0, 1, 0));
              } catch (re) {
                stairWhy = `riser-refused(${re?.message || re})`;
                continue;
              }
              // hop onto the riser (+1 y, +1 toward dx,dz)
              for (let h = 0; h < 4 && !done; h++) {
                try {
                  await bot.lookAt(bridgePos.offset(0.5, 1.2, 0.5), true);
                } catch {
                  /* look is best-effort */
                }
                bot.setControlState("jump", true);
                bot.setControlState("forward", true);
                await sleep(420);
                bot.setControlState("jump", false);
                bot.setControlState("forward", false);
                done = bot.entity.position.y >= feet.y + 0.9;
              }
              if (!done) stairWhy = `hop-fail(y=${bot.entity.position.y.toFixed(1)} want≥${feet.y + 0.9})`;
            }
            if (!done) break;
            climbed += 1;
          }
          raised += climbed;
          if (climbed === 0) {
            log?.(`[burrow] pillar err: place refused (stair: ${stairWhy || "no dirs"})`);
            break;
          }
          log?.(`[burrow] staircase +${climbed}`);
          // a staircase is WALKABLE — zombies climb it (the on-pillar death).
          // Break all but the top step: a gap a mob can't jump up through
          const topY = bot.entity.position.floored().y;
          for (const p of stairTrail) {
            if (p.y > topY - 3) continue;
            const b = bot.blockAt(p);
            if (!b || b.name === "air" || !diggable(b)) continue;
            try {
              await pt(bot.dig(b), 8000, "stair-cut", () => bot.stopDigging());
            } catch {
              /* unreachable from here — leave it */
            }
            await sleep(150);
          }
          continue;
        }
        raised += 1;
      } catch (e) {
        bot.setControlState("jump", false);
        log?.(`[burrow] pillar err: ${e?.message || e}`);
        break;
      }
      await sleep(250);
    }
    if (raised >= 5) {
      // sheltered on the pillar: the reflex would pathfinder-walk off the
      // edge to reach a mob it sees below — park it until we climb down.
      // +4 is NOT safe: a mob on a 1-block mound beside the base still melees
      // the top (zombie reach ~2.5 — the on-pillar death at y55 ran exactly
      // this). Require +5; short material -> relocate and gather instead of
      // waiting inside reach
      // launchpad clear: a solid lateral cell at top level (or one below) is
      // a step a mob jumps from onto the refuge — the y69 on-pillar zombie
      // death came off a same-height hillside/wall. Dig each bridge-in cell;
      // capped so a cliff face doesn't turn this into a mining session
      {
        const tf = bot.entity.position.floored();
        let cut = 0;
        for (let lo = 1; lo <= 2 && cut < 10; lo += 1) {
          for (const [lx, lz] of [
            [lo, 0],
            [-lo, 0],
            [0, lo],
            [0, -lo],
            [lo, lo],
            [lo, -lo],
            [-lo, lo],
            [-lo, -lo],
          ]) {
            for (const dy of [-1, -2]) {
              const lb = bot.blockAt(tf.offset(lx, dy, lz));
              if (!lb || lb.name === "air" || !diggable(lb)) continue;
              try {
                await pt(bot.dig(lb), 8000, "launchpad-cut", () => bot.stopDigging());
                cut += 1;
              } catch {
                /* out of reach — leave it */
              }
              await sleep(120);
            }
          }
        }
        if (cut) log?.(`[burrow] cleared ${cut} launchpad cells beside the top`);
      }
      bot._inShelter = true;
      try {
        // upgrade the bare pillar into a refuge when materials allow —
        // a naked pillar still loses to skeleton arrows (LoS) and spiders
        // (they climb). Brim lip stops climbers; wall+roof on the camper's
        // side blocks arrows. All parts need non-falling blocks.
        const NONGRAV = /^(?!.*(sand|gravel|concrete_powder|anvil|scaffold|snow$|snow_layer|tnt|red_sand)).*$/;
        const refugeSolid = () =>
          bot.inventory.items().find((i) => isCube(i) && NONGRAV.test(i.name));
        const topCol = () => bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
        const hasTop = () => {
          const t = topCol();
          return t && t.name !== "air" ? t : null;
        };
        try {
          // brim ring on the column's top block side faces — spiders climbing
          // the column hit the lip and can't wrap around it. Cardinals sit on
          // the column face; diagonals hang off a cardinal brim face — the
          // corner cells are what keep diagonal shooter angles closed
          const colB = hasTop();
          if (colB) {
            for (const [bx, bz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const s = refugeSolid();
              if (!s) break;
              const cell = bot.blockAt(colB.position.offset(bx, 0, bz));
              if (cell && cell.name !== "air") continue;
              try {
                await pt(bot.equip(s, "hand"), 6000, "equip");
                await pt(bot.placeBlock(colB, new Vec3(bx, 0, bz)), 6000, "placeBlock");
              } catch {
                /* refused/occupied — skip this side */
              }
              await sleep(120);
            }
            for (const [bx, bz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
              const cell = bot.blockAt(colB.position.offset(bx, 0, bz));
              if (cell && cell.name !== "air") continue;
              for (const [ax, az] of [
                [bx, 0],
                [0, bz],
              ]) {
                const base = bot.blockAt(colB.position.offset(ax, 0, az));
                if (!base || base.name === "air") continue;
                const s = refugeSolid();
                if (!s) break;
                try {
                  await pt(bot.equip(s, "hand"), 6000, "equip");
                  await pt(bot.placeBlock(base, new Vec3(bx - ax, 0, bz - az)), 6000, "placeBlock");
                  break;
                } catch {
                  /* refused — try the other cardinal base */
                }
                await sleep(120);
              }
            }
          }
          // brim verify: a refused cardinal cell usually means a spider is
          // climbing THAT face (its body occupies the cell). Knock it off,
          // retry — a gap here is exactly the on-pillar spider death.
          {
            const colNow = hasTop();
            // always brim a column top, not only when a spider is already
            // near: climbers are a guaranteed threat on any mob-bearing seed,
            // and the one that kills is the one that shows up mid-wait —
            // the brim has to be UP before it arrives, not after
            if (colNow) {
              for (let pass = 0; pass < 3; pass++) {
                let open = 0;
                for (const [bx, bz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                  const cell = bot.blockAt(colNow.position.offset(bx, 0, bz));
                  if (cell && cell.name !== "air") continue;
                  open += 1;
                  // clear the climber occupying the gap before retrying
                  const hugger = Object.values(bot.entities || {}).find(
                    (e) =>
                      e?.position &&
                      e !== bot.entity &&
                      /spider/.test(String(e.name || "").toLowerCase()) &&
                      e.position.distanceTo(colNow.position.offset(bx, 0, bz)) < 2.2
                  );
                  if (hugger) {
                    try {
                      await bot.attack(hugger);
                    } catch {
                      /* out of reach — place anyway */
                    }
                    await sleep(350);
                  }
                  const s = refugeSolid();
                  if (!s) break;
                  try {
                    await pt(bot.equip(s, "hand"), 6000, "equip");
                    await pt(bot.placeBlock(colNow, new Vec3(bx, 0, bz)), 6000, "placeBlock");
                  } catch {
                    /* still refused */
                  }
                  await sleep(150);
                }
                if (!open) break;
              }
              const gaps = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([bx, bz]) => {
                const c = bot.blockAt(colNow.position.offset(bx, 0, bz));
                return !c || c.name === "air";
              }).length;
              log?.(`[burrow] brim ${gaps ? `gap x${gaps}` : "sealed"} vs spider`);
            }
          }
          // wall+roof toward the nearest camper — a 3-high stack on one brim
          // cell, then a roof block on the top wall's inward face (lands
          // directly overhead at feet+2). Cover BOTH dominant axes: a mob
          // strafing off-axis keeps LOS through a single 1-wide wall
          const raiseWall = async (wx, wz) => {
            if (!wx && !wz) return false;
            const brim = bot.blockAt(bot.entity.position.floored().offset(wx, -1, wz));
            if (!brim || brim.name === "air") return false;
            let wall = brim;
            for (let w = 0; w < 3; w++) {
              const s = refugeSolid();
              if (!s) break;
              try {
                await pt(bot.equip(s, "hand"), 6000, "equip");
                await pt(bot.placeBlock(wall, new Vec3(0, 1, 0)), 6000, "placeBlock");
                wall = bot.blockAt(wall.position.offset(0, 1, 0));
              } catch {
                break;
              }
              await sleep(120);
            }
            if (wall && wall.position.y >= bot.entity.position.floored().y + 2) {
              // roof only on cardinal walls — the diagonal inward face lands
              // on the column the bot stands on and gets refused anyway
              if (!wx || !wz) {
                const s = refugeSolid();
                if (s) {
                  try {
                    await pt(bot.equip(s, "hand"), 6000, "equip");
                    await pt(bot.placeBlock(wall, new Vec3(-wx, 0, -wz)), 6000, "placeBlock");
                  } catch {
                    /* roof refused — wall alone still blocks arrows */
                  }
                }
              }
              return true;
            }
            return false;
          };
          const wallDirs = (h) => {
            const dx = h.position.x - bot.entity.position.x;
            const dz = h.position.z - bot.entity.position.z;
            const ddx = Math.sign(dx);
            const ddz = Math.sign(dz);
            const axes = [];
            // a host sitting on the diagonal plinks through the corner gap
            // between cardinal walls — wall the corner cell itself first,
            // then the two cardinals flanking it
            if (
              ddx &&
              ddz &&
              Math.min(Math.abs(dx), Math.abs(dz)) > Math.max(Math.abs(dx), Math.abs(dz)) * 0.5
            ) {
              axes.push([ddx, ddz]);
            }
            if (Math.abs(dx) >= Math.abs(dz) * 0.5 && ddx) axes.push([ddx, 0]);
            if (Math.abs(dz) >= Math.abs(dx) * 0.5 && ddz) axes.push([0, ddz]);
            return axes;
          };
          const walled = new Set();
          const wallToward = async (h) => {
            for (const [wx, wz] of wallDirs(h)) {
              const key = `${wx},${wz}`;
              if (walled.has(key)) continue;
              if (await raiseWall(wx, wz)) {
                walled.add(key);
                log?.("[burrow] refuge wall +roof up");
              }
            }
          };
          const h = findHostile(bot, 40);
          if (h) await wallToward(h);
        } catch {
          /* refuge dressing failed — the pillar itself still stands */
        }
        // a shooter that strafes or wanders in later beats the reactive
        // single-axis wall — with any ranged mob in the area, wall ALL four
        // axes up front so no angle stays open while they close
        try {
          const anyRanged = Object.values(bot.entities || {}).some((e) => {
            if (!e?.position || e === bot.entity) return false;
            const n = String(e.name || "").toLowerCase();
            return (e.kind === "Hostile mobs" && e.name !== "enderman" || /skeleton|stray|pillager|witch|drowned|blaze|ghast/.test(n)) &&
              /skeleton|stray|pillager|witch|drowned|blaze|ghast/.test(n) &&
              e.position.distanceTo(bot.entity.position) < 40;
          });
          if (anyRanged) {
            for (const [wx, wz] of [
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
              [1, 1],
              [1, -1],
              [-1, 1],
              [-1, -1],
            ]) {
              if (walled.has(`${wx},${wz}`)) continue;
              if (await raiseWall(wx, wz)) {
                walled.add(`${wx},${wz}`);
                log?.("[burrow] refuge ring wall up");
              }
            }
          }
        } catch {
          /* ring build best-effort — walls raised so far still cover */
        }
        // phantom cap: a block directly overhead at feet+2 breaks canSeeSky —
        // phantoms neither spawn against a covered player nor dive through it.
        // Any cardinal raiseWall already drops a roof inward, so only build
        // when the cell above is still open sky
        try {
          const over = bot.blockAt(bot.entity.position.floored().offset(0, 2, 0));
          if (!over || over.name === "air") {
            for (const [wx, wz] of [
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
            ]) {
              if (await raiseWall(wx, wz)) {
                walled.add(`${wx},${wz}`);
                log?.("[burrow] refuge roof up — phantom cap");
                break;
              }
            }
          }
        } catch {
          /* cap best-effort — the pillar itself still stands */
        }
        const t0 = Date.now();
        let lastBeat = 0;
        const refugeTop = bot.entity.position.clone();
        // a non-burning shooter parked in bow range keeps safe() false for a
        // full day-night cycle (a skeleton @18 held this run through a whole
        // day under shade) — the tunnel escape below is a one-shot
        let pillarTunnelTried = false;
        let pillarTunnelEscaped = false;
        // the cap is an escape valve, not an unseal trigger: when it lands
        // inside dusk/night, climbing down dumps the bot into the mob pack
        // below — hold the pillar until real dawn (safe() only passes at
        // tod<9500), same rule as the pocket wait
        while (
          !safe() &&
          (Date.now() - t0 < 620000 ||
            ((bot.time?.timeOfDay ?? 0) >= 9500 &&
              // same rule as the pocket wait: the absolute ceiling must not
              // descend into night proper — burning campers free safe() at
              // first light, so hold past the cap until dawn instead of
              // climbing down into the pack
              (Date.now() - t0 < 800000 ||
                (bot.time?.timeOfDay ?? 0) >= 12541 ||
                (bot.time?.timeOfDay ?? 0) < 1000)))
        ) {
          if (state?._diedAt && Date.now() - state._diedAt < 6000) {
            log?.("[burrow] died on the pillar — aborting shelter");
            return false;
          }
          // died mid-wait past the 6s window (loop was mid-await at respawn)
          // or got knocked off: a bot >8m from the refuge top is no longer in
          // its shelter — bail instead of holding till dawn at spawn
          if (bot.entity.position.distanceTo(refugeTop) > 8) {
            log?.("[burrow] off the pillar — aborting shelter");
            return false;
          }
          // a ranged mob that arrives (or strafes onto an unwalled axis)
          // mid-wait still shoots through — extend the wall toward it
          const shooter = Object.values(bot.entities || {})
            .filter((e) => {
              if (!e?.position || e === bot.entity) return false;
              const n = String(e.name || "").toLowerCase();
              return /skeleton|stray|pillager|witch|drowned|blaze/.test(n) &&
                e.position.distanceTo(bot.entity.position) < 26;
            })
            .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
          if (shooter) {
            try {
              await wallToward(shooter);
            } catch {
              /* wall extension best-effort */
            }
          }
          if (Date.now() - lastBeat > 90000) {
            lastBeat = Date.now();
            log?.(`[burrow] on pillar — ${Math.round((620000 - (Date.now() - t0)) / 60000)}min to dawn`);
          }
          // a mob that reaches the top column — climbed a mound/leftover
          // stair — is inside melee; hit it back before it knocks us off
          const camper = findHostile(bot, 4.5);
          if (camper) {
            try {
              const wpn = bot.inventory.items().find((i) => /sword|_axe/.test(i.name));
              if (wpn && !/sword|_axe/.test(bot.heldItem?.name || "")) {
                await pt(bot.equip(wpn, "hand"), 4000, "eq");
              }
              await pt(bot.attack(camper), 6000, "attack");
            } catch {
              /* out of reach — keep waiting */
            }
          }
          // camper lockdown on the pillar: a shooter parked 15-27m out blocks
          // the dawn release forever without stepping into melee (the pocket
          // lockdown mirrors this). In real daylight dig down through our own
          // column — the tower is already the shaft — then strip a 1x2 away
          // from the camper and stair up clear of the kill ring. The scan
          // must match safe()'s radius — a mob parked 29-40m keeps safe()
          // false yet sat outside the old 28m trigger, so the hold ran the
          // whole day-budget and released into dusk instead of escaping
          const todP = bot.time?.timeOfDay ?? -1;
          // ranged only — a melee camper parked at the column base can NOT
          // reach the top, and zombies/skeletons burn at first light; digging
          // down through the column drops us INTO it (the y66 descent death).
          // Only a shooter that outranges the hold is worth escaping early.
          const ldMob = Object.values(bot.entities || {})
            .filter((e) => {
              if (!e?.position || e === bot.entity) return false;
              const n = String(e.name || "").toLowerCase();
              return /skeleton|stray|pillager|witch|drowned|blaze|ghast/.test(n) &&
                e.position.distanceTo(bot.entity.position) < 40;
            })
            .sort(
              (a, b) =>
                a.position.distanceTo(bot.entity.position) -
                b.position.distanceTo(bot.entity.position)
            )[0];
          if (
            !pillarTunnelTried &&
            ldMob &&
            todP > 1000 &&
            todP < 11000 &&
            Date.now() - t0 > 150000
          ) {
            pillarTunnelTried = true;
            const fp2 = bot.entity.position;
            const cp2 = ldMob.position;
            const awayDir2 =
              Math.abs(cp2.x - fp2.x) > Math.abs(cp2.z - fp2.z)
                ? [-Math.sign(cp2.x - fp2.x), 0]
                : [0, -Math.sign(cp2.z - fp2.z)];
            log?.(`[burrow] pillar lockdown (${ldMob.name}) — descending through the column, tunneling out`);
            for (let i = 0; i < raised + 6; i++) {
              const b = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
              if (!b || b.name === "air" || /bedrock|lava|water/.test(b.name)) break;
              try {
                await executeAction(
                  bot,
                  { type: "dig", x: b.position.x, y: b.position.y, z: b.position.z, timeoutMs: 10000 },
                  mcData
                );
              } catch {
                break;
              }
              await sleep(200);
            }
            const mined2 = (await stripMine(bot, mcData, 18, log, awayDir2).catch(() => null))?.mined || 0;
            const up2 = mined2 > 2 && (await stairwayUp(bot, mcData, 10, log).catch(() => false));
            if (up2) {
              log?.("[burrow] tunneled out clear of the pillar camper");
              pillarTunnelEscaped = true;
              break;
            }
            // tunnel failed — underground at the column base; exiting the
            // hold anyway beats re-climbing into bow range
            break;
          }
          await sleep(4000);
        }
        // dig back down through our own pillar (skipped after a lockdown
        // tunnel — we already surfaced ~18m away)
        if (!pillarTunnelEscaped) {
        for (let i = 0; i < raised + 2; i++) {
          const b = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
          if (!b || b.name === "air" || /bedrock|lava|water/.test(b.name)) break;
          try {
            await executeAction(
              bot,
              { type: "dig", x: b.position.x, y: b.position.y, z: b.position.z, timeoutMs: 10000 },
              mcData
            );
          } catch {
            break;
          }
          await sleep(200);
        }
        }
      } finally {
        bot._inShelter = false;
      }
      // same blind-surface kill as the pocket exit — a camper waiting at the
      // pillar base hits before the reflex reparks; sprint away first
      try {
        const waiter = Object.values(bot.entities || {})
          .filter((e) => {
            if (!e?.position || e === bot.entity) return false;
            const n = String(e.name || "").toLowerCase();
            return /zombie|creeper|spider|husk|vex|slime|skeleton|stray|pillager|drowned/.test(n);
          })
          .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
        if (waiter && waiter.position.distanceTo(bot.entity.position) < 26) {
          log?.(`[burrow] exit sprint away from ${waiter.name}`);
          bot.setControlState("sprint", true);
          bot.setControlState("forward", true);
          bot.setControlState("jump", false);
          const t0 = Date.now();
          while (Date.now() - t0 < 2000) {
            bot.look(fleeYaw(bot), 0, true);
            await sleep(140);
          }
          bot.setControlState("forward", false);
          bot.setControlState("sprint", false);
        }
      } catch {
        /* exit sprint is best-effort */
      }
      log?.("[burrow] dawn — down from pillar");
      return true;
    }
    log?.("[burrow] pillar failed — staying up");
    return retryElsewhere("pillar failed");
  }
  entry = spot;
  if (needsShaft) for (let i = 0; i < 3; i++) {
    const feet = bot.entity.position.floored();
    // a hostile that can reach the mouth before the cap lands simply paths
    // down the open shaft and shares the 1x1 — unwinnable. Bail while the
    // hole is still shallow enough to step out of (dug<=1) and let the
    // reflex make space before the next shelter attempt
    if (dug <= 1) {
      const close = Object.values(bot.entities || {}).find((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || "").toLowerCase();
        if (!/zombie|creeper|spider|husk|drowned|vex|slime|skeleton|stray|witch|pillager/.test(n)) return false;
        const dx = e.position.x - (feet.x + 0.5);
        const dz = e.position.z - (feet.z + 0.5);
        return Math.abs(dx) < 7 && Math.abs(dz) < 7 && e.position.y > feet.y - 1;
      });
      if (close) {
        log?.(`[burrow] ${close.name} too close to shaft mouth — aborting dig`);
        // hop ~9m away from the camper so the caller's next attempt mouths
        // a fresh shaft instead of digging under the same mob forever —
        // "waiting out the night" retries the same cell each step
        try {
          const ax = feet.x + 0.5 - close.position.x;
          const az = feet.z + 0.5 - close.position.z;
          const an = Math.max(Math.abs(ax), Math.abs(az)) || 1;
          const hx = Math.round(feet.x + (ax / an) * 9);
          const hz = Math.round(feet.z + (az / an) * 9);
          await executeAction(
            bot,
            { type: "goto", x: hx, y: feet.y, z: hz, range: 1, timeoutMs: 6000 },
            mcData
          ).catch(() => ({ ok: false }));
        } catch { /* hop is best-effort */ }
        return false;
      }
    }
    const under = bot.blockAt(feet.offset(0, -1, 0));
    const below = bot.blockAt(feet.offset(0, -2, 0));
    if (danger(under) || !diggable(under)) break;
    // digging a falling block (sand/gravel) just refills the cell from the
    // column above — every dig resets until timeout while mobs walk up
    if (/sand$|gravel|concrete_powder/.test(under.name)) break;
    // don't break a cave ceiling — landing cell must be solid ground
    if (!below || /air|lava|water|magma_block|bedrock/.test(below.name)) {
      log?.(`[burrow] cave below at dy=-2 — stopping on ceiling`);
      break;
    }
    // a falling block (gravel/sand) invalidates the dig target mid-swing —
    // "Digging aborted" — but the settled block at the same cell is a fine
    // target, so retry a few times before giving up on the shaft
    let d = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      d = await executeAction(
        bot,
        { type: "dig", x: under.position.x, y: under.position.y, z: under.position.z, timeoutMs: 10000 },
        mcData
      );
      if (d.ok || !/abort/i.test(String(d?.message || ""))) break;
      await sleep(250);
    }
    if (!d?.ok) {
      log?.(`[burrow] dig fail: ${d?.message}`);
      break;
    }
    dug += 1;
    // the dig resolves on block-break but the fall lands a physics tick
    // later — re-reading feet immediately sees the hole's air and breaks
    // the loop at dug=1. Wait for the landing (or the neighbouring-cell
    // catch) before evaluating the next block down.
    for (let w = 0; w < 10; w += 1) {
      await sleep(120);
      const f2 = bot.entity.position.floored();
      if (f2.y < feet.y) break; // fell into the dug cell
      const u2 = bot.blockAt(f2.offset(0, -1, 0));
      if (u2 && u2.name !== "air") break; // landed on neighbour ground
    }
  }
  if (needsShaft && dug < 2) {
    log?.(`[burrow] only dug ${dug}`);
    return retryElsewhere(`only dug ${dug}`);
  }
  // seal the shelter: carve a 2-deep pocket sideways and wall its doorway
  // shut — works even when the shaft's top cell has no solid walls (cliff
  // lips). Returns sealed cells for the exit dig.
  const feet = bot.entity.position.floored();
  let sealedCells = null;
  let pocketDeep = null;
  // corridor direction of the winning pocket — null on grave/shaft shelters,
  // which have no deep end a bed can anchor to
  let corridorDir = null;
  const sealWhy = {};
  const sealMiss = (why) => {
    sealWhy[why] = (sealWhy[why] || 0) + 1;
  };
  if (refreshSolid() && (dug >= 3 || !needsShaft)) {
    // GRAVE: a hostile already on top of us converges mid-carve — the full
    // pocket takes ~20-30s, capping the 3-deep shaft takes ~2s and a capped
    // 1x1 is unreachable (mobs don't dig). Only when the shaft dug fully
    // (head below the mouth cell), the cap material isn't a falling block,
    // and nothing is already inside the shaft with us.
    if (needsShaft && dug >= 3 && !sealedCells) {
      const urgent = findHostile(bot, 20);
      const mouthY = feet.y + dug - 1;
      const mouth = bot.blockAt(new Vec3(feet.x, mouthY, feet.z));
      const capSolid = bot.inventory
        .items()
        .find(
          (i) =>
            isCube(i) &&
            !SEAL_BAD.test(i.name) &&
            !/sand$|gravel|concrete_powder|anvil|scaffold|snow$|snow_layer|tnt|red_sand/.test(i.name)
        );
      const shaftMate = Object.values(bot.entities || {}).find((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || e.displayName || "").toLowerCase();
        if (
          !(
            (e.kind === "Hostile mobs" && e.name !== "enderman") ||
            /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n)
          )
        )
          return false;
        return (
          Math.abs(e.position.x - (feet.x + 0.5)) < 1.3 &&
          Math.abs(e.position.z - (feet.z + 0.5)) < 1.3 &&
          e.position.y > feet.y - 0.5 &&
          e.position.y < mouthY + 1.5
        );
      });
      if (urgent && capSolid && mouth && mouth.name === "air" && !shaftMate) {
        // bank climb-out material first: cap costs 1 and the pillar-up exit
        // needs ~dug solids — a naked bot only got ~dug drops from the shaft.
        // Dig head-level side cells into the shaft for the shortfall.
        const cubes = () => bot.inventory.items().reduce((n, i) => n + (isCube(i) ? i.count : 0), 0);
        for (let m = 0; m < dug + 2 - cubes() && m < 6; m += 1) {
          const [mx, mz] = [[1, 0], [-1, 0], [0, 1], [0, -1]][m % 4];
          const mat = bot.blockAt(new Vec3(feet.x + mx, feet.y + 1, feet.z + mz));
          if (!mat || !diggable(mat)) continue;
          const md = await executeAction(
            bot,
            { type: "dig", x: mat.position.x, y: mat.position.y, z: mat.position.z, timeoutMs: 8000 },
            mcData
          );
          if (!md.ok) continue;
          await sleep(200);
        }
        // place the cap through a shaft wall at mouth level — each face name
        // selects the adjacent wall on the opposite side (west → wall at +x)
        for (const [wx, wz, face] of [
          [1, 0, "west"],
          [-1, 0, "east"],
          [0, 1, "north"],
          [0, -1, "south"],
        ]) {
          const wall = bot.blockAt(new Vec3(feet.x + wx, mouthY, feet.z + wz));
          if (!wall || danger(wall)) continue;
          const cap = await executeAction(
            bot,
            { type: "place", item: capSolid.name, x: feet.x, y: mouthY, z: feet.z, face, timeoutMs: 8000 },
            mcData
          );
          if (cap.ok) {
            sealedCells = [{ x: feet.x, y: mouthY, z: feet.z }];
            pocketDeep = { x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5 };
            log?.(`[burrow] capped shaft — grave (${urgent.name}@${Math.round(urgent.position.distanceTo(bot.entity.position))}m)`);
            break;
          }
          sealMiss(`cap: ${String(cap.message || "").slice(0, 40)}`);
        }
      }
    }
    // ranged cover for the carve: a skeleton with line of sight shoots
    // through the whole ~20-30s pocket dig — the repeated mid-carve kills at
    // one site. Same answer as the pillar path: a 3-high wall on the
    // shooter's bearing, then carve behind it.
    if (!sealedCells) {
      const carveShooter = Object.values(bot.entities || {})
        .filter(
          (e) =>
            e?.position &&
            /skeleton|stray|witch|pillager|drowned|phantom|blaze|ghast|shulker/.test(String(e.name || "")) &&
            e.position.distanceTo(bot.entity.position) < 32
        )
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
      if (carveShooter) {
        const feet0 = bot.entity.position.floored();
        const vx = carveShooter.position.x - bot.entity.position.x;
        const vz = carveShooter.position.z - bot.entity.position.z;
        const [bx, bz] = Math.abs(vx) >= Math.abs(vz) ? [Math.sign(vx) || 1, 0] : [0, Math.sign(vz) || 1];
        const solid0 = refreshSolid();
        if (solid0) {
          try {
            await pt(bot.equip(solid0, "hand"), 6000, "equip-wall");
            for (let t = 0; t < 10 && !bot.heldItem; t += 1) await sleep(80);
            if (bot.heldItem) {
              let up = false;
              for (let dy = 0; dy < 3; dy += 1) {
                const ref = bot.blockAt(feet0.offset(bx * 2, dy - 1, bz * 2));
                const dst = bot.blockAt(feet0.offset(bx * 2, dy, bz * 2));
                if (!ref || ref.name === "air" || !dst || dst.name !== "air") continue;
                const okPlace = await executeAction(
                  bot,
                  { type: "place", item: solid0.name, x: dst.position.x, y: dst.position.y, z: dst.position.z, timeoutMs: 3000 },
                  mcData
                ).catch(() => ({ ok: false }));
                if (!okPlace.ok) break;
                up = true;
              }
              if (up) log?.("[burrow] LOS wall vs ranged camper — carving behind it");
            }
          } catch {
            /* wall best-effort */
          }
        }
      }
    }
    // pocket depth: a mob pressed against the single doorway wall reaches
    // ~3m — a 2-deep pocket leaves the bot in melee range. 4-deep puts it
    // out of reach; shallower pockets are carved only as a fallback
    for (const [px, pz] of sealedCells ? [] : [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let carvedDepth = 0;
      for (const depth of [4, 3, 2]) {
        const cells = [];
        for (let i = 1; i <= depth; i += 1) {
          cells.push(bot.blockAt(feet.offset(px * i, 0, pz * i)));
          cells.push(bot.blockAt(feet.offset(px * i, 1, pz * i)));
        }
        // every pocket cell must be a diggable solid — an air cell means a
        // cave pocket, and a cave means mobs
        if (cells.some((c) => !diggable(c))) {
          sealMiss("undiggable");
          continue;
        }
        // side-leak: the corridor's LATERAL walls and the cell behind the
        // far end must be solid too. A pocket carved through a thin ridge
        // (tunnel wall) exits into a cave/open air at its back or sides —
        // an unplugged doorway the front seal never covers. The skeleton
        // that killed inside a "sealed" depth-4 pocket shot through exactly
        // this gap. Null blocks (unloaded) count as leaks — conservative.
        const perp = px !== 0 ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
        const OPEN = /air|cave_air|void_air|water|bubble|kelp|seagrass|lava/;
        let leak = false;
        for (let i = 2; i <= depth + 1 && !leak; i += 1) {
          const ends = i === depth + 1 ? [[0, 0]] : perp;
          for (const [qx, qz] of ends) {
            for (const dy of [0, 1]) {
              const s = bot.blockAt(feet.offset(px * i + qx, dy, pz * i + qz));
              if (!s || OPEN.test(s.name)) {
                leak = true;
                break;
              }
            }
            if (leak) break;
          }
          // corridor floor under interior cells: never carved, assumed solid
          // — a hidden cave below opens a trapdoor in the middle of the pocket
          if (!leak && i <= depth) {
            const fl = bot.blockAt(feet.offset(px * i, -1, pz * i));
            if (!fl || OPEN.test(fl.name)) leak = true;
          }
          // ceiling cap at dy+2: never carved either, so hillside terrain
          // keeps it solid — but where a cave/hollow crosses overhead it is
          // an open chimney: a zombie fell through exactly this gap into a
          // sealed depth-4 pocket and killed inside
          if (!leak && i <= depth) {
            const cl = bot.blockAt(feet.offset(px * i, 2, pz * i));
            if (!cl || OPEN.test(cl.name)) leak = true;
          }
        }
        if (leak) {
          sealMiss("side-leak");
          continue;
        }
        const doorwayFloor = bot.blockAt(feet.offset(px, -1, pz));
        const doorwayCell = bot.blockAt(feet.offset(px, 0, pz));
        // water in the doorway can't take a plug — the place gets refused
        // and water keeps flowing into the pocket anyway
        if (doorwayCell && /water|lava/.test(doorwayCell.name)) {
          sealMiss("doorway-fluid");
          continue;
        }
        const farFloor = bot.blockAt(feet.offset(px * depth, -1, pz * depth));
        if (!doorwayFloor || doorwayFloor.name === "air") {
          sealMiss("doorway-floor-air");
          continue;
        }
        if (!farFloor || /air|lava|water|bedrock|magma_block/.test(farFloor.name)) {
          sealMiss("far-floor-open");
          continue;
        }
        let carved = true;
        for (const c of cells) {
          // Fuse range only. A creeper at 10m used to cancel every cell of
          // the pocket, so the wall in front of it never got a hole behind.
          if (nearestCreeper().dist < 6) {
            log?.("[burrow] creeper closing — abandoning the carve");
            return false;
          }
          const d = await executeAction(
            bot,
            { type: "dig", x: c.position.x, y: c.position.y, z: c.position.z, timeoutMs: 10000 },
            mcData
          );
          if (!d.ok) {
            carved = false;
            break;
          }
        }
        if (!carved) {
          sealMiss("dig-fail");
          continue;
        }
        carvedDepth = depth;
        break;
      }
      if (!carvedDepth) continue;
      const step = await executeAction(
        bot,
        {
          type: "goto",
          x: feet.x + px * carvedDepth + 0.5,
          y: feet.y,
          z: feet.z + pz * carvedDepth + 0.5,
          range: 0.5,
          timeoutMs: 6000,
        },
        mcData
      );
      if (!step.ok) {
        sealMiss("step-in-fail");
        continue;
      }
      // never seal a hostile inside the pocket with us — check the corridor
      // (a mob walled into a 1x2 burrow kills us point-blank before dawn)
      const inside = Object.values(bot.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || e.displayName || "").toLowerCase();
        if (
          !(
            e.kind === "Hostile mobs" && e.name !== "enderman" ||
            /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n)
          )
        )
          return false;
        const ex = e.position.x - feet.x;
        const ez = e.position.z - feet.z;
        const fwd = px * ex + pz * ez;
        const lat = Math.abs(px * ez - pz * ex);
        return fwd >= -0.5 && fwd < carvedDepth + 3 && lat < 1.5;
      });
      if (inside) {
        const armed3 = bot.inventory.items().some((i) => /sword|_axe/.test(i.name));
        if (armed3) {
          const t = findHostile(bot, 6);
          if (t) {
            try {
              await pt(bot.attack(t), 8000, "attack");
            } catch {
              /* swung and missed — next pocket dir may be clean anyway */
            }
          }
          sealMiss("mob-inside");
          continue;
        }
        sealMiss("mob-inside");
        continue; // bare hands — this pocket is a coffin, try the next dir
      }
      // wall the doorway: feet cell via floor ref, head cell via the new block
      const p1 = await executeAction(
        bot,
        { type: "place", item: solid.name, x: feet.x + px, y: feet.y, z: feet.z + pz, face: "top", timeoutMs: 8000 },
        mcData
      );
      if (!p1.ok) {
        sealMiss(`place1: ${String(p1.message || "").slice(0, 40)}`);
        continue;
      }
      // place1 resolves on the client echo — the head plug fires against a
      // reference block the server may not have confirmed yet. Give it a beat
      // so place2's face sees the new wall block, not stale air
      await sleep(180);
      const p2 = await executeAction(
        bot,
        { type: "place", item: solid.name, x: feet.x + px, y: feet.y + 1, z: feet.z + pz, face: "top", timeoutMs: 8000 },
        mcData
      );
      if (!p2.ok) {
        sealMiss(`place2: ${String(p2.message || "").slice(0, 40)}`);
        continue;
      }
      sealedCells = [
        { x: feet.x + px, y: feet.y, z: feet.z + pz },
        { x: feet.x + px, y: feet.y + 1, z: feet.z + pz },
      ];
      // a mob chasing in DURING the carve gets sealed inside with us — the
      // pre-seal check ran before the plug went up. Recheck now: fight it if
      // armed, otherwise break back out — a sealed-in mob is a coffin
      const intruder = Object.values(bot.entities || {}).find((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || e.displayName || "").toLowerCase();
        if (
          !(
            e.kind === "Hostile mobs" && e.name !== "enderman" ||
            /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n)
          )
        )
          return false;
        const ex = e.position.x - feet.x;
        const ez = e.position.z - feet.z;
        const fwd = px * ex + pz * ez;
        const lat = Math.abs(px * ez - pz * ex);
        return fwd >= -0.5 && fwd < carvedDepth + 3 && lat < 1.5;
      });
      if (intruder) {
        const wpn = bot.inventory.items().find((i) => /sword|_axe/.test(i.name));
        let killed = false;
        if (wpn) {
          try {
            await pt(bot.equip(wpn, "hand"), 5000, "eq");
            for (let s = 0; s < 8 && bot.entities[intruder.id]; s += 1) {
              await pt(bot.attack(bot.entities[intruder.id]), 5000, "atk");
              await sleep(350);
            }
            killed = !bot.entities[intruder.id];
          } catch {
            killed = false;
          }
        }
        if (!killed) {
          // couldn't finish it — open the plug back up and abandon the pocket
          for (const c of sealedCells) {
            await executeAction(bot, { type: "dig", x: c.x, y: c.y, z: c.z, timeoutMs: 8000 }, mcData).catch(() => {});
          }
          sealedCells = null;
          sealMiss("mob-sealed-in");
          continue;
        }
      }
      // far end of the pocket — the wait loop re-pins the bot here so it
      // never drifts into melee reach of the doorway plug
      pocketDeep = { x: feet.x + px * carvedDepth + 0.5, y: feet.y, z: feet.z + pz * carvedDepth + 0.5 };
      corridorDir = [px, pz];
      // depth-3 fallback pockets still sit inside melee reach of a mob
      // hugging the plug (~3m) — deepen from inside once sealed. Digging
      // further straight ahead is safe: sealed in, worst case the cells are
      // undiggable and the pocket stays shallow.
      if (carvedDepth < 4) {
        let ext = carvedDepth;
        const extPerp = px !== 0 ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
        const EXT_OPEN = /air|cave_air|void_air|water|bubble|kelp|seagrass|lava/;
        while (ext < 5) {
          const nxt = [
            bot.blockAt(feet.offset(px * (ext + 1), 0, pz * (ext + 1))),
            bot.blockAt(feet.offset(px * (ext + 1), 1, pz * (ext + 1))),
          ];
          if (nxt.some((c) => !diggable(c))) break;
          // deepening digs past the corridor the carve-time leak check
          // verified — an unchecked side/back hole is how a skeleton shot
          // into a 'sealed' pocket. Each extension cell must keep solid
          // lateral walls, a solid floor, and a solid-or-diggable cell
          // beyond it (the future far-end wall)
          let extLeak = false;
          for (const [qx, qz] of extPerp) {
            for (const dy of [0, 1]) {
              const s = bot.blockAt(feet.offset(px * (ext + 1) + qx, dy, pz * (ext + 1) + qz));
              if (!s || EXT_OPEN.test(s.name)) {
                extLeak = true;
                break;
              }
            }
            if (extLeak) break;
          }
          if (!extLeak) {
            const fl = bot.blockAt(feet.offset(px * (ext + 1), -1, pz * (ext + 1)));
            if (!fl || EXT_OPEN.test(fl.name)) extLeak = true;
          }
          // same chimney rule as the carve check: the dy+2 cap above the
          // extension must stay solid, or a cave overhead drops mobs in
          if (!extLeak) {
            const cl = bot.blockAt(feet.offset(px * (ext + 1), 2, pz * (ext + 1)));
            if (!cl || EXT_OPEN.test(cl.name)) extLeak = true;
          }
          if (!extLeak) {
            for (const dy of [0, 1]) {
              const s = bot.blockAt(feet.offset(px * (ext + 2), dy, pz * (ext + 2)));
              if (!s || EXT_OPEN.test(s.name)) {
                extLeak = true;
                break;
              }
            }
          }
          if (extLeak) break;
          let okAll = true;
          for (const c of nxt) {
            const d = await executeAction(
              bot,
              { type: "dig", x: c.position.x, y: c.position.y, z: c.position.z, timeoutMs: 10000 },
              mcData
            );
            if (!d.ok) {
              okAll = false;
              break;
            }
          }
          if (!okAll) break;
          ext += 1;
        }
        if (ext > carvedDepth) {
          pocketDeep = { x: feet.x + px * ext + 0.5, y: feet.y, z: feet.z + pz * ext + 0.5 };
          log?.(`[burrow] pocket deepened ${carvedDepth}→${ext}`);
        }
      }
      // a depth-2 pocket leaves the far end ~2m off the single plug — inside
      // a zombie's swing (speedrun6 death #2: zombie@2m killed it mid-wait).
      // When the far wall couldn't be deepened, lay a SECOND wall on the
      // threshold cell — two full blocks between the mob and the bot's last
      // cell is geometrically out of melee reach
      const deepY = pocketDeep ? Math.hypot(pocketDeep.x - (feet.x + 0.5), pocketDeep.z - (feet.z + 0.5)) : carvedDepth;
      if (carvedDepth <= 2 && deepY <= 2.5 && solid?.name) {
        try {
          const mouth = feet.offset(0, 0, 0);
          const m1 = bot.blockAt(mouth);
          const m2 = bot.blockAt(mouth.offset(0, 1, 0));
          if (
            m1 && /air|cave_air|void_air/.test(m1.name) &&
            m2 && /air|cave_air|void_air/.test(m2.name)
          ) {
            const w1 = await executeAction(
              bot,
              { type: "place", item: solid.name, x: mouth.x, y: mouth.y, z: mouth.z, face: "top", timeoutMs: 6000 },
              mcData
            ).catch(() => ({ ok: false }));
            await sleep(180);
            const w2 = w1.ok
              ? await executeAction(
                  bot,
                  { type: "place", item: solid.name, x: mouth.x, y: mouth.y + 1, z: mouth.z, face: "top", timeoutMs: 6000 },
                  mcData
                ).catch(() => ({ ok: false }))
              : { ok: false };
            if (w2.ok) {
              sealedCells.push({ x: mouth.x, y: mouth.y, z: mouth.z }, { x: mouth.x, y: mouth.y + 1, z: mouth.z });
              log?.("[burrow] second wall on threshold — shallow pocket hardened");
            }
          }
        } catch {
          /* best-effort — shallow pocket still better than open ground */
        }
      }
      log?.(`[burrow] sealed pocket ${px},${pz} depth=${carvedDepth}`);
      // a dark sealed pocket is a legal vanilla spawn cell — anything can
      // materialize inside during the wait (death #1 on speedrun6 was a
      // zombie that spawned inside and beat the bot to death mid-wait).
      // Craft+place a torch inside when materials allow; the wait loop's
      // spawn-in fight covers the unlit case
      try {
        if (
          !bot.inventory.items().some((i) => i.name === "torch") &&
          countItem(bot, (i) => i.name === "coal" || i.name === "charcoal") > 0 &&
          countItem(bot, (i) => i.name === "stick") > 0
        ) {
          await ensureCraft(bot, mcData, "torch", 1).catch(() => {});
        }
        const torch = bot.inventory.items().find((i) => i.name === "torch");
        if (torch) {
          const mid = Math.max(1, Math.floor(carvedDepth / 2));
          const tp = await executeAction(
            bot,
            { type: "place", item: "torch", x: feet.x + px * mid, y: feet.y, z: feet.z + pz * mid, face: "top", timeoutMs: 6000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (tp.ok) log?.("[burrow] pocket lit — spawn-proofed");
        }
      } catch {
        /* lighting best-effort */
      }
      break;
    }
    if (!sealedCells) {
      const why = Object.entries(sealWhy)
        .map(([k, n]) => `${k}x${n}`)
        .join(",");
      log?.(`[burrow] no seal${why ? ` (${why})` : ""}${!solid ? " — no blocks" : ""}`);
      return retryElsewhere("no seal");
    }
  }
  // sealed in: hostiles outside the wall are unreachable — the reflex
  // seeing them anyway just pathfinds against the seal (and a creeper at
  // the wall blowing up means fighting was already lost). Park it.
  bot._inShelter = true;
  // one shot per seal: upgrade the pocket into a home (floor chest + kit +
  // claimed bed at the deep end) so future respawns land behind this wall
  // instead of the camped world spawn. Cheap while it sits out the night
  if (state && corridorDir && (!state.home?.claimed || Date.now() - state.home.at > 3600000)) {
    await fortifyPocket(bot, mcData, log, state, pocketDeep, sealedCells, corridorDir[0], corridorDir[1]).catch(() => false);
  }
  try {
    const t0 = Date.now();
    // daytime hide (force): skeletons/zombies burn in ~30-60s — 90s covers
    // it. A non-burning camper (creeper/spider) keeps safe() false for the
    // whole day otherwise, turning one mob into a 570s sit-out; the caller
    // sprints out instead
    const waitCap = force ? 150000 : 570000;
    // exit needs the day to HOLD: one good read then back to night/hostile
    // is the tod flap that unsealed the bot into a creeper — two consecutive
    // safe reads (each loop is ~4-16s) means the day is real.
    // A day-hide (or proactive dusk burrow) whose cap lands inside dusk or
    // night must NOT release at the cap — the exit would drop the bot into
    // the mob wave it dug in to avoid. The night-hold ceiling has to exceed
    // a full night measured from any seal phase: a day-hide that caps at
    // tod~23000 still needs ~10min to reach dawn, so share a generous
    // absolute ceiling (~one day-night cycle). safe() only releases on
    // real daylight — at night it can never fire, so the loop holds until
    // dawn unless the ceiling is hit (an escape valve for a broken safe()).
    let safeStreak = 0;
    let holdBeat = 0;
    // set when the camper-lockdown tunnel let us surface away from the seal
    // — the unseal/pillar exit below must NOT run: it would walk back into
    // the shaft the camper is sitting on.
    let tunnelEscape = false;
    // a lockdown tunnel is a one-shot: stripMine digs the same cells every
    // retry and its bail conditions (no pickaxe, nothing recraftable
    // underground) never change inside one sealed wait. Retrying every
    // ~4s loop turned a whole night's hold into "tunneling out" spam —
    // a failed try just keeps holding behind the intact seal.
    let lockdownTries = 0;
    let lockdownAt = 0;
    // night-shift anchor: the floor the pocket was sealed at, so the descent
    // cap measures depth below the seal — reset per hold
    let nightDigFloorY = null;
    let nightDigAt = 0;
    // a 0-dig stairDown inside a sealed hold means the tool can't harvest
    // the floor (dirt vs stone) or every dir is mob/fluid-blocked — neither
    // improves in 25s, so stop instead of spamming a stuck line all night
    let nightDigDone = false;
    // day-hide side-work pacers: a sealed daylight hold is dead time unless
    // it strips away from the mobs it can still see
    let sideDigAt = 0;
    let sideDigDone = false;
    // pocket-wall ore scan pacer — sealed-in walls are in reach, so ore
    // sealed inside the pocket gets mined during the wait
    let pocketOreAt = 0;
    // a mining pass needs a real food kit, not a snack: ~32 carried meals
    // (cooked meat + village bread) before any descent or strip starts —
    // descending near-empty is how the shaft ends at 0.5hp with nothing
    // edible below
    const FOOD_KIT_MIN = 32;
    while (
      Date.now() - t0 < waitCap ||
      // deep mining: a staircase ~9 below the seal with a SUSTAINABLE kit is
      // its own safe room — keep the hold (and descent) running past the cap
      // and through the day instead of releasing back to the lethal surface.
      // Requires a stone+ pick (a wooden one breaks mid-descent and strands
      // it with no wood to recraft — the y60 strand), food, and a wood
      // reserve (~8 planks-eq) for the stick/pick recrafts a long descent
      // burns through; without those it stays shallow and exits at dawn to
      // gather instead of committing to a descent it can't finish.
      (nightDigFloorY != null &&
        // a stalled shaft is not a safe room: once every stair/strip dir
        // stays blocked (nightDigDone) this clause sealed the bot in a mob
        // field forever doing nothing — drop it so normal timing frees the
        // exit instead of holding silent past dawn.
        !nightDigDone &&
        bot.entity.position.y < nightDigFloorY - 8 &&
        bot.inventory.items().some((i) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name)) &&
        (bot.food ?? 0) > 3 &&
        countItem(bot, CRAFTABLE_LOG) * 4 +
            countItem(bot, (i) => i.name.includes("planks")) +
            countItem(bot, "stick") * 2 >=
          6) ||
      (!safe() &&
        (bot.time?.timeOfDay ?? 0) >= 9500 &&
        // the 20min ceiling must never release into night proper: a zombie
        // or skeleton camper burns off at first light, so holding the seal
        // the extra few minutes frees the exit it would otherwise drop on
        // top of. Night proper (>=12541 or <1000) holds past the ceiling;
        // only the late-day portion stays time-bounded
        (Date.now() - t0 < 1200000 ||
          (bot.time?.timeOfDay ?? 0) >= 12541 ||
          (bot.time?.timeOfDay ?? 0) < 1000))
    ) {
      // deep mining: once the staircase is ~9 below the seal with a pickaxe
      // and food, the descent itself is the safe room — the lethal surface
      // is what's "safe" here, and releasing at dawn just resets the depth
      // back to the barren basin. A pickaxe means the stairs keep going;
      // keep the hold (and the descent) running across the day boundary.
      const deepMining =
        nightDigFloorY != null &&
        !nightDigDone &&
        bot.entity.position.y < nightDigFloorY - 8 &&
        bot.inventory.items().some((i) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name)) &&
        (bot.food ?? 0) > 3 &&
        countItem(bot, CRAFTABLE_LOG) * 4 +
            countItem(bot, (i) => i.name.includes("planks")) +
            countItem(bot, "stick") * 2 >=
          6;
      if (!deepMining && safe()) {
        safeStreak += 1;
        if (safeStreak >= 2) break;
      } else {
        safeStreak = 0;
      }
    // died inside the pocket and respawned somewhere else — the shelter is
    // gone with the corpse; abort so the runner can flee/re-gear instead of
    // standing naked on open ground for the rest of the night
    // the hold iteration can include a 20s+ strip mine — the 6s window
    // missed a suffocation death and the dead burrow kept "holding" at the
    // respawn instead of the corpse run; any new death since entry aborts
    if (state?._diedAt && (state._diedAt !== burrowDiedAt0 || Date.now() - state._diedAt < 6000)) {
      log?.("[burrow] died mid-wait — aborting shelter");
      return false;
    }
    await sleep(4000);
    // a multi-minute night hold logs nothing without this — the log
    // watchdog (240s silence) would kill a perfectly healthy wait
    if (++holdBeat % 15 === 0) {
      const todB = bot.time?.timeOfDay ?? -1;
      log?.(`[burrow] holding ${Math.round((Date.now() - t0) / 60000)}min tod=${todB}`);
    }
    // vanilla melee reaches through a 1-block face when the target hugs it —
    // a mob standing on the plug hits a bot pressed at the doorway. Keep the
    // bot pinned at the pocket's far end for the whole wait
    if (pocketDeep) {
      const away = bot.entity.position.distanceTo(
        new Vec3(pocketDeep.x, pocketDeep.y, pocketDeep.z)
      );
      // >8m out can't still be inside a ≤4-deep pocket — the bot died and
      // respawned elsewhere (the 6s diedAt check misses when the loop was
      // mid-await), or it got ejected. The pin-back goto would retry "no
      // path" on an unreachable sealed cell until the 20min ceiling
      if (away > 8) {
        log?.(`[burrow] left the pocket (${away.toFixed(0)}m away) — aborting shelter`);
        return false;
      }
      if (away > 1.2) {
        await executeAction(
          bot,
          { type: "goto", x: pocketDeep.x, y: pocketDeep.y, z: pocketDeep.z, range: 0.4, timeoutMs: 6000 },
          mcData
        ).catch(() => {});
      }
    }
    // a camper at the open shaft mouth is in melee reach of the bottom —
    // swing at it every loop instead of turtling forever. And a sealed dark
    // pocket is a legal vanilla spawn cell: anything that materializes
    // inside is within reach, so swing even bare-handed — cornered beats
    // standing still while it kills us
    const camper = findHostile(bot, 5);
    const wpn = bot.inventory.items().find((i) => /sword|_axe/.test(i.name));
    if (camper) {
      try {
        if (wpn && !/sword|_axe/.test(bot.heldItem?.name || "")) {
          await pt(bot.equip(wpn, "hand"), 4000, "eq");
        }
        await pt(bot.attack(camper), 6000, "attack");
      } catch {
        /* out of reach — keep waiting */
      }
    }
    // night shift: a sealed pocket is the safest room on this map — nothing
    // topside reaches us here, and underground night work is what reaches
    // iron on a starved seed. Instead of idling till dawn keep the
    // staircase going DOWN under the intact seal. pocketDeep tracks the new
    // floor so the pin-abort (>8m from refuge) never trips on our own
    // staircase; capped ~15 below the seal so the dawn climb-out stays a
    // short walk, and stairDown's own guards refuse lava/water/cliffs/
    // mob-doorways.
    if (
      ((bot.time?.timeOfDay ?? 0) >= 12541 || deepMining) &&
      !tunnelEscape &&
      !camper &&
      !nightDigDone &&
      // a naked bot digs the soft top then stalls on stone ("cannot harvest
      // stone with dirt") — hands get no drop and ~10x slower. No pickaxe
      // means the sealed night is just a wait: don't start the descent
      hasPickaxe(bot) &&
      // and a pickaxe that won't outlive the shaft is worse than none: a
      // wooden pick snaps mid-descent and can't recraft underground, so a
      // sealed night ends stranded at y~58 fisting stone. Only go deep on a
      // durable pick, or a carried kit that rebuilds one when it breaks.
      (hasDurablePick(bot) || canRecraftPickHere(bot)) &&
      // the night shift is still a mine run — same food-kit floor as the
      // surface descent: without ~32 carried meals a starving hold waits
      // for dawn instead of digging all night at 0.5hp. deepMining already
      // committed below the seal keeps its own sustain rule
      (stockFoodCount(bot) >= FOOD_KIT_MIN || deepMining) &&
      Date.now() - nightDigAt > 25000
    ) {
      if (nightDigFloorY == null) nightDigFloorY = Math.floor(bot.entity.position.y);
      nightDigAt = Date.now();
      // deep mining removes the 15-below-seal climb-out cap and aims for the
      // iron band — that's the whole point of staying down past dawn. Even
      // WITHOUT the sustain kit, a 15-below cap on a high surface (~y57) is
      // too shallow for iron (~0.5% vs ~2% at y36): the strip-mine that runs
      // once the descent bottoms out is what finds ore, so bottom out inside
      // the band. min() keeps a low surface's shallower cap — don't dig a y45
      // seal's basement deeper than the seal intends.
      if (bot.entity.position.y > (deepMining ? 28 : Math.min(nightDigFloorY - 15, 36))) {
        const shifted = await stairDown(bot, mcData, 2, log).catch(() => null);
        if (!shifted?.digs) {
          // every stair dir stayed blocked — mob-projected doors on a dense
          // field, or fluid/drop. stripMine seals and fights through cells
          // stairDown refuses outright, so try sideways before calling the
          // shaft done: it can still reach ore or a better pocket, and a
          // cleared dir lets a later pass descend again. Only mark the hold
          // done when the strip also moves nothing.
          const sd = state._nightStripDir || [Math.random() < 0.5 ? 1 : -1, 0];
          state._nightStripDir = sd;
          const sm = await stripMine(bot, mcData, 4, log, sd).catch(() => null);
          if (!sm || !(sm.mined > 0)) {
            nightDigDone = true;
          } else {
            const np = bot.entity.position.floored();
            pocketDeep = { x: np.x + 0.5, y: np.y, z: np.z + 0.5 };
            log?.(`[burrow] night shift: down blocked — strip-mined ${sm.mined} at y=${np.y}`);
          }
        }
        if (shifted?.digs > 0) {
          const np = bot.entity.position.floored();
          pocketDeep = { x: np.x + 0.5, y: np.y, z: np.z + 0.5 };
          log?.(`[burrow] night shift: descended to y=${np.y} — top stays sealed`);
        }
      } else {
        // descent capped at iron level: spend the rest of the hold strip-
        // mining a horizontal tunnel instead of idling — the descent alone
        // never touched ore before dawn pulled us back out
        const sd = state._nightStripDir || [Math.random() < 0.5 ? 1 : -1, 0];
        state._nightStripDir = sd;
        const sm = await stripMine(bot, mcData, 6, log, sd).catch(() => null);
        if (sm?.flooded) {
          // the strip broke into a drowned aquifer — holding at this depth is
          // a drowning trap. Climb back toward the seal top and hold there;
          // the flooded tunnel level stays walled off below. nightDigDone
          // stops further descent this hold
          nightDigDone = true;
          for (let c = 0; c < 14; c += 1) {
            const up1 = await stairwayUp(bot, mcData, 1, log).catch(() => false);
            if (!up1) break;
            const np2 = bot.entity.position.floored();
            pocketDeep = { x: np2.x + 0.5, y: np2.y, z: np2.z + 0.5 };
            if (bot.entity.position.y >= nightDigFloorY - 2) break;
          }
          log?.(`[burrow] night shift: flooded tunnel — retreated to y=${Math.floor(bot.entity.position.y)}`);
        } else if (sm?.mined > 0) {
          const np = bot.entity.position.floored();
          pocketDeep = { x: np.x + 0.5, y: np.y, z: np.z + 0.5 };
          log?.(`[burrow] night shift: strip-mined ${sm.mined} (${sm.oreHits || 0} ore) at y=${np.y}`);
        } else nightDigDone = true;
      }
    }
    // sealed day-shift: a daylight hide holds against the mob outside —
    // the wait is dead time unless it digs. Strip a short 1x2 in the
    // direction AWAY from the nearest remembered hostile (their positions
    // are known), so the tunnel grows toward clean ground and whatever ore
    // the face exposes gets mined.
    // The 32-kit gate covers the deliberate trip TO the mine — a sealed
    // hold digs whenever it has a pickaxe (the user wants a burrowed bot
    // working, not idling: "замурованный то может дальше копать").
    if (
      !tunnelEscape &&
      !camper &&
      !nightDigDone &&
      !sideDigDone &&
      !deepMining &&
      hasPickaxe(bot) &&
      (bot.food ?? 20) > 6 &&
      (bot.time?.timeOfDay ?? 0) < 12541 &&
      Date.now() - sideDigAt > 20000
    ) {
      sideDigAt = Date.now();
      const sideMob = findHostile(bot, 40);
      let sDir = state?._pocketStripDir;
      if (sideMob) {
        const fp2 = bot.entity.position;
        const cp2 = sideMob.position;
        sDir =
          Math.abs(cp2.x - fp2.x) > Math.abs(cp2.z - fp2.z)
            ? [-Math.sign(cp2.x - fp2.x), 0]
            : [0, -Math.sign(cp2.z - fp2.z)];
        if (state) state._pocketStripDir = sDir;
      } else if (!sDir) {
        sDir = [Math.random() < 0.5 ? 1 : -1, 0];
        if (state) state._pocketStripDir = sDir;
      }
      const sm = await stripMine(bot, mcData, 6, log, sDir).catch(() => null);
      if (sm?.flooded || !(sm?.mined > 0)) {
        // flooded face or every dir blocked — the seal stays intact; just
        // stop re-spamming the same face for the rest of this hold
        sideDigDone = true;
      } else {
        const np3 = bot.entity.position.floored();
        pocketDeep = { x: np3.x + 0.5, y: np3.y, z: np3.z + 0.5 };
        log?.(`[burrow] day shift: strip-mined ${sm.mined} (${sm.oreHits || 0} ore) away from ${sideMob?.name || "open field"}`);
      }
    }
    // ore in the pocket wall: the seal plug cells stay untouched, but any
    // ore that ended up inside the pocket is in reach — mine it during the
    // wait instead of standing next to it. If a dig breaches into open cave
    // air with a mob in view, plug the hole straight back.
    if (!camper && hasPickaxe(bot) && Date.now() - pocketOreAt > 15000) {
      pocketOreAt = Date.now();
      try {
        const sealSet = new Set((sealedCells || []).map((c) => `${c.x},${c.y},${c.z}`));
        const ores =
          bot.findBlocks?.({
            matching: (b) =>
              b && /_ore$/.test(b.name || "") && !sealSet.has(`${b.position.x},${b.position.y},${b.position.z}`),
            maxDistance: 4,
            count: 3,
          }) || [];
        for (const op of ores) {
          const fb2 = bot.entity.position.floored();
          // never mine the floor cells the pocket stands on — its depth is
          // the margin against the mobs above
          if (op.x === fb2.x && op.z === fb2.z && op.y <= fb2.y) continue;
          const oreName = bot.blockAt(op)?.name || "ore";
          const dd = await executeAction(
            bot,
            { type: "dig", x: op.x, y: op.y, z: op.z, timeoutMs: 10000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (dd?.ok !== false) {
            log?.(`[burrow] pocket ore: mined ${oreName} @${op.x},${op.y},${op.z}`);
            const hole = bot.blockAt(op);
            if (hole && /^(air|cave_air|void_air)$/.test(hole.name) && findHostile(bot, 14)) {
              const plug = bot.inventory.items().find((i) => /^(dirt|cobblestone|stone|.*_planks|gravel|sand)$/.test(i.name));
              const face = bot.blockAt(op.offset(0, -1, 0));
              if (plug && face && face.boundingBox === "block") {
                try {
                  await bot.equip(plug, "hand");
                  await pt(bot.placeBlock(face, new Vec3(0, 1, 0)), 4000, "plug");
                  log?.("[burrow] pocket ore breached the wall — plugged back");
                } catch {}
              }
            }
          }
        }
      } catch {}
    }
    // pocket greenhouse: a sealed pocket is the only guaranteed-safe grow
    // space this world offers — till a floor cell, drop the seeds the
    // gather pass already collected, and let the night hold itself grow
    // food. Torch light inside the pocket meets the crop's 9+ requirement
    if (bot.food != null && bot.food <= 4 && !state._pocketFarmTried) {
      state._pocketFarmTried = true;
      const seeds2 = bot.inventory.items().find((i) => /_seeds$/.test(i.name));
      const hoeNow = () => bot.inventory.items().find((i) => /_hoe$/.test(i.name));
      const tillAndPlant = async (soilBlock, cropPos) => {
        // crop needs light 9+ at its own cell — torch or daylight
        const cc = cropPos && bot.blockAt(cropPos);
        if (!cc || cc.name !== "air" || ((cc.light ?? 0) < 9 && (cc.skyLight ?? 0) < 9)) return false;
        if (soilBlock.name !== "farmland") {
          let hoe = hoeNow();
          if (!hoe) {
            await ensureCraft(bot, mcData, "wooden_hoe", 1).catch(() => null);
            hoe = hoeNow();
          }
          if (!hoe) return false;
          try {
            await bot.equip(hoe, "hand");
            await pt(bot.activateBlock(soilBlock), 4000, "till");
          } catch {
            return false;
          }
        }
        const tilledNow = bot.blockAt(soilBlock.position);
        if (tilledNow?.name !== "farmland") return false;
        try {
          await bot.equip(seeds2, "hand");
          await pt(bot.activateBlock(tilledNow), 4000, "plant");
          state.pocketFarm = true;
          log?.(`[burrow] pocket farm planted @${soilBlock.position.x},${soilBlock.position.z}`);
          return true;
        } catch {
          return false;
        }
      };
      if (seeds2) {
        const fp3 = bot.entity.position.floored();
        let planted = false;
        outer: for (let dx = -2; dx <= 2 && !planted; dx += 1) {
          for (let dz = -2; dz <= 2; dz += 1) {
            const soilCell = bot.blockAt(fp3.offset(dx, -1, dz));
            if (!soilCell) continue;
            if (!/^(dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mycelium|farmland)$/.test(soilCell.name)) continue;
            planted = await tillAndPlant(soilCell, fp3.offset(dx, 0, dz));
          }
        }
        // stone floor — nothing to till. If we carry dirt (the descent digs
        // plenty), place a farm cell: drop a dirt block onto an adjacent
        // floor cell, till it, and plant on top — a raised bed in the pocket
        if (!planted) {
          const dirt = bot.inventory.items().find((i) => /^(dirt|coarse_dirt|grass_block|rooted_dirt|podzol)$/.test(i.name));
          if (dirt) {
            outer2: for (let dx = -2; dx <= 2 && !planted; dx += 1) {
              for (let dz = -2; dz <= 2; dz += 1) {
                if (dx === 0 && dz === 0) continue; // the bot's own cell
                const below = bot.blockAt(fp3.offset(dx, -1, dz));
                const cell = bot.blockAt(fp3.offset(dx, 0, dz));
                const above = bot.blockAt(fp3.offset(dx, 1, dz));
                if (!below || !cell || !above) continue;
                if (below.boundingBox !== "block" || cell.name !== "air" || above.name !== "air") continue;
                try {
                  await bot.equip(dirt, "hand");
                  await pt(bot.placeBlock(below, new Vec3(0, 1, 0)), 5000, "farmdirt");
                  const newDirt = bot.blockAt(fp3.offset(dx, 0, dz));
                  if (!/dirt|farmland/.test(newDirt?.name || "")) continue;
                  planted = await tillAndPlant(newDirt, fp3.offset(dx, 1, dz));
                  break outer2;
                } catch {
                  /* placement failed — next cell */
                }
              }
            }
          }
        }
      }
    }
    // camper lockdown: a non-burning mob parked on the plug keeps safe()
    // false for the whole day — the loop would hold to the 20min ceiling
    // and release at NIGHT straight on top of it. In real daylight, tunnel
    // out the side instead: strip a 1x2 away from the camper and stair up
    // to the surface ~10m off. The cap/seal stays intact above, so the
    // camper can't follow through the shaft it is camping.
    const todNow = bot.time?.timeOfDay ?? -1;
    // the safe() release checks <40m — a camper parked 15-40m blocks the dawn
    // exit forever yet never came inside the old tunnel radius (14, then 28),
    // so the hold ran to the 20min ceiling and released at night on top of it
    const lockdownMob = findHostile(bot, 40);
    if (
      pocketDeep &&
      lockdownTries < 3 &&
      Date.now() - lockdownAt > 90000 &&
      lockdownMob &&
      ((bot.food ?? 20) > 6 || bot.entity.position.y < 63) &&
      todNow > 1000 &&
      todNow < 11000 &&
      Date.now() - t0 > 200000
    ) {
      // one aborted tunnel (stripMine walled a skeleton at 7m, mined=0)
      // used to end every retry and the pocket held the whole morning —
      // retry up to 3x, 90s apart, swinging to the perpendicular sides
      lockdownTries += 1;
      lockdownAt = Date.now();
      const fp = bot.entity.position;
      const cp = lockdownMob.position;
      const away0 =
        Math.abs(cp.x - fp.x) > Math.abs(cp.z - fp.z)
          ? [-Math.sign(cp.x - fp.x) || 1, 0]
          : [0, -Math.sign(cp.z - fp.z) || 1];
      const awayDir = [away0, [away0[1], away0[0]], [-away0[1], -away0[0]]][lockdownTries - 1];
      log?.(`[burrow] camper lockdown (${lockdownMob.name}) try ${lockdownTries} dir ${awayDir} — tunneling out`);
      // 10 cells surfaced back into the pack: the camper tracks the tunnel
      // through the ceiling, so a shallow escape lands under it. 18 cells
      // puts real horizontal distance between the exit and the kill ring
      const tunnelLen = (bot.food ?? 20) > 6 ? 18 : 8;
      const mined = (await stripMine(bot, mcData, tunnelLen, log, awayDir).catch(() => null))?.mined || 0;
      const up = mined > 2 && (await stairwayUp(bot, mcData, 10, log).catch(() => false));
      if (up) {
        log?.("[burrow] tunneled out clear of the camper");
        tunnelEscape = true;
        break;
      }
      // tunnel failed — the seal above is intact, keep holding
    }
  }
  // campers re-close during the ~15s climb-out — hold the pocket until the
  // mouth is clear (or ~2min passes) before breaking the seal
  const tHold = Date.now();
  while (!tunnelEscape && findHostile(bot, 10) && Date.now() - tHold < (force ? 30000 : 120000)) {
    if (state?._diedAt && Date.now() - state._diedAt < 6000) return false;
    const camper = findHostile(bot, 5);
    const armed2 = bot.inventory.items().some((i) => /sword|_axe/.test(i.name));
    if (camper && armed2) {
      try {
        await pt(bot.attack(camper), 6000, "attack");
      } catch {
        /* out of reach — keep waiting */
      }
    }
    await sleep(3000);
  }
  // still camped in melee reach at the hold cap — walking out the plug is
  // the recurring exit death (the camper lands its hits before the sprint
  // even engages). Rain keeps zombies/skeletons from ever burning off, so
  // waiting longer doesn't help either. Escape sideways instead: strip a
  // 1x2 away from the camper and stair up ~10m off — the same tunnel the
  // wait-loop lockdown digs; the plug stays sealed behind us
  if (!tunnelEscape) {
    const foe = findHostile(bot, 10);
    // Surface and hungry: unseal and look for animals. Underground the
    // skeleton does not burn, and opening the seal at 1 hp is the shot.
    const caveCamp = foe && bot.entity.position.y < 63;
    if (foe && ((bot.food ?? 20) > 6 || caveCamp)) {
      const fp = bot.entity.position;
      const cp = foe.position;
      const awayDir =
        Math.abs(cp.x - fp.x) > Math.abs(cp.z - fp.z)
          ? [-Math.sign(cp.x - fp.x), 0]
          : [0, -Math.sign(cp.z - fp.z)];
      const tunnelLen = (bot.food ?? 20) > 6 ? 18 : 8;
      log?.(`[burrow] still camped at exit — tunneling out (${foe.name})`);
      const mined = (await stripMine(bot, mcData, tunnelLen, log, awayDir).catch(() => null))?.mined || 0;
      const up = mined > 2 && (await stairwayUp(bot, mcData, 10, log).catch(() => false));
      if (up) {
        log?.("[burrow] tunneled out clear of the camper");
        tunnelEscape = true;
      } else if (caveCamp) {
        log?.("[burrow] underground camper — keeping the seal");
        return true;
      }
    }
  }
  // dig out the sealed doorway, step back into the open shaft, then pillar
  // up the shaft to the surface (can't pillar inside the pocket — ceiling)
  if (sealedCells?.length && !tunnelEscape) {
    for (const c of sealedCells) {
      try {
        await executeAction(
          bot,
          { type: "dig", x: c.x, y: c.y, z: c.z, timeoutMs: 10000 },
          mcData
        );
      } catch {
        /* seal gone — climb anyway */
      }
    }
    try {
      await executeAction(
        bot,
        { type: "goto", x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5, range: 0.5, timeoutMs: 8000 },
        mcData
      );
    } catch {
      /* pillar wherever we are */
    }
  }
  if (solid && !tunnelEscape) {
    for (let i = 0; i < dug + 3 && bot.entity.position.floored().y < entry.y; i++) {
      const ref = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
      if (!ref || ref.name === "air") break;
      try {
        await pt(bot.equip(solid, "hand"), 8000, "equip");
        bot.setControlState("jump", true);
        await pt(bot.placeBlock(ref, new Vec3(0, 1, 0)), 8000, "placeBlock");
        bot.setControlState("jump", false);
        await sleep(250);
      } catch {
        bot.setControlState("jump", false);
        break;
      }
    }
  }
  } finally {
    bot._inShelter = false;
  }
  // surface straight into a camper is the recurring exit death — sprint a
  // short separation burst away from any hostile already in melee range
  try {
    // sprint away on EVERY exit, and keep sprinting while any hostile is
    // within bow range (50m) — a camper at ~35m lands arrows 6s after a
    // short burst ends, so the sprint only ends on real separation
    const hostileNear = () =>
      Object.values(bot.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity) return false;
        const n = String(e.name || "").toLowerCase();
        return (
          /zombie|creeper|spider|husk|vex|slime|skeleton|stray|pillager|drowned/.test(n) &&
          e.position.distanceTo(bot.entity.position) < 50
        );
      });
    const nearest = () =>
      Object.values(bot.entities || {})
        .filter((e) => {
          if (!e?.position || e === bot.entity) return false;
          const n = String(e.name || "").toLowerCase();
          return /zombie|creeper|spider|husk|vex|slime|skeleton|stray|pillager|drowned/.test(n);
        })
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
    bot.setControlState("sprint", true);
    bot.setControlState("forward", true);
    bot.setControlState("jump", false);
    const t0 = Date.now();
    while (Date.now() - t0 < 9000) {
      const w = nearest();
      const yaw = w ? fleeYaw(bot) : bot.entity.yaw;
      bot.look(yaw, 0, true);
      await sleep(140);
      if (Date.now() - t0 > 2500 && !hostileNear()) break;
    }
    bot.setControlState("forward", false);
    bot.setControlState("sprint", false);
  } catch {
    /* exit sprint is best-effort */
  }
  log?.("[burrow] dawn — back out");
  return true;
}

// Food management: starvation is what actually kills the marathon run —
// at foodLevel 0 the bot can't sprint and sits at ~0.5hp where any damage
// is fatal. Eat carried food first; when empty, hunt farm animals and eat
// the drops raw (safe raw: beef/pork/mutton/rabbit/cod/salmon — raw
// chicken's hunger effect makes it a last resort).
// every edible in the game counts toward the kit — cooked/raw meat, bread,
// crops, berries, melon, stews, kelp, honey, chorus — while the poison
// foods (spider eye, poisonous potato, pufferfish) are excluded up front:
// the leading lookahead rejects them wherever a real food name is a
// substring, so every .test() below is safe on its own
const EDIBLE_FOOD =
  /^(?!.*(?:spider_eye|poisonous_potato|pufferfish)).*(?:cooked|beef|pork|bread|apple|carrot|potato|baked|cod|salmon|tropical_fish|cake|cookie|melon|pie|stew|soup|berries|mutton|rabbit(?!_foot|_hide)|beetroot(?!_seeds)|dried_kelp|honey_bottle|chorus_fruit)/;
const SAFE_RAW = /beef|porkchop|mutton|^rabbit$|raw_rabbit|cod|salmon/;
// smelts to a denser ration — raw meat plus baked potato and dried kelp
const COOKABLE = /beef|porkchop|mutton|^rabbit$|raw_rabbit|cod|salmon|^potato$|^kelp$/;

function stockFoodCount(bot) {
  return bot.inventory
    .items()
    .reduce(
      (n, i) =>
        n +
        (EDIBLE_FOOD.test(i.name) || SAFE_RAW.test(i.name) || i.name === "rotten_flesh" || i.name === "chicken"
          ? i.count
          : 0),
      0
    );
}

// bank carried food for a descent: hunts prey but KEEPS the drops instead
// of topping the meter — the strip mine at y<=16 offers no food for ~10+
// min, and descending empty-handed is how the underground starving loop starts
async function stockFood(bot, mcData, state, log, want = 12) {
  const carried = () => stockFoodCount(bot);
  // free calories first: an edible drop on the ground costs a walk, not a chase
  const drop = droppedItemEntity(bot, mcData, [
    "rotten_flesh", "beef", "porkchop", "mutton", "rabbit", "chicken",
    "cod", "salmon", "tropical_fish",
    "bread", "potato", "carrot", "beetroot", "apple", "golden_apple",
    "sweet_berries", "glow_berries", "melon_slice", "cookie", "cake",
    "pumpkin_pie", "mushroom_stew", "rabbit_stew", "beetroot_soup",
    "dried_kelp", "kelp", "honey_bottle", "chorus_fruit",
    "cooked_beef", "cooked_porkchop", "cooked_mutton", "cooked_chicken",
    "cooked_rabbit", "cooked_cod", "cooked_salmon", "baked_potato",
  ]);
  if (drop && drop.position.distanceTo(bot.entity.position) <= 12) {
    await executeAction(
      bot,
      { type: "goto", x: Math.floor(drop.position.x), y: Math.floor(drop.position.y), z: Math.floor(drop.position.z), range: 1, timeoutMs: 10000 },
      mcData
    ).catch(() => ({ ok: false }));
  }
  // village hay edge: a bale uncrafts to 9 wheat = 3 bread — the single
  // densest food source on any seed that has one, and it costs a dig not a
  // chase. Sweep EVERY visible bale (villages stack them by the dozen —
  // a full field bakes several stacks of bread), then craft the lot.
  let swept = 0;
  for (let i = 0; i < 4; i++) {
    let hay = null;
    try {
      hay = bot.findBlock?.({ matching: (b) => b && b.name === "hay_block", maxDistance: 32 });
    } catch {
      /* none visible */
    }
    if (!hay) break;
    const d = await executeAction(
      bot,
      { type: "dig", x: hay.position.x, y: hay.position.y, z: hay.position.z, timeoutMs: 15000 },
      mcData
    ).catch(() => ({ ok: false }));
    if (!d.ok) break;
    swept++;
  }
  if (swept > 0) {
    const hayHeld = countItem(bot, (i) => i.name === "hay_block");
    if (hayHeld > 0) await ensureCraft(bot, mcData, "wheat", hayHeld).catch(() => ({ ok: false }));
    if (countItem(bot, "wheat") >= 3) {
      const bc = await ensureCraft(bot, mcData, "bread", Math.floor(countItem(bot, "wheat") / 3)).catch(() => ({ ok: false }));
      if (bc.ok) log?.(`[food] stock hay→bread x${swept} (carried=${carried()})`);
    }
  }
  // field forage: every food the world grows, each biome feeding
  // differently — berry bushes and glow-vines (right-click harvest), melon
  // blocks, ripe village crops, and kelp for the furnace. Sweep whatever
  // grows in reach, not just meat and hay.
  const forageTargets = [
    { re: /^sweet_berry_bush$/, act: true },
    { re: /^cave_vines(_plant)?$/, act: true, needProp: "berries" },
    { re: /^melon(_block)?$/ },
    { re: /^(carrots|potatoes|wheat)$/, age: 7 },
    { re: /^beetroots$/, age: 3 },
  ];
  for (let i = 0; i < 24 && carried() < want; i++) {
    let hit = null;
    for (const f of forageTargets) {
      let b = null;
      try {
        b = bot.findBlock?.({
          matching: (blk) => {
            if (!blk || !f.re.test(blk.name)) return false;
            if (f.age != null) return (blk._properties?.age ?? 0) >= f.age;
            if (f.needProp) return blk._properties?.[f.needProp] === true;
            return true;
          },
          maxDistance: 24,
        });
      } catch {
        /* scan failed */
      }
      if (b) {
        hit = { b, f };
        break;
      }
    }
    if (!hit) break;
    if (hit.f.act) {
      const g = await executeAction(
        bot,
        { type: "goto", x: hit.b.position.x, y: hit.b.position.y, z: hit.b.position.z, range: 2, timeoutMs: 12000 },
        mcData
      ).catch(() => ({ ok: false }));
      if (!g.ok) break;
      try {
        await pt(bot.activateBlock(bot.blockAt(hit.b.position) || hit.b), 5000, "forage");
      } catch {}
    } else {
      const d = await executeAction(
        bot,
        { type: "dig", x: hit.b.position.x, y: hit.b.position.y, z: hit.b.position.z, timeoutMs: 15000 },
        mcData
      ).catch(() => ({ ok: false }));
      if (!d.ok) break;
    }
  }
  // raw chicken carries the hunger effect and isn't counted edible — skip it.
  // Same walk-chase ceiling as the hunt: food<=6 can't sprint, and fleeing
  // livestock outruns a walk — only the chicken is catchable on foot.
  const stockPrey = bot.food > 6 ? ["cow", "pig", "sheep", "rabbit"] : ["chicken"];
  const huntMs = (bot.food ?? 20) <= 6 ? 8000 : 14000;
  const huntTries = (bot.food ?? 20) <= 6 ? 1 : 3;
  for (const prey of stockPrey) {
    for (let i = 0; i < huntTries && carried() < want; i++) {
      const r = await executeAction(
        bot,
        { type: "attack", name: prey, maxDurationMs: huntMs, maxDistance: 32 },
        mcData
      ).catch(() => ({ ok: false }));
      if (!r.ok) break;
      await sleep(400);
    }
  }
  // cooked meat is ~2.5x the calories of raw for the same bank count — once
  // the hunt has gathered a real batch (~8+), fire a furnace (craft+place if
  // needed, then dig it back up so the iron smelter can reuse it underground)
  const rawTotal = bot.inventory.items().reduce((n, i) => n + (COOKABLE.test(i.name) ? i.count : 0), 0);
  if (rawTotal >= 8) {
    await cookFoodStock(bot, mcData, log);
  }
  return { ok: carried() >= want, stocked: carried() };
}

// smelt whatever raw meat is in the bank — one 8-item batch keeps the call
// well under the step watchdog, and stockFood re-runs until the bank is full
async function cookFoodStock(bot, mcData, log) {
  const raws = bot.inventory.items().filter((i) => COOKABLE.test(i.name) && i.count > 0);
  if (!raws.length) return 0;
  // find a furnace already standing; otherwise craft+place our own
  const hasFurnace = () =>
    bot.findBlock?.({
      matching: (b) => b && /^(furnace|blast_furnace|smoker)$/.test(b.name),
      maxDistance: 12,
    });
  let fb = null;
  try {
    fb = hasFurnace();
  } catch {
    /* scan failed */
  }
  let placedOurs = false;
  if (!fb) {
    if (!countItem(bot, "furnace") && countItem(bot, "cobblestone") >= 8) {
      await ensureCraft(bot, mcData, "furnace", 1).catch(() => ({ ok: false }));
    }
    if (countItem(bot, "furnace")) {
      const p = await executeAction(bot, { type: "place", item: "furnace", timeoutMs: 10000 }, mcData).catch(() => ({ ok: false }));
      if (p.ok) placedOurs = true;
    }
    try {
      fb = hasFurnace();
    } catch {
      /* scan failed */
    }
    if (!fb) return 0;
  }
  let cooked = 0;
  for (const r of raws) {
    let left = r.count;
    while (left > 0 && cooked < 16) {
      const n = Math.min(left, 8);
      const s = await executeAction(
        bot,
        { type: "smelt", item: r.name, count: n, timeoutMs: n * 11000 + 20000 },
        mcData
      ).catch(() => ({ ok: false }));
      if (!s.ok) break;
      cooked += n;
      left -= n;
    }
  }
  if (cooked) log?.(`[food] cooked ${cooked} raw for the descent bank`);
  // take the furnace back — iron smelting below ground needs it anyway
  if (placedOurs && fb?.position) {
    await executeAction(
      bot,
      { type: "dig", x: fb.position.x, y: fb.position.y, z: fb.position.z, timeoutMs: 8000 },
      mcData
    ).catch(() => ({ ok: false }));
  }
  return cooked;
}

export async function ensureFed(bot, mcData, log, state = null) {
  // vanilla regen needs food >= 18: a bot parked at HP 1 / food 12 never
  // healed (whole night at 1.0f). Wounded, eat up to the regen line
  const wounded = (bot.health ?? 20) < 12;
  if (bot.food == null || bot.food >= (wounded ? 18 : 14)) return { ok: true, ate: false };
  let ate = false;
  // eat whatever's edible, preferring cooked/carried food
  for (let i = 0; i < 6 && bot.food < 19; i++) {
    const f =
      bot.inventory.items().find((i) => EDIBLE_FOOD.test(i.name)) ||
      bot.inventory.items().find((i) => SAFE_RAW.test(i.name)) ||
      (bot.food <= 8 ? bot.inventory.items().find((i) => /chicken/.test(i.name)) : null) ||
      // rotten flesh is a desperation food: its 80% hunger effect strips
      // sprint, so it stays below the safe-food picks. But sprint is already
      // gone under 6 — waiting for literally 0 just starts starvation damage
      // first (the starve-walk death loop this run kept hitting). Eat at <=4:
      // no sprint left to lose, damage hasn't started.
      (bot.food <= 4 ? bot.inventory.items().find((i) => i.name === "rotten_flesh") : null);
    if (!f) break;
    const r = await executeAction(bot, { type: "eat", item: f.name, timeoutMs: 12000 }, mcData).catch((e) => ({
      ok: false,
      message: e?.message || String(e),
    }));
    if (r.ok) {
      ate = true;
      log?.(`[food] ate ${f.name} (food=${bot.food})`);
    } else break;
  }
  if (bot.food >= 10) return { ok: true, ate };
  // Cook raw meat before hunting for more: a raw porkchop is 3 food, cooked
  // is 8 — with a furnace and any fuel, smelting what's in hand triples the
  // yield and beats another chase. Any furnace-type block counts (the iron
  // phase carries one), any burnable item fuels it.
  try {
    const raw = bot.inventory.items().find((i) => /^(beef|porkchop|mutton|rabbit|chicken|cod|salmon|potato)$/.test(i.name));
    let furnaceBlock = null;
    try {
      furnaceBlock = bot.findBlock?.({ matching: (b) => b?.name === "furnace", maxDistance: 24 });
    } catch {
      /* keep null */
    }
    if (!furnaceBlock && bot.inventory.items().some((i) => i.name === "furnace")) {
      const feet0 = bot.entity.position.floored();
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cell = bot.blockAt(feet0.offset(dx, 0, dz));
        const under = bot.blockAt(feet0.offset(dx, -1, dz));
        if (!cell || cell.name !== "air" || !under || under.name === "air") continue;
        const pl = await executeAction(
          bot,
          { type: "place", item: "furnace", x: cell.position.x, y: cell.position.y, z: cell.position.z, timeoutMs: 8000 },
          mcData
        ).catch(() => ({ ok: false }));
        if (pl.ok) break;
      }
    }
    const fuel = bot.inventory.items().find((i) => /coal|charcoal|_log$|_planks$|stick|blaze_rod|lava_bucket/.test(i.name));
    if (raw && fuel && bot.food < 10) {
      const sm = await executeAction(
        bot,
        { type: "smelt", item: raw.name, fuel: fuel.name, count: Math.min(raw.count, 4), timeoutMs: 30000 },
        mcData
      ).catch(() => ({ ok: false }));
      if (sm.ok) log?.(`[food] cooked ${raw.name}`);
      // eat the freshly cooked batch
      for (let i = 0; i < 4 && bot.food < 19; i++) {
        const f = bot.inventory.items().find((i) => EDIBLE_FOOD.test(i.name));
        if (!f) break;
        const r = await executeAction(bot, { type: "eat", item: f.name, timeoutMs: 12000 }, mcData).catch(() => ({ ok: false }));
        if (r.ok) {
          ate = true;
          log?.(`[food] ate ${f.name} (food=${bot.food})`);
        } else break;
      }
      if (bot.food >= 10) return { ok: true, ate };
    }
  } catch {
    /* cook is best-effort — fall through to the hunt */
  }
  // hunt: chase down farm animals within 48 — each kill ~1-3 raw meat.
  // Zombies count when starving: rotten_flesh restores 4 food (the 30%
  // hunger-effect risk beats guaranteed starvation at food=0). But at
  // one-hit hp, meleeing a zombie barehanded is suicide — animals don't
  // fight back, so at hp<=4 only prey that can't retaliate counts.
  const starving = bot.food <= 4;
  const fragile = (bot.health ?? 20) <= 4;
  // dawn cleanup: burned zombies leave rotten_flesh on the ground — free
  // calories with zero melee risk, grab any edible drop lying within 12m
  const drop = droppedItemEntity(bot, mcData, [
    "rotten_flesh", "beef", "porkchop", "mutton", "chicken", "rabbit",
    "bread", "potato", "carrot", "apple", "cooked_beef", "cooked_porkchop",
    "cooked_mutton", "cooked_chicken", "baked_potato",
    // wool is bed material — a scavenge walk that also banks wool turns the
    // next dusk burrow into a bed-claim instead of a 9.5min pocket sit-out.
    // string converts 4:1 into wool — spiders are everywhere a sheep isn't.
    // bone→meal is fertilizer for the farm row and dye material for wool
    "string", "bone", "bone_meal",
    ...Object.keys(mcData.itemsByName || {}).filter((n) => /_wool$/.test(n)),
  ]);
  // starving widens the scavenge net: dawn-burned zombies drop rotten_flesh
  // within ~30m of a night spot, and 12m misses all of it — free calories
  // rotting on the ground while the bot starved at food=0.
  const dropReach = starving ? 30 : 12;
  if (drop && drop.position.distanceTo(bot.entity.position) <= dropReach) {
    await executeAction(
      bot,
      { type: "goto", x: Math.floor(drop.position.x), y: Math.floor(drop.position.y), z: Math.floor(drop.position.z), range: 1, timeoutMs: 10000 },
      mcData
    ).catch(() => ({ ok: false }));
    const got = bot.inventory.items().find((i) => EDIBLE_FOOD.test(i.name) || SAFE_RAW.test(i.name) || i.name === "rotten_flesh");
    if (got && bot.food < 19) {
      const e = await executeAction(bot, { type: "eat", item: got.name, timeoutMs: 12000 }, mcData).catch(() => ({ ok: false }));
      if (e.ok) {
        ate = true;
        log?.(`[food] scavenged ${got.name} (food=${bot.food})`);
      }
    }
    if (bot.food >= 10) return { ok: true, ate };
  }
  // farm: the only food source that is self-sufficient on ANY seed — a
  // wheat row beside water. Harvest/bread are cheap when the plot exists;
  // laying it out costs a hoe when seeds+water are already close.
  if (state) {
    const farm = await farmTend(bot, mcData, log, state).catch(() => null);
    if (farm?.ate) return { ok: true, ate: true, message: "farm" };
  }
  // surface check first: every hunt target is a surface animal — chasing one
  // from y=35 means pathing through 40m of rock until the 26s timeout (the
  // underground "combat timeout 0 hits" loop). Underground hunts always miss.
  const canSeeSky = (() => {
    try {
      const feet = bot.entity.position.floored();
      // Local ground here is y≈70. A grave cap or a leaf roof was reading as
      // a cave, so the starve path pillared from y=74 to y=79 and never hunted.
      if (feet.y >= 68) return true;
      let sawBlock = false;
      for (let dy = 0; dy < 3; dy++) {
        const b = bot.blockAt(feet.offset(0, dy, 0));
        if (!b) continue;
        sawBlock = true;
        if ((b.skyLight ?? 0) > 4) return true;
      }
      // loaded blocks with no skylight = genuinely indoors — a cave floor at
      // y>58 must not read as surface (starve-walk + food trek spun all 8
      // bearings dead in a cave at y=60)
      if (sawBlock) return false;
    } catch {
      /* unknown — assume indoor */
    }
    return bot.entity.position.y > 58;
  })();
  // zombie meat only pays off when a real weapon ends the fight in a few
  // swings — bare fists need 20 hits while it deals ~3/hit back (the
  // starving-bare-handed "hunt zombie, lose to 6hp, skeleton finishes" loop).
  // And only when a zombie is actually close and near our level: tracking
  // range means a stalker walks to us anyway, while a zombie 30m below in a
  // cave just burns the 26s timeout at 0 hits (the starving-in-pocket loop —
  // four straight zombie timeouts while the stash sat 57m away).
  const meForZombie = bot.entity.position;
  const zombieReachable = Object.values(bot.entities || {}).some((e) => {
    if (!e?.position || e === bot.entity || e.name !== "zombie") return false;
    const d = e.position.distanceTo(meForZombie);
    return d < 28 && Math.abs(e.position.y - meForZombie.y) < 10;
  });
  // a wooden sword is the food-independence unlock on a mob-dense seed:
  // rotten_flesh from the zombies that stalk us is the one food source
  // guaranteed nearby — fleeing livestock burns the whole window. Arm up:
  // grab a trunk if the bag is short, then table → planks → sticks → sword.
  const hasMeleeWeapon = () => bot.inventory.items().some((i) => /sword|_axe/.test(i.name));
  const swordMat = () =>
    countItem(bot, CRAFTABLE_LOG) >= 1 || countItem(bot, (i) => i.name.includes("planks")) >= 6;
  // arm proactively whenever starving+unarmed — not only once a zombie is
  // already in 28m. A wooden sword costs ~1 log and is the food-independence
  // unlock on a mob-dense seed: without it the bot starved chasing fleeing
  // chickens it could never catch, while the zombies that stalk it (the one
  // guaranteed food source nearby) went un-hunted for lack of a weapon.
  if (starving && !fragile && !hasMeleeWeapon()) {
    if (!swordMat()) {
      const trunk0 = bot.findBlock({ matching: (b) => b && WOOD_SRC.test(b.name || ""), maxDistance: 26 });
      if (trunk0) {
        log?.("[food] zombie stalker + a trunk in reach — punching wood to arm up");
        await punchNearbyLogs(bot, mcData, 2, state).catch(() => {});
      }
    }
    if (swordMat()) {
      log?.("[food] zombie near + sword material — arming up for rotten_flesh");
      await ensurePlanks(bot, mcData, 6).catch(() => {});
      await ensureTable(bot, mcData).catch(() => {});
      if (countItem(bot, "stick") < 1) await ensureCraft(bot, mcData, "stick", 4).catch(() => {});
      await ensureCraft(bot, mcData, "wooden_sword", 1).catch(() => {});
    }
  }
  const armedForZombie =
    zombieReachable && hasMeleeWeapon();
  // sprint needs food>6, so a starving bot can only walk-chase. Livestock
  // panic-flees in bursts then pauses — the walk closes during pauses, so a
  // single bounded chase is worth it when nothing else is huntable. Rabbits
  // juke continuously and stay pointless at walk speed.
  const canSprint = bot.food > 6;
  // fish (cod/salmon) are never huntable via melee attack — even standing
  // in the water the pathfinder can't reach a swimming entity, so every
  // attempt is a guaranteed ~30s 0-hit timeout (two burns per food window
  // dry, then four straight on speedrun6's flooded bank). Chicken only.
  const sitters = ["chicken"];
  // livestock panic-flees ~5m/s — a starving walk (4.3m/s) never closes:
  // three straight 26s chases on speedrun6 landed 0 hits. Without sprint
  // the fleet list is pure burn; only a chicken's ~3m/s flee is walkable.
  // Rabbits stay sprint-only: their jukes never end inside a walk budget.
  const fleet = canSprint ? ["cow", "pig", "sheep", "rabbit"] : [];
  const preyList = [...sitters, ...fleet].concat(
    starving && !fragile && armedForZombie ? ["zombie"] : []
  );
  // day only: night hunting is walking through the spawn field at the one
  // hour it's full — a chicken at 55m is not worth the zombie at 14m
  const surfaceDaylight = (bot.time?.timeOfDay ?? 0) < 12541;
  for (const prey of canSeeSky && surfaceDaylight ? preyList : []) {
    if (bot.food >= 12) break;
    // rabbits are a lottery ticket, not a strategy — they juke faster than a
    // hungry walk catches, so one shorter chase is the whole attempt
    // (speedrun6 burned ~2.5min on five straight 26s rabbit timeouts, 0 hits)
    const tries = prey === "rabbit" ? 1 : canSprint ? 3 : sitters.includes(prey) ? 3 : 1;
    // a starving walk catches sitters only when they stop — the chase is
    // marginal, so cap it short and let the loop try the next food source.
    // Except a chicken 50m out takes ~12s of walk just to reach — 14s
    // budgets timed out at 0 hits twice on speedrun6
    // bare-handed kills take ~10 swings — a cow/pig lands 8 hits inside
    // 14s then times out mid-kill (speedrun6 pig hunt). Starving chases
    // get the full 34s; rabbits keep the short lottery ticket.
    const chaseMs = prey === "rabbit" ? 12000 : 34000;
    for (let i = 0; i < tries && bot.food < 12; i++) {
      const r = await executeAction(
        bot,
        // a hungry bot can't sprint — walking the 40m gap takes ~20s of
        // chase. maxDistance=60: entity render range is ~64m, so animals at
        // 48-60m are the ONLY prey a starving basin bot ever sees — the
        // food=0 pocket loop logged "no safe target nearby: chicken" while
        // four chickens sat at ~55m.
        { type: "attack", name: prey, maxDurationMs: chaseMs, maxDistance: 60, persistent: true },
        mcData
      ).catch(() => ({ ok: false }));
      if (!r.ok) {
        log?.(`[food] hunt ${prey} failed: ${r?.message || "no target"}`);
        break;
      }
      await sleep(400);
      // a sheep kill drops wool beside the mutton — walk over it so the next
      // burrow call has the 3 wool for a bed (skips the whole night)
      if (prey === "sheep") {
        const wd = droppedItemEntity(
          bot,
          mcData,
          Object.keys(mcData.itemsByName || {}).filter((n) => /_wool$/.test(n))
        );
        if (wd && wd.position.distanceTo(bot.entity.position) < 16) {
          await executeAction(
            bot,
            { type: "goto", x: Math.floor(wd.position.x), y: Math.floor(wd.position.y), z: Math.floor(wd.position.z), range: 1, timeoutMs: 6000 },
            mcData
          ).catch(() => ({ ok: false }));
        }
      }
      const got = bot.inventory
        .items()
        .find((i) => SAFE_RAW.test(i.name) || EDIBLE_FOOD.test(i.name) || (starving && i.name === "rotten_flesh"));
      if (got && bot.food < 19) {
        const e = await executeAction(bot, { type: "eat", item: got.name, timeoutMs: 12000 }, mcData).catch(() => ({
          ok: false,
        }));
        if (e.ok) ate = true;
      }
    }
  }
  // underground starving: same zombie hunt without the sky gate — in a
  // mob-dense cave the mob IS the pantry (zombies drop rotten_flesh, +4
  // food each). Walled-off zombies fail the pathing fast; still needs a
  // real weapon and hp, same gates as the surface hunt
  if (starving && !fragile && armedForZombie && !canSeeSky && bot.food < 12) {
    const r = await executeAction(
      bot,
      { type: "attack", name: "zombie", maxDurationMs: 26000, maxDistance: 60, persistent: true },
      mcData
    ).catch(() => ({ ok: false }));
    if (r.ok) {
      await sleep(400);
      const fl = droppedItemEntity(bot, mcData, ["rotten_flesh"]);
      if (fl && fl.position.distanceTo(bot.entity.position) < 16) {
        await executeAction(
          bot,
          { type: "goto", x: Math.floor(fl.position.x), y: Math.floor(fl.position.y), z: Math.floor(fl.position.z), range: 1, timeoutMs: 6000 },
          mcData
        ).catch(() => {});
      }
      return { ok: true, ate, message: "underground zombie hunt" };
    }
    log?.(`[food] underground zombie hunt failed: ${r?.message || "no target"}`);
  }
  // mushroom stew: red+brown mushrooms grow in the dark — the caves this
  // bot keeps descending through are full of them, and a stew is +6 food
  // with no chase and no daylight needed. Two digs + table + 3 planks is
  // the whole pipeline; it works starving on the surface too
  if (bot.food < 12) {
    const want = ["red_mushroom", "brown_mushroom"];
    const found = {};
    try {
      const mbs =
        bot.findBlocks?.({
          matching: (b) => b && /^(red|brown)_mushroom$/.test(b.name || ""),
          maxDistance: 40,
          count: 20,
        }) || [];
      for (const v of mbs) {
        const nm = bot.blockAt?.(v)?.name;
        if (nm && !found[nm]) found[nm] = v;
      }
    } catch {
      /* scan failed */
    }
    if (found.red_mushroom && found.brown_mushroom) {
      log?.("[food] mushroom pair — brewing stew");
      for (const nm of want) {
        const v = found[nm];
        await executeAction(bot, { type: "dig", x: v.x, y: v.y, z: v.z, timeoutMs: 12000 }, mcData).catch(() => ({ ok: false }));
      }
      if (countItem(bot, "red_mushroom") >= 1 && countItem(bot, "brown_mushroom") >= 1) {
        await ensurePlanks(bot, mcData, 3).catch(() => {});
        if (countItem(bot, "bowl") < 1) await ensureCraft(bot, mcData, "bowl", 4).catch(() => ({ ok: false }));
        if (countItem(bot, "bowl") >= 1) {
          const stew = await ensureCraft(bot, mcData, "mushroom_stew", 1).catch(() => ({ ok: false }));
          if (stew.ok) {
            const e = await executeAction(bot, { type: "eat", item: "mushroom_stew", timeoutMs: 12000 }, mcData).catch(() => ({ ok: false }));
            if (e.ok) {
              ate = true;
              return { ok: true, ate, message: "mushroom stew" };
            }
          }
        }
      }
    }
  }
  // Early food expedition — every local source came up empty (no carried
  // food, no drops, no animals in 60m, no stew pair, no farm). In a barren
  // basin there IS no food nearby, so the honest answer is to march to
  // proven living ground while the legs still work: at food 5-12 the bot
  // can sprint (>6) or at least out-walk slow melee (5-6), whereas the
  // starving branches below only arm at food<=4 — after the sprint window
  // has already closed and every chase is a 4.3m/s crawl no animal respects.
  // Marching EARLY to the nearest fertile anchor (where it already found
  // wood/mutton/sheep) is the difference between hunting with sprint and
  // starving in place. Cooldown so a failed leg doesn't re-goto every call.
  if (
    bot.food != null &&
    bot.food > 4 &&
    bot.food < 12 &&
    canSeeSky &&
    (bot.time?.timeOfDay ?? 0) < 12541 &&
    state &&
    Date.now() - (state.foodExpeditionAt || 0) > 90000
  ) {
    const mp = bot.entity.position;
    // same interceptor rule as the starving march — only something that can
    // actually catch a walker blocks it; a trailing zombie is out-paced
    const expBlocker = Object.values(bot.entities || {}).some((e) => {
      if (!e?.position || e === bot.entity) return false;
      const n = String(e.name || e.displayName || "").toLowerCase();
      const hostile =
        (e.kind === "Hostile mobs" && e.name !== "enderman") ||
        /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex|silverfish/.test(n);
      if (!hostile) return false;
      const d = e.position.distanceTo(mp);
      if (/skeleton|stray|witch|pillager|blaze|ghast|shulker|drowned/.test(n)) return d < 28;
      if (/creeper|phantom/.test(n)) return d < 12;
      if (/silverfish|cave_spider|vex/.test(n)) return d < 8;
      return false; // slow melee — a walker out-distances it
    });
    if (!expBlocker) {
      // same lone-death rule as the log gather — a single kill site is one
      // mob that has wandered off, not a 120m no-go ring; only the clustered
      // camp ZONE keeps the wide berth. A starving bot marches in regardless
      // (a risky meal beats certain starvation) — speedrun6 marched 177m to
      // the barren middle while fertile anchors sat 25-58m inside one ring
      const dzCamps = deathZonesLoadFile(bot) || { pts: [], camp: null };
      const campCores = [state?.campZone, dzCamps.camp].filter(Boolean);
      const loneDeaths = [...(state?._deathPts || []), ...(dzCamps.pts || [])];
      const starving = bot.food != null && bot.food <= 5;
      const clearOfKill = (a) => {
        if (starving) return true;
        if (campCores.some((c) => Math.hypot(c.x - a.x, c.z - a.z) < 120)) return false;
        return !loneDeaths.some((d) => Math.hypot(d.x - a.x, d.z - a.z) < 55);
      };
      const anchors = [];
      if (state.home) anchors.push(state.home);
      for (const s of state.logSites || []) anchors.push(s);
      if (state.stash) anchors.push(state.stash);
      for (const s of stashLoadFile(bot)) anchors.push(s);
      // an anchor already marched to in the last 15min was hunted empty —
      // the bot shuttled between the same three barren points at HP 0.6
      const visited = (state.foodVisited ||= {});
      const akey = (a) => `${Math.round(a.x / 16)},${Math.round(a.z / 16)}`;
      const tgt = anchors
        .filter((a) => a && Math.hypot(a.x - mp.x, a.z - mp.z) > 36 && clearOfKill(a))
        .filter((a) => Date.now() - (visited[akey(a)] || 0) > 15 * 60000)
        .sort((a, b) => Math.hypot(a.x - mp.x, a.z - mp.z) - Math.hypot(b.x - mp.x, b.z - mp.z))[0];
      if (tgt) {
        visited[akey(tgt)] = Date.now();
        state.foodExpeditionAt = Date.now();
        log?.(
          `[food] hungry (food=${Math.floor(bot.food)}) — sprinting to fertile ground @${Math.round(tgt.x)},${Math.round(tgt.z)} (${Math.round(Math.hypot(tgt.x - mp.x, tgt.z - mp.z))}m)`
        );
        await executeAction(
          bot,
          { type: "goto", x: tgt.x, y: tgt.y, z: tgt.z, range: 14, timeoutMs: 35000 },
          mcData
        ).catch(() => {});
        return { ok: true, ate, message: "food expedition" };
      }
    }
  }
  // nothing edible in range — starve-walk: animals render within a few
  // chunks, so keep moving along one heading until something spawns.
  // Underground it can only time out — no animals spawn below ground, and a
  // wander goto just crashes into rock; keep working hungry instead.
  // A COMMITTED trek rides out regardless: stepping under a ledge mid-trek
  // flips canSeeSky and the walk dissolved into "hold" every other tick —
  // a 300m bearing that dies under one tree canopy (speedrun6 treks kept
  // aborting at leg 3-4 into 6s holds until the stuck counter fired)
  if (bot.food <= 4 && state && (canSeeSky || (state.foodTrekLegs || 0) > 0) && (bot.time?.timeOfDay ?? 0) < 12541) {
    // a stash chest IS food — the restart kit stocks bread/meat. Raid the
    // nearest recorded chest before wandering blind for a herd (speedrun6
    // starved in a shelter loop at food=0 for ~40min with a full kit 60m away).
    // DAY ONLY: the tod<12541 gate keeps the 135m night raid (skeleton death
    // #4) from walking through dark hostile terrain — at night starving's
    // answer is a burrow, not a hike
    if (Date.now() - (state.stashFoodAt || 0) > 300000) {
      const me = bot.entity.position;
      const camps = campZonesFor(bot, state);
      const nearStash = stashLoadFile(bot)
        .map((p) => ({ p, d: Math.hypot(p.x - me.x, p.z - me.z) }))
        // a chest inside a kill ring is bait only when the WALK crosses the
        // camp — a near stash (<45m) is at the pocket's own door where the
        // run already lives; at hp=1 that hop is nearly free (death-zones
        // sit exactly where burrows get sealed, so the camp filter was
        // blacklisting every stash the starving run could actually reach)
        .filter((e) => e.d > 12 && e.d < 160 && (e.d < 45 || !posInCamp(e.p, camps)))
        .sort((a, b) => a.d - b.d)[0];
      if (nearStash) {
        state.stashFoodAt = Date.now();
        log?.(`[food] starving — raiding stash @${nearStash.p.x},${nearStash.p.z} (${Math.round(nearStash.d)}m)`);
        const rec = await stashRecover(bot, mcData, log, state, { preferFood: true });
        log?.(`[food] stash raid: ${rec.message || rec.ok}`);
        if (rec.ok) return { ok: true, ate, message: "stash raid" };
      }
    }
    // village raid: a village signature (villager/hay bale/workstation block)
    // is a guaranteed bread basket — free wheat, no fighting, no sprint
    // needed. At food=0 the hunt is dead anyway (can't chase without sprint),
    // so this is the only pipeline that still works at hp=1
    {
      let villPos = null;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity) continue;
        const n = String(e.name || e.displayName || "").toLowerCase();
        // exact names only: "zombie_villager" contains "villager" and a
        // wandering_trader isn't a bread basket either — both dragged raids
        // onto hostile ground (the deep-cave zombie_villager at 93m that
        // read as "village signature 100m" for hours)
        if ((n === "villager" || n === "iron_golem") && e.position.distanceTo(bot.entity.position) < 130) {
          villPos = e.position;
          break;
        }
      }
      if (!villPos) {
        try {
          const vb = bot.findBlocks?.({
            matching: (b) => b && /hay_block|composter|bell|lectern|fletching_table|cartography_table|smithing_table|brewing_stand/.test(b.name || ""),
            maxDistance: 96,
            count: 1,
          });
          if (vb?.length) villPos = vb[0];
        } catch {
          /* scan failed — no village */
        }
      }
      // a signature inside a proven-empty village's ring is bait, not a lead:
      // drop it so it neither sets a steer hint nor re-triggers a raid
      if (
        villPos &&
        (state.villageDead || []).some((v) => Date.now() - v.at < 1800000 && Math.hypot(v.x - villPos.x, v.z - villPos.z) < 80)
      ) {
        villPos = null;
      }
      // remember the last signature — the starve-walk steers toward it so
      // wandering isn't blind (a raid needs the signature back in range)
      if (villPos) state.villageHint = { x: villPos.x, z: villPos.z, at: Date.now() };
      if (villPos && Date.now() - (state.villageRaidAt || 0) > 300000) {
        state.villageRaidAt = Date.now();
        state.villageHint = null; // raid settles it — don't magnet the wander back
        const vd = villPos.distanceTo ? Math.round(villPos.distanceTo(bot.entity.position)) : "?";
        log?.(`[food] village signature ${vd}m — raiding for bread`);
        await executeAction(
          bot,
          { type: "goto", x: Math.floor(villPos.x), y: Math.floor(villPos.y), z: Math.floor(villPos.z), range: 10, timeoutMs: 30000 },
          mcData
        ).catch(() => ({ ok: false }));
        // villages have beds in houses — steal one here even when the hay
        // hunt finds nothing: a claimed bed moves respawn out of the death
        // camp for good, which is worth more than the bread at food=0
        if (!bot.inventory.items().some((i) => /_bed$/.test(i.name) && !/bedrock/.test(i.name))) {
          try {
            const vb2 = bot.findBlock?.({
              matching: (b) => b && (bot.isABed?.(b) || b.name.endsWith("_bed")) && !isMyBed(b.position),
              // a village spans ~60-80m — a bed at the edge sits past a
              // 48m scan from the signature block, so widen to the raid reach
              maxDistance: 72,
            });
            if (vb2) {
              await executeAction(
                bot,
                { type: "goto", x: vb2.position.x, y: vb2.position.y, z: vb2.position.z, range: 3, timeoutMs: 15000 },
                mcData
              ).catch(() => {});
              const vb3 = bot.blockAt(vb2.position);
              if (vb3 && vb3.name.endsWith("_bed")) {
                await bot.dig(vb3).catch(() => {});
                await executeAction(
                  bot,
                  { type: "goto", x: vb2.position.x, y: vb2.position.y, z: vb2.position.z, range: 1, timeoutMs: 5000 },
                  mcData
                ).catch(() => {});
                if (bot.inventory.items().some((i) => /_bed$/.test(i.name) && !/bedrock/.test(i.name))) {
                  log?.("[food] village raid: stole a bed");
                }
              }
            }
          } catch {
            /* bed theft is best-effort */
          }
        }
        let hayDug = 0;
        for (let i = 0; i < 6; i++) {
          let hay = null;
          try {
            hay = bot.findBlock?.({ matching: (b) => b && b.name === "hay_block", maxDistance: 56 });
          } catch {
            /* none visible */
          }
          if (!hay) break;
          const d = await executeAction(
            bot,
            { type: "dig", x: hay.position.x, y: hay.position.y, z: hay.position.z, timeoutMs: 12000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (!d.ok) break;
          hayDug++;
        }
        // village farms: mature crops drop the food items directly, so a
        // farm-only village still feeds a raid that found no hay at all
        const matureCrop = (b) => {
          if (!b) return false;
          const age = b._properties?.age;
          if (age == null) return false;
          if (b.name === "wheat" || b.name === "carrots" || b.name === "potatoes") return age >= 7;
          if (b.name === "beetroots" || b.name === "sweet_berry_bush") return age >= 3;
          return false;
        };
        let cropsDug = 0;
        for (let i = 0; i < 10; i++) {
          let crop = null;
          try {
            crop = bot.findBlock?.({ matching: matureCrop, maxDistance: 56 });
          } catch {
            /* none visible */
          }
          if (!crop) break;
          const d = await executeAction(
            bot,
            { type: "dig", x: crop.position.x, y: crop.position.y, z: crop.position.z, timeoutMs: 12000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (!d.ok) break;
          cropsDug++;
          await sleep(150);
        }
        // village house chests carry bread/potatoes/apples — farmers keep
        // fields immature by replanting, so crops alone can leave a raid
        // empty; the chests are the guaranteed stock
        if (!state.villageLooted) state.villageLooted = new Set();
        let chestFood = 0;
        const lootKey = (pos) => `${pos.x},${pos.y},${pos.z}`;
        for (let c = 0; c < 3; c++) {
          let chs = [];
          try {
            chs =
              bot.findBlocks?.({
                matching: (b) => b && b.name === "chest" && !state.villageLooted.has(lootKey(b.position)),
                maxDistance: 48,
                count: 1,
              }) || [];
          } catch {
            /* scan failed */
          }
          if (!chs.length) break;
          const chPos = chs[0];
          state.villageLooted.add(lootKey(chPos));
          await executeAction(
            bot,
            { type: "goto", x: chPos.x, y: chPos.y, z: chPos.z, range: 3, timeoutMs: 10000 },
            mcData
          ).catch(() => {});
          const cb = bot.blockAt?.(chPos);
          if (!cb || cb.name !== "chest") continue;
          try {
            const cw = await pt(bot.openChest(cb), 8000, "village chest");
            let took = 0;
            let lootIron = 0;
            for (const it of cw.containerItems()) {
              // take food AND the strategy-doc iron edge — armorer/smeltery/
              // weaponsmith chests carry free ingots/gear that beat a whole
              // staircase of mining (cauldron-class loot in the doc's terms)
              const useful =
                EDIBLE_FOOD.test(it.name) ||
                it.name === "rotten_flesh" ||
                /^(iron_ingot|iron_ore|raw_iron|iron_pickaxe|iron_sword|iron_axe|iron_shovel|iron_helmet|iron_chestplate|iron_leggings|iron_boots|obsidian|diamond|diamond_pickaxe|saddle|flint_and_steel|bucket|bread|apple|oak_sapling|emerald|stick)$/.test(
                  it.name
                );
              if (!useful) continue;
              await pt(cw.withdraw(it.type, it.metadata, it.count), 8000, "loot").catch(() => {});
              took += it.count;
              if (/iron/.test(it.name)) lootIron += it.count;
            }
            cw.close();
            if (took) {
              chestFood += took;
              log?.(`[food] village raid: looted ${took} items from a house chest${lootIron ? ` (iron=${lootIron})` : ""}`);
            }
          } catch {
            /* unopenable — skip */
          }
        }
        // hay bales uncraft to 9 wheat each — the raid's real payload
        const hayHeld = countItem(bot, (i) => i.name === "hay_block");
        if (hayHeld > 0) {
          await ensureCraft(bot, mcData, "wheat", hayHeld).catch(() => ({ ok: false }));
        }
        if (countItem(bot, "wheat") >= 3) {
          const bc = await ensureCraft(bot, mcData, "bread", Math.floor(countItem(bot, "wheat") / 3)).catch(() => ({ ok: false }));
          if (bc.ok) log?.(`[food] baked bread — village raid paid`);
        }
        let raidFood = 0;
        for (let i = 0; i < 4 && bot.food < 19; i++) {
          const f = bot.inventory.items().find((i) => EDIBLE_FOOD.test(i.name));
          if (!f) break;
          const r = await executeAction(bot, { type: "eat", item: f.name, timeoutMs: 12000 }, mcData).catch(() => ({ ok: false }));
          if (r.ok) {
            ate = true;
            raidFood++;
          }
        }
        if (bot.food >= 8) return { ok: true, ate, message: "village raid" };
        // silent aborts hide the why — report what the raid actually found
        const inv = bot.inventory
          .items()
          .filter((i) => /wheat|hay|carrot|potato|bread|beetroot|apple|melon|cookie|berries/.test(i.name))
          .map((i) => `${i.name}x${i.count}`)
          .join(",");
        log?.(`[food] village raid empty — hay=${hayDug} crops=${cropsDug} chestFood=${chestFood} ate=${raidFood} inv=[${inv || "none"}]`);
        // a signature that yields nothing is bait: remember it as dead so
        // the next scan neither re-raids nor re-magnets the walk toward the
        // same empty field (speedrun6 steered to the same raided village 3x
        // right after an empty raid)
        state.villageDead = (state.villageDead || []).filter((v) => Date.now() - v.at < 1800000);
        state.villageDead.push({ x: Math.floor(villPos.x), z: Math.floor(villPos.z), at: Date.now() });
        if (state.villageDead.length > 6) state.villageDead.shift();
      }
    }
    const p = bot.entity.position.floored();
    // steer toward a remembered village signature: a blind spiral walks AWAY
    // from the one guaranteed food source half the time, while the walk to
    // the hint is what puts the signature back into raid range
    if (state.villageHint && Date.now() - state.villageHint.at < 1800000) {
      const hd = Math.hypot(state.villageHint.x - p.x, state.villageHint.z - p.z);
      if (hd < 60) state.villageHint = null; // signature itself re-fires inside raid range
      else {
        // pathfinder can't route a 90m target through unloaded chunks — walk
        // the direction in 40m legs, and give up on a hint that never yields
        const leg = Math.min(hd, 40);
        const r = await executeAction(
          bot,
          {
            type: "goto",
            x: Math.floor(p.x + ((state.villageHint.x - p.x) / hd) * leg),
            y: p.y,
            z: Math.floor(p.z + ((state.villageHint.z - p.z) / hd) * leg),
            range: 6,
            timeoutMs: 20000,
          },
          mcData
        ).catch(() => ({ ok: false }));
        if (!r.ok && (state.villageHintFails = (state.villageHintFails || 0) + 1) >= 3) {
          state.villageHint = null;
          state.villageHintFails = 0;
        }
        return { ok: true, ate, message: `starve-walk to village (${Math.round(hd)}m)` };
      }
    }
    // committed trek: after ~5 fruitless spiral legs the basin is proven
    // stripped — stop circling and run ONE bearing ~300m, same escape rule
    // the log wander uses. Bearings landing inside a death camp or a
    // proven-empty village are dropped, then the driest survivor wins.
    if ((state.foodWanderLeg || 0) >= 5 && !state.foodTrekDir) {
      const camps = campZonesFor(bot, state);
      const deadVills = state.villageDead || [];
      const failedDirs = state.foodTrekFailed || {};
      // scout village-bearing biomes (plains/desert/savanna) — a village edge
      // detected at the chunk ring beats blind bearings for food + a bed
      const villBio = scoutBiomes(bot, state, "village");
      const bearings = [
        [1, 0], [-1, 0], [0, 1], [0, -1],
        [1, 1], [-1, 1], [1, -1], [-1, -1],
      ];
      const safe = bearings.filter(([bx, bz]) => {
        // a direction whose legs already failed gets a 10min rest — re-picking
        // the same dead bearing every 30s is the observed basin spin
        if ((failedDirs[`${bx},${bz}`] || 0) > Date.now() - 600000) return false;
        const tx = p.x + bx * 300;
        const tz = p.z + bz * 300;
        if (camps.some((c) => Math.hypot(tx - c.x, tz - c.z) < 150)) return false;
        if (deadVills.some((v) => Date.now() - v.at < 1800000 && Math.hypot(tx - v.x, tz - v.z) < 120)) return false;
        return true;
      });
      if (safe.length) {
        let dir;
        // the fertile anchor (remembered log sites / home / stash, all outside
        // kill rings) is the only live signal on a barren basin — every driest
        // direction is equally dead, but the anchor direction is where ground
        // actually produced before. Steer the trek toward it so a food trek
        // also advances the wood trek instead of wandering off-axis
        const fd = fertileDir(bot, state);
        if (villBio) {
          // a village-bearing biome edge is live data — run the bearing most
          // aligned with it rather than the driest (dry ≠ fed)
          let best = -1e9;
          for (const [bx, bz] of safe) {
            const bn = Math.hypot(bx, bz) || 1;
            const sc = (bx / bn) * villBio[0] + (bz / bn) * villBio[1] + (fd ? ((bx / bn) * fd[0] + (bz / bn) * fd[1]) * 0.6 : 0);
            if (sc > best) { best = sc; dir = [bx, bz]; }
          }
        } else if (fd) {
          let best = -1e9;
          for (const [bx, bz] of safe) {
            const bn = Math.hypot(bx, bz) || 1;
            const sc = (bx / bn) * fd[0] + (bz / bn) * fd[1];
            if (sc > best) { best = sc; dir = [bx, bz]; }
          }
        } else {
          const pick = pickDryDir(
            bot,
            safe.map(([bx, bz]) => [bx * 300, bz * 300])
          );
          dir = [Math.sign(pick[0]), Math.sign(pick[1])];
        }
        state.foodTrekDir = dir;
        state.foodTrekLegs = 5;
        state.foodWanderDir = null;
        log?.(`[food] basin stripped — trekking ${state.foodTrekDir} for ~300m${villBio ? " (village biome)" : ""}`);
      } else {
        log?.("[food] every trek bearing dead — staying on wander");
      }
    }
    if (state.foodTrekLegs > 0) {
      const [bx, bz] = state.foodTrekDir;
      state.foodTrekLegs -= 1;
      if (!state.foodTrekLegs) {
        state.foodTrekDir = null;
        // arrived: spiral the NEW area first — another immediate trek would
        // ballistic-hop past whatever herd lives right here
        state.foodWanderLeg = 0;
        state.foodWanderDir = null;
      }
      let r = await executeAction(
        bot,
        { type: "goto", x: p.x + bx * 60, y: p.y, z: p.z + bz * 60, range: 6, timeoutMs: 30000 },
        mcData
      ).catch(() => ({ ok: false }));
      if (!r?.ok) {
        let moved = Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z);
        if (moved < 24) {
          // the 60m hop pathfinds dead in broken terrain — a half-hop at the
          // same bearing gets around cliffs/water the far target can't
          r = await executeAction(
            bot,
            { type: "goto", x: p.x + bx * 24, y: p.y, z: p.z + bz * 24, range: 5, timeoutMs: 20000 },
            mcData
          ).catch(() => ({ ok: false }));
          moved = Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z);
        }
        if (moved < 14) {
          state.foodTrekFailed = state.foodTrekFailed || {};
          state.foodTrekFailed[`${bx},${bz}`] = Date.now();
          state.foodTrekLegs = 0;
          state.foodTrekDir = null;
        }
      }
      return { ok: true, ate, message: `food trek (leg ${state.foodTrekLegs})` };
    }
    if (!state.foodWanderDir) {
      state.foodWanderDir = pickDryDir(bot, [
        [60, 0],
        [-60, 0],
        [0, 60],
        [0, -60],
      ]);
      // do NOT reset foodWanderLeg here — every non-spiral ensureFed path
      // (underground climb, grave interrupt, village detour) ends by wiping
      // foodWanderDir, so resetting the leg on re-pick meant the counter
      // could never reach the basin-stripped trek threshold. It only
      // resets when a committed trek arrives in fresh ground
    }
    // same expanding square spiral as the log wander — a fixed heading can
    // starve-walk a biome strip away from every herd
    if (state.foodWanderLeg > 0) {
      const a = Math.atan2(state.foodWanderDir[1], state.foodWanderDir[0]) + Math.PI / 2;
      state.foodWanderDir = [Math.round(Math.cos(a)) * 60, Math.round(Math.sin(a)) * 60];
    }
    state.foodWanderLeg = (state.foodWanderLeg || 0) + 1;
    // legs must COMPLETE inside the timeout: a 200m hop in 20s covers ~86m,
    // times out, and the catch below wipes the direction — the "spiral"
    // degenerated into direction-reset ping-pong inside the stripped basin.
    // 75m legs finish at walk speed and still expand the ring every 4 calls.
    const hop = Math.min(60 + Math.floor((state.foodWanderLeg - 1) / 4) * 20, 75);
    const r = await executeAction(
      bot,
      {
        type: "goto",
        x: p.x + Math.sign(state.foodWanderDir[0]) * hop,
        y: p.y,
        z: p.z + Math.sign(state.foodWanderDir[1]) * hop,
        range: 8,
        timeoutMs: 30000,
      },
      mcData
    ).catch(() => ({ ok: false }));
    // a leg that covered most of its ground is progress even when the goto
    // itself timed out — keep the spiral heading. Only a real stall (<40%
    // traveled: wall, water, unreachable) re-picks the direction.
    if (!r?.ok) {
      const moved = Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z);
      if (moved < hop * 0.4) state.foodWanderDir = null;
    }
    return { ok: true, ate, message: "starve-walk" };
  }
  // starving underground: nothing edible spawns below the surface — climb
  // back up the stair toward daylight where animals/hunts actually exist,
  // instead of grinding on at 0.5hp until something touches us
  // day only: climbing out of a sealed pocket into the night mob field is
  // worse than starving below — the pocket holds until dawn, the field
  // doesn't (speedrun6 surfaced at tod=20727 into it)
  const todNow = bot.time?.timeOfDay ?? 0;
  // a climb takes ~300 ticks per y-gained (dig+place+goto per stair) —
  // starting one that can't top out before dusk means surfacing into the
  // night mob field (the actual death this gate exists to prevent, twice
  // on speedrun6). Dawn starts (tod<2000) always run: partial progress
  // seals mid-shaft at dusk and resumes next dawn. Later starts need an
  // ETA that lands in daylight
  const estClimbTicks = Math.max(0, 95 - bot.entity.position.y) * 300 + 600;
  const climbWindow = todNow < 2000 || todNow + estClimbTicks < 11500;
  if (bot.food <= 4 && !canSeeSky && (bot.entity.position.y < 68) && state && climbWindow && Date.now() - (state.foodClimbFailAt || 0) > 120000) {
    const p0 = bot.entity.position.floored();
    log?.(`[food] starving underground — staircasing for surface (y=${Math.floor(bot.entity.position.y)})`);
    // breadcrumbs first: the corridor the bot came down through is already
    // open, so the newest sky-lit waypoint on the trail is walkable without
    // a single pickaxe swing — re-digging a staircase burned whole days.
    // But in a mined maze both gotos burn ~80s of pathfinder timeouts before
    // the diggers get scraps — after one pass that gained no altitude, skip
    // them and go straight to the diggers (the ratchet never gaining y)
    if (!state.foodClimbDigMode) {
      const skyWp = (state.trail || [])
        .slice()
        .reverse()
        // the flag is only as good as the moment it was sampled — a waypoint
        // that reads dark now (cave-in, never really lit) would pull the bot
        // back down after every digger makes progress, looping forever
        .find(
          (w) =>
            w.sky &&
            ((bot.blockAt(new Vec3(Math.floor(w.x), Math.floor(w.y), Math.floor(w.z)))?.skyLight ?? 0) > 4)
        );
      if (skyWp) {
        const w2 = await executeAction(
          bot,
          { type: "goto", x: skyWp.x, y: skyWp.y, z: skyWp.z, range: 4, timeoutMs: 16000 },
          mcData
        ).catch(() => ({ ok: false }));
        // the waypoint can sit within range=4 through a wall — an instant ok
        // without actual skylight just hot-loops "climbed out" every second.
        // Only call it climbed when the head is really sky-lit (or we gained
        // real altitude); dark = fall through to the diggers
        const headSky = bot.blockAt(bot.entity.position.floored().offset(0, 2, 0))?.skyLight ?? 0;
        if ((w2.ok || bot.entity.position.y > p0.y + 6) && (headSky > 4 || bot.entity.position.y > p0.y + 10))
          return { ok: true, ate, message: "climbed out along the trail" };
      }
    }
    // walking beats digging: the descent left a staircase behind it, and a
    // goto toward open air lets pathfinder reuse it — under a water cap the
    // diggers below can never finish, while the walked path is already
    // proven. Only a real climb counts; a 12s no-path timeout falls through
    // to the diggers
    const w = !state.foodClimbDigMode
      ? await executeAction(
          bot,
          { type: "goto", x: p0.x, y: p0.y + 18, z: p0.z, range: 4, timeoutMs: 12000 },
          mcData
        ).catch(() => ({ ok: false }))
      : { ok: false };
    if (w.ok || bot.entity.position.y > p0.y + 6)
      return { ok: true, ate, message: "walked back up for food" };
    const up = await stairwayUp(bot, mcData, 14, log);
    if (up.ok || bot.entity.position.y > p0.y + 4) return { ok: true, ate, message: "ascend for food" };
    // staircase can't route from a sealed pocket — dig a straight 1x1 shaft:
    // every target is adjacent so pathfinding isn't needed, and the overhead
    // hazard scan keeps lava/water/gravel off our 1hp head. A shaft fail is
    // positional (gravel/water/lava overhead) — hop ~7m sideways and retry a
    // fresh column instead of idling the cooldown exposed at 1hp
    for (const [rdx, rdz] of [
      [0, 0],
      [7, 0],
      [-7, 0],
      [0, 7],
      [0, -7],
    ]) {
      if (rdx || rdz) {
        const q = bot.entity.position.floored();
        await executeAction(
          bot,
          { type: "goto", x: q.x + rdx, y: q.y, z: q.z + rdz, range: 2, timeoutMs: 9000 },
          mcData
        ).catch(() => {});
      }
      log?.(`[food] staircase stuck — shaft straight up (y=${Math.floor(bot.entity.position.y)})`);
      const sh = await shaftUp(bot, mcData, 56, log);
      if (sh.ok || bot.entity.position.y > p0.y + 4)
        return { ok: true, ate, message: "shaft for food" };
      // a hostile overhead-adjacent spot isn't worth a second column — keep hopping
      if (findHostile(bot, 8)) break;
    }
    // a pass that gained no real altitude proved the gotos dead — next pass
    // goes straight to the diggers instead of burning the window in
    // pathfinder timeouts again. Sticky once set: the same cave is still a
    // maze next pass, and the gate stops firing entirely once the bot is
    // actually above ground, so keeping it costs nothing
    if (bot.entity.position.y <= p0.y + 1) state.foodClimbDigMode = true;
    state.foodClimbFailAt = Date.now();
  }
  if (state) state.foodWanderDir = null;
  if (state && (bot.food ?? 20) > 6) state.foodHoldStreak = 0;
  // Every actionable path is gated (night + underground seals hunts, treks
  // and walks; the climb may be cooling or outside its daylight window).
  // Starving is survivable — hp floor 1 on normal — so the right move is
  // hold position and re-scan next ticks, NOT an instant failed step:
  // instant-false burned a stuck tick ~1/s doing literally nothing while
  // the bot was waiting anyway (speedrun6 spun 12 straight "food: hunger"
  // fails into a /kill — the kill itself was a fine escape, but a third
  // recurrence would spin forever once unstickKills are spent). Holding
  // paces the loop to ~6s/tick so dawn, a drop, or a climb-cooldown can
  // open a real path before the counter runs out.
  if (bot.food != null && bot.food <= 4) {
    // last resort once the hold has idled a while: starving still WALKS
    // (only the sprint is gone) — march toward the nearest proven living
    // ground (home/log site/stash chest) instead of standing at hp=1
    // until a mob or the stuck counter ends the run. Surface only —
    // underground the climb paths above own the escape; a hostile on the
    // tile keeps the hold since shelter-first already owns that branch.
    if (state) state.foodHoldStreak = (state.foodHoldStreak || 0) + 1;
    // starving digs crack stone by fist — the harvest gate refuses hand on
    // stone, which is what kept every shaftUp/pocket-crack a no-op at food=0
    bot._forceDig = true;
    const feetF = bot.entity.position.floored();
    // "underground" = solid roof in the column overhead, not just a dark head
    // cell — a cavern lit by a distant skylight crack still has no surface
    // path, and the hold below used to wait for /kill forever.
    let roofedF = false;
    for (let dy = 2; dy <= 48; dy++) {
      const rb = bot.blockAt(feetF.offset(0, dy, 0));
      if (rb && !/^(air|cave_air|void_air)$/.test(rb.name)) { roofedF = true; break; }
    }
    const headSky =
      bot.blockAt(feetF.offset(0, 2, 0))?.skyLight ?? 0;
    // starving inside its own sealed pocket: every respawn lands back in
    // the grave (bed anchor or respawn-in-place), the food-hold waits for
    // dawn that never reaches underground, and /kill just resets the loop
    // — the y=33 trap held ~20min through 8 unstick kills. The plug is its
    // own burrow wall — diggable by fist. Crack the face cells (feet+head,
    // 4 sides), skipping walls that face fluid, and let pathfinder find
    // the way it came in. Stone walls fail the dig and cost nothing.
    // y>=58 is a surface hole or a tree, not a grave. Eight fist-digs of
    // 25s each blew the 100s step three times and never reached food.
    if (
      state?.foodHoldStreak >= 3 &&
      headSky <= 4 &&
      feetF.y < 58 &&
      Date.now() - (state._graveCrackAt || 0) > 45000
    ) {
      state._graveCrackAt = Date.now();
      const crackT = Date.now();
      let cracked = 0;
      outerCrack: for (const [ddx, ddz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        for (const dy of [0, 1]) {
          if (cracked >= 2 || Date.now() - crackT > 12000) break outerCrack;
          const wb = bot.blockAt(feetF.offset(ddx, dy, ddz));
          if (!wb || /air|cave_air|void_air|bedrock/.test(wb.name)) continue;
          const behind = bot.blockAt(feetF.offset(ddx * 2, dy, ddz * 2));
          if (behind && /water|lava|kelp|seagrass|bubble/.test(behind.name || "")) continue;
          // forceDig: starving in a sealed grave has no pickaxe — vanilla
          // still breaks stone bare-handed, the harvest gate was refusing
          const dg = await executeAction(
            bot,
            { type: "dig", x: wb.position.x, y: wb.position.y, z: wb.position.z, timeoutMs: 8000, forceDig: true },
            mcData
          ).catch(() => null);
          if (dg?.ok || bot.blockAt(wb.position)?.name === "air") cracked++;
        }
      }
      if (cracked) {
        log?.(`[food] cracked ${cracked} pocket wall cells — leaving the grave`);
        const exits = [
          ...(state?.home ? [state.home] : []),
          ...(state?.logSites || []),
          ...(stashLoadFile(bot) || []),
        ]
          .filter(Boolean)
          .sort(
            (a, b) =>
              Math.hypot(a.x - feetF.x, a.z - feetF.z) -
              Math.hypot(b.x - feetF.x, b.z - feetF.z)
          )[0];
        if (exits) {
          await executeAction(
            bot,
            { type: "goto", x: exits.x, y: exits.y, z: exits.z, range: 6, timeoutMs: 8000 },
            mcData
          ).catch(() => {});
        }
      }
    }
    // starving UNDERGROUND with no food path: daylight, livestock and the
    // stash are all topside, so hold-position just waits for the stuck
    // counter to /kill the run. Climb the dug staircase toward the surface
    // first — on reaching daylight the anchor march below takes over.
    if (state?.foodHoldStreak >= 5 && roofedF && bot.entity.position.y < 68) {
      let up = await shaftUp(bot, mcData, 56, log).catch(() => null);
      if (!up?.ok) {
        const sw = await stairwayUp(bot, mcData, 14, log).catch(() => null);
        if (sw?.ok) up = sw;
      }
      if (up?.ok) {
        state.foodHoldStreak = 0;
        return { ok: true, ate, message: "starvation climb to surface" };
      }
      // the column refuses (gravel/lava/water overhead) and the hold just
      // re-tries the same dead column forever — the 1hp starvation loop.
      // Hop a few meters sideways before holding so the next tick digs a
      // different column; starving still WALKS so a 7m hop is cheap.
      const q0 = bot.entity.position.floored();
      const hopDir = [
        [7, 0],
        [-7, 0],
        [0, 7],
        [0, -7],
      ][Math.floor(state.foodHoldStreak / 2) % 4];
      await executeAction(
        bot,
        { type: "goto", x: q0.x + hopDir[0], y: q0.y, z: q0.z + hopDir[1], range: 2, timeoutMs: 9000 },
        mcData
      ).catch(() => {});
    }
    // A slow melee mob can't catch a walking bot (zombie/drowned ~2.3 vs
    // 4.3 m/s) — on a mob-dense seed there is ALWAYS a hostile within 24m,
    // so the old `!findHostile(24)` guard meant a starving bot held at hp=1
    // until something killed it instead of out-walking a zombie to food.
    // Only a threat that can actually intercept a walker blocks the march:
    // ranged fire within ~28m, a creeper inside fuse range, or a phantom.
    const marchBlocker = Object.values(bot.entities || {}).some((e) => {
      if (!e?.position || e === bot.entity) return false;
      const n = String(e.name || e.displayName || "").toLowerCase();
      const hostile =
        (e.kind === "Hostile mobs" && e.name !== "enderman") ||
        /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex|silverfish/.test(n);
      if (!hostile) return false;
      const d = e.position.distanceTo(bot.entity.position);
      if (/skeleton|stray|witch|pillager|blaze|ghast|shulker|drowned/.test(n)) return d < 28;
      if (/creeper|phantom/.test(n)) return d < 12;
      if (/silverfish|cave_spider|vex/.test(n)) return d < 8;
      return false; // slow melee — a walker out-distances it
    });
    if (state?.foodHoldStreak >= 5 && headSky > 4 && !marchBlocker) {
      const p = bot.entity.position;
      const anchors = [];
      if (state?.home) anchors.push(state.home);
      for (const s of state?.logSites || []) anchors.push(s);
      if (state?.stash) anchors.push(state.stash);
      for (const s of stashLoadFile(bot)) anchors.push(s);
      const tgt = anchors
        .filter((a) => a && Math.hypot(a.x - p.x, a.z - p.z) > 36)
        .sort(
          (a, b) =>
            Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z)
        )[0];
      if (tgt) {
        log?.(
          `[food] starving — marching to anchor @${Math.round(tgt.x)},${Math.round(tgt.z)}`
        );
        await executeAction(
          bot,
          { type: "goto", x: tgt.x, y: tgt.y, z: tgt.z, range: 12, timeoutMs: 30000 },
          mcData
        ).catch(() => {});
        state.foodHoldStreak = 0;
        return { ok: true, ate, message: "starvation march" };
      }
    }
    await sleep(5000);
    return { ok: true, ate, message: "no food path — holding" };
  }
  return { ok: bot.food > 4, ate };
}

// A claimed surface bed is collateral for every creeper blast that lands near
// it — the respawn keeps falling back to the camped world-spawn because the
// bed block itself keeps being destroyed (speedrun6 claimed @512,-99 and
// @649,173 and both respawn lines reverted to world spawn). Wall the bed's
// open faces and roof it in, leaving the cell past the foot open as the
// 2-air spawn porch so the point stays valid — mobs don't break beds, only
// explosions do, and they can't reach a walled bed.
export async function protectBed(bot, mcData, log, headB) {
  try {
    const isCube = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
    const solid = () =>
      bot.inventory
        .items()
        .find((i) => isCube(i) && !/sand$|gravel|concrete_powder|anvil|scaffold|snow|tnt|bedrock/.test(i.name));
    const head = headB.position;
    let foot = null;
    let facing = [0, 1];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nb = bot.blockAt(head.offset(dx, 0, dz));
      if (nb && /_bed$/.test(nb.name)) {
        foot = nb.position;
        facing = [dx, dz];
        break;
      }
    }
    const cells = foot ? [head, foot] : [head];
    const inBed = (x, z) => cells.some((c) => c.x === x && c.z === z);
    // the spawn porch: the cell past the foot stays open — floor below and
    // two air above is the guaranteed valid stand. Every other open face of
    // the bed gets walled + roofed.
    const px = foot ? foot.x + facing[0] : head.x + 1;
    const pz = foot ? foot.z + facing[1] : head.z;
    const isPorch = (x, z) => x === px && z === pz;
    const put = async (x, y, z) => {
      const it = solid();
      if (!it) return false;
      for (const [ox, oy, oz, fx, fy, fz] of [
        [0, -1, 0, 0, 1, 0],
        [1, 0, 0, -1, 0, 0],
        [-1, 0, 0, 1, 0, 0],
        [0, 0, 1, 0, 0, -1],
        [0, 0, -1, 0, 0, 1],
      ]) {
        const ref = bot.blockAt(new Vec3(x + ox, y + oy, z + oz));
        if (!ref || !/block/.test(String(ref.boundingBox || ""))) continue;
        if (ref.position.distanceTo(bot.entity.position) > 4.2) continue;
        await pt(bot.equip(it, "hand"), 4000, "equip").catch(() => {});
        await pt(bot.placeBlock(ref, new Vec3(fx, fy, fz)), 5000, "bedfort").catch(() => {});
        if (bot.blockAt(new Vec3(x, y, z))?.name !== "air") return true;
      }
      return false;
    };
    let placed = 0;
    for (const cell of cells) {
      if (bot.blockAt(cell.offset(0, 1, 0))?.name === "air" && (await put(cell.x, cell.y + 1, cell.z))) placed++;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const tx = cell.x + dx;
        const tz = cell.z + dz;
        if (inBed(tx, tz) || isPorch(tx, tz)) continue;
        if (bot.blockAt(new Vec3(tx, cell.y, tz))?.name !== "air") continue;
        if (await put(tx, cell.y, tz)) placed++;
      }
    }
    if (placed) log?.(`[bed] fortified the spawn bed (+${placed} walls) — blast-shielded`);
  } catch {
    /* fortify is best-effort */
  }
}

// Bed-first night survival: a placed bed + sleep skips the whole night in
// seconds instead of ~9 minutes sealed in a pocket. Order: sleep in a bed
// already placed → craft one from hunted wool + planks → caller falls back
// to burrowing. Kills the respawn-at-night death spiral on open terrain.
export async function ensureBedAndSleep(bot, mcData, log, state = null) {
  const tod = bot.time?.timeOfDay;
  // Not night: still worth claiming the spawn point — a placed+activated bed
  // moves every future respawn here and ends the world-spawn death camp.
  const dayClaimOnly = tod != null && tod < 12541;
  // a bed needs 3 wool of ONE colour: white x2 + black x1 read as "wool ok"
  // and every craft attempt failed — count the best single colour
  const woolCount = () => {
    const by = {};
    for (const i of bot.inventory.items()) if (/(?:^|_)wool$/.test(i.name)) by[i.name] = (by[i.name] || 0) + i.count;
    return Math.max(0, ...Object.values(by));
  };
  const bedItem = () =>
    bot.inventory.items().find((i) => /_bed$/.test(i.name) && !/bedrock/.test(i.name));
  const bedBlock = () =>
    bot.findBlock({
      matching: (b) => b && (bot.isABed?.(b) || b.name.endsWith("_bed")),
      maxDistance: 12,
    });

  if (!bedBlock()) {
    if (!bedItem()) {
      // steal one first: a placed bed (village house) digs up as the item in
      // ~2s — the whole wool→planks→table→craft chain is ~90s and dies under
      // camper fire (three skeleton deaths mid-chain in the spawn basin).
      // Range mirrors the hunt reach — a bed 40m away beats crafting one.
      try {
        const steal = bot.findBlock({
          matching: (b) => b && (bot.isABed?.(b) || b.name.endsWith("_bed")) && !isMyBed(b.position),
          // village beds sit up to ~70m from a central signature — a 48m
          // scan from the bot misses an edge house that a raid walk finds
          maxDistance: 72,
        });
        if (steal) {
          await executeAction(
            bot,
            { type: "goto", x: steal.position.x, y: steal.position.y, z: steal.position.z, range: 3, timeoutMs: 20000 },
            mcData
          ).catch(() => {});
          const b2 = bot.blockAt(steal.position);
          if (b2 && b2.name.endsWith("_bed")) {
            await bot.dig(b2).catch(() => {});
            // walk over the bed drop so it lands in inventory
            await executeAction(
              bot,
              { type: "goto", x: steal.position.x, y: steal.position.y, z: steal.position.z, range: 1, timeoutMs: 6000 },
              mcData
            ).catch(() => {});
            if (bedItem()) log?.("[bed] stole a placed bed");
          }
        }
      } catch {
        /* theft is best-effort — fall through to the wool chain */
      }
      // string is wool too: 4 string crafts 1 wool on the 2x2 grid, no table
      // needed — spiders are everywhere a sheep isn't (this basin had 18
      // zombies and zero sheep inside 140m)
      for (let s = 0; s < 6 && woolCount() < 3; s++) {
        const stringCt = countItem(bot, (i) => i.name === "string");
        if (stringCt < 4) break;
        const c = await ensureCraft(bot, mcData, "white_wool", 1).catch(() => ({ ok: false }));
        if (!c?.ok || countItem(bot, (i) => i.name === "string") >= stringCt) break;
        log?.(`[bed] string→wool (${woolCount()}/3)`);
      }
      // hunt sheep until 3 wool — fists work, a few hits each. persistent:
      // a sheep sprints when hit and the default 36m leash ends every chase
      // with zero wool — hold the same target until it's dead or truly gone
      for (let i = 0; i < 5 && woolCount() < 3; i++) {
        // a fleeing sheep runs at sprint speed — below food>6 the bot can't
        // sprint and the full 40s chase is a guaranteed 0-hit timeout. Keep a
        // short window: a cornered/close sheep still dies, a fleeing one
        // fails fast instead of burning the whole day-hide window
        const r = await executeAction(
          bot,
          { type: "attack", name: "sheep", maxDurationMs: bot.food > 6 ? 40000 : 14000, maxDistance: 64, persistent: true },
          mcData
        ).catch((e) => ({ ok: false, message: e?.message || String(e) }));
        if (!r.ok) {
          log?.(`[bed] sheep attack #${i}: ${r.message}`);
          // a timeout WITH hits means a wounded sheep is still in range —
          // the next pass lands the last swings. Only give up on a real
          // no-target (the 7-hit timeout on speedrun6 let a 1hp sheep live)
          const hits = /after (\d+) hit/.exec(r.message || "");
          if (hits && +hits[1] > 0) continue;
          // "no safe target" is the 60m attack leash, not a missing sheep —
          // the spotter that started this run sees 130m. Walk the gap to
          // the closest one still in sight and let the next pass swing
          if (/no safe target/.test(r.message || "")) {
            const sh = Object.values(bot.entities || {})
              .filter((e) => e?.position && e.name === "sheep")
              .sort(
                (a, b) =>
                  a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position)
              )[0];
            if (sh && sh.position.distanceTo(bot.entity.position) < 130) {
              await executeAction(
                bot,
                { type: "goto", x: sh.position.x, y: sh.position.y, z: sh.position.z, range: 10, timeoutMs: 20000 },
                mcData
              ).catch(() => {});
              continue;
            }
          }
          break; // no sheep in range — give up early
        }
        // the drops spawn a tick or two AFTER the kill lands — an instant
        // scan sees an empty field and the wool sits there forever. Wait for
        // the drops, walk over every item near the corpse (the mutton beside
        // the wool is free food anyway), THEN count: logging wool before the
        // pickup printed "wool=0" while the fleece sat in the bag
        await sleep(700);
        const drops = Object.values(bot.entities || {}).filter(
          (e) =>
            e?.position &&
            e !== bot.entity &&
            (e.item || /wool|item|mutton/.test(String(e.name || ""))) &&
            e.position.distanceTo(bot.entity.position) < 14
        );
        for (const drop of drops.slice(0, 4)) {
          await executeAction(
            bot,
            { type: "goto", x: drop.position.x, y: drop.position.y, z: drop.position.z, range: 1, timeoutMs: 6000 },
            mcData
          ).catch(() => {});
        }
        log?.(`[bed] sheep down — wool=${woolCount()}`);
      }
      if (woolCount() >= 3) {
        if (countItem(bot, (i) => i.name.endsWith("_planks")) < 3 && countItem(bot, CRAFTABLE_LOG) > 0) {
          const logName =
            bot.inventory
              .items()
              .find((i) => CRAFTABLE_LOG(i))
              ?.name.replace("_log", "_planks") || "oak_planks";
          await ensureCraft(bot, mcData, logName, 4).catch(() => {});
        }
        // the bed recipe needs 3 planks of ONE wood type: 2 oak + 2 birch is
        // "4 planks" yet matches no recipe — top up a single type from a log
        const plankBy = () => {
          const m = {};
          for (const i of bot.inventory.items()) if (i.name.endsWith("_planks")) m[i.name] = (m[i.name] || 0) + i.count;
          return m;
        };
        if (!Object.values(plankBy()).some((n) => n >= 3)) {
          const lg = bot.inventory.items().find((i) => CRAFTABLE_LOG(i));
          if (lg) await ensureCraft(bot, mcData, lg.name.replace(/_(log|wood|stem|hyphae)$/, "_planks").replace(/^stripped_/, ""), 4).catch(() => {});
        }
        if (!Object.values(plankBy()).some((n) => n >= 3)) log?.(`[bed] wool ok but no 3 same-type planks ${JSON.stringify(plankBy())}`);
        if (Object.values(plankBy()).some((n) => n >= 3)) {
          // a bed needs 3 wool of ONE color — the first stack found can be a
          // lone gray among whites, and crafting "gray_bed" with 1 gray wool
          // just fails in silence forever (the "Шерсть есть" → "no bed" loop)
          const byColor = {};
          for (const i of bot.inventory.items()) {
            if (/(?:^|_)wool$/.test(i.name)) byColor[i.name] = (byColor[i.name] || 0) + i.count;
          }
          const colorWool = Object.keys(byColor).find((n) => byColor[n] >= 3);
          if (colorWool) {
            const t = await ensureTable(bot, mcData);
            const bedName = `${colorWool.replace("_wool", "")}_bed`;
            const cr = t.ok
              ? await ensureCraft(bot, mcData, bedName, 1).catch((e) => ({ ok: false, message: String(e?.message || e) }))
              : { ok: false, message: `table: ${t.message || "failed"}` };
            if (!cr?.ok) log?.(`[bed] craft ${bedName} failed: ${cr?.message || "?"}`);
          }
        }
      }
    }
    const bi = bedItem();
    if (bi && !bedBlock()) {
      let p = bot.entity.position.floored();
      // a bed placed inside the death camp anchors every future respawn to
      // the kill ring — the (50,-194) claim put respawns ~50m from two
      // recorded deaths and the night loop kept landing in the same bowl.
      // Carrying the bed out of the zone beats claiming it here
      const bedZones = bedHazardZones(bot, state);
      const todC = bot.time?.timeOfDay ?? 0;
      if (posInCamp(p, bedZones, 100) && todC >= 11000 && todC < 23000) {
        // a 120m carry started at dusk lands the naked bot on open ground at
        // nightfall (5 skeleton deaths in 3 min) — hold the bed, shelter first
        log?.(`[bed] dusk (tod=${todC}) — bed carry deferred to morning`);
        return { ok: false, message: "bed carry deferred (dusk)" };
      }
      if (posInCamp(p, bedZones, 100)) {
        // "carrying the bed out" must actually CARRY — the old bare refusal
        // left the bot standing in the kill ring with the bed in the bag
        // forever. Walk to a cell just outside the nearest camp's radius,
        // then fall through to the normal claim — place+activate+wall as one
        // atomic action (the only claim that survives a mob-dense night).
        const cz = bedZones
          .map((c) => ({ c, d: Math.hypot(c.x - p.x, c.z - p.z) }))
          .sort((a, b) => a.d - b.d)[0]?.c;
        if (cz) {
          const dx = p.x - cz.x;
          const dz = p.z - cz.z;
          const dl = Math.hypot(dx, dz) || 1;
          const hop = Math.max(24, 125 - dl); // clear the ~100m camp radius
          const ox = p.x + (dx / dl) * hop;
          const oz = p.z + (dz / dl) * hop;
          log?.(`[bed] inside a death camp — carrying the bed out ~${Math.round(hop)}m`);
          await executeAction(
            bot,
            { type: "goto", x: Math.floor(ox), y: p.y, z: Math.floor(oz), range: 7, timeoutMs: 30000 },
            mcData
          ).catch(() => {});
        }
        // re-anchor the placement scan at the cell we actually landed on —
        // the goto moved us, and claiming at the stale pre-walk position puts
        // the bed right back inside the camp ring
        p = bot.entity.position.floored();
        if (posInCamp(p, bedZones, 100)) {
          log?.(`[bed] still inside the camp ring — holding the bed`);
          return { ok: false, message: "bed carried out of camp" };
        }
      }
      for (const [px, pz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [2, 0],
        [0, 2],
      ]) {
        const ground = bot.blockAt(p.offset(px, -1, pz));
        const spot = bot.blockAt(p.offset(px, 0, pz));
        const head = bot.blockAt(p.offset(px, 1, pz));
        // the bed's foot half lands one cell past the head, in the facing
        // direction — if that cell isn't air the place leaves "only half
        // bed" and sleep/claim both fail on it
        const foot = bot.blockAt(p.offset(px + Math.sign(px || 0), 0, pz + Math.sign(pz || 0)));
        const footUp = bot.blockAt(p.offset(px + Math.sign(px || 0), 1, pz + Math.sign(pz || 0)));
        if (foot?.name !== "air" || footUp?.name !== "air") continue;
        if (ground && !/air|water|lava/.test(ground.name) && spot?.name === "air" && head?.name === "air") {
          const placed = await executeAction(
            bot,
            { type: "place", item: bi.name, x: p.x + px, y: p.y, z: p.z + pz, face: "top", timeoutMs: 8000 },
            mcData
          ).catch(() => ({ ok: false }));
          if (placed.ok) break;
        }
      }
    }
  }
  if (!bedBlock()) return { ok: false, message: "no bed" };
  // Claim the spawn point: right-clicking a bed sets respawn even in
  // daylight ("You can sleep only at night" still sets the point). Every
  // later death then lands at the bed instead of the camped world-spawn.
  const bb = bedBlock();
  try {
    await pt(Promise.resolve(bot.activateBlock(bb)), 6000, "activate bed");
    log?.(`[bed] spawn point claimed @${bb.position.x},${bb.position.y},${bb.position.z}`);
    myBedRecord(bb.position);
    // wall the claim in while it's safe: a hostile inside ~12m makes standing
    // still to build deadlier than a bare bed. The porch keeps the spawn
    // point valid even fully skirted.
    // remember the claim so the fortify can be retried on a later pass —
    // a bed skipped once for a passing hostile stayed bare and got broken
    // (the @512 claim was walled by nobody and a creeper undid the respawn)
    if (state) state.bedFortify = { x: bb.position.x, y: bb.position.y, z: bb.position.z };
    const hostileNow = Object.values(bot.entities || {}).some((e) => {
      if (!e?.position || e === bot.entity) return false;
      const n = String(e.name || "");
      const hostile =
        (e.kind === "Hostile mobs" && n !== "enderman") ||
        /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n);
      if (!hostile) return false;
      const d = e.position.distanceTo(bot.entity.position);
      // a claimed bed left bare dies to the next creeper — and "no shooter
      // within 26m" never holds on a mob-dense seed, so the old gate meant the
      // wall NEVER went up (the bed stayed bare and every respawn reverted).
      // Wall under light fire instead: only a mob close enough to actually
      // interrupt or kill during the ~25s build blocks it. Light ranged
      // (skeleton/pillager arrows ~2-4dmg) get tanked for the wall; tridents
      // and fireballs (~8dmg+) are still lethal mid-build and count far out.
      if (/drowned|ghast|blaze|guardian|shulker/.test(n)) return d < 22;
      if (/skeleton|stray|witch|pillager|phantom/.test(n)) return d < 13;
      return d < 7;
    });
    if (!hostileNow) {
      await protectBed(bot, mcData, log, bb);
      if (state) delete state.bedFortify;
    }
  } catch {
    /* claim is best-effort */
  }
  if (dayClaimOnly) return { ok: false, message: "bed placed — spawn claimed (day)" };
  // sleep — fails fast if monsters nearby (vanilla rule), caller burrows then
  const s = await executeAction(
    bot,
    { type: "sleep", maxDistance: 16, timeoutMs: 20000 },
    mcData
  ).catch((e) => ({ ok: false, message: e?.message || String(e) }));
  if (s.ok) {
    log?.("[bed] sleeping — skipping night");
    const t1 = Date.now();
    while ((bot.time?.timeOfDay ?? 0) >= 12541 && Date.now() - t1 < 60000) await sleep(1000);
    return { ok: true, message: "slept through the night" };
  }
  // a malformed bed ("only half bed") can never be slept in — break it so the
  // next ensureBed pass re-places it on a verified two-cell spot instead of
  // failing on the same broken block every night
  if (/half bed/i.test(s.message || "")) {
    try {
      const bb2 = bedBlock();
      if (bb2) await bot.dig(bb2);
      log?.("[bed] broke a malformed half-bed");
    } catch {
      /* leave it — next pass retries the place */
    }
  }
  return { ok: false, message: s.message || "sleep failed" };
}

// Cornered by a melee mob with nowhere to go: tower up on spare blocks and
// take the high ground — a zombie/skeleton/horseman can't reach a bot three
// blocks up, and from the top the swing down is free. speedrun6's #1 killer
// is exactly this (20 of 39 deaths to a chasing melee mob while unarmed or
// starving and unable to out-sprint it). Needs ~3 placeable cubes — dirt is
// everywhere so it nearly always qualifies. Returns the blocks raised.
export async function panicPillar(bot, mcData, log, maxRise = 3) {
  const isCube = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
  const solid = () =>
    bot.inventory
      .items()
      .find((i) => isCube(i) && !/sand$|gravel|concrete_powder|anvil|scaffold|snow$|snow_layer|tnt|_bed$|_fence|_pane|_wall$|_door$|_bars$|chest|furnace|table/.test(i.name));
  let raised = 0;
  // _inShelter parks the combat reflex for the climb — its melee kite would
  // otherwise shove the bot off the rising column into the mob below
  const wasShelter = bot._inShelter;
  bot._inShelter = true;
  try {
    for (let n = 0; n < maxRise; n++) {
      const it = solid();
      if (!it) break;
      const ref = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
      if (!ref || ref.boundingBox !== "block") break;
      await pt(bot.equip(it, "hand"), 4000, "equip").catch(() => {});
      bot.setControlState("jump", true);
      let placed = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 1400 && !placed) {
        const vy = bot.entity.velocity?.y ?? 0;
        const feetNow = bot.entity.position.y;
        // offer the place only once the body has cleared the destination cell
        if (vy > 0.05 && feetNow >= ref.position.y + 2.0) {
          await pt(bot.placeBlock(ref, new Vec3(0, 1, 0)), 5000, "panicPillar").catch(() => {});
          placed = true;
          break;
        }
        await sleep(40);
      }
      bot.setControlState("jump", false);
      if (!placed) break;
      raised++;
    }
  } finally {
    bot.setControlState("jump", false);
    bot._inShelter = wasShelter;
  }
  if (raised) log?.(`[panic] towered ${raised} up over a melee mob`);
  return raised;
}

// Cornered with nothing to stand on: dig a straight shaft under our feet and
// cap the mouth. A sealed 1x1 is unreachable — mobs don't dig. This is the
// naked respawn's only reliable out when a melee pack is already in range on
// soft ground (on bare stone a fist can't dig fast enough — that's hopeless
// and the flee has to win instead).
export async function panicBurrow(bot, mcData, log) {
  const hasPick = bot.inventory.items().some((i) => /_pickaxe$/.test(i.name));
  const diggable = (b) =>
    b &&
    b.boundingBox === "block" &&
    !/bedrock|lava|water|magma_block|ice|_ore$|chest|furnace|table|sand$|gravel|concrete_powder|snow$|snow_layer|red_sand|dirt_path|farmland/.test(b.name) &&
    (hasPick || !/stone$|deepslate|andesite|diorite|granite|tuff|cobblestone|sandstone|netherrack|blackstone|basalt|calcite|dripstone|smooth_|polished_|brick|_bricks|packed_ice|obsidian|end_stone|purpur|prismarine/.test(b.name));
  const isCube = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
  const capMat = () =>
    bot.inventory
      .items()
      .find(
        (i) =>
          isCube(i) &&
          !/sand$|gravel|concrete_powder|anvil|scaffold|snow$|snow_layer|tnt|_bed$|_fence|_pane|_wall$|_door$|_bars$|chest|furnace|table|dirt_path|farmland|_log$|_stem$|_wood$/.test(i.name)
      );
  const startFeet = bot.entity.position.floored();
  if (!diggable(bot.blockAt(startFeet.offset(0, -1, 0)))) return 0;
  const wasShelter = bot._inShelter;
  bot._inShelter = true; // park the reflex while we dig/cap
  try {
    let dug = 0;
    for (let n = 0; n < 3; n += 1) {
      const feet = bot.entity.position.floored();
      const under = bot.blockAt(feet.offset(0, -1, 0));
      const below2 = bot.blockAt(feet.offset(0, -2, 0));
      if (!diggable(under)) break;
      // don't pop a cave ceiling — landing cell must be solid
      if (!below2 || /air|lava|water|magma_block|bedrock/.test(below2.name)) break;
      let d = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        d = await executeAction(bot, { type: "dig", x: under.position.x, y: under.position.y, z: under.position.z, timeoutMs: 8000 }, mcData);
        if (d.ok || !/abort/i.test(String(d?.message || ""))) break;
        await sleep(250);
      }
      if (!d?.ok) break;
      dug += 1;
      for (let w = 0; w < 10; w += 1) {
        await sleep(120);
        if (bot.entity.position.floored().y < feet.y) break;
      }
    }
    if (dug < 2) return 0;
    const feet = bot.entity.position.floored();
    const mouthY = feet.y + dug - 1;
    const mouth = bot.blockAt(new Vec3(feet.x, mouthY, feet.z));
    if (!mouth || mouth.name !== "air") return dug;
    // a shaft dig on dirt drops ~dug cubes — if none made it to inventory
    // (they landed beside us), bank one head-level side cell for the cap
    if (!capMat()) {
      for (const [mx, mz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const mat = bot.blockAt(new Vec3(feet.x + mx, feet.y + 1, feet.z + mz));
        if (!mat || !diggable(mat)) continue;
        await executeAction(bot, { type: "dig", x: mat.position.x, y: mat.position.y, z: mat.position.z, timeoutMs: 8000 }, mcData).catch(() => {});
        await sleep(200);
        if (capMat()) break;
      }
    }
    const capSolid = capMat();
    if (!capSolid) return dug;
    for (const face of ["west", "east", "north", "south"]) {
      const cap = await executeAction(bot, { type: "place", item: capSolid.name, x: feet.x, y: mouthY, z: feet.z, face, timeoutMs: 8000 }, mcData);
      if (cap.ok) {
        log?.(`[panic] sealed the shaft over a melee mob (${dug} deep — grave)`);
        return dug;
      }
    }
    return dug;
  } finally {
    bot._inShelter = wasShelter;
  }
}

export async function punchNearbyLogs(bot, mcData, need = 6, state = null) {
  // Sealed pocket / cave spawn: no log is ever reachable down here and every
  // lateral path dead-ends — the run used to hard-trap /kill on the spot in a
  // loop. Detection is a solid roof in the column overhead (not just a dark
  // head cell): a big cavern with a distant skylight crack still reads
  // "underground". Climb to skylight first; gather only works on the surface.
  {
    const feet0 = bot.entity.position.floored();
    let roofed = false;
    // a tree canopy is not a roof: standing under leaves at y=76 read as a
    // sealed pocket, every step returned "climbed out" in 1s and the stuck
    // counter walked the bot into a mob on open surface
    const skyHere = bot.blockAt(feet0)?.skyLight ?? 0;
    for (let dy = 2; dy <= 48 && skyHere < 12; dy++) {
      const b = bot.blockAt(feet0.offset(0, dy, 0));
      if (b && !/^(air|cave_air|void_air)$|leaves|_log$|_wood$|vine|snow$/.test(b.name)) { roofed = true; break; }
    }
    if (roofed) {
      // shaft first: a 1x1 column straight up is the fastest way out of a
      // deep pocket (staircase digs 3 cells per step — twice the time)
      const sh = await shaftUp(bot, mcData, 56, null).catch(() => ({ ok: false }));
      if (sh.ok || (bot.blockAt(feet0.offset(0, 2, 0))?.skyLight ?? 0) >= 15)
        return { ok: true, message: "climbed out of sealed pocket" };
      const sw = await stairwayUp(bot, mcData, 14, null).catch(() => null);
      if (sw?.ok) return { ok: true, message: "stairway out of pocket" };
      // undiggable cap right here — sidestep to find a diggable column
      const [dx, dz] = [[3, 0], [-3, 0], [0, 3], [0, -3]][Math.floor(Math.random() * 4)];
      await executeAction(
        bot,
        { type: "goto", x: feet0.x + dx, y: feet0.y, z: feet0.z + dz, range: 2, timeoutMs: 6000 },
        mcData
      ).catch(() => {});
      return { ok: true, message: "seeking diggable column" };
    }
  }
  const logNames = [
    "oak_log",
    "spruce_log",
    "birch_log",
    "jungle_log",
    "dark_oak_log",
    "acacia_log",
    "cherry_log",
    "mangrove_log",
    "pale_oak_log",
    // 1.21 blind edge: bamboo jungle's plank source is the bamboo itself (and
    // its block), and all-bark variants are valid trunks — a `_log`-only list
    // scanned the nearest cover on this seed as "no trees"
    "bamboo_block",
    "bamboo",
    "oak_wood",
    "spruce_wood",
    "birch_wood",
    "jungle_wood",
    "dark_oak_wood",
    "acacia_wood",
    "cherry_wood",
    "mangrove_wood",
    "pale_oak_wood",
    "warped_hyphae",
    "crimson_hyphae",
    "warped_stem",
    "crimson_stem",
  ];
  // Prefer small collect batches (less pathfinder thrash / OOM). A lone death
  // point is ONE mob that has most likely wandered off — blanking a 120m ring
  // around every kill nukes a whole fertile pocket's wood after one death and
  // forces a starvation trek past reachable trunks (speedrun6 starved at
  // food=0 marching 177m to the barren middle while two log sites sat 25-58m
  // away inside a single-death ring). Keep the wide berth only for the
  // clustered camp ZONE; a lone death site gets a 55m ring — the killer's
  // real guard radius.
  const dzCamps = deathZonesLoadFile(bot) || { pts: [], camp: null };
  const campCores = [state?.campZone, dzCamps.camp].filter(Boolean);
  const loneDeaths = [...(state?._deathPts || []), ...(dzCamps.pts || [])];
  // a starving bot takes the risky grab over certain starvation — it must arm
  // up (wood → weapon → zombie flesh = food) instead of trekking to death
  const starving = bot.food != null && bot.food <= 5;
  const campFree = (b) => {
    if (starving) return true;
    const bp = b.position;
    if (campCores.some((c) => Math.hypot(c.x - bp.x, c.z - bp.z) < 120)) return false;
    return !loneDeaths.some((d) => Math.hypot(d.x - bp.x, d.z - bp.z) < 55);
  };
  // dead zone: three-plus deaths in one basin makes every visible trunk bait
  // that pulls the next gather back into the camp — suppress collect+scan
  // while inside and force the committed trek out instead. A starving bot is
  // exempt: the forced 300m migration is what starves it, so it grabs the
  // nearest reachable trunk first.
  const p0 = bot.entity.position;
  const inDead = !!(
    !starving &&
    state?.deadZone &&
    Date.now() < state.deadZone.until &&
    Math.hypot(p0.x - state.deadZone.x, p0.z - state.deadZone.z) < state.deadZone.r
  );
  if (inDead) state.exploreHops = Math.max(state.exploreHops || 0, 5);
  const logCount = () => countItem(bot, CRAFTABLE_LOG);
  for (const b of inDead ? [] : logNames) {
    const before = logCount();
    const rr = await executeAction(
      bot,
      { type: "collect", block: b, count: 4, maxDistance: 32, filter: campFree },
      mcData
    );
    // collect resolves ok even when it gathered nothing — a 0-gain 'ok'
    // must not early-return or the tree-less spot never triggers a wander
    if (rr.ok && logCount() > before) {
      // remember productive ground — a treeless streak walks back here
      if (state) logSiteRecord(bot.entity.position.floored(), bot, state);
      return rr;
    }
  }
  // Fallback: dig one log block by coords — skip targets this spot already
  // failed to path to and anything far below (cave-visible trunks the
  // pathfinder can never reach from the surface)
  const feet = bot.entity.position.floored();
  const block = inDead
    ? null
    : bot.findBlock({
        matching: (b) => {
          const blk = b && b.position ? b : b && bot.blockAt(b);
          if (!blk || !WOOD_SRC.test(blk.name)) return false;
          if (blk.position.y <= feet.y - 6) return false;
          if (!campFree(blk)) return false;
          return (state?.badDig?.get?.(`${blk.position.x},${blk.position.y},${blk.position.z}`) || 0) < 3;
        },
        maxDistance: 72,
      });
  if (!block) {
    // nothing in scan range — wander toward new ground instead of stalling.
    // Keep one heading and grow the leap each streak: a tree-poor basin
    // can span 200m+, and random 40m hops just ping-pong inside it.
    if (state) {
      state.noLogStreak = (state.noLogStreak || 0) + 1;
      if (state.noLogStreak >= 3) {
        const p = bot.entity.position.floored();
        // a committed trek outranks remembered sites — the sites that keep
        // resolving are exactly what pulled the bot back into the dead basin.
        // The leg-runner decrements and clears on a real stall (<24m moved).
        if (state.trekLegs > 0 && state.trekDir) {
          const msg = await runTrekLeg(bot, mcData, state, p);
          state.noLogStreak = 1;
          return { ok: true, message: msg };
        }
        // a live forest-biome edge outranks a remembered site — the site may
        // be drained (the "zero-gain — back to log site" loop re-walked dead
        // sites), while the biome edge is where trees actually STILL are.
        const bioForest = scoutBiomes(bot, state, "trees");
        if (bioForest) {
          const tx = Math.floor(p.x + bioForest[0] * 110);
          const tz = Math.floor(p.z + bioForest[1] * 110);
          await executeAction(
            bot,
            { type: "goto", x: tx, y: p.y, z: tz, range: 10, timeoutMs: 30000 },
            mcData
          ).catch(() => {});
          state.noLogStreak = 1;
          return { ok: true, message: `trek to forest biome (${Math.round(bioForest[0] * 10) / 10},${Math.round(bioForest[1] * 10) / 10})` };
        }
        // ground that produced logs before beats a blind heading
        if (await gotoLogSite(bot, mcData, state, p)) {
          state.noLogStreak = 1;
          return { ok: true, message: "back to log site" };
        }
        // committed trek: after enough fruitless spiral hops a rotating
        // 60m wander just ping-pongs inside the same treeless basin — run
        // ONE bearing ~300m instead. Direction = the bearing that lands
        // farthest from every dead log cell and death camp.
        state.exploreHops = state.exploreHops || 0;
        if (state.exploreHops >= 5 && !state.trekDir) {
          const camps = campZonesFor(bot, state);
          const deadCells = Object.keys(state.deadLogCells || {})
            .map((k) => k.split(",").map(Number))
            .filter((a) => a.length === 2);
          // steer toward the nearest remembered productive ground — on a
          // uniformly-barren seed every bearing avoids the same dead cells,
          // so the cluster of sites where wood was actually found is the only
          // real signal of where trees live. Distance is uncapped (unlike
          // gotoLogSite's 400m) since a far fertile cluster still says which
          // way the forest is.
          const fertDir = fertileDir(bot, state);
          // the scout's live biome read outranks remembered sites — a forest/
          // jungle edge detected at the chunk ring is fresher signal than a
          // site that may sit 400m away across a barren basin.
          const bioDir = scoutBiomes(bot, state, "trees");
          const bearings = [
            [1, 0], [-1, 0], [0, 1], [0, -1],
            [1, 1], [-1, 1], [1, -1], [-1, -1],
          ];
          const failedDirs = state.logTrekFailed || {};
          let bestScore = -1e9;
          for (const [bx, bz] of bearings) {
            // a bearing that already stalled a leg stays dead for 10min —
            // without the memory the picker re-picks the same blocked heading
            if ((failedDirs[`${bx},${bz}`] || 0) > Date.now() - 600000) continue;
            const tx = p.x + bx * 300;
            const tz = p.z + bz * 300;
            let score = 0;
            for (const c of camps) {
              const d = Math.hypot(tx - c.x, tz - c.z);
              if (d < 150) score -= 10000;
            }
            for (const [dx, dz] of deadCells) {
              score += Math.min(Math.hypot(tx - dx * 32, tz - dz * 32), 400) / 400;
            }
            // dominant term: how directly the bearing heads toward the fertile
            // cluster (normalized so a diagonal on a diagonal target correctly
            // outranks a cardinal that only half-aligns).
            if (fertDir) {
              const bn = Math.hypot(bx, bz) || 1;
              score += ((bx / bn) * fertDir[0] + (bz / bn) * fertDir[1]) * 10;
            }
            // the scout's live biome read is a stronger signal than memory —
            // it detects a forest edge before any trunk renders
            if (bioDir) {
              const bn = Math.hypot(bx, bz) || 1;
              score += ((bx / bn) * bioDir[0] + (bz / bn) * bioDir[1]) * 14;
            }
            if (score > bestScore) {
              bestScore = score;
              state.trekDir = [bx, bz];
            }
          }
          if (!state.trekDir) state.trekDir = [1, 0];
          state.trekLegs = 5;
          state.wanderDir = null;
        }
        if (state.trekLegs > 0) {
          const msg = await runTrekLeg(bot, mcData, state, p);
          state.exploreHops += 1;
          state.noLogStreak = 1;
          return { ok: true, message: msg };
        }
        if (!state.wanderDir) {
          const dirs = [
            [60, 0],
            [-60, 0],
            [0, 60],
            [0, -60],
          ];
          state.wanderDir = pickDryDir(bot, dirs);
          state.wanderLeg = 0;
        }
        // a fixed heading can walk a treeless basin away from every forest —
        // rotate the heading a quarter-turn per hop and grow the radius each
        // revolution, an expanding square spiral covering all bearings
        if (state.wanderLeg > 0) {
          const a = Math.atan2(state.wanderDir[1], state.wanderDir[0]) + Math.PI / 2;
          state.wanderDir = [Math.round(Math.cos(a)) * 60, Math.round(Math.sin(a)) * 60];
        }
        state.wanderLeg = (state.wanderLeg || 0) + 1;
        // legs must fit the timeout: 200m in 25s covers ~107m then throws,
        // and the old catch wiped the heading — every late spiral leg ended
        // in a direction reset, so the "spiral" ping-ponged in place.
        const hop = Math.min(60 + Math.floor((state.wanderLeg - 1) / 4) * 20, 75);
        const wx = Math.sign(state.wanderDir[0]) * hop;
        const wz = Math.sign(state.wanderDir[1]) * hop;
        try {
          await executeAction(
            bot,
            { type: "goto", x: p.x + wx, y: p.y, z: p.z + wz, range: 5, timeoutMs: 30000 },
            mcData
          );
        } catch {
          /* blocked — re-pick only on a real stall, keep the heading if most of the leg still traveled */
          const moved = Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z);
          if (moved < hop * 0.4) state.wanderDir = null;
        }
        state.noLogStreak = 1;
        state.exploreHops = (state.exploreHops || 0) + 1;
        return { ok: true, message: `exploring for trees (${hop}m)` };
      }
    }
    return { ok: false, message: "no log block nearby" };
  }
  if (state) {
    state.noLogStreak = 0;
    state.exploreHops = 0;
    state.trekDir = null;
    state.trekLegs = 0;
  }
  const dig = await executeAction(
    bot,
    { type: "dig", x: block.position.x, y: block.position.y, z: block.position.z },
    mcData
  );
  // the single-trunk dig path also yields logs — remember the ground too,
  // otherwise log-sites.json stayed empty and every post-death trek was blind
  if (dig.ok && state) logSiteRecord(block.position, bot, state);
  if (!dig.ok && /no path|timeout/i.test(String(dig.message || "")) && state) {
    state.badDig = state.badDig || new Map();
    const k = `${block.position.x},${block.position.y},${block.position.z}`;
    state.badDig.set(k, (state.badDig.get(k) || 0) + 1);
  }
  return dig;
}

// one leg of the committed forest trek — 60m along state.trekDir, decrement
// legs, and on a real stall (<24m traveled) mark the bearing dead for 10min
// so the picker never re-arms the same blocked heading
async function runTrekLeg(bot, mcData, state, p) {
  const [bx, bz] = state.trekDir;
  state.trekLegs -= 1;
  if (!state.trekLegs) state.trekDir = null;
  // goto usually RETURNS {ok:false} rather than throwing — judge the leg by
  // distance actually covered (a 2s "leg" that moved 0m looped forever)
  await executeAction(
    bot,
    { type: "goto", x: p.x + bx * 60, y: p.y, z: p.z + bz * 60, range: 5, timeoutMs: 25000 },
    mcData
  ).catch(() => ({}));
  const moved = Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z);
  if (moved < 24) {
    (state.logTrekFailed = state.logTrekFailed || {})[`${bx},${bz}`] = Date.now();
    state.trekLegs = 0;
    state.trekDir = null;
  }
  return `trek for forest (leg ${state.trekLegs}, moved ${Math.round(moved)}m)`;
}

// walk to the nearest remembered productive log site — a plain that
// churned for 200m beats any blind heading. Sites already visited with
// zero gain are skipped (dead cells) so the same stump field is never
// re-walked — that was the gather(0)/no-log ping-pong.
async function gotoLogSite(bot, mcData, state, p) {
  const dead = state?.deadLogCells || {};
  const cellOf = (x, z) => `${Math.round(x / 32)},${Math.round(z / 32)}`;
  // a site on a drowned pond's shore kept pulling every zero-gain step back
  // into the water (flood basin marked, then drowned @-147,60,80 next to the
  // -133,65 site) — flood basins and multi-death rings disqualify a site
  const fz = state?.floodZone;
  let rings = [];
  try {
    rings = deathClusters(strategyLoad(bot).deaths);
  } catch {
    /* ledger optional */
  }
  const site = (state?.logSites || [])
    .map((s) => ({ s, d: Math.hypot(s.x - p.x, s.z - p.z) }))
    .filter(
      (e) =>
        e.d > 30 &&
        e.d < 400 &&
        !dead[cellOf(e.s.x, e.s.z)] &&
        !(fz && Math.hypot(e.s.x - fz.x, e.s.z - fz.z) < (fz.r || 60)) &&
        !rings.some((c) => Math.hypot(e.s.x - c.x, e.s.z - c.z) < 48) &&
        !(state?.campZone && Math.hypot(e.s.x - state.campZone.x, e.s.z - state.campZone.z) < 150) &&
        // a remembered site inside a proven dead zone is bait — every gather
        // there died. Skip it; the committed trek carries the bot to new land
        !(
          state?.deadZone &&
          Date.now() < state.deadZone.until &&
          Math.hypot(e.s.x - state.deadZone.x, e.s.z - state.deadZone.z) < state.deadZone.r
        )
    )
    .sort((a, b) => a.d - b.d)[0];
  if (!site) return false;
  if (state) state.lastSiteCell = cellOf(site.s.x, site.s.z);
  try {
    await executeAction(
      bot,
      { type: "goto", x: site.s.x, y: site.s.y, z: site.s.z, range: 6, timeoutMs: 40000 },
      mcData
    );
    return true;
  } catch {
    return false;
  }
}

async function phaseWood(bot, mcData, state, log) {
  const logs = countItem(bot, CRAFTABLE_LOG);
  const planks = countItem(bot, (i) => i.name.includes("planks"));
  const sticks = countItem(bot, "stick");
  const woodMat = logs * 4 + planks; // rough planks-equivalent

  // Gather only if we lack materials for table+pick (table 4 + pick 3 + sticks from 2 planks ≈ 12 planks-eq)
  if (woodMat < 12 && logs < 3) {
    const rr = await punchNearbyLogs(bot, mcData, 6, state);
    if (!rr.ok && /no path/i.test(String(rr.message || ""))) {
      // every visible log is an unreachable cliff/water tree — walk to new
      // ground instead of retrying the same target forever
      state.woodNoPath = (state.woodNoPath || 0) + 1;
      if (state.woodNoPath >= 5) {
        state.woodNoPath = 0;
        await wander(bot, mcData, 56);
      }
    } else if (rr.ok) {
      state.woodNoPath = 0;
    }
    if (!rr.ok) {
      // just walked to a remembered log site and the scan still finds no
      // trunks — that site is stripped ground. Dead cells were only marked
      // on the zero-gain path, which needs rr.ok; on this path the cell
      // stayed live and gotoLogSite ping-ponged between stripped sites
      // until the hard-trap kill (the 04:52 death loop)
      if (state && state.lastSiteCell) {
        (state.deadLogCells = state.deadLogCells || {})[state.lastSiteCell] = true;
        state.lastSiteCell = null;
      }
      // walk toward the nearest visible log — cliff spawns leave trees
      // visible but unreachable until the approach changes the space. A
      // trunk inside the death ring is a re-kill pull, never a gather target
      const cz = campZonesFor(bot, state);
      const t = bot.findBlock({
        matching: (b) => {
          const bp = b?.position ?? b;
          return b && WOOD_SRC.test(b.name) && bp && !posInCamp(bp, cz);
        },
        maxDistance: 48,
      });
      if (t) {
        await executeAction(
          bot,
          { type: "goto", x: t.position.x, y: t.position.y, z: t.position.z, range: 6, timeoutMs: 15000 },
          mcData
        ).catch(() => {});
      }
    }
    const now = countItem(bot, CRAFTABLE_LOG);
    // site visit actually produced logs — it stays a live target
    if (now > logs && state) state.lastSiteCell = null;
    if (now <= logs) {
      // zero-gain streak — escalated on ANY failure to produce a log, not
      // just a collect that resolved ok: on a barren basin punchNearbyLogs
      // returns "no log block nearby" (rr.ok false) every round, which used
      // to skip this counter entirely, so the committed trek never armed and
      // the bot looped no-log/gather(0) in the same dead ground forever.
      state.woodZeroGain = (state.woodZeroGain || 0) + 1;
      // a remembered site we were just walked to produced nothing — it is
      // chopped ground; mark the cell dead now instead of streak-waiting
      if (state && state.lastSiteCell) {
        (state.deadLogCells = state.deadLogCells || {})[state.lastSiteCell] = true;
        state.lastSiteCell = null;
      }
      // a dig/collect that "succeeded" but dropped nothing reachable leaves
      // the stump unmarked — badDig only counts path failures — so the
      // fallback re-picks the same dead trunk forever (gather(0)/no-log
      // ping-pong). Mark standing logs near us so the matcher drops them.
      try {
        state.badDig = state.badDig || new Map();
        const feet2 = bot.entity.position;
        const stumps = bot
          .findBlocks({
            matching: (b) => b && typeof b.name === "string" && WOOD_SRC.test(b.name),
            maxDistance: 24,
            count: 4,
          })
          .filter((pos) => pos.distanceTo(feet2) < 24);
        for (const pos of stumps) {
          const k = `${pos.x},${pos.y},${pos.z}`;
          state.badDig.set(k, (state.badDig.get(k) || 0) + 2);
        }
      } catch {}
      if (state.woodZeroGain >= 4) {
        state.woodZeroGain = 0;
        const p = bot.entity.position.floored();
        // an armed trek keeps its bearing — the previous code did ONE 180m
        // hop then reset, so after 4 more zero-gains it re-picked a fresh
        // heading and ping-ponged inside the same dead basin
        if (state.trekLegs > 0 && state.trekDir) {
          const msg = await runTrekLeg(bot, mcData, state, p);
          return { ok: true, phase: "wood", message: msg };
        }
        if (await gotoLogSite(bot, mcData, state, p)) {
          return { ok: true, phase: "wood", message: "zero-gain — back to log site" };
        }
        // a remembered-site scan came back empty — the local basin is cut out.
        // A random 80m hop just ping-pongs inside a ~200m dead zone: trek one
        // heading far enough to actually leave it, biased toward directions
        // with trees (the target) and away from water and camp rings.
        const dzFile = deathZonesLoadFile(bot) || { pts: [], camp: null };
        const campZones = [
          ...(state?._deathPts || []),
          state?.campZone,
          ...(dzFile.pts || []),
          dzFile.camp,
        ].filter((c) => c && Number.isFinite(c.x) && Number.isFinite(c.z));
        // nearest visible trunk wins over a sampled heading — direction
        // sampling only checks 3 points per axis and misses off-axis trees
        const nearTrunk = bot.findBlock({
          matching: (b) => {
            const bp = b?.position ?? b;
            if (!bp || !/(_log|_stem)$/.test(b?.name || "")) return false;
            return !state?.deadLogCells?.[`${Math.round(bp.x / 32)},${Math.round(bp.z / 32)}`];
          },
          maxDistance: 96,
        });
        if (nearTrunk) {
          const tp = nearTrunk.position ?? nearTrunk;
          const camped = campZones.some((c) => Math.hypot(c.x - tp.x, c.z - tp.z) < 120);
          if (!camped) {
            await executeAction(
              bot,
              { type: "goto", x: tp.x, y: tp.y, z: tp.z, range: 6, timeoutMs: 45000 },
              mcData
            ).catch(() => null);
            // unreachable trunk (cliff, water, canopy): ban its 32m cell, or
            // the next step picks the same tree — 12 loops then a false trap
            const d = bot.entity.position.distanceTo(tp);
            if (countItem(bot, CRAFTABLE_LOG) > logs) {
              return { ok: true, phase: "wood", message: "zero-gain — to visible trunk" };
            }
            // Still empty. A trunk 5m away with no path was revisited for
            // dozens of "gather logs (0)" steps. Ban the cell and trek.
            if (state) {
              (state.deadLogCells = state.deadLogCells || {})[`${Math.round(tp.x / 32)},${Math.round(tp.z / 32)}`] = Date.now();
            }
            log?.(`[wood] trunk at ${Math.round(d)}m yielded nothing — leaving`);
          }
        }
        let trek = null;
        let trekScore = -Infinity;
        const failedDirs = state.logTrekFailed || {};
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ]) {
          if ((failedDirs[`${dx},${dz}`] || 0) > Date.now() - 600000) continue;
          const tx = p.x + dx * 180;
          const tz = p.z + dz * 180;
          if (campZones.some((c) => Math.hypot(c.x - tx, c.z - tz) < 150)) continue;
          let trees = 0;
          let wet = false;
          for (const step of [10, 25, 40]) {
            const b = bot.blockAt(p.offset(dx * step, -1, dz * step));
            if (b && TREE.test(b.name)) trees += 1;
            const w = bot.blockAt(p.offset(dx * step, -1, dz * step));
            if (w && /water|kelp|ice|bubble/.test(w.name)) wet = true;
          }
          const score = trees * 3 - (wet ? 5 : 0) + Math.random();
          if (score > trekScore) {
            trekScore = score;
            trek = [dx, dz];
          }
        }
        if (!trek) {
          const dry = pickDryDir(bot, [[180, 0], [-180, 0], [0, 180], [0, -180]]) || [180, 0];
          trek = [Math.sign(dry[0] || 1), Math.sign(dry[1] || 0)];
        }
        // arm the shared committed trek — later steps keep the bearing via
        // runTrekLeg until logs are found or the legs run out
        state.trekDir = trek;
        state.trekLegs = 5;
        state.wanderDir = null;
        const msg = await runTrekLeg(bot, mcData, state, p);
        return { ok: true, phase: "wood", message: msg };
      }
      // dug logs but the drops landed somewhere unreachable — walk onto the
      // nearest dropped log/plank item and let the pickup radius grab it
      const drop = Object.values(bot.entities || {}).find((e) => {
        if (!e?.position) return false;
        // a drop far below the bot (its own death pile in a cave) is not
        // retrievable by walking — chasing it traps progression underground.
        // Floating drops get slack: they bob on the surface and are swim-to
        // retrievable well past the cave cutoff
        try {
          const wcell = bot.blockAt(e.position.floored());
          const floating = wcell && /water|kelp|seagrass|bubble/.test(wcell.name);
          if (e.position.y < bot.entity.position.y - (floating ? 20 : 8)) return false;
          const d = e.getDroppedItem?.();
          if (!d || !/log|planks|stick/.test(String(d.name || ""))) return false;
          return e.position.distanceTo(bot.entity.position) < 20;
        } catch {
          return false;
        }
      });
      if (drop) {
        const dcell = bot.blockAt(drop.position.floored());
        if (dcell && /water|kelp|seagrass|bubble/.test(dcell.name)) {
          // pathfinder won't path into water — swim steer over the drop
          await steerSwimTo(bot, drop.position.x, drop.position.z, 9000).catch(() => {});
        } else {
          await executeAction(
            bot,
            {
              type: "goto",
              x: drop.position.x,
              y: drop.position.y,
              z: drop.position.z,
              range: 1.2,
              timeoutMs: 12000,
            },
            mcData
          ).catch(() => {});
        }
      }
    }
    if (now > logs && state) logSiteRecord(bot.entity.position.floored(), bot, state);
    return {
      ok: now > logs,
      phase: "wood",
      message: now > logs ? `gather logs (${now})` : rr.message || "no logs nearby",
      milestone: now >= 3 || planks >= 4 ? "WOOD_GATHER" : undefined,
    };
  }
  if (logs >= 1 && planks < 8) {
    // convert some logs → planks but keep path short
    const pl = await ensurePlanks(bot, mcData, 12);
    if (!pl.ok && countItem(bot, (i) => i.name.includes("planks")) < 4) {
      return { ok: false, phase: "wood", message: `planks: ${pl.message}` };
    }
  } else if (woodMat < 8) {
    const rr = await punchNearbyLogs(bot, mcData, 4, state);
    return {
      ok: rr.ok,
      phase: "wood",
      message: rr.ok ? "gather more wood" : rr.message || "need more wood",
      milestone: "WOOD_GATHER",
    };
  }

  // sticks (2x2)
  if (countItem(bot, "stick") < 4) {
    if (countItem(bot, (i) => i.name.includes("planks")) < 2) {
      await ensurePlanks(bot, mcData, 4);
    }
    const st = await ensureCraft(bot, mcData, "stick", 8);
    if (!st.ok && countItem(bot, "stick") < 2) {
      return { ok: false, phase: "wood", message: `sticks: ${st.message}` };
    }
  }

  // table IN WORLD for 3x3 pickaxe
  const tableRes = await ensureTable(bot, mcData);
  const nearTable =
    tableRes.block ||
    bot.findBlock({ matching: (b) => b?.name === "crafting_table", maxDistance: 5 });
  if (!tableRes.ok || !nearTable) {
    return { ok: false, phase: "wood", message: `table: ${tableRes?.message || "not reachable"}` };
  }

  if (!hasPickaxe(bot)) {
    await ensurePlanks(bot, mcData, 3);
    if (countItem(bot, "stick") < 2) {
      const st = await ensureCraft(bot, mcData, "stick", 4);
      if (!st.ok && countItem(bot, "stick") < 2) {
        return { ok: false, phase: "wood", message: `sticks before pick: ${st.message}` };
      }
    }
    const cr = await ensureCraft(bot, mcData, "wooden_pickaxe", 1);
    if (!cr.ok) {
      return { ok: false, phase: "wood", message: `craft pick failed: ${cr.message}` };
    }
  }

  if (!hasAny(bot, ["wooden_axe", "stone_axe", "iron_axe", "diamond_axe"])) {
    await ensureCraft(bot, mcData, "wooden_axe", 1);
  }

  // a bare-handed bot loses every mob trade — a wooden sword costs 2 planks
  // + 1 stick and turns early zombie fights winnable
  if (!hasAny(bot, ["wooden_sword", "stone_sword", "iron_sword", "diamond_sword"])) {
    await ensureCraft(bot, mcData, "wooden_sword", 1);
  }

  if (!hasPickaxe(bot)) {
    return { ok: false, phase: "wood", message: "still no pickaxe after craft" };
  }

  try {
    const pick = bot.inventory.items().find((i) => i.name.includes("pickaxe"));
    if (pick) await pt(bot.equip(pick, "hand"), 8000, "equip");
  } catch {
    /* ignore */
  }

  await pullTable(bot, mcData);
  return { ok: true, phase: "wood", message: "wood tools ready", milestone: "WOOD_TOOLS" };
}

async function phaseStone(bot, mcData, state, log) {
  if (!hasPickaxe(bot)) {
    // should not be in stone phase without pick — fall back
    return { ok: false, phase: "stone", message: "stone phase without pickaxe" };
  }
  try {
    const pick = bot.inventory.items().find((i) => i.name.includes("pickaxe"));
    if (pick) await pt(bot.equip(pick, "hand"), 8000, "equip");
  } catch {
    /* ignore */
  }

  await ensureTable(bot, mcData);
  const cobble = countItem(bot, (i) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name));
  // a stone pickaxe is THE bootstrap tool — a wooden pick (~59 durability)
  // can't survive a real iron descent and strands the bot deep underground
  // with no wood to recraft. Make one the moment 3 cobble + 2 sticks exist
  // instead of waiting for the whole 8-cobble tool set.
  if (cobble >= 3 && !hasAny(bot, ["stone_pickaxe", "iron_pickaxe", "diamond_pickaxe"])) {
    if (countItem(bot, "stick") < 2) {
      await ensurePlanks(bot, mcData, 4);
      await ensureCraft(bot, mcData, "stick", 4).catch(() => null);
    }
    if (countItem(bot, "stick") >= 2) {
      const cr = await ensureCraft(bot, mcData, "stone_pickaxe", 1).catch(() => null);
      if (cr?.ok) log?.("[stone] early stone pickaxe — wooden pick retired");
    }
  }
  if (cobble < 8) {
    // Only target stone with an exposed face — buried blocks can't be dug from outside
    const stonePos = bot
      .findBlocks({
        matching: (b) => b && /^(stone|cobblestone|cobbled_deepslate|deepslate|blackstone)$/.test(b.name),
        maxDistance: 20,
        count: 10,
      })
      .filter((pos) => isExposedFace(bot, pos));
    let dug = 0;
    for (const pos of stonePos) {
      const dig = await executeAction(bot, { type: "dig", x: pos.x, y: pos.y, z: pos.z, timeoutMs: 10000 }, mcData);
      if (dig.ok) dug += 1;
      if (dug >= 4) break;
    }
    if (dug === 0) {
      await stairDown(bot, mcData, 9, log);
    }
    // pick up drops
    try {
      await executeAction(bot, { type: "wait", ms: 400 }, mcData);
    } catch {
      /* ignore */
    }
    const now = countItem(bot, (i) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name));
    return {
      ok: true,
      phase: "stone",
      message: `mine stone (${now} cobble)`,
      milestone: now > cobble ? "STONE_GATHER" : undefined,
    };
  }

  // sticks required for tools
  if (countItem(bot, "stick") < 4) {
    await ensurePlanks(bot, mcData, 4);
    await ensureCraft(bot, mcData, "stick", 8);
  }
  if (countItem(bot, "stick") < 2) {
    return { ok: false, phase: "stone", message: "need sticks for stone tools" };
  }
  const tbl = await ensureTable(bot, mcData);
  if (!tbl.ok) return { ok: false, phase: "stone", message: `table: ${tbl.message}` };

  if (!hasAny(bot, ["stone_pickaxe", "iron_pickaxe", "diamond_pickaxe"])) {
    const cr = await ensureCraft(bot, mcData, "stone_pickaxe", 1);
    if (!cr.ok) return { ok: false, phase: "stone", message: `stone pick: ${cr.message}` };
  }
  if (!hasAny(bot, ["stone_sword", "iron_sword", "diamond_sword"])) {
    await ensureCraft(bot, mcData, "stone_sword", 1);
  }
  if (!hasAny(bot, ["stone_axe", "iron_axe", "diamond_axe"])) {
    await ensureCraft(bot, mcData, "stone_axe", 1);
  }
  if (countItem(bot, "furnace") < 1) {
    await ensureCraft(bot, mcData, "furnace", 1);
  }
  if (!hasAny(bot, ["stone_pickaxe", "iron_pickaxe", "diamond_pickaxe"])) {
    return { ok: false, phase: "stone", message: "still no stone pickaxe" };
  }
  // insurance policy: a spare stone pick+sword is 5 cobble and 3 sticks at
  // the table we already stand at — stashDeposit banks the duplicates, so a
  // death respawns into "walk to the chest" instead of a fist-and-wood rerun
  const stashedPick = (() => {
    try {
      return (ledgerLoad(bot) || []).some((e) => Object.keys(e.items || {}).some((k) => /_pickaxe$/.test(k) && k !== "wooden_pickaxe"));
    } catch {
      return false;
    }
  })();
  if (state && !state.spareKitDone && !stashedPick && countItem(bot, "cobblestone") >= 10) {
    if (countItem(bot, "stick") < 3) await ensureSticks(bot, mcData, 3).catch(() => {});
    if (countItem(bot, "stick") >= 3) {
      const a = await ensureCraft(bot, mcData, "stone_pickaxe", 1).catch(() => ({ ok: false }));
      const b = await ensureCraft(bot, mcData, "stone_sword", 1).catch(() => ({ ok: false }));
      if (a.ok) state.spareKitDone = true;
      log?.(`[stash] spare kit crafted pick=${!!a.ok} sword=${!!b.ok}`);
    }
  }
  await pullTable(bot, mcData);
  return { ok: true, phase: "stone", message: "stone tools", milestone: "STONE_TOOLS" };
}

async function phaseIron(bot, mcData, state, log) {
  // Equip best pick always
  try {
    const pick =
      bot.inventory.items().find((i) => i.name === "iron_pickaxe") ||
      bot.inventory.items().find((i) => i.name === "stone_pickaxe") ||
      bot.inventory.items().find((i) => i.name.includes("pickaxe"));
    if (pick) await pt(bot.equip(pick, "hand"), 8000, "equip");
  } catch {
    /* ignore */
  }

  // iron ore needs stone+ — a broken pick underground means rebuild one
  // right here instead of strip-mining with a wooden pick forever
  if (!hasAny(bot, ["stone_pickaxe", "iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"])) {
    const st = await ensureSticks(bot, mcData, 2);
    if (!st.ok) return { ok: false, phase: "iron", message: `pick remake sticks: ${st.message}` };
    const t = await ensureTable(bot, mcData);
    if (!t.ok) return { ok: false, phase: "iron", message: `pick remake table: ${t.message}` };
    const cr = await ensureCraft(bot, mcData, "stone_pickaxe", 1);
    if (!cr.ok) return { ok: false, phase: "iron", message: `pick remake: ${cr.message}` };
    await pullTable(bot, mcData);
  }
  {
    const picks = bot.inventory.items().filter((i) => i.name === "stone_pickaxe" || i.name === "iron_pickaxe");
    const worn = picks.length > 0 && picks.every((i) => (i.durabilityUsed ?? 0) > 90);
    if (worn && countItem(bot, "cobblestone") >= 3 && countItem(bot, "stick") >= 2) {
      const spare = await ensureCraft(bot, mcData, "stone_pickaxe", 1).catch(() => null);
      if (spare?.ok) log?.("[iron] spare stone pick before the worn one breaks");
    }
  }

  const ingots = countItem(bot, "iron_ingot");
  const raw = countItem(bot, "raw_iron") + countItem(bot, "iron_ore") + countItem(bot, "deepslate_iron_ore");

  // Smelt in batches, not a hold-out for a full kit: the old `raw < 8` gate
  // meant the phase kept mining until EIGHT raw iron sat in the pack at once —
  // on a death-heavy seed the stash trims iron to 4 and resets empty anyway,
  // so the smelt branch below never once ran across the whole marathon and no
  // iron tool was ever made. ≥4 raw covers shield(1)+pick(3) — the unlock that
  // opens diamond. ingots<3 keeps it mining only until it can afford the pick,
  // never for an extra ingot it already holds.
  if (ingots < 3 && raw < 4) {
    // exposed-ore edge: a remembered ore block sitting at surface height is
    // free iron on a cliff face (mountain/stony seeds expose veins at y>50) —
    // walk to it and let the tight-collect mine it, instead of descending
    // blind into barren stone. Sites that stay out of reach get marked tried
    // so one unreachable cliff doesn't loop the whole phase.
    const surfY = Math.floor(bot.entity.position.y);
    if (surfY > 16) {
      const os = state ? nearestSite(bot, state, "ore", 56) : null;
      const oreTried = state && (state.oreTried = state.oreTried || new Set());
      if (os && os.y >= 50 && oreTried && !oreTried.has(`${os.x},${os.z}`)) {
        let d = Math.hypot(os.x - bot.entity.position.x, os.z - bot.entity.position.z);
        if (d > 12) {
          const d0 = d;
          await executeAction(
            bot,
            { type: "goto", x: os.x, y: os.y, z: os.z, range: 4, timeoutMs: 18000 },
            mcData
          ).catch(() => {});
          d = Math.hypot(os.x - bot.entity.position.x, os.z - bot.entity.position.z);
          if (d >= d0 - 2) {
            oreTried.add(`${os.x},${os.z}`);
            d = 1e9;
          } else if (d > 12) {
            return { ok: true, phase: "iron", message: `route to surface ore (${Math.round(d)}m)` };
          }
        }
        if (d <= 12) {
          // near the site — actually mine the exposed iron ore (the old code
          // returned "mining" without ever digging, so the step looped forever)
          const oreBlk = bot.findBlock({
            matching: (b) => b != null && /^(iron_ore|deepslate_iron_ore)$/.test(b.name),
            maxDistance: 22,
          });
          if (!oreBlk) {
            oreTried.add(`${os.x},${os.z}`);
          } else {
            const r = await executeAction(
              bot,
              { type: "collect", block: oreBlk.name, count: 6, maxDistance: 22, timeoutMs: 20000 },
              mcData
            ).catch(() => null);
            if (r && r.ok) return { ok: true, phase: "iron", message: "mined exposed iron" };
            oreTried.add(`${os.x},${os.z}`);
          }
        }
      }
    }
    // get to iron depth first — surface collect wanders into open caves and
    // that's been the death loop all night
    const y = Math.floor(bot.entity.position.y);
    if (y > 16) {
      // never descend hungry: nothing edible spawns underground — eat/hunt at
      // the surface while there is still sky, or the whole mine runs at 0.5hp
      if (bot.food != null && bot.food < 10) {
        const fed = await ensureFed(bot, mcData, log, state);
        if (fed.ate) return { ok: true, phase: "iron", message: "pre-descend food" };
      }
      // never descend on an empty pack either: the meter refills above ground
      // but the ~10min strip mine drains it with nothing edible below — bank
      // ~32 meals while prey/village hay still render, or the mine ends in the
      // starving-staircase loop at 0.5hp. Cooked meat stretches each unit
      // ~2.5x — stockFood fires the furnace once the hunt has a batch.
      const foodStock = stockFoodCount(bot);
      const sky = bot.blockAt(bot.entity.position.floored().offset(0, 1, 0))?.skyLight ?? 0;
      // y>16 is not the surface: a flooded cave at y=26 was treated as one.
      // y>=63 under leaves still reports a dark head block, and the climb
      // then no-ops forever ("climb for sky y=79" x30).
      if (sky < 8 && y < 63 && (state._skyFails || 0) < 2) {
        const y0 = bot.entity.position.y;
        await stairwayUp(bot, mcData, 12, log).catch(() => {});
        const y1 = bot.entity?.position.y ?? y0;
        if (y1 > y0 + 1) {
          state._skyFails = 0;
          return { ok: true, phase: "iron", message: `climb for sky y=${Math.floor(y1)}` };
        }
        // A no-op climb at y=58 repeated forever. Two misses and we mine here.
        state._skyFails = (state._skyFails || 0) + 1;
        log?.(`[iron] sky climb stalled at y=${Math.floor(y1)} (${state._skyFails})`);
      }
      // Half a heart plus a 32-meal hunt is the 100s crash: ensureFed already
      // chased a chicken, then stockFood chased another, and findBlock(72)
      // blocked the watchdog. While starving, only walk. The bank waits.
      const starvingNow = (bot.food ?? 20) <= 4 || (bot.health ?? 20) <= 6;
      if (starvingNow && foodStock < 8) {
        // Do not open the staircase at half a heart. Walk one bearing so the
        // next eat-first can see a chicken that wasn't loaded yet.
        const stalls = state ? (state.stockStall = (state.stockStall || 0) + 1) : 1;
        if (stalls <= 4) {
          const pp = bot.entity.position.floored();
          const brg = [[24, 0], [-24, 0], [0, 24], [0, -24]][(stalls - 1) % 4];
          await executeAction(
            bot,
            { type: "goto", x: pp.x + brg[0], y: pp.y, z: pp.z + brg[1], range: 6, timeoutMs: 12000 },
            mcData
          ).catch(() => {});
        }
        return { ok: true, phase: "iron", message: `pre-descend roam food=${bot.food}` };
      }
      if (foodStock < 32 && !starvingNow) {
        const sf = await stockFood(bot, mcData, state, log, 32);
        if (sf.stocked > foodStock) {
          if (state) state.stockStall = 0;
          return { ok: true, phase: "iron", message: `pre-descend food stock (${sf.stocked})` };
        }
        // zero gain this round — the surface around here is empty, but the
        // 32-kit is required before the trip down (a starving strip mine is
        // how the last runs died). Roam a fresh bearing and hunt again next
        // step instead of falling through to the descent; after several
        // dead rounds the biome is genuinely empty and it goes down with
        // what it has rather than freeze here forever.
        const stalls = state ? (state.stockStall = (state.stockStall || 0) + 1) : 1;
        if (stalls < 3) {
          const pp = bot.entity.position.floored();
          const brg = [
            [40, 0],
            [-40, 0],
            [0, 40],
            [0, -40],
            [28, 28],
          ][stalls % 5];
          await executeAction(
            bot,
            { type: "goto", x: pp.x + brg[0], y: pp.y, z: pp.z + brg[1], range: 4, timeoutMs: 20000 },
            mcData
          ).catch(() => {});
          return { ok: true, phase: "iron", message: `pre-descend food hunt (${sf.stocked}/32)` };
        }
      }
      // never descend wood-poor: at y≤16 there are no trees — sticks for iron
      // tools and table/table-fuel must come down with us
      const woodStock =
        countItem(bot, CRAFTABLE_LOG) + countItem(bot, (i) => i.name.endsWith("_planks"));
      if (woodStock < 8) {
        // underground there are no logs — every gather path below resolves
        // ok:true while reaching nothing, and that loop ran to a hard-trap
        // kill at 496,43,-76. Climb to skylight first; next pass gathers.
        const headSky =
          bot.blockAt(bot.entity.position.floored().offset(0, 2, 0))?.skyLight ?? 15;
        if (headSky < 4) {
          const sh = await shaftUp(bot, mcData, 56, log).catch(() => ({ ok: false }));
          if (sh.ok || (bot.blockAt(bot.entity.position.floored().offset(0, 2, 0))?.skyLight ?? 0) >= 15)
            return { ok: true, phase: "iron", message: "climbed out for wood" };
          // shaft blocked overhead — keep walking sideways; do not arm the
          // gather loop where nothing can ever be reached
          const p0 = bot.entity.position.floored();
          await executeAction(
            bot,
            { type: "goto", x: p0.x + 9, y: p0.y, z: p0.z + 9, range: 3, timeoutMs: 9000 },
            mcData
          ).catch(() => {});
          return { ok: true, phase: "iron", message: "shifting for a clear column" };
        }
        const w = await punchNearbyLogs(bot, mcData, 10, state);
        if (!w.ok) {
          const t = bot.findBlock({ matching: (b) => b && WOOD_SRC.test(b.name), maxDistance: 48 });
          if (t) {
            await executeAction(
              bot,
              { type: "goto", x: t.position.x, y: t.position.y, z: t.position.z, range: 6, timeoutMs: 15000 },
              mcData
            ).catch(() => {});
          } else {
            // no tree in reach — walk to a remembered log site instead of
            // no-oping here forever (the ok:true loop was the stuck=∞ bug)
            const pp = bot.entity.position.floored();
            const dead = state?.deadLogCells || {};
            const site = (state?.logSites || [])
              .map((s) => ({ s, d: Math.hypot(s.x - pp.x, s.z - pp.z) }))
              .filter((e) => e.d > 24 && e.d < 400 && !dead[`${Math.round(e.s.x / 32)},${Math.round(e.s.z / 32)}`])
              .sort((a, b) => a.d - b.d)[0]?.s;
            if (site) {
              const moved = await executeAction(
                bot,
                { type: "goto", x: site.x, y: site.y, z: site.z, range: 6, timeoutMs: 60000 },
                mcData
              ).then(() => true).catch(() => false);
              // an unreachable remembered site used to return ok:true each
              // ~2s — the "pre-descend wood (N)" stuck loop. Track fails and
              // demote the site so the next iteration walks the next one;
              // after 3 failed sites, fall through to the forest trek below.
              if (!moved && state) {
                state.siteGotoFails = state.siteGotoFails || new Map();
                const k = `${Math.round(site.x / 32)},${Math.round(site.z / 32)}`;
                state.siteGotoFails.set(k, (state.siteGotoFails.get(k) || 0) + 1);
                (state.deadLogCells = state.deadLogCells || {})[k] = true;
              }
            } else {
              // no site and nothing in scan: trek out of the basin — the same
              // deforested-band problem the wood-phase trek solves
              const tr = bot.findBlock({
                matching: (b) => b && WOOD_SRC.test(b.name || ""),
                maxDistance: 96,
              });
              const pp2 = bot.entity.position.floored();
              if (tr) {
                await executeAction(
                  bot,
                  { type: "goto", x: tr.position.x, y: tr.position.y, z: tr.position.z, range: 6, timeoutMs: 45000 },
                  mcData
                ).catch(() => null);
              } else {
                const tdir = pickDryDir(bot, [[180, 0], [-180, 0], [0, 180], [0, -180], [128, 128], [-128, -128]]);
                await executeAction(
                  bot,
                  { type: "goto", x: pp2.x + tdir[0], y: pp2.y, z: pp2.z + tdir[1], range: 6, timeoutMs: 45000 },
                  mcData
                ).catch(() => null);
              }
              return { ok: true, phase: "iron", message: `trek for wood (stock=${woodStock})` };
            }
          }
        }
        return { ok: true, phase: "iron", message: `pre-descend wood (${woodStock})` };
      }
      // mountains are iron-rich ABOVE ground in 1.18+: exposed ore on cliff
      // faces beats a staircase through a mob cave — grab any visible iron
      // ore first (exposed check = has an air-adjacent face, i.e. cliff wall)
      const surfaceOre = bot.findBlock({
        matching: (b) => {
          if (!b) return false;
          const blk = b.position ? b : bot.blockAt(b);
          return blk && /iron_ore/.test(blk.name) && isExposedFace(bot, blk.position);
        },
        maxDistance: 24,
      });
      if (surfaceOre) {
        const got = await executeAction(
          bot,
          { type: "collect", block: "iron_ore", count: 6, maxDistance: 24, timeoutMs: 25000 },
          mcData
        );
        if (got.ok) return { ok: true, phase: "iron", message: `surface iron @y=${y}` };
      }
      if (state.floodZone) {
        const p = bot.entity.position.floored();
        if (Math.hypot(p.x - state.floodZone.x, p.z - state.floodZone.z) < state.floodZone.r) {
          // don't dig a staircase in a drowned basin — every column probed
          // here flooded. March to the zone edge first
          const dirs = [
            [80, 0],
            [-80, 0],
            [0, 80],
            [0, -80],
          ];
          const away = dirs
            .map(([dx, dz]) => [
              dx,
              dz,
              Math.hypot(p.x + dx - state.floodZone.x, p.z + dz - state.floodZone.z),
            ])
            .sort((a, b) => b[2] - a[2])[0];
          await executeAction(
            bot,
            { type: "goto", x: p.x + away[0], y: p.y, z: p.z + away[1], range: 4, timeoutMs: 15000 },
            mcData
          ).catch(() => {});
          return { ok: true, phase: "iron", message: "exiting flood basin" };
        }
      }
      const d = await stairDown(bot, mcData, 8, log);
      if (d.digs > 0) state.mobRelocates = 0;
      if (d.fluid) {
        // staircase drowned in a water/lava region even with digs>0 — count it
        // as a fluid strike so relocation escalates 14m → 48m. The iron death
        // at (-205,60,-147) was digs>0 'progress' through a swamp until a
        // drowned arrived
        state.fluidStrikes = (state.fluidStrikes || 0) + 1;
        const hop = state.fluidStrikes >= 3 ? 48 : 14;
        const p = bot.entity.position.floored();
        let dirs = [[hop, 0], [-hop, 0], [0, hop], [0, -hop]];
        // keep relocates out of a marked flood basin — it drowns every
        // column probed into it
        if (state.floodZone) {
          const out = dirs.filter(
            ([dx, dz]) =>
              Math.hypot(p.x + dx - state.floodZone.x, p.z + dz - state.floodZone.z) >=
              state.floodZone.r
          );
          if (out.length) dirs = out;
        }
        const [wx, wz] = dirs[Math.floor(Math.random() * dirs.length)];
        await executeAction(
          bot,
          { type: "goto", x: p.x + wx, y: p.y, z: p.z + wz, range: 3, timeoutMs: 12000 },
          mcData
        ).catch(() => {});
        return { ok: true, phase: "iron", message: `descend fluid — relocating ${wx},${wz} @y=${Math.floor(p.y)}` };
      }
      if (d.digs === 0) {
        // every direction may be mob-blocked — end the step so the combat
        // reflex clears the doorway before we try to dig through again
        const doorBlock = findHostile(bot, 10);
        if (doorBlock) {
          // a camper in melee reach — kill it instead of waiting on the
          // ~6m combat reflex; mobs inside the breached cave never wander
          // off the dig site on their own. A creeper in that swing is the
          // blast that ended the geared iron run at 10hp. Back off instead.
          const near = findHostile(bot, 4);
          const bomb = near && /creeper/.test(String(near.name || ""));
          if (bomb || (bot.health ?? 20) < 14) {
            const foe = near || doorBlock;
            const p = bot.entity.position;
            const vx = p.x - foe.position.x;
            const vz = p.z - foe.position.z;
            const n = Math.hypot(vx, vz) || 1;
            await executeAction(
              bot,
              {
                type: "goto",
                x: p.x + (vx / n) * 14,
                y: p.y,
                z: p.z + (vz / n) * 14,
                range: 3,
                timeoutMs: 8000,
              },
              mcData
            ).catch(() => {});
            return {
              ok: true,
              phase: "iron",
              message: bomb
                ? "creeper on the stair — backed off"
                : `hurt (${Math.round(bot.health)}hp) — left the mobs`,
            };
          }
          if (near) {
            try {
              const wpn = bot.inventory.items().find((i) => /sword|_axe/.test(i.name));
              if (wpn && !/sword|_axe/.test(bot.heldItem?.name || "")) {
                await pt(bot.equip(wpn, "hand"), 4000, "eq");
              }
              await pt(bot.attack(near), 6000, "attack");
            } catch {
              /* keep digging attempts going */
            }
          }
          state.mobDoorBlocks = (state.mobDoorBlocks || 0) + 1;
          if (state.mobDoorBlocks >= 4) {
            // every direction blocked for several steps means the stairway
            // opened into a mobbed cave — hop ~20m away from the hostile
            // centroid and restart the staircase there. Digging deeper here
            // (digStaircaseDown) just descends into the cluster.
            state.mobDoorBlocks = 0;
            const p = bot.entity.position;
            state.mobRelocates = (state.mobRelocates || 0) + 1;
            if (state.mobRelocates >= 3) {
              // every 20m hop lands back inside the same mob field — the whole
              // cave system is a spawn factory. Bail straight up to daylight
              // and let a fresh descent site start somewhere disconnected;
              // shaftUp now tunnels out from under water/gravel caps.
              state.mobRelocates = 0;
              const sh = await shaftUp(bot, mcData, 64, log);
              if (sh.ok || bot.entity.position.y > p.y + 20) {
                return {
                  ok: true,
                  phase: "iron",
                  message: `descend mob-field — bailed to surface @y=${Math.floor(bot.entity.position.y)}`,
                };
              }
            }
            const mobList = Object.values(bot.entities || {}).filter(
              (e) =>
                e?.position &&
                e !== bot.entity &&
                e.position.distanceTo(p) < 14 &&
                ((e.kind === "Hostile mobs" && e.name !== "enderman") ||
                  /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(
                    String(e.name || e.displayName || "").toLowerCase()
                  ))
            );
            if (mobList.length) {
              const cx = mobList.reduce((s, e) => s + e.position.x, 0) / mobList.length;
              const cz = mobList.reduce((s, e) => s + e.position.z, 0) / mobList.length;
              const vx = p.x - cx;
              const vz = p.z - cz;
              const [wx, wz] =
                Math.abs(vx) >= Math.abs(vz) ? [Math.sign(vx) || 1, 0] : [0, Math.sign(vz) || 1];
              await executeAction(
                bot,
                { type: "goto", x: p.x + wx * 20, y: p.y, z: p.z + wz * 20, range: 3, timeoutMs: 15000 },
                mcData
              ).catch(() => {});
              return {
                ok: true,
                phase: "iron",
                message: `descend mobbed — relocating ${wx * 20},${wz * 20} @y=${Math.floor(p.y)}`,
              };
            }
          }
          return { ok: true, phase: "iron", message: `descend door-blocked y=${y}` };
        }
        // cave floor — nothing to staircase into; drop straight down instead
        const s = await digStaircaseDown(bot, mcData, 14, 8);
        if (s.digs === 0) {
          // lava/water blocking every direction — walk somewhere else and retry.
          // Repeated strikes mean a flooded/lava cavern, not a pocket: hop 14m
          // at first, then jump ~48m to leave the whole region behind
          state.fluidStrikes = (state.fluidStrikes || 0) + 1;
          const hop = state.fluidStrikes >= 3 ? 48 : 14;
          const p = bot.entity.position.floored();
          const dirs = [[hop, 0], [-hop, 0], [0, hop], [0, -hop]];
          const [wx, wz] = dirs[Math.floor(Math.random() * dirs.length)];
          await executeAction(
            bot,
            { type: "goto", x: p.x + wx, y: p.y, z: p.z + wz, range: 3, timeoutMs: 12000 },
            mcData
          ).catch(() => {});
          return { ok: true, phase: "iron", message: `descend stuck y=${y} ${s.message || ""} — relocating` };
        }
        state.fluidStrikes = 0;
        return { ok: true, phase: "iron", message: `descend y=${y}→${s.y}` };
      }
      // landings can drop into open caves full of mobs — end the step so the
      // combat reflex gets a clean turn before we dig deeper
      const danger = findHostile(bot, 8);
      if (danger) return { ok: true, phase: "iron", message: `descend pause (mob @${y})` };
      return { ok: true, phase: "iron", message: `descend y=${y}` };
    }
    // wood-starved underground: sticks/table-fuel need planks — climb back up
    // the staircase we dug (pathfinder walks it like a corridor) to re-gear
    const woodStock =
      countItem(bot, CRAFTABLE_LOG) + countItem(bot, (i) => i.name.endsWith("_planks"));
    if (woodStock < 4) {
      const p0 = bot.entity.position.floored();
      const up = await executeAction(
        bot,
        { type: "goto", x: p0.x, y: p0.y + 24, z: p0.z, range: 4, timeoutMs: 25000 },
        mcData
      ).catch((e) => ({ ok: false, message: e?.message || String(e) }));
      if (Math.floor(bot.entity.position.y) > 16) {
        return { ok: true, phase: "iron", message: "ascend for wood" };
      }
      // stair unreachable (sealed/mobbed) — keep strip-mining: coal still
      // works as furnace fuel, it just can't make sticks
    }
    // quick surface-adjacent grab: tight collect only if ore is right there
    const before = raw;
    const close = await executeAction(
      bot,
      { type: "collect", block: "iron_ore", count: 6, maxDistance: 10, timeoutMs: 20000 },
      mcData
    );
    // the walk to iron usually passes a coal vein — it's fuel AND torch
    // stock; grab up to 2 cells on the way through (needs a pickaxe, which
    // the iron phase already carries)
    await snagCoal(bot, mcData, 2, 12).catch(() => 0);
    let gained = countItem(bot, "raw_iron") + countItem(bot, "iron_ore") + countItem(bot, "deepslate_iron_ore") - before;
    if (!close.ok || gained <= 0) {
      // strip-mine: tunnel through stone at depth, ore shows in the walls —
      // no open-cave exposure
      const { mined, oreHits } = await stripMine(bot, mcData, 22, log);
      gained = countItem(bot, "raw_iron") + countItem(bot, "iron_ore") + countItem(bot, "deepslate_iron_ore") - before;
      // a dry stretch keeps tunneling through plain stone forever — after 4
      // oreless strips shift ~24m sideways into a fresh vein field; iron is
      // vein-clustered so the same tunnel can stay barren for whole days
      if (state) {
        if (oreHits === 0 && gained === 0) state.stripDry = (state.stripDry || 0) + 1;
        else state.stripDry = 0;
        if (state.stripDry >= 4) {
          state.stripDry = 0;
          const p0 = bot.entity.position.floored();
          const dirs = [[24, 0], [-24, 0], [0, 24], [0, -24]];
          const [rx, rz] = dirs[Math.floor(Math.random() * dirs.length)];
          await executeAction(
            bot,
            { type: "goto", x: p0.x + rx, y: p0.y, z: p0.z + rz, range: 3, timeoutMs: 15000 },
            mcData
          ).catch(() => {});
          return { ok: true, phase: "iron", message: `strip dry — relocating ${rx},${rz} @y=${p0.y}` };
        }
      }
      return {
        ok: gained > 0 || mined > 4,
        phase: "iron",
        message: `strip y=${Math.floor(bot.entity.position.y)} mined=${mined} iron+${gained}`,
        milestone: gained > 0 ? "IRON_ORE" : undefined,
      };
    }
    return { ok: gained > 0 || close.ok, phase: "iron", message: `mine iron (+${gained})`, milestone: gained > 0 ? "IRON_ORE" : undefined };
  }

  // Craft/place furnace before smelt
  if (ingots < 8 && raw > 0) {
    await ensureTable(bot, mcData);
    if (countItem(bot, "furnace") < 1 && !bot.findBlock({ matching: (b) => b?.name === "furnace", maxDistance: 12 })) {
      if (countItem(bot, (i) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name)) >= 8) {
        await ensureCraft(bot, mcData, "furnace", 1);
      }
    }
    if (!bot.findBlock({ matching: (b) => b?.name === "furnace", maxDistance: 12 }) && countItem(bot, "furnace") > 0) {
      // place on solid support like table
      const feet = bot.entity.position.floored();
      const under = bot.blockAt(feet.offset(0, -1, 0));
      if (under) {
        const t = under.position.offset(1, 1, 0);
        await executeAction(bot, { type: "place", item: "furnace", x: t.x, y: t.y, z: t.z, face: "top" }, mcData);
      }
      if (!bot.findBlock({ matching: (b) => b?.name === "furnace", maxDistance: 8 })) {
        await executeAction(bot, { type: "place", item: "furnace" }, mcData);
      }
      // in a 1-wide tunnel every adjacent cell is solid rock — carve a
      // feet-level niche, then place the furnace into it
      if (!bot.findBlock({ matching: (b) => b?.name === "furnace", maxDistance: 8 })) {
        const feet2 = bot.entity.position.floored();
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const cell = bot.blockAt(feet2.offset(dx, 0, dz));
          const floor = bot.blockAt(feet2.offset(dx, -1, dz));
          if (
            cell &&
            !["air", "cave_air", "void_air"].includes(cell.name) &&
            diggableBlock(bot, cell) &&
            floor &&
            !["air", "cave_air", "void_air"].includes(floor.name)
          ) {
            await executeAction(bot, { type: "dig", x: cell.position.x, y: cell.position.y, z: cell.position.z }, mcData).catch(() => {});
            const now = bot.blockAt(feet2.offset(dx, 0, dz));
            if (now && ["air", "cave_air", "void_air"].includes(now.name)) {
              await executeAction(
                bot,
                { type: "place", item: "furnace", x: now.position.x, y: now.position.y, z: now.position.z, face: "top" },
                mcData
              ).catch(() => {});
              break;
            }
          }
        }
      }
    }

    // Fuel: pick the inventory stack with the most total burn energy and size
    // the batch to what that ONE stack can smelt — smeltItems only inserts a
    // single fuel stack, so a batch bigger than its capacity can never start.
    // Logs convert to planks first (1 log -> 4 planks at the same 1.5 rate).
    const capOf = (n) =>
      /lava_bucket$/.test(n) ? 100
      : /coal_block$/.test(n) ? 80
      : /^(coal|charcoal)$/.test(n) ? 8
      : /(_log|_wood|_planks)$/.test(n) ? 1.5
      : /stick$/.test(n) ? 0.5
      : 0;
    const bestFuel = () =>
      bot.inventory
        .items()
        .map((i) => ({ name: i.name, count: i.count, cap: capOf(i.name) }))
        .filter((x) => x.cap > 0)
        .sort((a, b) => b.cap * b.count - a.cap * a.count)[0] || null;
    let bf = bestFuel();
    if ((!bf || bf.cap * bf.count < 1) && countItem(bot, (i) => /(_log|_wood)$/.test(i.name)) > 0) {
      await ensurePlanks(bot, mcData, 8);
      bf = bestFuel();
    }
    if (!bf || bf.cap * bf.count < 1) {
      const coal = bot.findBlock({ matching: (b) => /^(coal_ore|deepslate_coal_ore)$/.test(b?.name || ""), maxDistance: 40 });
      if (coal) {
        const dg = await executeAction(
          bot,
          { type: "dig", x: coal.position.x, y: coal.position.y, z: coal.position.z, timeoutMs: 15000 },
          mcData
        ).catch(() => ({ ok: false }));
        return { ok: dg.ok, phase: "iron", message: `fuel run: coal ore ${dg.ok ? "dug" : "unreachable"}` };
      }
      const went = await gotoLogSite(bot, mcData, state, bot.entity.position.floored());
      if (went.ok) return { ok: true, phase: "iron", message: "fuel run: to log site" };
      return { ok: false, phase: "iron", message: "no fuel for smelt and no coal/log site known" };
    }
    const fuel = bf.name;
    const need = Math.min(8 - ingots, raw, 8, Math.max(1, Math.floor(bf.cap * bf.count)));
    const sm = await executeAction(
      bot,
      { type: "smelt", input: "raw_iron", output: "iron_ingot", fuel, count: need },
      mcData
    );
    if (!sm.ok) return { ok: false, phase: "iron", message: `smelt: ${sm.message}` };
    if (countItem(bot, "iron_ingot") < 3) {
      await executeAction(
        bot,
        { type: "smelt", input: "iron_ore", output: "iron_ingot", fuel, count: Math.min(5, raw) },
        mcData
      );
    }
    return {
      ok: true,
      phase: "iron",
      message: `smelt iron (ingots=${countItem(bot, "iron_ingot")})`,
      milestone: countItem(bot, "iron_ingot") > ingots ? "IRON_SMELT" : undefined,
    };
  }

  // Shield FIRST — one ingot + planks is the single biggest survivability
  // buy this run can make: raised, it zeroes every frontal arrow and melee
  // swing, and nearly every killer mob on this run attacks from the front.
  // The pickaxe can wait on the next ingots; the body can't wait on the
  // shield — every ingot spent on tools before the shield is an exposure
  // window where a skeleton or zombie ends the cycle.
  if (ingots >= 1 && !hasAny(bot, ["shield"])) {
    await ensureTable(bot, mcData);
    if (countItem(bot, (i) => /_planks$/.test(i.name)) < 6) {
      await ensurePlanks(bot, mcData, 6).catch(() => {});
    }
    const cr = await ensureCraft(bot, mcData, "shield", 1);
    if (cr.ok) {
      try {
        const sh = bot.inventory.items().find((i) => i.name === "shield");
        if (sh) await pt(bot.equip(sh, "off-hand"), 8000, "equip shield");
      } catch {
        /* off-hand lands next tick */
      }
      return { ok: true, phase: "iron", message: "shield up" };
    }
  }

  if (ingots < 3) {
    // smelt gate above should have caught this — surface it instead of
    // spinning on an uncraftable pick every step
    return { ok: false, phase: "iron", message: `need ingots for tools (${ingots}/3)` };
  }

  // Craft iron tools — pick first (gate to diamond phase)
  await ensureTable(bot, mcData);
  if (!hasAny(bot, ["iron_pickaxe", "diamond_pickaxe"])) {
    if (countItem(bot, "stick") < 2) await ensureCraft(bot, mcData, "stick", 4);
    const cr = await ensureCraft(bot, mcData, "iron_pickaxe", 1);
    if (!cr.ok) return { ok: false, phase: "iron", message: `iron pick: ${cr.message}` };
  }
  if (!hasAny(bot, ["iron_sword", "diamond_sword"])) {
    await ensureCraft(bot, mcData, "iron_sword", 1);
  }
  if (!hasAny(bot, ["shield"])) {
    await ensureCraft(bot, mcData, "shield", 1);
  }
  await craftSpareArmor(bot, mcData, 0);
  try {
    const pick = bot.inventory.items().find((i) => i.name === "iron_pickaxe");
    if (pick) await pt(bot.equip(pick, "hand"), 8000, "equip");
    await equipBestWeapon(bot);
  } catch {
    /* ignore */
  }
  if (!hasAny(bot, ["iron_pickaxe", "diamond_pickaxe"])) {
    return { ok: false, phase: "iron", message: "still no iron pickaxe" };
  }
  return { ok: true, phase: "iron", message: "iron gear", milestone: "IRON_GEAR" };
}

/** Dig straight down a few blocks toward targetY (1.21 diamonds ~ y=-59). */
async function digStaircaseDown(bot, mcData, targetY, maxDigs = 8) {
  let digs = 0;
  const startY = Math.floor(bot.entity.position.y);
  while (Math.floor(bot.entity.position.y) > targetY + 1 && digs < maxDigs) {
    const feet = bot.entity.position.floored();
    // the shaft killer: a hostile walks up the open stair or pokes through a
    // fresh opening while the digger is locked facing the floor — bail on
    // proximity and let the combat reflex / flee logic own the fight
    const foe = Object.values(bot.entities || {}).find((e) => {
      if (!e?.position || e === bot.entity) return false;
      const n = String(e.name || e.displayName || "").toLowerCase();
      if (
        !(e.kind === "Hostile mobs" && e.name !== "enderman" ||
          /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex|silverfish|cave_spider/.test(n))
      )
        return false;
      return e.position.distanceTo(bot.entity.position) < 8;
    });
    if (foe) {
      return { ok: true, message: `mob ${foe.name} nearby`, digs, y: feet.y };
    }
    // dig ONLY the floor cell directly under us: a gap of air between feet
    // and the next solid is a cave — digging into it drops us onto a mob
    // ledge (the y=59→58 death loop). Stop above caves and let the caller
    // relocate instead of falling in.
    let blk = null;
    const gap = bot.blockAt(feet.offset(0, -1, 0));
    const under = bot.blockAt(feet.offset(0, -2, 0));
    if (gap && (gap.name === "air" || gap.name === "cave_air" || gap.name === "void_air") && !under) {
      return { ok: true, message: "cave below — stopping", digs, y: feet.y };
    }
    for (let dy = 1; dy <= 4; dy++) {
      const cand = bot.blockAt(feet.offset(0, -dy, 0));
      if (!cand || cand.name === "air" || cand.name === "cave_air" || cand.name === "void_air") continue;
      if (cand.name === "bedrock") return { ok: false, message: "bedrock", digs, y: feet.y };
      if (cand.name === "lava") return { ok: false, message: "lava below", digs, y: feet.y };
      if (cand.name === "water") {
        // plug water pockets instead of relocating: place a solid into each
        // water cell bottom-up — every plug displaces one cell and becomes
        // the reference face for the one above it
        let floor = null;
        for (let sy = dy + 1; sy <= dy + 4; sy++) {
          const below = bot.blockAt(feet.offset(0, -sy, 0));
          if (!below || /^(air|cave_air|void_air)$/.test(below.name)) continue;
          if (below.name === "lava" || below.name === "bedrock") {
            return { ok: false, message: `${below.name} below`, digs, y: feet.y };
          }
          if (below.name === "water") continue;
          floor = sy;
          break;
        }
        if (floor == null) return { ok: false, message: "water column too deep", digs, y: feet.y };
        let plugged = 0;
        for (let wy = floor - 1; wy >= dy; wy--) {
          const wcell = bot.blockAt(feet.offset(0, -wy, 0));
          if (!wcell || wcell.name !== "water") continue;
          const solid = bot.inventory
            .items()
            .find(
              (i) =>
                mcData.blocksByName[i.name]?.boundingBox === "block" &&
                !/pickaxe|sword|_axe|shovel|_hoe|bucket|torch|sign|bed|chest|crafting|furnace|boat|ladder|door|slab|stairs|fence|wall|glass|pane|leaf|leaves|wool|carpet/.test(
                  i.name
                )
            );
          const refCell = bot.blockAt(feet.offset(0, -(wy + 1), 0));
          if (!solid || !refCell || refCell.name === "water" || /air/.test(refCell.name)) break;
          try {
            if (bot.heldItem?.name !== solid.name) await pt(bot.equip(solid, "hand"), 6000, "equip");
            await pt(bot.placeBlock(refCell, new Vec3(0, 1, 0)), 7000, "plug");
            plugged++;
            digs++;
            await sleep(250);
          } catch {
            break;
          }
        }
        if (plugged === 0) return { ok: false, message: "water below (unpluggable)", digs, y: feet.y };
        continue;
      }
      blk = cand;
      break;
    }
    if (!blk) break;
    const dig = await executeAction(
      bot,
      { type: "dig", x: blk.position.x, y: blk.position.y, z: blk.position.z, timeoutMs: 12000 },
      mcData
    );
    if (!dig.ok) return { ok: false, message: dig.message, digs, y: Math.floor(bot.entity.position.y) };
    digs += 1;
    // the descent shaft is also the coal route and a spawn corridor: grab a
    // vein when one shows in the fresh wall and drop a torch every few
    // steps so the stair never spawns a follower up behind us
    if (digs % 3 === 0) {
      await snagCoal(bot, mcData, 1, 10).catch(() => 0);
      await ensureTorches(bot, mcData, 6).catch(() => {});
      const f2 = bot.entity.position.floored();
      const head2 = bot.blockAt(f2.offset(0, 1, 0));
      if (head2 && head2.name === "air" && (head2.light ?? 0) < 8 && (head2.skyLight ?? 0) < 8) {
        let lit2 = false;
        for (const [wx, wz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const wallB = bot.blockAt(f2.offset(wx, 1, wz));
          if (wallB && !/air|water|lava/.test(wallB.name)) {
            const face = wx === 1 ? "west" : wx === -1 ? "east" : wz === 1 ? "north" : "south";
            const tp2 = await executeAction(
              bot,
              { type: "place", item: "torch", x: f2.x, y: f2.y + 1, z: f2.z, face, timeoutMs: 5000 },
              mcData
            ).catch(() => ({ ok: false }));
            if (tp2.ok) {
              lit2 = true;
              break;
            }
          }
        }
        if (!lit2) {
          await executeAction(
            bot,
            { type: "place", item: "torch", x: f2.x, y: f2.y, z: f2.z, face: "top", timeoutMs: 5000 },
            mcData
          ).catch(() => {});
        }
      }
    }
    await sleep(400);
  }
  return { ok: true, digs, y: Math.floor(bot.entity.position.y), from: startY };
}

// Staircase up through rock: for each step, clear the 3 cells above a
// notch in direction d (step floor at y, body at y+1, headroom y+2..3),
// place a floor if the step cell is hollow, then walk onto it. Rotates
// direction when a step is undiggable (lava/bedrock). Returns when sky
// appears or steps run out — the only way out of a sealed dead-end cave,
// where the pathfinder has no route.
// Vertical escape shaft: when stairwayUp can't route (sealed pocket where
// every stair target is beyond dig reach), mine straight up a 1x1 column —
// every dig is an adjacent cell so no pathfinding is needed. Scans 5 cells
// overhead for lava/water/gravel/sand BEFORE each dig (one drop is death at
// 1hp); a blocked column shifts the shaft one cell sideways instead.
async function shaftUp(bot, mcData, maxRise = 56, log = null) {
  const isAir = (b) => !b || /^(air|cave_air|void_air)$/.test(b.name);
  const hazard = (b) => b && /lava|water|bubble|gravel|sand|obsidian|bedrock|magma/.test(b.name);
  const placeable = () =>
    bot.inventory
      .items()
      .find(
        (i) =>
          mcData.blocksByName[i.name]?.boundingBox === "block" &&
          !/pickaxe|sword|_axe|shovel|_hoe|bucket|torch|sign|bed|chest|crafting|furnace|boat|ladder|door|slab|stairs|fence|wall|glass|pane|leaf|leaves|wool|carpet/.test(i.name)
      );
  const digCell = async (b) => {
    if (!b || isAir(b)) return true;
    const r = await executeAction(
      bot,
      { type: "dig", x: b.position.x, y: b.position.y, z: b.position.z, timeoutMs: 12000 },
      mcData
    ).catch(() => ({ ok: false }));
    return r.ok;
  };
  let rise = 0;
  const upT0 = Date.now();
  while (rise < maxRise) {
    if (Date.now() - upT0 > 30000) {
      log?.(`[shaftUp] time budget at y=${Math.floor(bot.entity.position.y)}`);
      return { ok: false, rise, message: "time budget" };
    }
    const feet = bot.entity.position.floored();
    try {
      if ((bot.blockAt(feet.offset(0, 2, 0))?.skyLight ?? 0) >= 15) return { ok: true, rise };
    } catch {
      /* keep digging */
    }
    // hazard scan before opening the column: anything that falls or burns
    // overhead must move the shaft sideways, not get dug under our own head
    let columnBlocked = false;
    for (const dy of [1, 2, 3, 4, 5]) {
      if (hazard(bot.blockAt(feet.offset(0, dy, 0)))) {
        columnBlocked = true;
        break;
      }
    }
    if (columnBlocked) {
      let shifted = false;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        let sideOk = true;
        for (const dy of [1, 2, 3, 4, 5]) {
          if (hazard(bot.blockAt(feet.offset(dx, dy, dz)))) {
            sideOk = false;
            break;
          }
        }
        if (!sideOk) continue;
        for (const dy of [0, 1]) {
          const c = bot.blockAt(feet.offset(dx, dy, dz));
          if (c && !isAir(c)) {
            if (!(await digCell(c))) {
              sideOk = false;
              break;
            }
            await sleep(150);
          }
        }
        if (!sideOk) continue;
        const step = await executeAction(
          bot,
          { type: "goto", x: feet.x + dx, y: feet.y, z: feet.z + dz, range: 0, timeoutMs: 6000 },
          mcData
        ).catch(() => ({ ok: false }));
        if (step.ok) {
          shifted = true;
          break;
        }
      }
      if (!shifted) {
        // every adjacent column is capped too — the bot is under a water ring
        // or gravel bed; the only way up is sideways under land first. Dig a
        // 1x2 horizontal tunnel, re-scanning overhead after each cell; stop the
        // moment a clean column appears and let the main loop take the shaft.
        tunnel: for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          for (let t = 0; t < 10; t++) {
            const f = bot.entity.position.floored();
            for (const dy of [0, 1]) {
              const c = bot.blockAt(f.offset(dx, dy, dz));
              if (!c || isAir(c)) continue;
              // a hazard-faced wall (water/gravel) in this direction floods or
              // buries the tunnel — try the next direction
              if (hazard(c)) continue tunnel;
              if (!(await digCell(c))) continue tunnel;
              await sleep(150);
            }
            const st = await executeAction(
              bot,
              { type: "goto", x: f.x + dx, y: f.y, z: f.z + dz, range: 0, timeoutMs: 6000 },
              mcData
            ).catch(() => ({ ok: false }));
            if (!st.ok) continue tunnel;
            const f2 = bot.entity.position.floored();
            let clean = true;
            for (const dy of [1, 2, 3, 4, 5]) {
              if (hazard(bot.blockAt(f2.offset(0, dy, 0)))) {
                clean = false;
                break;
              }
            }
            if (clean) {
              shifted = true;
              break tunnel;
            }
          }
        }
      }
      if (!shifted) return { ok: false, rise, message: "column blocked overhead" };
      continue;
    }
    // clear the two cells overhead (adjacent — no pathfinding involved)
    let dug = true;
    for (const dy of [1, 2]) {
      const c = bot.blockAt(feet.offset(0, dy, 0));
      if (c && !isAir(c)) {
        if (!(await digCell(c))) {
          dug = false;
          break;
        }
        await sleep(150);
      }
    }
    if (!dug) return { ok: false, rise, message: "dig failed" };
    // stand on a new block under our own feet: same predictive window as the
    // refuge pillar — offer the place only while the apply-time feet
    // position clears the destination cell's top
    const s = placeable();
    if (!s) return { ok: false, rise, message: "no block to stand on" };
    try {
      if (bot.heldItem?.name !== s.name) await pt(bot.equip(s, "hand"), 6000, "equip");
    } catch {
      return { ok: false, rise, message: "equip failed" };
    }
    let placed = false;
    for (let attempt = 0; attempt < 3 && !placed; attempt++) {
      const ref = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
      if (!ref || isAir(ref)) break;
      bot.setControlState("jump", true);
      const lift = Date.now();
      while (Date.now() - lift < 2600) {
        const vy = bot.entity.velocity?.y ?? 0;
        const feetAtApply = bot.entity.position.y + vy * 2.5 - 0.25;
        if (vy > 0.08 && feetAtApply >= ref.position.y + 2.02) {
          try {
            await pt(bot.placeBlock(ref, new Vec3(0, 1, 0)), 8000, "shaft place");
            placed = true;
          } catch {
            /* refused mid-air — re-hop */
          }
          break;
        }
        await sleep(40);
      }
      bot.setControlState("jump", false);
    }
    if (!placed) return { ok: false, rise, message: "pillar place failed" };
    rise += 1;
  }
  return { ok: true, rise, message: "max rise" };
}

function hostileNear(bot, maxD) {
  let best = null;
  let bd = maxD;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity) continue;
    const n = String(e.name || e.displayName || "").toLowerCase();
    if (
      !(e.kind === "Hostile mobs" && e.name !== "enderman" ||
        /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager|vex/.test(n))
    )
      continue;
    const d = e.position.distanceTo(bot.entity.position);
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

// two stacked solids in the adjacent open cell on the mob's side — same shape
// as stripMine's sealToward, hoisted so the stair climber can wall the shaft
async function sealCellToward(bot, mcData, mobPos) {
  const f = bot.entity.position.floored();
  const vx = mobPos.x - (f.x + 0.5);
  const vz = mobPos.z - (f.z + 0.5);
  const order = [
    [Math.sign(vx), 0],
    [0, Math.sign(vz)],
    [Math.sign(vx), Math.sign(vz)],
    [-Math.sign(vx), 0],
    [0, -Math.sign(vz)],
  ];
  const isSolidItem = (i) => mcData.blocksByName[i.name]?.boundingBox === "block";
  for (const [sx, sz] of order) {
    if (!sx && !sz) continue;
    const cell = bot.blockAt(f.offset(sx, 0, sz));
    const below = bot.blockAt(f.offset(sx, -1, sz));
    if (!cell || !below || below.name === "air") continue;
    if (cell.name !== "air") continue;
    const solid = (bot.inventory.items().find((i) => isSolidItem(i) && !/wool$|_log$|planks$/.test(i.name)) || bot.inventory.items().find(isSolidItem));
    if (!solid) return false;
    try {
      await pt(bot.equip(solid, "hand"), 6000, "equip-seal");
      await pt(bot.placeBlock(below, new Vec3(0, 1, 0)), 8000, "seal");
      const above = bot.blockAt(f.offset(sx, 1, sz));
      const base = bot.blockAt(f.offset(sx, 0, sz));
      if (above?.name === "air" && base && base.name !== "air") {
        const solid2 = (bot.inventory.items().find((i) => isSolidItem(i) && !/wool$|_log$|planks$/.test(i.name)) || bot.inventory.items().find(isSolidItem));
        if (solid2) {
          await pt(bot.equip(solid2, "hand"), 6000, "equip-seal2").catch(() => {});
          await pt(bot.placeBlock(base, new Vec3(0, 1, 0)), 8000, "seal2").catch(() => {});
        }
      }
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function stairwayUp(bot, mcData, maxSteps = 14, log) {
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  let di = 0;
  const placeable = () =>
    bot.inventory
      .items()
      .find(
        (i) =>
          mcData.blocksByName[i.name]?.boundingBox === "block" &&
          !/pickaxe|sword|_axe|shovel|_hoe|bucket|torch|sign|bed|chest|crafting|furnace|boat|ladder|door|slab|stairs|fence|wall|glass|pane|leaf|leaves|wool|carpet/.test(i.name)
      );
  const upT0 = Date.now();
  for (let step = 0; step < maxSteps; step++) {
    // The outer 100s step budget was killing this climb before it could
    // report failure, so iron retried the same stair forever.
    if (Date.now() - upT0 > 35000) {
      log?.(`[stairwayUp] time budget at y=${Math.floor(bot.entity.position.y)}`);
      return { ok: false, steps: step, message: "time budget" };
    }
    const feet = bot.entity.position.floored();
    try {
      if ((bot.blockAt(feet.offset(0, 2, 0))?.skyLight ?? 0) >= 15) return { ok: true, steps: step };
    } catch {
      /* keep digging */
    }
    const [dx, dz] = dirs[di % 4];
    let rotated = false;
    // a cave shooter tracks the climb and picks the bot off mid-step (the
    // starving-staircase death): wall the shaft-side cell toward it first.
    // Sealing the stair's own cell forces a rotate — that IS the point, the
    // staircase turns away from the shooter behind the fresh wall
    const stalker = hostileNear(bot, 10);
    if (stalker && stalker.position.distanceTo(bot.entity.position) > 2.6) {
      await sealCellToward(bot, mcData, stalker.position);
    }
    // clear body + headroom cells of the next stair position
    for (const dy of [1, 2, 3]) {
      const cell = bot.blockAt(feet.offset(dx, dy, dz));
      if (!cell || /^(air|cave_air|void_air)$/.test(cell.name)) continue;
      if (/bedrock|lava|water|obsidian/.test(cell.name)) {
        rotated = true;
        break;
      }
      const dig = await executeAction(
        bot,
        { type: "dig", x: cell.position.x, y: cell.position.y, z: cell.position.z, timeoutMs: 12000 },
        mcData
      );
      if (!dig.ok) {
        rotated = true;
        break;
      }
      await sleep(150);
    }
    if (rotated) {
      di += 1;
      continue;
    }
    // the stair floor at (x+dx, y, z+dz) must be solid — place one if not
    const base = bot.blockAt(feet.offset(dx, 0, dz));
    if (!base || /^(air|cave_air|void_air|water|lava)$/.test(base.name)) {
      const s = placeable();
      const under = bot.blockAt(feet.offset(dx, -1, dz));
      if (!s || !under || /^(air|cave_air|void_air|water|lava)$/.test(under.name)) {
        di += 1;
        continue;
      }
      try {
        if (bot.heldItem?.name !== s.name) await pt(bot.equip(s, "hand"), 6000, "equip");
        await pt(bot.placeBlock(under, new Vec3(0, 1, 0)), 7000, "stair floor");
      } catch {
        di += 1;
        continue;
      }
    }
    const w = await executeAction(
      bot,
      { type: "goto", x: feet.x + dx, y: feet.y + 1, z: feet.z + dz, range: 0, timeoutMs: 8000 },
      mcData
    ).catch(() => ({ ok: false }));
    if (!w.ok) di += 1;
  }
  return { ok: false, y: Math.floor(bot.entity.position.y) };
}

function isDiggableStone(name) {
  if (!name || name === "air" || name === "bedrock" || name === "cave_air" || name === "void_air") return false;
  if (/lava|water|portal|torch|ladder|rail|button|lever|sign|carpet|snow|fire/.test(name)) return false;
  return true; // any solid-ish terrain block
}

/** Dig a block in reach without pathfinder (used for strip mining). */
async function digInReach(bot, block, timeoutMs = 10000, combat = null) {
  if (!block || !bot.entity) return { ok: false, message: "no block" };
  const dist = bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5));
  if (dist > 4.5) return { ok: false, message: `too far ${dist.toFixed(1)}` };
  const prevCombat = combat?.mode;
  try {
    // combat-reflex aborts digs every tick — park it while mining
    if (combat?.setMode) combat.setMode("off");
  } catch {
    /* ignore */
  }
  try {
    const pick =
      bot.inventory.items().find((i) => i.name.includes("diamond_pickaxe")) ||
      bot.inventory.items().find((i) => i.name.includes("iron_pickaxe")) ||
      bot.inventory.items().find((i) => i.name.includes("pickaxe"));
    if (pick && bot.heldItem?.name !== pick.name) {
      await pt(bot.equip(pick, "hand"), 8000, "equip");
    }
  } catch {
    /* ignore equip */
  }
  if (!block.canHarvest(bot.heldItem?.type ?? null)) {
    try {
      if (combat?.setMode && prevCombat) combat.setMode(prevCombat);
    } catch {
      /* ignore */
    }
    return { ok: false, message: `cannot harvest ${block.name} with ${bot.heldItem?.name || "hand"}` };
  }
  try {
    bot.pathfinder?.setGoal?.(null);
    bot.clearControlStates();
  } catch {
    /* ignore */
  }
  let lastErr = "dig failed";
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const live = bot.blockAt(block.position);
        if (!live || live.name === "air") return { ok: true, message: "already air" };
        await bot.lookAt(live.position.offset(0.5, 0.5, 0.5), true);
        const before = live.type;
        await Promise.race([
          bot.dig(live),
          new Promise((_, rej) => setTimeout(() => rej(new Error("dig timeout")), timeoutMs)),
        ]);
        const after = bot.blockAt(block.position);
        if (after?.type === before) {
          lastErr = "not broken";
          continue;
        }
        return { ok: true, message: `dug ${live.name}` };
      } catch (err) {
        lastErr = err?.message || String(err);
        try {
          bot.stopDigging?.();
          bot.clearControlStates();
        } catch {
          /* ignore */
        }
        await sleep(150);
      }
    }
    return { ok: false, message: lastErr };
  } finally {
    try {
      if (combat?.setMode) combat.setMode(prevCombat || "auto");
    } catch {
      /* ignore */
    }
  }
}

async function stripMineTunnel(bot, mcData, state) {
  const feet = bot.entity.position.floored();
  let dug = 0;
  let lastErr = "";

  const combat = state.combat || null;

  // 1) Diamond ore in reach
  const diamondBlock = bot.findBlock({
    matching: (b) => b && b.name.includes("diamond"),
    maxDistance: 4,
  });
  if (diamondBlock) {
    const dig = await digInReach(bot, diamondBlock, 20000, combat);
    if (dig.ok) return { dug: 1, turned: false, target: "diamond" };
    lastErr = dig.message;
  }

  // 2) Dig solid blocks in a 3x3x3 shell around the bot
  for (let dy = -1; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const blk = bot.blockAt(feet.offset(dx, dy, dz));
        if (!blk || !isDiggableStone(blk.name)) continue;
        const dig = await digInReach(bot, blk, 8000, combat);
        if (dig.ok) {
          dug += 1;
          if (dug >= 5) break;
        } else {
          lastErr = dig.message;
        }
      }
      if (dug >= 5) break;
    }
    if (dug >= 5) break;
  }

  // 3) Farther solid via path dig
  if (dug === 0) {
    const solid = bot.findBlock({
      matching: (b) => b && isDiggableStone(b.name) && b.name !== "crafting_table" && b.name !== "furnace",
      maxDistance: 16,
    });
    if (solid) {
      const dig = await executeAction(
        bot,
        { type: "dig", x: solid.position.x, y: solid.position.y, z: solid.position.z, timeoutMs: 15000 },
        mcData
      );
      if (dig.ok) dug += 1;
      else lastErr = dig.message;
    } else {
      lastErr = lastErr || "no solid nearby";
    }
  }

  // 4) Move
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const di = state.diamondDirIndex || 0;
  const [dx, dz] = dirs[di % 4];
  const move = await executeAction(
    bot,
    {
      type: "goto",
      x: feet.x + dx * 3,
      y: feet.y,
      z: feet.z + dz * 3,
      range: 1,
      timeoutMs: 10000,
    },
    mcData
  );
  if (!move.ok) state.diamondDirIndex = di + 1;

  return { dug, turned: !move.ok, lastErr };
}

async function phaseDiamond(bot, mcData, state, log) {
  if (!hasAny(bot, ["iron_pickaxe", "diamond_pickaxe"])) {
    return { ok: false, phase: "diamond", message: "need iron pick for diamonds" };
  }
  try {
    const pick =
      bot.inventory.items().find((i) => i.name.includes("diamond_pickaxe")) ||
      bot.inventory.items().find((i) => i.name.includes("iron_pickaxe"));
    if (pick) await pt(bot.equip(pick, "hand"), 8000, "equip");
  } catch {
    /* ignore */
  }

  if (Number(bot.food) < 14) {
    await executeAction(bot, { type: "eat" }, mcData);
  }

  // craft the pick at the unlock (3), not a hold-out for pick+sword(5): the
  // same raw<8 failure as iron — a run that dies below five never once made
  // a diamond pick. Sword follows on the next batch if more drops in.
  if (countItem(bot, "diamond") < 3 && !hasAny(bot, ["diamond_pickaxe"])) {
    const y = Math.floor(bot.entity.position.y);

    // First: any diamond already in range?
    let r = await executeAction(
      bot,
      { type: "collect", block: "deepslate_diamond_ore", count: 2, maxDistance: 32, timeoutMs: 40000 },
      mcData
    );
    if (!r.ok) {
      r = await executeAction(
        bot,
        { type: "collect", block: "diamond_ore", count: 2, maxDistance: 32, timeoutMs: 40000 },
        mcData
      );
    }
    if (r.ok || countItem(bot, "diamond") > 0) {
      const d = countItem(bot, "diamond");
      return {
        ok: true,
        phase: "diamond",
        message: `got diamond ore d=${d}`,
        milestone: d > 0 ? "DIAMOND_ORE" : undefined,
      };
    }

    // Get deeper if too high
    if (y > -52) {
      const shaft = await digStaircaseDown(bot, mcData, -58, 10);
      if (shaft.digs > 0) {
        return {
          ok: true,
          phase: "diamond",
          message: `shaft down y=${shaft.y} digs=${shaft.digs}`,
          milestone: "DIAMOND_SHAFT",
        };
      }
      // can't dig down (air/float) — strip at current depth instead
    }

    const tunnel = await stripMineTunnel(bot, mcData, state);
    const d = countItem(bot, "diamond");
    const held = bot.heldItem?.name || "hand";
    return {
      ok: true,
      phase: "diamond",
      message: `strip y=${Math.floor(bot.entity.position.y)} dug=${tunnel.dug} d=${d} held=${held}${tunnel.lastErr ? " err=" + tunnel.lastErr : ""}`,
      milestone: d > 0 ? "DIAMOND_ORE" : tunnel.dug > 0 ? "DIAMOND_STRIP" : undefined,
    };
  }
  await ensureTable(bot, mcData);
  if (countItem(bot, "diamond") >= 3 && !hasAny(bot, ["diamond_pickaxe"])) {
    if (countItem(bot, "stick") < 2) await ensureCraft(bot, mcData, "stick", 4);
    await ensureCraft(bot, mcData, "diamond_pickaxe", 1);
  }
  if (countItem(bot, "diamond") >= 2 && !hasAny(bot, ["diamond_sword"])) {
    await ensureCraft(bot, mcData, "diamond_sword", 1);
  }
  if (hasAny(bot, ["diamond_pickaxe"])) {
    return { ok: true, phase: "diamond", message: "diamond gear", milestone: "DIAMOND_GEAR" };
  }
  return { ok: true, phase: "diamond", message: "diamond gear attempt", milestone: "DIAMOND_ORE" };
}

// Find a standing lit portal: the loaded area first, then every recorded
// portal site near enough to walk to (verified by a real nether_portal
// block within reach of the recorded point — stale entries skip fast).
async function findStandingPortal(bot, mcData) {
  let lit = bot.findBlock({ matching: (b) => b?.name === "nether_portal", maxDistance: 96 });
  if (lit) return lit;
  const me0 = bot.entity.position;
  const dim = String(bot.game?.dimension || "");
  const sites = portalSitesLoadFile(bot)
    .filter((p) => !p.dim || new RegExp(dim, "i").test(p.dim))
    .map((p) => ({ p, d: Math.hypot(p.x - me0.x, p.z - me0.z) }))
    .filter((e) => e.d <= 600)
    .sort((a, b) => a.d - b.d)
    .slice(0, 3);
  for (const { p } of sites) {
    await executeAction(
      bot,
      { type: "goto", x: p.x, y: p.y, z: p.z, range: 10, timeoutMs: 60000 },
      mcData
    ).catch(() => ({}));
    lit = bot.findBlock({
      matching: (b) => b?.name === "nether_portal" && Math.hypot(b.position.x - p.x, b.position.z - p.z) < 24,
      maxDistance: 48,
    });
    if (lit) return lit;
  }
  return null;
}

// Readiness gate before the nether jump: a death on the other side costs the
// whole kit, so the jump waits for armor/food/blocks. Bounded — after 25 min
// of prep the gate opens anyway so a barren seed can't freeze the run.
async function netherGate(bot, mcData, state, log) {
  const worn = [5, 6, 7, 8].map((i) => bot.inventory.slots[i]).filter(Boolean);
  const rd = readiness("nether", itemsToMap(bot.inventory.items()), armorPoints(worn));
  const now = Date.now();
  if (rd.ready) {
    state._netherGateT0 = null;
    return null;
  }
  state._netherGateT0 = state._netherGateT0 || now;
  if (now - state._netherGateT0 > 25 * 60000) {
    if (!state._netherGateOpenLogged) log?.(`[gate] nether prep timed out — going anyway (missing ${rd.missing.join(",")})`);
    state._netherGateOpenLogged = true;
    return null;
  }
  const miss = rd.missing.join(",");
  log?.(`[gate] nether not ready: ${miss}`);
  if (rd.missing.some((m) => m.startsWith("armor"))) {
    await equipAllArmor(bot);
    if ((await craftSpareArmor(bot, mcData, 0)) > 0) return { ok: true, phase: state.phase, message: "gate: armor crafted" };
    const raw = countItem(bot, "raw_iron");
    if (raw > 0) {
      const fuel = bot.inventory.items().find((i) => /^(coal|charcoal)$/.test(i.name) || /_planks$/.test(i.name));
      if (fuel) {
        const r = await executeAction(bot, { type: "smelt", input: "raw_iron", output: "iron_ingot", fuel: fuel.name, count: raw, timeoutMs: raw * 11000 + 20000 }, mcData).catch(() => ({ ok: false }));
        if (r.ok) return { ok: true, phase: state.phase, message: "gate: smelted iron for armor" };
      }
    }
    for (const ore of ["iron_ore", "deepslate_iron_ore"]) {
      const r = await executeAction(bot, { type: "collect", block: ore, count: 6, maxDistance: 32 }, mcData).catch(() => ({ ok: false }));
      if (r.ok) return { ok: true, phase: state.phase, message: `gate: mined ${ore}` };
    }
  }
  if (rd.missing.some((m) => m.startsWith("food"))) {
    const r = await ensureFed(bot, mcData, log, state).catch(() => ({ ok: false }));
    return { ok: true, phase: state.phase, message: `gate: food ${r?.message || ""}` };
  }
  if (rd.missing.some((m) => m.startsWith("blocks"))) {
    const r = await executeAction(bot, { type: "collect", block: "stone", count: 32, maxDistance: 16 }, mcData).catch(() => ({ ok: false }));
    if (r.ok) return { ok: true, phase: state.phase, message: "gate: blocks" };
  }
  return { ok: true, phase: state.phase, message: `gate: prep (${miss})` };
}

// Bow, arrows, and beds from what is already in the pocket. Beds explode in
// the End (legitimate damage). A bow reaches caged crystals. Nothing here
// is a command or a potion.
async function ensureEndKit(bot, mcData, log) {
  const crafts = endKitCrafts(itemsToMap(inventoryItems(bot)));
  let made = null;
  for (const c of crafts) {
    const r = await ensureCraft(bot, mcData, c.item, c.count).catch(() => ({ ok: false }));
    if (r?.ok) {
      made = c;
      log?.(`[gate] crafted ${c.item} x${c.count}`);
      break;
    }
  }
  return made;
}

// End gate: there is no retreat from the End without killing the dragon, and
// a death there loses the kit in the void. Prep armor/food/blocks at the
// stronghold; bounded at 20 min so a missing bow can't freeze the run.
async function endGate(bot, mcData, state, log) {
  const worn = [5, 6, 7, 8].map((i) => bot.inventory.slots[i]).filter(Boolean);
  const rd = readiness("end", itemsToMap(bot.inventory.items()), armorPoints(worn));
  const now = Date.now();
  if (rd.ready) return null;
  state._endGateT0 = state._endGateT0 || now;
  if (now - state._endGateT0 > 20 * 60000) {
    if (!state._endGateOpenLogged) log?.(`[gate] end prep timed out — going anyway (missing ${rd.missing.join(",")})`);
    state._endGateOpenLogged = true;
    return null;
  }
  log?.(`[gate] end not ready: ${rd.missing.join(",")}`);
  const kit = await ensureEndKit(bot, mcData, log).catch(() => null);
  if (kit) return { ok: true, phase: "stronghold", message: `end gate: crafted ${kit.item}` };
  if (rd.missing.some((m) => m.includes("bow") || m.includes("bed"))) {
    // string from a lone spider, flint from gravel, feathers from a chicken.
    // One target per step so the gate cannot stand in a mob pack.
    if (countItem(bot, "string") < 3 || countItem(bot, "feather") < 8) {
      const prey = Object.values(bot.entities || {}).find((e) => {
        const n = mobName(e);
        if (n !== "spider" && n !== "chicken") return false;
        return e.position && e.position.distanceTo(bot.entity.position) < 24;
      });
      if (prey) {
        await executeAction(bot, { type: "attack", name: prey.name, maxDurationMs: 12000, maxDistance: 20 }, mcData).catch(() => ({}));
        await pickupDrops(bot, mcData, /^(string|feather)$/, 16);
        return { ok: true, phase: "stronghold", message: `end gate: hunted ${mobName(prey)}` };
      }
    }
    if (countItem(bot, "flint") < 8) {
      const g = await executeAction(bot, { type: "collect", block: "gravel", count: 8, maxDistance: 16 }, mcData).catch(() => ({ ok: false }));
      if (g?.ok) return { ok: true, phase: "stronghold", message: "end gate: gravel for flint" };
    }
  }
  if (rd.missing.some((m) => m.startsWith("armor"))) {
    await equipAllArmor(bot);
    if ((await craftSpareArmor(bot, mcData, 0)) > 0) return { ok: true, phase: "stronghold", message: "end gate: armor crafted" };
  }
  if (rd.missing.some((m) => m.startsWith("food"))) {
    const r = await ensureFed(bot, mcData, log, state).catch(() => ({ ok: false }));
    if (r?.ok) return { ok: true, phase: "stronghold", message: `end gate: food ${r?.message || ""}` };
  }
  if (rd.missing.some((m) => m.startsWith("blocks"))) {
    for (const blk of ["stone_bricks", "stone", "cobblestone"]) {
      const r = await executeAction(bot, { type: "collect", block: blk, count: 32, maxDistance: 16 }, mcData).catch(() => ({ ok: false }));
      if (r.ok) return { ok: true, phase: "stronghold", message: `end gate: blocks (${blk})` };
    }
  }
  return { ok: true, phase: "stronghold", message: `end gate: prep (${rd.missing.join(",")})` };
}

async function phasePortal(bot, mcData, state, log) {
  // a lit portal already standing beats re-mining obsidian — after a death
  // the old frame is still in the world while the inventory is empty
  const standing = await findStandingPortal(bot, mcData).catch(() => null);
  if (standing) {
    portalSiteRecord(standing.position.floored(), bot);
    const gated = await netherGate(bot, mcData, state, log);
    if (gated) return gated;
    const en = await enterPortal(bot, mcData);
    if (en.ok) return { ok: true, phase: "portal", message: "reusing lit portal", milestone: "PORTAL" };
    state._portalReuseFails = (state._portalReuseFails || 0) + 1;
    if (state._portalReuseFails <= 3) {
      return { ok: true, phase: "portal", message: `portal reuse: ${en.message}` };
    }
    // same portal keeps refusing entry — fall through and build fresh
  }
  // Need obsidian 10 + flint and steel
  if (countItem(bot, "obsidian") < 10) {
    // obsidian harvest needs a diamond pick — craft it from loose diamonds
    // before anything else, or the collect below spins forever on iron gear
    if (!hasAny(bot, ["diamond_pickaxe"]) && countItem(bot, "diamond") >= 3) {
      await ensureCraft(bot, mcData, "diamond_pickaxe", 1);
    }
    // bucket method: water + lava
    if (countItem(bot, "water_bucket") < 1 && countItem(bot, "bucket") < 1) {
      if (countItem(bot, "iron_ingot") >= 3) await ensureCraft(bot, mcData, "bucket", 1);
    }
    // an empty bucket is useless until filled — dip it in any water source
    if (countItem(bot, "water_bucket") < 1 && countItem(bot, "bucket") > 0) {
      await executeAction(bot, { type: "use_block", block: "water", item: "bucket", maxDistance: 32 }, mcData).catch(() => ({}));
    }
    // find lava lake
    const lava = bot.findBlock({ matching: (b) => b?.name === "lava", maxDistance: 48 });
    if (lava) {
      await executeAction(
        bot,
        { type: "goto", x: lava.position.x, y: lava.position.y, z: lava.position.z, range: 3 },
        mcData
      );
    } else {
      // no lava in scan range: lava lakes live at the bottom of caves —
      // stair down toward them; already deep → sidestep so the next scan
      // covers fresh ground instead of spinning on the same empty scan
      const me2 = bot.entity.position;
      const y2 = Math.floor(me2.y);
      if (y2 > -20) {
        if ((bot.food ?? 20) < 8) {
          if (y2 > 48) {
            await ensureFed(bot, mcData, log, state).catch(() => {});
            return { ok: true, phase: "portal", message: `eat before lava shaft food=${bot.food}` };
          }
          await shaftUp(bot, mcData, 48, log).catch(() => {});
          return { ok: true, phase: "portal", message: `hungry, leaving lava shaft y=${Math.floor(bot.entity.position.y)}` };
        }
        const shaft = await digStaircaseDown(bot, mcData, -20, 10).catch(() => null);
        if (shaft?.digs > 0) {
          return { ok: true, phase: "portal", message: `shaft for lava y=${shaft.y} digs=${shaft.digs}` };
        }
      }
      const a = Math.random() * Math.PI * 2;
      await executeAction(
        bot,
        { type: "goto", x: me2.x + Math.cos(a) * 16, y: me2.y, z: me2.z + Math.sin(a) * 16, range: 1, timeoutMs: 8000 },
        mcData
      ).catch(() => ({}));
      return { ok: true, phase: "portal", message: `seeking lava y=${y2}` };
    }
    // dig for obsidian if already formed
    await executeAction(bot, { type: "collect", block: "obsidian", count: 10, maxDistance: 32 }, mcData);
    // if still low: pour water onto a lava SOURCE and mine the result.
    // pouring on flowing lava makes cobblestone — only level-0 sources
    // convert to obsidian, so filter on the level property
    const isLavaSource = (b) =>
      b?.name === "lava" &&
      (b.stateProperties?.level === 0 || b.stateProperties?.level === "0" || b.metadata === 0);
    // a pourable source sits at a lake SURFACE: open air above it and at
    // least one lava neighbor — buried single-block pockets can't take a
    // pour and always report "no rim cell"
    const AIRISH = /^(air|cave_air|void_air)$/;
    const isPourableSource = (b) => {
      if (!b || !b.position || !isLavaSource(b)) return false;
      const up = bot.blockAt(b.position.offset(0, 1, 0));
      if (!up || !AIRISH.test(up.name)) return false;
      for (const o of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
        const n = bot.blockAt(b.position.offset(o[0], o[1], o[2]));
        if (n && n.name === "lava") return true;
      }
      return false;
    };
    if (countItem(bot, "obsidian") < 10 && (countItem(bot, "water_bucket") > 0 || countItem(bot, "bucket") > 0)) {
      // refill FIRST: a spent cast leaves an empty bucket, and gating the
      // dip on water_bucket>0 made this dead code — the bot stranded with
      // two empty buckets next to a pool
      if (countItem(bot, "water_bucket") < 1 && countItem(bot, "bucket") > 0) {
        await executeAction(bot, { type: "use_block", block: "water", item: "bucket", maxDistance: 24 }, mcData).catch(() => ({}));
      }
      // aim-pour: the pour cell only has to be OPEN and adjacent to a lava
      // source — standing there isn't required. Water deposited in the cell
      // contacts the source on the next tick and converts it to obsidian.
      // Directly-above cells convert instantly; side cells sheet across.
      const anyLava = bot.findBlocks({
        matching: (b) => b && b.name === "lava",
        maxDistance: 32,
        count: 24,
      });
      // pour target = the HIGHEST open cell adjacent to any lava — water
      // dropped there falls through the flow column and hits the source at
      // its head, converting it. Only level-0 sources convert, but aiming
      // at the column's top is the best bet when source metadata is moot
      const me0 = bot.entity.position.floored();
      const OPEN = /^(air|cave_air|void_air)$/;
      const pourCandidates = [];
      for (const pos of anyLava) {
        for (const o of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
          const cell = pos.offset(o[0], o[1], o[2]);
          const bl = bot.blockAt(cell);
          if (bl && OPEN.test(bl.name)) pourCandidates.push(cell);
        }
      }
      pourCandidates.sort((a, b) => b.y - a.y || a.distanceTo(me0) - b.distanceTo(me0));
      const lava2 = anyLava.length ? bot.blockAt(anyLava[0]) : null;
      const pourCell = pourCandidates[0];
      // when the pour cell sits directly on top of a lava block, aim at the
      // LAVA — the ray stops on its top face and the water lands in the open
      // cell above it. Aiming at bare air lets the ray fly past to a wall
      // face and the bucket lands one block off-target
      const lavaUnder = pourCell && anyLava.find((p) => p.equals(pourCell.offset(0, -1, 0)));
      const aimTarget = lavaUnder || pourCell;
      if (lava2 && countItem(bot, "water_bucket") > 0) {
        if (pourCell) {
          await executeAction(
            bot,
            { type: "goto", x: pourCell.x, y: pourCell.y, z: pourCell.z, range: 3, timeoutMs: 20000 },
            mcData
          ).catch(() => ({}));
          const me = bot.entity.position.floored();
          if (me.distanceTo(pourCell) <= 5) {
            await executeAction(
              bot,
              {
                type: "use_item",
                item: "water_bucket",
                x: aimTarget.x + 0.5,
                y: aimTarget.y + (lavaUnder ? 0.99 : 0.5),
                z: aimTarget.z + 0.5,
              },
              mcData
            ).catch(() => ({}));
            log?.(`[pour] aim@${pourCell} lava=${lava2.position} wb=${countItem(bot, "water_bucket")}`);
          } else {
            log?.(`[pour] unreachable cell@${pourCell} me=${me.x},${me.y},${me.z} lava=${lava2.position}`);
          }
        } else {
          const nbr = (o) => bot.blockAt(lava2.position.offset(o[0], o[1], o[2]))?.name;
          const sig = [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]]
            .map((o, i) => `${i}=${nbr(o)}`).join(" ");
          log?.(`[pour] sealed @${lava2.position} me=${me0.x},${me0.y},${me0.z} nb=[${sig}]`);
        }
      }
      await executeAction(bot, { type: "collect", block: "obsidian", count: 10, maxDistance: 16 }, mcData);
      // refill: the pour drains the bucket — re-dip in the spill or any
      // nearby water so the next cast works too
      if (countItem(bot, "water_bucket") < 1 && countItem(bot, "bucket") > 0) {
        await executeAction(bot, { type: "use_block", block: "water", item: "bucket", maxDistance: 16 }, mcData).catch(() => ({}));
      }
    }
    // no source lava in scan range → keep drilling: real lava lakes (full of
    // level-0 sources) sit at the bottom of caves, ~y<=14. Sideways cave
    // wander only finds more flowing lava that can't be converted
    if (countItem(bot, "obsidian") < 10) {
      const hasSource = !!bot.findBlock({ matching: isPourableSource, maxDistance: 32 });
      const yLake = Math.floor(bot.entity.position.y);
      if (!hasSource && yLake > -52) {
        if ((bot.food ?? 20) < 8) {
          if (yLake > 48) {
            await ensureFed(bot, mcData, log, state).catch(() => {});
            return { ok: true, phase: "portal", message: `eat before lake shaft food=${bot.food}` };
          }
          await shaftUp(bot, mcData, 48, log).catch(() => {});
          return { ok: true, phase: "portal", message: `hungry, leaving lake shaft y=${Math.floor(bot.entity.position.y)}` };
        }
        const shaft = await digStaircaseDown(bot, mcData, -55, 10).catch(() => null);
        if (shaft?.digs > 0) {
          return { ok: true, phase: "portal", message: `obsidian: shaft to lakes y=${shaft.y}` };
        }
      }
      // no source visible → walk to lava the edge-scan has already seen.
      // Site memory covers the whole trek (48m sweeps every 12s), so a lake
      // the bot passed earlier stays reachable instead of relying on a
      // lucky random relocate.
      const lavaSite = state ? nearestSite(bot, state, "lava", 300) : null;
      if (lavaSite && Math.hypot(lavaSite.x - bot.entity.position.x, lavaSite.z - bot.entity.position.z) > 20) {
        await executeAction(
          bot,
          { type: "goto", x: lavaSite.x, y: lavaSite.y, z: lavaSite.z, range: 4, timeoutMs: 30000 },
          mcData
        ).catch(() => ({}));
        return { ok: true, phase: "portal", message: `obsidian: to lava site ${lavaSite.x},${lavaSite.z}` };
      }
      // bail-out: collect/pour spins at ~1Hz when the lava in range can't be
      // converted (all flowing, unreachable, or dry after a cast). Track
      // failures and re-wander so the scan covers fresh terrain
      globalThis.__portalObsidianFails = (globalThis.__portalObsidianFails || 0) + 1;
      if (globalThis.__portalObsidianFails >= 6) {
        globalThis.__portalObsidianFails = 0;
        const me3 = bot.entity.position;
        const a = Math.random() * Math.PI * 2;
        await executeAction(
          bot,
          { type: "goto", x: me3.x + Math.cos(a) * 24, y: me3.y, z: me3.z + Math.sin(a) * 24, range: 1, timeoutMs: 12000 },
          mcData
        ).catch(() => ({}));
        return { ok: true, phase: "portal", message: "obsidian: relocating" };
      }
    } else {
      globalThis.__portalObsidianFails = 0;
    }
    return { ok: true, phase: "portal", message: "obsidian", milestone: "OBSIDIAN" };
  }
  const litPortal = await buildAndLightPortal(bot, mcData);
  if (!litPortal) {
    return { ok: true, phase: "portal", message: "portal: frame built, still unlit" };
  }
  portalSiteRecord(litPortal.position.floored(), bot);
  // enter portal
  await executeAction(bot, { type: "goto", x: litPortal.position.x, y: litPortal.position.y, z: litPortal.position.z, range: 1 }, mcData);
  await sleep(4000);
  return { ok: true, phase: "portal", message: "portal build/enter", milestone: "PORTAL" };
}

// Build a 4x5 obsidian frame ahead of the bot and light it. Returns the lit
// nether_portal block or null. Shared by phasePortal and by phaseNetherBlaze's
// no-portal recovery — the bot must be able to replace a lost/unreachable
// portal, not just reuse the one it remembers.
async function buildAndLightPortal(bot, mcData) {
  if (!hasAny(bot, ["flint_and_steel"])) {
    if (countItem(bot, "flint") < 1) {
      await executeAction(bot, { type: "collect", block: "gravel", count: 16, maxDistance: 32 }, mcData);
    }
    await ensureCraft(bot, mcData, "flint_and_steel", 1);
  }
  // Build 4x5 portal frame
  const base = bot.entity.position.floored();
  const ox = base.x + 2;
  const oy = base.y;
  const oz = base.z;
  // place vertical frame (simplified rectangle)
  const frame = [
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [0, 1],
    [3, 1],
    [0, 2],
    [3, 2],
    [0, 3],
    [3, 3],
    [0, 4],
    [1, 4],
    [2, 4],
    [3, 4],
  ];
  for (const [dx, dy] of frame) {
    await executeAction(
      bot,
      { type: "place", item: "obsidian", x: ox + dx, y: oy + dy, z: oz, face: "top" },
      mcData
    );
  }
  // light — retry until the portal block actually exists. The use_block
  // click must hit an inner frame face; from some angles the first cast
  // sparks against the rim instead, so verify rather than assume
  for (let lit = false, tries = 0; !lit && tries < 4; tries++) {
    await executeAction(
      bot,
      { type: "use_block", block: "obsidian", item: "flint_and_steel", x: ox + 1, y: oy + 1, z: oz },
      mcData
    ).catch(() => ({}));
    await sleep(700);
    lit = !!bot.findBlock({ matching: (b) => b?.name === "nether_portal", maxDistance: 24 });
  }
  return bot.findBlock({ matching: (b) => b?.name === "nether_portal", maxDistance: 24 });
}

async function phaseNetherBlaze(bot, mcData, state, log) {
  // verify dimension first — the bot slips back to the overworld through the
  // portal and then explores the wrong world forever
  const dim = String(bot.game?.dimension || "");
  if (!/nether/i.test(dim)) {
    const gated = await netherGate(bot, mcData, state, log);
    if (gated) return gated;
    let back = await enterPortal(bot, mcData);
    if (!back.ok && hasAny(bot, ["flint_and_steel"])) {
      // an unlit frame may be standing nearby — spark it and retry
      const obs = bot.findBlock({ matching: (b) => b?.name === "obsidian", maxDistance: 32 });
      if (obs) {
        await executeAction(
          bot,
          { type: "use_block", block: "obsidian", item: "flint_and_steel", x: obs.position.x, y: obs.position.y, z: obs.position.z },
          mcData
        ).catch(() => ({}));
        back = await enterPortal(bot, mcData);
      }
    }
    if (!back.ok) {
      // a remembered standing portal beats building another: walk the
      // recorded sites and enter whichever verifies, before mining a frame
      const far = await findStandingPortal(bot, mcData).catch(() => null);
      if (far) {
        portalSiteRecord(far.position.floored(), bot);
        back = await enterPortal(bot, mcData);
      }
    }
    if (!back.ok && countItem(bot, "obsidian") >= 10) {
      // portal lost/out of range — build a fresh frame instead of spinning
      const built = await buildAndLightPortal(bot, mcData).catch(() => null);
      if (built) portalSiteRecord(built.position.floored(), bot);
      back = await enterPortal(bot, mcData);
    }
    return { ok: true, phase: "nether", message: back.ok ? "re-entering portal" : `nether re-entry: ${back.message}` };
  }
  // Rods on the ground are the whole phase. A kill that never walks onto
  // the drop looks like "no blaze progress" forever.
  const intent = blazeIntent({
    rods: countItem(bot, "blaze_rod"),
    powder: countItem(bot, "blaze_powder"),
    blazeNear: Object.values(bot.entities).some((e) => mobName(e) === "blaze"),
    spawnerNear: !!bot.findBlock?.({ matching: (b) => b?.name === "blaze_spawner", maxDistance: 48 }),
    fortressNear: !!bot.findBlock?.({ matching: (b) => fortressKind(b?.name) === "fortress", maxDistance: 64 }),
  });
  if (intent === "enough") {
    await pickupDrops(bot, mcData, /^(blaze_rod|blaze_powder)$/, 24);
    return { ok: true, phase: "blaze", message: `blaze rods banked (${countItem(bot, "blaze_rod")})`, milestone: "BLAZE_RODS" };
  }
  // A bow lets the bot shoot a blaze off its pillar instead of standing in
  // the fireball. Craft only when the string and sticks are already carried.
  if (intent === "fight" && !hasAny(bot, ["bow"]) && countItem(bot, "string") >= 3 && countItem(bot, "stick") >= 3) {
    await ensureEndKit(bot, mcData, log).catch(() => null);
  }
  const blaze = Object.values(bot.entities).find((e) => mobName(e) === "blaze");
  if (blaze) {
    await executeAction(bot, { type: "attack", name: "blaze", maxDurationMs: 20000, maxDistance: 32 }, mcData);
    await pickupDrops(bot, mcData, /^(blaze_rod|blaze_powder)$/, 24);
    return { ok: true, phase: "blaze", message: `fight blaze rods=${countItem(bot, "blaze_rod")}`, milestone: "BLAZE_FIGHT" };
  }
  // The spawner room is the farm. Camp it instead of wandering the bridge.
  const spawner = bot.findBlock({ matching: (b) => b?.name === "blaze_spawner", maxDistance: 64 });
  if (spawner) {
    sitesAdd(bot, "fortress", spawner.position);
    await executeAction(
      bot,
      { type: "goto", x: spawner.position.x, y: spawner.position.y, z: spawner.position.z, range: 4, timeoutMs: 60000 },
      mcData
    ).catch(() => ({}));
    await pickupDrops(bot, mcData, /^(blaze_rod|blaze_powder)$/, 24);
    return { ok: true, phase: "blaze", message: "camp blaze spawner", milestone: "FORTRESS" };
  }
  // nether bricks, fences, stairs, and the wart farm — not just the two names
  const brick = bot.findBlock({
    matching: (b) => fortressKind(b?.name) === "fortress",
    maxDistance: 64,
  });
  if (brick) {
    sitesAdd(bot, "fortress", brick.position);
    await executeAction(
      bot,
      { type: "goto", x: brick.position.x, y: brick.position.y, z: brick.position.z, range: 2, timeoutMs: 90000 },
      mcData
    );
    return { ok: true, phase: "blaze", message: "goto fortress", milestone: "FORTRESS" };
  }
  const p = bot.entity.position;
  const known = sitesLoad(bot, "fortress").sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
  if (known && Math.hypot(known.x - p.x, known.z - p.z) > 24) {
    const d = Math.hypot(known.x - p.x, known.z - p.z);
    const k = Math.min(1, 60 / d);
    await executeAction(bot, { type: "goto", x: p.x + (known.x - p.x) * k, y: known.y, z: p.z + (known.z - p.z) * k, range: 3, timeoutMs: 70000 }, mcData).catch(() => ({}));
    return { ok: true, phase: "blaze", message: `back to known fortress ${known.x},${known.z} d=${d | 0}` };
  }
  // systematic sweep around the arrival portal
  const sw = (state.netherSweep = state.netherSweep || { o: { x: Math.round(p.x), z: Math.round(p.z) }, k: 0 });
  const tgt = sweepTarget(sw.o, sw.k);
  if (Math.hypot(tgt.x - p.x, tgt.z - p.z) < 8 || (sw.tries = (sw.tries || 0) + 1) > 3) {
    sw.k += 1;
    sw.tries = 0;
  }
  const t2 = sweepTarget(sw.o, sw.k);
  const dd = Math.hypot(t2.x - p.x, t2.z - p.z) || 1;
  const kk = Math.min(1, 48 / dd);
  await executeAction(bot, { type: "goto", x: p.x + (t2.x - p.x) * kk, y: p.y, z: p.z + (t2.z - p.z) * kk, range: 3, timeoutMs: 60000 }, mcData).catch(() => ({}));
  // fight piglins/ghasts if attacked
  await executeAction(bot, { type: "attack", maxDurationMs: 8000, maxDistance: 16 }, mcData);
  return { ok: true, phase: "nether", message: "explore nether", milestone: "NETHER_EXPLORE" };
}

async function pickupDrops(bot, mcData, re, radius = 16) {
  for (let i = 0; i < 4; i++) {
    const drop = Object.values(bot.entities).find((e) => {
      if (e?.name !== "item" || e.position.distanceTo(bot.entity.position) > radius) return false;
      try { return re.test(String(e.getDroppedItem?.()?.name || "")); } catch { return false; }
    });
    if (!drop) return i;
    await executeAction(bot, { type: "goto", x: drop.position.x, y: drop.position.y, z: drop.position.z, range: 0.5, timeoutMs: 12000 }, mcData).catch(() => ({}));
    await sleep(400);
  }
  return 4;
}

// Pearl strategies, cheapest first:
//  barter — in the Nether with gold + golden helmet, toss gold at piglins
//  hunt   — endermen anywhere loaded (Nether warped/soul valleys, overworld
//           nights); kill then pick the pearl up
//  sweep  — overworld surface spokes from base at night to load new spawns
async function phasePearls(bot, mcData, state, log) {
  const dim = String(bot.game?.dimension || "");
  const me = bot.entity.position;
  const enderman = Object.values(bot.entities)
    .filter((e) => mobName(e) === "enderman" && e.position.distanceTo(me) < 40)
    .sort((x, y) => x.position.distanceTo(me) - y.position.distanceTo(me))[0];
  const piglin = Object.values(bot.entities).find((e) => mobName(e) === "piglin" && e.position.distanceTo(me) < 32);
  const worn = [5, 6, 7, 8].map((s) => bot.inventory.slots[s]).filter(Boolean);
  const armor = armorPoints(worn);
  const tod = bot.time?.timeOfDay ?? 0;
  const night = tod > 13000 && tod < 23000;
  const intent = pearlIntent({
    pearls: countItem(bot, "ender_pearl"),
    eyes: countItem(bot, "ender_eye"),
    gold: countItem(bot, "gold_ingot"),
    nuggets: countItem(bot, "gold_nugget"),
    helmet: bot.inventory.slots[5]?.name === "golden_helmet" || countItem(bot, "golden_helmet") > 0,
    endermanNear: !!enderman,
    piglinNear: !!piglin,
    dim,
    armor,
    health: bot.health ?? 0,
    night,
    warpedNear: !!bot.findBlock?.({ matching: (b) => netherBiomeSteer(b?.name) === "enderman", maxDistance: 48 }),
    crimsonNear: !!bot.findBlock?.({ matching: (b) => netherBiomeSteer(b?.name) === "piglin", maxDistance: 48 }),
  });
  if (intent === "enough") {
    return { ok: true, phase: "pearls", message: `pearls banked (${countItem(bot, "ender_pearl")})`, milestone: "PEARL" };
  }
  if (intent === "craft_ingot") {
    const batch = Math.floor(countItem(bot, "gold_nugget") / 9);
    await ensureCraft(bot, mcData, "gold_ingot", Math.max(1, batch)).catch(() => null);
    return { ok: true, phase: "pearls", message: `nuggets → gold x${batch}`, milestone: "GOLD" };
  }
  if (intent === "mine_gold") {
    const ore = bot.findBlock({
      matching: (b) => b && /^(nether_gold_ore|gold_ore|deepslate_gold_ore)$/.test(b.name),
      maxDistance: 32,
    });
    if (ore) {
      await executeAction(bot, { type: "goto", x: ore.position.x, y: ore.position.y, z: ore.position.z, range: 3, timeoutMs: 20000 }, mcData).catch(() => ({}));
      await executeAction(bot, { type: "dig", x: ore.position.x, y: ore.position.y, z: ore.position.z, timeoutMs: 15000 }, mcData).catch(() => ({}));
      await pickupDrops(bot, mcData, /^gold_nugget$/, 8);
      return { ok: true, phase: "pearls", message: "mined nether gold", milestone: "GOLD" };
    }
  }
  if (intent === "seek_enderman" || intent === "find_piglin") {
    const want = intent === "seek_enderman" ? "enderman" : "piglin";
    const marker = bot.findBlock({ matching: (b) => netherBiomeSteer(b?.name) === want, maxDistance: 72 });
    if (marker) {
      await executeAction(
        bot,
        { type: "goto", x: marker.position.x, y: marker.position.y + 1, z: marker.position.z, range: 3, timeoutMs: 45000 },
        mcData
      ).catch(() => ({}));
      return { ok: true, phase: "pearls", message: `toward ${want} ground` };
    }
  }
  if (enderman && (armor >= 7 || bot.health >= 16)) {
    const before = countItem(bot, "ender_pearl");
    await executeAction(bot, { type: "attack", name: "enderman", maxDurationMs: 30000, maxDistance: 32 }, mcData).catch(() => ({}));
    await pickupDrops(bot, mcData, /^ender_pearl$/, 20);
    const got = countItem(bot, "ender_pearl") - before;
    return { ok: true, phase: "pearls", message: `hunt enderman +${got} (pearls=${countItem(bot, "ender_pearl")})`, milestone: got > 0 ? "PEARL" : "ENDERMAN" };
  }
  if (/nether/i.test(dim)) {
    const gold = countItem(bot, "gold_ingot");
    if (gold >= 1 && piglin) {
      if (!bot.inventory.slots[5] || bot.inventory.slots[5].name !== "golden_helmet") {
        if (countItem(bot, "golden_helmet") < 1 && gold >= 5) await ensureCraft(bot, mcData, "golden_helmet", 1).catch(() => null);
        const gh = bot.inventory.items().find((i) => i.name === "golden_helmet");
        if (gh) await pt(bot.equip(gh, "head"), 8000, "equip golden helmet").catch(() => null);
      }
      if (bot.inventory.slots[5]?.name === "golden_helmet") {
        await executeAction(bot, { type: "goto", x: piglin.position.x, y: piglin.position.y, z: piglin.position.z, range: 3, timeoutMs: 20000 }, mcData).catch(() => ({}));
        await bot.lookAt(piglin.position.offset(0, 1.2, 0), true).catch(() => null);
        const g = bot.inventory.items().find((i) => i.name === "gold_ingot");
        if (g) await bot.toss(g.type, null, Math.min(4, g.count)).catch(() => null);
        await sleep(9000);
        await pickupDrops(bot, mcData, /^ender_pearl$/, 12);
        return { ok: true, phase: "pearls", message: `barter gold (left ${countItem(bot, "gold_ingot")}, pearls=${countItem(bot, "ender_pearl")})`, milestone: "BARTER" };
      }
    }
    // Stay in the nether and sweep. Leaving at the first empty scan is how
    // a barter run never finds a crimson forest.
    const swN = (state.pearlSweep = state.pearlSweep || { o: { x: Math.round(me.x), z: Math.round(me.z) }, k: 0 });
    swN.k += 1;
    const tn = sweepTarget(swN.o, swN.k, 36, 8);
    const dn = Math.hypot(tn.x - me.x, tn.z - me.z) || 1;
    const kn = Math.min(1, 40 / dn);
    await executeAction(bot, { type: "goto", x: me.x + (tn.x - me.x) * kn, y: me.y, z: me.z + (tn.z - me.z) * kn, range: 3, timeoutMs: 50000 }, mcData).catch(() => ({}));
    return { ok: true, phase: "pearls", message: `nether pearl sweep k=${swN.k}` };
  }
  // overworld: endermen spawn in darkness on the surface — scout at night
  // only when armored, otherwise let the clear loop's shelter handle night
  if (night && armor < 7) return { ok: false, phase: "pearls", message: "night, armor<7: not hunting" };
  const sw = (state.pearlSweep = state.pearlSweep || { o: { x: Math.round(me.x), z: Math.round(me.z) }, k: 0 });
  sw.k += 1;
  const t = sweepTarget(sw.o, sw.k, 40, 8);
  const d = Math.hypot(t.x - me.x, t.z - me.z) || 1;
  const k = Math.min(1, 50 / d);
  await executeAction(bot, { type: "goto", x: me.x + (t.x - me.x) * k, y: me.y, z: me.z + (t.z - me.z) * k, range: 3, timeoutMs: 60000 }, mcData).catch(() => ({}));
  return { ok: true, phase: "pearls", message: `scout endermen ${night ? "night" : "day"} k=${sw.k}` };
}

async function phaseEyes(bot, mcData, state, log) {
  const pearls = countItem(bot, "ender_pearl");
  const powder = countItem(bot, "blaze_powder") || countItem(bot, "blaze_rod") * 2;
  if (powder < 1 && countItem(bot, "blaze_rod") > 0) {
    await ensureCraft(bot, mcData, "blaze_powder", Math.min(12, countItem(bot, "blaze_rod") * 2));
  }
  while (countItem(bot, "ender_eye") < Math.min(12, pearls) && countItem(bot, "ender_pearl") > 0) {
    const r = await ensureCraft(bot, mcData, "ender_eye", 1);
    if (!r.ok) break;
  }
  return {
    ok: true,
    phase: "eyes",
    message: `eyes=${countItem(bot, "ender_eye")}`,
    milestone: countItem(bot, "ender_eye") >= 12 ? "EYES_12" : "EYES_CRAFT",
  };
}

// Throw one eye and read its flight: the entity moves ~12 blocks toward the
// stronghold (and DOWN when the bot already stands above it). Picks the eye
// back up when it drops instead of shattering.
async function throwEyeRay(bot, mcData) {
  const eye = bot.inventory.items().find((i) => i.name === "ender_eye");
  if (!eye) return null;
  await pt(bot.equip(eye, "hand"), 8000, "equip eye");
  await bot.look(bot.entity.yaw, 0.3, true);
  const me = bot.entity.position.clone();
  const before = new Set(Object.values(bot.entities).filter((e) => /eye/i.test(String(e.name || ""))).map((e) => e.id));
  bot.activateItem();
  await sleep(150);
  bot.deactivateItem();
  const samples = [];
  let id = null;
  for (let i = 0; i < 14; i++) {
    await sleep(200);
    const e = id != null
      ? bot.entities[id]
      : Object.values(bot.entities).find((x) => /eye/i.test(String(x.name || "")) && !before.has(x.id) && x.position.distanceTo(me) < 20);
    if (!e) {
      if (id != null) break;
      continue;
    }
    id = e.id;
    samples.push(e.position.clone());
  }
  if (samples.length < 2) return null;
  const a = samples[0];
  const b = samples[samples.length - 1];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const L = Math.hypot(dx, dz);
  await sleep(1500);
  await executeAction(bot, { type: "goto", x: b.x, y: b.y, z: b.z, range: 1, timeoutMs: 12000 }, mcData).catch(() => ({}));
  if (L < 0.4) return { x: me.x, z: me.z, dx: 0, dz: 0, dy: b.y - a.y, below: true };
  return { x: me.x, z: me.z, dx: dx / L, dz: dz / L, dy: b.y - a.y, below: b.y < a.y - 0.5 && L < 2 };
}

async function phaseStronghold(bot, mcData, state, log) {
  const sh = (state.stronghold = state.stronghold || { rays: [], est: null, t0: Date.now() });
  const me = bot.entity.position;
  const eyes = countItem(bot, "ender_eye");
  const frameNear = bot.findBlock({ matching: (b) => b && (b.name === "end_portal_frame" || b.name === "end_portal"), maxDistance: 48 });
  if (!frameNear && !sh.est && eyes > 0) {
    if (!sh.rays.length) {
      const r = await throwEyeRay(bot, mcData).catch(() => null);
      if (r && (r.dx || r.dz)) {
        sh.rays.push(r);
        sh.side = perpendicularPoint(r, 110);
        log?.(`[stronghold] ray1 from ${r.x | 0},${r.z | 0} dir ${r.dx.toFixed(2)},${r.dz.toFixed(2)}`);
        return { ok: true, phase: "stronghold", message: "eye ray 1", milestone: "EYE_RAY1" };
      }
      return { ok: false, phase: "stronghold", message: "eye throw unread" };
    }
    const t = sh.side;
    if (Math.hypot(t.x - me.x, t.z - me.z) > 10) {
      const k = Math.min(1, 70 / Math.hypot(t.x - me.x, t.z - me.z));
      await executeAction(bot, { type: "goto", x: me.x + (t.x - me.x) * k, y: me.y, z: me.z + (t.z - me.z) * k, range: 4, timeoutMs: 70000 }, mcData).catch(() => ({}));
      return { ok: true, phase: "stronghold", message: `to 2nd throw point ${t.x | 0},${t.z | 0}` };
    }
    const r2 = await throwEyeRay(bot, mcData).catch(() => null);
    const est = intersectRays(sh.rays[0], r2);
    if (est) {
      sh.est = { x: Math.round(est.x), z: Math.round(est.z) };
      log?.(`[stronghold] triangulated ~${sh.est.x},${sh.est.z}`);
      return { ok: true, phase: "stronghold", message: `triangulated ${sh.est.x},${sh.est.z}`, milestone: "STRONGHOLD_FIX" };
    }
    // ill-conditioned pair: keep the newer ray, side-step again
    if (r2 && (r2.dx || r2.dz)) {
      sh.rays = [r2];
      sh.side = perpendicularPoint(r2, 110);
    }
    return { ok: false, phase: "stronghold", message: "triangulation failed — re-sidestep" };
  }
  if (!frameNear && sh.est) {
    const d = Math.hypot(sh.est.x - me.x, sh.est.z - me.z);
    if (d > 24) {
      const k = Math.min(1, 80 / d);
      await executeAction(bot, { type: "goto", x: me.x + (sh.est.x - me.x) * k, y: me.y, z: me.z + (sh.est.z - me.z) * k, range: 4, timeoutMs: 80000 }, mcData).catch(() => ({}));
      // one refine throw on arrival keeps a 5° error from becoming 100 blocks
      if (d < 120 && !sh.refined && eyes > 10) {
        sh.refined = true;
        const r3 = await throwEyeRay(bot, mcData).catch(() => null);
        const est2 = intersectRays(sh.rays[0], r3);
        if (est2) sh.est = { x: Math.round(est2.x), z: Math.round(est2.z) };
      }
      return { ok: true, phase: "stronghold", message: `to stronghold ~${sh.est.x},${sh.est.z} d=${d | 0}` };
    }
    // 1.18+ portal rooms sit well below the old y=20 stop, often under 0.
    // Keep stairing until the frames are in scan range or the shaft hits ~-28.
    if (me.y > -12) {
      const sd = await digStaircaseDown(bot, mcData, -28, 12).catch(() => null);
      const bricks = bot.findBlock({ matching: (b) => b && /stone_bricks$/.test(b.name), maxDistance: 24 });
      if (bricks) {
        await executeAction(bot, { type: "goto", x: bricks.position.x, y: bricks.position.y, z: bricks.position.z, range: 2, timeoutMs: 40000 }, mcData).catch(() => ({}));
      }
      return { ok: true, phase: "stronghold", message: `descend to stronghold y=${sd?.y ?? me.y | 0}` };
    }
  }
  // look for stronghold blocks
  const portal = bot.findBlock({
    matching: (b) => b && (b.name === "end_portal_frame" || b.name === "end_portal" || b.name === "stone_bricks"),
    maxDistance: 48,
  });
  if (portal?.name === "end_portal_frame" || portal?.name === "end_portal") {
    sitesAdd(bot, "stronghold", portal.position);
    await executeAction(
      bot,
      { type: "goto", x: portal.position.x, y: portal.position.y, z: portal.position.z, range: 2 },
      mcData
    );
    // Only EMPTY frames. A filled frame already holds its eye; clicking it
    // again spends a spare or places the eye into the wrong cell.
    const frames = bot.findBlocks({
      matching: (b) => frameNeedsEye(b),
      maxDistance: 16,
      count: 12,
    });
    for (const fp of frames) {
      if (countItem(bot, "ender_eye") < 1) break;
      await executeAction(
        bot,
        { type: "use_block", block: "end_portal_frame", item: "ender_eye", x: fp.x, y: fp.y, z: fp.z },
        mcData
      );
    }
    const open = bot.findBlock({ matching: (b) => b?.name === "end_portal", maxDistance: 12 });
    if (open) {
      const gated = await endGate(bot, mcData, state, log);
      if (gated) return gated;
      await executeAction(bot, { type: "goto", x: open.position.x, y: open.position.y, z: open.position.z, range: 0.5 }, mcData);
      await sleep(5000);
      return { ok: true, phase: "stronghold", message: "entered end", milestone: "ENTER_END" };
    }
    return { ok: true, phase: "stronghold", message: "at frames", milestone: "STRONGHOLD" };
  }
  // inside the stronghold footprint: walk corridors around the fix
  const p = bot.entity.position;
  const cx = sh.est?.x ?? p.x;
  const cz = sh.est?.z ?? p.z;
  const bricks = bot.findBlocks({ matching: (b) => b && /stone_bricks$/.test(b.name), maxDistance: 32, count: 40 })
    .filter((v) => Math.hypot(v.x - p.x, v.z - p.z) > 8);
  const pick = bricks.length ? bricks[Math.floor(Math.random() * bricks.length)] : null;
  const tx = pick ? pick.x : cx + (Math.random() - 0.5) * 60;
  const tz = pick ? pick.z : cz + (Math.random() - 0.5) * 60;
  await executeAction(bot, { type: "goto", x: tx, y: pick ? pick.y + 1 : p.y, z: tz, range: 3, timeoutMs: 60000 }, mcData).catch(() => ({}));
  return { ok: true, phase: "stronghold", message: "search stronghold rooms" };
}

async function phaseDragon(bot, mcData, state, log) {
  const dragon = Object.values(bot.entities).find((e) => /dragon/i.test(mobName(e)));
  if (!dragon) {
    // Dragon outside tracking range is not a kill. Hold the fountain (the
    // perch and the exit portal are both at 0,0) and break any crystal that
    // is already loaded. The phase flips to clear only once end_portal
    // blocks exist — see detectPhase.
    const crystal = Object.values(bot.entities).find((e) => mobName(e) === "end_crystal");
    if (crystal) {
      await executeAction(bot, { type: "attack", name: "end_crystal", maxDurationMs: 10000, maxDistance: 64 }, mcData).catch(() => ({}));
      return { ok: true, phase: "dragon", message: "crystal while the dragon is unloaded" };
    }
    const p = bot.entity.position;
    if (Math.hypot(p.x, p.z) > 24) {
      const y = p.y < 40 ? 70 : p.y;
      await executeAction(bot, { type: "goto", x: 0, y, z: 0, range: 8, timeoutMs: 60000 }, mcData).catch(() => ({}));
    }
    return { ok: true, phase: "dragon", message: "holding the fountain for the dragon" };
  }
  state.boss = state.boss || { allowStickTp: false };
  state.boss.allowStickTp = false;
  await bossCombatTick(bot, dragon, state.boss, log);
  // crystals
  const crystal = Object.values(bot.entities).find((e) => mobName(e) === "end_crystal");
  if (crystal) {
    await executeAction(bot, { type: "attack", name: "end_crystal", maxDurationMs: 10000, maxDistance: 48 }, mcData);
  }
  return { ok: true, phase: "dragon", message: "fighting dragon", milestone: "DRAGON_FIGHT" };
}

/**
 * Post-dragon: the run is only complete once the bot has gone through the
 * exit portal (credits roll) and respawned in the overworld. Walks to the
 * end fountain's `end_portal` blocks and drops in; the runner watches the
 * dimension flip for the CREDITS milestone.
 */
async function phaseExitPortal(bot, mcData, state, log) {
  const dim = String(bot.game?.dimension || "");
  if (!/end/i.test(dim)) {
    return { ok: true, phase: "credits", message: "respawned overworld — credits done", milestone: "CREDITS" };
  }
  state.exit = state.exit || {};
  const portal = bot.findBlock({ matching: (b) => b && b.name === "end_portal", maxDistance: 96 });
  if (!portal) {
    // The exit fountain sits at the island center — get it in render range.
    const p = bot.entity.position;
    if (Math.hypot(p.x, p.z) > 14) {
      await executeAction(bot, { type: "goto", x: 0, y: p.y, z: 0, range: 10, timeoutMs: 90000 }, mcData);
    }
    return { ok: true, phase: "exit_portal", message: "seeking exit portal" };
  }
  const pp = portal.position;
  state.exit.portalPos = { x: pp.x, y: pp.y, z: pp.z };
  const center = new Vec3(pp.x + 0.5, pp.y + 0.5, pp.z + 0.5);
  const d = bot.entity.position.distanceTo(center);
  if (d < 2.2) {
    // Pathfinder refuses standing inside a portal cell — hop into the mouth.
    state.exitTouched = Date.now();
    await bot.lookAt(center.offset(0, -0.4, 0), true);
    bot.setControlState("jump", true);
    bot.setControlState("forward", true);
    await new Promise((r) => setTimeout(r, 1100));
    bot.setControlState("jump", false);
    bot.setControlState("forward", false);
    return { ok: true, phase: "exit_portal", message: "entering exit portal" };
  }
  const r = await executeAction(
    bot,
    { type: "goto", x: pp.x, y: pp.y, z: pp.z, range: 1.5, timeoutMs: 90000 },
    mcData
  );
  return { ok: r.ok, phase: "exit_portal", message: r.ok ? "at exit portal rim" : `goto portal: ${r.message || "?"}` };
}

/* ---------------------------------------------------------------------------
 * Post-dragon epilogue: optional boss objectives (wither, warden).
 * Each is a small state machine driven one step per call. The actual fight
 * reuses bossCombatTick — same machinery as the dragon phase.
 * ------------------------------------------------------------------------ */

export const BOSS_OBJECTIVES = new Set(["dragon", "wither", "warden"]);

function bossEntity(bot, name) {
  return Object.values(bot.entities).find((e) => e && e !== bot.entity && mobName(e) === name);
}

/** Dropped-item entity by item name — proof-of-kill for boss drops. */
function droppedItemEntity(bot, mcData, names) {
  const set = new Set(names);
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e === bot.entity || e.name !== "item") continue;
    const metas = Array.isArray(e.metadata) ? e.metadata : Object.values(e.metadata || {});
    for (const m of metas) {
      const id = m?.itemId ?? m?.item_id;
      if (id == null) continue;
      const n = mcData.itemsById?.[id]?.name || mcData.items?.[id]?.name || "";
      if (set.has(n)) return e;
    }
  }
  return null;
}

async function enterPortal(bot, mcData) {
  const portals = bot.findBlocks({ matching: (b) => b?.name === "nether_portal", maxDistance: 96, count: 16 });
  if (!portals.length) return { ok: false, message: "no portal" };
  // stand ON the lowest portal block — the walkable floor of the interior.
  // (goto range 1 stopped at the rim and side-on approaches hit the frame)
  const floorPos = portals.reduce((a, b) => (b.y < a.y ? b : a));
  // remember the lit portal's spot — a later death must find it again
  portalSiteRecord(floorPos, bot);
  await executeAction(
    bot,
    { type: "goto", x: floorPos.x, y: floorPos.y, z: floorPos.z, range: 0, timeoutMs: 60000 },
    mcData
  ).catch(() => {});
  // still not crossed: drive through the portal along each horizontal axis —
  // only the two face directions actually work, the frame walls the others
  const center = floorPos.offset(0.5, 0.5, 0.5);
  for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    if (/nether/i.test(String(bot.game?.dimension || ""))) break;
    const approach = center.offset(dx * 2.5, 0, dz * 2.5);
    await executeAction(
      bot,
      { type: "goto", x: approach.x, y: approach.y - 1, z: approach.z, range: 1, timeoutMs: 15000 },
      mcData
    ).catch(() => {});
    await bot.lookAt(center.offset(0, 0.4, 0), true).catch(() => {});
    bot.setControlState("jump", true);
    bot.setControlState("forward", true);
    // stop INSIDE the portal: walking straight through only spends <1s in the
    // blocks — the 4s teleport timer needs the bot standing still inside
    for (let t = 0; t < 20; t++) {
      await sleep(200);
      const me = bot.entity.position;
      const inside = bot.blockAt(me.floored())?.name === "nether_portal" || bot.blockAt(me.floored().offset(0, 1, 0))?.name === "nether_portal";
      if (inside || me.distanceTo(center) < 0.7) break;
    }
    bot.setControlState("jump", false);
    bot.setControlState("forward", false);
    await sleep(5000); // ~4s standing inside = teleport
  }
  // on the nether side the bot materializes INSIDE the return portal — walk
  // AWAY from the portal blocks (wall-embedded twins defeat a blind forward
  // walk) or the teleport cooldown ends and it bounces back to the overworld
  if (/nether/i.test(String(bot.game?.dimension || ""))) {
    // client unloads all chunks on dimension change — without this wait,
    // findBlock sees nothing and the bot stands inside the portal until the
    // teleport cooldown bounces it back to the overworld
    await bot.waitForChunksToLoad().catch(() => {});
    await sleep(500);
    const p0 = bot.entity.position;
    console.log(`[portaldbg] after-cross dim=${bot.game?.dimension} pos=${p0.x.toFixed(1)},${p0.y.toFixed(1)},${p0.z.toFixed(1)}`);
    for (let i = 0; i < 20; i++) {
      const ret = bot.findBlock({ matching: (b) => b?.name === "nether_portal", maxDistance: 2.5 });
      if (!ret) break;
      const me = bot.entity.position;
      const away = me.minus(ret.position.offset(0.5, 0.5, 0.5));
      away.y = 0;
      if (away.norm() < 0.01) away.set(1, 0, 0); // dead center — pick +x
      await bot.lookAt(me.plus(away.normalize()), true);
      bot.setControlState("forward", true);
      bot.setControlState("sprint", true);
      bot.setControlState("jump", true);
      await sleep(400);
    }
    bot.setControlState("forward", false);
    bot.setControlState("sprint", false);
    bot.setControlState("jump", false);
  }
  return { ok: /nether/i.test(String(bot.game?.dimension || "")), message: "portal crossed" };
}

async function wander(bot, mcData, radius = 48, dy = 0) {
  const p = bot.entity.position;
  const ang = Math.random() * Math.PI * 2;
  return executeAction(
    bot,
    {
      type: "goto",
      x: p.x + Math.cos(ang) * radius,
      y: p.y + dy,
      z: p.z + Math.sin(ang) * radius,
      range: 3,
      timeoutMs: 60000,
    },
    mcData
  );
}

/* --- Wither: 3 skulls + 4 soul sand → T-shape summon → fight ----------- */

async function witherPrepStep(bot, mcData, state, prep, log) {
  const skulls = countItem(bot, "wither_skeleton_skull");
  const souls = countItem(bot, "soul_sand") + countItem(bot, "soul_soil");
  const dim = String(bot.game?.dimension || "");
  const inNether = /nether/i.test(dim);

  // Proof of kill: the nether star must exist — a wither drifting out of
  // entity range is NOT a win.
  const star = droppedItemEntity(bot, mcData, ["nether_star"]) || countItem(bot, "nether_star") > 0;
  if (star) return { ok: true, done: true, message: "wither down", milestone: "WITHER_DOWN" };

  const wither = bossEntity(bot, "wither");
  if (wither) {
    prep.spawned = true;
    prep.lastPos = wither.position.clone();
    state.boss = state.boss || { allowStickTp: false };
    await bossCombatTick(bot, wither, state.boss, log);
    return { ok: true, message: "wither fight", milestone: "WITHER_FIGHT" };
  }
  if (prep.spawned && prep.lastPos) {
    // Out of tracking range, no star: it escaped — go back and re-engage
    const lp = prep.lastPos;
    const d = Math.hypot(lp.x - bot.entity.position.x, lp.z - bot.entity.position.z);
    if (d > 10) {
      await executeAction(
        bot,
        { type: "goto", x: lp.x, y: lp.y, z: lp.z, range: 6, timeoutMs: 60000 },
        mcData
      );
      return { ok: true, message: "return to wither" };
    }
    await wander(bot, mcData, 32);
    return { ok: true, message: "search escaped wither" };
  }

  if (skulls < 3) {
    if (!inNether) {
      const r = await enterPortal(bot, mcData);
      return { ok: r.ok, message: `skulls ${skulls}/3 — to nether (${r.message})` };
    }
    const skel = bossEntity(bot, "wither_skeleton") || Object.values(bot.entities).find((e) => mobName(e) === "wither_skeleton");
    if (skel) {
      await executeAction(bot, { type: "attack", name: "wither_skeleton", maxDurationMs: 25000, maxDistance: 24 }, mcData);
      return { ok: true, message: `hunt wither_skeleton (skulls ${skulls}/3)`, milestone: "WITHER_SKELETON" };
    }
    const brick = bot.findBlock({
      matching: (b) => b && (b.name === "nether_bricks" || b.name === "nether_brick_fence"),
      maxDistance: 64,
    });
    if (brick) {
      await executeAction(
        bot,
        { type: "goto", x: brick.position.x, y: brick.position.y, z: brick.position.z, range: 3, timeoutMs: 90000 },
        mcData
      );
      return { ok: true, message: `goto fortress (skulls ${skulls}/3)`, milestone: "FORTRESS" };
    }
    await wander(bot, mcData, 48);
    return { ok: true, message: `search fortress (skulls ${skulls}/3)` };
  }

  if (souls < 4) {
    if (!inNether) {
      const r = await enterPortal(bot, mcData);
      return { ok: r.ok, message: `soul sand ${souls}/4 — to nether (${r.message})` };
    }
    const sand = bot.findBlock({
      matching: (b) => b && (b.name === "soul_sand" || b.name === "soul_soil"),
      maxDistance: 64,
    });
    if (sand) {
      await executeAction(
        bot,
        { type: "goto", x: sand.position.x, y: sand.position.y, z: sand.position.z, range: 2, timeoutMs: 60000 },
        mcData
      );
      await executeAction(bot, { type: "dig", block: "soul_sand", maxDistance: 8 }, mcData).catch(() => {});
      return { ok: true, message: `dig soul sand ${souls}/4`, milestone: "SOUL_SAND" };
    }
    await wander(bot, mcData, 48);
    return { ok: true, message: `search soul sand ${souls}/4` };
  }

  // Summon: go to overworld open ground, then build T + skulls
  if (inNether) {
    const r = await enterPortal(bot, mcData);
    return { ok: r.ok, message: `to overworld for summon (${r.message})`, milestone: "WITHER_MATERIALS" };
  }

  if (!prep.summonPos) {
    const p = bot.entity.position.floored();
    // build at +3x from bot on ground level
    prep.summonPos = { x: p.x + 3, y: p.y, z: p.z };
    // make sure there's air above ground
    for (let dy = 0; dy <= 3; dy++) {
      const b = bot.blockAt(new Vec3(prep.summonPos.x, prep.summonPos.y + 1 + dy, prep.summonPos.z));
      if (b && !["air", "cave_air", "void_air", "grass", "short_grass", "tall_grass", "snow"].includes(b.name)) {
        prep.summonPos.x += 4;
        dy = -1;
        if (prep.summonPos.x > p.x + 20) {
          prep.summonPos.x = p.x - 3;
          prep.summonPos.z += 4;
        }
      }
    }
    prep.placed = 0;
  }

  const sp = prep.summonPos;
  // T-shape: bottom center + top row of 3, skulls on the top 3
  const layout = [
    { item: "soul_sand", x: sp.x, y: sp.y, z: sp.z },
    { item: "soul_sand", x: sp.x - 1, y: sp.y + 1, z: sp.z },
    { item: "soul_sand", x: sp.x, y: sp.y + 1, z: sp.z },
    { item: "soul_sand", x: sp.x + 1, y: sp.y + 1, z: sp.z },
    { item: "wither_skeleton_skull", x: sp.x - 1, y: sp.y + 2, z: sp.z },
    { item: "wither_skeleton_skull", x: sp.x, y: sp.y + 2, z: sp.z },
    { item: "wither_skeleton_skull", x: sp.x + 1, y: sp.y + 2, z: sp.z },
  ];
  const wantName = (l) => (l.item === "soul_sand" ? ["soul_sand", "soul_soil"] : ["wither_skeleton_skull"]);
  let missing = null;
  for (const l of layout) {
    const b = bot.blockAt(new Vec3(l.x, l.y, l.z));
    if (!b || !wantName(l).includes(b.name)) {
      missing = l;
      break;
    }
  }
  if (!missing) {
    prep.spawned = true; // last skull placed → wither spawns next tick
    return { ok: true, message: "wither summoned!", milestone: "WITHER_SUMMON" };
  }
  const cur = bot.blockAt(new Vec3(missing.x, missing.y, missing.z));
  if (cur && !["air", "cave_air", "void_air", "short_grass", "tall_grass", "snow"].includes(cur.name)) {
    await executeAction(bot, { type: "dig", x: missing.x, y: missing.y, z: missing.z }, mcData).catch(() => {});
  }
  const r = await executeAction(
    bot,
    { type: "place", item: missing.item, x: missing.x, y: missing.y, z: missing.z, face: "top" },
    mcData
  );
  return { ok: r.ok, message: `summon ${missing.item} @${missing.x},${missing.y},${missing.z}: ${r.message}` };
}

/* --- Warden: find deep dark sculk, trigger shrieker → fight ------------ */

async function wardenPrepStep(bot, mcData, state, prep, log) {
  // Proof of kill: warden always drops a sculk catalyst.
  const catalyst =
    droppedItemEntity(bot, mcData, ["sculk_catalyst"]) || countItem(bot, "sculk_catalyst") > 0;
  if (catalyst) return { ok: true, done: true, message: "warden down", milestone: "WARDEN_DOWN" };

  const warden = bossEntity(bot, "warden");
  if (warden) {
    prep.spawned = true;
    prep.lastPos = warden.position.clone();
    state.boss = state.boss || { allowStickTp: false };
    await bossCombatTick(bot, warden, state.boss, log);
    return { ok: true, message: "warden fight", milestone: "WARDEN_FIGHT" };
  }
  if (prep.spawned && prep.lastPos) {
    // Out of range without a kill drop: it burrowed away — re-approach.
    const lp = prep.lastPos;
    const d = Math.hypot(lp.x - bot.entity.position.x, lp.z - bot.entity.position.z);
    if (d > 10) {
      await executeAction(
        bot,
        { type: "goto", x: lp.x, y: lp.y, z: lp.z, range: 6, timeoutMs: 60000 },
        mcData
      );
      return { ok: true, message: "return to warden" };
    }
    await wander(bot, mcData, 32, -6);
    return { ok: true, message: "search burrowed warden" };
  }

  // Find a sculk shrieker/sensor — deep dark markers
  const shrieker = bot.findBlocks({
    matching: (b) => b && (b.name === "sculk_shrieker" || b.name === "sculk_sensor" || b.name === "sculk_catalyst"),
    maxDistance: 64,
    count: 4,
  });
  if (shrieker.length) {
    const t = shrieker[0];
    const d = t.distanceTo(bot.entity.position);
    if (d > 6) {
      await executeAction(bot, { type: "goto", x: t.x, y: t.y, z: t.z, range: 4, timeoutMs: 90000 }, mcData);
      return { ok: true, message: "approach sculk", milestone: "DEEP_DARK" };
    }
    // Agitate: stomp/jump on/near the sensor — vibrations shriek the shrieker;
    // ~4 shrieks summon the warden.
    prep.agitations = (prep.agitations || 0) + 1;
    bot.setControlState("sprint", true);
    bot.setControlState("jump", true);
    await sleep(1500);
    bot.setControlState("jump", false);
    // step back and forth over the sculk
    await executeAction(bot, { type: "goto", x: t.x, y: t.y + 1, z: t.z, range: 1, timeoutMs: 10000 }, mcData).catch(() => {});
    const p = bot.entity.position;
    await executeAction(
      bot,
      { type: "goto", x: p.x + (prep.agitations % 2 ? 3 : -3), y: p.y, z: p.z + (prep.agitations % 2 ? -3 : 3), range: 1, timeoutMs: 10000 },
      mcData
    ).catch(() => {});
    bot.setControlState("sprint", false);
    await sleep(3500);
    const w = bossEntity(bot, "warden");
    if (w) {
      prep.spawned = true;
      return { ok: true, message: "warden summoned!", milestone: "WARDEN_SUMMON" };
    }
    return { ok: true, message: `agitate sculk (x${prep.agitations})` };
  }

  // Descend + wander: deep dark lives under mountains below y≈0
  prep.searchSteps = (prep.searchSteps || 0) + 1;
  const y = bot.entity.position.y;
  const dy = y > -8 && prep.searchSteps % 3 === 1 ? -16 : 0;
  await wander(bot, mcData, 56, dy);
  return { ok: true, message: `search deep dark (y=${Math.floor(y)}, try ${prep.searchSteps})`, milestone: prep.searchSteps === 1 ? "DEEP_DARK_SEARCH" : null };
}

/**
 * One step toward an epilogue boss objective ("wither" | "warden").
 * Returns { ok, done?, message, milestone? }. Call once per loop AFTER the
 * dragon is down; the function also drives the boss fight itself.
 */
export async function bossObjectiveStep(bot, mcData, state, objective, log = () => {}) {
  if (!bot?.entity) return { ok: false, message: "no entity" };
  state.bossPrep = state.bossPrep || {};
  const prep = state.bossPrep[objective] || (state.bossPrep[objective] = {});
  try {
    if (objective === "wither") return await witherPrepStep(bot, mcData, state, prep, log);
    if (objective === "warden") return await wardenPrepStep(bot, mcData, state, prep, log);
    return { ok: false, message: `unknown boss objective ${objective}` };
  } catch (err) {
    return { ok: false, message: `${objective} crash: ${err?.message || err}` };
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
