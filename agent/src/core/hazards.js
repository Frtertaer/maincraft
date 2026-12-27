import { Vec3 } from "vec3";
import { bump } from "../runstate.js";

// Core hazard geometry: wet/flood routing, cliff columns, and the nether
// cliff control lock. Leaf module — imports only vec3 and runstate.

// -- Bucket source/swap predicates ------------------------------------------
// 1.21.1 fluid states carry `level` inside the block state (0=source,
// 1-7 flowing, 8-15 falling). stateProperties||getProperties() is that
// field; `metadata===0` is a legacy id that no longer means "source" and
// false-positives on cells the server refuses to scoop.
export function fluidLevelOf(block) {
  const p = block?.stateProperties || block?.getProperties?.() || {};
  const n = Number(p.level);
  return Number.isFinite(n) ? n : null;
}

export function isWaterSource(block) {
  return block?.name === "water" && fluidLevelOf(block) === 0;
}

export function isLavaSource(block) {
  return block?.name === "lava" && fluidLevelOf(block) === 0;
}

// run 071413 pick-stone reserve: the cobble family are pick HEADS first —
// a stone_pickaxe recraft needs 3 (a reserve of 12 = three backups plus
// the one being worn out). Once the family runs <=12 while soft fill
// still rides the bag, every spend pool (pathfinder scaffolds, defensive
// walls) must stop seeing them or a bridge leg decks away the last
// recraft material — the run held blackstone x54, spent it all on
// covers/walls, and ended with 0 pickaxes.
export const PICK_STONE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
// fills the scaffold pool can actually serve after the gate — these are
// the non-pick-stone ids setupMovements seeds/pushes (dirt + the nether
// pair). planks/soul_soil are wall-usable but never scaffold pool.
export const PICK_STONE_ALT_RE = /^(netherrack|basalt|dirt)$/;

export function pickStoneReserveLow(bot) {
  let stone = 0;
  let alt = 0;
  try {
    for (const it of bot.inventory?.items?.() || []) {
      if (!it) continue;
      if (PICK_STONE_RE.test(it.name)) stone += it.count || 0;
      else if (PICK_STONE_ALT_RE.test(it.name)) alt += it.count || 0;
    }
  } catch {
    return false;
  }
  return stone <= 12 && alt > 0;
}

export const WET_BLOCK = /water|kelp|seagrass|bubble_column/;
export const PASSABLE_BLOCK = /^(air|cave_air|void_air|short_grass|tall_grass|grass|fern|snow|vine|dead_bush)$/;

// A marked flood zone is strictly 3D: it vetoes a goal only when the goal
// sits inside its radius horizontally AND within ~6 of the depth where the
// water was actually met. A surface basin (y≈62) must not bar the dry
// stope levels under it — run 074734 stacked 356 wet_goals_rejected while
// strip-mining at y=3..18 beneath a marked lake. Zones registered without
// a recorded y (legacy marks) keep the old 2D-only match so an aged mark
// still protects instead of going silent.
export const FLOOD_ZONE_YBAND = 6;

// Single place for the zone rule — exported so progression.js applies the
// same band to marks it keeps on `state` (state.floodZone mirrors into
// bot._floodZone at every step boundary).
export function floodZoneHit(f, x, z, y = null) {
  if (!f || !Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Number.isFinite(y) && Number.isFinite(f.y) && Math.abs(y - f.y) > FLOOD_ZONE_YBAND) return false;
  return Math.hypot(x - f.x, z - f.z) < (Number.isFinite(f.r) ? f.r : 24);
}

function floodZoneAt(bot, x, z, y = null) {
  const fz = bot?._floodZone;
  if (floodZoneHit(fz, x, z, y)) return fz;
  // fine-grained swim-stall marks: each entry is a spot the bot physically
  // failed to leave (a 2-high shore, a wedged column) — much tighter than
  // the whole-basin guess in _floodZone, and just as worth routing around
  return (bot?._floodZones || []).find((f) => floodZoneHit(f, x, z, y)) || null;
}

export function inFlood(bot, x, z, y = null) {
  return floodZoneAt(bot, x, z, y) != null;
}

function standingWet(bot, x, y, z) {
  for (let dy = 1; dy >= -2; dy--) {
    const b = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y) + dy, Math.floor(z)));
    if (!b || PASSABLE_BLOCK.test(b.name || "")) continue;
    return WET_BLOCK.test(b.name || "");
  }
  return false;
}

function deepWet(bot, x, y, z) {
  const feet = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  const under = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y) - 1, Math.floor(z)));
  return !!(feet && WET_BLOCK.test(feet.name || "") && under && WET_BLOCK.test(under.name || ""));
}

function shoreBeyond(bot, x, y, z, dx, dz) {
  const len = Math.hypot(dx, dz) || 1;
  for (let s = 2; s <= 6; s += 2) {
    const sx = x + (dx / len) * s;
    const sz = z + (dz / len) * s;
    if (!standingWet(bot, sx, y, sz) && !inFlood(bot, sx, sz, y)) return true;
  }
  return false;
}

// A surface goal is forbidden when it is deep water, a wide wet ray, or a
// step into a marked basin. One-block wading is allowed only when a dry
// shore is already visible past that cell.
export function goalForbidden(bot, x, y, z) {
  if (!bot?.entity || typeof bot.blockAt !== "function") return false;
  const me = bot.entity.position;
  const destWet = standingWet(bot, x, y, z);
  // the 3D rule rides on the goal's own y — a basin marked at the surface
  // no longer vetoes a stope goal 40m under it, and a flooded-cave mark at
  // depth no longer vetoes walking the ground above
  const destZone = floodZoneAt(bot, x, z, y);
  const hereZone = floodZoneAt(bot, me.x, me.z, me.y);
  if (deepWet(bot, x, y, z)) return true;
  if (destZone && !hereZone) return true;
  if (destZone && hereZone) {
    // inside the marked water the only free moves are the ones that gain
    // distance from the destination zone's centre — sideways or inward
    // steps are treading, not leaving
    const here = Math.hypot(me.x - destZone.x, me.z - destZone.z);
    const there = Math.hypot(x - destZone.x, z - destZone.z);
    if (there < here + 1) return true;
  }
  if (destWet && !shoreBeyond(bot, x, y, z, x - me.x, z - me.z)) return true;
  const dist = Math.hypot(x - me.x, z - me.z);
  const steps = Math.max(1, Math.ceil(dist / 2));
  let wetRun = 0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = me.x + (x - me.x) * t;
    const py = me.y + (y - me.y) * t;
    const pz = me.z + (z - me.z) * t;
    if (deepWet(bot, px, py, pz)) return true;
    if (standingWet(bot, px, py, pz)) {
      wetRun += 1;
      if (wetRun >= 2) return true;
    } else wetRun = 0;
  }
  return false;
}

// Water anywhere along the march, not just at the destination. Samples the
// straight-line vector every ~4 blocks and probes TWO height bands at each
// stop: the overworld sea-level band (surface water always tops out at
// y≈62 — a trek leg issued at plateau height reads air at the route's own
// y and still drowns the march, which is why the old y±1 probe let the
// 215425 lake leg through with wet_goals_rejected=0) plus a band around
// the interpolated route height for elevated pools and cave water.
// Unloaded chunks read null and are skipped (can't judge what can't be
// seen). Returns the first wet point {x,y,z}, or null when the leg is dry.
export function routeWet(bot, x, y, z) {
  const me = bot.entity?.position;
  if (!me) return null;
  const dx = x - me.x;
  const dz = z - me.z;
  const len = Math.hypot(dx, dz);
  if (len < 8) return null;
  const n = Math.min(14, Math.floor(len / 4));
  const seaY = 62;
  // Both ends deep underground: the march never leaves the rock column, so
  // a surface lake tens of blocks overhead is not on the route — probing
  // the sea band there is exactly how a y≈62 pond vetoed every underground
  // leg in run 074734 (356 wet_goals_rejected mining y=3..18). Only the
  // route's own height band is checked; cave water and flooded aquifers at
  // the marching depth still veto the leg. The ±6 gap below the lowest sea
  // probe matches the flood-zone y band.
  const deepRoute = me.y < seaY - 2 - FLOOD_ZONE_YBAND && y < seaY - 2 - FLOOD_ZONE_YBAND;
  for (let i = 1; i <= n; i++) {
    const sx = Math.floor(me.x + (dx * i * 4) / len);
    const sz = Math.floor(me.z + (dz * i * 4) / len);
    const ry = Math.floor(me.y + ((y - me.y) * i * 4) / len);
    const bands = deepRoute ? [ry - 1, ry, ry + 1] : [seaY - 2, seaY - 1, seaY, seaY + 1, seaY + 2, ry - 1, ry, ry + 1];
    for (const sy of bands) {
      const b = bot.blockAt(new Vec3(sx, sy, sz));
      if (b && (b.waterlogged === true || b.getProperties?.().waterlogged === true || WET_BLOCK.test(b.name || "")))
        return { x: sx, y: sy, z: sz };
    }
  }
  return null;
}

// Wet-goal dedup: a blocked target re-issued every loop stacked 356
// rejects in one run while the bot idled — the counter exists to detect
// "every heading is a wall", not to recount one dead cell. Rejects of the
// same rounded goal cell count three times; after that the goal is refused
// cheaply (no rescan, no bump) with a distinct reason so the caller moves
// to a different heading. A different cell — or one successful goto —
// starts the count fresh.
export function wetGoalRejected(bot, x, y, z, msg) {
  const key = `${Math.round(x)},${Math.round(y)},${Math.round(z)}`;
  const wr = bot._wetGoalRej || (bot._wetGoalRej = { key: null, n: 0 });
  if (wr.key === key) wr.n += 1;
  else {
    wr.key = key;
    wr.n = 1;
  }
  if (wr.n > 3) {
    return { ok: false, reason: "wet_goal_repeat", message: `${msg} — same cell dropped, pick a new heading` };
  }
  bump("wet_goals_rejected");
  return { ok: false, reason: "wet_goal", message: msg };
}

export function steerDryGoal(bot, x, y, z) {
  if (!goalForbidden(bot, x, y, z)) return { x, y, z, turned: false };
  const me = bot.entity.position;
  const dx = x - me.x;
  const dz = z - me.z;
  const len = Math.hypot(dx, dz) || 1;
  const ux = dx / len;
  const uz = dz / len;
  const step = Math.min(12, Math.max(3, len));
  const angles = [90, -90, 70, -70, 110, -110, 45, -45, 135, -135, 160, -160, 180];
  for (const deg of angles) {
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const rx = ux * c - uz * s;
    const rz = ux * s + uz * c;
    const nx = me.x + rx * step;
    const nz = me.z + rz * step;
    if (!goalForbidden(bot, nx, y, nz)) return { x: nx, y, z: nz, turned: true };
  }
  return null;
}

export function entityInWater(bot, entity) {
  if (!entity?.position || typeof bot.blockAt !== "function") return false;
  const p = entity.position.floored?.() || entity.position;
  const feet = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  const under = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
  return !!((feet && WET_BLOCK.test(feet.name || "")) || (under && WET_BLOCK.test(under.name || "")));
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

export async function dropLosWall(bot, fromPos) {
  const items = bot.inventory.items();
  // run 071413 pick-stone reserve: a panic wall is defense, but a pickless
  // run is already lost — under the 12-stone floor the cobble family is
  // pick heads, so the wall spends the soft fill that still rides the bag
  const item = pickStoneReserveLow(bot)
    ? items.find(
        (i) =>
          (PICK_STONE_ALT_RE.test(i.name) || /^(polished_basalt|smooth_basalt|soul_soil)$/.test(i.name) || /_planks$/.test(i.name)) &&
          !PICK_STONE_RE.test(i.name)
      )
    : items.find((i) => /^(cobblestone|dirt|cobbled_deepslate)$/.test(i.name) || /_planks$/.test(i.name));
  if (!item || !fromPos || !bot.entity) return false;
  const me = bot.entity.position;
  const dx = fromPos.x - me.x;
  const dz = fromPos.z - me.z;
  const bx = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) || 1 : 0;
  const bz = bx === 0 ? Math.sign(dz) || 1 : 0;
  const feet = me.floored();
  try {
    await withTimeout(bot.equip(item, "hand"), 4000, "equip timeout");
  } catch {
    return false;
  }
  let placed = 0;
  for (const dy of [0, 1]) {
    const dst = feet.offset(bx, dy, bz);
    const at = bot.blockAt(dst);
    const ref = bot.blockAt(dst.offset(0, -1, 0));
    if (!at || at.name !== "air" || !ref || /air|cave_air|void_air/.test(ref.name)) continue;
    try {
      await bot.placeBlock(ref, new Vec3(0, 1, 0));
      const now = bot.blockAt(dst);
      if (now && now.name !== "air") placed += 1;
    } catch {
      /* the next face may still take the block */
    }
  }
  return placed > 0;
}

// Bridge/edge guard for the goto poll: should the bot hold sneak right now?
// True while a placement is in flight, while momentum points over a lethal
// column (the un-bridged gap ahead — sneak is what keeps the walker from
// overshooting the lip before the next block lands), or while the footing
// is a knife-edge — lethal columns on 2+ sides with NO survivable descent,
// i.e. a 1-wide bridge over lava/void. A "drop" column (open cell with a
// floor inside 4) vetoes: it's the descent the path may already want, and
// sneak would freeze the bot on the lip waiting to fall.
const CLIFF_HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;

export function netherCliffColumn(bot, x, y, z) {
  const at = (xx, yy, zz) => bot.blockAt(new Vec3(xx, yy, zz));
  const solid = (b) => !!b && b.boundingBox === "block";
  const hot = (b) => CLIFF_HOT_RE.test(b?.name || "");
  const portal = (b) => (b?.name || "") === "nether_portal";
  // Feet-level target cell: null (unloaded) or hot is always unsafe.
  const feet = at(x, y, z);
  if (!feet || hot(feet)) return true;
  // A solid, non-hot feet cell is a +1 step. Its two-block headroom alone
  // decides whether it is a walkable step (false) or a hot/broken pocket
  // (true); whatever drops away under y-1 (lava sea, deep void) is irrelevant
  // because the step itself carries the walker.
  if (solid(feet)) {
    const head1 = at(x, y + 1, z);
    const head2 = at(x, y + 2, z);
    if (hot(head1) || hot(head2)) return true;
    if (!head1 || !head2) return true;
    if (portal(head1) || portal(head2)) return true;
    // Two-block wall or one-block ceiling: the column is blocked, not a cliff.
    return false;
  }
  // Passable feet cell: a real step forward over open space/jump hazard.
  let open = 0;
  for (let yy = y - 1; yy >= y - 7; yy--) {
    const b = at(x, yy, z);
    if (hot(b)) return true;
    if (solid(b)) return open >= 3;
    open++;
  }
  return open >= 3;
}

export function netherCliffAhead(bot) {
  try {
    if (!/nether/i.test(String(bot.game?.dimension || ""))) return false;
    const p = bot.entity?.position;
    if (!p) return false;
    const v = bot.entity?.velocity || { x: 0, z: 0 };
    let hx = v.x || 0;
    let hz = v.z || 0;
    if (Math.hypot(hx, hz) < 0.03) {
      const yaw = bot.entity?.yaw ?? p.yaw ?? 0;
      hx = -Math.sin(yaw);
      hz = -Math.cos(yaw);
    }
    const n = Math.hypot(hx, hz) || 1;
    hx /= n; hz /= n;
    const y = Math.floor(p.y);
    // 0.8/1.2 catch the lip under the boots; 2.0 is the shallow lava-sea
    // apron. A one-block step-down cell is itself standable, but when the
    // cell beyond it opens onto the y=31 sea the walker needs the brake
    // BEFORE entering that apron — sneak at the lip is already too late.
    for (const lead of [0.8, 1.2, 2.0]) {
      const x = Math.floor(p.x + hx * lead);
      const z = Math.floor(p.z + hz * lead);
      if (netherCliffColumn(bot, x, y, z)) return true;
    }
  } catch {
  }
  return false;
}

export function installNetherCliffControlLock(bot) {
  if (!bot || bot._cliffLockInstalled || typeof bot.setControlState !== "function") return;
  bot._cliffLockInstalled = true;
  const raw = bot.setControlState.bind(bot);
  bot._cliffRawSetControlState = raw;
  const locked = () => bot._cliffSneakLock === true || ((bot._netherGotoActive === true || bot._netherGotoActive > 0) && netherCliffAhead(bot));
  bot.setControlState = (k, v) => {
    if (locked()) {
      if (k === "sneak" && v === false) v = true;
      if (k === "sprint" && v === true) v = false;
      if (k === "jump" && v === true) v = false;
      if (bot._cliffSneakLock !== true && k === "forward" && v === true && netherCliffAhead(bot)) v = false;
    }
    return raw(k, v);
  };
  if (typeof bot.on === "function") {
    bot.on("physicsTick", () => {
      const force = (k, v) => {
        try { raw(k, v); } catch { }
      };
      if (bot._cliffSneakReleasePending === true) {
        const v = bot.entity?.velocity || {};
        if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.02) {
          bot._cliffSneakReleasePending = false;
          bot._cliffSneakLock = false;
          force("sneak", false);
          return;
        }
      }
      if (!locked()) return;
      force("sneak", true);
      force("sprint", false);
      force("jump", false);
      if (netherCliffAhead(bot) && bot._cliffSneakLock !== true) {
        try { bot.pathfinder?.setGoal?.(null); } catch { }
        force("forward", false);
      }
    });
  }
}
