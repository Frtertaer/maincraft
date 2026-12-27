import { Vec3 } from "vec3";
import { isWaterSource } from "../../../actions.js";
import { fillWaterBucket, inventoryItems, moldBlockedUnderground, portalFrameCells, portalScaffoldName, siteRecord } from "../../../progression.js";
import { controlled } from "../../../planner/control.js";
import { acted } from "../../../planner/stage.js";
import { isNetherDimension, normalizeName } from "../../../planner/snapshot.js";
import { craftEquipmentItem, portalSupplyDeficits } from "../../nether/equipment.js";
import { portalLandingSafe, rememberNetherPortal } from "../../../nether-guard.js";
import { cancelSteps } from "../../../stepctl.js";
import { FLUID_RE, HOT_RE, UNBREAKABLE_RE, COBBLE_RE, PORTAL_SCAN_COUNT, CAST_KIT_COBBLE, PORTAL_ENTRY_BUDGET_MS, PORTAL_STABLE_NETHER_MS, sleep, posOf, dist, blockAt, open, exactCount, countAny, lighterName, runAction, inventoryPickUses, withoutPathDigging, spendGotoBudget } from "./common.js";
export const FRAME = portalFrameCells();
export const RING_SET = new Set(FRAME.ring);
export const INTERIOR_SET = new Set(FRAME.interior);
export const portalStateCache = new WeakMap();
export function portalStateIds(bot) {
  const registry = bot?.registry;
  const portal = registry?.blocksByName?.nether_portal;
  if (!registry?.blocksByStateId || !portal) return null;
  let ids = portalStateCache.get(registry);
  if (ids) return ids;
  const lo = Number(portal.minStateId);
  const hi = Number(portal.maxStateId);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  ids = new Set();
  for (let id = lo; id <= hi; id += 1) ids.add(id);
  portalStateCache.set(registry, ids);
  return ids;
}
export function sectionHoldsPortal(section, portalIds) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) {
      if (portalIds.has(palette[i])) return true;
    }
    return false;
  }
  const container = section?.data;
  if (container && typeof container.value === "number" && !Array.isArray(container.palette)) {
    return portalIds.has(container.value);
  }
  return true;
}
export function scanLoadedPortalPositions(bot, maxDistance = 48) {
  const world = bot?.world;
  const portalIds = portalStateIds(bot);
  const me = posOf(bot?.entity?.position);
  if (!world || typeof world.getColumn !== "function" || !portalIds || !me) return null;
  const maxSq = maxDistance * maxDistance;
  const out = [];
  const cell = { x: 0, y: 0, z: 0 };
  const cx0 = Math.floor((me.x - maxDistance) / 16);
  const cx1 = Math.floor((me.x + maxDistance) / 16);
  const cz0 = Math.floor((me.z - maxDistance) / 16);
  const cz1 = Math.floor((me.z + maxDistance) / 16);
  for (let cx = cx0; cx <= cx1; cx += 1) {
    for (let cz = cz0; cz <= cz1; cz += 1) {
      // sqrt(8^2+8^2) covers the far corner of the column box.
      if (Math.hypot(cx * 16 + 8 - me.x, cz * 16 + 8 - me.z) - 12 > maxDistance) continue;
      let column = null;
      try {
        column = world.getColumn(cx, cz);
      } catch {
        column = null;
      }
      if (!column || !Array.isArray(column.sections)) continue;
      const minY = Number(column.minY ?? bot?.game?.minY ?? -64);
      for (let index = 0; index < column.sections.length; index += 1) {
        const section = column.sections[index];
        if (!section || typeof section.get !== "function" || !sectionHoldsPortal(section, portalIds)) continue;
        const baseY = minY + index * 16;
        for (let ly = 0; ly < 16; ly += 1) {
          for (let lz = 0; lz < 16; lz += 1) {
            for (let lx = 0; lx < 16; lx += 1) {
              cell.x = lx;
              cell.y = ly;
              cell.z = lz;
              let state = -1;
              try {
                state = section.get(cell);
              } catch {
                continue;
              }
              if (!portalIds.has(state)) continue;
              const x = cx * 16 + lx;
              const y = baseY + ly;
              const z = cz * 16 + lz;
              const dx = x - me.x;
              const dy = y - me.y;
              const dz = z - me.z;
              if (dx * dx + dy * dy + dz * dz > maxSq) continue;
              out.push({ x, y, z });
            }
          }
        }
      }
    }
  }
  // m2j5: every lit portal is built before the 32 cap is applied. Cutting the
  // unsorted scan first kept whichever frame the chunk walk met first (a 6x6
  // frame at X=-30.5 shadowed the near 2x3 gate at X=2.5).
  out.sort((a, b) => dist(me, a) - dist(me, b));
  return out.slice(0, PORTAL_SCAN_COUNT);
}
// After a frame is lit or the bot crossed, the fresh portal must be found. The
// palette pass is authoritative when the world exposes sections; mock worlds
// without prismarine-chunk fall back to exactly one block search.
export function findPortalBlock(bot, maxDistance = 48) {
  const scanned = scanLoadedPortalPositions(bot, maxDistance);
  if (scanned) {
    const p = scanned[0];
    return p ? blockAt(bot, p.x, p.y, p.z) || { name: "nether_portal", position: new Vec3(p.x, p.y, p.z) } : null;
  }
  try {
    if (typeof bot?.findBlock === "function") {
      const hit = bot.findBlock({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance });
      if (hit) return hit;
    } else if (typeof bot?.findBlocks === "function") {
      const hits = bot.findBlocks({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance, count: 1 }) || [];
      const p = posOf(hits[0]);
      if (p) return blockAt(bot, p.x, p.y, p.z) || { name: "nether_portal", position: new Vec3(p.x, p.y, p.z) };
    }
  } catch {
    /* no scan available */
  }
  return null;
}
export function portalPositions(bot, maxDistance = 48) {
  const scanned = scanLoadedPortalPositions(bot, maxDistance);
  if (scanned) return scanned;
  try {
    if (typeof bot?.findBlocks === "function") {
      const raw = bot.findBlocks({
        matching: (b) => normalizeName(b?.name) === "nether_portal",
        maxDistance,
        count: PORTAL_SCAN_COUNT,
      }) || [];
      return raw.map(posOf).filter(Boolean);
    }
    if (typeof bot?.findBlock === "function") {
      const one = posOf(bot.findBlock({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance }));
      return one ? [one] : [];
    }
  } catch {
    /* no scan available */
  }
  return [];
}
// The block under the feet is the frame/floor, never the gate itself. The bot
// is inside the gate only when its feet or head occupy a nether_portal cell;
// counting dy=-1 made a bot standing on a portal block look "inside" and
// skipped the actual step-in.
export function insidePortalColumn(bot) {
  const me = posOf(bot?.entity?.position);
  return !!me && [0, 1].some((dy) => normalizeName(blockAt(bot, me.x, me.y + dy, me.z)?.name) === "nether_portal");
}
export function approachStandable(bot, cell) {
  const foot = blockAt(bot, cell.x, cell.y, cell.z);
  const head = blockAt(bot, cell.x, cell.y + 1, cell.z);
  const below = blockAt(bot, cell.x, cell.y - 1, cell.z);
  if (!foot || !head || !below) return false;
  if (foot.boundingBox === "block" || FLUID_RE.test(normalizeName(foot.name)) || HOT_RE.test(normalizeName(foot.name))) return false;
  if (head.boundingBox === "block" || FLUID_RE.test(normalizeName(head.name)) || HOT_RE.test(normalizeName(head.name))) return false;
  if (below.boundingBox !== "block" || HOT_RE.test(normalizeName(below.name))) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (HOT_RE.test(normalizeName(blockAt(bot, cell.x + dx, cell.y, cell.z + dz)?.name))) return false;
  }
  return true;
}
export function portalApproachCells(bot, frame, me) {
  const xs = frame.map((p) => p.x);
  const ys = frame.map((p) => p.y);
  const zs = frame.map((p) => p.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const axis = maxX - minX >= maxZ - minZ ? "x" : "z";
  const cells = [];
  if (axis === "x") {
    for (const z of [minZ - 1, maxZ + 1]) {
      for (let x = minX; x <= maxX; x += 1) {
        for (const y of [minY, minY + 1]) cells.push({ x, y, z });
      }
    }
  } else {
    for (const x of [minX - 1, maxX + 1]) {
      for (let z = minZ; z <= maxZ; z += 1) {
        for (const y of [minY, minY + 1]) cells.push({ x, y, z });
      }
    }
  }
  return cells
    .filter((cell) => approachStandable(bot, cell))
    .sort((a, b) => dist(me, a) - dist(me, b))
    .slice(0, 4);
}
export async function holdInPortal(bot, deadline) {
  try {
    bot.clearControlStates?.();
  } catch {
    /* controls may be absent in a mock */
  }
  while (Date.now() < deadline && !isNetherDimension(bot)) {
    if (!insidePortalColumn(bot)) return false;
    await sleep(100);
  }
  return isNetherDimension(bot);
}
export async function waitStableNether(bot, stableMs, deadline) {
  if (!isNetherDimension(bot)) return false;
  const end = Math.min(deadline, Date.now() + Math.max(0, stableMs));
  while (Date.now() < end) {
    await sleep(100);
    if (!isNetherDimension(bot)) return false;
  }
  return isNetherDimension(bot);
}
// m1t M7: the nether corner-cut veto from actions.js. A diagonal step sweeps
// the two adjacent corner columns at foot level, and getMoveDiagonal never
// consults maxDropDown — a void corner lets the hitbox slip over the lip.
// Copied (not imported) because actions.js keeps it private; the same
// per-instance guard is attached to pathfinder and collectBlock movements.
export function netherCornerVeto(movements) {
  if (!movements || movements._cornerVeto) return;
  if (typeof movements.getMoveDiagonal !== "function" || typeof movements.getBlock !== "function") return;
  const orig = movements.getMoveDiagonal.bind(movements);
  movements._cornerVeto = true;
  movements.getMoveDiagonal = function (node, dir, neighbors) {
    try {
      // mirror getMoveDiagonal's own foot level: 1 when the landing cell
      // is a solid step-up, else 0
      const stepY = movements.getBlock(node, dir.x, 0, dir.z).physical ? 1 : 0;
      for (const [cx, cz] of [[dir.x, 0], [0, dir.z]]) {
        let open = 0;
        for (let dy = stepY - 1; dy >= stepY - 3; dy--) {
          const b = movements.getBlock(node, cx, dy, cz);
          if (b?.physical) break; // floor inside 2 — corner is ride-over
          open += 1; // air/liquid/unloaded all count as void below
        }
        if (open > 2) return; // >maxDropDown void under a corner — no cut
      }
    } catch {
      /* a probing failure must not hang the A* — fall through to orig */
    }
    return orig(node, dir, neighbors);
  };
}
// mineflayer keeps the overworld Movements instance across a dimension flip.
// Re-apply the complete nether profile through bot.pathfinder (actions.js
// setupMovements is left untouched): lava priced as a wall, no
// parkour/sprint/free motion, shallow drop budget and the corner veto.
export function installNetherMovementProfile(bot) {
  const movements = bot?.pathfinder?.movements;
  // A partial object must never advertise itself as our configured profile:
  // actions.js restores the full Nether Movements (netherCornerVeto, lava
  // pricing, scaffold reserve) only while `_ours` is absent. Drop the stale
  // overworld tag so the next executeAction rebuilds the complete profile.
  if (movements) {
    try {
      delete movements._ours;
    } catch {
      /* frozen mock movements still get the explicit nether floors below */
    }
    try {
      movements.liquidCost = 10000;
      movements.lavaCost = 10000;
      if ("maxDropDown" in movements) movements.maxDropDown = 2;
      movements.allowParkour = false;
      movements.allowSprinting = false;
      movements.allow1by1towers = false;
      movements.allowFreeMotion = false;
      netherCornerVeto(movements);
      bot.pathfinder?.setMovements?.(movements);
    } catch {
      /* the explicit floors are best-effort; _ours is still cleared */
    }
  }
  const collectMovements = bot?.collectBlock?.movements;
  if (collectMovements) {
    try {
      collectMovements.liquidCost = 10000;
      if ("lavaCost" in collectMovements) collectMovements.lavaCost = 10000;
      if ("maxDropDown" in collectMovements) collectMovements.maxDropDown = 2;
      collectMovements.allowParkour = false;
      collectMovements.allowSprinting = false;
      collectMovements.allow1by1towers = false;
      collectMovements.allowFreeMotion = false;
      netherCornerVeto(collectMovements);
    } catch {
      /* collectBlock may expose a frozen object in tests */
    }
  }
  return !!movements;
}
// m1t M7: once the entry deadline passes, the landing callback may still be
// running. From then on it must neither place blocks nor write
// state._portalLanded — a late "landed" would fake a safe crossing.
export function guardNetherLanding(bot, state, expired) {
  const target = state && typeof state === "object" ? state : {};
  const originalPlace = typeof bot?.placeBlock === "function" ? bot.placeBlock : null;
  const view = new Proxy(target, {
    set(obj, prop, value) {
      if (prop === "_portalLanded" && expired()) return true;
      return Reflect.set(obj, prop, value);
    },
  });
  if (originalPlace) {
    bot.placeBlock = function guardedPlaceBlock(...args) {
      if (expired()) return Promise.reject(new Error("portal entry deadline exceeded"));
      return originalPlace.apply(bot, args);
    };
  }
  return {
    state: view,
    restore() {
      if (originalPlace && bot.placeBlock !== originalPlace) bot.placeBlock = originalPlace;
    },
  };
}
export function netherFootingSafe(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  const foot = blockAt(bot, me.x, me.y, me.z);
  const head = blockAt(bot, me.x, me.y + 1, me.z);
  const below = blockAt(bot, me.x, me.y - 1, me.z);
  const openEnough = (b) => !b || b.boundingBox !== "block" || normalizeName(b.name) === "nether_portal";
  return (
    openEnough(foot) &&
    openEnough(head) &&
    below?.boundingBox === "block" &&
    !HOT_RE.test(normalizeName(below.name)) &&
    !HOT_RE.test(normalizeName(foot?.name)) &&
    !HOT_RE.test(normalizeName(head?.name))
  );
}
export async function stepToSafeNetherFooting(bot, ctx, deadline) {
  if (netherFootingSafe(bot)) return true;
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  const cells = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        if (!dx && !dz && !dy) continue;
        const cell = { x: Math.floor(me.x) + dx, y: Math.floor(me.y) + dy, z: Math.floor(me.z) + dz };
        if (!approachStandable(bot, cell)) continue;
        cells.push({ ...cell, d: Math.hypot(dx, dy, dz) });
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  for (const cell of cells.slice(0, 3)) {
    const left = deadline - Date.now();
    if (left < 1200) return false;
    if (!spendGotoBudget(ctx?.gotoBudget || null)) return false;
    await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: Math.min(3000, left - 500),
    }));
    if (netherFootingSafe(bot)) return true;
  }
  return netherFootingSafe(bot);
}
/**
 * Enter the nearest lit portal and confirm the real dimension flip. One call
 * is hard-bounded to 20s: the old four-side walk could burn 100s inside one
 * clear-run step. The approach uses a verified standable cell beside the
 * portal plane, never a blind control-state shove.
 */
export async function enterLitPortal(bot, ctx) {
  if (isNetherDimension(bot)) return { ok: true, message: "already in the_nether" };
  const budgetMs = Math.max(1000, Math.min(Number(ctx?.portalEntryBudgetMs) || PORTAL_ENTRY_BUDGET_MS, PORTAL_ENTRY_BUDGET_MS));
  const deadline = Date.now() + budgetMs;
  const left = () => deadline - Date.now();
  // m1t M7: once the deadline fires the landing callback may still be alive.
  // `cancelled` turns every later placement / _portalLanded write into a no-op
  // and the first deadline hit also cancels the bot's controls.
  let cancelled = false;
  const expired = () => cancelled || left() <= 0;
  // Re-read the contract from the live bag: snapshot counts go stale the
  // moment the stage crafts the missing table/pick in this same beat.
  const liveSnapshot = ctx?.snapshot
    ? { ...ctx.snapshot, inventory: { ...(ctx.snapshot.inventory || {}), exact: null, items: null } }
    : null;
  const supply = portalSupplyDeficits(bot, liveSnapshot, { state: ctx?.state });
  if (!supply.ready) {
    return {
      ok: false,
      reason: "supply-shortage",
      missing: supply.missing,
      message: `portal entry refuses an incomplete kit: ${supply.missing.join("+") || "unknown"}`,
    };
  }
  const me0 = posOf(bot?.entity?.position);
  // m2j3: the stage step already ran the 48m nether_portal scan before calling
  // in; reuse its positions instead of walking the same blocks twice.
  const knownPortals = Array.isArray(ctx?.knownPortals) ? ctx.knownPortals.map(posOf).filter(Boolean) : [];
  const portals = knownPortals.length ? knownPortals : portalPositions(bot, 48);
  if (!me0 || !portals.length) return { ok: false, message: "no lit portal" };
  const nearest = portals.reduce((a, b) => (dist(me0, a) <= dist(me0, b) ? a : b));
  const frame = portals.filter((p) => Math.hypot(p.x - nearest.x, p.z - nearest.z) <= 3);
  const floor = (frame.length ? frame : [nearest]).reduce((a, b) => (b.y < a.y ? b : a));
  try {
    siteRecord(bot, ctx.state, "portal", floor, { dim: "overworld" });
  } catch {
    /* memory is best-effort */
  }
  const center = { x: floor.x + 0.5, y: floor.y, z: floor.z + 0.5 };
  const frameBlocks = frame.length ? frame : [nearest];
  let crossed = false;
  if (insidePortalColumn(bot)) {
    crossed = await holdInPortal(bot, Math.min(deadline, Date.now() + 7000));
  }
  if (!crossed) {
    const candidates = portalApproachCells(bot, frameBlocks, me0);
    for (const cell of candidates.slice(0, 2)) {
      if (left() < 3500) break;
      if (!spendGotoBudget(ctx?.gotoBudget || null)) break;
      const moved = await withoutPathDigging(bot, () => runAction(bot, ctx, {
        type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: Math.min(6000, Math.max(1500, left() - 2500)),
      }));
      const after = posOf(bot?.entity?.position);
      const arrived = after && dist(after, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }) <= 2.2;
      if (!arrived && moved?.ok === false) continue;
      try {
        await bot.lookAt?.(new Vec3(center.x, center.y + 0.4, center.z), true);
      } catch {
        /* steering is best-effort */
      }
      try {
        bot.setControlState?.("forward", true);
        const pushUntil = Math.min(deadline, Date.now() + 2500);
        while (Date.now() < pushUntil && !isNetherDimension(bot) && !insidePortalColumn(bot)) await sleep(100);
      } finally {
        try {
          bot.setControlState?.("forward", false);
        } catch {
          /* controls may be absent in a mock */
        }
      }
      if (isNetherDimension(bot)) {
        crossed = true;
        break;
      }
      if (insidePortalColumn(bot)) {
        crossed = await holdInPortal(bot, Math.min(deadline, Date.now() + 8000));
        if (crossed) break;
      }
    }
  }
  if (!crossed) return { ok: false, message: "portal entry: still overworld within the 20s budget" };
  // Every wait after the flip shares the same 20s deadline: an unloaded chunk
  // must not extend the beat past the budget.
  const chunkWait = Promise.resolve()
    .then(() => bot.waitForChunksToLoad?.())
    .catch(() => {});
  await Promise.race([chunkWait, sleep(Math.max(0, Math.min(3000, left())))]);
  if (!isNetherDimension(bot)) return { ok: false, message: "the_nether flip did not hold while chunks loaded" };
  const stable = await waitStableNether(bot, Number(ctx?.netherStableMs ?? PORTAL_STABLE_NETHER_MS), deadline);
  if (!stable) return { ok: false, message: "the_nether flip was not stable — refusing to move blind" };
  installNetherMovementProfile(bot);
  if (expired()) {
    // The stable wait spent the whole budget: no landing, no memory write.
    cancelled = true;
    cancelSteps(bot);
    return { ok: false, message: "portal entry deadline exceeded before landing" };
  }
  // Only a real nether_portal block may be remembered as the return gate; the
  // bot's feet right after the flip are not portal coordinates.
  const portalHere = findPortalBlock(bot, 16);
  let remembered = null;
  if (portalHere && !expired()) {
    try {
      remembered = rememberNetherPortal(bot, ctx.state);
    } catch {
      /* portal memory is best-effort */
    }
  }
  const landingBudget = Math.max(0, Math.min(8000, left() - 300));
  let timer = null;
  const landingFn = ctx?.portalLandingSafe || portalLandingSafe;
  let landing;
  if (landingBudget < 400) {
    landing = { ok: false, message: "portal landing budget spent" };
  } else {
    const landingGuard = guardNetherLanding(bot, ctx.state, expired);
    const landingPromise = Promise.resolve()
      .then(() => landingFn(bot, ctx.mcData, landingGuard.state, ctx.log))
      .catch((err) => ({ ok: false, message: err?.message || String(err) }))
      // The orphan callback keeps the body blocked until it really settles;
      // only then is the original placeBlock restored.
      .finally(() => landingGuard.restore());
    landing = await Promise.race([
      landingPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          cancelled = true;
          cancelSteps(bot);
          resolve({ ok: false, timeout: true, message: "portal landing budget" });
        }, landingBudget);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  if (expired() && !cancelled) {
    cancelled = true;
    cancelSteps(bot);
  }
  try {
    bot.clearControlStates?.();
  } catch {
    /* controls may be absent */
  }
  const footing = !expired() && left() > 500 ? await stepToSafeNetherFooting(bot, ctx, deadline) : false;
  if (expired() || landing?.ok !== true || footing !== true) {
    // A crossing without a confirmed landing is a pending beat, not a done
    // PORTAL milestone: the next step re-confirms the nether footing first.
    return {
      ok: false,
      cancelled: expired(),
      remembered,
      landing,
      footing,
      message: expired()
        ? "portal entry deadline exceeded — landing cancelled"
        : `portal crossed; landing ${landing?.ok ? "safe" : landing?.message || "pending"}; footing ${footing ? "safe" : "unverified"}`,
    };
  }
  return {
    ok: true,
    remembered,
    landing,
    footing,
    message: "portal crossed; landing safe",
  };
}
export function frameCell(origin, orient, x, y) {
  return orient === "z" ? { x: origin.x, y: origin.y + y, z: origin.z + x } : { x: origin.x + x, y: origin.y + y, z: origin.z };
}
export function evaluateFrameSite(bot, origin, orient, me = null) {
  let ringHave = 0;
  let ringOpen = 0;
  let floorOpen = 0;
  const blockers = [];
  const floorGaps = [];
  const interior = [];
  let fatal = 0;
  for (const [x, y, , kind] of FRAME.cells) {
    const p = frameCell(origin, orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    const key = `${x},${y}`;
    const name = normalizeName(b?.name);
    if (RING_SET.has(key)) {
      if (name === "obsidian") ringHave += 1;
      else if (open(b)) ringOpen += 1;
      else if (FLUID_RE.test(name) || UNBREAKABLE_RE.test(name)) fatal += 1;
      else blockers.push(p);
    } else if (kind === "corner" && FLUID_RE.test(name)) fatal += 1;
  }
  // The doorway is 2x3 cells and none of them belong to FRAME.cells. Check
  // all six explicitly: temporary cobble/water inside the opening must be
  // cleared before the lighter is used, otherwise the frame cannot light.
  for (const key of INTERIOR_SET) {
    const [x, y] = key.split(",").map(Number);
    const p = frameCell(origin, orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    const name = normalizeName(b?.name);
    if (open(b) || name === "nether_portal") continue;
    if (UNBREAKABLE_RE.test(name)) fatal += 1;
    else interior.push({ ...p, name: name || "unknown" });
  }
  for (let x = 0; x <= 3; x += 1) {
    const p = frameCell(origin, orient, x, -1);
    const floor = blockAt(bot, p.x, p.y, p.z);
    const name = normalizeName(floor?.name);
    if (floor?.boundingBox === "block" && !FLUID_RE.test(name) && !HOT_RE.test(name)) continue;
    const below = blockAt(bot, p.x, p.y - 1, p.z);
    if (open(floor) && below?.boundingBox === "block" && !HOT_RE.test(normalizeName(below.name))) {
      floorOpen += 1;
      floorGaps.push(p);
    } else fatal += 1;
  }
  let botInside = false;
  if (me) {
    const fx = Math.floor(me.x);
    const fy = Math.floor(me.y);
    const fz = Math.floor(me.z);
    for (const key of [...RING_SET, ...INTERIOR_SET]) {
      const [x, y] = key.split(",").map(Number);
      const p = frameCell(origin, orient, x, y);
      if (fx === p.x && fz === p.z && (fy === p.y || fy + 1 === p.y)) botInside = true;
    }
  }
  const missing = Math.max(0, 10 - ringHave);
  const viable = fatal === 0 && blockers.length <= 10;
  return {
    origin,
    orient,
    ringHave,
    ringOpen,
    missing,
    blockers,
    floorGaps,
    interior,
    fatal,
    viable,
    botInside,
    complete: ringHave >= 10,
    readyToLight: fatal === 0 && ringHave >= 10 && interior.length === 0,
  };
}
export function scanObsidianFrame(bot, maxDistance = 24) {
  let hits = [];
  try {
    hits = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "obsidian", maxDistance, count: 64 }) || [];
  } catch {
    hits = [];
  }
  const positions = hits.map(posOf).filter(Boolean);
  if (!positions.length) return null;
  const me = posOf(bot?.entity?.position);
  let best = null;
  for (const p of positions) {
    for (const orient of ["x", "z"]) {
      for (const key of FRAME.ring) {
        const [x, y] = key.split(",").map(Number);
        const origin = orient === "z" ? { x: p.x, y: p.y - y, z: p.z - x } : { x: p.x - x, y: p.y - y, z: p.z };
        const ev = evaluateFrameSite(bot, origin, orient, me);
        if (!ev.viable || ev.ringHave < 4) continue;
        const score = ev.ringHave * 100 - ev.blockers.length * 15 - ev.interior.length * 18 - ev.floorGaps.length * 4 - dist(me, origin);
        if (!best || score > best.score) best = { ...ev, score };
      }
    }
  }
  return best;
}
export function newPortalSites(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return [];
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  const offsets = [
    ["x", 2, 0], ["x", -5, 1], ["x", 2, 2], ["x", 2, -2],
    ["z", 2, 2], ["z", -2, 2], ["z", 1, -5], ["z", 1, 2],
  ];
  return offsets
    .map(([orient, dx, dz]) => evaluateFrameSite(bot, { x: bx + dx, y: by, z: bz + dz }, orient, me))
    .filter((site) => site.viable && !site.botInside)
    .sort((a, b) => a.blockers.length + a.floorGaps.length - (b.blockers.length + b.floorGaps.length));
}
export function faceFor(frameFace, orient) {
  return orient !== "z" ? frameFace : frameFace === "east" ? "south" : frameFace === "west" ? "north" : frameFace;
}
export async function digFrameBlockers(bot, ctx, site) {
  const unique = [];
  const seen = new Set();
  for (const p of site.blockers) {
    const key = `${p.x},${p.y},${p.z}`;
    if (!seen.has(key)) { seen.add(key); unique.push(p); }
  }
  for (const p of unique.slice(0, 8)) {
    const b = blockAt(bot, p.x, p.y, p.z);
    if (open(b)) continue;
    if (!b || FLUID_RE.test(normalizeName(b.name)) || UNBREAKABLE_RE.test(normalizeName(b.name))) return false;
    const dug = await runAction(bot, ctx, { type: "dig", x: p.x, y: p.y, z: p.z, timeoutMs: 9000 });
    if (!dug?.ok && !open(blockAt(bot, p.x, p.y, p.z))) return false;
  }
  return true;
}
export async function placeFrameBlock(bot, ctx, item, p, face) {
  const placed = await runAction(bot, ctx, { type: "place", item, x: p.x, y: p.y, z: p.z, face });
  return placed?.ok === true || normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === normalizeName(item);
}
// A doorway water source is scoopable with an empty bucket; everything else
// must be displaced by a direct world placement. executeAction("place")
// refuses a water target ("placement target occupied by water"), so the cube
// goes through bot.placeBlock against a verified solid face instead.
export async function scoopWaterCell(bot, ctx, cell) {
  const block = blockAt(bot, cell.x, cell.y, cell.z);
  if (normalizeName(block?.name) !== "water") return false;
  const level = block?.stateProperties?.level;
  if (level != null && Number(level) !== 0) return false;
  if (exactCount(bot, "bucket") < 1) return false;
  await runAction(bot, ctx, {
    type: "use_block",
    block: "water",
    item: "bucket",
    x: cell.x,
    y: cell.y,
    z: cell.z,
    maxDistance: 6,
  });
  await sleep(80);
  return !FLUID_RE.test(normalizeName(blockAt(bot, cell.x, cell.y, cell.z)?.name));
}
export async function placeCubeDirect(bot, ctx, itemName, cell) {
  const carried = inventoryItems(bot).find(
    (it) => normalizeName(it?.name) === normalizeName(itemName) && (Number(it?.count) || 0) > 0
  );
  if (!carried) return false;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]]) {
    const ref = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz);
    if (!ref || ref.boundingBox !== "block" || FLUID_RE.test(normalizeName(ref.name))) continue;
    try {
      await controlled(ctx.control, ctx.token, async () => {
        await bot.equip?.(carried, "hand");
        await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true);
        await bot.placeBlock?.(ref, new Vec3(-dx, -dy, -dz));
      });
    } catch {
      continue;
    }
    const now = blockAt(bot, cell.x, cell.y, cell.z);
    if (now && now.boundingBox === "block" && !FLUID_RE.test(normalizeName(now.name))) return true;
  }
  return false;
}
export async function clearFrameInterior(bot, ctx, site) {
  const cells = site?.interior || [];
  if (!cells.length) return true;
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  for (const cell of cells) {
    let b = blockAt(bot, cell.x, cell.y, cell.z);
    if (open(b) || normalizeName(b?.name) === "nether_portal") continue;
    let name = normalizeName(b?.name);
    if (UNBREAKABLE_RE.test(name)) return false;
    if (FLUID_RE.test(name)) {
      // A fluid cell cannot be dug. Scoop a water source, otherwise displace
      // the fluid with a cube (direct placeBlock on a solid face), then dig
      // that cube back out so the doorway ends as air.
      const scooped = name === "water" ? await scoopWaterCell(bot, ctx, cell) : false;
      if (scooped) {
        b = blockAt(bot, cell.x, cell.y, cell.z);
        name = normalizeName(b?.name);
      } else {
        if (!scaffold) return false;
        const placed = (await placeCubeDirect(bot, ctx, scaffold, cell)) || (await placeFrameBlock(bot, ctx, scaffold, cell, "top"));
        if (!placed) return false;
        b = blockAt(bot, cell.x, cell.y, cell.z);
        name = normalizeName(b?.name);
        if (FLUID_RE.test(name) || !b || b.boundingBox !== "block") return false;
      }
    }
    if (FLUID_RE.test(name)) return false;
    const dug = await runAction(bot, ctx, { type: "dig", x: cell.x, y: cell.y, z: cell.z, timeoutMs: 9000 });
    if (!dug?.ok && !open(blockAt(bot, cell.x, cell.y, cell.z))) return false;
  }
  return true;
}
export function interiorReady(bot, site) {
  for (const key of INTERIOR_SET) {
    const [x, y] = key.split(",").map(Number);
    const p = frameCell(site.origin, site.orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    if (!open(b) && normalizeName(b?.name) !== "nether_portal") return false;
  }
  return true;
}
export async function lightFrame(bot, ctx, site) {
  const lighter = lighterName(bot);
  if (!lighter) return null;
  // Never spark a doorway that still holds temporary supports or water.
  if (!interiorReady(bot, site)) return null;
  const me = () => bot?.entity?.position?.floored?.() || posOf(bot?.entity?.position);
  const insideDoor = () => {
    const f = me();
    if (!f) return true;
    for (const key of INTERIOR_SET) {
      const [x, y] = key.split(",").map(Number);
      const p = frameCell(site.origin, site.orient, x, y);
      const plane = site.orient === "z" ? f.x === p.x : f.z === p.z;
      if (plane && f.x === p.x && f.z === p.z && (f.y === p.y || f.y + 1 === p.y)) return true;
    }
    return false;
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (insideDoor()) {
      if (!spendGotoBudget(ctx?.gotoBudget || null)) return null;
      const f = me();
      const sideways = site.orient === "z" ? { x: (f?.x ?? site.origin.x) >= site.origin.x ? 3 : -2, z: 0 } : { x: 0, z: (f?.z ?? site.origin.z) >= site.origin.z ? 3 : -2 };
      await runAction(bot, ctx, {
        type: "goto",
        x: site.origin.x + (site.orient === "z" ? sideways.x : 1.5),
        y: site.origin.y,
        z: site.origin.z + (site.orient === "x" ? sideways.z : 1.5),
        range: 1,
        timeoutMs: 7000,
      });
    }
    const rim = FRAME.rim.map(([x, y]) => frameCell(site.origin, site.orient, x, y)).find((p) => normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian");
    if (!rim) return null;
    await runAction(bot, ctx, { type: "use_block", block: "obsidian", item: lighter, x: rim.x, y: rim.y, z: rim.z, face: "top" });
    await sleep(500);
    const lit = findPortalBlock(bot, 24);
    if (lit) return lit;
  }
  return null;
}
export async function buildObsidianPortal(bot, ctx, preferred = null) {
  if (!lighterName(bot)) return null;
  const sites = preferred ? [preferred] : newPortalSites(bot);
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  for (const site of sites) {
    if (!site?.viable) continue;
    const neededObsidian = Math.max(0, 10 - site.ringHave);
    if (exactCount(bot, "obsidian") < neededObsidian) continue;
    if (!(await digFrameBlockers(bot, ctx, site))) continue;
    if (!(await clearFrameInterior(bot, ctx, site))) continue;
    for (const gap of site.floorGaps) {
      if (!scaffold) break;
      await placeFrameBlock(bot, ctx, scaffold, gap, "top");
    }
    let ringDone = 0;
    for (const [x, y, face, kind] of FRAME.cells) {
      const key = `${x},${y}`;
      const isRing = RING_SET.has(key);
      const p = frameCell(site.origin, site.orient, x, y);
      const before = blockAt(bot, p.x, p.y, p.z);
      if (isRing && normalizeName(before?.name) === "obsidian") {
        ringDone += 1;
        continue;
      }
      if (!isRing && before?.boundingBox === "block") continue;
      let item = isRing ? "obsidian" : scaffold;
      if (!isRing && !item) {
        if (exactCount(bot, "obsidian") < 14) continue;
        item = "obsidian";
      }
      if (!item) continue;
      await placeFrameBlock(bot, ctx, item, p, faceFor(face, site.orient));
      if (isRing && normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian") ringDone += 1;
    }
    if (ringDone < 10) continue;
    if (!(await clearFrameInterior(bot, ctx, site))) continue;
    const lit = await lightFrame(bot, ctx, site);
    if (lit) return lit;
  }
  return null;
}
export async function ensureLighter(bot, ctx) {
  if (lighterName(bot)) return { ready: true };
  if (exactCount(bot, "flint") >= 1 && exactCount(bot, "iron_ingot") >= 1 && ctx.mcData?.itemsByName?.flint_and_steel) {
    const crafted = await runAction(bot, ctx, { type: "craft", item: "flint_and_steel", count: 1 });
    if (crafted?.ok) return { ready: true, result: acted("crafted flint_and_steel for the portal", { reason: "craft-flint-and-steel" }) };
  }
  return { ready: false, missing: "flint_and_steel" };
}
export function findWaterSource(bot, maxDistance = 24) {
  try { return posOf((bot?.findBlocks?.({ matching: (b) => b && isWaterSource(b), maxDistance, count: 4 }) || [])[0]); } catch { return null; }
}
export function castKitStatus(bot) {
  const missing = [];
  if (exactCount(bot, "water_bucket") < 1) missing.push("water_bucket");
  // A held lava_bucket is the dipper's other half: water_bucket + lava_bucket
  // is a complete kit even when no empty bucket is left in the bag (m2m
  // interruption after the first lava scoop).
  if (exactCount(bot, "bucket") < 1 && exactCount(bot, "lava_bucket") < 1) missing.push("bucket");
  if (!lighterName(bot)) missing.push("flint_and_steel");
  if (countAny(bot, COBBLE_RE) < CAST_KIT_COBBLE) missing.push("cobblestone");
  if (inventoryPickUses(bot) <= 0) missing.push("pickaxe");
  return { ready: missing.length === 0, missing };
}
export async function prepareCastKit(bot, ctx) {
  const light = await ensureLighter(bot, ctx);
  if (light.result) return { ready: false, result: light.result };
  const missing = [];
  if (!light.ready) missing.push(light.missing);
  const cobble = countAny(bot, COBBLE_RE);
  if (cobble < CAST_KIT_COBBLE) {
    const state = ctx.state || {};
    const now = Date.now();
    if (now >= (state._portalCobbleRetryAt || 0)) {
      state._portalCobbleRetryAt = now + 20000;
      await runAction(bot, ctx, { type: "collect", block: "stone", count: Math.min(48, CAST_KIT_COBBLE - cobble + 8), maxDistance: 24, timeoutMs: 26000 });
      return { ready: false, result: acted(`gathering cobblestone for the portal mold ${cobble}/${CAST_KIT_COBBLE}`, { reason: "collect-cobblestone" }) };
    }
    missing.push("cobblestone");
  }
  // Both buckets are part of the contract before a new mold starts: one holds
  // the water caps, the second runs the lava dips. A 3x3 bucket craft goes
  // through the confirmed world table, never a bare inventory craft.
  if (exactCount(bot, "bucket") < 1) {
    if (exactCount(bot, "iron_ingot") >= 3 && ctx.mcData?.itemsByName?.bucket) {
      const crafted = await craftEquipmentItem(bot, ctx, "bucket", 1);
      if (crafted?.ok) return { ready: false, result: acted("crafted a bucket at the confirmed crafting_table for portal casting", { reason: "craft-bucket" }) };
      if (crafted?.relocated) return { ready: false, result: acted(crafted.message || "relocated for the bucket craft", { reason: "relocate-for-craft" }) };
    }
    missing.push("bucket");
  }
  if (exactCount(bot, "water_bucket") < 1) {
    if (exactCount(bot, "bucket") >= 1) {
      const source = findWaterSource(bot, 24);
      if (source) {
        const filled = await runAction(bot, ctx, { type: "use_block", block: "water", item: "bucket", x: source.x, y: source.y, z: source.z, maxDistance: 24 });
        if (filled?.ok || exactCount(bot, "water_bucket") > 0) return { ready: false, result: acted("filled water_bucket for portal casting", { reason: "fill-water-bucket" }) };
      }
      if (!moldBlockedUnderground(bot)) {
        const filled = await fillWaterBucket(bot, ctx.mcData, ctx.state, ctx.log).catch(() => false);
        if (filled || exactCount(bot, "water_bucket") > 0) return { ready: false, result: acted("filled water_bucket for portal casting", { reason: "fill-water-bucket" }) };
      }
    }
    if (exactCount(bot, "water_bucket") < 1) missing.push("water_bucket");
  }
  const contract = castKitStatus(bot);
  for (const item of contract.missing) if (!missing.includes(item)) missing.push(item);
  return { ready: missing.length === 0, missing };
}
// `surfaceStandable` accepts a cave floor too, so an underground lava lake
// reports a dry "shore" the canDig=false approach can never walk to. Run #6
// sat on @170,63,147 retrying the shore of a 17-source lake at y=29 under the
// hill. A reachable shore needs its own column open to the sky; a canopy
// (leaves/logs) is not a cave roof.
