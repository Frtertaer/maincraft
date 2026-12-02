// Roof highway: the escape when the y=72 travel beam cages the run inside
// a basalt-deltas pocket (run_20261121_153112: every beam marked dead or
// hemmed, the watchdog pinning one 8m cell for 12 straight steps). The bot
// poles/stairs up into the 114..118 roof band — no ledges, no ghasts, no
// sea inside solid mass — then bores straight 1x2 cardinal legs, 320m at a
// time cycling x+/z+/x-/z-, until the belt detector pins a fortress site.
// Then the run stops wandering: a 1x2 column is PROVEN solid from roof to
// deck, zigzag-dug down to the site level, and the bot bores out onto the
// bricks. Every dig and step keeps the tunnel's guards — the roof is still
// the nether; one wrong cell is the same lava sea, ~85m lower.
import { Vec3 } from "vec3";
import { cheapestAdequatePick } from "./actions.js";
import {
  blockAt,
  isAir,
  hotKind,
  standableFloor,
  diggable,
  cellHazard,
  lavaGoal,
  digSolid,
  safeGoto,
  placeIntoCell,
  plugLavaNear,
  coverItem,
  pickBridgeItem,
  bridgeStock,
  invItems,
  dist3,
  distH,
  sneakStep,
  sneakBridge,
  fortressTunnel,
  fortressBlockName,
  travelDone,
  memOf,
  stairUp,
  poleUp,
  turn90,
  mineTunnelGold,
  refillNetherBlocks,
  SPAWNER,
  hasExposedCliff,
  jumpEnclosedSafe,
  openJumpBanned,
  railOpenSides,
  eatCookedPorkchop,
  fortressMemoryAnchor,
  FORTRESS_MEMORY_NEAR_H,
  FORTRESS_WORK_HIGH,
  nearestWallFace,
  cliffWallBurrow,
  firmStock,
  sleep,
  absorbStuckRise,
} from "./nether-fortress.js";

export const ROOF_LO = 114, ROOF_HI = 118;

// The 9-face seep jacket, same table W1 hoists as BORE_FACES inside
// nether-fortress.js — kept as a local mirror because the name is not on
// the W1 export contract. Lateral faces at feet AND head level plus the
// cell above the head: a lava pocket on any of them seeps through the
// shared face the moment the pick opens it (run_20261121_052355 burned
// exactly that way mid-bore).
const BORE_FACES = [
  [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
  [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
  [0, 2, 0],
];

const LAVA = /^(lava|flowing_lava)$/;
const isLava = (b) => LAVA.test(b?.name || "");
const solidCube = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && !hotKind(b));
const namedBlock = (b) => !!(b && (fortressBlockName(b.name || "") || SPAWNER.test(b.name || "")));
const isBedrock = (b) => b?.name === "bedrock";

// iter21: dropSafe mirror — nether-fortress.js keeps its own copy
// module-local (not on the export contract, and this file loads by dynamic
// import), so the step-down guards below run the same 3x3x4 skirt scan
// verbatim: lava under the target feet cell, or a column that stays open
// more than 2 deep, vetoes the drop.
function dropSafe(bot, x, y, z) {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      let open = 0;
      for (let dy = 1; dy <= 4; dy++) {
        const b = blockAt(bot, x + ox, y - dy, z + oz);
        if (b && hotKind(b) === "lava") return false;
        if (b && b.boundingBox === "block" && !isAir(b)) break; // solid column — safe
        open += 1;
        if (open > 2) return false; // void deeper than 2 — a fall, not a step
      }
    }
  }
  return true;
}

// iter21: dropSafe's lava half without the void clause — a 1-wide ledge
// hanging over open void is the wall descent's normal case, but lava
// anywhere in the 3x3x4 under the landing still vetoes the step.
function skirtHot(bot, x, y, z) {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      for (let dy = 1; dy <= 4; dy++) {
        const b = blockAt(bot, x + ox, y - dy, z + oz);
        if (b && hotKind(b) === "lava") return true;
        if (b && b.boundingBox === "block" && !isAir(b)) break; // sealed behind rock
      }
    }
  }
  return false;
}

// iter21: plugs/treads inside solid mass spend the soft diggable stock
// first — netherrack ahead of coverItem's cobble-first order — so the
// blast-firm stacks stay reserved for ghast-open deck cells.
function massItem(bot) {
  const rack = (invItems(bot) || []).find((i) => i && i.name === "netherrack" && (i.count || 0) > 0);
  return rack || coverItem(bot) || pickBridgeItem(bot, false);
}

// What "verified solid" means for a descent shaft: a full cube on every
// level — never air, never hot, never gravel (it drops the moment the cell
// under it opens), never the unbreakable/spawner family. A column that
// hides brick or a cage is left for the fortress floor to announce, not
// for the pick to chew through blind.
const COLUMN_BAN = /^bedrock|barrier|obsidian|crying_obsidian|reinforced_deepslate|end_portal|end_portal_frame|spawner|blaze_spawner|mob_spawner$/;
const columnSolid = (b) =>
  !!(
    b &&
    b.boundingBox === "block" &&
    !isAir(b) &&
    !hotKind(b) &&
    b.name !== "gravel" &&
    !COLUMN_BAN.test(b.name || "")
  );

// Feet-shaft preflight. Breaking the block under the boots joins that cell
// to the column, so three open cells beneath it is already a >3-block
// commit. Scan the centre column four deep before the pick swings, and the
// four side-neighbour columns at the dig level/two below it for lava that
// would be released sideways or catch the fall. Unknown chunks refuse too:
// a blind shaft is never a safe shaft.
export function shaftFloorDigSafe(bot, x, feetY, z) {
  const floorY = Math.floor(feetY) - 1;
  const lava = (b) => !!(b && (isLava(b) || hotKind(b) === "lava"));
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let yy = floorY; yy >= floorY - 2; yy--) {
      if (lava(blockAt(bot, x + ox, yy, z + oz))) return false;
    }
  }
  let open = 0;
  for (let yy = floorY - 1; yy >= floorY - 4; yy--) {
    const b = blockAt(bot, x, yy, z);
    if (!b || lava(b)) return false;
    if (b.boundingBox === "block" && !isAir(b) && !hotKind(b)) break;
    open += 1;
    if (open >= 3) return false;
  }
  return true;
}

// iter25: the halt every refusal shares — goal cleared, every motion
// control zeroed, sneak pinned. A leg that stops stepping never rides
// its momentum over the lip it just refused (run 27: the tunnel stepped
// into a dug cell whose floor was air and the ledge did the rest).
function roofHalt(bot) {
  try {
    bot.pathfinder?.setGoal?.(null);
  } catch {
    /* no pathfinder */
  }
  for (const k of ["forward", "back", "left", "right", "sprint", "jump"]) {
    try {
      bot.setControlState?.(k, false);
    } catch {
      /* already clear */
    }
  }
  try {
    bot.setControlState?.("sneak", true);
  } catch {
    /* controls gone */
  }
}

// iter25 floor-lock: the pick just opened feet (nx,y,nz) and head
// (nx,y+1,nz) — the step in is refused until the floor cell (nx,y-1,nz)
// re-reads standableFloor AND not hot. On refusal: halt on the spot,
// then lay ONE tread into the floor cell off the current floor's side
// face (placeIntoCell already awaits the server solid confirm) and
// re-read — only a confirmed standable readback earns the step. A hot
// floor is never treaded; the caller's refusal path (next direction,
// deck bridge, cavern rise/flank) owns the handoff.
async function roofFloorLock(bot, nx, y, nz) {
  const f0 = blockAt(bot, nx, y - 1, nz);
  if (standableFloor(f0) && !hotKind(f0)) return true;
  roofHalt(bot);
  if (f0 && hotKind(f0)) return false; // lava under the mouth — no tread
  const item = massItem(bot);
  if (!item || !(await placeIntoCell(bot, item, nx, y - 1, nz))) return false;
  const f1 = blockAt(bot, nx, y - 1, nz);
  return !!(standableFloor(f1) && !hotKind(f1));
}

// iter25 thin-wall preempt: when the cell one past the dig target — or
// the floor under it — already reads air, the crust the pick is opening
// is one cell thin over the cavern. Sneak stays pinned through the whole
// step so a rollback or overshoot stops AT the edge, not past it.
function roofThinWallHold(bot, nx, y, nz, dx, dz) {
  const back = blockAt(bot, nx + dx, y, nz + dz);
  const backFloor = blockAt(bot, nx + dx, y - 1, nz + dz);
  if (isAir(back) || isAir(backFloor)) {
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
    return true;
  }
  return false;
}

// Cardinal at a target the way siteBeam picks: the axis with the larger
// remaining gap gets the leg, so the run closes on the site one long axis
// at a time instead of diagonaling into pocket walls.
const aimCardinal = (state, dx, dz) => {
  if (Math.abs(dx) > Math.abs(dz)) {
    state._fortressAxis = "x";
    state._fortressSign = dx >= 0 ? 1 : -1;
  } else {
    state._fortressAxis = "z";
    state._fortressSign = dz >= 0 ? 1 : -1;
  }
};

// iter79 run-98: once the roof highway is on the y>=92 band, a known
// fortress is a two-axis approach. The bigger remaining gap is the
// course; the other closing axis is the detour. A local lip (lava pocket,
// one void, undiggable face, bridge refusal) must not 180° back down the
// corridor the bore just dug — that rollback walked x=110→87 for eleven
// minutes after the site was already pinned, and |dx| then outgrew |dz|
// so the aim never returned to -z. Alignment (<=12m on one axis) hands
// the step to the axis that still has gap.
const ROOF_ALIGN = 12;

function pinHeading(mem, axis, sign) {
  const sg = sign === -1 ? -1 : 1;
  const prev = `${mem._fortressAxis || ""}${mem._fortressSign || ""}`;
  mem._fortressAxis = axis === "z" ? "z" : "x";
  mem._fortressSign = sg;
  const b = mem._fortressBeam;
  if (b && (b.axis === "x" || b.axis === "z")) {
    b.axis = mem._fortressAxis;
    b.sign = sg;
  } else {
    mem._fortressBeam = { axis: mem._fortressAxis, sign: sg, since: Date.now() };
  }
  return prev !== `${mem._fortressAxis}${sg}`;
}

function closingHeads(pos, site) {
  const dx = site.x - pos.x;
  const dz = site.z - pos.z;
  const heads = [
    { axis: "x", sign: dx >= 0 ? 1 : -1, gap: Math.abs(dx) },
    { axis: "z", sign: dz >= 0 ? 1 : -1, gap: Math.abs(dz) },
  ].sort((a, b) => b.gap - a.gap);
  return heads.filter((h) => h.gap > ROOF_ALIGN).concat(heads.filter((h) => h.gap <= ROOF_ALIGN && h.gap > 1.5));
}

function beamDeadNear(mem, pos, axis, sign) {
  const m = mem._beamDead?.[`${axis},${sign}`];
  return !!m && distH(pos, m) < 24 && Date.now() - (m.t || 0) < 180000;
}

function lipBlocks(mem, pos, axis, sign) {
  const ban = mem._roofLipBan;
  if (!ban || Date.now() - (ban.t || 0) > 25000) return false;
  if (ban.axis !== axis || ban.sign !== sign) return false;
  const fx = axis === "x" ? sign : 0;
  const fz = axis === "z" ? sign : 0;
  return ban.x === Math.floor(pos.x) + fx && ban.z === Math.floor(pos.z) + fz;
}

// Read-only. Lava, void, water, and undiggable faces are refusals. An open
// dug corridor (air over a standable floor) is NOT a refusal — that is the
// tunnel a blind 180 would re-walk, and the heading picker must choose it
// only when it actually closes on the site.
function localAhead(bot, pos, axis, sign) {
  const y = Math.floor(pos.y);
  const nx = Math.floor(pos.x) + (axis === "x" ? sign : 0);
  const nz = Math.floor(pos.z) + (axis === "z" ? sign : 0);
  const hz = cellHazard(bot, nx, y, nz);
  if (hz === "lava" || hz === "void" || hz === "water") return hz;
  const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
  if (undig(blockAt(bot, nx, y, nz)) || undig(blockAt(bot, nx, y + 1, nz))) return "solid";
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (hotKind(blockAt(bot, nx + ox, y, nz + oz)) === "lava") return "pocket";
    if (hotKind(blockAt(bot, nx + ox, y + 1, nz + oz)) === "lava") return "pocket";
  }
  return null;
}

// iter80 run-99: bypass x/z flipped for four minutes on one cell (11,-34).
// A heading that already failed to move that cell stays refused for two
// minutes so the next arm takes the ceiling or an untried sector.
function bypassFailKey(pos, axis, sign) {
  const sg = sign === -1 ? "-" : "+";
  return `${Math.floor(pos.x)},${Math.floor(pos.z)}:${axis}${sg}`;
}

function noteBypassFail(mem, pos, axis, sign) {
  if (!mem || !pos) return;
  const bag = mem._roofBypassFail || (mem._roofBypassFail = {});
  bag[bypassFailKey(pos, axis, sign)] = Date.now();
  const keys = Object.keys(bag);
  if (keys.length > 48) delete bag[keys[0]];
  // The cell key expires as soon as the shuffle steps one block (run 112
  // flipped x+/z+ for four minutes around (11,118,101)). A 12m region
  // holds the failed heading across that shuffle.
  const sg = sign === -1 ? -1 : 1;
  const regs = Array.isArray(mem._roofBypassReg) ? mem._roofBypassReg : (mem._roofBypassReg = []);
  regs.push({ x: pos.x, z: pos.z, axis: axis === "z" ? "z" : "x", sign: sg, t: Date.now() });
  if (regs.length > 16) regs.shift();
}

function bypassFailed(mem, pos, axis, sign) {
  const t = mem?._roofBypassFail?.[bypassFailKey(pos, axis, sign)];
  if (t && Date.now() - t < 120000) return true;
  const sg = sign === -1 ? -1 : 1;
  const ax = axis === "z" ? "z" : "x";
  const now = Date.now();
  return (mem?._roofBypassReg || []).some(
    (r) => r && r.axis === ax && r.sign === sg && now - (r.t || 0) < 45000 && Math.hypot(pos.x - r.x, pos.z - r.z) < 12
  );
}

function seenAhead(mem, pos, axis, sign, n = 8) {
  const trail = Array.isArray(mem._roofTrail) ? mem._roofTrail : [];
  let seen = 0;
  for (let k = 1; k <= n; k++) {
    const x = Math.floor(pos.x) + (axis === "x" ? sign * k : 0);
    const z = Math.floor(pos.z) + (axis === "z" ? sign * k : 0);
    if (trail.some((c) => c.x === x && c.z === z)) seen += 1;
  }
  return seen;
}

function noteRoofTrail(mem, pos) {
  const trail = Array.isArray(mem._roofTrail) ? mem._roofTrail : (mem._roofTrail = []);
  const x = Math.floor(pos.x);
  const z = Math.floor(pos.z);
  const last = trail[trail.length - 1];
  if (!last || last.x !== x || last.z !== z) trail.push({ x, z });
  if (trail.length > 48) trail.shift();
}

// iter88/iter93: blind roof search remembers 32×32 sectors from the first
// nether step, at any height. The y>=108 gate forgot the spawn corridor,
// so the ceiling course walked it again (run 112: +z from (3,116,-50)
// through z=-50..+10). The short trail above forgets an 80-block
// corridor; this set is what forbids walking it backwards.
const ROOF_SECTOR = 32;
const ROOF_LEG_M = 150;
// iter101: vanilla 1.16+ nether_complexes (fortress ~40% / bastion ~60%) sit
// on a fixed 432×432 grid — region (rx,rz) = (floor(x/432), floor(z/432)).
// Run 120 spent 25 min boring ONE region (-1,-1) down to (-300,-204) instead
// of sweeping across x=0/z=0 into the neighbouring regions. Track per-region
// metres and steer the blind leg to a fresh region after ROOF_REGION_M.
const ROOF_REGION = 432;
const ROOF_REGION_M = 200;

function regionOf(x, z) {
  return `${Math.floor(x / ROOF_REGION)},${Math.floor(z / ROOF_REGION)}`;
}

// Metres walked inside the current 432-region. Reset on a region change.
function noteRoofRegion(mem, pos) {
  if (!mem || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
  const key = regionOf(pos.x, pos.z);
  if (mem._roofRegionKey !== key) {
    mem._roofRegionKey = key;
    mem._roofRegionM = 0;
    mem._roofRegionAt = { x: pos.x, z: pos.z };
    return;
  }
  const at = mem._roofRegionAt;
  if (at) {
    const d = Math.hypot(pos.x - at.x, pos.z - at.z);
    if (d >= 1) {
      mem._roofRegionM = (mem._roofRegionM || 0) + d;
      mem._roofRegionAt = { x: pos.x, z: pos.z };
    }
  }
}

// The four regions around the origin, nearest first by Chebyshev distance from
// the bot's region. Deterministic, seed-agnostic: the inner ring of the
// quadrant grid always exists, so a blind search sweeps it before diving deep.
function nearestInnerRegions(pos) {
  const crx = Math.floor(pos.x / ROOF_REGION);
  const crz = Math.floor(pos.z / ROOF_REGION);
  const ring = [[-1, -1], [0, -1], [-1, 0], [0, 0]];
  return ring
    .map(([rx, rz]) => ({ rx, rz, d: Math.max(Math.abs(rx - crx), Math.abs(rz - crz)) }))
    .sort((a, b) => a.d - b.d);
}

// Axis/sign that crosses into region (rx,rz) from pos: closes the larger gap
// first; ties break toward the gap that actually leaves the current region.
function axisTowardRegion(pos, rx, rz) {
  const gx = rx * ROOF_REGION + ROOF_REGION / 2 - pos.x;
  const gz = rz * ROOF_REGION + ROOF_REGION / 2 - pos.z;
  return Math.abs(gx) >= Math.abs(gz)
    ? { axis: "x", sign: gx >= 0 ? 1 : -1 }
    : { axis: "z", sign: gz >= 0 ? 1 : -1 };
}

// iter102: universal blind-sweep node chain. The four inner nether_complexes
// regions (-1,-1),(0,-1),(-1,0),(0,0) have fixed centres (rx*432+216,
// rz*432+216); a blind roof search rides a transit to ONE node at a time
// rather than re-picking a cardinal every ~30m step (run 121: 53 ping-pong
// sector flips in a box x>=8, z∈[-55,53] around spawn). Nodes visited within
// NODE_REACH of the bot, or inside a bastion region, are done. Seed-agnostic:
// pure 432-grid geometry, no coordinates from any particular world.
const NODE_REACH = 72;
function roofNodeChain(pos) {
  const crx = Math.floor(pos.x / ROOF_REGION);
  const crz = Math.floor(pos.z / ROOF_REGION);
  const inner = [[-1, -1], [0, -1], [-1, 0], [0, 0]];
  const ring = inner.map(([rx, rz]) => ({ rx, rz, cx: rx * ROOF_REGION + ROOF_REGION / 2, cz: rz * ROOF_REGION + ROOF_REGION / 2 }));
  // deterministic nearest-first by Chebyshev region distance, then centre gap
  return ring
    .map((n) => ({ ...n, d: Math.max(Math.abs(n.rx - crx), Math.abs(n.rz - crz)), gap: Math.hypot(n.cx - pos.x, n.cz - pos.z) }))
    .sort((a, b) => a.d - b.d || a.gap - b.gap);
}

// Nearest not-yet-done node. A node is done when the bot is within NODE_REACH
// of its centre (scan coverage) or its region is a known bastion.
function nextRoofNode(mem, pos) {
  for (const n of roofNodeChain(pos)) {
    if (mem._bastionRegions && mem._bastionRegions.has(`${n.rx},${n.rz}`)) continue;
    if (Math.hypot(n.cx - pos.x, n.cz - pos.z) <= NODE_REACH) continue;
    return n;
  }
  return null;
}

// Cardinal for the current transit to node n. Ride the larger gap first so the
// leg is a single cardinal until that axis aligns; the other axis then closes.
// At most 1–2 turns per node, not a per-step cardinal reflip.
function transitCardinal(pos, n) {
  const gx = n.cx - pos.x;
  const gz = n.cz - pos.z;
  if (Math.abs(gx) >= Math.abs(gz) && Math.abs(gx) > 8) return { axis: "x", sign: gx >= 0 ? 1 : -1 };
  if (Math.abs(gz) > 8) return { axis: "z", sign: gz >= 0 ? 1 : -1 };
  return Math.abs(gx) >= Math.abs(gz)
    ? { axis: "x", sign: gx >= 0 ? 1 : -1 }
    : { axis: "z", sign: gz >= 0 ? 1 : -1 };
}

// iter101 Fix B: register a bastion region from a scan cluster. Called by
// scanFortressBand (no extra blockAt reads). Latching per-region; a ruined
// portal (few bricks, no chiseled/gilded) never trips the thresholds.
export function noteBastionCluster(mem, cx, cz, strongCount, brickCount) {
  if (!mem || !Number.isFinite(cx) || !Number.isFinite(cz)) return false;
  const confident = strongCount > 0 && brickCount >= 8;
  if (!confident) return false;
  const rx = Math.floor(cx / ROOF_REGION);
  const rz = Math.floor(cz / ROOF_REGION);
  if (!(mem._bastionRegions instanceof Set)) mem._bastionRegions = new Set();
  const key = `${rx},${rz}`;
  if (mem._bastionRegions.has(key)) return false;
  mem._bastionRegions.add(key);
  // Drop the blind leg so commitRoofCourse re-picks away from the bastion.
  mem._roofNeedCourse = true;
  mem._roofBypass = null;
  return true;
}

function sectorOf(x, z) {
  return `${Math.floor(x / ROOF_SECTOR)},${Math.floor(z / ROOF_SECTOR)}`;
}

export function noteRoofSector(mem, pos) {
  if (!mem || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
  if (!(mem._roofSeen instanceof Set)) mem._roofSeen = new Set();
  const key = sectorOf(pos.x, pos.z);
  if (mem._roofSeen.has(key)) return;
  mem._roofSeen.add(key);
  if (!Array.isArray(mem._roofSeenQ)) mem._roofSeenQ = [];
  mem._roofSeenQ.push(key);
  if (mem._roofSeenQ.length > 256) mem._roofSeen.delete(mem._roofSeenQ.shift());
}

// Sectors the belt sweep actually covered. A scanned disc with no fortress
// is not a fresh roof quadrant — the highway must leave it, not recross it.
export function noteRoofScan(mem, x, z, radius = 96) {
  if (!mem || !Number.isFinite(x) || !Number.isFinite(z)) return;
  const r = radius > 0 ? radius : 96;
  const x0 = Math.floor((x - r) / ROOF_SECTOR);
  const x1 = Math.floor((x + r) / ROOF_SECTOR);
  const z0 = Math.floor((z - r) / ROOF_SECTOR);
  const z1 = Math.floor((z + r) / ROOF_SECTOR);
  for (let sx = x0; sx <= x1; sx++) {
    for (let sz = z0; sz <= z1; sz++) {
      const cx = sx * ROOF_SECTOR + ROOF_SECTOR / 2;
      const cz = sz * ROOF_SECTOR + ROOF_SECTOR / 2;
      if (Math.hypot(cx - x, cz - z) > r + ROOF_SECTOR / 2) continue;
      noteRoofSector(mem, { x: cx, y: 0, z: cz });
    }
  }
}

function sectorsAheadKeys(pos, axis, sign, n = 5) {
  const sx = Math.floor(pos.x / ROOF_SECTOR);
  const sz = Math.floor(pos.z / ROOF_SECTOR);
  const keys = [];
  const extra = [];
  // Standing a few blocks inside the next sector still looks down the
  // corridor just walked (run 112: x=-6, sector -1, spawn column is x=0).
  if (axis === "z") {
    const edge = pos.x - sx * ROOF_SECTOR;
    if (edge < 8) extra.push(-1);
    if (edge > ROOF_SECTOR - 8) extra.push(1);
  } else {
    const edge = pos.z - sz * ROOF_SECTOR;
    if (edge < 8) extra.push(-1);
    if (edge > ROOF_SECTOR - 8) extra.push(1);
  }
  for (let k = 1; k <= n; k++) {
    const bx = sx + (axis === "x" ? sign * k : 0);
    const bz = sz + (axis === "z" ? sign * k : 0);
    keys.push(`${bx},${bz}`);
    for (const e of extra) keys.push(axis === "z" ? `${bx + e},${bz}` : `${bx},${bz + e}`);
  }
  return keys;
}

// Unvisited sectors ahead score up. A sector already walked scores down,
// and a nearer one scores down harder — returning into the corridor loses
// to any fresh outward ray.
function sectorScore(mem, pos, axis, sign, n = 5) {
  const seen = mem?._roofSeen;
  let score = 0;
  sectorsAheadKeys(pos, axis, sign, n).forEach((k, i) => {
    if (seen && seen.has(k)) score -= 100 - i * 10;
    else score += 10;
  });
  return score;
}

function reversesCorridor(mem, axis, sign) {
  const out = mem?._roofOut;
  if (!out || (out.axis !== "x" && out.axis !== "z")) return false;
  const sg = out.sign === -1 ? -1 : 1;
  return out.axis === (axis === "z" ? "z" : "x") && sg === -sign;
}

function rememberOutward(mem, axis, sign, pos) {
  mem._roofOut = {
    axis: axis === "z" ? "z" : "x",
    sign: sign === -1 ? -1 : 1,
    x0: pos?.x || 0,
    z0: pos?.z || 0,
  };
}

// Short perpendicular (6–12) onto the other closing axis, or onto an
// unseen 90° sector when the fortress is still unknown. Does not dead-mark
// the cardinal: a 3-minute _beamDead on z- is what kept run 98 from retrying
// the site after one bore stop.
function armRoofBypass(bot, mem, pos, site, log) {
  const blockedAxis = mem._fortressAxis === "z" ? "z" : "x";
  const blockedSign = mem._fortressSign === -1 ? -1 : 1;
  mem._roofLipBan = {
    x: Math.floor(pos.x) + (blockedAxis === "x" ? blockedSign : 0),
    z: Math.floor(pos.z) + (blockedAxis === "z" ? blockedSign : 0),
    axis: blockedAxis,
    sign: blockedSign,
    t: Date.now(),
  };
  let axis = null;
  let sign = 1;
  let why = "sector";
  if (site && Number.isFinite(site.x) && Number.isFinite(site.z)) {
    const heads = closingHeads(pos, site).filter((h) => !(h.axis === blockedAxis && h.sign === blockedSign));
    const live = heads.find(
      (h) =>
        !beamDeadNear(mem, pos, h.axis, h.sign) &&
        !lipBlocks(mem, pos, h.axis, h.sign) &&
        !localAhead(bot, pos, h.axis, h.sign) &&
        !bypassFailed(mem, pos, h.axis, h.sign)
    );
    if (live) {
      axis = live.axis;
      sign = live.sign;
      why = "site";
    }
  }
  const blind = !(site && Number.isFinite(site.x) && Number.isFinite(site.z));
  if (!axis) {
    const perp = blockedAxis === "x" ? "z" : "x";
    const candidates = [1, -1]
      .map((sg) => ({
        sg,
        seen: seenAhead(mem, pos, perp, sg),
        score: sectorScore(mem, pos, perp, sg, 5),
        block: localAhead(bot, pos, perp, sg),
        back: blind && reversesCorridor(mem, perp, sg),
      }))
      .filter((c) => !c.block && !bypassFailed(mem, pos, perp, c.sg) && !c.back);
    if (!candidates.length) {
      mem._roofBypassHold = { x: Math.floor(pos.x), z: Math.floor(pos.z), n: 6 };
      if (blind) mem._roofNeedCourse = true;
      return false;
    }
    candidates.sort((a, b) => b.score - a.score || a.seen - b.seen);
    axis = perp;
    sign = candidates[0].sg;
    mem._roofSide = sign;
    why = "sector";
  }
  const dist = 6 + ((mem._roofBypassN || 0) % 4) * 2;
  mem._roofBypassN = (mem._roofBypassN || 0) + 1;
  // A blind bypass is a 6–12m sidestep. The resume is the outward search
  // vector, never the perpendicular that just failed — that is how a
  // blocked +x became a walk back down the dug corridor.
  const out = blind && mem._roofOut && (mem._roofOut.axis === "x" || mem._roofOut.axis === "z") ? mem._roofOut : null;
  mem._roofBypass = {
    axis,
    sign,
    x0: pos.x,
    z0: pos.z,
    dist,
    resumeAxis: out ? out.axis : blockedAxis,
    resumeSign: out ? (out.sign === -1 ? -1 : 1) : blockedSign,
    flipped: false,
  };
  mem._cavFlank = null;
  mem._siteFlank = 0;
  pinHeading(mem, axis, sign);
  log?.(`[nether] roof bypass ${axis}${sign > 0 ? "+" : "-"} dist=${dist} blocked=${blockedAxis}${blockedSign > 0 ? "+" : "-"} ${why}`);
  return true;
}

// Pins the roof course for this step. Returns true when it owned the heading
// (site on the band, or a live bypass). False leaves the patrol leg in charge.
function applyRoofHeading(bot, mem, pos, site, log) {
  if (mem._roofBypass) {
    const b = mem._roofBypass;
    const gone = b.axis === "x" ? Math.abs(pos.x - b.x0) : Math.abs(pos.z - b.z0);
    const blocked = localAhead(bot, pos, b.axis, b.sign) || lipBlocks(mem, pos, b.axis, b.sign);
    if (gone >= (b.dist || 6)) {
      mem._roofBypass = null;
      if (!site) {
        const axis = b.resumeAxis === "z" ? "z" : "x";
        const sign = b.resumeSign === -1 ? -1 : 1;
        const leg = mem._roofLeg;
        if (!leg || leg.axis !== axis || leg.sign !== sign) {
          mem._roofLeg = { axis, sign, x0: pos.x, z0: pos.z };
        }
        pinHeading(mem, axis, sign);
      }
    } else if (blocked && !b.flipped) {
      noteBypassFail(mem, pos, b.axis, b.sign);
      const flipped = b.sign === -1 ? 1 : -1;
      const blind = !(site && Number.isFinite(site.x));
      // Flipping the bypass onto the outward corridor's reverse is the
      // x=80 → x=41 walk. Refuse it and ask for a fresh sector course.
      const banned = blind && reversesCorridor(mem, b.axis, flipped);
      b.flipped = true;
      b.x0 = pos.x;
      b.z0 = pos.z;
      if (banned || localAhead(bot, pos, b.axis, flipped) || bypassFailed(mem, pos, b.axis, flipped)) {
        if (!banned) noteBypassFail(mem, pos, b.axis, flipped);
        mem._roofBypass = null;
        mem._roofBypassHold = { x: Math.floor(pos.x), z: Math.floor(pos.z), n: 6 };
        if (blind) mem._roofNeedCourse = true;
      } else {
        b.sign = flipped;
        pinHeading(mem, b.axis, b.sign);
        return true;
      }
    } else if (blocked) {
      noteBypassFail(mem, pos, b.axis, b.sign);
      mem._roofBypass = null;
      mem._roofBypassHold = { x: Math.floor(pos.x), z: Math.floor(pos.z), n: 6 };
      if (!(site && Number.isFinite(site.x))) mem._roofNeedCourse = true;
    } else {
      pinHeading(mem, b.axis, b.sign);
      return true;
    }
  }
  if (!(site && pos.y >= 92)) return false;
  // A 16–24m cavern flank aimed at the open tunnel must not outrank the site.
  mem._cavFlank = null;
  mem._siteFlank = 0;
  const heads = closingHeads(pos, site);
  if (heads.length && heads.every((h) => beamDeadNear(mem, pos, h.axis, h.sign))) mem._beamDead = {};
  const live = heads.find((h) => !beamDeadNear(mem, pos, h.axis, h.sign) && !lipBlocks(mem, pos, h.axis, h.sign));
  const pick = live || heads[0];
  if (!pick) return false;
  if (pinHeading(mem, pick.axis, pick.sign)) {
    log?.(`[nether] roof course ${pick.axis}${pick.sign > 0 ? "+" : "-"} gap=${pick.gap | 0}`);
  }
  return true;
}

// The bridge-or-bore pick every roof move shares: a void column ahead, or
// a next cell with no standable floor and nothing solid the pick could
// take — that is deck work. Anything else is a 1x2 bore cell.
function legNeedsBridge(bot, state) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const ax = state._fortressAxis === "z" ? "z" : "x";
  const sg = state._fortressSign === -1 ? -1 : 1;
  const nx = ax === "x" ? x + sg : x;
  const nz = ax === "z" ? z + sg : z;
  const feet = blockAt(bot, nx, y, nz);
  const head = blockAt(bot, nx, y + 1, nz);
  const floor = blockAt(bot, nx, y - 1, nz);
  // run 071655: a cell with diggable feet over a void floor deadlocked the
  // highway — this predicate sent it to the bore (solid feet), and the
  // bore refused the void (stop) — while sneakBridge's fin-cut was built
  // for exactly it. Floorless is deck work whenever it isn't hot.
  const hz = cellHazard(bot, nx, y, nz);
  return hz === "void" || (!standableFloor(floor) && hz !== "lava" && hz !== "water");
}

// One leg step along the live _fortressAxis heading. {roof:true} keeps
// both movers on the highway rules: the bridge cuts 1-cell fins when the
// firm bag is full and runs 96 open cells instead of 36; the bore never
// steers and reports its own stop. Returns meters actually moved.
async function roofMover(bot, mcData, state, log, deadline) {
  const p = bot.entity?.position;
  if (!p || Date.now() > deadline - 1800) return { moved: 0, via: "tunnel" };
  const before = { x: p.x, y: p.y, z: p.z };
  // iter25 drop-arrest: every mover here works at ONE level — a >=1.5
  // y-fall measured between leg start and any await's return is a ledge
  // slip, never a legal move (run 27: rise on an open ledge, 105→84).
  // Halt every control on the spot, pin sneak, and flag the leg so the
  // caller's travelDone names it and the safe path owns the next call.
  const dropped = () => {
    const np = bot.entity?.position;
    return !!(np && np.y <= before.y - 1.5);
  };
  const arrest = (via) => {
    roofHalt(bot);
    return { moved: 0, via, drop: true };
  };
  // iter79: a roof goto that leaves the heading (run 98 bore-z walked the
  // open x-tunnel 113→87) is not progress. Halt as soon as the body is
  // 2.5m behind the course or 4m off the axis; the step arms a bypass.
  const axW = state._fortressAxis === "z" ? "z" : "x";
  const sgW = state._fortressSign === -1 ? -1 : 1;
  const offCourse = (np) => {
    if (!np) return false;
    const along = axW === "x" ? (np.x - before.x) * sgW : (np.z - before.z) * sgW;
    const off = axW === "x" ? Math.abs(np.z - before.z) : Math.abs(np.x - before.x);
    return along < -2.5 || off > 4;
  };
  const watch = setInterval(() => {
    const q = bot.entity?.position;
    if (q && offCourse(q)) {
      state._roofRollback = true;
      roofHalt(bot);
    }
  }, 80);
  const pack = (r) => {
    if (r?.drop) return r;
    const np = bot.entity?.position;
    if (state._roofRollback || offCourse(np)) {
      state._roofRollback = false;
      return { moved: 0, via: r?.via || "tunnel", rollback: true };
    }
    return r;
  };
  try {
  if (legNeedsBridge(bot, state)) {
    // iter80 run-99: the +x bore at (125,116,1) was a 28-block cavern whose
    // ceiling was netherrack at y=117. Deck that mouth and the next gap
    // walk leaves the tube. Enter the stone first when it is in reach.
    const ceil = await roofCeilingEnter(bot, mcData, state, deadline).catch(() => 0);
    if (dropped()) return pack(arrest("rise"));
    if (ceil > 0) {
      await ghostFloorBack(bot, mcData, state, deadline);
      const np = bot.entity?.position;
      return pack({ moved: np ? dist3(np, before) : ceil, via: "rise" });
    }
    // iter22: a void mouth under a live rock stratum ducks under the cap —
    // the tunnel rises into the mass over the cavern and the bore chews
    // that layer, instead of churning a deck across open air.
    const rose = await roofCavernRise(bot, mcData, state, deadline).catch(() => 0);
    if (dropped()) return pack(arrest("rise"));
    if (rose > 0) {
      const np0 = bot.entity?.position;
      if (np0 && !legNeedsBridge(bot, state) && !state._roofRollback) {
        await fortressTunnel(bot, mcData, state, log, deadline, { roof: true }).catch(() => null);
        if (dropped()) return pack(arrest("tunnel"));
        await ghostFloorBack(bot, mcData, state, deadline);
        const np = bot.entity?.position;
        return pack({ moved: np ? dist3(np, before) : 0, via: "tunnel" });
      }
      // Risen but still void ahead — the step is spent climbing, not
      // decking; the next call re-reads the leg from the new level.
      await ghostFloorBack(bot, mcData, state, deadline);
      const np = bot.entity?.position;
      return pack({ moved: np ? dist3(np, before) : 0, via: "rise" });
    }
    const mv = await sneakBridge(bot, mcData, state, deadline, { roof: true }).catch(() => 0);
    if (dropped()) return pack(arrest("bridge"));
    // iter22: never advance on phantom floor — a deck cell rolled back to
    // "still air" under the boots halts the leg and steps one cell back.
    await ghostFloorBack(bot, mcData, state, deadline);
    const np = bot.entity?.position;
    const d = np ? dist3(np, before) : 0;
    return pack({ moved: d >= 0.5 ? d : typeof mv === "number" && mv > 0 ? mv : 0, via: "bridge" });
  }
  await fortressTunnel(bot, mcData, state, log, deadline, { roof: true }).catch(() => null);
  if (dropped()) return pack(arrest("tunnel"));
  let np = bot.entity?.position;
  let moved = np ? dist3(np, before) : 0;
  // iter22: inside unbroken mass a nearly-full first pass earns a second
  // bore on the same heading — the ~17-19m segment stretches to 24-32m a
  // call. The step deadline often dies with the first pass, so the second
  // gets its own 8s dig window inside verified rock; the trailing
  // setImmediate then yields the segment end to the fortress scan as
  // before.
  if (!state._roofRollback && moved >= 16 && np && boreAhead(bot, state)) {
    const segDeadline = Math.max(deadline, Date.now() + 8000);
    await fortressTunnel(bot, mcData, state, log, segDeadline, { roof: true }).catch(() => null);
    if (dropped()) return pack(arrest("tunnel"));
    np = bot.entity?.position;
    moved = np ? dist3(np, before) : moved;
    await new Promise((r) => setImmediate(r));
  }
  // iter22: the roof bore decks floor gaps too — a cell rolled back under
  // the boots gets the same halt+step-back as the bridge.
  await ghostFloorBack(bot, mcData, state, deadline);
  np = bot.entity?.position;
  return pack({ moved: np ? dist3(np, before) : moved, via: "tunnel" });
  } finally {
    clearInterval(watch);
  }
}

// iter21: the ceiling bedrock starts ~y=120. When it presses the tunnel
// head (bedrock at feet+2) the leg rides too high — sink one level in
// place so the bore's ceiling sits 1-2 below the cap. The drop commits
// only on a standable landing AND dropSafe's skirt scan; the pick never
// touches the bedrock itself. Returns true only when the bot sank.
async function roofBedrockSink(bot, mcData, deadline) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (!isBedrock(blockAt(bot, x, y + 2, z))) return false;
  const floor = blockAt(bot, x, y - 1, z);
  const deep = blockAt(bot, x, y - 2, z);
  if (!diggable(floor)) return false; // bedrock or air under the boots — no sink
  if (!standableFloor(deep) || hotKind(deep)) return false;
  if (!dropSafe(bot, x, y - 1, z)) return false;
  if (!(await digSolid(bot, mcData, x, y - 1, z, deadline))) return false;
  const ok = await safeGoto(bot, mcData, x, y - 1, z, 1, deadline).catch(() => false);
  const np = bot.entity?.position;
  return !!(ok && np && Math.floor(np.x) === x && Math.floor(np.y) === y - 1 && Math.floor(np.z) === z);
}

// The climb's last resort: every vertical trick failed inside the pocket,
// so take one lateral cell of roof mass if it is diggable, floored and
// lava-clean — a sidestep that re-seats the pole/stair on fresh rock. Same
// guards as the bore: pocket scan, 9-face seep jacket, verified arrival.
async function roofLateralBore(bot, mcData, state, deadline) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (Date.now() > deadline - 2500) break;
    const nx = x + dx;
    const nz = z + dz;
    const feet = blockAt(bot, nx, y, nz);
    const head = blockAt(bot, nx, y + 1, nz);
    const floor = blockAt(bot, nx, y - 1, nz);
    if (!diggable(feet) && !diggable(head)) continue; // not a wall — skip
    const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
    if (undig(feet) || undig(head)) continue;
    if (hotKind(feet) || hotKind(head) || hotKind(floor)) continue;
    if (!standableFloor(floor)) continue;
    if (cellHazard(bot, nx, y, nz) || lavaGoal(bot, nx, y, nz)) continue;
    // iter21: bedrock at the target's head+1 presses the tunnel ceiling —
    // skip the cell rather than re-seat the climb under the cap.
    if (isBedrock(blockAt(bot, nx, y + 2, nz))) continue;
    let plugFailed = false;
    for (const [ox, oy, oz] of BORE_FACES) {
      const fb = blockAt(bot, nx + ox, y + oy, nz + oz);
      if (!isLava(fb)) continue;
      // iter21: inside mass the plug spends netherrack, not the firm bag.
      if (!(await placeIntoCell(bot, massItem(bot), nx + ox, y + oy, nz + oz))) {
        plugFailed = true;
        break;
      }
    }
    if (plugFailed) continue;
    if (!(await plugLavaNear(bot, nx, y, nz, 16, deadline))) continue;
    if (diggable(feet) && !(await digSolid(bot, mcData, nx, y, nz, deadline))) continue;
    if (Date.now() < deadline - 1500 && diggable(blockAt(bot, nx, y + 1, nz))) {
      await digSolid(bot, mcData, nx, y + 1, nz, deadline);
    }
    // iter25 floor-lock: the dug cell is never entered until its floor
    // re-reads standable and not hot — a crust that opened onto air halts
    // here, gets one confirmed tread, or the direction is refused and the
    // next cardinal gets its turn instead of the void.
    if (!(await roofFloorLock(bot, nx, y, nz))) continue;
    // iter25 thin-wall: air at/under the cell past the dig means the crust
    // is one cell thick — sneak stays pinned through the whole step.
    roofThinWallHold(bot, nx, y, nz, dx, dz);
    // run 065824: roof-height moves hold sneak so a path overshoot stops at
    // the edge instead of stepping off it.
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
    const ok = await safeGoto(bot, mcData, nx, y, nz, 1, deadline);
    const np = bot.entity?.position;
    if (ok && np && Math.floor(np.x) === nx && Math.floor(np.z) === nz) {
      state._fortressAxis = dx !== 0 ? "x" : "z";
      state._fortressSign = (dx || dz) > 0 ? 1 : -1;
      return true;
    }
  }
  return false;
}

// iter22: is the next leg cell still inside boreable mass? Feeds the
// second-pass gate — a diggable 1x2 face over a solid floor with no
// hazard. An open corridor or a void mouth ends the segment instead.
function boreAhead(bot, state) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const ax = state._fortressAxis === "z" ? "z" : "x";
  const sg = state._fortressSign === -1 ? -1 : 1;
  const nx = ax === "x" ? x + sg : x;
  const nz = ax === "z" ? z + sg : z;
  const feet = blockAt(bot, nx, y, nz);
  const head = blockAt(bot, nx, y + 1, nz);
  const floor = blockAt(bot, nx, y - 1, nz);
  if (hotKind(feet) || hotKind(head) || hotKind(floor)) return false;
  if (!standableFloor(floor)) return false;
  if (cellHazard(bot, nx, y, nz)) return false;
  return !!(diggable(feet) || diggable(head));
}

// iter22: never advance on a phantom floor. A deck cell the server rolled
// back to "still air" — or any non-standable cell under the boots — halts
// the leg on the spot and steps one cell back along the axis onto a
// verified standable cell. A null read (missing chunk) is left alone:
// stepping blind off an unreadable cell is worse than standing.
async function ghostFloorBack(bot, mcData, state, deadline) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const under = blockAt(bot, x, y - 1, z);
  if (!under || standableFloor(under)) return false;
  try {
    bot.pathfinder?.setGoal?.(null);
  } catch {
    /* no pathfinder */
  }
  for (const k of ["forward", "back", "left", "right", "sprint", "jump"]) {
    try {
      bot.setControlState?.(k, false);
    } catch {
      /* already clear */
    }
  }
  const ax = state._fortressAxis === "z" ? "z" : "x";
  const sg = state._fortressSign === -1 ? -1 : 1;
  const bx = ax === "x" ? x - sg : x;
  const bz = ax === "z" ? z - sg : z;
  const bf = blockAt(bot, bx, y - 1, bz);
  const bt = blockAt(bot, bx, y, bz);
  const bh = blockAt(bot, bx, y + 1, bz);
  if (standableFloor(bf) && bt && isAir(bt) && bh && isAir(bh)) {
    try {
      bot.setControlState("sneak", true); // roof rule: every move is over void
    } catch {
      /* controls gone */
    }
    await sneakStep(bot, bx, y, bz, deadline).catch(() => false);
  }
  return true;
}

// iter80: open drop ahead (>=4, no lava) under a diggable netherrack ceiling
// in y+1..y+5 (never above y=120, never bedrock, never lava). Rise 2–4
// into that stone and let the bore own the highway. A cap that only
// starts at y=121 is bedrock skin — roofBedrockSink owns it, not a rise.
const CEIL_ROCK = /^(netherrack|basalt|blackstone)$/;

function openDropDepth(bot, x, y, z) {
  let open = 0;
  for (let dy = 1; dy <= 28; dy++) {
    const b = blockAt(bot, x, y - dy, z);
    if (!b) return 0;
    if (hotKind(b)) return -1;
    if (!isAir(b) && b.boundingBox === "block") return open;
    open += 1;
  }
  return open;
}

function ceilingBand(bot, x, y, z) {
  let base = 0;
  let top = 0;
  for (let dy = 1; dy <= 5; dy++) {
    const yy = y + dy;
    if (yy > 120) break;
    const b = blockAt(bot, x, yy, z);
    if (!b || hotKind(b)) return null;
    if (isBedrock(b)) break;
    if (isAir(b)) {
      if (base) break;
      continue;
    }
    if (!(diggable(b) && CEIL_ROCK.test(b.name || ""))) break;
    if (!base) base = yy;
    top = yy;
  }
  return base ? { base, top } : null;
}

async function roofCeilingEnter(bot, mcData, state, deadline) {
  const p = bot.entity?.position;
  if (!p) return 0;
  const y = Math.floor(p.y);
  if (y < 112 || y > 116) return 0;
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  const ax = state._fortressAxis === "z" ? "z" : "x";
  const sg = state._fortressSign === -1 ? -1 : 1;
  const nx = ax === "x" ? x + sg : x;
  const nz = ax === "z" ? z + sg : z;
  if (openDropDepth(bot, nx, y, nz) < 4) return 0;
  const ceil = ceilingBand(bot, nx, y, nz) || ceilingBand(bot, x, y, z);
  if (!ceil) return 0;
  let target = Math.min(ceil.top, y + 4, 120);
  if (target < ceil.base) target = ceil.base;
  // Headroom may be the bedrock cap. Land one lower so the pillar never
  // digs it; a solid netherrack cell at the landing stays.
  while (target > y && isBedrock(blockAt(bot, x, target + 1, z)) && target > ceil.base) target -= 1;
  if (target <= y || target > 120) return 0;
  for (let yy = y + 1; yy <= target; yy++) {
    const b = blockAt(bot, x, yy, z);
    if (!b || hotKind(b) || isBedrock(b)) return 0;
    if (!isAir(b) && !(diggable(b) && CEIL_ROCK.test(b.name || ""))) return 0;
  }
  if (hotKind(blockAt(bot, x, target + 1, z))) return 0;
  const mem = memOf(state);
  mem._workY = null;
  mem._riseMiss = 0;
  // poleUp's dig vacuum and tread place both pathfind. Over the run-99
  // cavern that goto left the lip (the mock lands on the floor cell; the
  // live bot walks the same goal). This rise digs and pillars in column.
  const rose = await ceilingPillar(bot, deadline, target).catch(() => 0);
  return rose > 0 ? rose : 0;
}

// In-column pillar into a confirmed netherrack ceiling. Digs only the two
// head cells, jumps under sneak, and clicks the tread onto the block just
// left. No GoalNear, no executeAction place: both walk a reference that
// sits over the void once the body has risen.
async function digCeilingCell(bot, x, y, z, deadline) {
  const block = blockAt(bot, x, y, z);
  if (!block) return false;
  if (isAir(block)) return true;
  if (hotKind(block) || isBedrock(block)) return false;
  if (!(diggable(block) && CEIL_ROCK.test(block.name || ""))) return false;
  if (y > 120) return false;
  if (hotKind(blockAt(bot, x, y + 1, z))) return false;
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (hotKind(blockAt(bot, x + ox, y, z + oz)) === "lava") return false;
  }
  if (Date.now() > deadline - 1200) return false;
  const pick = cheapestAdequatePick(bot, block) || invItems(bot).find((i) => /_pickaxe$/.test(i?.name || ""));
  if (pick && typeof bot.equip === "function") {
    try { await bot.equip(pick, "hand"); } catch { /* a fist still cracks netherrack */ }
  }
  try {
    await bot.dig(block);
  } catch {
    return false;
  }
  const after = blockAt(bot, x, y, z);
  return !after || isAir(after);
}

async function ceilingPillar(bot, deadline, target) {
  let rose = 0;
  const y0 = Math.floor(bot.entity?.position?.y ?? NaN);
  while (Date.now() < deadline - 1500 && rose < 4) {
    const p = bot.entity?.position;
    if (!p) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (y >= target || y > 120) break;
    const floor = blockAt(bot, x, y - 1, z);
    if (!standableFloor(floor) || hotKind(floor)) break;
    roofHalt(bot);
    let opened = true;
    for (const dy of [1, 2]) {
      if (!(await digCeilingCell(bot, x, y + dy, z, deadline))) {
        opened = false;
        break;
      }
    }
    // A y=113 cavern deck has its solid sheet at y+3. The jump's head
    // reaches that block and bonks, so the pillar used to return 0 and
    // the highway stayed in the holes (run 110). Open the one bonk cell
    // when it is ceiling rock. Bedrock is not dug; lava still refuses.
    if (opened && y + 3 <= 120) {
      const bonk = blockAt(bot, x, y + 3, z);
      if (bonk && !isAir(bonk) && !isBedrock(bonk) && !hotKind(bonk)) {
        if (!(await digCeilingCell(bot, x, y + 3, z, deadline))) opened = false;
      }
    }
    if (!opened) break;
    if (!standableFloor(blockAt(bot, x, y - 1, z))) {
      roofHalt(bot);
      break;
    }
    const item = coverItem(bot);
    if (!item) break;
    try { bot.setControlState("sneak", true); } catch { /* controls gone */ }
    try { bot.setControlState("jump", true); } catch { /* grounded */ }
    const t0 = Date.now();
    while (Date.now() - t0 < 900 && (bot.entity?.position?.y ?? y) - y < 1.12) {
      if (!standableFloor(blockAt(bot, x, y - 1, z))) break;
      await sleep(40);
    }
    try { bot.setControlState("jump", false); } catch { /* grounded */ }
    const py = bot.entity?.position?.y ?? y;
    if (py - y < 1.1) {
      roofHalt(bot);
      break;
    }
    const placed = await placeIntoCell(bot, item, x, y, z);
    const tread = blockAt(bot, x, y, z);
    const np = bot.entity?.position;
    if (
      !placed ||
      !standableFloor(tread) ||
      isAir(tread) ||
      hotKind(tread) ||
      !np ||
      np.y < y + 0.6 ||
      Math.floor(np.x) !== x ||
      Math.floor(np.z) !== z
    ) {
      roofHalt(bot);
      break;
    }
    rose += 1;
  }
  roofHalt(bot);
  const yOut = Math.floor(bot.entity?.position?.y ?? NaN);
  if (!(yOut >= y0 + 1)) return 0;
  return rose;
}

// Least-seen cardinal that has not already failed on this cell and is not
// a lava/void/bedrock face. Null when every sector is spent — the caller
// holds the cell instead of flipping x/z again.
function pickRoofSector(bot, mem, pos) {
  const dirs = [["x", 1], ["x", -1], ["z", 1], ["z", -1]];
  const live = dirs.filter(([ax, sg]) => {
    if (reversesCorridor(mem, ax, sg)) return false;
    if (bypassFailed(mem, pos, ax, sg)) return false;
    if (localAhead(bot, pos, ax, sg)) return false;
    return true;
  });
  if (!live.length) return null;
  // iter101: region-first steering. Once this 432-region is spent (or is a
  // known bastion region), the blind search must LEAVE it, not bore deeper.
  // Prefer the cardinal that fronts the nearest unscanned, non-bastion inner
  // region. Only the cardinal direction is taken from the region aim (not the
  // exact 432 line), so the leg still runs a clean y=118 corridor and the
  // anti-reverse iter93/iter100 guard above is untouched.
  const curKey = regionOf(pos.x, pos.z);
  const bastion = !!(mem._bastionRegions && mem._bastionRegions.has(curKey));
  const spent = (mem._roofRegionM || 0) >= ROOF_REGION_M;
  if (bastion || spent) {
    // Walk the nearest-inner regions in order and take the first whose closing
    // cardinal is actually available (live). A reverse-of-corridor cardinal is
    // refused by iter93/iter100, so the pick falls through to the next region
    // reachable on a clean perpendicular — from (-330,-330) that is z+ toward
    // (-1,0), never a retrace of the dug x- tunnel.
    for (const r of nearestInnerRegions(pos)) {
      if (regionOf(r.rx * ROOF_REGION + ROOF_REGION / 2, r.rz * ROOF_REGION + ROOF_REGION / 2) === curKey) continue;
      if (mem._bastionRegions && mem._bastionRegions.has(`${r.rx},${r.rz}`)) continue;
      const aim = axisTowardRegion(pos, r.rx, r.rz);
      const hit = live.find(([ax, sg]) => ax === aim.axis && sg === aim.sign);
      if (hit) return hit;
    }
  }
  live.sort((a, b) => {
    const ds = sectorScore(mem, pos, b[0], b[1], 5) - sectorScore(mem, pos, a[0], a[1], 5);
    if (ds) return ds;
    return seenAhead(mem, pos, a[0], a[1]) - seenAhead(mem, pos, b[0], b[1]);
  });
  return live[0];
}

function commitRoofCourse(bot, mem, pos, log) {
  // iter102: prefer a stable transit to the nearest un-done 432 node. This
  // replaces the per-step sector re-pick that ping-ponged 53 times in run 121.
  // If a node transit is armed it owns the heading and returns without a
  // sector flip; a bastion/rescan still invalidates it via _roofNeedCourse.
  if (roofTransit(bot, mem, pos, log)) return true;
  const pick = pickRoofSector(bot, mem, pos);
  if (!pick) {
    mem._roofNeedCourse = false;
    return false;
  }
  mem._roofLeg = { axis: pick[0], sign: pick[1], x0: pos.x, z0: pos.z };
  mem._roofLegIdx = 0;
  rememberOutward(mem, pick[0], pick[1], pos);
  pinHeading(mem, pick[0], pick[1]);
  mem._roofNeedCourse = false;
  mem._roofBypass = null;
  log?.(`[nether] roof sector ${pick[0]}${pick[1] > 0 ? "+" : "-"}`);
  return true;
}

// iter102: blind-sweep transit to one 432-node at a time. Keeps a single
// cardinal until that axis aligns, then closes the second axis — 1–2 turns per
// node instead of a per-step sector flip. Never re-picks just because the
// start of the straight grazed a seen corridor (staleSeenLeg must not abort an
// active transit: the target ahead is what matters). Returns true when it owns
// the heading. Bastion nodes are skipped; reaching NODE_REACH retires the node.
function roofTransit(bot, mem, pos, log) {
  let node = mem._roofTransit;
  if (node) {
    // retire when reached, or invalidated by a bastion note on its region
    if (mem._bastionRegions && mem._bastionRegions.has(`${node.rx},${node.rz}`)) node = mem._roofTransit = null;
    else if (Math.hypot(node.cx - pos.x, node.cz - pos.z) <= NODE_REACH) node = mem._roofTransit = null;
  }
  if (!node) {
    node = nextRoofNode(mem, pos);
    if (!node) return false;
    mem._roofTransit = node;
    log?.(`[nether] roof transit node ${node.cx},${node.cz}`);
  }
  const aim = transitCardinal(pos, node);
  // iter102: defer to the local void-lip / bypass machinery (iter93/iter100)
  // when the aim cardinal is blocked or already failed on this cell — pinning
  // a blocked straight is exactly the oscillation iter93 forbids. Returning
  // false lets pickRoofSector/armRoofBypass take the step; the node stays
  // armed and the transit resumes once the sidestep clears the obstacle.
  if (localAhead(bot, pos, aim.axis, aim.sign) || bypassFailed(mem, pos, aim.axis, aim.sign)) {
    return false;
  }
  mem._roofLeg = { axis: aim.axis, sign: aim.sign, x0: pos.x, z0: pos.z };
  mem._roofLegIdx = 0;
  pinHeading(mem, aim.axis, aim.sign);
  mem._roofNeedCourse = false;
  mem._roofBypass = null;
  return true;
}

// Solid netherrack feet in y=116..119, strictly under bedrock (the block
// at feet+2 must not be bedrock, so y<=120) and with no lava in the
// column. 0 when the sheet is absent — the cavern deck is not a highway.
function echelonColumn(bot, x, z) {
  let best = 0;
  for (let fy = 116; fy <= 119; fy++) {
    const floor = blockAt(bot, x, fy - 1, z);
    const body = blockAt(bot, x, fy, z);
    const head = blockAt(bot, x, fy + 1, z);
    const above = blockAt(bot, x, fy + 2, z);
    if (isBedrock(floor) || isBedrock(body) || isBedrock(head) || isBedrock(above)) break;
    if (hotKind(floor) || hotKind(body) || hotKind(head) || hotKind(above)) return 0;
    const rock = (b) => !!(b && diggable(b) && CEIL_ROCK.test(b.name || ""));
    const open = (b) => !b || isAir(b) || rock(b);
    if (!rock(floor) || !open(body) || !open(head)) continue;
    let pocket = false;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (hotKind(blockAt(bot, x + ox, fy, z + oz)) === "lava") pocket = true;
      if (hotKind(blockAt(bot, x + ox, fy + 1, z + oz)) === "lava") pocket = true;
    }
    if (pocket) continue;
    best = fy;
  }
  return best;
}

// iter22: the cavern bypass — a void leg whose overhead is still mass
// ducks the tunnel UP into the stratum over the cavern instead of decking
// open air. Mirror of roofBedrockSink: the sink drops when bedrock presses
// feet+2; this rise climbs while head+1/head+2 stay clear, aiming for the
// layer just under the cap (never past y=121) whose forward column is all
// boreable rock. Gates: no bedrock at y+2/y+3, diggable rock in the
// overhead column before the cap, and a +1..+6 forward level whose floor
// AND 1x2 face are diggable mass two columns deep. poleUp does the shaft
// work — it digs the overhead cells, refuses undiggable mass (the cap
// itself) and lava-adjacent columns, and plants a tread per level.
async function roofCavernRise(bot, mcData, state, deadline) {
  const p = bot.entity?.position;
  if (!p) return 0;
  const mem = memOf(state);
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  // The cap pressing head+1/head+2 leaves no headroom — roofBedrockSink
  // owns that case, not this rise.
  if (isBedrock(blockAt(bot, x, y + 2, z)) || isBedrock(blockAt(bot, x, y + 3, z))) return 0;
  // Rock must exist overhead inside the rise window — an open column
  // straight to the cap is a pole into the void, not a tunnel lift.
  // Bedrock or lava ends the count: mass past either is unreachable.
  let rockOver = 0;
  for (let dy = 2; dy <= 8 && y + dy <= 121; dy++) {
    const b = blockAt(bot, x, y + dy, z);
    if (!b || isBedrock(b) || hotKind(b)) break;
    if (diggable(b)) rockOver += 1;
  }
  if (rockOver < 2) return 0;
  const ax = state._fortressAxis === "z" ? "z" : "x";
  const sg = state._fortressSign === -1 ? -1 : 1;
  const nx = ax === "x" ? x + sg : x;
  const nz = ax === "z" ? z + sg : z;
  // The landing stratum: the first forward level inside +6 (never past
  // 121) whose floor AND whole 1x2 face are diggable rock two columns
  // deep — the risen tunnel chews that layer straight over the cavern.
  // A hot or capped level just is not a landing; the scan keeps rising.
  let ty = 0;
  for (let k = 1; k <= 6 && y + k <= 121; k++) {
    let ok = true;
    for (const [cx, cz] of [[nx, nz], [nx + (ax === "x" ? sg : 0), nz + (ax === "z" ? sg : 0)]]) {
      const fl = blockAt(bot, cx, y + k - 1, cz);
      const ft = blockAt(bot, cx, y + k, cz);
      const hd = blockAt(bot, cx, y + k + 1, cz);
      if (hotKind(fl) || hotKind(ft) || hotKind(hd)) {
        ok = false;
        break;
      }
      if (isBedrock(fl) || isBedrock(ft) || isBedrock(hd) || !(diggable(fl) && diggable(ft) && diggable(hd))) {
        ok = false;
        break;
      }
    }
    if (ok) {
      ty = y + k;
      break;
    }
  }
  if (!ty || Date.now() > deadline - 4000) return 0;
  // A stale work-horizon pin must not zero the rise — the roof band sits
  // above every _workY the climb ever wrote.
  mem._workY = null;
  mem._riseMiss = 0;
  const rose = await poleUp(bot, mcData, mem, deadline, ty, ty - y).catch(() => 0);
  return rose > 0 ? rose : 0;
}

// iter22: the churn abort — the deck cannot cross this void. Steps back
// along the axis on the road in (the backtrack's own tunnel/deck cells)
// until the floor is mass inside the bore again, dead-marks the straight
// beam at the lip, and arms a perpendicular flank leg of 16..24m inside
// the rock — the next steps bore it, then the normal pick resumes the
// course. Always cheap: a spent deadline still pays the mark + the flank.
async function roofCavernFlank(bot, mcData, mem, log, deadline) {
  const p = bot.entity?.position;
  if (!p) return false;
  const ax = mem._fortressAxis === "z" ? "z" : "x";
  const sg = mem._fortressSign === -1 ? -1 : 1;
  mem._beamDead = mem._beamDead || {};
  mem._beamDead[`${ax},${sg}`] = { x: p.x, z: p.z, t: Date.now() };
  const fx = ax === "x" ? sg : 0;
  const fz = ax === "z" ? sg : 0;
  const lx = ax === "x" ? 0 : 1;
  const lz = ax === "x" ? 1 : 0;
  const undig = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && !diggable(b));
  // Retreat: up to 4 cells back along the axis, stopping once the floor
  // has a solid mass wall beside the body — the bored tunnel again, not
  // another deck cell over the void. A floorless or sealed cell ends it.
  let backed = 0;
  for (let k = 0; k < 4 && Date.now() < deadline - 2200; k++) {
    const pp = bot.entity?.position;
    if (!pp) break;
    const bx = Math.floor(pp.x) - fx;
    const bz = Math.floor(pp.z) - fz;
    const by = Math.floor(pp.y);
    const fl = blockAt(bot, bx, by - 1, bz);
    const ft = blockAt(bot, bx, by, bz);
    const hd = blockAt(bot, bx, by + 1, bz);
    if (hotKind(fl) || hotKind(ft) || hotKind(hd)) break;
    if (!standableFloor(fl)) break;
    if (undig(ft) || undig(hd)) break;
    if (diggable(ft) && !(await digSolid(bot, mcData, bx, by, bz, deadline))) break;
    if (Date.now() < deadline - 1500 && diggable(hd)) await digSolid(bot, mcData, bx, by + 1, bz, deadline);
    // iter25 floor-lock: the retreat steps only into dug cells whose
    // floor re-reads standable and not hot — refusal halts, treads, or
    // ends the backtrack and the flank pick below owns the bypass.
    if (!(await roofFloorLock(bot, bx, by, bz))) break;
    // iter25 thin-wall: air at/under the next retreat cell pins sneak.
    roofThinWallHold(bot, bx, by, bz, -fx, -fz);
    try {
      bot.setControlState("sneak", true); // roof rule: every move is over void
    } catch {
      /* controls gone */
    }
    const ok =
      (await sneakStep(bot, bx, by, bz, deadline).catch(() => false)) ||
      (await safeGoto(bot, mcData, bx, by, bz, 1, deadline).catch(() => false));
    if (!ok) break;
    backed += 1;
    if (
      backed >= 2 &&
      (solidCube(blockAt(bot, bx + lx, by, bz + lz)) || solidCube(blockAt(bot, bx - lx, by, bz - lz)))
    ) {
      break; // back inside the mass
    }
  }
  const pp = bot.entity?.position;
  if (!pp) return backed > 0;
  // Flank pick: perpendicular to the dead beam, the side with the deeper
  // run of boreable cells wins. A tie goes site-ward, else alternates off
  // the last pick so a dry wall is never retried the same way twice.
  const cy = Math.floor(pp.y);
  const cx = Math.floor(pp.x);
  const cz = Math.floor(pp.z);
  const okCell = (wx, wz) => {
    const f = blockAt(bot, wx, cy, wz);
    const h = blockAt(bot, wx, cy + 1, wz);
    const g = blockAt(bot, wx, cy - 1, wz);
    if (hotKind(f) || hotKind(h) || hotKind(g)) return false;
    if (!standableFloor(g)) return false;
    return !undig(f) && !undig(h);
  };
  const depth = (dx, dz) => {
    let d = 0;
    for (let k2 = 1; k2 <= 6; k2++) {
      if (!okCell(cx + dx * k2, cz + dz * k2)) break;
      d += 1;
    }
    return d;
  };
  const dA = depth(lx, lz);
  const dB = depth(-lx, -lz);
  let fSign = 0;
  if (dA > dB) fSign = 1;
  else if (dB > dA) fSign = -1;
  else if (mem._fortressSite && Number.isFinite(mem._fortressSite.x)) {
    const proj = ax === "x" ? mem._fortressSite.z - pp.z : mem._fortressSite.x - pp.x;
    fSign = proj >= 0 ? 1 : -1;
  } else {
    fSign = -(mem._cavSide || 1);
  }
  if (fSign !== 0 && (fSign > 0 ? dA : dB) >= 2) {
    mem._cavSide = fSign;
    mem._cavFlankN = (mem._cavFlankN || 0) + 1;
    mem._cavFlank = {
      axis: ax === "x" ? "z" : "x",
      sign: fSign,
      x0: pp.x,
      z0: pp.z,
      dist: 16 + (mem._cavFlankN % 3) * 4, // a 16..24m detour inside the rock
    };
    log?.(
      `[nether] roof flank ${mem._cavFlank.axis}${fSign > 0 ? "+" : "-"} dist=${mem._cavFlank.dist} beamDead=${ax}${sg > 0 ? "+" : "-"} backed=${backed}`
    );
  } else {
    log?.(`[nether] roof retreat backed=${backed} beamDead=${ax}${sg > 0 ? "+" : "-"} no-flank`);
  }
  return true;
}

// iter26 (run 28): the open-edge ban hasExposedCliff puts on poleUp used
// to hand the climb back to ledge sidesteps — 5.5min wandering basalt
// shelves at y=45..76. The sealed rise spends the step climbing instead:
// the nearest diggable wall face <=8m gets cliffWallBurrow (its own probe
// reaches 6m, so a face in the 7..8m ring takes one floored sneak-step
// closer first), then the pole re-arms inside the mass-sealed shaft —
// walled on every side, hasExposedCliff stays false to the band. A
// wall-less lip on a proven floor with firm stock>=48 lays ONE
// floor-level lip block on each open face — hung off the floor's own
// side face, it closes the open>3 column scan the lip was flagged for —
// then poles center-locked (|frac-0.5|<0.2). No face, no floor, no
// stock: refuse. The ledge walk is never the answer.
// Returns {rose, via} so the step's travelDone names the leg that ran.
// iter27 run-29: the 54m sealed rise burned 148 place-blocks and hit y=95
// with cobbled_deepslate x5 — never climb on a dry bag. When firm stock
// drops under 32, mine a short alcove into the side wall (drops auto-
// collect from reach): 2 cells per column, up to 2 columns, lava-faced
// walls refused. The bot never leaves its tread — no floor risk.
// iter30 run-33: also re-used by nether-fortress.js's crustDescendEscape
// (lazy import) to restock the firm bag off the descend shaft's walls.
export async function mineSideAlcove(bot, mcData, deadline) {
  const p = bot.entity?.position;
  if (!p) return 0;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  let got = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (got >= 4 || Date.now() > deadline - 3500) break;
    for (let depth = 1; depth <= 2 && got < 4; depth++) {
      const nx = x + dx * depth;
      const nz = z + dz * depth;
      const feet = blockAt(bot, nx, y, nz);
      const head = blockAt(bot, nx, y + 1, nz);
      if (hotKind(feet) || hotKind(head)) break;
      if (!diggable(feet) && !diggable(head)) break;
      // A lava pocket one face past the dig refuses the column.
      let seep = false;
      for (const [ox, oy, oz] of BORE_FACES) {
        if (isLava(blockAt(bot, nx + ox, y + oy, nz + oz))) { seep = true; break; }
      }
      if (seep) break;
      if (diggable(feet) && !(await digSolid(bot, mcData, nx, y, nz, deadline))) break;
      if (Date.now() < deadline - 1500 && diggable(head)) {
        await digSolid(bot, mcData, nx, y + 1, nz, deadline).catch(() => false);
      }
      got += 2;
      // Deeper cells are out of reach once the first column is opened —
      // collect a beat, then the next pass re-reads.
      if (Date.now() > deadline - 3200) break;
    }
  }
  await sleep(300).catch(() => {});
  return got;
}

async function roofSealedRise(bot, mcData, mem, log, deadline) {
  const p0 = bot.entity?.position;
  if (!p0) return { rose: 0, via: "none" };
  const y0 = p0.y;
  let via = "none";
  let lipAdmit = false; // the firm>=48 deep-bag gate admits the guarded pole once
  for (let tries = 0; tries < 8 && Date.now() < deadline - 3000; tries++) {
    const p = bot.entity?.position;
    if (!p || p.y >= ROOF_LO) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    // iter27: a dry bag ends the pole — restock from the shaft's own
    // walls before the next tread instead of flaming out at the crust.
    if (firmStock(bot) < 32) {
      const got = await mineSideAlcove(bot, mcData, deadline).catch(() => 0);
      if (got > 0) {
        log?.(`[nether] roof refill +${got} y=${y}`);
        continue;
      }
    }
    if (!hasExposedCliff(bot)) {
      // Inside the sealed shaft already (or a floor the scan clears) —
      // the plain pole carries the rest of the climb.
      const rose = await poleUp(bot, mcData, mem, deadline, ROOF_LO, 32).catch(() => 0);
      if (rose > 0 && via === "none") via = "pole";
      const q = bot.entity?.position;
      if (!q || q.y <= p.y + 0.5) break;
      continue;
    }
    // Exposed lip: a diggable wall face within 8m wins the burrow — the
    // shaft it opens is sealed by mass, so the pole inside it can never
    // ride an edge.
    // iter28 run-30: the probe is the refusal loop's expensive half —
    // re-run every step at the same cell (5.5-7.2s tick drift in 5min).
    // <20m inside ~45s reads the stale refusal; travel or age re-probes.
    let face = null;
    const fcd = mem._faceScanCd;
    if (!fcd || distH(p, fcd) >= 20 || Date.now() - fcd.t >= 45000) {
      face = nearestWallFace(bot, x, y, z, 8);
      mem._faceScanCd = { x: p.x, z: p.z, t: Date.now() };
    }
    let inRock = false;
    for (let hop = 0; face && !inRock && Date.now() < deadline - 3400; ) {
      if (face.dist <= 6) {
        inRock = await cliffWallBurrow(bot, mcData, deadline).catch(() => false);
        break;
      }
      hop += 1;
      if (hop > 2) break;
      // 7..8m ring: one floored sneak-step along the wall bearing, then
      // the probe re-reads from the new cell — the burrow digs the wall,
      // never the feet.
      const q = bot.entity?.position;
      if (!q) break;
      const tx = Math.floor(q.x) + face.dx;
      const ty = Math.floor(q.y);
      const tz = Math.floor(q.z) + face.dz;
      const tf = blockAt(bot, tx, ty - 1, tz);
      const ft = blockAt(bot, tx, ty, tz);
      const hd = blockAt(bot, tx, ty + 1, tz);
      if (hotKind(tf) || hotKind(ft) || hotKind(hd)) break;
      if (!standableFloor(tf) || cellHazard(bot, tx, ty, tz) || lavaGoal(bot, tx, ty, tz)) break;
      const solidQ = (b) => b && !isAir(b) && b.boundingBox === "block";
      if (solidQ(ft) || solidQ(hd)) break; // the wall cell — the burrow digs it
      if (!(await sneakStep(bot, tx, ty, tz, deadline).catch(() => false))) break;
      const qn = bot.entity?.position;
      if (!qn || Math.floor(qn.x) !== tx || Math.floor(qn.y) !== ty || Math.floor(qn.z) !== tz) break;
      face = nearestWallFace(bot, tx, ty, tz, 8);
    }
    if (inRock) {
      via = "burrow";
      log?.(`[nether] roof burrow y=${y} -> sealed pole`);
      // iter35 (selftest iter26 drive-B): arm the same shaft latch the
      // fortress legs use — the next step inside the mass-sealed shaft
      // must pole vertically, not stairUp-bore an incline into the wall.
      mem._sealedRise = ROOF_LO; // the fortress SHAFT_TARGET convention — cleared on band arrival
      await poleUp(bot, mcData, mem, deadline, ROOF_LO, 32).catch(() => 0);
      continue; // a crust break-out re-reads as a fresh lip next pass
    }
    // No wall in reach (or the burrow could not bite): the guarded lip
    // pole. Proven floor + a deep firm bag, else refuse — a lip pole on
    // soft rock is the same edge with extra steps.
    const floor = blockAt(bot, x, y - 1, z);
    if (!standableFloor(floor) || hotKind(floor)) break;
    // iter29 run-32: a column the slip abort banned (~10min) or a hurt
    // bot never earns the lip pole — the run-32 re-jump was exactly this.
    if (openJumpBanned(mem, x, z) || (bot.health ?? 20) < 18) break;
    // The open faces hasExposedCliff flags: apron-adjacent, feet cell not
    // solid, column open >3 deep. One lip block at the face's floor cell
    // closes the scan at dy=1 — and it always has the floor's own side
    // face to hang on.
    const open = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const edge = dx === 1 ? x + 1 - p.x : dx === -1 ? p.x - x : dz === 1 ? z + 1 - p.z : p.z - z;
      if (edge > 1.05) continue;
      const nx = x + dx;
      const nz = z + dz;
      const nf = blockAt(bot, nx, y, nz);
      if (nf && !isAir(nf) && nf.boundingBox === "block") continue;
      let gap = 0;
      for (let dy = 1; dy <= 4; dy++) {
        const b = blockAt(bot, nx, y - dy, nz);
        if (b && !isAir(b) && (b.boundingBox === "block" || hotKind(b))) break;
        gap += 1;
      }
      if (gap > 3) open.push([nx, nz]);
    }
    const firm = firmStock(bot);
    if ((!lipAdmit && firm < 48) || firm < open.length) break;
    lipAdmit = true;
    let lips = 0;
    for (const [nx, nz] of open) {
      const item = pickBridgeItem(bot, true);
      if (item && (await placeIntoCell(bot, item, nx, y - 1, nz))) lips += 1;
    }
    if (lips < open.length || hasExposedCliff(bot)) break; // a half-guard is still an edge
    // iter29 run-32: lips close the apron scan, not the jump cell — a
    // non-apron side can still hang a >6m void (the run-32 slip side).
    // Bare side: burrow into a wall face, else a verified 1x2 rail on
    // firm stock, else refuse — never a bare 1x1 jump over the void.
    if (!jumpEnclosedSafe(bot, x, y, z)) {
      if (await cliffWallBurrow(bot, mcData, deadline).catch(() => false)) continue;
      const railed = firm >= 16 && (await railOpenSides(bot, x, y, z, deadline).catch(() => false));
      if (!(railed && jumpEnclosedSafe(bot, x, y, z))) break;
    }
    // Center-lock tighter than poleUp's own park: |frac-0.5|<0.2 seats
    // its first check instantly — an unseatable park refuses the jump.
    const ccx = x + 0.5;
    const ccz = z + 0.5;
    let parked = Math.abs(p.x - ccx) < 0.2 && Math.abs(p.z - ccz) < 0.2;
    for (let t = 0; !parked && t < 8 && Date.now() < deadline - 1600; t++) {
      try {
        if (typeof bot.lookAt === "function") {
          await bot.lookAt(new Vec3(ccx, (bot.entity?.position?.y ?? y) + 1.4, ccz), true);
        }
      } catch {
        /* facing is best-effort */
      }
      try {
        bot.setControlState("forward", true);
      } catch {
        /* controls gone */
      }
      await sleep(60);
      const q = bot.entity?.position;
      parked =
        !!q &&
        Math.floor(q.x) === x &&
        Math.floor(q.z) === z &&
        Math.abs(q.x - ccx) < 0.2 &&
        Math.abs(q.z - ccz) < 0.2;
    }
    try {
      bot.setControlState("forward", false);
    } catch {
      /* controls gone */
    }
    if (!parked) break;
    if (via !== "burrow") via = "lip";
    await poleUp(bot, mcData, mem, deadline, ROOF_LO, 32).catch(() => 0);
    const q2 = bot.entity?.position;
    // iter29 run-32: a >=2m slip off the lip or hp<18 disarms the open
    // pole at this column ~10min — sneak, eat, and take the burrow if a
    // face reaches from wherever the slide landed; else refuse outright.
    if (!q2 || q2.y <= y - 2 || (bot.health ?? 20) < 18) {
      mem._noOpenJump = { x, z, t: Date.now() };
      try {
        bot.setControlState("sneak", true);
      } catch {
        /* controls gone */
      }
      if ((bot.food ?? 20) < 20 && (bot.health ?? 20) < 18) await eatCookedPorkchop(bot).catch(() => false);
      if (await cliffWallBurrow(bot, mcData, deadline).catch(() => false)) {
        via = "burrow";
        continue;
      }
      break;
    }
    if (q2.y <= y + 0.5) break; // the guard earned no level — stop churning
  }
  const pe = bot.entity?.position;
  return { rose: pe ? Math.max(0, pe.y - y0) : 0, via };
}

export async function roofHighwayStep(bot, mcData, state, log, deadline) {
  if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) return null;
  const pos = bot.entity?.position;
  if (!pos) return null;
  // run 065824: every roof-mode move is over a void — hold sneak for the
  // whole step so no pathfinder leg can overshoot an edge. Movers below
  // re-set or clear it as their own rules need.
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  const mem = memOf(state);
  const from = { x: pos.x, y: pos.y, z: pos.z };
  // iter22: the churn clock anchors at the step's own start — a 20s
  // bridge leg that moved nothing trips the 12s budget on this call.
  const stepStart = Date.now();
  // iter21: site/siteFloor hoisted — the stall budgets scale off the drop.
  const memoryAnchor = fortressMemoryAnchor(mem, pos, FORTRESS_MEMORY_NEAR_H);
  let site = mem._fortressSite;
  if (memoryAnchor && (!site || distH(pos, memoryAnchor) + 4 < distH(pos, site))) {
    mem._fortressSite = { x: memoryAnchor.x, y: memoryAnchor.y, z: memoryAnchor.z };
    site = mem._fortressSite;
  }
  const siteFloor = site ? Math.floor(site.y) : 0;
  // iter21: a live descent (_descend/_siteWall) pins the bot inside one
  // XZ cell for the whole shaft — from a 114..118 roof that is ~50 levels
  // and as many roof steps — so while it owns the move every stall budget
  // gets the drop's depth (min x3) or the valve hands the run back
  // mid-shaft.
  const dropScale = site ? Math.max(3, Math.ceil(Math.abs(pos.y - siteFloor) / 16)) : 1;
  const stallScale = mem._descend || mem._siteWall ? dropScale : 1;
  // Safety valve: 40 roof steps without a meter of displacement means the
  // highway itself is the cage (run 044623's ledge lesson — a counter, not
  // a clock, is what unwedges it). run 061926 showed the hand-off at roof
  // height is lethal — the classic path ledge-walked off a shelf gap into
  // lava@83 — so above the band the valve first rotates the roof beam for
  // a fresh cardinal leg; only a full circle of dead legs (or low ground,
  // where a ledge slip is survivable) earns the hand-off.
  const valveAt = (pos.y >= ROOF_LO - 8 ? 14 : 40) * stallScale;
  // run 085800: the miss counter never fired on the x=37 dead edge —
  // each failed leg still micro-moved ≥1m (partial sneaks, dig bumps),
  // resetting _roofMiss so the bot ground 40+ steps in place. Ring form
  // of the same valve: 24 roof steps inside a 10m circle is a stall no
  // matter how the single steps measured.
  const anch = mem._roofAnchor || (mem._roofAnchor = { x: pos.x, z: pos.z, n: 0 });
  anch.n += 1;
  let driftStall = false;
  // iter21: window scales while descending — a 50-level shaft is 50+ steps
  // inside the same 10m ring, not a stall.
  if (anch.n >= 24 * stallScale) {
    driftStall = distH(pos, anch) < 10;
    mem._roofAnchor = { x: pos.x, z: pos.z, n: 0 };
  }
  if ((mem._roofMiss || 0) >= valveAt || driftStall) {
    if (pos.y >= ROOF_LO - 8 && (mem._roofSpins || 0) < 6) {
      mem._roofMiss = 0;
      mem._roofSpins = (mem._roofSpins || 0) + 1;
      mem._beamBlock = 0;
      mem._cavFlank = null; // iter22: a spun course drops the stale flank
      // iter79: on the roof with a pinned site, turn90 + _siteFlank hands
      // the next 18 steps to the patrol leg — the dug corridor. Ask the
      // heading block for the other closing axis instead of spinning.
      if (site && pos.y >= 92) {
        mem._siteFlank = 0;
        mem._roofForceBypass = true;
      } else {
        turn90(state);
        // run 085800/x=55: with a site pinned, aimCardinal rewrites the axis
        // to face the site EVERY step — a spin alone never survives one
        // iteration. Flank window: free beam choice until the detour leg
        // has had its say.
        if (mem._fortressSite) mem._siteFlank = 18;
      }
    } else if (pos.y < 88) {
      mem._roofMode = false;
      // dead-beam debts stay paid — escalateRoof re-arms _roofMode every
      // step while _beamDead holds >=2 entries, which would eat the valve.
      mem._beamDead = {};
      mem._roofSpins = 0;
      // The drift watchdog gets a fresh window too — otherwise a roof
      // grind that pre-charged _hzSlow re-arms the highway one step after
      // the hand-off and the band legs never run.
      mem._hzSlow = 0;
      mem._hzSlowAnchor = null;
      mem._roofAnchor = null;
      // iter22: churn/flank state is roof-mode bookkeeping — it leaves
      // with the mode instead of haunting the next arming.
      mem._churnAt = null;
      mem._placeFail = 0;
      mem._cavFlank = null;
      roofHalt(bot);
      return null;
    } else {
      // iter93: y=88..105 is still the protected climb. Twenty-four steps
      // inside 10m here are the shaft, not a cage. Handing the step to
      // the band stair is how run 112 cashed y=100 down to y=85.
      mem._roofMiss = 0;
      mem._roofAnchor = { x: pos.x, z: pos.z, n: 0 };
      mem._cavFlank = null;
      mem._roofNeedCourse = true;
    }
  }
  const finish = (r) => {
    // iter80: a goal or a held forward key left alive across the progression
    // gap walked the z-tube backwards off the lip (125,116,6 → 125,114,-1)
    // before the next bridge line was even logged. Kill both on the way out.
    roofHalt(bot);
    const np = bot.entity?.position;
    if (!np || dist3(np, from) < 1) mem._roofMiss = (mem._roofMiss || 0) + 1;
    else {
      mem._roofMiss = 0;
      // run 20: a flank leg that actually moved has cleared the wall —
      // clamp the free window so the site aim resumes within 6 steps
      // instead of walking the full 18-step flank past it.
      if (mem._siteFlank > 0) mem._siteFlank = Math.min(mem._siteFlank, 6);
    }
    return r;
  };
  // SITE-FIRST: a pinned fortress inside 24m ends the wandering — the
  // verified descent owns every step from here. The y-gate is the site's
  // own deck +4, not the roof band (run 20 idled at y=93 over an fy=62
  // site — high enough to start the drop, too low for ROOF_LO-2 to ever
  // pass). mem._descend/_siteWall extend the trigger below the gate: a
  // deadline-interrupted descent leaves the bot mid-shaft mid-wall, and
  // letting the climb phase reclaim that step would pole it straight back
  // out of its own stair — an endless descend/climb ping-pong the miss
  // counter can never catch (both halves move). While a descent is live,
  // near-site IS the descent.
  // Site telemetry: every ~10 site-pinned steps, one line naming the gate
  // that owns the bot — descend-live / far / y-gate / no-column / in-range.
  if (site) {
    mem._siteLogN = (mem._siteLogN || 0) + 1;
    if ((mem._siteLogN - 1) % 10 === 0) {
      const sd = distH(pos, site);
      const r =
        mem._descend || mem._siteWall
          ? "descend-live"
          : sd > 24
            ? "far"
            : pos.y < siteFloor + 4
              ? "y-gate"
              : mem._colBad || (mem._colMiss || 0) >= 6 * dropScale
                ? "no-column"
                : "in-range";
      log?.(`[fortress-site] target=${Math.floor(site.x)},${siteFloor},${Math.floor(site.z)} distXZ=${sd.toFixed(0)} botY=${pos.y | 0} reason=${r}`);
    }
  }
  // iter134: once fortress memory is nearby, the roof is a return/descent
  // problem, not a search highway. At or below the fortress working ceiling
  // hand control back to the band/approach owners; above it use the verified
  // descent machinery (including shaftFloorDigSafe) instead of climbing or
  // boring onward at y=110+.
  const memoryWorkCap = site ? siteFloor + FORTRESS_WORK_HIGH : null;
  const memoryDH = site ? distH(pos, site) : Infinity;
  if (site && memoryDH <= FORTRESS_MEMORY_NEAR_H && memoryWorkCap != null) {
    if ((pos.y ?? 0) <= memoryWorkCap && mem._roofMode && !mem._descentLock && !mem._descend && !mem._siteWall) {
      mem._roofMode = false;
      mem._roofNeedCourse = false;
      roofHalt(bot);
      return null;
    }
    if ((pos.y ?? 0) > memoryWorkCap) {
      if (memoryDH <= 56) {
        const r = await descendToFortress(bot, mcData, mem, log, deadline).catch((e) =>
          travelDone(log, `roof descend err ${e?.message || e}`)
        );
        return finish(r || travelDone(log, "roof descend null"));
      }
      aimCardinal(mem, site.x - pos.x, site.z - pos.z);
      const mv = await roofMover(bot, mcData, mem, log, deadline);
      if (mv?.drop) return finish(travelDone(log, "roof drop-arrest"));
      return finish(travelDone(log, `roof site-return d=${memoryDH | 0} y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
    }
  }
  if (site && distH(pos, site) <= 24 && (pos.y >= siteFloor + 4 || mem._descend || mem._siteWall)) {
    const r = await descendToFortress(bot, mcData, mem, log, deadline).catch((e) =>
      travelDone(log, `roof descend err ${e?.message || e}`)
    );
    return finish(r || travelDone(log, "roof descend null"));
  }
  // iter88: y=113..115 under a solid netherrack sheet is the cavern deck
  // (run 107: one ceiling touch at y=116, then 13 minutes in the holes).
  // Hold the highway in y=116..120, under bedrock and clear of lava.
  // A live descent lock is the fortress drop — it owns the y, not this.
  // iter99 run 118: the gate ended at <116, so a bot ON the y=116 cavern deck
  // could not echelon into the solid y=118..119 sheet and bypassed/rolled back
  // for ~10 min. Include y=116: when a continuous diggable sheet sits at
  // y=118..119 (echelonColumn, which refuses bedrock/lava) the pillar lifts
  // straight to it; lava/bedrock overhead still refuse inside echelonColumn.
  if (!mem._descentLock && !mem._descend && !mem._siteWall && pos.y >= 112 && pos.y <= 116) {
    const live = bot.entity?.position || pos;
    const fy = echelonColumn(bot, Math.floor(live.x), Math.floor(live.z));
    if (fy >= 116 && fy > Math.floor(live.y)) {
      const rose = await ceilingPillar(bot, deadline, fy).catch(() => 0);
      const py = bot.entity?.position;
      if (py && py.y <= live.y - 1.5) {
        roofHalt(bot);
        return finish(travelDone(log, "roof drop-arrest"));
      }
      // Blind search: the rise is the whole step, so the next call bores
      // the sheet instead of the hole it just left. A far pinned site
      // does the same — falling through let run 110's bore walk off the
      // y=117 pillar back onto the y=113 cavern. The closing axis is
      // pinned before the return, so the next step bores the sheet.
      if (rose > 0 && py && py.y > live.y + 0.5) {
        const far =
          !!(site && Number.isFinite(site.x)) &&
          distH(py, site) > 24 &&
          !mem._descentLock &&
          !mem._descend &&
          !mem._siteWall;
        if (py.y >= 116 && !(site && Number.isFinite(site.x))) {
          return finish(travelDone(log, `roof ceiling y=${py.y | 0}`));
        }
        if (py.y >= 116 || far) {
          log?.(`[nether] roof ceiling y=${py.y | 0}`);
          if (far) {
            applyRoofHeading(bot, mem, py, site, log);
            return finish(travelDone(log, `roof ceiling y=${py.y | 0}`));
          }
        }
      }
    }
  }
  // CLIMB: below the band the only way is up — a real stair first (mass to
  // stand on), the sneak pole when the pocket has no stairable slope, and
  // one lateral bore cell as the last re-seat. The step is claimed either
  // way; the miss counter decides whether it was work.
  // Live feet: an echelon rise in this same call already left y=113.
  if ((bot.entity?.position?.y ?? pos.y) < ROOF_LO) {
    // iter81: an empty roof rise below the upper crust (run 100, y=50 for
    // ~50s) bans the column. y>=88 keeps the ceiling/bridge contract.
    if (pos.y < 88) {
      const banned = await absorbStuckRise(bot, mem, log, pos.y, { bannedOnly: true, mcData, deadline });
      if (banned) return finish(banned);
    }
    // iter28 run-30: the per-step wipe re-armed the pin it cleared —
    // poleUp re-pinned _workY=y the same call and rose=0 churned 5min at
    // y=111. A live pin keeps an XZ anchor instead; only >=16m of real
    // horizontal travel off it clears the horizon — the displacement the
    // legs below produce and the climb never does.
    if (Number.isFinite(mem._workY)) {
      mem._workYAnchor = mem._workYAnchor || { x: pos.x, z: pos.z };
      if (distH(pos, mem._workYAnchor) >= 16) {
        mem._workY = null;
        mem._riseMiss = 0;
        mem._workYAnchor = null;
      }
    } else {
      mem._workYAnchor = null;
    }
    // iter28 run-30: an accepted _workY IS the working horizon — within a
    // level of it (or of the band floor) on a sealed climb, the rise is
    // done and the legs below own the step, so the sweep runs at the
    // pinned height instead of re-pinning every call. An exposed lip
    // still climbs — the sealed rise is the only safe way off it.
    const effectiveFloor = mem._workY >= 88 ? Math.min(ROOF_LO, mem._workY) : ROOF_LO;
    const exposed = hasExposedCliff(bot);
    if (!(pos.y >= effectiveFloor - 1 && !exposed)) {
      // iter28 run-30: the sealed rise's dry-bag gate, mirrored for the
      // general climb — stock<32 mines a side-wall alcove before the next
      // tread, never the floor under the boots.
      if (!exposed && firmStock(bot) < 32) {
        const got = await mineSideAlcove(bot, mcData, deadline).catch(() => 0);
        if (got > 0) log?.(`[nether] roof refill +${got} y=${pos.y | 0}`);
      }
      const cx = Math.floor(pos.x);
      const cy = Math.floor(pos.y);
      const cz = Math.floor(pos.z);
      // iter21: bedrock guard — the cap at head+1/head+2 means the tunnel
      // ceiling already sits at its 1-2-below limit; the rise stops instead
      // of stairing the pick into raw bedrock.
      const capped = isBedrock(blockAt(bot, cx, cy + 2, cz)) || isBedrock(blockAt(bot, cx, cy + 3, cz));
      let made = 0;
      if (!capped) {
        // iter35 (selftest iter26 drive-B): inside a burrowed sealed shaft
        // stairUp bores an incline into the wall — the armed latch keeps
        // the climb on the vertical pole until the band.
        if (mem._sealedRise) made = await poleUp(bot, mcData, mem, deadline, ROOF_LO, 32).catch(() => 0);
        else {
          // Vertical-first in the roof lane: stairUp is useful on a natural
          // slope, but on the long basalt/blackstone masses it converts the
          // climb into a 60-block backwards contour (run-94 x=112 -> 51).
          // The pole is center-locked and keeps every shaft/lava guard; the
          // stair remains only as the fallback when the pole honestly refuses.
          made = await poleUp(bot, mcData, mem, deadline, ROOF_LO, 32).catch(() => 0);
          if (!made) made = await stairUp(bot, mcData, mem, deadline, { capY: ROOF_HI, maxTreads: 16 }).catch(() => 0);
        }
        // maxRise 32: the climb can start as low as the delta floors — 14
        // never reached a 114 band in one call.
        if (!made) await poleUp(bot, mcData, mem, deadline, ROOF_LO, 32).catch(() => 0);
      }
      const p1 = bot.entity?.position;
      // iter25 drop-arrest: a rise never ends lower than it started — a
      // >=1.5 fall is a ledge slip off the climb; halt everything and hand
      // the next call to the safe path instead of boring out of the lip.
      if (p1 && p1.y <= pos.y - 1.5) {
        roofHalt(bot);
        return finish(travelDone(log, "roof drop-arrest"));
      }
      // iter26 (run 28): hasExposedCliff rejected the open-edge pole — the
      // sealed rise owns the rest of the climb instead of the ledge
      // sidesteps that burned run 28 at y=45..80: a diggable wall <=8m
      // takes the burrow + a pole inside the mass-sealed shaft to the
      // band; a wall-less lip on proven floor with firm stock>=48 takes a
      // 1-block guard lip per open face and a center-locked pole. The step
      // is claimed either way — loitering the low band is the bug.
      if (p1 && p1.y < ROOF_LO - 0.5 && hasExposedCliff(bot)) {
        const sealed =
          Date.now() < deadline - 4000
            ? await roofSealedRise(bot, mcData, mem, log, deadline).catch(() => null)
            : null;
        const p2 = bot.entity?.position;
        if (p2 && p2.y <= pos.y - 1.5) {
          roofHalt(bot);
          return finish(travelDone(log, "roof drop-arrest"));
        }
        // iter30 run-35: a sealed-rise that produces nothing still claimed
        // the step — at (20,95,8) that loop was invisible to the ledge
        // refusal counter and stalled the run. A no-progress sealed rise
        // counts the miss; the second straight miss hands the step to the
        // fortress escape chain (16m face -> crust descend -> bore), which
        // knows how to leave a bare crust.
        const rose = (p2 ? p2.y : pos.y) - pos.y;
        if (sealed && rose >= 0.5) mem._roofSealMiss = 0;
        else {
          mem._roofSealMiss = (mem._roofSealMiss || 0) + 1;
          if (mem._roofSealMiss >= 2 && Date.now() < deadline - 6000) {
            mem._roofSealMiss = 0;
            // Upper-crust ledge exits must not re-enter the crust-descend
            // escape: in run-96 that “exit” dropped y=95 back to y=91 and
            // armed the descent machinery it had just escaped. At high y a
            // failed spur moves sideways through mass on the same level;
            // the lower-crust cliffShaftEscape contract is unchanged.
            if (pos.y >= 88 && !mem._descentLock) {
              if (await roofLateralBore(bot, mcData, mem, deadline).catch(() => false)) {
                roofHalt(bot);
                return finish(travelDone(log, `roof high-bore y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
              }
              try {
                const { roofCrustPillar } = await import("./nether-fortress.js");
                if (typeof roofCrustPillar === "function") {
                  const out = await roofCrustPillar(bot, mcData, mem, log, deadline).catch(() => null);
                  if (out) {
                    roofHalt(bot);
                    return finish(out);
                  }
                }
              } catch {
                /* crust pillar optional */
              }
            } else {
              try {
                const { cliffShaftEscape } = await import("./nether-fortress.js");
                if (typeof cliffShaftEscape === "function") {
                  const out = await cliffShaftEscape(bot, mcData, mem, deadline).catch(() => false);
                  if (out) {
                    roofHalt(bot);
                    return finish(travelDone(log, `roof ledgexit y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
                  }
                }
              } catch {
                /* escape chain optional */
              }
            }
          }
        }
        const tag = sealed?.via && sealed.via !== "none" ? `${sealed.via}-rise` : "sealed-rise";
        return finish(travelDone(log, `roof ${tag} y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
      }
      if ((!p1 || p1.y < pos.y + 0.5) && Date.now() < deadline - 4000) {
        await roofLateralBore(bot, mcData, mem, deadline);
      }
      const noRise = await absorbStuckRise(bot, mem, log, pos.y, { mcData, deadline });
      if (noRise) return finish(noRise);
      return finish(travelDone(log, `roof rise y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
    }
    // Pinned-height handoff — the leg code below owns the step.
  }
  // BAND CLAMP: above ROOF_HI+2 the legs would walk on the bedrock cap —
  // sink one level back into the mass, the same dive the ledge escape
  // uses: two diggable cells under the boots, a solid landing at y-3.
  if (pos.y > ROOF_HI + 2) {
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);
    const floor = blockAt(bot, x, y - 1, z);
    const under = blockAt(bot, x, y - 2, z);
    const deep = blockAt(bot, x, y - 3, z);
    if (
      diggable(floor) &&
      diggable(under) &&
      !hotKind(floor) &&
      !hotKind(under) &&
      !hotKind(deep) &&
      standableFloor(deep) &&
      dropSafe(bot, x, y - 2, z) // iter21: skirt scan under the landing
    ) {
      const d1 = await digSolid(bot, mcData, x, y - 1, z, deadline);
      if (d1 && Date.now() < deadline - 2000) await digSolid(bot, mcData, x, y - 2, z, deadline);
      await safeGoto(bot, mcData, x, y - 2, z, 1, deadline).catch(() => false);
      return finish(travelDone(log, `roof clamp y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
    }
    // Nothing safe to dig — ride the leg at this y (the band tops ~118).
  }
  // iter21: bedrock pressing the bore's head cell (feet+2) puts the tunnel
  // ceiling on raw cap — sink one level in place (dropSafe, standable
  // landing only) so the leg rides 1-2 below it.
  if (await roofBedrockSink(bot, mcData, deadline).catch(() => false)) {
    return finish(travelDone(log, `roof bedrock-sink y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
  }
  // LEG heading: a pinned site gets the siteBeam pick — the larger axis
  // gap closes first. Otherwise the 320m patrol legs: one cardinal, run it
  // until the origin distance says the leg is spent, then rotate through
  // x+/z+/x-/z- in order. _fortressAxis/_fortressSign are rewritten every
  // step so the movers and the log always read the live heading.
  // iter22: a cavern flank outranks the site aim AND the patrol leg — the
  // detour owns the heading until its meters are in, then the normal pick
  // resumes the course where the void left it (the roofLeg origin never
  // counted the sideways meters).
  // iter79: at y>=92 the site course (or a 6–12m bypass onto the other
  // closing axis) owns the heading. The patrol leg and a stale cavern
  // flank must not 180° down the dug corridor.
  noteRoofTrail(mem, pos);
  noteRoofSector(mem, pos);
  noteRoofRegion(mem, pos);
  // iter93: one void bore (or a second oscillation) on this lip does not
  // earn another pass at the same face. Fail the heading. On the sheet,
  // pillar into solid y>=117 when that column exists; otherwise the
  // course commit below takes an unvisited sector.
  if (!site && pos.y >= 112 && pos.y <= 119) {
    const lip = mem._roofVoidLip;
    const lipNear = lip && Date.now() - (lip.t || 0) < 60000 && distH(pos, lip) < 8;
    if (lipNear) {
      noteBypassFail(mem, pos, lip.axis === "z" ? "z" : "x", lip.sign === -1 ? -1 : 1);
      mem._roofNeedCourse = true;
      mem._roofVoidN = (mem._roofVoidN || 0) + 1;
    } else {
      mem._roofVoidN = 0;
    }
    mem._roofVoidLip = null;
    if (mem._roofOscLeave || lipNear) {
      mem._roofOscLeave = false;
      if (pos.y <= 116) {
        const fy = echelonColumn(bot, Math.floor(pos.x), Math.floor(pos.z));
        if (fy >= 117 && fy > Math.floor(pos.y)) {
          const rose = await ceilingPillar(bot, deadline, fy).catch(() => 0);
          const py = bot.entity?.position;
          if (py && py.y <= pos.y - 1.5) {
            roofHalt(bot);
            return finish(travelDone(log, "roof drop-arrest"));
          }
          if (rose > 0 && py && py.y >= 117) {
            return finish(travelDone(log, `roof ceiling y=${py.y | 0}`));
          }
        }
      }
      commitRoofCourse(bot, mem, pos, log);
    }
  }
  let roofCourse = false;
  if (pos.y >= 92) {
    roofCourse = applyRoofHeading(bot, mem, pos, site, log);
    const axNow = mem._fortressAxis === "z" ? "z" : "x";
    const sgNow = mem._fortressSign === -1 ? -1 : 1;
    if (
      !mem._roofBypass &&
      (mem._roofForceBypass || (roofCourse && (localAhead(bot, pos, axNow, sgNow) || lipBlocks(mem, pos, axNow, sgNow))))
    ) {
      // A >=4 void with netherrack overhead is a ceiling bore, not a bypass
      // that walks the lip (run 99: x-void at 126,116,1, cap at y=117).
      if (pos.y >= 112 && pos.y <= 116 && localAhead(bot, pos, axNow, sgNow) === "void") {
        const rose = await roofCeilingEnter(bot, mcData, mem, deadline).catch(() => 0);
        if (rose > 0) {
          mem._roofForceBypass = false;
          return finish(travelDone(log, `roof ceiling y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
        }
      }
      const armed = armRoofBypass(bot, mem, pos, site, log);
      if (armed) roofCourse = true;
      else if (pos.y >= 112 && pos.y <= 116) {
        const rose = await roofCeilingEnter(bot, mcData, mem, deadline).catch(() => 0);
        if (rose > 0) {
          mem._roofForceBypass = false;
          return finish(travelDone(log, `roof ceiling y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
        }
        const rose2 = await roofCavernRise(bot, mcData, mem, deadline).catch(() => 0);
        if (rose2 > 0) {
          mem._roofForceBypass = false;
          return finish(travelDone(log, `roof bypass-rise y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
        }
      }
    }
    mem._roofForceBypass = false;
  }
  if (!roofCourse) {
  if (mem._cavFlank) {
    const f = mem._cavFlank;
    const gone = f.axis === "x" ? Math.abs(pos.x - f.x0) : Math.abs(pos.z - f.z0);
    if (gone >= f.dist) mem._cavFlank = null;
  }
  if (mem._cavFlank) {
    mem._fortressAxis = mem._cavFlank.axis;
    mem._fortressSign = mem._cavFlank.sign;
  } else if (site && !(mem._siteFlank > 0)) {
    // iter31 (run 36): a beam dead-marked by cavern churn must not be
    // re-aimed the very next step — the churn→flank→aim loop netted ~0m
    // over 12min around 295,-79 while the site sat 120m out. Order the
    // cardinals site-ward first on both axes and take the first live
    // pick; a fresh (<3min) mark within 24m vetoes its beam. All four
    // dead wipes the ledger — the bores changed the rock, old debts
    // are paid, and the site aim restarts clean.
    const deadBeam = (ax, sg) => {
      const m = mem._beamDead?.[`${ax},${sg}`];
      return !!m && distH(pos, m) < 24 && Date.now() - (m.t || 0) < 180000;
    };
    const axes =
      Math.abs(site.x - pos.x) >= Math.abs(site.z - pos.z) ? ["x", "z"] : ["z", "x"];
    const ward = axes.map((ax) => {
      const d = ax === "x" ? site.x - pos.x : site.z - pos.z;
      return [ax, d >= 0 ? 1 : -1];
    });
    const away = ward.map(([ax, sg]) => [ax, -sg]);
    const pick =
      ward.concat(away).find(([ax, sg]) => !deadBeam(ax, sg)) ||
      ((mem._beamDead = {}), ward[0]);
    mem._fortressAxis = pick[0];
    mem._fortressSign = pick[1];
  } else {
    if (mem._siteFlank > 0) mem._siteFlank -= 1;
    let leg = mem._roofLeg;
    if (!leg) {
      mem._roofLegIdx = 0;
      leg = mem._roofLeg = { axis: "x", sign: 1, x0: pos.x, z0: pos.z };
    }
    if (!site && !mem._roofOut) rememberOutward(mem, leg.axis, leg.sign, pos);
    const legLen = leg.axis === "x" ? (pos.x - leg.x0) * leg.sign : (pos.z - leg.z0) * leg.sign;
    // iter88/iter93: a blind leg of ~150m, then a perpendicular unvisited
    // sector. 200m spent 13+ minutes in one empty quadrant (run 112). A
    // pinned site keeps the 320m flank cycle below — that path is not
    // the search.
    // iter100 run 119: a stale leg that points back into ALREADY-SCANNED
    // ground (the highway reached y=118 at (-22,-73) but mem._roofLeg was
    // still the +z leg left over from the spawn corridor, and nothing set
    // _roofNeedCourse) is imposed blindly — the bot bored +z straight back
    // across the spawn it had already crossed. A blind leg whose ahead
    // sectors all score ≤ 0 (every one already in _roofSeen) is spent, not
    // live: re-commit to an unvisited quarter exactly like a course need.
    // This never fires on a leg pointing at fresh ground (score > 0).
    const staleSeenLeg =
      !site && sectorScore(mem, pos, leg.axis, leg.sign, 5) <= 0;
    // iter101 run 120: the ~150m leg never fired because the acid bypass/void
    // churn reset leg.x0 each re-commit, so legLen stayed small and the bot
    // bored ONE 432-region (-1,-1) to (-300,-204) for 25 min. Region metres
    // are monotone (only reset on a region change). Once ROOF_REGION_M is
    // spent in a non-bastion region, re-commit — and commitRoofCourse's pick
    // is region-aware, so it steers toward the nearest unscanned inner region
    // rather than deeper into the same one.
    const regionSpent =
      !site && ((mem._roofRegionM || 0) >= ROOF_REGION_M ||
        !!(mem._bastionRegions && mem._bastionRegions.has(regionOf(pos.x, pos.z))));
    // iter102: a live transit to the nearest un-done 432 node owns the heading
    // and is HELD across steps — it is never aborted by staleSeenLeg/regionSpent
    // just because the straight's start grazed a seen corridor. Only a bastion
    // note or reaching the node retires it (handled inside roofTransit).
    const transitHeld = !site && roofTransit(bot, mem, pos, log);
    if (transitHeld) {
      leg = mem._roofLeg;
    } else if (!site && (mem._roofNeedCourse || staleSeenLeg || regionSpent || legLen >= ROOF_LEG_M)) {
      if (commitRoofCourse(bot, mem, pos, log)) leg = mem._roofLeg;
    } else if (legLen >= 320) {
      const DIRS = [["x", 1], ["z", 1], ["x", -1], ["z", -1]];
      mem._roofLegIdx = ((mem._roofLegIdx || 0) + 1) % DIRS.length;
      const d = DIRS[mem._roofLegIdx];
      leg = mem._roofLeg = { axis: d[0], sign: d[1], x0: pos.x, z0: pos.z };
    }
    mem._fortressAxis = leg.axis;
    mem._fortressSign = leg.sign;
  }
  }
  // iter79: no-site roof search. A local lip ahead of the patrol leg shifts
  // one unseen 90° sector (6–12m) instead of reversing back down the tunnel.
  if (pos.y >= 92 && !mem._roofBypass && !site) {
    const axNow = mem._fortressAxis === "z" ? "z" : "x";
    const sgNow = mem._fortressSign === -1 ? -1 : 1;
    const hold = mem._roofBypassHold;
    const held = !!(hold && hold.n > 0 && hold.x === Math.floor(pos.x) && hold.z === Math.floor(pos.z));
    if (held) hold.n -= 1;
    const aheadHz = localAhead(bot, pos, axNow, sgNow);
    const blockedHere = aheadHz || lipBlocks(mem, pos, axNow, sgNow);
    if (!held && aheadHz === "void" && pos.y >= 112 && pos.y <= 116) {
      const rose = await roofCeilingEnter(bot, mcData, mem, deadline).catch(() => 0);
      if (rose > 0) return finish(travelDone(log, `roof ceiling y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
    }
    if (held || blockedHere) {
      const armed = held ? false : armRoofBypass(bot, mem, pos, null, log);
      if (!armed && pos.y >= 112 && pos.y <= 116) {
        const rose = await roofCeilingEnter(bot, mcData, mem, deadline).catch(() => 0);
        if (rose > 0) return finish(travelDone(log, `roof ceiling y=${(bot.entity?.position?.y ?? pos.y) | 0}`));
      }
      if (!armed) {
        const sector = pickRoofSector(bot, mem, pos);
        if (sector && (sector[0] !== axNow || sector[1] !== sgNow)) {
          mem._roofLeg = { axis: sector[0], sign: sector[1], x0: pos.x, z0: pos.z };
          rememberOutward(mem, sector[0], sector[1], pos);
          pinHeading(mem, sector[0], sector[1]);
          mem._roofBypassHold = null;
          mem._roofNeedCourse = false;
          log?.(`[nether] roof sector ${sector[0]}${sector[1] > 0 ? "+" : "-"}`);
        }
      }
    }
  }
  // Opportunistic vein gold on a short leash (the leg keeps its budget),
  // then a restock before moving when the bag could not lay a 40-cell
  // deck — the 112 target is the restock the low band's stock gate asks.
  await mineTunnelGold(bot, mcData, mem, Math.min(deadline, Date.now() + 4000), log).catch(() => 0);
  if (bridgeStock(bot) < 40) {
    await refillNetherBlocks(bot, mcData, mem, log, deadline, 112).catch(() => 0);
  }
  const mv = await roofMover(bot, mcData, mem, log, deadline);
  // iter25 drop-arrest: the leg slipped a ledge mid-move — controls are
  // already halted and sneak is pinned; the safe path owns the next call.
  if (mv?.drop) {
    const axD = mem._fortressAxis === "z" ? "z" : "x";
    const sgD = mem._fortressSign === -1 ? -1 : 1;
    noteBypassFail(mem, bot.entity?.position || pos, axD, sgD);
    mem._roofNeedCourse = true;
    return finish(travelDone(log, "roof drop-arrest"));
  }
  const via = mv?.via || "tunnel";
  const yN = bot.entity?.position?.y ?? pos.y;
  // iter22: the churn limiter — a bridge/bore leg that cannot show 2m of
  // net displacement inside a 12s window, or three straight place-fail
  // endings (server refuse, "still air" rollback, dead cell), is a cavern
  // the deck never crosses. Back off into the mass, dead-mark the beam,
  // and bore a flank inside the rock. The lip is never held past 12s.
  const pn = bot.entity?.position;
  const movedN = typeof mv?.moved === "number" ? mv.moved : 0;
  const placeFail =
    via === "bridge" &&
    /placefail|nofloor|deckroll|holeback|mobblock|finseep|pocket/i.test(String(mem._bridgeWhy || ""));
  if (movedN >= 2 || !pn) {
    mem._churnAt = null;
    mem._placeFail = 0;
  } else {
    mem._placeFail = placeFail ? (mem._placeFail || 0) + 1 : 0;
    if (!mem._churnAt || distH(pn, mem._churnAt) >= 2) {
      mem._churnAt = { t: stepStart, x: pos.x, z: pos.z };
    }
    const stalled = Date.now() - mem._churnAt.t > 12000 && distH(pn, mem._churnAt) < 2;
    if (stalled || (mem._placeFail || 0) >= 3 || mv?.rollback) {
      mem._churnAt = null;
      mem._placeFail = 0;
      // iter79: on the roof a local stop is a 6–12m bypass, not a 16–24m
      // cavern flank that dead-marks the closing axis and walks back
      // through the bore (run 98: flank x+ then 110→87).
      if ((pn?.y ?? yN) >= 92) {
        const axF = mem._fortressAxis === "z" ? "z" : "x";
        const sgF = mem._fortressSign === -1 ? -1 : 1;
        noteBypassFail(mem, pn || pos, axF, sgF);
        const armed = armRoofBypass(bot, mem, pn || pos, site, log);
        if (!armed && (pn?.y ?? yN) >= 112 && (pn?.y ?? yN) <= 116) {
          const rose = await roofCeilingEnter(bot, mcData, mem, deadline).catch(() => 0);
          if (rose > 0) return finish(travelDone(log, `roof ceiling y=${(bot.entity?.position?.y ?? yN) | 0}`));
          const rose2 = await roofCavernRise(bot, mcData, mem, deadline).catch(() => 0);
          if (rose2 > 0) return finish(travelDone(log, `roof bypass-rise y=${(bot.entity?.position?.y ?? yN) | 0}`));
        }
        return finish(travelDone(log, `roof bypass ${mem._fortressAxis === "z" ? "z" : "x"} y=${(bot.entity?.position?.y ?? yN) | 0}`));
      }
      await roofCavernFlank(bot, mcData, mem, log, deadline).catch(() => false);
      return finish(travelDone(log, `roof flank ${mem._fortressAxis === "z" ? "z" : "x"} y=${yN | 0}`));
    }
  }
  if (mv?.rollback && (pn?.y ?? yN) >= 92) {
    mem._churnAt = null;
    mem._placeFail = 0;
    armRoofBypass(bot, mem, pn || pos, site, log);
    return finish(travelDone(log, `roof bypass ${mem._fortressAxis === "z" ? "z" : "x"} y=${yN | 0}`));
  }
  const tag = via === "bridge" ? "bridge" : via === "rise" ? "rise" : "tunnel";
  return finish(travelDone(log, `roof ${tag} ${mem._fortressAxis === "z" ? "z" : "x"} y=${yN | 0}`));
}

// Async solidity probe (it yields): on the step-2 lattice ±R around the
// site, try each unordered adjacent cell pair as a 1x2 shaft — every level
// from site.y-1 up to two above the bot's feet must be columnSolid in BOTH
// cells. Only a column that is rock all the way down can be zigzag-dug
// without ever opening a void pocket or a lava seep blind. Picks the shaft
// whose center sits closest to the BOT in XZ — the approach bore at
// height is the dangerous half, so the shortest high-level leg wins.
export async function findDescentColumn(bot, site, R = 40) {
  const pos = bot.entity?.position;
  if (!pos || !site || !Number.isFinite(site.x) || !Number.isFinite(site.y) || !Number.isFinite(site.z)) return null;
  // iter21: verified span ends at the feet level — the helix only digs and
  // stands on loY..pos.y; the two overhead cells were cover flavor, and at
  // 114..118 they land inside the ~120 bedrock cap and blind every probe.
  const topY = Math.floor(pos.y);
  const loY = Math.floor(site.y) - 1;
  if (loY > topY) return null;
  const sx = Math.floor(site.x);
  const sz = Math.floor(site.z);
  let checks = 0;
  let best = null;
  const seen = new Set();
  for (let cx = sx - R; cx <= sx + R; cx += 2) {
    for (let cz = sz - R; cz <= sz + R; cz += 2) {
      for (const [ox, oz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const ax = Math.min(cx, cx + ox);
        const az = Math.min(cz, cz + oz);
        const bx = Math.max(cx, cx + ox);
        const bz = Math.max(cz, cz + oz);
        const key = `${ax},${az}>${bx},${bz}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let ok = true;
        for (let y = loY; y <= topY; y++) {
          checks += 2;
          if (checks >= 8000) {
            checks = 0;
            await new Promise((r) => setImmediate(r)); // keep the loop's GC/timers breathing
          }
          if (!columnSolid(blockAt(bot, ax, y, az)) || !columnSolid(blockAt(bot, bx, y, bz))) {
            ok = false;
            break; // first bad level kills the shaft — reject fast
          }
        }
        if (!ok) continue;
        const mx = (ax + bx) / 2 + 0.5;
        const mz = (az + bz) / 2 + 0.5;
        const d = Math.hypot(mx - pos.x, mz - pos.z);
        if (!best || d < best.d) {
          best = { cells: [[ax, az], [bx, bz]], x: (ax + bx) / 2, z: (az + bz) / 2, d };
        }
      }
    }
  }
  return best;
}

// Column-less descent (run 20: the ±40 probe came up dry over a real site
// and the bot idled at y=93): step DOWN the face one ledge a call, never
// jumping — a direction is legal when the target column enters cleanly at
// feet y-1 (air or diggable feet+head) and lands on a standable cell at
// y-2 — the face's own ledge, or a BLAST_FIRM tread placed into the gap.
// The y-1..y-3 scan vetoes lava/fire/water and a >2-deep void BEFORE any
// dig; a vetoed cell is never stepped — the sidestep pass walks one
// lateral cell at the same level so the next call reads a fresh face.
// _siteWall marks the descent live so the near-site gate keeps owning the
// step below the y-gate. Returns null at deck level (the caller hands the
// step to the shared exit bore) — any travelDone means the step is spent.
export async function pillarWallStepDown(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const site = mem._fortressSite;
  let p = bot.entity?.position;
  if (!site || !p) return null;
  // Sneak for the whole move — every step here is over a void.
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  const siteY = Math.floor(site.y);
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (y <= siteY + 1) return null;
  const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
  // Site-facing cardinals first — the descent closes on the site XZ.
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    .map(([dx, dz]) => ({ dx, dz, d: Math.hypot(x + dx + 0.5 - site.x, z + dz + 0.5 - site.z) }))
    .sort((a, b) => a.d - b.d);
  for (const { dx, dz } of dirs) {
    if (Date.now() > deadline - 2600) break;
    const nx = x + dx;
    const nz = z + dz;
    // Veto scan BEFORE touching the column: the feet cell, the landing
    // floor and one below it — any lava/fire, or open air on all three,
    // kills the step outright.
    const feet1 = blockAt(bot, nx, y - 1, nz);
    const floor2 = blockAt(bot, nx, y - 2, nz);
    const deep3 = blockAt(bot, nx, y - 3, nz);
    if (hotKind(feet1) || hotKind(floor2) || hotKind(deep3)) continue;
    if (isAir(feet1) && isAir(floor2) && isAir(deep3)) continue; // void>2
    // iter21: dropSafe's lava half under the landing — the void half stays
    // out because a 1-wide ledge over open void is this descent's normal
    // case, but lava in the skirt is always a veto.
    if (skirtHot(bot, nx, y - 1, nz)) continue;
    const head = blockAt(bot, nx, y, nz);
    if (hotKind(head) || undig(feet1) || undig(head)) continue;
    // A lava face beside the ledge cells is a seep waiting on a pick —
    // leave the direction, don't plug it; the wall usually offers another.
    let seep = false;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (isLava(blockAt(bot, nx + ox, y - 1, nz + oz)) || isLava(blockAt(bot, nx + ox, y, nz + oz))) {
        seep = true;
        break;
      }
    }
    if (seep) continue;
    if (diggable(head) && !(await digSolid(bot, mcData, nx, y, nz, deadline))) continue;
    if (diggable(feet1) && !(await digSolid(bot, mcData, nx, y - 1, nz, deadline))) continue;
    if (!standableFloor(blockAt(bot, nx, y - 2, nz))) {
      // Sheer face: build the guide — one blast-firm tread at y-2 keeps
      // the drop at exactly Δy=-1 instead of a slide into the dark.
      const item = pickBridgeItem(bot, true);
      if (!item || !(await placeIntoCell(bot, item, nx, y - 2, nz))) continue;
      if (!standableFloor(blockAt(bot, nx, y - 2, nz))) continue;
    }
    // iter25 floor-lock: final post-dig re-read — the landing tread must
    // still be standable and not hot once the cells above it are opened.
    const treadNow = blockAt(bot, nx, y - 2, nz);
    if (!standableFloor(treadNow) || hotKind(treadNow)) continue;
    roofThinWallHold(bot, nx, y - 1, nz, dx, dz);
    if (!(await sneakStep(bot, nx, y - 1, nz, deadline))) continue;
    p = bot.entity?.position;
    if (p && Math.floor(p.x) === nx && Math.floor(p.y) === y - 1 && Math.floor(p.z) === nz) {
      mem._siteWall = 1;
      return travelDone(log, `roof wall y=${y - 1}`);
    }
  }
  // Every descent cell vetoed — sidestep one cell along the face at the
  // same level so the next call scans fresh ledges instead of this veto.
  for (const { dx, dz } of dirs) {
    if (Date.now() > deadline - 2000) break;
    const nx = x + dx;
    const nz = z + dz;
    const feet = blockAt(bot, nx, y, nz);
    const head = blockAt(bot, nx, y + 1, nz);
    const floor = blockAt(bot, nx, y - 1, nz);
    if (hotKind(feet) || hotKind(head) || hotKind(floor)) continue;
    if (!standableFloor(floor) || undig(feet) || undig(head)) continue;
    if (cellHazard(bot, nx, y, nz) || lavaGoal(bot, nx, y, nz)) continue;
    if (diggable(head) && !(await digSolid(bot, mcData, nx, y + 1, nz, deadline))) continue;
    if (diggable(feet) && !(await digSolid(bot, mcData, nx, y, nz, deadline))) continue;
    // iter25 floor-lock: same post-dig gate as the bore — the sidestep
    // never enters a cell whose floor re-reads bad; refusal halts,
    // treads, or skips to the next direction.
    if (!(await roofFloorLock(bot, nx, y, nz))) continue;
    roofThinWallHold(bot, nx, y, nz, dx, dz);
    if (!(await sneakStep(bot, nx, y, nz, deadline))) continue;
    const np = bot.entity?.position;
    if (np && Math.floor(np.x) === nx && Math.floor(np.z) === nz) {
      mem._siteWall = 1;
      return travelDone(log, `roof wall side ${nx},${y},${nz}`);
    }
  }
  return travelDone(log, "roof wall stuck");
}

// The deck-level tail both descents share: on site level, bore toward the
// site XZ at feet+head height — dig closed cells behind the seep jacket,
// step into open corridor air, and hand a void mouth to the roof bridge.
// 8 cells a call, ~40 total before the site is declared dry and the probe
// tally takes it back. Lands only when the floor or the standing cell
// says fortress — the contact the farm and the checkpoint both latch on.
async function descendExitBore(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const site = mem._fortressSite;
  if (!site) return travelDone(log, "roof descend no-site");
  let p = bot.entity?.position;
  mem._descendBore = mem._descendBore || 0;
  for (let i = 0; i < 8; i++) {
    if (Date.now() > deadline - 2200) break;
    p = bot.entity?.position;
    if (!p) return travelDone(log, "roof descend lost");
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (namedBlock(blockAt(bot, x, y, z)) || namedBlock(blockAt(bot, x, y - 1, z))) break;
    const ddx = site.x - x;
    const ddz = site.z - z;
    if (Math.abs(ddx) < 1 && Math.abs(ddz) < 1) break;
    aimCardinal(mem, ddx, ddz); // keeps a following bridge aimed at the site
    const fx = mem._fortressAxis === "x" ? mem._fortressSign : 0;
    const fz = mem._fortressAxis === "z" ? mem._fortressSign : 0;
    const nx = x + fx;
    const nz = z + fz;
    const feet = blockAt(bot, nx, y, nz);
    const head = blockAt(bot, nx, y + 1, nz);
    const floor = blockAt(bot, nx, y - 1, nz);
    if (hotKind(feet) || hotKind(head)) break;
    const open = isAir(feet) && isAir(head);
    if (open && !standableFloor(floor)) {
      // Open to void before a named floor — the deck walk finishes this
      // leg, aimed at the site so the fortress catches the far end.
      const mv = await sneakBridge(bot, mcData, mem, deadline, { roof: true }).catch(() => 0);
      if (!mv) break;
      continue;
    }
    if (open) {
      // Corridor air: walk out onto named floor, or any floor that still
      // closes on the site — the site's own brick is the floor target.
      const nearNamed =
        namedBlock(floor) ||
        namedBlock(blockAt(bot, nx + 1, y, nz)) ||
        namedBlock(blockAt(bot, nx - 1, y, nz)) ||
        namedBlock(blockAt(bot, nx, y, nz + 1)) ||
        namedBlock(blockAt(bot, nx, y, nz - 1)) ||
        namedBlock(blockAt(bot, nx + 1, y - 1, nz)) ||
        namedBlock(blockAt(bot, nx - 1, y - 1, nz)) ||
        namedBlock(blockAt(bot, nx, y - 1, nz + 1)) ||
        namedBlock(blockAt(bot, nx, y - 1, nz - 1));
      if (!nearNamed && distH({ x: nx + 0.5, z: nz + 0.5 }, site) >= distH({ x: x + 0.5, z: z + 0.5 }, site)) break;
      if (!(await safeGoto(bot, mcData, nx, y, nz, 1, deadline))) break;
      mem._descendBore += 1;
      continue;
    }
    const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
    if (undig(feet) || undig(head)) break; // bedrock or the brick shell itself
    if (!diggable(feet) && !diggable(head)) break;
    let plugged = true;
    for (const [ox, oy, oz] of BORE_FACES) {
      const fb = blockAt(bot, nx + ox, y + oy, nz + oz);
      if (!isLava(fb)) continue;
      // iter21: inside mass the plug spends netherrack, not the firm bag.
      plugged = (await placeIntoCell(bot, massItem(bot), nx + ox, y + oy, nz + oz)) && plugged;
      if (!plugged) break;
    }
    if (!plugged) break;
    if (diggable(feet) && !(await digSolid(bot, mcData, nx, y, nz, deadline))) break;
    if (Date.now() < deadline - 1500 && diggable(blockAt(bot, nx, y + 1, nz))) {
      await digSolid(bot, mcData, nx, y + 1, nz, deadline);
    }
    // iter25 floor-lock: never step into the just-dug cell until its
    // floor re-reads standable and not hot — refusal halts on the spot,
    // lays one confirmed tread, or stays out and the next pass hands the
    // void mouth to the deck bridge (the cavern bypass).
    if (!(await roofFloorLock(bot, nx, y, nz))) continue; // dug a void mouth — bridge next pass
    roofThinWallHold(bot, nx, y, nz, fx, fz);
    if (!(await safeGoto(bot, mcData, nx, y, nz, 1, deadline))) break;
    mem._descendBore += 1;
    if (mem._descendBore > 40) {
      // Bored past everything the site had — spend a probe tally on it.
      // iter21: the lockout cap matches the descent's depth-scaled budget.
      const colMissCap = 6 * Math.max(3, Math.ceil(Math.abs(y - Math.floor(site.y)) / 16));
      mem._descend = null;
      mem._siteWall = 0;
      mem._descendBore = 0;
      mem._colMiss = (mem._colMiss || 0) + 1;
      if ((mem._colMiss || 0) >= colMissCap) mem._colBad = true;
      return travelDone(log, "roof descend bore none");
    }
  }

  // Landed only when the floor or the standing cell says fortress — the
  // contact the farm and the checkpoint both latch on.
  p = bot.entity?.position;
  const lx = p ? Math.floor(p.x) : 0;
  const ly = p ? Math.floor(p.y) : 0;
  const lz = p ? Math.floor(p.z) : 0;
  if (p && (namedBlock(blockAt(bot, lx, ly, lz)) || namedBlock(blockAt(bot, lx, ly - 1, lz)))) {
    mem._descend = null;
    mem._siteWall = 0;
    mem._descendBore = 0;
    mem._colMiss = 0;
    mem._roofMode = false;
    // deck reached: the beams that drove us to the roof are settled —
    // without this, escalateRoof re-arms _roofMode next step and the
    // climb pulls the bot off the deck it just landed on.
    mem._beamDead = {};
    mem._descentLock = null; // iter24: contact latched — release the clamp
    state.fortressContact = { x: lx, y: ly, z: lz, t: Date.now() };
    return travelDone(log, `roof descend -> fortress ${lx},${ly},${lz}`);
  }
  return travelDone(log, "roof descend bore");
}

// iter22b: parked on top of the site through a solid mass — the column
// probe wants rock all the way to site.y-1 and can never verify a shaft
// over the fortress's hollow hall, so a live run just waits the
// movement-gate out forever (run 24: "column wait #2" x120 at distXZ=3).
// A feet-shaft needs no geometry: dig the cell under the boots — each
// drop lands on the level just dug, skirtHot vetoes the 3x3 below first,
// and the first air/undiggable cell hands the step back to the probes.
// iter24: the gate widens to the whole apron — run 26 proved a solid
// column 8-14m offsite digs as safely as the parked-on-top 4m one, and
// once the shaft reaches fy+1 the exit bore walks the last meters. Up to
// 8 levels dig per call now (run 25's ~2blk/min descent took 9.5min) —
// every level re-verifies columnSolid under the boots and the skirt
// under that, stopping on the first failure, ~240ms settle per drop.
async function siteShaftStep(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const site = mem._fortressSite;
  let p = bot.entity?.position;
  if (!site || !p) return null;
  if (distH(p, site) > 18) return null; // the apron digs straight down — the exit bore closes the rest
  const siteY = Math.floor(site.y);
  let dug = 0;
  for (let lvl = 0; lvl < 8; lvl++) {
    p = bot.entity?.position;
    if (!p) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (y <= siteY + 1) break; // deck level — exit bore's turn
    if (distH(p, site) > 18) break;
    if (!columnSolid(blockAt(bot, x, y - 1, z))) break; // air/void/ban below — probes own it
    if (skirtHot(bot, x, y - 2, z)) break; // lava/fire pocket under the floor
    if (!shaftFloorDigSafe(bot, x, y, z)) break; // hidden lava or a >=3-open drop under the floor
    if (Date.now() > deadline - 2500) break;
    if (!(await digSolid(bot, mcData, x, y - 1, z, deadline))) break;
    dug += 1;
    // let the drop settle before the next level re-reads the feet cell —
    // a pocket under the dug level drops the bot straight through it and
    // the loop's re-verification hands the next call to the repark.
    await new Promise((r) => setTimeout(r, 240));
  }
  if (!dug) return null;
  const np = bot.entity?.position;
  return travelDone(log, `roof shaft y=${np ? Math.floor(np.y) : "?"}`);
}

// iter23: re-park on the site's apron. The feet-shaft's gate never
// re-arms once a drop lands the bot inside a void pocket a few meters off
// the site (run 25: shaft dug to ~y=103, hit the pocket, distH hovered
// 5-12 while "column wait" churned the probe tally on dry rock). On
// verified footing, sidestep/bore straight at the site XZ 1-2 cells a
// call — the same guards the wall descent's sidestep runs — so the next
// call re-enters siteShaftStep's range. Returns null whenever the ground
// is not proven, no direction is safe, or a live descent owns the XZ —
// the probes and the wall keep their turn.
async function siteReparkStep(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const site = mem._fortressSite;
  let p = bot.entity?.position;
  if (!site || !p) return null;
  const siteY = Math.floor(site.y);
  const dh = distH(p, site);
  if (!(dh > 4 && dh <= 16)) return null; // inside the shaft gate or out of reach
  // iter24: is there proven rock under the boots — the feet-shaft's own
  // floor test, columnSolid at feet-1? Over void (a gravel pocket floor,
  // a banned lip, a missing chunk) there is no column for the probes to
  // verify and nothing to wait on, so the repark runs unconditionally
  // toward the site XZ. On rock it stays recovery-only: while the column
  // probe still verifies (mocks' uniform rock always does), the
  // probe/helix path keeps the step — repark owns the apron once dry
  // probes start missing over a hollow hall.
  const onRock = columnSolid(blockAt(bot, Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
  if (onRock && !(mem._colMiss > 0 || mem._colWait > 0)) return null;
  if (Math.floor(p.y) <= siteY + 1) return null; // deck level — exit bore's turn
  if (Date.now() > deadline - 2500) return null;
  // A live descent owns its XZ exactly like the shaft does: a cached
  // column is mid-helix while the bot stands on its cells or its mouth
  // (the 1.9m seat radius the helix itself uses), and the wall flag is
  // the same claim — neither rock gets a second mover in it.
  const col = mem._descend;
  if (col) {
    const inShaft =
      Array.isArray(col.cells) &&
      col.cells.some(([cx, cz]) => Math.floor(p.x) === cx && Math.floor(p.z) === cz);
    const onMouth = Number.isFinite(col.x) && distH(p, { x: col.x + 0.5, z: col.z + 0.5 }) <= 2;
    if (inShaft || onMouth) return null;
  }
  if (mem._siteWall) return null;
  const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
  let moved = 0;
  for (let step = 0; step < 2 && Date.now() < deadline - 2200; step++) {
    p = bot.entity?.position;
    if (!p) break;
    const cx = Math.floor(p.x);
    const cy = Math.floor(p.y);
    const cz = Math.floor(p.z);
    const nowH = distH(p, site);
    if (nowH <= 4 || cy <= siteY + 1) break; // gate re-entered / deck reached — done
    // Stand only on proven rock while the entry had it — the shaft's own
    // floor test: columnSolid under the boots and the 3x3x4 skirt under
    // that lava-free. A void lip or a ghost floor ends the leg without
    // spending the step. An over-void entry already failed that test, so
    // the leg steps from unproven footing onto the fully-guarded target
    // cells instead of waiting on rock the pocket cannot show — every
    // target still carries standableFloor/hazard/seep/skirtHot and the
    // arrival check below drops any step that never lands.
    if (onRock) {
      if (!columnSolid(blockAt(bot, cx, cy - 1, cz))) break;
      if (skirtHot(bot, cx, cy - 2, cz)) break;
    }
    // Site-facing cardinals only, best-closing first, and only cells that
    // strictly close on the site — a sideways or widening step is not a
    // re-park, it is drift.
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([dx, dz]) => ({ dx, dz, d: Math.hypot(cx + dx + 0.5 - site.x, cz + dz + 0.5 - site.z) }))
      .filter((cand) => cand.d < nowH)
      .sort((a, b) => a.d - b.d);
    let stepped = false;
    for (const { dx, dz } of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      const feet = blockAt(bot, nx, cy, nz);
      const head = blockAt(bot, nx, cy + 1, nz);
      const floor = blockAt(bot, nx, cy - 1, nz);
      if (hotKind(feet) || hotKind(head) || hotKind(floor)) continue;
      if (!standableFloor(floor) || undig(feet) || undig(head)) continue;
      if (cellHazard(bot, nx, cy, nz) || lavaGoal(bot, nx, cy, nz)) continue;
      if (skirtHot(bot, nx, cy - 1, nz)) continue; // no lava under the landing
      // A lava face on the cells the pick would open is a seep — leave
      // the direction unplugged, the same veto the wall descent runs.
      let seep = false;
      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (isLava(blockAt(bot, nx + ox, cy, nz + oz)) || isLava(blockAt(bot, nx + ox, cy + 1, nz + oz))) {
          seep = true;
          break;
        }
      }
      if (seep) continue;
      if (diggable(feet) && !(await digSolid(bot, mcData, nx, cy, nz, deadline))) continue;
      if (Date.now() < deadline - 1500 && diggable(blockAt(bot, nx, cy + 1, nz))) {
        await digSolid(bot, mcData, nx, cy + 1, nz, deadline);
      }
      // iter25 floor-lock: the re-park never steps into a dug cell until
      // its floor re-reads standable and not hot — refusal halts, lays a
      // confirmed tread, or skips to the next site-closing direction.
      if (!(await roofFloorLock(bot, nx, cy, nz))) continue;
      roofThinWallHold(bot, nx, cy, nz, dx, dz);
      try {
        bot.setControlState("sneak", true); // roof rule: every move is over void
      } catch {
        /* controls gone */
      }
      const ok =
        (await sneakStep(bot, nx, cy, nz, deadline).catch(() => false)) ||
        (await safeGoto(bot, mcData, nx, cy, nz, 1, deadline).catch(() => false));
      const np = bot.entity?.position;
      if (!ok || !np || Math.floor(np.x) !== nx || Math.floor(np.y) !== cy || Math.floor(np.z) !== nz) continue;
      aimCardinal(mem, site.x - np.x, site.z - np.z); // keep followers aimed at the site
      moved += 1;
      stepped = true;
      break;
    }
    if (!stepped) break; // every direction vetoed — probes keep the step
  }
  return moved > 0 ? travelDone(log, "roof repark") : null;
}

// One strictly-closing lateral cell toward (tx,tz) at the bot's own
// level — the re-park's full guard stack: hot/undiggable/hazard/seep
// vetoes, the pick on closed cells, the floor-lock/tread over a bad
// floor, sneak held through the step, and the landing verified. Void
// mouths are left for whoever bridges — cellHazard ends those tries the
// same way it does the apron. Returns true only when a cell was moved.
async function guardedCellStep(bot, mcData, mem, tx, tz, deadline) {
  const p = bot.entity?.position;
  if (!p) return false;
  const cx = Math.floor(p.x);
  const cy = Math.floor(p.y);
  const cz = Math.floor(p.z);
  const nowD = Math.hypot(tx - p.x, tz - p.z);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    .map(([dx, dz]) => ({ dx, dz, d: Math.hypot(cx + dx + 0.5 - tx, cz + dz + 0.5 - tz) }))
    .filter((cand) => cand.d < nowD)
    .sort((a, b) => a.d - b.d);
  const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
  for (const { dx, dz } of dirs) {
    if (Date.now() > deadline - 2200) break;
    const nx = cx + dx;
    const nz = cz + dz;
    const feet = blockAt(bot, nx, cy, nz);
    const head = blockAt(bot, nx, cy + 1, nz);
    const floor = blockAt(bot, nx, cy - 1, nz);
    if (hotKind(feet) || hotKind(head) || hotKind(floor)) continue;
    if (undig(feet) || undig(head)) continue;
    if (cellHazard(bot, nx, cy, nz) || lavaGoal(bot, nx, cy, nz)) continue;
    if (skirtHot(bot, nx, cy - 1, nz)) continue; // no lava under the landing
    // A lava face on the cells the pick would open is a seep — leave
    // the direction unplugged, the same veto the wall descent runs.
    let seep = false;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (isLava(blockAt(bot, nx + ox, cy, nz + oz)) || isLava(blockAt(bot, nx + ox, cy + 1, nz + oz))) {
        seep = true;
        break;
      }
    }
    if (seep) continue;
    if (diggable(feet) && !(await digSolid(bot, mcData, nx, cy, nz, deadline))) continue;
    if (Date.now() < deadline - 1500 && diggable(blockAt(bot, nx, cy + 1, nz))) {
      await digSolid(bot, mcData, nx, cy + 1, nz, deadline);
    }
    // iter25 floor-lock: never step into the just-dug cell until its
    // floor re-reads standable and not hot — refusal halts on the spot,
    // lays one confirmed tread, or stays out and the next direction wins.
    if (!(await roofFloorLock(bot, nx, cy, nz))) continue;
    roofThinWallHold(bot, nx, cy, nz, dx, dz);
    try {
      bot.setControlState("sneak", true); // roof rule: every move is over void
    } catch {
      /* controls gone */
    }
    const ok =
      (await sneakStep(bot, nx, cy, nz, deadline).catch(() => false)) ||
      (await safeGoto(bot, mcData, nx, cy, nz, 1, deadline).catch(() => false));
    const np = bot.entity?.position;
    if (!ok || !np || Math.floor(np.x) !== nx || Math.floor(np.y) !== cy || Math.floor(np.z) !== nz) continue;
    return true;
  }
  return false;
}

// iter33 (runs 071413/082502): a "descent wall" is a solid face the drop
// can ride down — a dome wall, a nether_bricks column — whose contiguous
// rock reaches the deck window (y<=fy+6). The scan walks down from the
// bot's own level: air above the face's top is allowed (a ledge whose
// face starts a few cells under the boots still counts), the first
// solid level starts it, and any gap before the window kills the column.
// >=3 contiguous solid-or-fortress levels make a real face.
function descentWallAt(bot, wx, wz, fromY, siteY) {
  let started = false;
  let run = 0;
  for (let wy = Math.min(fromY, siteY + 48); wy >= siteY; wy--) {
    const b = blockAt(bot, wx, wy, wz);
    const sol = columnSolid(b) || namedBlock(b);
    if (!sol) {
      if (started) return false; // the face gaps before the deck window
      if (wy <= siteY + 6) return false; // its top never made the window
      continue; // still hunting the face's top
    }
    started = true;
    run += 1;
    if (wy <= siteY + 6) return run >= 3;
  }
  return false;
}

// Step-2 lattice ±R around the bot, nearest descentWallAt column wins.
// Only columns inside the site apron count: the whole descend gate is
// distH(site)<=24, so a face farther out can never be walked to without
// losing the step chain — chasing it would oscillate against the lock
// return. Movement-gated like the column probe — a sweep is ~10-50k
// blockAt reads, so a cached answer (including "no face") holds until
// 8m of real travel or six calls stale it. Returns {x,z,d} of the wall.
async function nearestDescentWall(bot, mem, pos, site, R = 40) {
  const siteY = Math.floor(site.y);
  const at = mem._cavWallAt;
  mem._cavWallN = (mem._cavWallN || 0) + 1;
  if (at && distH(pos, at) < 8 && mem._cavWallN <= 6) return mem._cavWall || null;
  mem._cavWallN = 0;
  mem._cavWallAt = { x: pos.x, z: pos.z };
  const bx = Math.floor(pos.x);
  const bz = Math.floor(pos.z);
  const fromY = Math.floor(pos.y) - 1;
  let best = null;
  let cells = 0;
  for (let wx = bx - R; wx <= bx + R; wx += 2) {
    for (let wz = bz - R; wz <= bz + R; wz += 2) {
      if (++cells % 128 === 0) await new Promise((r) => setImmediate(r));
      if (Math.hypot(wx + 0.5 - site.x, wz + 0.5 - site.z) > 24) continue;
      if (!descentWallAt(bot, wx, wz, fromY, siteY)) continue;
      const d = Math.hypot(wx + 0.5 - pos.x, wz + 0.5 - pos.z);
      if (!best || d < best.d) best = { x: wx, z: wz, d };
    }
  }
  mem._cavWall = best;
  return best;
}

// iter33 through-cavern descent. The feet-shaft is only safe while the
// floor's own column keeps going — a diggable crust over a >=3-open drop
// (the cavern ceiling it just broke, or the dome over the hollow hall)
// makes the next dig a blind free fall, and the column probes over the
// hollow site verify nothing at all. When a wall that reaches the deck
// window sits inside 40m the descent walks to it instead — two guarded
// cells a call — and pillarWallStepDown rides the face at Δy=-1 to fy+1,
// where the shared exit bore lands on the bricks. A live helix or thick
// floor under the boots keeps its own mover; no wall in reach hands the
// probes and the free shaft back their step.
async function cavernWallStep(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const site = mem._fortressSite;
  const p = bot.entity?.position;
  if (!site || !p) return null;
  const siteY = Math.floor(site.y);
  const y = Math.floor(p.y);
  if (y <= siteY + 1 || distH(p, site) > 40) return null;
  if (mem._descend) return null; // a live verified helix owns its shaft cells
  const bx = Math.floor(p.x);
  const bz = Math.floor(p.z);
  if (columnSolid(blockAt(bot, bx, y - 1, bz))) {
    // crust test: a solid floor over a >=3-open column is the blind dig —
    // thick rock under it stays the feet-shaft's own work.
    let open = 0;
    for (let dy = 2; dy <= 5; dy++) {
      const b = blockAt(bot, bx, y - dy, bz);
      if (b && b.boundingBox === "block" && !isAir(b)) break;
      open += 1;
    }
    if (open < 3) return null;
  }
  if (Date.now() > deadline - 4500) return null;
  const wall = await nearestDescentWall(bot, mem, p, site, 40);
  if (!wall) return null;
  const wc = { x: wall.x + 0.5, z: wall.z + 0.5 };
  // Beside the face the wall descent itself owns the drop — Δy=-1 steps
  // with the sneak held and its own skirtHot/seep vetoes; a null at deck
  // level lets the caller reach the shared exit bore this same call. The
  // 2.5m gate is the tread's reach: from farther out the descent's own
  // step digs the cells BETWEEN the bot and the face, lays a tread with
  // no anchor face, and strands on the mouth it just opened.
  if (distH(p, wc) <= 2.5) {
    const wr = await pillarWallStepDown(bot, mcData, mem, log, deadline);
    return wr || null;
  }
  // Prefer the walk over the free shaft: up to two guarded cells a call,
  // each strictly closing on the wall center.
  let moved = 0;
  for (let s = 0; s < 2 && Date.now() < deadline - 2400; s++) {
    if (!(await guardedCellStep(bot, mcData, mem, wc.x, wc.z, deadline))) break;
    moved += 1;
    const np = bot.entity?.position;
    if (!np || distH(np, wc) <= 2.5) break;
  }
  if (moved > 0) {
    mem._siteWall = 1; // descent-live: the near-site gate keeps owning the drop
    const np = bot.entity?.position;
    return travelDone(log, `roof wallwalk d=${np ? distH(np, wc) | 0 : wall.d | 0}`);
  }
  return null;
}

// iter33: the phase clamp's real return leg. _descentLock pins the site
// XZ for the whole drop; a drifted-out bot has to be walked back, but
// fortressApproach's whole-line verify refuses 20m of broken cavern
// floor at a time — runs 071413/082502 logged exactly that: every hop
// refused, six dead holds, the pin released into a +65m wander. One
// guarded cell toward the lock is still a return — the pick through a
// closed face, a tread over a bad floor, sneak held over the lip. Any
// moved cell is proof the return is alive; only ITS failure lets the
// clamp count a dead hold at all.
export async function descentLockReturn(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const lock = mem._descentLock;
  const p = bot.entity?.position;
  if (!lock || !p || !Number.isFinite(lock.x) || !Number.isFinite(lock.z)) return null;
  if (Math.hypot(lock.x - p.x, lock.z - p.z) < 2.5) return null;
  try {
    bot.setControlState("sneak", true); // roof rule: every move is over void
  } catch {
    /* controls gone */
  }
  let moved = 0;
  for (let s = 0; s < 2 && Date.now() < deadline - 2400; s++) {
    if (!(await guardedCellStep(bot, mcData, mem, lock.x, lock.z, deadline))) break;
    moved += 1;
    const np = bot.entity?.position;
    if (!np || Math.hypot(lock.x - np.x, lock.z - np.z) <= 2.5) break;
  }
  return moved > 0 ? travelDone(log, "roof lockreturn") : null;
}

// The site endgame: probe a verified solid 1x2 column near the site, bore
// to it, zigzag-dig down alternating the two shaft cells (each stand keeps
// its tread — the cell under it is the next level's head-dig, so the stair
// is a helix that eats every other step), then bore out of the bottom
// toward the site XZ until the floor turns to brickwork. Column probes
// are movement-gated (16m) and six dead probes lock the site out without
// clearing _roofMode — legs resume under the miss-valve's eye.
export async function descendToFortress(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const site = mem._fortressSite;
  if (!site) {
    mem._descentLock = null; // iter24: site lost — release the phase clamp
    return travelDone(log, "roof descend no-site");
  }
  // run 065824: every move in the descent is over a void — hold sneak so a
  // goto overshoot can never step past an edge. Leaked sneak is safe; the
  // bridge/pole movers re-set it themselves.
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  let p = bot.entity?.position;
  if (!p) return travelDone(log, "roof descend no-pos");
  const siteY = Math.floor(site.y);
  // iter24 descent lock — the shared contract phaseNetherBlaze reads:
  // while the drop still has >6 levels to run and the bot sits inside
  // the 24m apron gate, pin the site so non-descend legs are refused and
  // drift is walked back (run 26: +46m of bridge legs mid-descent). It
  // clears at deck level — the exit bore runs at siteY+1 — and on the
  // fortressContact latch inside descendExitBore. A bot that already
  // drifted past the arming ring KEEPS the lock: the reader's >28m clamp
  // exists to walk exactly that case back, and runs 071413/082502 showed
  // releasing it anywhere else is the +65m wander, not a fix.
  const pyNow = Math.floor(p.y);
  if (pyNow <= siteY + 1) mem._descentLock = null;
  else if (pyNow > siteY + 6 && distH(p, site) <= 24) {
    const next = { x: site.x, z: site.z, fy: siteY };
    const prev = mem._descentLock;
    mem._descentLock = next;
    if (!prev || prev.x !== next.x || prev.z !== next.z || prev.fy !== next.fy) {
      log?.(`[nether] descent-lock @${Math.floor(site.x)},${Math.floor(site.z)} fy=${siteY}`);
    }
  }
  // iter21: from a 114..118 roof the shaft can drop ~50 levels — every
  // miss/approach budget scales off the drop's depth (min x3) so a deep
  // column gets the calls it needs instead of locking out at ~10 levels.
  const dropScale = Math.max(3, Math.ceil(Math.abs(Math.floor(p.y) - siteY) / 16));
  const colMissCap = 6 * dropScale;
  const approachCap = 6 * dropScale;

  // iter33 through-cavern descent: parked on the dome crust or a ledge
  // over the site's hollow hall, the feet-shaft's next dig is a blind
  // free drop — runs 071413/082502 fell to y=91-98 on exactly that break
  // and the probes had nothing left to verify. A face that still reaches
  // the deck window within 40m is the owned way down: the descent walks
  // to it before the free shaft gets to dig the crust out from under
  // the boots. Thick floor and live columns pass straight through.
  {
    const cw = await cavernWallStep(bot, mcData, mem, log, deadline);
    if (cw) return cw;
  }

  // iter22b: parked on top of the site through solid rock — the feet-shaft
  // needs no column geometry and beats every probe path, helix included.
  {
    const sr = await siteShaftStep(bot, mcData, state, log, deadline);
    if (sr) return sr;
  }

  // iter23: outside the shaft's 4m gate but still on the site's apron —
  // the void-pocket drift run 25 logged at distH 5-12. A 1-2 cell re-park
  // on proven rock re-seats the feet-shaft for the next call; a live
  // helix on its own XZ or a wall descent keeps the step.
  {
    const rr = await siteReparkStep(bot, mcData, state, log, deadline);
    if (rr) return rr;
  }

  let col = mem._descend || null;
  // A cached column means a descent is mid-flight — never re-probe rock
  // the stair is already inside (the dug half fails columnSolid anyway).
  // A site that moved >40m away drops the stale shaft for a fresh probe.
  if (col && distH({ x: col.x, z: col.z }, site) > 40) {
    mem._descend = null;
    col = null;
  }
  // A live wall descent owns the step exactly like a cached column — keep
  // stepping the face; the probe machinery stays out of its way. A null
  // return means deck level: the shared exit bore takes it from there.
  if (!col && mem._siteWall) {
    const wr = await pillarWallStepDown(bot, mcData, mem, log, deadline);
    if (wr) return wr;
    if (Math.floor((bot.entity?.position || p).y) <= siteY + 1) {
      return descendExitBore(bot, mcData, mem, log, deadline); // _siteWall stays: the gate must keep owning the bore
    }
    mem._siteWall = 0; // wall lost its site/position — fall back to probes
  }
  if (!col) {
    // _colBad is scoped to the site it failed on: the detector keeps
    // rewriting _fortressSite as the belt scans new brick, and a lockout
    // pinned to stale coordinates must not bar the fresh site's probe.
    if (mem._colBadAt && distH({ x: mem._colBadAt.x, z: mem._colBadAt.z }, site) > 32) {
      mem._colBad = false;
      mem._colBadAt = null;
      mem._colMiss = 0;
      mem._descendBore = 0;
      mem._siteWall = 0;
    }
    // iter32: the wall-walk earns a re-probe too — 24m of real travel off
    // the lockout point puts fresh rim rock under the probe's feet.
    if (mem._colBad && mem._colBadPos && distH(p, mem._colBadPos) >= 24) {
      mem._colBad = false;
      mem._colBadAt = null;
      mem._colBadPos = null;
      mem._colMiss = 0;
    }
    if (mem._colBad || (mem._colMiss || 0) >= colMissCap) {
      // iter32 run-39: colBad used to freeze the whole site gate on
      // "column none" — over the hollow hall every probe fails, and the
      // bot sat parked 46 above the deck for ~20min till SPLIT_5_TIMEOUT.
      // The sheer-face walk is still a live descent: keep stepping it —
      // _siteWall keeps the gate owning the drop, and a null return at
      // deck level hands the step to the exit bore.
      const wr = await pillarWallStepDown(bot, mcData, mem, log, deadline);
      if (wr) return wr;
      if (Math.floor((bot.entity?.position || p).y) <= siteY + 1) {
        return descendExitBore(bot, mcData, mem, log, deadline);
      }
      mem._colBad = true;
      mem._colBadAt = { x: Math.floor(site.x), z: Math.floor(site.z) };
      mem._colBadPos = { x: p.x, z: p.z };
      return travelDone(log, "roof column none");
    }
    // movedScan-style gate (movedScan itself is not exported): a failed
    // probe re-scans only after 16m of real travel — rescanning the same
    // rock finds the same nothing, at ~10k block reads a sweep.
    mem._scanAt = mem._scanAt || {};
    if ((mem._colMiss || 0) > 0) {
      const at = mem._scanAt.column;
      // iter22b: the mover can be a no-op in a void pocket — cap the waits
      // so a stranded pocket still re-probes instead of waiting forever.
      if (at && distH(p, at) < 16 && (mem._colWait || 0) < 8) {
        mem._colWait = (mem._colWait || 0) + 1;
        aimCardinal(mem, site.x - p.x, site.z - p.z);
        const mvW = await roofMover(bot, mcData, mem, log, deadline);
        if (mvW?.drop) return travelDone(log, "roof drop-arrest");
        return travelDone(log, `roof column wait #${mem._colMiss}`);
      }
      mem._colWait = 0;
    }
    mem._scanAt.column = { x: p.x, z: p.z };
    col = await findDescentColumn(bot, site);
    if (!col) {
      mem._colMiss = (mem._colMiss || 0) + 1;
      // run 20: a dry probe no longer means wait — walk the face down a
      // ledge a call. _siteWall re-arms the near-site gate below the
      // y-gate so the wall descent survives its own drop.
      const wr = await pillarWallStepDown(bot, mcData, mem, log, deadline);
      if (wr) return wr;
      if (Math.floor((bot.entity?.position || p).y) <= siteY + 1) {
        return descendExitBore(bot, mcData, mem, log, deadline);
      }
      if (mem._colMiss >= colMissCap) {
        mem._colBad = true;
        mem._colBadAt = { x: Math.floor(site.x), z: Math.floor(site.z) };
        mem._colBadPos = { x: p.x, z: p.z };
        return travelDone(log, "roof column none");
      }
      return travelDone(log, `roof column miss #${mem._colMiss}`);
    }
    mem._descend = col;
    mem._siteWall = 0; // a verified shaft supersedes the wall
  }

  const [A, B] = col.cells;
  const target = { x: col.x + 0.5, z: col.z + 0.5 };
  const inCell = (pp) =>
    Math.floor(pp.x) === A[0] && Math.floor(pp.z) === A[1]
      ? A
      : Math.floor(pp.x) === B[0] && Math.floor(pp.z) === B[1]
        ? B
        : null;

  // Approach: while still above deck level, bore/bridge to the column
  // mouth — a roof fortressTunnel advances ~20 cells a call, the bridge
  // covers the void mouths. Giving up clears the shaft so the next probe
  // can pick a closer column instead of re-fighting this one.
  let guard = 0;
  while (Math.floor(p.y) > siteY + 1 && distH(p, target) > 3.5 && Date.now() < deadline - 4000 && guard++ < approachCap) {
    if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
    aimCardinal(mem, target.x - p.x, target.z - p.z);
    const mvA = await roofMover(bot, mcData, mem, log, deadline);
    if (mvA?.drop) return travelDone(log, "roof drop-arrest");
    p = bot.entity?.position;
    if (!p) return travelDone(log, "roof descend lost");
    if ((mvA?.moved || 0) < 0.5) break;
  }
  if (Math.floor(p.y) > siteY + 1 && distH(p, target) > 3.5) {
    mem._descend = null;
    mem._colMiss = (mem._colMiss || 0) + 1;
    if ((mem._colMiss || 0) >= colMissCap) mem._colBad = true;
    return travelDone(log, "roof column approach");
  }

  // Descend: stand in one shaft cell at feet y, open the OTHER cell's head
  // (y) and feet (y-1), land on its untouched y-2 tread. The tread check
  // is the whole safety case — the column was verified solid, so an air
  // or hot tread means the map moved or the shaft ended; abort, don't
  // step. stands[] records the helix for the best-effort walk-back: every
  // other tread is eaten by the next level's head-dig, so some gotos will
  // refuse — partial climbs still seat the next probe better.
  const stands = [];
  const walkBack = async () => {
    for (let i = stands.length - 1; i >= 0; i--) {
      if (Date.now() > deadline - 1200) break;
      const s = stands[i];
      const pp = bot.entity?.position;
      if (!pp) break;
      if (Math.floor(pp.x) === s.x && Math.floor(pp.y) === s.y && Math.floor(pp.z) === s.z) continue;
      await safeGoto(bot, mcData, s.x, s.y, s.z, 1, deadline).catch(() => false);
    }
  };
  const abort = async (why) => {
    mem._descend = null;
    mem._colMiss = (mem._colMiss || 0) + 1;
    if ((mem._colMiss || 0) >= colMissCap) mem._colBad = true;
    await walkBack();
    return travelDone(log, `roof descend abort ${why}`);
  };

  while (Math.floor(p.y) > siteY + 1) {
    if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
    if (Date.now() > deadline - 3200) {
      // Deadline pause — mem._descend stays set and the next step resumes
      // this column where the stair left it. A 40+ level shaft is several
      // steps of work; walking back now would just burn the column.
      return travelDone(log, `roof descend y=${Math.floor(p.y)}`);
    }
    const y = Math.floor(p.y);
    const cur = inCell(p);
    let next = cur ? (cur === A ? B : A) : null;
    if (!next) {
      // Outside the shaft still — seat beside the nearer cell first so the
      // dig is at arm's reach and the safeGoto steps straight in.
      const cA = { x: A[0] + 0.5, z: A[1] + 0.5 };
      const cB = { x: B[0] + 0.5, z: B[1] + 0.5 };
      next = distH(p, cA) <= distH(p, cB) ? A : B;
      if (distH(p, { x: next[0] + 0.5, z: next[1] + 0.5 }) > 1.9) {
        await safeGoto(bot, mcData, next[0], y, next[1], 1, deadline, false).catch(() => false);
        p = bot.entity?.position;
        if (!p) return travelDone(log, "roof descend lost");
        continue;
      }
    }
    stands.push({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
    if (stands.length > 128) stands.splice(0, stands.length - 128);
    const [tx, tz] = next;
    const tread = blockAt(bot, tx, y - 2, tz);
    if (!standableFloor(tread) || hotKind(tread)) return abort(`tread:${tread?.name || "air"}`);
    // iter21: dropSafe's lava half under the landing — a freestanding
    // column hangs over void by design (its 1x2 is what's verified), so
    // only lava in the skirt aborts the step.
    if (skirtHot(bot, tx, y - 1, tz)) return abort("skirt");
    // Seep jacket on the pair about to open — plug or abort, never dig in.
    let plugged = true;
    for (const [ox, oy, oz] of BORE_FACES) {
      const fb = blockAt(bot, tx + ox, y - 1 + oy, tz + oz);
      if (!isLava(fb)) continue;
      // iter21: inside mass the plug spends netherrack, not the firm bag.
      plugged = (await placeIntoCell(bot, massItem(bot), tx + ox, y - 1 + oy, tz + oz)) && plugged;
      if (!plugged) break;
    }
    if (!plugged) return abort("seep");
    if (diggable(blockAt(bot, tx, y, tz)) && !(await digSolid(bot, mcData, tx, y, tz, deadline))) {
      return abort("head-dig");
    }
    if (diggable(blockAt(bot, tx, y - 1, tz)) && !(await digSolid(bot, mcData, tx, y - 1, tz, deadline))) {
      return abort("feet-dig");
    }
    const ok = await safeGoto(bot, mcData, tx, y - 1, tz, 1, deadline);
    p = bot.entity?.position;
    if (!ok || !p || Math.floor(p.x) !== tx || Math.floor(p.z) !== tz || Math.floor(p.y) !== y - 1) {
      return abort("step");
    }
  }

  // Exit: on the site level, hand the step to the shared deck-level
  // tail — the same brickward bore the wall fallback lands on.
  return descendExitBore(bot, mcData, mem, log, deadline);
}
