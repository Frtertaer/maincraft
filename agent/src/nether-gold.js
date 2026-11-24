import { Vec3 } from "vec3";
import { executeAction } from "./actions.js";

const AIR = new Set(["air", "cave_air", "void_air"]);

// One worn gold piece pacifies piglins. Boots are the cheap craft (4);
// a helmet (5) is optional and only after boots already exist.
export function goldArmorPlan({ nuggets = 0, ingots = 0, boots = 0, helmet = 0, wearing = false } = {}) {
  if (wearing) return "done";
  if (boots > 0 && helmet <= 0 && ingots >= 5) return "craft_helmet";
  if (boots > 0 || helmet > 0) return "equip";
  if (ingots >= 4) return "craft_boots";
  if (nuggets >= 9) return "craft_ingot";
  return "mine";
}

function bound(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function countNamed(bot, name) {
  let n = 0;
  const seen = new Set();
  const add = (it) => {
    if (!it || it.name !== name) return;
    const id = it.slot != null ? `s${it.slot}` : it;
    if (seen.has(id)) return;
    seen.add(id);
    n += Number(it.count) || 1;
  };
  try {
    for (const it of bot.inventory?.items?.() || []) add(it);
  } catch {
    /* bag unreadable */
  }
  const slots = bot.inventory?.slots;
  if (slots) for (let s = 5; s <= 8; s++) add(slots[s]);
  return n;
}

function wearingGold(bot) {
  const slots = bot.inventory?.slots;
  if (!slots) return false;
  for (let s = 5; s <= 8; s++) {
    if (String(slots[s]?.name || "").startsWith("golden_")) return true;
  }
  return false;
}

function goldSnapshot(bot) {
  return {
    nuggets: countNamed(bot, "gold_nugget"),
    ingots: countNamed(bot, "gold_ingot"),
    boots: countNamed(bot, "golden_boots"),
    helmet: countNamed(bot, "golden_helmet"),
    wearing: wearingGold(bot),
  };
}

function findItem(bot, name) {
  try {
    return (bot.inventory?.items?.() || []).find((i) => i && i.name === name) || null;
  } catch {
    return null;
  }
}

function blaze(ok, message, done) {
  return { ok: !!ok, phase: "blaze", message, done: !!done };
}

async function closeUi(bot) {
  const win = bot.currentWindow;
  if (!win || win === bot.inventory) return;
  try {
    bot.closeWindow(win);
  } catch {
    /* already closed */
  }
}

async function equipNamed(bot, name, dest) {
  const item = findItem(bot, name);
  if (!item || typeof bot.equip !== "function") return false;
  await closeUi(bot);
  await bound(Promise.resolve(bot.equip(item, dest)), 6000);
  return true;
}

function solidFloor(block) {
  if (!block || AIR.has(block.name)) return false;
  if (/lava|water|fire|magma|bubble|kelp|seagrass|campfire/.test(block.name || "")) return false;
  if (block.boundingBox && block.boundingBox !== "block") return false;
  return true;
}

function tableSpot(bot) {
  const pos = bot.entity?.position;
  if (!pos) return null;
  const feet = typeof pos.floored === "function"
    ? pos.floored()
    : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [dx, dz] of dirs) {
    const target = feet.offset(dx, 0, dz);
    const at = bot.blockAt?.(target);
    const below = bot.blockAt?.(target.offset(0, -1, 0));
    if (at && AIR.has(at.name) && solidFloor(below)) return target;
  }
  return null;
}

async function ensureTable(bot, mcData) {
  const near = bot.findBlock?.({
    matching: (b) => b && b.name === "crafting_table",
    maxDistance: 6,
  });
  if (near) return near;
  if (!findItem(bot, "crafting_table")) return null;
  const target = tableSpot(bot);
  if (!target) return null;
  const placed = await executeAction(
    bot,
    { type: "place", item: "crafting_table", x: target.x, y: target.y, z: target.z, face: "top" },
    mcData
  ).catch(() => ({ ok: false }));
  if (placed?.ok) return bot.blockAt?.(target) || target;
  const below = bot.blockAt?.(target.offset(0, -1, 0));
  const carried = findItem(bot, "crafting_table");
  if (!below || !carried) return null;
  try {
    await closeUi(bot);
    await bound(Promise.resolve(bot.equip(carried, "hand")), 4000);
    await bound(Promise.resolve(bot.placeBlock(below, new Vec3(0, 1, 0))), 5000);
  } catch {
    return null;
  }
  return bot.findBlock?.({
    matching: (b) => b && b.name === "crafting_table",
    maxDistance: 6,
  }) || bot.blockAt?.(target) || null;
}

async function craftPiece(bot, mcData, item, count) {
  await ensureTable(bot, mcData);
  return executeAction(bot, { type: "craft", item, count }, mcData).catch((err) => ({
    ok: false,
    message: err?.message || String(err),
  }));
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") {
    try {
      return a.distanceTo(b);
    } catch {
      /* plain coords */
    }
  }
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
}

function mobName(entity) {
  return String(entity?.name || entity?.displayName || "")
    .toLowerCase()
    .replace(/^minecraft:/, "")
    .replace(/ /g, "_");
}

function piglinNear(bot, pos) {
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const name = mobName(e);
    if (name !== "piglin" && name !== "piglin_brute") continue;
    if (dist(pos, e.position) <= 10) return true;
  }
  return false;
}

async function equipPick(bot) {
  const items = (() => {
    try {
      return bot.inventory?.items?.() || [];
    } catch {
      return [];
    }
  })();
  const pick = items.find((i) => i?.name === "diamond_pickaxe")
    || items.find((i) => i?.name === "iron_pickaxe")
    || items.find((i) => typeof i?.name === "string" && i.name.endsWith("_pickaxe"));
  if (!pick || bot.heldItem?.name === pick.name) return;
  try {
    await closeUi(bot);
    await bound(Promise.resolve(bot.equip(pick, "hand")), 6000);
  } catch {
    /* dig still tries to seat a pick */
  }
}

function droppedName(entity) {
  try {
    return entity?.getDroppedItem?.()?.name || "";
  } catch {
    return "";
  }
}

async function scoopNuggets(bot, mcData, t0) {
  // actions.js has no item-pickup verb — walk onto the drop.
  const drops = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || !bot.entity?.position) continue;
    if (droppedName(e) !== "gold_nugget") continue;
    const d = dist(bot.entity.position, e.position);
    if (d > 8) continue;
    drops.push({ e, d });
  }
  drops.sort((a, b) => a.d - b.d);
  for (const { e } of drops.slice(0, 2)) {
    if (Date.now() - t0 > 16000) break;
    await executeAction(
      bot,
      { type: "goto", x: e.position.x, y: e.position.y, z: e.position.z, range: 1, timeoutMs: 3000 },
      mcData
    ).catch(() => null);
  }
}

async function mineOre(bot, mcData) {
  const t0 = Date.now();
  const me = bot.entity?.position;
  const feet = me && (typeof me.floored === "function"
    ? me.floored()
    : new Vec3(Math.floor(me.x), Math.floor(me.y), Math.floor(me.z)));
  // run_20261121_1531: the 32m/count32 findBlocks scan cost ~3.5s SYNC per
  // call (every 6-9s tick-drift spike ended ~3.5s after "[nether-gold]
  // mine") and still dug nothing — the dig leash was 4.2m all along, so
  // 234/394 loop iterations ended as "dug nuggets=5" no-ops that claimed
  // the step and starved travel. Probe the actual reach straight through
  // blockAt (~405 cells, no chunk scan) instead.
  const positions = [];
  if (feet) {
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        for (let dy = -1; dy <= 4; dy++) {
          if (dx * dx + dy * dy + dz * dz > 4.2 * 4.2) continue;
          const b = bot.blockAt?.(feet.offset(dx, dy, dz));
          if (b && b.name === "nether_gold_ore") positions.push(b.position || feet.offset(dx, dy, dz));
        }
      }
    }
  }
  if (!positions.length) return blaze(false, "no nether_gold_ore in reach", false);
  // Faces that already failed a verified dig stay poison for 60s — a face
  // the dig action cannot break must not be re-swung every step.
  bot._oreFail = bot._oreFail || new Map();
  const now = Date.now();
  const safe = positions
    .filter((p) => p && !piglinNear(bot, p))
    .filter((p) => {
      const t = bot._oreFail.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`);
      return !(t != null && now - t < 60000);
    })
    .map((p) => ({ p, d: dist(me, p) }))
    .sort((a, b) => a.d - b.d);
  if (!safe.length) return blaze(false, "nether gold ore guarded", false);
  await equipPick(bot);
  const tried = new Set();
  let dug = 0;
  for (const { p } of safe) {
    if (dug >= 4) break;
    if (Date.now() - t0 > 12000) break;
    const block = bot.blockAt?.(p);
    const x = Math.floor(block?.position?.x ?? p.x);
    const y = Math.floor(block?.position?.y ?? p.y);
    const z = Math.floor(block?.position?.z ?? p.z);
    const key = `${x},${y},${z}`;
    if (tried.has(key)) continue;
    tried.add(key);
    if (block && block.name && block.name !== "nether_gold_ore") continue;
    if (piglinNear(bot, block?.position || p)) continue;
    // run_20261121_0131: digging ore 30m out sent the goto over a rim into
    // the lava sea. Only mine what is already in arm's reach — the climb
    // and tunnel legs keep surfacing new ore as they travel.
    if (dist(me, { x, y, z }) > 4.2) continue;
    const left = 15000 - (Date.now() - t0);
    if (left < 3500) break;
    const d = await executeAction(
      bot,
      { type: "dig", x, y, z, timeoutMs: Math.min(8000, left) },
      mcData
    ).catch(() => null);
    // 19,41,10: an unreachable ore face returned ok:true forever with
    // nuggets=0. A dig counts only when the cell verifiably stopped being
    // ore; anything else poisons the face for a minute via _oreFail.
    const after = bot.blockAt?.(new Vec3(x, y, z));
    if (d?.ok !== false && after && after.name !== "nether_gold_ore") {
      dug += 1;
    } else {
      bot._oreFail.set(key, Date.now());
    }
  }
  const held = countNamed(bot, "gold_nugget");
  await scoopNuggets(bot, mcData, t0);
  const n = countNamed(bot, "gold_nugget");
  // Only real work claims the caller's step: a verified break, or nuggets
  // actually picked off the ground. Everything else falls through to the
  // travel step (and can arm the forfeit) behind the /guarded/ message —
  // the old unconditional "dug nuggets=" claim was the livelock.
  if (dug > 0 || n > held) {
    return blaze(true, `nether gold ore dug nuggets=${n}`, false);
  }
  return blaze(false, "nether gold ore guarded", false);
}

export async function ensureNetherGoldArmor(bot, mcData, log) {
  const snap = goldSnapshot(bot);
  // Already pacified — fortress travel can start. No barter stockpile here.
  if (snap.wearing) return blaze(true, "gold armor on", true);
  const plan = goldArmorPlan(snap);
  if (typeof log === "function") log(`[nether-gold] ${plan}`);
  if (plan === "done") return blaze(true, "gold armor on", true);

  if (plan === "equip") {
    try {
      if (findItem(bot, "golden_boots")) await equipNamed(bot, "golden_boots", "feet");
      else if (findItem(bot, "golden_helmet")) await equipNamed(bot, "golden_helmet", "head");
    } catch {
      /* stay unarmored this tick */
    }
    const on = wearingGold(bot);
    // Caller contract (progression.js): only a message with done===false
    // claims the step — a failed equip returning done:false retried the
    // same broken action every iteration and starved travel. done:true
    // falls through, same convention as "gold armor on".
    if (!on) return { ok: false, done: true, message: "equipped gold armor" };
    return blaze(true, "equipped gold armor", true);
  }

  if (plan === "craft_ingot") {
    const count = Math.min(4, Math.floor(countNamed(bot, "gold_nugget") / 9));
    if (count < 1) return { ok: false, done: true, message: "nuggets to ingots" };
    const crafted = await craftPiece(bot, mcData, "gold_ingot", count);
    if (!crafted?.ok) return { ok: false, done: true, message: "nuggets to ingots" };
    return blaze(true, "nuggets to ingots", false);
  }

  if (plan === "craft_boots") {
    const crafted = await craftPiece(bot, mcData, "golden_boots", 1);
    if (crafted?.ok) {
      try {
        await equipNamed(bot, "golden_boots", "feet");
      } catch {
        /* next tick equips from the bag */
      }
    }
    const on = wearingGold(bot);
    if (!(crafted?.ok && on)) return { ok: false, done: true, message: "golden_boots" };
    return blaze(true, "golden_boots", true);
  }

  if (plan === "craft_helmet") {
    if (!((snap.boots > 0 || snap.wearing) && snap.ingots >= 5)) return { ok: false, done: true, message: "golden_helmet" };
    const crafted = await craftPiece(bot, mcData, "golden_helmet", 1);
    try {
      if (findItem(bot, "golden_helmet")) await equipNamed(bot, "golden_helmet", "head");
      if (!wearingGold(bot) && findItem(bot, "golden_boots")) await equipNamed(bot, "golden_boots", "feet");
    } catch {
      /* piece stays in the bag */
    }
    const on = wearingGold(bot);
    if (!(!!crafted?.ok || on)) return { ok: false, done: true, message: "golden_helmet" };
    return blaze(true, "golden_helmet", on);
  }

  // A forfeit is sticky — otherwise every fifth step still burns ~15s of
  // dead swings. Fresh nuggets/ingots picked up along a tunnel leg clear
  // it and the craft plan takes over again.
  if (bot._goldForfeit && snap.nuggets < 1 && snap.ingots < 1) {
    // run 044623: a basalt-deltas dry hole stayed forfeited through a biome
    // change — wart forest/wastes ore scrolled past unmined while the step
    // went dark. >=40m from the forfeit spot with gold armor still not worn
    // (snap.wearing is already false past the check above) earns a retry.
    const pos = bot.entity?.position;
    const fp = bot._goldForfeitPos;
    const far = !!(pos && fp && dist(pos, fp) >= 40);
    if (!(far && !snap.wearing)) return blaze(true, "gold hunt forfeited", true);
    if (typeof log === "function") log(`[nether-gold] forfeit lifted ${Math.round(dist(pos, fp))}m out — retrying ore`);
  }
  bot._goldForfeit = false;
  bot._goldForfeitPos = null;
  const mined = await mineOre(bot, mcData);
  // 19,41,10: ore inside 32m but every pass came back nuggets=0 — the
  // faces were unreachable and the drops burn in the rim lava. Claiming
  // the step forever starves the fortress hunt; five dry calls forfeit
  // the armor errand (tunnel legs still surface fresh ore on the way).
  if (/\bnuggets=0\b/.test(String(mined?.message || ""))) {
    bot._goldDry = (bot._goldDry || 0) + 1;
    if (bot._goldDry >= 5) {
      bot._goldDry = 0;
      bot._goldForfeit = true;
      // run 044623: remember where the ore went dry — 40m of travel under
      // a new biome lifts the forfeit (checked at the top of this step)
      const gp = bot.entity?.position;
      bot._goldForfeitPos = gp && Number.isFinite(gp.x) ? { x: gp.x, y: gp.y, z: gp.z } : null;
      return blaze(true, "gold hunt dry — unarmored", true);
    }
  } else {
    bot._goldDry = 0;
  }
  return mined;
}
