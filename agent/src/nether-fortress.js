// Safe nether travel and blaze camp. Fortresses sit around y=50..62; the
// lava ocean (the y=29 deaths) is never a path. Covers are cobbled_deepslate
// (ghast fireballs do not explode it), cobblestone if that is all we have,
// then the rest of NETHER_BRIDGE_BLOCKS — gravel and soul_sand never.
import { executeAction, findBlockingEntity, sneakStepTo, equipBestShield, cheapestAdequatePickFromItems, consumeFood } from "./actions.js";
import { fortressKind, spawnerEntityId, sitesLoad, armorPoints } from "./insurance.js";
import { installNetherHazardWatcher } from "./nether-safety.js";
import { activateShieldOnce, controlStepToCell, isEntityOnFire, isTouchingHot } from "./fire-utils.js";
import { Vec3 } from "vec3";

const AIR = /^(air|cave_air|void_air)$/;
const HOT = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const PREFERRED = /^(netherrack|basalt|blackstone)$/;
const SPAWNER = /^(spawner|blaze_spawner|mob_spawner)$/;
const NEVER_ATTACK = /^(zombified_piglin|strider|piglin)$/;
const STEP_MS = 22000;
// Fortress bridges/corridors live in the 64..74 band; y=42 stays the hard
// bridging floor and BAND_HI+2 the stair ceiling. A ledge pinned under the
// band (run 044623 sat dy=0 at y=48 for 4.2min) escapes UP, not along it.
const BAND_LO = 64;
const BAND_HI = 74;

// The roof-highway floor the sealed-shaft escape climbs for — ROOF_LO in
// nether-roof.js is 114; kept literal here so this module never imports
// its own consumer. The band is 114..118: the pole caps at the floor.
const SHAFT_TARGET = 114;

// Bridge/cover stock, in spend order — the blast-proof pair leads so covers
// stay ghast-safe, then whatever solid the nether hands us. Gravel and
// soul_sand are banned on purpose: gravel drops off a 1-wide deck and
// soul_sand crawls the walk. Run 0451 stalled at -13,48,36 in basalt deltas
// holding ONLY basalt x6 + gravel x8 — coverItem saw cobble-or-nothing and
// sneakBridge had literally nothing to place.
export const NETHER_BRIDGE_BLOCKS = [
  "cobbled_deepslate",
  "cobblestone",
  "netherrack",
  "basalt",
  "polished_basalt",
  "blackstone",
  "soul_soil",
  "nether_bricks",
  "deepslate",
];

// Blast-firm order for exposed decks: a ghast fireball pops netherrack and
// soul_soil but not these — run 061 bridge (23 blocks at y=61 over the lava
// sea) was netherrack and one knock was nearly the death. On an open bridge
// they lead; netherrack/soul_soil are spent only when the firm list is dry.
// A fullRoof column whose straight approach is a wide air/lava gap is not
// reachable from this side. Remember it briefly so the next scan picks a
// different loaded roof join instead of the same dead bearing.
function noteRoofBlocked(mem, x, z) {
  if (!mem) return;
  const now = Date.now();
  const list = Array.isArray(mem._roofBlocked) ? mem._roofBlocked : [];
  const keep = list.filter((b) => b && now < (b.until || 0) && Math.hypot((b.x ?? 0) - x, (b.z ?? 0) - z) > 8);
  keep.push({ x, z, until: now + 180000 });
  mem._roofBlocked = keep.slice(-8);
  mem._columnScan = null;
  mem._columnScanAt = null;
}

function roofColumnBlocked(mem, x, z) {
  const now = Date.now();
  return (mem?._roofBlocked || []).some((b) => b && now < (b.until || 0) && Math.hypot(b.x - x, b.z - z) <= 8);
}

// The opposite of a blocked roof approach. Run 102's fullRoof sat due
// north and the only open shelf ran due south; that bearing stays illegal
// after the retarget so the shelf cannot keep cashing relocateColumn done.
function noteAntiBearing(mem, dx, dz, tag) {
  if (!mem || (!dx && !dz)) return;
  const now = Date.now();
  const list = Array.isArray(mem._antiBearings) ? mem._antiBearings : [];
  const keep = list.filter((b) => b && now < (b.until || 0));
  keep.push({ dx: Math.sign(dx), dz: Math.sign(dz), until: now + 180000, tag: tag || null });
  mem._antiBearings = keep.slice(-8);
}

function bearingAwayBanned(mem, dx, dz) {
  const now = Date.now();
  return (mem?._antiBearings || []).some((b) => b && now < (b.until || 0) && dx * b.dx + dz * b.dz > 0.5);
}

// Two fullRoof approaches that fail from the same spot through one gap are
// the whole half-plane, not two 8m circles (run 111 enumerated -54,-30
// through -84,-12 for minutes). The ban is the direction past the lip.
const ROOF_SECTOR_MS = 4 * 60 * 1000;

function noteRoofGapFail(mem, ox, oz, tx, tz) {
  if (!mem || !Number.isFinite(ox) || !Number.isFinite(tx)) return null;
  const now = Date.now();
  const keep = (Array.isArray(mem._roofGapFails) ? mem._roofGapFails : []).filter((g) => g && now - g.t < ROOF_SECTOR_MS);
  const key = `${tx},${tz}`;
  if (!keep.some((g) => g.key === key && Math.hypot(g.ox - ox, g.oz - oz) <= 16)) {
    keep.push({ ox, oz, tx, tz, key, t: now });
  }
  mem._roofGapFails = keep.slice(-24);
  const near = keep.filter((g) => Math.hypot(g.ox - ox, g.oz - oz) <= 16);
  let minX = ox;
  let maxX = ox;
  let minZ = oz;
  let maxZ = oz;
  for (const g of near) {
    if (g.ox < minX) minX = g.ox;
    if (g.ox > maxX) maxX = g.ox;
    if (g.oz < minZ) minZ = g.oz;
    if (g.oz > maxZ) maxZ = g.oz;
  }
  if (Math.max(maxX - minX, maxZ - minZ) > 16) return null;
  const vx = tx - ox;
  const vz = tz - oz;
  const vl = Math.hypot(vx, vz) || 1;
  const ux = vx / vl;
  const uz = vz / vl;
  const same = near.filter((g) => {
    const dx = g.tx - g.ox;
    const dz = g.tz - g.oz;
    const dl = Math.hypot(dx, dz) || 1;
    return (dx / dl) * ux + (dz / dl) * uz > 0.15;
  });
  const distinct = new Set(same.map((g) => g.key));
  if (distinct.size < 2) return null;
  let ax = 0;
  let az = 0;
  for (const g of same) {
    const dx = g.tx - g.ox;
    const dz = g.tz - g.oz;
    const dl = Math.hypot(dx, dz) || 1;
    ax += dx / dl;
    az += dz / dl;
  }
  const al = Math.hypot(ax, az) || 1;
  return installRoofSector(mem, ox, oz, ax / al, az / al);
}

function installRoofSector(mem, ox, oz, dx, dz) {
  const now = Date.now();
  const list = (Array.isArray(mem._roofSectors) ? mem._roofSectors : []).filter((s) => s && now < (s.until || 0));
  const dup = list.find((s) => Math.hypot(s.ox - ox, s.oz - oz) <= 16 && s.dx * dx + s.dz * dz > 0.5);
  mem._columnScan = null;
  mem._columnScanAt = null;
  if (dup) {
    dup.until = now + ROOF_SECTOR_MS;
    dup.dx = dx;
    dup.dz = dz;
    dup.ox = ox;
    dup.oz = oz;
    mem._roofSectors = list.slice(-6);
    return { ox: dup.ox, oz: dup.oz, dx: dup.dx, dz: dup.dz, until: dup.until, fresh: false };
  }
  const sector = { ox, oz, dx, dz, until: now + ROOF_SECTOR_MS };
  list.push(sector);
  mem._roofSectors = list.slice(-6);
  return { ...sector, fresh: true };
}

function roofSectorBlocked(mem, x, z) {
  const now = Date.now();
  for (const s of mem?._roofSectors || []) {
    if (!s || now >= (s.until || 0)) continue;
    const vx = x - s.ox;
    const vz = z - s.oz;
    const d = Math.hypot(vx, vz);
    if (d < 12) continue;
    if ((vx * s.dx + vz * s.dz) / d > 0.2) return true;
  }
  return false;
}

// A floored fullRoof on the open side of a sector beats a floorless one.
// The sector filter already dropped everything behind the same gap.
function pickOpenFullRoof(mem, scan) {
  const cols = (scan?.cols || []).filter(
    (c) =>
      c &&
      c.fullRoof &&
      c.roofViable &&
      c.d >= 10 &&
      c.maxRunEnd >= 104 &&
      !roofColumnBlocked(mem, c.x, c.z) &&
      !roofSectorBlocked(mem, c.x, c.z) &&
      !scanClimbFailed(mem, c.x, c.z)
  );
  cols.sort((a, b) => {
    const fa = a.floor >= 5 ? 1 : 0;
    const fb = b.floor >= 5 ? 1 : 0;
    if (fa !== fb) return fb - fa;
    return b.score - a.score;
  });
  return cols[0] || null;
}

function openFloorHeading(bot, q0, sector) {
  const ty = Math.floor(q0.y);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  let best = null;
  for (const [dx, dz] of dirs) {
    if (sector && dx * sector.dx + dz * sector.dz > 0.2) continue;
    const cx = Math.floor(q0.x) + dx;
    const cz = Math.floor(q0.z) + dz;
    const floor = blockAt(bot, cx, ty - 1, cz);
    const feet = blockAt(bot, cx, ty, cz);
    const head = blockAt(bot, cx, ty + 1, cz);
    if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
    const away = sector ? -(dx * sector.dx + dz * sector.dz) : dx;
    if (!best || away > best.away) best = { dx, dz, away };
  }
  if (best) return { dx: best.dx, dz: best.dz };
  if (sector && Math.abs(sector.dx) >= Math.abs(sector.dz)) return { dx: -Math.sign(sector.dx) || 1, dz: 0 };
  if (sector) return { dx: 0, dz: -Math.sign(sector.dz) || 1 };
  return { dx: 1, dz: 0 };
}

// Drop the chase and the away-bearings that belonged to a column we just
// gave up. Untagged bearings stay: those are the live away-guard while a
// reachable fullRoof is still the pursuit (iter83).
function dropTargetHold(mem, target) {
  if (!mem || !target || !Number.isFinite(target.x)) return;
  const key = `${target.x},${target.z}`;
  if (mem._targetChase && mem._targetChase.key === key) mem._targetChase = null;
  if (!Array.isArray(mem._antiBearings)) return;
  const now = Date.now();
  mem._antiBearings = mem._antiBearings.filter((b) => b && now < (b.until || 0) && b.tag !== key);
}

function dropSectorHolds(mem, blocked) {
  if (!mem) return;
  const key = blocked && Number.isFinite(blocked.x) ? `${blocked.x},${blocked.z}` : null;
  if (mem._targetChase) {
    const [cx, cz] = String(mem._targetChase.key || "").split(",").map(Number);
    const chaseIn = Number.isFinite(cx) && roofSectorBlocked(mem, cx, cz);
    if ((key && mem._targetChase.key === key) || chaseIn) mem._targetChase = null;
  }
  if (!Array.isArray(mem._antiBearings)) return;
  const now = Date.now();
  mem._antiBearings = mem._antiBearings.filter((b) => {
    if (!b || now >= (b.until || 0)) return false;
    if (!b.tag) return true;
    if (key && b.tag === key) return false;
    const [tx, tz] = b.tag.split(",").map(Number);
    return !(Number.isFinite(tx) && roofSectorBlocked(mem, tx, tz));
  });
}

// True when the straight line toward a column is air/lava for the first
// 12m. A one-cell notch still has a floored sample and is a normal detour.
function roofApproachOpen(bot, q0, target) {
  if (!q0 || !target) return false;
  const dx = target.x + 0.5 - q0.x;
  const dz = target.z + 0.5 - q0.z;
  const len = Math.hypot(dx, dz) || 1;
  if (len < 8) return false;
  const ux = dx / len;
  const uz = dz / len;
  const ty = Math.floor(q0.y);
  let floored = 0;
  let sampled = 0;
  for (const dist of [2, 4, 8, 12]) {
    if (dist >= len - 2) break;
    sampled++;
    const cx = Math.floor(q0.x + ux * dist);
    const cz = Math.floor(q0.z + uz * dist);
    for (const dy of [0, -1, -2, 1]) {
      const floor = blockAt(bot, cx, ty + dy - 1, cz);
      const feet = blockAt(bot, cx, ty + dy, cz);
      const head = blockAt(bot, cx, ty + dy + 1, cz);
      if (standableFloor(floor) && !hotKind(floor) && !hotKind(feet) && !hotKind(head)) {
        floored++;
        break;
      }
    }
  }
  return sampled >= 2 && floored === 0;
}

// Runtime terrain scan — no seed coordinates. Columns are sampled on a
// sparse XZ lattice over the chunks the client already has loaded. The
// score rewards solid mass/continuity in the y=45..112 climb window and
// heavily penalizes lava; a second low-band scan estimates whether the
// bot can approach that column along the y=40..55 floor.
function runtimeColumnScan(bot, mem, radius = 56, lattice = 6) {
  const p = bot?.entity?.position;
  if (!p) return { cols: [], best: null, explore: null };
  const bx = Math.floor(p.x);
  const bz = Math.floor(p.z);
  const at = mem._columnScanAt;
  if (mem._columnScan && at && Math.hypot(bx - at.x, bz - at.z) < 12 && Date.now() - (at.ts || 0) < 7000) {
    return mem._columnScan;
  }
  const cols = [];
  const lx0 = Math.floor((bx - radius) / lattice) * lattice;
  const lz0 = Math.floor((bz - radius) / lattice) * lattice;
  for (let cx = lx0; cx <= bx + radius; cx += lattice) {
    for (let cz = lz0; cz <= bz + radius; cz += lattice) {
      if (Math.hypot(cx - bx, cz - bz) > radius) continue;
      let solid = 0;
      let run = 0;
      let bestRun = 0;
      let maxRunEnd = 0;
      let hot = 0;
      let lastSolidY = null;
      let gapped = false;
      for (let y = 45; y <= 112; y += 2) {
        const b = blockAt(bot, cx, y, cz);
        if (hotKind(b)) {
          hot++;
          run = 0;
        } else if (standableFloor(b)) {
          // A hole inside the run is not a roof join. A wall whose base
          // sits above the y=40 floor band is still one run — the missing
          // floor is not a gap.
          if (lastSolidY != null && y - lastSolidY >= 20) gapped = true;
          lastSolidY = y;
          solid++;
          run++;
          if (run > bestRun) {
            bestRun = run;
            maxRunEnd = y;
          }
        } else {
          run = 0;
        }
      }
      let floor = 0;
      let floorHot = 0;
      const fy0 = Math.max(40, Math.min(55, Math.floor(p.y) - 8));
      for (let y = fy0; y <= fy0 + 15; y++) {
        const f = blockAt(bot, cx, y, cz);
        if (hotKind(f)) floorHot++;
        else if (standableFloor(f)) floor++;
      }
      const d = Math.hypot(cx - p.x, cz - p.z);
      const trapPenalty = inTrapZone(mem, cx, cz) ? 200 : 0;
      // Saturated netherrack masses all hit the same solid/run ceiling; the
      // old 0.08/m distance penalty effectively chose lattice order, sending
      // the bot 50-90m past an adequate closer column. Cap quality and make
      // distance decisive once the column is climbable at all.
      // A climb target is not merely a thick lower shelf: it must carry real
      // contiguous mass into the upper crust. Run-95's 12,-18 column scored
      // solid/run=14 only because basalt continued to y=71, then opened into
      // 36 blocks of void. Anything ending below y=80 is exploration bait,
      // not a roof column.
      const needFloor = p.y < 60;
      // A run that actually ends at the nether ceiling is a roof join.
      // maxRunEnd is the top of the longest unbroken sample run, so a
      // y=80 blob with a void and a separate cap does not qualify.
      const fullRoof = hot === 0 && maxRunEnd >= 104;
      // The y=40..55 floor count is for stubs. A continuous fullRoof whose
      // mass starts above that band (run 105: wall base y≈65, floor=0)
      // was dropped from the pool and the bot marched past it. A gapped
      // cap still needs the floor, and a one-sample crust still fails
      // solid/run.
      const floorOk = !needFloor || floor >= 5 || (fullRoof && !gapped);
      const adequate = solid >= 10 && bestRun >= 6 && floorOk && maxRunEnd >= 80;
      const quality =
        Math.min(solid, 18) * 1.5 +
        Math.min(bestRun, 8) * 4 +
        Math.min(floor, 10) * 1.5 +
        (adequate ? 30 : 0);
      const score = quality - d * (adequate ? 1.35 : 0.55) - hot * 8 - floorHot * 10 - trapPenalty;
      if ((solid >= 8 || bestRun >= 3) && hot === 0 && !scanClimbFailed(mem, cx, cz)) {
        cols.push({ x: cx, z: cz, d, solid, run: bestRun, floor, score, maxRunEnd, fullRoof, roofViable: adequate });
      }
    }
  }
  cols.sort((a, b) => b.score - a.score);
  // Quality is capped, so a nearer y=80 stub used to outscore a real roof
  // join 30m farther. When a fullRoof column is loaded, it wins unless the
  // stub is more than 30m closer (iter75's distant saturated mass stays
  // the nearer adequate column).
  const pool = cols.filter(
    (c) => c.roofViable && c.d >= 10 && !roofColumnBlocked(mem, c.x, c.z) && !roofSectorBlocked(mem, c.x, c.z)
  );
  const fulls = pool.filter((c) => c.fullRoof);
  const stubs = pool.filter((c) => !c.fullRoof);
  let best = pool[0] || null;
  if (fulls.length) {
    const topFull = fulls[0];
    const topStub = stubs[0] || null;
    if (!topStub || topFull.d - topStub.d <= 30) best = topFull;
  }
  // Floor exploration: when no climb mass is loaded yet, prefer the cardinal
  // whose y=40..55 samples have the most walkable support/open cavity. This
  // moves the scan frontier into fresh chunks instead of re-pilling the void.
  const rays = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    let support = 0;
    let open = 0;
    let hot = 0;
    for (let dscan = 4; dscan <= 28; dscan += 4) {
      for (const dy of [-1, 0, 1]) {
        const x = Math.floor(p.x) + dx * dscan;
        const y = Math.floor(p.y) + dy;
        const z = Math.floor(p.z) + dz * dscan;
        const fl = blockAt(bot, x, y - 1, z);
        const fe = blockAt(bot, x, y, z);
        const he = blockAt(bot, x, y + 1, z);
        if (hotKind(fl) || hotKind(fe) || hotKind(he)) hot++;
        if (standableFloor(fl)) support++;
        if (isAir(fe) && isAir(he)) open++;
        const trail = Array.isArray(mem._safeTrail) ? mem._safeTrail.slice(-48) : [];
        if (trail.some((c) => Math.hypot((c.x ?? 9999) - x, (c.z ?? 9999) - z) < 5)) support -= 2;
      }
    }
    rays.push({ dx, dz, score: support * 2 + open - hot * 8 });
  }
  rays.sort((a, b) => b.score - a.score);
  const explore = rays[0] && rays[0].score > 0 ? { axis: rays[0].dx ? "x" : "z", sign: rays[0].dx || rays[0].dz, score: rays[0].score } : null;
  const out = { cols, best, explore, scannedAt: { x: bx, z: bz } };
  mem._columnScanAt = { x: bx, z: bz, ts: Date.now() };
  mem._columnScan = out;
  return out;
}

// Scan Before Climb: a local column is worth climbing only when the rock
// overhead has real mass/continuity. Empty air is easy to pillar through —
// and exactly the void trap this gate exists to reject.
function localClimbColumn(bot, x, y, z) {
  let solid = 0;
  let bestRun = 0;
  let hot = 0;
  let roofGap = false;
  let leadingHole = false;
  // Through the ceiling band. A basalt blob at y=62..81 with air until
  // the real roof at y=108 used to read as a good wall: the samples saw
  // the blob and never required the run to stay continuous across it.
  const yTop = 116;
  for (let ox = -3; ox <= 3; ox++) {
    for (let oz = -3; oz <= 3; oz++) {
      if (ox * ox + oz * oz > 10) continue;
      let run = 0;
      let lastSolidY = null;
      let broke = false;
      let opened = false;
      for (let yy = y + 4; yy <= yTop; yy += 3) {
        const b = blockAt(bot, x + ox, yy, z + oz);
        if (hotKind(b)) {
          hot++;
          run = 0;
        } else if (standableFloor(b)) {
          // Air under a distant roof is the same hole as a gap between two
          // blobs. Run 104 stood on the y=42 shelf, samples started at y=45,
          // and the crust at y=111 counted as a continuous good climb.
          if (!opened && yy - (y + 4) >= 20) leadingHole = true;
          if (lastSolidY != null && yy - lastSolidY >= 20) broke = true;
          lastSolidY = yy;
          opened = true;
          solid++;
          run++;
          if (run > bestRun) bestRun = run;
        } else run = 0;
      }
      if (broke) roofGap = true;
    }
  }
  return {
    solid,
    run: bestRun,
    hot,
    roofGap,
    leadingHole,
    good: solid >= 8 && bestRun >= 2 && hot === 0 && !roofGap && !leadingHole,
  };
}

function cachedLocalClimbScan(bot, mem) {
  const p = bot?.entity?.position;
  if (!p) return { good: true };
  const lx = Math.floor(p.x);
  const ly = Math.floor(p.y);
  const lz = Math.floor(p.z);
  return mem._climbScan && mem._climbScan.x === lx && mem._climbScan.z === lz && Date.now() - (mem._climbScan.ts || 0) < 5000
    ? mem._climbScan
    : (mem._climbScan = { ...localClimbColumn(bot, lx, ly, lz), ts: Date.now(), x: lx, z: lz });
}

// iter56 run-78: the beam bias walks the bot horizontally from step 1 —
// straight back through the spawn portal (death in the overworld at
// t+1:46). Scan the portal mouth once per phase (8m box around the first
// horizon position, y+-4) and ban those columns from every horizontal
// mover: relocation traverse, deck legs, bores.
function scanPortalBan(bot, mem) {
  if (mem._portalBan) return mem._portalBan;
  const ban = new Set();
  const core = new Set();
  mem._portalBan = ban;
  mem._portalCore = core;
  const p = bot?.entity?.position;
  if (!p) return ban;
  const bx = Math.floor(p.x);
  const by = Math.floor(p.y);
  const bz = Math.floor(p.z);
  for (let dx = -8; dx <= 8; dx++) {
    for (let dz = -8; dz <= 8; dz++) {
      for (let dy = -4; dy <= 4; dy++) {
        const b = blockAt(bot, bx + dx, by + dy, bz + dz);
        if (b && b.name === "nether_portal") {
          // The exact portal XZ is sacred forever. The one-cell mouth apron
          // is directional: it stops re-entry, never the first exit step.
          const px = bx + dx;
          const pz = bz + dz;
          core.add(`${px},${pz}`);
          for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
            ban.add(`${px + ox},${pz + oz}`);
          }
        }
      }
    }
  }
  if (core.size) {
    let sx = 0;
    let sz = 0;
    for (const key of core) {
      const [x, z] = key.split(",").map(Number);
      sx += x + 0.5;
      sz += z + 0.5;
    }
    mem._portalCenter = { x: sx / core.size, z: sz / core.size };
  }
  return ban;
}
function portalBanned(mem, x, z, from = null) {
  const key = `${Math.floor(x)},${Math.floor(z)}`;
  const core = mem?._portalCore;
  // The portal block itself is always banned — walking into it is re-entry.
  if (core && core.has(key)) return true;
  const ban = mem?._portalBan;
  if (!ban || !ban.size || !ban.has(key)) return false;
  // Mouth-neighbor ban is a re-entry guard, not a trap on the spawn cell.
  // A candidate whose center increases horizontal distance from the portal
  // center is an exit step and must remain legal even inside the apron.
  const c = mem?._portalCenter;
  if (from && c) {
    const d0 = Math.hypot(from.x - c.x, from.z - c.z);
    const d1 = Math.hypot(Math.floor(x) + 0.5 - c.x, Math.floor(z) + 0.5 - c.z);
    if (d1 > d0 + 0.05) return false;
  }
  return true;
}
const BLAST_FIRM = [
  "cobbled_deepslate",
  "cobblestone",
  "blackstone",
  "basalt",
  "polished_basalt",
  "nether_bricks",
];

// The 1x2 column's lava jacket: the 4 lateral faces at feet level, the
// same 4 at head level, and the cell over the head — every face a seep
// could cross once a dig opens the column. Shared by fortressTunnel's
// pre-dig scan, sneakBridge's roof fin-cut, and stairUp's tread digs.
const BORE_FACES = [
  [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
  [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
  [0, 2, 0],
];

// Bridge material pick. open=false (a deck with mass beside the axis, or
// anything inside rock) takes the NETHER_BRIDGE_BLOCKS order — any solid
// does. open=true walks BLAST_FIRM first and falls back to the full list
// only when every blast-firm stack counts zero.
function pickBridgeItem(bot, open) {
  const items = invItems(bot);
  const from = (names) => {
    for (const n of names || []) {
      const it = items.find((i) => i && i.name === n && (i.count || 0) > 0);
      if (it) return it;
    }
    return null;
  };
  if (open) {
    const firm = from(BLAST_FIRM);
    if (firm) return firm;
  }
  return from(Array.isArray(NETHER_BRIDGE_BLOCKS) ? NETHER_BRIDGE_BLOCKS : ["cobbled_deepslate", "cobblestone", "netherrack"]);
}

const FORTRESS_LIST = new Set([
  "nether_bricks",
  "nether_brick_fence",
  "nether_brick_stairs",
  "nether_brick_wall",
  "nether_brick_slab",
]);

export function fortressBlockName(name) {
  const n = String(name || "");
  if (FORTRESS_LIST.has(n)) return true;
  return fortressKind(n) === "fortress";
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function memOf(state) {
  return state && typeof state === "object" ? state : {};
}

// Natural diggable rock within r (horizontal) of a cell, |dy|<=dyMax — the
// bot's own recorded deck cells (passed via `skip`) are not "rock". pref
// narrows the match to PREFERRED rock (netherrack/basalt/blackstone).
function diggableNear(bot, x, y, z, r, dyMax, skip, pref) {
  const r2 = r * r;
  const rr = Math.ceil(r);
  for (let dy = -dyMax; dy <= dyMax; dy++) {
    for (let dx = -rr; dx <= rr; dx++) {
      for (let dz = -rr; dz <= rr; dz++) {
        if (dx * dx + dz * dz > r2) continue;
        if (skip && skip.has(`${x + dx},${y + dy},${z + dz}`)) continue;
        const b = blockAt(bot, x + dx, y + dy, z + dz);
        if (b && diggable(b) && (!pref || PREFERRED.test(b.name || ""))) return true;
      }
    }
  }
  return false;
}

function dist3(a, b) {
  if (!a || !b) return Infinity;
  const dx = (a.x || 0) - (b.x || 0);
  const dy = (a.y || 0) - (b.y || 0);
  const dz = (a.z || 0) - (b.z || 0);
  return Math.hypot(dx, dy, dz);
}

function distH(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot((a.x || 0) - (b.x || 0), (a.z || 0) - (b.z || 0));
}

// Once any verified fortress block/cage is in memory nearby, the run is no
// longer blind roof exploration: relocation and bypasses stay on fortress
// working levels. 64m is the same structural reach the legacy cage scan
// already uses — outside it the roof may still be transport, inside it the
// known site/spawner owns the route.
const FORTRESS_MEMORY_NEAR_H = 64;
const FORTRESS_WORK_HIGH = 18;

function fortressMemoryAnchor(mem, pos = null, maxH = Infinity) {
  if (!mem || typeof mem !== "object") return null;
  const out = [];
  const seen = new Set();
  const push = (cand, source) => {
    const point = cand && Number.isFinite(cand.x) ? cand : cand?.position;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) return;
    const x = Math.floor(point.x);
    const y = Math.floor(point.y);
    const z = Math.floor(point.z);
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ x, y, z, source });
  };
  push(mem._fortressSite, "site");
  push(mem._scSpawner, "spawner");
  push(mem._split5Spawner, "split5-spawner");
  push(mem.fortressContact, "contact");
  if (mem._split5SpawnerKnown && typeof mem._split5SpawnerKnown === "object") {
    for (const cand of Object.values(mem._split5SpawnerKnown)) push(cand, "known-spawner");
  }
  if (!out.length) return null;
  if (pos) {
    for (const c of out) c.dH = Math.hypot(c.x + 0.5 - pos.x, c.z + 0.5 - pos.z);
    const near = out.filter((c) => c.dH <= maxH).sort((a, b) => a.dH - b.dH);
    return near[0] || null;
  }
  return out[0];
}

function fortressWorkCeiling(mem, pos = null, maxH = FORTRESS_MEMORY_NEAR_H) {
  const anchor = fortressMemoryAnchor(mem, pos, maxH);
  return anchor ? Math.floor(anchor.y) + FORTRESS_WORK_HIGH : null;
}

// Nearest remembered, not-currently-demoted blaze cage on the active
// fortress course. `_blazeSpawnerApproach` is the short-lived ownership
// beacon; `_split5Spawner`/`_scSpawner` are the validated structural memory
// that must survive one scan miss. Used only to yield fallback owners — the
// cage approach itself still uses fortressApproach's lava/void vetoes.
function noteBlazeSpawnerTarget(bot, point) {
  if (!bot || !point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) return null;
  const x = Math.floor(point.x);
  const y = Number.isFinite(point.y) ? Math.floor(point.y) : Math.floor(bot.entity?.position?.y ?? 0);
  const z = Math.floor(point.z);
  const key = `${x},${y},${z}`;
  let box = bot._blazeSpawnerTargetKeys;
  if (!box || typeof box !== "object") {
    box = Object.create(null);
    try { bot._blazeSpawnerTargetKeys = box; } catch { return null; }
  }
  box[key] = Date.now();
  const keys = Object.keys(box);
  if (keys.length > 32) {
    const ordered = keys.sort((a, b) => (box[a] || 0) - (box[b] || 0));
    for (const old of ordered.slice(0, keys.length - 32)) delete box[old];
  }
  return key;
}

function activeBlazeSpawnerGoal(bot, mem, maxH = 96, opts = null) {
  const me = bot?.entity?.position;
  if (!me || !mem || typeof mem !== "object") return null;
  const now = Date.now();
  const includeDemoted = opts?.includeDemoted === true;
  const out = [];
  const seen = new Set();
  const push = (cand, source, freshMs = 0) => {
    const point = cand?.position || cand;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) return;
    if (freshMs && now - (cand?.at || 0) > freshMs) return;
    const x = Math.floor(point.x);
    const y = Number.isFinite(point.y) ? Math.floor(point.y) : Math.floor(me.y);
    const z = Math.floor(point.z);
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return;
    seen.add(key);
    const c = { x, y, z, source, at: cand?.at || 0 };
    noteBlazeSpawnerTarget(bot, c);
    const demoted = approachTargetDemoted(bot, c);
    if (demoted && !includeDemoted) return;
    if (demoted) c.demoted = true;
    c.dH = Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z);
    if (c.dH <= maxH) out.push(c);
  };
  push(mem._blazeSpawnerApproach, "approach", 45000);
  push(mem._split5Spawner, "split5-spawner");
  push(mem._scSpawner, "spawner");
  if (mem._split5SpawnerKnown && typeof mem._split5SpawnerKnown === "object") {
    for (const cand of Object.values(mem._split5SpawnerKnown)) push(cand, "known-spawner");
  }
  out.sort((a, b) => a.dH - b.dH);
  return out[0] || null;
}

// Once contact/a validated cage exists nearby, horizon relocation is a
// fallback exploration mover on the wrong owner. It must never pull the
// fortress approach sideways or cash its height into a lower corridor.
function fortressCourseOwnsHorizon(bot, mem, pos) {
  if (!mem || !pos) return false;
  const goal = activeBlazeSpawnerGoal(bot, mem, 96, { includeDemoted: true });
  if (goal) {
    // iter198: an overhead demoted cage sitting >8 above the bot does not own
    // the horizon — from the lower floor that cage is the dead end the hold
    // would freeze on. A non-demoted or same-level (|dy|<=4) cage keeps the
    // original ownership byte-for-byte.
    const meY = Number(bot?.entity?.position?.y ?? pos.y);
    const dy = Number(goal.y) - meY;
    const horizontal = Number.isFinite(goal.dH)
      ? Number(goal.dH)
      : Math.hypot(Number(goal.x) + 0.5 - Number(bot?.entity?.position?.x ?? pos.x), Number(goal.z) + 0.5 - Number(bot?.entity?.position?.z ?? pos.z));
    const goalDemoted = (g) =>
      g?.demoted === true ||
      (Number(bot?._lastSpawnerDemote?.until || 0) > Date.now() &&
        Math.hypot(Number(bot?._lastSpawnerDemote?.x) - g.x, Number(bot?._lastSpawnerDemote?.z) - g.z) <= 3) ||
      (Number(mem._split5SpawnerDemoted?.until || 0) > Date.now() &&
        Math.hypot(Number(mem._split5SpawnerDemoted?.x) - g.x, Number(mem._split5SpawnerDemoted?.z) - g.z) <= 3);
    const demoted = goalDemoted(goal);
    const outsideTactical = horizontal > 28 || (Number.isFinite(dy) && Math.abs(dy) > 4);
    if (demoted && outsideTactical) {
      const replacement = activeBlazeSpawnerGoal(bot, mem, 96, { includeDemoted: false });
      const sameGoal = !!(replacement && replacement.y === goal.y && Math.hypot(Number(replacement.x) - goal.x, Number(replacement.z) - goal.z) <= 3);
      if (!replacement || sameGoal || goalDemoted(replacement)) return false;
    }
    const now = Date.now();
    const hurtAt = Number(bot?._lastHurtAt || 0);
    const hurtTrailFresh = Array.isArray(bot?._hurtTrail) && bot._hurtTrail.some((t) => Number.isFinite(Number(t)) && now - Number(t) < 4000);
    const freshHurt = (hurtAt > 0 && now - hurtAt < 4000) || hurtTrailFresh;
    let feetFire = false;
    try {
      const bp = bot?.entity?.position || pos;
      const fx = Math.floor(bp.x);
      const fy = Math.floor(bp.y);
      const fz = Math.floor(bp.z);
      feetFire = [0, -1, 1].some((oy) => /^(fire|soul_fire)$/.test(blockAt(bot, fx, fy + oy, fz)?.name || ""));
    } catch {
      feetFire = false;
    }
    const burning = entityOnFire(bot) || isEntityOnFire(bot) || isTouchingHot(bot) || feetFire;
    const release = mem._fortressCourseHoldReleased;
    const sameCellRelease = !!(
      release &&
      Number(release.n || 0) >= 2 &&
      now - Number(release.at || 0) < 90000 &&
      Math.floor(pos.x) === Number(release.x) &&
      Math.floor(pos.z) === Number(release.z)
    );
    if (freshHurt || burning || sameCellRelease) return false;
    return true;
  }
  const anchor = fortressMemoryAnchor(mem, pos, FORTRESS_MEMORY_NEAR_H);
  return !!(anchor && (mem.fortressContact || anchor.source !== "contact"));
}

// A verified in-range fortress drop owns the step. Spent-column and the
// fight-near bail must not replace it (run 110: the shaft reached y=84,
// then a committed descent and a lava-hold froze 17m above the bricks).
// A bare _descentLock without the roof shaft is the phase clamp (the
// blacklist test sits on one at y=64) — it does not own the horizon.
function fortressDescentOwns(mem, pos) {
  if (!mem || !pos) return false;
  if (mem._descend || mem._siteWall) return true;
  if (!mem._roofMode) return false;
  if (mem._descentLock) {
    const fy = Number(mem._descentLock.fy);
    if (Number.isFinite(fy) && pos.y > fy + 6) return true;
  }
  const site = mem._fortressSite;
  if (!site || !Number.isFinite(site.x)) return false;
  const fy = Number(site.y);
  if (!Number.isFinite(fy)) return false;
  return distH(pos, site) <= 24 && pos.y > fy + 6;
}

// findBlocks is a SYNC full-sphere walk — a 64m scan is ~2M cells and a
// 112m scan ~11M, so a per-step cadence pins the core for minutes (run
// 1218: 96% CPU, GC thrash, steps looked frozen). movedScan gates a wide
// scan on real travel: first call, or >= `move` meters since the last
// scan point for `key`.
function movedScan(bot, mem, key, move = 24) {
  const p = bot?.entity?.position;
  if (!p) return true;
  mem._scanAt = mem._scanAt || {};
  const at = mem._scanAt[key];
  if (!at || Math.hypot(p.x - at.x, p.z - at.z) >= move) {
    mem._scanAt[key] = { x: p.x, z: p.z };
    return true;
  }
  return false;
}

function blockAt(bot, x, y, z) {
  if (typeof bot?.blockAt !== "function") return null;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  try {
    return bot.blockAt(new Vec3(ix, iy, iz));
  } catch {
    return null;
  }
}

function isAir(block) {
  return !block || AIR.test(block.name || "");
}

function hotKind(block) {
  const n = block?.name || "";
  if (n === "water" || n === "flowing_water") return "water";
  if (HOT.test(n)) return "lava";
  return null;
}

function lavaFluid(block) {
  return /^(lava|flowing_lava)$/.test(block?.name || "");
}

// Floor a step may occupy: full cube, not lava/fire/magma/air.
function standableFloor(block) {
  if (!block) return false;
  if (block.boundingBox !== "block") return false;
  const n = block.name || "";
  if (!n || AIR.test(n) || HOT.test(n) || n === "water" || n === "flowing_water") return false;
  return true;
}

// True when standing at this feet-cell means a lava lake or a fall into one.
function lavaGoal(bot, x, y, z) {
  const feet = blockAt(bot, x, y, z);
  const below = blockAt(bot, x, y - 1, z);
  if (feet?.name === "lava" || feet?.name === "flowing_lava") return true;
  if (below?.name === "lava" || below?.name === "flowing_lava") return true;
  if (standableFloor(below)) return false;
  for (let dy = 2; dy <= 4; dy++) {
    const b = blockAt(bot, x, y - dy, z);
    if (b?.name === "lava" || b?.name === "flowing_lava") return true;
    if (standableFloor(b)) return false;
  }
  return false;
}

// "lava" / "water" / "void" when the next cell must not be entered.
// A solid netherrack crust over lava is lava — digging it opens the sea.
function cellHazard(bot, x, y, z) {
  const feet = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  const below = blockAt(bot, x, y - 1, z);
  const tagged = hotKind(feet) || hotKind(head) || hotKind(below);
  if (tagged) return tagged;
  if (standableFloor(below)) return null;
  for (let dy = 2; dy <= 4; dy++) {
    const b = blockAt(bot, x, y - dy, z);
    const k = hotKind(b);
    if (k) return k;
    if (standableFloor(b)) return dy - 1 > 3 ? "void" : null;
  }
  return "void";
}

// run 101157: a step down is a one-way commit — the run died dropping off
// a shelf into lava@87. Before moving INTO the feet cell (x,y,z) scan the
// 3x3 skirt under it four deep: lava/fire anywhere in the volume, or a
// column that stays open more than 2 cells (a real void fall), vetoes.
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

// Click a solid neighbor's face so a bridge cube lands inside (px,py,pz) —
// executeAction's place refuses occupied cells, and a lava pocket is never
// air. plugSeep and the pocket guard both spend through this. Returns true
// once the target cell holds a non-hot solid.
async function placeIntoCellDetailed(bot, item, px, py, pz) {
  if (!item || typeof bot.placeBlock !== "function") return { ok: false, reason: !item ? "no-item" : "blocked" };
  const end = approachPlaceBudgetEnd(2200);
  const eq = bot.heldItem?.name === item?.name ? { result: item } : await approachTimed(() => bot.equip(item, "hand"), approachPlaceCallMs(end - Date.now()));
  if (eq.timeout || eq.error) return { ok: false, reason: "blocked" };
  let sawFace = false;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    if (Date.now() > end - 40) break;
    const ref = blockAt(bot, px + dx, py + dy, pz + dz);
    if (!ref || isAir(ref) || hotKind(ref) || ref.boundingBox !== "block") continue;
    sawFace = true;
    await approachTimed(() => bot.placeBlock(ref, new Vec3(-dx, -dy, -dz)), approachPlaceCallMs(end - Date.now()));
    const now = blockAt(bot, px, py, pz);
    if (now && !isAir(now) && !hotKind(now)) return { ok: true, reason: "placed" };
  }
  return { ok: false, reason: sawFace ? "blocked" : "no-face" };
}

async function placeIntoCell(bot, item, px, py, pz) {
  return (await placeIntoCellDetailed(bot, item, px, py, pz)).ok;
}

function bridgeStock(bot) {
  let n = 0;
  for (const it of invItems(bot)) {
    if (it && NETHER_BRIDGE_BLOCKS.includes(it.name)) n += it.count || 0;
  }
  return n;
}

// Blast-firm-only stock: the roof highway spends the ghast-proof stacks
// exclusively, so its "can I still deck/cut" checks count only these.
function firmStock(bot) {
  let n = 0;
  for (const it of invItems(bot)) {
    if (it && BLAST_FIRM.includes(it.name)) n += it.count || 0;
  }
  return n;
}

// Basalt-delta floor pockets (the -4,72,-8 burn): a 1x1 lava cell sat right
// on the walk line and the boot found it first. Before a step lands on
// (tx,ty,tz), scan the walk band — the feet level and the floor level, 2.5m
// out — for open lava (a lava cell touching air, or one on the step column
// itself) and cap each with one bridge cube through placeIntoCell. Only
// pockets are spent on: more than three hot cells is a field, and under
// `minStock` of bridge material the cell is a hazard not a project — false
// sends the caller to the same skip/turn every other veto takes.
function lavaPocketsNear(bot, tx, ty, tz) {
  const hot = [];
  for (const lvl of [ty, ty - 1]) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (dx * dx + dz * dz > 6.25) continue;
        const px = tx + dx;
        const pz = tz + dz;
        const b = blockAt(bot, px, lvl, pz);
        if (!b || !/^(lava|flowing_lava)$/.test(b.name || "")) continue;
        if (dx !== 0 || dz !== 0) {
          let open = false;
          for (const [ox, oy, oz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
            if (isAir(blockAt(bot, px + ox, lvl + oy, pz + oz))) {
              open = true;
              break;
            }
          }
          if (!open) continue; // encased — it cannot seep onto the walk line
        }
        hot.push([px, lvl, pz]);
      }
    }
  }
  return hot;
}

async function plugLavaNear(bot, tx, ty, tz, minStock, deadline) {
  const hot = lavaPocketsNear(bot, tx, ty, tz);
  if (!hot.length) return true;
  if (hot.length > 3 || bridgeStock(bot) < (minStock || 16) || Date.now() > deadline - 1500) return false;
  for (const [px, py, pz] of hot) {
    if (Date.now() > deadline - 1200) return false;
    const cur = blockAt(bot, px, py, pz);
    if (cur && !isAir(cur) && !hotKind(cur)) continue; // capped already
    if (!(await placeIntoCell(bot, coverItem(bot), px, py, pz))) return false;
  }
  return true;
}

function diggable(block) {
  if (!block || isAir(block)) return false;
  if (hotKind(block)) return false;
  if (block.boundingBox !== "block") return false;
  const n = block.name || "";
  if (fortressBlockName(n) || SPAWNER.test(n)) return false;
  if (/^(bedrock|barrier|obsidian|crying_obsidian|reinforced_deepslate|end_portal|end_portal_frame)$/.test(n)) return false;
  return true;
}

function invItems(bot) {
  try {
    return bot.inventory?.items?.() || [];
  } catch {
    return [];
  }
}

function countNamed(bot, name) {
  let n = 0;
  for (const it of invItems(bot)) if (it?.name === name) n += it.count || 0;
  return n;
}

function entName(e) {
  return String(e?.name || e?.username || "")
    .toLowerCase()
    .replace(/^minecraft:/, "");
}

// Weakest adequate pick first: netherrack, basalt, blackstone, and nether
// brick all break under stone, so digging them spends a cheap pick — diamond
// durability stays saved for obsidian-grade cells that actually need it.
const NETHER_SOFT_ROCK = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|nether_bricks|red_nether_bricks|nether_brick_stairs|red_nether_brick_stairs|nether_brick_fence|nether_brick_wall|nether_brick_slab|red_nether_brick_slab)$/;
const NETHER_STONE_PICKS = ["stone_pickaxe", "iron_pickaxe", "wooden_pickaxe", "golden_pickaxe", "diamond_pickaxe", "netherite_pickaxe"];
const PICK_MAX_USES = { wooden_pickaxe: 59, golden_pickaxe: 32, stone_pickaxe: 131, iron_pickaxe: 250, diamond_pickaxe: 1561, netherite_pickaxe: 2031 };
const PICK_NEEDS_DIAMOND = /^(obsidian|crying_obsidian|ancient_debris|respawn_anchor)$/;
const PICK_NEEDS_IRON = /^(diamond_ore|deepslate_diamond_ore|gold_ore|deepslate_gold_ore|redstone_ore|deepslate_redstone_ore|lapis_ore|deepslate_lapis_ore|emerald_ore|deepslate_emerald_ore)$/;
const PRECIOUS_PICK_RESERVE_USES = 256;

function pickRemainingUses(it) {
  const max = Number(it?.maxDurability) || PICK_MAX_USES[String(it?.name || "")] || 131;
  if (it?.durabilityUsed != null) return Math.max(0, max - Number(it.durabilityUsed));
  if (it?.durability != null) return Number(it.durability);
  return max;
}

function pickOrderFor(name) {
  const n = String(name || "");
  if (PICK_NEEDS_DIAMOND.test(n)) return ["diamond_pickaxe", "netherite_pickaxe"];
  if (PICK_NEEDS_IRON.test(n)) return ["iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"];
  return NETHER_STONE_PICKS;
}

function preciousPickReserved(pick, blockName) {
  if (!/^(diamond|netherite)_pickaxe$/.test(String(pick?.name || ""))) return false;
  if (PICK_NEEDS_DIAMOND.test(String(blockName || ""))) return false;
  return pickRemainingUses(pick) <= PRECIOUS_PICK_RESERVE_USES;
}

async function equipPickFor(bot, name) {
  const items = invItems(bot).filter((i) => !preciousPickReserved(i, name));
  const pick = cheapestAdequatePickFromItems(items, { name: String(name || "") });
  if (!pick || typeof bot.equip !== "function") return false;
  try {
    await bot.equip(pick, "hand");
    return true;
  } catch {
    return false;
  }
}

async function equipPick(bot) {
  return equipPickFor(bot);
}

function softRockPickProtectionReady(bot, name) {
  if (!NETHER_SOFT_ROCK.test(String(name || ""))) return false;
  const items = invItems(bot);
  const cheap = items.some((i) => /^(stone|iron)_pickaxe$/.test(i?.name || ""));
  const precious = items.some((i) => /^(diamond|netherite)_pickaxe$/.test(i?.name || ""));
  const heads = countNamed(bot, "blackstone") + countNamed(bot, "cobblestone") + countNamed(bot, "cobbled_deepslate");
  return !cheap && precious && (heads >= 3 || countNamed(bot, "iron_ingot") >= 3);
}

function findPositions(bot, pred, maxDistance, count) {
  if (typeof bot?.findBlocks !== "function") return [];
  try {
    const hits = bot.findBlocks({
      matching: (b) => !!(b && pred(b)),
      maxDistance,
      count,
    });
    return Array.isArray(hits) ? hits : [];
  } catch {
    return [];
  }
}

function nearestPos(bot, positions) {
  const me = bot.entity?.position;
  let best = null;
  let bestD = Infinity;
  for (const p of positions || []) {
    if (!p) continue;
    const d = dist3(me, p);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

function spawnerMobId(block) {
  if (!block) return "";
  let be = null;
  try {
    be = block.blockEntity;
  } catch {
    be = null;
  }
  return spawnerEntityId(be);
}

function fortressNearBlock(bot, pos, r = 5) {
  if (!pos) return false;
  const x = Math.floor(pos.x);
  const y = Math.floor(pos.y);
  const z = Math.floor(pos.z);
  for (let dy = -3; dy <= 4; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const b = blockAt(bot, x + dx, y + dy, z + dz);
        if (b && fortressKind(b.name) === "fortress") return true;
      }
    }
  }
  return false;
}

// Blaze cage: spawner name, and the mob id says blaze. Another mob id is
// ignored even inside brickwork. An empty id falls back to nearby fortress.
function isBlazeSpawner(bot, block) {
  if (!block || !SPAWNER.test(block.name || "")) return false;
  const id = spawnerMobId(block);
  if (id) return /blaze/i.test(id);
  const pos = block.position || block;
  return fortressNearBlock(bot, pos, 5);
}

function nearestFortress(bot, maxDistance) {
  return nearestPos(bot, findPositions(bot, (b) => fortressBlockName(b.name), maxDistance, 12));
}

function nearestBlazeSpawner(bot, maxDistance, accept = null) {
  const positions = findPositions(bot, (b) => SPAWNER.test(b.name || ""), maxDistance, 8);
  const me = bot.entity?.position;
  let best = null;
  let bestD = Infinity;
  for (const p of positions) {
    if (!p || dist3(me, p) > maxDistance) continue;
    if (typeof accept === "function" && !accept(p)) continue;
    const block = blockAt(bot, p.x, p.y, p.z);
    if (!block || !isBlazeSpawner(bot, block)) continue;
    const d = dist3(me, p);
    if (d < bestD) {
      bestD = d;
      best = block.position || p;
    }
  }
  return best;
}

function blazeEntities(bot, maxDistance) {
  const me = bot.entity?.position;
  if (!me) return [];
  const out = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    if (entName(e) !== "blaze") continue;
    if (dist3(me, e.position) <= maxDistance) out.push(e);
  }
  out.sort((a, b) => dist3(me, a.position) - dist3(me, b.position));
  return out;
}

// iter30 run-33: the two findBlocks sphere walks under a "near" check
// cost ~1.8M sync cell reads EVERY step of the (18,92,16) ledge refusal
// loop — 39 spikes, 6-10.8s tick drift on a ~13s cadence (loopPace
// 50.9%). Block geometry cannot appear under a bot that is not moving:
// cache each keyed verdict and rescan only after >=4m of real travel or
// a 30s TTL. Entity reads stay live — mobs move while the bot is pinned.
function cachedNearScan(bot, mem, key, maxDistance, scan) {
  const p = bot?.entity?.position;
  if (!p || !mem || typeof mem !== "object") return scan();
  const box = mem._nearScan || (mem._nearScan = {});
  const c = box[key];
  if (c && c.r === maxDistance && distH(p, c) < 4 && Date.now() - c.t < 30000) return c.hit;
  const hit = scan() || null;
  box[key] = { x: p.x, z: p.z, t: Date.now(), r: maxDistance, hit };
  return hit;
}

function fightNear(bot, maxDistance, mem) {
  if (blazeEntities(bot, maxDistance).length) return true;
  if (cachedNearScan(bot, mem, `fort:${maxDistance}`, maxDistance, () => nearestFortress(bot, maxDistance))) return true;
  if (cachedNearScan(bot, mem, `cage:${maxDistance}`, maxDistance, () => nearestBlazeSpawner(bot, maxDistance))) return true;
  return false;
}

function axisOf(state) {
  return state._fortressAxis === "z" ? "z" : state._fortressAxis === "x" ? "x" : null;
}

function signOf(state) {
  return state._fortressSign === -1 ? -1 : 1;
}

function ensureAxis(state) {
  if (state._fortressAxis !== "x" && state._fortressAxis !== "z") state._fortressAxis = "x";
  if (state._fortressSign !== 1 && state._fortressSign !== -1) state._fortressSign = 1;
}

function turn90(state) {
  const sign = signOf(state);
  if (state._fortressAxis === "z") {
    state._fortressAxis = "x";
    state._fortressSign = -sign;
  } else {
    state._fortressAxis = "z";
    state._fortressSign = sign;
  }
}

// ── the beam ───────────────────────────────────────────────────────────
// MC 1.21.1 fortresses generate on a quadrant grid — one long straight
// cardinal run inside the 54..68 band finds them fastest. The beam is that
// commitment: {axis, sign, since}. _fortressAxis/_fortressSign stay the
// live per-step heading (a wall bore may still deflect them mid-step); the
// beam re-imposes itself at every step boundary and every steerAway, and
// only rotates after _beamBlock counts four straight steps with <6m of
// forward ground — the 0441/044623 basalt pockets spun turn90 inside a
// ~20m patch until the stall watchdog killed the run.
function commitBeam(state, axis, sign) {
  const prev = state._fortressBeam;
  const changed = !prev || prev.axis !== axis || prev.sign !== sign;
  state._fortressBeam = { axis, sign, since: Date.now() };
  state._fortressAxis = axis;
  state._fortressSign = sign;
  state._beamBlock = 0;
  state._fortressTurns = 0;
  if (changed) {
    // iter22: a new heading opens a new sweep leg — the walked-distance
    // counter, the crossed-zero-line record, and the drift-hop budget
    // all reset with the beam. A same-heading re-commit (drift adopt)
    // keeps them, so distance keeps tracking along the axis.
    state._sweepDist = 0;
    state._sweepCross = new Set();
    state._driftHops = 0;
  }
}

// First pick: +X leads (quadrant runs are cardinal). Inside a basalt delta
// — basalt/polished_basalt mass instead of netherrack — the pick is the
// cardinal whose 24m ray is least basalt: the way out of the pocket.
function beamExit(bot, state) {
  const me = bot?.entity?.position;
  if (!me) return { axis: "x", sign: 1 };
  // Runtime scan bias: go toward the best loaded climb mass when one is
  // visible; otherwise follow the most walkable floor frontier. No seed
  // coordinates — every pick is derived from blocks currently in memory.
  const scan0 = runtimeColumnScan(bot, state);
  if (scan0.best && scan0.best.d > 10) {
    const dxT = scan0.best.x - me.x;
    const dzT = scan0.best.z - me.z;
    return Math.abs(dzT) >= Math.abs(dxT)
      ? { axis: "z", sign: dzT >= 0 ? 1 : -1 }
      : { axis: "x", sign: dxT >= 0 ? 1 : -1 };
  }
  const x0 = Math.floor(me.x);
  const y0 = Math.floor(me.y);
  const z0 = Math.floor(me.z);
  const scans = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => {
    let basalt = 0;
    let rack = 0;
    for (let i = 4; i <= 24; i += 4) {
      for (let dy = -2; dy <= 4; dy += 2) {
        const n = blockAt(bot, x0 + dx * i, y0 + dy, z0 + dz * i)?.name || "";
        if (/^(basalt|polished_basalt)$/.test(n)) basalt += 1;
        else if (n === "netherrack") rack += 1;
      }
    }
    return { dx, dz, basalt, score: basalt - rack * 0.5 };
  });
  if (scans.reduce((a, s) => a + s.basalt, 0) < 4) return { axis: "x", sign: 1 };
  scans.sort((a, b) => a.score - b.score);
  // Dead-beam filter (run 1116: beam +x kept ending at the same lava-rim
  // cliff x≈152 — 2 runs stranded/killed there). A beam that stranded the
  // bot with stock:0 within 24m of here is skipped on the re-pick.
  const dead = memOf(state || {})._beamDead;
  if (dead) {
    for (const s of scans) {
      const ax = s.dx !== 0 ? "x" : "z";
      const sg = s.dx !== 0 ? s.dx : s.dz;
      const dm = dead[`${ax},${sg}`];
      if (dm && Math.hypot(dm.x - me.x, dm.z - me.z) < 24) s.score += 100;
    }
  }
  const best = scans[0];
  return best.dx !== 0 ? { axis: "x", sign: best.dx } : { axis: "z", sign: best.dz };
}

// Dead beam's next heading: the cardinal whose 24m ray has the most unseen
// 8m cells (+X wins ties), else the classic 90° off the beam. Fresh picks
// that still moved nowhere four times drop to the spin — the -13,48,36
// trap's only exit was re-walking already-seen cells.
// iter40 run-51/52/53: the lava-seep basin is a REGION trap, not a cell —
// beamDead per direction just cycles the rotation inside the same 20m
// pocket. A trap zone remembers the pocket for 10min; beam picks that
// would re-enter it are deprioritized to the bottom of the rotation.
function trapZonesActive(mem) {
  const t = Date.now();
  return (Array.isArray(mem._trapZones) ? mem._trapZones : []).filter((z) => z && (z.until || 0) > t);
}

function noteTrapZone(mem, x, z) {
  if (!mem || !Number.isFinite(x) || !Number.isFinite(z)) return;
  const arr = Array.isArray(mem._trapZones) ? mem._trapZones : (mem._trapZones = []);
  // same-zone refresh instead of stacking duplicates
  const dup = arr.find((z) => Math.hypot(x - z.x, z - z.z) < 12);
  if (dup) {
    dup.until = Date.now() + 10 * 60 * 1000;
    dup.x = x;
    dup.z = z;
    return;
  }
  arr.push({ x, z, r: 16, until: Date.now() + 10 * 60 * 1000 });
  if (arr.length > 12) arr.shift();
}

function inTrapZone(mem, x, z) {
  for (const zone of trapZonesActive(mem)) {
    if (Math.hypot(x - zone.x, z - zone.z) < (zone.r || 16)) return true;
  }
  return false;
}

// Scanner/target-arrive contract failures are precise column evidence,
// not another broad horizontal trap. Keep a small warm XZ set so a column
// that accepted the bot and then refused to rise cannot be reselected as
// target-arrive #N a minute later.
function noteScanClimbFail(mem, x, z) {
  if (!mem || !Number.isFinite(x) || !Number.isFinite(z)) return;
  const arr = Array.isArray(mem._scanClimbFails) ? mem._scanClimbFails : (mem._scanClimbFails = []);
  const dup = arr.find((c) => Math.hypot(x - c.x, z - c.z) <= 8);
  if (dup) {
    dup.x = x;
    dup.z = z;
    dup.t = Date.now();
    return;
  }
  arr.push({ x, z, t: Date.now() });
  if (arr.length > 12) arr.shift();
}

function scanClimbFailed(mem, x, z) {
  const arr = Array.isArray(mem?._scanClimbFails) ? mem._scanClimbFails : [];
  return arr.some((c) => c && Date.now() - (c.t || 0) < 10 * 60 * 1000 && Math.hypot(x - c.x, z - c.z) <= 8);
}

// The rise that logged `fortress rise y=59` for six minutes had a stair
// candidate, so the miss counters never armed — and relocate gave up after
// three `try d=0` steps, before island-cycle had ten samples. Six empty
// rises inside one spot below the upper crust ban that column.
const RISE_NOP_LIMIT = 6;

function stuckRiseColumn(mem, x, z) {
  const arr = Array.isArray(mem?._scanClimbFails) ? mem._scanClimbFails : [];
  return arr.some((c) => c && Date.now() - (c.t || 0) < 10 * 60 * 1000 && Math.hypot(x - c.x, z - c.z) <= 2.5);
}

function noteRiseDome(mem, x, z) {
  if (!mem || !Number.isFinite(x) || !Number.isFinite(z)) return;
  const arr = Array.isArray(mem._riseDomes) ? mem._riseDomes : (mem._riseDomes = []);
  const dup = arr.find((d) => Math.hypot(x - d.x, z - d.z) <= 8);
  if (dup) {
    dup.x = x;
    dup.z = z;
    dup.t = Date.now();
    dup.r = 24;
    return;
  }
  arr.push({ x, z, r: 24, t: Date.now() });
  if (arr.length > 8) arr.shift();
}

function inRiseDome(mem, x, z) {
  const t = Date.now();
  return (Array.isArray(mem?._riseDomes) ? mem._riseDomes : []).some(
    (d) => d && t - (d.t || 0) < 10 * 60 * 1000 && Math.hypot(x - d.x, z - d.z) <= (d.r || 24)
  );
}

function entWithin(bot, re, maxD) {
  const self = bot?.entity?.position;
  if (!self) return false;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e.isValid === false) continue;
    if (!re.test(entName(e))) continue;
    if (Math.hypot(e.position.x - self.x, e.position.y - self.y, e.position.z - self.z) <= maxD) return true;
  }
  return false;
}

// Straight 3x3 air to a diggable ceiling. Refuses lava, fire, magma, a
// long gap, a thin bag, low hp, a cube inside 12m, a ghast inside 64m,
// or a blaze/skeleton inside 24m. Does not move the bot.
function stubCrustClear(bot, x, y, z) {
  if ((bot.health ?? 20) < 18) return null;
  if (magmaCubeThreat(bot)) return null;
  if (entWithin(bot, /^magma_cube$/, 12)) return null;
  if (entWithin(bot, /^ghast$/, 64)) return null;
  if (entWithin(bot, /^(blaze|skeleton|wither_skeleton)$/, 24)) return null;
  const maxY = Math.min(116, y + 34);
  let ceilingY = 0;
  for (let yy = y + 1; yy <= maxY; yy++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (hotKind(blockAt(bot, x + dx, yy, z + dz))) return null;
      }
    }
    const c = blockAt(bot, x, yy, z);
    if (c && !isAir(c)) {
      if (!PREFERRED.test(c.name || "") || !diggable(c)) return null;
      ceilingY = yy;
      break;
    }
  }
  if (!ceilingY) return null;
  const gap = ceilingY - y;
  if (gap <= 0 || gap > 34) return null;
  if (firmStock(bot) < gap + 12) return null;
  return { ceilingY, gap };
}

function stubPushAbort(bot) {
  if ((bot?.health ?? 20) < 18) return true;
  if (magmaCubeThreat(bot)) return true;
  if (entWithin(bot, /^magma_cube$/, 12)) return true;
  if (entWithin(bot, /^ghast$/, 64)) return true;
  if (entWithin(bot, /^(blaze|skeleton|wither_skeleton)$/, 24)) return true;
  return false;
}

function armFullRoofRelocate(bot, mem, p, x, z) {
  const scan = runtimeColumnScan(bot, mem);
  mem._relocate = {
    x0: p.x,
    z0: p.z,
    until: Date.now() + 360000,
    dir: null,
    fails: 1,
    rot: 1,
    escapeFrom: [{ x, z }],
    target: scan.best ? { x: scan.best.x, z: scan.best.z } : null,
    _fullRoof: !!(scan.best && scan.best.fullRoof),
    explore: !scan.best,
  };
  if (!scan.best && scan.explore) commitBeam(mem, scan.explore.axis, scan.explore.sign);
  else if (scan.best) {
    mem._relocate._scanLogged = true;
    // logged by the caller when it wants the line; keep the fields
  }
  return scan;
}

// A one-block cap over lava still has a solid cell at feet-1. Same test the
// toss sidestep uses: lava/magma anywhere under the floor, or three open
// cells before the next solid, is not a place to step.
function thinLavaLip(bot, x, y, z) {
  const floor = blockAt(bot, x, y - 1, z);
  if (!standableFloor(floor)) return true;
  let open = 0;
  for (let yy = y - 2; yy >= y - 8; yy--) {
    const b = blockAt(bot, x, yy, z);
    if (hotKind(b)) return true;
    if (standableFloor(b)) return open >= 3;
    open++;
  }
  return open >= 3;
}

// Neighbor floor relocate already refused: dy 0/-1/+1, not the portal core.
// A thin lava cap does not count as a way off — it is how run 102 fell.
function cardinalStand(bot, mem, from, x, y, z, dx, dz, dy, opts = null) {
  const tx = x + dx;
  const tz = z + dz;
  const ty = y + dy;
  if (portalBanned(mem, tx, tz, from)) return false;
  if (opts?.thin && thinLavaLip(bot, tx, ty, tz)) return false;
  const floor = blockAt(bot, tx, ty - 1, tz);
  const feet = blockAt(bot, tx, ty, tz);
  const head = blockAt(bot, tx, ty + 1, tz);
  if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) return false;
  for (const b of [feet, head]) {
    if (b && !isAir(b) && (b.boundingBox !== "block" || !diggable(b))) return false;
  }
  if (cellHazard(bot, tx, ty, tz)) return false;
  return true;
}

function hasCardinalExit(bot, mem, from, x, y, z) {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, -1, 1]) {
      if (cardinalStand(bot, mem, from, x, y, z, dx, dz, dy, null)) return true;
    }
  }
  return false;
}

// A breakout that already failed to climb this spot. dy stays null until the
// rise reports, so the first arm is not itself "flat".
function breakoutFlat(mem, x, z) {
  const g = mem?._breakoutGain;
  if (!g || g.dy == null || !(g.dy < 1)) return false;
  if (Date.now() - (g.t || 0) >= 180000) return false;
  return Math.hypot((g.x || 0) - x, (g.z || 0) - z) <= 2;
}

function supportColumn(bot, x, y, z) {
  const under = blockAt(bot, x, y - 1, z);
  if (standableFloor(under) && diggable(under) && !hotKind(under)) return { x, z };
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const b = blockAt(bot, x + dx, y - 1, z + dz);
    if (standableFloor(b) && diggable(b) && !hotKind(b)) return { x: x + dx, z: z + dz };
  }
  return null;
}

// Same bite the committed descent already trusts: no lava, and the landing
// after the bite is within 3 (openBelow + 1 <= 3).
function columnBiteSafe(bot, x, cy, z) {
  const b = blockAt(bot, x, cy, z);
  if (hotKind(b)) return false;
  if (b && !isAir(b) && (b.boundingBox !== "block" || !diggable(b))) return false;
  let openBelow = 0;
  for (let py = cy - 1; py >= cy - 6; py--) {
    const pb = blockAt(bot, x, py, z);
    if (hotKind(pb)) return false;
    if (!pb || isAir(pb) || pb.boundingBox !== "block") openBelow++;
    else break;
  }
  return openBelow + 1 <= 3;
}

// Highest stand level 2..12 below where a cardinal neighbor is walkable,
// the shaft between here and there staying diggable. Null when the column
// is lava, a deep void, or has no exit in range.
function pillarDescentPlan(bot, mem, p) {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (y >= 88 || y < 8) return null;
  const col = supportColumn(bot, x, y, z);
  if (!col) return null;
  let stopY = null;
  for (let drop = 2; drop <= 12; drop++) {
    const sy = y - drop;
    if (sy < 8) break;
    if (!columnBiteSafe(bot, col.x, sy, col.z)) return null;
    if (hasCardinalExit(bot, mem, p, x, sy, z) && cardinalExitThick(bot, mem, p, x, sy, z)) {
      stopY = sy;
      break;
    }
  }
  if (stopY == null) return null;
  for (let cy = y - 1; cy > stopY; cy--) {
    if (!columnBiteSafe(bot, col.x, cy, col.z)) return null;
  }
  return { x: col.x, z: col.z, stopY };
}

function cardinalExitThick(bot, mem, from, x, y, z) {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, -1, 1]) {
      if (cardinalStand(bot, mem, from, x, y, z, dx, dz, dy, { thin: true })) return true;
    }
  }
  return false;
}

function armPillarDescent(mem, plan) {
  mem._committedDescent = {
    x: plan.x,
    z: plan.z,
    until: Date.now() + 240000,
    fromPillar: true,
    stopY: plan.stopY,
    _holds: 0,
  };
  mem._relocate = null;
  mem._committedRise = null;
  mem._scanLoopTrail = [];
}

// One sneaked block toward the nearest existing floor or wall. Not the
// beam-axis decker: that one follows the fortress heading and wants 48
// stock before it will cross open air.
async function pillarSneakBridge(bot, mcData, mem, log, deadline) {
  const p = bot.entity?.position;
  if (!p || firmStock(bot) < 16) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  let best = null;
  for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    const nx = x + dx;
    const nz = z + dz;
    if (portalBanned(mem, nx, nz, p)) continue;
    if (hotKind(blockAt(bot, nx, y, nz)) || hotKind(blockAt(bot, nx, y - 1, nz))) continue;
    let found = 0;
    for (let i = 1; i <= 8; i++) {
      const cx = x + dx * i;
      const cz = z + dz * i;
      if (portalBanned(mem, cx, cz, p)) break;
      const wall = blockAt(bot, cx, y, cz);
      if (wall && !isAir(wall) && wall.boundingBox === "block" && !hotKind(wall)) {
        found = i;
        break;
      }
      let floored = false;
      for (const dy of [0, -1, -2]) {
        if (!standableFloor(blockAt(bot, cx, y + dy - 1, cz))) continue;
        if (thinLavaLip(bot, cx, y + dy, cz)) continue;
        floored = true;
        break;
      }
      if (floored) {
        found = i;
        break;
      }
    }
    if (!found) continue;
    if (!best || found < best.found) best = { dx, dz, found };
  }
  if (!best) return null;
  const tx = x + best.dx;
  const tz = z + best.dz;
  if (portalBanned(mem, tx, tz, p)) return null;
  for (let yy = y - 1; yy >= y - 8; yy--) {
    if (hotKind(blockAt(bot, tx, yy, tz))) return null;
  }
  const under = blockAt(bot, tx, y - 1, tz);
  if (standableFloor(under) && thinLavaLip(bot, tx, y, tz)) return null;
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  if (!standableFloor(under)) {
    const item = pickBridgeItem(bot, true);
    if (!item) return null;
    if (!(await placeIntoCell(bot, item, tx, y - 1, tz))) return null;
    if (!standableFloor(blockAt(bot, tx, y - 1, tz))) return null;
  }
  for (const dy of [0, 1]) {
    const b = blockAt(bot, tx, y + dy, tz);
    if (hotKind(b)) return null;
    if (b && !isAir(b) && b.boundingBox === "block") {
      if (!diggable(b)) return null;
      if (!(await digSolid(bot, mcData, tx, y + dy, tz, deadline - 1000).catch(() => false))) return null;
    }
  }
  let arrived = false;
  for (let pulse = 0; pulse < 3 && !arrived && Date.now() < deadline - 800; pulse++) {
    try {
      if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(tx + 0.5, y + 0.5, tz + 0.5), true);
      bot.setControlState("sneak", true);
      bot.setControlState("forward", true);
    } catch {
      break;
    }
    await sleep(260);
    try {
      bot.setControlState("forward", false);
    } catch {
      /* controls gone */
    }
    const q = bot.entity?.position;
    if (q && Math.floor(q.x) === tx && Math.floor(q.z) === tz && standableFloor(blockAt(bot, tx, y - 1, tz))) arrived = true;
  }
  try {
    bot.setControlState("forward", false);
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  if (!arrived) return null;
  mem._relocate = null;
  mem._committedRise = null;
  log?.(`[nether] pillar-bridge @${x},${z} -> ${tx},${tz} y=${y}`);
  return travelDone(log, `fortress pillar-bridge y=${y}`);
}

// A relocate that truly found no bearing. Same spot (bbox <= 3) within 3
// minutes counts; a walk that leaves the pocket starts over.
function noteRefuseAll(mem, x, z) {
  const now = Date.now();
  const prev = mem._refuseAll;
  const close = prev && now - (prev.t || 0) < 180000 && Math.hypot(x - prev.x, z - prev.z) <= 3;
  if (!close) {
    mem._refuseAll = { x, z, n: 1, t: now, minX: x, maxX: x, minZ: z, maxZ: z };
    return;
  }
  prev.n += 1;
  prev.t = now;
  prev.minX = Math.min(prev.minX, x);
  prev.maxX = Math.max(prev.maxX, x);
  prev.minZ = Math.min(prev.minZ, z);
  prev.maxZ = Math.max(prev.maxZ, z);
  if (Math.max(prev.maxX - prev.minX, prev.maxZ - prev.minZ) > 3) {
    mem._refuseAll = { x, z, n: 1, t: now, minX: x, maxX: x, minZ: z, maxZ: z };
  }
}

function refuseAllStuck(mem, x, z) {
  const r = mem?._refuseAll;
  if (!r || r.n < 2 || Date.now() - (r.t || 0) >= 180000) return false;
  if (Math.max(r.maxX - r.minX, r.maxZ - r.minZ) > 3) return false;
  return Math.hypot(x - r.x, z - r.z) <= 3;
}

// A cell relocate can actually enter: not a portal, not a thin lava cap,
// not a cliff lip, not a corner cut. cardinalStand alone counted run 104's
// one-block cobble shoulders as an exit.
function walkCellOk(bot, mem, from, tx, ty, tz, dx, dz, fromY) {
  if (portalBanned(mem, tx, tz, from)) return false;
  if (Math.abs(dx) === 1 && Math.abs(dz) === 1 && diagonalCornerVeto(bot, from, tx, ty, tz)) return false;
  if (thinLavaLip(bot, tx, ty, tz)) return false;
  if (movementCliffEdge(bot, tx, ty, tz, { dx, dz })) return false;
  if (ty < fromY && exposedStepDownVeto(bot, fromY, tx, ty, tz, dx, dz)) return false;
  const floor = blockAt(bot, tx, ty - 1, tz);
  const feet = blockAt(bot, tx, ty, tz);
  const head = blockAt(bot, tx, ty + 1, tz);
  if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) return false;
  for (const b of [feet, head]) {
    if (b && !isAir(b) && (b.boundingBox !== "block" || !diggable(b))) return false;
  }
  if (cellHazard(bot, tx, ty, tz)) return false;
  return true;
}

// The stand level has a cardinal that itself continues onto another thick
// cell. A lone placed cap (the shoulder that fooled hasCardinalExit) does not.
function passageOpens(bot, mem, x, y, z) {
  const from = { x: x + 0.5, y, z: z + 0.5 };
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, -1, 1]) {
      const tx = x + dx;
      const ty = y + dy;
      const tz = z + dz;
      if (!walkCellOk(bot, mem, from, tx, ty, tz, dx, dz, y)) continue;
      let onward = false;
      for (const [dx2, dz2] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (tx + dx2 === x && tz + dz2 === z) continue;
        for (const dy2 of [0, -1, 1]) {
          if (walkCellOk(bot, mem, { x: tx + 0.5, y: ty, z: tz + 0.5 }, tx + dx2, ty + dy2, tz + dz2, dx2, dz2, ty)) {
            onward = true;
            break;
          }
        }
        if (onward) break;
      }
      if (onward) return true;
    }
  }
  return false;
}

// Highest feet level below here where a real passage opens. Dig only while
// every bite stays inside the lava / 3-deep landing rule. No fixed y=50
// floor: run 104's shelf was at y=42, under the old handoff.
function deadlockDescentPlan(bot, mem, p) {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (y >= 88 || y < 8) return null;
  const col = supportColumn(bot, x, y, z);
  if (!col) return null;
  let stopY = null;
  for (let sy = y - 1; sy >= 8; sy--) {
    if (!columnBiteSafe(bot, col.x, sy, col.z)) break;
    if (passageOpens(bot, mem, x, sy, z)) {
      stopY = sy;
      break;
    }
  }
  if (stopY == null) return null;
  return { x: col.x, z: col.z, stopY, banX: x, banZ: z };
}

function finishLedgeExit(bot, mem, log, banX, banZ) {
  const q = bot.entity?.position;
  mem._committedDescent = null;
  mem._refuseAll = null;
  mem._committedRise = null;
  if (!q) return;
  armFullRoofRelocate(bot, mem, q, banX, banZ);
  log?.(`[nether] ledge-exit @${banX},${banZ} -> ${Math.floor(q.x)},${Math.floor(q.z)} y=${Math.floor(q.y)}`);
}

// Rise is banned and relocate has refused every bearing on this spot.
// Dig to the first real passage, else sneak one block. A neighbor cap that
// relocate will not step on is not an exit.
async function leaveLockedLedge(bot, mcData, mem, log, deadline) {
  const p = bot.entity?.position;
  if (!p || p.y >= 88) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const plan = deadlockDescentPlan(bot, mem, p);
  if (plan) {
    mem._committedDescent = {
      x: plan.x,
      z: plan.z,
      until: Date.now() + 240000,
      fromPillar: true,
      fromDeadlock: true,
      stopY: plan.stopY,
      banX: plan.banX,
      banZ: plan.banZ,
      _holds: 0,
    };
    mem._relocate = null;
    mem._committedRise = null;
    mem._scanLoopTrail = [];
    mem._refuseAll = null;
    log?.(`[nether] ledge-descent @${x},${z} y=${y} stop=${plan.stopY}`);
    if (deadline && Date.now() < deadline - 3500) {
      const cd = await committedDescentStep(bot, mcData, mem, log, deadline).catch(() => null);
      if (cd) return cd;
    }
    return travelDone(log, `fortress ledge-descent y=${y}`);
  }
  if (firmStock(bot) >= 16 && deadline && Date.now() < deadline - 2500) {
    const bridged = await pillarSneakBridge(bot, mcData, mem, log, deadline).catch(() => null);
    if (bridged) {
      const q = bot.entity?.position;
      mem._refuseAll = null;
      if (q) armFullRoofRelocate(bot, mem, q, x, z);
      return bridged;
    }
  }
  return null;
}

// Isolated low pillar, rise already banned or a same-spot breakout gained
// nothing. Dig to the first thick cardinal exit, else sneak one bridge block.
async function leaveLowPillar(bot, mcData, mem, log, deadline) {
  const p = bot.entity?.position;
  if (!p || p.y >= 88) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (hasCardinalExit(bot, mem, p, x, y, z)) return null;
  const plan = pillarDescentPlan(bot, mem, p);
  if (plan) {
    armPillarDescent(mem, plan);
    log?.(`[nether] pillar-descent @${x},${z} y=${y} stop=${plan.stopY}`);
    if (deadline && Date.now() < deadline - 3500) {
      const cd = await committedDescentStep(bot, mcData, mem, log, deadline).catch(() => null);
      if (cd) return cd;
    }
    return travelDone(log, `fortress pillar-descent y=${y}`);
  }
  if (firmStock(bot) >= 16 && deadline && Date.now() < deadline - 2500) {
    const bridged = await pillarSneakBridge(bot, mcData, mem, log, deadline).catch(() => null);
    if (bridged) return bridged;
  }
  return null;
}

// Spawn apron: a same-level or step-down cardinal that moves away from the
// portal. Run 103 stair-climbed the portal shell and then the lintel because
// the rise search only looks up. This does not run outside the mouth.
async function apronLevelExit(bot, mcData, mem, log, deadline) {
  const p = bot.entity?.position;
  if (!p || p.y >= 56 || !mem?._portalCenter) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const key = `${x},${z}`;
  if (!(mem._portalCore?.has(key) || mem._portalBan?.has(key))) return null;
  const cands = [];
  for (const [dx, dz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    for (const drop of [0, 1, 2]) {
      const tx = x + dx;
      const tz = z + dz;
      const ty = y - drop;
      if (portalBanned(mem, tx, tz, p)) continue;
      if (thinLavaLip(bot, tx, ty, tz)) continue;
      if (cellHazard(bot, tx, ty, tz)) continue;
      if (drop > 0 && !dropSafe(bot, tx, ty, tz)) continue;
      const floor = blockAt(bot, tx, ty - 1, tz);
      const feet = blockAt(bot, tx, ty, tz);
      const head = blockAt(bot, tx, ty + 1, tz);
      if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
      let blocked = false;
      for (const b of [feet, head]) {
        if (b && !isAir(b) && (b.boundingBox !== "block" || !diggable(b))) blocked = true;
      }
      if (blocked) continue;
      const d1 = Math.hypot(tx + 0.5 - mem._portalCenter.x, tz + 0.5 - mem._portalCenter.z);
      cands.push({ tx, ty, tz, drop, d1 });
    }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.d1 - a.d1 || a.drop - b.drop);
  const c = cands[0];
  for (const dy of [0, 1]) {
    const b = blockAt(bot, c.tx, c.ty + dy, c.tz);
    if (b && !isAir(b) && b.boundingBox === "block") {
      if (!(await digSolid(bot, mcData, c.tx, c.ty + dy, c.tz, deadline - 1200).catch(() => false))) return null;
    }
  }
  if (!standableFloor(blockAt(bot, c.tx, c.ty - 1, c.tz))) return null;
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  let arrived = false;
  for (let pulse = 0; pulse < 3 && !arrived && Date.now() < deadline - 700; pulse++) {
    try {
      if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(c.tx + 0.5, c.ty + 0.5, c.tz + 0.5), true);
      bot.setControlState("sneak", true);
      bot.setControlState("forward", true);
    } catch {
      break;
    }
    await sleep(260);
    try {
      bot.setControlState("forward", false);
    } catch {
      /* controls gone */
    }
    const q = bot.entity?.position;
    if (q && Math.floor(q.x) === c.tx && Math.floor(q.z) === c.tz && q.y >= c.ty - 0.8) arrived = true;
  }
  try {
    bot.setControlState("forward", false);
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  if (!arrived) return null;
  halt(bot);
  return travelDone(log, `fortress apron-exit y=${y}`);
}

async function commitRiseAbort(bot, mem, log, mcData = null, deadline = 0) {
  const p = bot?.entity?.position;
  if (!p || p.y >= 88) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const yStart = p.y;
  // Already on top of a dead stub: try one guarded pole into the ceiling
  // before giving the altitude back. y>=88 stays on its own crust path.
  if (y >= 74 && y < 88) {
    const clear = stubCrustClear(bot, x, y, z);
    if (clear) {
      const capY = Math.min(116, clear.ceilingY + 3);
      const rose = await poleUp(bot, mcData, mem, deadline || Date.now() + STEP_MS, capY, clear.gap + 5, {
        bareCrust: true,
        committed: true,
        center: 0.16,
        hpIn: bot.health ?? 20,
        stubPush: true,
      }).catch(() => 0);
      const p1 = bot.entity?.position;
      if (rose > 0 && p1 && p1.y >= yStart + 0.8 && !stubPushAbort(bot)) {
        mem._riseNop = null;
        mem._workY = null;
        mem._riseMiss = 0;
        mem._climbMiss = 0;
        mem._roofMode = true;
        log?.(`[nether] crust-pillar stub y=${y}->${Math.floor(p1.y)}`);
        return travelDone(log, `fortress crust-pillar y=${y}->${Math.floor(p1.y)}`);
      }
    }
  }
  noteScanClimbFail(mem, x, z);
  noteTrapZone(mem, x, z);
  noteRiseDome(mem, x, z);
  mem._riseNop = null;
  mem._workY = null;
  mem._riseMiss = 0;
  mem._climbMiss = 0;
  mem._riseSteps = 0;
  mem._sealedRise = null;
  mem._committedRise = null;
  mem._roofMode = false;
  mem._hzStill = 0;
  mem._hzSlow = 0;
  mem._oscRing = [];
  mem._relocate = null;
  mem._beamDeadStreak = null;
  // Two real "refused all bearings" on this spot mean the retarget is the
  // run-104 loop. Descend to the passage even when a neighbor cap exists,
  // at y=48, 54, or 62 alike. y>=88 never reaches here.
  if (stuckRiseColumn(mem, x, z) && refuseAllStuck(mem, x, z)) {
    const left = await leaveLockedLedge(bot, mcData, mem, log, deadline || 0).catch(() => null);
    if (left) return left;
  }
  if (y >= 56) {
    mem._committedDescent = { x, z, until: Date.now() + 240000, fromRiseNop: true, _holds: 0 };
    log?.(`[nether] rise-nop @${x},${z} y=${y} — banned, committed descent`);
    return travelDone(log, `fortress rise abort descent y=${y}`);
  }
  // Below the old descent gate the abort used to retarget, and the floor
  // loop then re-armed a zero-gain breakout on the same pillar. An isolated
  // column digs (or bridges) instead. A floored neighbor still retargets —
  // that is the spawn-pinch walk, and a bare retarget return is the spin.
  if (!hasCardinalExit(bot, mem, p, x, y, z)) {
    const left = await leaveLowPillar(bot, mcData, mem, log, deadline || 0);
    if (left) return left;
  }
  const scan = armFullRoofRelocate(bot, mem, p, x, z);
  log?.(`[nether] rise-nop @${x},${z} y=${y} — banned, retarget${scan.best ? ` full=${scan.best.fullRoof ? 1 : 0}@${scan.best.x},${scan.best.z}` : ""}`);
  return travelDone(log, `fortress rise abort retarget y=${y}`);
}

// Count a no-+y rise that stayed on one spot below y=88. `bannedOnly`
// re-aborts a column already in _scanClimbFails without waiting another
// six empty steps (relocate must not walk back onto it). A real +y clears
// the streak. y>=88 is never touched.
async function absorbStuckRise(bot, mem, log, y0, opts = null) {
  const p = bot?.entity?.position;
  if (!mem || !p || p.y >= 88 || y0 >= 88) return null;
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  const y = Math.floor(p.y);
  if (p.y - y0 >= 0.5) {
    mem._riseNop = null;
    return null;
  }
  const abort = () => commitRiseAbort(bot, mem, log, opts?.mcData, opts?.deadline);
  if (opts?.bannedOnly) return stuckRiseColumn(mem, x, z) ? abort() : null;
  if (stuckRiseColumn(mem, x, z)) return abort();
  const prev = mem._riseNop;
  if (!prev || Math.hypot(x - prev.x, z - prev.z) > 1.6 || Math.abs(y - prev.y) > 1) {
    mem._riseNop = { x, z, y, n: 1 };
    return null;
  }
  prev.n += 1;
  prev.y = y;
  if (prev.n < RISE_NOP_LIMIT) return null;
  return abort();
}

function rotateBeam(bot, state) {
  const me = bot?.entity?.position;
  if (me && state._fortSeen instanceof Set && (state._freshFails || 0) < 4) {
    const pref = (dx, dz) => (dx === 1 ? 0 : dx === -1 ? 1 : dz === 1 ? 2 : 3);
    const cand = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([dx, dz]) => {
        let fresh = 0;
        let trap = 0;
        for (let i = 1; i <= 6; i++) {
          const k = `${Math.floor(me.x + dx * i * 4) >> 3},${Math.floor(me.z + dz * i * 4) >> 3}`;
          if (!state._fortSeen.has(k)) fresh += 1;
          if (inTrapZone(state, me.x + dx * i * 4, me.z + dz * i * 4)) trap += 1;
        }
        // a trapped bearing is worse than a stale one: the stale cell at
        // least didn't kill three runs. -3 per trapped lookahead cell.
        // iter54: +z at height is scan-proven void (run 76 bridged z 9->33
        // at y=71 into exactly nothing) — the rotation scores it bottom.
        const voidPenalty = me.y >= 60 && dz === 1 ? 4 : 0;
        return { dx, dz, fresh: fresh - trap * 3 - voidPenalty };
      })
      .sort((a, b) => b.fresh - a.fresh || pref(a.dx, a.dz) - pref(b.dx, b.dz));
    if (cand[0] && cand[0].fresh > 0) {
      commitBeam(state, cand[0].dx !== 0 ? "x" : "z", cand[0].dx !== 0 ? cand[0].dx : cand[0].dz);
      state._steerWasFresh = true;
      return;
    }
  }
  // Nothing fresher anywhere — the plain 90° off the beam itself.
  const b = state._fortressBeam;
  state._fortressAxis = b && (b.axis === "x" || b.axis === "z") ? b.axis : "x";
  state._fortressSign = b && (b.sign === 1 || b.sign === -1) ? b.sign : 1;
  turn90(state);
  commitBeam(state, state._fortressAxis, state._fortressSign);
}

// A known fortress position outranks quadrant statistics: sitesAdd stamps
// sites.json on every brick/spawner sighting (a caller may also pin
// state._fortressSite), so inside ~112m the beam commits straight at the
// site — x-leg first while |dx|>|dz|, one cardinal plus the closing jog.
// The 24m dead-beam veto still applies: a heading that stranded the bot
// here is left to the normal picks until the mark is out of reach.
function siteBeam(bot, state) {
  const me = bot?.entity?.position;
  if (!me) return null;
  let site = state?._fortressSite;
  if (!site || !Number.isFinite(site.x) || !Number.isFinite(site.z)) {
    site = sitesLoad(bot, "fortress").sort((a, b) => distH(me, a) - distH(me, b))[0] || null;
  }
  if (!site || !Number.isFinite(site.x) || !Number.isFinite(site.z)) return null;
  const dx = site.x - me.x;
  const dz = site.z - me.z;
  if (Math.hypot(dx, dz) > 112) return null;
  const pick = Math.abs(dx) > Math.abs(dz) ? { axis: "x", sign: dx >= 0 ? 1 : -1 } : { axis: "z", sign: dz >= 0 ? 1 : -1 };
  const dm = memOf(state || {})._beamDead?.[`${pick.axis},${pick.sign}`];
  if (dm && Math.hypot(dm.x - me.x, dm.z - me.z) < 24) return null;
  return pick;
}

// Re-impose the committed beam on the live heading. Never rotates — a
// still-dead beam gets one more honest run; steerAway is the rotation gate.
// iter22: `site` may arrive pre-computed so the caller's own probe shares
// the one sites.json read a step instead of a second one.
function ensureBeam(bot, state, site) {
  const b = state._fortressBeam;
  const valid = b && (b.axis === "x" || b.axis === "z") && (b.sign === 1 || b.sign === -1);
  // Ground truth beats the pocket math: a site inside ~112m re-aims even a
  // live beam; only the heading already matching it is left alone.
  site = site === undefined ? siteBeam(bot, state) : site;
  if (site && (!valid || b.axis !== site.axis || b.sign !== site.sign)) {
    commitBeam(state, site.axis, site.sign);
    return state._fortressBeam;
  }
  if (!valid) {
    const pick = beamExit(bot, state);
    commitBeam(state, pick.axis, pick.sign);
    return state._fortressBeam;
  }
  state._fortressAxis = b.axis;
  state._fortressSign = b.sign;
  return b;
}

// End-of-step accounting: >=6m net along the beam clears the dead count;
// anything less stacks toward the four-step rotation steerAway performs.
function noteBeamProgress(bot, state, from) {
  const b = state._fortressBeam;
  const p = bot?.entity?.position;
  if (!b || !p || !from) return;
  const d = b.axis === "x" ? (p.x - from.x) * b.sign : (p.z - from.z) * b.sign;
  state._beamBlock = d >= 6 ? 0 : Math.min(12, (state._beamBlock || 0) + 1);
  // iter22: quadrant-sweep accounting. The leg counter is the signed
  // projection of the step's travel on the beam axis — lateral wiggle
  // (sidesteps, drift hops) never feeds it, a knockback honestly
  // un-counts. Sign flips on either world axis record which zero lines
  // this leg already crossed; sweepTurnDir reads that at the turn.
  state._sweepDist = Math.max(0, (state._sweepDist || 0) + d);
  const prev = state._sweepPrev;
  if (prev) {
    if (!(state._sweepCross instanceof Set)) state._sweepCross = new Set();
    if (Math.sign(prev.x) !== Math.sign(p.x)) state._sweepCross.add("x");
    if (Math.sign(prev.z) !== Math.sign(p.z)) state._sweepCross.add("z");
  }
  state._sweepPrev = { x: p.x, z: p.z };
}

// ── iter22: quadrant sweep ─────────────────────────────────────────────
// The committed beam walks fixed-length legs; a leg that reaches its
// length with no fortress site in reach turns the run 90°. Legs go
// 220, then 240, then 360 onward — enough to cross a quadrant cell per
// turn without pinning the run on one ray for the whole leg.
const SWEEP_LEGS = [220, 240, 360];

// Turn pick: the cardinal whose walk crosses the nearer still-uncrossed
// zero line (x=0 or z=0 — the quadrant boundaries fortresses generate
// around). The nearer axis is the coordinate with the smaller |value|;
// when this leg already crossed that line (_sweepCross) the other axis
// takes the turn instead — no U-turn back through the tunnel just made.
// The sign walks TOWARD zero; already on the line (~|c|<1) keeps a
// deterministic +1. A pick that reproduces the current heading is
// swapped to the other axis toward its own zero.
function sweepTurnDir(bot, state) {
  const p = bot.entity?.position;
  const b = state._fortressBeam || {};
  const crossed = state._sweepCross instanceof Set ? state._sweepCross : new Set();
  let axis = Math.abs(p.x) <= Math.abs(p.z) ? "x" : "z";
  if (crossed.has(axis)) axis = axis === "x" ? "z" : "x";
  const coord = axis === "x" ? p.x : p.z;
  let sign = coord > 0 ? -1 : 1;
  if (axis === b.axis && sign === b.sign) {
    axis = axis === "x" ? "z" : "x";
    const c2 = axis === "x" ? p.x : p.z;
    sign = c2 > 0 ? -1 : 1;
  }
  return { axis, sign };
}

// Fired every step after ensureBeam — while no site is pinned, a walked
// leg commits the next sweep heading (rotateBeam-compatible cardinals,
// dead-beam marks within 24m vetoed). Any heading change resets
// _sweepDist inside commitBeam, so the leg counter is self-cleaning.
function sweepBeamTurn(bot, state, log, site) {
  const b = state._fortressBeam;
  const p = bot?.entity?.position;
  if (!b || !p) return;
  // A known site outranks the sweep — the beam belongs to the approach.
  // `site` may be pre-computed by the caller (one sitesLoad a step).
  if (state._fortressSite || (site === undefined ? siteBeam(bot, state) : site)) return;
  const need = SWEEP_LEGS[Math.min(state._sweepLegIdx || 0, SWEEP_LEGS.length - 1)];
  // iter25 (run 27 hit x=243 on a 220m leg without turning): the leg
  // meter is primary-axis progress measured from the leg START, not the
  // accumulating odometer — commitBeam churn from cavern detours kept
  // zeroing _sweepDist mid-leg and the 90° turn sailed past. _sweepFrom
  // survives a transient detour: a beam sitting on a different heading
  // only pauses the count, and resuming the leg reads the full projected
  // progress at once. A beam that holds another heading >=30m of its own
  // travel (or ~8 straight steps) is a real course change — the leg
  // re-bases where that heading committed, reconstructed from _sweepDist
  // (which still resets per changed commitBeam).
  const walked = state._sweepDist || 0;
  let legFrom = state._sweepFrom;
  const rebase = () => ({
    axis: b.axis,
    sign: b.sign,
    x: p.x - (b.axis === "x" ? walked * b.sign : 0),
    z: p.z - (b.axis === "z" ? walked * b.sign : 0),
  });
  if (!legFrom || !Number.isFinite(legFrom.x) || !Number.isFinite(legFrom.z)) {
    legFrom = state._sweepFrom = rebase();
  } else if (legFrom.axis !== b.axis || legFrom.sign !== b.sign) {
    state._sweepOff = (state._sweepOff || 0) + 1;
    if (walked < 30 && (state._sweepOff || 0) < 8) return; // transient detour — the leg is paused, not restarted
    legFrom = state._sweepFrom = rebase();
  }
  state._sweepOff = 0;
  const done = Math.max(0, b.axis === "x" ? (p.x - legFrom.x) * b.sign : (p.z - legFrom.z) * b.sign);
  if (done < need) return;
  const fmt = (a, s) => `${s > 0 ? "+" : "-"}${String(a).toUpperCase()}`;
  const from = fmt(b.axis, b.sign);
  const dead = memOf(state)._beamDead || {};
  const deadNear = (a, s) => {
    const dm = dead[`${a},${s}`];
    return dm && Math.hypot(dm.x - p.x, dm.z - p.z) < 24;
  };
  const pick = sweepTurnDir(bot, state);
  const other = pick.axis === "x" ? "z" : "x";
  const oc = other === "x" ? p.x : p.z;
  const cands = [
    pick,
    { axis: pick.axis, sign: -pick.sign },
    { axis: other, sign: oc > 0 ? -1 : 1 },
    { axis: other, sign: oc > 0 ? 1 : -1 },
  ];
  const next = cands.find((c) => !(c.axis === b.axis && c.sign === b.sign) && !deadNear(c.axis, c.sign));
  if (next) commitBeam(state, next.axis, next.sign);
  else rotateBeam(bot, state); // every cardinal marked here — fresh-cell pick
  const nb = state._fortressBeam;
  state._sweepLegIdx = (state._sweepLegIdx || 0) + 1;
  // The new leg starts at the turn point — iter25's primary-axis meter
  // re-bases on the committed heading so a detour can never stretch it.
  state._sweepFrom = { axis: nb.axis, sign: nb.sign, x: p.x, z: p.z };
  state._sweepOff = 0;
  if (nb.axis === b.axis && nb.sign === b.sign) {
    // The rotation handed back the same heading — reset the counter so
    // the check re-arms on distance, not on the next step.
    state._sweepDist = 0;
  }
  log?.(`[nether] sweep leg ${from} done ${Math.round(done)} -> turn ${fmt(nb.axis, nb.sign)}`);
}

// Cross-beam drift: a cavern fall/knock slid the run off the beam line.
// Over 20m out, on solid footing, either hop back toward the line one
// lateral run a step (drift <= 32m — cheap, keeps the sweep geometry)
// or adopt the parallel line when the walk back costs more than it
// saves. Six hops without closing adopts the line too — the canyon and
// the beam can fight forever otherwise.
async function driftFix(bot, mcData, state, log, deadline) {
  const b = state._fortressBeam;
  const p = bot.entity?.position;
  if (!b || !p) return null;
  if (!Number.isFinite(b.cross)) {
    b.cross = b.axis === "x" ? p.z : p.x; // lazily stamp the line on first sight
    return null;
  }
  const cross = b.axis === "x" ? p.z : p.x;
  const drift = cross - b.cross;
  if (Math.abs(drift) <= 20) {
    state._driftHops = 0;
    return null;
  }
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (!standableFloor(blockAt(bot, x, y - 1, z))) return null; // still falling — recovery first
  const adopt = (why) => {
    const old = b.cross;
    commitBeam(state, b.axis, b.sign); // same heading, fresh beam object
    state._fortressBeam.cross = b.axis === "x" ? p.z : p.x;
    log?.(`[nether] sweep drift ${drift > 0 ? "+" : ""}${Math.round(drift)} -> adopt ${b.axis} line ${Math.round(old)}->${Math.round(cross)} ${why}`);
    return null;
  };
  if (Math.abs(drift) > 32 || (state._driftHops || 0) >= 6) return adopt(Math.abs(drift) > 32 ? ">32m" : "hops");
  const sx = b.axis === "x" ? 0 : drift > 0 ? -1 : 1;
  const sz = b.axis === "x" ? (drift > 0 ? -1 : 1) : 0;
  for (const r of [6, 4, 2]) {
    if (r > Math.abs(drift)) continue;
    const cx = x + sx * r;
    const cz = z + sz * r;
    if (cellHazard(bot, cx, y, cz) || lavaGoal(bot, cx, y, cz)) continue;
    if (!standableFloor(blockAt(bot, cx, y - 1, cz))) continue;
    const feet = blockAt(bot, cx, y, cz);
    const head = blockAt(bot, cx, y + 1, cz);
    if ((feet && !isAir(feet) && feet.boundingBox === "block") || (head && !isAir(head) && head.boundingBox === "block")) continue;
    if (!pathStandable(bot, x, y, z, cx, y, cz)) continue;
    if (Date.now() > deadline - 1800) return null;
    const ok = await safeGoto(bot, mcData, cx, y, cz, 1, deadline).catch(() => false);
    const np = bot.entity?.position;
    if (ok && np && Math.floor(np.x) === cx && Math.floor(np.z) === cz) {
      state._driftHops = (state._driftHops || 0) + 1;
      state._beamBlock = 0; // deliberate lateral work, not a stalled beam
      log?.(`[nether] sweep drift ${drift > 0 ? "+" : ""}${Math.round(drift)} -> hop ${sx},${sz} #${state._driftHops}`);
      return travelDone(log, `fortress driftfix ${axisOf(state) || "x"} y=${y}`);
    }
  }
  return adopt("blocked");
}

// Ceiling cells a re-rise may stand under: y+1..y+3 over the stand cell
// all verified open (air or a non-solid, never hot, never an unseen
// chunk) — the pole only re-arms under a genuinely open ceiling.
function openCeiling(bot, x, y, z) {
  for (let dy = 1; dy <= 3; dy++) {
    const b = blockAt(bot, x, y + dy, z);
    if (!b) return false;
    if (hotKind(b)) return false;
    if (!isAir(b) && b.boundingBox === "block") return false;
  }
  return true;
}

// iter22: the rise-pinned escape. Instead of poling forever under a
// ledge overhang, walk 6-8m sideways over standable floor to a cell
// with an open ceiling — beam direction first, then its opposite, then
// the two perpendiculars. Returns true only on a verified >=4.5m move.
async function riseSidestep(bot, mcData, state, deadline) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const ax = axisOf(state) || "x";
  const sg = signOf(state);
  const f = ax === "x" ? [sg, 0] : [0, sg];
  const dirs = [f, [-f[0], -f[1]], ax === "x" ? [0, 1] : [1, 0], ax === "x" ? [0, -1] : [-1, 0]];
  for (const [dx, dz] of dirs) {
    for (const r of [8, 7, 6]) {
      const cx = x + dx * r;
      const cz = z + dz * r;
      for (const cy of [y, y - 1, y + 1]) {
        if (!openCeiling(bot, cx, cy, cz)) continue;
        if (!standableFloor(blockAt(bot, cx, cy - 1, cz))) continue;
        if (cellHazard(bot, cx, cy, cz) || lavaGoal(bot, cx, cy, cz)) continue;
        if (!pathStandable(bot, x, y, z, cx, cy, cz)) continue;
        if (Date.now() > deadline - 1800) return false;
        const ok = await safeGoto(bot, mcData, cx, cy, cz, 1, deadline).catch(() => false);
        const np = bot.entity?.position;
        if (ok && np && Math.floor(np.x) === cx && Math.floor(np.z) === cz && distH(np, p) >= 4.5) return true;
      }
    }
  }
  return false;
}

// Walked-cell memory: an 8m cell stays "seen" for the whole nether leg.
// steerAway prefers the cardinal whose 24m ray has the most unseen cells —
// without it the turn90 cycle spins inside a ~20m patch until the stall
// watchdog kills the run (042830 circled x -28..-12, z 32..49).
function noteFortCell(bot, state) {
  const p = bot?.entity?.position;
  if (!p || !state || typeof state !== "object") return;
  if (!(state._fortSeen instanceof Set)) state._fortSeen = new Set();
  state._fortSeen.add(`${Math.floor(p.x) >> 3},${Math.floor(p.z) >> 3}`);
  if (state._fortSeen.size > 600) {
    state._fortSeen = new Set([...state._fortSeen].slice(-300));
  }
}

// Lava / water / void at the face is handled INSIDE the run — lane shift,
// bore, deck, stair, dive — not by re-aiming it. The committed beam holds
// axis+sign until _beamBlock counts four straight steps that moved <6m
// along it; only then does the steer rotate the beam once (freshest
// cardinal, +X on ties) and hand the new heading another four steps.
function steerAway(bot, state) {
  state._fortressTurns = (state._fortressTurns || 0) + 1;
  ensureBeam(bot, state);
  // a site-pinned beam never rotates off the known heading — the fresh-cell
  // pick below is for steering with no recorded fortress position
  if (siteBeam(bot, state)) return;
  // iter79 run-98: siteBeam's 112m window returns null while reason=far
  // (distXZ 128). Oscillation "roof retarget" then rotateBeam/turn90'd the
  // committed beam back down the dug corridor. The roof highway owns that
  // heading and switches to the other closing axis; do not spin here.
  const pinned = state._fortressSite;
  const yPin = bot?.entity?.position?.y ?? 0;
  if (pinned && Number.isFinite(pinned.x) && Number.isFinite(pinned.z) && yPin >= 92) return;
  // iter80 run-99: with no site, oscillation "roof retarget" still
  // rotateBeam'd the highway and the bypass flipped x/z for four minutes
  // on one cell. The roof heading owner switches axes; do not spin here.
  if (state._roofMode && yPin >= 92) return;
  if ((state._beamBlock || 0) >= 4) rotateBeam(bot, state);
}

// Two dead headings means the beam game has run out of legal moves on this
// level — escalate to the y~106 roof highway (nether-roof.js). The ledge
// counters are cleared with it: a stale _voidMiss/_hemmed must not bleed
// the roof leg back into tunnelVoidExit's escape math.
function escalateRoof(mem) {
  if (Object.keys(mem._beamDead || {}).length >= 2) {
    mem._roofMode = true;
    mem._voidMiss = 0;
    mem._hemmed = 0;
  }
}

function dirOrder(state) {
  const axis = state._fortressAxis === "z" ? "z" : "x";
  const sign = signOf(state);
  const primary = axis === "z" ? [0, sign] : [sign, 0];
  const all = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  return [primary, ...all.filter(([dx, dz]) => dx !== primary[0] || dz !== primary[1])];
}

function halt(bot) {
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
}

async function digSolid(bot, mcData, x, y, z, deadline, allowFortress = false, digOpts = {}) {
  const block = blockAt(bot, x, y, z);
  // Missing chunk stays put. Air is already clear.
  if (!block) return false;
  if (isAir(block)) return true;
  // Ordinary shaft/roof digs keep the old no-quarry rule for fortress brick.
  // fortressMicroStep is the sole caller with allowFortress=true; its own
  // narrower approachDiggable list still excludes spawner, chest, obsidian,
  // bedrock, fluids, fire, and every non-structure block class.
  if (!diggable(block) && !(allowFortress && approachDiggable(block))) return false;
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (hotKind(blockAt(bot, x + ox, y, z + oz)) === "lava") return false;
  }
  if (Date.now() > deadline - 1200) return false;
  // iter24 sword-dig guard: no pick seats means the dig rides whatever is
  // held — the kit's blade — and the action's harvest gate refuses firm
  // cells outright ("cannot harvest basalt with stone_sword") while a
  // landing dig still pays sword durability for zero drops. A sword in
  // the bag (or already in hand) with no pick gets one recraft shot via
  // the nether-gold helper (lazy import, same contract as the
  // nether-roof.js pulls above), then refuses: the step re-enters next
  // call with a pick seated, or the caller's miss counter escalates the
  // leg. A truly bare hand still digs — the same fist-tunnel hatch the
  // action layer's forceDig/starving digs keep open.
  if (softRockPickProtectionReady(bot, block?.name) && (bot._netherSoftPickProtectAt || 0) <= Date.now()) {
    bot._netherSoftPickProtectAt = Date.now() + 8000;
    try {
      const { ensureNetherPick } = await import("./nether-gold.js");
      if (typeof ensureNetherPick === "function") {
        await ensureNetherPick(bot, mcData, null, null).catch(() => null);
      }
    } catch {}
  }
  if (
    !(await equipPickFor(bot, block?.name)) &&
    (/_sword$/.test(bot.heldItem?.name || "") || invItems(bot).some((i) => /_sword$/.test(i?.name || "") || (/^(diamond|netherite)_pickaxe$/.test(i?.name || "") && preciousPickReserved(i, block?.name))))
  ) {
    try {
      const { ensureNetherPick } = await import("./nether-gold.js");
      if (typeof ensureNetherPick === "function") {
        await ensureNetherPick(bot, mcData, null, null).catch(() => null);
      }
    } catch {
      /* pick helper is best-effort */
    }
    return null;
  }
  const left = Math.max(1500, Math.min(5000, deadline - Date.now()));
  const run = executeAction(
    bot,
    { type: "dig", x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), timeoutMs: left, noVacuum: digOpts?.noVacuum === true },
    mcData
  ).catch(() => ({ ok: false }));
  // A fullRoof dig must notice a cube that hops in mid-swing. Other digs
  // keep the single await — the watch flag is set only by the climb.
  const r = bot._climbMagmaWatch ? await raceClimbWatch(bot, run) : await run;
  if (r?.aborted) return false;
  bot._lastDigMsg = r?.message || (r?.ok === false ? "ok:false" : "threw");
  const after = blockAt(bot, x, y, z);
  return r?.ok !== false && (!after || isAir(after) || !diggable(after));
}

// A floor cell can be locally valid and still be the last block before a
// lethal shelf edge. The mover treats such a cell as exposed when the
// next column along the travel bearing — plus the swept corner columns
// for diagonal motion — has no support at feet-1/feet-2 and then either drops three
// or more air cells or meets heat below. Entering it is legal only under
// held sneak with a full horizontal settle before control is handed on.
function cliffExposedColumn(bot, x, y, z) {
  for (const oy of [1, 2]) {
    const support = blockAt(bot, x, y - oy, z);
    if (standableFloor(support) && !hotKind(support)) return false;
  }
  let openAir = 0;
  for (let yy = y - 1; yy >= y - 7; yy--) {
    const b = blockAt(bot, x, yy, z);
    if (hotKind(b)) return true;
    if (standableFloor(b)) return openAir >= 3;
    openAir++;
  }
  return openAir >= 3;
}

function fortressNearbyCliffEdge(bot, radius = 1.5) {
  const p = bot?.entity?.position;
  if (!p) return null;
  const bx = Math.floor(p.x);
  const by = Math.floor(p.y);
  const bz = Math.floor(p.z);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue;
      const x = bx + dx;
      const z = bz + dz;
      const hd = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z);
      if (!Number.isFinite(hd) || hd > radius + 0.05) continue;
      if (cliffExposedColumn(bot, x, by, z)) return { x, y: by, z, hd };
    }
  }
  return null;
}

function fortressHaltAtCliff(bot, reason = "edge-refusal") {
  const edge = fortressNearbyCliffEdge(bot, 1.5);
  if (!edge) return false;
  const now = Date.now();
  try {
    bot._fortressEdgeHalt = { reason: String(reason || "edge-refusal").slice(0, 60), x: edge.x, y: edge.y, z: edge.z, at: now };
  } catch {}
  try {
    bot.pathfinder?.setGoal?.(null);
  } catch {}
  try {
    bot.clearControlStates?.();
  } catch {}
  if (now - Number(bot?._fortressEdgeSneakAt || 0) >= 300) {
    try {
      bot._fortressEdgeSneakAt = now;
    } catch {}
    try {
      bot.setControlState?.("sneak", true);
      const t = setTimeout(() => {
        try {
          bot.setControlState?.("sneak", false);
        } catch {}
      }, 520);
      if (t?.unref) t.unref();
    } catch {}
  }
  return true;
}

function diagonalCornerDetail(bot, fromPos, tx, ty, tz) {
  if (!fromPos) return { veto: false, corners: [] };
  const fx = Math.floor(fromPos.x);
  const fz = Math.floor(fromPos.z);
  const dx = tx - fx;
  const dz = tz - fz;
  if (Math.abs(dx) !== 1 || Math.abs(dz) !== 1) return { veto: false, corners: [] };
  const corners = [];
  let veto = false;
  for (const [cx, cz] of [[fx + dx, fz], [fx, fz + dz]]) {
    const cliff = cliffExposedColumn(bot, cx, ty, cz);
    let wall = false;
    for (const yy of [ty, ty + 1]) {
      const b = blockAt(bot, cx, yy, cz);
      if (b && !isAir(b) && b.boundingBox === "block") wall = true;
    }
    if (cliff || wall) veto = true;
    corners.push({ x: cx, z: cz, dx: cx - fx, dz: cz - fz, cliff, wall });
  }
  return { veto, corners };
}

function diagonalCornerVeto(bot, fromPos, tx, ty, tz) {
  return diagonalCornerDetail(bot, fromPos, tx, ty, tz).veto;
}

function xzCycleInfo(trail) {
  if (!Array.isArray(trail) || trail.length < 8) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const seen = new Set();
  for (const q of trail) {
    minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
    minZ = Math.min(minZ, q.z); maxZ = Math.max(maxZ, q.z);
    seen.add(`${q.x},${q.z}`);
  }
  const first = trail[0];
  const last = trail[trail.length - 1];
  return {
    bbox: Math.max(maxX - minX, maxZ - minZ),
    unique: seen.size,
    repeats: trail.length - seen.size,
    net: Math.hypot(last.x - first.x, last.z - first.z),
  };
}

function fallShockBan(mem, p, dx, dz) {
  const fs = mem?._fallShock;
  if (!fs || !p || Date.now() > (fs.until || 0)) return false;
  if (Math.hypot(p.x - fs.x, p.z - fs.z) > 18) return false;
  const fl = Math.hypot(fs.vx, fs.vz);
  const bl = Math.hypot(dx, dz);
  if (!fl || !bl) return false;
  return (dx * fs.vx + dz * fs.vz) / (fl * bl) > 0.35;
}

function cornerDeadKey(fx, fz, tx, tz) {
  return `${fx},${fz}->${tx},${tz}`;
}

function isCliffExposedCell(bot, tx, ty, tz, dir = null) {
  const dirs = [];
  const push = (dx, dz) => {
    if (!dx && !dz) return;
    dx = Math.sign(dx);
    dz = Math.sign(dz);
    if (!dirs.some((d) => d[0] === dx && d[1] === dz)) dirs.push([dx, dz]);
  };
  const rawX = dir ? Math.sign(dir.dx ?? dir[0] ?? 0) : 0;
  const rawZ = dir ? Math.sign(dir.dz ?? dir[1] ?? 0) : 0;
  if (rawX || rawZ) {
    // Directional exposure: a long shelf may have void on its side for
    // hundreds of safe meters; that must not slow every step. The lethal
    // case is the next column along the travel vector. Diagonal motion also
    // sweeps its two cardinal corner columns, matching the corner-cut rule.
    push(rawX, rawZ);
    if (rawX && rawZ) {
      push(rawX, 0);
      push(0, rawZ);
    }
  } else {
    for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) push(d[0], d[1]);
  }
  for (const [dx, dz] of dirs) {
    if (cliffExposedColumn(bot, tx + dx, ty, tz + dz)) return true;
  }
  return false;
}

function exposedAhead(bot, x, y, z, dx, dz) {
  if (!dx && !dz) return false;
  return cliffExposedColumn(bot, x + Math.sign(dx), y, z + Math.sign(dz));
}

function exposedStepDownVeto(bot, fromY, x, y, z, dx, dz) {
  return y < Math.floor(fromY) && exposedAhead(bot, x, y, z, dx, dz);
}

function deepShaftColumn(bot, x, y, z) {
  for (const oy of [1, 2]) {
    const support = blockAt(bot, x, y - oy, z);
    if (standableFloor(support) && !hotKind(support)) return false;
  }
  let openAir = 0;
  for (let yy = y - 1; yy >= y - 7; yy--) {
    const b = blockAt(bot, x, yy, z);
    // Open lava is lethal at any depth. The basalt shoreline can carry only
    // two air cells over the y=31 sea; treating that as a harmless 1-2 block
    // drop lets a walker build enough speed to overshoot the one-cell lip.
    if (hotKind(b)) return true;
    if (standableFloor(b)) return openAir >= 3;
    openAir++;
  }
  return openAir >= 3;
}

function movementCliffEdge(bot, x, y, z, dir) {
  if (isCliffExposedCell(bot, x, y, z, dir)) return true;
  const dx = Math.sign(dir?.dx ?? 0);
  const dz = Math.sign(dir?.dz ?? 0);
  return !!(dx || dz) && deepShaftColumn(bot, x + dx * 2, y, z + dz * 2);
}

async function settleInsideCell(bot, tx, ty, tz, timeoutMs = 900) {
  const until = Date.now() + timeoutMs;
  let settled = false;
  while (Date.now() < until) {
    halt(bot);
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* best effort */
    }
    const p = bot.entity?.position;
    if (!p) break;
    const v = bot.entity?.velocity || {};
    const hs = Math.hypot(v.x || 0, v.z || 0);
    const centered =
      Math.abs(p.x - (tx + 0.5)) <= 0.38 &&
      Math.abs(p.z - (tz + 0.5)) <= 0.38 &&
      Math.abs(p.y - ty) <= 1.2;
    if (centered && hs <= 0.12) {
      settled = true;
      break;
    }
    await sleep(45);
  }
  return settled;
}

function blazePackControlledMoveOpts(opts = null) {
  return opts?.spawnerTarget === true || opts?.blazePackControlledSpawnerApproach === true
    ? { blazePackControlledSpawnerApproach: true }
    : null;
}

async function safeGoto(bot, mcData, x, y, z, range, deadline, open = true, moveOpts = null) {
  const hp0 = Number(bot?.health ?? 20);
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const p0 = bot.entity?.position;
  const fromY = p0?.y ?? iy;
  const stepDir = p0 ? { dx: Math.sign(ix + 0.5 - p0.x), dz: Math.sign(iz + 0.5 - p0.z) } : null;
  if (diagonalCornerVeto(bot, p0, ix, iy, iz)) return false;
  const cliffEdge = movementCliffEdge(bot, ix, iy, iz, stepDir);
  if (fromY - iy > 3) return false;
  if (lavaGoal(bot, ix, iy, iz)) return false;
  const below = blockAt(bot, ix, iy - 1, iz);
  const feet = blockAt(bot, ix, iy, iz);
  const head = blockAt(bot, ix, iy + 1, iz);
  if (below?.name === "lava" || below?.name === "flowing_lava" || feet?.name === "lava") return false;
  if (open) {
    if (!standableFloor(below)) return false;
    if (hotKind(feet) || hotKind(head) || hotKind(below)) return false;
    if (feet && feet.boundingBox === "block" && !isAir(feet)) return false;
    if (head && head.boundingBox === "block" && !isAir(head)) return false;
  }
  if (stepDir && exposedStepDownVeto(bot, fromY, ix, iy, iz, stepDir.dx, stepDir.dz)) return false;
  const left = deadline - Date.now();
  if (left < 700) return false;
  if (cliffEdge) {
    try {
      bot.setControlState("sprint", false);
      bot.setControlState("sneak", true);
    } catch {
      /* movement controls are best-effort in mocked/dead sessions */
    }
  }
  // run_20261121_0115: the tunnel leg stepped onto a crust edge and the goto
  // kept walking a 19-block fall into the lava sea. Abort the path the
  // moment the bot drops below the planned level or touches lava — a 3m
  // slip is recoverable, the sea is not.
  let aborted = false;
  const watch = setInterval(() => {
    const p = bot.entity?.position;
    if (!p) return;
    // iter178: real damage during the step (an enderman -7 on a spawner
    // flank scan) cancels the walk at once instead of riding the remaining
    // 6-8s timeout blind.
    if (typeof bot?.health === "number" && bot.health < hp0) {
      aborted = true;
      halt(bot);
      return;
    }
    if (p.y < fromY - 3.2 || bot.entity?.isInLava) {
      aborted = true;
      halt(bot);
    }
  }, 90);
  let r;
  let directCliffStep = false;
  try {
    directCliffStep =
      cliffEdge &&
      p0 &&
      Math.floor(p0.y) === iy &&
      Math.hypot(ix + 0.5 - p0.x, iz + 0.5 - p0.z) <= 1.8;
    const localCliffStep =
      cliffEdge &&
      p0 &&
      iy <= Math.floor(p0.y) &&
      Math.hypot(ix + 0.5 - p0.x, iz + 0.5 - p0.z) <= 1.8;
    if (localCliffStep && !directCliffStep) return false;
    const gotoRun = directCliffStep
      ? sneakStepTo(bot, ix, iy, iz, Math.min(3200, left)).then((ok) => ({ ok })).catch(() => ({ ok: false }))
      : executeAction(
          bot,
          {
            type: "goto",
            x: ix,
            y: iy,
            z: iz,
            range,
            timeoutMs: Math.max(1000, Math.min(12000, left)),
            ...(moveOpts?.blazePackControlledSpawnerApproach === true ? { blazePackControlledSpawnerApproach: true } : {}),
          },
          mcData
        ).catch(() => ({ ok: false }));
    r = bot._climbMagmaWatch ? await raceClimbWatch(bot, gotoRun) : await gotoRun;
    if (r?.aborted) return false;
  } finally {
    clearInterval(watch);
    if (cliffEdge && !directCliffStep) {
      await settleInsideCell(bot, ix, iy, iz, 900).catch(() => false);
      try {
        bot.setControlState("sneak", false);
      } catch {
        /* best effort */
      }
    }
  }
  // iter178: the hit can land between the last watcher tick and the goal
  // resolving (or while a short cliff step reports success) — still refuse.
  if (typeof bot?.health === "number" && bot.health < hp0) {
    aborted = true;
    halt(bot);
  }
  if (aborted) return false;
  return r?.ok !== false;
}

function pathStandable(bot, x0, y0, z0, x1, y1, z1) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0)));
  let prevY = y0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = Math.round(x0 + (x1 - x0) * t);
    const z = Math.round(z0 + (z1 - z0) * t);
    const y = Math.round(y0 + (y1 - y0) * t);
    if (prevY - y > 3) return false;
    if (lavaGoal(bot, x, y, z)) return false;
    const floor = blockAt(bot, x, y - 1, z);
    const feet = blockAt(bot, x, y, z);
    if (hotKind(feet) || hotKind(floor)) return false;
    // The fortress cell itself may be the solid brick — earlier samples
    // are the walk, and those need a real floor.
    if (i < steps && !standableFloor(floor)) return false;
    prevY = y;
  }
  return true;
}

function travelDone(log, message) {
  log?.(`[nether] ${message}`);
  return { ok: true, phase: "blaze", message };
}

async function horizonClimb(bot, mcData, state, log, deadline) {
  const pos = bot.entity.position;
  const x = Math.floor(pos.x);
  const y = Math.floor(pos.y);
  const z = Math.floor(pos.z);
  const yMsg = pos.y | 0;
  const mem = memOf(state);
  // A column already banned for an empty rise must not be climbed again
  // after relocate clears. The upper crust (y>=88) keeps its own exits.
  if (pos.y < 88 && stuckRiseColumn(mem, x, z)) {
    const again = await commitRiseAbort(bot, mem, log, mcData, deadline);
    if (again) return again;
  }
  // Run 103's first minute: the shell on the north lip was the only up
  // stair, so the bot pillared on the portal apron. Step off the mouth
  // before that search when a level cardinal is open.
  if (pos.y < 56) {
    const apron = await apronLevelExit(bot, mcData, mem, log, deadline).catch(() => null);
    if (apron) return apron;
  }
  // A neighboring cell of a banned dome is the same dead cap. Do not stair
  // back up it; the abort either poles a clean shaft or descends.
  if (pos.y < 88 && pos.y >= 56 && inRiseDome(mem, x, z) && localClimbColumn(bot, x, y, z).roofGap) {
    const again = await commitRiseAbort(bot, mem, log, mcData, deadline);
    if (again) return again;
  }
  // iter35 run-43/44: the beamdead/trailback claims below call here() but
  // it only ever existed as tunnelVoidExit's local — a ReferenceError the
  // moment either branch fired. Same spot-formatting helper, local copy.
  const here = () => {
    const p = bot.entity?.position;
    return `${axisOf(state) || "x"} ${p ? Math.floor(p.x) : "?"},${p ? Math.floor(p.z) : "?"} y=${p ? Math.floor(p.y) : "?"}`;
  };
  // iter34 run-43: every cell stood on during horizon legs is proven
  // floor — the trail back is the last exit when a crust cell is boxed
  // (no wall 16m, no stock, void below). 64 cells, dedupe same-column.
  {
    const t = Array.isArray(mem._safeTrail) ? mem._safeTrail : (mem._safeTrail = []);
    const tl = t[t.length - 1];
    if ((!tl || tl.x !== x || tl.z !== z) && standableFloor(blockAt(bot, x, y - 1, z))) {
      t.push({ x, y, z });
      if (t.length > 64) t.shift();
    }
  }
  // iter26: an armed escape owns the climb — cliffShaftEscape latched
  // _sealedRise, so the pole keeps going strictly inside the shaft to
  // the 114-118 band instead of re-entering the ledge dispatch below.
  if (memOf(state)._sealedRise && pos.y < SHAFT_TARGET) {
    const sr = await sealedRiseContinue(bot, mcData, state, log, deadline).catch(() => null);
    if (sr) return sr;
    memOf(state)._sealedRise = null; // real veto — fall back to dispatch
  }
  // The traversal band is 54..68 with a 58..66 cruise — anything under
  // BAND_LO climbs, anything over descends toward it. The run-112 stair
  // from y=100 to y=85 was this descent after the roof valve cleared
  // _roofMode; the valve keeps the climb (iter93). This stair stays.
  const up = pos.y < BAND_LO;
  let best = null;
  let bestScore = 99;
  let bestI = 99;
  const dirs = dirOrder(state);
  for (let i = 0; i < dirs.length; i++) {
    const [dx, dz] = dirs[i];
    const destY = up ? y + 1 : y - 1;
    if (y - destY > 3) continue;
    if (cellHazard(bot, x + dx, destY, z + dz)) continue;
    if (lavaGoal(bot, x + dx, destY, z + dz)) continue;
    // run 101157: a step down commits only after the landing's 3x3 skirt
    // clears — lava/fire or a void drop >2 under it vetoes the cell.
    if (destY < y && !dropSafe(bot, x + dx, destY, z + dz)) continue;
    const floor = blockAt(bot, x + dx, destY - 1, z + dz);
    const feet = blockAt(bot, x + dx, destY, z + dz);
    const head = blockAt(bot, x + dx, destY + 1, z + dz);
    if (!standableFloor(floor)) continue;
    if (hotKind(feet) || hotKind(head)) continue;
    const solids = [feet, head].filter((b) => b && !isAir(b));
    if (solids.length && lavaNearTunnel(bot, x + dx, destY, z + dz)) continue;
    if (solids.some((b) => !diggable(b))) continue;
    const names = [feet?.name, head?.name, floor?.name];
    const prefer = names.some((n) => PREFERRED.test(n || ""));
    const score = prefer ? 0 : solids.length ? 1 : 2;
    if (score < bestScore || (score === bestScore && i < bestI)) {
      best = { dx, dz, destY };
      bestScore = score;
      bestI = i;
    }
  }
  if (!best) {
    // Pinned on a rim: every neighbor is lava/void/undiggable. Nerd-pole one
    // block of cover material so a direction can open next tick; when the
    // headroom is rock, dig it out first. If even the pole cannot go up
    // (bedrock cap), turn the heading so the next pass scans another face.
    // run 0906: 40+ pinned misses at (19,46,10) — a sealed rim still lets a
    // horizontal tunnel chew through the rim mass at this y. After six
    // misses the bore beats another refused pole.
    state._climbMiss = (state._climbMiss || 0) + 1;
    // run 101157 + iter22: a rise pinned three straight times counts from
    // y>=48 now — the 88 gate let a canyon floor at 83 spin ~3min. At the
    // third miss the bot sidesteps 6-8m to an open-ceiling cell (out from
    // under the overhang) and re-arms the pole there instead of instantly
    // accepting the level; two sidesteps without an opening accepts
    // _workY and the run goes horizontal.
    if (pos.y >= 48) {
      state._riseMiss = (state._riseMiss || 0) + 1;
      if (state._riseMiss >= 3 && !Number.isFinite(state._workY)) {
        if ((state._riseSteps || 0) < 2) {
          const stepped = await riseSidestep(bot, mcData, state, deadline).catch(() => false);
          state._riseSteps = (state._riseSteps || 0) + 1;
          if (stepped) {
            state._riseMiss = 0;
            state._climbMiss = 0; // real horizontal displacement, not a dead climb
            halt(bot);
            return travelDone(log, `fortress rise sidestep y=${yMsg}`);
          }
        }
        if ((state._riseSteps || 0) >= 2) {
          state._workY = Math.floor(pos.y);
          state._riseWhy = `worky:${Math.floor(pos.y)}`;
        }
      }
    }
    // iter22: while the sidestep budget is still live the tunnel leg
    // stays out of the pinned loop — it fires the moment _workY is
    // accepted (sidestepLive false), which IS the "go horizontal" half
    // of the bargain.
    const sidestepLive = pos.y >= 48 && !Number.isFinite(state._workY) && (state._riseSteps || 0) < 2;
    if (state._climbMiss >= 6 && !sidestepLive) {
      return fortressTunnel(bot, mcData, state, log, deadline);
    }
    // iter25 (runs 26/27): the nerd pole is the last-resort rise — on an
    // exposed lip the placed tread is the only floor and the jump is how
    // the run ends. Burrow 2-3 cells into the nearest rock face and let
    // the next step rise inside the sealed shaft; no face in reach means
    // steer, never an open-edge jump.
    // iter26 (run 28): below 110 the burrow is not the end of the leg —
    // cliffShaftEscape keeps the pole strictly inside the sealed shaft to
    // the 114-118 band, and only a proven floor with firm stock earns the
    // guarded open pole (1-block lip + hard center). At 110+ the refusal
    // flanks into solid netherrack instead. A refusal here counts toward
    // the three-strike active exit, kind floor-lock when the burrow's own
    // floor veto spoke.
    if (hasExposedCliff(bot)) {
      const inRock = pos.y < 110
        ? await cliffShaftEscape(bot, mcData, state, deadline).catch(() => false)
        : await cliffWallBurrow(bot, mcData, deadline, 8, state).catch(() => false);
      halt(bot);
      if (inRock) {
        state._climbMiss = 0; // real horizontal displacement into the wall
        return travelDone(log, `fortress burrow y=${yMsg}`);
      }
      noteLedgeRefusal(state, bot, state._burrowWhy === "floor-lock" ? "floor-lock" : "clifflen");
      const ledgeExit = await ledgeRefusalExit(bot, mcData, state, log, deadline).catch(() => null);
      if (ledgeExit) return ledgeExit;
      // iter33 run-42: 780 clifflen claims at (29,79,-7) — exposed cliff,
      // every escape dry, steerAway heading changes that never move. The
      // horizon stack is spent on this cell; beam-dead it and escalate —
      // the roof legs own a different refusal chain (alcove/bore/crust).
      const rec = mem._ledgeRefusals;
      if (rec && (rec.count || 0) >= 8 && pos) {
        mem._beamDead = mem._beamDead || {};
        mem._beamDead[`${axisOf(state) || "x"},${signOf(state)}`] = { x: pos.x, z: pos.z, t: Date.now() };
        mem._ledgeRefusals = null;
        // iter52 run-72/74: the beamdead is CORRECT up here — the spawn
        // pillar tops really do narrow out — but every continuation
        // yo-yos: the rise legs drag the bot back up before any descent
        // commits. At height inside the trap the answer is the committed
        // descent — one exclusive owner down to the walkable delta floor.
        if (pos.y >= 75 && pos.y < 108 && !mem._committedDescent) {
          mem._committedDescent = { x: Math.floor(pos.x), z: Math.floor(pos.z), until: Date.now() + 240000 };
          mem._relocate = null; // the descent owns the bot — no relocation tug-of-war
        }
        // iter34 run-43: a second beamdead at the same column means the
        // rotation found a boxed cell (no wall 16m, no stock, void below
        // — every escape honestly refused). Walk the proven trail back
        // toward the shaft mouth; the moved position breaks the freeze.
        const ck = `${x},${z}`;
        mem._beamDeadStreak = mem._beamDeadStreak?.k === ck ? { k: ck, n: mem._beamDeadStreak.n + 1 } : { k: ck, n: 1 };
        if (mem._beamDeadStreak.n >= 2) {
          noteTrapZone(mem, x, z); // iter40: the crust cell is inside a region trap
          const trail = Array.isArray(mem._safeTrail) ? mem._safeTrail : [];
          // iter35 run-43/44: the safeGoto walkback never moved — the
          // pathfinder's cost model cannot price thin crust the bot
          // already walked outward. Sneak held for the whole retreat;
          // per trail cell dig the feet/head clear, verify the floor,
          // then hop it direct: a short-deadline safeGoto first, and on
          // refusal a look+forward ~400ms with a jump pulse when the
          // cell sits +1. back++ counts verified arrivals only.
          try {
            bot.setControlState("sneak", true);
          } catch {
            /* controls gone */
          }
          let back = 0;
          for (let i = trail.length - 1; i >= 0 && back < 8 && Date.now() < deadline - 4000; i--) {
            const c = trail[i];
            const lp = bot.entity?.position;
            if (!c || !lp || Math.hypot(c.x + 0.5 - lp.x, c.z + 0.5 - lp.z) < 1.5) continue;
            if (Math.abs(c.y - Math.floor(lp.y)) > 2) continue;
            if (cellHazard(bot, c.x, c.y, c.z)) continue;
            let blocked = false;
            for (const dy of [0, 1]) {
              const b = blockAt(bot, c.x, c.y + dy, c.z);
              if (b && !isAir(b) && b.boundingBox === "block") {
                if (!(await digSolid(bot, mcData, c.x, c.y + dy, c.z, deadline).catch(() => false))) {
                  blocked = true;
                  break;
                }
              }
            }
            if (blocked || !standableFloor(blockAt(bot, c.x, c.y - 1, c.z))) continue; // broken road — skip
            const hopDl = Math.min(deadline - 3000, Date.now() + 1500); // short goto, outer 3s reserve held
            const ok = await safeGoto(bot, mcData, c.x + 0.5, c.y, c.z + 0.5, 0.8, hopDl).catch(() => false);
            const pre = bot.entity?.position;
            if (!ok && pre) {
              try {
                if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(c.x + 0.5, c.y + 0.8, c.z + 0.5), true);
                bot.setControlState("forward", true);
                if (c.y > Math.floor(pre.y)) bot.setControlState("jump", true);
              } catch {
                /* controls gone */
              }
              await sleep(400);
              try {
                bot.setControlState("forward", false);
                bot.setControlState("jump", false);
              } catch {
                /* controls gone */
              }
            }
            const q = bot.entity?.position;
            if (q && Math.hypot(q.x - c.x - 0.5, q.z - c.z - 0.5) < 1.5) back++;
            else break;
          }
          if (back > 0) {
            mem._beamDeadStreak = null;
            return travelDone(log, `fortress trailback ${back} ${here()}`);
          }
        }
        // iter37 run-49: trailback failed twice on this column (streak >= 3)
        // — the crust cell is a true dead end. Last resort: re-enter the
        // shaft the bot itself dug on the way up. Legal ONLY because the
        // trail proves the column below is the bot's own diggings (a cell
        // within 1.5m horizontal at lower y) — never an unknown void. Cap
        // 6 down per step; the drop lands on trail-proven floor.
        if ((mem._beamDeadStreak?.n || 0) >= 3) {
          const lp2 = bot.entity?.position;
          const tr2 = Array.isArray(mem._safeTrail) ? mem._safeTrail : [];
          const shaftCell = lp2 && tr2.find(
            (c) => Math.hypot(c.x + 0.5 - lp2.x, c.z + 0.5 - lp2.z) < 1.5 && c.y < Math.floor(lp2.y) - 1
          );
          if (shaftCell && Date.now() < deadline - 5000) {
            let sunk = 0;
            // dig the block directly under the feet, re-reading the position
            // each pass — as the floor opens the bot drops onto the next
            // crust layer and the loop continues, capped at 6 down.
            while (sunk < 6 && Date.now() < deadline - 3000) {
              const q = bot.entity?.position;
              if (!q) break;
              const cx = Math.floor(q.x);
              const cy = Math.floor(q.y) - 1;
              const cz = Math.floor(q.z);
              const b = blockAt(bot, cx, cy, cz);
              if (!b || hotKind(b)) break; // never dig into a hot column
              // iter39 run-52 DEATH RCA: the shaft interior is hollow all
              // the way down — breaking the crust dropped the bot 10m+ up
              // the open column ("fell from a high place"). Probe the
              // column BEFORE each bite: the first solid landing below the
              // dig cell must sit within 3 of the feet, or the drop is a
              // fall, not a descent. Deep shafts honestly refuse — the
              // crater descent is iter40's job.
              // count open cells BELOW the dig target — once the crust
              // block at cy is broken it joins the column, so the real
              // drop is openBelow + 1; fall damage starts at 4, keep <=3.
              let openBelow = 0;
              for (let py = cy - 1; py >= cy - 6; py--) {
                const pb = blockAt(bot, cx, py, cz);
                if (!pb || isAir(pb) || pb.boundingBox !== "block") openBelow++;
                else break;
              }
              if (openBelow + 1 > 3) break;
              if (!isAir(b) && b.boundingBox === "block" && diggable(b)) {
                if (!(await digSolid(bot, mcData, cx, cy, cz, deadline).catch(() => false))) break;
                sunk++;
                await sleep(200); // let the drop land before the next bite
                continue;
              }
              if (isAir(b)) {
                // already open below — the shaft is re-entered; nothing to dig
                break;
              }
              break; // undiggable floor (bedrock-ish) — honest refuse
            }
            const q3 = bot.entity?.position;
            if (q3 && lp2 && q3.y < lp2.y - 0.5) {
              mem._beamDeadStreak = null;
              return travelDone(log, `fortress shaft-reenter ${here()}`);
            }
          }
        }
        escalateRoof(mem);
        rotateBeam(bot, mem);
        return travelDone(log, `fortress beamdead ${here()} cliff`);
      }
      // iter46c run-68/69: this refusal path emitted 230 straight clifflen
      // claims and NEVER counted a strike — the note lives only in the
      // exposed-cliff branch above, so the committed-rise trigger starved
      // while the run bobbed 75..86. Count it here too.
      noteLedgeRefusal(state, bot, "clifflen");
      steerAway(bot, state);
      return travelDone(log, `fortress rise clifflen y=${yMsg}`);
    }
    const mat = coverItem(bot);
    if (mat && up) {
      let over = blockAt(bot, x, y + 2, z);
      if (over && diggable(over)) {
        await digSolid(bot, mcData, x, y + 2, z, deadline);
        over = blockAt(bot, x, y + 2, z);
      }
      const headClear = !over || isAir(over) || over.boundingBox !== "block";
      const feet = blockAt(bot, x, y, z);
      if (headClear && (!feet || isAir(feet))) {
        // run 0906: placing 280ms into the jump left the feet still inside
        // the target cell — the server silently refused ("block is still
        // air") 40 ticks running. Wait for real clearance before the place.
        try {
          bot.setControlState("jump", true);
        } catch {
          /* grounded already */
        }
        const jt0 = Date.now();
        while (Date.now() - jt0 < 900 && (bot.entity?.position?.y ?? y) - y < 1.12) {
          await sleep(40);
        }
        try {
          bot.setControlState("jump", false);
        } catch {
          /* air */
        }
        // 1.0 still grazes the hitbox — the server only takes the block once
        // the feet are cleanly above the target cell's top face.
        if ((bot.entity?.position?.y ?? y) - y >= 1.1) {
          await executeAction(
            bot,
            { type: "place", item: mat.name, x, y, z, face: "top" },
            mcData
          ).catch(() => ({ ok: false }));
          // Same ghost-floor guard as poleUp: a refused under-feet place
          // that predicts locally then rolls back strands the step.
          await sleep(160);
          if (!standableFloor(blockAt(bot, x, y, z))) {
            halt(bot);
            return travelDone(log, `fortress rise deckroll y=${yMsg}`);
          }
        }
      } else if (!headClear) {
        steerAway(bot, state);
      }
    } else {
      steerAway(bot, state);
    }
    halt(bot);
    return travelDone(log, `fortress rise pinned y=${yMsg}`);
  }
  state._climbMiss = 0;
  const { dx, dz, destY } = best;
  await digSolid(bot, mcData, x + dx, destY, z + dz, deadline);
  if (Date.now() < deadline - 1200) {
    await digSolid(bot, mcData, x + dx, destY + 1, z + dz, deadline);
  }
  await safeGoto(bot, mcData, x + dx, destY, z + dz, 1, deadline);
  // iter22: a verified +1 re-arms the rise-miss/sidestep budget — same
  // convention stairUp/poleUp keep.
  if (destY > y && (bot.entity?.position?.y ?? y) - y >= 0.5) {
    state._riseMiss = 0;
    state._riseSteps = 0;
    mem._riseNop = null;
  }
  halt(bot);
  // The stair goto can refuse the lip and still report a rise. Six of
  // those on one spot below y=88 ban the column instead of ratcheting.
  const noRise = await absorbStuckRise(bot, mem, log, pos.y, { mcData, deadline });
  if (noRise) return noRise;
  return travelDone(log, `fortress rise y=${yMsg}`);
}

async function sightFortress(bot, mcData, state, log, deadline) {
  // iter27 run-29: the 32m findBlock sweep ran every step while the run
  // crab-walked one ledge — ten 5.5-8s tick drifts in 6min. Cool down a
  // rescan while the bot is still within 20m of the last scan spot;
  // 60s old or real travel rescans fresh.
  const mem = memOf(state);
  const me0 = bot.entity?.position;
  if (me0 && mem._sightCd && distH(me0, mem._sightCd) < 20 && Date.now() - mem._sightCd.t < 60000) return null;
  if (me0) mem._sightCd = { x: me0.x, y: me0.y, z: me0.z, t: Date.now() };
  const hit = nearestFortress(bot, 32);
  if (!hit) return null;
  const me = bot.entity.position;
  const gx = Math.floor(hit.x);
  const gy = Math.floor(hit.y);
  const gz = Math.floor(hit.z);
  const below = blockAt(bot, gx, gy - 1, gz);
  // Goal cell sitting on lava — do not walk the bridge into the sea.
  if (below?.name === "lava" || below?.name === "flowing_lava") return null;
  const standY = Math.floor(me.y);
  if (standY - Math.floor(hit.y) > 3) return null;
  // run 101157: a downhill sighting still lands under the drop scan.
  if (Math.floor(hit.y) < standY && !dropSafe(bot, gx, Math.floor(hit.y), gz)) return null;
  if (!pathStandable(bot, Math.floor(me.x), standY, Math.floor(me.z), gx, Math.floor(hit.y), gz)) return null;
  ensureAxis(state);
  // Range 4 stops short of the brick, so the goal cell may itself be solid.
  await safeGoto(bot, mcData, gx, Math.floor(hit.y), gz, 4, deadline, false);
  halt(bot);
  return travelDone(log, "fortress sighted");
}

// Void under the tunnel mouth: sky is not a direction. Scan the two side
// headings for a rock mass to turn into (a gap to it is what the bridge is
// for) and the cells overhead for a ceiling or floating ridge a 1x2 stair
// can climb — inside rock there are no ghasts and no falls. Returns
// {dx,dz,dist} for a side wall, {up:true} for overhead, or null when the
// cave stays open.
function scanSolidWall(bot, state) {
  const pos = bot.entity?.position;
  if (!pos) return null;
  const ox = Math.floor(pos.x);
  const oy = Math.floor(pos.y);
  const oz = Math.floor(pos.z);
  const axis = axisOf(state) || "x";
  const solid = (b) => b && !isAir(b) && b.boundingBox === "block";
  const named = (b) => b && (fortressBlockName(b.name) || SPAWNER.test(b.name || ""));
  const sign = signOf(state);
  const fx = axis === "x" ? ox + sign : ox;
  const fz = axis === "z" ? oz + sign : oz;
  // A floating tread ahead is the first step of a stair; so is real mass
  // hanging in the ~12 cells over the ledge lip or the void mouth.
  const scanUp = () => {
    if (standableFloor(blockAt(bot, fx, oy, fz))) return { up: true, dist: 1 };
    for (const [cx, cz] of [[fx, fz], [ox, oz]]) {
      for (let dy = 2; dy <= 12; dy++) {
        const b = blockAt(bot, cx, oy + dy, cz);
        if (!b || hotKind(b)) break;
        if (isAir(b)) continue;
        if (diggable(b) || named(b)) return { up: true, dist: dy };
        break;
      }
    }
    return null;
  };
  // Below the 54..68 band overhead mass beats a side wall — a wall only
  // re-aims the axis on the same pinned level (run 044623 circled y=48).
  const wantUp = pos.y < BAND_LO;
  if (wantUp) {
    const up = scanUp();
    if (up) return up;
  }
  const sides = axis === "x" ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
  let best = null;
  for (const [dx, dz] of sides) {
    for (let i = 1; i <= 10; i++) {
      const x = ox + dx * i;
      const z = oz + dz * i;
      const feet = blockAt(bot, x, oy, z);
      const head = blockAt(bot, x, oy + 1, z);
      if (hotKind(feet) || hotKind(head)) break;
      if (!solid(feet) && !solid(head)) continue;
      if (!diggable(feet) && !diggable(head) && !named(feet) && !named(head)) break;
      // a lone floating cube is not a wall — it needs a solid neighbour
      const mass =
        solid(blockAt(bot, x + dx, oy, z + dz)) ||
        solid(blockAt(bot, x + dx, oy + 1, z + dz)) ||
        solid(blockAt(bot, x, oy - 1, z)) ||
        solid(blockAt(bot, x, oy + 2, z));
      if (!mass) break;
      if (!best || i < best.dist) best = { dx, dz, dist: i };
      break;
    }
  }
  if (best) return best;
  return wantUp ? null : scanUp();
}

// The "up" option from scanSolidWall: carve a 1x2 stair into the slope or
// floating ridge ahead, at most ~12 cells. Each tread must already be
// solid — placing steps over open sky is the bridge's job, not the stair's.
async function stairUp(bot, mcData, state, deadline, opts) {
  const axis = axisOf(state) || "x";
  const sign = signOf(state);
  const mem = memOf(state);
  const yIn = Math.floor(bot.entity?.position?.y ?? NaN);
  // run 101157 + iter22: a rise pinned three straight times at approach
  // height (cap, overhang, plain no-progress) stops chasing 104 — the
  // current level becomes the working horizon and the vertical is
  // skipped. The gate runs at y>=48 now so a _workY accepted in a canyon
  // is honored; the pin itself needs the horizonClimb sidestep budget
  // (2 tries) already spent.
  const roofCap = Number.isFinite(opts?.capY) && opts.capY >= 112;
  if (yIn >= 48 && !roofCap) {
    if (Number.isFinite(mem._workY) && yIn >= mem._workY) return 0;
    if ((mem._riseMiss || 0) >= 3 && (mem._riseSteps || 0) >= 2 && !Number.isFinite(mem._workY)) {
      mem._workY = yIn;
      mem._riseWhy = `worky:${yIn}`;
      return 0;
    }
  }
  // A canyon-level working horizon must not cap the explicit roof climb:
  // run-94 pinned _workY around y=70 and then “roof rise” churned there
  // until relocation cashed the altitude back down. The roof caller owns
  // its own valve; low-band horizontal movers still honor _workY.
  const cap = Math.min(opts?.capY ?? BAND_HI + 2, !roofCap && Number.isFinite(mem._workY) ? mem._workY : Infinity);
  let made = 0;
  for (let i = 0; i < (opts?.maxTreads ?? 12); i++) {
    if (Date.now() > deadline - 1500) break;
    if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
    if ((bot.health ?? 20) <= 14) break;
    const pos = bot.entity?.position;
    if (!pos) break;
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);
    const nx = axis === "x" ? x + sign : x;
    const nz = axis === "z" ? z + sign : z;
    const ny = y + 1;
    // sane ceiling ~y<=70, never the roof — unless opts.capY (the roof
    // climb passes ROOF_HI) lifts it for this leg.
    if (ny > cap) break;
    const tread = blockAt(bot, nx, ny - 1, nz);
    const feet = blockAt(bot, nx, ny, nz);
    const head = blockAt(bot, nx, ny + 1, nz);
    const named = (b) => b && (fortressBlockName(b.name) || SPAWNER.test(b.name || ""));
    if (named(tread) || named(feet) || named(head)) break;
    if (!standableFloor(tread)) break;
    if (hotKind(feet) || hotKind(head)) break;
    if (feet && !isAir(feet) && !diggable(feet)) break;
    if (head && !isAir(head) && !diggable(head)) break;
    // The bore's 9-face jacket, same as fortressTunnel: lava hugging the
    // tread column is capped through a solid neighbor BEFORE the pick
    // opens a face — a plug that cannot land ends the stair, never a dig
    // toward the seep.
    let seep = false;
    for (const [ox2, oy2, oz2] of BORE_FACES) {
      const fb = blockAt(bot, nx + ox2, ny + oy2, nz + oz2);
      if (!/^(lava|flowing_lava)$/.test(fb?.name || "")) continue;
      const item = coverItem(bot);
      if (!item || Date.now() > deadline - 1200 || !(await placeIntoCell(bot, item, nx + ox2, ny + oy2, nz + oz2))) {
        seep = true;
        break;
      }
    }
    if (seep) break;
    if (diggable(feet)) {
      const dug = await digSolid(bot, mcData, nx, ny, nz, deadline);
      if (!dug && diggable(blockAt(bot, nx, ny, nz))) break;
    }
    if (Date.now() < deadline - 1500 && diggable(head)) {
      await digSolid(bot, mcData, nx, ny + 1, nz, deadline);
    }
    if (cellHazard(bot, nx, ny, nz) || lavaGoal(bot, nx, ny, nz)) break;
    // Same pocket guard as the deck — a basalt tread can hide the 1x1 burn.
    if (!(await plugLavaNear(bot, nx, ny, nz, 16, deadline))) break;
    const stepped = await safeGoto(bot, mcData, nx, ny, nz, 1, deadline);
    const sp = bot.entity?.position;
    if (!stepped || !sp || Math.floor(sp.x) !== nx || Math.floor(sp.z) !== nz || Math.floor(sp.y) !== ny) break;
    made += 1;
  }
  // run 101157 + iter22: count the dead stair — three misses pin this
  // level as the working horizon once the sidestep budget is spent; a
  // real +1 resets the streak and re-arms the sidesteps.
  const yOut = Math.floor(bot.entity?.position?.y ?? NaN);
  if (yOut >= yIn + 1) {
    mem._riseMiss = 0;
    mem._riseSteps = 0;
  } else if (yIn >= 48) {
    mem._riseMiss = (mem._riseMiss || 0) + 1;
    if (mem._riseMiss >= 3 && (mem._riseSteps || 0) >= 2 && !Number.isFinite(mem._workY)) {
      mem._workY = yIn;
      mem._riseWhy = `worky:${yIn}`;
    }
  }
  return made;
}

// iter25 (runs 26+27, both legit deaths): a rise/pole jump on an exposed
// lip stacks the whole run on one placed tread — a ghast knock or a late
// place rollback and the ledge eats it. A cardinal neighbor column open
// >3 deep below the boots inside a ~1m apron marks the lip "exposed"; the
// only safe rise there is inside rock, never on the open edge.
function hasExposedCliff(bot) {
  const p = bot.entity?.position;
  if (!p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (!standableFloor(blockAt(bot, x, y - 1, z))) return false; // not standing
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    // ~1m apron: only the lip under the boots counts — a far rim the step
    // can still route around is not the cliff being banned.
    const edge = dx === 1 ? x + 1 - p.x : dx === -1 ? p.x - x : dz === 1 ? z + 1 - p.z : p.z - z;
    if (edge > 1.05) continue;
    const nx = x + dx;
    const nz = z + dz;
    const nf = blockAt(bot, nx, y, nz);
    if (nf && !isAir(nf) && nf.boundingBox === "block") continue; // a body wall blocks the slide
    let open = 0;
    for (let dy = 1; dy <= 4; dy++) {
      const b = blockAt(bot, nx, y - dy, nz);
      if (b && !isAir(b) && (b.boundingBox === "block" || hotKind(b))) break;
      open += 1;
    }
    if (open > 3) return true;
  }
  return false;
}

// iter29 run-32 (the 18,69,10 lip-slip death): hasExposedCliff reads only
// the ~1m apron — a centered tread can still hang one cell off a >6m
// void. Before ANY open jump each cardinal side must be walled (solid
// at body or head level) or drop <=6 deep; one bare >6m side vetoes.
function jumpEnclosedSafe(bot, x, y, z) {
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx;
    const nz = z + dz;
    if (solid(blockAt(bot, nx, y, nz)) || solid(blockAt(bot, nx, y + 1, nz))) continue;
    let open = 0;
    for (let dy = 1; dy <= 7; dy++) {
      const b = blockAt(bot, nx, y - dy, nz);
      if (b && !isAir(b) && (b.boundingBox === "block" || hotKind(b))) break;
      open += 1;
    }
    if (open > 6) return false;
  }
  return true;
}

// iter29 run-32: the slip/hp abort writes _noOpenJump on the jump column
// — a lip that dropped the bot once never earns a second tread over the
// void. The ban holds ~10min (a session is well inside the window).
function openJumpBanned(mem, x, z) {
  const nb = mem?._noOpenJump;
  return !!nb && nb.x === x && nb.z === z && Date.now() - nb.t < 6e5;
}

// iter29 run-32: the open jump's fallback wall — when a jump cell has a
// >6m open side and no burrow face exists, spend firm stock on a 1x2
// guardrail (body AND head level) on every open side. placeIntoCell
// re-reads the cell solid before returning true, so a rail that cannot
// land refuses the jump — never a half-guard over the void.
async function railOpenSides(bot, x, y, z, deadline) {
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx;
    const nz = z + dz;
    if (solid(blockAt(bot, nx, y, nz)) || solid(blockAt(bot, nx, y + 1, nz))) continue;
    let open = 0;
    for (let dy = 1; dy <= 7; dy++) {
      const b = blockAt(bot, nx, y - dy, nz);
      if (b && !isAir(b) && (b.boundingBox === "block" || hotKind(b))) break;
      open += 1;
    }
    if (open <= 6) continue; // survivable side — no rail owed
    for (const ry of [y, y + 1]) {
      if (Date.now() > deadline - 1200) return false;
      if (solid(blockAt(bot, nx, ry, nz))) continue;
      const item = pickBridgeItem(bot, true) || coverItem(bot);
      if (!item) return false;
      if (!(await placeIntoCell(bot, item, nx, ry, nz).catch(() => false))) return false;
    }
  }
  return true;
}

// Nearest diggable rock face within ~6m on any cardinal: a column whose
// feet or head cell is diggable mass backed by a solid neighbor (a lone
// floating cube is not a wall). Air cells between the boots and the face
// each need a standable floor and a clean hazard read — a gap the walk
// cannot cross is a deck problem, not a burrow.
function nearestWallFace(bot, x, y, z, r = 6) {
  let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let i = 1; i <= r; i++) {
      const cx = x + dx * i;
      const cz = z + dz * i;
      const cf = blockAt(bot, cx, y, cz);
      const ch = blockAt(bot, cx, y + 1, cz);
      if (hotKind(cf) || hotKind(ch)) break;
      if (diggable(cf) || diggable(ch)) {
        const mass = [
          blockAt(bot, cx + dx, y, cz + dz),
          blockAt(bot, cx + dx, y + 1, cz + dz),
          blockAt(bot, cx, y - 1, cz),
          blockAt(bot, cx, y + 2, cz),
        ].some((b) => b && !isAir(b) && b.boundingBox === "block" && !hotKind(b));
        if (mass && (!best || i < best.dist)) best = { dx, dz, dist: i };
        break;
      }
      const solid = (b) => b && !isAir(b) && b.boundingBox === "block";
      if (solid(cf) || solid(ch)) break; // undiggable face — nothing to bite
      if (cellHazard(bot, cx, y, cz) || !standableFloor(blockAt(bot, cx, y - 1, cz))) break;
    }
  }
  return best;
}

// The exposed-ledge escape the rise legs use instead of the open pole:
// sneak held for the whole move, step whatever floored gap separates the
// lip from the face, then dig a 1x2 burrow 2-3 cells into the rock — the
// shaft it opens is sealed by mass, so the pole re-armed inside it can
// never ride an edge. Same rules as the bore: seep jacket before the
// pick, floor-lock before every step, verified arrival only.
// iter26: `r` widens the face scan (the escape calls with 8m); `state`,
// when passed, takes the refusal label — the floor-lock veto writes
// state._burrowWhy so the caller counts the right refusal kind.
async function cliffWallBurrow(bot, mcData, deadline, r = 6, state = null) {
  const p0 = bot.entity?.position;
  if (!p0) return false;
  const y0 = Math.floor(p0.y);
  if (state && typeof state === "object") state._burrowWhy = null;
  const face = nearestWallFace(bot, Math.floor(p0.x), y0, Math.floor(p0.z), r);
  if (!face) return false;
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  let inside = 0;
  let moved = false;
  for (let s = 0; s < 8 && inside < 2 && Date.now() < deadline - 3000; s++) {
    const p = bot.entity?.position;
    if (!p) break;
    const cy = Math.floor(p.y);
    if (cy !== y0) break; // the burrow walks the ledge level only
    const cx = Math.floor(p.x) + face.dx;
    const cz = Math.floor(p.z) + face.dz;
    const cf = blockAt(bot, cx, cy, cz);
    const ch = blockAt(bot, cx, cy + 1, cz);
    const fl = blockAt(bot, cx, cy - 1, cz);
    if (hotKind(cf) || hotKind(ch) || hotKind(fl)) break;
    const named = (b) => b && (fortressBlockName(b.name) || SPAWNER.test(b.name || ""));
    if (named(cf) || named(ch)) break; // brickwork at body level — that IS the goal
    const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
    if (undig(cf) || undig(ch)) break;
    // 9-face seep jacket before the pick opens the face — the bore rule:
    // a lava face is plugged through a solid neighbor, and a plug that
    // cannot land refuses the cut.
    let seep = false;
    for (const [ox2, oy2, oz2] of BORE_FACES) {
      const fb = blockAt(bot, cx + ox2, cy + oy2, cz + oz2);
      if (!/^(lava|flowing_lava)$/.test(fb?.name || "")) continue;
      const item = coverItem(bot);
      if (!item || !(await placeIntoCell(bot, item, cx + ox2, cy + oy2, cz + oz2))) {
        seep = true;
        break;
      }
    }
    if (seep) break;
    const gap = isAir(cf) && isAir(ch); // open corridor cell — floored, not dug
    if (diggable(cf) && !(await digSolid(bot, mcData, cx, cy, cz, deadline))) break;
    if (Date.now() < deadline - 1500 && diggable(blockAt(bot, cx, cy + 1, cz))) {
      await digSolid(bot, mcData, cx, cy + 1, cz, deadline);
    }
    if (cellHazard(bot, cx, cy, cz) || lavaGoal(bot, cx, cy, cz)) break;
    // floor-lock: the dug cell is stepped into only on a verified
    // standable floor — the run-27 mechanism was exactly the read skipped
    // here. Refusal keeps sneak held and never crosses the cell.
    if (!standableFloor(blockAt(bot, cx, cy - 1, cz))) {
      if (state && typeof state === "object") state._burrowWhy = "floor-lock";
      break;
    }
    const stepped = await safeGoto(bot, mcData, cx, cy, cz, 1, deadline).catch(() => false);
    const np = bot.entity?.position;
    if (!(stepped && np && Math.floor(np.x) === cx && Math.floor(np.y) === cy && Math.floor(np.z) === cz)) break;
    moved = true;
    if (!gap) inside += 1;
  }
  return moved;
}

// ── iter26: the anti-loiter escapes (run 28, 5.5min on y=45..76 ledges) ─
// Consecutive thin:/floor-lock/clifflen refusals counted against the
// streak anchor — the third straight strike stops asking and leaves
// ACTIVELY (ledgeRefusalExit): below 110 a burrow plus a sealed shaft for
// the 114-118 band, at/above it a cavern flank into solid netherrack.
// iter27 run-29: the floor(p/6) bucket key reset the count every time the
// run crab-walked across a cell line — only REAL progress restarts it:
// >=12m horizontal from the anchor (tunnel/bridge travel) or a +3 rise.
function noteLedgeRefusal(state, bot, kind) {
  const mem = memOf(state);
  const p = bot?.entity?.position;
  if (!p) return 0;
  // anchorPos = the first refusal's position; count stacks while refusals
  // stay within 10m of it, streak on every consecutive refusal — either
  // counter at 3 is the strike ledgeRefusalExit fires on.
  let rec = mem._ledgeRefusals;
  if (
    !rec?.anchorPos ||
    distH(p, rec.anchorPos) >= 12 ||
    p.y - rec.anchorPos.y >= 7 || // iter46b run-68: the 75<->78 oscillation noise reset the anchor every time the run bobbed +3 — the streak never reached 3 and the committed rise never armed. +-5m bobbing is the pillar-void noise floor; only a sustained +7 is real progress.
    p.y < rec.anchorPos.y - 6 // a real descent (the relocation drop) also restarts the count
  ) {
    rec = { anchorPos: { x: p.x, y: p.y, z: p.z }, count: 0, streak: 0 };
  }
  rec.streak = (rec.streak || 0) + 1;
  if (dist3(p, rec.anchorPos) <= 10) rec.count = (rec.count || 0) + 1;
  rec.kind = kind || rec.kind || "ledge";
  mem._ledgeRefusals = rec;
  // iter46 run-66 + mca column scan: the spawn cavern is a basalt-delta
  // pillar-and-void system — OPEN AIR y=41..110 at (19,*,9) and every
  // sampled column around it, rock only in the y=111..124 cap. clifflen
  // is the honest refusal of a WALKING climb in a place where there is
  // nothing to walk; the answer is the committed vertical rise — pole
  // the void, dig the cap — not another horizontal scan or relocation.
  if (rec.streak >= 3 && p.y >= 70 && p.y < 114 && !mem._committedRise) {
    mem._committedRise = { x: Math.floor(p.x), z: Math.floor(p.z), until: Date.now() + 300000 };
    mem._relocate = null; // the committed column owns the bot now
  }
  return Math.max(rec.count || 0, rec.streak || 0);
}

// The three-strike active exit. Returns a step result when the exit ran,
// null while the refusal streak is still under the strike (or the exit
// itself refused — the normal stall machinery keeps its counters then).
// iter30 run-33: a false from cliffShaftEscape is honest now — its own
// crustDescendEscape already tried and refused, so null here really does
// mean no option left.
async function ledgeRefusalExit(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  const rec = mem._ledgeRefusals;
  // iter27: the strike is 3 near-anchor refusals OR 3 straight refusals.
  if (!rec || ((rec.count || 0) < 3 && (rec.streak || 0) < 3)) return null;
  const p = bot.entity?.position;
  if (!p) return null;
  const yMsg = Math.floor(p.y);
  // iter51 run-73: at hp<=8 burrowing into blind rock is a coffin — the
  // 1x2 seals the bot WITH the burn and no room to eat. Refuse the shaft
  // and the wall burrow both; the escape belongs to the open-trail legs
  // and the hazard rescues, never to a sealed cell.
  if ((bot.health ?? 20) <= 8) return null;
  if (p.y < 110) {
    const out = await cliffShaftEscape(bot, mcData, state, deadline).catch(() => false);
    halt(bot);
    if (out) {
      mem._ledgeRefusals = null;
      return travelDone(log, `fortress ledgexit burrow y=${yMsg}`);
    }
    return null;
  }
  // y>=110: the cavern flank — the same burrow bite, into the netherrack
  // mass a cavern ceiling is made of.
  const inRock = await cliffWallBurrow(bot, mcData, deadline, 8, state).catch(() => false);
  halt(bot);
  if (inRock) {
    mem._ledgeRefusals = null;
    return travelDone(log, `fortress ledgexit cavern y=${yMsg}`);
  }
  return null;
}

// The exposed-ledge climb's real exit (iter26, run-28 RCA): burrow into
// the nearest diggable face within 8m, then keep the pole strictly
// inside the sealed shaft to the 114-118 band — inside rock there is no
// lip to ride and no ghast sight-line, so the accepted ledge horizon is
// dropped for the climb. No face in 8m: the open pole comes back ONLY on
// proven floor with firm stock >=48 — ledgeLipPlace lays a 1-block lip
// on the open faces first, and the tread-jump keeps the hard |frac-0.5|
// <0.2 center lock. Anything else is refused; the ledge never earns an
// open-edge jump. Progress arms _sealedRise (and _roofMode, so the band
// arrival stays up) — the next step's sealedRiseContinue keeps the shaft.
// iter30 run-33 (18,92,16): bare high crust owns three additions — a
// widened face scan out to 16m walked hop-by-hop (crustFaceApproach), a
// semi-enclosed niche rule on the rail admit (<=2 open sides + firm>=48
// lays verified rails FIRST; >=3 stays hard-banned), and
// crustDescendEscape as every failure path's last move: drop into the
// crust column, dead-write the spur, bore out a fresh column 12-20m
// away, re-arm _sealedRise there.
async function cliffShaftEscape(bot, mcData, state, deadline) {
  const p = bot.entity?.position;
  if (!p || p.y >= 110) return false;
  const mem = memOf(state);
  let x = Math.floor(p.x);
  let y = Math.floor(p.y);
  let z = Math.floor(p.z);
  // A stale accepted work-horizon must not cap the escape — the 114-118
  // band sits above every _workY a ledge ever pinned (roofCavernRise
  // clears it the same way before its own pole).
  mem._workY = null;
  mem._riseMiss = 0;
  const upperCrust = p.y >= 88 && !mem._descentLock;
  const descendOut = upperCrust
    ? async () => false
    : async () => await crustDescendEscape(bot, mcData, state, deadline).catch(() => false);
  // iter30 run-33: a spur the descend already wrote off never earns a
  // re-climb while the record is warm (~10min, 10m) — straight to the
  // descend, which bores out a FRESH column instead.
  if (deadClimbCol(mem, x, z)) {
    return await descendOut();
  }
  let face = nearestWallFace(bot, x, y, z, 8);
  if (!face && y >= 60) {
    // iter30 run-33: bare crust's nearest wall can sit past the burrow's
    // own 8m probe — reach to 16m and walk the bearing (sneak held, every
    // hop floored, a floor gap that stays open past 2m refused). The
    // moment the 8m probe reaches a face the burrow takes it from there.
    if (await crustFaceApproach(bot, mcData, deadline).catch(() => false)) {
      const np = bot.entity?.position;
      if (np) face = nearestWallFace(bot, Math.floor(np.x), Math.floor(np.y), Math.floor(np.z), 8);
    }
  }
  if (face) {
    const inRock = await cliffWallBurrow(bot, mcData, deadline, 8, state).catch(() => false);
    // The pole does the shaft work — it re-checks the lip every tread and
    // burrows a fresh face when the shaft breaks out of a thin crust.
    const rose = await poleUp(bot, mcData, state, deadline, SHAFT_TARGET, 48).catch(() => 0);
    if (inRock || rose > 0) {
      mem._sealedRise = SHAFT_TARGET;
      mem._roofMode = true; // the highway owns the band once we are in it
      return true;
    }
    // iter30 run-33: the wall climb refused — the crust descend is the
    // escape's remaining move before this counts as an honest refusal.
    return await descendOut();
  }
  // The approach may have walked the bot — the guarded-pole gate checks
  // the cell it actually stands on now.
  {
    const p3 = bot.entity?.position;
    if (!p3) return false;
    x = Math.floor(p3.x);
    y = Math.floor(p3.y);
    z = Math.floor(p3.z);
  }
  // No face within 16m: the guarded open pole — proven floor, firm stock,
  // a 1-block lip on every open face, hard center lock. Bare floor or
  // thin stock stays a refusal.
  // iter29 run-32: + the column must not carry a slip/hp ban, hp>=18, and
  // the jump cell must verify enclosed after the lips — burrow first on
  // a bare >6m side, then a verified 1x2 rail on firm stock, else refuse.
  // iter30 run-33: the rail admit is now a SEMI-ENCLOSED niche only — a
  // cell with <=2 open sides and firm>=48 lays verified rails on those
  // sides FIRST, then re-checks the jump cell; >=3 open sides is bare
  // crust and stays hard-banned (the descend owns it, not one more
  // refusal tick).
  if (
    firmStock(bot) >= 48 &&
    standableFloor(blockAt(bot, x, y - 1, z)) &&
    !openJumpBanned(mem, x, z) &&
    (bot.health ?? 20) >= 18
  ) {
    await ledgeLipPlace(bot, mcData, x, y, z, deadline).catch(() => 0);
    if (!jumpEnclosedSafe(bot, x, y, z)) {
      if (!(await cliffWallBurrow(bot, mcData, deadline, 8, state).catch(() => false))) {
        if (openSideCount(bot, x, y, z) >= 3) {
          return await descendOut();
        }
        const railed = firmStock(bot) >= 48 && (await railOpenSides(bot, x, y, z, deadline).catch(() => false));
        if (!(railed && jumpEnclosedSafe(bot, x, y, z))) {
          return await descendOut();
        }
      }
    }
    const rose = await poleUp(bot, mcData, state, deadline, SHAFT_TARGET, 48, { openOk: true, center: 0.2 }).catch(() => 0);
    const q2 = bot.entity?.position;
    // iter29 run-32: a >=2m slip off the lip or hp<18 disarms the open
    // pole at this column ~10min — sneak, eat, burrow or refuse. The
    // same bare tread never earns a second jump (the run-32 re-jump).
    if (!q2 || q2.y <= y - 2 || (bot.health ?? 20) < 18) {
      mem._noOpenJump = { x, z, t: Date.now() };
      try {
        bot.setControlState("sneak", true);
      } catch {
        /* controls gone */
      }
      if ((bot.food ?? 20) < 20 && (bot.health ?? 20) < 18) await eatCookedPorkchop(bot).catch(() => false);
      const inRock = await cliffWallBurrow(bot, mcData, deadline, 8, state).catch(() => false);
      halt(bot);
      // iter30 run-33: a slip abort on bare crust still owns the descend.
      return inRock || (await descendOut());
    }
    if (rose > 0) {
      mem._sealedRise = SHAFT_TARGET;
      mem._roofMode = true;
      return true;
    }
  }
  // iter30 run-33: every climb option refused — the crust descend is the
  // escape's last move before this returns as an honest refusal.
  return await descendOut();
}

// iter30 run-33: a crust column the descend already abandoned is a dead
// spur — the escape never re-climbs it while the record is warm. 10m
// horizontal radius, ~10min TTL, the same convention _noOpenJump keeps.
function deadClimbCol(mem, x, z) {
  const dc = mem?._deadClimbCols;
  return !!dc && Math.hypot(x - dc.x, z - dc.z) <= 10 && Date.now() - dc.t < 6e5;
}

// iter30 run-33: cardinal sides a guarded-pole jump would have to cover —
// the identical scan jumpEnclosedSafe/railOpenSides run (not walled at
// body or head level, the column under it open >6). The count splits the
// semi-enclosed niche (<=2, earns verified rails) from bare crust (>=3,
// hard-banned — the descend takes it).
function openSideCount(bot, x, y, z) {
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block");
  let n = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx;
    const nz = z + dz;
    if (solid(blockAt(bot, nx, y, nz)) || solid(blockAt(bot, nx, y + 1, nz))) continue;
    let open = 0;
    for (let dy = 1; dy <= 7; dy++) {
      const b = blockAt(bot, nx, y - dy, nz);
      if (b && !isAir(b) && (b.boundingBox === "block" || hotKind(b))) break;
      open += 1;
    }
    if (open > 6) n += 1;
  }
  return n;
}

// iter30 run-33 (18,92,16): no face in the burrow's own 8m probe but one
// inside 16m — walk the bearing sneak-held, one verified cell at a time.
// Each hop lands only on a standable floor found within a <=2m gap under
// the feet cell (a column that stays open past 2m is a void crossing,
// refused) with a clean hazard/lava read; safeGoto's drop-watch rides
// every move. A hop cell that turns out to BE the wall is left for the
// pick. Returns true the moment the 8m probe reaches a face — the burrow
// digs it, the walk never does.
async function crustFaceApproach(bot, mcData, deadline) {
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block");
  for (let hop = 0; hop < 10 && Date.now() < deadline - 3200; hop++) {
    const p = bot.entity?.position;
    if (!p || !/the_nether/i.test(String(bot?.game?.dimension || ""))) return false;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (nearestWallFace(bot, x, y, z, 8)) return true; // inside the burrow's own reach
    const far = nearestWallFace(bot, x, y, z, 16);
    if (!far) return false;
    const cx = x + far.dx;
    const cz = z + far.dz;
    // The hop cell's floor: a standable landing within 2 open cells under
    // the level. A deeper void, a missing chunk, or a non-standable slab
    // refuses the leg — the walk never earns an unverified cell.
    let fy = null;
    for (let dy = 1; dy <= 3; dy++) {
      const b = blockAt(bot, cx, y - dy, cz);
      if (!b) return false;
      if (isAir(b)) continue;
      if (!standableFloor(b)) return false;
      fy = y - dy + 1;
      break;
    }
    if (fy === null) return false;
    const ft = blockAt(bot, cx, fy, cz);
    const hd = blockAt(bot, cx, fy + 1, cz);
    if (hotKind(ft) || hotKind(hd) || cellHazard(bot, cx, fy, cz) || lavaGoal(bot, cx, fy, cz)) return false;
    if (fy === y && (solid(ft) || solid(hd))) return true; // the wall itself — in reach now
    const ok = await safeGoto(bot, mcData, cx, fy, cz, 1, deadline).catch(() => false);
    const np = bot.entity?.position;
    if (!(ok && np && Math.floor(np.x) === cx && Math.floor(np.y) === fy && Math.floor(np.z) === cz)) return false;
  }
  return false;
}

// iter30 run-33: the descend's sideways leg — a straight 1x2 through the
// mass, same rules as cliffWallBurrow: the 9-face seep jacket before
// every pick swing, floor-lock before every step, verified arrival only.
// Runs until the column clears the dead spur's radius (>=12m) or 20m, a
// blocked cell, or the deadline — whichever first.
async function crustBore(bot, mcData, deadline, dx, dz, mem) {
  let bored = 0;
  while (bored < 20 && Date.now() < deadline - 3000) {
    const p = bot.entity?.position;
    if (!p || !/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    const cx = x + dx;
    const cz = z + dz;
    const cf = blockAt(bot, cx, y, cz);
    const ch = blockAt(bot, cx, y + 1, cz);
    if (hotKind(cf) || hotKind(ch)) break;
    const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
    if (undig(cf) || undig(ch)) break; // bedrock/brick face — the bore's end
    let seep = false;
    for (const [ox, oy, oz] of BORE_FACES) {
      const fb = blockAt(bot, cx + ox, y + oy, cz + oz);
      if (!/^(lava|flowing_lava)$/.test(fb?.name || "")) continue;
      const item = coverItem(bot);
      if (!item || !(await placeIntoCell(bot, item, cx + ox, y + oy, cz + oz))) {
        seep = true;
        break;
      }
    }
    if (seep) break;
    if (diggable(cf) && !(await digSolid(bot, mcData, cx, y, cz, deadline))) break;
    if (Date.now() < deadline - 1500 && diggable(blockAt(bot, cx, y + 1, cz))) {
      await digSolid(bot, mcData, cx, y + 1, cz, deadline);
    }
    if (cellHazard(bot, cx, y, cz) || lavaGoal(bot, cx, y, cz)) break;
    if (!standableFloor(blockAt(bot, cx, y - 1, cz))) break; // floor-lock — a void pocket ends it
    const stepped = await safeGoto(bot, mcData, cx, y, cz, 1, deadline).catch(() => false);
    const np = bot.entity?.position;
    if (!(stepped && np && Math.floor(np.x) === cx && Math.floor(np.y) === y && Math.floor(np.z) === cz)) break;
    bored += 1;
    if (bored >= 12 && !(mem && deadClimbCol(mem, cx, cz))) break; // spec window met AND clear of the dead spur
  }
  return bored;
}

// iter30 run-33 (18,92,16): the bare-crust exit the refusal loop never
// had. No wall face out to 16m, guarded pole hard-banned — the mass under
// the boots is the way out: dig the floor and drop 4-6 levels into the
// column (each landing re-gated by dropSafe's 3x3x4 skirt + the fire half
// it omits — lava, fire, or a column open past 2 refuses before the pick
// swings), write the spur off as _deadClimbCols, restock the firm bag off
// the shaft walls, then bore 12-20m sideways AWAY from the dead column
// and re-arm _sealedRise: the pole climbs a fresh spur sealed in rock
// instead of re-jumping the ledge that refused. A bore still in flight
// when the deadline lands resumes on the next call (mem._crustBore) —
// the descend already spent its dig budget.
async function crustDescendEscape(bot, mcData, state, deadline) {
  const p0 = bot.entity?.position;
  if (!p0) return false;
  const mem = memOf(state);
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  if (mem._crustBore) {
    const d0 = mem._crustBore;
    const bored0 = await crustBore(bot, mcData, deadline, d0.dx, d0.dz, mem);
    const q0 = bot.entity?.position;
    const clear0 = !!q0 && !deadClimbCol(mem, Math.floor(q0.x), Math.floor(q0.z));
    if (clear0 || bored0 <= 0) mem._crustBore = null;
    if (clear0) {
      mem._sealedRise = SHAFT_TARGET;
      mem._roofMode = true;
    }
    halt(bot);
    return bored0 > 0 || clear0;
  }
  let sank = 0;
  while (sank < 6 && Date.now() < deadline - 3500) {
    const p = bot.entity?.position;
    if (!p || p.y <= 42 || !/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    const f = blockAt(bot, x, y - 1, z);
    // The floor must be diggable mass; the landing under it clears
    // dropSafe's skirt (lava + a column open past 2) and the fire half it
    // omits on both cells the drop touches.
    if (!f || isAir(f) || !diggable(f)) break;
    // iter30 run-34: the refusal that trapped (19,98,10) — dropSafe reads
    // the bot's OWN 1x1 pole shaft below as a void>2. A cavity walled on
    // all 4 sides at every level is a sealed shaft: dropping into it can
    // only land on the column it was dug from, never spill sideways.
    let landOk = dropSafe(bot, x, y - 1, z);
    if (!landOk) {
      let sealed = !hotKind(blockAt(bot, x, y - 2, z));
      let bottom = null;
      for (let ly = y - 2; sealed && ly >= y - 5; ly--) {
        const c = blockAt(bot, x, ly, z);
        if (!c) { sealed = false; break; } // unloaded bottom — no trust
        if (!isAir(c)) { bottom = c; break; } // shaft bottoms out
        for (const [lx, lz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const w = blockAt(bot, x + lx, ly, z + lz);
          if (!w || isAir(w) || w.boundingBox !== "block") { sealed = false; break; }
        }
      }
      landOk = sealed && !(bottom && hotKind(bottom)); // a lava floor is not a landing
    }
    if (!landOk || hotKind(f) || hotKind(blockAt(bot, x, y - 2, z))) break;
    if (!(await digSolid(bot, mcData, x, y - 1, z, deadline))) break;
    await sleep(260); // let the drop resolve before the verify
    const np = bot.entity?.position;
    if (!np || Math.floor(np.x) !== x || Math.floor(np.z) !== z || np.y > y - 0.4 || np.y < y - 3.2) break;
    if (!standableFloor(blockAt(bot, x, Math.floor(np.y) - 1, z))) break;
    sank += 1;
    if (sank >= 4 && Date.now() > deadline - 5000) break; // the 4-6 window's floor — the bore keeps its budget
  }
  if (sank <= 0) return false;
  mem._deadClimbCols = { x: Math.floor(p0.x), z: Math.floor(p0.z), t: Date.now() };
  // Restock the firm bag off the shaft's own walls — nether-roof.js's
  // mineSideAlcove through the same lazy import the dispatch uses. A
  // missing module, or a wall that yields nothing firm, ends the refill.
  if (firmStock(bot) < 48) {
    let dry = 0;
    for (let t = 0; t < 8 && firmStock(bot) < 96 && Date.now() < deadline - 4500; t++) {
      const was = firmStock(bot);
      let got = 0;
      try {
        const { mineSideAlcove } = await import("./nether-roof.js");
        if (typeof mineSideAlcove === "function") got = await mineSideAlcove(bot, mcData, deadline).catch(() => 0);
      } catch {
        /* roof module optional */
      }
      if (got <= 0) break;
      // A wall yielding only soft rock ends the refill — two no-firm-gain
      // calls in a row, so drop-lag on a firm wall still gets counted.
      dry = firmStock(bot) <= was ? dry + 1 : 0;
      if (dry >= 2) break;
    }
  }
  // Bore heading: a diggable 1x2 face whose 16m run ends farthest from
  // the dead column — no lava on any jacket face before the pick commits.
  const p1 = bot.entity?.position;
  const bx = Math.floor(p1?.x ?? p0.x);
  const by = Math.floor(p1?.y ?? p0.y);
  const bz = Math.floor(p1?.z ?? p0.z);
  let dir = null;
  let bestD = -1;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const fx = bx + dx;
    const fz = bz + dz;
    if (!diggable(blockAt(bot, fx, by, fz)) && !diggable(blockAt(bot, fx, by + 1, fz))) continue;
    let seep = false;
    for (const [ox, oy, oz] of BORE_FACES) {
      if (/^(lava|flowing_lava)$/.test(blockAt(bot, fx + ox, by + oy, fz + oz)?.name || "")) {
        seep = true;
        break;
      }
    }
    if (seep) continue;
    const d = Math.hypot(bx + dx * 16 - mem._deadClimbCols.x, bz + dz * 16 - mem._deadClimbCols.z);
    if (d > bestD) {
      bestD = d;
      dir = [dx, dz];
    }
  }
  let bored = 0;
  if (dir) {
    mem._crustBore = { dx: dir[0], dz: dir[1] };
    bored = await crustBore(bot, mcData, deadline, dir[0], dir[1], mem);
  }
  // Re-arm the sealed rise only from a column outside the dead spur's
  // radius — a shorter bore that stayed inside it leaves the climb
  // banned; the tunnel still spent the step honestly either way.
  const pq = bot.entity?.position;
  const clear = !!pq && !deadClimbCol(mem, Math.floor(pq.x), Math.floor(pq.z));
  if (clear || (dir && bored <= 0)) mem._crustBore = null;
  if (clear) {
    mem._sealedRise = SHAFT_TARGET;
    mem._roofMode = true;
  }
  halt(bot);
  return true;
}

// The guarded open pole's lip: one cube on each cardinal face whose apron
// hangs open (feet air AND no floor under — the drop the tread-jump would
// ride). A feet-level curb lands only where the ledge turns and offers a
// face; the cube under it — the ledge's own floor's side face is always
// the ref — is the fallback. Blast-firm stock first, like every open-air
// spend. Never forced: a face that takes nothing is simply unlipped.
async function ledgeLipPlace(bot, mcData, x, y, z, deadline) {
  let laid = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (Date.now() > deadline - 1200) break;
    const tx = x + dx;
    const tz = z + dz;
    const feet = blockAt(bot, tx, y, tz);
    if (feet && !isAir(feet)) continue; // mass already walls the face
    if (standableFloor(blockAt(bot, tx, y - 1, tz))) continue; // floored neighbor — a step, not a lip
    const item = pickBridgeItem(bot, true) || coverItem(bot);
    if (!item) break;
    if (await placeIntoCell(bot, item, tx, y, tz).catch(() => false)) {
      laid += 1;
      continue;
    }
    const r = await executeAction(
      bot,
      {
        type: "place",
        item: item.name,
        x: tx,
        y: y - 1,
        z: tz,
        face: dx > 0 ? "east" : dx < 0 ? "west" : dz > 0 ? "south" : "north",
      },
      mcData
    ).catch(() => ({ ok: false }));
    if (r?.ok !== false) laid += 1;
  }
  return laid;
}

// iter35 run-43/44: the sealed shaft broke OUT sideways at y~97-100 when
// it met a cavern — the burrow walked thin crust over void and stranded
// the run ~20m off the column (no wall 16m, stock 0, void below, every
// escape refused). A breakout lip below the band now answers in order:
// "ceiling" — a cavity mouth (head cell open, >=3 sides open at feet AND
// head) with diggable rock within reach overhead gets dug so the pole
// keeps rising into mass; "burrow" — a horizontal exit only when every
// walked cell's floor probes >=2 solid deep AND firmStock>=32; "gather"
// — low stock chews shaft-wall cells for cover rock and stays in the
// column. null is an honest refusal; a crust walk is never one of the
// exits.
async function sealedBurrowOut(bot, mcData, deadline, r, state) {
  const p = bot.entity?.position;
  if (!p) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const openAir = (b) => !b || isAir(b);
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && !hotKind(b));
  let open = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (openAir(blockAt(bot, x + dx, y, z + dz)) && openAir(blockAt(bot, x + dx, y + 1, z + dz))) open++;
  }
  if (openAir(blockAt(bot, x, y + 1, z)) && open >= 3) {
    // Cavity mouth: the first solid overhead is ceiling rock the shaft
    // can climb into — dig it and let the tread-jump rise after it. A
    // lava face above the target seals the column instead.
    for (let dy = 2; dy <= 4; dy++) {
      if (Date.now() > deadline - 1800) break;
      const b = blockAt(bot, x, y + dy, z);
      if (!b || hotKind(b)) break;
      if (openAir(b)) continue;
      if (/^(lava|flowing_lava)$/.test(blockAt(bot, x, y + dy + 1, z)?.name || "")) break;
      if (diggable(b) && (await digSolid(bot, mcData, x, y + dy, z, deadline).catch(() => false))) return "ceiling";
      break;
    }
  }
  const face = nearestWallFace(bot, x, y, z, r);
  if (!face) return null;
  // The horizontal exit's whole walk, face cell included, must sit on
  // >=2 solid — the run-43/44 crust was one block over void.
  let thick = true;
  for (let i = 1; i <= face.dist; i++) {
    const cx = x + face.dx * i;
    const cz = z + face.dz * i;
    if (!solid(blockAt(bot, cx, y - 1, cz)) || !solid(blockAt(bot, cx, y - 2, cz))) {
      thick = false;
      break;
    }
  }
  if (thick && firmStock(bot) >= 32) {
    // iter37 run-49: a thick-enough LANDING cell can still be the tip of a
    // pennant shelf — the (20,89,10) stall sat on verified floor with void
    // on every side past it. Probe 2 cells beyond the landing along the
    // burrow bearing: hot at walk level or no solid floor within 3 down
    // means the shelf goes nowhere — refuse and keep the rise vertical.
    let pennant = false;
    for (const extra of [1, 2]) {
      const cx = x + face.dx * (face.dist + extra);
      const cz = z + face.dz * (face.dist + extra);
      for (const dy of [0, -1, 1]) {
        if (hotKind(blockAt(bot, cx, y + dy, cz))) pennant = true;
      }
      if (pennant) break;
      let floorFound = false;
      for (let dy = -1; dy >= -3; dy--) {
        if (solid(blockAt(bot, cx, y + dy, cz))) {
          floorFound = true;
          break;
        }
      }
      if (!floorFound) pennant = true;
      if (pennant) break;
    }
    if (!pennant) {
      if (await cliffWallBurrow(bot, mcData, deadline, r, state).catch(() => false)) return "burrow";
    }
    return null;
  }
  if (firmStock(bot) < 32) {
    // Gather off the shaft walls instead of exiting — the drops refill
    // the cover stock the crust breakout spent. Feet/head cells only,
    // never the floor column, and a hot cell behind vetoes the bite.
    let dug = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1]) {
        if (dug >= 8 || Date.now() > deadline - 2200) break;
        const b = blockAt(bot, x + dx, y + dy, z + dz);
        if (!diggable(b) || hotKind(blockAt(bot, x + dx * 2, y + dy, z + dz * 2))) continue;
        if (await digSolid(bot, mcData, x + dx, y + dy, z + dz, deadline).catch(() => false)) dug++;
      }
    }
    if (dug > 0) return "gather";
  }
  return null; // thin floor with stock, or a bare face — refuse the walk
}

// The armed escape's per-step leg: keep the pole strictly inside the
// shaft until the band. A fresh lip — a thin crust the shaft broke out
// of — earns the gated burrow-out first (poleUp re-checks it every tread
// anyway). Returns a step result on verified progress, null on a real
// veto so the caller can disarm and hand the step back to the dispatch.
async function sealedRiseContinue(bot, mcData, state, log, deadline) {
  const p = bot.entity?.position;
  if (!p) return null;
  const mem = memOf(state);
  mem._workY = null;
  mem._riseMiss = 0;
  // iter36: the shaft is where run-46's hp-6 heal met the cube — reflex
  // side-effects (swing/shield/douse/eat) before any rise work, never a
  // navigation reset.
  await netherDefenseReflex(bot, mcData, state, log, deadline).catch(() => false);
  let moved = false;
  if (hasExposedCliff(bot)) {
    // iter35 run-43/44: "ceiling"/"gather" do the in-column work and the
    // pole below rides it — only a verified "burrow" counts as a move.
    moved = (await sealedBurrowOut(bot, mcData, deadline, 8, state).catch(() => null)) === "burrow";
  }
  const rose = await poleUp(bot, mcData, state, deadline, SHAFT_TARGET, 48).catch(() => 0);
  const np1 = bot.entity?.position;
  // iter28 run-30: a level the pole just earned decays the miss streak
  // here too — mid-shaft progress is never a pinned miss.
  if (rose > 0 || (np1 && Math.floor(np1.y) >= Math.floor(p.y) + 1)) mem._riseMiss = 0;
  const yMsg = Math.floor(np1?.y ?? p.y);
  if (moved || rose > 0) return travelDone(log, `fortress shaft y=${yMsg}`);
  // iter27 run-29: a thin-crust breakout veto must not disarm into the
  // aimless ledge drift — reach wider for a face before giving the step
  // back (the streak-counter then guarantees the exit if even this fails).
  // iter35 run-43/44: same gate — a dug ceiling or gathered wall is real
  // work and keeps the armed shaft instead of handing back null.
  if (!moved && hasExposedCliff(bot)) {
    const wide = await sealedBurrowOut(bot, mcData, deadline, 12, state).catch(() => null);
    if (wide) return travelDone(log, `fortress shaft y=${Math.floor(bot.entity?.position?.y ?? yMsg)}`);
  }
  return null;
}

// iter36 run-46: a passive kill-aura swing, AltoClef-style — the cube
// inside melee reach eats a hit whenever one is cheap, interrupting its
// approach BEFORE the knockback that swam the bot into lava. Never chases.
async function swingAtHostile(bot, ent) {
  if (!ent?.position || !bot.entity?.position) return false;
  if (ent.position.distanceTo(bot.entity.position) > 4.2) return false;
  try {
    await bot.lookAt(ent.position.offset(0, 0.4, 0), true);
    bot.attack(ent);
    return true;
  } catch {
    return false;
  }
}

function entityOnFire(bot) {
  const e = bot?.entity;
  if (!e) return false;
  if (typeof e.fireTicks === "number") return e.fireTicks > 0;
  if (e.fireTicks) return true;
  let flag = null;
  try {
    flag = Array.isArray(e.metadata) ? e.metadata[0] : e.metadata?.[0] ?? e.metadata?.get?.(0);
  } catch {
    flag = null;
  }
  const v = flag && typeof flag === "object" ? flag.value ?? flag.data ?? flag.val : flag;
  const n = Number(v);
  return Number.isFinite(n) && (n & 1) !== 0;
}

function hotBanKey(x, z) {
  return `${Math.floor(x)},${Math.floor(z)}`;
}

function banHotCell(mem, x, y, z, ms = 90000) {
  if (!mem || !Number.isFinite(x) || !Number.isFinite(z)) return;
  mem._hotBan = mem._hotBan || {};
  mem._hotBan[hotBanKey(x, z)] = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), until: Date.now() + ms };
}

function hotCellBanned(mem, x, z) {
  const key = hotBanKey(x, z);
  const hit = mem?._hotBan?.[key];
  if (!hit) return false;
  if (Date.now() > hit.until) {
    delete mem._hotBan[key];
    return false;
  }
  return true;
}

// iter36 run-47 (AltoClef EscapeFromLavaTask — patterns §4): standing in
// lava or fire is a jump-held sprint to the nearest cell that is neither
// hot nor hot-floored — every step, before any leg logic. Returning a
// claim consumes the step; staying put because no safe cell exists yet
// still beats working the deck while burning.
async function escapeHotCell(bot, mcData, log, deadline, mem = null) {
  const p = bot.entity?.position;
  if (!p) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const hotB = (b) => b && /^(lava|flowing_lava|fire|soul_fire)$/.test(b.name || "");
  const feetHot = hotB(blockAt(bot, x, y, z));
  const belowHot = hotB(blockAt(bot, x, y - 1, z));
  const headHot = hotB(blockAt(bot, x, y + 1, z));
  if (!feetHot && !belowHot && !headHot) return null;
  if ((feetHot || headHot) && mem) {
    mem._postLavaAt = Date.now();
    mem._lastHotCell = { x, y, z, at: Date.now() };
    banHotCell(mem, x, y, z);
  }
  // y=31 is the universal nether lava-ocean layer, but a fall can leave
  // the bot one or two blocks below the surface. Measure the contiguous
  // fluid column instead of trusting the feet coordinate. A shore whose
  // feet cell is higher than lavaTop+1 is a two-block wall from the fluid
  // — the exact run-93 rim that looked one jump away and only repeated the
  // out/in-lava bounce. Such a rim is never the direct rescue target.
  let lavaBase = null;
  if (lavaFluid(blockAt(bot, x, y, z))) lavaBase = y;
  else if (lavaFluid(blockAt(bot, x, y - 1, z))) lavaBase = y - 1;
  else if (lavaFluid(blockAt(bot, x, y + 1, z))) lavaBase = y + 1;
  let lavaTop = lavaBase ?? y;
  if (lavaBase != null) {
    for (let yy = lavaBase + 1; yy <= lavaBase + 4; yy++) {
      if (!lavaFluid(blockAt(bot, x, yy, z))) break;
      lavaTop = yy;
    }
  }
  const maxDirectShoreY = lavaTop + 1;
  let best = null;
  let bestD = 99;
  let highBest = null;
  let highBestD = 99;
  for (let r = 1; r <= 6 && !best; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const dy of [1, 2, 0, -1]) {
          const cx = x + dx;
          const cy = y + dy;
          const cz = z + dz;
          const f = blockAt(bot, cx, cy, cz);
          const h = blockAt(bot, cx, cy + 1, cz);
          const fl = blockAt(bot, cx, cy - 1, cz);
          if (!f || !h || !fl) continue;
          if (hotB(f) || hotB(h) || hotB(fl)) continue;
          if ((!isAir(f) && f.boundingBox === "block") || (!isAir(h) && h.boundingBox === "block")) continue;
          if (!standableFloor(fl)) continue;
          const d = Math.abs(dx) + Math.abs(dz) + Math.abs(dy);
          if (cy > maxDirectShoreY) {
            if (d < highBestD) {
              highBestD = d;
              highBest = { x: cx, y: cy, z: cz };
            }
            continue;
          }
          if (d < bestD) {
            bestD = d;
            best = { x: cx, y: cy, z: cz };
          }
        }
      }
    }
  }
  if (!best) {
    // Mid-lake or high-rim case: a direct shore is not honestly reachable.
    // Spend only cover stock on a surface island. Try the legacy under-foot
    // cell first (small pockets have solid references there), then the
    // measured surface cell and its immediate neighbors toward the high rim.
    const item = coverItem(bot);
    if (item) {
      const candidates = [];
      if (hotB(blockAt(bot, x, y - 1, z))) candidates.push({ x, y: y - 1, z, legacy: true });
      if (lavaFluid(blockAt(bot, x, lavaTop, z))) candidates.push({ x, y: lavaTop, z });
      const toward = highBest ? { x: Math.sign(highBest.x - x), z: Math.sign(highBest.z - z) } : { x: 0, z: 0 };
      const sideDirs = [[toward.x, toward.z], [toward.x, 0], [0, toward.z], [1, 0], [-1, 0], [0, 1], [0, -1]];
      const seenSide = new Set();
      for (const [sdx, sdz] of sideDirs) {
        if ((!sdx && !sdz) || seenSide.has(`${sdx},${sdz}`)) continue;
        seenSide.add(`${sdx},${sdz}`);
        const tx = x + sdx;
        const tz = z + sdz;
        if (lavaFluid(blockAt(bot, tx, lavaTop, tz))) candidates.push({ x: tx, y: lavaTop, z: tz });
      }
      const dedup = new Set();
      for (const c of candidates) {
        const ck = `${c.x},${c.y},${c.z}`;
        if (dedup.has(ck)) continue;
        dedup.add(ck);
        const placed = c.legacy
          ? await placeIntoCell(bot, item, x, y - 1, z).catch(() => false)
          : await placeIntoCell(bot, item, c.x, c.y, c.z).catch(() => false);
        if (!placed) continue;
        try {
          if (c.x !== x || c.z !== z) {
            await bot.lookAt?.(new Vec3(c.x + 0.5, c.y + 1, c.z + 0.5), true);
            bot.setControlState("forward", true);
          }
          bot.setControlState("jump", true);
        } catch {
          /* controls gone */
        }
        await sleep(320);
        try {
          bot.setControlState("jump", false);
          bot.setControlState("forward", false);
          bot.setControlState("sneak", true);
        } catch {
          /* controls gone */
        }
        halt(bot);
        return travelDone(log, `nether lava-island ${c.x},${c.y},${c.z}`);
      }
    }
    if (highBest) log?.(`[nether] lava-shore high ${highBest.x},${highBest.y},${highBest.z} top=${lavaTop}`);
    return null;
  }
  try {
    bot.setControlState("jump", true);
  } catch {
    /* controls gone */
  }
  // A one-cell seep cannot afford pathfinder setup or a bite to eat first:
  // lunge directly at the already-verified dry rim for well under one burn
  // tick, then keep the old safeGoto/manual chain as the fallback.
  let ok = false;
  const horiz0 = Math.hypot(best.x + 0.5 - p.x, best.z + 0.5 - p.z);
  const dyBest = best.y - y;
  if (horiz0 <= 1.9 && dyBest >= -1 && dyBest <= 1) {
    try {
      await bot.lookAt(new Vec3(best.x + 0.5, best.y + 0.2, best.z + 0.5), true);
      bot.setControlState("forward", true);
    } catch {
      /* best effort */
    }
    const lungeEnd = Math.min(deadline - 900, Date.now() + 780);
    while (Date.now() < lungeEnd) {
      await sleep(50);
      const q = bot.entity?.position;
      if (!q) break;
      const qx = Math.floor(q.x);
      const qy = Math.floor(q.y);
      const qz = Math.floor(q.z);
      const stillHot = hotB(blockAt(bot, qx, qy, qz)) || hotB(blockAt(bot, qx, qy + 1, qz));
      if (!stillHot && Math.floor(q.x) === best.x && Math.floor(q.z) === best.z && Math.abs(q.y - best.y) < 1.25) {
        ok = true;
        break;
      }
    }
    try {
      bot.setControlState("forward", false);
    } catch {
      /* controls gone */
    }
  }
  // iter51 run-73: hp bled 20->5 inside seconds — the burn tick outran
  // the rescue. Eating still belongs inside the burn window, but only
  // after the immediate rim lunge failed; otherwise the bite itself costs
  // more burn ticks than it buys.
  if (!ok && (bot.health ?? 20) <= 14) {
    try {
      await eatCookedPorkchop(bot);
    } catch {
      /* no food or already eating */
    }
  }
  if (!ok) ok = await safeGoto(bot, mcData, best.x, best.y, best.z, 0.6, deadline).catch(() => false);
  if (!ok) {
    try {
      await bot.lookAt(new Vec3(best.x + 0.5, best.y, best.z + 0.5), true);
      bot.setControlState("forward", true);
      await sleep(500);
      bot.setControlState("forward", false);
    } catch {
      /* best effort */
    }
    const q = bot.entity?.position;
    ok = !!q && Math.hypot(q.x - best.x - 0.5, q.z - best.z - 0.5) < 1.2;
  }
  try {
    bot.setControlState("jump", false);
    bot.setControlState("forward", false);
  } catch {
    /* controls gone */
  }
  const q2 = bot.entity?.position;
  const qx2 = Math.floor(q2?.x ?? x);
  const qy2 = Math.floor(q2?.y ?? y);
  const qz2 = Math.floor(q2?.z ?? z);
  // Bobbing above the surface is not "out". Only a non-hot feet/head cell
  // over a real standable floor ends the escape; otherwise the old reflex
  // released jump+forward in midair and the bot dropped straight back in.
  const out =
    !hotB(blockAt(bot, qx2, qy2, qz2)) &&
    !hotB(blockAt(bot, qx2, qy2 + 1, qz2)) &&
    standableFloor(blockAt(bot, qx2, qy2 - 1, qz2)) &&
    !hotKind(blockAt(bot, qx2, qy2 - 1, qz2));
  if (out && mem) {
    if ((feetHot || headHot) && !mem._postLavaAt) mem._postLavaAt = Date.now();
    if (mem._lastHotCell) banHotCell(mem, mem._lastHotCell.x, mem._lastHotCell.y, mem._lastHotCell.z);
  }
  if (out) {
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
    await settleInsideCell(bot, qx2, qy2, qz2, 500).catch(() => false);
  }
  halt(bot);
  return travelDone(log, `nether lava-escape ${out ? "out" : "try"} ${best.x},${best.y},${best.z}`);
}

// iter36 (AltoClef MobDefense/FoodChain — /tmp/altoclef-patterns.md §1):
// the defense reflex is a SIDE-EFFECT pass over the current leg, never a
// navigation reset. Fire/lava contact, an hp drop, or a hostile in reach
// raise the shield, swing once at a melee-range hostile, wall/plug toward
// it, douse the fire cell, and eat at hp<=15 — all without touching
// _descentLock/_site/beam memory. Cheap early-out: nothing in range
// costs one scan and false.
export async function netherDefenseReflex(bot, mcData, state, log, deadline) {
  const pos = bot.entity?.position;
  if (!pos || !/the_nether/i.test(String(bot?.game?.dimension || ""))) return false;
  const mem = memOf(state);
  const hpNow = Number(bot.health ?? 20);
  const hpDrop = Number.isFinite(mem._hpReflex) && hpNow < mem._hpReflex;
  mem._hpReflex = hpNow;
  const x = Math.floor(pos.x);
  const y = Math.floor(pos.y);
  const z = Math.floor(pos.z);
  const onFireCell = hotKind(blockAt(bot, x, y, z)) || hotKind(blockAt(bot, x, y - 1, z)) || hotKind(blockAt(bot, x, y + 1, z));
  let foe = null;
  let foeD = 99;
  let ranged = null;
  let rangedD = 99;
  let fireball = null;
  let fireballD = 99;
  for (const e of Object.values(bot.entities || {})) {
    const nm = entName(e);
    if (!e?.isValid || !e.position) continue;
    const d = dist3(pos, e.position);
    // iter194: an inbound projectile is the leading threat — a fireball that
    // lands before the check is exactly the "fixed target" death. Detect it
    // inside 24m regardless of hp/melee state so the shield goes up.
    if (/^(fireball|large_fireball|small_fireball)$/.test(nm)) {
      if (d <= 24 && d < fireballD) {
        fireball = e;
        fireballD = d;
      }
      continue;
    }
    // The melee swing envelope is unchanged (d < 5, swing gated at foeD<=4.2).
    if (/^(magma_cube|blaze|wither_skeleton|hoglin|zoglin|ghast|piglin_brute)$/.test(nm) && d < 5 && d < foeD) {
      foe = e;
      foeD = d;
    }
    // Ranged watch: a ghast inside 32m or a blaze inside 20m earns an aimed
    // shield even while it sits far outside the swing ring. Never a chase.
    const rangedMax = nm === "ghast" ? 32 : nm === "blaze" ? 20 : 0;
    if (rangedMax && d <= rangedMax && d < rangedD) {
      ranged = e;
      rangedD = d;
    }
  }
  // Priority: nearest inbound fireball -> melee foe in reach -> far ghast/blaze.
  const threat = fireball || foe || ranged || null;
  if (!hpDrop && !onFireCell && !threat) return false;
  // Swing first — interrupting the melee approach is what keeps the
  // knockback chain from starting. AltoClef never builds a wall before
  // swinging; the hit itself is the interrupt.
  if (foe && foeD <= 4.2) await swingAtHostile(bot, foe);
  // Turn the shield toward whatever is actually hitting: a fireball/ghast/
  // blaze outside the swing ring is never meleed, only faced.
  if (threat?.position) {
    try {
      if (typeof bot.lookAt === "function") {
        const tp = threat.position;
        await bot.lookAt(new Vec3(tp.x, (Number(tp.y) || pos.y) + 0.6, tp.z), true);
      }
    } catch {
      /* look optional */
    }
  }
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  try {
    const offReady = bot.inventory?.slots?.[45]?.name === "shield";
    if (offReady) activateShieldOnce(bot, true);
  } catch {
    /* shield optional */
  }
  // Fire on or under the bot: a placeable block on the flame cell douses
  // it — cheaper than the escape move and never resets the route.
  if (onFireCell && Date.now() < deadline - 1500) {
    for (const [fx, fy, fz] of [[x, y - 1, z], [x, y, z], [x, y + 1, z]]) {
      const fb = blockAt(bot, fx, fy, fz);
      if (!/^(fire|soul_fire)$/.test(fb?.name || "")) continue;
      const item = coverItem(bot);
      if (item) await placeIntoCell(bot, item, fx, fy, fz).catch(() => false);
      break;
    }
  }
  // hp<=15 with food: eat behind the shield. The route memory is untouched
  // — the leg resumes exactly where the reflex found it.
  if (hpNow <= 15 && (bot.food ?? 20) < 20 && Date.now() < deadline - 2500) {
    await eatCookedPorkchop(bot).catch(() => false);
  }
  log?.(`[nether] defense reflex hp=${hpNow | 0} fire=${onFireCell ? 1 : 0} foe=${foe ? entName(foe) : "-"}`);
  return true;
}

function magmaCubeThreat(bot) {
  const self = bot?.entity?.position;
  if (!self) return null;
  const hp = bot.health ?? 20;
  let best = null;
  let bestD = Infinity;
  let count = 0;
  for (const e of Object.values(bot.entities || {})) {
    if (entName(e) !== "magma_cube" || !e?.isValid || !e.position) continue;
    const dy = Math.abs(e.position.y - self.y);
    if (dy > 4) continue;
    const d = e.position.distanceTo(self);
    if (d < 7) count++;
    if (d < bestD) {
      best = e;
      bestD = d;
    }
  }
  if (!best) return null;
  // High-crust poles leave no room to sidestep a hopping cube; treat the
  // iter36 close envelope as the full 6m there even at full hp. Flat-floor
  // behavior below the crust keeps the old 4.2m reach.
  const reach = hp <= 18 || count >= 2 || self.y >= 65 ? 6 : 4.2;
  return bestD < reach ? best : null;
}

function recoveryCellCold(bot, x, y, z, mem) {
  const floor = blockAt(bot, x, y - 1, z);
  const feet = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) return false;
  if (feet && !isAir(feet) && feet.boundingBox === "block") return false;
  if (head && !isAir(head) && head.boundingBox === "block") return false;
  if (cellHazard(bot, x, y, z)) return false;
  if (hotCellBanned(mem, x, z)) return false;
  return true;
}

// Post-lava / critical-hp recovery ownership. Navigation memory stays
// intact, but its in-flight dig commitment does not: after a burn the next
// sideways block is unknown territory, not a safe continuation. The hold
// itself is deliberately boring — no digging, no jumping, no relocate —
// just a verified cold floor, sneak, shield, food and time.
async function recoveryHoldStep(bot, mcData, mem, log, deadline) {
  const p = bot.entity?.position;
  if (!p) return null;
  const now = Date.now();
  const hpNow = Number(bot.health ?? 20);
  const burning = entityOnFire(bot);
  const postLava = !!(mem._postLavaAt && now - mem._postLavaAt < 20000);
  const needed = hpNow <= 8 || (burning && hpNow <= 12) || (postLava && hpNow <= 12);
  let hold = mem?._recoveryHold;
  if (!hold && !needed) return null;
  if (!hold && Number(mem?._recoveryHoldCooldownUntil || 0) > now) return null;
  if (!hold) {
    hold = { since: now, bestHp: hpNow, lastGainAt: now };
    mem._recoveryHold = hold;
    log?.(`[nether] recovery-hold arm hp=${hpNow | 0} fire=${burning ? 1 : 0}`);
  }
  if (mem._lastHotCell && now - (mem._lastHotCell.at || 0) < 120000) {
    banHotCell(mem, mem._lastHotCell.x, mem._lastHotCell.y, mem._lastHotCell.z);
  }
  if (mem._relocate?._digCommit) mem._relocate._digCommit = null;
  halt(bot);
  try {
    bot.setControlState("sneak", true);
    bot.setControlState("sprint", false);
    bot.setControlState("jump", false);
  } catch {
    /* controls gone */
  }
  // Keep the defensive shield up while parked if anything hostile is still
  // inside the reflex envelope; the swing/wall pass itself has already run
  // in the main reflex block for this step.
  let foeNear = null;
  for (const e of Object.values(bot.entities || {})) {
    const nm = entName(e);
    const hostilePiglin = nm === "piglin" && Date.now() - (bot?._lastHurtAt || 0) <= 6000;
    if (!(/^(magma_cube|blaze|wither_skeleton|hoglin|zoglin|ghast|piglin_brute)$/.test(nm) || hostilePiglin) || !e?.isValid || !e.position) continue;
    if (e.position.distanceTo(p) < 5) {
      foeNear = e;
      break;
    }
  }
  // iter194: a parked recovery body is the easiest fireball target in the
  // nether. A ghast (<=32m), a blaze (<=20m) or an inbound fireball (<=24m)
  // keeps the shield aimed even when no melee body is inside 5m — the old
  // scan only looked at the melee ring, so the hold ate fire standing still.
  let rangedThreat = null;
  let rangedD = 99;
  let fireballThreat = null;
  let fireballD = 99;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.isValid || !e.position) continue;
    const nm = entName(e);
    const d = dist3(p, e.position);
    if (/^(fireball|large_fireball|small_fireball)$/.test(nm)) {
      if (d <= 24 && d < fireballD) {
        fireballThreat = e;
        fireballD = d;
      }
      continue;
    }
    const rangedMax = nm === "ghast" ? 32 : nm === "blaze" ? 20 : 0;
    if (rangedMax && d <= rangedMax && d < rangedD) {
      rangedThreat = e;
      rangedD = d;
    }
  }
  const anyThreat = fireballThreat || foeNear || rangedThreat || null;
  // Face the shield at whatever is throwing: never a fixed target.
  if (anyThreat?.position) {
    try {
      if (typeof bot.lookAt === "function") {
        const tp = anyThreat.position;
        await bot.lookAt(new Vec3(tp.x, (Number(tp.y) || p.y) + 0.6, tp.z), true);
      }
    } catch {
      /* look optional */
    }
  }
  if (anyThreat) {
    try {
      if (bot.inventory?.slots?.[45]?.name === "shield") activateShieldOnce(bot, true);
    } catch {
      /* shield optional */
    }
  }
  if (foeNear) {
    // Recovery is never a freeze-frame under an active melee threat. A
    // cube in reach owns the step exactly as it does outside the hold:
    // swing/shield/retreat/wall first; eating resumes only once the threat
    // is no longer inside the reflex envelope.
    if (entName(foeNear) === "magma_cube") {
      const wr = await magmaWallOff(bot, mcData, mem, log, deadline, foeNear).catch(() => null);
      if (wr) return wr;
    }
  }
  // iter194: a fresh hit during an armed hold that is already past its first
  // tick (never the post-lava arming tick of :8793) or an inbound fireball
  // means the parking spot is hot. Shield is already up above; drop the hold
  // with a short cooldown so navigation can break the fire line instead of
  // absorbing a second fireball in place.
  const hurtSinceHold = Number(bot?._lastHurtAt || 0) > (hold.since || 0);
  const damagedNow = hpNow < (hold.bestHp ?? hpNow) - 0.05 || hurtSinceHold;
  if (damagedNow || fireballThreat) {
    mem._recoveryHold = null;
    mem._recoveryHoldCooldownUntil = Date.now() + 3500;
    log?.(
      `[nether] recovery-hold bail hp=${hpNow | 0} fire=${burning ? 1 : 0} threat=${fireballThreat ? "fireball" : anyThreat ? entName(anyThreat) : "-"}`
    );
    return null;
  }
  const fx = Math.floor(p.x);
  const fy = Math.floor(p.y);
  const fz = Math.floor(p.z);
  if (!recoveryCellCold(bot, fx, fy, fz, mem)) {
    // Only a same-level cardinal sneak step is legal here. A pathfinder or
    // a dig could recreate the exact hot-floor/overshoot class this hold is
    // supposed to close; staying put is preferable when no verified cell is
    // adjacent.
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (Date.now() > deadline - 1600) break;
      const cx = fx + dx;
      const cz = fz + dz;
      if (!recoveryCellCold(bot, cx, fy, cz, mem)) continue;
      if (await sneakStepTo(bot, cx, fy, cz, Math.min(1400, Math.max(500, deadline - Date.now() - 500))).catch(() => false)) break;
    }
    halt(bot);
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
  }
  const openRecoveryContact = foeNear?.position && foeNear.position.distanceTo(p) <= 2.2;
  if ((bot.food ?? 20) < 20 && (bot.health ?? 20) <= 16 && !openRecoveryContact && Date.now() < deadline - 3200) {
    await eatNetherRecoveryFood(bot).catch(() => false);
    halt(bot);
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
  }
  const hpAfter = Number(bot.health ?? hpNow);
  if (hpAfter > (hold.bestHp ?? hpNow) + 0.05) {
    hold.bestHp = hpAfter;
    hold.lastGainAt = Date.now();
  }
  const fireAfter = entityOnFire(bot);
  const recovered = !fireAfter && hpAfter >= 14;
  // iter194: under a live ranged threat that is not letting hp climb, 12s of
  // parking is 12s of free fireballs — compress the stall escape to 5s. A
  // calm post-lava hold with nothing in range keeps the 12s/25s window.
  const stalledMs = anyThreat && hpAfter <= (hold.bestHp ?? hpAfter) ? 5000 : 12000;
  const stalled = Date.now() - (hold.lastGainAt || hold.since) > stalledMs;
  const tooLong = Date.now() - hold.since > 25000;
  if (recovered || (!fireAfter && stalled) || tooLong) {
    mem._recoveryHold = null;
    if (!recovered && mem) mem._recoveryHoldCooldownUntil = Date.now() + 10000;
    log?.(`[nether] recovery-hold ${recovered ? "done" : "timeout"} hp=${hpAfter | 0} fire=${fireAfter ? 1 : 0}`);
    return null;
  }
  return travelDone(log, `nether recovery-hold hp=${hpAfter | 0} fire=${fireAfter ? 1 : 0}`);
}

// iter26 (run-28 pocket death at (-18,76,-17), hp 20→0): a magma_cube at
// reach in a ledge/pocket context — or anywhere at hp<=16 — is never a
// melee trade: the bounce clears the lip before the blade lands. Shield
// parked in the off-hand, sneak held, the retreat walks 1-2 cells into
// rock or an open tunnel mouth (a flush wall cell is dug — seep-jacketed
// and floor-locked like the burrow), then a 2-block BLAST_FIRM wall goes
// up on the cube's line. The step leaves through the tunnel behind the
// retreat heading; the cube keeps the shelf.
async function magmaWallOff(bot, mcData, state, log, deadline, cube) {
  const self = bot.entity?.position;
  if (!self || !cube?.position) return null;
  const cubeD = dist3(cube.position, self);
  // Shield stays up, aimed at the cube. Dropping it between the swing and
  // the next hit is how a split swarm lands a full second of melee.
  await raiseShieldAt(bot, cube);
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  const ax0 = self.x - cube.position.x;
  const az0 = self.z - cube.position.z;
  const prim = Math.abs(ax0) >= Math.abs(az0) ? [Math.sign(ax0) || 1, 0] : [0, Math.sign(az0) || 1];
  // iter36 run-46: swing BEFORE anything moves — the hit interrupts the
  // cube's approach, and the knockback chain that ends in lava never
  // starts. Then the lava-proximity rule: hot mass within 2 cells of the
  // bot means NO retreat step at all (every sideways hop near a lava lip
  // is one more knockback vector into it) — wall in place instead.
  if (cubeD <= 4.2) await swingAtHostile(bot, cube);
  let lavaNear = false;
  {
    const bx = Math.floor(self.x);
    const by = Math.floor(self.y);
    const bz = Math.floor(self.z);
    // Upper-crust lava is often a pocket two or three cells past the lip.
    // A 2-cell probe still let the retreat tunnel carry the bot across the
    // pocket mouth (run-96); scan the full four-cell maneuver envelope at
    // floor/feet/head before choosing whether any sideways retreat is legal.
    outer: for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        if (Math.abs(dx) + Math.abs(dz) > 4) continue;
        for (const dy of [-1, 0, 1]) {
          if (hotKind(blockAt(bot, bx + dx, by + dy, bz + dz))) {
            lavaNear = true;
            break outer;
          }
        }
      }
    }
  }
  // Away first, then the two laterals — the toward-cube cardinal is never
  // a retreat. Each heading gets up to 2 cells; the first that moves ends it.
  const dirs = lavaNear ? [] : [prim, [prim[1], prim[0]], [-prim[1], -prim[0]]];
  const named = (b) => b && (fortressBlockName(b.name) || SPAWNER.test(b.name || ""));
  const undig = (b) => b && !isAir(b) && b.boundingBox === "block" && !diggable(b);
  let backed = 0;
  let backDir = null;
  for (const [dx, dz] of dirs) {
    if (backed > 0 || Date.now() > deadline - 3500) break;
    for (let s = 0; s < 2; s++) {
      if (Date.now() > deadline - 2800) break;
      const p = bot.entity?.position;
      if (!p) break;
      const cx = Math.floor(p.x) + dx;
      const cy = Math.floor(p.y);
      const cz = Math.floor(p.z) + dz;
      const cf = blockAt(bot, cx, cy, cz);
      const ch = blockAt(bot, cx, cy + 1, cz);
      const fl = blockAt(bot, cx, cy - 1, cz);
      if (hotKind(cf) || hotKind(ch) || hotKind(fl)) break;
      if (cellHazard(bot, cx, cy, cz) || lavaGoal(bot, cx, cy, cz)) break;
      if (named(cf) || named(ch) || undig(cf) || undig(ch)) break;
      if (!(isAir(cf) && isAir(ch) && standableFloor(fl))) {
        if (!(diggable(cf) || diggable(ch))) break;
        // A flush wall cell is the retreat too — dig it under the burrow's
        // seep jacket, then the same floor-lock before stepping in.
        let seep = false;
        for (const [ox2, oy2, oz2] of BORE_FACES) {
          const fb = blockAt(bot, cx + ox2, cy + oy2, cz + oz2);
          if (!/^(lava|flowing_lava)$/.test(fb?.name || "")) continue;
          const item = coverItem(bot);
          if (!item || !(await placeIntoCell(bot, item, cx + ox2, cy + oy2, cz + oz2))) {
            seep = true;
            break;
          }
        }
        if (seep) break;
        if (diggable(cf) && !(await digSolid(bot, mcData, cx, cy, cz, deadline))) break;
        if (Date.now() < deadline - 1500 && diggable(blockAt(bot, cx, cy + 1, cz))) {
          await digSolid(bot, mcData, cx, cy + 1, cz, deadline);
        }
        if (!standableFloor(blockAt(bot, cx, cy - 1, cz))) break; // floor-lock
        if (cellHazard(bot, cx, cy, cz) || lavaGoal(bot, cx, cy, cz)) break;
      }
      const ok = await safeGoto(bot, mcData, cx, cy, cz, 1, deadline).catch(() => false);
      const np = bot.entity?.position;
      if (!(ok && np && Math.floor(np.x) === cx && Math.floor(np.y) === cy && Math.floor(np.z) === cz)) break;
      backed += 1;
      backDir = [dx, dz];
    }
  }
  // The 2-block BLAST_FIRM seal on the cube's line — feet AND head of the
  // cell between the retreat cell and the shelf the cube still owns. A
  // cell already holding mass counts; one that will not take a block is
  // skipped, never forced.
  let walled = 0;
  const p2 = bot.entity?.position;
  if (p2 && Date.now() < deadline - 1500) {
    const bx = Math.floor(p2.x);
    const by = Math.floor(p2.y);
    const bz = Math.floor(p2.z);
    const tdx = cube.position.x - p2.x;
    const tdz = cube.position.z - p2.z;
    const [wx, wz] = Math.abs(tdx) >= Math.abs(tdz) ? [Math.sign(tdx) || 1, 0] : [0, Math.sign(tdz) || 1];
    for (const dy of [0, 1]) {
      const cx = bx + wx;
      const cy = by + dy;
      const cz = bz + wz;
      // The seal is the cell between the bot and the cube, never the body.
      // A tread that intersects the player AABB is the moved-wrongly place.
      if (cellHitsBot(bot, cx, cy, cz)) continue;
      const cur = blockAt(bot, cx, cy, cz);
      if (cur && !isAir(cur)) {
        walled += 1;
        continue;
      }
      if (Date.now() > deadline - 1500) break;
      const item = pickBridgeItem(bot, true) || coverItem(bot);
      if (!item) break;
      if (await placeIntoCell(bot, item, cx, cy, cz).catch(() => false)) walled += 1;
    }
  }
  // Leave via the tunnel — the retreat heading becomes the beam so the
  // bore leaves AWAY from the cube. No budget: the sealed cell still ends
  // the step and the next step's tunnel continues the leave.
  if (backDir) commitBeam(state, backDir[0] !== 0 ? "x" : "z", backDir[0] !== 0 ? backDir[0] : backDir[1]);
  // lavaNear intentionally produced no retreat headings. Continuing into a
  // generic tunnel anyway defeats the wall-off and was the fatal run-96
  // path: cube behind, tunnel ahead, lava pocket beside the crust. In that
  // case the correct end state is boring but alive — sneak, shield, seal.
  const packed = magmaCubesNear(bot, 7);
  const contact = cubeD <= 4.2 || packed.length >= 2 || (bot.health ?? 20) <= 16;
  // Contact, a split pair, or hp<=16 is not a tunnel. Walking the bore
  // while the cubes are in the pocket is the burst that killed the climb.
  if (!lavaNear && !contact && Date.now() < deadline - 6000) {
    const out = await fortressTunnel(bot, mcData, state, log, deadline).catch(() => null);
    if (out) return out;
  }
  if (contact) await raiseShieldAt(bot, climbMagmaInterrupt(bot) || cube);
  halt(bot);
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  return travelDone(log, `nether walloff magma_cube @${cubeD.toFixed(1)} back${backed} w${walled}`);
}

// iter78: controlled vertical breakthrough from bare upper crust. This is
// deliberately NOT the general open-pole escape: it is admitted only on the
// protected high lane when a full 3x3 air shaft to diggable roof mass is
// already visible, lava-free, affordable, and no cube/close ghast owns the
// column. poleUp still owns center-lock, floor verification, dig lava-guard,
// ghost-floor rollback and fall arrest; bareCrust only skips the enclosure
// requirement that made a 13-block air gap to the roof impossible to cross.
async function roofCrustPillar(bot, mcData, state, log, deadline) {
  const p0 = bot.entity?.position;
  if (!p0) return null;
  const mem = memOf(state);
  const x = Math.floor(p0.x);
  const y = Math.floor(p0.y);
  const z = Math.floor(p0.z);
  if (y < 88 || mem._descentLock) return null;
  if (magmaCubeThreat(bot)) return null;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e.isValid === false || entName(e) !== "ghast") continue;
    if (e.position.distanceTo(p0) < 32) return null;
  }
  const maxY = Math.min(116, y + 24);
  let ceilingY = 0;
  for (let yy = y + 1; yy <= maxY; yy++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (hotKind(blockAt(bot, x + dx, yy, z + dz))) return null;
      }
    }
    const c = blockAt(bot, x, yy, z);
    if (c && !isAir(c)) {
      if (!PREFERRED.test(c.name || "") || !diggable(c)) return null;
      ceilingY = yy;
      break;
    }
  }
  if (!ceilingY) return null;
  const gap = ceilingY - y;
  if (firmStock(bot) < gap + 6) return null;
  const capY = Math.min(116, ceilingY + 3);
  const rose = await poleUp(bot, mcData, state, deadline, capY, gap + 5, {
    bareCrust: true,
    committed: true,
    center: 0.16,
    hpIn: bot.health ?? 20,
  }).catch(() => 0);
  const p1 = bot.entity?.position;
  if (rose > 0 && p1 && p1.y >= p0.y + 0.8) {
    mem._roofMode = true;
    mem._workY = null;
    mem._riseMiss = 0;
    return travelDone(log, `fortress crust-pillar y=${Math.floor(p0.y)}->${Math.floor(p1.y)}`);
  }
  return null;
}

// Sneak-guarded pole toward the band (or, called with a roof capY, up to
// the highway level): dig the two shaft cells overhead, jump, place the
// tread under our feet while airborne. Stops on undiggable mass — that IS
// the fortress shell or a spawner — on a missing chunk, on ~+maxRise, or
// at capY. Treads only ever go on covers. Before each overhead dig the
// shaft cell's 4 lateral neighbors and the cell above it are checked for
// lava — a column that would open a seep is abandoned, not dug.
// iter26: `opts.openOk` lets a caller that already laid the lip run the
// tread-jump on an exposed ledge (the cliffShaftEscape guarded pole —
// the iter25 burrow-first rule still holds everywhere else); `opts.center`
// tightens the parked check for it (|frac-0.5|<0.2, the hard center).
async function poleUp(bot, mcData, state, deadline, capY, maxRise = 16, opts) {
  if (!coverItem(bot)) return 0;
  const q0 = bot.entity?.position;
  if (!q0) return 0;
  const mem = memOf(state);
  const yIn = Math.floor(q0.y);
  // run 101157 + iter22: same pinned-rise valve as the stair — three
  // dead climbs and this level is the working horizon, not 104. Gate at
  // y>=48 so a canyon-level _workY holds; the pin waits on the sidestep
  // budget (2 tries) like everywhere else.
  const roofCap = Number.isFinite(capY) && capY >= 112;
  if (yIn >= 48 && !roofCap) {
    if (Number.isFinite(mem._workY) && yIn >= mem._workY) return 0;
    if ((mem._riseMiss || 0) >= 3 && (mem._riseSteps || 0) >= 2 && !Number.isFinite(mem._workY)) {
      mem._workY = yIn;
      mem._riseWhy = `worky:${yIn}`;
      return 0;
    }
  }
  // Same roof exception as stairUp: _workY is a low-band travel horizon,
  // never a ceiling on an explicit ROOF_LO pole.
  const cap = Math.min(Number.isFinite(capY) ? capY : Math.min(Math.floor(q0.y) + 12, BAND_HI - 2), !roofCap && Number.isFinite(mem._workY) ? mem._workY : Infinity);
  // iter29 run-32: a column the slip/hp abort banned never re-jumps open.
  const sx = Math.floor(q0.x);
  const sz = Math.floor(q0.z);
  if (opts?.openOk && !opts?.committed && openJumpBanned(mem, sx, sz)) return 0;
  let rose = 0;
  let foeSwings = 0;
  let lastY = yIn; // open-pole slip detector — the tread only ever rises
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  try {
    while (Date.now() < deadline - 1500 && rose < maxRise) {
      if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
      // run 060002: the column pole dug a magma cube into the shaft and
      // kept climbing while it burned (hp 20→1 in 8s). Below 14 hp the
      // climb stops feeding the fight; a hostile already in the dig column
      // gets swung at before the head cell exposes it overhead.
      if ((bot.health ?? 20) <= 14) break;
      if (opts?.bareCrust && magmaCubeThreat(bot)) break;
      // A committed / fullRoof pole does not keep jumping once a cube, a
      // split pair, or hp<=16 is in the shaft. The step isolates instead.
      if ((opts?.committed || opts?.noBurrow) && climbMagmaInterrupt(bot)) break;
      if (opts?.bareCrust && Number.isFinite(opts?.hpIn) && (bot.health ?? 20) < opts.hpIn - 0.5) break;
      if (opts?.stubPush && stubPushAbort(bot)) break;
      const p = bot.entity?.position;
      if (!p) break;
      const foe = Object.values(bot.entities || {}).find((e) => {
        if (!e || e === bot.entity || !e.position) return false;
        const nm = entName(e);
        if (NEVER_ATTACK.test(nm)) return false;
        if (!/^(magma_cube|blaze|wither_skeleton|skeleton|hoglin|zoglin|creeper|spider|silverfish|endermite)$/.test(nm)) return false;
        // iter31c run-38: a magma cube hop reaches past the old 1.9 box —
        // widen its window to a real melee range; other foes keep it.
        if (nm === "magma_cube") return dist3(e.position, p) < 3.4 && e.position.y - p.y < 5;
        return (
          Math.abs(e.position.x - p.x) < 1.9 &&
          Math.abs(e.position.z - p.z) < 1.9 &&
          e.position.y - p.y > -0.8 &&
          e.position.y - p.y < 4.4
        );
      });
      if (foe) {
        foeSwings += 1;
        if (foeSwings > 10) break;
        try {
          const aim = typeof foe.position.offset === "function" ? foe.position.offset(0, 0.8, 0) : new Vec3(foe.position.x, foe.position.y + 0.8, foe.position.z);
          if (typeof bot.lookAt === "function") await bot.lookAt(aim, true);
        } catch {
          /* facing is best-effort */
        }
        try {
          bot.attack(foe);
        } catch {
          /* swing anyway */
        }
        await sleep(240);
        continue;
      }
      // run 063744: a ghast fireball knocked the bot off the open pole at
      // y=95 and it fell 25 blocks. A ghast inside ~52m earns a shield and
      // a parapet on the pole-top side the slide would carry it toward —
      // inside a walled shaft the place refuses quietly and costs nothing.
      const gh = Object.values(bot.entities || {}).find(
        (e) =>
          e &&
          e !== bot.entity &&
          e.position &&
          /ghast/i.test(entName(e)) &&
          e.isValid !== false &&
          dist3(e.position, p) < 52
      );
      if (gh) {
        try {
          const aim = typeof gh.position.offset === "function" ? gh.position.offset(0, 0.8, 0) : new Vec3(gh.position.x, gh.position.y + 0.8, gh.position.z);
          if (typeof bot.lookAt === "function") await bot.lookAt(aim, true);
        } catch {
          /* facing is best-effort */
        }
        try {
          if (bot.inventory?.slots?.[45]?.name === "shield") activateShieldOnce(bot, true);
        } catch {
          /* off-hand gone */
        }
        const gdx = gh.position.x - p.x;
        const gdz = gh.position.z - p.z;
        const [bx2, bz2] = Math.abs(gdx) >= Math.abs(gdz) ? [-Math.sign(gdx), 0] : [0, -Math.sign(gdz)];
        const item = coverItem(bot);
        if (item) {
          await executeAction(
            bot,
            {
              type: "place",
              item: item.name,
              x: Math.floor(p.x) + bx2,
              y: Math.floor(p.y),
              z: Math.floor(p.z) + bz2,
              face: bx2 > 0 ? "east" : bx2 < 0 ? "west" : bz2 > 0 ? "south" : "north",
            },
            mcData
          ).catch(() => ({ ok: false }));
        }
      }
      const x = Math.floor(p.x);
      const y = Math.floor(p.y);
      const z = Math.floor(p.z);
      if (y >= cap) break;
      // The block under our feet is the place ref — no face, no tread.
      const floor = blockAt(bot, x, y - 1, z);
      if (!floor || isAir(floor) || floor.boundingBox !== "block" || hotKind(floor)) break;
      // iter25 (runs 26/27): a jump off an exposed lip stacks the run on
      // one tread — burrow 2-3 cells into the nearest rock face and rise
      // inside the sealed shaft instead. No diggable face in ~6m means no
      // ledge jump at all. Checked every iteration: a shaft that breaks
      // out of a thin crust mid-rise is a fresh lip.
      // iter26: opts.openOk skips this for the lip-guarded escape pole —
      // the caller already proved floor+stock and laid the lip.
      // iter35 run-43/44: below the band that burrow IS the failure — the
      // shaft broke into a cavern and the burrow walked thin crust over
      // void ~20m off the column. The gate digs the cavity ceiling or
      // gathers wall stock and lets the tread-jump rise in-column; only
      // a floor probed >=2 deep with firmStock>=32 earns the burrow.
      if (!opts?.openOk && !opts?.bareCrust && hasExposedCliff(bot)) {
        // A fullRoof shaft must not burrow off the committed wall. The
        // caller enters the mass first; an open lip here is a stop.
        if (opts?.noBurrow) break;
        const out =
          y < SHAFT_TARGET
            ? await sealedBurrowOut(bot, mcData, deadline, 6, state).catch(() => null)
            : (await cliffWallBurrow(bot, mcData, deadline).catch(() => false))
              ? "burrow"
              : null;
        if (out === "burrow") continue; // re-read the position inside the wall
        if (!out) break;
        // "ceiling"/"gather": stay in the column — the dig-overhead +
        // tread-jump below rises into the opened space, never sideways.
      }
      // iter29 run-32: openOk re-earns EVERY jump cell — the lip at the
      // base does not wall the cells above it. A banned column, a >=2m
      // slip off a tread, or hp<18 disarms the open pole (ban ~10min +
      // eat); a bare >6m side earns the burrow first, then a verified
      // 1x2 rail on firm stock, else refusal — never a bare 1x1 jump.
      if (opts?.openOk) {
        if (!opts?.committed && (openJumpBanned(mem, x, z) || openJumpBanned(mem, sx, sz))) break;
        if (y <= lastY - 2 || (bot.health ?? 20) < 18) {
          mem._noOpenJump = { x: sx, z: sz, t: Date.now() };
          if ((bot.food ?? 20) < 20 && (bot.health ?? 20) < 18) await eatCookedPorkchop(bot).catch(() => false);
          break;
        }
        lastY = y;
        if (!jumpEnclosedSafe(bot, x, y, z)) {
          if (opts?.noBurrow) {
            // The outer face of a fullRoof wall fails the open-jump check.
            // Digging the ceiling stays in that column. Burrow and rail are
            // what walked run 108 off (-28,-69). A lip that is not itself
            // the wall still stops — the caller enters before this pole.
            // iter96 run 115: a valid end=115 column whose own deep 1x1 dug
            // shaft drops roofJoinColumn's 8-sample run (bestRun<8 -> null)
            // is still the shaft — accept it via the same cold, solid-
            // overhead continuation test the enter loop uses. Lava/cliff/
            // cube/ghast all still fail roofClimbContinuation.
            const col = roofJoinColumn(bot, x, y, z);
            if (!(col && col.maxRunEnd >= 104) && !roofClimbContinuation(bot, x, y, z)) break;
          } else {
            if (await cliffWallBurrow(bot, mcData, deadline).catch(() => false)) continue;
            const railed = firmStock(bot) >= 16 && (await railOpenSides(bot, x, y, z, deadline).catch(() => false));
            if (!(railed && jumpEnclosedSafe(bot, x, y, z))) break;
          }
        }
      }
      const digHeights = opts?.noBurrow ? [1, 2, 3] : [1, 2];
      for (const dy of digHeights) {
        const b = blockAt(bot, x, y + dy, z);
        if (!b || hotKind(b)) return rose;
        if (isAir(b)) continue;
        if (!diggable(b)) return rose; // touching solid mass overhead
        // Lava hugging the shaft cell or sitting over it turns the dig
        // into a seep — bail the column before the pick ever swings.
        let shaftHot = /^(lava|flowing_lava)$/.test(blockAt(bot, x, y + dy + 1, z)?.name || "");
        if (!shaftHot) {
          for (const [lx2, lz2] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            if (/^(lava|flowing_lava)$/.test(blockAt(bot, x + lx2, y + dy, z + lz2)?.name || "")) {
              shaftHot = true;
              break;
            }
          }
        }
        if (shaftHot) return rose;
        if (!(await digSolid(bot, mcData, x, y + dy, z, deadline))) return rose;
      }
      const item = coverItem(bot);
      if (!item) break;
      // iter25 center-lock: the tread-jump fires only from the cell's
      // middle — |frac-0.5|<0.22 on x/z with every move key dead for the
      // tick — so the pole stacks straight and the boots never graze the
      // lip. A park that will not seat ends the climb, not the run.
      // iter26: opts.center tightens it for the lip-guarded escape pole.
      let sideWalls = 0;
      for (const [wdx, wdz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const wb = blockAt(bot, x + wdx, y, z + wdz);
        if (wb && !isAir(wb) && wb.boundingBox === "block") sideWalls++;
      }
      // A walled fullRoof shaft can stack from a wider center. An open lip
      // keeps the tight park — that slide is the fall the 0.22 gate exists for.
      const ctr = opts?.noBurrow && sideWalls >= 2 ? Math.max(opts?.center ?? 0.22, 0.4) : (opts?.center ?? 0.22);
      const ccx = x + 0.5;
      const ccz = z + 0.5;
      let parked = Math.abs(p.x - ccx) < ctr && Math.abs(p.z - ccz) < ctr;
      // iter98 run 117: a frozen fullRoof pole at (-15,69,-66) could not reach
      // the 0.4 center (wedged against the shaft wall) and returned 0 for 34s.
      // In a WALLED shaft (>=2 solid cardinals) walls hold the bot on the cell
      // — there is no open lip to graze — so being anywhere in the target cell
      // is a safe park. Open faces keep the strict center gate.
      if (!parked && opts?.noBurrow && sideWalls >= 2 && Math.floor(p.x) === x && Math.floor(p.z) === z) parked = true;
      const parkTries = opts?.noBurrow ? 16 : 8;
      for (let t = 0; !parked && t < parkTries && Date.now() < deadline - 1500; t++) {
        try {
          if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(ccx, (bot.entity?.position?.y ?? y) + 1.4, ccz), true);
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
        parked = !!q && Math.floor(q.x) === x && Math.floor(q.z) === z && Math.abs(q.x - ccx) < ctr && Math.abs(q.z - ccz) < ctr;
      }
      try {
        bot.setControlState("forward", false);
      } catch {
        /* controls gone */
      }
      if (!parked) break;
      // All four move keys stay dead for the jump tick — a held key is a
      // lateral slide the one-wide tread cannot afford.
      for (const k of ["forward", "back", "left", "right"]) {
        try {
          bot.setControlState(k, false);
        } catch {
          /* already clear */
        }
      }
      try {
        bot.setControlState("jump", true);
      } catch {
        /* grounded */
      }
      // run 0914: same "block is still air" refuse as the rise pole —
      // the feet must clear the target cell before the server takes it.
      const jt0 = Date.now();
      while (Date.now() - jt0 < 900 && (bot.entity?.position?.y ?? y) - y < 1.12) {
        // iter25: the under-feet ref rolling back mid-jump is a ghost
        // floor — stop waiting on it and fall to the retreat below.
        if (!standableFloor(blockAt(bot, x, y - 1, z))) break;
        await sleep(40);
      }
      try {
        bot.setControlState("jump", false);
      } catch {
        /* grounded */
      }
      if ((bot.entity?.position?.y ?? y) - y >= 1.1 && !cellHitsBot(bot, x, y, z) && !climbMagmaInterrupt(bot)) {
        await executeAction(
          bot,
          { type: "place", item: item.name, x, y, z, face: "top" },
          mcData
        ).catch(() => ({ ok: false }));
      }
      await sleep(220);
      const np = bot.entity?.position;
      if (!np || np.y < y + 0.6) {
        halt(bot); // fell — freeze now, drift off a phantom tread is the fall
        break; // only a verified level counts
      }
      // Ghost-floor guard: a refused under-feet place can predict locally,
      // pass the position check, then roll back with the bot on top of it.
      // iter25: ghostFloorBack-style instant retreat — every key dead,
      // sneak held, and one step onto a verified standable neighbor cell
      // when one stands in arm's reach.
      if (!standableFloor(blockAt(bot, x, y, z))) {
        halt(bot);
        try {
          bot.setControlState("sneak", true);
        } catch {
          /* controls gone */
        }
        // iter94: the neighbor sneak is how a fullRoof tread failure walked
        // off (8,-96) into the air gap and burned the column as an entry miss.
        if (opts?.noBurrow) break;
        const qx = Math.floor(np.x);
        const qy = Math.floor(np.y);
        const qz = Math.floor(np.z);
        for (const [rdx, rdz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const rx = qx + rdx;
          const rz = qz + rdz;
          if (cellHazard(bot, rx, qy, rz)) continue;
          if (!standableFloor(blockAt(bot, rx, qy - 1, rz))) continue;
          const rf = blockAt(bot, rx, qy, rz);
          const rh = blockAt(bot, rx, qy + 1, rz);
          if ((rf && !isAir(rf) && rf.boundingBox === "block") || (rh && !isAir(rh) && rh.boundingBox === "block")) continue;
          await sneakStep(bot, rx, qy, rz, deadline).catch(() => false);
          break;
        }
        break;
      }
      rose += 1;
    }
  } finally {
    try {
      bot.setControlState("jump", false);
      bot.setControlState("sneak", false);
    } catch {
      /* controls gone */
    }
    // run 101157 + iter22: count the dead pole — three misses pin this
    // level as the working horizon once the sidestep budget is spent; a
    // real +1 resets the streak and re-arms the sidesteps.
    // iter28 run-30: verified levels count too — a pole that rose then
    // stepped back off still made the progress the streak measures.
    const yOut = Math.floor(bot.entity?.position?.y ?? NaN);
    if (rose > 0 || yOut >= yIn + 1) {
      mem._riseMiss = 0;
      mem._riseSteps = 0;
    } else if (yIn >= 48) {
      mem._riseMiss = (mem._riseMiss || 0) + 1;
      if (mem._riseMiss >= 3 && (mem._riseSteps || 0) >= 2 && !Number.isFinite(mem._workY)) {
        mem._workY = yIn;
        mem._riseWhy = `worky:${yIn}`;
      }
    }
  }
  return rose;
}

// One cell onto the deck: face it and hold forward under sneak — the sneak
// key, not the floor check, is what keeps a 1-wide edge from being a fall.
async function sneakStep(bot, nx, y, nz, deadline) {
  // iter38 run-50: hot-corridor prescan — the ledge leg walked y=41->40
  // straight into the lava lake because no move primitive ever checked the
  // corridor at walk level. Veto: hot at the target column (head/feet/
  // floor), hot in the beyond-cell column along the move direction, or a
  // hot first-non-air surface within 3 down of the beyond column (the
  // shelf descending into the lake). Consistent with doctrine: magma
  // floors are already unstandable, and decking over lava lakes has been
  // a beam veto since iter31b.
  {
    const bp = bot.entity?.position;
    if (bp) {
      const mx = nx + 0.5 - bp.x;
      const mz = nz + 0.5 - bp.z;
      const ml = Math.hypot(mx, mz) || 1;
      const ux = Math.round(mx / ml);
      const uz = Math.round(mz / ml);
      let hot = false;
      for (const dy of [0, -1, 1]) {
        const b = blockAt(bot, nx, y + dy, nz);
        if (hotKind(b)) hot = true;
      }
      const bx = nx + ux;
      const bz = nz + uz;
      if (!hot) {
        for (const dy of [0, -1, 1]) {
          const b = blockAt(bot, bx, y + dy, bz);
          if (hotKind(b)) hot = true;
        }
      }
      if (!hot) {
        for (let dy = 0; dy >= -3; dy--) {
          const b = blockAt(bot, bx, y + dy, bz);
          if (!b || isAir(b)) continue;
          if (hotKind(b)) hot = true;
          break;
        }
      }
      if (hot) {
        bot._lastStepVeto = "hot";
        return false;
      }
    }
  }
  try {
    bot._lastStepVeto = null;
    if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(nx + 0.5, y + 0.5, nz + 0.5), true);
  } catch {
    /* facing is best-effort */
  }
  try {
    bot.setControlState("forward", true);
  } catch {
    /* controls gone */
  }
  let ok = false;
  const until = Math.min(deadline - 600, Date.now() + 2200);
  while (Date.now() < until) {
    await sleep(70);
    const p = bot.entity?.position;
    if (!p || p.y < y - 1.2) break;
    if (Math.floor(p.x) === nx && Math.floor(p.y) === y && Math.floor(p.z) === nz) {
      ok = true;
      break;
    }
  }
  try {
    bot.setControlState("forward", false);
  } catch {
    /* controls gone */
  }
  return ok;
}

// No rock in reach: a guarded 1-wide deck at the same y along the tunnel
// axis — never below y=42. The deck block hangs on the end face of the
// floor under the bot; every fourth cell gets a side parapet against ghast
// sightlines. run 044623/0441 basalt pocket (-13,48,36..49): air or lava
// AT/BELOW deck level is exactly what this bridge exists for — only
// body-level lava/fire or a ghast with a sight ray vetoes. Runs ~20 cells.
// Open deck (void beside the axis) spends BLAST_FIRM first — a fireball
// pops netherrack — and a live ghast/fireball or an hp drop raises the
// shield and walls the threat side, ONE block per event. A >=3-deep
// diggable mass face ahead or beside hands the leg back to the tunnel.
async function sneakBridge(bot, mcData, state, deadline, opts) {
  const axis = axisOf(state) || "x";
  const sign = signOf(state);
  const face = axis === "x" ? (sign > 0 ? "east" : "west") : sign > 0 ? "south" : "north";
  const [px, pz] = axis === "x" ? [0, 1] : [1, 0];
  const sface = axis === "x" ? "south" : "east";
  const oppFace = axis === "x" ? "north" : "west";
  const fx = axis === "x" ? sign : 0;
  const fz = axis === "z" ? sign : 0;
  // iter54 negative scan gate (run 76): the bot bridged z 9->33 at y=71
  // across scan-proven void, stalled on a dead end and died retreating.
  // before its first cell — the zero-move sends the beam to rotateBeam,
  {
    const pv = bot.entity?.position;
    // iter56: a deck leg INTO the spawn portal mouth is re-entry to the
    // overworld — refuse the leg before its first cell.
    if (pv && portalBanned(memOf(state), Math.floor(pv.x) + fx, Math.floor(pv.z) + fz, pv)) {
      state._bridgeWhy = "portalban";
      return 0;
    }
  }
  // Boring beats decking: a 1x2 face of diggable nether mass (netherrack,
  // basalt, blackstone) at least 3 deep — ahead on the axis, or a full
  // column on either side — is fortressTunnel's leg, not a deck shadowing
  // a cliff. The caller's contract is `moved > 0` or re-route, so any
  // non-number return sends the leg back the way a 0 does; the flag on it
  // just names the reason for whoever logs next.
  const mem = memOf(state);
  const pos0 = bot.entity?.position;
  if (pos0) {
    const bx = Math.floor(pos0.x);
    const by = Math.floor(pos0.y);
    const bz = Math.floor(pos0.z);
    const massAt = (mx, my, mz) => {
      const b = blockAt(bot, mx, my, mz);
      return !!(b && PREFERRED.test(b.name || "") && diggable(b));
    };
    // The column the bore would stand on: a 1x2 cut into a fin of rock
    // hanging over void is a drop, not a tunnel — counted depths need a
    // real floor cell under them.
    const boreFloor = (mx, mz) => {
      const b = blockAt(bot, mx, by - 1, mz);
      return !!(b && !isAir(b) && !hotKind(b) && b.boundingBox === "block");
    };
    // The first solid column must fill the 1x2 bore (it is the mouth the dig
    // opens); deeper columns count on either level — mixed strata still
    // dig. ~4m of corridor ends the deck leg in favor of the tunnel:
    // inside rock no ghast or magma_cube knock reaches the walk. In the
    // 64..74 band a WALKABLE air mouth (floor under, no hazard) is skipped
    // for up to two cells — fortressTunnel digs the mouth itself — while
    // the solid face still starts inside arm's reach. A void mouth is the
    // open-bridge case and stays depth 0.
    const inBand = by >= BAND_LO && by <= BAND_HI;
    const depth = (dx, dz) => {
      let d = 0;
      for (let k = 1; k <= 5; k++) {
        const mx = bx + dx * k;
        const mz = bz + dz * k;
        const mf = massAt(mx, by, mz);
        const mh = massAt(mx, by + 1, mz);
        if ((d === 0 ? mf && mh : mf || mh) && boreFloor(mx, mz)) {
          d += 1;
          continue;
        }
        if (d === 0 && inBand && k <= 2) {
          const ff = blockAt(bot, mx, by, mz);
          const hh = blockAt(bot, mx, by + 1, mz);
          if (isAir(ff) && isAir(hh) && boreFloor(mx, mz) && !cellHazard(bot, mx, by, mz)) continue;
        }
        break;
      }
      return d;
    };
    if (depth(fx, fz) >= 3 || depth(fz, fx) >= 3 || depth(-fz, -fx) >= 3) {
      mem._openRun = 0; // mass on the beam — the open-void run is over
      return { tunnellable: true, ok: true, phase: "blaze", message: "prefer tunnel" };
    }
  }
  // Deck stock: NETHER_BRIDGE_BLOCKS when the shared contract is present,
  // else the cover/netherrack trio. Under ~8 the run dies mid-deck (run
  // 044623 churned a cell per step) — top up first, bail when still dry.
  const blist = typeof NETHER_BRIDGE_BLOCKS !== "undefined" ? NETHER_BRIDGE_BLOCKS : null;
  const isMat = (nm) => {
    if (!nm) return false;
    try {
      if (typeof blist === "function") return !!blist(nm);
      if (blist instanceof RegExp) return blist.test(nm);
      if (blist && typeof blist.has === "function") return !!blist.has(nm);
      if (blist && typeof blist.includes === "function") return !!blist.includes(nm);
    } catch {
      /* odd list shape — fall back */
    }
    return nm === "netherrack" || nm === "cobbled_deepslate" || nm === "cobblestone";
  };
  const stock = () => {
    let n = 0;
    for (const it of invItems(bot)) if (it && isMat(it.name)) n += it.count || 0;
    return n;
  };
  if (stock() < 8 && typeof refillNetherBlocks === "function") {
    try {
      await refillNetherBlocks(bot, mcData, state, null, deadline);
    } catch {
      /* refill is best-effort */
    }
  }
  if (stock() < 8) {
    state._bridgeWhy = `stock:${stock()}`;
    return 0;
  }
  // run 1004 (154,52,10): starting an open leg under ~48 stock is what
  // burned 153 blocks over 135m and stranded dry. Refuse BEFORE the first
  // cell — the caller routes this to a restock (~112). A real floor under
  // the next step means ledge walking, not void decking — that leg is fine.
  {
    const pGate = bot.entity?.position;
    const heldGate = stock();
    if (pGate && heldGate < 48) {
      const tx = Math.floor(pGate.x) + fx;
      const ty = Math.floor(pGate.y);
      const tz = Math.floor(pGate.z) + fz;
      if (!standableFloor(blockAt(bot, tx, ty - 1, tz))) {
        // iter21 (run 124936): before the gate starves an open deck, probe
        // the beam — a diggable massif >=3 deep within min(16, stock-8)
        // cells IS the restock. Deck straight to it: reaching the face puts
        // it inside the refill's scan box, and the loop's thin/fin veto or
        // the next tunnellable pick hands the leg to the bore anyway.
        let rockD = 0;
        const gx = Math.floor(pGate.x);
        const gz = Math.floor(pGate.z);
        const lim = Math.min(16, heldGate - 8);
        const cube = (b) => b && !isAir(b) && b.boundingBox === "block";
        for (let i = 1; i <= lim; i++) {
          const mf = blockAt(bot, gx + fx * i, ty, gz + fz * i);
          const mh = blockAt(bot, gx + fx * i, ty + 1, gz + fz * i);
          if (hotKind(mf) || hotKind(mh)) break; // hot on the beam — never decked toward
          if (!cube(mf) && !cube(mh)) continue; // open sky — the deck walks it
          if (!(diggable(mf) || diggable(mh))) break; // first solid is undiggable
          let deep = 0;
          for (let j = i; j <= i + 2; j++) {
            const df = blockAt(bot, gx + fx * j, ty, gz + fz * j);
            const dh = blockAt(bot, gx + fx * j, ty + 1, gz + fz * j);
            if (diggable(df) || diggable(dh)) deep += 1;
            else break;
          }
          if (deep >= 3) rockD = i;
          break; // the first solid on the beam decides — nothing past it is walked
        }
        if (!rockD) {
          state._bridgeWhy = `needStock:${heldGate}`;
          return { needStock: true, ok: true, phase: "blaze", message: "need stock" };
        }
        state._bridgeWhy = `throw2rock:${heldGate}@${rockD}`;
      }
    }
  }
  // A ghast inside ~12m whose sight ray reaches the bot vetoes the run —
  // the parapet helps once built, not while the bot hangs over the void.
  const ghastLoS = (maxD = 12) => {
    const me = bot.entity?.position;
    if (!me) return false;
    for (const e of Object.values(bot.entities || {})) {
      const ep = e?.position;
      if (!ep || e === bot.entity || e.isValid === false) continue;
      if (entName(e) !== "ghast") continue;
      const d = dist3(me, ep);
      if (d > maxD || d < 0.5) continue;
      let seen = true;
      const n = Math.ceil(d * 2);
      for (let s = 1; s < n; s++) {
        const t = s / n;
        const b = blockAt(bot, me.x + (ep.x - me.x) * t, me.y + 1.5 + (ep.y - me.y) * t, me.z + (ep.z - me.z) * t);
        if (b && !isAir(b) && b.boundingBox === "block") {
          seen = false;
          break;
        }
      }
      if (seen) return true;
    }
    return false;
  };
  // The wider watch: a ghast inside 64m or an inbound fireball inside 48m
  // earns the guard (sneak + shield + one wall block); the close LoS veto
  // above still owns the abort. A fireball outranges the ghast that threw
  // it, so the ball wins the side pick when both are up.
  const ghastThreat = () => {
    const me = bot.entity?.position;
    if (!me) return null;
    let ball = null;
    let ghast = null;
    let bd = Infinity;
    let gd = Infinity;
    for (const e of Object.values(bot.entities || {})) {
      const ep = e?.position;
      if (!ep || e === bot.entity || e.isValid === false) continue;
      const n = entName(e);
      const d = dist3(me, ep);
      if ((n === "fireball" || n === "small_fireball") && d <= 48 && d < bd) {
        ball = e;
        bd = d;
      } else if (n === "ghast" && d <= 64 && d < gd) {
        ghast = e;
        gd = d;
      }
    }
    return ball || ghast;
  };
  const solidCube = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && !hotKind(b));
  // Threat side: the lateral sign of the entity if it has one, else the
  // void side — an open edge is where the knockback lands.
  const sideSign = (tp, x, y, z) => {
    const me = bot.entity?.position;
    if (tp && me) {
      const lat = (tp.x - me.x) * px + (tp.z - me.z) * pz;
      if (Math.abs(lat) > 0.75) return lat > 0 ? 1 : -1;
    }
    const openA = !solidCube(blockAt(bot, x + px, y - 1, z + pz));
    const openB = !solidCube(blockAt(bot, x - px, y - 1, z - pz));
    if (openA !== openB) return openA ? 1 : -1;
    return 1;
  };
  // Briefly raise a shield: parked in the off-hand it goes up with
  // activateItem(true); in the main hand, activateItem(false). All of it
  // best-effort — nothing here may throw the run off the deck.
  const raiseShield = async () => {
    try {
      let off = null;
      try {
        off = bot.inventory?.slots?.[45];
      } catch {
        off = null;
      }
      if (off?.name !== "shield") {
        const s = invItems(bot).find((i) => i?.name === "shield");
        if (s && typeof bot.equip === "function") await bot.equip(s, "off-hand").catch(() => {});
      }
      const offReady = bot.inventory?.slots?.[45]?.name === "shield";
      const heldReady = bot.heldItem?.name === "shield";
      if ((offReady || heldReady) && typeof bot.activateItem === "function") {
        bot.activateItem(offReady);
        await sleep(450);
        try {
          bot.deactivateItem?.();
        } catch {
          /* lowered already */
        }
      }
    } catch {
      /* shield work is best-effort */
    }
  };
  // ONE blast-firm block on the threat side, capped per event by wallSpent:
  // torso height when a base exists, else the deck-level curb hung on the
  // block under the bot, else a second course topping a wall that already
  // stands — cheap 2-high without burning the event's one block twice.
  const placeWall = async (x, y, z, s) => {
    const item = pickBridgeItem(bot, true);
    if (!item) return false;
    const wx = x + px * s;
    const wz = z + pz * s;
    const torso = blockAt(bot, wx, y, wz);
    const under = blockAt(bot, wx, y - 1, wz);
    if (solidCube(torso)) {
      const cap = blockAt(bot, wx, y + 1, wz);
      if (!cap || isAir(cap)) {
        const r = await executeAction(
          bot,
          { type: "place", item: item.name, x: wx, y: y + 1, z: wz, face: "top" },
          mcData
        ).catch(() => ({ ok: false }));
        return r?.ok !== false;
      }
      return false;
    }
    if (torso && !isAir(torso)) return false; // a non-cube — leave it be
    if (solidCube(under)) {
      const r = await executeAction(
        bot,
        { type: "place", item: item.name, x: wx, y, z: wz, face: "top" },
        mcData
      ).catch(() => ({ ok: false }));
      if (r?.ok !== false) return true;
    }
    if (isAir(under) && standableFloor(blockAt(bot, x, y - 1, z))) {
      const r = await executeAction(
        bot,
        { type: "place", item: item.name, x: wx, y: y - 1, z: wz, face: s > 0 ? sface : oppFace },
        mcData
      ).catch(() => ({ ok: false }));
      return r?.ok !== false;
    }
    return false;
  };
  // run 101157: a place that keeps coming back "still air" can be a mob
  // parked in the target cell — findBlockingEntity owns the geometry. A
  // hostile inside 4.5m eats one swing and ends the leg ("foe" — the step
  // caller's foe-gate keeps the cadence); two dead tries at the SAME cell
  // hands the caller "mobblock" so the flank, not another refused put,
  // takes the next leg.
  const FOE_CELL = /^(magma_cube|blaze|wither_skeleton|hoglin|zoglin|piglin_brute)$/;
  const foeGate = async (cx, cy, cz) => {
    const blk = findBlockingEntity(bot, { x: cx, y: cy, z: cz });
    const me = bot.entity?.position;
    if (blk && me && FOE_CELL.test(entName(blk)) && dist3(blk.position, me) <= 4.5) {
      try {
        bot.setControlState("sneak", true);
      } catch {
        /* controls gone */
      }
      try {
        const aim = typeof blk.position.offset === "function" ? blk.position.offset(0, 0.6, 0) : new Vec3(blk.position.x, blk.position.y + 0.6, blk.position.z);
        if (typeof bot.lookAt === "function") await bot.lookAt(aim, true);
      } catch {
        /* facing is best-effort */
      }
      try {
        bot.attack(blk); // one swing — the next step's foe-gate continues it
      } catch {
        /* swing anyway */
      }
      state._bridgeWhy = "foe";
      return true;
    }
    const ck = `${cx},${cy},${cz}`;
    state._sameCellFails = state._sameCellKey === ck ? (state._sameCellFails || 0) + 1 : 1;
    state._sameCellKey = ck;
    if (state._sameCellFails >= 2) {
      state._bridgeWhy = "mobblock";
      return true;
    }
    return false;
  };
  let hpSeen = Number(bot.health);
  let wallSpent = false;
  let noFoodBacks = 0;
  let moved = 0;
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  try {
    for (let i = 0; i < 20; i++) {
      if (state._roofRollback) break;
      if (Date.now() > deadline - 1500) break;
      if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
      const pos = bot.entity?.position;
      if (!pos) break;
      const x = Math.floor(pos.x);
      const y = Math.floor(pos.y);
      const z = Math.floor(pos.z);
      if (y < 42) break;
      // iter35 run-45: a cube hopping at the bot's own cell never sits on
      // the target cell — foeGate misses it and the deck works on while
      // it eats the run (hp 20->0 in ~4s). Same reach math as the
      // horizon gate: |dy|<=4, 4.2m (6m at hp<=18).
      {
        let cubeHit = null;
        for (const e of Object.values(bot.entities || {})) {
          if (entName(e) !== "magma_cube" || !e?.isValid) continue;
          const dyE = Math.abs(e.position.y - pos.y);
          if (dyE > 4) continue;
          // A cube on the next deck cell is foeGate's job — the wall-off
          // owns only the ones hopping at the bot itself.
          if (Math.floor(e.position.x) === (axis === "x" ? x + sign : x) && Math.floor(e.position.z) === (axis === "z" ? z + sign : z)) continue;
          const reachE = (bot.health ?? 20) <= 18 ? 6 : 4.2;
          if (e.position.distanceTo(pos) < reachE) { cubeHit = e; break; }
        }
        if (cubeHit) {
          const wr = await magmaWallOff(bot, mcData, state, null, deadline, cubeHit).catch(() => null);
          if (wr) return wr;
          break;
        }
      }
      // iter36: the reflex pass — fire/lava contact, an hp drop, or any
      // hostile in reach get the shield/swing/douse/eat side-effects
      // without touching the deck's route memory. Cheap early-out.
      await netherDefenseReflex(bot, mcData, state, null, deadline).catch(() => false);
      const nx = axis === "x" ? x + sign : x;
      const nz = axis === "z" ? z + sign : z;
      let feet = blockAt(bot, nx, y, nz);
      let head = blockAt(bot, nx, y + 1, nz);
      let floor = blockAt(bot, nx, y - 1, nz);
      const named = (b) => b && (fortressBlockName(b.name) || SPAWNER.test(b.name || ""));
      if (named(feet) || named(head) || named(floor)) {
        mem._openRun = 0; // brickwork ahead — the deck reached the fortress
        state._bridgeWhy = `named:${(named(feet) || named(head) || named(floor)).name}`;
        break;
      }
      // The only thermal veto: lava/fire in the cells the body occupies.
      // Void or lava at deck level and below takes a deck block, not a break.
      if (hotKind(feet) || hotKind(head)) {
        state._bridgeWhy = `hot:${(hotKind(feet) ? feet : head).name}`;
        break;
      }
      if (ghastLoS()) {
        state._bridgeWhy = "ghastLoS";
        break;
      }
      // Diggable but thin (<3 deep) mass on the beam. A skin only rejects
      // the bore when void is behind it — a 1-2 cell fin fronting a walkable
      // cell is a shortcut, not a ledge: signal the tunnel so the bore opens
      // onto ground. (45,72,-16 pinned ~200 ledge cycles on a basalt fin.)
      if (diggable(feet) || diggable(head)) {
        const fx = axis === "x" ? sign : 0;
        const fz = axis === "z" ? sign : 0;
        const landableBeyond = (() => {
          for (let k = 1; k <= 2; k++) {
            const wx = nx + fx * k;
            const wz = nz + fz * k;
            const wf = blockAt(bot, wx, y, wz);
            const wh = blockAt(bot, wx, y + 1, wz);
            const wg = blockAt(bot, wx, y - 1, wz);
            if (diggable(wf) || diggable(wh)) continue; // fin continues — keep looking
            return (
              isAir(wf) && isAir(wh) &&
              wg && !isAir(wg) && !hotKind(wg) && wg.boundingBox === "block" &&
              !cellHazard(bot, wx, y, wz)
            );
          }
          return false;
        })();
        if (landableBeyond) {
          mem._openRun = 0;
          return { tunnellable: true, ok: true, phase: "blaze", message: "bore thin fin" };
        }
        // Roof leg only, and only with a full blast-firm bag (run 061's
        // ghast math): the fin is a door, not a veto — cut straight
        // through. The bore's 9-face jacket runs first: a lava face is
        // plugged through a solid neighbor, and only a plug that cannot
        // land refuses the cut. Then feet+head go via digSolid and the
        // cell is walked like any other (the deck/step code below).
        if (opts?.roof && firmStock(bot) >= 64) {
          let plugFailed = false;
          for (const [ox2, oy2, oz2] of BORE_FACES) {
            const fb = blockAt(bot, nx + ox2, y + oy2, nz + oz2);
            if (!/^(lava|flowing_lava)$/.test(fb?.name || "")) continue;
            const item = coverItem(bot);
            if (!item || Date.now() > deadline - 1200 || !(await placeIntoCell(bot, item, nx + ox2, y + oy2, nz + oz2))) {
              plugFailed = true;
              break;
            }
          }
          if (plugFailed) {
            mem._openRun = 0;
            state._bridgeWhy = "finseep";
            break;
          }
          if (diggable(feet)) await digSolid(bot, mcData, nx, y, nz, deadline);
          if (Date.now() < deadline - 1200 && diggable(head)) {
            await digSolid(bot, mcData, nx, y + 1, nz, deadline);
          }
          feet = blockAt(bot, nx, y, nz);
          head = blockAt(bot, nx, y + 1, nz);
          mem._openRun = 0;
          // fall through — the cut cell is walked like any other deck cell
        } else {
          mem._openRun = 0; // thin rock on the beam — the void run ended at mass
          state._bridgeWhy = `thin:${feet?.name || head?.name}`;
          break;
        }
      }
      if (feet && !isAir(feet)) {
        state._bridgeWhy = `feet:${feet.name}`;
        break;
      }
      if (head && !isAir(head) && head.boundingBox === "block") {
        state._bridgeWhy = `head:${head.name}`;
        break;
      }
      // An hp drop since the last step is a threat event too — the hit
      // that took it is also the knock that clears the lip. A fresh drop
      // re-arms the one-block wall budget; <=15 eats one cell back.
      const hpNow = Number(bot.health);
      const hpDrop = Number.isFinite(hpNow) && Number.isFinite(hpSeen) && hpNow < hpSeen;
      hpSeen = hpNow;
      if (hpDrop) wallSpent = false;
      if (Number.isFinite(hpNow) && hpNow <= 15) {
        const bx = x - fx;
        const bz = z - fz;
        if (standableFloor(blockAt(bot, bx, y - 1, bz)) && !cellHazard(bot, bx, y, bz)) {
          await sneakStep(bot, bx, y, bz, deadline);
        }
        const ate = await eatCookedPorkchop(bot);
        if (!ate) {
          noFoodBacks += 1;
          if (noFoodBacks >= 2) break; // nothing to heal on — stop feeding cycles
        }
        continue;
      }
      const threat = ghastThreat();
      if (threat || hpDrop) {
        try {
          bot.setControlState("sneak", true);
        } catch {
          /* controls gone */
        }
        await raiseShield();
        if (!wallSpent) {
          if (await placeWall(x, y, z, sideSign(threat ? threat.position : null, x, y, z))) wallSpent = true;
        }
      } else {
        wallSpent = false; // event over — the next one earns its own block
      }
      // Basalt-delta pocket guard (the -4,72,-8 burn): cap open lava in the
      // step's 2.5m band at feet and floor level before the deck cell is
      // priced — a plugged pocket IS the floor then. Under 16 bridge blocks
      // the cell is a hazard like any other veto, not a spend.
      if (!(await plugLavaNear(bot, nx, y, nz, 16, deadline))) {
        state._bridgeWhy = "pocket";
        break;
      }
      floor = blockAt(bot, nx, y - 1, nz); // a plugged pocket IS the floor now
      // iter48 crust-thickness test (run 70: 76,102,-45 — the y=114 crust
      // walk dropped through into the lava cavity floor at y=102). The
      // iter31b probe only fires when the floor is MISSING; a standable
      // crust cell one block thick over a lava cavity is the same trap
      // wearing a floor. At crust height: if the column under the next
      // cell holds fewer than 2 solid blocks and lava sits within 6 of
      // the walkway, the cell is a lava-well — dead the beam like the
      // lake case instead of trusting the late drop-arrest.
      if (y >= 90 && standableFloor(floor)) {
        let thick = 0;
        for (let dy = 2; dy <= 3; dy++) {
          const tb = blockAt(bot, nx, y - dy, nz);
          if (tb && !isAir(tb) && !hotKind(tb) && tb.boundingBox === "block") thick++;
          else break;
        }
        if (thick < 2) {
          let hotBelow = false;
          for (let dy = 2 + thick; dy <= 6; dy++) {
            const cb = blockAt(bot, nx, y - dy, nz);
            if (!cb || isAir(cb)) continue;
            if (hotKind(cb)) hotBelow = true;
            break;
          }
          if (hotBelow) {
            state._bridgeWhy = "crustwell";
            mem._beamDead = mem._beamDead || {};
            mem._beamDead[`${axis},${sign}`] = { x: pos.x, z: pos.z, t: Date.now() };
            break;
          }
        }
      }
      let placedCell = false;
      if (!standableFloor(floor)) {
        // iter31b (run 37): a lava lake under the deck line is a kill
        // zone — plugLavaNear reads ty/ty-1 only, so a surface at ty-2+
        // is invisible until a slip or a deckroll drops the bot in.
        // Probe the step column and its cardinals to y-6: the first
        // non-air cell being hot vetoes the whole beam (a void column
        // stays the normal deck case).
        let lake = false;
        for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
          for (let dy = 2; dy <= 6; dy++) {
            const b = blockAt(bot, nx + ox, y - dy, nz + oz);
            if (!b || isAir(b)) continue;
            if (hotKind(b)) lake = true;
            break;
          }
          if (lake) break;
        }
        if (lake) {
          state._bridgeWhy = "lavalake";
          mem._beamDead = mem._beamDead || {};
          mem._beamDead[`${axis},${sign}`] = { x: pos.x, z: pos.z, t: Date.now() };
          break;
        }
        // A solid cube ends the deck; air, lava and fire get a deck block.
        if (floor && !isAir(floor) && floor.boundingBox === "block") {
          state._bridgeWhy = `floorcube:${floor.name}`;
          break;
        }
        // run 1004 (154,52,10): a run past 36 straight over-void cells with
        // no fortress brick in scan is a deck to nowhere — bend the beam at
        // the nearest diggable mass and hand the leg to the tunnel. Brick
        // within 64 (or a pinned site) exempts: decking TOWARD it is right.
        // iter30 run-33: the 64m/32m findBlocks walks here ran per deck
        // iteration once _openRun tripped — cachedNearScan holds each to
        // one sphere walk per 4m of travel / 30s.
        if ((mem._openRun || 0) > (opts?.roof && firmStock(bot) >= 64 ? 96 : 36) && !(state._fortressSite || cachedNearScan(bot, mem, "fort:64", 64, () => nearestFortress(bot, 64)))) {
          const tgt = cachedNearScan(bot, mem, "mass:32", 32, () =>
            nearestPos(bot, findPositions(bot, (b) => PREFERRED.test(b?.name || "") && diggable(b), 32, 12))
          );
          if (tgt) {
            const dxT = tgt.x - pos.x;
            const dzT = tgt.z - pos.z;
            commitBeam(state, Math.abs(dxT) >= Math.abs(dzT) ? "x" : "z", Math.abs(dxT) >= Math.abs(dzT) ? (dxT >= 0 ? 1 : -1) : dzT >= 0 ? 1 : -1);
          }
          state._bridgeWhy = `openrun:${mem._openRun}`;
          mem._openRun = 0; // a preference, not a veto — a failed bend re-earns 36
          return { tunnellable: true, ok: true, phase: "blaze", message: "open run cap" };
        }
        // Void at either side of the deck axis = open bridge: blast-firm
        // stock first, fragile fillers only when the firm stacks are dry.
        const open =
          !solidCube(blockAt(bot, nx + px, y - 1, nz + pz)) ||
          !solidCube(blockAt(bot, nx - px, y - 1, nz - pz));
        const item = pickBridgeItem(bot, open);
        // run 1004 (154,52,10): spending the LAST blocks crossing a gap
        // strands the bot on a one-cell island — nothing reachable to
        // refill from, no deck to reclaim. Keep a 6-block reserve once
        // the stock is thin; the refill/escape legs need it more than
        // one more deck cell does.
        if (!item || stock() < 6) break;
        if (opts?.roof) {
          // iter80: executeAction's place walks to a reference farther than
          // 4.2m and that goto clears sneak. On the roof the deck is an
          // in-reach neighbor click only. A ghost or a refused cell halts
          // the leg — the step below never enters unconfirmed air.
          const okRoof = await placeIntoCell(bot, item, nx, y - 1, nz);
          if (!okRoof || !standableFloor(blockAt(bot, nx, y - 1, nz))) {
            if (await foeGate(nx, y - 1, nz)) break;
            state._bridgeWhy = "placefail:unconfirmed";
            break;
          }
        } else {
          const placed = await executeAction(
            bot,
            { type: "place", item: item.name, x: nx, y: y - 1, z: nz, face },
            mcData
          ).catch(() => ({ ok: false }));
          if (placed?.ok === false || !standableFloor(blockAt(bot, nx, y - 1, nz))) {
            if (await foeGate(nx, y - 1, nz)) break;
            state._bridgeWhy = placed?.ok === false ? `placefail:${item?.name}` : `nofloor:${blockAt(bot, nx, y - 1, nz)?.name}`;
            break;
          }
        }
        placedCell = true;
        // run 1004 ledger: every deck cell laid is the walk-back road when
        // a bare rim strands the run at stock:0. Cap keeps it bounded.
        const bt = Array.isArray(mem._bridgeBacktrack) ? mem._bridgeBacktrack : (mem._bridgeBacktrack = []);
        bt.push({ x: nx, y: y - 1, z: nz });
        if (bt.length > 512) bt.splice(0, bt.length - 512);
        if (opts?.roof) {
          // Rollback window (7 ticks) then a neighbor re-place. Still no goto.
          await sleep(360);
          if (!standableFloor(blockAt(bot, nx, y - 1, nz))) {
            const item2 = pickBridgeItem(bot, open);
            if (item2) await placeIntoCell(bot, item2, nx, y - 1, nz);
            if (!standableFloor(blockAt(bot, nx, y - 1, nz))) {
              if (await foeGate(nx, y - 1, nz)) break;
              state._bridgeWhy = "deckroll";
              break;
            }
          }
        }
      }
      if (opts?.roof) {
        // One-cell lead, in reach only. A miss does not abort the confirmed
        // cell under the next step and never pathfinds toward the void.
        const lx = nx + fx;
        const lz = nz + fz;
        if (stock() >= 8 && !standableFloor(blockAt(bot, lx, y - 1, lz))) {
          const lead = pickBridgeItem(bot, true);
          if (lead) {
            const okLead = await placeIntoCell(bot, lead, lx, y - 1, lz);
            if (okLead && standableFloor(blockAt(bot, lx, y - 1, lz))) {
              const bt2 = Array.isArray(mem._bridgeBacktrack)
                ? mem._bridgeBacktrack
                : (mem._bridgeBacktrack = []);
              bt2.push({ x: lx, y: y - 1, z: lz });
              if (bt2.length > 512) bt2.splice(0, bt2.length - 512);
            }
          }
        }
        const deck = blockAt(bot, nx, y - 1, nz);
        if (!standableFloor(deck) || isAir(deck) || hotKind(deck)) {
          try { bot.pathfinder?.setGoal?.(null); } catch { /* none */ }
          for (const k of ["forward", "back", "left", "right", "sprint", "jump"]) {
            try { bot.setControlState?.(k, false); } catch { /* gone */ }
          }
          try { bot.setControlState?.("sneak", true); } catch { /* gone */ }
          state._bridgeWhy = state._bridgeWhy || "unconfirmed";
          break;
        }
      }
      const stepped = opts?.roof
        ? await sneakStepTo(bot, nx, y, nz, Math.min(3200, Math.max(700, deadline - Date.now() - 400))).catch(() => false)
        : await sneakStep(bot, nx, y, nz, deadline);
      if (opts?.roof && stepped) {
        const sp = bot.entity?.position;
        const offAx = !sp ? 99 : axis === "x" ? Math.abs(sp.z - (z + 0.5)) : Math.abs(sp.x - (x + 0.5));
        if (!sp || sp.y < y - 0.6 || offAx > 1.6) {
          try { bot.pathfinder?.setGoal?.(null); } catch { /* none */ }
          for (const k of ["forward", "back", "left", "right", "sprint", "jump"]) {
            try { bot.setControlState?.(k, false); } catch { /* gone */ }
          }
          try { bot.setControlState?.("sneak", true); } catch { /* gone */ }
          state._bridgeWhy = "sneakstep";
          break;
        }
      }
      if (!stepped) {
        // iter38 run-50: a hot-corridor veto is not a generic step failure —
        // pin the beam direction in _hotReject and mark the beam dead so the
        // rotation picks a bearing that does not descend into the lake,
        // instead of retrying the lava corridor next step.
        if (bot._lastStepVeto === "hot") {
          state._bridgeWhy = "hotreject";
          const hr = mem._hotReject || (mem._hotReject = {});
          hr[`${axis},${sign}`] = { x: pos.x, z: pos.z, t: Date.now() };
          const hrKeys = Object.keys(hr);
          if (hrKeys.length > 32) delete hr[hrKeys[0]];
          mem._beamDead = mem._beamDead || {};
          mem._beamDead[`${axis},${sign}`] = { x: pos.x, z: pos.z, t: Date.now() };
        } else {
          state._bridgeWhy = "sneakstep";
        }
        break;
      }
      moved += 1;
      // Open-void run tally: the cell just stepped onto counts when its
      // deck block was laid over nothing — no diggable mass beside it and
      // no solid within 2 under it. Real floor or rock ends the streak.
      if (
        placedCell &&
        !diggable(blockAt(bot, nx + px, y - 1, nz + pz)) &&
        !diggable(blockAt(bot, nx - px, y - 1, nz - pz)) &&
        !diggable(blockAt(bot, nx, y - 2, nz)) &&
        !solidCube(blockAt(bot, nx, y - 2, nz)) &&
        !solidCube(blockAt(bot, nx, y - 3, nz))
      ) {
        mem._openRun = (mem._openRun || 0) + 1;
      } else {
        mem._openRun = 0;
      }
      // run 041653: sill+rail every 4 cells is what burned 153 deepslate in
      // ~40m. A side shield exists for ghast fire ONLY — no ghast in sight,
      // the deck stays bare one-block. Roof legs are the exception — run
      // 054811 was knocked off a 1-wide deck at y=104 over a 46m dome into
      // lava@58: any lateral slide on open cells is lethal, so each deck
      // cell gets a sill+rail curb on every open side while under the roof.
      const curbA = !solidCube(blockAt(bot, nx + px, y - 1, nz + pz));
      const curbB = !solidCube(blockAt(bot, nx - px, y - 1, nz - pz));
      const curbSides = opts?.roof
        ? (curbA ? [1] : []).concat(curbB ? [-1] : [])
        : moved % 4 === 0 && ghastLoS(40)
          ? [1]
          : [];
      for (const s of curbSides) {
        const item = pickBridgeItem(bot, true);
        const cx = nx + px * s;
        const cz = nz + pz * s;
        const sill = blockAt(bot, cx, y - 1, cz);
        const rail = blockAt(bot, cx, y, cz);
        if (item && isAir(sill)) {
          await executeAction(
            bot,
            { type: "place", item: item.name, x: cx, y: y - 1, z: cz, face: s > 0 ? sface : oppFace },
            mcData
          ).catch(() => ({ ok: false }));
        }
        if (item && isAir(rail) && standableFloor(blockAt(bot, cx, y - 1, cz))) {
          await executeAction(
            bot,
            { type: "place", item: item.name, x: cx, y, z: cz, face: "top" },
            mcData
          ).catch(() => ({ ok: false }));
        }
      }
      // run 061003/064945/082056/083937: a refused deck place rolls back
      // LATE — the hole that opened at (32,103,10) killed the run ~25s
      // after the block was laid, and the 083937 drop yanked the bot off
      // the axis entirely. The server rubber-bands the walk back over the
      // hole. Re-verify every bridge-laid cell still in arm's reach each
      // step (plus the cell just left) — a late revert is patched before
      // a snap-back or a slide can find it. Only cells this bridge laid
      // count: a random open cell behind the start is open air the bot
      // stepped off (a pole, a rim), and patching it just breaks the run.
      if (opts?.roof) {
        const bp = bot.entity?.position;
        const cells = [[x, z]];
        if (Array.isArray(mem._bridgeBacktrack) && bp) {
          for (const c of mem._bridgeBacktrack) {
            if (c.y !== y - 1) continue;
            if (Math.abs(c.x - bp.x) > 4.2 || Math.abs(c.z - bp.z) > 4.2) continue;
            cells.push([c.x, c.z]);
          }
        }
        for (const [cx, cz] of cells) {
          if (standableFloor(blockAt(bot, cx, y - 1, cz))) continue;
          const item = pickBridgeItem(bot, true);
          if (item) await placeIntoCell(bot, item, cx, y - 1, cz);
          if (!standableFloor(blockAt(bot, cx, y - 1, cz))) {
            state._bridgeWhy = "holeback";
            break;
          }
        }
        if (state._bridgeWhy === "holeback") break;
      }
    }
  } finally {
    try {
      bot.setControlState("sneak", false);
    } catch {
      /* controls gone */
    }
  }
  return moved;
}

// The tunnel mouth is open sky and the pass spun in place: prefer rock,
// then a deck — never the sea. Messages carry the spot so the stall
// watchdog never sees the same line twice.
async function tunnelVoidExit(bot, mcData, state, log, deadline) {
  const mem = memOf(state); // _tunReent/_openRun/_beamDead live here
  noteFortCell(bot, state);
  if (Date.now() > deadline - 2500) {
    state._voidMiss = (state._voidMiss || 0) + 1;
    return travelDone(log, `fortress ledge ${(() => { const p = bot.entity?.position; return p ? `${Math.floor(p.x)},${Math.floor(p.z)} y=${Math.floor(p.y)}` : "?"; })()} #${state._voidMiss} spent`);
  }
  const here = () => {
    const p = bot.entity?.position;
    return `${axisOf(state) || "x"} ${p ? Math.floor(p.x) : "?"},${p ? Math.floor(p.z) : "?"} y=${p ? Math.floor(p.y) : "?"}`;
  };
  // Same-column tally (8m cell + level): two calls starting out of one
  // column never displaced — every exit on this level is vetoed and the
  // escape is vertical. The key carries y so a dive or a rise restarts
  // the count on the new level instead of fighting it.
  const p0 = bot.entity?.position;
  if (p0) {
    const hk = `${Math.floor(p0.x) >> 3},${Math.floor(p0.y)},${Math.floor(p0.z) >> 3}`;
    state._hemmed = state._hemKey === hk ? (state._hemmed || 0) + 1 : 1;
    state._hemKey = hk;
  }
  const wall = scanSolidWall(bot, state);
  if (wall && wall.up) {
    const climbed = await stairUp(bot, mcData, state, deadline);
    if (climbed > 0) {
      state._voidMiss = 0;
      return travelDone(log, `fortress stair ${here()}`);
    }
  }
  // -13,48,36 (run 041653): a side wall re-pinned the axis every call —
  // sneakBridge can't step INTO a wall cell, steerAway was overridden
  // before it could probe, and the spot logged "fortress wall" x19 until
  // STALL. A wall one cell out is bored INTO (that IS entering the rock);
  // a wall the bridge missed three times is vetoed so steerAway's pick
  // survives to the next call. The committed beam holds the heading now —
  // a side wall re-aims the run only once the beam itself is dead (four
  // straight <6m steps), and the redirect becomes the new commitment.
  let redirect = null;
  if (wall && !wall.up) {
    const wk = `${wall.dx || 0},${wall.dz || 0}`;
    state._wallMisses = state._wallMisses || {};
    if ((state._beamBlock || 0) >= 4 && (state._wallMisses[wk] || 0) < 3) redirect = wall;
  }
  if (redirect) {
    if (redirect.dx) {
      state._fortressAxis = "x";
      state._fortressSign = redirect.dx > 0 ? 1 : -1;
    } else {
      state._fortressAxis = "z";
      state._fortressSign = redirect.dz > 0 ? 1 : -1;
    }
    commitBeam(state, state._fortressAxis, state._fortressSign);
    if (redirect.dist === 1) {
      const pos = bot.entity?.position;
      if (pos) {
        const wx = Math.floor(pos.x) + (redirect.dx || 0);
        const wz = Math.floor(pos.z) + (redirect.dz || 0);
        const wy = Math.floor(pos.y);
        const feet = blockAt(bot, wx, wy, wz);
        const head = blockAt(bot, wx, wy + 1, wz);
        // Bore AND step — a dug cell never entered keeps the watchdog at
        // the same coordinates. Only step when the cell has a real floor.
        if (!hotKind(feet) && !hotKind(head) && (diggable(feet) || diggable(head)) && standableFloor(blockAt(bot, wx, wy - 1, wz))) {
          if (diggable(feet)) await digSolid(bot, mcData, wx, wy, wz, deadline).catch(() => null);
          if (Date.now() < deadline - 1500 && diggable(blockAt(bot, wx, wy + 1, wz))) {
            await digSolid(bot, mcData, wx, wy + 1, wz, deadline).catch(() => null);
          }
          if (
            Date.now() < deadline - 1500 &&
            !cellHazard(bot, wx, wy, wz) &&
            (await plugLavaNear(bot, wx, wy, wz, 16, deadline))
          ) {
            await safeGoto(bot, mcData, wx, wy, wz, 1, deadline).catch(() => null);
          }
          state._voidMiss = 0;
          return travelDone(log, `fortress bore ${here()}`);
        }
      }
    }
  }
  // iter26: the refusal tag must be THIS call's — a stale thin:/floor-lock
  // left by an earlier leg would feed the ledge counter a kind it did not earn.
  state._bridgeWhy = null;
  const moved = await sneakBridge(bot, mcData, state, deadline);
  // run 0914: sneakBridge's "prefer tunnel" verdict meant solid mass on the
  // beam — that IS the exit. An object isn't >0, the signal died, and the
  // ledge counter just spun at 154,52,10. Bore straight into the mass.
  if (moved?.tunnellable) {
    // run 1403/1410 ping-pong: the re-entered tunnel voided and came back
    // to a bridge that still sees mass — the whole 22s step spun in this
    // recursion (dbg flood at ~400ms/cycle). Re-enter AT MOST ONCE per
    // step and only with real budget: a nested voidExit falls through to
    // the ledge/beam-dead exits instead of recursing again.
    if (Date.now() < deadline - 6000 && !mem._tunReent) {
      mem._tunReent = true;
      try {
        return await fortressTunnel(bot, mcData, state, log, deadline);
      } finally {
        mem._tunReent = false;
      }
    }
    if (!mem._tunReent) {
      // No budget OR a second bounce — the mass the bridge sees is ahead
      // past open sky; the tunnel can't start from here. Count the miss
      // so the ledge exits/beam rotation still fire.
      state._voidMiss = (state._voidMiss || 0) + 1;
      // iter27: a bounced tunnel start is a refusal — count the strike.
      noteLedgeRefusal(state, bot, "ledge");
      {
        const ledgeExit = await ledgeRefusalExit(bot, mcData, state, log, deadline).catch(() => null);
        if (ledgeExit) return ledgeExit;
      }
      return travelDone(log, `fortress ledge ${here()} #${state._voidMiss} tunnellable-pingpong`);
    }
  }
  // run 1004's twin failure: the 48-stock gate refusing an open-bridge leg
  // is a restock order, not a stalled leg — fill toward ~112 and let the
  // next step re-try the mouth. A dry refill falls through so the miss
  // counters (and their escapes) still turn the run.
  if (moved?.needStock) {
    // Upper crust has a cheaper truth than the generic 48-stock deck gate:
    // a visible lava-free roof ceiling within block budget is a vertical
    // route, not a restock problem. Try it before refill/retreat accounting.
    if ((bot.entity?.position?.y ?? 0) >= 88 && firmStock(bot) >= 20) {
      const crust = await roofCrustPillar(bot, mcData, state, log, deadline).catch(() => null);
      if (crust) return crust;
    }
    const banked = await refillNetherBlocks(bot, mcData, state, log, deadline, 112).catch(() => 0);
    if (banked > 0) {
      return travelDone(log, `fortress restock ${here()} +${banked}${state._refillWhy ? ` ${state._refillWhy}` : ""}`);
    }
    // iter21: the refill starved on bare rock AND every escape came up dry
    // — the beam itself is the dead end, not the leg. Mark+rotate now
    // instead of feeding the ledge counters another no-op step.
    if (state._refillStarved && bot.entity?.position) {
      mem._beamDead = mem._beamDead || {};
      mem._beamDead[`${axisOf(state) || "x"},${signOf(state)}`] = {
        x: bot.entity.position.x,
        z: bot.entity.position.z,
      };
      escalateRoof(mem);
      rotateBeam(bot, mem);
      state._voidMiss = 0;
      return travelDone(log, `fortress beamdead ${here()} starved`);
    }
  }
  if (moved > 0) {
    state._freshFails = 0;
    state._steerWasFresh = false;
    state._voidMiss = 0;
    return travelDone(log, `fortress bridge ${here()}`);
  }
  if (state._steerWasFresh) state._freshFails = (state._freshFails || 0) + 1;
  state._voidMiss = (state._voidMiss || 0) + 1;
  // Hemmed: two dead cycles in a row, or a second call out of the same 8m
  // column — every exit on this level is vetoed, so go up not sideways.
  // Stair into the scanned overhead mass first; bare sky gets the pole
  // (run 044623 sat dy=0 on a y=48 basalt ledge for 4.2min until STALL).
  if (((state._voidMiss || 0) >= 2 || (state._hemmed || 0) >= 2) && (bot.entity?.position?.y ?? 0) < BAND_HI - 2) {
    let rose = 0;
    let msg = "";
    if (wall && wall.up) {
      rose = await stairUp(bot, mcData, state, deadline);
      msg = "stair";
    }
    if (!rose) {
      rose = await poleUp(bot, mcData, state, deadline, Math.min(Math.floor(bot.entity?.position?.y ?? 0) + 12, BAND_HI - 2));
      msg = "rise";
    }
    if (rose > 0) {
      state._voidMiss = 0;
      return travelDone(log, `fortress ${msg} ${here()}`);
    }
  }
  steerAway(bot, state);
  // -13,48,36 trap (run 0435): every cardinal failed the bridge 40+ times —
  // a ledge hemmed by lava/void where no step survives. Bore through the
  // ledge floor itself and tunnel inside the mass one level down: the
  // y>=42 band still holds, and fresh side walls appear below. A floor
  // over air is left alone — digging through a thin ledge is a void drop.
  // The dive chains: _hemKey carries y, so the next call scans the new
  // level's side walls instead of poling straight back out of the shaft.
  if ((state._voidMiss || 0) >= 6) {
    const p = bot.entity?.position;
    if (p && p.y > 42) {
      const x = Math.floor(p.x);
      const y = Math.floor(p.y);
      const z = Math.floor(p.z);
      const floor = blockAt(bot, x, y - 1, z);
      const under = blockAt(bot, x, y - 2, z);
      const deep = blockAt(bot, x, y - 3, z);
      // deep must be a standable landing — digging `under` drops onto it;
      // a y-3 air cell means the shaft keeps falling into the void.
      // run 101157: the landing's 3x3 skirt gets the drop scan too — a
      // lava pocket or a >2 void fall under it vetoes the shaft.
      if (diggable(floor) && diggable(under) && !hotKind(floor) && !hotKind(under) && !hotKind(deep) && standableFloor(deep) && dropSafe(bot, x, y - 2, z)) {
        // two thick cells of mass below: sink a 1x1 shaft inside the rock
        const dug1 = await digSolid(bot, mcData, x, y - 1, z, deadline).catch(() => null);
        if (dug1 && Date.now() < deadline - 2000) await digSolid(bot, mcData, x, y - 2, z, deadline).catch(() => null);
        state._voidMiss = 0;
        return travelDone(log, `fortress dive ${here()}`);
      }
    }
    // Dive vetoed (thin ledge over air, or no landing): keep the count so a
    // pinned ledge still escalates — 12 dead misses marks the beam dead and
    // rotates, where stock is fine but no legal move exists (45,72,-16 ran
    // ~200 ledge cycles on a basalt fin until STALL_DETECTED).
    if ((state._voidMiss || 0) >= 12 && bot.entity?.position) {
      mem._beamDead = mem._beamDead || {};
      mem._beamDead[`${axisOf(state) || "x"},${signOf(state)}`] = {
        x: bot.entity.position.x,
        z: bot.entity.position.z,
      };
      escalateRoof(mem);
      rotateBeam(bot, mem);
      state._voidMiss = 0;
      return travelDone(log, `fortress beamdead ${here()}`);
    }
  }
  if (wall && redirect) {
    const wk = `${wall.dx || 0},${wall.dz || 0}`;
    state._wallMisses[wk] = (state._wallMisses[wk] || 0) + 1;
    return travelDone(log, `fortress wall ${here()} #${state._voidMiss}`);
  }
  // Graveyard: a ledge the bot can't leave because stock ran dry (no mass
  // to mine, no deck to reclaim) marks the beam dead — the next beamExit
  // re-pick steers off this heading inside ~24m instead of replaying it.
  // run 1004 (154,52,10): a bare rim still owns the deck it arrived on —
  // walk it back to the last cell with diggable mass in reach and restock
  // there before the beam is marked.
  if (state._bridgeWhy === "stock:0" && bot.entity?.position) {
    const mem = memOf(state);
    mem._beamDead = mem._beamDead || {};
    const ax = axisOf(state) || "x";
    const sg = signOf(state);
    const strand = { x: bot.entity.position.x, z: bot.entity.position.z };
    const bt = Array.isArray(mem._bridgeBacktrack) ? mem._bridgeBacktrack : [];
    const btSet = new Set(bt.map((c) => `${c.x},${c.y},${c.z}`));
    const bp = bot.entity.position;
    const bx = Math.floor(bp.x);
    const by = Math.floor(bp.y);
    const bz = Math.floor(bp.z);
    // Only a rim with NO natural diggable rock within 8m |dy|<=2 earns the
    // walk-back — anything else, the refill already mined or honestly vetted.
    if (!diggableNear(bot, bx, by, bz, 8, 2, btSet, false)) {
      // Newest recorded deck cells first: hop the deck one cell at a time
      // (real-arrival floor(pos)===cell like every other leg) until a cell
      // stands beside netherrack/basalt/blackstone inside 4.2m of a stand.
      for (let i = bt.length - 1; i >= 0 && Date.now() < deadline - 1500; i--) {
        const c = bt[i];
        if (!c) continue;
        const me = bot.entity?.position;
        if (!me) break;
        if (distH(me, { x: c.x + 0.5, z: c.z + 0.5 }) > 48) break;
        if (!standableFloor(blockAt(bot, c.x, c.y, c.z))) break; // deck reclaimed or fallen
        const stand = (sx, sz) => {
          const fe = blockAt(bot, sx, c.y + 1, sz);
          const hd = blockAt(bot, sx, c.y + 2, sz);
          return (
            standableFloor(blockAt(bot, sx, c.y, sz)) &&
            !(fe && !isAir(fe) && fe.boundingBox === "block") &&
            !(hd && !isAir(hd) && hd.boundingBox === "block")
          );
        };
        let massHere = false;
        for (const [ox2, oz2] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (stand(c.x + ox2, c.z + oz2) && diggableNear(bot, c.x + ox2, c.y + 1, c.z + oz2, 4.2, 2, btSet, true)) {
            massHere = true;
            break;
          }
        }
        if (!(Math.floor(me.x) === c.x && Math.floor(me.y) === c.y + 1 && Math.floor(me.z) === c.z)) {
          // A pocket on the deck walk-back is refused like a hazard cell.
          if (!(await plugLavaNear(bot, c.x, c.y + 1, c.z, 16, deadline))) break;
          const okG = await safeGoto(bot, mcData, c.x, c.y + 1, c.z, 1, deadline).catch(() => false);
          const np = bot.entity?.position;
          if (!okG || !np || Math.floor(np.x) !== c.x || Math.floor(np.z) !== c.z || Math.floor(np.y) !== c.y + 1) break;
        }
        if (massHere) {
          await refillNetherBlocks(bot, mcData, state, log, deadline, 112).catch(() => 0);
          mem._beamDead[`${ax},${sg}`] = strand;
          escalateRoof(mem);
          return travelDone(log, `fortress backrefill ${here()}${state._refillWhy ? ` ${state._refillWhy}` : ""}`);
        }
      }
    }
    mem._beamDead[`${ax},${sg}`] = strand;
    escalateRoof(mem);
    rotateBeam(bot, mem);
  }
  // iter26 (run 28): thin:/floor-lock refusals counted against the streak
  // anchor — the third straight strike leaves through the wall right now
  // (ledgeRefusalExit), not another deck probe. The tag is
  // this call's own: _bridgeWhy was cleared before sneakBridge ran.
  {
    // iter27 run-29: every arrival here is a no-move refusal — the run-29
    // crab-walk along the y=95 crust carried an empty _bridgeWhy and so
    // never counted at all. Note the strike on ANY terminal ledge return,
    // tagged thin/floor-lock when the bridge said why.
    const why = String(state._bridgeWhy || "");
    const kind = why.startsWith("thin:") ? "thin" : why === "floor-lock" ? "floor-lock" : "ledge";
    noteLedgeRefusal(state, bot, kind);
    const ledgeExit = await ledgeRefusalExit(bot, mcData, state, log, deadline).catch(() => null);
    if (ledgeExit) return ledgeExit;
  }
  return travelDone(log, `fortress ledge ${here()} #${state._voidMiss} ${state._bridgeWhy || ""}${state._refillWhy ? ` (${state._refillWhy})` : ""}${state._riseWhy ? ` ${state._riseWhy}` : ""}`);
}

async function fortressTunnel(bot, mcData, state, log, deadline, opts) {
  ensureAxis(state);
  noteFortCell(bot, state);
  // equipPick already prefers diamond then any held pick — never force a
  // fresh stone pickaxe while a better one is in the bag.
  await equipPick(bot);
  // run 065824: the roof bore walked a deck edge with no sneak held and a
  // 1-cell overshoot dropped it 19 blocks into the dome. The deck is the
  // whole runway — every roof-mode move holds sneak so the pathfinder can
  // never step past an edge. Leaked sneak is safe; other movers re-set it.
  if (opts?.roof) {
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
  }
  // Pocket-deck stock for the 044623/0441 basalt seep: same matcher as the
  // bridge so a refill-fed bag can lay the one block over a lava pocket.
  const blist = typeof NETHER_BRIDGE_BLOCKS !== "undefined" ? NETHER_BRIDGE_BLOCKS : null;
  const isMat = (nm) => {
    if (!nm) return false;
    try {
      if (typeof blist === "function") return !!blist(nm);
      if (blist instanceof RegExp) return blist.test(nm);
      if (blist && typeof blist.has === "function") return !!blist.has(nm);
      if (blist && typeof blist.includes === "function") return !!blist.includes(nm);
    } catch {
      /* odd list shape — fall back */
    }
    return nm === "netherrack" || nm === "cobbled_deepslate" || nm === "cobblestone";
  };
  const mat = () => coverItem(bot) || invItems(bot).find((i) => i && isMat(i.name) && (i.count || 0) > 0) || null;
  const isLava = (b) => /^(lava|flowing_lava)$/.test(b?.name || "");
  // Put a deck-stock cube into (px,py,pz) even when lava already holds the
  // cell: click the solid face of any neighbor — the new cube lands in the
  // target cell and deletes a seep. Works on the still-standing wall BEFORE
  // the dig (nether lava flows every 10 ticks; an open face is too late) and
  // on a cell that went hot AFTER it. executeAction's place refuses occupied
  // targets, so this clicks the ref face directly through bot.placeBlock.
  const plugSeep = async (px, py, pz) => {
    const cur = blockAt(bot, px, py, pz);
    if (cur && !isAir(cur) && !hotKind(cur)) return true; // already solid
    const item = mat();
    if (!item || Date.now() > deadline - 1200) return false;
    return placeIntoCell(bot, item, px, py, pz);
  };
  // Deck-helper first for air cells (equip/retry machinery), face-click
  // fallback once lava holds the target — the place action requires air.
  const sealCell = async (px, py, pz) => {
    const cur = blockAt(bot, px, py, pz);
    if (cur && !isAir(cur) && !hotKind(cur)) return true;
    const item = mat();
    if (!item || Date.now() > deadline - 1200) return false;
    if (isAir(cur)) {
      const below = blockAt(bot, px, py - 1, pz);
      if (below && !isAir(below) && !hotKind(below)) {
        const r = await executeAction(
          bot,
          { type: "place", item: item.name, x: px, y: py, z: pz, face: "top" },
          mcData
        ).catch(() => ({ ok: false }));
        if (r?.ok !== false && !isAir(blockAt(bot, px, py, pz))) return true;
      }
    }
    return plugSeep(px, py, pz);
  };
  let steered = false;
  let voided = false;
  let advanced = false;
  for (let pass = 0; pass < 2; pass++) {
    voided = false;
    const axis = axisOf(state) || "x";
    const sign = signOf(state);
    // fx/fz bores ahead, lx/lz is the sideways dodge for lava pockets —
    // the 1x2 slides a cell or two over instead of stopping the run.
    const fx = axis === "x" ? sign : 0;
    const fz = axis === "z" ? sign : 0;
    const lx = axis === "x" ? 0 : 1;
    const lz = axis === "x" ? 1 : 0;
    const face = axis === "x" ? (sign > 0 ? "east" : "west") : sign > 0 ? "south" : "north";
    const origin = bot.entity.position;
    const ox = Math.floor(origin.x);
    const oy = Math.floor(origin.y);
    const oz = Math.floor(origin.z);
    let blocked = false;
    let lane = 0;
    let sideUsed = 0;
    for (let i = 1; i <= 20; i++) {
      if (opts?.roof && state._roofRollback) {
        blocked = true;
        break;
      }
      if (Date.now() > deadline - 1500) break;
      // A death mid-bore respawns into the overworld — run 054811's last
      // step kept digging at spawn (-10,76,-5). Any dimension change ends
      // the leg on the spot.
      if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) break;
      if ((bot.entity?.position?.y ?? oy) < 42) {
        blocked = true;
        break;
      }
      const x = ox + fx * i + lx * lane;
      const z = oz + fz * i + lz * lane;
      const hazard = cellHazard(bot, x, oy, z);
      if (hazard === "water" || hazard === "void") {
        if (hazard === "void") voided = true;
        blocked = true;
        break;
      }
      if (hazard === "lava") {
        // A 1-2 block seep in the bore (run 044623/0441 basalt pocket):
        // deck its floor cell over, or slip the lane sideways — the pick
        // never swings into the source block itself.
        const f0 = blockAt(bot, x, oy, z);
        const h0 = blockAt(bot, x, oy + 1, z);
        let decked = false;
        if (!hotKind(f0) && !hotKind(h0)) {
          const item = mat();
          if (item && Date.now() < deadline - 1200) {
            const placed = await executeAction(
              bot,
              { type: "place", item: item.name, x, y: oy - 1, z, face },
              mcData
            ).catch(() => ({ ok: false }));
            decked = placed?.ok !== false && !!standableFloor(blockAt(bot, x, oy - 1, z));
          }
        }
        // The pocket already holds lava — the place action refuses an
        // occupied cell, so cap it through a solid neighbor face instead.
        if (!decked && !hotKind(f0) && !hotKind(h0)) decked = await plugSeep(x, oy - 1, z);
        if (!decked) {
          let shifted = false;
          if (sideUsed < 2 && Date.now() < deadline - 2000) {
            for (const d of lane > 0 ? [1, -1] : lane < 0 ? [-1, 1] : [1, -1]) {
              const bp = bot.entity?.position;
              const cx = bp ? Math.floor(bp.x) : ox + fx * (i - 1) + lx * lane;
              const cz = bp ? Math.floor(bp.z) : oz + fz * (i - 1) + lz * lane;
              const bx = cx + lx * d;
              const bz = cz + lz * d;
              const sf = blockAt(bot, bx, oy, bz);
              const sh = blockAt(bot, bx, oy + 1, bz);
              const sb = blockAt(bot, bx, oy - 1, bz);
              const snamed = (b) => b && (fortressBlockName(b.name) || SPAWNER.test(b.name || ""));
              if (snamed(sf) || snamed(sh) || snamed(sb)) continue;
              if (hotKind(sf) || hotKind(sh) || hotKind(sb)) continue;
              if (cellHazard(bot, bx, oy, bz)) continue;
              if (!standableFloor(sb)) continue;
              if ([sf, sh].some((b) => b && !isAir(b) && !diggable(b))) continue;
              if (diggable(sf) && !(await digSolid(bot, mcData, bx, oy, bz, deadline))) continue;
              if (Date.now() < deadline - 1200 && diggable(sh)) await digSolid(bot, mcData, bx, oy + 1, bz, deadline);
              if ((await safeGoto(bot, mcData, bx, oy, bz, 1, deadline)) && bot.entity?.position && Math.floor(bot.entity.position.x) === bx && Math.floor(bot.entity.position.z) === bz) {
                const np = bot.entity?.position;
                if (np) {
                  // Re-derive drift/depth from where the bot actually is.
                  lane = axis === "x" ? Math.floor(np.z) - oz : Math.floor(np.x) - ox;
                  i = Math.max(0, axis === "x" ? (Math.floor(np.x) - ox) * fx : (Math.floor(np.z) - oz) * fz);
                } else {
                  lane += d;
                  i -= 1;
                }
                sideUsed += 1;
                advanced = true;
                shifted = true;
                break;
              }
            }
          }
          if (!shifted) {
            blocked = true;
            break;
          }
          continue;
        }
        // Floor sealed — the cell still has to pass the body-level check.
        if (hotKind(blockAt(bot, x, oy, z)) || hotKind(blockAt(bot, x, oy + 1, z))) {
          blocked = true;
          break;
        }
      }
      const feet = blockAt(bot, x, oy, z);
      const head = blockAt(bot, x, oy + 1, z);
      if ((feet && (fortressBlockName(feet.name) || SPAWNER.test(feet.name))) ||
          (head && (fortressBlockName(head.name) || SPAWNER.test(head.name)))) {
        break;
      }
      // Bedrock and other full cubes we must not break — turn, don't grind.
      const undiggable = (b) => b && b.boundingBox === "block" && !isAir(b) && !diggable(b);
      if (undiggable(feet) || undiggable(head)) {
        blocked = true;
        break;
      }
      // run_20261121_052355 (-25,61,-1): lava beside or above the bore is
      // blind to cellHazard until the dig opens the shared face — and the
      // 10-tick nether flow then fills the cell before the step. Scan every
      // face of the 1x2 column while the wall still stands (both levels
      // open, so lateral seeps at feet AND head plus the block above the
      // head cell all count): plug each seep through a solid neighbor face,
      // or skip the cell. A column whose whole jacket is solid non-lava
      // cannot seep at all — `enclosed` records that so the post-dig
      // settle window below is skipped only for the fully encased cell.
      let enclosed = true;
      for (const [ox2, oy2, oz2] of BORE_FACES) {
        const fb = blockAt(bot, x + ox2, oy + oy2, z + oz2);
        if (!(fb && !isAir(fb) && fb.boundingBox === "block" && !isLava(fb))) enclosed = false;
        if (!isLava(fb)) continue;
        if (!(await plugSeep(x + ox2, oy + oy2, z + oz2))) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;
      if (diggable(feet)) {
        const ok = await digSolid(bot, mcData, x, oy, z, deadline);
        if (!ok && diggable(blockAt(bot, x, oy, z))) break;
      }
      if (Date.now() > deadline - 1500) break;
      if (diggable(head)) await digSolid(bot, mcData, x, oy + 1, z, deadline);
      const after = cellHazard(bot, x, oy, z);
      if (lavaGoal(bot, x, oy, z) || after) {
        if (after === "void") voided = true;
        blocked = true;
        break;
      }
      // A seep the dig opened keeps flowing in after `after` — nether lava
      // ticks every 0.5s, so 6 ticks shows what arrived. If the cell went
      // hot, seal the bore mouth and stop; stepping was the 052355 burn.
      // A column fully encased in solid has no face to seep through — the
      // wait is skipped for it alone (the roof bore is all such cells).
      if (!enclosed) await (bot.waitForTicks?.(6)?.catch(() => {}) || new Promise((r) => setTimeout(r, 300)));
      if (hotKind(blockAt(bot, x, oy, z)) || hotKind(blockAt(bot, x, oy + 1, z))) {
        await sealCell(x, oy, z);
        await sealCell(x, oy + 1, z);
        blocked = true;
        break;
      }
      // run 0737: a 1-2 cell floor gap inside the dug tunnel is a wall to
      // safeGoto (it requires a standable floor under the target) and to
      // legNeedsBridge (the immediate cell still has its floor) — the leg
      // stops on the gap's lip forever. Under roof rules the bore decks
      // its own gap like the bridge does, then steps on.
      if (
        opts?.roof &&
        !standableFloor(blockAt(bot, x, oy - 1, z)) &&
        !hotKind(blockAt(bot, x, oy - 1, z))
      ) {
        const item = mat();
        if (!item) break;
        const placed = await executeAction(
          bot,
          { type: "place", item: item.name, x, y: oy - 1, z, face },
          mcData
        ).catch(() => ({ ok: false }));
        if (placed?.ok === false || !standableFloor(blockAt(bot, x, oy - 1, z))) break;
      }
      // iter47 lava-well probe (run 67 -12,110,-55): the floor-lock only
      // decks a MISSING non-hot floor — a hot floor cell, or a thin crust
      // over a lava well, walked the bore straight into the burn. Before
      // the step commits: (a) a hot floor cell must plug solid or the
      // bore stops; (b) the drop column under the cell is scanned down 6 —
      // lava anywhere above the first solid landing, or no landing at
      // all, means the deck would be a trapdoor over the well: seal the
      // bore mouth and end the leg instead of stepping.
      if (opts?.roof) {
        const fl = blockAt(bot, x, oy - 1, z);
        if (hotKind(fl)) {
          if (!(await plugSeep(x, oy - 1, z)) || hotKind(blockAt(bot, x, oy - 1, z))) {
            blocked = true;
            break;
          }
        }
        let wellHot = false;
        let landed = false;
        for (let dy = 1; dy <= 6; dy++) {
          const db = blockAt(bot, x, oy - dy, z);
          if (db && !isAir(db)) {
            if (hotKind(db)) wellHot = true;
            else if (db.boundingBox === "block") landed = true;
            break;
          }
        }
        const floorNow = blockAt(bot, x, oy - 1, z);
        if (!standableFloor(floorNow) && (wellHot || !landed) && mat()) {
          // The deck can still close the cell — a placed cube IS the
          // landing. Only refuse when the deck itself cannot be laid.
          const item = mat();
          const laid = item && Date.now() < deadline - 1500
            ? await placeIntoCell(bot, item, x, oy - 1, z).catch(() => false)
            : false;
          if (!laid || !standableFloor(blockAt(bot, x, oy - 1, z))) {
            try {
              bot.setControlState("sneak", true);
            } catch {
              /* controls gone */
            }
            state._bridgeWhy = "lava-well";
            voided = true;
            blocked = true;
            break;
          }
        }
      }
      // iter25 floor-lock (runs 26/27 — the same rule W-A holds in the
      // roof legs): a freshly dug cell is NEVER stepped into while the
      // floor under it reads unverified air — sneak not held is exactly
      // how momentum carried the run over the ledge. One tread through a
      // side face is the only spend the cell gets; a floor that still
      // will not stand ends the bore under held sneak and hands the leg
      // to the void exit, not to safeGoto's quiet refuse.
      if (!standableFloor(blockAt(bot, x, oy - 1, z)) && !hotKind(blockAt(bot, x, oy - 1, z))) {
        const item = mat();
        let laid = false;
        if (item && Date.now() < deadline - 1500) {
          laid = await placeIntoCell(bot, item, x, oy - 1, z).catch(() => false);
        }
        if (!laid || !standableFloor(blockAt(bot, x, oy - 1, z))) {
          try {
            bot.setControlState("sneak", true);
          } catch {
            /* controls gone */
          }
          for (const k of ["forward", "back", "left", "right"]) {
            try {
              bot.setControlState(k, false);
            } catch {
              /* already clear */
            }
          }
          state._bridgeWhy = "floor-lock"; // iter26: a named refusal kind — the ledge counter reads it
          voided = true;
          blocked = true;
          break;
        }
      }
      // iter48/iter79: the bridge already refuses a one-block crust over
      // lava. The bore used to step onto that crust and trust a later flank
      // to walk back. A roof bypass does not walk back, so the step itself
      // stops on the lip. Same predicate as sneakBridge's crustwell — no
      // new hole, and the closing axis is not dead-marked.
      if (opts?.roof && oy >= 90) {
        const crustFloor = blockAt(bot, x, oy - 1, z);
        if (standableFloor(crustFloor)) {
          let thick = 0;
          for (let dy = 2; dy <= 3; dy++) {
            const tb = blockAt(bot, x, oy - dy, z);
            if (tb && !isAir(tb) && !hotKind(tb) && tb.boundingBox === "block") thick++;
            else break;
          }
          if (thick < 2) {
            let hotBelow = false;
            for (let dy = 2 + thick; dy <= 6; dy++) {
              const cb = blockAt(bot, x, oy - dy, z);
              if (!cb || isAir(cb)) continue;
              if (hotKind(cb)) hotBelow = true;
              break;
            }
            if (hotBelow) {
              state._bridgeWhy = "crustwell";
              voided = true;
              blocked = true;
              break;
            }
          }
        }
      }
      // run 0524: range=1 was satisfied while standing NEXT to the cell —
      // 126 steps of "fortress tunnel" at one spot, each pass "advanced".
      // A real step lands inside the cell, not beside it.
      const stepped = await safeGoto(bot, mcData, x, oy, z, 1, deadline);
      let pNow = bot.entity?.position;
      // run 0737 rerun: same satisfied-on-the-lip case can still hit — the
      // goto returns ok with the bot still in the previous cell (0.9m <
      // range 1). Under roof rules walk the last meter under sneak like
      // the bridge does before calling the cell a stop.
      if ((!stepped || !pNow || Math.floor(pNow.x) !== x || Math.floor(pNow.z) !== z) && opts?.roof) {
        const st = await sneakStep(bot, x, oy, z, deadline);
        pNow = bot.entity?.position;
        if (st && pNow && Math.floor(pNow.x) === x && Math.floor(pNow.z) === z) {
          advanced = true;
          continue;
        }
        break;
      }
      if (!stepped || !pNow || Math.floor(pNow.x) !== x || Math.floor(pNow.z) !== z) break;
      advanced = true;
    }
    // opts.roof: the highway owns the heading — a blocked cell ends the
    // leg outright. No redirect, no steerAway, no second pass.
    if (blocked && opts?.roof) break;
    if (blocked && !steered && !advanced) {
      // Aim the turn at scanned rock when a wall is near — a blind 90°
      // just spins the pillar top for another pass.
      const wall = scanSolidWall(bot, state);
      if (wall && !wall.up) {
        if (wall.dx) {
          state._fortressAxis = "x";
          state._fortressSign = wall.dx > 0 ? 1 : -1;
        } else {
          state._fortressAxis = "z";
          state._fortressSign = wall.dz > 0 ? 1 : -1;
        }
        state._fortressTurns = 0;
      } else {
        steerAway(bot, state);
      }
      steered = true;
      continue;
    }
    if (blocked && !steered) {
      steerAway(bot, state);
      steered = true;
    }
    break;
  }
  if (voided || !advanced) {
    // Under the roof there is no ledge escape to hand to — the highway
    // re-plans legs itself, so a void/stop just reports the bore end.
    if (opts?.roof) {
      halt(bot);
      const py = bot.entity?.position;
      if (voided && py && py.y >= 112) {
        state._roofVoidLip = {
          x: py.x,
          z: py.z,
          axis: axisOf(state) || "x",
          sign: signOf(state),
          t: Date.now(),
        };
      }
      return travelDone(log, `roof bore ${axisOf(state) || "x"} y=${(py?.y ?? 0) | 0}${voided ? " void" : " stop"}`);
    }
    // The mouth is open sky, or the pass never dug nor moved — spinning
    // here is how run_20261121 burned 9 steps on one pillar top.
    const out = await tunnelVoidExit(bot, mcData, state, log, deadline);
    halt(bot);
    return out;
  }
  halt(bot);
  const axis = axisOf(state) || "x";
  const yNow = bot.entity?.position?.y ?? 0;
  return travelDone(log, `fortress tunnel ${axis} y=${yNow | 0}`);
}

// Wall-vein gold while still unarmored: ore the tunnel face exposes inside
function goldOreLeavesCell(bot, from, x, y, z) {
  const fx = Math.floor(from.x);
  const fy = Math.floor(from.y);
  const fz = Math.floor(from.z);
  if (x === fx && z === fz) return false;
  const dir = { dx: Math.sign(x - fx), dz: Math.sign(z - fz) };
  if (isCliffExposedCell(bot, x, y, z, dir)) return true;
  if (isCliffExposedCell(bot, fx, fy, fz, dir)) return true;
  if (deepShaftColumn(bot, x, fy, z)) return true;
  return false;
}

// the 4.2m arm reach, on a solid deck, never a lava-adjacent face (the
// deltas hide sources one crust deep), never under a piglin's nose — an
// ore break aggros ~16m even in gold. Capped at 8 a step; the beam's walk
// never reroutes for it, so drops land in the tunnel the leg keeps walking.
async function mineTunnelGold(bot, mcData, state, deadline, log) {
  const GOLD_ARMOR = /^golden_(helmet|chestplate|leggings|boots)$/;
  const slots = bot.inventory?.slots;
  const armored =
    invItems(bot).some((i) => GOLD_ARMOR.test(i?.name || "")) ||
    [5, 6, 7, 8].some((s) => GOLD_ARMOR.test(slots?.[s]?.name || ""));
  if (armored) return 0;
  if (!invItems(bot).some((i) => /_pickaxe$/.test(i?.name || ""))) return 0;
  const me = bot.entity?.position;
  if (!me) return 0;
  const mem = memOf(state);
  // iter81: on the roof highway a wall-ore dig's vacuum goto walks off
  // the bore. SPLIT_5 keeps the safe cell; gold waits below y=88.
  if (
    me.y >= 88 ||
    mem._roofMode ||
    mem._roofBypass ||
    mem._descentLock ||
    (mem._fortressSite && me.y >= 88)
  ) return 0;
  const mx = Math.floor(me.x);
  const my = Math.floor(me.y);
  const mz = Math.floor(me.z);
  if (!standableFloor(blockAt(bot, mx, my - 1, mz))) return 0;
  const guarded = (x, y, z) => {
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (!/^(piglin|piglin_brute)$/.test(entName(e))) continue;
      if (dist3({ x, y, z }, e.position) < 16) return true;
    }
    return false;
  };
  const hotNeighbor = (x, y, z) => {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      if (hotKind(blockAt(bot, x + dx, y + dy, z + dz))) return true;
    }
    return false;
  };
  // findBlocks walked a whole sphere synchronously for this every step —
  // the same ore is visible to a 9x5x9 blockAt lattice around the feet
  // (~405 reads, no callbacks), which is all the 4.2m arm can reach anyway.
  const hits = [];
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (let dy = -1; dy <= 3; dy++) {
        const b = blockAt(bot, mx + dx, my + dy, mz + dz);
        if (b?.name === "nether_gold_ore") {
          hits.push({ x: mx + dx, y: my + dy, z: mz + dz });
        }
      }
    }
  }
  hits.sort(
    (a, b2) =>
      dist3(me, { x: a.x + 0.5, y: a.y + 0.5, z: a.z + 0.5 }) -
      dist3(me, { x: b2.x + 0.5, y: b2.y + 0.5, z: b2.z + 0.5 })
  );
  if (hits.length > 16) hits.length = 16;
  let dug = 0;
  for (const p of hits) {
    if (dug >= 8 || Date.now() > deadline - 700) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (y < my) continue; // never the deck cell the walk stands on
    if (dist3(me, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > 4.2) continue;
    // A step off the current cell onto a cliff or a deep shaft is how a
    // vacuum goto leaves a safe bore. Same-column ore stays mineable.
    if ((x !== mx || z !== mz) && goldOreLeavesCell(bot, me, x, y, z)) continue;
    const ore = blockAt(bot, x, y, z);
    if (!ore || ore.name !== "nether_gold_ore" || !diggable(ore)) continue;
    if (hotNeighbor(x, y, z) || guarded(x, y, z)) continue;
    if (await digSolid(bot, mcData, x, y, z, deadline)) dug += 1;
  }
  if (dug) log?.(`[nether] tunnel gold x${dug}`);
  return dug;
}

// The pearl leg needs a warped forest: the first warped_nylium block or
// enderman inside 48m pins its position once — never overwritten, so a
// later revisit routes to where the biome actually was, not a stray mob.
function noteWarpedForest(bot, state, log) {
  if (state.warpedForestPos) return;
  const me = bot?.entity?.position;
  if (!me) return;
  let hit = null;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    if (entName(e) !== "enderman" || dist3(me, e.position) > 48) continue;
    hit = e.position;
    break;
  }
  if (!hit && movedScan(bot, memOf(state), "nylium", 24)) {
    hit = findPositions(bot, (b) => b?.name === "warped_nylium", 48, 1)[0] || null;
  }
  if (!hit) return;
  state.warpedForestPos = { x: Math.floor(hit.x), y: Math.floor(hit.y), z: Math.floor(hit.z) };
  log?.(`[nether] warped forest noted ${state.warpedForestPos.x},${state.warpedForestPos.z}`);
}

// iter41 run-55: the relocation-first leg. After two failed climbs in one
// region (or an oscillation break) the answer is not another escape trick
// inside the lava-seep maze — it is a PLANNED horizontal traverse 30-50m
// out of every trap zone, on ground the iter38 contract already proved
// survivable (hotKind prescan in sneakStep, the per-tick watcher, the
// safeGoto lava vetoes). One 6m chunk per step; a failed chunk rotates
// the bearing; four failed bearings admit defeat and hand the step back.
// iter44 run-63: tunneling at the working horizon broke a wall with a
// lava pocket behind/above it — inside a 1-wide tunnel there is no escape
// cell and the burn-down killed the bot even with the watcher. Prevention
// beats rescue here: never bite a cell that has heat in any face-neighbor
// or directly overhead.
function tunnelHeatCell(bot, x, y, z) {
  // iter45 run-64: the veto covers exactly the cells whose lava would flow
  // into the dug 1x2 face — horizontal neighbors at the feet level AND at
  // the head level, plus the cap directly overhead (y+2). Lava sealed one
  // rock higher (y+3+) or anywhere below the intact floor cannot enter the
  // tunnel; vetoing it made most delta columns undiggable (10 refusals, 0
  // completions, x yo-yo 18->47->19).
  for (const [ox, oy, oz] of [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
    [0, 2, 0],
  ]) {
    const hot = blockAt(bot, x + ox, y + oy, z + oz);
    if (hotKind(hot)) return { x: x + ox, y: y + oy, z: z + oz };
  }
  return null;
}

function lavaNearTunnel(bot, x, y, z) {
  return !!tunnelHeatCell(bot, x, y, z);
}

// Narrow floor-gap support for the y=38..56 traverse. A one-cell missing
// floor is bridgeable only when solid passage resumes within two columns
// ahead — otherwise it is a void/lake edge, not a crack. The target column
// is probed down 6 like the roof bore's lava-well rule: a non-hot landing
// or a shallow lava cell is deckable, an empty shaft is not.
function gapContinuation(bot, x, y, z, dx, dz) {
  for (const ahead of [1, 2]) {
    const nx = x + dx * ahead;
    const nz = z + dz * ahead;
    for (const oy of [0, -1, 1]) {
      const ny = y + oy;
      const floor = blockAt(bot, nx, ny - 1, nz);
      const feet = blockAt(bot, nx, ny, nz);
      const head = blockAt(bot, nx, ny + 1, nz);
      if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
      if (feet && !isAir(feet) && !diggable(feet)) continue;
      if (head && !isAir(head) && !diggable(head)) continue;
      return true;
    }
  }
  return false;
}

function narrowGapViable(bot, x, y, z, dx, dz) {
  const feet = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  if (hotKind(feet) || hotKind(head)) return false;
  if (feet && !isAir(feet) && !diggable(feet)) return false;
  if (head && !isAir(head) && !diggable(head)) return false;
  if (!gapContinuation(bot, x, y, z, dx, dz)) return false;
  for (let dy = 1; dy <= 6; dy++) {
    const b = blockAt(bot, x, y - dy, z);
    if (!b || isAir(b)) continue;
    // Fluid lava/fire is deckable in a bounded crack; magma/bedrock are
    // occupied solid cells and cannot be replaced by a bridge cube.
    if (/^(lava|flowing_lava|fire|soul_fire)$/.test(b.name || "")) return true;
    return b.boundingBox === "block" && b.name !== "magma_block" && b.name !== "bedrock";
  }
  return false;
}

async function bridgeNarrowGap(bot, x, y, z, dx, dz) {
  if (!narrowGapViable(bot, x, y, z, dx, dz)) return false;
  if (bridgeStock(bot) < 1) return false;
  const item = pickBridgeItem(bot, false);
  if (!item) return false;
  if (!(await placeIntoCell(bot, item, x, y - 1, z).catch(() => false))) return false;
  return standableFloor(blockAt(bot, x, y - 1, z));
}

// Cheap side-effect-free ranking of the immediate column one step along a
// bearing. Long-range cavity scoring remains the strategic order; this only
// prevents a portal frame, magma lip, or obsidian wall from consuming the
// whole step budget before the genuinely passable diagonal is even tried.
function bearingProbeScore(bot, mem, q0, dx, dz, rel = null) {
  if (!q0 || (!dx && !dz)) return -1000;
  const cx = Math.floor(q0.x) + dx;
  const cz = Math.floor(q0.z) + dz;
  if (rel?._cornerDead?.[cornerDeadKey(Math.floor(q0.x), Math.floor(q0.z), cx, cz)]) return -1000;
  if (hotCellBanned(mem, cx, cz)) return -1000;
  if (portalBanned(mem, cx, cz, q0)) return -1000;
  let best = -1000;
  for (const dy of [0, -1, 1]) {
    const ty = Math.floor(q0.y) + dy;
    const floor = blockAt(bot, cx, ty - 1, cz);
    const feet = blockAt(bot, cx, ty, cz);
    const head = blockAt(bot, cx, ty + 1, cz);
    let score = -1000;
    if (standableFloor(floor) && !hotKind(floor) && !hotKind(feet) && !hotKind(head)) {
      score = 10;
      for (const b of [feet, head]) {
        if (!b || isAir(b)) score += 2;
        else if (b.boundingBox === "block" && diggable(b) && !lavaNearTunnel(bot, cx, ty, cz)) score += 1;
        else score = -1000;
      }
    } else if (!standableFloor(floor) && narrowGapViable(bot, cx, ty, cz, dx, dz)) {
      score = 6;
    }
    if (dy === 0) score += 1; // prefer the contour before a step up/down
    const seen = rel?._cellHist?.[`${cx},${cz}`] || 0;
    if (seen) score -= seen * 7; // never let the previous cell win merely because it is open
    if (score > best) best = score;
  }
  return best;
}

function roofSearchOnly(mem, y, pos = null) {
  // iter134: once the fortress itself is known nearby, high-crust trouble is
  // a fortress approach problem — never permission to enter the y=110+ roof.
  if (fortressMemoryAnchor(mem, pos, FORTRESS_MEMORY_NEAR_H)) return false;
  // iter75: y=92+ is the upper crust lane. Without a live descent lock over
  // the fortress itself, relocation/descent must never cash that altitude
  // back into the delta — finish the last 12-22 blocks and let the roof
  // highway steer (a pinned far site is exactly the vector it consumes).
  // iter77: a 1-4 block lip slip immediately after reaching that lane is
  // still the same climb, not permission for island-cycle relocation to
  // dig the column back to y=50.
  if (mem?._descentLock) return false;
  // iter97 run 116: a stuck/retired fullRoof climb on the roof approach
  // (y>=72) hands to the roof highway instead of island-cycling a 30-block
  // descent back to y=50. Gated on a roof/fullRoof context so ordinary
  // low-band play is untouched; a live descentLock still wins above.
  const roofCtx = !!(mem && (mem._roofMode || mem._scanClimbTrial?.fullRoof || mem._committedRise?.fullRoof || mem._highCrustAt));
  if (roofCtx && Number.isFinite(y) && y >= 72) {
    if (mem) mem._highCrustAt = Date.now();
    return true;
  }
  if (y >= 92) {
    if (mem) mem._highCrustAt = Date.now();
    return true;
  }
  return y >= 88 && !!mem?._highCrustAt && Date.now() - mem._highCrustAt < 120000;
}

// Continuous mass from near the feet up to the roof. A crust speck and a
// 20-block void under a distant cap are not a join — those stay on the
// floor traverse. The column the bot is already standing against is.
function roofJoinColumn(bot, x, feetY, z) {
  let run = 0;
  let bestRun = 0;
  let maxRunEnd = 0;
  let hot = 0;
  let last = null;
  let first = null;
  let gapped = false;
  for (let y = feetY; y <= 116; y += 2) {
    const b = blockAt(bot, x, y, z);
    if (hotKind(b)) {
      hot++;
      run = 0;
    } else if (standableFloor(b)) {
      if (first == null) first = y;
      if (last != null && y - last >= 20) gapped = true;
      last = y;
      run++;
      if (run > bestRun) {
        bestRun = run;
        maxRunEnd = y;
      }
    } else run = 0;
  }
  if (hot || gapped || maxRunEnd < 104 || bestRun < 8) return null;
  if (first == null || first - feetY >= 20) return null;
  // The center samples can be cold while lava sits on a cardinal face.
  // Run 106 committed (28,-45) 46s after jacket-retire on that shell.
  if (climbShellHot(bot, x, feetY, z)) return null;
  return { x, z, maxRunEnd, first };
}

// Lava on a cardinal face of the climb, from the feet up to the roof.
// The 1x1 center check misses the jacket that actually retires the rise.
function climbShellHot(bot, x, feetY, z) {
  const top = Math.min(116, Math.max(feetY + 1, 112));
  for (let y = feetY; y <= top; y += 2) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (hotKind(blockAt(bot, x + dx, y, z + dz))) return true;
      if (hotKind(blockAt(bot, x + dx, y + 1, z + dz))) return true;
    }
  }
  return false;
}

// A fullRoof chase that neither closes 4m nor leaves the cell. Run 106
// re-logged (42,-84) from a corner-veto pocket while a live anti-bearing
// reset fails before "refused all bearings", so the column was never banned.
const FULLROOF_STALL_STEPS = 7;
const FULLROOF_STALL_MS = 28000;

function fullRoofStallDue(rel, td, blocked) {
  if (!rel?._fullRoof || !rel.target || !Number.isFinite(td)) return false;
  const key = `${rel.target.x},${rel.target.z}`;
  let st = rel._fullStall;
  if (!st || st.key !== key) {
    st = rel._fullStall = { key, best: td, steps: 0, since: Date.now() };
  }
  if (td <= st.best - 4) {
    st.best = td;
    st.steps = 0;
    st.since = Date.now();
    return false;
  }
  if (td < st.best) st.best = td;
  if (!blocked) return false;
  st.steps += 1;
  return st.steps >= FULLROOF_STALL_STEPS || Date.now() - st.since >= FULLROOF_STALL_MS;
}

function retireFullRoofTarget(bot, mem, rel, log, banned) {
  noteScanClimbFail(mem, banned.x, banned.z);
  dropTargetHold(mem, banned);
  mem._targetChase = null;
  mem._columnScan = null;
  mem._columnScanAt = null;
  rel._fullStall = null;
  rel.fails = 1;
  rel.rot = Math.max(rel.rot || 0, 1);
  rel._scanLogged = false;
  const py = bot?.entity?.position;
  const sector = py ? noteRoofGapFail(mem, py.x, py.z, banned.x, banned.z) : null;
  if (sector) dropSectorHolds(mem, banned);
  const scan = runtimeColumnScan(bot, mem);
  const best = sector ? pickOpenFullRoof(mem, scan) : scan.best;
  const ok =
    best &&
    best.fullRoof &&
    best.maxRunEnd >= 104 &&
    !roofColumnBlocked(mem, best.x, best.z) &&
    !roofSectorBlocked(mem, best.x, best.z) &&
    !scanClimbFailed(mem, best.x, best.z);
  if (ok) {
    rel.target = { x: best.x, z: best.z };
    rel._fullRoof = true;
    rel._scanLogged = true;
    if (sector?.fresh) {
      log?.(`[nether] roof-sector ban ${sector.dx.toFixed(2)},${sector.dz.toFixed(2)} @${Math.floor(py.x)},${Math.floor(py.z)} — retarget ${best.x},${best.z} floor=${best.floor | 0}`);
    }
    log?.(`[nether] fullRoof-unreachable ${banned.x},${banned.z} — next ${best.x},${best.z} d=${best.d | 0}`);
    return;
  }
  rel.target = null;
  rel._fullRoof = false;
  if (sector && py) {
    rel._heading = openFloorHeading(bot, py, sector);
    if (sector.fresh) {
      log?.(`[nether] roof-sector ban ${sector.dx.toFixed(2)},${sector.dz.toFixed(2)} @${Math.floor(py.x)},${Math.floor(py.z)} — leave ${rel._heading.dx},${rel._heading.dz}`);
    }
  } else if (scan.explore) {
    rel._heading = {
      dx: scan.explore.axis === "x" ? scan.explore.sign : 0,
      dz: scan.explore.axis === "z" ? scan.explore.sign : 0,
    };
  }
  log?.(`[nether] fullRoof-unreachable ${banned.x},${banned.z} — sector`);
}

function adjacentRoofJoin(bot, mem, feetY) {
  const p = bot?.entity?.position;
  if (!p) return null;
  const x0 = Math.floor(p.x);
  const z0 = Math.floor(p.z);
  let best = null;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (dx * dx + dz * dz > 4) continue;
      const x = x0 + dx;
      const z = z0 + dz;
      if (scanClimbFailed(mem, x, z) || roofColumnBlocked(mem, x, z)) continue;
      const col = roofJoinColumn(bot, x, feetY, z);
      if (!col) continue;
      const d = Math.hypot(dx, dz);
      if (!best || d < best.d) best = { ...col, d };
    }
  }
  return best;
}

async function relocateColumnStep(bot, mcData, mem, log, deadline) {
  const rel = mem._relocate;
  const p = bot.entity?.position;
  if (!rel || !p) {
    mem._relocate = null;
    return null;
  }
  const fx0 = Math.floor(p.x);
  const fy0 = Math.floor(p.y);
  const fz0 = Math.floor(p.z);
  const fortressNear = fortressMemoryAnchor(mem, p, FORTRESS_MEMORY_NEAR_H);
  if (fortressNear && rel._fullRoof) {
    rel._fullRoof = false;
    rel.target = null;
    rel._fullStall = null;
  }
  if (roofSearchOnly(mem, fy0, p)) {
    mem._relocate = null;
    mem._oscRing = [];
    mem._roofMode = true;
    steerAway(bot, mem);
    return travelDone(log, `roof search-retarget y=${fy0}`);
  }
  const xzTrail = Array.isArray(rel._xzTrail) ? rel._xzTrail : (rel._xzTrail = []);
  xzTrail.push({ x: fx0, z: fz0 });
  if (xzTrail.length > 16) xzTrail.shift();
  // Target-arrive intentionally clears rel._xzTrail. Keep a second short
  // low-band trail across those handoffs; otherwise ten arrivals inside the
  // same 6m pocket perpetually reset the iter73 loop detector (run-95).
  const scanTrail = Array.isArray(mem._scanLoopTrail) ? mem._scanLoopTrail : (mem._scanLoopTrail = []);
  scanTrail.push({ x: fx0, z: fz0 });
  if (scanTrail.length > 18) scanTrail.shift();
  const cyc = xzCycleInfo(xzTrail);
  const scanCyc = xzCycleInfo(scanTrail.slice(-16));
  if (cyc && fy0 >= 56 && fy0 < 108 && xzTrail.length >= 10 && cyc.bbox <= 4 && cyc.repeats >= 4) {
    noteTrapZone(mem, fx0, fz0);
    mem._committedDescent = { x: fx0, z: fz0, until: Date.now() + 240000 };
    mem._relocate = null;
    mem._oscRing = [];
    log?.(`[nether] island-cycle ${fx0},${fz0} y=${fy0} bbox=${cyc.bbox} reps=${cyc.repeats} — descent`);
    return travelDone(log, `fortress island-cycle descent y=${fy0}`);
  }
  const floorCyc = scanTrail.length >= 14 ? scanCyc : cyc;
  if (floorCyc && fy0 < 56 && ((scanTrail.length >= 14) || xzTrail.length >= 14) && floorCyc.bbox <= 10 && floorCyc.repeats >= 8 && floorCyc.net <= 4) {
    noteTrapZone(mem, fx0, fz0);
    // A rise-ban is not itself a hole. Spawn run 102 stood on its own
    // pillar at y=44 inside the 24m dome with open air overhead: treating
    // the dome as a veto refused the breakout and then returned this
    // retarget every tick, so the bot never took a step. Only a real
    // 20-block void under the roof suppresses the rise.
    const holed = localClimbColumn(bot, fx0, fy0, fz0).roofGap;
    // A rise-ban or a same-spot breakout that gained no height is not a
    // reason to pillar again. inRiseDome alone still must not veto: that
    // bare retarget was the spawn spin. Only skip when THIS column is
    // already rise-banned or the last breakout here climbed less than 1.
    const bannedHere = stuckRiseColumn(mem, fx0, fz0);
    const flatAgain = breakoutFlat(mem, fx0, fz0);
    if (fy0 <= 55 && firmStock(bot) >= 32 && !holed && !bannedHere && !flatAgain) {
      mem._relocate = null;
      mem._committedRise = { x: fx0, z: fz0, until: Date.now() + 120000 };
      mem._scanLoopTrail = [];
      mem._breakoutGain = { x: fx0, z: fz0, y: fy0, dy: null, t: Date.now() };
      log?.(`[nether] floor-loop ${fx0},${fz0} y=${fy0} bbox=${floorCyc.bbox} reps=${floorCyc.repeats} — breakout-rise`);
      return travelDone(log, `fortress floor-loop breakout-rise y=${fy0}`);
    }
    if ((bannedHere || flatAgain) && fy0 < 88) {
      const left = await leaveLowPillar(bot, mcData, mem, log, deadline).catch(() => null);
      if (left) return left;
    }
    rel.target = null;
    rel.order = null;
    rel._scanLogged = false;
    rel._xzTrail = [];
    mem._scanLoopTrail = [];
    mem._columnScan = null;
    mem._columnScanAt = null;
    rel.fails = Math.max(rel.fails || 0, 1);
    rel.rot = Math.max(rel.rot || 0, 1);
    log?.(`[nether] floor-loop ${fx0},${fz0} y=${fy0} bbox=${floorCyc.bbox} reps=${floorCyc.repeats} — retarget`);
    // Fall through into the bearing walk. A bare return re-fires the same
    // loop on the next tick and never leaves the cell.
  }
  if (bot.entity?.onGround === false) {
    rel._digCommit = null;
    halt(bot);
    return travelDone(log, `fortress relocate airborne hold y=${fy0}`);
  }
  // Already against a continuous roof join: do not walk past it and do
  // not spend the step on a neighboring y=75 stub. The rise keeps every
  // pole / lava / cliff guard.
  if (fy0 < 88 && !fortressNear) {
    const join = adjacentRoofJoin(bot, mem, fy0);
    if (join) {
      mem._relocate = null;
      mem._oscRing = [];
      mem._committedRise = { x: join.x, z: join.z, until: Date.now() + 120000, fullRoof: true };
      mem._scanClimbTrial = {
        x: join.x,
        z: join.z,
        y0: fy0,
        bestY: fy0,
        miss: 0,
        t: Date.now(),
        until: Date.now() + 90000,
        fullRoof: true,
        inside: false,
        enterMiss: 0,
        progressAt: Date.now(),
        origin: { x: join.x, z: join.z },
      };
      mem._climbGrace = 30;
      log?.(`[nether] fullRoof-commit @${join.x},${join.z} y=${fy0} end=${join.maxRunEnd}`);
      const cr = await committedVerticalRise(bot, mcData, mem, log, deadline).catch(() => null);
      if (cr) return cr;
      return travelDone(log, `fortress fullRoof-commit y=${fy0}`);
    }
  }
  // A floor relocate keeps its first stub forever unless something looks
  // again. While still below the roof and not already chasing a fullRoof,
  // rescan the loaded chunks every ~12m or ~16s and take the join.
  if (fy0 < 88 && !rel._fullRoof && !fortressNear) {
    const probe = rel._fullProbe;
    const probed = probe ? Math.hypot(p.x - probe.x, p.z - probe.z) : Infinity;
    const probeAge = probe ? Date.now() - (probe.t || 0) : Infinity;
    if (probed >= 12 || probeAge >= 16000) {
      mem._columnScan = null;
      mem._columnScanAt = null;
      const scan = runtimeColumnScan(bot, mem);
      rel._fullProbe = { x: p.x, z: p.z, t: Date.now() };
      const best = scan.best;
      if (
        best &&
        best.fullRoof &&
        best.maxRunEnd >= 104 &&
        (best.hot || 0) === 0 &&
        !roofColumnBlocked(mem, best.x, best.z) &&
        !scanClimbFailed(mem, best.x, best.z)
      ) {
        const same = rel.target && rel.target.x === best.x && rel.target.z === best.z;
        rel._fullRoof = true;
        if (!same) {
          rel.target = { x: best.x, z: best.z };
          mem._targetChase = null;
          rel._scanLogged = true;
          log?.(`[nether] runtime-scan upgrade ${best.x},${best.z} solid=${best.solid} run=${best.run} maxRunEnd=${best.maxRunEnd} full=1 floor=${best.floor} d=${best.d | 0}`);
        }
      }
    }
  }
  const distMoved = Math.hypot(p.x - rel.x0, p.z - rel.z0);
  // Distance to the scanned column, not to the arming cell. A fresh
  // relocateColumn done every 8m was counting success while run 102 walked
  // 39m due south of fullRoof (90,-24). best lives on mem so a done/re-arm
  // cannot reset the budget. 14m is the short-detour allowance.
  let awayFromTarget = false;
  if (rel.target) {
    const td0 = Math.hypot(p.x - rel.target.x, p.z - rel.target.z);
    const chaseKey = `${rel.target.x},${rel.target.z}`;
    if (!mem._targetChase || mem._targetChase.key !== chaseKey) mem._targetChase = { key: chaseKey, best: td0 };
    else mem._targetChase.best = Math.min(mem._targetChase.best, td0);
    awayFromTarget = td0 > mem._targetChase.best + 14;
  }
  if (distMoved < 30 && Date.now() > rel.until) {
    // timed out inside the trap — treat as a refusal, not a fresh column:
    // no grace, no count, and the trap map widens instead. The chase and
    // the away-bearings of the column we just dropped are stale; leaving
    // them armed is what pinned run 111 on the peninsula after +16m.
    noteTrapZone(mem, Math.floor(p.x), Math.floor(p.z));
    if (rel.target) dropTargetHold(mem, rel.target);
    if (mem._targetChase && (!rel.target || mem._targetChase.key === `${rel.target.x},${rel.target.z}`)) {
      mem._targetChase = null;
    }
    const nowHold = Date.now();
    mem._antiBearings = (mem._antiBearings || []).filter((b) => b && nowHold < (b.until || 0) && !b.tag);
    mem._relocate = null;
    mem._oscRing = [];
    log?.(`[nether] relocateColumn timed out at +${distMoved | 0}m`);
    return null;
  }
  let escapedTraps = false;
  if (distMoved < 30) {
    const zonesNow = Array.isArray(rel.escapeFrom) && rel.escapeFrom.length ? rel.escapeFrom : trapZonesActive(mem);
    if (zonesNow.length) {
      let minTrap = Infinity;
      for (const zn of zonesNow) minTrap = Math.min(minTrap, Math.hypot(p.x - zn.x, p.z - zn.z));
      const fx = Math.floor(p.x);
      const fy = Math.floor(p.y);
      const fz = Math.floor(p.z);
      const safeHere =
        standableFloor(blockAt(bot, fx, fy - 1, fz)) &&
        !hotKind(blockAt(bot, fx, fy - 1, fz)) &&
        !hotKind(blockAt(bot, fx, fy, fz)) &&
        !hotKind(blockAt(bot, fx, fy + 1, fz));
      if (distMoved >= 8 && minTrap >= 20 && safeHere) escapedTraps = true;
    }
  }
  // A live fullRoof chase is not "a fresh column" at +30m. Run 105 cashed
  // the budget on the floor and then poled a y=75 stub while the join was
  // still ahead. Arrival (hypot<4) still completes the relocate.
  const fullRoofAhead = !!(rel._fullRoof && rel.target && Math.hypot(p.x - rel.target.x, p.z - rel.target.z) > 8);
  if ((distMoved >= 30 || escapedTraps) && awayFromTarget) {
    log?.(`[nether] relocate anti-target hold +${distMoved | 0}m dist=${Math.hypot(p.x - rel.target.x, p.z - rel.target.z) | 0} best=${mem._targetChase?.best | 0}`);
  } else if ((distMoved >= 30 || escapedTraps) && !fullRoofAhead) {
    // fresh column reached — every climb memory resets so the new rise
    // does not inherit the trap region's dead beams/refusals.
    mem._relocate = null;
    mem._beamDead = {};
    mem._beamDeadStreak = null;
    mem._sealedRise = null;
    mem._ledgeRefusals = null;
    mem._oscRing = [];
    mem._hzStill = 0;
    mem._relocations = (mem._relocations || 0) + 1;
    // iter42: the fresh column's rise must commit through the y=84..110
    // crust — 30-60 digging steps. Grant a 30-step grace window in which
    // the oscillation invariant does not judge zero-net digging loops.
    mem._climbGrace = 30;
    log?.(`[nether] relocateColumn done +${distMoved | 0}m (#${mem._relocations})`);
    return null; // the next step's normal dispatch climbs the fresh column
  }
  // iter43 run-58: horizontal tunneling THROUGH the y=77..90 crust only
  // re-arms the same trap on every fresh column — the traverse belongs at
  // the solid working horizon y=42..65. While above the band, spend the
  // invocation walking the safe trail back DOWN (the trail is the
  // survivable path by construction; same dig-assisted walk as
  // deepTrailback). Once low enough the tunneling below takes over.
  if (Math.floor(p.y) > 65) {
    const trail = Array.isArray(mem._safeTrail) ? mem._safeTrail : [];
    for (let i = trail.length - 1; i >= 0; i--) {
      if (Date.now() > deadline - 3200) break;
      const c = trail[i];
      const me = bot.entity?.position;
      if (!c || !me) break;
      if (Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z) < 1.5) continue; // standing on it
      if (c.y >= Math.floor(me.y)) continue; // iter43c: STRICTLY downhill — same-y trail cells are the run-60 ping-pong, not a descent
      if (Math.abs(c.y - Math.floor(me.y)) > 2) continue;
      if (cellHazard(bot, c.x, c.y, c.z)) break;
      let blocked = false;
      for (const dy of [0, 1]) {
        const b = blockAt(bot, c.x, c.y + dy, c.z);
        if (b && !isAir(b) && b.boundingBox === "block") {
          if (!(await digSolid(bot, mcData, c.x, c.y + dy, c.z, deadline - 1200).catch(() => false))) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked || !standableFloor(blockAt(bot, c.x, c.y - 1, c.z))) continue;
      const ok = await safeGoto(bot, mcData, c.x + 0.5, c.y, c.z + 0.5, 0.8, Math.min(deadline - 1500, Date.now() + 2000)).catch(() => false);
      const q = bot.entity?.position;
      if (q && Math.hypot(q.x - c.x - 0.5, q.z - c.z - 0.5) < 1.5) {
        halt(bot);
        return travelDone(log, `fortress relocate-descend y=${Math.floor(q.y)}`);
      }
      if (!ok) break;
    }
    // iter43b run-60: the trail is deduped by XZ column, so the dig-rise
    // that carried the bot up through the crust left NO cells to walk
    // back down — the descent shuffled horizontally 1076 times in one
    // run without losing a single y. Controlled dig-down through the
    // bot's own column (the rise proves it passable), same drop probe as
    // shaft-reenter: landing within 3, never into a hot column, capped
    // at 3 bites per invocation inside the step budget.
    if (Date.now() < deadline - 4000) {
      let bites = 0;
      while (bites < 3 && Date.now() < deadline - 3500) {
        const q0 = bot.entity?.position;
        if (!q0 || Math.floor(q0.y) <= 65) break;
        const cx = Math.floor(q0.x);
        const cy = Math.floor(q0.y) - 1;
        const cz = Math.floor(q0.z);
        const b = blockAt(bot, cx, cy, cz);
        if (!b || hotKind(b)) break;
        let openBelow = 0;
        let hotBelow = false;
        for (let py = cy - 1; py >= cy - 6; py--) {
          const pb = blockAt(bot, cx, py, cz);
          if (hotKind(pb)) {
            hotBelow = true;
            break;
          }
          if (!pb || isAir(pb) || pb.boundingBox !== "block") openBelow++;
          else break;
        }
        if (hotBelow || openBelow + 1 > 3) break;
        if (!isAir(b) && b.boundingBox === "block" && diggable(b)) {
          if (!(await digSolid(bot, mcData, cx, cy, cz, deadline - 1200).catch(() => false))) break;
          bites++;
          await sleep(250); // let the drop land before the next bite
          continue;
        }
        break; // open shaft or undiggable — nothing more to bite here
      }
      if (bites > 0) {
        const q1 = bot.entity?.position;
        if (q1) {
          halt(bot);
          return travelDone(log, `fortress relocate-descend dig y=${Math.floor(q1.y)}`);
        }
      }
    }
    // no trail road downward (or none recorded) — fall through to the
    // crust tunneling below rather than freeze the relocation.
  }
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  // Cheap static admission used only for ordering/veto precedence. The full
  // dig/plug/movement chain below remains the admission of record.
  const staticStepCandidate = (q0, dx, dz, dy) => {
    const cx = Math.floor(q0.x) + dx;
    const cz = Math.floor(q0.z) + dz;
    const ty = Math.floor(q0.y) + dy;
    const floor = blockAt(bot, cx, ty - 1, cz);
    const feet = blockAt(bot, cx, ty, cz);
    const head = blockAt(bot, cx, ty + 1, cz);
    if (hotKind(floor) || hotKind(feet) || hotKind(head)) return false;
    if (standableFloor(floor)) {
      for (const b of [feet, head]) {
        if (b && !isAir(b) && b.boundingBox === "block" && (!diggable(b) || lavaNearTunnel(bot, cx, ty, cz))) return false;
      }
      return true;
    }
    return narrowGapViable(bot, cx, ty, cz, dx, dz);
  };
  if (!rel.order) {
    // iter45 run-64: blind tunneling through pocket rock either dies
    // (run-63) or refuses everything (run-64). Score every bearing by the
    // natural open cavities it crosses — air cells with a standable floor
    // and a 2-block lava buffer, sampled 4..12m out at the working horizon
    // — and traverse THROUGH existing air, digging only the short gaps.
    const zones = trapZonesActive(mem);
    const caveScore = (dx, dz) => {
      let score = 0;
      for (const dd of [4, 6, 8, 10, 12]) {
        for (const dy of [0, -1, -2, -3]) {
          const cx = Math.floor(p.x) + dx * dd;
          const cz = Math.floor(p.z) + dz * dd;
          const ty = Math.floor(p.y) + dy;
          if (ty < 40 || ty > 66) continue;
          const feet = blockAt(bot, cx, ty, cz);
          const head = blockAt(bot, cx, ty + 1, cz);
          if (!feet || !isAir(feet) || !head || !isAir(head)) continue;
          if (!standableFloor(blockAt(bot, cx, ty - 1, cz))) continue;
          if (hotKind(blockAt(bot, cx, ty - 1, cz))) continue;
          let hot = false;
          for (const [ox, oy, oz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [2, 0, 0], [-2, 0, 0], [0, 0, 2], [0, 0, -2], [0, 2, 0]]) {
            if (hotKind(blockAt(bot, cx + ox, ty + oy, cz + oz))) {
              hot = true;
              break;
            }
          }
          if (!hot) score += 13 - dd; // nearer cavities steer sooner
        }
      }
      return score;
    };
    const scored = DIRS.map(([dx, dz]) => {
      const tx = p.x + dx * 35;
      const tz = p.z + dz * 35;
      let minD = 999;
      for (const zn of zones) minD = Math.min(minD, Math.hypot(tx - zn.x, tz - zn.z));
      if (!zones.length) minD = 100;
      return { d: [dx, dz], score: caveScore(dx, dz) * 10 + minD };
    });
    scored.sort((a, b) => b.score - a.score);
    rel.order = scored.map((s2) => s2.d);
    rel.dir = rel.order[0];
  }
  const base = 0; // rel.order is pre-sorted best-first; rot walks it
  // iter42b run-57: 28/28 relocations refused because every 6m chunk probe
  // demanded OPEN AIR — inside the crust maze every bearing is netherrack.
  // The spec always said "by solid floor OR TUNNEL": advance one column at
  // a time, digging the feet/head out of the way when the column is walled
  // rock. Two columns per invocation fits the step budget; a column that
  // is hot/void/undiggable at every working offset fails the bearing.
  let advanced = 0;
  let bearingTried = 0;
  let stopAtCliffEdge = false;
  let lowRecoverySeen = false;
  rel._sawFloor = false; // per-step void discriminator (iter55) — reset each call
  const pushBearing = (list, dx, dz) => {
    if (!dx && !dz) return;
    if (bearingAwayBanned(mem, dx, dz)) return;
    const here = bot.entity?.position;
    if (here && rel.target && mem._targetChase && mem._targetChase.key === `${rel.target.x},${rel.target.z}`) {
      const td = Math.hypot(here.x - rel.target.x, here.z - rel.target.z);
      if (td > mem._targetChase.best + 14) {
        const align = dx * (rel.target.x - here.x) + dz * (rel.target.z - here.z);
        if (align < 0) return;
      }
    }
    if (!list.some((d) => d[0] === dx && d[1] === dz)) list.push([dx, dz]);
  };
  for (let mini = 0; mini < 4 && advanced < 2; mini++) {
    if (Date.now() > deadline - 3500) break;
    const q0 = bot.entity?.position;
    if (!q0) break;
    const qy0 = Math.floor(q0.y);
    // The nether lava ocean is always the low thirties. A relocation that
    // has already clipped the shoreline must climb back into the working
    // terrain instead of contouring the waterline; once marked, recovery
    // owns the relocation until y>=38. No seed or coordinate table is
    // involved — only the universal lava-sea altitude and the local scan.
    if (qy0 >= 38) mem._lowShoreRecover = null;
    else if (qy0 <= 34 && firmStock(bot) >= 16) mem._lowShoreRecover = { x: Math.floor(q0.x), z: Math.floor(q0.z), at: Date.now() };
    const lowShoreRecovery =
      firmStock(bot) >= 16 &&
      qy0 < 38 &&
      (qy0 <= 34 || !!mem._lowShoreRecover);
    lowRecoverySeen = lowRecoverySeen || lowShoreRecovery;
    const riseKeys = new Set();
    if (lowShoreRecovery) {
      for (const [rdx, rdz] of DIRS) {
        if (staticStepCandidate(q0, rdx, rdz, 1)) riseKeys.add(`${rdx},${rdz}`);
      }
    }
    // Above the shoreline a step down to y<=34 is legal only when there is
    // genuinely no same-level/uphill move. If a y>=35 bearing exists, the
    // ocean lip is never the voluntary descent.
    const highMoveAvailable =
      qy0 > 34 &&
      DIRS.some(([hdx, hdz]) =>
        [0, 1].some((hdy) => {
          const ty = qy0 + hdy;
          return ty >= 35 && staticStepCandidate(q0, hdx, hdz, hdy);
        })
      );
    const strictLowRise = lowShoreRecovery && riseKeys.size > 0 && (rel._lowRiseFails || 0) < 1;
    // Runtime steering: after the blind rotation has failed once, steer at
    // the best column found in the currently loaded chunks. The scanner is
    // seed-agnostic; if no mass is loaded yet the ordinary floor traverse
    // keeps moving and the cache is refreshed as new chunks arrive.
    if (!rel.target && ((rel.fails || 0) > 0 || (rel.rot || 0) > 0 || bearingTried > 0)) {
      const scan = runtimeColumnScan(bot, mem);
      if (scan.best && scan.best.d >= 12) {
        rel.target = { x: scan.best.x, z: scan.best.z };
        rel._fullRoof = !!scan.best.fullRoof;
        if (!rel._scanLogged) {
          rel._scanLogged = true;
          log?.(`[nether] runtime-scan target ${scan.best.x},${scan.best.z} solid=${scan.best.solid} run=${scan.best.run} maxRunEnd=${scan.best.maxRunEnd} full=${scan.best.fullRoof ? 1 : 0} floor=${scan.best.floor} d=${scan.best.d | 0}`);
        }
      }
    }
    // A fullRoof (or any scanned column) whose straight approach is a wide
    // gap must not fall through into the opposite open shelf. Run 102 held
    // (90,-24) and walked z=23→62 because the south cave outscored a floorless
    // north bearing, then each +8m re-arm counted relocateColumn done.
    if (rel.target && rel._fullRoof) {
      const gapKey = `${rel.target.x},${rel.target.z}`;
      const handled = rel._gapHandled || (rel._gapHandled = {});
      if (!handled[gapKey] && roofApproachOpen(bot, q0, rel.target)) {
        handled[gapKey] = true;
        const blocked = { x: rel.target.x, z: rel.target.z };
        const rawDx = blocked.x - q0.x;
        const rawDz = blocked.z - q0.z;
        // Ban only the axis that actually leaves the column. A diagonal
        // sign-snap also outlawed the perpendicular dig into the shelf
        // (iter62) and the committed corner bearing (iter66).
        const gapTag = `${blocked.x},${blocked.z}`;
        if (Math.abs(rawDz) > Math.abs(rawDx) * 2) noteAntiBearing(mem, 0, -Math.sign(rawDz), gapTag);
        else if (Math.abs(rawDx) > Math.abs(rawDz) * 2) noteAntiBearing(mem, -Math.sign(rawDx), 0, gapTag);
        else noteAntiBearing(mem, -Math.sign(rawDx), -Math.sign(rawDz), gapTag);
        noteRoofBlocked(mem, blocked.x, blocked.z);
        const sector = noteRoofGapFail(mem, q0.x, q0.z, blocked.x, blocked.z);
        if (sector) {
          dropSectorHolds(mem, blocked);
          mem._columnScan = null;
          mem._columnScanAt = null;
          const scanS = runtimeColumnScan(bot, mem);
          const pick = pickOpenFullRoof(mem, scanS);
          mem._targetChase = null;
          if (pick) {
            rel.target = { x: pick.x, z: pick.z };
            rel._fullRoof = true;
            rel._scanLogged = true;
            if (sector.fresh) {
              log?.(`[nether] roof-sector ban ${sector.dx.toFixed(2)},${sector.dz.toFixed(2)} @${Math.floor(q0.x)},${Math.floor(q0.z)} — retarget ${pick.x},${pick.z} floor=${pick.floor | 0}`);
            }
          } else {
            const heading = openFloorHeading(bot, q0, sector);
            rel.target = null;
            rel._fullRoof = false;
            rel._scanLogged = false;
            rel._heading = heading;
            if (sector.fresh) {
              log?.(`[nether] roof-sector ban ${sector.dx.toFixed(2)},${sector.dz.toFixed(2)} @${Math.floor(q0.x)},${Math.floor(q0.z)} — leave ${heading.dx},${heading.dz}`);
            }
          }
        } else {
        const scan = runtimeColumnScan(bot, mem);
        const next = scan.best && scan.best.fullRoof && !roofColumnBlocked(mem, scan.best.x, scan.best.z) && !roofSectorBlocked(mem, scan.best.x, scan.best.z)
          ? scan.best
          : null;
        if (next && (next.x !== blocked.x || next.z !== blocked.z)) {
          rel.target = { x: next.x, z: next.z };
          rel._fullRoof = true;
          mem._targetChase = null;
          rel._scanLogged = true;
          log?.(`[nether] roof-approach blocked ${blocked.x},${blocked.z} — retarget ${next.x},${next.z}`);
        } else {
          const tdGap = Math.hypot(q0.x - blocked.x, q0.z - blocked.z);
          const stallGap = fullRoofStallDue(rel, tdGap, true);
          rel.target = null;
          mem._targetChase = null;
          if (stallGap) {
            retireFullRoofTarget(bot, mem, rel, log, blocked);
            halt(bot);
            return travelDone(log, `fortress relocate fullRoof-unreachable`);
          }
          const perp = [];
          const tdx = Math.abs(rawDx) >= 1 ? Math.sign(rawDx) : 0;
          const tdz = Math.abs(rawDz) >= 1 ? Math.sign(rawDz) : 0;
          const consider = (dx, dz) => {
            if (!dx && !dz) return;
            if (bearingAwayBanned(mem, dx, dz)) return;
            perp.push([dx, dz, bearingProbeScore(bot, mem, q0, dx, dz, rel)]);
          };
          consider(-tdz, tdx);
          consider(tdz, -tdx);
          perp.sort((a, b) => b[2] - a[2]);
          const pick = perp[0] || [tdz || 1, -tdx || 0, 0];
          rel._heading = { dx: pick[0], dz: pick[1] };
          log?.(`[nether] roof-approach blocked ${blocked.x},${blocked.z} — bypass ${pick[0]},${pick[1]}`);
        }
        }
      }
    }
    const bearings = [];
    if (!rel.target && rel._heading) pushBearing(bearings, rel._heading.dx, rel._heading.dz);
    if (rel.target) {
      const tx = rel.target.x - q0.x;
      const tz = rel.target.z - q0.z;
      if (Math.hypot(tx, tz) < 4) {
        // Arrival at the scanned mass completes the relocation outright.
        // Clearing only the target left _relocate armed, so the dispatcher
        // never handed the column back to the rise legs and repeated the
        // zero-net relocation/complete churn seen as column_relocations=81.
        const arrivedTarget = { x: rel.target.x, z: rel.target.z };
        mem._relocate = null;
        mem._beamDead = {};
        mem._beamDeadStreak = null;
        mem._sealedRise = null;
        mem._ledgeRefusals = null;
        mem._oscRing = [];
        mem._hzStill = 0;
        mem._relocations = (mem._relocations || 0) + 1;
        mem._climbGrace = 30;
        mem._scanClimbTrial = { x: arrivedTarget.x, z: arrivedTarget.z, y0: fy0, bestY: fy0, miss: 0, t: Date.now(), until: Date.now() + 90000 };
        if (fy0 < 92) mem._committedRise = { x: fx0, z: fz0, until: Date.now() + 120000 };
        halt(bot);
        log?.(`[nether] relocateColumn target-arrive #${mem._relocations}`);
        return travelDone(log, `fortress relocate target-arrive #${mem._relocations}`);
      } else {
        // The scan target is a bias, never a monopoly: if that bearing is
        // portal-banned or physically vetoed, the cavity-scored fallbacks
        // are tried in the same invocation instead of spinning forever.
        let pdx = Math.abs(tx) >= 1 ? Math.sign(tx) : 0;
        let pdz = Math.abs(tz) >= 1 ? Math.sign(tz) : 0;
        if (Math.abs(tx) > Math.abs(tz) * 2) pdz = 0;
        else if (Math.abs(tz) > Math.abs(tx) * 2) pdx = 0;
        const pcx = Math.floor(q0.x) + pdx;
        const pcz = Math.floor(q0.z) + pdz;
        const primaryDead = rel._cornerDead?.[cornerDeadKey(Math.floor(q0.x), Math.floor(q0.z), pcx, pcz)];
        if (!primaryDead && !(rel._cellHist && rel._cellHist[`${pcx},${pcz}`])) pushBearing(bearings, pdx, pdz);
      }
    }
    // A bearing that required digging is a tunnel/ledge commitment, not a
    // one-cell suggestion. Without this the target bias steps back out of
    // the freshly dug cell on the next invocation and x yo-yos across the
    // same wall face (run-82 x42/x43 at the basalt shelf).
    if (rel._digCommit && (rel._digCommit.left || 0) > 0) {
      pushBearing(bearings, rel._digCommit.dx, rel._digCommit.dz);
    }
    const fallbacks = [];
    let tvx = 0;
    let tvz = 0;
    let tvd = 0;
    if (rel.target) {
      tvx = rel.target.x - q0.x;
      tvz = rel.target.z - q0.z;
      tvd = Math.hypot(tvx, tvz) || 1;
    }
    for (let off = 0; off < rel.order.length; off++) {
      const d = rel.order[(base + (rel.rot || 0) + off) % rel.order.length];
      if (!fallbacks.some((f) => f.d[0] === d[0] && f.d[1] === d[1])) {
        const local = bearingProbeScore(bot, mem, q0, d[0], d[1], rel);
        const align = rel.target ? (d[0] * tvx + d[1] * tvz) / (tvd * Math.SQRT2) : 0;
        fallbacks.push({ d, local, align, score: local + align * 3 });
      }
    }
    fallbacks.sort((a, b) => b.score - a.score);
    for (const f of fallbacks) pushBearing(bearings, f.d[0], f.d[1]);
    if (riseKeys.size) {
      bearings.sort((a, b) => Number(riseKeys.has(`${b[0]},${b[1]}`)) - Number(riseKeys.has(`${a[0]},${a[1]}`)));
    }
    let entered = false;
    let enteredDig = false;
    const maxBearings = Math.min(3, bearings.length);
    for (let bi = 0; bi < maxBearings && !entered; bi++) {
      if (Date.now() > deadline - 3000) break;
      const [dx, dz] = bearings[bi];
      enteredDig = false;
      const cx = Math.floor(q0.x) + dx;
      const cz = Math.floor(q0.z) + dz;
      let bearingFailed = false;
      if (hotCellBanned(mem, cx, cz)) bearingFailed = true;
      if (!bearingFailed && fallShockBan(mem, q0, dx, dz)) {
        rel._digCommit = null;
        log?.(`[nether] fall-ban ${Math.floor(q0.x)},${Math.floor(q0.z)} bearing ${dx},${dz}`);
        bearingFailed = true;
      }
      const cornerDetail = bearingFailed ? { veto: false, corners: [] } : diagonalCornerDetail(bot, q0, cx, Math.floor(q0.y), cz);
      if (cornerDetail.veto) {
        rel._cornerDead = rel._cornerDead || {};
        rel._cornerDead[cornerDeadKey(Math.floor(q0.x), Math.floor(q0.z), cx, cz)] = Date.now();
        if (rel._digCommit && rel._digCommit.dx === dx && rel._digCommit.dz === dz) rel._digCommit = null;
        log?.(`[nether] corner-veto ${Math.floor(q0.x)},${Math.floor(q0.z)}->${cx},${cz}`);
        bearingFailed = true;
        for (const wall of cornerDetail.corners) {
          if (!wall.wall || wall.cliff) continue;
          const wy = Math.floor(q0.y);
          const floorWall = blockAt(bot, wall.x, wy - 1, wall.z);
          const feetWall = blockAt(bot, wall.x, wy, wall.z);
          const headWall = blockAt(bot, wall.x, wy + 1, wall.z);
          const diggableWall = [feetWall, headWall].every((b) => !b || isAir(b) || (b.boundingBox === "block" && diggable(b)));
          if (!standableFloor(floorWall) || hotKind(floorWall) || !diggableWall || lavaNearTunnel(bot, wall.x, wy, wall.z)) continue;
          const prior = bearings.findIndex((d) => d[0] === wall.dx && d[1] === wall.dz);
          if (prior >= 0) bearings.splice(prior, 1);
          bearings.splice(bi + 1, 0, [wall.dx, wall.dz]);
          log?.(`[nether] corner-L ${Math.floor(q0.x)},${Math.floor(q0.z)}->${wall.x},${wall.z}`);
          break;
        }
      }
      for (const dy of (lowShoreRecovery ? [1, 0, -1] : [0, -1, 1])) {
        if (bearingFailed) break;
        const ty = Math.floor(q0.y) + dy;
        if (strictLowRise && dy !== 1) continue;
        // While recovering from the waterline never spend the step going
        // farther down onto y<=34. Above it, that descent loses to any
        // scanned same-level/uphill y>=35 move.
        if (lowShoreRecovery && dy < 0 && ty <= 34) continue;
        if (!lowShoreRecovery && highMoveAvailable && dy < 0 && ty <= 34) continue;
        if (exposedStepDownVeto(bot, q0.y, cx, ty, cz, dx, dz)) continue;
        // The apron around a portal blocks re-entry, never an exit step
        // whose center increases distance from the portal center.
        if (portalBanned(mem, cx, cz, q0)) {
          bearingFailed = true;
          break;
        }
        let floor = blockAt(bot, cx, ty - 1, cz);
        let feet = blockAt(bot, cx, ty, cz);
        let head = blockAt(bot, cx, ty + 1, cz);
        // iter55: the void/air discriminator — a failure with floor present
        // is a dig/lava veto inside solid rock (iter44's contract), only a
        // floorless failure is the physically-impossible air traverse.
        if (standableFloor(floor)) rel._sawFloor = true;
        if (!standableFloor(floor)) {
          // Delta floors are cracked rather than flat: close only narrow
          // 1-2 column gaps whose far side already resumes on solid floor.
          if (await bridgeNarrowGap(bot, cx, ty, cz, dx, dz).catch(() => false)) {
            floor = blockAt(bot, cx, ty - 1, cz);
            feet = blockAt(bot, cx, ty, cz);
            head = blockAt(bot, cx, ty + 1, cz);
            if (standableFloor(floor)) rel._sawFloor = true;
          }
        }
        if (!standableFloor(floor)) continue;
        if (hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
        if (feet && !isAir(feet) && feet.boundingBox === "block") {
          const tunnelHeat = tunnelHeatCell(bot, cx, ty, cz);
          if (!diggable(feet) || tunnelHeat) {
            if (tunnelHeat) banHotCell(mem, tunnelHeat.x, tunnelHeat.y, tunnelHeat.z);
            continue;
          }
          if (!(await digSolid(bot, mcData, cx, ty, cz, deadline - 1500).catch(() => false))) continue;
          enteredDig = true;
        }
        if (Date.now() > deadline - 2500) break;
        const headNow = blockAt(bot, cx, ty + 1, cz);
        if (headNow && !isAir(headNow) && headNow.boundingBox === "block") {
          const tunnelHeat = tunnelHeatCell(bot, cx, ty, cz);
          if (!diggable(headNow) || tunnelHeat) {
            if (tunnelHeat) banHotCell(mem, tunnelHeat.x, tunnelHeat.y, tunnelHeat.z);
            continue;
          }
          if (!(await digSolid(bot, mcData, cx, ty + 1, cz, deadline - 1500).catch(() => false))) continue;
          enteredDig = true;
        }
        // Basalt-delta relocation walks cross exactly the 1x1 lava floor
        // pockets the approach/deck legs already cap. Plug the open walk
        // band after the dig guards have ruled on rock, immediately before
        // movement commits; a refused pocket is just another vetoed bearing.
        if (!enteredDig && !(await plugLavaNear(bot, cx, ty - 1, cz, 16, deadline).catch(() => false))) continue;
        floor = blockAt(bot, cx, ty - 1, cz);
        feet = blockAt(bot, cx, ty, cz);
        head = blockAt(bot, cx, ty + 1, cz);
        if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
        const terminalEdge = isCliffExposedCell(bot, cx, ty, cz, { dx, dz });
        const cliffEdge = movementCliffEdge(bot, cx, ty, cz, { dx, dz });
        const ok = await safeGoto(bot, mcData, cx + 0.5, ty, cz + 0.5, 0.7, Math.min(deadline - 1200, Date.now() + 2600)).catch(() => false);
        const q1 = bot.entity?.position;
        if (q1 && Math.hypot(q1.x - q0.x, q1.z - q0.z) >= 0.5) {
          advanced += 1;
          entered = true;
          const hk = `${Math.floor(q1.x)},${Math.floor(q1.z)}`;
          rel._cellHist = rel._cellHist || {};
          rel._cellHist[hk] = (rel._cellHist[hk] || 0) + 1;
          // Any successful bearing owns a short commitment, longer when it
          // is biting through mass. This preserves the old relocation's
          // forward momentum while the visited-cell penalty owns the
          // no-immediate-reversal rule when the commitment expires. A cliff-
          // exposed shelf lip is the deliberate exception: the pass ends on
          // that proven cell so the next planner step can bridge or turn.
          if (terminalEdge) {
            rel._digCommit = null;
            stopAtCliffEdge = true;
          } else {
            rel._digCommit = { dx, dz, left: enteredDig ? 4 : 3 };
          }
          break;
        }
        if (ok) break;
      }
      if (!entered) {
        bearingTried += 1;
        if (bearingFailed || bearingTried >= 2) {
          // A vetoed primary must not consume the whole invocation; one or
          // two alternates are enough inside the step budget.
          if (bearingTried >= 2) break;
          continue;
        }
      }
    }
    if (stopAtCliffEdge) break;
    if (!entered && bearingTried >= 2) break;
  }
  if (advanced > 0) {
    rel._lowRiseFails = 0;
    halt(bot);
    const qf = bot.entity?.position;
    const dd = qf ? Math.hypot(qf.x - rel.x0, qf.z - rel.z0) : 0;
    return travelDone(log, `fortress relocate d=${dd | 0} #${mem._relocations || 0}`);
  }
  rel._lowRiseFails = lowRecoverySeen ? (rel._lowRiseFails || 0) + 1 : 0;
  rel.rot = (rel.rot || 0) + 1;
  rel.fails = (rel.fails || 0) + 1;
  // iter55 run-77 (13,94,-16): a relocation at height over the void is
  // physically impossible — every traverse target cell needs standable
  // floor and there is none, so the leg churns try d=0 while the rise
  // yo-yos the bot back up. Two zero-progress failures at y>=55 convert
  // to the committed descent: the walkable delta floor is the only place
  // horizontal travel toward the band actually works. …but ONLY when the
  // failures are floorless: a step that saw solid floor and still failed
  // is a dig/lava veto inside rock (iter44's contract) — descending
  // there would tear up good terrain for nothing.
  rel._airFail = rel._sawFloor ? 0 : (rel._airFail || 0) + 1;
  if ((rel._airFail || 0) >= 2 && (bot.entity?.position?.y ?? 0) >= 55 && (bot.entity?.position?.y ?? 0) < 108 && !mem._committedDescent) {
    // iter44 regression guard: the conversion is only honest when EVERY
    // cardinal out of here is floorless (the run-77 pillar top). A
    // corner cell with even one floored bearing — iter44's rock box —
    // still has a traverse the rotation hasn't tried; descending there
    // tears through good floor for nothing.
    const pp = bot.entity.position;
    const bx = Math.floor(pp.x);
    const by = Math.floor(pp.y);
    const bz = Math.floor(pp.z);
    let anyBearingFloor = false;
    for (const [ddx, ddz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const ddy of [0, -1, 1]) {
        if (standableFloor(blockAt(bot, bx + ddx, by + ddy - 1, bz + ddz))) {
          anyBearingFloor = true;
          break;
        }
      }
      if (anyBearingFloor) break;
    }
    if (!anyBearingFloor) {
      mem._committedDescent = { x: bx, z: bz, until: Date.now() + 240000 };
      mem._relocate = null;
      log?.(`[nether] relocate-in-air @${bx},${bz} y=${by} — descent instead`);
      return null;
    }
    rel._airFail = 0;
  }
  if (rel.fails >= 4) {
    // A banned anti-target shelf is not "no bearing". Clearing relocate
    // here handed run 102's south corridor back to the bridge legs, which
    // walked the same +z line the ban had just refused.
    const antiLive = (mem._antiBearings || []).some((b) => b && Date.now() < (b.until || 0));
    if (antiLive) {
      const tdHold = Math.hypot((bot.entity?.position?.x ?? 0) - (rel.target?.x ?? 0), (bot.entity?.position?.z ?? 0) - (rel.target?.z ?? 0));
      if (rel._fullRoof && rel.target && fullRoofStallDue(rel, tdHold, true)) {
        const banned = { x: rel.target.x, z: rel.target.z };
        retireFullRoofTarget(bot, mem, rel, log, banned);
        halt(bot);
        return travelDone(log, `fortress relocate fullRoof-unreachable`);
      }
      rel.fails = 1;
      halt(bot);
      return travelDone(log, `fortress relocate anti-target hold`);
    }
    // no bearing out of the pocket — admit it and let the normal legs
    // resume; the scan gate also takes a short cooldown instead of
    // recreating the identical relocation on the very next step.
    const yRef = Math.floor(bot.entity?.position?.y ?? 0);
    const xRef = Math.floor(bot.entity?.position?.x ?? 0);
    const zRef = Math.floor(bot.entity?.position?.z ?? 0);
    if (yRef < 88 && (stuckRiseColumn(mem, xRef, zRef) || breakoutFlat(mem, xRef, zRef))) {
      const left = await leaveLowPillar(bot, mcData, mem, log, deadline).catch(() => null);
      if (left) return left;
    }
    noteRefuseAll(mem, xRef, zRef);
    if (yRef < 88 && stuckRiseColumn(mem, xRef, zRef) && refuseAllStuck(mem, xRef, zRef)) {
      const left = await leaveLockedLedge(bot, mcData, mem, log, deadline).catch(() => null);
      if (left) return left;
    }
    mem._relocate = null;
    mem._oscRing = [];
    mem._scanfloorCoolUntil = Date.now() + 12000;
    log?.(`[nether] relocateColumn refused all bearings`);
    return null;
  }
  if (rel._fullRoof && rel.target) {
    const qf = bot.entity?.position;
    const tdTry = qf ? Math.hypot(qf.x - rel.target.x, qf.z - rel.target.z) : Infinity;
    if (fullRoofStallDue(rel, tdTry, true)) {
      const banned = { x: rel.target.x, z: rel.target.z };
      retireFullRoofTarget(bot, mem, rel, log, banned);
      halt(bot);
      return travelDone(log, `fortress relocate fullRoof-unreachable`);
    }
  }
  halt(bot);
  return travelDone(log, `fortress relocate try d=${distMoved | 0}`);
}

// iter46: mine the pillar's own shoulders for tread stock — the only
// net-positive rock source on a void-cavern pillar top (digging the
// column underfoot is a zero-sum trade). Never the floor cell itself,
// never a hot or lava-adjacent cell.
async function minePillarStock(bot, mcData, deadline) {
  const p = bot.entity?.position;
  if (!p) return 0;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  // iter49 run-71 (18,83,9): the shoulder dig at y=83 walked the bot off
  // the guarded pole lip — 47m of open void under it, dead in seconds
  // with no lava/drop signature. At height the dig runs under pole rules:
  // sneak pinned for the whole pass, blocks beyond arm's reach skipped
  // (never approach-stepped), and any drift past 1.5m from the pass
  // origin aborts the dig on the spot — the pole owns re-centering.
  const high = y >= 55;
  const eye = { x: p.x, y: p.y + 1.62, z: p.z };
  if (high) {
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
  }
  let dug = 0;
  outer: for (const dy of [-1, -2, -3]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      if (dug >= 10 || Date.now() > deadline - 2500) break outer;
      const b = blockAt(bot, x + dx, y + dy, z + dz);
      if (!b || isAir(b) || b.boundingBox !== "block" || !diggable(b) || hotKind(b)) continue;
      if (lavaNearTunnel(bot, x + dx, y + dy, z + dz)) continue;
      if (high) {
        const cx = x + dx + 0.5;
        const cy = y + dy + 0.5;
        const cz = z + dz + 0.5;
        const reach = Math.hypot(cx - eye.x, cy - eye.y, cz - eye.z);
        if (reach > 4.0) continue; // never chase a shoulder — skip what the arm cannot already touch
        const np = bot.entity?.position;
        if (np && Math.hypot(np.x - p.x, np.z - p.z) > 1.5) break outer; // drifted — stop, do not dig toward the edge
      }
      if (await digSolid(bot, mcData, x + dx, y + dy, z + dz, deadline - 1000).catch(() => false)) dug++;
    }
  }
  return dug;
}

const COMMITTED_DESCENT_FLAT_LIMIT = 8;
const COMMITTED_DESCENT_FLAT_MS = 22000;
const DESCENT_COLUMN_BLOCK_MS = 120000;

function descentColumnBlocked(mem, x, z, now = Date.now()) {
  const list = Array.isArray(mem?._descentColumnBlocks) ? mem._descentColumnBlocks : [];
  return list.some((b) => b && now < (b.until || 0) && Math.hypot((b.x ?? 0) - x, (b.z ?? 0) - z) <= 2.5);
}

function noteDescentColumnBlocked(mem, x, z, now = Date.now()) {
  if (!mem) return;
  const keep = (Array.isArray(mem._descentColumnBlocks) ? mem._descentColumnBlocks : []).filter((b) => b && now < (b.until || 0) && Math.hypot((b.x ?? 0) - x, (b.z ?? 0) - z) > 2.5);
  keep.push({ x: Math.floor(x), z: Math.floor(z), until: now + DESCENT_COLUMN_BLOCK_MS });
  mem._descentColumnBlocks = keep.slice(-12);
}

function committedDescentFlatExceeded(bot, mem, d, log) {
  const q = bot?.entity?.position;
  if (!q || !d) return false;
  const now = Date.now();
  const cy = Math.floor(q.y);
  if (!Number.isFinite(d.lowY)) {
    d.lowY = cy;
    return false;
  }
  if (cy < d.lowY) {
    d.lowY = cy;
    d.flatN = 0;
    d.flatSince = 0;
    return false;
  }
  d.flatN = (d.flatN || 0) + 1;
  if (!d.flatSince) d.flatSince = now;
  if ((d.flatN || 0) < COMMITTED_DESCENT_FLAT_LIMIT && now - d.flatSince < COMMITTED_DESCENT_FLAT_MS) return false;
  const bx = Number.isFinite(d.x) ? d.x : Math.floor(q.x);
  const bz = Number.isFinite(d.z) ? d.z : Math.floor(q.z);
  noteDescentColumnBlocked(mem, bx, bz, now);
  mem._committedDescent = null;
  const lock = mem._descentLock;
  if (lock && (!Number.isFinite(lock.x) || !Number.isFinite(lock.z) || Math.hypot(lock.x - bx, lock.z - bz) <= 4)) {
    mem._descentLock = null;
    mem._lockHolds = 0;
  }
  mem._oscRing = [];
  log?.(`[nether] descent column blocked @${bx},${bz} y=${cy} — no drop in ${d.flatN} flat holds`);
  return true;
}

// iter52: the committed descent — the mirror of the committed rise. A
// beamdead at height means the pillar top is spent; the only productive
// continuation is DOWN the bot's own column to the walkable delta floor
// (y<=50), then the floor-level traverse toward the best runtime-scanned support
// band. Same dig-down bites as iter43b (drop probe <=3, never hot), same
// exclusive time-boxed ownership as committedVerticalRise — while it is
// armed no rise leg preempts the downward commitment.
async function committedDescentStep(bot, mcData, mem, log, deadline) {
  const d = mem._committedDescent;
  const p = bot.entity?.position;
  if (!d || !p) {
    mem._committedDescent = null;
    return null;
  }
  const y = Math.floor(p.y);
  // A low-pillar descent is armed under y=56 on purpose. The y<=50 handoff
  // would clear it on the first tick and the bot would never reach the floor.
  const pillarStop = d.fromPillar && Number.isFinite(d.stopY) ? d.stopY : null;
  if (pillarStop == null && y <= 50) {
    mem._committedDescent = null;
    // Hand off to the floor-level traverse: rot=1/fails=1 pre-trips the
    // blind rotation so runtime-scan steering engages immediately —
    // the whole point of the descent is reaching a scan-proven support column.
    // A rise-nop descent already knows the dome is dead: aim at a fullRoof
    // column now, so the next step does not break out back up the same cap.
    const scan = d.fromRiseNop ? runtimeColumnScan(bot, mem) : null;
    mem._floorTraverse = { x0: p.x, z0: p.z };
    mem._relocate = {
      x0: p.x,
      z0: p.z,
      until: Date.now() + 360000,
      dir: null,
      fails: 1,
      rot: 1,
      escapeFrom: d.fromRiseNop ? [{ x: d.x, z: d.z }] : [],
      target: scan?.best ? { x: scan.best.x, z: scan.best.z } : null,
      _fullRoof: !!(scan?.best && scan.best.fullRoof),
    };
    if (scan?.best) {
      mem._relocate._scanLogged = true;
      log?.(`[nether] runtime-scan target ${scan.best.x},${scan.best.z} solid=${scan.best.solid} run=${scan.best.run} maxRunEnd=${scan.best.maxRunEnd} full=${scan.best.fullRoof ? 1 : 0} floor=${scan.best.floor} d=${scan.best.d | 0}`);
    } else if (scan && !scan.best && scan.explore) commitBeam(mem, scan.explore.axis, scan.explore.sign);
    mem._oscRing = [];
    return travelDone(log, `fortress descent-done y=${y}`);
  }
  if (Date.now() > d.until) {
    mem._committedDescent = null;
    return null;
  }
  let bites = 0;
  if (d.fromPillar) {
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
  }
  while (bites < 3 && Date.now() < deadline - 3500) {
    const q0 = bot.entity?.position;
    if (!q0) break;
    const qy = Math.floor(q0.y);
    if (pillarStop != null) {
      if (qy <= pillarStop) break;
    } else if (qy <= 50) break;
    let cx = Math.floor(q0.x);
    let cz = Math.floor(q0.z);
    const cy = qy - 1;
    // Hitbox on the west lip of the column: the floor cell is air and the
    // solid the bot is standing on is the neighbor recorded at arm time.
    if (d.fromPillar && Number.isFinite(d.x) && !standableFloor(blockAt(bot, cx, cy, cz))) {
      cx = d.x;
      cz = d.z;
    }
    const b = blockAt(bot, cx, cy, cz);
    if (!b || hotKind(b)) break;
    let openBelow = 0;
    let hotBelow = false;
    for (let py = cy - 1; py >= cy - 6; py--) {
      const pb = blockAt(bot, cx, py, cz);
      if (hotKind(pb)) {
        hotBelow = true;
        break;
      }
      if (!pb || isAir(pb) || pb.boundingBox !== "block") openBelow++;
      else break;
    }
    if (hotBelow || openBelow + 1 > 3) break;
    if (!isAir(b) && b.boundingBox === "block" && diggable(b)) {
      if (!(await digSolid(bot, mcData, cx, cy, cz, deadline - 1200).catch(() => false))) break;
      bites++;
      await sleep(250);
      continue;
    }
    // open below the feet — just step down into the shaft when the probe
    // passed: a controlled drop of <=3 lands on the proven floor.
    if (isAir(b) && openBelow >= 1) {
      const np = bot.entity?.position;
      if (np) break; // gravity owns the fall — next invocation re-reads
    }
    break;
  }
  if (bites > 0) {
    halt(bot);
    const q1 = bot.entity?.position;
    return travelDone(log, `fortress descent dig y=${Math.floor(q1?.y ?? y)}`);
  }
  const recenterOpenShaft = async () => {
    const q0 = bot.entity?.position;
    if (!q0) return false;
    const x = Math.floor(q0.x);
    const y0 = Math.floor(q0.y);
    const z = Math.floor(q0.z);
    const feet = blockAt(bot, x, y0, z);
    const below = blockAt(bot, x, y0 - 1, z);
    if (!isAir(feet) || !standableFloor(below) || hotKind(below)) return false;
    const cx = x + 0.5;
    const cz = z + 0.5;
    if (Math.hypot(q0.x - cx, q0.z - cz) < 0.18) return false;
    let ok = false;
    for (let pulse = 0; pulse < 2 && !ok && Date.now() < deadline - 700; pulse++) {
      try {
        if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(cx, y0 + 0.5, cz), true);
        bot.setControlState("sneak", false);
        bot.setControlState("forward", true);
      } catch {
        break;
      }
      const pushEnd = Date.now() + 260;
      while (Date.now() < pushEnd) {
        await sleep(40);
        const qp = bot.entity?.position;
        if (!qp) break;
        if (Math.floor(qp.y) < y0 || Math.hypot(qp.x - cx, qp.z - cz) < 0.24) {
          ok = true;
          break;
        }
      }
      try {
        bot.setControlState("forward", false);
        bot.setControlState("sneak", true);
      } catch {
        /* controls gone */
      }
    }
    return ok;
  };
  if (await recenterOpenShaft()) {
    halt(bot);
    const q1 = bot.entity?.position;
    if (committedDescentFlatExceeded(bot, mem, d, log)) return travelDone(log, `fortress descent blocked y=${Math.floor(q1?.y ?? y)}`);
    return travelDone(log, `fortress descent center y=${Math.floor(q1?.y ?? y)}`);
  }
  const sideStepDown = async () => {
    const q0 = bot.entity?.position;
    if (!q0) return false;
    const x = Math.floor(q0.x);
    const y0 = Math.floor(q0.y);
    const z = Math.floor(q0.z);
    const candidates = [];
    for (const [dx, dz] of [[0, -1], [-1, 0], [1, 0], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      for (const drop of [0, 1, 2, 3]) {
        const tx = x + dx;
        const ty = y0 - drop;
        const tz = z + dz;
        if (portalBanned(mem, tx, tz, q0)) continue;
        const floor = blockAt(bot, tx, ty - 1, tz);
        const feet = blockAt(bot, tx, ty, tz);
        const head = blockAt(bot, tx, ty + 1, tz);
        if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
        let clearable = true;
        for (const b of [feet, head]) {
          if (b && !isAir(b) && (b.boundingBox !== "block" || !diggable(b))) clearable = false;
        }
        if (!clearable) continue;
        candidates.push({ tx, ty, tz, drop, dz, cardinal: dx === 0 || dz === 0 ? 1 : 0 });
      }
    }
    const dirScore = (c) => (c.dz < 0 ? 4 : 0) + c.cardinal;
    // drop=0 is the edge-drift recovery lane: it recenters onto a supported
    // neighbor (often the self-built pillar the overshoot just left) before
    // the next downward bite. Real downward candidates still lead.
    const dropRank = (drop) => (drop === 0 ? 4 : drop);
    candidates.sort((a, b) => dropRank(a.drop) - dropRank(b.drop) || dirScore(b) - dirScore(a));
    let chosen = null;
    for (const c of candidates) {
      if (Date.now() > deadline - 2500) break;
      let blocked = false;
      let needsDig = false;
      for (const dy of [0, 1]) {
        const b = blockAt(bot, c.tx, c.ty + dy, c.tz);
        if (hotKind(b)) {
          blocked = true;
          break;
        }
        if (b && !isAir(b) && b.boundingBox === "block") needsDig = true;
      }
      if (blocked || (needsDig && lavaNearTunnel(bot, c.tx, c.ty, c.tz))) continue;
      for (const dy of [0, 1]) {
        const b = blockAt(bot, c.tx, c.ty + dy, c.tz);
        if (b && !isAir(b) && b.boundingBox === "block") {
          if (!(await digSolid(bot, mcData, c.tx, c.ty + dy, c.tz, deadline - 1000).catch(() => false))) {
            blocked = true;
            break;
          }
        }
      }
      if (!blocked) {
        chosen = c;
        break;
      }
    }
    if (!chosen) return false;
    let arrived = false;
    let entered = false;
    for (let pulse = 0; pulse < 3 && !entered && Date.now() < deadline - 900; pulse++) {
      try {
        if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(chosen.tx + 0.5, chosen.ty + 0.5, chosen.tz + 0.5), true);
        bot.setControlState("sneak", false);
        bot.setControlState("forward", true);
      } catch {
        break;
      }
      const pushEnd = Date.now() + 320;
      while (Date.now() < pushEnd) {
        await sleep(40);
        const qp = bot.entity?.position;
        if (!qp) break;
        if (Math.floor(qp.x) === chosen.tx && Math.floor(qp.z) === chosen.tz) {
          entered = true;
          break;
        }
      }
      try {
        bot.setControlState("forward", false);
        bot.setControlState("sneak", true);
      } catch {
        /* controls gone */
      }
      await sleep(120);
    }
    if (entered) {
      for (let settle = 0; settle < 7 && Date.now() < deadline - 500; settle++) {
        await sleep(160);
        const q = bot.entity?.position;
        if (!q) break;
        if (Math.floor(q.x) === chosen.tx && Math.floor(q.z) === chosen.tz && Math.abs(q.y - chosen.ty) < 1.2) {
          arrived = true;
          break;
        }
        if (q.y < chosen.ty - 1.6) break;
      }
    }
    try {
      bot.setControlState("forward", false);
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
    return arrived;
  };
  if (await sideStepDown()) {
    halt(bot);
    const q1 = bot.entity?.position;
    if (
      d.fromPillar &&
      q1 &&
      (Math.floor(q1.x) !== d.x || Math.floor(q1.z) !== d.z || Math.floor(q1.y) <= (d.stopY ?? y))
    ) {
      if (d.fromDeadlock) finishLedgeExit(bot, mem, log, d.banX ?? d.x, d.banZ ?? d.z);
      else mem._committedDescent = null;
    }
    return travelDone(log, `fortress descent step y=${Math.floor(q1?.y ?? y)}`);
  }
  const trail = Array.isArray(mem._safeTrail) ? mem._safeTrail : [];
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  for (let i = trail.length - 1; i >= 0 && Date.now() < deadline - 2500; i--) {
    const c = trail[i];
    const q0 = bot.entity?.position;
    if (!c || !q0) continue;
    if (Math.hypot(c.x + 0.5 - q0.x, c.z + 0.5 - q0.z) < 0.75) continue;
    const drop = Math.floor(q0.y) - c.y;
    if (drop < 1 || drop > 3) continue;
    if (portalBanned(mem, c.x, c.z, q0) || cellHazard(bot, c.x, c.y, c.z)) continue;
    let blocked = false;
    for (const dy of [0, 1]) {
      const b = blockAt(bot, c.x, c.y + dy, c.z);
      if (b && !isAir(b) && b.boundingBox === "block") {
        if (!(await digSolid(bot, mcData, c.x, c.y + dy, c.z, deadline - 1000).catch(() => false))) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked || !standableFloor(blockAt(bot, c.x, c.y - 1, c.z))) continue;
    await safeGoto(bot, mcData, c.x + 0.5, c.y, c.z + 0.5, 0.7, Math.min(deadline - 800, Date.now() + 2200)).catch(() => false);
    const q1 = bot.entity?.position;
    if (q1 && Math.hypot(q1.x - c.x - 0.5, q1.z - c.z - 0.5) < 1.2 && Math.floor(q1.y) <= Math.floor(q0.y)) {
      halt(bot);
      return travelDone(log, `fortress descent trail y=${Math.floor(q1.y)}`);
    }
    break;
  }
  halt(bot);
  // Rise-nop armed this descent. Two holds mean the shaft below is a
  // fall (lava cave, openBelow>3) — stop biting and relocate to another
  // scanned column instead of holding the stub.
  if (d.fromDeadlock && y <= (d.stopY ?? y)) {
    d._holds = (d._holds || 0) + 1;
    if (d._holds >= 2) {
      finishLedgeExit(bot, mem, log, d.banX ?? d.x, d.banZ ?? d.z);
      return travelDone(log, `fortress ledge-exit y=${y}`);
    }
  }
  if (d.fromRiseNop) {
    d._holds = (d._holds || 0) + 1;
    if (d._holds >= 2) {
      mem._committedDescent = null;
      const scan = runtimeColumnScan(bot, mem);
      const q = bot.entity?.position || p;
      mem._relocate = {
        x0: q.x,
        z0: q.z,
        until: Date.now() + 360000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [{ x: Math.floor(q.x), z: Math.floor(q.z) }],
        target: scan.best ? { x: scan.best.x, z: scan.best.z } : null,
        _fullRoof: !!(scan.best && scan.best.fullRoof),
        explore: !scan.best,
      };
      if (!scan.best && scan.explore) commitBeam(mem, scan.explore.axis, scan.explore.sign);
      mem._oscRing = [];
      log?.(`[nether] rise-nop @${Math.floor(q.x)},${Math.floor(q.z)} y=${y} — descent blocked, relocate`);
      return travelDone(log, `fortress rise abort relocate y=${y}`);
    }
  }
  if (committedDescentFlatExceeded(bot, mem, d, log)) return travelDone(log, `fortress descent blocked y=${y}`);
  return travelDone(log, `fortress descent hold y=${y}`);
}

// A fullRoof climb stays inside a few blocks of the committed wall.
// Radius is measured from the original commit, so a 1-block rebind cannot
// walk the leash across the delta.
const FULLROOF_LEASH_R = 3;
const FULLROOF_PROGRESS_MS = 35000;
const FULLROOF_ENTER_TRIES = 4;

function climbLeftNether(bot) {
  if (!bot?.entity) return true;
  if ((bot.health ?? 20) <= 0) return true;
  return !/the_nether/i.test(String(bot?.game?.dimension || ""));
}

function clearClimbMemory(mem) {
  if (!mem) return;
  mem._scanClimbTrial = null;
  mem._committedRise = null;
}

function armClimbLeave(bot, mem) {
  if (!bot || bot._climbLeaveOn || typeof bot.on !== "function") return;
  bot._climbLeaveOn = true;
  const drop = () => clearClimbMemory(mem);
  try {
    bot.on("death", drop);
    bot.on("respawn", drop);
  } catch {
    /* events optional */
  }
}

function cellHitsBot(bot, x, y, z) {
  const p = bot?.entity?.position;
  if (!p) return false;
  const minX = p.x - 0.31;
  const maxX = p.x + 0.31;
  const minY = p.y;
  const maxY = p.y + 1.8;
  const minZ = p.z - 0.31;
  const maxZ = p.z + 0.31;
  return maxX > x && minX < x + 1 && maxY > y && minY < y + 1 && maxZ > z && minZ < z + 1;
}

function magmaCubesNear(bot, radius = 7) {
  const self = bot?.entity?.position;
  if (!self) return [];
  const out = [];
  for (const e of Object.values(bot.entities || {})) {
    if (entName(e) !== "magma_cube" || e.isValid === false || !e.position) continue;
    if (Math.abs(e.position.y - self.y) > 4) continue;
    const d = e.position.distanceTo(self);
    if (d <= radius) out.push({ e, d });
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

// Near cube, a split pair, or hp<=16. Sized cubes share the magma_cube name;
// the pair and the hp gate are what a parent death leaves in the shaft.
function climbMagmaInterrupt(bot) {
  const near = magmaCubesNear(bot, 7);
  if (!near.length) return null;
  const hp = bot.health ?? 20;
  if (near.length >= 2) return near[0].e;
  if (hp <= 16 && near[0].d <= 6) return near[0].e;
  if (near[0].d <= 4.2) return near[0].e;
  return null;
}

async function raceClimbWatch(bot, promise) {
  const done = Promise.resolve(promise).then(
    (v) => ({ v }),
    () => ({ v: { ok: false } })
  );
  let result = null;
  while (!result) {
    const tick = await Promise.race([done.then((r) => ({ result: r })), sleep(200).then(() => null)]);
    if (tick?.result) {
      result = tick.result;
      break;
    }
    if (climbLeftNether(bot) || climbMagmaInterrupt(bot)) {
      try {
        bot.stopDigging?.();
      } catch {
        /* no dig */
      }
      halt(bot);
      return { ok: false, aborted: true };
    }
  }
  return result.v;
}

async function raiseShieldAt(bot, target) {
  if (!target?.position || !bot?.entity?.position) return false;
  try {
    const aim = typeof target.position.offset === "function"
      ? target.position.offset(0, 0.6, 0)
      : new Vec3(target.position.x, target.position.y + 0.6, target.position.z);
    if (typeof bot.lookAt === "function") await bot.lookAt(aim, true);
  } catch {
    /* facing is best-effort */
  }
  try {
    let off = null;
    try {
      off = bot.inventory?.slots?.[45];
    } catch {
      off = null;
    }
    if (off?.name !== "shield") {
      const s = invItems(bot).find((i) => i?.name === "shield");
      if (s && typeof bot.equip === "function") await bot.equip(s, "off-hand").catch(() => {});
    }
    const offReady = bot.inventory?.slots?.[45]?.name === "shield";
    if ((offReady || bot.heldItem?.name === "shield") && typeof bot.activateItem === "function") {
      bot.activateItem(!!offReady);
      return true;
    }
  } catch {
    /* shield optional */
  }
  return false;
}

function fullRoofAnchor(mem) {
  const rise = mem?._committedRise;
  if (rise?.fullRoof && Number.isFinite(rise.x) && Number.isFinite(rise.z)) return rise;
  const trial = mem?._scanClimbTrial;
  if (trial?.fullRoof && Number.isFinite(trial.x) && Number.isFinite(trial.z)) return trial;
  return null;
}

function roofLeashOrigin(mem) {
  const origin = mem?._scanClimbTrial?.origin;
  if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.z)) return origin;
  const anchor = fullRoofAnchor(mem);
  return anchor ? { x: anchor.x, z: anchor.z } : null;
}

function roofMassCell(bot, x, feetY, z, origin) {
  if (!origin || !Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Math.max(Math.abs(x - origin.x), Math.abs(z - origin.z)) > FULLROOF_LEASH_R) return false;
  if (climbShellHot(bot, x, feetY, z)) return false;
  const col = roofJoinColumn(bot, x, feetY, z);
  return !!(col && col.maxRunEnd >= 104);
}

function feetInsideRoofMass(bot, mem) {
  const origin = roofLeashOrigin(mem);
  const p = bot?.entity?.position;
  if (!origin || !p) return false;
  return roofMassCell(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), origin);
}

// The shaft is the committed cell or an enclosed mass cell. A lip that
// merely scans as end>=104 is not the shaft — poling it is the hold.
function gapSkirtClean(bot, x, y, z) {
  if (climbMagmaInterrupt(bot) || magmaCubeThreat(bot)) return false;
  const p = bot?.entity?.position;
  if (p) {
    for (const e of Object.values(bot.entities || {})) {
      if (!e || e === bot.entity || e.isValid === false || !e.position) continue;
      if (!/ghast/i.test(entName(e))) continue;
      if (dist3(e.position, p) < 52) return false;
    }
  }
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (const dy of [-1, 0, 1]) {
        if (hotKind(blockAt(bot, x + dx, y + dy, z + dz))) return false;
      }
    }
  }
  return true;
}

// iter95: cold, ghast/cube-free cell whose body still resumes overhead — the
// continuation test the enter loop, feetOnRoofShaft and the climbed re-anchor
// all share. A 1x1 dug shaft drops the cell below roofJoinColumn's 8-sample
// run, so this is how a genuinely climbing column keeps reading as the shaft.
function roofClimbContinuation(bot, x, y, z) {
  if (!gapSkirtClean(bot, x, y, z)) return false;
  const diggableSolid = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && diggable(b) && !hotKind(b));
  if (diggableSolid(blockAt(bot, x, y + 1, z)) || diggableSolid(blockAt(bot, x, y + 2, z))) return true;
  if (!standableFloor(blockAt(bot, x, y - 1, z))) return false;
  for (let dy = 1; dy <= 16; dy++) {
    if (diggableSolid(blockAt(bot, x, y + dy, z))) return true;
  }
  return false;
}

// iter97 run 116: the pole cannot advance this cell at all — the first solid
// in the dig band (y+1..y+3) is non-diggable (fortress brick / bedrock), hot,
// or has lava cardinally adjacent so digSolid refuses. This is the exact
// freeze that held committedVerticalRise at (-11,93,-91) for 35s. Only an
// advance-blocking cell returns true, so a valid netherrack column is never
// cut short.
function poleDigBlocked(bot, x, y, z) {
  for (let dy = 1; dy <= 3; dy++) {
    const b = blockAt(bot, x, y + dy, z);
    if (!b) return true; // missing chunk overhead — nothing to dig through
    if (isAir(b)) continue;
    if (hotKind(b) || !diggable(b)) return true;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (hotKind(blockAt(bot, x + ox, y + dy, z + oz)) === "lava") return true;
    }
  }
  return false;
}

function feetOnRoofShaft(bot, mem) {
  const origin = roofLeashOrigin(mem);
  const p = bot?.entity?.position;
  if (!origin || !p) return false;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  if (!roofMassCell(bot, x, y, z, origin)) return false;
  if (x === origin.x && z === origin.z) return true;
  if (jumpEnclosedSafe(bot, x, y, z)) return true;
  // iter94 run 113: the dug corridor under a solid end>=104 mass is not
  // enclosed, so the entry loop retired the column at y=41..53. A ceiling
  // of that mass is the shaft. An open gap counts only when the 3x3 is
  // cold and the body of the column resumes overhead.
  return roofClimbContinuation(bot, x, y, z);
}

function neighborRoofFace(bot, origin, feetY, tried) {
  let best = null;
  for (let dx = -FULLROOF_LEASH_R; dx <= FULLROOF_LEASH_R; dx++) {
    for (let dz = -FULLROOF_LEASH_R; dz <= FULLROOF_LEASH_R; dz++) {
      if (!dx && !dz) continue;
      const x = origin.x + dx;
      const z = origin.z + dz;
      if (tried.includes(`${x},${z}`)) continue;
      const col = roofJoinColumn(bot, x, feetY, z);
      if (!col || col.maxRunEnd < 104) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dz));
      if (!best || d < best.d) best = { x, z, d };
    }
  }
  return best;
}

function noteFullRoofEnterFail(bot, mem, log, yNow) {
  const trial = mem?._scanClimbTrial;
  if (climbLeftNether(bot) || !trial?.fullRoof) {
    if (climbLeftNether(bot)) clearClimbMemory(mem);
    return null;
  }
  trial.enterMiss = (trial.enterMiss || 0) + 1;
  if (trial.enterMiss < FULLROOF_ENTER_TRIES) {
    return travelDone(log, `fortress fullRoof-enter hold y=${yNow}`);
  }
  const origin = roofLeashOrigin(mem) || { x: trial.x, z: trial.z };
  const faces = Array.isArray(trial._faces) ? trial._faces : (trial._faces = []);
  const key = `${origin.x},${origin.z}`;
  if (!faces.includes(key)) faces.push(key);
  if (!trial._faceFlip) {
    const alt = neighborRoofFace(bot, origin, Math.floor(bot.entity?.position?.y ?? yNow), faces);
    if (alt) {
      trial._faceFlip = true;
      trial.enterMiss = 0;
      trial.inside = false;
      trial.origin = { x: alt.x, z: alt.z };
      trial.x = alt.x;
      trial.z = alt.z;
      if (mem._committedRise) {
        mem._committedRise.x = alt.x;
        mem._committedRise.z = alt.z;
        mem._committedRise.until = Date.now() + 120000;
      }
      return travelDone(log, `fortress fullRoof-enter face ${alt.x},${alt.z} y=${yNow}`);
    }
  }
  return travelDone(log, retireScanClimb(mem, trial.x, trial.z, yNow, "enter-miss"));
}

async function isolateMagmaBurst(bot, mcData, mem, log, deadline) {
  if (climbLeftNether(bot)) {
    clearClimbMemory(mem);
    return null;
  }
  const cube = climbMagmaInterrupt(bot) || magmaCubeThreat(bot);
  if (!cube?.position || !bot.entity?.position) return null;
  halt(bot);
  try {
    bot.setControlState("sneak", true);
    bot.setControlState("jump", false);
    bot.setControlState("forward", false);
    bot.setControlState("sprint", false);
  } catch {
    /* controls gone */
  }
  await raiseShieldAt(bot, cube);
  const near = magmaCubesNear(bot, 7);
  const hp = bot.health ?? 20;
  const tight = near.length >= 2 || hp <= 16 || (near[0] && near[0].d <= 2.6);
  const p = bot.entity.position;
  const bx = Math.floor(p.x);
  const by = Math.floor(p.y);
  const bz = Math.floor(p.z);
  let walled = 0;
  if (Date.now() < deadline - 800) {
    const tdx = cube.position.x - p.x;
    const tdz = cube.position.z - p.z;
    const prim = Math.abs(tdx) >= Math.abs(tdz) ? [Math.sign(tdx) || 1, 0] : [0, Math.sign(tdz) || 1];
    const dirs = [prim, [-prim[0], -prim[1]], [prim[1], prim[0]], [-prim[1], -prim[0]]];
    const seen = new Set();
    for (const [wx, wz] of dirs) {
      if ((!wx && !wz) || walled >= 1) break;
      const k = `${wx},${wz}`;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const dy of [0, 1]) {
        const cx = bx + wx;
        const cy = by + dy;
        const cz = bz + wz;
        if (cellHitsBot(bot, cx, cy, cz) || hotKind(blockAt(bot, cx, cy, cz))) continue;
        const cur = blockAt(bot, cx, cy, cz);
        if (cur && !isAir(cur) && cur.boundingBox === "block") {
          walled += 1;
          continue;
        }
        const item = pickBridgeItem(bot, true) || coverItem(bot);
        if (!item) break;
        if (await placeIntoCell(bot, item, cx, cy, cz).catch(() => false)) walled += 1;
      }
    }
  }
  let rose = 0;
  if (walled < 1 && tight && Date.now() < deadline - 1200) {
    for (let step = 0; step < 2 && Date.now() < deadline - 800; step++) {
      if (climbLeftNether(bot)) {
        clearClimbMemory(mem);
        return null;
      }
      const q = bot.entity?.position;
      if (!q) break;
      const x = Math.floor(q.x);
      const y = Math.floor(q.y);
      const z = Math.floor(q.z);
      const head = blockAt(bot, x, y + 2, z);
      const above = blockAt(bot, x, y + 3, z);
      if (hotKind(head) || hotKind(above)) break;
      if ((head && !isAir(head) && head.boundingBox === "block") || (above && !isAir(above) && above.boundingBox === "block")) break;
      let sideHot = false;
      for (const [lx, lz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (hotKind(blockAt(bot, x + lx, y + 1, z + lz)) || hotKind(blockAt(bot, x + lx, y + 2, z + lz))) sideHot = true;
      }
      if (sideHot) break;
      try {
        bot.setControlState("jump", true);
      } catch {
        /* grounded */
      }
      const t0 = Date.now();
      while (Date.now() - t0 < 700 && (bot.entity?.position?.y ?? y) - y < 1.12) {
        if (climbLeftNether(bot)) break;
        await sleep(40);
      }
      try {
        bot.setControlState("jump", false);
      } catch {
        /* grounded */
      }
      if (climbLeftNether(bot)) {
        clearClimbMemory(mem);
        return null;
      }
      const ny = bot.entity?.position?.y ?? y;
      if (ny - y < 1.12 || cellHitsBot(bot, x, y, z)) break;
      const item = pickBridgeItem(bot, true) || coverItem(bot);
      if (item && !cellHitsBot(bot, x, y, z)) await placeIntoCell(bot, item, x, y, z).catch(() => false);
      if ((bot.entity?.position?.y ?? 0) >= y + 0.8) rose += 1;
      else break;
    }
  }
  if ((bot.health ?? 20) <= 16 && (bot.food ?? 20) < 20 && Date.now() < deadline - 600) {
    await eatCookedPorkchop(bot).catch(() => false);
  }
  const still = climbMagmaInterrupt(bot) || cube;
  if (still) await raiseShieldAt(bot, still);
  halt(bot);
  try {
    bot.setControlState("sneak", true);
  } catch {
    /* controls gone */
  }
  const how = walled > 0 ? "wall" : rose > 0 ? "up" : "hold";
  return travelDone(log, `nether magma-isolate ${how} y=${Math.floor(bot.entity?.position?.y ?? by)}`);
}

function retireScanClimb(mem, x, z, y, reason = "unknown") {
  noteScanClimbFail(mem, x, z);
  noteTrapZone(mem, x, z);
  // iter95 run 114: releasing a blind fullRoof column on the protected upper
  // crust must not hand the next step to horizon/relocate that cashes the
  // altitude back down (96->82). iter97 run 116: a retire at y=80 next to live
  // end=115 walls island-cycled down to y=50 — the "do not cash altitude" lane
  // starts at 72 now (was 88) so the roof highway finishes the climb instead.
  // A pinned fortress site or a live descent lock keeps the existing hand-off.
  if (Number.isFinite(y) && y >= 72 && !mem?._descentLock && !(mem._fortressSite && Number.isFinite(mem._fortressSite.x))) {
    mem._roofMode = true;
    mem._relocate = null;
    mem._roofMiss = 0;
    mem._roofAnchor = null;
    mem._voidMiss = 0;
    mem._hemmed = 0;
    mem._roofNeedCourse = true;
  }
  mem._scanClimbTrial = null;
  mem._committedRise = null;
  mem._scanLoopTrail = [];
  return `fortress scan-climb retire ${x},${z} y=${y} reason=${reason}`;
}

// One cardinal step toward the committed wall. A safe floor between the
// lip and the rock is walkable; the wall face itself is dug. digSolid
// keeps the lava jacket, and the same cliff vetoes as a relocate step
// refuse a lip. Returns "inside", "moved", or false.
async function enterFullRoofColumn(bot, mcData, mem, deadline) {
  const origin = roofLeashOrigin(mem);
  const p0 = bot.entity?.position;
  if (!origin || !p0) return false;
  if (climbLeftNether(bot)) return "left";
  if (climbMagmaInterrupt(bot)) return "threat";
  const tryStep = async (cx, cz, ty) => {
    const p = bot.entity?.position;
    if (!p) return false;
    if (climbLeftNether(bot) || climbMagmaInterrupt(bot)) return false;
    const sx = Math.sign(cx - Math.floor(p.x));
    const sz = Math.sign(cz - Math.floor(p.z));
    if (portalBanned(mem, cx, cz, p)) return false;
    if (exposedStepDownVeto(bot, p.y, cx, ty, cz, sx, sz)) return false;
    if (!standableFloor(blockAt(bot, cx, ty - 1, cz)) || hotKind(blockAt(bot, cx, ty - 1, cz))) return false;
    if (movementCliffEdge(bot, cx, ty, cz, { dx: sx, dz: sz }) && deepShaftColumn(bot, cx, ty, cz)) return false;
    if (lavaNearTunnel(bot, cx, ty, cz)) return false;
    for (const dy of [0, 1]) {
      const b = blockAt(bot, cx, ty + dy, cz);
      if (!b || isAir(b) || b.boundingBox !== "block") continue;
      if (!diggable(b) || hotKind(b)) return false;
      if (!(await digSolid(bot, mcData, cx, ty + dy, cz, deadline - 800).catch(() => false))) return false;
    }
    if (cellHazard(bot, cx, ty, cz) || hotKind(blockAt(bot, cx, ty, cz)) || hotKind(blockAt(bot, cx, ty + 1, cz))) return false;
    if (!standableFloor(blockAt(bot, cx, ty - 1, cz)) || hotKind(blockAt(bot, cx, ty - 1, cz))) return false;
    await safeGoto(bot, mcData, cx + 0.5, ty, cz + 0.5, 0.7, Math.min(deadline - 600, Date.now() + 2600)).catch(() => false);
    let q = bot.entity?.position;
    if (q && Math.floor(q.x) === cx && Math.floor(q.z) === cz) return true;
    // iter94 run 113: the pathfinder does not seat a just-dug 1x1 face, and
    // four of those misses retired an end=115 wall at the corridor y.
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
    const seated = await sneakStep(bot, cx, ty, cz, deadline).catch(() => false);
    try {
      bot.setControlState("sneak", false);
    } catch {
      /* controls gone */
    }
    q = bot.entity?.position;
    return !!seated && !!q && Math.floor(q.x) === cx && Math.floor(q.z) === cz;
  };
  const x = Math.floor(p0.x);
  const y = Math.floor(p0.y);
  const z = Math.floor(p0.z);
  if (feetOnRoofShaft(bot, mem)) return "inside";
  if (feetInsideRoofMass(bot, mem)) {
    // Open lip that still scans as the wall: step onto an enclosed
    // neighbor. If none exists, fall through and dig the cardinal face.
    // Returning "inside" here poled the lip and held for the whole knife.
    let best = null;
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const cx = x + sx;
      const cz = z + sz;
      if (Math.max(Math.abs(cx - origin.x), Math.abs(cz - origin.z)) > FULLROOF_LEASH_R) continue;
      if (!roofMassCell(bot, cx, y, cz, origin)) continue;
      if (!jumpEnclosedSafe(bot, cx, y, cz) && !(cx === origin.x && cz === origin.z)) continue;
      const dist = Math.max(Math.abs(cx - origin.x), Math.abs(cz - origin.z));
      if (!best || dist < best.dist) best = { cx, cz, dist };
    }
    if (best && (await tryStep(best.cx, best.cz, y))) return feetOnRoofShaft(bot, mem) ? "inside" : "moved";
  }
  const dx = Math.sign(origin.x - x);
  const dz = Math.sign(origin.z - z);
  const order = [];
  if (Math.abs(origin.x - x) >= Math.abs(origin.z - z)) {
    if (dx) order.push([dx, 0]);
    if (dz) order.push([0, dz]);
  } else {
    if (dz) order.push([0, dz]);
    if (dx) order.push([dx, 0]);
  }
  const here = Math.max(Math.abs(x - origin.x), Math.abs(z - origin.z));
  for (const [sx, sz] of order) {
    const cx = x + sx;
    const cz = z + sz;
    const next = Math.max(Math.abs(cx - origin.x), Math.abs(cz - origin.z));
    if (next > here || next > FULLROOF_LEASH_R + 1) continue;
    let ty = y;
    if (!standableFloor(blockAt(bot, cx, y - 1, cz)) && standableFloor(blockAt(bot, cx, y, cz))) ty = y + 1;
    if (ty > y + 1) continue;
    const below = blockAt(bot, cx, ty - 1, cz);
    const feetB = blockAt(bot, cx, ty, cz);
    const headB = blockAt(bot, cx, ty + 1, cz);
    const solidish = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && diggable(b) && !hotKind(b));
    const clearBody = (!feetB || isAir(feetB)) && (!headB || isAir(headB));
    const walkFloor = clearBody && standableFloor(below) && !hotKind(below);
    const mass = roofMassCell(bot, cx, ty, cz, origin);
    if (!mass && !solidish(feetB) && !solidish(headB) && !walkFloor) continue;
    let stepped = await tryStep(cx, cz, ty);
    // The same cardinal, one block up: the floor of the shaft is the face
    // we are standing against. One attempt, not a second miss.
    if (!stepped && ty === y) {
      const upFloor = blockAt(bot, cx, y, cz);
      const upFeet = blockAt(bot, cx, y + 1, cz);
      const upHead = blockAt(bot, cx, y + 2, cz);
      const upSolid = solidish(upFeet) || solidish(upHead);
      const upWalk = standableFloor(upFloor) && !hotKind(upFloor) && !hotKind(upFeet) && !hotKind(upHead);
      if ((upSolid || upWalk || roofMassCell(bot, cx, y + 1, cz, origin)) && !hotKind(upFloor)) {
        stepped = await tryStep(cx, cz, y + 1);
      }
    }
    if (!stepped) continue;
    if (climbMagmaInterrupt(bot)) return "threat";
    if (climbLeftNether(bot)) return "left";
    return feetOnRoofShaft(bot, mem) ? "inside" : "moved";
  }
  return false;
}

// Side tread only when the cell overhead is not itself the roof wall.
// Every candidate stays inside the original commit's radius and must
// still read as a cold fullRoof column. The beam axis is not a candidate.
async function roofLeashStair(bot, mcData, mem, deadline) {
  const origin = roofLeashOrigin(mem);
  const p0 = bot.entity?.position;
  if (!origin || !p0) return 0;
  let made = 0;
  for (let n = 0; n < 2 && Date.now() < deadline - 1500; n++) {
    const p = bot.entity?.position;
    if (!p) break;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    let best = null;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const cx = x + dx;
      const cz = z + dz;
      const ty = y + 1;
      if (Math.max(Math.abs(cx - origin.x), Math.abs(cz - origin.z)) > FULLROOF_LEASH_R) continue;
      if (!roofMassCell(bot, cx, ty, cz, origin)) continue;
      if (portalBanned(mem, cx, cz, p)) continue;
      if (exposedStepDownVeto(bot, p.y, cx, ty, cz, dx, dz)) continue;
      if (movementCliffEdge(bot, cx, ty, cz, { dx, dz }) && deepShaftColumn(bot, cx, ty, cz)) continue;
      if (lavaNearTunnel(bot, cx, ty, cz)) continue;
      const dist = Math.max(Math.abs(cx - origin.x), Math.abs(cz - origin.z));
      if (!best || dist < best.dist) best = { cx, cz, ty, dx, dz, dist };
    }
    if (!best) break;
    let blocked = false;
    for (const dy of [0, 1]) {
      const b = blockAt(bot, best.cx, best.ty + dy, best.cz);
      if (!b || isAir(b) || b.boundingBox !== "block") continue;
      if (!diggable(b) || hotKind(b)) {
        blocked = true;
        break;
      }
      if (!(await digSolid(bot, mcData, best.cx, best.ty + dy, best.cz, deadline - 800).catch(() => false))) {
        blocked = true;
        break;
      }
    }
    if (blocked) break;
    if (cellHazard(bot, best.cx, best.ty, best.cz) || hotKind(blockAt(bot, best.cx, best.ty, best.cz))) break;
    if (!standableFloor(blockAt(bot, best.cx, best.ty - 1, best.cz)) || hotKind(blockAt(bot, best.cx, best.ty - 1, best.cz))) break;
    await safeGoto(bot, mcData, best.cx + 0.5, best.ty, best.cz + 0.5, 0.8, Math.min(deadline - 600, Date.now() + 2600)).catch(() => false);
    const q = bot.entity?.position;
    if (!q || Math.floor(q.x) !== best.cx || Math.floor(q.z) !== best.cz || Math.floor(q.y) < y + 1) break;
    made += 1;
  }
  return made;
}

// iter46: the committed vertical rise — pole the open void, dig the rock
// cap, one column, no horizontal second-guessing. poleUp already carries
// every physical guard (lips, rails, enclosure scan, center-lock, shaft
// lava probe, ghast shield); committed mode only relaxes the MEMORY
// gates that were tuned for a different terrain: the 48-block lip admit
// and the slip ban. Auto-stock mines the pillar shoulders when the bag
// runs dry. The mode is time-boxed; expiry hands the column back to the
// oscillation invariant. A fullRoof trial is the exception: it is cut
// only after the feet are inside the wall and bestY has not risen for
// 35s, and the commitment refreshes on each real +y.
async function committedVerticalRise(bot, mcData, state, log, deadline) {
  const mem = memOf(state);
  // The dig/goto under a fullRoof entry can run for seconds. The watch
  // aborts that await when a cube closes in or the bot leaves the nether,
  // so the step cannot finish as an overworld hold after a respawn.
  bot._climbMagmaWatch = true;
  try {
  const p = bot.entity?.position;
  if (!p) return null;
  if (climbLeftNether(bot)) {
    clearClimbMemory(mem);
    return null;
  }
  const y = Math.floor(p.y);
  const fortressAnchor = fortressMemoryAnchor(mem, p, FORTRESS_MEMORY_NEAR_H);
  const workCapY = fortressAnchor ? Math.floor(fortressAnchor.y) + FORTRESS_WORK_HIGH : null;
  if (workCapY != null && y >= workCapY) {
    mem._committedRise = null;
    mem._scanClimbTrial = null;
    mem._climbStuck = null;
    return null;
  }
  // A split pair, a cube in contact, or hp<=16 owns the step before the
  // pole. Staying in the enter hold is how the pocket landed five hits.
  if (y < 112 && climbMagmaInterrupt(bot)) {
    return await isolateMagmaBurst(bot, mcData, mem, log, deadline);
  }
  if (y >= 112) {
    mem._committedRise = null; // the cap dig is the roof legs' own job
    mem._scanClimbTrial = null;
    return null;
  }
  if (firmStock(bot) < 16) {
    const got = await minePillarStock(bot, mcData, deadline).catch(() => 0);
    if (got > 0) return travelDone(log, `fortress committed-stock +${got} y=${y}`);
    if (firmStock(bot) < 4) {
      mem._committedRise = null; // no stock and nothing to mine — honest fail
      if (mem._scanClimbTrial?.fullRoof) mem._scanClimbTrial = null;
      return null;
    }
  }
  // iter51 run-73 (23,77,-17): the pillar masses that make a column
  // climbable are lava-pocket-infested at y=77-90. shaftHot guards the
  // dug column itself, but the pockets bleed in from the SIDES — the
  // rails, the shoulder digs and the lip treads all open faces into the
  // ring. Jacket scan before the step: lava/fire in the 8 horizontal
  // neighbors at feet or head level means the next pole cell opens into
  // a pocket — refuse the rise while it reads hot; 4 straight hot reads
  // retire the column honestly instead of dying inside it.
  {
    let hotRing = 0;
    const bx = Math.floor(p.x);
    const bz = Math.floor(p.z);
    for (const dyR of [0, 1]) {
      for (const [rx, rz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const rb = blockAt(bot, bx + rx, y + dyR, bz + rz);
        if (rb && /^(lava|flowing_lava|fire|soul_fire)$/.test(rb.name || "")) hotRing++;
      }
    }
    if (hotRing > 0) {
      mem._jacketHot = (mem._jacketHot || 0) + 1;
      if (mem._jacketHot >= 4) {
        mem._committedRise = null;
        mem._jacketHot = 0;
        // The trial is often unset (run 106's first retire was a roof rise).
        // Ban the column the bot is actually standing in, or the next
        // fullRoof-commit walks back into the same lava jacket.
        noteScanClimbFail(mem, bx, bz);
        if (mem._scanClimbTrial) noteScanClimbFail(mem, mem._scanClimbTrial.x, mem._scanClimbTrial.z);
        mem._scanClimbTrial = null;
        noteTrapZone(mem, bx, bz);
        return travelDone(log, `fortress jacket-retire y=${y}`);
      }
      return travelDone(log, `fortress jacket-hot y=${y}`);
    }
    mem._jacketHot = 0;
  }
  let anchor = fullRoofAnchor(mem);
  // Origin cell or an enclosed mass cell. A lip that only scans as the
  // wall is not the shaft — poling it starts the 35s knife off the column.
  let trialA = mem._scanClimbTrial;
  const ax = Math.floor(p.x);
  const az = Math.floor(p.z);
  // iter98 run 117: on the roof approach (72<=y<88) with no live fullRoof
  // anchor/trial, grab a reachable full column (within the adjacentRoofJoin
  // radius) before the weak stair/relocate path burns the altitude. adjac-
  // entRoofJoin already excludes hot shells, banned/blocked columns and a
  // non-104 mass, so a lava stub or an unclimbable pillar still falls through
  // to the iter82 descent. This is the missing commit over run 117's 125m.
  if (!anchor && !trialA && !fortressAnchor && y >= 72 && y < 88) {
    const join = adjacentRoofJoin(bot, mem, y);
    if (join && join.maxRunEnd >= 104) {
      mem._committedRise = { x: join.x, z: join.z, until: Date.now() + 120000, fullRoof: true };
      mem._scanClimbTrial = {
        x: join.x, z: join.z, y0: y, bestY: y, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: false, enterMiss: 0, progressAt: Date.now(), origin: { x: join.x, z: join.z },
      };
      mem._climbGrace = 30;
      log?.(`[nether] fullRoof-grab @${join.x},${join.z} y=${y} end=${join.maxRunEnd}`);
      anchor = fullRoofAnchor(mem);
      trialA = mem._scanClimbTrial;
    }
  }
  // iter95 run 114: a fullRoof climb that already entered and gained +y (or
  // was seen closing on the column) must never drop back into the enter phase
  // just because its own dug shaft makes the shifted cell fail the 8-sample
  // mass scan. Re-anchor the leash to the climbed cell while it still carries
  // cold solid overhead and keep poling; otherwise release on a non-enter-miss
  // reason (roof mode up high — see retireScanClimb) instead of counting misses.
  // iter96 run 115: re-anchor moves the leash ONLY — it must never refresh
  // progressAt/enterMiss. Faking progress there disabled the 35s knife and the
  // miss budget, so a stuck pole held "fullRoof-enter" 1468x (STALL_DETECTED).
  // Real +y is the only thing that refreshes progressAt (the rose>0 branch).
  const climbedA = !!(anchor && trialA?.fullRoof && (trialA.inside || (Number.isFinite(trialA.y0) && y >= trialA.y0 + 2)));
  let onShaft = !!(anchor && feetOnRoofShaft(bot, mem));
  if (anchor && !onShaft && climbedA) {
    if (roofClimbContinuation(bot, ax, y, az)) {
      trialA.origin = { x: ax, z: az };
      trialA.x = ax;
      trialA.z = az;
      trialA.inside = true;
      if (mem._committedRise) {
        mem._committedRise.x = ax;
        mem._committedRise.z = az;
        mem._committedRise.until = Date.now() + 120000;
      }
      onShaft = true;
    } else {
      return travelDone(log, retireScanClimb(mem, trialA.x, trialA.z, y, "left-mass"));
    }
  }
  if (anchor && !onShaft) {
    const origin = roofLeashOrigin(mem);
    const beforeD = origin
      ? Math.max(Math.abs(Math.floor(p.x) - origin.x), Math.abs(Math.floor(p.z) - origin.z))
      : Infinity;
    const entered = await enterFullRoofColumn(bot, mcData, mem, deadline).catch(() => false);
    const trialIn = mem._scanClimbTrial;
    const qe = bot.entity?.position;
    const ye = Math.floor(qe?.y ?? y);
    if (entered === "left" || climbLeftNether(bot)) {
      clearClimbMemory(mem);
      return null;
    }
    if (entered === "threat" || climbMagmaInterrupt(bot)) {
      return await isolateMagmaBurst(bot, mcData, mem, log, deadline);
    }
    const nowShaft = feetOnRoofShaft(bot, mem);
    if (entered === "inside" || nowShaft) {
      if (trialIn && !trialIn.inside) {
        trialIn.inside = true;
        trialIn.progressAt = Date.now();
        trialIn.bestY = ye;
        trialIn.miss = 0;
        trialIn.enterMiss = 0;
      }
      if (mem._committedRise) mem._committedRise.until = Date.now() + 120000;
    } else if (entered === "moved" && trialIn?.fullRoof) {
      const afterD = origin && qe
        ? Math.max(Math.abs(Math.floor(qe.x) - origin.x), Math.abs(Math.floor(qe.z) - origin.z))
        : Infinity;
      const prev = Number.isFinite(trialIn._enterD) ? trialIn._enterD : beforeD;
      trialIn._enterD = afterD;
      // A step that actually closes on the column is the entry, not a miss.
      // A same-distance shuffle is the hold that burned 36–70s.
      if (afterD < prev) {
        if (mem._committedRise) mem._committedRise.until = Date.now() + 120000;
        return travelDone(log, `fortress fullRoof-enter y=${ye}`);
      }
      return noteFullRoofEnterFail(bot, mem, log, ye);
    } else if (trialIn?.fullRoof) {
      return noteFullRoofEnterFail(bot, mem, log, ye);
    } else {
      return travelDone(log, `fortress fullRoof-enter hold y=${ye}`);
    }
  } else if (anchor && mem._scanClimbTrial && !mem._scanClimbTrial.inside && onShaft) {
    mem._scanClimbTrial.inside = true;
    mem._scanClimbTrial.progressAt = Date.now();
    mem._scanClimbTrial.bestY = y;
    mem._scanClimbTrial.miss = 0;
  }
  const riseCapY = Math.min(112, workCapY ?? 112);
  let rose = await poleUp(bot, mcData, state, deadline, riseCapY, 6, {
    openOk: true,
    center: 0.22,
    committed: true,
    noBurrow: !!anchor,
  }).catch(() => 0);
  if (!rose && Date.now() < deadline - 3500) {
    if (anchor) {
      // The wall overhead is the shaft. A beam-axis stair is how run 108
      // left (-28,-69) for an empty stub 49 blocks west. Step sideways
      // only when this cell is not itself a passable fullRoof column.
      const q = bot.entity?.position;
      if (q && feetInsideRoofMass(bot, mem)) {
        const qx = Math.floor(q.x);
        const qy = Math.floor(q.y);
        const qz = Math.floor(q.z);
        const above = roofJoinColumn(bot, qx, qy, qz);
        const head = blockAt(bot, qx, qy + 1, qz);
        const head2 = blockAt(bot, qx, qy + 2, qz);
        const passable =
          above &&
          above.maxRunEnd >= 104 &&
          (!head || isAir(head) || diggable(head)) &&
          !hotKind(head) &&
          (!head2 || isAir(head2) || diggable(head2)) &&
          !hotKind(head2);
        if (!passable) rose = await roofLeashStair(bot, mcData, mem, deadline).catch(() => 0);
      }
    } else {
      // Scanner-selected columns often start as a natural basalt slope. The
      // center pole is preferred, but an honest stair fallback is still part
      // of the same climb trial; relocation must not re-intercept the step.
      rose = await stairUp(bot, mcData, state, deadline, { capY: riseCapY, maxTreads: 6 }).catch(() => 0);
    }
  }
  if (climbLeftNether(bot)) {
    clearClimbMemory(mem);
    return null;
  }
  if (climbMagmaInterrupt(bot)) {
    return await isolateMagmaBurst(bot, mcData, mem, log, deadline);
  }
  // iter97 run 116: a fullRoof pole that still made no height and cannot
  // advance this cell (non-diggable fortress/bedrock cap or lava-adjacent dig
  // band) is a genuinely capped column, not a 35s knife. Release at once with
  // no-progress; retireScanClimb arms _roofMode on the roof approach (y>=72)
  // so the climb continues on the roof highway instead of stalling 35s and
  // then cashing the height back down. Safety is unchanged — we never dig the
  // blocked/lava cell, and a valid diggable column is untouched.
  if (!rose && anchor && trialA?.fullRoof) {
    const pcap = bot.entity?.position;
    if (pcap && poleDigBlocked(bot, Math.floor(pcap.x), Math.floor(pcap.y), Math.floor(pcap.z))) {
      return travelDone(log, retireScanClimb(mem, trialA.x, trialA.z, Math.floor(pcap.y), "no-progress"));
    }
  }
  // iter98 run 117: bound the no-progress knife on a frozen cell. A fullRoof
  // pole wedged at one (x,y,z) with rose=0 for 5 straight ticks is not going to
  // resolve by waiting the full 35s — retire reason=no-progress at once (roof
  // hand-off at y>=72). A non-fullRoof committed rise stuck at y=74..87 hands
  // to the iter82 saw: absorbStuckRise tries the guarded crust-pillar on a
  // clean upward shaft and otherwise commits the sanctioned descent (lava/
  // ghast/unbreakable stub still descend — iter82 unchanged).
  if (!rose) {
    const pc = bot.entity?.position;
    const cx = pc ? Math.floor(pc.x) : ax;
    const cy = pc ? Math.floor(pc.y) : y;
    const cz = pc ? Math.floor(pc.z) : az;
    const key = `${cx},${cy},${cz}`;
    const st = mem._climbStuck;
    if (st && st.key === key) st.n += 1;
    else mem._climbStuck = { key, n: 1 };
    if (anchor && trialA?.fullRoof && mem._climbStuck.n >= 5) {
      mem._climbStuck = null;
      return travelDone(log, retireScanClimb(mem, trialA.x, trialA.z, cy, "no-progress"));
    }
    if (!anchor && cy >= 74 && cy < 88) {
      const stuckOut = await absorbStuckRise(bot, mem, log, cy, { mcData, deadline }).catch(() => null);
      if (stuckOut) {
        mem._climbStuck = null;
        return stuckOut;
      }
    }
  } else {
    mem._climbStuck = null;
  }
  const q = bot.entity?.position;
  {
    const g = mem._breakoutGain;
    if (g && Math.hypot((g.x || 0) - Math.floor(p.x), (g.z || 0) - Math.floor(p.z)) <= 2) {
      g.dy = rose > 0 ? rose : 0;
      g.t = Date.now();
    }
  }
  if (rose > 0) {
    const ny = Math.floor(q?.y ?? y);
    const trialUp = mem._scanClimbTrial;
    if (trialUp) {
      if (trialUp.fullRoof) {
        if (ny > (trialUp.bestY ?? trialUp.y0 ?? y)) {
          trialUp.bestY = ny;
          trialUp.progressAt = Date.now();
          trialUp.miss = 0;
          trialUp.inside = true;
          if (mem._committedRise) mem._committedRise.until = Date.now() + 120000;
        }
      } else {
        trialUp.bestY = Math.max(trialUp.bestY ?? y, ny);
        trialUp.miss = 0;
      }
    }
    return travelDone(log, `fortress committed-rise +${rose} y=${ny}`);
  }
  const trial = mem._scanClimbTrial;
  if (trial) {
    const yNow = Math.floor(q?.y ?? y);
    if (trial.fullRoof) {
      // iter95: a lip that is NOT yet inside is a failed entry — the honest
      // enter-miss (kept for iter89/iter90/iter94/iter95). iter96 run 115:
      // once the climb is INSIDE, a missing shaft read after a pole is
      // no-progress, not an enter miss. Never reset progressAt here; only a
      // real +y (rose>0 branch above) refreshes it, so the 35s knife retires a
      // genuinely stuck column instead of looping "fullRoof-enter hold".
      if (!trial.inside && !feetOnRoofShaft(bot, mem)) {
        const missed = noteFullRoofEnterFail(bot, mem, log, yNow);
        return missed || null;
      }
      if (!trial.inside) {
        trial.inside = true;
        trial.progressAt = Date.now();
        trial.bestY = yNow;
        trial.miss = 0;
      }
      const stale = Date.now() - (trial.progressAt || trial.t || 0) > FULLROOF_PROGRESS_MS && yNow <= (trial.bestY ?? trial.y0 ?? yNow);
      if (stale) return travelDone(log, retireScanClimb(mem, trial.x, trial.z, yNow, "no-progress"));
      return travelDone(log, `fortress committed-rise hold y=${yNow}`);
    }
    trial.miss = (trial.miss || 0) + 1;
    const noProgress = Date.now() - (trial.t || 0) > 35000 && y < (trial.bestY ?? trial.y0 ?? y) + 2;
    if ((trial.miss || 0) >= 6 || noProgress || Date.now() > (trial.until || 0)) {
      const why = (trial.miss || 0) >= 6 ? "miss" : noProgress ? "no-progress" : "until";
      return travelDone(log, retireScanClimb(mem, trial.x, trial.z, y, why));
    }
    // A refusal is evidence within the trial, not permission for relocation
    // to steal the very next tick and manufacture another target-arrive.
    return travelDone(log, `fortress committed-rise hold y=${y}`);
  }
  if (anchor) return travelDone(log, `fortress committed-rise hold y=${Math.floor(q?.y ?? y)}`);
  return null; // no scanner trial owns this column — normal legs take over
  } finally {
    bot._climbMagmaWatch = false;
  }
}

// iter54 run-76: the fortress lane never had the roof movers' drop
// discipline — a knock/step-off during the y=71 bridge retreat fell 20
// blocks to death at (15,49,22) with zero intervention. This watcher is
// the per-tick layer: airborne + sinking fast + already 3+ under the
// last ground contact = halt every control, pin sneak, and best-effort
// clutch a bridge block into the cells under the boots (placeIntoCell
// clicks whatever solid face is in reach; over open void no face exists
// and the halt+log is the honest deliverable). Skipped while a committed
// descent owns the bot — its dig-down bites are intentional drops.
function nearestFallThreat(bot, pos, maxDistance = 24) {
  if (!pos) return null;
  let best = null;
  let bestD = maxDistance;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const nm = entName(e);
    const hostile = e.kind === "Hostile mobs" || /^(blaze|ghast|wither_skeleton|skeleton|piglin|piglin_brute|hoglin|zoglin|magma_cube|zombified_piglin|enderman)$/.test(nm);
    if (!hostile) continue;
    const d = dist3(pos, e.position);
    if (!Number.isFinite(d) || d > bestD) continue;
    best = e;
    bestD = d;
  }
  return best ? { e: best, d: bestD } : null;
}

function armFallArrest(bot, mcData, mem, log) {
  if (!bot || typeof bot.on !== "function" || mem._fallArrestOn) return;
  mem._fallArrestOn = true;
  let groundY = null;
  let groundXZ = null;
  let busy = false;
  bot.on("physicsTick", () => {
    try {
      const e = bot.entity;
      if (!e || !e.position) return;
      if (e.onGround) {
        groundY = e.position.y;
        groundXZ = { x: e.position.x, z: e.position.z };
        return;
      }
      if (groundY == null) {
        groundY = e.position.y;
        groundXZ = { x: e.position.x, z: e.position.z };
      }
      if (busy || mem._committedDescent) return;
      const vy = e.velocity?.y ?? 0;
      const dy = e.position.y - groundY;
      if (vy > -0.45 || dy > -3) return;
      busy = true;
      (async () => {
        try {
          halt(bot);
          try {
            bot.setControlState("sneak", true);
          } catch {
            /* controls gone */
          }
          const bx = Math.floor(e.position.x);
          const by = Math.floor(e.position.y);
          const bz = Math.floor(e.position.z);
          const shx = groundXZ ? e.position.x - groundXZ.x : (e.velocity?.x ?? 0);
          const shz = groundXZ ? e.position.z - groundXZ.z : (e.velocity?.z ?? 0);
          mem._fallShock = { x: e.position.x, z: e.position.z, vx: shx, vz: shz, until: Date.now() + 20000 };
          if (mem._relocate) {
            mem._relocate._digCommit = null;
            mem._relocate._xzTrail = [];
          }
          const vx = Number.isFinite(e.velocity?.x) ? e.velocity.x : 0;
          const vyv = Number.isFinite(e.velocity?.y) ? e.velocity.y : 0;
          const vz = Number.isFinite(e.velocity?.z) ? e.velocity.z : 0;
          const near = nearestFallThreat(bot, e.position);
          const nearTxt = near ? `${entName(near.e) || "mob"}@${near.d.toFixed(1)}m` : "-";
          log?.(`[nether] fall-arrest dy=${dy.toFixed(1)} at ${bx},${by},${bz} shock=${shx.toFixed(1)},${shz.toFixed(1)} v=${vx.toFixed(2)},${vyv.toFixed(2)},${vz.toFixed(2)} near=${nearTxt}`);
          let item = null;
          for (const it of invItems(bot)) {
            if (it && NETHER_BRIDGE_BLOCKS.includes(it.name)) {
              item = it;
              break;
            }
          }
          if (!item) return;
          for (const oy of [-1, -2, -3]) {
            if (await placeIntoCell(bot, item, bx, by + oy, bz).catch(() => false)) break;
          }
        } catch {
          /* best effort — the watcher never kills the run */
        } finally {
          busy = false;
        }
      })();
    } catch {
      /* the watcher must never throw */
    }
  });
}

export async function netherHorizonStep(bot, mcData, state, log) {
  const memEarly = state && typeof state === "object" ? state : null;
  // Death and the overworld respawn must not inherit a nether climb.
  // Run 109 logged fullRoof-enter hold at y=78 on the respawn cell.
  if (!/the_nether/i.test(String(bot?.game?.dimension || "")) || (bot?.health ?? 20) <= 0) {
    if (memEarly) clearClimbMemory(memEarly);
    return null;
  }
  if (!bot?.entity?.position) return null;
  const mem = memOf(state);
  // iter93: the roof sector map starts at the portal, not at y=108.
  try {
    const { noteRoofSector } = await import("./nether-roof.js");
    noteRoofSector(mem, bot.entity.position);
  } catch {
    /* sector map optional */
  }
  try {
    armClimbLeave(bot, mem);
  } catch {
    /* events optional */
  }
  // iter38 run-47/48/50: the per-tick watcher (installed once, idempotent)
  // force-aborts movement within 50ms of lava contact — the step-granular
  // reflexes below always arrived a step late. When the abort flag is up,
  // the rescue runs IMMEDIATELY, before any leg logic, and never touches
  // _descentLock / _fortressSite / beam memory — navigation state is sacred.
  try {
    installNetherHazardWatcher(bot);
  } catch {
    /* watcher optional */
  }
  // iter54 run-76: same per-tick family — free-fall arrest (halt + sneak +
  // best-effort block clutch). Idempotent, skipped during committed descent.
  try {
    armFallArrest(bot, mcData, mem, log);
  } catch {
    /* watcher optional */
  }
  // iter56: one-scan-per-phase portal mouth exclusion (run-78 overworld
  // contamination) — every horizontal mover vetoes these columns.
  try {
    scanPortalBan(bot, mem);
  } catch {
    /* scan optional */
  }
  if (bot._hazardAbort) {
    const reason = bot._hazardAbort;
    if (reason === "in-lava") {
      const resc = await escapeHotCell(bot, mcData, log, Date.now() + 6000, mem).catch(() => null);
      return resc || travelDone(log, `nether hazard-abort ${reason}`);
    }
    // lava-ahead: the bot is NOT hot yet — the watcher already killed the
    // forward motion. Back off along the reverse velocity vector for a
    // beat so the next leg decision starts from a cell with margin; the
    // corridor prescan (iter38 hotreject) owns the never-again veto.
    try {
      const hv = bot._hazardVec;
      const p = bot.entity?.position;
      if (hv && p) {
        // face AWAY from the threat vector the watcher recorded at detect
        // time (velocity has already decayed to ~0 by now) — then the back
        // pulse below actually increases the distance to the lava cell.
        await bot.lookAt?.(new Vec3(p.x + hv.x * 4, p.y, p.z + hv.z * 4), true).catch(() => null);
        bot.setControlState?.("back", true);
        await sleep(360);
        bot.setControlState?.("back", false);
      } else {
        await sleep(200);
      }
    } catch {
      /* controls gone */
    }
    return travelDone(log, `nether hazard-abort ${reason}`);
  }
  // iter36 run-47: reflexes live in the MAIN loop, AltoClef-style — every
  // step, before any leg logic, never inside one leg's rope. "Fortress
  // ledge" stood on a lava floor and burned 11->0 over 5 steps because
  // the reflex only ran inside two other legs. Escape first, then the
  // shield/swing/douse/eat pass — neither touches navigation memory.
  {
    const esc = await escapeHotCell(bot, mcData, log, Date.now() + 6000, mem).catch(() => null);
    if (esc) return esc;
    const deadline = Date.now() + 12000;
    await netherDefenseReflex(bot, mcData, state, log, deadline).catch(() => false);
    // A cube in reach is higher priority than relocation, rise, ledge work
    // and the recovery hold itself. Leaving this branch at the bottom of
    // the dispatcher let those movers consume the fatal steps while the
    // cube kept hitting; the wall-off must own the step before any mover.
    const cubeThreat = magmaCubeThreat(bot);
    const riseCtx = !!(mem._committedRise || mem._sealedRise || mem._roofMode || mem._committedDescent) && (bot.entity?.position?.y ?? 0) >= 65;
    const guardWillOwn = !!(riseCtx && cubeThreat?.position && cubeThreat.position.distanceTo(bot.entity.position) < 4);
    if (cubeThreat && !guardWillOwn && ((bot.entity?.position?.y ?? 0) < 104 || (bot.health ?? 20) <= 16)) {
      const wr = await magmaWallOff(bot, mcData, mem, log, Date.now() + STEP_MS, cubeThreat).catch(() => null);
      if (wr) return wr;
    }
    if (!cubeThreat) {
      const recovery = await recoveryHoldStep(bot, mcData, mem, log, Date.now() + STEP_MS).catch(() => null);
      if (recovery) return recovery;
    }
  }
  // iter37 run-49: the safe trail must record EVERY nether step, not only
  // horizonClimb's — the burrow/shaft path back (sealedRise/poleUp legs)
  // never entered the trail, so trailback had no road home. Same 64-cell
  // dedupe-same-column rule, now at the main-loop level.
  {
    const tp = bot.entity.position;
    const tx = Math.floor(tp.x);
    const ty = Math.floor(tp.y);
    const tz = Math.floor(tp.z);
    const t = Array.isArray(mem._safeTrail) ? mem._safeTrail : (mem._safeTrail = []);
    const tl = t[t.length - 1];
    if ((!tl || tl.x !== tx || tl.z !== tz) && standableFloor(blockAt(bot, tx, ty - 1, tz))) {
      t.push({ x: tx, y: ty, z: tz });
      if (t.length > 64) t.shift();
    }
  }
  if (mem._floorTraverse) {
    const pp = bot.entity.position;
    if (pp.z < 2) {
      mem._floorTraverse = null;
    } else if (!mem._relocate) {
      mem._relocate = {
        x0: mem._floorTraverse.x0,
        z0: mem._floorTraverse.z0,
        until: Date.now() + 360000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
      };
      mem._oscRing = [];
    }
  }
  // Generic spent-column pre-arm: at height, when the local overhead scan
  // is void and the beam/ledge evidence says this column is spent, commit
  // downward before another rise leg reinvests in the same empty column.
  {
    const pp = bot.entity.position;
    if (
      !fortressDescentOwns(mem, pp) &&
      !mem._relocate &&
      !mem._committedRise &&
      !mem._committedDescent &&
      !descentColumnBlocked(mem, Math.floor(pp.x), Math.floor(pp.z)) &&
      pp.y >= 58 &&
      pp.y < 92 &&
      !localClimbColumn(bot, Math.floor(pp.x), Math.floor(pp.y), Math.floor(pp.z)).good &&
      Object.keys(mem._beamDead || {}).length >= 1
    ) {
      // iter55 run-77: the pre-arm must NOT arm a bare relocation — at
      // y>=58 over the void the traverse physically cannot walk (every
      // target cell needs standableFloor; relocate try d=0 x84 churned
      // the whole stall). The proven composition is iter52's: committed
      // descent down the column to the walkable floor y<=50, whose own
      // handoff arms the floor-level relocation with pre-tripped steering.
      mem._committedDescent = { x: Math.floor(pp.x), z: Math.floor(pp.z), until: Date.now() + 240000 };
      mem._relocate = null;
      mem._oscRing = [];
      log?.(`[nether] spent-column pre-arm @${Math.floor(pp.x)},${Math.floor(pp.z)} y=${Math.floor(pp.y)} — committed descent`);
    }
  }
  // iter41 run-55: the global anti-oscillation invariant — no leg may hold
  // the bot inside a 2-block XYZ radius for 12 straight steps, whatever it
  // is (the sealed-rise y=79/80 dig-up/fall-back loop burned 6min of the
  // run inside exactly that window). Tripwire: trap the zone, break every
  // armed climb state and force the relocation-first leg. Suppressed only
  // while a relocation is already in flight — its own failures rotate.
  {
    const op = bot.entity.position;
    const ring = Array.isArray(mem._oscRing) ? mem._oscRing : (mem._oscRing = []);
    ring.push({ x: op.x, y: op.y, z: op.z });
    if (ring.length > 12) ring.shift();
    if ((mem._climbGrace || 0) > 0) mem._climbGrace -= 1;
    if (ring.length >= 12 && !mem._relocate && !mem._committedRise && !mem._committedDescent && (mem._climbGrace || 0) <= 0) {
      // iter42 run-56: NET displacement between the window ends, not the
      // span — a leg that really climbs (+2y) or really walks (4m XZ) is
      // making progress even when every step looks tiny, and the y=84
      // shelf shuffle must not re-arm relocation every 12 steps. Only a
      // true zero-net loop (static sit, dig-up/fall-back, walk-out/
      // walk-back) is an oscillation. The climb-grace window after a
      // completed relocation lets the fresh column's dig commit through
      // the crust before the invariant judges it.
      const first = ring[0];
      const last = ring[ring.length - 1];
      const netY = Math.abs(last.y - first.y);
      const netXZ = Math.hypot(last.x - first.x, last.z - first.z);
      // iter49 run-71 truce: a column whose rise legs are really climbing
      // must not be relocation-yanked for the bob their dig-up/slip-back
      // noise makes. Gross ascent within the window >= 3 (the pole
      // climbed 3+ above the window start even if it later slipped) is
      // proof the rise works here — the fall-back is a guard problem,
      // not a column problem. The original +-2 sit-still loop still
      // trips: its gross ascent never passes 2.
      let grossUp = 0;
      for (const pt of ring) grossUp = Math.max(grossUp, pt.y - first.y);
      if (netY < 2 && netXZ < 4 && grossUp < 3) {
        noteTrapZone(mem, Math.floor(op.x), Math.floor(op.z));
        mem._oscRing = [];
        mem._sealedRise = null;
        mem._beamDeadStreak = null;
        let releasedCourseHold = false;
        if (fortressCourseOwnsHorizon(bot, mem, op)) {
          // iter198: a REPEATED course hold on the very same cell is the
          // overhead-yield dead end — the first hold still wins (byte-for-byte
          // iter93/97/152/135 contracts), but from the 2nd one on the same
          // cell the relocation/roof/bent hand-off below gets the step
          // instead. The counter resets on a >3 block cell change.
          const cellX = Math.floor(op.x);
          const cellZ = Math.floor(op.z);
          const prevCourseOsc = mem._fortressCourseHoldOscillation;
          const sameCell =
            prevCourseOsc &&
            Date.now() - (prevCourseOsc.at || 0) < 90000 &&
            Math.hypot(cellX - (prevCourseOsc.x ?? cellX), cellZ - (prevCourseOsc.z ?? cellZ)) <= 3;
          const courseOscN = sameCell ? (prevCourseOsc.n || 1) + 1 : 1;
          if (courseOscN < 2) {
            mem._relocate = null;
            mem._fortressCourseHoldOscillation = { x: cellX, z: cellZ, at: Date.now(), n: courseOscN };
            log?.(`[nether] oscillation break @${cellX},${cellZ} — fortress course hold`);
            return null;
          }
          mem._fortressCourseHoldOscillation = null;
          mem._fortressCourseHoldReleased = { x: cellX, z: cellZ, at: Date.now(), n: courseOscN };
          releasedCourseHold = true;
          log?.(`[nether] oscillation break @${cellX},${cellZ} — fortress course hold x${courseOscN} released`);
        }
        if (roofSearchOnly(mem, op.y, op)) {
          mem._roofMode = true;
          mem._relocate = null;
          // iter88: blind search retargets onto unvisited sectors. A pinned
          // site keeps the iter79 two-axis course — do not spin it here.
          // iter93: the second break on the same lip leaves — a solid
          // sheet or a new sector — instead of nine repeats (run 112).
          if (!(mem._fortressSite && Number.isFinite(mem._fortressSite.x))) {
            mem._roofNeedCourse = true;
            const prevOsc = mem._roofOscAt;
            const oscNear =
              prevOsc &&
              Date.now() - (prevOsc.t || 0) < 90000 &&
              Math.hypot(op.x - prevOsc.x, op.z - prevOsc.z) < 8;
            const oscN = oscNear ? (prevOsc.n || 1) + 1 : 1;
            mem._roofOscAt = { x: op.x, z: op.z, t: Date.now(), n: oscN };
            if (oscN >= 2) mem._roofOscLeave = true;
          }
          steerAway(bot, mem);
          log?.(`[nether] oscillation break @${Math.floor(op.x)},${Math.floor(op.z)} — roof retarget`);
        } else {
          mem._relocate = { x0: op.x, z0: op.z, until: Date.now() + 360000, dir: null, fails: 0, rot: 0, escapeFrom: trapZonesActive(mem).map((z) => ({ x: z.x, z: z.z })), forceEscape: releasedCourseHold, releasedFromCourseHold: releasedCourseHold }; // iter43d: descent 15-25m + tunnel 30m at dig-speed never fit 90s — every cycle timed out and the rise legs yo-yoed the bot back up the same column
          log?.(`[nether] oscillation break @${Math.floor(op.x)},${Math.floor(op.z)} — relocateColumn armed`);
        }
      }
    }
  }
  // iter53 run-75 (-5,88,-31): a magma cube engaged the bot MID-RISE on
  // the pole top — the knockback/positioning walked it into the pocket
  // and 21s of lava treading followed. The guard preempts every climb:
  // cube inside 4m at height = stop rising, wall it off, drop 2 into
  // the shaft under held sneak. Never trade blows on a 1-wide pole.
  // …scoped to an active rise context per the iter53 spec — a cube met
  // on flat ground is the defense reflex's own fight (iter36 contract).
  const riseActive = !!(mem._committedRise || mem._sealedRise || mem._roofMode || mem._committedDescent);
  if (riseActive && (bot.entity?.position?.y ?? 0) >= 65) {
    const self53 = bot.entity?.position;
    let cube53 = null;
    for (const e of Object.values(bot.entities || {})) {
      if (entName(e) !== "magma_cube" || !e?.isValid) continue;
      if (Math.abs(e.position.y - self53.y) > 4) continue;
      if (e.position.distanceTo(self53) < 5.5) {
        cube53 = e;
        break;
      }
    }
    if (cube53) {
      try {
        bot.setControlState("sneak", true);
      } catch {
        /* controls gone */
      }
      const wr = await magmaWallOff(bot, mcData, mem, log, Date.now() + 8000, cube53).catch(() => null);
      // Drop 2 into the shaft — the same probe discipline as the descent:
      // bite the floor cell only when the column below lands within 3.
      // The shaft drop is a POLE escape — on real floor (the iter36
      // scenario) it would only tear up good ground: gate it to the
      // exposed-column case the guard exists for.
      const onPole = typeof hasExposedCliff === "function" ? hasExposedCliff(bot) : true;
      let drops = 0;
      const dropEnd = Date.now() + 6000;
      while (onPole && drops < 2 && Date.now() < dropEnd) {
        const q0 = bot.entity?.position;
        if (!q0) break;
        const cx = Math.floor(q0.x);
        const cy = Math.floor(q0.y) - 1;
        const cz = Math.floor(q0.z);
        const fb = blockAt(bot, cx, cy, cz);
        if (!fb || hotKind(fb)) break;
        if (isAir(fb)) break; // already falling/stepping — let it land
        if (!diggable(fb) || fb.boundingBox !== "block") break;
        let open53 = 0;
        let hot53 = false;
        for (let py = cy - 1; py >= cy - 5; py--) {
          const pb = blockAt(bot, cx, py, cz);
          if (hotKind(pb)) {
            hot53 = true;
            break;
          }
          if (!pb || isAir(pb) || pb.boundingBox !== "block") open53++;
          else break;
        }
        if (hot53 || open53 + 1 > 3) break;
        if (!(await digSolid(bot, mcData, cx, cy, cz, Date.now() + 2500).catch(() => false))) break;
        drops++;
        await sleep(240);
      }
      if (wr || drops > 0) return travelDone(log, `fortress cube-guard y=${Math.floor(self53.y)}`);
    }
  }
  // Upper-crust protection wins over a stale descent commitment too: the
  // run-94 island-cycle armed one at y=95 and cashed 22 hard-earned levels
  // back into the delta. A live descentLock over the fortress remains the
  // sole legitimate exception.
  if (mem._committedDescent && roofSearchOnly(mem, bot.entity?.position?.y ?? 0, bot.entity?.position)) {
    mem._committedDescent = null;
    mem._relocate = null;
    mem._oscRing = [];
    mem._roofMode = true;
    log?.(`[nether] high-roof descent veto y=${Math.floor(bot.entity?.position?.y ?? 0)}`);
  }
  // iter52: the committed descent owns the bot above EVERYTHING — rise
  // legs, relocation, roof modes all wait while it digs to the floor.
  if (mem._committedDescent) {
    const cd = await committedDescentStep(bot, mcData, mem, log, Date.now() + STEP_MS).catch(() => null);
    if (cd) return cd;
    if (mem._committedDescent) {
      if (Date.now() > mem._committedDescent.until) mem._committedDescent = null;
      else return travelDone(log, `fortress descent hold y=${Math.floor(bot.entity?.position?.y ?? 0)}`);
    }
  }
  // iter46: a committed vertical rise owns the column above everything
  // else — the whole point is that nothing preempts it while it climbs.
  if (mem._committedRise) {
    if (Date.now() > mem._committedRise.until) {
      const tr = mem._scanClimbTrial;
      const yRise = Math.floor(bot.entity?.position?.y ?? 0);
      const entering = !!(tr?.fullRoof && !tr.inside && (tr.enterMiss || 0) < FULLROOF_ENTER_TRIES);
      const climbing = !!(tr?.fullRoof && tr.inside && Date.now() - (tr.progressAt || tr.t || 0) <= FULLROOF_PROGRESS_MS && yRise < 112);
      if (entering || climbing) {
        mem._committedRise.until = Date.now() + 120000;
      } else if (tr?.fullRoof) {
        return travelDone(log, retireScanClimb(mem, tr.x, tr.z, yRise, "rise-expired"));
      } else {
        mem._committedRise = null;
      }
    }
    if (mem._committedRise) {
      const cr = await committedVerticalRise(bot, mcData, mem, log, Date.now() + STEP_MS).catch(() => null);
      if (cr) return cr;
    }
  }
  // Relocation-first owns the step before every other dispatch — roof
  // mode, sites and locks all wait for the fresh column. null falls
  // through when the traverse just completed or admitted defeat.
  const relocationForced = !!(mem._relocate && (mem._relocate.forceEscape === true || mem._relocate.releasedFromCourseHold === true));
  if (mem._relocate && !relocationForced && fortressCourseOwnsHorizon(bot, mem, bot.entity?.position)) {
    mem._relocate = null;
    mem._oscRing = [];
    log?.("[nether] fortress course hold — relocation cancelled");
    return null;
  }
  if (mem._relocate) {
    const rr = await relocateColumnStep(bot, mcData, mem, log, Date.now() + STEP_MS).catch(() => null);
    if (rr) return rr;
  }
  // No-net-travel watchdog: a step that never leaves an 8m ring of the
  // last moving step counts toward _hzStill; 12 straight under roof level
  // means every band trick is spent — the highway takes over. The anchor
  // resets only on real displacement.
  const pNow = bot.entity.position;
  if (mem._hzAnchor && distH(pNow, mem._hzAnchor) < 8) mem._hzStill = (mem._hzStill || 0) + 1;
  else { mem._hzAnchor = { x: pNow.x, z: pNow.z }; mem._hzStill = 0; }
  const fortressNearNow = fortressMemoryAnchor(mem, pNow, FORTRESS_MEMORY_NEAR_H);
  if ((mem._hzStill || 0) >= 12 && pNow.y < 96 && !fortressNearNow) {
    mem._roofMode = true;
    mem._voidMiss = 0;
    mem._hemmed = 0;
  }
  // Coarse drift watchdog for the "productive livelock" — run 065824: the
  // ledge path wiggled ~17m over 240 steps at y≈73 (thin:cave_air), enough
  // to reset _hzStill (8m) and _voidMiss every cycle while going nowhere.
  // A 24m anchor only a real leg outruns inside 40 steps. Counted only
  // outside roof mode so a roof grind can't pre-charge the re-arm.
  if (!mem._roofMode) {
    if (mem._hzSlowAnchor && distH(pNow, mem._hzSlowAnchor) < 24) mem._hzSlow = (mem._hzSlow || 0) + 1;
    else { mem._hzSlowAnchor = { x: pNow.x, z: pNow.z }; mem._hzSlow = 0; }
    if ((mem._hzSlow || 0) >= 40 && pNow.y < 96 && !fortressNearNow) {
      mem._roofMode = true;
      mem._voidMiss = 0;
      mem._hemmed = 0;
    }
  }
  // Dead beams also vote the roof — re-evaluated every step so a state
  // that already carries >=2 marks escalates without another mark event.
  escalateRoof(mem);
  // A melee-range hostile eats the step before any mover walks into its
  // knock — run 083057: a magma cube chewed the rise hp 20→0 while each
  // climb just broke on the hp gate and handed the step back to it. One
  // swing a step; the movers' own foe-gates keep their cadence inside.
  {
    const self = bot.entity.position;
    let foe = null;
    let foeD = Infinity;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const nm = entName(e);
      if (!/^(magma_cube|blaze|wither_skeleton|skeleton|hoglin|zoglin|creeper|spider|silverfish|endermite|piglin_brute)$/.test(nm)) continue;
      // run 101157: a magma cube still reaches the deck edge from a shelf
      // below the lip — it earns the swing out to 4.2m while |dy|<=2.5;
      // everything else keeps the 3.2m melee gate.
      // iter31c run-38: the shelf window was too tight — the cube bounced
      // between |dy|>2.5 hops and the gate never saw it while it chewed
      // through 15hp. A cube counts out to |dy|<=4, and at low hp its
      // reach widens to 6m so the wall-off owns the step before contact.
      const dyFoe = Math.abs(e.position.y - self.y);
      const reach =
        nm === "magma_cube"
          ? dyFoe <= 4
            ? (bot.health ?? 20) <= 18
              ? 6
              : 4.2
            : 0
          : 3.2;
      const d = e.position.distanceTo(self);
      if (reach > 0 && d < reach && d < foeD) { foe = e; foeD = d; }
    }
    if (foe) {
      // iter26 run-28: a magma cube at reach in a ledge/pocket context
      // (bot below the 104 band) or at low hp is a wall-off, not a melee
      // trade — the bounce clears the lip before the blade lands.
      // iter31c run-38: at <=16hp the fight math is already losing — a
      // porkchop under the shield/wall beats one more swing. Best-effort:
      // no food costs a quick false and the swing below still happens.
      if ((bot.health ?? 20) <= 16) await eatCookedPorkchop(bot).catch(() => false);
      if (entName(foe) === "magma_cube" && (self.y < 104 || (bot.health ?? 20) <= 16)) {
        const wr = await magmaWallOff(bot, mcData, state, log, Date.now() + STEP_MS, foe).catch(() => null);
        if (wr) return wr;
      }
      try {
        await bot.lookAt(foe.position.offset(0, 0.6, 0), true);
        await bot.attack(foe);
      } catch {
        /* foe moved */
      }
      return travelDone(log, `nether foe ${entName(foe)} @${foeD.toFixed(1)}`);
    }
  }
  const beamFrom = { x: bot.entity.position.x, z: bot.entity.position.z };
  const y = bot.entity.position.y;
  const axisSet = mem._fortressAxis === "x" || mem._fortressAxis === "z";
  let near = null;
  const near48 = () => {
    if (near === null) near = fightNear(bot, 48, mem);
    return near;
  };
  // Already on the BAND_LO..BAND_HI fortress band with a heading — the
  // fight code owns it.
  // A live fortress shaft keeps this step. Blazes inside 48m used to
  // return here and starve the drop 17m above the brick deck.
  const fortDrop = fortressDescentOwns(mem, bot.entity.position);
  if (!fortDrop && y >= BAND_LO && y <= BAND_HI && axisSet && near48()) return null;
  // Detector cadence is EVERY step, not only in-band ones: fortress
  // brickwork, a blaze, or the cage inside the 48m fight window means
  // first contact — the phase's verified approach (fortressApproach) or
  // the farm owns the leg from here. Scanning only on the band let a
  // below-band rise/tunnel leg walk a brick bridge over the moat blind.
  if (!fortDrop && near48()) return null;
  const deadline = Date.now() + STEP_MS;
  // The committed cardinal run is re-imposed before anything steers this
  // step — quadrant-grid fortresses reward one long straight beam, not
  // the basalt-pocket circle the old turn90 cadence walked.
  // iter22: one site probe a step — ensureBeam, the sweep turn and the
  // drift gate all share it (siteBeam hits sites.json on a miss).
  const siteNear = siteBeam(bot, mem);
  ensureBeam(bot, mem, siteNear);
  try {
    // iter22: quadrant sweep — a leg walked to its length with no site
    // in reach turns the beam 90°, first toward the nearer uncrossed
    // zero line. Roof legs sweep too — the highway follows _fortressBeam
    // either way; a pinned site keeps the approach/descend
    // (sweepBeamTurn vets that itself).
    sweepBeamTurn(bot, mem, log, siteNear);
    // iter22: cross-beam drift — a cavern knockoff >20m off the beam
    // line hops back toward it or adopts the parallel line, whichever
    // is cheaper. Held while a rise-pinned sidestep episode owns the
    // horizon (the ceiling problem outranks the line) and while the
    // site flank/descend machinery has priority.
    const riseBusy = y < BAND_LO && !Number.isFinite(mem._workY) && (mem._riseMiss || 0) >= 1;
    if (!mem._roofMode && !riseBusy && !(mem._siteFlank > 0) && !mem._fortressSite && !siteNear) {
      const fix = await driftFix(bot, mcData, mem, log, deadline).catch(() => null);
      if (fix) return fix;
    }
    // The roof highway owns every step while _roofMode — the dynamic
    // import keeps nether-roof.js out of the base module graph; a missing
    // module or a null return just falls through to the band legs.
    const roofAnchor = fortressMemoryAnchor(mem, bot.entity?.position, FORTRESS_MEMORY_NEAR_H);
    const roofWorkCap = roofAnchor ? Math.floor(roofAnchor.y) + FORTRESS_WORK_HIGH : null;
    if (mem._roofMode && roofWorkCap != null && (bot.entity?.position?.y ?? 0) <= roofWorkCap) {
      mem._roofMode = false;
      mem._roofNeedCourse = false;
    }
    if (mem._roofMode) {
      // Scan Before Climb is a hard precondition for every low-y vertical
      // mover, including the roof highway. Otherwise the stuck watchdog can
      // bypass the floor scan and pillar the same void column it rejected.
      if (y <= 54 && !mem._fortressSite && !siteNear && !cachedLocalClimbScan(bot, mem).good) {
        mem._roofMode = false;
      } else {
        try {
          const { roofHighwayStep } = await import("./nether-roof.js");
          const rr = await roofHighwayStep(bot, mcData, mem, log, Date.now() + STEP_MS);
          if (rr) return rr;
        } catch (e) {
          log?.(`[nether] roof ${e?.message || e}`);
        }
      }
    }
    // A pinned site inside descent reach owns the step even off-roof —
    // the valve hand-off drops _roofMode while the site sits in range,
    // and the descend lived only behind the highway gate (iter20: the
    // bot ledge-looped 19m from site=0,-1 at y=104 with _roofMode off).
    if (mem._fortressSite) {
      const sf = Math.floor(mem._fortressSite.y ?? mem._fortressSite.fy ?? 0);
      if (distH(bot.entity.position, mem._fortressSite) <= 24 && y >= sf + 4) {
        try {
          const { descendToFortress } = await import("./nether-roof.js");
          const rr = await descendToFortress(bot, mcData, mem, log, deadline).catch(() => null);
          if (rr) return rr;
        } catch {
          /* descend module optional */
        }
      }
    }
    // iter24 descent-lock return: the descend gate above reaches only 24m.
    // Past it the band legs below are the run-26 drift — `fortress bridge`
    // legs walked +46m off the shaft into a 40-block fall while the lock
    // pinned the site the whole time. Outside the gate's reach the only
    // horizontal leg is a verified hop back onto the lock XZ (the same
    // fortressApproach contract the phase's clamp uses); a refusal holds
    // the step rather than handing it to a drift leg.
    {
      const lock = mem._descentLock;
      const lp = bot.entity?.position;
      if (lock && lp && Number.isFinite(lock.x) && Number.isFinite(lock.z) && distH(lp, lock) > 24) {
        const stepped = await fortressApproach(
          bot,
          mcData,
          { x: lock.x, y: Math.floor(lp.y), z: lock.z },
          deadline
        ).catch(() => null);
        const went = stepped === "went" || stepped === "near";
        return travelDone(log, `fortress lock ${went ? "return" : "hold"} d=${distH(lp, lock) | 0}`);
      }
    }
    // Opportunistic wall gold, bounded to ~6s so the leg keeps its budget.
    // iter27 run-29: inside the armed shaft (or anywhere under the 110
    // band) every step spent on wall ore starved poleUp — gold waits for
    // the 114-118 highway.
    if (!mem._sealedRise && y >= 110)
      await mineTunnelGold(bot, mcData, mem, Math.min(deadline, Date.now() + 6000), log).catch(() => 0);
    // A walkable fortress cell beats the rise — brick in reach is the goal
    // itself, checked before the band sends us up to meet it.
    const sight = await sightFortress(bot, mcData, mem, log, deadline);
    if (sight) return sight;
    // Scan Before Climb: on the floor, never pillar up a column whose
    // overhead scan is void. Arm floor relocation toward the best runtime
    // column; if none is loaded, tunnel along the floor frontier so fresh
    // chunks arrive. The rise is allowed only on real scanned mass.
    if (y <= 54 && y < BAND_LO && !mem._fortressSite && !siteNear) {
      const lx = Math.floor(bot.entity.position.x);
      const lz = Math.floor(bot.entity.position.z);
      const local = cachedLocalClimbScan(bot, mem);
      if (!local.good) {
        const scan = runtimeColumnScan(bot, mem);
        const cool = Date.now() < (mem._scanfloorCoolUntil || 0);
        if (scan.best) {
          const full = !!scan.best.fullRoof;
          const tgt = { x: scan.best.x, z: scan.best.z };
          let armed = false;
          if (!mem._relocate) {
            mem._relocate = { x0: lx, z0: lz, until: Date.now() + 360000, dir: null, fails: 1, rot: 1, escapeFrom: [], target: tgt, _fullRoof: full };
            armed = true;
          } else if (!mem._relocate._fullRoof && (full || !mem._relocate.target)) {
            mem._relocate.target = tgt;
            mem._relocate._fullRoof = full;
            armed = true;
          }
          if (armed) {
            log?.(`[nether] runtime-scan target ${scan.best.x},${scan.best.z} solid=${scan.best.solid} run=${scan.best.run} maxRunEnd=${scan.best.maxRunEnd} full=${full ? 1 : 0} floor=${scan.best.floor} d=${scan.best.d | 0}`);
          }
        } else if (!mem._relocate && !cool) {
          // No climb mass is loaded yet: the same floor mover becomes the
          // exploration leg. Its cavity-scored bearings move the scan
          // frontier into fresh chunks instead of burning time on the void.
          mem._relocate = { x0: lx, z0: lz, until: Date.now() + 360000, dir: null, fails: 0, rot: 0, escapeFrom: [], explore: true };
        }
        if (mem._relocate && !cool) {
          const rrScan = await relocateColumnStep(bot, mcData, mem, log, Date.now() + STEP_MS).catch(() => null);
          if (rrScan) return travelDone(log, `fortress scanfloor ${rrScan.message || rrScan}`);
        }
        if (scan.explore) commitBeam(mem, scan.explore.axis, scan.explore.sign);
        return await fortressTunnel(bot, mcData, mem, log, deadline);
      }
    }
    // Below BAND_LO the way is UP, not more horizontal wandering —
    // stair/pillar first (fortress rise), tunnel legs only inside it.
    if (y < BAND_LO || y > BAND_HI) return await horizonClimb(bot, mcData, mem, log, deadline);
    // Axis was not set, or nothing is in the 48-block fight window: one
    // tunnel leg along the committed beam.
    return await fortressTunnel(bot, mcData, mem, log, deadline);
  } catch (err) {
    halt(bot);
    log?.(`[nether] horizon ${err?.message || err}`);
    const axis = axisOf(mem);
    if (y < BAND_LO || y > BAND_HI) {
      const noRise = await absorbStuckRise(bot, mem, log, y, { mcData });
      if (noRise) return noRise;
      return travelDone(log, `fortress rise y=${y | 0}`);
    }
    if (axis) return travelDone(log, `fortress tunnel ${axis} y=${y | 0}`);
    const noRise = await absorbStuckRise(bot, mem, log, y, { mcData });
    if (noRise) return noRise;
    return travelDone(log, `fortress rise y=${y | 0}`);
  } finally {
    noteBeamProgress(bot, mem, beamFrom);
    noteWarpedForest(bot, mem, log);
  }
}

function blazeUnsafe(bot, blaze) {
  const p = blaze?.position;
  if (!p) return true;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const feet = blockAt(bot, x, y, z);
  const below = blockAt(bot, x, y - 1, z);
  if (feet?.name === "lava" || feet?.name === "flowing_lava") return true;
  if (below?.name === "lava" || below?.name === "flowing_lava") return true;
  if (bot.entity.position.y - p.y > 4) return true;
  return false;
}

function inFront(bot, ent) {
  const me = bot.entity?.position;
  const p = ent?.position;
  if (!me || !p) return false;
  const yaw = bot.entity.yaw || 0;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const dx = p.x - me.x;
  const dz = p.z - me.z;
  return dx * fx + dz * fz > 0;
}

// Spend order is the list's: blast-proof deepslate/cobble first, then any
// solid the nether yields. Run 0451 (basalt deltas) died with six basalt in
// the bag while this helper insisted on cobble-or-nothing.
function coverItem(bot) {
  const items = invItems(bot);
  for (const name of NETHER_BRIDGE_BLOCKS) {
    const it = items.find((i) => i?.name === name);
    if (it) return it;
  }
  return null;
}

// Basalt-deltas restock for the 0451 stall: 0 deepslate, 0 cobble, 0
// netherrack — nothing mat() could spend. Mine PREFERRED rock (netherrack/
// basalt/blackstone) out of the walls and ceiling at feet..feet+2 until the
// bag holds ~half a stack. Never the floor under the bot — that ledge is
// the whole runway — and never a cell touching lava/fire, the deltas hide
// pockets one crust deep. Stays on a ~4m leash; returns blocks banked.
// wantIn raises the mark — the stock-gate restock asks ~112, default 56.
export async function refillNetherBlocks(bot, mcData, state, log, deadline, wantIn) {
  if (!/the_nether/i.test(String(bot?.game?.dimension || ""))) return 0;
  const start = bot?.entity?.position;
  if (!start) return 0;
  if (state && typeof state === "object") state._refillStarved = false; // iter21: re-armed below
  const held = () =>
    invItems(bot).reduce((n, i) => n + (NETHER_BRIDGE_BLOCKS.includes(i?.name) ? i.count || 0 : 0), 0);
  const before = held();
  const want = Math.max(56, Math.floor(wantIn) || 56);
  // Stand down only when the bag already holds half the target (and at
  // least the old 32) — the 112 restock keeps digging where 56 would stop.
  if (before >= 32 && before * 2 >= want) return 0;
  const end = Math.min(Number.isFinite(deadline) ? deadline : Infinity, Date.now() + (want > 56 ? 26000 : 18000));
  const oy = Math.floor(start.y);
  // Only face-neighbors: the dig opens one face, and a layer deeper is
  // re-vetted when it becomes a candidate itself.
  const hotNeighbor = (x, y, z) => {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      if (hotKind(blockAt(bot, x + dx, y + dy, z + dz))) return true;
    }
    return false;
  };
  // One flat step beside the candidate, still inside the leash — the only
  // move this refiller is allowed. safeGoto re-vets floor and lava itself.
  const standNear = (x, z) => {
    let best = null;
    let bd = Infinity;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const sx = x + dx;
      const sz = z + dz;
      if (distH({ x: sx + 0.5, z: sz + 0.5 }, start) > 3.8) continue;
      const feet = blockAt(bot, sx, oy, sz);
      const head = blockAt(bot, sx, oy + 1, sz);
      if (feet && !isAir(feet) && feet.boundingBox === "block") continue;
      if (head && !isAir(head) && head.boundingBox === "block") continue;
      if (!standableFloor(blockAt(bot, sx, oy - 1, sz))) continue;
      const d = distH(start, { x: sx + 0.5, z: sz + 0.5 });
      if (d < bd) {
        bd = d;
        best = { x: sx, y: oy, z: sz };
      }
    }
    return best;
  };
  let moved = false;
  let noRock = false;
  let beamMarked = false;
  while (Date.now() < end - 900 && held() < want) {
    const pos = bot.entity?.position;
    if (!pos || pos.y < start.y - 1.5 || pos.y > start.y + 1.5 || distH(pos, start) > 4.2) break;
    if (bot.entity?.isInLava) break;
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y);
    const bz = Math.floor(pos.z);
    const cands = [];
    for (let dy = 0; dy <= 2; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        for (let dz = -6; dz <= 6; dz++) {
          if (dx === 0 && dz === 0 && dy < 2) continue; // own feet/head cells
          const x = bx + dx;
          const y = by + dy;
          const z = bz + dz;
          const b = blockAt(bot, x, y, z);
          if (!b || !PREFERRED.test(b.name || "") || !diggable(b)) continue;
          if (hotNeighbor(x, y, z)) continue;
          cands.push({ x, y, z, d: dist3(pos, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) });
        }
      }
    }
    cands.sort((a, b) => a.d - b.d);
    state._refillWhy = `cands:${cands.length}`;
    if (!cands.length) {
      noRock = true;
      break;
    }
    let dug = 0;
    for (const c of cands) {
      if (Date.now() > end - 700 || held() >= want) break;
      const me = bot.entity?.position;
      if (!me || me.y < start.y - 1.5 || distH(me, start) > 4.2 || bot.entity?.isInLava) break;
      const live = blockAt(bot, c.x, c.y, c.z);
      if (!live || !PREFERRED.test(live.name || "") || !diggable(live) || hotNeighbor(c.x, c.y, c.z)) continue;
      // Past arm's length the dig action runs its own unguarded goto — take
      // the step ourselves on the leash instead.
      if (dist3(me, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }) > 3.9) {
        const s = standNear(c.x, c.z);
        if (!s) continue;
        const near = await safeGoto(bot, mcData, s.x, s.y, s.z, 1, end).catch(() => false);
        if (!near) continue;
        moved = true;
        if (distH(bot.entity?.position, start) > 4.2) break;
      }
      if (await digSolid(bot, mcData, c.x, c.y, c.z, end)) dug += 1;
    }
    if (!dug) break;
  }
  // run 0914 (154,52,10): a rim with zero diggable rock inside the safe box
  // starves the deck forever — yet the bot only got here ACROSS a deck it
  // laid itself. Reclaiming those bridge blocks is the refill: scan the
  // floor band behind for placed NETHER_BRIDGE_BLOCKS, never the cell
  // under the bot, and dig them back. Hot neighbors are fine — the void
  // below the deck is not the bot's problem while it stands beside.
  // run 083937/085402/085800 RCA: on a roof-mode deck EVERY cell is
  // load-bearing over open void — reclaim digs the floor in a +-7 box
  // (forward cells too), then walks the deck via safeGoto with no sneak
  // to reach far cells. Both logged "reclaimed/refilled N" lines sit one
  // second before each mid-deck fall: the reclaim itself opens the hole
  // the bot drops through. Under _roofMode never reclaim deck cells —
  // the natural-rock dig above still runs.
  if (!memOf(state)._roofMode && held() - before < 8 && Date.now() < end - 1500) {
    const me = bot.entity?.position;
    if (me) {
      const bx = Math.floor(me.x);
      const by = Math.floor(me.y);
      const bz = Math.floor(me.z);
      const deck = [];
      for (let dx = -7; dx <= 7; dx++) {
        for (let dz = -7; dz <= 7; dz++) {
          if (dx === 0 && dz === 0) continue; // own floor — never pull it
          const x = bx + dx;
          const z = bz + dz;
          const b = blockAt(bot, x, by - 1, z);
          if (!b || !NETHER_BRIDGE_BLOCKS.includes(b.name || "") || !diggable(b)) continue;
          deck.push({ x, y: by - 1, z, d: dist3(me, { x: x + 0.5, y: by - 0.5, z: z + 0.5 }) });
        }
      }
      deck.sort((a, b2) => a.d - b2.d);
      let dugDeck = 0;
      state._refillWhy = `${state._refillWhy || "cands:0"} deck:${deck.length}`;
      for (const c of deck) {
        if (Date.now() > end - 700 || held() >= want) break;
        const p2 = bot.entity?.position;
        // Backtracking down your own deck is the safe road — the leash
        // stretches to 8.5m along it (run 1004: cells sat at 5-6m, and a
        // 4.2m anchor kept every dig at "path to dig: no path").
        if (!p2 || p2.y < start.y - 1.5 || distH(p2, start) > 8.5 || bot.entity?.isInLava) break;
        const live = blockAt(bot, c.x, c.y, c.z);
        if (!live || !NETHER_BRIDGE_BLOCKS.includes(live.name || "") || !diggable(live)) continue;
        // run 1116: reclaiming the cell NEXT to the bot left a hole it
        // stepped into — 23-block fall to the sea. Only pull deck cells a
        // body can't reach in one step: >=2.5m out or the block itself.
        if (Math.floor(p2.x) === c.x && Math.floor(p2.z) === c.z) continue;
        if (dist3(p2, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }) < 2.5) continue;
        // run 095938: over a void the dug cell IS the walkway — the
        // leash then paths the bot straight back over the fresh hole.
        // Only reclaim cells with ground 1-2 below (a survivable lip),
        // never a void deck cell.
        if (!solidCube(blockAt(bot, c.x, c.y - 1, c.z)) && !solidCube(blockAt(bot, c.x, c.y - 2, c.z))) continue;
        if (dist3(p2, { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 }) > 3.9) {
          const s = standNear(c.x, c.z);
          if (!s) continue;
          const near = await safeGoto(bot, mcData, s.x, s.y, s.z, 1, end).catch(() => false);
          if (!near) continue;
          moved = true;
        }
        const okD = await digSolid(bot, mcData, c.x, c.y, c.z, end);
        if (okD) dugDeck += 1;
        else if (!state._digWhy) state._digWhy = `${c.x},${c.y},${c.z}:${live.name} held:${bot.heldItem?.name || "?"} msg:${bot._lastDigMsg || "?"}`;
      }
      state._refillWhy = `${state._refillWhy || ""} dug:${dugDeck}${state._digWhy ? ` fail@${state._digWhy}` : ""}`;
      if (dugDeck > 0) log?.(`[nether] reclaimed ${dugDeck} deck blocks`);
    }
  }
  // iter21 (run 124936): an open roof deck inside an air dome starves the
  // refill — cands:0 in the dig box and _roofMode bans the deck reclaim,
  // so the run swayed x4<->x24 for 6min on needStock. Two escapes, in
  // order: ceilingPoke poles up to the roof mass and strips it (target
  // y<=118; poleUp's own non-diggable stop IS the bedrock contact), then
  // retreatToRock walks the _bridgeBacktrack road back to the newest cell
  // with rock in reach. Either banks blocks or marks the beam dead — a
  // starved refill is never a no-op. _refillStarved names the dry run for
  // the step caller.
  if (noRock && held() - before < 8 && Date.now() < end - 7000) {
    const rmem = memOf(state);
    // Pick-reach strip around the CURRENT spot — the pole top or the
    // backtrack cell — under the wall dig's own rules (PREFERRED rock, no
    // hot neighbor, never the cell under the boots). No stepping: the
    // anchors were chosen so the mass is already inside 4.2m.
    const stripHere = async (dyLo, dyHi, rad, stopBefore) => {
      let n = 0;
      while (Date.now() < end - stopBefore && held() < want) {
        const me = bot.entity?.position;
        if (!me || bot.entity?.isInLava) break;
        const bx = Math.floor(me.x);
        const by = Math.floor(me.y);
        const bz = Math.floor(me.z);
        const cands = [];
        for (let dy = dyLo; dy <= dyHi; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            for (let dz = -rad; dz <= rad; dz++) {
              if (dx === 0 && dz === 0 && dy <= 0) continue; // own column/floor
              const x = bx + dx;
              const y = by + dy;
              const z = bz + dz;
              if (dist3(me, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > 4.2) continue;
              const b = blockAt(bot, x, y, z);
              if (!b || !PREFERRED.test(b.name || "") || !diggable(b)) continue;
              if (hotNeighbor(x, y, z)) continue;
              cands.push({ x, y, z, d: dist3(me, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) });
            }
          }
        }
        if (!cands.length) break;
        cands.sort((a, c2) => a.d - c2.d);
        let dug = 0;
        for (const c of cands) {
          if (Date.now() > end - 1000 || held() >= want) break;
          const live = blockAt(bot, c.x, c.y, c.z);
          if (!live || !PREFERRED.test(live.name || "") || !diggable(live) || hotNeighbor(c.x, c.y, c.z)) continue;
          if (await digSolid(bot, mcData, c.x, c.y, c.z, end)) {
            dug += 1;
            n += 1;
          }
        }
        if (!dug) break;
      }
      return n;
    };
    // ceilingPoke: the climb spends ~10 pole blocks — under 14 in the bag
    // the retreat below is the cheaper escape. _workY is the travel
    // horizon pin, not a dig veto — a y=104 pin would refuse the pole that
    // reaches 114, so it is lifted for this one climb and restored after.
    if (held() >= 14 && coverItem(bot)) {
      const p0 = bot.entity?.position;
      const pkd = rmem._pokeDead;
      if (p0 && Math.floor(p0.y) < 114 && (!pkd || distH(p0, pkd) > 24)) {
        const sWY = rmem._workY;
        const sRM = rmem._riseMiss;
        delete rmem._workY;
        rmem._riseMiss = 0;
        const rose = await poleUp(bot, mcData, state, Math.min(end - 4200, Date.now() + 11000), Math.min(Math.floor(p0.y) + 14, 118), 14).catch(() => 0);
        if (sWY === undefined) delete rmem._workY;
        else rmem._workY = sWY;
        rmem._riseMiss = sRM;
        const p1 = bot.entity?.position;
        if (rose > 0 && p1 && p1.y > p0.y + 0.5) {
          moved = true;
          log?.(`[nether] ceilingPoke y=${Math.floor(p0.y)}->${Math.floor(p1.y)}`);
          const mined = await stripHere(0, 3, 4, 3200);
          if (mined > 0) log?.(`[nether] ceilingPoke +${mined} ceiling blocks`);
          else rmem._pokeDead = { x: p0.x, z: p0.z }; // bare dome — don't re-pole here
          // Dig the pole column back down: the placed blocks bank straight
          // into stock and the bot lands on its own deck, not a 10m drop.
          while (Date.now() < end - 900) {
            const me = bot.entity?.position;
            if (!me || me.y <= p0.y + 0.4) break;
            const x = Math.floor(me.x);
            const y = Math.floor(me.y);
            const z = Math.floor(me.z);
            if (!diggable(blockAt(bot, x, y - 1, z))) break;
            if (!(await digSolid(bot, mcData, x, y - 1, z, end))) break;
            await sleep(160);
          }
        }
      }
    }
    // retreatToRock: the road in _bridgeBacktrack is the proven floor —
    // walk it tail-first (one recorded hop per goto, floor re-vetted per
    // cell) to the newest cell with >=4 diggable rocks in a 4m sphere,
    // strip there, then mark this beam dead — the bare deck IS the beam's
    // output. Even finding nothing marks the beam: a starved deck must
    // never loop.
    if (held() - before < 8 && Date.now() < end - 3500) {
      const bt = Array.isArray(rmem._bridgeBacktrack) ? rmem._bridgeBacktrack : [];
      const btSet = new Set();
      for (const c of bt) if (c) btSet.add(`${c.x},${c.y},${c.z}`);
      const rockNear = (cx, fy, cz) => {
        let n = 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            for (let dz = -4; dz <= 4; dz++) {
              if (dx * dx + dy * dy + dz * dz > 16) continue;
              if (btSet.has(`${cx + dx},${fy + dy},${cz + dz}`)) continue;
              const b = blockAt(bot, cx + dx, fy + dy, cz + dz);
              if (b && PREFERRED.test(b.name || "") && diggable(b) && (n += 1) >= 4) return true;
            }
          }
        }
        return false;
      };
      let walked = 0;
      let dugRock = 0;
      // Start at the recorded cell nearest the bot, not the raw tail: a
      // second retreat call finds it mid-road, and tail-first would walk
      // it back TOWARD the dead end before turning around.
      let i0 = bt.length - 1;
      const me0 = bot.entity?.position;
      if (me0 && bt.length) {
        let bd = Infinity;
        for (let i = bt.length - 1; i >= 0; i--) {
          const c = bt[i];
          if (!c) continue;
          const d = distH(me0, { x: c.x + 0.5, z: c.z + 0.5 });
          if (d < bd) {
            bd = d;
            i0 = i;
          }
        }
        if (bd > 8) i0 = bt.length - 1; // off the road — tail-first it is
      }
      for (let i = i0; i >= 0 && Date.now() < end - 3200; i--) {
        const c = bt[i];
        const me = bot.entity?.position;
        if (!c || !me) break;
        if (distH(me, { x: c.x + 0.5, z: c.z + 0.5 }) > 48) break;
        if (!standableFloor(blockAt(bot, c.x, c.y, c.z))) {
          // iter32b run-40: the road fell through a deckroll hole — the
          // island beyond is unreachable unless the cell the bot itself
          // laid gets re-placed. One retry, then break.
          const item = pickBridgeItem(bot, true) || coverItem(bot);
          if (!item || !(await placeIntoCell(bot, item, c.x, c.y, c.z))) break;
          if (!standableFloor(blockAt(bot, c.x, c.y, c.z))) break;
        }
        const mass = rockNear(c.x, c.y + 1, c.z);
        const onIt = Math.floor(me.x) === c.x && Math.floor(me.z) === c.z && Math.floor(me.y) === c.y + 1;
        if (!onIt) {
          if (!(await plugLavaNear(bot, c.x, c.y + 1, c.z, 16, end))) break;
          // Sneak held over the hop — the 1-wide deck is the only floor a
          // path overshoot could carry the bot off of.
          try {
            bot.setControlState("sneak", true);
          } catch {
            /* controls gone */
          }
          const okG = await safeGoto(bot, mcData, c.x, c.y + 1, c.z, 1, end).catch(() => false);
          const np = bot.entity?.position;
          if (!okG || !np || Math.floor(np.x) !== c.x || Math.floor(np.z) !== c.z || Math.floor(np.y) !== c.y + 1) break;
          walked += 1;
          moved = true;
        }
        if (mass) {
          dugRock = await stripHere(0, 2, 5, 1200);
          break;
        }
      }
      if (walked > 0 || dugRock > 0) log?.(`[nether] retreatToRock ${walked} cells +${dugRock}`);
      const pp = bot.entity?.position;
      if (pp) {
        rmem._beamDead = rmem._beamDead || {};
        rmem._beamDead[`${axisOf(state) || "x"},${signOf(state)}`] = { x: pp.x, z: pp.z };
        beamMarked = true;
        escalateRoof(rmem);
        rotateBeam(bot, rmem); // the dead-beam pick — its plain path is turn90+commit
      }
    }
  }
  // iter39 run-51 (38,72,10): the lava-seep basin trap — cands:0, deck
  // road 7 cells inside the same pocket, retreatToRock walks nothing, and
  // the beam rotation cycles x/z forever inside the basin. The bridgeBacktrack
  // road is short, but _safeTrail (iter37a) reaches back past the basin
  // entry. Deep-trailback: tail-first, dig-assisted, up to 24 cells, until
  // a cell with a real resupply mass (>=4 clean diggable rocks in 4m) —
  // the basin fringe never qualifies, the shaft approach does.
  // iter40b run-54: retreatToRock marks the beam UNCONDITIONALLY — even
  // when it walks zero cells — so gating on !beamMarked starved this leg
  // forever (0 firings in 10min). The trail walk is the complement of the
  // beam mark, not a duplicate of it: fire whenever the pocket is dry.
  if (noRock && held() - before < 8 && Date.now() < end - 6000) {
    const tmem = memOf(state);
    const tp0 = bot.entity?.position;
    if (tp0) noteTrapZone(tmem, Math.floor(tp0.x), Math.floor(tp0.z)); // iter40: the starved pocket is a region trap
    const trail = Array.isArray(tmem._safeTrail) ? tmem._safeTrail : [];
    const rockMass = (cx, fy, cz) => {
      let n = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          for (let dz = -4; dz <= 4; dz++) {
            if (dx * dx + dy * dy + dz * dz > 16) continue;
            const b = blockAt(bot, cx + dx, fy + dy, cz + dz);
            if (b && PREFERRED.test(b.name || "") && diggable(b) && !hotNeighbor(cx + dx, fy + dy, cz + dz) && (n += 1) >= 4) return true;
          }
        }
      }
      return false;
    };
    let tbWalk = 0;
    try {
      bot.setControlState("sneak", true);
    } catch {
      /* controls gone */
    }
    for (let i = trail.length - 1; i >= 0 && tbWalk < 24 && Date.now() < end - 3500; i--) {
      const c = trail[i];
      const me = bot.entity?.position;
      if (!c || !me) break;
      if (Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z) < 1.5) continue; // already here
      if (Math.abs(c.y - Math.floor(me.y)) > 2) continue;
      if (cellHazard(bot, c.x, c.y, c.z)) break; // hot road cell — the basin wins this direction
      let blocked = false;
      for (const dy of [0, 1]) {
        const b = blockAt(bot, c.x, c.y + dy, c.z);
        if (b && !isAir(b) && b.boundingBox === "block") {
          if (!(await digSolid(bot, mcData, c.x, c.y + dy, c.z, end).catch(() => false))) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked || !standableFloor(blockAt(bot, c.x, c.y - 1, c.z))) continue;
      const hopDl = Math.min(end - 2500, Date.now() + 1500);
      const ok = await safeGoto(bot, mcData, c.x + 0.5, c.y, c.z + 0.5, 0.8, hopDl).catch(() => false);
      if (!ok) {
        try {
          if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(c.x + 0.5, c.y + 0.8, c.z + 0.5), true);
          bot.setControlState("forward", true);
          if (c.y > Math.floor(me.y)) bot.setControlState("jump", true);
        } catch {
          /* controls gone */
        }
        await sleep(400);
        try {
          bot.setControlState("forward", false);
          bot.setControlState("jump", false);
        } catch {
          /* controls gone */
        }
      }
      const q = bot.entity?.position;
      if (q && Math.hypot(q.x - c.x - 0.5, q.z - c.z - 0.5) < 1.5) {
        tbWalk += 1;
        moved = true;
        if (rockMass(c.x, c.y, c.z)) break; // resupply mass reached — the next refill dig is rich here
      } else break;
    }
    try {
      bot.setControlState("sneak", false);
    } catch {
      /* controls gone */
    }
    if (tbWalk > 0) {
      log?.(`[nether] deepTrailback ${tbWalk} cells`);
      beamMarked = true; // handled — and the rotation below already happened or follows
      const pp2 = bot.entity?.position;
      if (pp2) {
        tmem._beamDead = tmem._beamDead || {};
        tmem._beamDead[`${axisOf(state) || "x"},${signOf(state)}`] = { x: pp2.x, z: pp2.z };
        escalateRoof(tmem);
        rotateBeam(bot, tmem);
      }
    }
  }
  // A starved refill that already rotated the beam (retreat) doesn't ask
  // the caller to mark it again — the flag means "dry AND unhandled".
  state._refillStarved = !!(noRock && held() - before < 8 && !beamMarked);
  if (moved) halt(bot);
  await sleep(350); // let the last drops land before counting
  const gained = Math.max(0, held() - before);
  const mem = memOf(state);
  mem._refillGained = (mem._refillGained || 0) + gained;
  if (gained > 0) log?.(`[nether] refilled ${gained} bridge blocks`);
  return gained;
}

function swordItem(bot) {
  const items = invItems(bot);
  return (
    items.find((i) => i?.name === "iron_sword") ||
    items.find((i) => i?.name === "diamond_sword") ||
    items.find((i) => /_sword$/.test(i?.name || "")) ||
    items.find((i) => /_axe$/.test(i?.name || "")) ||
    null
  );
}

function netherRecoveryFood(bot) {
  const items = invItems(bot);
  const ready =
    items.find((i) => /^(cooked_|baked_potato|bread|golden_carrot|pumpkin_pie|mushroom_stew|beetroot_soup|rabbit_stew)/.test(i?.name || "")) ||
    items.find((i) => /^(apple|carrot|potato|melon_slice|sweet_berries|glow_berries)$/.test(i?.name || "")) ||
    null;
  if (ready) return ready;
  if (Number(bot?.health ?? 20) > 10) return null;
  return items.find((i) => /^(porkchop|beef|mutton|rabbit|cod|salmon)$/.test(i?.name || "")) || null;
}

async function eatNetherRecoveryFood(bot) {
  const food = netherRecoveryFood(bot);
  if (!food || typeof bot.consume !== "function" || bot?._eating) return false;
  const before = Number(bot.food ?? 0);
  try {
    bot.deactivateItem?.();
  } catch {}
  try {
    if (typeof bot.equip === "function" && bot.heldItem?.name !== food.name) await bot.equip(food, "hand");
    const r = await consumeFood(bot, food);
    return r?.ok === true || Number(bot.food ?? before) > before;
  } catch {
    return false;
  }
}

async function eatCookedPorkchop(bot) {
  const food = invItems(bot).find((i) => i?.name === "cooked_porkchop");
  if (!food || typeof bot.consume !== "function") return false;
  try {
    bot._eating = true;
    try {
      bot.deactivateItem?.();
    } catch {
      /* not using */
    }
    if (typeof bot.equip === "function") await bot.equip(food, "hand");
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), 2800);
    });
    const consumeP = Promise.resolve()
      .then(() => bot.consume())
      .then(() => "done")
      .catch(() => "error");
    const outcome = await Promise.race([consumeP, timeout]).finally(() => clearTimeout(timer));
    if (outcome === "timeout") {
      try {
        bot.deactivateItem?.();
      } catch {
        /* already idle */
      }
    }
    return outcome === "done";
  } catch {
    return false;
  } finally {
    bot._eating = false;
  }
}

function rodDrop(e) {
  if (!e?.position) return false;
  const n = entName(e);
  if (n !== "item" && n !== "item_entity") return false;
  try {
    const item = e.getDroppedItem?.() || e.item || null;
    return item?.name === "blaze_rod";
  } catch {
    return false;
  }
}

function farmDone(log, message, rods) {
  log?.(`[blaze] ${message}`);
  return {
    ok: true,
    phase: "blaze",
    message,
    milestone: rods >= 7 ? "BLAZE_RODS" : "BLAZE_FIGHT",
  };
}

const BLAZE_FARM_NOOP_COOLDOWN_MS = 20000;

function blazeFarmNoopKey(target) {
  if (target?.id != null) return `blaze:${target.id}`;
  const p = target?.position;
  if (p) return `blaze-pos:${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  return "none";
}

function blazeFarmNoopActive(fmem, now = Date.now()) {
  return (fmem?._blazeFarmNoop?.until || 0) > now;
}

function blazeFarmNoopBlocked(fmem, bot, target, camping) {
  const rec = fmem?._blazeFarmNoop;
  if (!blazeFarmNoopActive(fmem) || rec.key !== blazeFarmNoopKey(target)) return false;
  return true;
}

function blazeFarmNoteNoop(fmem, bot, target, travel, swings, camping, hits = 0) {
  if (!fmem || typeof fmem !== "object") return { noop: false, hard: false };
  const key = blazeFarmNoopKey(target);
  if (camping || hits > 0) {
    if (fmem._blazeFarmNoop?.key === key) delete fmem._blazeFarmNoop;
    return { noop: false, hard: false };
  }
  const now = Date.now();
  let rec = fmem._blazeFarmNoop;
  if (!rec || rec.key !== key || now - (rec.at || 0) > 30000) {
    rec = fmem._blazeFarmNoop = { key, n: 0, travel: 0, futile: 0, at: 0, until: 0 };
  }
  if (swings > 0) {
    rec.futile = (rec.futile || 0) + 1;
    rec.at = now;
    if (rec.futile >= 3) {
      rec.futile = 0;
      rec.reason = "futile";
      rec.until = now + BLAZE_FARM_NOOP_COOLDOWN_MS;
      return { noop: true, hard: true };
    }
    return { noop: false, hard: false };
  }
  rec.futile = 0;
  rec.travel = (rec.travel || 0) + Math.max(0, travel || 0);
  if (rec.travel >= 1.5) {
    delete fmem._blazeFarmNoop;
    return { noop: false, hard: false };
  }
  rec.n = (rec.n || 0) + 1;
  rec.at = now;
  if (rec.n >= 3) {
    rec.n = 0;
    rec.travel = 0;
    rec.reason = "noop";
    rec.until = now + BLAZE_FARM_NOOP_COOLDOWN_MS;
    return { noop: true, hard: true };
  }
  return { noop: true, hard: false };
}

async function pickupRod(bot, mcData, deadline) {
  const me = bot.entity.position;
  let best = null;
  let bestD = 8;
  for (const e of Object.values(bot.entities || {})) {
    if (!rodDrop(e)) continue;
    const d = dist3(me, e.position);
    if (d <= bestD) {
      bestD = d;
      best = e;
    }
  }
  if (!best) return false;
  const x = Math.floor(best.position.x);
  const y = Math.floor(best.position.y);
  const z = Math.floor(best.position.z);
  if (lavaGoal(bot, x, y, z)) return false;
  const floor = blockAt(bot, x, y - 1, z);
  if (!standableFloor(floor)) return false;
  if ((me.y | 0) - y > 3) return false;
  return safeGoto(bot, mcData, x, y, z, 0.8, deadline);
}

function standSpot(bot, spawnerPos) {
  const me = bot.entity.position;
  let dx = me.x - spawnerPos.x;
  let dz = me.z - spawnerPos.z;
  let h = Math.hypot(dx, dz);
  if (h < 0.75) {
    dx = 1;
    dz = 0;
    h = 1;
  }
  const sx = spawnerPos.x;
  const sz = spawnerPos.z;
  const sy = Math.floor(me.y);
  const angles = [0, 25, -25, 50, -50, 80, -80, 180];
  for (const dist of [5, 4, 6]) {
    for (const deg of angles) {
      const a = Math.atan2(dz, dx) + (deg * Math.PI) / 180;
      const x = Math.round(sx + Math.cos(a) * dist);
      const z = Math.round(sz + Math.sin(a) * dist);
      if (x === Math.floor(sx) && z === Math.floor(sz)) continue;
      if (lavaGoal(bot, x, sy, z)) continue;
      if (cellHazard(bot, x, sy, z)) continue;
      const floor = blockAt(bot, x, sy - 1, z);
      const feet = blockAt(bot, x, sy, z);
      const head = blockAt(bot, x, sy + 1, z);
      if (!standableFloor(floor)) continue;
      if (feet && feet.boundingBox === "block") continue;
      if (head && head.boundingBox === "block") continue;
      if (!pathStandable(bot, Math.floor(me.x), sy, Math.floor(me.z), x, sy, z)) continue;
      return { x, y: sy, z };
    }
  }
  return null;
}

async function placePillar(bot, mcData, spawnerPos, deadline) {
  // blast-firm first — the camp takes blaze fireballs, netherrack pops
  const mat = pickBridgeItem(bot, true);
  if (!mat) return 0;
  const me = bot.entity.position;
  const sx = Math.floor(spawnerPos.x);
  const sz = Math.floor(spawnerPos.z);
  const mx = Math.floor(me.x);
  const my = Math.floor(me.y);
  const mz = Math.floor(me.z);
  const dx = sx - mx;
  const dz = sz - mz;
  const h = Math.hypot(dx, dz) || 1;
  const step = Math.min(2, Math.max(1, Math.floor(h) - 2));
  let px = Math.round(mx + (dx / h) * step);
  let pz = Math.round(mz + (dz / h) * step);
  if (px === mx && pz === mz) {
    px = mx + Math.sign(dx || 1);
    pz = mz + (dx ? 0 : Math.sign(dz || 1));
  }
  if (px === sx && pz === sz) return 0;
  const columns = [
    [px, pz],
    [px + (dz !== 0 ? Math.sign(dz) : 0), pz + (dx !== 0 ? Math.sign(dx) : 0)],
  ];
  let calls = 0;
  for (const [cx, cz] of columns) {
    if (calls >= 4) break;
    if (cx === mx && cz === mz) continue;
    if (cx === sx && cz === sz) continue;
    for (const dy of [0, 1]) {
      if (calls >= 4) break;
      if (Date.now() > deadline - 800) return calls;
      const ty = my + dy;
      const at = blockAt(bot, cx, ty, cz);
      if (at && !isAir(at)) continue;
      const under = blockAt(bot, cx, ty - 1, cz);
      if (!under || isAir(under) || hotKind(under) || under.boundingBox === "empty") continue;
      calls += 1;
      await executeAction(
        bot,
        { type: "place", item: mat.name, x: cx, y: ty, z: cz, face: "top" },
        mcData
      ).catch(() => ({ ok: false }));
    }
  }
  return calls;
}

// One guarded place call: the reference cell must be a solid neighbor of
// the target inside arm's reach — the place action walks to far refs on an
// unguarded path, so the reach is enforced here. Returns true when the
// cell ends up filled (by us or already).
async function placeCellOn(bot, mcData, matName, tx, ty, tz, rx, ry, rz, deadline) {
  if (Date.now() > deadline - 600) return false;
  const me = bot.entity?.position;
  if (!me) return false;
  if (Math.hypot(rx + 0.5 - me.x, ry + 0.5 - me.y, rz + 0.5 - me.z) > 4.0) return false;
  const t = blockAt(bot, tx, ty, tz);
  if (t && !isAir(t)) return true;
  const r = blockAt(bot, rx, ry, rz);
  if (!r || isAir(r) || r.boundingBox !== "block" || hotKind(r)) return false;
  const dx = tx - rx;
  const dy = ty - ry;
  const dz = tz - rz;
  const face =
    dy === 1 ? "top" : dy === -1 ? "bottom" :
    dx === 1 ? "east" : dx === -1 ? "west" :
    dz === 1 ? "south" : "north";
  const res = await executeAction(
    bot,
    { type: "place", item: matName, x: tx, y: ty, z: tz, face },
    mcData
  ).catch(() => ({ ok: false }));
  const now = blockAt(bot, tx, ty, tz);
  return res?.ok !== false && !!(now && !isAir(now));
}

// The camp cover is a column AND a canopy: the column eats the flat
// fireball lane, the roof at head+2 kills the high arc. Canopy cells only
// hang off a solid side face or the column's own top — a lone floating
// cube has no place reference — so the roof grows out from the pillar cap
// back over the bot's head. Never spends on a cell already covered.
async function placeCanopy(bot, mcData, spawnerPos, deadline) {
  const mat = pickBridgeItem(bot, true);
  if (!mat || !spawnerPos) return 0;
  const me = bot.entity?.position;
  if (!me) return 0;
  const mx = Math.floor(me.x);
  const my = Math.floor(me.y);
  const mz = Math.floor(me.z);
  const dx = Math.floor(spawnerPos.x) - mx;
  const dz = Math.floor(spawnerPos.z) - mz;
  const ux = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0;
  const uz = ux === 0 ? Math.sign(dz) : 0;
  if (!ux && !uz) return 0;
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block" && !hotKind(b));
  // The pillar the camp just laid sits 1-2 cells toward the spawner with
  // a solid feet/head block; absent that, start the roof one cell out.
  let col = null;
  for (let i = 1; i <= 2; i++) {
    if (solid(blockAt(bot, mx + ux * i, my, mz + uz * i)) || solid(blockAt(bot, mx + ux * i, my + 1, mz + uz * i))) {
      col = [mx + ux * i, mz + uz * i];
      break;
    }
  }
  if (!col) col = [mx + ux, mz + uz];
  // Roof lane at y+2: from the pillar cell back to over the bot's head.
  // Each cell's reference is the block under it (pillar top) or the solid
  // lane cell just laid toward the pillar.
  const lane = [];
  let lx = col[0];
  let lz = col[1];
  lane.push([lx, lz]);
  while ((lx !== mx || lz !== mz) && lane.length < 4) {
    if (lx !== mx) lx -= ux;
    else lz -= uz;
    lane.push([lx, lz]);
  }
  let placed = 0;
  for (const [tx, tz] of lane) {
    if (placed >= 3 || Date.now() > deadline - 800) break;
    const t = blockAt(bot, tx, my + 2, tz);
    if (t && !isAir(t)) continue; // roof cell already exists — never spend
    let done = false;
    if (solid(blockAt(bot, tx, my + 1, tz))) {
      done = await placeCellOn(bot, mcData, mat.name, tx, my + 2, tz, tx, my + 1, tz, deadline);
    }
    if (!done) {
      for (const [fx, fz] of [[ux, uz], [uz, -ux], [-uz, ux], [-ux, -uz]]) {
        if (!fx && !fz) continue;
        const ref = blockAt(bot, tx + fx, my + 2, tz + fz);
        if (!solid(ref)) continue;
        done = await placeCellOn(bot, mcData, mat.name, tx, my + 2, tz, tx + fx, my + 2, tz + fz, deadline);
        if (done) break;
      }
    }
    if (done) placed += 1;
  }
  return placed;
}

// Volley cover: face the threat and raise the off-hand shield — the block
// stays up through the fireball flight. Best-effort; no shield, no hold.
async function holdShield(bot, ent) {
  if (!ent?.position) return false;
  if (bot.inventory?.slots?.[45]?.name !== "shield") await equipBestShield(bot).catch(() => false);
  if (bot.inventory?.slots?.[45]?.name !== "shield") return false;
  try {
    if (typeof bot.lookAt === "function") {
      const p = ent.position;
      const aim = typeof p.offset === "function" ? p.offset(0, 1.2, 0) : new Vec3(p.x, p.y + 1.2, p.z);
      await bot.lookAt(aim, true);
    }
    activateShieldOnce(bot, true);
    return true;
  } catch {
    return false;
  }
}

function legacyWornArmorPoints(bot) {
  try {
    return armorPoints([5, 6, 7, 8].map((slot) => bot?.inventory?.slots?.[slot]).filter(Boolean));
  } catch {
    return 0;
  }
}

function legacyBlazeHurtNow(bot, hp0, hurtAt0) {
  const hp = Number(bot?.health ?? hp0);
  return hp <= 15 || hp < hp0 - 0.05 || Number(bot?._lastHurtAt || 0) > hurtAt0;
}

async function legacyBlazeAbort(bot, ent, reason, log, rods) {
  await holdShield(bot, ent);
  halt(bot);
  return farmDone(log, `blaze abort ${reason}`, rods);
}

async function legacyBlazeSafeGoto(bot, mcData, x, y, z, range, deadline, ent) {
  const hp0 = Number(bot?.health ?? 20);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  let tripped = false;
  const watch = setInterval(() => {
    if (!legacyBlazeHurtNow(bot, hp0, hurtAt0)) return;
    tripped = true;
    try {
      halt(bot);
      bot.pathfinder?.setGoal?.(null);
    } catch {}
    void holdShield(bot, ent);
  }, 70);
  if (watch.unref) watch.unref();
  try {
    const ok = await safeGoto(bot, mcData, x, y, z, range, deadline);
    return { ok, aborted: tripped || legacyBlazeHurtNow(bot, hp0, hurtAt0) };
  } finally {
    clearInterval(watch);
  }
}

function legacyBlazeRushBlockReason(bot, blazes, spawner) {
  const me = bot?.entity?.position;
  if (!me) return null;
  if (spawner && dist3(me, spawner) < 3.45) return "spawner-core";
  const close = (blazes || []).filter((b) => b?.position && dist3(me, b.position) <= 8 && Math.abs((b.position.y ?? me.y) - me.y) <= 3);
  if (close.length >= 2 && legacyWornArmorPoints(bot) <= 0) return "pack-no-armor";
  return null;
}

// Highest tier first — the wither trade wants the biggest blade in the
// bag; farmBlazeStep's "iron or best" list reads the same bag backward.
function bestSword(bot) {
  const items = invItems(bot);
  for (const n of ["netherite_sword", "diamond_sword", "iron_sword", "stone_sword", "golden_sword", "wooden_sword"]) {
    const it = items.find((i) => i?.name === n);
    if (it) return it;
  }
  return items.find((i) => /_sword$/.test(i?.name || "")) || null;
}

// iter103: a one-cell guarded structure approach. fortressApproach's long
// verified hop is deliberately conservative; when it refuses, this helper may
// still make exactly one safe cell of progress. It never tunnels through hot
// cells, never digs carve-proof blocks, never bridges a column that scans as
// lava/void, and prefers a plain open walk over digging or spending blocks.
function approachNoDigName(name) {
  return /^(bedrock|spawner|trial_spawner|chest|barrel|shulker|obsidian|crying_obsidian|nether_portal|portal|end_portal|end_portal_frame|lava|flowing_lava|water|flowing_water|fire|soul_fire|magma_block|command_block|structure_block|jigsaw)$/.test(String(name || ""));
}

function approachDiggable(block) {
  const n = block?.name || "";
  if (!block || isAir(block) || block.boundingBox !== "block") return false;
  if (approachNoDigName(n) || block.diggable === false) return false;
  // The approach is a 1x2 probe through natural crust or fortress brickwork,
  // not a quarry: keep the material class narrow and never open ore/loot.
  return /^(netherrack|basalt|smooth_basalt|blackstone|nether_bricks|red_nether_bricks|nether_brick_stairs|red_nether_brick_stairs|nether_brick_fence|nether_brick_wall|nether_brick_slab|red_nether_brick_slab)$/.test(n);
}

function approachHotNeighbor(bot, x, y, z) {
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
    if (hotKind(blockAt(bot, x + dx, y + dy, z + dz))) return true;
  }
  return false;
}

function approachStepCandidates(me, target) {
  // Block positions are integer cell origins; comparing them with the bot's
  // centered x.5/z.5 otherwise invents a half-block lateral bearing. Entity
  // positions are already fractional and must be used exactly as-is.
  const tx = Number.isFinite(target.x) && Math.abs(target.x - Math.round(target.x)) < 1e-6 ? Math.floor(target.x) + 0.5 : target.x;
  const tz = Number.isFinite(target.z) && Math.abs(target.z - Math.round(target.z)) < 1e-6 ? Math.floor(target.z) + 0.5 : target.z;
  const dx = tx - me.x;
  const dz = tz - me.z;
  const ux = Math.abs(dx) > 0.35 ? Math.sign(dx) : 0;
  const uz = Math.abs(dz) > 0.35 ? Math.sign(dz) : 0;
  // Cardinal components lead: inside solid mass a diagonal dig is often
  // uncornerable even when both component walls are drillable. The diagonal
  // and the rotated ±90° alternatives remain as bypasses, then true backward
  // legs last — they are only for rounding a local hazard, never the default.
  const raw = !ux && !uz
    ? [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    : [
      [ux, 0],
      [0, uz],
      [ux, uz],
      [ux, -uz],
      [-uz, ux],
      [uz, -ux],
      [-ux, uz],
      [-ux, 0],
      [0, -uz],
      [-ux, -uz],
    ];
  const out = [];
  const seen = new Set();
  for (const [x, z] of raw) {
    if (!x && !z) continue;
    const k = `${x},${z}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const dot = x * dx + z * dz;
    out.push({ x, z, dot });
  }
  // Keep this deliberate order. A raw dot-product sort puts the diagonal
  // first, and inside a solid mass that means carving an uncornerable pocket
  // before the cardinal tunnel that can actually be entered.
  return out;
}

// Guarded open-gap bridge support. This is deliberately separate from the
// roof highway deck: fortressMicroStep may cross a cave_air tear only one
// verified cardinal cube at a time, only from a solid under-block face, only
// in sneak, and never with gravel/sand/soul-sand. The run cap is a second
// failure stop — sideways bridge drift that stops closing on the target is
// treated as void, not as a license to deck into the lava ocean.
const APPROACH_BRIDGE_MATS = [
  "cobbled_deepslate",
  "cobblestone",
  "blackstone",
  "basalt",
  "polished_basalt",
  "nether_bricks",
  "red_nether_bricks",
  "netherrack",
];
const APPROACH_BRIDGE_MAX = 14;
const APPROACH_VETO_MS = 90000;
const APPROACH_BRIDGE_THREAT = /^(ghast|blaze|skeleton|wither_skeleton|piglin|piglin_brute|hoglin|zoglin|magma_cube)$/;
const APPROACH_PLACE_CALL_MS = 750;
const APPROACH_PLACE_TOTAL_MS = 2600;

function approachScaledMs(ms) {
  return process.env.SELFTEST_FAST === "1" ? Math.max(35, Math.ceil(ms / 20)) : ms;
}

// mineflayer place/equip calls wait on server acks. A refused edge click can
// otherwise pin one micro-candidate for tens of seconds; bounding the wait
// never weakens the verification below — the world is still re-read before
// any movement — it only lets the next independently vetted candidate run.
async function approachTimed(fn, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve("__approach_timeout__"), Math.max(20, ms));
    if (timer.unref) timer.unref();
  });
  const raced = await Promise.race([
    Promise.resolve()
      .then(fn)
      .then((value) => ({ value }))
      .catch((error) => ({ error })),
    timeout,
  ]);
  if (timer) clearTimeout(timer);
  return raced === "__approach_timeout__" ? { timeout: true } : raced;
}

function approachPlaceBudgetEnd(ms = APPROACH_PLACE_TOTAL_MS) {
  return Date.now() + approachScaledMs(ms);
}

function approachPlaceCallMs(remaining = APPROACH_PLACE_CALL_MS) {
  return Math.max(35, Math.min(approachScaledMs(APPROACH_PLACE_CALL_MS), remaining));
}

function approachBridgeItem(bot) {
  const items = invItems(bot);
  for (const name of APPROACH_BRIDGE_MATS) {
    const it = items.find((i) => i?.name === name && (i.count || 0) > 0);
    if (it) return it;
  }
  return null;
}

function approachBridgeDist(bot, target) {
  const me = bot?.entity?.position;
  if (!me || !target) return Infinity;
  return Math.hypot((target.x || 0) - me.x, (target.z || 0) - me.z);
}

function approachBridgeRec(bot, target) {
  const key = `${Math.floor(target?.x ?? 0)},${Math.floor(target?.y ?? 0)},${Math.floor(target?.z ?? 0)}`;
  const d = approachBridgeDist(bot, target);
  let rec = bot?._approachBridge;
  if (!rec || rec.key !== key) rec = bot._approachBridge = { key, count: 0, bestD: d };
  rec.bestD = Math.min(Number.isFinite(rec.bestD) ? rec.bestD : d, d);
  return rec;
}

function approachBridgeAllowed(bot, target) {
  const rec = approachBridgeRec(bot, target);
  const d = approachBridgeDist(bot, target);
  if ((rec.count || 0) >= APPROACH_BRIDGE_MAX) return false;
  // A short sideways jog is legitimate around a fin; sustained outward deck
  // growth is the classic lava-ocean mistake and terminates the line.
  if ((rec.count || 0) >= 4 && d > (rec.bestD || d) + 3) return false;
  return true;
}

function approachTargetMemoryKey(bot, target) {
  const me = bot?.entity?.position;
  const ty = Number.isFinite(target?.y) ? Math.floor(target.y) : Math.floor(me?.y ?? 0);
  return `${Math.floor(target?.x ?? 0)},${ty},${Math.floor(target?.z ?? 0)}`;
}

const APPROACH_HARD_REFUSAL_RE = /(?:no-safe-floor|no-safe-step|sealed-wall|walk-blocked|void-veto|bridge-place-fail|vertical-blocked|no-safe-descent|no-3d-progress|lava-blocked)/;
const APPROACH_DEMOTE_NO_PROGRESS_MS = 60000;
const APPROACH_DEMOTE_REFUSALS = 6;
const APPROACH_DEMOTE_QUIET_MS = 45000;
const APPROACH_DEMOTE_QUIET_STEPS = 25;
// A far same/upper cage behind a shelf wall is the iter122 bypass case:
// missing floor at the shelf lip is the probe being explored, not proof of
// a dead target. Give that probe its own exhaustion budget while keeping
// the ordinary six-refusal/45s demote for non-shelf voids and dead ends.
const APPROACH_SHELF_DEMOTE_REFUSALS = 12;
const APPROACH_SHELF_QUIET_MS = 90000;
const APPROACH_DEMOTE_MS = 180000;
const APPROACH_CUMULATIVE_BUDGET_MS = 105000;
const APPROACH_CUMULATIVE_GAP_MS = 30000;
const APPROACH_CUMULATIVE_DEMOTE_MS = 360000;
const APPROACH_CUMULATIVE_FAR_DEMOTE_MS = 120000;
// iter185: a solo (single known cage) cum-no-work-zone must not keep paying a
// full 120s before the retry. The first solo close-zone pass stays inside the
// iter171 contract (>90s, <=120s) at 95s; a repeat pass on the same key is a
// proven no-work cage and caps at 50s. Worlds that already know a second
// spawner keep the 360s/120s ladder untouched.
const APPROACH_CUMULATIVE_SOLO_FIRST_MS = 95000;
const APPROACH_CUMULATIVE_SOLO_REPEAT_MS = 50000;
const APPROACH_CUMULATIVE_SOLO_REGRESS_MS = 45000;
const APPROACH_CUMULATIVE_FAR_HD_M = 24;
const APPROACH_POST_DEMOTE_ANGLE_GRACE_MS = 20000;
const APPROACH_POST_DEMOTE_FAST_REFUSAL_MS = 1500;
const APPROACH_POST_DEMOTE_BACKOFF_REFUSALS = 3;
const APPROACH_WORK_ZONE_D3 = 14;
const APPROACH_WORK_ZONE_DY = 4;
const APPROACH_BUDGET_HORIZ_M = 14;
const APPROACH_BUDGET_HORIZ_STEP_M = 8;
const APPROACH_BUDGET_VERTICAL_STEP_M = 2.5;
const APPROACH_VERTICAL_CLOSURE_DY = 0.75;
const APPROACH_VERTICAL_CLOSURE_CREDIT_MS = 20000;
const APPROACH_VERTICAL_HORIZ_SLACK_M = 2;
const FAR_DESCENT_EDGE_TTL_MS = 90000;
const FAR_DESCENT_EDGE_SEEN_MS = 180000;
const FAR_DESCENT_TREAD_CAP_MS = 90000;
const FAR_DESCENT_MAX_D3_ROLLBACK = 1.5;
const APPROACH_REGRESS_D3 = 8;
const APPROACH_REGRESS_MS = 15000;
const APPROACH_REGRESS_RETURN_M = 1.5;
// A validated cage whose fight is already in contact range must not lose
// split5 ownership to a local one-cell placement/refusal failure. The zone
// is deliberately narrower than the generic 14m work-zone: inside 12m and
// on the cage level, combat proof resets the road-failure counters below.
const APPROACH_SPAWNER_COMBAT_ZONE_D3 = 12;
const APPROACH_SPAWNER_COMBAT_ZONE_DY = 4;
const APPROACH_SPAWNER_LOCAL_REFUSAL_RE = /(?:bridge-place-fail|no-safe-step|no-safe-floor)/;

function approachSpawnerCombatZone(bot, target, metrics = null) {
  const me = bot?.entity?.position;
  if (!me || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return false;
  const key = approachTargetMemoryKey(bot, target);
  if (!bot?._blazeSpawnerTargetKeys?.[key]) return false;
  const m = metrics || approachTargetMetrics(me, target);
  return !!m && m.d3 <= APPROACH_SPAWNER_COMBAT_ZONE_D3 && m.dy <= APPROACH_SPAWNER_COMBAT_ZONE_DY;
}

function approachResetCombatFailures(bot, target) {
  const me = bot?.entity?.position;
  const rec = approachLevelRecord(bot, target);
  if (!me || !rec) return false;
  const m = approachTargetMetrics(me, target);
  if (!m || !approachSpawnerCombatZone(bot, target, m)) return false;
  const now = Date.now();
  rec.bestH = m.hd;
  rec.misses = 0;
  rec.samples = [];
  rec.stuck = false;
  rec.hardFails = 0;
  rec.firstHardFailAt = 0;
  rec.lastImproveAt = now;
  rec.bestD3 = m.d3;
  rec.bestDy = m.dy;
  rec.budgetRefH = m.hd;
  rec.budgetRefDy = m.dy;
  rec.cumMs = 0;
  rec.cumLastAt = now;
  rec.regressSince = 0;
  rec.regressRefD3 = 0;
  rec.quietSteps = 0;
  rec.firstQuietAt = 0;
  rec.stallRefD = m.d3;
  rec.stallRefDy = m.dy;
  rec.stallRefH = m.hd;
  rec.stallRefAt = now;
  rec.enteredWorkZoneAt = now;
  rec.at = now;
  return true;
}

function approachSuppressLocalSpawnerDemote(bot, target, metrics, reason) {
  const why = String(reason || "");
  if (!APPROACH_SPAWNER_LOCAL_REFUSAL_RE.test(why)) return false;
  if (approachSpawnerCombatZone(bot, target, metrics)) return true;
  // iter200: a no-safe-floor bridge/stand failure on the platform approach
  // (12-16m out, y+4..5) is still local work for the remembered cage, not
  // proof it is dead. Only bare no-safe-floor widens; sealed-wall, void/lava
  // vetoes and the hard TTL path stay byte-for-byte.
  if (!/no-safe-floor/.test(why)) return false;
  const me = bot?.entity?.position;
  if (!me || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return false;
  if (!bot?._blazeSpawnerTargetKeys?.[approachTargetMemoryKey(bot, target)]) return false;
  const m = metrics || approachTargetMetrics(me, target);
  return !!m && m.hd <= 16 && m.dy <= 6;
}

function approachTargetMetrics(me, target) {
  if (!me || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  const tx = Math.floor(target.x) + 0.5;
  const ty = Number.isFinite(target.y) ? Math.floor(target.y) : me.y;
  const tz = Math.floor(target.z) + 0.5;
  const hd = Math.hypot(me.x - tx, me.z - tz);
  const dy = Math.abs(me.y - ty);
  const d3 = Math.hypot(me.x - tx, me.y - ty, me.z - tz);
  return { tx, ty, tz, hd, dy, d3, my: me.y };
}

function approachShelfBypassMetrics(m) {
  if (!m || !(m.hd > APPROACH_BUDGET_HORIZ_M)) return false;
  const by = Math.floor(m.my);
  const ty = Math.floor(m.ty);
  return ty + 1 >= by && by - 1 >= ty - 6;
}

function approachInWorkZone(m) {
  return !!m && m.d3 <= APPROACH_WORK_ZONE_D3 && m.dy <= APPROACH_WORK_ZONE_DY;
}

function approachRebaseAfterDemote(rec, m, now) {
  if (!rec || !m || !(rec.demotedUntil > 0) || now < rec.demotedUntil || rec.rebasedAfterDemote) return;
  rec.bestH = m.hd;
  rec.misses = 0;
  rec.samples = [];
  rec.stuck = false;
  rec.hardFails = 0;
  rec.firstHardFailAt = 0;
  rec.lastImproveAt = now;
  rec.bestD3 = m.d3;
  rec.bestDy = m.dy;
  rec.budgetRefH = m.hd;
  rec.budgetRefDy = m.dy;
  rec.cumMs = 0;
  rec.cumLastAt = now;
  rec.regressSince = 0;
  rec.regressRefD3 = 0;
  rec.quietSteps = 0;
  rec.firstQuietAt = 0;
  rec.stallRefD = m.d3;
  rec.stallRefDy = m.dy;
  rec.stallRefH = m.hd;
  rec.stallRefAt = now;
  rec.rebasedAfterDemote = true;
  rec.rebasedAt = now;
  rec.postDemoteFastFails = 0;
  rec.postDemoteLastRefusalAt = 0;
  rec.postDemoteLastX = 0;
  rec.postDemoteLastZ = 0;
  rec.postDemoteBackoffWanted = false;
  rec.postDemoteBackoffN = 0;
}

// Close cum-no-work keeps 360s only when another cage is already known.
// A single remembered key is a solo cage and caps at 120s. An empty box is
// not itself a solo proof: iter131 never writes the box but loads two
// spawner blocks, and that demote must stay >=300s. Far cages stay at 120s.
function approachRememberedSpawnerCount(bot) {
  const box = bot?._blazeSpawnerTargetKeys;
  if (box && typeof box === "object") {
    try {
      const n = Object.keys(box).length;
      if (n > 0) return n;
    } catch { /* unreadable box */ }
  }
  const me = bot?.entity?.position;
  const blockAt = bot?.blockAt;
  if (!me || typeof blockAt !== "function") return 0;
  const seen = new Set();
  const y0 = Math.floor(me.y) - 16;
  const y1 = Math.floor(me.y) + 8;
  const x0 = Math.floor(me.x) - 24;
  const x1 = Math.floor(me.x) + 24;
  const z0 = Math.floor(me.z) - 24;
  const z1 = Math.floor(me.z) + 24;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        let name = "";
        try { name = blockAt({ x, y, z })?.name || ""; } catch { name = ""; }
        if (!SPAWNER.test(name)) continue;
        seen.add(`${x},${y},${z}`);
        if (seen.size >= 2) return 2;
      }
    }
  }
  return seen.size;
}

function approachNoteCumulative(rec, m, now, active = true, bot = null, target = null) {
  if (!rec || !m) return rec;
  if (approachInWorkZone(m)) {
    rec.enteredWorkZoneAt = now;
    rec.cumMs = 0;
    rec.cumLastAt = now;
    rec.regressSince = 0;
    rec.budgetRefH = m.hd;
    rec.budgetRefDy = m.dy;
    rec.verticalRefDy = m.dy;
    rec.verticalPendingDy = 0;
    rec.verticalPendingAt = 0;
    return rec;
  }
  if (!active) return rec;
  if (!Number.isFinite(rec.budgetRefH)) rec.budgetRefH = m.hd;
  if (!Number.isFinite(rec.budgetRefDy)) rec.budgetRefDy = m.dy;
  const horizontalMilestone =
    rec.budgetRefH > APPROACH_BUDGET_HORIZ_M &&
    m.hd <= rec.budgetRefH - APPROACH_BUDGET_HORIZ_STEP_M;
  const verticalMilestone =
    m.hd <= APPROACH_BUDGET_HORIZ_M &&
    m.dy > APPROACH_WORK_ZONE_DY &&
    m.dy <= rec.budgetRefDy - APPROACH_BUDGET_VERTICAL_STEP_M;
  if (horizontalMilestone || verticalMilestone) {
    rec.cumMs = 0;
    rec.cumLastAt = now;
    rec.regressSince = 0;
    rec.budgetRefH = m.hd;
    rec.budgetRefDy = m.dy;
    rec.verticalRefDy = m.dy;
    rec.verticalPendingDy = 0;
    rec.verticalPendingAt = 0;
    rec.lastMilestoneAt = now;
  } else {
    const last = Number(rec.cumLastAt || 0);
    if (last > 0) {
      const gap = now - last;
      if (gap > 0) rec.cumMs = (rec.cumMs || 0) + Math.min(gap, APPROACH_CUMULATIVE_GAP_MS);
    }
    rec.cumLastAt = now;
    if (!Number.isFinite(rec.verticalRefDy)) rec.verticalRefDy = m.dy;
    const horizontalStable = m.hd <= (Number.isFinite(rec.budgetRefH) ? rec.budgetRefH : m.hd) + APPROACH_VERTICAL_HORIZ_SLACK_M;
    const closingVertical = horizontalStable && m.dy <= rec.verticalRefDy - APPROACH_VERTICAL_CLOSURE_DY;
    let confirmedVertical = false;
    if (closingVertical) {
      if (Number.isFinite(rec.verticalPendingDy) && rec.verticalPendingDy > 0 && m.dy <= rec.verticalPendingDy + 0.25) {
        confirmedVertical = true;
      } else {
        rec.verticalPendingDy = m.dy;
        rec.verticalPendingAt = now;
      }
    } else {
      if (Number.isFinite(rec.verticalPendingDy) && rec.verticalPendingDy > 0 && m.dy > rec.verticalPendingDy + 0.25) {
        rec.verticalPendingDy = 0;
        rec.verticalPendingAt = 0;
      }
      if (m.dy < rec.verticalRefDy) rec.verticalRefDy = m.dy;
    }
    if (confirmedVertical) {
      const farVerticalMilestone =
        m.hd > APPROACH_BUDGET_HORIZ_M &&
        rec.budgetRefDy > APPROACH_WORK_ZONE_DY &&
        m.dy <= rec.budgetRefDy - APPROACH_BUDGET_VERTICAL_STEP_M;
      if (farVerticalMilestone) {
        rec.cumMs = 0;
        rec.regressSince = 0;
        rec.budgetRefH = m.hd;
        rec.budgetRefDy = m.dy;
        rec.lastMilestoneAt = now;
      } else {
        rec.cumMs = Math.max(0, (rec.cumMs || 0) - APPROACH_VERTICAL_CLOSURE_CREDIT_MS);
      }
      rec.verticalRefDy = m.dy;
      rec.verticalPendingDy = 0;
      rec.verticalPendingAt = 0;
      rec.lastVerticalCreditAt = now;
    }
  }
  const regressed =
    Number.isFinite(rec.bestD3) &&
    m.d3 > rec.bestD3 + APPROACH_REGRESS_D3 &&
    m.d3 > APPROACH_WORK_ZONE_D3;
  if (regressed) {
    if (!rec.regressSince) {
      rec.regressSince = now;
      rec.regressRefD3 = m.d3;
    } else if (!Number.isFinite(rec.regressRefD3)) {
      rec.regressRefD3 = m.d3;
    } else if (m.d3 <= rec.regressRefD3 - APPROACH_REGRESS_RETURN_M) {
      // Being far from the historical best is not backing out: a return leg
      // that is measurably closing is positive approach work, even while it
      // is still outside the old best+8 envelope.
      rec.regressSince = 0;
      rec.regressRefD3 = 0;
    }
  } else {
    rec.regressSince = 0;
    rec.regressRefD3 = 0;
  }
  if (!(rec.demotedUntil > now)) {
    const budgetOut = (rec.cumMs || 0) >= APPROACH_CUMULATIVE_BUDGET_MS;
    const backedOut = rec.regressSince > 0 && now - rec.regressSince >= APPROACH_REGRESS_MS;
    if (budgetOut || backedOut) {
      const farNoWork = m.hd > APPROACH_CUMULATIVE_FAR_HD_M;
      let ttlMs = farNoWork ? APPROACH_CUMULATIVE_FAR_DEMOTE_MS : APPROACH_CUMULATIVE_DEMOTE_MS;
      const spawnerCount = approachRememberedSpawnerCount(bot);
      if (budgetOut) {
        if (!farNoWork && spawnerCount < 2) {
          // A close no-work zone on the only known cage: the first pass keeps
          // the iter171 120s-solo contract (95s), a repeat pass on the same key
          // is a proven dead cage and caps at 50s instead of another full pass.
          // A world that already knows a second spawner keeps the 360s ladder.
          ttlMs = (rec?.demoteCount || 0) >= 1
            ? APPROACH_CUMULATIVE_SOLO_REPEAT_MS
            : APPROACH_CUMULATIVE_SOLO_FIRST_MS;
        }
      } else if (backedOut && spawnerCount < 2) {
        ttlMs = APPROACH_CUMULATIVE_SOLO_REGRESS_MS;
      }
      approachDemoteTarget(bot, target, rec, ttlMs, budgetOut ? "cum-no-work-zone" : "net-negative-regress");
      rec.hardFails = 0;
      rec.firstHardFailAt = 0;
      rec.quietSteps = 0;
      rec.firstQuietAt = 0;
      rec.cumMs = 0;
      rec.regressSince = 0;
      rec.regressRefD3 = 0;
    }
  }
  return rec;
}

function approachReset3DWindow(rec, m, now) {
  rec.stallRefD = m.d3;
  rec.stallRefDy = m.dy;
  rec.stallRefH = m.hd;
  rec.stallRefAt = now;
  rec.quietSteps = 0;
  rec.firstQuietAt = 0;
}

function approach3DProgressed(rec, m) {
  if (!Number.isFinite(rec?.stallRefD) || !Number.isFinite(rec?.stallRefDy)) return true;
  const gainedD = rec.stallRefD - m.d3;
  const gainedDy = rec.stallRefDy - m.dy;
  if (!(gainedD >= 1.5)) return false;
  if (rec.stallRefDy > 3 && (rec.stallRefH ?? m.hd) <= 5 && !(gainedDy >= 0.75)) return false;
  return true;
}

export function approachProgressExemptReason(reason) {
  const why = String(reason || "");
  if (!why) return false;
  if (/;far-descent=/.test(why)) return true;
  return /(?:^|[;+=])(?:carve-1x2|carve-step-up|carve-step-down|stair-step-up|bridge-gap|bridge-skirt)(?:[;+]|$)/.test(why);
}

function approachMicroNetEvidence(bot, target, result, reason, entryPos) {
  if (result !== "went" && result !== "near") return null;
  if (result === "went" && (!/;micro=/.test(String(reason || "")) || approachProgressExemptReason(reason))) return null;
  const afterPos = bot?.entity?.position;
  if (!entryPos || !afterPos || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  const beforeM = approachTargetMetrics(entryPos, target);
  const afterM = approachTargetMetrics(afterPos, target);
  if (!beforeM || !afterM) return null;
  const netMoved = dist3(entryPos, afterPos);
  const hdDelta = beforeM.hd - afterM.hd;
  const dyDelta = Math.abs(beforeM.dy) - Math.abs(afterM.dy);
  return {
    netMoved,
    hdDelta,
    dyDelta,
    x: afterPos.x,
    y: afterPos.y,
    z: afterPos.z,
    noNetProgress: netMoved < 0.35 && hdDelta < 0.25 && dyDelta < 0.25,
  };
}

function approachMicroOscillating(rec, m, target, evidence) {
  if (!rec || !m || !target || !evidence) return false;
  const pts = [];
  for (const sample of (rec.samples || []).slice(-3)) {
    if ([sample?.x, sample?.y, sample?.z].every(Number.isFinite)) pts.push({ x: Number(sample.x), y: Number(sample.y), z: Number(sample.z) });
  }
  const current = [evidence.x, evidence.y, evidence.z].every(Number.isFinite)
    ? { x: Number(evidence.x), y: Number(evidence.y), z: Number(evidence.z) }
    : null;
  if (current) pts.push(current);
  if (pts.length < 4 || !current) return false;
  let widest = 0;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) widest = Math.max(widest, dist3(pts[i], pts[j]));
  if (!(widest <= 1.5)) return false;
  const earlier = pts.slice(0, -1);
  if (earlier.length && dist3(earlier[earlier.length - 1], current) <= 0.05) earlier.pop();
  if (earlier.length) earlier.pop(); // the immediately previous step is naturally close; a revisit must reach an older point
  const revisit = earlier.some((row) => dist3(row, current) <= 0.9);
  if (!revisit) return false;
  let reversed = false;
  for (let i = 2; i < pts.length; i++) {
    const ax = pts[i - 1].x - pts[i - 2].x;
    const az = pts[i - 1].z - pts[i - 2].z;
    const bx = pts[i].x - pts[i - 1].x;
    const bz = pts[i].z - pts[i - 1].z;
    if (ax * bx + az * bz < -0.01) {
      reversed = true;
      break;
    }
  }
  if (!reversed) return false;
  const firstM = approachTargetMetrics(pts[0], target);
  if (!firstM) return false;
  return firstM.hd - m.hd < 0.25 && firstM.dy - m.dy < 0.25;
}

function approachNoteProgress(bot, target, active = true) {
  const me = bot?.entity?.position;
  if (!me || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  const now = Date.now();
  const key = approachTargetMemoryKey(bot, target);
  let box = bot?._approachLevelProgress;
  if (!box || typeof box !== "object") {
    box = Object.create(null);
    try { bot._approachLevelProgress = box; } catch { return null; }
  }
  let rec = box[key];
  if (!rec) rec = box[key] = { bestH: Infinity, misses: 0, samples: [], stuck: false, at: 0, hardFails: 0, firstHardFailAt: 0, lastImproveAt: 0, demotedUntil: 0, demoteCount: 0, rebasedAfterDemote: false, bestD3: Infinity, bestDy: Infinity, stallRefD: Infinity, stallRefDy: Infinity, stallRefH: Infinity, stallRefAt: 0, quietSteps: 0, firstQuietAt: 0, cumMs: 0, cumLastAt: 0, regressSince: 0, regressRefD3: 0, enteredWorkZoneAt: 0 };
  const m = approachTargetMetrics(me, target);
  if (!m) return null;
  approachRebaseAfterDemote(rec, m, now);
  const hd = m.hd;
  if (!Number.isFinite(rec.bestD3) || m.d3 < rec.bestD3) rec.bestD3 = m.d3;
  if (!Number.isFinite(rec.bestDy) || m.dy < rec.bestDy) rec.bestDy = m.dy;
  if (!Number.isFinite(rec.stallRefD) || !Number.isFinite(rec.stallRefDy) || approach3DProgressed(rec, m)) approachReset3DWindow(rec, m, now);
  approachNoteCumulative(rec, m, now, active, bot, target);
  if (!Number.isFinite(rec.bestH) || hd < rec.bestH - 0.75) {
    rec.bestH = hd;
    rec.misses = 0;
    rec.samples = [];
    rec.stuck = false;
    rec.hardFails = 0;
    rec.firstHardFailAt = 0;
    rec.lastImproveAt = now;
  } else {
    rec.misses = (rec.misses || 0) + 1;
  }
  rec.samples.push({ x: me.x, z: me.z, y: me.y, at: now });
  rec.samples = rec.samples.filter((s) => now - s.at <= 120000).slice(-10);
  if (!rec.stuck && (rec.misses || 0) >= 4 && rec.samples.length >= 4) {
    const xs = rec.samples.map((s) => s.x);
    const zs = rec.samples.map((s) => s.z);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanZ = Math.max(...zs) - Math.min(...zs);
    if (spanX <= 10 && spanZ <= 10) rec.stuck = true;
  }
  rec.at = now;
  const keys = Object.keys(box);
  if (keys.length > 24) {
    const victims = keys.filter((k) => !box[k]?.stuck);
    const ordered = (victims.length ? victims : keys).sort((a, b) => (box[a].at || 0) - (box[b].at || 0));
    for (const old of ordered.slice(0, keys.length - 24)) delete box[old];
  }
  return rec;
}

function approachDemoteTarget(bot, target, rec, ttlMs, reason, scope = "spawner") {
  if (!rec || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return rec;
  const now = Date.now();
  const wasActive = (rec.demotedUntil || 0) > now;
  rec.demotedAt = now;
  rec.demotedUntil = now + ttlMs;
  rec.demoteCount = (rec.demoteCount || 0) + 1;
  rec.demoteReason = String(reason || "unreachable").slice(0, 90);
  rec.rebasedAfterDemote = false;
  if (!wasActive) {
    const key = approachTargetMemoryKey(bot, target);
    if (bot?._blazeSpawnerTargetKeys?.[key]) {
      const x = Math.floor(target.x);
      const y = Number.isFinite(target.y) ? Math.floor(target.y) : Math.floor(bot.entity?.position?.y ?? 0);
      const z = Math.floor(target.z);
      const ttl = Math.max(1, Math.ceil((rec.demotedUntil - now) / 1000));
      const cleanReason = rec.demoteReason.replace(/\s+/g, ";");
      const curM = bot?.entity?.position ? approachTargetMetrics(bot.entity.position, target) : null;
      const bestD3 = Number.isFinite(Number(rec.bestD3)) ? Number(rec.bestD3).toFixed(1) : "?";
      const curD3 = Number.isFinite(Number(curM?.d3)) ? Number(curM.d3).toFixed(1) : "?";
      const regressAgeMs = Number.isFinite(Number(rec.regressSince)) && Number(rec.regressSince) > 0 ? Math.max(0, now - Number(rec.regressSince)) : 0;
      const altSpawner = approachRememberedSpawnerCount(bot) > 1 ? 1 : 0;
      const cleanScope = String(scope || "spawner").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 24);
      const line = `[spawner-demote] target=${x},${y},${z} reason=${cleanReason} ttl=${ttl}s scope=${cleanScope} bestD3=${bestD3} curD3=${curD3} regressAgeMs=${regressAgeMs} altSpawner=${altSpawner}`;
      try {
        bot._lastSpawnerDemote = { x, y, z, reason: rec.demoteReason, until: rec.demotedUntil, at: now };
      } catch {}
      try {
        if (typeof bot?._fortressDiagnosticLog === "function") bot._fortressDiagnosticLog(line);
      } catch {}
    }
  }
  return rec;
}

function approachLevelRecord(bot, target) {
  const key = approachTargetMemoryKey(bot, target);
  return bot?._approachLevelProgress?.[key] || null;
}

function approachLevelStalled(bot, target) {
  return approachLevelRecord(bot, target)?.stuck === true;
}

function approachNoteAccessOutcome(bot, target, result, reason, microEvidence = null) {
  const me = bot?.entity?.position;
  const rec = approachLevelRecord(bot, target);
  if (!me || !rec || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  const now = Date.now();
  const m = approachTargetMetrics(me, target);
  if (!m) return null;
  approachRebaseAfterDemote(rec, m, now);
  const hd = m.hd;
  if (!Number.isFinite(rec.bestH) || hd < rec.bestH - 0.75) {
    rec.bestH = hd;
    rec.hardFails = 0;
    rec.firstHardFailAt = 0;
    rec.lastImproveAt = now;
  }
  approachNoteCumulative(rec, m, now, true, bot, target);
  if (result === "near") {
    const stationaryNear = microEvidence?.noNetProgress === true;
    if (!stationaryNear) {
      rec.hardFails = 0;
      rec.firstHardFailAt = 0;
      rec.quietSteps = 0;
      rec.firstQuietAt = 0;
      if (rec.demoteReason !== "cum-no-work-zone" && rec.demoteReason !== "net-negative-regress") rec.demotedUntil = 0;
    }
    rec.at = now;
    return rec;
  }
  const combatBusy = (bot?._combatInterruptUntil || 0) > now || (bot?._split5BlazeMeleeUntil || 0) > now;
  const approaching = m.hd > 5 || m.dy > 3;
  const closeVerticalDeadend = m.hd <= 2.5 && m.dy > 3;
  const microNoNetProgress = microEvidence?.noNetProgress === true || approachMicroOscillating(rec, m, target, microEvidence);
  const microBypassWork = result === "went" && /;micro=/.test(String(reason || "")) && !closeVerticalDeadend && !microNoNetProgress;
  if (combatBusy && approaching) {
    // A real melee/heal interrupt is not quiet approach time; leaving the
    // wall clock running turned a short fight into a stale 45s stall after
    // the approach resumed.
    approachReset3DWindow(rec, m, now);
  } else if (!combatBusy && approaching) {
    if (microBypassWork) {
      // A sideways/digging microstep is active bypass work. It still spends
      // the cumulative 105s no-milestone budget below, but it is not the
      // false "quiet" no-work series a direct forward stall represents.
      approachReset3DWindow(rec, m, now);
    } else if (!Number.isFinite(rec.stallRefD) || !Number.isFinite(rec.stallRefDy) || approach3DProgressed(rec, m)) {
      approachReset3DWindow(rec, m, now);
    } else {
      rec.quietSteps = (rec.quietSteps || 0) + 1;
      if (!rec.firstQuietAt) rec.firstQuietAt = now;
      const shelfProbe = approachShelfBypassMetrics(m);
      const quietMs = shelfProbe ? APPROACH_SHELF_QUIET_MS : APPROACH_DEMOTE_QUIET_MS;
      const quietTimedOut = rec.quietSteps >= 3 && now - rec.firstQuietAt >= quietMs;
      const quietSeries = rec.quietSteps >= (shelfProbe ? APPROACH_SHELF_DEMOTE_REFUSALS * 5 : APPROACH_DEMOTE_QUIET_STEPS);
      if ((quietTimedOut || quietSeries) && !(rec.demotedUntil > now)) {
        approachDemoteTarget(bot, target, rec, APPROACH_DEMOTE_MS, "quiet-3d-stall");
        rec.hardFails = 0;
        rec.firstHardFailAt = 0;
        rec.quietSteps = 0;
        rec.firstQuietAt = 0;
      }
    }
  } else if (!approaching) {
    rec.quietSteps = 0;
    rec.firstQuietAt = 0;
  }
  if (result !== "refused" || !APPROACH_HARD_REFUSAL_RE.test(String(reason || ""))) {
    rec.at = now;
    return rec;
  }
  const localLockRefusal = /(?:no-safe-floor|sealed-wall)/.test(String(reason || ""));
  const postDemoteGrace = rec.rebasedAfterDemote === true && (rec.rebasedAt || 0) > 0 && now - rec.rebasedAt <= APPROACH_POST_DEMOTE_ANGLE_GRACE_MS;
  if (localLockRefusal) {
    const lastLocalAt = rec.postDemoteLastRefusalAt || 0;
    const localMoved = lastLocalAt > 0 ? Math.hypot(me.x - (rec.postDemoteLastX ?? me.x), me.z - (rec.postDemoteLastZ ?? me.z)) : Infinity;
    const fastRepeat = postDemoteGrace && lastLocalAt > 0 && now - lastLocalAt <= APPROACH_POST_DEMOTE_FAST_REFUSAL_MS && localMoved < 0.75;
    rec.postDemoteLastRefusalAt = now;
    rec.postDemoteLastX = me.x;
    rec.postDemoteLastZ = me.z;
    if (fastRepeat) {
      rec.postDemoteFastFails = (rec.postDemoteFastFails || 0) + 1;
      if (rec.postDemoteFastFails >= APPROACH_POST_DEMOTE_BACKOFF_REFUSALS && (rec.postDemoteBackoffN || 0) < 2) rec.postDemoteBackoffWanted = true;
      rec.at = now;
      return rec;
    }
  }
  rec.hardFails = (rec.hardFails || 0) + 1;
  if (!rec.firstHardFailAt) rec.firstHardFailAt = now;
  const noProgressMs = now - (rec.lastImproveAt || now);
  const shelfProbe = approachShelfBypassMetrics(m);
  const refusalLimit = shelfProbe ? APPROACH_SHELF_DEMOTE_REFUSALS : APPROACH_DEMOTE_REFUSALS;
  const timedOut = noProgressMs >= APPROACH_DEMOTE_NO_PROGRESS_MS && rec.hardFails >= 2 && !shelfProbe;
  const refusalSeries = rec.hardFails >= refusalLimit;
  if ((timedOut || refusalSeries) && !(rec.demotedUntil > now)) {
    if (approachSuppressLocalSpawnerDemote(bot, target, m, reason)) {
      // Inside a validated cage's combat ring a one-cell bridge/stand failure
      // is local reposition work for split5, not proof that the working cage
      // is a 180s dead target. Keep lava/void/sealed/vertical demotes intact;
      // only these local micro-refusals are absorbed here.
      rec.hardFails = 0;
      rec.firstHardFailAt = 0;
    } else {
      // A repeat hard-refusal on the only known cage must not buy another
      // full 180s. The first demote, and any world that already knows a
      // second spawner, stay on APPROACH_DEMOTE_MS.
      const repeatSoloHard = (rec?.demoteCount || 0) >= 1 && approachRememberedSpawnerCount(bot) < 2;
      const hardTtl = repeatSoloHard ? 60000 : APPROACH_DEMOTE_MS;
      approachDemoteTarget(bot, target, rec, hardTtl, reason || "unreachable");
      rec.hardFails = 0;
      rec.firstHardFailAt = 0;
    }
  }
  rec.at = now;
  return rec;
}

function approachTargetDemoted(bot, target) {
  return (approachLevelRecord(bot, target)?.demotedUntil || 0) > Date.now();
}

function approachDemoteTargetNow(bot, target, ttlMs = APPROACH_CUMULATIVE_FAR_DEMOTE_MS, reason = "manual-level-stall", scope = "spawner") {
  if (!bot?.entity?.position || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  approachNoteProgress(bot, target);
  const rec = approachLevelRecord(bot, target);
  if (!rec) return null;
  return approachDemoteTarget(bot, target, rec, ttlMs, reason, scope);
}

function approachNoteLavaBlocked(bot, target) {
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  approachNoteProgress(bot, target);
  approachNoteAccessOutcome(bot, target, "refused", "lava-blocked");
  const rec = approachLevelRecord(bot, target);
  const now = Date.now();
  if (rec && !(rec.demotedUntil > now)) {
    approachDemoteTarget(bot, target, rec, APPROACH_DEMOTE_MS, "lava-blocked");
    rec.hardFails = 0;
    rec.firstHardFailAt = 0;
    rec.quietSteps = 0;
    rec.firstQuietAt = 0;
  }
  return rec;
}

function approachNoteTrail(bot) {
  const me = bot?.entity?.position;
  if (!me) return null;
  const x = Math.floor(me.x);
  const y = Math.floor(me.y);
  const z = Math.floor(me.z);
  if (!standableFloor(blockAt(bot, x, y - 1, z))) return null;
  let trail = Array.isArray(bot?._approachTrail) ? bot._approachTrail : null;
  if (!trail) {
    trail = [];
    try { bot._approachTrail = trail; } catch { return null; }
  }
  const same = trail.findIndex((c) => c.x === x && c.z === z && Math.abs((c.y ?? y) - y) <= 1);
  if (same >= 0) {
    trail.length = same + 1;
    trail[same].y = y;
  } else {
    const last = trail[trail.length - 1];
    if (!last || last.x !== x || last.y !== y || last.z !== z) trail.push({ x, y, z });
  }
  if (trail.length > 96) trail.splice(0, trail.length - 96);
  return trail[trail.length - 1] || null;
}

async function approachTrailbackStep(bot, mcData, awayFrom, deadline) {
  const me = bot?.entity?.position;
  const trail = Array.isArray(bot?._approachTrail) ? bot._approachTrail : [];
  if (!me || trail.length < 2) return false;
  const end = Number.isFinite(deadline) ? deadline : Date.now() + 5000;
  let tried = 0;
  for (let i = trail.length - 1; i >= 0 && tried < 6 && Date.now() < end - 900; i--) {
    const cur = bot.entity?.position;
    if (!cur) break;
    const curY = Math.floor(cur.y);
    const awayH = awayFrom && Number.isFinite(awayFrom.x) && Number.isFinite(awayFrom.z)
      ? Math.hypot(cur.x - (Math.floor(awayFrom.x) + 0.5), cur.z - (Math.floor(awayFrom.z) + 0.5))
      : null;
    const c = trail[i];
    if (!c) continue;
    const hd = Math.hypot(c.x + 0.5 - cur.x, c.z + 0.5 - cur.z);
    if (hd < 0.65 || hd > 7) continue;
    if (Math.abs((c.y ?? curY) - curY) > 2) continue;
    if (awayH != null) {
      const cH = Math.hypot(c.x + 0.5 - (Math.floor(awayFrom.x) + 0.5), c.z + 0.5 - (Math.floor(awayFrom.z) + 0.5));
      if (cH < awayH - 0.25) continue;
    }
    if (cellHazard(bot, c.x, c.y, c.z) || !standableFloor(blockAt(bot, c.x, c.y - 1, c.z))) continue;
    tried += 1;
    const hopEnd = Math.min(end, Date.now() + 2600);
    let went = await safeGoto(bot, mcData, c.x + 0.5, c.y, c.z + 0.5, 0.65, hopEnd, true).catch(() => false);
    if (!went) {
      const micro = await fortressMicroStep(bot, mcData, { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, hopEnd, { moveOnly: true }).catch(() => null);
      went = micro?.moved === true;
    }
    const nowPos = bot.entity?.position;
    if (went && nowPos && Math.hypot(nowPos.x - (c.x + 0.5), nowPos.z - (c.z + 0.5)) < 1.6) {
      approachNoteTrail(bot);
      return true;
    }
  }
  return false;
}

function approachNoteMove(bot, target, reason) {
  if (reason === "bridge-gap" || reason === "bridge-skirt") {
    const rec = approachBridgeRec(bot, target);
    if (reason === "bridge-gap") rec.count = (rec.count || 0) + 1;
    rec.bestD = Math.min(rec.bestD || Infinity, approachBridgeDist(bot, target));
  } else {
    try { bot._approachBridge = null; } catch { /* diagnostics only */ }
  }
  // iter107: a sideways or backward microstep is a valid bypass only while
  // the series still closes on the target. After four non-closing moves put
  // the alternating tail cells into short veto memory; this breaks xA<->xB
  // ping-pong without permanently banning a legitimate detour.
  try {
    const me = bot?.entity?.position;
    if (me && target && Number.isFinite(target.x) && Number.isFinite(target.z)) {
      approachNoteProgress(bot, target);
      const key = `${Math.floor(target.x)},${Math.floor(target.y ?? me.y)},${Math.floor(target.z)}`;
      if (!bot._approachProgress || bot._approachProgress.key !== key) {
        bot._approachProgress = { key, bestD: Infinity, n: 0, trail: [] };
      }
      const rec = bot._approachProgress;
      const tx = Math.floor(target.x) + 0.5;
      const ty = Number.isFinite(target.y) ? Math.floor(target.y) : me.y;
      const tz = Math.floor(target.z) + 0.5;
      const d = Math.hypot(me.x - tx, me.y - ty, me.z - tz);
      const cell = approachCellKey(Math.floor(me.x), Math.floor(me.y), Math.floor(me.z));
      if (!rec.trail.length || rec.trail[rec.trail.length - 1] !== cell) rec.trail.push(cell);
      if (rec.trail.length > 8) rec.trail.shift();
      if (d < (rec.bestD || Infinity) - 0.75) {
        rec.bestD = d;
        rec.n = 0;
      } else {
        rec.n = (rec.n || 0) + 1;
      }
      if (rec.n >= 4) {
        for (const oldCell of rec.trail.slice(-4)) {
          const [vx, vy, vz] = oldCell.split(",").map(Number);
          approachNoteCellVeto(bot, vx, vy, vz, 30000);
        }
        rec.n = 0;
      }
    }
  } catch {
    /* oscillation memory is best-effort */
  }
  return { moved: true, reason };
}

function approachCellKey(x, y, z) {
  return `${x},${y},${z}`;
}

function approachMarkBridgeCell(bot, x, y, z) {
  try {
    if (!bot._approachBridgeCells) bot._approachBridgeCells = Object.create(null);
    bot._approachBridgeCells[approachCellKey(x, y, z)] = Date.now() + 10 * 60000;
  } catch {
    /* memory is best-effort */
  }
}

function approachKnownBridgeCell(bot, x, y, z) {
  return (bot?._approachBridgeCells?.[approachCellKey(x, y, z)] || 0) > Date.now();
}

function approachCellVetoed(bot, x, y, z) {
  const box = bot?._approachVetoes;
  const until = box?.[approachCellKey(x, y, z)] || 0;
  return until > Date.now();
}

function approachNoteCellVeto(bot, x, y, z, ms = APPROACH_VETO_MS) {
  try {
    if (!bot._approachVetoes) bot._approachVetoes = Object.create(null);
    bot._approachVetoes[approachCellKey(x, y, z)] = Date.now() + ms;
  } catch {
    /* memory is best-effort */
  }
}

function entityInsideCell(bot, x, y, z) {
  const p = bot?.entity?.position;
  return !!p && Math.floor(p.x) === x && Math.floor(p.y) === y && Math.floor(p.z) === z;
}

const APPROACH_WALK_FAIL_MS = 30000;

function approachWalkFailVetoed(bot, x, y, z) {
  const rec = bot?._approachWalkFails?.[approachCellKey(x, y, z)];
  return (rec?.until || 0) > Date.now();
}

function approachNoteWalkFail(bot, x, y, z, ms = APPROACH_WALK_FAIL_MS) {
  try {
    const now = Date.now();
    if (!bot._approachWalkFails) bot._approachWalkFails = Object.create(null);
    const key = approachCellKey(x, y, z);
    let rec = bot._approachWalkFails[key];
    if (!rec || now - (rec.at || 0) > ms) rec = bot._approachWalkFails[key] = { n: 0, at: 0, until: 0 };
    rec.n = (rec.n || 0) + 1;
    rec.at = now;
    if (rec.n >= 2) {
      rec.until = now + ms;
      approachNoteCellVeto(bot, x, y, z, ms);
    }
    const keys = Object.keys(bot._approachWalkFails);
    if (keys.length > 64) {
      const ordered = keys.sort((a, b) => (bot._approachWalkFails[a].at || 0) - (bot._approachWalkFails[b].at || 0));
      for (const old of ordered.slice(0, keys.length - 64)) delete bot._approachWalkFails[old];
    }
  } catch {}
}

function approachClearWalkFail(bot, x, y, z) {
  try {
    if (bot?._approachWalkFails) delete bot._approachWalkFails[approachCellKey(x, y, z)];
  } catch {}
}

function approachLineOfSight(bot, a, b) {
  if (!a || !b) return false;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const d = Math.hypot(dx, dy, dz);
  const steps = Math.max(1, Math.ceil(d * 2));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const blk = blockAt(bot, a.x + dx * t, a.y + dy * t, a.z + dz * t);
    if (blk && !isAir(blk) && blk.boundingBox === "block") return false;
  }
  return true;
}

function approachIncomingFireball(bot, maxDistance = 24) {
  const me = bot?.entity?.position;
  if (!me) return null;
  let best = null;
  let bestD = maxDistance;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const nm = entName(e);
    if (nm !== "small_fireball" && nm !== "fireball") continue;
    const d = dist3(me, e.position);
    if (!Number.isFinite(d) || d > bestD) continue;
    const vx = Number(e.velocity?.x || 0);
    const vy = Number(e.velocity?.y || 0);
    const vz = Number(e.velocity?.z || 0);
    const speed2 = vx * vx + vy * vy + vz * vz;
    if (speed2 > 0.01) {
      const closing =
        (me.x - e.position.x) * vx +
        (me.y + 1.1 - e.position.y) * vy +
        (me.z - e.position.z) * vz > 0;
      if (!closing && d > 10) continue;
    }
    best = e;
    bestD = d;
  }
  return best;
}

function approachCloseBlaze(bot, maxDistance = 6, maxDy = 4.5) {
  const me = bot?.entity?.position;
  if (!me) return null;
  let best = null;
  let bestD = maxDistance;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    if (entName(e) !== "blaze") continue;
    const d = dist3(me, e.position);
    if (!Number.isFinite(d) || d > bestD || Math.abs(e.position.y - me.y) > maxDy) continue;
    const eye = { x: me.x, y: me.y + 1.55, z: me.z };
    const foeEye = { x: e.position.x, y: e.position.y + 1.2, z: e.position.z };
    if (!approachLineOfSight(bot, eye, foeEye)) continue;
    best = e;
    bestD = d;
  }
  return best;
}

// iter201: a tight live blaze pack is a wall, not a doorway. Count the pack
// around an arbitrary anchor (never a hardcoded seed/cell) so the approach can
// stop at its perimeter instead of hopping straight into the middle of it.
function approachDenseBlazePack(bot, anchor, maxDistance = 8, minCount = 3) {
  const center = anchor || bot?.entity?.position;
  if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.z)) return null;
  let count = 0;
  let nearest = null;
  let nearestD = Infinity;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    if (entName(e) !== "blaze") continue;
    const d = dist3(center, e.position);
    if (!Number.isFinite(d) || d > maxDistance) continue;
    if (Math.abs((e.position.y ?? center.y) - center.y) > 4) continue;
    count += 1;
    if (d < nearestD) {
      nearestD = d;
      nearest = e;
    }
  }
  return count >= minCount ? { count, nearest, nearestD } : null;
}

// An hp<16 (or unarmored and unshielded) body cannot trade a point-blank pack
// for distance, so the safe abort ring widens from 4.2m to 5.0m.
function approachHasShield(bot) {
  const slots = bot?.inventory?.slots || [];
  if (slots?.[45]?.name === "shield") return true;
  let items = [];
  try {
    items = bot?.inventory?.items?.() || [];
  } catch {
    items = [];
  }
  return items.some((i) => i?.name === "shield");
}

function approachPackCloseLimit(bot) {
  const hp = Number(bot?.health ?? 20);
  let items = [];
  try {
    items = bot?.inventory?.items?.() || [];
  } catch {
    items = [];
  }
  const shield = approachHasShield(bot);
  let armor = 0;
  try {
    armor = armorPoints(items);
  } catch {
    armor = 0;
  }
  return hp < 16 || (armor <= 0 && !shield) ? 5.0 : 4.2;
}

// iter201: cap a far hop so it stops on a dense pack's perimeter ring (~7m
// short of the anchor) instead of crossing to the cage centre. Pure so the
// decision is testable without timing a live walk. A below-spawner climb (the
// iter200 step-up) is exempt, as are close/loose-pack approaches.
export function approachPackHop(bot, target, dh, belowClimb = false) {
  const base = Math.min(20, dh);
  if (belowClimb || !target || !(dh > 7.5)) return base;
  const pack = approachDenseBlazePack(bot, target, 8, 3);
  if (!pack) return base;
  return Math.min(20, Math.max(0.5, dh - 7));
}

function wearingGoldArmor(bot) {
  const slots = bot?.inventory?.slots || [];
  return [5, 6, 7, 8].some((slot) => /^golden_(helmet|chestplate|leggings|boots)$/.test(slots[slot]?.name || ""));
}

function approachCloseMeleeThreat(bot, maxDistance = 8) {
  const me = bot?.entity?.position;
  if (!me) return null;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const nm = entName(e);
    if (!/^(piglin|piglin_brute|wither_skeleton|hoglin|zoglin|magma_cube|skeleton)$/.test(nm)) continue;
    if (nm === "piglin" && wearingGoldArmor(bot) && Date.now() - (bot?._lastHurtAt || 0) > 6000) continue;
    const d = dist3(me, e.position);
    if (!Number.isFinite(d) || d > maxDistance || Math.abs(e.position.y - me.y) > 4) continue;
    const eye = { x: me.x, y: me.y + 1.55, z: me.z };
    const foeEye = { x: e.position.x, y: e.position.y + 1.2, z: e.position.z };
    if (d > 2.2 && !approachLineOfSight(bot, eye, foeEye)) continue;
    return e;
  }
  return null;
}

function approachBridgeThreat(bot) {
  const me = bot?.entity?.position;
  if (!me) return null;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const nm = entName(e);
    if (!APPROACH_BRIDGE_THREAT.test(nm)) continue;
    // A gold-pacified piglin is not a bridge threat merely by existing.
    // Without gold it is vanilla sight-aggro; recent nearby hurt treats it
    // as provoked even when the pacifier is worn.
    if (nm === "piglin" && wearingGoldArmor(bot) && Date.now() - (bot?._lastHurtAt || 0) > 6000) continue;
    const d = dist3(me, e.position);
    const dy = Math.abs(e.position.y - me.y);
    const maxD = nm === "ghast" ? 32 : /^(blaze|skeleton|wither_skeleton)$/.test(nm) ? 20 : 10;
    const maxDy = nm === "ghast" ? 12 : 8;
    if (d > maxD || dy > maxDy) continue;
    const eye = { x: me.x, y: me.y + 1.55, z: me.z };
    const foeEye = { x: e.position.x, y: e.position.y + 1.2, z: e.position.z };
    if (approachLineOfSight(bot, eye, foeEye)) return nm;
  }
  return null;
}

async function approachBridgeStableStance(bot, bx, by, bz, deadline) {
  const end = Math.min(deadline || Date.now() + 700, Date.now() + approachScaledMs(700));
  let nudged = false;
  while (Date.now() < end) {
    const p = bot?.entity?.position;
    if (!p) return false;
    const inCell = Math.floor(p.x) === bx && Math.floor(p.z) === bz && Math.abs(p.y - by) < 0.25;
    const centered = inCell && Math.hypot(p.x - (bx + 0.5), p.z - (bz + 0.5)) <= 0.2;
    // Mocks often omit onGround; a real client must be settled, not falling
    // through the placement cell while the server validates entity overlap.
    if (centered && bot.entity?.onGround !== false) return true;
    if (inCell && !centered && !nudged && bot.entity?.onGround !== false) {
      nudged = true;
      await controlStepToCell(bot, { x: bx, y: by, z: bz }, { timeoutMs: approachScaledMs(520), centerTolerance: 0.18 }).catch(() => false);
    }
    await sleep(70);
  }
  return false;
}

function entityOverlapsCell(bot, x, y, z) {
  const p = bot?.entity?.position;
  if (!p) return false;
  const hw = 0.3;
  const height = 1.8;
  return p.x + hw > x && p.x - hw < x + 1 &&
    p.z + hw > z && p.z - hw < z + 1 &&
    p.y < y + 1 && p.y + height > y;
}

function approachDropSkirtScan(bot, x, y, z) {
  const missing = [];
  let hot = false;
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      let open = 0;
      for (let dy = 1; dy <= 4; dy++) {
        const b = blockAt(bot, x + ox, y - dy, z + oz);
        if (b && hotKind(b)) hot = true;
        if (b && b.boundingBox === "block" && !isAir(b)) break;
        open += 1;
      }
      if (open > 2) missing.push({ x: x + ox, y: y - 1, z: z + oz, edge: Math.abs(ox) + Math.abs(oz) });
    }
  }
  missing.sort((a, b) => a.edge - b.edge);
  return { missing, hot };
}

async function reinforceApproachDropSkirt(bot, x, y, z, target, deadline) {
  const scan = approachDropSkirtScan(bot, x, y, z);
  if (scan.hot) return "lava";
  if (!scan.missing.length) return "safe";
  if (approachBridgeThreat(bot)) return "threat";
  const mat = approachBridgeItem(bot);
  if (!mat || bridgeStock(bot) < 16) return "no-material";
  if (!approachBridgeAllowed(bot, target)) return "run-limit";
  let placed = 0;
  const reinforceEnd = Math.min(deadline, Date.now() + approachScaledMs(3400));
  for (const cell of scan.missing) {
    if (Date.now() > reinforceEnd - 120) return "place-fail";
    if (!approachBridgeAllowed(bot, target)) return "run-limit";
    const cur = blockAt(bot, cell.x, cell.y, cell.z);
    if (standableFloor(cur)) continue;
    if (!isAir(cur) || hotKind(cur)) return "place-fail";
    const ok = await placeIntoCell(bot, mat, cell.x, cell.y, cell.z).catch(() => false);
    const verified = blockAt(bot, cell.x, cell.y, cell.z);
    if (!ok || !standableFloor(verified)) return "place-fail";
    approachMarkBridgeCell(bot, cell.x, cell.y + 1, cell.z);
    const rec = approachBridgeRec(bot, target);
    rec.count = (rec.count || 0) + 1;
    rec.bestD = Math.min(rec.bestD || Infinity, approachBridgeDist(bot, target));
    placed += 1;
  }
  if (!dropSafe(bot, x, y, z)) return "place-fail";
  return placed ? "done" : "safe";
}

async function placeApproachBridge(bot, item, bx, by, bz, x, y, z) {
  const dx = x - bx;
  const dz = z - bz;
  if (y !== by || Math.abs(dx) + Math.abs(dz) !== 1 || typeof bot?.placeBlock !== "function") return false;
  const under = blockAt(bot, bx, by - 1, bz);
  if (!standableFloor(under)) return false;
  const end = approachPlaceBudgetEnd();
  const remaining = () => Math.max(0, end - Date.now());
  const eq = bot.heldItem?.name === item?.name ? { result: item } : await approachTimed(() => bot.equip(item, "hand"), approachPlaceCallMs(remaining()));
  if (eq.timeout || eq.error) return false;
  try {
    const facePoint = under.position?.offset
      ? under.position.offset(0.5 + dx * 0.5, 0.5, 0.5 + dz * 0.5)
      : { x: bx + 0.5 + dx * 0.5, y: by - 0.5, z: bz + 0.5 + dz * 0.5 };
    // Server-side placement can be unreliable while the client is still
    // settling after the preceding one-cell move: the target cube may
    // transiently intersect the player hitbox, and Paper then sends no
    // successful block update. Wait for a stable centered stance instead of
    // walking blindly toward the void edge, but keep that wait inside the
    // same hard placement budget.
    if (!(await approachBridgeStableStance(bot, bx, by, bz, Date.now() + remaining()))) {
      try { bot._lastBridgePlaceError = "unstable-stance"; } catch { /* diagnostic only */ }
      return false;
    }
    if (typeof bot.lookAt === "function") await approachTimed(() => bot.lookAt(facePoint, true), approachPlaceCallMs(remaining()));
    let lastErr = null;
    const noteErr = (r) => {
      if (r?.error) lastErr = r.error;
      else if (r?.timeout) lastErr = new Error("place-timeout");
    };
    for (let attempt = 0; attempt < 2 && remaining() > 80; attempt++) {
      const r = await approachTimed(() => (
        attempt === 1 && typeof bot._placeBlockWithOptions === "function"
          ? bot._placeBlockWithOptions(under, new Vec3(dx, 0, dz), { swingArm: "right", half: "bottom", forceLook: true })
          : bot.placeBlock(under, new Vec3(dx, 0, dz))
      ), approachPlaceCallMs(remaining()));
      noteErr(r);
      if (standableFloor(blockAt(bot, x, y - 1, z))) return true;
      if (typeof bot.lookAt === "function" && remaining() > 80) await approachTimed(() => bot.lookAt(facePoint, true), approachPlaceCallMs(remaining()));
    }
    // If the under-boot edge click is refused, the same destination can
    // still be anchored through another verified solid neighbor. Every
    // attempt still writes only into the same target floor cell, and
    // movement remains gated by standableFloor below.
    if (!standableFloor(blockAt(bot, x, y - 1, z))) {
      const tried = new Set([`${bx},${by - 1},${bz}`]);
      const offsets = [
        [dx, 0, dz],
        [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
        [0, -1, 0],
      ];
      const seen = new Set();
      for (const [ox, oy, oz] of offsets) {
        if (remaining() < 35) break;
        const rk = `${ox},${oy},${oz}`;
        if (seen.has(rk)) continue;
        seen.add(rk);
        const rx = x + ox;
        const ry = y - 1 + oy;
        const rz = z + oz;
        if (tried.has(`${rx},${ry},${rz}`)) continue;
        const ref = blockAt(bot, rx, ry, rz);
        if (!ref || isAir(ref) || hotKind(ref) || ref.boundingBox !== "block") continue;
        noteErr(await approachTimed(() => bot.placeBlock(ref, new Vec3(-ox, -oy, -oz)), approachPlaceCallMs(remaining())));
        if (standableFloor(blockAt(bot, x, y - 1, z))) return true;
      }
    }
    try { bot._lastBridgePlaceError = lastErr?.message || "server-refused-or-unconfirmed"; } catch { /* diagnostic only */ }
  } catch (err) {
    try { bot._lastBridgePlaceError = err?.message || String(err); } catch { /* diagnostic only */ }
    return false;
  }
  return standableFloor(blockAt(bot, x, y - 1, z));
}

// A one-block rise inside a 1-wide rock/brick bore needs clearance for the
// jump arc, not merely the final 1x2 body cells. Open the strict-material
// cap only when every hot-neighbor check passes; a non-diggable/hot cap
// simply leaves the ordinary pathfinder result in force.
async function approachOpenJumpCap(bot, mcData, x, y, z, deadline) {
  const cap = blockAt(bot, x, y + 2, z);
  if (isAir(cap)) return true;
  if (!approachDiggable(cap) || approachHotNeighbor(bot, x, y + 2, z)) return false;
  if (Date.now() > deadline - 700) return false;
  const ok = await digSolid(bot, mcData, x, y + 2, z, deadline, true);
  return ok === true && isAir(blockAt(bot, x, y + 2, z));
}

function approachFallingRisk(bot, x, y, z) {
  const falling = (b) => /^(sand|red_sand|gravel)$/.test(b?.name || "");
  for (let dy = 1; dy <= 4; dy++) {
    if (falling(blockAt(bot, x, y + dy, z))) return true;
  }
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let dy = 0; dy <= 2; dy++) {
      const b = blockAt(bot, x + ox, y + dy, z + oz);
      if (falling(b) && isAir(blockAt(bot, x + ox, y + dy - 1, z + oz))) return true;
    }
  }
  return false;
}

// A direct one-block rise needs clearance both over the destination and
// over the boots at the start of the jump. Open only strict diggable
// material; digSolid seats the cheapest adequate pick and keeps every hot
// side check already used by the fortress approach.
async function approachOpenStepUpHeadroom(bot, mcData, bx, by, bz, x, y, z, deadline) {
  const cells = [];
  for (const c of [{ x: bx, y: by + 2, z: bz }, { x, y: y + 2, z }]) {
    if (!cells.some((o) => o.x === c.x && o.y === c.y && o.z === c.z)) cells.push(c);
  }
  for (const c of cells) {
    const cap = blockAt(bot, c.x, c.y, c.z);
    if (isAir(cap)) continue;
    if (hotKind(cap) || !approachDiggable(cap) || approachHotNeighbor(bot, c.x, c.y, c.z)) return false;
    if (Date.now() > deadline - 700) return false;
    const ok = await digSolid(bot, mcData, c.x, c.y, c.z, deadline, true);
    if (ok !== true || !isAir(blockAt(bot, c.x, c.y, c.z))) return false;
  }
  return true;
}

// The cell has already passed the full floor/lava/void/body re-check. A
// direct centered control step is the last resort for a one-block rise the
// generic pathfinder refuses inside a tight bore; never use it through a
// solid jump cap at either end of the jump arc.
async function approachDirectStepUp(bot, x, y, z, deadline, opts = {}) {
  const me = bot?.entity?.position;
  if (me && !isAir(blockAt(bot, Math.floor(me.x), Math.floor(me.y) + 2, Math.floor(me.z)))) return false;
  if (!isAir(blockAt(bot, x, y + 2, z))) return false;
  const left = deadline - Date.now();
  if (left < 500) return false;
  const hp0 = Number(bot?.health);
  const allowBlazeContact = opts?.allowBlazeContact === true;
  const shouldAbort = () =>
    ((bot?._combatInterruptUntil || 0) > Date.now() && !(allowBlazeContact && bot?._combatInterruptTarget === "blaze")) ||
    isEntityOnFire(bot) || isTouchingHot(bot) || bot?.entity?.isInLava ||
    (Number.isFinite(hp0) && Number.isFinite(bot?.health) && bot.health < hp0) ||
    (!allowBlazeContact && !!approachCloseBlaze(bot, 6));
  return await controlStepToCell(bot, { x, y, z }, { timeoutMs: Math.min(1600, left), shouldAbort }).catch(() => false);
}

function microStepErrorReason(err) {
  const msg = String(err?.message || err || "unknown");
  if (/step cancelled/i.test(msg)) return "step-cancelled";
  const name = String(err?.name || "error").replace(/[^a-z0-9_-]/gi, "").slice(0, 18) || "error";
  const gist = msg.replace(/\s+/g, "-").replace(/[^a-z0-9_.:-]/gi, "").slice(0, 42) || "unknown";
  return `microstep-error:${name}:${gist}`;
}

function approachV2ProtectiveStepReady(bot, opts = {}) {
  if (opts?.v2ProtectiveStep !== true || typeof opts?.acceptCell !== "function") return false;
  const hp = Number(bot?.health ?? 20);
  if (!(hp >= 18) || !approachHasShield(bot)) return false;
  if (isEntityOnFire(bot) || isTouchingHot(bot) || bot?.entity?.isInLava) return false;
  const me = bot?.entity?.position;
  if (me) {
    const bx = Math.floor(me.x);
    const by = Math.floor(me.y);
    const bz = Math.floor(me.z);
    for (const dy of [0, -1, 1]) {
      if (/^(fire|soul_fire)$/.test(blockAt(bot, bx, by + dy, bz)?.name || "")) return false;
    }
  }
  const now = Date.now();
  const hurtAt = Number(bot?._lastHurtAt || 0);
  if (hurtAt > 0 && now - hurtAt < 2500) return false;
  if (Array.isArray(bot?._hurtTrail) && bot._hurtTrail.some((t) => Number.isFinite(Number(t)) && now - Number(t) < 2500)) return false;
  return true;
}

function approachSeriesInterrupt(bot, hp0, opts = {}, hurtAt0 = 0) {
  const allowBlazeContact = opts?.allowBlazeContact === true;
  if ((bot?._combatInterruptUntil || 0) > Date.now()) {
    const ownedBlazeInterrupt = allowBlazeContact && bot?._combatInterruptTarget === "blaze";
    if (!ownedBlazeInterrupt) return "combat-interrupt";
  }
  if (isEntityOnFire(bot) || isTouchingHot(bot) || bot?.entity?.isInLava) return "fire-interrupt";
  if (approachIncomingFireball(bot, 24)) return "fireball-interrupt";
  const lastHurtAt = Number(bot?._lastHurtAt || 0);
  if (Number.isFinite(hurtAt0) && lastHurtAt > hurtAt0) return "hurt-interrupt";
  if (Number.isFinite(hp0) && Number.isFinite(bot?.health) && bot.health < hp0) return "hurt-interrupt";
  if (!allowBlazeContact && approachCloseBlaze(bot, 6)) return "blaze-close";
  // iter201: an explicit blaze-contact approach may still be told to own a
  // spawner, but it must never run THROUGH a dense pack that closed to point
  // blank mid-hop. A 3+ pack inside 6.5m with the nearest body at/below the
  // hp/armor-scaled ring ends the hop here; split5's shielded crowd hold owns
  // the rest. A lone blaze or a loose pair stays the legacy allow-contact path.
  if (allowBlazeContact) {
    const here = bot?.entity?.position;
    const pack = here ? approachDenseBlazePack(bot, here, 6.5, 3) : null;
    if (pack && pack.nearestD <= approachPackCloseLimit(bot) && !approachV2ProtectiveStepReady(bot, opts)) return "pack-close";
  }
  if (approachCloseMeleeThreat(bot, 8)) return "melee-close";
  return null;
}

function approachInterruptHalt(bot, reason) {
  try {
    bot.pathfinder?.setGoal?.(null);
  } catch {}
  try {
    bot.stopDigging?.();
  } catch {}
  try {
    bot.clearControlStates?.();
  } catch {}
  try {
    // iter196: a calm, out-of-reach non-blaze melee body must not re-arm the
    // interrupt (the 53x reason=combat-interrupt stall at b=0 hp=20). Mirror the
    // iter193 CombatReflex contact test: hp>14.9, no hit in 2.5s and >3.15m away
    // means no real contact, so arm only on real contact; otherwise clear stale.
    const meleeNow = reason === "melee-close" ? approachCloseMeleeThreat(bot, 8) : null;
    const meNow = bot?.entity?.position;
    const meleeD = meleeNow?.position && meNow ? dist3(meNow, meleeNow.position) : NaN;
    const hurtRecentNow = (() => {
      const hurtAt = Number(bot?._lastHurtAt || 0);
      return hurtAt > 0 && Date.now() - hurtAt < 2500;
    })();
    const meleeContact = !(Number(bot?.health ?? 20) > 14.9) || hurtRecentNow || !(Number.isFinite(meleeD) && meleeD > 3.15);
    // iter201: a "pack-close" abort is a boundary stop, not a CombatReflex
    // interrupt — arming _combatInterruptUntil here would freeze the next
    // approach tick. Halting (above) is enough; split5's shielded crowd hold
    // takes ownership on the following step.
    const armInterrupt = reason === "pack-close" ? false : reason === "melee-close" ? meleeContact : true;
    if (armInterrupt) {
      if ((bot._combatInterruptUntil || 0) < Date.now() + 500) bot._combatInterruptUntil = Date.now() + 1400;
      if (reason === "blaze-close") bot._combatInterruptTarget = "blaze";
      if (reason === "melee-close") bot._combatInterruptTarget = meleeNow ? entName(meleeNow) : "melee";
    } else if (reason === "melee-close" && meleeNow && (bot._combatInterruptUntil || 0) > Date.now() && bot._combatInterruptTarget === entName(meleeNow)) {
      bot._combatInterruptUntil = 0;
    }
  } catch {}
  if (!/^(hurt-interrupt|fire-interrupt|fireball-interrupt|blaze-close)$/.test(reason || "")) return;
  const shooter = approachCloseBlaze(bot, 32, 12);
  const projectile = approachIncomingFireball(bot, 24);
  const aimEntity = shooter || projectile;
  if (!aimEntity?.position) return;
  if (shooter) {
    try {
      bot._combatInterruptTarget = "blaze";
    } catch {}
  }
  try {
    const p = aimEntity.position;
    const aim = typeof p.offset === "function" ? p.offset(0, 1.2, 0) : new Vec3(p.x, p.y + 1.2, p.z);
    if (typeof bot.lookAt === "function") void Promise.resolve(bot.lookAt(aim, true)).catch(() => {});
  } catch {}
  try {
    const items = bot.inventory?.items?.() || [];
    const offhand = bot.inventory?.slots?.[45] || null;
    const hasShield = offhand?.name === "shield" || items.some((i) => i?.name === "shield");
    if (!hasShield) return;
    if (offhand?.name === "shield") activateShieldOnce(bot, true);
    else void Promise.resolve(equipBestShield(bot)).catch(() => null).then((shield) => {
      if (shield || bot.inventory?.slots?.[45]?.name === "shield") activateShieldOnce(bot, true);
    });
  } catch {}
}

function farDescentTargetKey(target) {
  return `${Math.floor(target?.x ?? 0)},${Math.floor(target?.y ?? 0)},${Math.floor(target?.z ?? 0)}`;
}

function farDescentStore(bot, field, create = false) {
  let box = bot?.[field];
  if (!box || typeof box !== "object") {
    if (!create) return null;
    box = Object.create(null);
    try { bot[field] = box; } catch { return null; }
  }
  return box;
}

function farDescentEdgeRecKey(targetKey, bx, by, bz, dir) {
  return `${targetKey}|${Math.floor(bx)},${Math.floor(by)},${Math.floor(bz)}|${Math.sign(dir?.x || 0)},${Math.sign(dir?.z || 0)}`;
}

function farDescentSameEdge(rec, targetKey, bx, by, bz, dir) {
  return !!rec && rec.targetKey === targetKey &&
    Math.abs((rec.x ?? bx) - bx) <= 1 && Math.abs((rec.z ?? bz) - bz) <= 1 &&
    Math.sign(rec.dirX || 0) === Math.sign(dir?.x || 0) && Math.sign(rec.dirZ || 0) === Math.sign(dir?.z || 0);
}

function farDescentNoteEdgeFailure(bot, target, bx, by, bz, dir = null, reason = "no-safe-floor") {
  const box = farDescentStore(bot, "_farDescentEdgeMemory", true);
  if (!box) return null;
  const now = Date.now();
  const targetKey = farDescentTargetKey(target);
  let old = null;
  let oldKey = null;
  for (const [k, rec] of Object.entries(box)) {
    if (!farDescentSameEdge(rec, targetKey, bx, by, bz, dir) || (rec.seenUntil || 0) <= now) continue;
    old = rec;
    oldKey = k;
    break;
  }
  const failN = old ? Number(old.failN || 1) + 1 : 1;
  const edgeKey = oldKey || farDescentEdgeRecKey(targetKey, bx, by, bz, dir);
  const rec = box[edgeKey] = {
    key: edgeKey,
    targetKey,
    x: Math.floor(bx), y: Math.floor(by), z: Math.floor(bz),
    dirX: Number(dir?.x || 0), dirZ: Number(dir?.z || 0), failN, at: now,
    seenUntil: now + FAR_DESCENT_EDGE_SEEN_MS,
    until: failN >= 2 ? now + FAR_DESCENT_EDGE_TTL_MS : 0,
    reason: String(reason || "no-safe-floor").slice(0, 60),
  };
  return rec;
}

function farDescentEdgeBlockRec(bot, target, bx, by, bz, dir, now = Date.now()) {
  const targetKey = farDescentTargetKey(target);
  const box = farDescentStore(bot, "_farDescentEdgeMemory", false);
  if (!box) return null;
  for (const rec of Object.values(box)) {
    if (!rec || !(Number(rec.until || 0) > now)) continue;
    if (Math.abs((rec.y ?? by) - by) > 1) continue;
    if (farDescentSameEdge(rec, targetKey, bx, by, bz, dir)) return rec;
  }
  return null;
}

function farDescentClearEdgeMemory(bot, target) {
  const targetKey = farDescentTargetKey(target);
  const box = farDescentStore(bot, "_farDescentEdgeMemory", false);
  if (!box) return;
  for (const [k, rec] of Object.entries(box)) {
    if (rec?.targetKey === targetKey) {
      try { delete box[k]; } catch {}
    }
  }
}

function farDescentTreadAllowed(bot, target) {
  const rec = farDescentStore(bot, "_farDescentTreads", false)?.[farDescentTargetKey(target)];
  return !(rec && Number(rec.until || 0) > Date.now() && Number(rec.count || 0) >= 1);
}

function farDescentNoteTread(bot, target) {
  const box = farDescentStore(bot, "_farDescentTreads", true);
  if (!box) return;
  const now = Date.now();
  const key = farDescentTargetKey(target);
  const old = box[key];
  const count = old && Number(old.until || 0) > now ? Number(old.count || 0) + 1 : 1;
  box[key] = { count, at: now, until: now + FAR_DESCENT_TREAD_CAP_MS };
}

function farDescentEligible(bot, target, opts = {}) {
  const me = bot?.entity?.position;
  if (!me || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z) || !Number.isFinite(target.y)) return null;
  const m = approachTargetMetrics(me, target);
  if (!m || !(m.hd >= 12 && m.hd <= 60)) return null;
  const my = Math.floor(me.y);
  const ty = Math.floor(target.y);
  if (!(ty < my - 2)) return null;
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  if (lavaGoal(bot, bx, by, bz)) return null;
  const interrupt = approachSeriesInterrupt(bot, Number(bot?.health), opts, Number(bot?._lastHurtAt || 0));
  if (interrupt) return null;
  return { me, m, my, ty, bx, by, bz };
}

function dropSafeAssumingFloor(bot, x, y, z, fx, fy, fz) {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      let open = 0;
      for (let dy = 1; dy <= 4; dy++) {
        const xx = x + ox;
        const yy = y - dy;
        const zz = z + oz;
        if (xx === fx && yy === fy && zz === fz) break;
        const b = blockAt(bot, xx, yy, zz);
        if (b && hotKind(b) === "lava") return false;
        if (b && b.boundingBox === "block" && !isAir(b)) break;
        open += 1;
        if (open > 2) return false;
      }
    }
  }
  return true;
}

function farDescentOpenCell(bot, x, y, z) {
  const floor = blockAt(bot, x, y - 1, z);
  const feet = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  return !!(standableFloor(floor) && isAir(feet) && isAir(head) &&
    !hotKind(floor) && !hotKind(feet) && !hotKind(head) &&
    !lavaGoal(bot, x, y, z) && !approachHotNeighbor(bot, x, y, z) && !approachHotNeighbor(bot, x, y + 1, z) &&
    dropSafe(bot, x, y, z));
}

function farDescentCandidates(me, target, bx, by, bz) {
  const tx = Math.floor(target.x) + 0.5;
  const ty = Math.floor(target.y);
  const tz = Math.floor(target.z) + 0.5;
  const curH = Math.hypot(me.x - tx, me.z - tz);
  const curD3 = Math.hypot(me.x - tx, me.y - ty, me.z - tz);
  const out = [];
  for (const dir of approachStepCandidates(me, target)) {
    const x = bx + dir.x;
    const y = by - 1;
    const z = bz + dir.z;
    const px = x + 0.5;
    const pz = z + 0.5;
    const hd = Math.hypot(px - tx, pz - tz);
    const d3 = Math.hypot(px - tx, y - ty, pz - tz);
    const closesH = hd < curH - 0.05;
    const switchback = dir.dot <= 0 && hd <= curH + 1.0;
    if (!closesH && !switchback) continue;
    if (d3 > curD3 + FAR_DESCENT_MAX_D3_ROLLBACK) continue;
    const score = (curD3 - d3) * 2 + (curH - hd) - (Math.abs(dir.x) + Math.abs(dir.z) > 1 ? 0.25 : 0) - (dir.dot < 0 ? 0.6 : 0);
    out.push({ x, y, z, dir, hd, d3, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

async function farDescentTryTread(bot, mcData, x, y, z, bx, by, bz, target, deadline, opts = {}) {
  if (opts?.moveOnly) return { ok: false, reason: "far-descent-move-only" };
  if (!farDescentTreadAllowed(bot, target)) return { ok: false, reason: "far-descent-tread-cap" };
  const floorX = x;
  const floorY = y - 1;
  const floorZ = z;
  const feet = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  if (!isAir(feet) || !isAir(head)) return { ok: false, reason: "far-descent-blocked" };
  if (hotKind(feet) || hotKind(head) || lavaGoal(bot, x, y, z) || approachHotNeighbor(bot, x, y, z) || approachHotNeighbor(bot, x, y + 1, z)) return { ok: false, reason: "lava-veto" };
  if (!dropSafeAssumingFloor(bot, x, y, z, floorX, floorY, floorZ)) return { ok: false, reason: "far-descent-drop-skirt-veto" };
  if (entityOverlapsCell(bot, floorX, floorY, floorZ)) return { ok: false, reason: "far-descent-blocked" };
  const mat = approachBridgeItem(bot);
  if (!mat) return { ok: false, reason: "far-descent-no-item" };
  const placement = await placeIntoCellDetailed(bot, mat, floorX, floorY, floorZ).catch(() => ({ ok: false, reason: "blocked" }));
  if (!placement.ok) {
    return { ok: false, reason: placement.reason === "no-face" ? "far-descent-place-no-face" : placement.reason === "no-item" ? "far-descent-no-item" : "far-descent-blocked" };
  }
  const tread = blockAt(bot, floorX, floorY, floorZ);
  const feetNow = blockAt(bot, x, y, z);
  const headNow = blockAt(bot, x, y + 1, z);
  if (!(standableFloor(tread) && isAir(feetNow) && isAir(headNow) && !lavaGoal(bot, x, y, z) && dropSafe(bot, x, y, z))) return { ok: false, reason: "far-descent-blocked" };
  farDescentNoteTread(bot, target);
  approachMarkBridgeCell(bot, x, y, z);
  return { ok: true, reason: "far-descent-tread-down" };
}

async function farDescentMoveIntoCell(bot, mcData, x, y, z, bx, by, bz, deadline, opts = {}) {
  const stepEnd = Math.min(deadline, Date.now() + 2800);
  await safeGoto(bot, mcData, x, y, z, 0.35, stepEnd, true, blazePackControlledMoveOpts(opts)).catch(() => false);
  let went = entityInsideCell(bot, x, y, z);
  const cardinal = Math.abs(x - bx) + Math.abs(z - bz) === 1;
  if (!went && cardinal) {
    await sneakStep(bot, x, y, z, stepEnd).catch(() => false);
    went = entityInsideCell(bot, x, y, z);
  }
  return went;
}

function farDescentCellVetoDetail(bot, x, y, z, target, bx, by, bz, dy, dir, opts = {}) {
  const memory = !!(approachCellVetoed(bot, x, y, z) || approachWalkFailVetoed(bot, x, y, z));
  const accept = !!(typeof opts?.acceptCell === "function" && !opts.acceptCell({ x, y, z, from: { x: bx, y: by, z: bz }, target, dy, dir }));
  return { memory, accept, vetoed: memory || accept };
}

function farDescentCellVetoed(bot, x, y, z, target, bx, by, bz, dy, dir, opts = {}) {
  return farDescentCellVetoDetail(bot, x, y, z, target, bx, by, bz, dy, dir, opts).vetoed;
}

function farDescentCellHardVetoed(bot, x, y, z, target, bx, by, bz, dy, dir, opts = {}) {
  return farDescentCellVetoDetail(bot, x, y, z, target, bx, by, bz, dy, dir, opts).accept;
}

function farDescentNaturalCandidate(bot, target, me, opts = {}) {
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  for (const cand of farDescentCandidates(me, target, bx, by, bz)) {
    const { x, y, z, dir } = cand;
    if (farDescentCellVetoed(bot, x, y, z, target, bx, by, bz, -1, dir, opts)) continue;
    if (!standableFloor(blockAt(bot, x, y - 1, z))) continue;
    if (farDescentOpenCell(bot, x, y, z)) return cand;
  }
  return null;
}

function farDescentPerpendicularDirs(dir) {
  const x = Math.sign(dir?.x || 0);
  const z = Math.sign(dir?.z || 0);
  if (x && z) return [{ x: -z, z: x }, { x: z, z: -x }];
  if (x) return [{ x: 0, z: 1 }, { x: 0, z: -1 }];
  if (z) return [{ x: 1, z: 0 }, { x: -1, z: 0 }];
  return [{ x: 0, z: 1 }, { x: 0, z: -1 }, { x: 1, z: 0 }, { x: -1, z: 0 }];
}

function farDescentLateralCellSafe(bot, x, y, z, target, bx, by, bz, dir, opts = {}) {
  if (farDescentCellVetoed(bot, x, y, z, target, bx, by, bz, 0, dir, opts)) return false;
  if (!farDescentOpenCell(bot, x, y, z)) return false;
  if (approachCloseMeleeThreat(bot, 6) || approachCloseBlaze(bot, 6)) return false;
  if (Math.abs(dir.x) && Math.abs(dir.z)) {
    for (const [cx, cz] of [[bx + dir.x, bz], [bx, bz + dir.z]]) {
      const feet = blockAt(bot, cx, y, cz);
      const head = blockAt(bot, cx, y + 1, cz);
      if (!isAir(feet) || !isAir(head) || hotKind(feet) || hotKind(head)) return false;
    }
  }
  return true;
}

async function farDescentLateralScan(bot, mcData, target, deadline, opts, edgeDir) {
  let lateralMoves = 0;
  let activeDir = null;
  const seen = new Set();
  const firstPos = bot?.entity?.position;
  if (firstPos) seen.add(`${Math.floor(firstPos.x)},${Math.floor(firstPos.y)},${Math.floor(firstPos.z)}`);
  for (let scanStep = 0; scanStep <= 3; scanStep++) {
    const meNow = bot?.entity?.position;
    if (!meNow || Date.now() > deadline - 650) break;
    const bx = Math.floor(meNow.x);
    const by = Math.floor(meNow.y);
    const bz = Math.floor(meNow.z);
    const natural = farDescentNaturalCandidate(bot, target, meNow, opts);
    if (natural) {
      const went = await farDescentMoveIntoCell(bot, mcData, natural.x, natural.y, natural.z, bx, by, bz, deadline, opts).catch(() => false);
      if (went) {
        farDescentClearEdgeMemory(bot, target);
        return approachNoteMove(bot, target, "far-descent-lateral-step-down");
      }
      approachNoteWalkFail(bot, natural.x, natural.y, natural.z);
    }
    if (scanStep >= 3) break;
    const dirs = farDescentPerpendicularDirs(edgeDir).sort((a, b) => {
      const aa = activeDir && Math.sign(a.x) === Math.sign(activeDir.x) && Math.sign(a.z) === Math.sign(activeDir.z) ? 0 : 1;
      const bb = activeDir && Math.sign(b.x) === Math.sign(activeDir.x) && Math.sign(b.z) === Math.sign(activeDir.z) ? 0 : 1;
      if (aa !== bb) return aa - bb;
      const tx = Math.floor(target.x) + 0.5;
      const tz = Math.floor(target.z) + 0.5;
      const ahd = Math.hypot(bx + a.x + 0.5 - tx, bz + a.z + 0.5 - tz);
      const bhd = Math.hypot(bx + b.x + 0.5 - tx, bz + b.z + 0.5 - tz);
      return ahd - bhd;
    });
    let moved = false;
    for (const dir of dirs) {
      const x = bx + dir.x;
      const z = bz + dir.z;
      const key = `${x},${by},${z}`;
      if (seen.has(key)) continue;
      if (!farDescentLateralCellSafe(bot, x, by, z, target, bx, by, bz, dir, opts)) continue;
      const went = await farDescentMoveIntoCell(bot, mcData, x, by, z, bx, by, bz, deadline, opts).catch(() => false);
      if (!went) {
        approachNoteWalkFail(bot, x, by, z);
        continue;
      }
      seen.add(key);
      activeDir = dir;
      lateralMoves += 1;
      moved = true;
      break;
    }
    if (!moved) break;
  }
  return { moved: false, reason: lateralMoves ? "far-descent-lateral-exhausted" : "far-descent-lateral-no-scan", lateralMoves };
}

function farDescentDigStepBlock(block) {
  return !!(block && approachDiggable(block) && !SPAWNER.test(block.name || "") && !/^(obsidian|crying_obsidian|bedrock|barrier|lava|flowing_lava|fire|soul_fire)$/.test(block.name || ""));
}

function farDescentSolidMass(block) {
  return !!(block && !isAir(block) && !hotKind(block) && block.boundingBox === "block");
}

function farDescentDigProof(bot, nx, by, nz) {
  const upperFeet = blockAt(bot, nx, by, nz);
  const upperHead = blockAt(bot, nx, by + 1, nz);
  if (!isAir(upperFeet) || !isAir(upperHead)) return { ok: false, reason: "far-descent-dig-headroom" };
  const step = blockAt(bot, nx, by - 1, nz);
  if (!farDescentDigStepBlock(step)) return { ok: false, reason: "far-descent-dig-no-solid" };
  if (lavaGoal(bot, nx, by - 1, nz) || approachHotNeighbor(bot, nx, by - 1, nz) || approachHotNeighbor(bot, nx, by, nz)) return { ok: false, reason: "far-descent-dig-lava" };
  let floorY = null;
  let open = 0;
  for (let yy = by - 2; yy >= by - 7; yy--) {
    const b = blockAt(bot, nx, yy, nz);
    if (hotKind(b)) return { ok: false, reason: "far-descent-dig-lava" };
    if (farDescentSolidMass(b)) {
      floorY = yy;
      break;
    }
    open += 1;
    if (open > 2) return { ok: false, reason: "far-descent-dig-void" };
  }
  if (!Number.isFinite(floorY)) return { ok: false, reason: "far-descent-dig-void" };
  let sideSolid = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (farDescentSolidMass(blockAt(bot, nx + dx, by - 1, nz + dz))) sideSolid += 1;
  }
  if (sideSolid < 2) return { ok: false, reason: "far-descent-dig-no-support" };
  const landingY = floorY + 1;
  const drop = by - landingY;
  if (!(drop >= 1 && drop <= 2)) return { ok: false, reason: "far-descent-dig-void" };
  if (drop === 2) {
    let exit = false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const lx = nx + dx;
      const lz = nz + dz;
      if (!farDescentSolidMass(blockAt(bot, lx, by - 2, lz))) continue;
      if (!isAir(blockAt(bot, lx, by - 1, lz)) || !isAir(blockAt(bot, lx, by, lz))) continue;
      if (lavaGoal(bot, lx, by - 1, lz) || !dropSafe(bot, lx, by - 1, lz)) continue;
      exit = true;
      break;
    }
    if (!exit) return { ok: false, reason: "far-descent-dig-no-exit" };
  }
  return { ok: true, floorY, landingY, drop };
}

function farDescentHasPick(bot) {
  if (/_pickaxe$/.test(bot?.heldItem?.name || "")) return true;
  return invItems(bot).some((i) => /_pickaxe$/.test(i?.name || "") && (i.count || 0) > 0);
}

function farDescentDigCooldown(bot, target) {
  const rec = farDescentStore(bot, "_farDescentDigMemory", false)?.[farDescentTargetKey(target)];
  return !!(rec && Number(rec.until || 0) > Date.now());
}

function farDescentNoteDig(bot, target, x, y, z) {
  const box = farDescentStore(bot, "_farDescentDigMemory", true);
  if (!box) return;
  box[farDescentTargetKey(target)] = { x, y, z, at: Date.now(), until: Date.now() + 6000 };
}

async function farDescentTryDigStep(bot, mcData, target, deadline, opts = {}, interrupted = () => null) {
  if (opts?.moveOnly) return { moved: false, reason: "far-descent-dig-move-only" };
  const me = bot?.entity?.position;
  if (!me) return { moved: false, reason: "far-descent-dig-no-position" };
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  if (approachCloseMeleeThreat(bot, 6) || approachCloseBlaze(bot, 6) || lavaGoal(bot, bx, by, bz)) return { moved: false, reason: "far-descent-dig-threat" };
  if (!farDescentHasPick(bot)) return { moved: false, reason: "far-descent-dig-no-pick" };
  if (farDescentDigCooldown(bot, target)) return { moved: false, reason: "far-descent-dig-cooldown" };
  let firstRefusal = null;
  for (const cand of farDescentCandidates(me, target, bx, by, bz)) {
    const interrupt = interrupted();
    if (interrupt) return { moved: false, reason: interrupt };
    const nx = bx + cand.dir.x;
    const nz = bz + cand.dir.z;
    if (farDescentCellHardVetoed(bot, nx, by - 1, nz, target, bx, by, bz, -1, cand.dir, opts)) continue;
    const proof = farDescentDigProof(bot, nx, by, nz);
    if (!proof.ok) {
      firstRefusal = firstRefusal || proof.reason;
      continue;
    }
    const digEnd = Math.min(deadline, Date.now() + 3600);
    if (Date.now() > digEnd - 1000) return { moved: false, reason: "far-descent-dig-no-time" };
    const dug = await digSolid(bot, mcData, nx, by - 1, nz, digEnd, true, { noVacuum: true }).catch(() => false);
    if (dug !== true) return { moved: false, reason: "far-descent-dig-failed" };
    farDescentNoteDig(bot, target, nx, by - 1, nz);
    return { moved: true, reason: "far-descent-dig-step", dig: true, x: nx, y: by - 1, z: nz };
  }
  return { moved: false, reason: firstRefusal || "far-descent-dig-no-step" };
}

async function fortressFarDescentStep(bot, mcData, target, deadline, opts = {}, edgeNoted = false) {
  const hp0 = Number(bot?.health);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  const interrupted = () => approachSeriesInterrupt(bot, hp0, opts, hurtAt0);
  const initial = interrupted();
  if (initial) return { moved: false, reason: initial };
  const el = farDescentEligible(bot, target, opts);
  if (!el) return { moved: false, reason: "far-descent-ineligible" };
  const { me, bx, by, bz } = el;
  const now = Date.now();
  let sawLava = false;
  let sawWall = false;
  let sawNoFloor = false;
  let sawVeto = false;
  let sawMemoryVeto = false;
  let sawPlaceFail = false;
  let sawTreadCap = false;
  let sawEdgeMemory = false;
  let firstPlaceFailReason = null;
  let placeFailDir = null;
  let edgeMemoryDir = null;
  const notedEdges = new Set();
  const noteEdge = (dir, reason) => {
    const sig = `${Math.sign(dir?.x || 0)},${Math.sign(dir?.z || 0)}`;
    if (notedEdges.has(sig)) return;
    notedEdges.add(sig);
    farDescentNoteEdgeFailure(bot, target, bx, by, bz, dir, reason);
  };
  for (const cand of farDescentCandidates(me, target, bx, by, bz)) {
    const loopInterrupt = interrupted();
    if (loopInterrupt) return { moved: false, reason: loopInterrupt };
    const { x, y, z, dir } = cand;
    const floor = blockAt(bot, x, y - 1, z);
    if (farDescentEdgeBlockRec(bot, target, bx, by, bz, dir, now) && !standableFloor(floor)) {
      sawEdgeMemory = true;
      edgeMemoryDir = edgeMemoryDir || dir;
      continue;
    }
    const veto = farDescentCellVetoDetail(bot, x, y, z, target, bx, by, bz, -1, dir, opts);
    if (veto.vetoed) {
      if (veto.memory) sawMemoryVeto = true;
      if (veto.accept) sawVeto = true;
      continue;
    }
    let ready = false;
    let tread = false;
    if (standableFloor(floor)) {
      if (farDescentOpenCell(bot, x, y, z)) ready = true;
      else if (lavaGoal(bot, x, y, z) || approachHotNeighbor(bot, x, y, z)) sawLava = true;
      else sawWall = true;
    } else {
      sawNoFloor = true;
      if (!farDescentTreadAllowed(bot, target)) {
        sawTreadCap = true;
        continue;
      }
      const treadResult = await farDescentTryTread(bot, mcData, x, y, z, bx, by, bz, target, deadline, opts);
      if (treadResult?.ok) {
        ready = true;
        tread = true;
      } else if (treadResult?.reason === "lava-veto") {
        sawLava = true;
      } else if (treadResult?.reason === "far-descent-tread-cap") {
        sawTreadCap = true;
      } else {
        sawPlaceFail = true;
        firstPlaceFailReason = firstPlaceFailReason || treadResult?.reason || "far-descent-blocked";
        placeFailDir = placeFailDir || dir;
        if (treadResult?.reason !== "far-descent-move-only") noteEdge(dir, firstPlaceFailReason);
      }
    }
    if (!ready) continue;
    const moveInterrupt = interrupted();
    if (moveInterrupt) return { moved: false, reason: moveInterrupt };
    const went = await farDescentMoveIntoCell(bot, mcData, x, y, z, bx, by, bz, deadline, opts).catch(() => false);
    if (went) {
      farDescentClearEdgeMemory(bot, target);
      return approachNoteMove(bot, target, tread ? "far-descent-tread-down" : "far-descent-step-down");
    }
    sawVeto = true;
    approachNoteWalkFail(bot, x, y, z);
  }
  if (!edgeNoted && sawNoFloor && notedEdges.size === 0) {
    const primary = approachStepCandidates(me, target)[0] || { x: 0, z: 0 };
    noteEdge(primary, "no-safe-floor");
  }
  const scanDir = placeFailDir || edgeMemoryDir || approachStepCandidates(me, target)[0] || { x: 0, z: 0 };
  let lateral = null;
  if ((sawPlaceFail || sawEdgeMemory || sawMemoryVeto) && !interrupted() && Date.now() < deadline - 500) {
    lateral = await farDescentLateralScan(bot, mcData, target, deadline, opts, scanDir).catch(() => ({ moved: false, reason: "far-descent-lateral-error" }));
    if (lateral?.moved) return lateral;
  }
  let dig = null;
  if ((sawNoFloor || sawPlaceFail || sawEdgeMemory || sawTreadCap || sawMemoryVeto) && !opts?.moveOnly && !interrupted() && Date.now() < deadline - 800) {
    dig = await farDescentTryDigStep(bot, mcData, target, deadline, opts, interrupted).catch(() => ({ moved: false, reason: "far-descent-dig-error" }));
    if (dig?.moved) return dig;
  }
  const reason = sawLava ? "lava-veto"
    : sawEdgeMemory ? "far-descent-edge-memory"
    : sawTreadCap ? "far-descent-tread-cap"
    : firstPlaceFailReason ? firstPlaceFailReason
    : sawPlaceFail ? "far-descent-blocked"
    : sawVeto ? "cell-veto"
    : sawWall ? "sealed-wall"
    : sawNoFloor ? "no-safe-floor"
    : "no-safe-step";
  try {
    bot._farDescentLast = { reason, place: firstPlaceFailReason, lateral: lateral?.reason || null, lateralMoves: lateral?.lateralMoves || 0, dig: dig?.reason || null, at: Date.now() };
  } catch {}
  return { moved: false, reason, lateralReason: lateral?.reason || null, lateralMoves: lateral?.lateralMoves || 0, digReason: dig?.reason || null };
}

// Up to three independently re-vetted one-cell microsteps inside the same
// 9s fallback budget. Every cell re-runs the full lava/void/threat scan;
// hp loss, burning/hot contact, or a CombatReflex interrupt ends the series
// immediately instead of letting speed beat safety.
async function fortressMicroSeries(bot, mcData, target, deadline, opts = {}) {
  const hp0 = Number(bot?.health);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  const seriesEnd = Math.min(deadline, Date.now() + 9000);
  const moves = [];
  let firstFail = null;
  for (let n = 0; n < 3; n++) {
    const pre = approachSeriesInterrupt(bot, hp0, opts, hurtAt0);
    if (pre) {
      firstFail = firstFail || { moved: false, reason: pre };
      break;
    }
    if (Date.now() > seriesEnd - 650) break;
    const beforePos = bot.entity?.position ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z } : null;
    const beforeD = beforePos ? dist3(beforePos, target) : Infinity;
    const micro = await fortressMicroStep(bot, mcData, target, seriesEnd, opts).catch((err) => ({ moved: false, reason: microStepErrorReason(err) }));
    if (!micro?.moved) {
      firstFail = firstFail || micro || { moved: false, reason: "no-step" };
      break;
    }
    moves.push(micro.reason || "step");
    const post = approachSeriesInterrupt(bot, hp0, opts, hurtAt0);
    if (post) break;
    // A lateral bypass is a valid single cell, but it is not a series: only
    // confirmed target-closing cells chain. This keeps bypass/anti-ping-pong
    // memory in charge of sideways or backward detours.
    const afterPos = bot.entity?.position;
    const afterD = afterPos ? dist3(afterPos, target) : Infinity;
    if (!(afterD < beforeD - 0.15)) break;
  }
  if (moves.length) return { moved: true, reason: moves.join("+").slice(0, 90), count: moves.length };
  return firstFail || { moved: false, reason: "no-step" };
}

async function fortressMicroStep(bot, mcData, target, deadline, opts = {}) {
  const hp0 = Number(bot?.health);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  let seen = null;
  const noteInterrupt = () => {
    const reason = approachSeriesInterrupt(bot, hp0, opts, hurtAt0);
    if (!reason) return null;
    if (!seen) {
      seen = reason;
      try {
        bot._fortressApproachInterrupt = { reason, at: Date.now() };
      } catch {}
      approachInterruptHalt(bot, reason);
    }
    return reason;
  };
  const initial = noteInterrupt();
  if (initial) return { moved: false, reason: initial };
  let watcher = null;
  try {
    watcher = setInterval(noteInterrupt, 60);
    if (watcher.unref) watcher.unref();
  } catch {}
  try {
    const micro = await fortressMicroStepInner(bot, mcData, target, deadline, opts);
    if (!micro?.moved && /^(?:threat-veto|no-safe-floor|drop-veto)$/.test(micro?.reason || "")) fortressHaltAtCliff(bot, micro.reason);
    return micro;
  } finally {
    if (watcher) clearInterval(watcher);
  }
}

async function fortressMicroStepInner(bot, mcData, target, deadline, opts = {}) {
  const me = bot.entity?.position;
  if (!me || !target) return { moved: false, reason: "no-position" };
  const hp0 = Number(bot?.health);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  const interrupted = () => approachSeriesInterrupt(bot, hp0, opts, hurtAt0);
  const initialInterrupt = interrupted();
  if (initialInterrupt) return { moved: false, reason: initialInterrupt };
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  const ty = Number.isFinite(target.y) ? Math.floor(target.y) : by;
  const horizontalD = Number.isFinite(target.x) && Number.isFinite(target.z) ? Math.hypot(target.x - me.x, target.z - me.z) : Infinity;
  const packMoveOpts = blazePackControlledMoveOpts(opts);
  const safeStepGoto = (x, y, z, range, stepEnd, open = true) => safeGoto(bot, mcData, x, y, z, range, stepEnd, open, packMoveOpts);
  let dyPref = ty < by - 1 ? [0, -1, 1] : ty > by + 1 ? [0, 1, -1] : [0, -1, 1];
  // Close to a cage/target above the bore, vertical closure is no longer a
  // last resort. Twelve horizontal meters keeps long approaches moving
  // through the tunnel first, but inside the final shell the first safe
  // candidate is the +1 stair/carve instead of another low-level drift.
  try {
    if (ty < by && horizontalD <= 12) dyPref = [-1, 0, 1];
    if (ty > by + 1 && horizontalD <= 12) dyPref = [1, 0, -1];
  } catch {
    /* distance memory is best-effort */
  }
  // Once the anti-oscillation tracker has seen repeated horizontal work
  // without 3D closure, give the vertical candidate precedence. Side exits
  // remain available immediately below it; this is an escalation, not a ban.
  try {
    const pkey = `${Math.floor(target.x)},${Math.floor(target.y ?? by)},${Math.floor(target.z)}`;
    if (ty > by + 1 && bot?._approachProgress?.key === pkey && (bot._approachProgress.n || 0) >= 2) dyPref = [1, 0, -1];
  } catch {
    /* progress memory is best-effort */
  }
  const fallbackDown = ty >= by && horizontalD > 12;
  const canFallbackDown = fallbackDown && by - 1 >= ty - 6;
  const levelRec = approachLevelRecord(bot, target);
  const targetProgressKey = `${Math.floor(target.x)},${Math.floor(target.y ?? by)},${Math.floor(target.z)}`;
  const stairPlan = bot?._approachStairPlan;
  const stairPlanLive = stairPlan && stairPlan.key === targetProgressKey && Date.now() - (stairPlan.at || 0) < 30000;
  // Once a high target has already produced a hard horizontal refusal, the
  // next probe leads with +1. The first pass still tries the cheap level
  // cell; this escalation only stops repeated low-corridor churn after that
  // proof exists. A live plan direction is pinned first so a half-carved
  // staircase is finished instead of scattered across several facades.
  if (ty - by >= 4 && (horizontalD <= 16 || stairPlanLive || (levelRec?.hardFails || 0) > 0 || (levelRec?.quietSteps || 0) > 0)) dyPref = [1, 0, -1];
  const preferDown = canFallbackDown && (opts?.preferDown === true || approachLevelStalled(bot, target));
  const levelDys = dyPref.filter((dy) => dy >= 0);
  const txH = Math.floor(target.x) + 0.5;
  const tzH = Math.floor(target.z) + 0.5;
  const productiveForward = (dir) => {
    if (dir.dot <= 0) return false;
    if (!Number.isFinite(levelRec?.bestH)) return true;
    const hd = Math.hypot(bx + dir.x + 0.5 - txH, bz + dir.z + 0.5 - tzH);
    return hd < levelRec.bestH - 0.05;
  };
  const dyPasses = [];
  const stepDirs = approachStepCandidates(me, target);
  if (stairPlanLive) {
    stepDirs.sort((a, b) => {
      const ap = a.x === stairPlan.x && a.z === stairPlan.z ? 0 : 1;
      const bp = b.x === stairPlan.x && b.z === stairPlan.z ? 0 : 1;
      return ap - bp;
    });
  }
  if (ty >= by) {
    if (preferDown) {
      dyPasses.push({ dys: levelDys, dirTest: productiveForward });
      dyPasses.push({ dys: [-1] });
      dyPasses.push({ dys: levelDys });
    } else {
      dyPasses.push({ dys: levelDys });
      if (fallbackDown) dyPasses.push({ dys: [-1] });
    }
  } else {
    dyPasses.push({ dys: dyPref });
  }
  let sawLava = false;
  let sawVoid = false;
  let sawWall = false;
  let sawNoFloor = false;
  let sawThreat = false;
  let sawCellVeto = false;
  let sawNoMat = false;
  let sawPlaceFail = false;
  let sawRunLimit = false;
  let sawWalkFail = false;
  for (const dyPass of dyPasses) {
   for (const dir of stepDirs) {
    if (dyPass.dirTest && !dyPass.dirTest(dir)) continue;
    const loopInterrupt = interrupted();
    if (loopInterrupt) return { moved: false, reason: loopInterrupt };
    for (const dy of dyPass.dys) {
      const cellInterrupt = interrupted();
      if (cellInterrupt) return { moved: false, reason: cellInterrupt };
      const x = bx + dir.x;
      const y = by + dy;
      const z = bz + dir.z;
      if (Math.abs(y - by) > 1) continue;
      const exactCell = opts?.exactTargetCell;
      if (exactCell && [exactCell.x, exactCell.y, exactCell.z].every(Number.isFinite) && (Math.floor(exactCell.x) !== x || Math.floor(exactCell.y) !== y || Math.floor(exactCell.z) !== z)) continue;
      // Vertical discipline: descent toward a same/upper target is only the
      // far fallback pass after level/up candidates fail, and never below the
      // six-block shelf under that target. Close work still cannot drift down.
      if (dy < 0 && ty >= by && (!fallbackDown || by - 1 < ty - 6)) continue;
      if (approachCellVetoed(bot, x, y, z) || approachWalkFailVetoed(bot, x, y, z)) continue;
      if (typeof opts?.acceptCell === "function" && !opts.acceptCell({ x, y, z, from: { x: bx, y: by, z: bz }, target, dy, dir })) {
        sawCellVeto = true;
        continue;
      }
      if (lavaGoal(bot, x, y, z) || approachHotNeighbor(bot, x, y, z)) {
        sawLava = true;
        approachNoteCellVeto(bot, x, y, z);
        continue;
      }
      if (dy > 0 && approachFallingRisk(bot, x, y, z)) {
        sawCellVeto = true;
        approachNoteCellVeto(bot, x, y, z, 10000);
        continue;
      }
      const floor = blockAt(bot, x, y - 1, z);
      const feet = blockAt(bot, x, y, z);
      const head = blockAt(bot, x, y + 1, z);
      // dropSafe remains absolute for ordinary walking/carving. A missing
      // floor is evaluated below by the guarded bridge path instead of being
      // rejected here before placement can even be considered.
      // A cube this controller already placed and verified is legal bridge
      // deck even though its neighbors are open void. Natural/unverified
      // floors still face the unchanged 3x3 dropSafe skirt.
      let reinforcedSkirt = false;
      let dropOk = dropSafe(bot, x, y, z);
      if (standableFloor(floor) && !dropOk && !approachKnownBridgeCell(bot, x, y, z)) {
        if (!opts?.moveOnly) {
          const reinforced = await reinforceApproachDropSkirt(bot, x, y, z, target, deadline).catch(() => "place-fail");
          if (reinforced === "done" || reinforced === "safe") {
            reinforcedSkirt = reinforced === "done";
            dropOk = dropSafe(bot, x, y, z);
          } else {
            if (reinforced === "lava") sawLava = true;
            else sawVoid = true;
            approachNoteCellVeto(bot, x, y, z, reinforced === "threat" ? 10000 : 20000);
            continue;
          }
        }
        if (!dropOk) {
          sawVoid = true;
          approachNoteCellVeto(bot, x, y, z);
          continue;
        }
      }
      if (hotKind(floor) || hotKind(feet) || hotKind(head)) {
        sawLava = true;
        continue;
      }
      if (standableFloor(floor) && isAir(feet) && isAir(head)) {
        if (typeof opts?.acceptCell === "function" && !opts.acceptCell({ x, y, z, from: { x: bx, y: by, z: bz }, target, dy, dir })) {
          sawCellVeto = true;
          continue;
        }
        const stepEnd = Math.min(deadline, Date.now() + 2600);
        const cardinal = Math.abs(x - bx) + Math.abs(z - bz) === 1;
        if (dy > 0 && cardinal) {
          const startCap = blockAt(bot, bx, by + 2, bz);
          const endCap = blockAt(bot, x, y + 2, z);
          if (!isAir(startCap) || !isAir(endCap)) {
            if (opts?.moveOnly) {
              sawWall = true;
              approachNoteCellVeto(bot, x, y, z, 10000);
              continue;
            }
            const headroom = await approachOpenStepUpHeadroom(bot, mcData, bx, by, bz, x, y, z, stepEnd).catch(() => false);
            if (!headroom) {
              sawWall = true;
              approachNoteCellVeto(bot, x, y, z, 10000);
              continue;
            }
          }
        }
        await safeStepGoto(x, y, z, 0.35, stepEnd, true).catch(() => false);
        let went = entityInsideCell(bot, x, y, z);
        const moveInterrupt = interrupted();
        if (moveInterrupt && !went) return { moved: false, reason: moveInterrupt };
        if (!went && dy <= 0 && cardinal) {
          await sneakStep(bot, x, y, z, stepEnd).catch(() => false);
          went = entityInsideCell(bot, x, y, z);
        }
        if (!went && opts?.moveOnly && dy > 0 && cardinal) {
          await approachDirectStepUp(bot, x, y, z, stepEnd, opts).catch(() => false);
          went = entityInsideCell(bot, x, y, z);
        }
        if (went) {
          approachClearWalkFail(bot, x, y, z);
          const moveReason = dy < 0 ? "step-down" : dy > 0 ? "step-up" : "walk";
          return approachNoteMove(bot, target, reinforcedSkirt ? "bridge-skirt" : moveReason);
        }
        sawWalkFail = true;
        approachNoteWalkFail(bot, x, y, z);
        continue;
      }
      if (!opts?.moveOnly && standableFloor(floor) && (approachDiggable(feet) || isAir(feet)) && (approachDiggable(head) || isAir(head))) {
        sawWall = true;
        if (dy > 0 && ty - by >= 3) {
          try { bot._approachStairPlan = { key: targetProgressKey, x: dir.x, z: dir.z, at: Date.now() }; } catch { /* best effort */ }
        }
        // A carved cell must remain dry after the wall opens: lava/fire on any
        // face of the future 1x2 keeps the wall closed.
        if (approachHotNeighbor(bot, x, y, z) || approachHotNeighbor(bot, x, y + 1, z)) {
          sawLava = true;
          continue;
        }
        // iter104: use the module's tool-aware bounded dig, never raw bot.dig.
        // The iter103 raw dig rode whatever happened to be held (often the
        // sword), had no timeout around a server reject, and could burn a
        // minute inside a blackstone/nether-brick mass. digSolid seats the
        // weakest adequate pick and bounds each cell through executeAction.
        try {
          bot.setControlState?.("sneak", true);
          const digEnd = Math.min(deadline, Date.now() + 8000);
          if (approachDiggable(feet)) {
            const ok = await digSolid(bot, mcData, x, y, z, digEnd, true);
            const midDigInterrupt = interrupted();
            if (midDigInterrupt) return { moved: false, reason: midDigInterrupt };
            if (ok !== true) {
              approachNoteCellVeto(bot, x, y, z, 30000);
              continue;
            }
          }
          const headNow = blockAt(bot, x, y + 1, z);
          if (approachDiggable(headNow)) {
            const ok = await digSolid(bot, mcData, x, y + 1, z, digEnd, true);
            const headDigInterrupt = interrupted();
            if (headDigInterrupt) return { moved: false, reason: headDigInterrupt };
            if (ok !== true) {
              approachNoteCellVeto(bot, x, y, z, 30000);
              continue;
            }
          }
        } catch {
          continue;
        } finally {
          try { bot.setControlState?.("sneak", false); } catch { /* best effort */ }
        }
        const postDigInterrupt = interrupted();
        if (postDigInterrupt) return { moved: false, reason: postDigInterrupt };
        const feetNow = blockAt(bot, x, y, z);
        const headNow = blockAt(bot, x, y + 1, z);
        if (standableFloor(blockAt(bot, x, y - 1, z)) && isAir(feetNow) && isAir(headNow) && !lavaGoal(bot, x, y, z) && dropSafe(bot, x, y, z)) {
          const stepEnd = Math.min(deadline, Date.now() + (dy > 0 ? 4200 : 2800));
          const cardinal = Math.abs(x - bx) + Math.abs(z - bz) === 1;
          if (dy > 0 && cardinal) {
            const headroom = await approachOpenStepUpHeadroom(bot, mcData, bx, by, bz, x, y, z, stepEnd).catch(() => false);
            if (!headroom) {
              approachNoteCellVeto(bot, x, y, z, 10000);
              continue;
            }
          }
          let went = await safeStepGoto(x, y, z, 0.35, stepEnd, true).catch(() => false);
          const carveMoveInterrupt = interrupted();
          if (carveMoveInterrupt && !went) return { moved: false, reason: carveMoveInterrupt };
          // A cardinal one-cell tunnel step does not need a fresh pathfinder
          // search; if the goal checkout refuses the just-opened cell, walk it
          // under sneak with the same hot-corridor prescan used by ledge legs.
          if (!went && dy <= 0 && cardinal) {
            went = await sneakStep(bot, x, y, z, stepEnd).catch(() => false);
          }
          // A one-block rise inside solid fortress/rock is the final cage
          // stair, not a flat carve. If the generic goal cannot jump the
          // tight bore, open the strict-material jump cap and use the same
          // centered control step as the fire escape — only after every
          // floor/body/lava/drop check above has passed again.
          if (!went && dy > 0 && cardinal) {
            const headroom = await approachOpenStepUpHeadroom(bot, mcData, bx, by, bz, x, y, z, stepEnd).catch(() => false);
            const capNow = blockAt(bot, x, y + 2, z);
            const startCapNow = blockAt(bot, bx, by + 2, bz);
            const feetAgain = blockAt(bot, x, y, z);
            const headAgain = blockAt(bot, x, y + 1, z);
            const treadAgain = blockAt(bot, x, y - 1, z);
            if (headroom && standableFloor(treadAgain) && isAir(feetAgain) && isAir(headAgain) && isAir(capNow) && isAir(startCapNow) && !lavaGoal(bot, x, y, z) && !approachHotNeighbor(bot, x, y, z) && dropSafe(bot, x, y, z)) {
              went = await approachDirectStepUp(bot, x, y, z, stepEnd, opts);
            }
          }
          if (went) {
            const carveReason = dy < 0 ? "carve-step-down" : dy > 0 ? "carve-step-up" : "carve-1x2";
            return approachNoteMove(bot, target, reinforcedSkirt ? "bridge-skirt" : carveReason);
          }
        }
        continue;
      }
      if (!standableFloor(floor)) {
        sawNoFloor = true;
        if (opts?.moveOnly) continue;
        // iter107: inside a self-cut tall corridor a target above the deck
        // can be unreachable only because the next column lacks a one-high
        // tread. Build exactly one strict non-falling stair cube, dig the
        // future 1x2 if needed, re-run every lava/drop check, and step only
        // after the tread verifies solid. This is not a bridge exception:
        // natural dropSafe remains mandatory before the move.
        const stairCardinal = dy === 1 && ty > by && Math.abs(x - bx) + Math.abs(z - bz) === 1;
        if (stairCardinal && isAir(floor) && !lavaGoal(bot, x, y, z) && !approachHotNeighbor(bot, x, y, z) && !approachHotNeighbor(bot, x, y + 1, z) && dropSafe(bot, x, y, z)) {
          try { bot._approachStairPlan = { key: targetProgressKey, x: dir.x, z: dir.z, at: Date.now() }; } catch { /* best effort */ }
          if (entityOverlapsCell(bot, x, y - 1, z)) {
            await approachBridgeStableStance(bot, bx, by, bz, Date.now() + approachScaledMs(700)).catch(() => false);
            if (entityOverlapsCell(bot, x, y - 1, z)) {
              sawPlaceFail = true;
              approachNoteCellVeto(bot, x, y, z, 10000);
              continue;
            }
          }
          const threat = approachBridgeThreat(bot);
          const mat = threat ? null : approachBridgeItem(bot);
          if (threat) {
            sawThreat = true;
            approachNoteCellVeto(bot, x, y, z, 10000);
            continue;
          }
          if (!mat) {
            sawNoMat = true;
            continue;
          }
          try {
            bot.setControlState?.("sneak", true);
            const digEnd = Math.min(deadline, Date.now() + 7000);
            if (approachDiggable(feet) && (await digSolid(bot, mcData, x, y, z, digEnd, true)) !== true) continue;
            const headNow0 = blockAt(bot, x, y + 1, z);
            if (approachDiggable(headNow0) && (await digSolid(bot, mcData, x, y + 1, z, digEnd, true)) !== true) continue;
            const placed = await placeIntoCell(bot, mat, x, y - 1, z).catch(() => false);
            const feetNow = blockAt(bot, x, y, z);
            const headNow = blockAt(bot, x, y + 1, z);
            const tread = blockAt(bot, x, y - 1, z);
            if (placed && standableFloor(tread) && isAir(feetNow) && isAir(headNow) && !lavaGoal(bot, x, y, z) && dropSafe(bot, x, y, z)) {
              const stepEnd = Math.min(deadline, Date.now() + 3600);
              const headroom = await approachOpenStepUpHeadroom(bot, mcData, bx, by, bz, x, y, z, stepEnd).catch(() => false);
              if (!headroom) {
                approachNoteCellVeto(bot, x, y, z, 10000);
                continue;
              }
              let went = await safeStepGoto(x, y, z, 0.35, stepEnd, true).catch(() => false);
              if (!went) {
                const headroom = await approachOpenStepUpHeadroom(bot, mcData, bx, by, bz, x, y, z, stepEnd).catch(() => false);
                const capNow = blockAt(bot, x, y + 2, z);
                const startCapNow = blockAt(bot, bx, by + 2, bz);
                const feetAgain = blockAt(bot, x, y, z);
                const headAgain = blockAt(bot, x, y + 1, z);
                const treadAgain = blockAt(bot, x, y - 1, z);
                if (headroom && standableFloor(treadAgain) && isAir(feetAgain) && isAir(headAgain) && isAir(capNow) && isAir(startCapNow) && !lavaGoal(bot, x, y, z) && !approachHotNeighbor(bot, x, y, z) && dropSafe(bot, x, y, z)) {
                  went = await approachDirectStepUp(bot, x, y, z, stepEnd, opts);
                }
              }
              if (went) return approachNoteMove(bot, target, "stair-step-up");
            }
            if (!placed) sawPlaceFail = true;
          } finally {
            try { bot.setControlState?.("sneak", false); } catch { /* best effort */ }
          }
          continue;
        }
        // Deep cave_air is bridgeable only as a same-level cardinal sneak
        // step. The placed cube must come from the solid block currently
        // under the boots and verify in the target floor cell before any
        // movement; no confirmation means no step, ever.
        const cardinal = dy === 0 && Math.abs(x - bx) + Math.abs(z - bz) === 1;
        if (!cardinal) continue;
        const overhead = blockAt(bot, x, y + 2, z);
        if (hotKind(floor) || hotKind(feet) || hotKind(head) || hotKind(overhead) ||
            lavaGoal(bot, x, y, z) || approachHotNeighbor(bot, x, y, z) || approachHotNeighbor(bot, x, y + 1, z)) {
          sawLava = true;
          approachNoteCellVeto(bot, x, y, z);
          continue;
        }
        const threat = approachBridgeThreat(bot);
        if (threat) {
          sawThreat = true;
          approachNoteCellVeto(bot, x, y, z, 10000);
          continue;
        }
        const mat = approachBridgeItem(bot);
        if (!mat) {
          sawNoMat = true;
          approachNoteCellVeto(bot, x, y, z, 20000);
          continue;
        }
        if (!approachBridgeAllowed(bot, target)) {
          sawRunLimit = true;
          approachNoteCellVeto(bot, x, y, z);
          continue;
        }
        if (!isAir(feet) || !isAir(head)) {
          if ((!isAir(feet) && !approachDiggable(feet)) || (!isAir(head) && !approachDiggable(head))) {
            approachNoteCellVeto(bot, x, y, z, 30000);
            continue;
          }
          let opened = true;
          try {
            bot.setControlState?.("sneak", true);
            const digEnd = Math.min(deadline, Date.now() + 7000);
            if (approachDiggable(feet)) {
              const ok = await digSolid(bot, mcData, x, y, z, digEnd, true, { noVacuum: true });
              const digInterrupt = interrupted();
              if (digInterrupt) return { moved: false, reason: digInterrupt };
              if (ok !== true) opened = false;
            }
            const headNow0 = blockAt(bot, x, y + 1, z);
            if (opened && approachDiggable(headNow0)) {
              const ok = await digSolid(bot, mcData, x, y + 1, z, digEnd, true, { noVacuum: true });
              const digInterrupt = interrupted();
              if (digInterrupt) return { moved: false, reason: digInterrupt };
              if (ok !== true) opened = false;
            }
          } catch {
            opened = false;
          } finally {
            try { bot.setControlState?.("sneak", false); } catch { /* best effort */ }
          }
          const feetOpen = blockAt(bot, x, y, z);
          const headOpen = blockAt(bot, x, y + 1, z);
          if (!opened || !isAir(feetOpen) || !isAir(headOpen)) {
            approachNoteCellVeto(bot, x, y, z, 30000);
            continue;
          }
          if (hotKind(feetOpen) || hotKind(headOpen) || lavaGoal(bot, x, y, z) || approachHotNeighbor(bot, x, y, z) || approachHotNeighbor(bot, x, y + 1, z)) {
            sawLava = true;
            approachNoteCellVeto(bot, x, y, z);
            continue;
          }
          if (approachBridgeThreat(bot)) {
            sawThreat = true;
            approachNoteCellVeto(bot, x, y, z, 10000);
            continue;
          }
        }
        let placed = false;
        try {
          bot.setControlState?.("sneak", true);
          placed = await placeApproachBridge(bot, mat, bx, by, bz, x, y, z);
        } finally {
          if (!placed) {
            try { bot.setControlState?.("sneak", false); } catch { /* best effort */ }
          }
        }
        if (!placed) {
          sawPlaceFail = true;
          approachNoteCellVeto(bot, x, y, z, 20000);
          continue;
        }
        approachMarkBridgeCell(bot, x, y, z);
        const feetNow = blockAt(bot, x, y, z);
        const headNow = blockAt(bot, x, y + 1, z);
        const verifiedFloor = blockAt(bot, x, y - 1, z);
        if (standableFloor(verifiedFloor) && isAir(feetNow) && isAir(headNow) && !approachBridgeThreat(bot)) {
          const stepEnd = Math.min(deadline, Date.now() + 2600);
          let went = false;
          try {
            // The cell is already verified and cardinal. A direct sneak step
            // is safer than asking the generic pathfinder to path onto a
            // one-wide deck it commonly marks as an exposed edge.
            went = await sneakStep(bot, x, y, z, stepEnd).catch(() => false);
            if (!went) went = await safeStepGoto(x, y, z, 0.35, stepEnd, true).catch(() => false);
          } finally {
            try { bot.setControlState?.("sneak", false); } catch { /* best effort */ }
          }
          if (went) return approachNoteMove(bot, target, "bridge-gap");
        }
        try { bot.setControlState?.("sneak", false); } catch { /* best effort */ }
        sawPlaceFail = true;
      }
    }
   }
  }
  return {
    moved: false,
    reason: sawLava ? "lava-veto"
      : sawThreat ? "threat-veto"
      : sawCellVeto ? "cell-veto"
      : sawNoMat ? "bridge-no-material"
      : sawPlaceFail ? "bridge-place-fail"
      : sawRunLimit ? "bridge-length-veto"
      : sawVoid ? "void-veto"
      : sawWall ? "sealed-wall"
      : sawNoFloor ? "no-safe-floor"
      : sawWalkFail ? "walk-blocked"
      : "no-safe-step",
  };
}

// Contact approach — ONE verified hop toward a scanned fortress target
// (brickwork, the blaze cage, a recorded site, or a hovering blaze to
// chase). The old code issued a raw 60-90s goto on first brick contact
// and walked lava lips: here every leg must pass pathStandable (lava or
// a void>3 refuse the move outright), stay within a ≤3 drop of the
// walker's level, and run under safeGoto's fall/lava abort. Far hops hold
// the walker's own deck level — battlement brick often sits below the
// approach deck; the last ≤20m leg takes the target's y.
//   "near"    — already inside ~2.5m of the target cell
//   "went"    — a verified hop was walked
//   "refused" — scanned, but no safe leg exists right now
//   null      — no position / no target
export async function fortressApproach(bot, mcData, target, deadline, opts = {}) {
  const me = bot.entity?.position;
  const entryPos = me ? { x: Number(me.x), y: Number(me.y), z: Number(me.z) } : null;
  const hp0 = Number(bot?.health);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  let interruptWatch = null;
  let interruptSeen = null;
  const finish = (result, reason) => {
    if (interruptWatch) {
      clearInterval(interruptWatch);
      interruptWatch = null;
    }
    let outResult = result;
    let outReason = reason;
    let microEvidence = null;
    try {
      if (target && Number.isFinite(target.x) && Number.isFinite(target.z)) {
        microEvidence = approachMicroNetEvidence(bot, target, result, reason, entryPos);
        if (microEvidence) {
          const afterM = approachTargetMetrics(bot?.entity?.position, target);
          const rec = approachLevelRecord(bot, target);
          if (result === "went" && (microEvidence.noNetProgress === true || approachMicroOscillating(rec, afterM, target, microEvidence))) {
            outResult = "refused";
            outReason = /(?:^|;)no-net-progress(?:$|;)/.test(String(reason || "")) ? reason : `${reason};no-net-progress`;
          }
        }
      }
      if ((outResult === "went" || outResult === "near" || outResult === "refused") && target && Number.isFinite(target.x) && Number.isFinite(target.z)) {
        approachNoteAccessOutcome(bot, target, outResult, outReason, microEvidence);
      }
    } catch {}
    try {
      bot._lastFortressApproach = {
        result: outResult,
        reason: outReason,
        x: target?.x != null ? Math.floor(target.x) : null,
        y: target?.y != null ? Math.floor(target.y) : null,
        z: target?.z != null ? Math.floor(target.z) : null,
        at: Date.now(),
      };
    } catch {
      /* diagnostics only */
    }
    return outResult;
  };
  const noteInterrupt = () => {
    const reason = approachSeriesInterrupt(bot, hp0, opts, hurtAt0);
    if (!reason) return null;
    if (!interruptSeen) {
      interruptSeen = reason;
      try {
        bot._fortressApproachInterrupt = { reason, at: Date.now() };
      } catch {}
    }
    approachInterruptHalt(bot, reason);
    return reason;
  };
  if ((bot?._combatInterruptUntil || 0) > Date.now() && !(opts?.allowBlazeContact === true && bot?._combatInterruptTarget === "blaze")) {
    return finish(null, "combat-interrupt");
  }
  if (!me || !target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return finish(null, "no-position");
  try {
    bot._fortressApproachInterrupt = null;
  } catch {}
  try {
    interruptWatch = setInterval(noteInterrupt, 60);
    if (interruptWatch.unref) interruptWatch.unref();
  } catch {}
  const initialInterrupt = noteInterrupt();
  if (initialInterrupt) return finish(null, initialInterrupt);
  if (opts?.spawnerTarget === true) noteBlazeSpawnerTarget(bot, target);
  const end = Number.isFinite(deadline) ? deadline : Date.now() + STEP_MS;
  approachNoteTrail(bot);
  approachNoteProgress(bot, target);
  const levelRec = approachLevelRecord(bot, target);
  if (levelRec?.postDemoteBackoffWanted) {
    levelRec.postDemoteBackoffWanted = false;
    levelRec.postDemoteBackoffN = (levelRec.postDemoteBackoffN || 0) + 1;
    levelRec.postDemoteFastFails = 0;
    const nowBackoff = Date.now();
    if (!levelRec.postDemoteBackoffAnchor || nowBackoff - (levelRec.postDemoteBackoffAnchor.at || 0) > 120000) {
      levelRec.postDemoteBackoffAnchor = { x: me.x, z: me.z, at: nowBackoff };
    }
    const anchor = levelRec.postDemoteBackoffAnchor;
    const backoffTrail = Math.hypot(me.x - (anchor.x ?? me.x), me.z - (anchor.z ?? me.z));
    if (backoffTrail < 14) {
      const backedOut = await approachTrailbackStep(bot, mcData, target, Math.min(end, Date.now() + 4500)).catch(() => false);
      if (backedOut) return finish("went", "post-demote-angle-backoff;micro=trailback");
    }
  }
  const dx = target.x - me.x;
  const dz = target.z - me.z;
  const dh = Math.hypot(dx, dz);
  const ty = Number.isFinite(target.y) ? Math.floor(target.y) : Math.floor(me.y);
  const my = Math.floor(me.y);
  const startX = me.x;
  const startY = me.y;
  const startZ = me.z;
  const startD3 = Math.hypot(startX - target.x, startY - ty, startZ - target.z);
  const verticalGap = Math.abs(my - ty);
  const closeVertical = verticalGap > 3 && dh <= 2.5;
  if (dh < 2.5 && Math.abs(my - ty) <= 2) return finish("near", "already-near");
  // iter201: a long hop must not land in the middle of a dense live pack. When
  // the target carries a >=3 blaze pack and the bot is still well outside it
  // (dh > 7.5m), cap the leg so it stops on the perimeter ring (~7m from the
  // pack anchor) instead of the cage centre. split5 then owns the last metres
  // with its shield/crowd hold. A below-spawner climb (the iter200 step-up) is
  // exempt so that contract stays byte-for-byte, and loose packs keep the old
  // Math.min(20, dh) leg.
  const belowClimb = Number.isFinite(target.y) && ty - my > 1.6 && dh <= 12;
  const hop = approachPackHop(bot, target, dh, belowClimb);
  const packMoveOpts = blazePackControlledMoveOpts(opts);
  const directFinal = hop >= dh - 0.5;
  // iter103: a horizontally close fortress sample far below the deck is not a
  // safe final leg. Keep the long hop at deck height first; if no ordinary
  // leg exists, the guarded microstep may take one verified step down instead
  // of either committing a >3 block drop or refusing the whole structure.
  const steepFinal = directFinal && my - ty > 3;
  const finalLeg = directFinal && !steepFinal;
  const hx = Math.floor(me.x + (dx / dh) * hop);
  const hz = Math.floor(me.z + (dz / dh) * hop);
  const hy = finalLeg ? ty : Math.floor(me.y);
  const mx = Math.floor(me.x);
  const mz = Math.floor(me.z);
  const shelfBypass = opts?.preferDown === true && dh > 12 && ty >= my && my - 1 >= ty - 6;
  const microFallback = async (reason) => {
    const preInterrupt = noteInterrupt();
    if (preInterrupt) return finish(null, preInterrupt);
    if (Date.now() > end - 2500) return finish("refused", reason);
    const micro = await fortressMicroSeries(bot, mcData, target, Math.min(end, Date.now() + 9000), opts);
    if (micro?.moved) return finish("went", `${reason};micro=${micro.reason || "step"}`);
    if (!micro?.moved && /^(combat-interrupt|fire-interrupt|fireball-interrupt|hurt-interrupt|blaze-close|melee-close)$/.test(micro?.reason || "")) {
      return finish(null, noteInterrupt() || micro.reason);
    }
    if (interruptSeen) return finish(null, interruptSeen);
    if (!micro?.moved && /^(?:no-safe-floor|sealed-wall|no-safe-step|cell-veto)$/.test(micro?.reason || "") && farDescentEligible(bot, target, opts)) {
      const primary = approachStepCandidates(me, target)[0] || { x: 0, z: 0 };
      farDescentNoteEdgeFailure(bot, target, Math.floor(me.x), Math.floor(me.y), Math.floor(me.z), primary, micro.reason);
      const descent = await fortressFarDescentStep(bot, mcData, target, Math.min(end, Date.now() + 4200), opts, true).catch(() => ({ moved: false, reason: "far-descent-error" }));
      if (descent?.moved) return finish("went", `${reason};micro=${micro.reason};far-descent=${descent.reason || "step-down"}`);
      if (/^(combat-interrupt|fire-interrupt|fireball-interrupt|hurt-interrupt|blaze-close|melee-close|pack-close)$/.test(descent?.reason || "")) {
        return finish(null, noteInterrupt() || descent.reason);
      }
      const farReason = descent?.reason || "no-step";
      const farSub = [
        descent?.lateralReason ? `lat=${descent.lateralReason}` : null,
        descent?.digReason ? `dig=${descent.digReason}` : null,
      ].filter(Boolean).join(" ");
      return finish("refused", `${reason};micro=${micro.reason};far-descent=${farReason}${farSub ? ` ${farSub}` : ""}`);
    }
    return finish("refused", `${reason};micro=${micro?.reason || "no-step"}`);
  };
  try {
  if (closeVertical) return await microFallback(my > ty ? "no-safe-descent" : "vertical-blocked");
  if (shelfBypass) return await microFallback("level-stall");
  // A drop the sea keeps: the goal sits >3 under the deck. Try a guarded
  // one-cell descent/alternate angle before refusing the target outright.
  if (my - hy > 3) return await microFallback(`vertical-drop-${my - hy}`);
  // run 101157: downhill legs land under the same 3x3 drop scan. This veto is
  // terminal for the raw leg — the microstep uses the same scan per cell and
  // cannot make a void column safer, so do not spend its budget here.
  if (hy < my && !dropSafe(bot, hx, hy, hz)) {
    fortressHaltAtCliff(bot, "drop-veto");
    return finish("refused", "drop-veto");
  }
  // A basalt pocket at the landing gets capped first when possible. If it
  // cannot be capped, the local microstep still gets one chance to bypass.
  // A remote pocket that cannot be plugged must not paralyse the approach
  // before the one-cell bypass machinery even runs. Keep the honest refusal
  // when every cardinal/side/step-up candidate is unsafe, but let microstep
  // try those clean alternatives first.
  const landingHot = lavaPocketsNear(bot, hx, hy, hz);
  if (landingHot.length) {
    // iter106 run 126: a 20m lookahead endpoint is outside interaction
    // reach. Trying to cap it there only burns one 5s place timeout per
    // pocket while the boots never move. Probe it cheaply, remember the hot
    // cells, and hand control to the one-cell bypasser; once the approach is
    // close enough that a plug can really reach the pocket, keep the old
    // cap-before-move contract.
    const plugDist = Math.hypot(hx + 0.5 - me.x, hy - me.y, hz + 0.5 - me.z);
    if (plugDist > 7 || !(await plugLavaNear(bot, hx, hy, hz, 16, end))) {
      approachNoteCellVeto(bot, hx, hy, hz);
      for (const [px, py, pz] of landingHot) approachNoteCellVeto(bot, px, py, pz);
      return await microFallback("lava-plug-refused");
    }
  }
  if (!pathStandable(bot, mx, my, mz, hx, hy, hz)) return await microFallback("path-unstandable");
  const went = await safeGoto(bot, mcData, hx, hy, hz, finalLeg ? 2 : 1, end, !finalLeg, packMoveOpts);
  if (!went) return await microFallback("goto-refused");
  const after = bot.entity?.position;
  const travel = after ? Math.hypot(after.x - startX, after.y - startY, after.z - startZ) : 0;
  const afterH = after ? Math.hypot(after.x - target.x, after.z - target.z) : Infinity;
  const afterD3 = after ? Math.hypot(after.x - target.x, after.y - ty, after.z - target.z) : Infinity;
  const verticalClosed = after ? Math.abs(after.y - ty) < Math.abs(startY - ty) - 0.5 : false;
  const closing = afterD3 < startD3 - 0.2 || afterH < dh - 0.2 || verticalClosed;
  if (!after || travel < 0.35 || !closing) return await microFallback("no-3d-progress");
  return finish("went", finalLeg ? "final-leg" : steepFinal ? "deck-leg" : "hop");
  } finally {
    if (interruptWatch) {
      clearInterval(interruptWatch);
      interruptWatch = null;
    }
  }
}
// Wither skeletons stand 2.4 blocks — a corridor choked to 2 high is a
// wall to them while the bot still swings under the lintel. When one is
// inside ~10m: cap the choke cell(s) on the bot→skeleton line at head
// height (y+2), or raise a 2-tall wall of NETHER_BRIDGE_BLOCKS where no
// lintel face exists; back two cells off the screen; then hit it with the
// best sword, shield raised. The whole defense stays inside ~8s of the
// step budget. Returns true when a wither owned the tick.
async function witherScreen(bot, mcData, state, deadline) {
  const me0 = bot.entity?.position;
  if (!me0) return false;
  const nearest = () =>
    Object.values(bot.entities || {})
      .filter((e) => e?.position && e !== bot.entity && e.isValid !== false && entName(e) === "wither_skeleton")
      .sort((a, b) => dist3(bot.entity.position, a.position) - dist3(bot.entity.position, b.position))[0] || null;
  const ws = nearest();
  if (!ws || dist3(me0, ws.position) > 10) return false;
  const end = Math.min(Number.isFinite(deadline) ? deadline : Infinity, Date.now() + 8000);
  const mem = memOf(state);
  mem._witherScreens = (mem._witherScreens || 0) + 1;
  const me = bot.entity.position;
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  const dx = ws.position.x - me.x;
  const dz = ws.position.z - me.z;
  const h = Math.hypot(dx, dz) || 1;
  const ux = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0;
  const uz = ux === 0 ? Math.sign(dz) : 0;
  const wcx = Math.floor(ws.position.x);
  const wcz = Math.floor(ws.position.z);
  const solid = (b) => !!(b && !isAir(b) && b.boundingBox === "block");
  const open = (b) => !b || !solid(b);
  // Choke cells on the bot→skeleton line: the next column it must cross,
  // the one after (only while it is still a couple cells out), and the
  // lateral cell covering the corridor lane it actually walks.
  const choke = [];
  if (ux || uz) {
    choke.push([bx + ux, bz + uz]);
    if (h > 2.5) choke.push([bx + ux * 2, bz + uz * 2]);
    const latS = Math.sign(dx * -uz + dz * ux) || 1;
    choke.push([bx + ux - uz * latS, bz + uz + ux * latS]);
  }
  // A column is screened when its cap at y+2 is solid (a 2-high choke the
  // 2.4m skeleton cannot enter) or feet+head are both filled (the wall).
  const screenedCell = ([cx, cz]) =>
    solid(blockAt(bot, cx, by + 2, cz)) ||
    (solid(blockAt(bot, cx, by, cz)) && solid(blockAt(bot, cx, by + 1, cz)));
  const front = choke.find(screenedCell);
  // Already screened on the line and beyond sword reach — the wall holds;
  // the farm tick keeps working instead of re-screening a loaded wither
  // every step.
  if (front && dist3(me0, ws.position) > 4.5) return false;
  // the screen still eats stray fireballs — firm material first, any
  // bridge stack as fallback
  const mat = pickBridgeItem(bot, true);
  let calls = 0;
  let screenCell = front ? { x: front[0], z: front[1] } : null;
  for (const [cx, cz] of choke) {
    if (calls >= 4 || Date.now() > end - 2600) break;
    if (cx === bx && cz === bz) continue;
    if (cx === wcx && cz === wcz) continue;
    if (hotKind(blockAt(bot, cx, by, cz)) || hotKind(blockAt(bot, cx, by + 1, cz))) continue;
    if (!open(blockAt(bot, cx, by, cz)) && !open(blockAt(bot, cx, by + 1, cz))) continue;
    if (screenedCell([cx, cz])) {
      screenCell = { x: cx, z: cz };
      continue;
    }
    if (!mat) continue;
    // Lintel first: cap the passage at head height (y+2) — the 2-high gap
    // under it is too low for a 2.4m skeleton, not for the bot's blade.
    const cap = blockAt(bot, cx, by + 2, cz);
    if (open(cap)) {
      let done = false;
      for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ref = blockAt(bot, cx + fx, by + 2, cz + fz);
        if (!solid(ref) || hotKind(ref)) continue;
        calls += 1;
        done = await placeCellOn(bot, mcData, mat.name, cx, by + 2, cz, cx + fx, by + 2, cz + fz, end);
        break;
      }
      if (done) {
        screenCell = { x: cx, z: cz };
        continue;
      }
    }
    // No lintel face — the 2-tall wall: feet cell on the floor, head on it.
    if (!standableFloor(blockAt(bot, cx, by - 1, cz))) continue;
    if (!open(blockAt(bot, cx, by, cz))) continue;
    calls += 1;
    const feetDone = await placeCellOn(bot, mcData, mat.name, cx, by, cz, cx, by - 1, cz, end);
    if (!feetDone) continue;
    calls += 1;
    const headDone = await placeCellOn(bot, mcData, mat.name, cx, by + 1, cz, cx, by, cz, end);
    if (headDone) screenCell = { x: cx, z: cz };
  }
  // Two cells behind the screen — every retreat cell re-vets floor,
  // head-room, lava and the >3 void before it is stepped on.
  const anchor = screenCell || { x: bx, z: bz };
  let retreat = null;
  for (const [rx, rz] of [
    [anchor.x - ux * 2, anchor.z - uz * 2],
    [anchor.x - ux, anchor.z - uz],
    [bx - ux * 2, bz - uz * 2],
  ]) {
    if (rx === bx && rz === bz) continue;
    const feet = blockAt(bot, rx, by, rz);
    const head = blockAt(bot, rx, by + 1, rz);
    if (hotKind(feet) || hotKind(head)) continue;
    if (!open(feet) || !open(head)) continue;
    if (!standableFloor(blockAt(bot, rx, by - 1, rz))) continue;
    if (cellHazard(bot, rx, by, rz) || lavaGoal(bot, rx, by, rz)) continue;
    retreat = { x: rx, y: by, z: rz };
    break;
  }
  if (retreat && Date.now() < end - 1600) {
    await safeGoto(bot, mcData, retreat.x, retreat.y, retreat.z, 1, end);
  }
  // Best blade + off-hand shield: swing while it presses the screen — the
  // wither cannot reach through the 2-high opening the lintel leaves.
  const sword = bestSword(bot);
  if (sword && typeof bot.equip === "function") {
    try {
      await bot.equip(sword, "hand");
    } catch {
      /* swing anyway */
    }
  }
  let swings = 0;
  while (Date.now() < end && swings < 4) {
    const live = nearest();
    if (!live?.position || live.isValid === false) break;
    if (dist3(bot.entity?.position, live.position) > 5.5) break;
    if (!(Number(bot.health) >= 11)) break;
    try {
      if (typeof bot.lookAt === "function") {
        const p = live.position;
        const aim = typeof p.offset === "function" ? p.offset(0, 1.2, 0) : new Vec3(p.x, p.y + 1.2, p.z);
        await bot.lookAt(aim, true);
      }
    } catch {
      /* facing is best-effort */
    }
    if (bot.inventory?.slots?.[45]?.name === "shield") {
      try {
        activateShieldOnce(bot, true);
      } catch {
        /* no off-hand */
      }
    }
    try {
      bot.attack(live);
    } catch {
      break;
    }
    swings += 1;
    await sleep(400);
  }
  return true;
}

function blazeHurtWitness(bot, entity, timeoutMs = 140) {
  if (typeof bot?.on !== "function") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const detach = () => {
      try {
        if (typeof bot.removeListener === "function") bot.removeListener("entityHurt", onHit);
        else if (typeof bot.off === "function") bot.off("entityHurt", onHit);
      } catch {}
    };
    const finish = (hit) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      detach();
      resolve(hit);
    };
    const onHit = (hurt) => {
      if (hurt === entity || (entity?.id != null && hurt?.id === entity.id)) finish(true);
    };
    timer = setTimeout(() => finish(false), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      bot.on("entityHurt", onHit);
    } catch {
      finish(false);
    }
  });
}

async function attackBlaze(bot, blaze, deadline) {
  if (!blaze || NEVER_ATTACK.test(entName(blaze))) return { swings: 0, hits: 0 };
  if (entName(blaze) !== "blaze") return { swings: 0, hits: 0 };
  const hp0 = Number(bot?.health ?? 20);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  let aborted = null;
  const shield = bot.inventory?.slots?.[45];
  let faced = false;
  try {
    if (typeof bot.lookAt === "function") {
      const p = blaze.position;
      const aim = typeof p.offset === "function" ? p.offset(0, 1.2, 0) : new Vec3(p.x, p.y + 1.2, p.z);
      await bot.lookAt(aim, true);
      faced = true;
    }
  } catch {
    faced = false;
  }
  if (shield?.name === "shield" && (faced || inFront(bot, blaze))) {
    try {
      activateShieldOnce(bot, true);
    } catch {
      /* no use */
    }
  }
  const sword = swordItem(bot);
  if (sword && typeof bot.equip === "function") {
    try {
      await bot.equip(sword, "hand");
    } catch {
      /* swing anyway */
    }
  }
  if (typeof bot.attack !== "function") return { swings: 0, hits: 0 };
  let swings = 0;
  let hits = 0;
  for (let i = 0; i < 6; i++) {
    if (Date.now() > deadline) break;
    if (legacyBlazeHurtNow(bot, hp0, hurtAt0)) {
      aborted = Number(bot.health) <= 15 ? "hp" : "hurt";
      break;
    }
    if (countNamed(bot, "blaze_rod") >= 7) break;
    const live = bot.entities?.[blaze.id] || blaze;
    if (!live?.position || live.isValid === false) break;
    const name = entName(live);
    if (name !== "blaze" || NEVER_ATTACK.test(name)) break;
    if (blazeUnsafe(bot, live)) break;
    const me = bot.entity?.position;
    if (!me || dist3(me, live.position) > 4.25) break;
    const eye = { x: me.x, y: me.y + 1.55, z: me.z };
    const foeEye = { x: live.position.x, y: live.position.y + 1.2, z: live.position.z };
    if (!approachLineOfSight(bot, eye, foeEye)) break;
    try {
      const witness = blazeHurtWitness(bot, live);
      await Promise.resolve(bot.attack(live));
      swings += 1;
      const after = blaze.id != null ? bot.entities?.[blaze.id] : live;
      const [hit] = await Promise.all([witness, sleep(400)]);
      if (hit || !after || after.isValid === false) hits += 1;
      if (legacyBlazeHurtNow(bot, hp0, hurtAt0)) {
        aborted = Number(bot.health) <= 15 ? "hp" : "hurt";
        break;
      }
    } catch {
      break;
    }
  }
  if (aborted) await holdShield(bot, blaze);
  return { swings, hits, aborted };
}

function blazeOnLava(bot, blaze) {
  const p = blaze?.position;
  if (!p) return true;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  const lava = (b) => b?.name === "lava" || b?.name === "flowing_lava";
  return lava(blockAt(bot, x, y, z)) || lava(blockAt(bot, x, y - 1, z));
}

// Same lava-neighbor refuse as digSolid. The hold resolver digs one
// cell with bot.dig so a mock and a live pick both open it; it never
// opens a face that touches lava.
async function digHoldCell(bot, x, y, z, deadline, mcData = null) {
  const block = blockAt(bot, x, y, z);
  if (!block || isAir(block)) return true;
  if (!diggable(block) || hotKind(block)) return false;
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (hotKind(blockAt(bot, x + ox, y, z + oz)) === "lava") return false;
  }
  if (Date.now() > deadline - 800) return false;
  let seated = await equipPickFor(bot, block?.name);
  if (!seated && (/_sword$/.test(bot.heldItem?.name || "") || invItems(bot).some((i) => /_sword$/.test(i?.name || "") || (/^(diamond|netherite)_pickaxe$/.test(i?.name || "") && preciousPickReserved(i, block?.name))))) {
    if (mcData && (bot._netherSoftPickProtectAt || 0) <= Date.now()) {
      bot._netherSoftPickProtectAt = Date.now() + 8000;
      try {
        const { ensureNetherPick } = await import("./nether-gold.js");
        if (typeof ensureNetherPick === "function") await ensureNetherPick(bot, mcData, null, null).catch(() => null);
      } catch {}
      seated = await equipPickFor(bot, block?.name);
    }
    if (!seated) return null;
  }
  try {
    await bot.dig(block);
  } catch {
    return false;
  }
  const after = blockAt(bot, x, y, z);
  return !after || isAir(after);
}

// Run 110 stood on (184,69,-148) — dry basalt under the boots, the lava
// well 16m below — and returned blaze held — lava until the timeout.
// After four holds on one cell, plug a single lava block or take one
// sneak step onto a dry brick/rock cell toward a blaze that is not
// itself standing in lava. A step whose feet or floor is lava is refused.
async function unblockBlazeLava(bot, blazes, deadline, mem = null, mcData = null) {
  const me = bot.entity?.position;
  if (!me) return false;
  const x = Math.floor(me.x);
  const y = Math.floor(me.y);
  const z = Math.floor(me.z);
  let descentCapped = false;
  const dry = blazes.filter((b) => !blazeOnLava(bot, b));
  const aim = (dry[0] || blazes[0])?.position || null;
  const aimKey = aim ? `${Math.floor(aim.x)},${Math.floor(aim.y)},${Math.floor(aim.z)}` : "none";
  if (mem && mem._blazeLavaAnchorKey !== aimKey) {
    mem._blazeLavaAnchorKey = aimKey;
    mem._blazeLavaAnchorY = y;
  }
  const anchorY = mem?._blazeLavaAnchorY;
  const ranked = [];
  for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
    const nx = x + dx;
    const ny = y + dy;
    const nz = z + dz;
    if (ny < 40 || ny > 120) continue;
    if (lavaGoal(bot, nx, ny, nz)) continue;
    const body = blockAt(bot, nx, ny, nz);
    const head = blockAt(bot, nx, ny + 1, nz);
    const floor = blockAt(bot, nx, ny - 1, nz);
    if (hotKind(body) || hotKind(head) || hotKind(floor)) continue;
    if (dy < 0) {
      if (!dropSafe(bot, nx, ny, nz)) continue;
      if (!(isAir(body) || diggable(body))) continue;
    } else {
      if (body && !isAir(body) && !diggable(body)) continue;
      if (head && !isAir(head) && !diggable(head)) continue;
      if (!standableFloor(floor)) continue;
      if (!dropSafe(bot, nx, ny, nz)) continue;
    }
    let score = 0;
    const fname = floor?.name || "";
    if (fname.includes("nether_brick")) score += 8;
    if (aim) {
      const d0 = Math.hypot(me.x - aim.x, me.y - aim.y, me.z - aim.z);
      const d1 = Math.hypot(nx + 0.5 - aim.x, ny - aim.y, nz + 0.5 - aim.z);
      score += d0 - d1;
    }
    if (dy < 0 && aim && aim.y < me.y - 4) score += 4;
    // The lava-hold resolver may take a short recovery step down, but it is
    // not a vertical blaze-chase: after three net descent blocks the safe
    // horizontal/up tunnel/exploration owns the route instead of drilling
    // ten-plus levels after an unreachable well blaze.
    if (dy < 0 && Number.isFinite(anchorY) && y <= anchorY - 3) {
      descentCapped = true;
      continue;
    }
    ranked.push({ nx, ny, nz, dy, score });
  }
  if (mem) mem._blazeLavaDescentCapped = descentCapped;
  ranked.sort((a, b) => b.score - a.score);
  for (const c of ranked) {
    if (Date.now() > deadline - 700) break;
    try { bot.setControlState("sneak", true); } catch { /* over the well */ }
    if (!(isAir(blockAt(bot, c.nx, c.ny, c.nz)))) {
      if (!(await digHoldCell(bot, c.nx, c.ny, c.nz, deadline, mcData))) continue;
    }
    const head = blockAt(bot, c.nx, c.ny + 1, c.nz);
    if (head && !isAir(head)) {
      if (!(await digHoldCell(bot, c.nx, c.ny + 1, c.nz, deadline, mcData))) continue;
    }
    if (lavaGoal(bot, c.nx, c.ny, c.nz) || !dropSafe(bot, c.nx, c.ny, c.nz)) continue;
    const ok = await sneakStep(bot, c.nx, c.ny, c.nz, deadline).catch(() => false);
    const np = bot.entity?.position;
    if (!ok || !np) continue;
    const fx = Math.floor(np.x);
    const fy = Math.floor(np.y);
    const fz = Math.floor(np.z);
    if (lavaGoal(bot, fx, fy, fz)) continue;
    if (fx !== x || fy !== y || fz !== z) return true;
  }
  // No dry step. A single adjacent lava cell can be plugged under sneak.
  // A well (more than one cell) is not a project, and the bot's own cell
  // is never the place target.
  const lavaCells = [];
  for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -2, 0]]) {
    const b = blockAt(bot, x + dx, y + dy, z + dz);
    if (b?.name === "lava" || b?.name === "flowing_lava") lavaCells.push([x + dx, y + dy, z + dz]);
  }
  if (lavaCells.length === 1 && coverItem(bot)) {
    const [lx, ly, lz] = lavaCells[0];
    if (!(lx === x && ly === y && lz === z)) {
      try { bot.setControlState("sneak", true); } catch { /* over the well */ }
      const plugged = await placeIntoCell(bot, coverItem(bot), lx, ly, lz);
      const now = blockAt(bot, lx, ly, lz);
      if (plugged && now && now.name !== "lava" && now.name !== "flowing_lava") return true;
    }
  }
  return false;
}

const BLAZE_LAVA_POCKET_MS = 30000;
const BLAZE_LAVA_POCKET_CYCLES = 8;
const BLAZE_LAVA_POCKET_SPAN_M = 4;
const BLAZE_LAVA_BLOCK_MS = 90000;
const BLAZE_LAVA_RETREAT_MAX_STEPS = 8;
const BLAZE_LAVA_RETREAT_MAX_TRAIL_M = 14;
const BLAZE_LAVA_RETREAT_COOLDOWN_MS = 45000;
const BLAZE_LAVA_RETREAT_EPISODE_MS = 120000;
const BLAZE_LAVA_REMOTE_HOLD_MAX_STEPS = 3;
const BLAZE_LAVA_REMOTE_HOLD_MAX_MS = 6000;
const BLAZE_LAVA_REMOTE_STEP_MS = 3000;
const BLAZE_LAVA_REMOTE_HOLD_COOLDOWN_MS = 20000;
const BLAZE_LAVA_REMOTE_PICKUP_MS = 1000;
const BLAZE_LAVA_REMOTE_UNBLOCK_MAX = 1;
const BLAZE_LAVA_REMOTE_UNBLOCK_COOLDOWN_MS = 45000;
const BLAZE_LAVA_REMOTE_UNBLOCK_EPISODE_MS = 120000;
const BLAZE_LAVA_REMOTE_ROUTE_MAX_EVENTS = 5;
const BLAZE_LAVA_REMOTE_ROUTE_MAX_MS = 20000;
const BLAZE_LAVA_REMOTE_ROUTE_COOLDOWN_MS = 60000;

function blazeRemoteLavaRouteEpisode(mem, now = Date.now()) {
  if (!mem) return null;
  let rec = mem._blazeLavaRemoteRoute;
  if (!rec || ((rec.coolUntil || 0) > 0 && now >= rec.coolUntil)) {
    rec = mem._blazeLavaRemoteRoute = { n: 0, since: now, coolUntil: 0 };
  }
  return rec;
}

function blazeRemoteLavaRouteCapped(rec, now = Date.now()) {
  if (!rec) return false;
  if ((rec.coolUntil || 0) > now) return true;
  return (rec.n || 0) >= BLAZE_LAVA_REMOTE_ROUTE_MAX_EVENTS || now - (rec.since || now) >= BLAZE_LAVA_REMOTE_ROUTE_MAX_MS;
}

function blazeRemoteLavaRouteNote(rec, now = Date.now()) {
  if (!rec) return;
  rec.n = (rec.n || 0) + 1;
  if ((rec.n || 0) >= BLAZE_LAVA_REMOTE_ROUTE_MAX_EVENTS || now - (rec.since || now) >= BLAZE_LAVA_REMOTE_ROUTE_MAX_MS) {
    rec.coolUntil = now + BLAZE_LAVA_REMOTE_ROUTE_COOLDOWN_MS;
  }
}

function blazeRemoteLavaEpisode(mem, me, now = Date.now()) {
  if (!mem || !me) return null;
  const key = `${Math.floor(me.x / 8)},${Math.floor(me.z / 8)}`;
  let rec = mem._blazeLavaRemoteHold;
  if (!rec || rec.key !== key || ((rec.coolUntil || 0) > 0 && now >= rec.coolUntil)) {
    rec = mem._blazeLavaRemoteHold = { key, n: 0, since: now, coolUntil: 0 };
  }
  return rec;
}

function blazeRemoteLavaCapped(rec, now = Date.now()) {
  if (!rec) return false;
  if ((rec.coolUntil || 0) > now) return true;
  return (rec.n || 0) >= BLAZE_LAVA_REMOTE_HOLD_MAX_STEPS || now - (rec.since || now) >= BLAZE_LAVA_REMOTE_HOLD_MAX_MS;
}

function blazeRemoteLavaCapNote(rec, now = Date.now()) {
  if (!rec) return;
  rec.coolUntil = now + BLAZE_LAVA_REMOTE_HOLD_COOLDOWN_MS;
}

function blazeRemoteLavaUnblockEpisode(mem, me, now = Date.now()) {
  if (!mem || !me) return null;
  const key = `${Math.floor(me.x / 16)},${Math.floor(me.z / 16)}`;
  let rec = mem._blazeLavaRemoteUnblock;
  if (!rec || rec.key !== key || now - (rec.since || 0) > BLAZE_LAVA_REMOTE_UNBLOCK_EPISODE_MS) {
    rec = mem._blazeLavaRemoteUnblock = { key, n: 0, since: now, coolUntil: 0 };
  }
  return rec;
}

function blazeRemoteLavaUnblockOpen(rec, now = Date.now()) {
  if (!rec) return true;
  return (rec.n || 0) < BLAZE_LAVA_REMOTE_UNBLOCK_MAX && (rec.coolUntil || 0) <= now;
}

function blazeRemoteLavaUnblockNote(rec, now = Date.now()) {
  if (!rec) return;
  rec.n = (rec.n || 0) + 1;
  if ((rec.n || 0) >= BLAZE_LAVA_REMOTE_UNBLOCK_MAX) rec.coolUntil = now + BLAZE_LAVA_REMOTE_UNBLOCK_COOLDOWN_MS;
}

function blazeLavaPocketNote(mem, me, now = Date.now()) {
  if (!mem || !me) return { due: false, n: 0, span: 0 };
  let rec = mem._blazeLavaPocket;
  if (!rec || now - (rec.at || 0) > 45000) {
    rec = mem._blazeLavaPocket = { since: now, at: now, n: 0, samples: [] };
  }
  rec.n = (rec.n || 0) + 1;
  rec.at = now;
  rec.samples.push({ x: me.x, y: me.y, z: me.z, at: now });
  rec.samples = rec.samples.filter((s) => now - s.at <= 35000).slice(-16);
  let span = 0;
  for (const a of rec.samples) {
    for (const b of rec.samples) {
      span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  }
  const stationary = now - rec.since >= BLAZE_LAVA_POCKET_MS && span <= BLAZE_LAVA_POCKET_SPAN_M;
  return { rec, due: rec.n >= BLAZE_LAVA_POCKET_CYCLES || stationary, n: rec.n, span };
}

function blazeMarkLavaBlocked(bot, mem, me, threats, spawner) {
  const now = Date.now();
  const x = Math.floor(me.x);
  const y = Math.floor(me.y);
  const z = Math.floor(me.z);
  mem._blazeLavaBlockedUntil = Math.max(mem._blazeLavaBlockedUntil || 0, now + BLAZE_LAVA_BLOCK_MS);
  mem._blazeLavaBlockedCell = { x, y, z, at: now };
  approachNoteCellVeto(bot, x, y, z, BLAZE_LAVA_BLOCK_MS);
  const aim = spawner || threats?.[0]?.position || null;
  if (!aim) return;
  const dx = aim.x - me.x;
  const dy = aim.y - me.y;
  const dz = aim.z - me.z;
  const dirs = [];
  if (Math.abs(dx) > 0.75) dirs.push([Math.sign(dx), 0, 0]);
  if (Math.abs(dz) > 0.75) dirs.push([0, 0, Math.sign(dz)]);
  if (dy < -1) dirs.push([0, -1, 0]);
  if (dy > 1) dirs.push([0, 1, 0]);
  for (const [sx, sy, sz] of dirs.slice(0, 3)) {
    approachNoteCellVeto(bot, x + sx, y + sy, z + sz, BLAZE_LAVA_BLOCK_MS);
  }
}

function blazeLavaRetreatEpisode(mem, me, awayFrom, now = Date.now()) {
  const key = awayFrom && Number.isFinite(awayFrom.x) && Number.isFinite(awayFrom.z)
    ? `${Math.floor(awayFrom.x)},${Math.floor(awayFrom.z)}`
    : "local";
  let rec = mem?._blazeLavaRetreat;
  if (!rec || rec.key !== key || now - (rec.startedAt || 0) > BLAZE_LAVA_RETREAT_EPISODE_MS) {
    rec = mem._blazeLavaRetreat = { key, steps: 0, startX: me.x, startZ: me.z, startedAt: now, done: false, coolUntil: 0 };
  } else if (rec.done && now >= (rec.coolUntil || 0)) {
    mem._blazeLavaRetreat = rec = { key, steps: 0, startX: me.x, startZ: me.z, startedAt: now, done: false, coolUntil: 0 };
  }
  return rec;
}

function blazeLavaRetreatOpen(rec, me, now = Date.now(), remote = false) {
  if (!rec || rec.done) return false;
  const maxSteps = remote ? 2 : BLAZE_LAVA_RETREAT_MAX_STEPS;
  const maxTrail = remote ? 5 : BLAZE_LAVA_RETREAT_MAX_TRAIL_M;
  if ((rec.steps || 0) >= maxSteps) return false;
  if (Math.hypot(me.x - (rec.startX ?? me.x), me.z - (rec.startZ ?? me.z)) >= maxTrail) return false;
  return now >= (rec.coolUntil || 0);
}

function blazeLavaRetreatNote(rec, me, now = Date.now(), remote = false) {
  if (!rec) return;
  rec.steps = (rec.steps || 0) + 1;
  const maxSteps = remote ? 2 : BLAZE_LAVA_RETREAT_MAX_STEPS;
  const maxTrail = remote ? 5 : BLAZE_LAVA_RETREAT_MAX_TRAIL_M;
  const trail = Math.hypot(me.x - (rec.startX ?? me.x), me.z - (rec.startZ ?? me.z));
  if ((rec.steps || 0) >= maxSteps || trail >= maxTrail) {
    rec.done = true;
    rec.coolUntil = now + (remote ? BLAZE_LAVA_REMOTE_ROUTE_COOLDOWN_MS : BLAZE_LAVA_RETREAT_COOLDOWN_MS);
  }
}

async function blazeLavaRetreatStep(bot, mcData, mem, awayFrom, deadline) {
  const end = Math.min(Number.isFinite(deadline) ? deadline : Date.now() + 4500, Date.now() + 4500);
  if (await approachTrailbackStep(bot, mcData, awayFrom, end).catch(() => false)) return true;
  const me = bot?.entity?.position;
  if (!me) return false;
  const ax = awayFrom && Number.isFinite(awayFrom.x) ? Math.floor(awayFrom.x) + 0.5 : null;
  const az = awayFrom && Number.isFinite(awayFrom.z) ? Math.floor(awayFrom.z) + 0.5 : null;
  const awayH = ax == null ? null : Math.hypot(me.x - ax, me.z - az);
  const openCell = (x, y, z, strict) => {
    if (lavaGoal(bot, x, y, z) || cellHazard(bot, x, y, z)) return false;
    if (strict && !dropSafe(bot, x, y, z)) return false;
    const floor = blockAt(bot, x, y - 1, z);
    const feet = blockAt(bot, x, y, z);
    const head = blockAt(bot, x, y + 1, z);
    return standableFloor(floor) && isAir(feet) && isAir(head);
  };
  const stepTo = async (x, y, z, strict = false) => {
    if (!openCell(x, y, z, strict)) return false;
    const hopEnd = Math.min(end, Date.now() + 2400);
    let went = await safeGoto(bot, mcData, x + 0.5, y, z + 0.5, 0.65, hopEnd, true).catch(() => false);
    if (!went) {
      const micro = await fortressMicroStep(bot, mcData, { x: x + 0.5, y, z: z + 0.5 }, hopEnd, { moveOnly: true }).catch(() => null);
      went = micro?.moved === true;
    }
    if (!went) went = await sneakStep(bot, x, y, z, hopEnd).catch(() => false);
    const np = bot.entity?.position;
    if (!went || !np || Math.hypot(np.x - (x + 0.5), np.z - (z + 0.5)) >= 1.6) return false;
    if (lavaGoal(bot, Math.floor(np.x), Math.floor(np.y), Math.floor(np.z))) return false;
    approachNoteTrail(bot);
    return true;
  };
  const trail = Array.isArray(mem?._safeTrail) ? mem._safeTrail : [];
  let tried = 0;
  for (let i = trail.length - 1; i >= 0 && tried < 8 && Date.now() < end - 800; i--) {
    const cur = bot.entity?.position;
    const c = trail[i];
    if (!cur || !c) break;
    const hd = Math.hypot(c.x + 0.5 - cur.x, c.z + 0.5 - cur.z);
    if (hd < 0.65 || hd > 7 || Math.abs((c.y ?? Math.floor(cur.y)) - Math.floor(cur.y)) > 2) continue;
    if (awayH != null) {
      const cH = Math.hypot(c.x + 0.5 - ax, c.z + 0.5 - az);
      const curH = Math.hypot(cur.x - ax, cur.z - az);
      if (cH <= curH + 0.2) continue;
    }
    tried += 1;
    if (await stepTo(c.x, c.y, c.z, false)) return true;
  }
  const cur = bot.entity?.position;
  if (!cur || Date.now() > end - 900) return false;
  const bx = Math.floor(cur.x);
  const by = Math.floor(cur.y);
  const bz = Math.floor(cur.z);
  const candidates = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, 1]) {
      const x = bx + dx;
      const y = by + dy;
      const z = bz + dz;
      if (!openCell(x, y, z, true)) continue;
      let gain = 0;
      if (awayH != null) {
        const h0 = Math.hypot(cur.x - ax, cur.z - az);
        const h1 = Math.hypot(x + 0.5 - ax, z + 0.5 - az);
        gain = h1 - h0;
        if (gain < 0.2) continue;
      }
      candidates.push({ x, y, z, score: gain + dy * 0.35 });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const c of candidates.slice(0, 4)) {
    if (Date.now() > end - 700) break;
    if (await stepTo(c.x, c.y, c.z, true)) return true;
  }
  return false;
}

function legacyBlazeFireEscapeCell(bot, threatPos = null) {
  const me = bot?.entity?.position;
  if (!me) return null;
  const fx = Math.floor(me.x);
  const fy = Math.floor(me.y);
  const fz = Math.floor(me.z);
  let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (const dy of [0, -1, 1]) {
      const x = fx + dx;
      const y = fy + dy;
      const z = fz + dz;
      if (dx && dz) {
        const c1 = blockAt(bot, fx + dx, fy, fz);
        const c2 = blockAt(bot, fx, fy, fz + dz);
        if ((c1 && !isAir(c1) && c1.boundingBox === "block") || (c2 && !isAir(c2) && c2.boundingBox === "block")) continue;
      }
      const floor = blockAt(bot, x, y - 1, z);
      const feet = blockAt(bot, x, y, z);
      const head = blockAt(bot, x, y + 1, z);
      if (!standableFloor(floor) || hotKind(floor) || hotKind(feet) || hotKind(head)) continue;
      if ((feet && !isAir(feet) && feet.boundingBox === "block") || (head && !isAir(head) && head.boundingBox === "block")) continue;
      if (cellHazard(bot, x, y, z) || (dy < 0 && !dropSafe(bot, x, y, z))) continue;
      const center = { x: x + 0.5, y, z: z + 0.5 };
      const gain = threatPos ? dist3(center, threatPos) - dist3(me, threatPos) : 0;
      const score = gain * 1.8 - Math.abs(dy) * 2.2 - (dx && dz ? 0.35 : 0);
      if (!best || score > best.score) best = { x, y, z, score };
    }
  }
  return best;
}

async function legacyBlazeFireEscape(bot, threatPos = null, deadline = Date.now() + 900) {
  if (!isEntityOnFire(bot) && !isTouchingHot(bot) && !bot?.entity?.isInLava) return false;
  const cell = legacyBlazeFireEscapeCell(bot, threatPos);
  if (!cell) return false;
  const left = Math.max(220, Math.min(700, deadline - Date.now()));
  if (!(left >= 220)) return false;
  return await controlStepToCell(bot, cell, { facePos: threatPos, timeoutMs: left, centerTolerance: 0.32 }).catch(() => false);
}

// hp 14-15 with a full food bar is safe travel time when the blaze cannot
// currently reach the bot and the verified cage is still far away. The old
// owner repeatedly shield-ate in place until a regen tick; this predicate is
// deliberately narrow so burning, incoming fireballs, close line-of-sight,
// fresh hurt, low food, or a nearby camp still use the defensive heal hold.
function legacyBlazeHealCanTravel(bot, blaze, course, now = Date.now()) {
  const me = bot?.entity?.position;
  const anchor = course?.position || course;
  if (!me || !blaze?.position || !anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.z)) return false;
  const hp = Number(bot?.health ?? 20);
  const food = Number(bot?.food ?? 20);
  if (!(hp >= 14 && hp <= 15) || food < 18) return false;
  if (dist3(me, anchor) <= 24) return false;
  if (isEntityOnFire(bot) || isTouchingHot(bot) || bot?.entity?.isInLava) return false;
  if (now - Number(bot?._lastHurtAt || 0) < 1600) return false;
  if (approachIncomingFireball(bot, 18)) return false;
  if (approachCloseBlaze(bot, 6)) return false;
  return true;
}

export async function farmBlazeStep(bot, mcData, state, log) {
  if (!bot?.entity?.position) return null;
  if (state?._legacySpawnerZone) return null;
  const blazes = blazeEntities(bot, 32); // the open blaze cluster
  // 64m spawner scan on travel cadence — a cached cage survives until it
  // is broken; the rescan follows the beam instead of the step clock.
  const fmem = memOf(state);
  const cachedSpawner = fmem._scSpawner || null;
  if (cachedSpawner) noteBlazeSpawnerTarget(bot, cachedSpawner);
  let spawner = cachedSpawner;
  if (spawner && approachTargetDemoted(bot, spawner)) spawner = null;
  if (movedScan(bot, fmem, "spawner", 16)) {
    const hit = nearestBlazeSpawner(bot, 64, (pos) => !approachTargetDemoted(bot, pos));
    if (hit) {
      spawner = hit;
      fmem._scSpawner = { x: hit.x, y: hit.y, z: hit.z };
      noteBlazeSpawnerTarget(bot, hit);
    } else if (cachedSpawner) {
      const still = blockAt(bot, cachedSpawner.x, cachedSpawner.y, cachedSpawner.z);
      if (still && !isBlazeSpawner(bot, still)) {
        fmem._scSpawner = null;
        if (spawner && Math.floor(spawner.x) === Math.floor(cachedSpawner.x) && Math.floor(spawner.y) === Math.floor(cachedSpawner.y) && Math.floor(spawner.z) === Math.floor(cachedSpawner.z)) spawner = null;
      }
    }
  }
  if (spawner && !Number.isFinite(spawner.x)) spawner = null;
  if (!blazes.length && !spawner) return null;
  let deadline = Date.now() + STEP_MS;
  const startPos = { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z };
  const initialSafe = blazes.filter((b) => !blazeUnsafe(bot, b));
  const initialUnsafe = blazes.filter((b) => blazeUnsafe(bot, b));
  let remoteLavaHold = false;
  let remoteLavaRec = null;
  let remoteLavaUnblockRec = null;
  let remoteLavaRouteRec = null;
  if (!spawner && !initialSafe.length && initialUnsafe.length) {
    const me0 = bot.entity.position;
    const approachRec0 = state?._blazeSpawnerApproach;
    const approachFresh0 = approachRec0 && Date.now() - (approachRec0.at || 0) <= 30000;
    const split5OwnsCourse0 = !!(state?.fortressContact || approachFresh0);
    const approachGoal0 = split5OwnsCourse0 ? activeBlazeSpawnerGoal(bot, state, 96, { includeDemoted: true }) : null;
    const approachYields0 = !!(approachGoal0 && (!approachGoal0.demoted || dist3(me0, approachGoal0) > 4.5));
    const dryOnly0 = initialUnsafe.every((b) => !blazeOnLava(bot, b));
    const descentYields0 = dryOnly0 && fortressDescentOwns(fmem, me0);
    remoteLavaHold = !approachYields0 && !descentYields0;
    if (remoteLavaHold) {
      const nowRemote = Date.now();
      remoteLavaRec = blazeRemoteLavaEpisode(fmem, me0, nowRemote);
      remoteLavaUnblockRec = blazeRemoteLavaUnblockEpisode(fmem, me0, nowRemote);
      remoteLavaRouteRec = blazeRemoteLavaRouteEpisode(fmem, nowRemote);
      const cell0 = `${Math.floor(me0.x)},${Math.floor(me0.y)},${Math.floor(me0.z)}`;
      const legacyUnblockDue0 = !!fmem._blazeLavaEscape || (fmem._blazeLavaCell === cell0 && (fmem._blazeLavaN || 0) >= 3);
      if ((remoteLavaRec?.coolUntil || 0) > nowRemote) return null;
      if (blazeRemoteLavaRouteCapped(remoteLavaRouteRec, nowRemote)) {
        if (remoteLavaRouteRec) remoteLavaRouteRec.coolUntil = Math.max(remoteLavaRouteRec.coolUntil || 0, nowRemote + BLAZE_LAVA_REMOTE_ROUTE_COOLDOWN_MS);
        return null;
      }
      if (blazeRemoteLavaCapped(remoteLavaRec, nowRemote) && !legacyUnblockDue0) {
        blazeRemoteLavaCapNote(remoteLavaRec, nowRemote);
        return null;
      }
      remoteLavaRec.n = (remoteLavaRec.n || 0) + 1;
      blazeRemoteLavaRouteNote(remoteLavaRouteRec, nowRemote);
    }
  }
  if (remoteLavaHold) deadline = Date.now() + BLAZE_LAVA_REMOTE_STEP_MS;
  let attackSwings = 0;
  let attackHits = 0;
  try {
    await pickupRod(bot, mcData, Math.min(deadline, Date.now() + (remoteLavaHold ? BLAZE_LAVA_REMOTE_PICKUP_MS : 6000)));
    const rods = () => countNamed(bot, "blaze_rod");
    if (rods() >= 7) {
      try {
        bot.deactivateItem?.();
      } catch {
        /* idle */
      }
      halt(bot);
      return farmDone(log, `blaze rods banked (${rods()})`, rods());
    }
    const nearBlaze = blazes.find((b) => dist3(bot.entity.position, b.position) <= 16) || null;
    const hp = Number(bot.health);
    // Threat branch — a wither_skeleton inside 10m owns the corridor:
    // 2.4m tall, it cannot pass a 2-high opening. Screen it (lintel/wall +
    // two-cell retreat + sword under shield), then eat behind the screen
    // while the effect drains. ~8s cap inside the step budget.
    const screened = await witherScreen(bot, mcData, state, Math.min(deadline, Date.now() + 8000)).catch(() => false);
    if (screened) {
      if (Number.isFinite(hp) && hp < 15) await eatCookedPorkchop(bot);
      halt(bot);
      const n = rods();
      return farmDone(log, n >= 7 ? `blaze rods banked (${n})` : "wither screen", n);
    }
    const healFreshHurt = Date.now() - Number(bot?._lastHurtAt || 0) < 1600;
    if (nearBlaze && Number.isFinite(hp) && hp <= 15 && !(hp <= 8 || healFreshHurt)) {
      const healCourse = spawner || cachedSpawner || activeBlazeSpawnerGoal(bot, fmem, 96, { includeDemoted: true });
      if (legacyBlazeHealCanTravel(bot, nearBlaze, healCourse)) return null;
      await legacyBlazeFireEscape(bot, nearBlaze.position, Math.min(deadline, Date.now() + 900)).catch(() => false);
      await holdShield(bot, nearBlaze);
      // The legacy hold used to try cooked_porkchop only; an emergency kit
      // with bread/potato/any cooked meal therefore idled at hp<=12 until the
      // next fireball. Generic recovery food is still behind the shield and
      // never pre-empts close-contact defense.
      if (Number(bot.health ?? hp) <= 12 && Number(bot.food ?? 20) <= 19) await eatNetherRecoveryFood(bot);
      else await eatCookedPorkchop(bot);
      halt(bot);
      const n = rods();
      return farmDone(log, n >= 7 ? `blaze rods banked (${n})` : "blaze heal", n);
    }
    const me = bot.entity.position;
    const knownSpawner = spawner || cachedSpawner || activeBlazeSpawnerGoal(bot, fmem, 96, { includeDemoted: true });
    let camping = false;
    if (spawner) {
      const dh = distH(me, spawner);
      if (dh > 14) {
        // Cage seen across the moat: ONE verified hop toward it — never
        // the raw goto that used to walk the lava lip after contact. A
        // refused leg hands the step back to the phase's guarded approach
        // and sweep instead of traversing blind.
        const stepped = await fortressApproach(bot, mcData, spawner, deadline, { spawnerTarget: true }).catch(() => null);
        if (stepped === "went" || stepped === "near") {
          halt(bot);
          return farmDone(log, "blaze spawner approach", rods());
        }
        return null;
      }
      if (dh < 4 || dh > 5.5) {
        // camp ring is 4-5 cells off the cage — close enough to swing in
        // the reload window, far enough that spawn bursts stay outside
        const spot = standSpot(bot, spawner);
        if (spot && (me.y | 0) - spot.y <= 3) {
          const campMove = await legacyBlazeSafeGoto(bot, mcData, spot.x, spot.y, spot.z, 1, deadline, nearBlaze || blazes[0] || null);
          if (campMove.aborted) return await legacyBlazeAbort(bot, nearBlaze || blazes[0] || null, "hurt", log, rods());
        }
      }
      const dh2 = distH(bot.entity.position, spawner);
      const d3 = dist3(bot.entity.position, spawner);
      if (dh2 >= 4 && dh2 <= 8 && d3 <= 8) {
        camping = true;
        if (pickBridgeItem(bot, true)) {
          await placePillar(bot, mcData, spawner, deadline);
          await placeCanopy(bot, mcData, spawner, deadline);
        }
      }
    }
    if (rods() >= 7) {
      halt(bot);
      return farmDone(log, `blaze rods banked (${rods()})`, rods());
    }
    const safe = blazes.filter((b) => !blazeUnsafe(bot, b));
    const unsafe = blazes.filter((b) => blazeUnsafe(bot, b));
    const target = safe[0] || null;
    if (target && !unsafe.length && blazeFarmNoopBlocked(fmem, bot, target, camping)) return null;
    const rushBlock = target ? legacyBlazeRushBlockReason(bot, blazes, knownSpawner) : null;
    if (rushBlock) return await legacyBlazeAbort(bot, target, rushBlock, log, rods());
    if (safe.length) {
      fmem._blazeLavaEscape = false;
      fmem._blazeLavaN = 0;
      fmem._blazeLavaAnchorY = null;
      fmem._blazeLavaAnchorKey = null;
      fmem._blazeLavaDescentCapped = false;
      fmem._blazeLavaPocket = null;
      fmem._blazeLavaRemoteRoute = null;
    }
    // Lava / void blaze: never close the gap. A spawner camp already in
    // range can still stand; otherwise the step is the hold — shield up,
    // the out-of-reach blaze still throws its volley. Four holds on one
    // cell is a stall, not a defense: yield to a live fortress shaft when
    // the blaze is only below us, otherwise one dry sneak step or a
    // single-cell plug. The feet cell of lava stays illegal.
    if (!target && unsafe.length && !camping) {
      const approachRec = state?._blazeSpawnerApproach;
      const approachFresh = approachRec && Date.now() - (approachRec.at || 0) <= 30000;
      const split5OwnsCourse = !!(state?.fortressContact || approachFresh);
      const approachGoal = split5OwnsCourse ? activeBlazeSpawnerGoal(bot, state, 96, { includeDemoted: true }) : null;
      if (approachGoal && (!approachGoal.demoted || dist3(me, approachGoal) > 4.5)) return null;
      const dryOnly = unsafe.every((b) => !blazeOnLava(bot, b));
      if (dryOnly && fortressDescentOwns(fmem, me)) return null;
      const nowLava = Date.now();
      const lavaBlocked = (fmem._blazeLavaBlockedUntil || 0) > nowLava;
      const pocket = lavaBlocked ? null : blazeLavaPocketNote(fmem, me, nowLava);
      if (lavaBlocked || pocket?.due) {
        if (!lavaBlocked) {
          blazeMarkLavaBlocked(bot, fmem, me, unsafe, spawner);
          if (spawner) approachNoteLavaBlocked(bot, spawner);
        }
        const retreatAway = spawner || fmem._scSpawner || approachGoal || unsafe[0]?.position || null;
        const retreatRec = blazeLavaRetreatEpisode(fmem, me, retreatAway, nowLava);
        if (!blazeLavaRetreatOpen(retreatRec, me, nowLava, remoteLavaHold)) {
          retreatRec.done = true;
          if ((retreatRec.coolUntil || 0) <= nowLava) retreatRec.coolUntil = nowLava + BLAZE_LAVA_RETREAT_COOLDOWN_MS;
          return null;
        }
        const escaped = await blazeLavaRetreatStep(bot, mcData, fmem, retreatAway, deadline).catch(() => false);
        blazeLavaRetreatNote(retreatRec, bot.entity?.position || me, Date.now(), remoteLavaHold);
        fmem._blazeLavaCell = null;
        fmem._blazeLavaN = 0;
        fmem._blazeLavaEscape = false;
        fmem._blazeLavaAnchorY = null;
        fmem._blazeLavaAnchorKey = null;
        fmem._blazeLavaDescentCapped = false;
        fmem._blazeLavaPocket = null;
        if (escaped) {
          halt(bot);
          return farmDone(log, "blaze lava-block retreat", rods());
        }
        await holdShield(bot, unsafe[0]);
        halt(bot);
        return null;
      }
      const cell = `${Math.floor(me.x)},${Math.floor(me.y)},${Math.floor(me.z)}`;
      if (fmem._blazeLavaCell === cell) fmem._blazeLavaN = (fmem._blazeLavaN || 0) + 1;
      else {
        fmem._blazeLavaCell = cell;
        fmem._blazeLavaN = 1;
      }
      if ((fmem._blazeLavaN || 0) >= 4 || fmem._blazeLavaEscape) {
        if (remoteLavaHold && !blazeRemoteLavaUnblockOpen(remoteLavaUnblockRec, nowLava)) {
          fmem._blazeLavaEscape = false;
          fmem._blazeLavaCell = null;
          fmem._blazeLavaN = 0;
          if (remoteLavaRec) blazeRemoteLavaCapNote(remoteLavaRec, nowLava);
          return null;
        }
        fmem._blazeLavaEscape = true;
        if (remoteLavaHold) blazeRemoteLavaUnblockNote(remoteLavaUnblockRec, nowLava);
        const moved = await unblockBlazeLava(bot, unsafe, deadline, fmem, mcData).catch(() => false);
        if (moved) {
          fmem._blazeLavaCell = null;
          fmem._blazeLavaN = 0;
          halt(bot);
          return farmDone(log, "blaze lava-unblock", rods());
        }
        if (fmem._blazeLavaDescentCapped) {
          await holdShield(bot, unsafe[0]);
          halt(bot);
          return null; // horizontal exploration owns the route after the descent cap
        }
      }
      await holdShield(bot, unsafe[0]);
      halt(bot);
      return farmDone(log, "blaze held — lava", rods());
    }
    if (target && Number(bot.health) > 15) {
      const d = dist3(bot.entity.position, target.position);
      if (d > 3.5 && d <= 32) {
        const p = target.position;
        if (!blazeUnsafe(bot, target) && !lavaGoal(bot, p.x, p.y, p.z)) {
          const sy = Math.floor(p.y);
          if ((bot.entity.position.y | 0) - sy <= 3 && Math.abs((bot.entity.position.y | 0) - sy) <= 4) {
            if (pathStandable(bot, Math.floor(me.x), Math.floor(me.y), Math.floor(me.z), Math.floor(p.x), sy, Math.floor(p.z))) {
              const chase = await legacyBlazeSafeGoto(bot, mcData, Math.floor(p.x), sy, Math.floor(p.z), 2, deadline, target);
              if (chase.aborted) return await legacyBlazeAbort(bot, target, "hurt", log, rods());
            }
          }
        }
      }
      const live = bot.entities?.[target.id] || target;
      if (live && !blazeUnsafe(bot, live) && dist3(bot.entity.position, live.position) <= 16 && Number(bot.health) > 15) {
        const attack = await attackBlaze(bot, live, Math.min(deadline, Date.now() + 4500));
        attackSwings += attack?.swings || 0;
        attackHits += attack?.hits || 0;
        if (attack?.aborted) return await legacyBlazeAbort(bot, live, attack.aborted, log, rods());
      }
    } else if (!target && camping) {
      // reload window on the camp: a volley blaze inside 16m meets the
      // shield, not the sword — attackBlaze owns the next spawn burst
      const volley = blazes.find((b) => dist3(bot.entity.position, b.position) <= 16);
      if (volley) await holdShield(bot, volley);
    } else if (target && Number(bot?.health ?? 20) <= 15 && dist3(bot.entity.position, target?.position) <= 20) {
      // iter192: at hp<=15 with a live mid-range blaze the farm used to fall
      // through to blazeFarmNoteNoop -> null, handing explore a route with the
      // shield down (the bot died ~6s later). A no-target pack (iter134) or a
      // far/free roam (iter138 rowsNoop, iter153 travel) never reaches here, so
      // hold the shield on the target and return a defensive step instead.
      await holdShield(bot, target);
      halt(bot);
      return farmDone(log, "blaze low-hp shield hold", rods());
    }
    // A dead blaze with uncollected drops is NOT a banked rod — run the
    // pickup again after the swings before the count decides the return.
    await pickupRod(bot, mcData, Math.min(deadline, Date.now() + 4000));
    halt(bot);
    const n = rods();
    if (n >= 7) return farmDone(log, `blaze rods banked (${n})`, n);
    const endPos = bot.entity?.position || startPos;
    const travel = dist3(startPos, endPos);
    const noop = blazeFarmNoteNoop(fmem, bot, target, travel, attackSwings, camping, attackHits);
    if (noop.noop) {
      if (noop.hard) log?.("[blaze] farm no-op x3 — explore owns the route");
      return null;
    }
    return farmDone(log, `blaze fight rods=${n}`, n);
  } catch (err) {
    halt(bot);
    log?.(`[blaze] ${err?.message || err}`);
    const n = countNamed(bot, "blaze_rod");
    if (n >= 7) return farmDone(log, `blaze rods banked (${n})`, n);
    return farmDone(log, "blaze fight rods=" + n, n);
  }
}

// ── fortress belt scanner ────────────────────────────────────────────
// The phase detector used to be a SYNC bot.findBlock full-sphere walk —
// 72m is ~1.5M cells and the tick drifted 6-9s under it (Paper keepalive
// drops). scanFortressBand replaces it with a belt sweep: x/z step 3 over
// +-radius around the bot, y 46..84 step 3 — ~53k blockAt reads, with a
// setImmediate yield every 2000 checks (a real ~10ms pause every 5th) so
// the event loop never starves mid-tunnel.
// Budget is ~54k checks; the first nether_bricks/fence/stairs or *spawner*
// cell ends the scan early — a hit never pays for the rest of the belt.
// The first warped_nylium cell in the y∈[32..95] window is recorded too:
// the pearl leg steers off state.warpedForestPos. Returns
// {found, x, y, z, name, warped:{x,y,z}|null}.
export async function scanFortressBand(bot, radius = 96) {
  const out = { found: false, x: 0, y: 0, z: 0, name: null, warped: null, checks: 0, yields: 0, bastionStrong: 0, bastionBrick: 0, bastionCount: 0, bastionX: 0, bastionZ: 0 };
  const me = bot?.entity?.position;
  if (!me || typeof bot?.blockAt !== "function") return out;
  const bx = Math.floor(me.x);
  const bz = Math.floor(me.z);
  let checks = 0;
  let sweeps = 0;
  // iter101: passive bastion markers — counted on the same blockAt reads the
  // fortress sweep already makes (no extra reads). polished/cracked polished
  // blackstone bricks = brick cluster; chiseled polished blackstone and
  // gilded blackstone = strong markers a ruined portal never has. The caller
  // marks the 432-region a bastion only on a confident cluster.
  let bastionStrong = 0;
  let bastionBrick = 0;
  let bastionCount = 0;
  let bastionSx = 0;
  let bastionSz = 0;
  const BASTION_STRONG_RE = /^(chiseled_polished_blackstone|gilded_blackstone)$/;
  const BASTION_BRICK_RE = /^(polished_blackstone_bricks|cracked_polished_blackstone_bricks)$/;
  // iter100: a count-only yield (every 2000) bounds the quantum by *reads*,
  // not by wall time. A real mineflayer blockAt decodes a chunk column per
  // call, so 2000 reads can exceed 20ms and a slow stretch still starves the
  // event loop between yields. Add a wall-clock budget: yield whenever 15ms
  // have elapsed since the last yield (or every 2000 reads, whichever first).
  // Radius (96) and the y=46..84 sweep are unchanged — only the cadence.
  let lastYield = Date.now();
  outer:
  for (let x = bx - radius; x <= bx + radius; x += 3) {
    for (let z = bz - radius; z <= bz + radius; z += 3) {
      for (let y = 46; y <= 84; y += 3) {
        checks += 1;
        const b = blockAt(bot, x, y, z);
        const n = b?.name || "";
        if (n === "nether_bricks" || n === "nether_brick_fence" || n === "nether_brick_stairs" || /spawner/.test(n)) {
          out.found = true;
          out.x = x;
          out.y = y;
          out.z = z;
          out.name = n;
          out.checks = checks;
          out.yields = sweeps;
          out.bastionStrong = bastionStrong;
          out.bastionBrick = bastionBrick;
          out.bastionCount = bastionCount;
          out.bastionX = bastionCount ? Math.round(bastionSx / bastionCount) : 0;
          out.bastionZ = bastionCount ? Math.round(bastionSz / bastionCount) : 0;
          return out;
        }
        if (!out.warped && n === "warped_nylium" && y >= 32 && y <= 95) {
          out.warped = { x, y, z };
        }
        // iter101: passive bastion markers on the same read — no extra blockAt.
        if (BASTION_STRONG_RE.test(n)) {
          bastionStrong += 1;
          bastionCount += 1;
          bastionSx += x;
          bastionSz += z;
        } else if (BASTION_BRICK_RE.test(n)) {
          bastionBrick += 1;
          bastionCount += 1;
          bastionSx += x;
          bastionSz += z;
        }
        // iter100: yield on EITHER the read cadence (2000) OR the 15ms wall
        // budget, so a slow blockAt cannot stretch a single quantum past the
        // keepalive window. The time check is cheap (one Date.now per read).
        if (checks % 2000 === 0 || Date.now() - lastYield >= 15) {
          sweeps += 1;
          if (checks >= 54000) break outer; // ~54k checks is the budget — never the whole belt
          lastYield = Date.now();
          // every 5th yield is a REAL ~10ms pause, not a bare setImmediate —
          // fast tunneling on the y115-119 deck drifted server ticks under it
          if (sweeps % 5 === 0) await sleep(10);
          else await new Promise((r) => setImmediate(r));
        }
      }
    }
  }
  out.checks = checks;
  out.yields = sweeps;
  out.bastionStrong = bastionStrong;
  out.bastionBrick = bastionBrick;
  out.bastionCount = bastionCount;
  out.bastionX = bastionCount ? Math.round(bastionSx / bastionCount) : 0;
  out.bastionZ = bastionCount ? Math.round(bastionSz / bastionCount) : 0;
  return out;
}

// ── nether-roof.js (W2) imports these — the roof highway rides the same
// guards (cellHazard/lavaGoal/standableFloor/hotKind/diggable) and moving
// primitives (digSolid/safeGoto/sneakBridge/fortressTunnel/stairUp/poleUp)
// the band legs use. Keep names identical: the list IS the contract.
export {
  minePillarStock,
  runtimeColumnScan,
  localClimbColumn,
  noteScanClimbFail,
  scanClimbFailed,
  absorbStuckRise,
  fortressMemoryAnchor,
  fortressWorkCeiling,
  activeBlazeSpawnerGoal,
  noteBlazeSpawnerTarget,
  fortressCourseOwnsHorizon,
  FORTRESS_MEMORY_NEAR_H,
  FORTRESS_WORK_HIGH,
  escapeHotCell,
  isCliffExposedCell,
  deepShaftColumn,
  movementCliffEdge,
  exposedStepDownVeto,
  blockAt,
  isAir,
  hotKind,
  standableFloor,
  diggable,
  cellHazard,
  lavaGoal,
  dropSafe,
  digSolid,
  safeGoto,
  fortressMicroStep,
  fortressFarDescentStep,
  armFallArrest,
  approachNoteProgress,
  approachNoteAccessOutcome,
  approachResetCombatFailures,
  approachLevelStalled,
  approachTargetDemoted,
  approachDemoteTargetNow,
  approachRememberedSpawnerCount,
  approachNoteTrail,
  approachTrailbackStep,
  placeIntoCell,
  plugLavaNear,
  recoveryHoldStep,
  coverItem,
  pickBridgeItem,
  bridgeStock,
  firmStock,
  equipPick,
  equipPickFor,
  invItems,
  countNamed,
  entName,
  dist3,
  distH,
  sleep,
  sneakStep,
  sneakBridge,
  fortressTunnel,
  travelDone,
  memOf,
  blazeFarmNoopActive,
  legacyBlazeRushBlockReason,
  legacyBlazeHealCanTravel,
  commitBeam,
  axisOf,
  signOf,
  ensureAxis,
  turn90,
  sweepTurnDir,
  sweepBeamTurn,
  riseSidestep,
  stairUp,
  poleUp,
  hasExposedCliff,
  jumpEnclosedSafe,
  openJumpBanned,
  railOpenSides,
  eatCookedPorkchop,
  nearestWallFace,
  cliffWallBurrow,
  cliffShaftEscape,
  roofCrustPillar,
  BLAST_FIRM,
  BORE_FACES,
  BAND_LO,
  BAND_HI,
  SPAWNER,
  PREFERRED,
  mineTunnelGold,
  findPositions,
  nearestPos,
  STEP_MS,
};
