import pkgPathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { bump } from "../runstate.js";
import { columnScan } from "../insurance.js";
import { installNetherCliffControlLock, WET_BLOCK } from "./hazards.js";
import { tuneFragile, gateScaffoldReserve } from "./dig.js";

const { goals, Movements } = pkgPathfinder;

function finiteNumber(value, fallback, min = -Infinity, max = Infinity) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function round1(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : "?";
}

// Shared live blaze-pack movement guard (iter218). The count is intentionally
// read from the live entity table at every decision point: an expired spawner
// demote must never resurrect permission to walk into a dense pack.
export function blazeLivePackSnapshot(bot, radius = 24) {
  const me = bot?.entity?.position;
  if (!me) return { count: 0, nearest: null, nearestD: Infinity, core: null, coreD: Infinity, list: [] };
  const list = [];
  let nearest = null;
  let nearestD = Infinity;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const name = String(e?.name || e?.displayName || "").toLowerCase().replace(/^minecraft:/, "");
    if (name !== "blaze") continue;
    const d = Math.hypot(Number(e.position.x) - Number(me.x), Number(e.position.y) - Number(me.y), Number(e.position.z) - Number(me.z));
    if (!Number.isFinite(d) || d > radius) continue;
    list.push(e);
    if (d < nearestD) {
      nearestD = d;
      nearest = e;
    }
  }
  let core = null;
  let coreD = Infinity;
  if (list.length) {
    const cx = list.reduce((n, e) => n + Number(e.position.x || 0), 0) / list.length;
    const cy = list.reduce((n, e) => n + Number(e.position.y || 0), 0) / list.length;
    const cz = list.reduce((n, e) => n + Number(e.position.z || 0), 0) / list.length;
    core = { x: cx, y: cy, z: cz };
    coreD = Math.hypot(cx - Number(me.x), cy - Number(me.y), cz - Number(me.z));
  }
  return { count: list.length, nearest, nearestD, core, coreD, list };
}

function blazePackPointMetrics(snap, point) {
  let nearest = null;
  let nearestD = Infinity;
  for (const blaze of snap?.list || []) {
    const bp = blaze?.position;
    if (!bp) continue;
    const d = Math.hypot(Number(point.x) - Number(bp.x), Number(point.y) - Number(bp.y), Number(point.z) - Number(bp.z));
    if (d < nearestD) {
      nearestD = d;
      nearest = blaze;
    }
  }
  const coreD = snap?.core ? Math.hypot(Number(point.x) - Number(snap.core.x), Number(point.y) - Number(snap.core.y), Number(point.z) - Number(snap.core.z)) : Infinity;
  return { nearest, nearestD, coreD };
}

function blazePackFinitePoint(point) {
  if (!point) return null;
  const x = Number(point.x);
  const y = Number(point.y);
  const z = Number(point.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function blazePackPathNodePoint(node) {
  if (!node) return null;
  return blazePackFinitePoint(node) || blazePackFinitePoint(node.pos) || blazePackFinitePoint(node.position);
}

function blazePackRoutePoints(bot, destPos = null, opts = null) {
  const me = bot?.entity?.position;
  if (!me) return [];
  const controlled = opts?.controlledSpawnerApproach === true;
  const maxAhead = Math.max(1, Math.min(12, Number(opts?.maxAhead ?? (controlled ? 1 : 2))));
  const out = [];
  const seen = new Set();
  const push = (point) => {
    const p = blazePackFinitePoint(point);
    if (!p) return;
    const key = `${Math.floor(p.x * 4)},${Math.floor(p.y * 4)},${Math.floor(p.z * 4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };
  const explicitPath = bot?.pathfinder?.path;
  const livePath = bot?._blazePackRouteLivePath;
  const capturedPath = bot?._blazePackRoutePath;
  const rawPath = explicitPath || livePath || capturedPath;
  const rawNodes = Array.isArray(rawPath) ? rawPath : Array.isArray(rawPath?.nodes) ? rawPath.nodes : Array.isArray(rawPath?.path) ? rawPath.path : [];
  const nodes = [];
  for (const node of rawNodes) {
    const p = blazePackPathNodePoint(node);
    if (p) nodes.push(p);
  }
  if (nodes.length) {
    const hintedCursor = Number(bot?.pathfinder?.pathCursor ?? bot?.pathfinder?.pathIndex ?? rawPath?.cursor ?? rawPath?.index);
    let startIx = Number.isFinite(hintedCursor)
      ? Math.max(0, Math.min(nodes.length, Math.floor(hintedCursor)))
      : rawPath === capturedPath
        ? Math.max(0, Math.min(nodes.length, Math.floor(Number(bot?._blazePackRouteCursor) || 0)))
        : 0;
    // The captured path_update array still contains nodes already walked
    // past. Do not judge the backward node as the next edge: once the bot
    // has crossed it toward the following node, the forward edge is the one
    // that matters. This is what lets a same-snapshot outward retreat pass.
    for (let step = 0; step < 3 && startIx < nodes.length; step++) {
      const a = nodes[startIx];
      const reached = Math.abs(Number(a.x) - Number(me.x)) <= 0.35
        && Math.abs(Number(a.z) - Number(me.z)) <= 0.35
        && Math.abs(Number(a.y) - Number(me.y)) < 1;
      let advance = reached;
      if (!advance && startIx + 1 < nodes.length) {
        const b = nodes[startIx + 1];
        const vx = Number(b.x) - Number(a.x);
        const vz = Number(b.z) - Number(a.z);
        const len2 = vx * vx + vz * vz;
        if (len2 > 0.0001) {
          const along = ((Number(me.x) - Number(a.x)) * vx + (Number(me.z) - Number(a.z)) * vz) / len2;
          const dA = Math.hypot(Number(a.x) - Number(me.x), Number(a.y) - Number(me.y), Number(a.z) - Number(me.z));
          const dB = Math.hypot(Number(b.x) - Number(me.x), Number(b.y) - Number(me.y), Number(b.z) - Number(me.z));
          advance = along > 0.55 && dB < dA - 0.05;
        }
      }
      if (!advance) break;
      startIx += 1;
    }
    if (rawPath === capturedPath) {
      try { bot._blazePackRouteCursor = startIx; } catch {}
    }
    for (let i = startIx; i < nodes.length && out.length < maxAhead; i++) push(nodes[i]);
  }
  if (!out.length) {
    let dx = 0;
    let dz = 0;
    const vx = Number(bot?.entity?.velocity?.x || 0);
    const vz = Number(bot?.entity?.velocity?.z || 0);
    if (Math.hypot(vx, vz) > 0.05) {
      dx = vx;
      dz = vz;
    } else {
      const cs = bot?.controlState || bot?.controlStates || bot?._controls || {};
      const forward = (cs.forward === true ? 1 : 0) - (cs.back === true ? 1 : 0);
      const strafe = (cs.right === true ? 1 : 0) - (cs.left === true ? 1 : 0);
      if (forward || strafe) {
        const yaw = Number(bot?.entity?.yaw || 0);
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);
        dx = fx * forward + rx * strafe;
        dz = fz * forward + rz * strafe;
      }
    }
    const len = Math.hypot(dx, dz);
    if (len > 0.01) {
      push({
        x: Number(me.x) + dx / len * 0.9,
        y: Number(me.y),
        z: Number(me.z) + dz / len * 0.9,
      });
    }
  }
  return out.slice(0, maxAhead);
}

export function blazeLivePackMoveVeto(bot, destPos = null, opts = null) {
  const snap = blazeLivePackSnapshot(bot, 24);
  const controlled = opts?.controlledSpawnerApproach === true;
  const contactStep = controlled && opts?.contactStep === true;
  if ((!contactStep && snap.count < 4) || !snap.nearest?.position) return null;
  const dest = blazePackFinitePoint(destPos);
  const routePoints = Array.isArray(opts?.routePoints)
    ? opts.routePoints.map(blazePackFinitePoint).filter(Boolean)
    : blazePackRoutePoints(bot, dest, { controlledSpawnerApproach: controlled, maxAhead: controlled ? 1 : 8 });
  const candidates = [];
  const seen = new Set();
  const addCandidate = (point) => {
    const p = blazePackFinitePoint(point);
    if (!p) return;
    const key = `${Math.floor(p.x * 8)},${Math.floor(p.y * 8)},${Math.floor(p.z * 8)}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(p);
  };
  for (const point of routePoints) addCandidate(point);
  if (!(controlled && opts?.exactStep !== true)) addCandidate(dest);
  if (!candidates.length) return null;
  for (const candidate of candidates) {
    const next = blazePackPointMetrics(snap, candidate);
    const destNearestD = next.nearestD;
    const destCoreD = next.coreD;
    const deepens = destNearestD < snap.nearestD - 0.05 || destCoreD < snap.coreD - 0.05;
    if (controlled) {
      // A long controlled spawner approach goal can legitimately point at the
      // cage centre: the live tracker judges the next walked edge on this same
      // entity snapshot. Contact steps remain hard-capped at 2.75m.
      if (opts?.exactStep !== true && candidates.indexOf(candidate) > 0) continue;
      if (opts?.contactStep === true) {
        if (snap.nearestD <= 2.75 || destNearestD <= 2.75) {
          return {
            reason: "pack-contact",
            b24: snap.count,
            nearest: snap.nearestD,
            destNearest: destNearestD,
            coreD: snap.coreD,
            destCore: destCoreD,
            controlled: true,
          };
        }
        continue;
      }
      const curClose = snap.nearestD <= 6.5;
      const destClose = destNearestD <= 6.5;
      if ((!curClose && destClose) || (curClose && deepens)) {
        return {
          reason: !curClose && destClose ? "pack-close-entry" : "pack-deepen",
          b24: snap.count,
          nearest: snap.nearestD,
          destNearest: destNearestD,
          coreD: snap.coreD,
          destCore: destCoreD,
          controlled: true,
        };
      }
      continue;
    }
    const curOccupied = snap.nearestD <= 4.5 || snap.coreD <= 4.0;
    const destOccupied = destNearestD <= 4.5 || destCoreD <= 4.0;
    if ((destOccupied && !curOccupied) || (snap.nearestD <= 6.5 && deepens)) {
      return {
        reason: destOccupied && !curOccupied ? "pack-zone" : "pack-deepen",
        b24: snap.count,
        nearest: snap.nearestD,
        destNearest: destNearestD,
        coreD: snap.coreD,
        destCore: destCoreD,
      };
    }
  }
  return null;
}

function blazeLivePackControlledTickVeto(bot, track, opts = null) {
  const snap = blazeLivePackSnapshot(bot, 24);
  const contactStep = opts?.contactStep === true;
  if ((!contactStep && snap.count < 4) || !snap.nearest?.position) {
    track.armed = false;
    track.inside = false;
    return null;
  }
  const nextPos = blazePackFinitePoint(opts?.nextPos) || blazePackRoutePoints(bot, opts?.destPos || null, { controlledSpawnerApproach: true, maxAhead: 1 })[0] || null;
  track.armed = true;
  track.inside = contactStep ? snap.nearestD <= 2.75 : snap.nearestD <= 6.5;
  track.nearest = snap.nearestD;
  track.coreD = snap.coreD;
  if (!nextPos) return null;
  const next = blazePackPointMetrics(snap, nextPos);
  if (contactStep) {
    if (snap.nearestD <= 2.75 || next.nearestD <= 2.75) {
      return {
        reason: "pack-contact",
        b24: snap.count,
        nearest: snap.nearestD,
        destNearest: next.nearestD,
        coreD: snap.coreD,
        destCore: next.coreD,
        controlled: true,
      };
    }
    return null;
  }
  const curClose = snap.nearestD <= 6.5;
  const nextClose = next.nearestD <= 6.5;
  const deepens = next.nearestD < snap.nearestD - 0.05 || next.coreD < snap.coreD - 0.05;
  if ((!curClose && nextClose) || (curClose && deepens)) {
    return {
      reason: !curClose && nextClose ? "pack-close-entry" : "pack-deepen",
      b24: snap.count,
      nearest: snap.nearestD,
      destNearest: next.nearestD,
      coreD: snap.coreD,
      destCore: next.coreD,
      controlled: true,
    };
  }
  return null;
}

function blazePackGoalPoint(goal) {
  if (!goal) return null;
  const entityPos = blazePackFinitePoint(goal.entity?.position);
  if (entityPos) return entityPos;
  const x = Number(goal.x);
  const y = Number(goal.y);
  const z = Number(goal.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function cancelBlazePackMotion(bot) {
  try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder best-effort */ }
  try { bot.clearControlStates?.(); } catch { /* controls best-effort */ }
}

export function cancelBlazePackMove(bot, goal, destPos = null) {
  const veto = blazeLivePackMoveVeto(bot, destPos || blazePackGoalPoint(goal));
  if (!veto) return null;
  cancelBlazePackMotion(bot);
  return veto;
}

export function installBlazePackMoveGuard(bot) {
  if (!bot || bot._blazePackMoveGuardInstalled === true || typeof bot.on !== "function") return false;
  bot._blazePackMoveGuardInstalled = true;
  bot._blazePackRoutePath = Array.isArray(bot._blazePackRoutePath) ? bot._blazePackRoutePath : [];
  bot.on("path_update", (result) => {
    try {
      const nodes = Array.isArray(result?.path) ? result.path : [];
      bot._blazePackRouteLivePath = Array.isArray(result?.path) ? result.path : null;
      bot._blazePackRouteCursor = 0;
      bot._blazePackRoutePath = nodes.map((node) => {
        const p = blazePackPathNodePoint(node);
        return p ? { x: p.x, y: p.y, z: p.z } : null;
      }).filter(Boolean);
    } catch {
      bot._blazePackRoutePath = [];
    }
  });
  bot.on("path_reset", () => {
    try {
      bot._blazePackRoutePath = [];
      bot._blazePackRouteLivePath = null;
      bot._blazePackRouteCursor = 0;
    } catch {}
  });
  bot.on("physicsTick", () => {
    try {
      const goal = bot.pathfinder?.goal || null;
      if (!goal || goal._blazePackGotoManaged === true) return;
      const controlled = goal.blazePackControlledSpawnerApproach === true;
      let veto = null;
      if (controlled) {
        goal._blazePackControlledTrack = goal._blazePackControlledTrack || { armed: false, inside: false, nearest: Infinity, coreD: Infinity };
        veto = blazeLivePackControlledTickVeto(bot, goal._blazePackControlledTrack, {
          contactStep: goal.blazePackGuardContactStep === true,
          destPos: blazePackGoalPoint(goal),
        });
      } else {
        veto = blazeLivePackMoveVeto(bot, blazePackGoalPoint(goal));
      }
      if (!veto) return;
      cancelBlazePackMotion(bot);
      bot._blazePackMoveGuardVeto = { at: Date.now(), reason: veto.reason, b24: veto.b24, nearest: veto.nearest };
    } catch {
      /* guard is best-effort and must never break physics */
    }
  });
  return true;
}

export async function sneakStepTo(bot, tx, ty, tz, timeoutMs = 3200) {
  const p0 = bot.entity?.position;
  if (!p0) return false;
  const cellDx = tx - Math.floor(p0.x);
  const cellDz = tz - Math.floor(p0.z);
  if (Math.floor(p0.y) !== ty || Math.abs(cellDx) + Math.abs(cellDz) !== 1) return false;
  installNetherCliffControlLock(bot);
  bot._cliffSneakReleasePending = false;
  bot._cliffSneakLock = true;
  try { bot.pathfinder?.setGoal?.(null); } catch { }
  const raw = bot._cliffRawSetControlState || bot.setControlState.bind(bot);
  for (const k of ["back", "left", "right"]) {
    try { raw(k, false); } catch { }
  }
  const until = Date.now() + timeoutMs;
  let centered = false;
  let settled = false;
  try {
    const brakeEnd = Math.min(until, Date.now() + 650);
    while (Date.now() < brakeEnd) {
      const v = bot.entity?.velocity || {};
      raw("sneak", true); raw("sprint", false); raw("jump", false); raw("forward", false);
      if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.08) break;
      await sleep(35);
    }
    while (Date.now() < until) {
      const p = bot.entity?.position;
      if (!p) break;
      const dx = tx + 0.5 - p.x;
      const dz = tz + 0.5 - p.z;
      const d = Math.hypot(dx, dz);
      raw("sneak", true); raw("sprint", false); raw("jump", false);
      if (d > 0.25) {
        const yaw = Math.atan2(-dx, -dz);
        try { await bot.lookAt(new Vec3(tx + 0.5, ty, tz + 0.5)); } catch { }
        try { await bot.look(yaw, 0, true); } catch { }
        raw("forward", true);
      } else {
        centered = true;
        raw("forward", false);
        const v = bot.entity?.velocity || {};
        if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.02) {
          settled = true;
          break;
        }
      }
      await sleep(45);
    }
  } finally {
    raw("forward", false);
    for (const k of ["back", "left", "right"]) {
      try { raw(k, false); } catch { }
    }
    raw("sneak", true);
    const end = Date.now() + 700;
    while (Date.now() < end) {
      const v = bot.entity?.velocity || {};
      if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.02) {
        settled = true;
        break;
      }
      raw("sneak", true); raw("sprint", false); raw("jump", false);
      await sleep(45);
    }
    if (settled && bot.entity?.onGround !== false) {
      bot._cliffSneakLock = false;
      raw("sneak", false);
    } else {
      bot._cliffSneakReleasePending = true;
      try { raw("sneak", true); } catch { }
    }
  }
  return centered && settled;
}

function edgeGuardSneak(bot) {
  try {
    if (!bot?.entity?.position) return false;
    if (bot.pathfinder?.isBuilding?.()) return true;
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const v = bot.entity.velocity || { x: 0, z: 0 };
    const sx = Math.abs(v.x) > 0.06 ? Math.sign(v.x) : 0;
    const sz = Math.abs(v.z) > 0.06 ? Math.sign(v.z) : 0;
    const leads = new Set();
    if (sx) leads.add(`${sx},0`);
    if (sz) leads.add(`0,${sz}`);
    if (sx && sz) leads.add(`${sx},${sz}`);
    const seen = new Set();
    let lethal = 0;
    let drops = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [sx, sz]]) {
      if ((!dx && !dz) || seen.has(`${dx},${dz}`)) continue;
      seen.add(`${dx},${dz}`);
      const s = columnScan(at, p.x + dx, p.y, p.z + dz, 4);
      if (s === "hot" || s === "void") {
        lethal += 1;
        if (leads.has(`${dx},${dz}`)) return true;
      } else if (s === "drop") drops += 1;
    }
    return drops === 0 && lethal >= 2;
  } catch {
    return false;
  }
}

// Nether corner-cut veto: a diagonal step sweeps the two adjacent corner
// cells — (dir.x,0) and (0,dir.z) — at the move's foot level. When either
// corner column is open for more than maxDropDown(=2) cells below that
// level, the walker's hitbox can slip over the lip mid-diagonal — a fall
// the cardinal drop-checks never see (getMoveDiagonal never consults
// maxDropDown). Refuse the diagonal before its A* cost runs; the cardinal
// steps into the same columns still belong to the drop/forward moves.
// Installed per-instance (getNeighbors calls this.getMoveDiagonal) and
// only ever attached to the nether-tuned movements.
function netherCornerVeto(movements) {
  if (movements._cornerVeto) return;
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

export function setupMovements(bot, mcData) {
  const movements = new Movements(bot, mcData);
  movements.canDig = true;
  movements.allowSprinting = true;
  // infested_* blocks hatch a silverfish when broken — the staircase diggers
  // already refuse them, but canDig also lets every goto tunnel through an
  // egg on the way to its goal. Mark the whole family unbreakable.
  for (const b of bot.registry?.blocksArray || []) {
    if (b?.name?.startsWith("infested_")) movements.blocksCantBreak.add(b.id);
  }
  // default liquidCost=1 makes a lake a free shortcut: 3 drownings + a
  // drowned kill in one hour all came from paths routed through water
  // 40 still walked a trek into a river. 1000 loses to any land detour
  // inside the search radius, so A* does not treat a lake as a shortcut.
  // Nether lava is priced like a wall: water evaporates, so a lake path
  // is never a shortcut. Overworld stays at 1000.
  const inNether = /the_nether/i.test(String(bot.game?.dimension || ""));
  movements.liquidCost = inNether ? 10000 : 1000;
  if (inNether) movements.lavaCost = 10000;
  if (inNether && "maxDropDown" in movements) movements.maxDropDown = 2;
  // nether rims kill on a 2-block hop — no parkour jumps, no sprint strides,
  // no pillar towers off a ledge, no free-motion straight lines to entities
  if (inNether) {
    movements.allowParkour = false;
    movements.allowSprinting = false;
    movements.allow1by1towers = false;
    movements.allowFreeMotion = false;
    netherCornerVeto(movements);
  }
  // the constructor's avoid list knows "fire" but not its blue twin — a
  // soul-valley detour through a soul_fire patch ignites the walker
  if (bot.registry.blocksByName.soul_fire) movements.blocksToAvoid.add(bot.registry.blocksByName.soul_fire.id);
  // the constructor seeds only dirt+cobblestone as bridge stock — nether
  // legs live on netherrack/blackstone, and running dry mid-lake is fatal.
  // cobbled_deepslate is unshifted first: ghast fireballs don't melt it.
  for (const n of ["netherrack", "blackstone", "basalt"]) {
    if (bot.registry.itemsByName[n]) movements.scafoldingBlocks.push(bot.registry.itemsByName[n].id);
  }
  if (inNether && bot.registry.itemsByName.cobbled_deepslate) {
    movements.scafoldingBlocks.unshift(bot.registry.itemsByName.cobbled_deepslate.id);
  }
  // pick-stone reserve: the pool stops seeing the cobble family once the
  // bank runs <=12 — a bridge leg must not deck away pick heads (run 071413)
  gateScaffoldReserve(bot, movements);
  // A scaffolded bridge over lava is legal but only pays when no rock route
  // exists: one ghast fireball or misstep ends the run mid-lake. Price lava
  // underfoot so solid ground wins inside the search radius — 50 stays under
  // the 100 move-cap, so a true only-way crossing still resolves. magma is
  // the survivable cousin — it drains a shieldless walker over a patch, so
  // it gets a smaller price rather than a ban.
  const hotUnder = (block) => {
    try {
      if (!block?.position) return 0;
      const under = bot.blockAt(new Vec3(block.position.x, block.position.y - 1, block.position.z));
      if (!under) return 0;
      if (under.name === "lava") return 50;
      if (under.name === "magma_block") return 30;
      return 0;
    } catch {
      return 0;
    }
  };
  movements.exclusionAreasStep.push(hotUnder);
  movements._ours = true;
  bot.pathfinder.setMovements(movements);
  // mineflayer-collectblock swaps in ITS OWN bare Movements inside collect()
  // — liquidCost=1, no lava pricing, dontCreateFlow=false. Re-key that
  // instance too so an ore grab along a lava shelf keeps the same hazard
  // pricing; the two dig flags it flips per-collect stay as the plugin
  // sets them. Tagged _hardened, NOT _ours: after the collect ends the
  // executeAction prologue must still restore OUR configured movements.
  const cbMove = bot.collectBlock?.movements;
  if (cbMove && !cbMove._hardened) {
    cbMove.liquidCost = inNether ? 10000 : 1000;
    if (inNether) cbMove.lavaCost = 10000;
    if (inNether && "maxDropDown" in cbMove) cbMove.maxDropDown = 2;
    if (inNether) {
      cbMove.allowParkour = false;
      cbMove.allowSprinting = false;
      cbMove.allow1by1towers = false;
      cbMove.allowFreeMotion = false;
      netherCornerVeto(cbMove);
    }
    for (const n of ["netherrack", "blackstone", "basalt"]) {
      if (bot.registry.itemsByName[n]) cbMove.scafoldingBlocks.push(bot.registry.itemsByName[n].id);
    }
    if (inNether && bot.registry.itemsByName.cobbled_deepslate && Array.isArray(cbMove.scafoldingBlocks)) {
      cbMove.scafoldingBlocks.unshift(bot.registry.itemsByName.cobbled_deepslate.id);
    }
    cbMove.exclusionAreasStep.push(hotUnder);
    cbMove._hardened = true;
  } else if (cbMove && inNether) {
    cbMove.liquidCost = 10000;
    cbMove.lavaCost = 10000;
    if ("maxDropDown" in cbMove) cbMove.maxDropDown = 2;
    cbMove.allowParkour = false;
    cbMove.allowSprinting = false;
    cbMove.allow1by1towers = false;
    cbMove.allowFreeMotion = false;
    if (bot.registry.itemsByName.cobbled_deepslate && Array.isArray(cbMove.scafoldingBlocks)) {
      const id = bot.registry.itemsByName.cobbled_deepslate.id;
      const at = cbMove.scafoldingBlocks.indexOf(id);
      if (at > 0) cbMove.scafoldingBlocks.splice(at, 1);
      if (at !== 0) cbMove.scafoldingBlocks.unshift(id);
    }
  }
  // collectBlock's own pool keeps the same reserve rule
  if (cbMove) gateScaffoldReserve(bot, cbMove);
  tuneFragile(bot);
  // tuneFragile is now nether-aware and keeps the caps itself — re-apply
  // anyway so an older call-site ordering can't leave a lava shortcut open.
  if (inNether) {
    movements.lavaCost = 10000;
    movements.liquidCost = 10000;
    if ("maxDropDown" in movements) movements.maxDropDown = 2;
    movements.allowParkour = false;
    movements.allowSprinting = false;
    movements.allow1by1towers = false;
    movements.allowFreeMotion = false;
  }
  // mineflayer-tool bug: equipForBlock recurses forever when the bot owns no
  // item that can harvest the target and getFromChest is set — retrieveTools
  // resolves instantly on an empty chest list, so each recursion level leaves a
  // suspended async frame until the process OOMs. Strip getFromChest when no
  // chests are configured so it errors out instead of recursing.
  if (bot.tool?.equipForBlock && !bot.tool._equipPatched) {
    const orig = bot.tool.equipForBlock.bind(bot.tool);
    bot.tool.equipForBlock = (block, options = {}, cb) => {
      if (options.getFromChest && !(bot.tool.chestLocations?.length)) {
        const { getFromChest, ...rest } = options;
        options = rest;
      }
      return orig(block, options, cb);
    };
    bot.tool._equipPatched = true;
  }
  // Unbounded A* search in dense 3D terrain (jungle canopy, caves) explodes the
  // node space until the process OOMs — cap cost radius and think time; all our
  // goals are local.
  bot.pathfinder.searchRadius = 48;
  bot.pathfinder.thinkTimeout = 2500;
}

export async function goto(bot, goal, timeoutMs, netherExploreGuard = null) {
  return new Promise((resolve, reject) => {
    const netherish = /nether/i.test(String(bot.game?.dimension || ""));
    // Opt-in from explore nether only. Other gotos pass no guard and keep the old poll.
    const guard = netherExploreGuard && typeof netherExploreGuard === "object" ? netherExploreGuard : null;
    const guardStartHp = Number(guard?.startHp);
    const guardMaxDrop = Number.isFinite(Number(guard?.maxHpDrop)) ? Number(guard.maxHpDrop) : 6;
    const guardBlazeDist = Number.isFinite(Number(guard?.blazeDist)) ? Number(guard.blazeDist) : 6;
    const guardCx = Number(guard?.demotedCenter?.x);
    const guardCz = Number(guard?.demotedCenter?.z);
    const guardHasCenter = Number.isFinite(guardCx) && Number.isFinite(guardCz);
    const guardStartPos = bot?.entity?.position;
    const guardStartDH = guardHasCenter && guardStartPos
      ? Math.hypot(Number(guardStartPos.x) - guardCx, Number(guardStartPos.z) - guardCz)
      : NaN;
    let done = false;
    let timer = null;
    let poll = null;
    let packTick = null;
    let sneakHeld = false;
    let gotoMarked = false;
    const setSneak = (v) => {
      if (v === sneakHeld) return;
      sneakHeld = v;
      try {
        bot.setControlState("sneak", v);
      } catch {
        /* entity gone */
      }
    };
    const finish = (fn) => {
      if (done) return;
      done = true;
      if (bot._phaseMove === goal) bot._phaseMove = null;
      if (gotoMarked) {
        gotoMarked = false;
        bot._netherGotoActive = Math.max(0, (Number(bot._netherGotoActive) || 0) - 1);
      }
      clearTimeout(timer);
      clearInterval(poll);
      setSneak(false);
      bot.removeListener?.("goal_reached", onReached);
      bot.removeListener?.("path_update", onPath);
      if (packTick) {
        bot.removeListener?.("physicsTick", packTick);
        packTick = null;
      }
      fn();
    };
    timer = setTimeout(() => {
      // a throwing setGoal (pathfinder torn down mid-walk) skipped finish()
      // and left this promise unsettled — the owning step then burned its
      // whole 100s budget. Resolve a recoverable fail instead; "no path"
      // below stays a reject so the two stay distinguishable.
      try {
        bot.pathfinder.setGoal(null);
      } catch {
       
      }
      finish(() => resolve({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }));
    }, finiteNumber(timeoutMs, 45000, 1000, 180000));
    // goal_reached fires for ANY goal that completes — resolve only on ours,
    // or a combat-reflex goal finishing masquerades as our move succeeding.
    const onReached = (g) => {
      if (g === goal) finish(() => resolve());
    };
    const onPath = (r) => {
      if (r?.status === "noPath" && bot.pathfinder.goal === goal) {
        bot.pathfinder.setGoal(null);
        finish(() => reject(new Error("no path")));
      }
    };
    bot.on("goal_reached", onReached);
    bot.on("path_update", onPath);
    // Mark a phase-owned move in flight: the combat reflex must not steal the
    // pathfinder to chase while one is active (it may still hit/kite/flee).
    bot._phaseMove = goal;
    // Nether drop guard (run_20261121_0128): a walk that slips off a rim
    // falls into the y~29 lava sea — the feet-lava check below only fires
    // after contact. Killing the path at -3m leaves a survivable hop.
    const y0 = bot.entity?.position?.y;
    if (netherish) {
      gotoMarked = true;
      bot._netherGotoActive = (Number(bot._netherGotoActive) || 0) + 1;
    }
    const controlledSpawnerApproach = goal?.blazePackControlledSpawnerApproach === true;
    if (goal && typeof goal === "object") goal._blazePackGotoManaged = true;
    const packGuardOpts = controlledSpawnerApproach
      ? { controlledSpawnerApproach: true, exactStep: goal?.blazePackGuardExactStep === true, contactStep: goal?.blazePackGuardContactStep === true }
      : null;
    const controlledPackTrack = { armed: false, inside: false, nearest: Infinity, coreD: Infinity };
    const initialPackVeto = controlledSpawnerApproach && goal?.blazePackGuardExactStep !== true
      ? null
      : blazeLivePackMoveVeto(bot, blazePackGoalPoint(goal), packGuardOpts);
    if (initialPackVeto) {
      finish(() => resolve({ ok: false, reason: "blaze-pack-guard", message: `blaze pack guard b24=${initialPackVeto.b24} nearest=${round1(initialPackVeto.nearest)}` }));
      return;
    }
    const abortBlazePackGuard = () => {
      if (done) return false;
      const veto = controlledSpawnerApproach
        ? blazeLivePackControlledTickVeto(bot, controlledPackTrack, { contactStep: goal?.blazePackGuardContactStep === true, destPos: blazePackGoalPoint(goal) })
        : blazeLivePackMoveVeto(bot, blazePackGoalPoint(goal));
      if (!veto) return false;
      cancelBlazePackMotion(bot);
      finish(() => resolve({ ok: false, reason: "blaze-pack-guard", message: `blaze pack guard b24=${veto.b24} nearest=${round1(veto.nearest)}` }));
      return true;
    };
    if (typeof bot.on === "function") {
      packTick = () => {
        abortBlazePackGuard();
      };
      bot.on("physicsTick", packTick);
    }
    const abortExploreGuard = () => {
      if (done || !guard) return false;
      const hpNow = Number(bot?.health);
      if (Number.isFinite(guardStartHp) && Number.isFinite(hpNow) && guardStartHp - hpNow >= guardMaxDrop) {
        try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder already down */ }
        try { bot.clearControlStates?.(); } catch { /* entity gone */ }
        finish(() => resolve({ ok: false, reason: "nether-hp-drop", message: "nether hp drop" }));
        return true;
      }
      const me = bot?.entity?.position;
      if (!me || !guardHasCenter || !Number.isFinite(guardStartDH)) return false;
      const dH = Math.hypot(Number(me.x) - guardCx, Number(me.z) - guardCz);
      const goalX = Number(goal?.x);
      const goalZ = Number(goal?.z);
      const goalDH = Number.isFinite(goalX) && Number.isFinite(goalZ)
        ? Math.hypot(goalX - guardCx, goalZ - guardCz)
        : NaN;
      // Leaving the cage (dH grew, or the goal is farther and we have not
      // closed) is not an approach. Closing inside 14m still aborts below.
      const movingOut = dH > guardStartDH + 0.25
        || (Number.isFinite(goalDH) && goalDH > dH && dH + 1e-3 >= guardStartDH);
      if (movingOut) return false;
      if (!(dH < 14) || !(dH < guardStartDH - 0.05)) return false;
      const blazeClose = Object.values(bot?.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity || e.isValid === false) return false;
        const n = String(e?.name || "").toLowerCase().replace(/^minecraft:/, "");
        if (n !== "blaze") return false;
        const dx = Number(e.position.x) - Number(me.x);
        const dy = Number(e.position.y) - Number(me.y);
        const dz = Number(e.position.z) - Number(me.z);
        return [dx, dy, dz].every(Number.isFinite) && Math.hypot(dx, dy, dz) <= guardBlazeDist;
      });
      if (!blazeClose) return false;
      try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder already down */ }
      try { bot.clearControlStates?.(); } catch { /* entity gone */ }
      finish(() => resolve({ ok: false, reason: "nether-demoted-approach", message: "nether demoted spawner approach" }));
      return true;
    };
    try {
      bot.pathfinder.setGoal(goal);
    } catch (err) {
      finish(() => reject(err));
      return;
    }
    poll = setInterval(() => {
      if (abortBlazePackGuard()) return;
      if (abortExploreGuard()) return;
      // iter38 run-50: the per-tick hazard watcher pinned an abort — bail the
      // goto on the next poll instead of riding the move into the lava for
      // the rest of the step. The watcher already nulled the goal (which the
      // superseded check below also catches); this covers the case where the
      // goal somehow survived or was re-set before the consumer stepped in.
      if (bot._hazardAbort) {
        try {
          bot.pathfinder.setGoal(null);
        } catch {
         
        }
        finish(() => reject(new Error("hazard abort")));
        return;
      }
      // Our goal was cleared or replaced (combat reflex, stop, another goto)
      if (bot.pathfinder.goal !== goal) finish(() => reject(new Error("goal superseded")));
      // Require real falling speed — a walked-down staircase sits below the
      // start too, but its vy barely dips under -0.3 while a ledge drop
      // accelerates past -0.4 within the first second.
      const vy = bot.entity?.velocity?.y ?? 0;
      if (
        !done &&
        netherish &&
        typeof y0 === "number" &&
        bot.entity?.position &&
        bot.entity.position.y < y0 - 1.8 &&
        vy < -0.35
      ) {
        bot.pathfinder.setGoal(null);
        bot.clearControlStates?.();
        finish(() => reject(new Error("nether drop")));
      }
      try {
        const oxy = bot.oxygenLevel;
        const feet = bot.entity ? bot.blockAt(bot.entity.position.floored()) : null;
        const head = bot.entity ? bot.blockAt(bot.entity.position.floored().offset(0, 1, 0)) : null;
        const under = bot.entity ? bot.blockAt(bot.entity.position.floored().offset(0, -1, 0)) : null;
        if (feet && /lava/.test(feet.name || "") || head && /lava/.test(head.name || "")) {
          bot.pathfinder.setGoal(null);
          finish(() => reject(new Error("lava")));
        } else if (
          feet && WET_BLOCK.test(feet.name || "") && under && WET_BLOCK.test(under.name || "")
        ) {
          bot.pathfinder.setGoal(null);
          finish(() => reject(new Error("deep water")));
        } else if (typeof oxy === "number" && oxy < 6 && head && /water|bubble|kelp/.test(head.name || "")) {
          bot.pathfinder.setGoal(null);
          finish(() => reject(new Error("low air")));
        } else if ((bot.health ?? 20) <= 6 && bot.entity) {
          // Velocity, not look direction. A yaw check cancelled every stair
          // the moment the eyes pointed at a drop.
          const vx = bot.entity.velocity?.x ?? 0;
          const vz = bot.entity.velocity?.z ?? 0;
          const sx = Math.abs(vx) >= Math.abs(vz) && Math.abs(vx) > 0.06 ? Math.sign(vx) : 0;
          const sz = sx === 0 && Math.abs(vz) > 0.06 ? Math.sign(vz) : 0;
          if (sx || sz) {
            const f = bot.entity.position.floored();
            let air = 0;
            for (let dy = 1; dy <= 4; dy++) {
              const b = bot.blockAt(f.offset(sx, -dy, sz));
              if (!b || /^(air|cave_air|void_air)$/.test(b.name)) air++;
              else break;
            }
            if (air >= 4) {
              bot.pathfinder.setGoal(null);
              bot.clearControlStates();
              finish(() => reject(new Error("ledge")));
            }
          }
        }
        // Bridge guard: the pathfinder sneaks only while it is placing —
        // walking the just-placed line between nodes happens at full speed,
        // and sprint over a 1-wide lava crossing ends in the lake. Hold
        // sneak while the footing is a knife-edge instead.
        const edge = edgeGuardSneak(bot);
        setSneak(edge);
        if (edge) {
          // a ghast in fireball range makes a bridge leg a losing bet —
          // its shots shatter the netherrack line under the walker. Bail
          // off the edge toward cover instead of finishing the crossing.
          const ghast = Object.values(bot.entities || {}).find(
            (e) =>
              e?.position &&
              e !== bot.entity &&
              String(e.name || "") === "ghast" &&
              e.position.distanceTo(bot.entity.position) < 40
          );
          if (ghast) {
            setSneak(false);
            bump("nether_bails");
            try {
              bot.pathfinder.setGoal(
                new goals.GoalInvert(new goals.GoalNear(ghast.position.x, ghast.position.y, ghast.position.z, 30)),
                true
              );
            } catch {
              /* still bail the goto itself */
            }
            finish(() => reject(new Error("ghast over bridge")));
            // stop this tick's remaining checks — a "hostile close" abort
            // here would clear the retreat goal we just handed the bot
            return;
          }
        }
        const armedNow = bot.inventory?.items().some((i) => /_sword|_axe/.test(i.name));
        if (!armedNow && bot.entity) {
          const me = bot.entity.position;
          const threat = Object.values(bot.entities || {}).some((e) => {
            if (!e?.position || e === bot.entity) return false;
            const n = String(e.name || "");
            if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(n)) return false;
            if (Math.abs(e.position.y - me.y) > 8) return false;
            const d = e.position.distanceTo(me);
            const ranged = /skeleton|stray|pillager|witch/.test(n);
            return d < (ranged ? 16 : 8);
          });
          if (threat) {
            // A flee goal is farther from the shooter than we are. Cancelling
            // that goto pinned the bot in crossbow range (the pillager shot).
            const goal = bot.pathfinder.goal;
            const gx = goal?.x;
            const gz = goal?.z;
            let fleeing = false;
            if (Number.isFinite(gx) && Number.isFinite(gz)) {
              let near = null;
              let best = 1e9;
              for (const e of Object.values(bot.entities || {})) {
                if (!e?.position || e === bot.entity) continue;
                if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || ""))) continue;
                const d = e.position.distanceTo(me);
                if (d < best) {
                  best = d;
                  near = e;
                }
              }
              if (near) {
                const goalD = Math.hypot(gx - near.position.x, gz - near.position.z);
                if (goalD > best + 4) fleeing = true;
              }
            }
            if (!fleeing) {
              bot.pathfinder.setGoal(null);
              bot.clearControlStates();
              finish(() => reject(new Error("hostile close")));
            }
          }
        }
      } catch {
        /* air check is best-effort */
      }
    }, 250);
    abortExploreGuard();
  });
}

export function sleep(ms) {
  const k = process.env.SELFTEST_FAST === "1" ? 20 : 1;
  return new Promise((r) => setTimeout(r, Math.ceil(ms / k)));
}
