import { placeIntoCell as fortressPlaceIntoCell } from "./nether-fortress.js";

export const BLAZE_V2_PHASE = Object.freeze({
  SCAN: "SCAN",
  PREPARE: "PREPARE",
  BAIT: "BAIT",
  PEEK_HIT: "PEEK_HIT",
  COLLECT: "COLLECT",
  ROTATE_LANE: "ROTATE_LANE",
  RETREAT: "RETREAT",
});

const LANE_TTL_MS = 60000;
const PAUSE_RESET_MS = 45000;
const PREPARE_TIMEOUT_MS = 11000;
const BAIT_NO_CONTACT_MS = 15000;
const BAIT_ADVANCE_MAX = 2;
const V2_INACTIVE_LOG_MS = 2500;
const BAIT_SIDE_PEEK_MS = 7000;
const BAIT_SIDE_PEEK_HOLD_MS = 650;
const DEMOTE_IDLE_MS = 18000;
const DEMOTE_TTL_MS = 52000;
const CONTACT_RETRY_MS = 5200;
const ROTATE_PROBE_MAX = 3;
const ROTATE_NO_LANE_MS = 15000;
const V2_CLOSE_ACCESS_HD = 9.0;
const V2_CLOSE_ACCESS_DY = 2.0;
const V2_FAR_BACKOFF_MS = 9000;
const ROD_REFUSAL_COOLDOWN_MS = 6000;
const EDGE_VETO_TTL_MS = 150000;
const LOCAL_SCAN_HD = 9.5;
const LOCAL_SCAN_MIN_DY = -3.0;
const LOCAL_SCAN_MAX_DY = 1.0;
const LOCAL_ACTIVATE_MAX_DY = 1.0;
const LOCAL_STRICT_BACKOFF_MS = 2500;
const V2_SECTOR_COOLDOWN_MS = 9000;

function finite(n) {
  return Number.isFinite(Number(n));
}

function pos(pos) {
  if (!pos || !finite(pos.x) || !finite(pos.y) || !finite(pos.z)) return null;
  return { x: Number(pos.x), y: Number(pos.y), z: Number(pos.z) };
}

function cellKey(pos) {
  return `${Math.floor(pos?.x ?? 0)},${Math.floor(pos?.y ?? 0)},${Math.floor(pos?.z ?? 0)}`;
}

function center(cell) {
  return { x: Math.floor(cell.x) + 0.5, y: Math.floor(cell.y), z: Math.floor(cell.z) + 0.5 };
}

function cloneCellPath(path) {
  if (!Array.isArray(path)) return null;
  const out = [];
  for (const cell of path) {
    if (!cell || ![cell.x, cell.y, cell.z].every(finite)) continue;
    out.push({ x: Math.floor(cell.x), y: Math.floor(cell.y), z: Math.floor(cell.z) });
  }
  return out.length ? out : null;
}

function dist3(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

function distH(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.z) - Number(b.z));
}

function angleDeg(from, to) {
  return Math.atan2(Number(to.z) - Number(from.z), Number(to.x) - Number(from.x)) * 180 / Math.PI;
}

function angleDiff(a, b) {
  let d = Math.abs(Number(a) - Number(b)) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

function sectorKey(angle) {
  return String(Math.floor((((angle % 360) + 360) % 360) / 45));
}

function v2SectorCooldownKey(spawnerPos, sector) {
  return `${cellKey(spawnerPos)}|${String(sector ?? "?")}`;
}

function v2SectorCooldownActive(state, spawnerPos, sector, now = Date.now()) {
  if (!state || typeof state !== "object" || !sector) return null;
  const key = v2SectorCooldownKey(spawnerPos, sector);
  const rec = state._blazeV2SectorCooldown?.[key];
  return rec && Number(rec.until || 0) > now ? rec : null;
}

function v2NoteSectorCooldown(state, spawnerPos, sector, now = Date.now(), reason = "probe-refused") {
  if (!state || typeof state !== "object" || !sector) return null;
  if (!state._blazeV2SectorCooldown || typeof state._blazeV2SectorCooldown !== "object") state._blazeV2SectorCooldown = Object.create(null);
  const key = v2SectorCooldownKey(spawnerPos, sector);
  const rec = { spawnerKey: cellKey(spawnerPos), sector: String(sector), at: now, until: now + V2_SECTOR_COOLDOWN_MS, reason };
  state._blazeV2SectorCooldown[key] = rec;
  return rec;
}

function v2ActiveSectorCooldownCount(state, spawnerPos, now = Date.now()) {
  const spawnerKey = cellKey(spawnerPos);
  const prefix = `${spawnerKey}|`;
  let n = 0;
  for (const [key, rec] of Object.entries(state?._blazeV2SectorCooldown || {})) {
    if (key.startsWith(prefix) && Number(rec?.until || 0) > now) n += 1;
  }
  return n;
}

function fmtCell(cell) {
  if (!cell) return "none";
  return `${Math.floor(cell.x)},${Math.floor(cell.y)},${Math.floor(cell.z)}`;
}

function fmtM(d) {
  return Number.isFinite(d) ? d.toFixed(1) : "?";
}

function validBlaze(blaze) {
  return !!(blaze?.position && blaze.isValid !== false);
}

function packList(bot, spawnerPos, deps = {}) {
  const me = bot?.entity?.position;
  if (!me || !spawnerPos) return [];
  const all = typeof deps.blazeEntities === "function" ? deps.blazeEntities(bot, 48) : Object.values(bot?.entities || {}).filter((e) => e?.name === "blaze");
  const out = [];
  const seen = new Set();
  for (const blaze of all || []) {
    if (!validBlaze(blaze)) continue;
    const p = blaze.position;
    if (!(dist3(p, spawnerPos) <= 12 || dist3(me, p) <= 12)) continue;
    const key = blaze.id != null ? `id:${blaze.id}` : cellKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(blaze);
  }
  return out;
}

function densePackCount(pack) {
  let best = 0;
  for (const a of pack || []) {
    let n = 0;
    for (const b of pack || []) {
      if (distH(a.position, b.position) <= 5.5 && Math.abs(Number(a.position.y) - Number(b.position.y)) <= 3) n += 1;
    }
    best = Math.max(best, n);
  }
  return best;
}

function nearestD(from, pack) {
  let best = Infinity;
  for (const blaze of pack || []) if (validBlaze(blaze)) best = Math.min(best, dist3(from, blaze.position));
  return best;
}

function centroid(pack) {
  const list = (pack || []).filter(validBlaze);
  if (!list.length) return null;
  const out = { x: 0, y: 0, z: 0 };
  for (const blaze of list) {
    out.x += blaze.position.x / list.length;
    out.y += blaze.position.y / list.length;
    out.z += blaze.position.z / list.length;
  }
  return out;
}

function fallbackLosStatus(bot, from, to, deps = {}) {
  if (!from || !to) return { open: false, partial: false, block: null };
  if (typeof deps.lineOfSight === "function" && deps.lineOfSight(bot, from, to)) return { open: true, partial: false, block: null };
  const blockAt = deps.blockAt;
  const isAir = deps.isAir || ((b) => !b || /^(air|cave_air|void_air)$/.test(b.name || ""));
  if (typeof blockAt !== "function") return { open: false, partial: false, block: null };
  const a = { x: from.x, y: from.y + 1.6, z: from.z };
  const b = { x: to.x, y: to.y + 1.2, z: to.z };
  const steps = Math.max(1, Math.ceil(dist3(a, b) * 2));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const hit = blockAt(bot, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
    if (hit && !isAir(hit) && hit.boundingBox === "block") return { open: false, partial: false, block: hit };
  }
  return { open: true, partial: false, block: null };
}

function losStatus(bot, from, to, deps = {}) {
  if (typeof deps.losStatus === "function") return deps.losStatus(from, to) || { open: false, partial: false, block: null };
  return fallbackLosStatus(bot, from, to, deps);
}

function sightCounts(bot, from, pack, deps = {}, includePartial = false) {
  let open = 0;
  let reachable = 0;
  const visible = [];
  for (const blaze of pack || []) {
    if (!validBlaze(blaze)) continue;
    const st = losStatus(bot, from, blaze.position, deps);
    if (st.open) open += 1;
    if (st.open || (includePartial && st.partial)) {
      reachable += 1;
      visible.push({ blaze, status: st, d: dist3(from, blaze.position) });
    }
  }
  return { open, reachable, visible, count: includePartial ? reachable : open };
}

function rayTouchesCell(from, to, cell) {
  if (!from || !to || !cell || ![cell.x, cell.y, cell.z].every(finite)) return false;
  const a = { x: Number(from.x), y: Number(from.y) + 1.6, z: Number(from.z) };
  const b = { x: Number(to.x), y: Number(to.y) + 1.2, z: Number(to.z) };
  const steps = Math.max(1, Math.ceil(dist3(a, b) * 4));
  const cx = Math.floor(cell.x);
  const cy = Math.floor(cell.y);
  const cz = Math.floor(cell.z);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = Math.floor(a.x + (b.x - a.x) * t);
    const y = Math.floor(a.y + (b.y - a.y) * t);
    const z = Math.floor(a.z + (b.z - a.z) * t);
    if (x === cx && y === cy && z === cz) return true;
  }
  return false;
}

function sightCountsWithScreen(bot, from, pack, deps = {}, includePartial = false, screenCells = null) {
  if (!Array.isArray(screenCells) || !screenCells.length) return sightCounts(bot, from, pack, deps, includePartial);
  let open = 0;
  let reachable = 0;
  const visible = [];
  for (const blaze of pack || []) {
    if (!validBlaze(blaze)) continue;
    const st = losStatus(bot, from, blaze.position, deps);
    const screened = screenCells.some((cell) => rayTouchesCell(from, blaze.position, cell));
    const openNow = !!st.open && !screened;
    if (openNow) open += 1;
    if (openNow || (includePartial && !!st.partial && !screened)) {
      reachable += 1;
      visible.push({ blaze, status: st, d: dist3(from, blaze.position), screened });
    }
  }
  return { open, reachable, visible, count: includePartial ? reachable : open };
}

function cellStandableRejection(bot, x, y, z, deps = {}) {
  if (![x, y, z].every(finite)) return "stFl";
  if (typeof deps.pathFloorOk === "function" && !deps.pathFloorOk(bot, x, y, z, { solidFloor: true })) return "stFl";
  if (typeof deps.openCell === "function" && !deps.openCell(bot, x, y, z)) return "stOp";
  if (typeof deps.blockAt === "function") {
    const isAir = deps.isAir || ((b) => !b || /^(air|cave_air|void_air)$/.test(b.name || ""));
    const hotKind = deps.hotKind || (() => null);
    const floor = deps.blockAt(bot, x, y - 1, z);
    const feet = deps.blockAt(bot, x, y, z);
    const head = deps.blockAt(bot, x, y + 1, z);
    if (hotKind(floor) || hotKind(feet) || hotKind(head)) return "stHot";
    if (!floor || isAir(floor) || floor.boundingBox !== "block") return "stFl";
    if ((feet && !isAir(feet) && feet.boundingBox === "block") || (head && !isAir(head) && head.boundingBox === "block")) return "stOp";
  }
  return null;
}

function cellStandable(bot, x, y, z, deps = {}) {
  return cellStandableRejection(bot, x, y, z, deps) == null;
}

function ownWallCell(state, x, y, z) {
  const box = state?._split5WallCells;
  if (!box || typeof box !== "object") return false;
  for (let dy = -2; dy <= 2; dy++) if (box[`${Math.floor(x)},${Math.floor(y + dy)},${Math.floor(z)}`]) return true;
  return false;
}

function findRetreatCell(bot, state, cover, pack, deps = {}, screenCells = null) {
  const c = centroid(pack);
  const coverCenter = center(cover);
  const near0 = nearestD(coverCenter, pack);
  const d0 = c ? dist3(coverCenter, c) : Infinity;
  const los0 = sightCountsWithScreen(bot, coverCenter, pack, deps, false, screenCells).open;
  let best = null;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (!dx && !dz) continue;
      for (const dy of [0, -1, 1]) {
        const x = Math.floor(cover.x) + dx;
        const y = Math.floor(cover.y) + dy;
        const z = Math.floor(cover.z) + dz;
        if (!cellStandable(bot, x, y, z, deps)) continue;
        const p = { x: x + 0.5, y, z: z + 0.5 };
        const near = nearestD(p, pack);
        const dc = c ? dist3(p, c) : Infinity;
        if (!(near >= near0 + 0.25 || dc >= d0 + 0.5)) continue;
        const los = sightCountsWithScreen(bot, p, pack, deps, false, screenCells).open;
        if (los > los0 + 1) continue;
        const score = (near - near0) * 1.8 + (dc - d0) - los * 0.4 - Math.abs(dy) * 0.3;
        if (!best || score > best.score) best = { x, y, z, score };
      }
    }
  }
  return best;
}

function peekCandidateOffsets(radius = 2) {
  if (!(radius > 2)) {
    return [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
  }
  const out = [];
  const r = Math.max(1, Math.floor(radius));
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      const hd = Math.hypot(dx, dz);
      if (hd <= radius + 0.15) out.push([dx, dz, hd]);
    }
  }
  out.sort((a, b) => a[2] - b[2]);
  return out.map(([dx, dz]) => [dx, dz]);
}

function notePeekReject(note, key) {
  if (typeof note === "function") {
    try { note(key); } catch {}
  }
}

function findPeekCell(bot, state, cover, pack, deps = {}, screenCells = null, peekReject = null, radius = 2, requireProtectivePath = false) {
  const cells = [];
  const cx = Math.floor(cover.x);
  const cy = Math.floor(cover.y);
  const cz = Math.floor(cover.z);
  const maxDist = 9.5;
  for (const [dx, dz] of peekCandidateOffsets(radius)) {
    for (const dy of [0, -1, 1]) cells.push({ x: cx + dx, y: cy + dy, z: cz + dz, hd: Math.hypot(dx, dz) });
  }
  let best = null;
  for (const cell of cells) {
    if (!cellStandable(bot, cell.x, cell.y, cell.z, deps) || (requireProtectivePath && !v2CellDropSafe(bot, cell.x, cell.y, cell.z, deps))) {
      notePeekReject(peekReject, "npStand");
      continue;
    }
    const p = center(cell);
    if (requireProtectivePath && !(nearestD(p, pack) >= 2.75)) {
      notePeekReject(peekReject, "npClose");
      continue;
    }
    const sight = sightCountsWithScreen(bot, p, pack, deps, true, screenCells);
    if (!sight.visible.length) {
      notePeekReject(peekReject, "npVis");
      continue;
    }
    if (sight.open > 2) {
      notePeekReject(peekReject, "npOpen");
      continue;
    }
    let cellHit = false;
    let cellScore = Infinity;
    let cellTarget = null;
    let cellPartial = false;
    for (const hit of sight.visible) {
      if (!(hit.d <= maxDist)) continue;
      cellHit = true;
      const others = sight.visible.filter((v) => v.blaze !== hit.blaze).length;
      const score = hit.d * 0.7 + others * 2.0 + sight.open * 0.8 + Math.abs(cell.y - cy) * 0.4 - (hit.status.partial ? 0.25 : 0)
        - (sight.open === 1 ? 0.35 : 0) - Math.max(0, 8 - hit.d) * 0.04;
      if (score < cellScore) {
        cellScore = score;
        cellTarget = hit.blaze;
        cellPartial = !!hit.status.partial;
      }
    }
    if (!cellHit) {
      notePeekReject(peekReject, "npFar");
      continue;
    }
    let peekPath = null;
    if (requireProtectivePath && cell.hd > 1.5) {
      peekPath = findProtectivePath(bot, cover, cell, pack, deps, { local: requireProtectivePath === true && radius >= 3, screenCells });
      if (!peekPath) {
        notePeekReject(peekReject, "npPath");
        continue;
      }
    }
    if (!best || cellScore < best.score) best = { x: cell.x, y: cell.y, z: cell.z, score: cellScore, edgeTarget: cellTarget, losCount: sight.open, partial: cellPartial, peekPath };
  }
  return best;
}

function findLocalPeekCell(bot, state, cover, pack, deps = {}, screenCells = null, peekReject = null) {
  return findPeekCell(bot, state, cover, pack, deps, screenCells, peekReject, 3, true);
}

function blockIsAir(deps, block) {
  if (typeof deps?.isAir === "function") return !!deps.isAir(block);
  return !block || /^(air|cave_air|void_air)$/.test(block.name || "");
}

function blockHot(deps, block) {
  if (typeof deps?.hotKind === "function") return !!deps.hotKind(block);
  return /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(block?.name || "");
}

function screenBuildItem(bot, deps = {}) {
  if (typeof deps.pickBridgeItem === "function") {
    const picked = deps.pickBridgeItem(bot, true) || deps.pickBridgeItem(bot, false);
    if (picked) return picked;
  }
  const names = new Set(["cobbled_deepslate", "cobblestone", "netherrack", "basalt", "polished_basalt", "blackstone", "nether_bricks", "red_nether_bricks"]);
  for (const item of bot?.inventory?.items?.() || []) {
    if (item && names.has(item.name) && Number(item.count || 0) > 0) return item;
  }
  return null;
}

function screenCellEntityBlocked(bot, pack, x, y, z) {
  const overlaps = (p, height = 1.8) => {
    if (!p || !finite(p.x) || !finite(p.y) || !finite(p.z)) return false;
    return Math.floor(p.x) === x && Math.floor(p.z) === z && Number(p.y) < y + 1 && Number(p.y) + height > y;
  };
  if (overlaps(bot?.entity?.position)) return true;
  for (const blaze of pack || []) if (validBlaze(blaze) && overlaps(blaze.position, blaze.height || 1.8)) return true;
  return false;
}

function screenCellPlanSafe(bot, cell, deps = {}) {
  if (!cell || ![cell.x, cell.y, cell.z].every(finite) || typeof deps.blockAt !== "function") return false;
  const x = Math.floor(cell.x);
  const y = Math.floor(cell.y);
  const z = Math.floor(cell.z);
  const cur = deps.blockAt(bot, x, y, z);
  if (blockHot(deps, cur) || !blockIsAir(deps, cur)) return false;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    if (blockHot(deps, deps.blockAt(bot, x + dx, y + dy, z + dz))) return false;
  }
  if (typeof deps.dropSafe === "function") return !!deps.dropSafe(bot, x, y, z);
  for (let dy = 1; dy <= 4; dy++) {
    const below = deps.blockAt(bot, x, y - dy, z);
    if (blockHot(deps, below)) return false;
    if (below && !blockIsAir(deps, below) && below.boundingBox === "block") return true;
  }
  return false;
}

function screenColumnCandidates(cover, threat) {
  const cc = center(cover);
  const vx = Number(threat?.x) - cc.x;
  const vz = Number(threat?.z) - cc.z;
  const len = Math.hypot(vx, vz);
  if (!(len >= 0.35)) return [];
  const ux = vx / len;
  const uz = vz / len;
  const out = [];
  const seen = new Set();
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (!dx && !dz) continue;
      const x = Math.floor(cover.x) + dx;
      const z = Math.floor(cover.z) + dz;
      const key = `${x},${z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const wx = x + 0.5 - cc.x;
      const wz = z + 0.5 - cc.z;
      const proj = wx * ux + wz * uz;
      const perp = Math.abs(wx * uz - wz * ux);
      if (proj < 0.35 || proj > 2.8 || perp > 1.45) continue;
      out.push({ x, z, score: proj + perp * 1.55 + (Math.abs(dx) + Math.abs(dz) > 1 ? 0.35 : 0) });
    }
  }
  out.sort((a, b) => a.score - b.score);
  return out.slice(0, 8);
}

function screenOverlapsXZ(screenCells, cell) {
  if (!cell) return false;
  const x = Math.floor(cell.x);
  const z = Math.floor(cell.z);
  return (screenCells || []).some((c) => Math.floor(c.x) === x && Math.floor(c.z) === z);
}

function planScreenLane(bot, state, cover, pack, spawnerPos, deps = {}, rejectScreen = null, peekReject = null) {
  const note = (why, sub = null) => {
    if (typeof rejectScreen === "function") rejectScreen(why, sub);
  };
  if (!screenBuildItem(bot, deps) || typeof deps.blockAt !== "function") {
    note("screenNoPlan");
    return null;
  }
  const threat = centroid(pack) || spawnerCenter(spawnerPos) || pos(spawnerPos);
  if (!threat) {
    note("screenNoPlan");
    return null;
  }
  const coverCenter = center(cover);
  const sy = Math.floor(cover.y);
  let best = null;
  for (const col of screenColumnCandidates(cover, threat)) {
    const cells = [
      { x: col.x, y: sy, z: col.z },
      { x: col.x, y: sy + 1, z: col.z },
    ];
    if (cells.some((cell) => screenOverlapsXZ([cell], cover) || screenOverlapsXZ([cell], spawnerPos))) { note("screenNoPlan", "spOvl"); continue; }
    if (cells.some((cell) => screenCellEntityBlocked(bot, pack, cell.x, cell.y, cell.z))) { note("screenNoPlan", "spEnt"); continue; }
    if (cells.some((cell) => !screenCellPlanSafe(bot, cell, deps))) { note("screenNoPlan", "spSafe"); continue; }
    const postOpen = sightCountsWithScreen(bot, coverCenter, pack, deps, false, cells).open;
    if (postOpen > 2) { note("screenPostOpen", "spOpen"); continue; }
    const retreatCell = findRetreatCell(bot, state, cover, pack, deps, cells);
    if (!retreatCell || screenOverlapsXZ(cells, retreatCell)) { note("screenNoRetreat", "spRet"); continue; }
    const peekCell = findPeekCell(bot, state, cover, pack, deps, cells, peekReject);
    if (!peekCell || screenOverlapsXZ(cells, peekCell)) { note("screenNoPeek", "spPeek"); continue; }
    if (!(postOpen <= 1 || postOpen <= 2)) { note("screenPostOpen", "spOpen"); continue; }
    const score = (2 - postOpen) * 2.5 - col.score * 0.25;
    if (!best || score > best.score) best = { screenCells: cells, postOpen, retreatCell, peekCell, score };
  }
  if (!best) note("screenNoPlan");
  return best;
}

function emptyRejected() {
  return {
    standable: 0,
    blacklist: 0,
    tooClose: 0,
    exposed: 0,
    noMat: 0,
    noRetreat: 0,
    noPeek: 0,
    npStand: 0,
    npClose: 0,
    npVis: 0,
    npOpen: 0,
    npFar: 0,
    npPath: 0,
    screenNoPlan: 0,
    screenPostOpen: 0,
    screenNoRetreat: 0,
    screenNoPeek: 0,
    stFl: 0,
    stOp: 0,
    stHot: 0,
    stDs: 0,
    spOvl: 0,
    spEnt: 0,
    spSafe: 0,
    spOpen: 0,
    spRet: 0,
    spPeek: 0,
    noEdge: 0,
    edgeMem: 0,
  };
}

function rejectionSummary(rejected = {}) {
  const n = (key) => Number(rejected?.[key] || 0);
  return `rej=stand:${n("standable")},bl:${n("blacklist")},close:${n("tooClose")},exp:${n("exposed")},mat:${n("noMat")},ret:${n("noRetreat")},peek:${n("noPeek")},npStand:${n("npStand")},npClose:${n("npClose")},npVis:${n("npVis")},npOpen:${n("npOpen")},npFar:${n("npFar")},npPath:${n("npPath")},sPlan:${n("screenNoPlan")},sOpen:${n("screenPostOpen")},sRet:${n("screenNoRetreat")},sPeek:${n("screenNoPeek")},stFl:${n("stFl")},stOp:${n("stOp")},stHot:${n("stHot")},stDs:${n("stDs")},spOvl:${n("spOvl")},spEnt:${n("spEnt")},spSafe:${n("spSafe")},spOpen:${n("spOpen")},spRet:${n("spRet")},spPeek:${n("spPeek")},noEdge:${n("noEdge")},edgeMem:${n("edgeMem")}`;
}

function scanTelemetryLine(scan, tag) {
  const near = (scan?.nearMisses || []).slice(0, 2).map((m) => `${m.reason}@${m.x},${m.y},${m.z}:o${m.open ?? "?"}/p${m.postOpen ?? "?"}`).join("|") || "none";
  return `[blaze-v2] ${tag} ${rejectionSummary(scan?.rejected)} near=${near}`;
}

function strikeNodeHd(cell, spawnerPos) {
  const sc = spawnerCenter(spawnerPos);
  return sc && cell ? distH(center(cell), sc) : Infinity;
}

function findStrikePeekCell(bot, state, strike, pack, deps = {}, screenCells = null) {
  const cells = [];
  const cx = Math.floor(strike.x);
  const cy = Math.floor(strike.y);
  const cz = Math.floor(strike.z);
  for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
    for (const dy of [0, -1, 1]) cells.push({ x: cx + dx, y: cy + dy, z: cz + dz });
  }
  let best = null;
  for (const cell of cells) {
    if (!cellStandable(bot, cell.x, cell.y, cell.z, deps)) continue;
    if (!protectivePathExists(bot, strike, cell, deps)) continue;
    const p = center(cell);
    if (!(nearestD(p, pack) >= 2.75)) continue;
    const sight = sightCountsWithScreen(bot, p, pack, deps, true, screenCells);
    if (!sight.visible.length || sight.open > 2) continue;
    for (const hit of sight.visible) {
      const hitbox = Number(hit.d) - 0.35;
      if (!(hit.d <= 4.0 && hitbox <= 3.4)) continue;
      if (!strikeHitActionable(bot, state, hit)) continue;
      const others = sight.visible.filter((v) => v.blaze !== hit.blaze).length;
      const score = hit.d * 0.8 + others * 2.1 + sight.open * 0.9 + Math.abs(cell.y - cy) * 0.4 - (hit.status?.partial ? 0.25 : 0);
      if (!best || score < best.score) best = { ...cell, score, edgeTarget: hit.blaze, losCount: sight.open, partial: !!hit.status?.partial };
    }
  }
  return best;
}

function strikeRetreatSafe(bot, state, strike, retreatCell, pack, spawnerPos, deps = {}, screenCells = null) {
  if (!strike || !retreatCell) return false;
  const sc = spawnerCenter(spawnerPos);
  const a = center(strike);
  const b = center(retreatCell);
  const near0 = nearestD(a, pack);
  const near1 = nearestD(b, pack);
  const c = centroid(pack);
  const d0 = c ? dist3(a, c) : Infinity;
  const d1 = c ? dist3(b, c) : Infinity;
  const hd0 = sc ? distH(a, sc) : Infinity;
  const hd1 = sc ? distH(b, sc) : Infinity;
  const outward = (Number.isFinite(hd1) && hd1 >= hd0 + 0.2) || near1 >= near0 + 0.3 || d1 >= d0 + 0.4;
  if (!outward) return false;
  return sightCountsWithScreen(bot, b, pack, deps, false, screenCells).open <= 1;
}

function planStrikeNode(bot, state, cell, pack, spawnerPos, deps = {}, reject = null) {
  const note = (why, sub = null) => {
    if (typeof reject === "function") reject(why, sub);
  };
  const hd = strikeNodeHd(cell, spawnerPos);
  if (!(hd >= 3.5 && hd <= 5.2)) return null;
  const standWhy = cellStandableRejection(bot, cell.x, cell.y, cell.z, deps);
  if (standWhy || !v2CellDropSafe(bot, cell.x, cell.y, cell.z, deps)) {
    note("standable", standWhy || "stDs");
    return null;
  }
  const p = center(cell);
  const nearest = nearestD(p, pack);
  if (!(nearest >= 2.75)) {
    note("tooClose");
    return null;
  }
  const direct = sightCounts(bot, p, pack, deps, false);
  const natural = direct.open <= 1;
  let screenPlan = null;
  if (!natural) {
    if (!screenBuildItem(bot, deps)) {
      note("noMat");
      return null;
    }
    screenPlan = planScreenLane(bot, state, cell, pack, spawnerPos, deps, note);
    if (!screenPlan || !(Number(screenPlan.postOpen) <= 1)) {
      note(screenPlan ? "screenPostOpen" : "screenNoPlan");
      return null;
    }
  }
  const screenCells = screenPlan?.screenCells || null;
  const retreatCell = screenPlan?.retreatCell || findRetreatCell(bot, state, cell, pack, deps, screenCells);
  if (!retreatCell || screenOverlapsXZ(screenCells, retreatCell) || !strikeRetreatSafe(bot, state, cell, retreatCell, pack, spawnerPos, deps, screenCells)) {
    note("noRetreat");
    return null;
  }
  const peekCell = findStrikePeekCell(bot, state, cell, pack, deps, screenCells);
  if (!peekCell || screenOverlapsXZ(screenCells, peekCell)) {
    note("noPeek");
    return null;
  }
  return {
    kind: "strike",
    coverCell: { x: cell.x, y: cell.y, z: cell.z },
    peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
    retreatCell,
    edgeTargetId: peekCell.edgeTarget?.id ?? null,
    edgePos: peekCell.edgeTarget?.position ? { x: peekCell.edgeTarget.position.x, y: peekCell.edgeTarget.position.y, z: peekCell.edgeTarget.position.z } : null,
    natural,
    screenLane: !!screenPlan,
    screenCells,
    postScreenOpen: screenPlan ? screenPlan.postOpen : direct.open,
    losCount: direct.open,
    actionablePeek: true,
    nearest,
    hd,
  };
}

function scanStrikeNodes(bot, state, spawnerPos, pack, deps = {}, reject = null) {
  const sc = spawnerCenter(spawnerPos);
  if (!sc) return [];
  const out = [];
  const seen = new Set();
  const sy = Math.floor(sc.y);
  for (const radius of [3.6, 4.4, 5.1]) {
    for (let step = 0; step < 16; step++) {
      const angle = step * 22.5;
      const rad = angle * Math.PI / 180;
      const baseX = sc.x + Math.cos(rad) * radius;
      const baseZ = sc.z + Math.sin(rad) * radius;
      for (const dy of [0, -1, 1]) {
        const x = Math.floor(baseX);
        const y = sy + dy;
        const z = Math.floor(baseZ);
        const key = `${x},${y},${z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const hd = distH({ x: x + 0.5, y, z: z + 0.5 }, sc);
        if (!(hd >= 3.5 && hd <= 5.2)) continue;
        const node = planStrikeNode(bot, state, { x, y, z }, pack, spawnerPos, deps, reject);
        if (node) {
          node.angle = angleDeg(sc, center(node.coverCell));
          out.push(node);
        }
      }
    }
  }
  return out;
}

function pickStrikeNodeForLane(bot, cover, laneAngle, strikeNodes, deps = {}) {
  let best = null;
  for (const node of strikeNodes || []) {
    const diff = angleDiff(laneAngle, Number(node.angle || 0));
    if (diff > 42) continue;
    if (!protectivePathExists(bot, cover, node.coverCell, deps)) continue;
    const score = diff * 0.08 + Math.abs(Number(node.hd || 0) - 4.25) * 0.35 - Math.min(Number(node.nearest || 0), 5) * 0.08;
    if (!best || score < best.score) best = { node, score };
  }
  return best?.node || null;
}

function pruneBlacklist(v2, now) {
  const box = v2?.laneBlacklist;
  if (!box || typeof box !== "object") return;
  for (const [key, rec] of Object.entries(box)) {
    if (!(Number(rec?.until ?? rec) > now)) delete box[key];
  }
}

function laneBlacklisted(v2, angle, now) {
  pruneBlacklist(v2, now);
  for (const rec of Object.values(v2?.laneBlacklist || {})) {
    if (finite(rec?.angle) && angleDiff(angle, rec.angle) <= 35) return true;
  }
  return false;
}

function cellOfPos(p) {
  const v = pos(p);
  return v ? { x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z) } : null;
}

function edgeVetoKey(spawnerPos, fromCell, coverCell) {
  if (!spawnerPos || !fromCell || !coverCell) return null;
  return `${cellKey(spawnerPos)}|${cellKey(fromCell)}->${cellKey(coverCell)}`;
}

function edgeVetoBox(state, create = false) {
  if (!state || typeof state !== "object") return null;
  if (!state._blazeV2EdgeVeto || typeof state._blazeV2EdgeVeto !== "object") {
    if (!create) return null;
    state._blazeV2EdgeVeto = Object.create(null);
  }
  return state._blazeV2EdgeVeto;
}

function edgeGeometrySig(bot, fromCell, coverCell, deps = {}) {
  if (!fromCell || !coverCell || typeof deps.blockAt !== "function") return null;
  const a = center(fromCell);
  const b = center(coverCell);
  const steps = Math.max(1, Math.ceil(distH(a, b)));
  const seen = new Set();
  const cells = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.floor(a.x + (b.x - a.x) * t);
    const y = Math.round(a.y + (b.y - a.y) * t);
    const z = Math.floor(a.z + (b.z - a.z) * t);
    const key = `${x},${y},${z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cells.push({ x, y, z });
  }
  const parts = [];
  for (const cell of cells) {
    for (const dy of [-1, 0, 1]) {
      const blk = typeof deps.blockAt === "function" ? deps.blockAt(bot, cell.x, cell.y + dy, cell.z) : null;
      parts.push(`${cell.x},${cell.y + dy},${cell.z}:${blk && !blockIsAir(deps, blk) ? (blk.name || "solid") : "-"}`);
    }
  }
  return parts.join(";");
}

export function noteBlazeV2EdgeVeto(bot, state, spawnerPos, fromCell, coverCell, reason = "edge", packCount = 0, deps = {}, stepCell = null) {
  const from = cellOfPos(fromCell);
  const cover = cellOfPos(coverCell);
  const key = edgeVetoKey(spawnerPos, from, cover);
  const box = edgeVetoBox(state, true);
  if (!key || !box) return null;
  const now = Date.now();
  const rec = {
    reason: String(reason || "edge"),
    at: now,
    until: now + EDGE_VETO_TTL_MS,
    packCount: Math.max(0, Number(packCount) || 0),
    botCell: from,
    stepCell: stepCell ? cellOfPos(stepCell) : null,
    geom: edgeGeometrySig(bot, from, cover, deps),
  };
  box[key] = rec;
  return rec;
}

function pruneEdgeVetoes(state, now = Date.now()) {
  const box = edgeVetoBox(state, false);
  if (!box) return;
  for (const [key, rec] of Object.entries(box)) {
    if (!(Number(rec?.until || 0) > now)) delete box[key];
  }
}

function liveEdgeVeto(bot, state, spawnerPos, fromCell, coverCell, pack, deps = {}, now = Date.now()) {
  pruneEdgeVetoes(state, now);
  const box = edgeVetoBox(state, false);
  const from = cellOfPos(fromCell);
  const cover = cellOfPos(coverCell);
  const key = edgeVetoKey(spawnerPos, from, cover);
  const rec = key ? box?.[key] : null;
  if (!rec) return null;
  const packNow = Array.isArray(pack) ? pack.length : 0;
  if (Number.isFinite(Number(rec.packCount)) && packNow <= Number(rec.packCount) - 2) {
    delete box[key];
    return null;
  }
  const geom = edgeGeometrySig(bot, from, cover, deps);
  if (geom && rec.geom && geom !== rec.geom) {
    delete box[key];
    return null;
  }
  return rec;
}

function firstStepFeasible(bot, meCell, coverCell, pack, spawnerPos, deps = {}, laneLike = null) {
  const from = cellOfPos(meCell);
  const cover = cellOfPos(coverCell);
  if (!from || !cover) return { feasible: false, reason: "no-position" };
  if (sameMoveCell(from, cover)) return { feasible: true, sameCell: true, step: cover };
  const startSupported = cellStandable(bot, from.x, from.y, from.z, deps) && v2CellDropSafe(bot, from.x, from.y, from.z, deps);
  if (!startSupported) return { feasible: true, syntheticStart: true, step: null };
  const fromC = center(from);
  const coverC = center(cover);
  const startD = dist3(fromC, coverC);
  if (!(startD > 0.05)) return { feasible: true, sameCell: true, step: cover };
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const dyPref = Math.sign(cover.y - from.y);
  const dys = [...new Set([0, dyPref, -dyPref, 1, -1])].filter((dy) => Math.abs(dy) <= 1);
  let standableN = 0;
  let acceptN = 0;
  let bestRejected = null;
  for (const [dx, dz] of dirs) {
    for (const dy of dys) {
      const cell = { x: from.x + dx, y: from.y + dy, z: from.z + dz };
      const pc = center(cell);
      if (!(dist3(pc, coverC) < startD - 0.05)) continue;
      if (!cellStandable(bot, cell.x, cell.y, cell.z, deps) || !v2CellDropSafe(bot, cell.x, cell.y, cell.z, deps)) continue;
      standableN += 1;
      const probeLane = {
        coverCell: cover,
        retreatCell: laneLike?.retreatCell || cover,
        peekCell: laneLike?.peekCell || null,
        natural: laneLike?.natural === true,
        screenBuilt: laneLike?.screenBuilt === true,
        screenCells: Array.isArray(laneLike?.screenCells) ? laneLike.screenCells : null,
      };
      let accepted = false;
      try {
        accepted = moveAccept(bot, null, probeLane, pack, deps, {
          protective: true,
          purpose: "v2-covered-prepare",
          targetCell: cover,
        })(cell);
      } catch {
        accepted = typeof deps.blockAt !== "function";
      }
      if (accepted) return { feasible: true, step: cell, standableN };
      acceptN += 1;
      if (!bestRejected) bestRejected = cell;
    }
  }
  return { feasible: false, reason: standableN ? "moveAccept" : "standable", step: bestRejected, standableN, acceptN };
}

function rememberLaneEdge(state, spawnerPos, lane) {
  if (!state || typeof state !== "object" || !spawnerPos || !lane?.coverCell) return;
  state._blazeV2LastEdge = {
    spawnerKey: cellKey(spawnerPos),
    fromCell: cellOfPos(lane.botCell),
    coverCell: cellOfPos(lane.coverCell),
    peekCell: cellOfPos(lane.peekCell),
    stepCell: cellOfPos(lane.edgeStepCell),
    at: Date.now(),
  };
}

function recordLaneEdgeVeto(bot, state, ctx, lane, pack, reason, deps = {}) {
  const cover = cellOfPos(lane?.coverCell);
  const from = cellOfPos(lane?.botCell) || cellOfPos(bot?.entity?.position);
  if (!cover || !from) return null;
  const rec = noteBlazeV2EdgeVeto(bot, state, ctx?.spawnerPos, from, cover, reason, Array.isArray(pack) ? pack.length : 0, deps, lane?.edgeStepCell);
  if (rec) ctx?.log?.(`[blaze-v2] edge-veto from=${fmtCell(from)} goal=${fmtCell(cover)} to=${fmtCell(lane?.edgeStepCell || cover)} reason=${rec.reason}`);
  return rec;
}

export function scanBlazeFarmV2Lanes(bot, state, ctx = {}, deps = {}) {
  const me = pos(bot?.entity?.position);
  const spawnerPos = pos(ctx.spawnerPos);
  const now = Number(ctx.now || Date.now());
  if (!me || !spawnerPos) return { lanes: [], packCount: 0, denseCount: 0, nearest: Infinity, reason: "no-position", rejected: emptyRejected(), nearMisses: [] };
  const pack = Array.isArray(ctx.blazes) && ctx.blazes.length ? ctx.blazes.filter(validBlaze) : packList(bot, spawnerPos, deps);
  const denseCount = densePackCount(pack);
  if (denseCount < 3) return { lanes: [], packCount: pack.length, denseCount, nearest: nearestD(me, pack), reason: "loose-pack", rejected: emptyRejected(), nearMisses: [] };
  const v2 = state?._blazeFarmV2 && typeof state._blazeFarmV2 === "object" ? state._blazeFarmV2 : null;
  const meCell = cellOfPos(me);
  const sx = Math.floor(spawnerPos.x);
  const sy = Math.floor(spawnerPos.y);
  const sz = Math.floor(spawnerPos.z);
  const buildItem = screenBuildItem(bot, deps);
  const hasBuildMat = !!buildItem;
  const lanes = [];
  const seen = new Set();
  const rejected = emptyRejected();
  const nearMisses = [];
  const reject = (why, sub = null) => {
    rejected[why] = Number(rejected[why] || 0) + 1;
    if (sub) rejected[sub] = Number(rejected[sub] || 0) + 1;
  };
  const rejectPeekSub = (sub) => {
    rejected[sub] = Number(rejected[sub] || 0) + 1;
  };
  const strikeNodes = scanStrikeNodes(bot, state, spawnerPos, pack, deps, reject);
  for (const radius of [5.5, 7, 8.5, 10]) {
    for (let step = 0; step < 16; step++) {
      const angle = step * 22.5;
      const rad = angle * Math.PI / 180;
      const baseX = sx + Math.cos(rad) * radius;
      const baseZ = sz + Math.sin(rad) * radius;
      for (const dy of [0, -1, 1]) {
        const x = Math.floor(baseX);
        const y = sy + dy;
        const z = Math.floor(baseZ);
        const key = `${x},${y},${z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const coverCenter = { x: x + 0.5, y, z: z + 0.5 };
        const hd = distH(coverCenter, { x: sx + 0.5, y: sy, z: sz + 0.5 });
        if (hd < 5.0 || hd > 10.7) continue;
        if (Math.abs(dy) > 2) continue;
        const laneAngle = angleDeg({ x: sx + 0.5, z: sz + 0.5 }, coverCenter);
        if (v2 && laneBlacklisted(v2, laneAngle, now)) { reject("blacklist"); continue; }
        const standWhy = cellStandableRejection(bot, x, y, z, deps);
        if (standWhy) { reject("standable", standWhy); continue; }
        const nearest = nearestD(coverCenter, pack);
        if (!(nearest >= 3.5)) { reject("tooClose"); continue; }
        const travel = dist3(me, coverCenter);
        const noteNear = (reason, extra = {}) => {
          if (nearMisses.length >= 12) return;
          nearMisses.push({
            reason,
            x, y, z,
            angle: Number(laneAngle.toFixed(1)),
            hd: Number(hd.toFixed(2)),
            nearest: Number(nearest.toFixed(2)),
            travel: Number(travel.toFixed(2)),
            open: Number(extra.open ?? 0),
            postOpen: extra.postOpen ?? null,
          });
        };
        const direct = sightCounts(bot, coverCenter, pack, deps, false);
        const natural = direct.open <= 1;
        const buildable = !natural && hasBuildMat && direct.open <= 3 && hd >= 5.5 && hd <= 8.7;
        let screenPlan = null;
        if (!natural && hasBuildMat && hd >= 5.0 && hd <= 9.5) {
          screenPlan = planScreenLane(bot, state, { x, y, z }, pack, spawnerPos, deps, reject, rejectPeekSub);
        }
        if (!natural && !buildable && !screenPlan) {
          const why = hasBuildMat ? "exposed" : "noMat";
          reject(why);
          noteNear(why, { open: direct.open });
          continue;
        }
        const cover = { x, y, z };
        const screenCells = screenPlan?.screenCells || null;
        const retreatCell = screenPlan?.retreatCell || findRetreatCell(bot, state, cover, pack, deps, screenCells);
        if (!retreatCell) { reject("noRetreat"); noteNear("noRetreat", { open: direct.open, postOpen: screenPlan?.postOpen }); continue; }
        const peekCell = screenPlan?.peekCell || findPeekCell(bot, state, cover, pack, deps, screenCells, rejectPeekSub);
        if (!peekCell) { reject("noPeek"); noteNear("noPeek", { open: direct.open, postOpen: screenPlan?.postOpen }); continue; }
        const peekPath = cloneCellPath(peekCell.peekPath);
        const effectiveOpen = screenPlan ? screenPlan.postOpen : direct.open;
        const actionablePeek = peekActionable(bot, state, cover, peekCell, pack, deps, screenCells);
        const strikeNode = pickStrikeNodeForLane(bot, cover, laneAngle, strikeNodes, deps);
        const edgeDraft = {
          coverCell: cover,
          peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
          retreatCell,
          natural,
          screenLane: !!screenPlan,
          screenCells,
        };
        if (liveEdgeVeto(bot, state, spawnerPos, meCell, cover, pack, deps, now)) {
          reject("edgeMem");
          noteNear("edgeMem", { open: direct.open, postOpen: screenPlan?.postOpen });
          continue;
        }
        const edge = firstStepFeasible(bot, meCell, cover, pack, spawnerPos, deps, edgeDraft);
        if (!edge.feasible) {
          reject("noEdge");
          noteNear("noEdge", { open: direct.open, postOpen: screenPlan?.postOpen });
          continue;
        }
        const sameLevel = Math.abs(y - sy) <= 1 ? 1 : 0;
        const baseScore = actionablePeek
          ? (natural ? 8 : screenPlan ? 4.2 : 3)
          : (screenPlan ? 2.45 : natural ? 1.0 : 1.5);
        const score =
          baseScore +
          (strikeNode ? (screenPlan ? 4.8 : (natural && actionablePeek ? 0 : 2.4)) : 0) +
          (2 - Math.min(effectiveOpen, 2)) * 1.7 +
          Math.min(nearest, 7) * 0.35 +
          sameLevel * 1.2 -
          travel * 0.16 -
          Math.abs(dy) * 0.7 -
          radius * 0.05;
        const outerNode = {
          kind: "outer",
          coverCell: { x, y, z },
          peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
          peekPath,
          retreatCell,
          edgeTargetId: peekCell.edgeTarget?.id ?? null,
          edgePos: peekCell.edgeTarget?.position ? { x: peekCell.edgeTarget.position.x, y: peekCell.edgeTarget.position.y, z: peekCell.edgeTarget.position.z } : null,
          natural,
          screenLane: !!screenPlan,
          screenCells,
          postScreenOpen: screenPlan ? screenPlan.postOpen : null,
          losCount: direct.open,
          actionablePeek,
          nearest,
          hd,
        };
        lanes.push({
          key: `${sectorKey(laneAngle)}:${y}`,
          angle: laneAngle,
          coverCell: cover,
          peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
          peekPath,
          retreatCell,
          edgeTargetId: outerNode.edgeTargetId,
          edgePos: outerNode.edgePos,
          buildable,
          natural,
          screenLane: !!screenPlan,
          screenCells,
          postScreenOpen: screenPlan ? screenPlan.postOpen : null,
          losCount: direct.open,
          actionablePeek,
          nearest,
          travelDist: travel,
          local: false,
          botCell: meCell,
          edgeStepCell: edge.step || null,
          strikeReady: !!strikeNode,
          strikeNode: strikeNode || null,
          nodes: strikeNode ? [outerNode, strikeNode] : [outerNode],
          score,
        });
      }
    }
  }
  const scanCenter = spawnerCenter(spawnerPos);
  const localDy = scanCenter ? Number(me.y) - Number(scanCenter.y) : Infinity;
  if (scanCenter && meCell && distH(me, scanCenter) <= LOCAL_SCAN_HD && localDy >= LOCAL_SCAN_MIN_DY && localDy <= LOCAL_SCAN_MAX_DY) {
    const localSeen = new Set();
    const offsets = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    for (const [dx, dz] of offsets) {
      for (const dyLocal of [0, -1, 1]) {
        const x = meCell.x + dx;
        const y = meCell.y + dyLocal;
        const z = meCell.z + dz;
        const key = `${x},${y},${z}`;
        if (localSeen.has(key)) continue;
        localSeen.add(key);
        const cover = { x, y, z };
        const coverCenter = center(cover);
        const hd = distH(coverCenter, scanCenter);
        const laneAngle = angleDeg(scanCenter, coverCenter);
        if (v2 && laneBlacklisted(v2, laneAngle, now)) { reject("blacklist"); continue; }
        const standWhy = cellStandableRejection(bot, x, y, z, deps);
        if (standWhy || !v2CellDropSafe(bot, x, y, z, deps)) { reject("standable", standWhy || "stDs"); continue; }
        const nearest = nearestD(coverCenter, pack);
        if (!(nearest >= 2.75)) { reject("tooClose"); continue; }
        const direct = sightCounts(bot, coverCenter, pack, deps, false);
        const natural = direct.open <= 1;
        let screenPlan = null;
        if (!natural && hasBuildMat) screenPlan = planScreenLane(bot, state, cover, pack, spawnerPos, deps, reject, rejectPeekSub);
        const sealedCover = natural ? direct.open === 0 : !!(screenPlan && Number(screenPlan.postOpen) === 0);
        if (!sealedCover) {
          reject(hasBuildMat ? "exposed" : "noMat");
          continue;
        }
        const screenCells = screenPlan?.screenCells || null;
        const retreatCell = screenPlan?.retreatCell || findRetreatCell(bot, state, cover, pack, deps, screenCells);
        if (!retreatCell || !cellStandable(bot, retreatCell.x, retreatCell.y, retreatCell.z, deps) || !v2CellDropSafe(bot, retreatCell.x, retreatCell.y, retreatCell.z, deps)) {
          reject("noRetreat");
          continue;
        }
        const peekCell = screenPlan?.peekCell || findLocalPeekCell(bot, state, cover, pack, deps, screenCells, rejectPeekSub);
        if (!peekCell) { reject("noPeek"); continue; }
        const peekPath = cloneCellPath(peekCell.peekPath);
        const edgeDraft = { coverCell: cover, peekCell, retreatCell, natural, screenLane: !!screenPlan, screenCells };
        if (liveEdgeVeto(bot, state, spawnerPos, meCell, cover, pack, deps, now)) { reject("edgeMem"); continue; }
        const edge = firstStepFeasible(bot, meCell, cover, pack, spawnerPos, deps, edgeDraft);
        if (!edge.feasible) { reject("noEdge"); continue; }
        const effectiveOpen = screenPlan ? screenPlan.postOpen : direct.open;
        const actionablePeek = peekActionable(bot, state, cover, peekCell, pack, deps, screenCells);
        const sameLevel = Math.abs(y - sy) <= 1 ? 1 : 0;
        const travel = dist3(me, coverCenter);
        const baseScore = actionablePeek
          ? (natural ? 8 : 4.2)
          : (screenPlan ? 2.45 : natural ? 1.0 : 1.5);
        const score =
          baseScore +
          (2 - Math.min(effectiveOpen, 2)) * 1.7 +
          Math.min(nearest, 7) * 0.35 +
          sameLevel * 1.2 +
          0.9 -
          travel * 0.08 -
          Math.abs(y - sy) * 0.35;
        const outerNode = {
          kind: "outer",
          coverCell: cover,
          peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
          peekPath,
          retreatCell,
          edgeTargetId: peekCell.edgeTarget?.id ?? null,
          edgePos: peekCell.edgeTarget?.position ? { x: peekCell.edgeTarget.position.x, y: peekCell.edgeTarget.position.y, z: peekCell.edgeTarget.position.z } : null,
          natural,
          screenLane: !!screenPlan,
          screenCells,
          postScreenOpen: screenPlan ? screenPlan.postOpen : null,
          losCount: direct.open,
          actionablePeek,
          nearest,
          hd,
        };
        const existing = lanes.find((lane) => sameMoveCell(lane.coverCell, cover));
        if (existing) {
          existing.local = true;
          existing.score = Number(existing.score || 0) + 0.9;
          if (!existing.botCell) existing.botCell = meCell;
          if (!existing.edgeStepCell) existing.edgeStepCell = edge.step || null;
          if (!existing.peekPath && peekPath && sameMoveCell(existing.peekCell, peekCell)) existing.peekPath = peekPath;
          continue;
        }
        lanes.push({
          key: `L${sectorKey(laneAngle)}:${y}`,
          angle: laneAngle,
          coverCell: cover,
          peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
          peekPath,
          retreatCell,
          edgeTargetId: outerNode.edgeTargetId,
          edgePos: outerNode.edgePos,
          buildable: false,
          natural,
          screenLane: !!screenPlan,
          screenCells,
          postScreenOpen: screenPlan ? screenPlan.postOpen : null,
          losCount: direct.open,
          actionablePeek,
          nearest,
          travelDist: travel,
          local: true,
          botCell: meCell,
          edgeStepCell: edge.step || null,
          strikeReady: false,
          strikeNode: null,
          nodes: [outerNode],
          score,
        });
      }
    }
  }
  if (lanes.some((lane) => Number(lane.travelDist) <= 16)) {
    for (let i = lanes.length - 1; i >= 0; i--) if (!(Number(lanes[i].travelDist) <= 16)) lanes.splice(i, 1);
  }
  lanes.sort((a, b) => b.score - a.score);
  nearMisses.sort((a, b) =>
    ((a.postOpen ?? a.open ?? 9) - (b.postOpen ?? b.open ?? 9)) ||
    (b.nearest - a.nearest) ||
    (a.travel - b.travel)
  );
  const access = scanCenter && me && distH(me, scanCenter) <= LOCAL_SCAN_HD ? "local-access" : "outside-local-access";
  return { lanes, packCount: pack.length, denseCount, nearest: nearestD(me, pack), reason: lanes.length ? "lanes" : "no-viable-lane", access, rejected, nearMisses: nearMisses.slice(0, 3) };
}

function spawnerCenter(spawnerPos) {
  const p = pos(spawnerPos);
  return p ? { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y), z: Math.floor(p.z) + 0.5 } : null;
}

function freshHurt(bot, now = Date.now()) {
  if (now - Number(bot?._lastHurtAt || 0) < 2500) return true;
  return Array.isArray(bot?._hurtTrail) && bot._hurtTrail.some((t) => Number.isFinite(t) && now - t < 2500);
}

function scanNearSummary(scan) {
  return (scan?.nearMisses || []).slice(0, 2).map((m) => `${m.reason}@${m.x},${m.y},${m.z}:o${m.open ?? "?"}/p${m.postOpen ?? "?"}`).join("|") || "none";
}

function noteV2Inactive(bot, state, ctx, deps, out, spawnerPos, me, sc, pack, shield) {
  if (!out || out.active !== false || !me || !sc || !spawnerPos) return out;
  const packCount = Array.isArray(pack) ? pack.length : Number(out.packCount || 0);
  if (!(packCount >= 3)) return out;
  const hd = distH(me, sc);
  const dy = Number(me.y) - Number(sc.y);
  if (!(hd <= 18) || !(Math.abs(dy) <= 4)) return out;
  const now = Number(ctx?.now || Date.now());
  const key = cellKey(spawnerPos);
  if (state && typeof state === "object") {
    const rec = state._blazeV2InactiveLog && typeof state._blazeV2InactiveLog === "object" ? state._blazeV2InactiveLog : null;
    if (rec?.key === key && now - Number(rec.at || 0) < V2_INACTIVE_LOG_MS) return out;
    state._blazeV2InactiveLog = { key, at: now };
  }
  const scan = out.scan && typeof out.scan === "object" ? out.scan : null;
  const access = hd > LOCAL_SCAN_HD ? "outside-local-access" : (scan?.access || "local-access");
  if (scan && typeof scan === "object") scan.access = access;
  const rej = scan ? rejectionSummary(scan.rejected) : "rej=none";
  const near = scanNearSummary(scan);
  const mat = screenBuildItem(bot, deps) ? 1 : 0;
  ctx?.log?.(`[blaze-v2] inactive reason=${out.reason || "unknown"} pack=${packCount} hd=${fmtM(hd)} dy=${Number.isFinite(dy) ? dy.toFixed(1) : "?"} shield=${shield ? 1 : 0} mat=${mat} ${rej} near=${near} access=${access}${access === "outside-local-access" ? " outside-local-access" : ""}`);
  return out;
}

function v2InCloseRange(me, sc) {
  if (!me || !sc) return false;
  const hd = distH(me, sc);
  const dy = Math.abs(Number(me.y) - Number(sc.y));
  return hd <= V2_CLOSE_ACCESS_HD && dy <= V2_CLOSE_ACCESS_DY;
}

function v2InLocalAccess(me, sc) {
  if (!me || !sc) return false;
  const hd = distH(me, sc);
  const dy = Number(me.y) - Number(sc.y);
  return hd <= LOCAL_SCAN_HD && dy >= LOCAL_SCAN_MIN_DY && dy <= LOCAL_ACTIVATE_MAX_DY;
}

function v2DemoteOverride(bot, state, spawnerPos, deps = {}, now = Date.now()) {
  const key = spawnerPos ? cellKey(spawnerPos) : null;
  const demoted = state?._split5SpawnerDemoted;
  const campExitActive = !!(key && state?._split5CampDemoteExit?.key === key);
  const demotedActive = !!(key && demoted && cellKey(demoted) === key && Number(demoted.until || 0) > now);
  const approachDemotedActive = typeof deps.approachTargetDemoted === "function" && deps.approachTargetDemoted(bot, spawnerPos);
  return { active: !!(campExitActive || demotedActive || approachDemotedActive), campExitActive, demotedActive, approachDemotedActive, key };
}

function localLaneUsable(lane) {
  return !!(lane?.local === true && lane?.coverCell && (lane.edgeStepCell || sameMoveCell(lane.botCell, lane.coverCell)));
}

function localOverrideScan(scan) {
  if (!scan || typeof scan !== "object") return scan;
  return { ...scan, lanes: (scan.lanes || []).filter(localLaneUsable) };
}

export function blazeFarmV2Activation(bot, state, ctx = {}, deps = {}) {
  const now = Number(ctx.now || Date.now());
  const me = pos(bot?.entity?.position);
  const spawnerPos = pos(ctx.spawnerPos);
  if (!me || !spawnerPos) return { active: false, reason: "no-spawner" };
  const sc = spawnerCenter(spawnerPos) || spawnerPos;
  if (distH(me, sc) > 18 || Math.abs(me.y - sc.y) > 4) return { active: false, reason: "outside-zone" };
  const pack = packList(bot, spawnerPos, deps);
  const denseCount = densePackCount(pack);
  const worn = [5, 6, 7, 8].map((slot) => bot?.inventory?.slots?.[slot]).filter(Boolean);
  const armor = typeof deps.armorPoints === "function" ? deps.armorPoints(worn) : 0;
  const shield = typeof deps.hasShield === "function" ? deps.hasShield(bot) : false;
  const inactive = (out) => noteV2Inactive(bot, state, ctx, deps, out, spawnerPos, me, sc, pack, shield);
  if (armor > 0) return inactive({ active: false, reason: "armored", armor, packCount: pack.length, denseCount });
  if (denseCount < 3) return inactive({ active: false, reason: "loose-pack", packCount: pack.length, denseCount, armor });
  const hp = Number(bot?.health ?? 20);
  const food = Number(bot?.food ?? 20);
  const feetFire = typeof deps.feetFire === "function" ? deps.feetFire(bot) : false;
  const burning = typeof deps.botBurning === "function" ? deps.botBurning(bot) : false;
  if (!shield) return inactive({ active: false, reason: "no-shield", packCount: pack.length, denseCount, armor });
  const hardSafe = hp >= 16 && food >= 16 && !feetFire && !burning && !freshHurt(bot, now);
  if (!hardSafe) return inactive({ active: false, reason: "unsafe", packCount: pack.length, denseCount, armor });
  const key = cellKey(spawnerPos);
  const backoff = state?._blazeV2Backoff;
  if (backoff && typeof backoff === "object" && backoff.key === key && Number(backoff.until || 0) > now) {
    return inactive({ active: false, reason: "v2-backoff", packCount: pack.length, denseCount, armor });
  }
  const override = v2DemoteOverride(bot, state, spawnerPos, deps, now);
  const existing = state?._blazeFarmV2 && typeof state._blazeFarmV2 === "object" && state._blazeFarmV2.spawnerKey === key ? state._blazeFarmV2 : null;
  const existingLocal = existing?.lane?.local === true;
  const existingNonLocal = !!(existing?.lane && existing.lane.local !== true);
  const inLocalAccess = v2InLocalAccess(me, sc);
  let overrideScan = null;
  if (override.active && (inLocalAccess || existingLocal)) {
    overrideScan = scanBlazeFarmV2Lanes(bot, state, { ...ctx, spawnerPos, blazes: pack, now }, deps);
  }
  const localOverride = !!(overrideScan?.lanes || []).some(localLaneUsable);
  if (override.active && (existingNonLocal || (!existingLocal && !localOverride))) {
    const why = override.campExitActive ? "camp-demote-exit" : "demoted";
    return inactive({ active: false, reason: why, packCount: pack.length, denseCount, armor, scan: overrideScan });
  }
  if (now - Number(state?._split5CampContactAt || 0) < CONTACT_RETRY_MS) return inactive({ active: false, reason: "camp-contact-cooldown", packCount: pack.length, denseCount, armor });
  const inCloseRange = v2InCloseRange(me, sc);
  const needsScan = !existing || existing.phase === BLAZE_V2_PHASE.SCAN || existing.phase === BLAZE_V2_PHASE.ROTATE_LANE;
  let scan = needsScan ? (overrideScan || scanBlazeFarmV2Lanes(bot, state, { ...ctx, spawnerPos, blazes: pack, now }, deps)) : overrideScan;
  if (override.active) scan = localOverrideScan(scan);
  const normalSafe = hp >= 18 && food >= 16 && !feetFire && !burning && !freshHurt(bot, now);
  if (!existing && inLocalAccess && !inCloseRange && !(scan?.lanes || []).some((lane) => lane?.local === true)) {
    return inactive({ active: false, reason: "no-viable-lane", packCount: pack.length, denseCount, armor, scan });
  }
  if (!scan?.lanes?.length && !inCloseRange && !existing) return inactive({ active: false, reason: "no-viable-lane", packCount: pack.length, denseCount, armor, scan });
  if (!existing && !scan?.lanes?.length) {
    let streak = state?._blazeV2NoLaneStreak && typeof state._blazeV2NoLaneStreak === "object" ? state._blazeV2NoLaneStreak : null;
    if (!streak || streak.spawnerKey !== key) streak = { count: 0, since: now, spawnerKey: key };
    streak.count = Number(streak.count || 0) + 1;
    if (!Number.isFinite(streak.since) || streak.since <= 0) streak.since = now;
    if (state && typeof state === "object") state._blazeV2NoLaneStreak = streak;
    const denseSafe = denseCount >= 4 && armor <= 0 && shield && hardSafe;
    const sustained = streak.count >= 4 || now - Number(streak.since || now) >= 8000;
    const handoff = now - Number(state?._blazeV2NoLaneHandoffAt || 0) < 1500;
    if (!(denseSafe && (sustained || handoff))) return inactive({ active: false, reason: "no-viable-lane", packCount: pack.length, denseCount, armor, scan });
    if (state && typeof state === "object") delete state._blazeV2NoLaneStreak;
  } else if (scan?.lanes?.length && state && typeof state === "object") {
    delete state._blazeV2NoLaneStreak;
  }
  if (!normalSafe) return inactive({ active: false, reason: "unsafe", packCount: pack.length, denseCount, armor });
  return { active: true, reason: scan?.lanes?.length ? "dense-pack" : "dense-pack-zero-lane-escalation", pack, packCount: pack.length, denseCount, armor, scan, spawnerKey: key };
}

function ensureV2State(state, spawnerPos, now) {
  const key = cellKey(spawnerPos);
  let v2 = state?._blazeFarmV2;
  if (!v2 || typeof v2 !== "object" || v2.spawnerKey !== key || (finite(v2.lastStepAt) && now - Number(v2.lastStepAt) > PAUSE_RESET_MS)) {
    v2 = {
      phase: BLAZE_V2_PHASE.SCAN,
      spawnerKey: key,
      lane: null,
      laneBlacklist: Object.create(null),
      phaseAt: now,
      laneStartedAt: 0,
      sessionStartedAt: now,
      lastProgressAt: now,
      hitsInLane: 0,
      lanesTried: 0,
      lastDiagAt: 0,
      lastStepAt: now,
    };
    if (state && typeof state === "object") state._blazeFarmV2 = v2;
  }
  pruneBlacklist(v2, now);
  v2.lastStepAt = now;
  return v2;
}

function rememberV2WorkPos(state, ctx, v2) {
  const lane = v2?.lane;
  if (!state || typeof state !== "object" || !ctx?.spawnerPos || !lane?.coverCell) return;
  const key = cellKey(ctx.spawnerPos);
  if (!state._blazeV2WorkPos || typeof state._blazeV2WorkPos !== "object") state._blazeV2WorkPos = Object.create(null);
  state._blazeV2WorkPos[key] = {
    coverCell: cellOfPos(lane.coverCell),
    peekCell: lane.peekCell ? cellOfPos(lane.peekCell) : null,
    retreatCell: lane.retreatCell ? cellOfPos(lane.retreatCell) : null,
    peekPath: cloneCellPath(lane.peekPath),
    targetId: lane.edgeTargetId ?? null,
    lastVerifiedAt: Date.now(),
  };
}

function v2Log(ctx, v2, oldPhase, newPhase, metrics = {}, reason = "") {
  const now = Date.now();
  if (oldPhase === newPhase && now - Number(v2.lastDiagAt || 0) < 2000) return;
  v2.lastDiagAt = now;
  const lane = v2?.lane?.coverCell ? fmtCell(v2.lane.coverCell) : "none";
  const metricM = (v) => (v == null ? NaN : Number(v));
  const rodPair = metrics.botPackD != null || metrics.rodPackD != null ? ` botPackD=${fmtM(metricM(metrics.botPackD))}m rodPackD=${fmtM(metricM(metrics.rodPackD))}m` : "";
  ctx?.log?.(`[blaze-v2] ${oldPhase || "?"}->${newPhase || "?"} pack=${metrics.packCount ?? "?"} los=${metrics.los ?? "?"} nearest=${fmtM(metrics.nearest)}m lane=${lane} tried=${v2.lanesTried || 0}${rodPair} reason=${reason || metrics.reason || "phase"}`);
}

function logScanTelemetry(ctx, v2, scan, tag) {
  const now = Date.now();
  if (v2 && now - Number(v2.lastRejectLogAt || 0) < 2000) return;
  if (v2) v2.lastRejectLogAt = now;
  ctx?.log?.(scanTelemetryLine(scan, tag));
}

function transition(v2, phase, ctx, metrics = {}, reason = "") {
  const old = v2.phase;
  if (old === phase) return;
  v2.phase = phase;
  v2.phaseAt = Date.now();
  v2Log(ctx, v2, old, phase, metrics, reason);
}

function result(message) {
  return { ok: true, phase: "blaze", message, milestone: "BLAZE_FIGHT" };
}

function applyRetreatNext(state, v2, ctx, activation, now = Date.now()) {
  const next = v2?.retreatNext;
  if (!next) return null;
  const reason = v2.retreatNextReason || "local-strict-reject";
  const key = v2.retreatNextKey || cellKey(ctx?.spawnerPos);
  delete v2.retreatNext;
  delete v2.retreatNextReason;
  delete v2.retreatNextKey;
  blacklistLane(v2, now);
  if (next === "backoff") {
    if (state && typeof state === "object") {
      delete state._blazeFarmV2;
      state._blazeV2Backoff = { key, at: now, until: now + LOCAL_STRICT_BACKOFF_MS, reason };
    }
    return { out: null };
  }
  transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation?.packCount, nearest: activation?.nearest, los: "?" }, reason);
  return { out: result(`blaze v2 rotate lane reason=${reason}`) };
}

function synthLaneNode(lane) {
  if (!lane?.coverCell) return null;
  return {
    kind: lane.nodeKind || "outer",
    coverCell: lane.coverCell,
    peekCell: lane.peekCell || null,
    retreatCell: lane.retreatCell || null,
    edgeTargetId: lane.edgeTargetId ?? null,
    edgePos: lane.edgePos || null,
    natural: lane.natural === true,
    screenLane: lane.screenLane === true,
    screenCells: Array.isArray(lane.screenCells) ? lane.screenCells : null,
    postScreenOpen: lane.postScreenOpen ?? null,
    losCount: lane.losCount ?? 0,
    actionablePeek: lane.actionablePeek === true,
    nearest: lane.nearest ?? Infinity,
    screenBuilt: lane.screenBuilt === true,
  };
}

function laneNodeList(lane) {
  if (Array.isArray(lane?.nodes) && lane.nodes.some((node) => node?.coverCell)) return lane.nodes.filter((node) => node?.coverCell);
  const synth = synthLaneNode(lane);
  return synth ? [synth] : [];
}

function currentLaneNode(lane) {
  const nodes = laneNodeList(lane);
  if (!nodes.length) return null;
  const idx = Math.max(0, Math.min(nodes.length - 1, Number(lane?.nodeIndex || 0)));
  return nodes[idx] || null;
}

function resetLaneNodeTrack(lane) {
  if (!lane) return;
  lane.nodeTrackKey = null;
  lane.nodeStartedAt = 0;
  lane.nodeStartDist = NaN;
  lane.nodeBestDist = NaN;
  lane.nodeNoProgressN = 0;
  lane.nodeProgressN = 0;
  lane.nodeLastProgressAt = 0;
}

function applyLaneNode(lane, index = 0) {
  const nodes = laneNodeList(lane);
  if (!nodes.length) return null;
  const idx = Math.max(0, Math.min(nodes.length - 1, Number(index) || 0));
  const node = nodes[idx];
  lane.nodeIndex = idx;
  lane.nodeKind = node.kind || (idx > 0 ? "strike" : "outer");
  lane.coverCell = { x: Math.floor(node.coverCell.x), y: Math.floor(node.coverCell.y), z: Math.floor(node.coverCell.z) };
  lane.peekCell = node.peekCell ? { x: Math.floor(node.peekCell.x), y: Math.floor(node.peekCell.y), z: Math.floor(node.peekCell.z) } : null;
  if (Array.isArray(node.peekPath)) lane.peekPath = cloneCellPath(node.peekPath);
  lane.retreatCell = node.retreatCell ? { x: Math.floor(node.retreatCell.x), y: Math.floor(node.retreatCell.y), z: Math.floor(node.retreatCell.z) } : null;
  lane.edgeTargetId = node.edgeTargetId ?? null;
  lane.edgePos = node.edgePos ? { x: node.edgePos.x, y: node.edgePos.y, z: node.edgePos.z } : null;
  lane.natural = node.natural === true;
  lane.screenLane = node.screenLane === true;
  lane.screenCells = Array.isArray(node.screenCells) ? node.screenCells : null;
  lane.postScreenOpen = node.postScreenOpen ?? null;
  lane.losCount = node.losCount ?? 0;
  lane.actionablePeek = node.actionablePeek === true;
  lane.nearest = node.nearest ?? lane.nearest;
  lane.screenBuilt = node.screenBuilt === true;
  resetLaneNodeTrack(lane);
  return node;
}

function markLaneScreenBuilt(lane) {
  if (!lane) return;
  lane.screenBuilt = true;
  const node = currentLaneNode(lane);
  if (node) node.screenBuilt = true;
}

function prepareTrackKey(lane, node) {
  return `${lane?.key || "lane"}:${Number(lane?.nodeIndex || 0)}:${fmtCell(node?.coverCell)}`;
}

function ensurePrepareTrack(lane, node, me, now) {
  const key = prepareTrackKey(lane, node);
  const d = me && node?.coverCell ? dist3(me, center(node.coverCell)) : Infinity;
  if (lane.nodeTrackKey !== key || !Number.isFinite(Number(lane.nodeBestDist))) {
    lane.nodeTrackKey = key;
    lane.nodeStartedAt = now;
    lane.nodeStartDist = d;
    lane.nodeBestDist = d;
    lane.nodeNoProgressN = 0;
    lane.nodeProgressN = 0;
  }
  return lane;
}

function prepareTimeoutMs(lane) {
  const startDist = Number.isFinite(Number(lane?.nodeStartDist)) ? Number(lane.nodeStartDist) : 2;
  const base = Math.min(24000, Math.max(11000, 9000 + Math.round(startDist * 1000)));
  return base + Math.min(8000, Number(lane?.nodeProgressN || 0) * 1200);
}

function notePrepareProgress(lane, node, me, now, screenProgress = false) {
  ensurePrepareTrack(lane, node, me, now);
  const d = me && node?.coverCell ? dist3(me, center(node.coverCell)) : Infinity;
  let progress = screenProgress === true;
  if (Number.isFinite(d) && Number.isFinite(Number(lane.nodeBestDist)) && d <= Number(lane.nodeBestDist) - 0.35) progress = true;
  if (progress) {
    if (Number.isFinite(d)) lane.nodeBestDist = Math.min(Number(lane.nodeBestDist), d);
    lane.nodeNoProgressN = 0;
    lane.nodeProgressN = Number(lane.nodeProgressN || 0) + 1;
    lane.nodeLastProgressAt = now;
  } else {
    lane.nodeNoProgressN = Number(lane.nodeNoProgressN || 0) + 1;
  }
  return { progress, dist: d, noProgressN: Number(lane.nodeNoProgressN || 0) };
}

function laneNodeIsStrike(lane, node) {
  return node?.kind === "strike" || lane?.nodeKind === "strike";
}

function strikeNodeArrived(me, node) {
  if (!me || !node?.coverCell) return false;
  const c = center(node.coverCell);
  if (![me.x, me.y, me.z, c.x, c.y, c.z].every(finite)) return false;
  if (Math.abs(Number(me.y) - Number(c.y)) > 0.5) return false;
  if (Math.floor(me.x) === Math.floor(node.coverCell.x) && Math.floor(me.z) === Math.floor(node.coverCell.z)) return true;
  return distH(me, c) <= 0.75;
}

function strikeEntryGate(bot, state, lane, node, pack, deps = {}, now = Date.now()) {
  const hp = Number(bot?.health ?? 20);
  const shield = typeof deps.hasShield === "function" ? deps.hasShield(bot) : false;
  const feetFire = typeof deps.feetFire === "function" ? deps.feetFire(bot) : false;
  const burning = typeof deps.botBurning === "function" ? deps.botBurning(bot) : false;
  if (!(hp >= 18) || !shield || feetFire || burning || freshHurt(bot, now)) return { ok: false, reason: "unsafe", postOpen: null };
  if (!node?.coverCell) return { ok: false, reason: "no-node", postOpen: null };
  const p = center(node.coverCell);
  const nearest = nearestD(p, pack);
  if (!(nearest >= 2.75)) return { ok: false, reason: "too-close", postOpen: null, nearest };
  const screenCells = Array.isArray(node.screenCells) && node.screenCells.length ? node.screenCells : (Array.isArray(lane?.screenCells) ? lane.screenCells : null);
  const hasScreenCells = Array.isArray(screenCells) && screenCells.length > 0;
  const missingScreen = hasScreenCells && screenCells.some((cell) => !screenCellSolid(bot, cell, deps));
  const direct = sightCounts(bot, p, pack, deps, false).open;
  if (missingScreen) return { ok: false, reason: "screen-required", screenRequired: true, postOpen: direct, nearest, missingScreen: true };
  if (!(direct <= 1)) return { ok: false, reason: "exposed", postOpen: direct, nearest };
  return { ok: true, reason: "ok", postOpen: direct, nearest };
}

function selectLane(v2, lane, now) {
  v2.lane = { ...lane, failN: 0, selectedAt: now };
  applyLaneNode(v2.lane, 0);
  v2.laneStartedAt = now;
  v2.hitsInLane = 0;
  v2.lanesTried = Number(v2.lanesTried || 0) + 1;
  v2.probeN = 0;
  v2.noLaneSince = 0;
  v2.baitNoContactSince = 0;
  v2.localStrictRejectN = 0;
}

function blacklistLane(v2, now) {
  const lane = v2?.lane;
  if (!lane) return;
  const key = lane.key || `${sectorKey(lane.angle || 0)}:${Math.floor(lane.coverCell?.y ?? 0)}`;
  if (!v2.laneBlacklist || typeof v2.laneBlacklist !== "object") v2.laneBlacklist = Object.create(null);
  v2.laneBlacklist[key] = { until: now + LANE_TTL_MS, angle: Number(lane.angle || 0), at: now };
  v2.lastFailedAngle = Number(lane.angle || 0);
  v2.lane = null;
}

function laneThreatPos(lane, pack) {
  if (lane?.edgePos) return lane.edgePos;
  const c = centroid(pack);
  return c || null;
}

function resolveEdgeTarget(bot, lane, pack) {
  const list = (pack || []).filter(validBlaze);
  if (!list.length) return null;
  if (lane?.edgeTargetId != null) {
    const hit = list.find((b) => b.id === lane.edgeTargetId);
    if (hit) return hit;
  }
  if (lane?.edgePos) {
    let best = null;
    let bestD = Infinity;
    for (const blaze of list) {
      const d = dist3(blaze.position, lane.edgePos);
      if (d < bestD) {
        bestD = d;
        best = blaze;
      }
    }
    if (best && bestD <= 3.5) return best;
  }
  return list[0] || null;
}

function contactTarget(bot, state, pack, deps = {}, opts = {}) {
  const me = pos(opts?.fromPos) || bot?.entity?.position;
  if (!me) return null;
  const maxCenterD = Number.isFinite(Number(opts?.maxCenterD)) ? Number(opts.maxCenterD) : 4.0;
  const list = [];
  for (const blaze of pack || []) {
    if (!validBlaze(blaze)) continue;
    const centerD = dist3(me, blaze.position);
    if (!(centerD <= maxCenterD)) continue;
    const hitbox = typeof deps.hitboxDistance === "function" && !opts?.fromPos ? deps.hitboxDistance(bot, blaze) : centerD - 0.35;
    if (!(hitbox <= 3.4)) continue;
    const st = losStatus(bot, me, blaze.position, deps);
    const partial = !!st.partial || (typeof deps.partialLosPokeOk === "function" && deps.partialLosPokeOk(bot, state, blaze));
    if (!st.open && !partial) continue;
    list.push({ blaze, centerD, hitbox, partial: !!partial && !st.open });
  }
  list.sort((a, b) => a.hitbox - b.hitbox || a.centerD - b.centerD);
  return list[0]?.blaze || null;
}

function pressureNow(bot, state, pack, deps = {}) {
  const me = bot?.entity?.position;
  if (!me) return { pressure: true, reason: "no-position", los: 0 };
  const los = sightCounts(bot, me, pack, deps, false).open;
  const hp = Number(bot?.health ?? 20);
  if (hp < 18) return { pressure: true, reason: "hp", los };
  if (freshHurt(bot)) return { pressure: true, reason: "fresh-hurt", los };
  if (typeof deps.feetFire === "function" && deps.feetFire(bot)) return { pressure: true, reason: "fire", los };
  if (typeof deps.botBurning === "function" && deps.botBurning(bot)) return { pressure: true, reason: "burning", los };
  if (los >= 2) return { pressure: true, reason: "crossfire", los };
  return { pressure: false, reason: "ok", los };
}

function protectiveSolidBlock(deps, block) {
  return !!(block && !blockIsAir(deps, block) && block.boundingBox === "block");
}

function protectiveCeilingOpen(bot, x, y, z, deps = {}) {
  if (typeof deps?.blockAt !== "function") return true;
  if (![x, y, z].every(finite)) return false;
  try {
    return !protectiveSolidBlock(deps, deps.blockAt(bot, x, y, z));
  } catch {
    return false;
  }
}

function protectiveEdgeClear(bot, a, b, deps = {}) {
  if (!a || !b) return false;
  const ax = Math.floor(a.x);
  const ay = Math.floor(a.y);
  const az = Math.floor(a.z);
  const bx = Math.floor(b.x);
  const by = Math.floor(b.y);
  const bz = Math.floor(b.z);
  if (![ax, ay, az, bx, by, bz].every(finite)) return false;
  if (Math.abs(bx - ax) + Math.abs(bz - az) !== 1 || Math.abs(by - ay) > 1) return false;
  if (by === ay + 1 && !protectiveCeilingOpen(bot, ax, ay + 2, az, deps)) return false;
  if (by === ay - 1 && !protectiveCeilingOpen(bot, bx, by + 2, bz, deps)) return false;
  return true;
}

export function findProtectivePath(bot, fromCell, toCell, pack = null, deps = {}, opts = {}) {
  if (!fromCell || !toCell) return null;
  const fx = Math.floor(fromCell.x);
  const fy = Math.floor(fromCell.y);
  const fz = Math.floor(fromCell.z);
  const tx = Math.floor(toCell.x);
  const ty = Math.floor(toCell.y);
  const tz = Math.floor(toCell.z);
  if (![fx, fy, fz, tx, ty, tz].every(finite) || Math.abs(ty - fy) > 1) return null;
  const local = opts?.local === true;
  const hasPack = Array.isArray(pack);
  const screenCells = Array.isArray(opts?.screenCells) ? opts.screenCells : null;
  const pathCellOk = (x, y, z, intermediate = false) => {
    if (!cellStandable(bot, x, y, z, deps) || ((hasPack || local) && !v2CellDropSafe(bot, x, y, z, deps))) return false;
    if (!pack?.length) return true;
    const p = { x: x + 0.5, y, z: z + 0.5 };
    if (!(nearestD(p, pack) >= 2.75)) return false;
    const sight = screenCells ? sightCountsWithScreen(bot, p, pack, deps, false, screenCells) : sightCounts(bot, p, pack, deps, false);
    return sight.open <= (local && intermediate ? 1 : 2);
  };
  if (!pathCellOk(fx, fy, fz) || !pathCellOk(tx, ty, tz)) return null;
  const startKey = `${fx},${fy},${fz}`;
  const targetKey = `${tx},${ty},${tz}`;
  if (startKey === targetKey) return [{ x: fx, y: fy, z: fz }];
  const manhattan = Math.abs(tx - fx) + Math.abs(tz - fz);
  if (manhattan <= 0) return null;
  const maxSteps = Math.min(hasPack || local ? 6 : 4, manhattan + 1);
  const minY = Math.min(fy, ty) - 1;
  const maxY = Math.max(fy, ty) + 1;
  const start = { x: fx, y: fy, z: fz, n: 0 };
  const queue = [start];
  const parents = new Map([[startKey, null]]);
  const nodes = new Map([[startKey, start]]);
  let foundKey = null;
  while (queue.length && !foundKey) {
    const cur = queue.shift();
    if (cur.n >= maxSteps) continue;
    const curKey = `${cur.x},${cur.y},${cur.z}`;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, -1, 1]) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        const nz = cur.z + dz;
        if (ny < minY || ny > maxY) continue;
        if (Math.abs(nx - fx) + Math.abs(nz - fz) > manhattan + 1) continue;
        const key = `${nx},${ny},${nz}`;
        if (parents.has(key)) continue;
        const next = { x: nx, y: ny, z: nz, n: cur.n + 1 };
        if (!protectiveEdgeClear(bot, cur, next, deps) || !pathCellOk(nx, ny, nz, key !== targetKey)) continue;
        parents.set(key, curKey);
        nodes.set(key, next);
        if (key === targetKey) {
          foundKey = key;
          break;
        }
        queue.push(next);
      }
      if (foundKey) break;
    }
  }
  if (!foundKey) return null;
  const out = [];
  for (let key = foundKey; key; key = parents.get(key)) {
    const node = nodes.get(key);
    if (!node) return null;
    out.unshift({ x: node.x, y: node.y, z: node.z });
  }
  return out.length ? out : null;
}

function protectivePathExists(bot, fromCell, toCell, packOrDeps = {}, maybeDeps = {}, opts = {}) {
  const hasPack = Array.isArray(packOrDeps);
  const pack = hasPack ? packOrDeps : null;
  const deps = hasPack ? (maybeDeps || {}) : (packOrDeps || {});
  return !!findProtectivePath(bot, fromCell, toCell, pack, deps, opts);
}

function strikeHitActionable(bot, state, hit) {
  if (!hit?.blaze?.position || !(Number(hit.d) <= 9.5)) return false;
  const st = hit.status || {};
  if (st.open) return true;
  if (!st.partial) return false;
  const name = String(st.block?.name || "");
  if (/^(nether_bricks|red_nether_bricks)$/.test(name)) {
    const bp = st.block?.position;
    if (!bp || !ownWallCell(state, bp.x, bp.y, bp.z)) return false;
  }
  return true;
}

function peekActionable(bot, state, cover, peekCell, pack, deps = {}, screenCells = null) {
  if (!cover || !peekCell || !protectivePathExists(bot, cover, peekCell, deps)) return false;
  const p = center(peekCell);
  if (!(nearestD(p, pack) >= 2.75)) return false;
  const sight = sightCountsWithScreen(bot, p, pack, deps, true, screenCells);
  if (sight.open > 2 || !sight.visible.length) return false;
  return sight.visible.some((hit) => strikeHitActionable(bot, state, hit));
}

function peekReturnReady(bot, lane, deps = {}) {
  if (!lane?.coverCell || !lane?.peekCell) return false;
  return protectivePathExists(bot, lane.coverCell, lane.peekCell, deps) && protectivePathExists(bot, lane.peekCell, lane.coverCell, deps);
}

function v2CellDropSafe(bot, x, y, z, deps = {}) {
  if (typeof deps.dropSafe === "function") return !!deps.dropSafe(bot, x, y, z);
  if (typeof deps.blockAt !== "function") return true;
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      let open = 0;
      for (let dy = 1; dy <= 4; dy++) {
        const b = deps.blockAt(bot, x + ox, y - dy, z + oz);
        if (blockHot(deps, b)) return false;
        if (b && !blockIsAir(deps, b) && b.boundingBox === "block") break;
        open += 1;
        if (open > 2) return false;
      }
    }
  }
  return true;
}


const NOTCH_VETO_TTL_MS = 150000;
const NOTCH_DIG_WHITELIST = new Set([
  "nether_bricks",
  "red_nether_bricks",
  "cracked_nether_bricks",
  "chiseled_nether_bricks",
  "netherrack",
  "blackstone",
  "basalt",
  "polished_basalt",
  "soul_sand",
  "soul_soil",
  "cobblestone",
  "cobbled_deepslate",
  "dirt",
]);

function notchVetoBox(state, create = false) {
  if (!state || typeof state !== "object") return null;
  if (!state._blazeV2NotchVeto || typeof state._blazeV2NotchVeto !== "object") {
    if (!create) return null;
    state._blazeV2NotchVeto = Object.create(null);
  }
  return state._blazeV2NotchVeto;
}

function notchSpawnerKey(spawnerPos) {
  return spawnerPos && [spawnerPos.x, spawnerPos.y, spawnerPos.z].every(finite) ? cellKey(spawnerPos) : "unknown";
}

function notchCellFinite(cell) {
  return !!(cell && [cell.x, cell.y, cell.z].every(finite));
}

function notchCoverVetoKey(spawnerPos, coverCell, notchCol) {
  if (!notchCellFinite(coverCell) || !notchCellFinite(notchCol)) return null;
  return `${notchSpawnerKey(spawnerPos)}|${cellKey(coverCell)}|${cellKey(notchCol)}`;
}

function notchColumnVetoKey(spawnerPos, notchCol) {
  if (!notchCellFinite(notchCol)) return null;
  return `${notchSpawnerKey(spawnerPos)}|col:${cellKey(notchCol)}`;
}

function notchBlockVetoKey(spawnerPos, blockPos) {
  if (!notchCellFinite(blockPos)) return null;
  return `${notchSpawnerKey(spawnerPos)}|blk:${cellKey(blockPos)}`;
}

function notchVetoKeys(spawnerPos, coverCell, notchCol, blockCells = []) {
  const out = [];
  for (const key of [
    notchCoverVetoKey(spawnerPos, coverCell, notchCol),
    notchColumnVetoKey(spawnerPos, notchCol),
    ...(Array.isArray(blockCells) ? blockCells.map((cell) => notchBlockVetoKey(spawnerPos, cell)) : []),
  ]) {
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

function pruneNotchVetoes(state, now = Date.now()) {
  const box = notchVetoBox(state, false);
  if (!box) return;
  for (const [key, rec] of Object.entries(box)) {
    if (!(Number(rec?.until || 0) > now)) delete box[key];
  }
}

function notchVetoed(state, spawnerPos, coverCell, notchCol, now = Date.now(), blockCells = []) {
  pruneNotchVetoes(state, now);
  const box = notchVetoBox(state, false);
  if (!box) return false;
  return notchVetoKeys(spawnerPos, coverCell, notchCol, blockCells).some((key) => !!box[key]);
}

function notchBlockScopedVeto(reason) {
  return /^(dig-failed|los-closed|verify-null|lava-neighbor|cover-exposed|whitelist)$/.test(String(reason || ""));
}

function noteNotchVeto(state, spawnerPos, coverCell, notchCol, reason = "refused", now = Date.now(), blockPos = null) {
  const why = String(reason || "refused");
  const keys = [];
  const pushKey = (key) => {
    if (key && !keys.includes(key)) keys.push(key);
  };
  if (notchBlockScopedVeto(why)) {
    if (why === "los-closed") {
      pushKey(notchColumnVetoKey(spawnerPos, notchCol));
      const cells = Array.isArray(blockPos) ? blockPos : blockPos ? [blockPos] : [];
      for (const cell of cells) pushKey(notchBlockVetoKey(spawnerPos, cell));
    } else if (blockPos && why !== "cover-exposed") {
      pushKey(notchBlockVetoKey(spawnerPos, blockPos));
    } else {
      pushKey(notchColumnVetoKey(spawnerPos, notchCol));
    }
  } else {
    pushKey(notchCoverVetoKey(spawnerPos, coverCell, notchCol));
  }
  const box = notchVetoBox(state, true);
  if (!keys.length || !box) return null;
  let first = null;
  for (const key of keys) {
    box[key] = { reason: why.slice(0, 48), at: now, until: now + NOTCH_VETO_TTL_MS };
    if (!first) first = box[key];
  }
  return first;
}

function notchBlockAt(bot, deps, x, y, z) {
  if (typeof deps?.blockAt !== "function" || ![x, y, z].every(finite)) return null;
  try {
    return deps.blockAt(bot, Math.floor(x), Math.floor(y), Math.floor(z));
  } catch {
    return null;
  }
}

function notchBlockSolid(block, deps = {}) {
  return !!(block && !blockIsAir(deps, block) && block.boundingBox === "block");
}

function notchWhitelistBlock(bot, deps, x, y, z) {
  const block = notchBlockAt(bot, deps, x, y, z);
  return notchBlockSolid(block, deps) && NOTCH_DIG_WHITELIST.has(String(block?.name || ""));
}

function notchHotExposed(block) {
  return /^(lava|flowing_lava|fire|soul_fire)$/.test(String(block?.name || ""));
}

function notchDrySolidFloor(bot, deps, x, y, z) {
  const floor = notchBlockAt(bot, deps, x, y - 1, z);
  return notchBlockSolid(floor, deps) && !blockHot(deps, floor);
}

function notchDigSidesClear(bot, deps, blocks) {
  for (const cell of blocks || []) {
    if (!cell || ![cell.x, cell.y, cell.z].every(finite)) return false;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const near = notchBlockAt(bot, deps, cell.x + dx, cell.y + dy, cell.z + dz);
      if (!near || notchHotExposed(near)) return false;
    }
  }
  return true;
}

function notchOmitKey(x, y, z) {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

function notchLosStatusSim(bot, from, to, deps, omit) {
  if (!from || !to || typeof deps?.blockAt !== "function") return { open: false, partial: false, block: null };
  const a = { x: Number(from.x), y: Number(from.y) + 1.6, z: Number(from.z) };
  const b = { x: Number(to.x), y: Number(to.y) + 1.2, z: Number(to.z) };
  const len = dist3(a, b);
  if (!Number.isFinite(len)) return { open: false, partial: false, block: null };
  const steps = Math.max(1, Math.ceil(len * 2));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = Math.floor(a.x + (b.x - a.x) * t);
    const y = Math.floor(a.y + (b.y - a.y) * t);
    const z = Math.floor(a.z + (b.z - a.z) * t);
    if (omit?.has?.(notchOmitKey(x, y, z))) continue;
    const hit = notchBlockAt(bot, deps, x, y, z);
    if (notchBlockSolid(hit, deps)) return { open: false, partial: false, block: hit };
  }
  return { open: true, partial: false, block: null };
}

function notchSightSim(bot, from, pack, deps, omit) {
  const visible = [];
  let open = 0;
  for (const blaze of pack || []) {
    if (!validBlaze(blaze)) continue;
    const status = notchLosStatusSim(bot, from, blaze.position, deps, omit);
    if (status.open) {
      open += 1;
      visible.push({ blaze, status, d: dist3(from, blaze.position) });
    }
  }
  return { open, visible };
}

function notchPlanBaseSafe(bot, deps, peekCell) {
  if (!peekCell || !notchDrySolidFloor(bot, deps, peekCell.x, peekCell.y, peekCell.z)) return false;
  const meCell = cellOfPos(bot?.entity?.position);
  return !!(meCell && notchDrySolidFloor(bot, deps, meCell.x, meCell.y, meCell.z));
}

export function findLocalPeekNotchPlan(bot, state, ctx = {}, packInput = null, deps = {}, scan = null) {
  const me = pos(bot?.entity?.position);
  const spawnerPos = pos(ctx?.spawnerPos);
  const sc = spawnerCenter(spawnerPos);
  const now = Number(ctx?.now || Date.now());
  const stageDiag = { hdDy: 0, npVis: 0, cover: 0, retreat: 0, path: 0, whitelist: 0, simCover: 0, simPeek: 0, veto: 0, exec: 0 };
  if (state && typeof state === "object") state._blazeV2NotchScanDiag = stageDiag;
  if (!me || !spawnerPos || !sc || !scan || typeof scan !== "object") return null;
  if ((scan.lanes || []).length || !(Number(scan?.rejected?.npVis || 0) > 0)) {
    stageDiag.npVis += 1;
    return null;
  }
  const hd = distH(me, sc);
  const dy = Number(me.y) - Number(sc.y);
  if (!(hd <= LOCAL_SCAN_HD && dy >= -3 && dy <= 1)) {
    stageDiag.hdDy += 1;
    return null;
  }
  const pack = Array.isArray(packInput) ? packInput.filter(validBlaze) : (Array.isArray(ctx?.blazes) ? ctx.blazes.filter(validBlaze) : packList(bot, spawnerPos, deps));
  if (!pack.length || typeof deps?.blockAt !== "function") return null;
  if (!notchPlanBaseSafe(bot, deps, cellOfPos(me))) return null;
  const meCell = cellOfPos(me);
  const target = centroid(pack) || sc;
  const offsets = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  let best = null;
  for (const [dx, dz] of offsets) {
    for (const dyCover of [0, -1, 1]) {
      const cover = { x: meCell.x + dx, y: meCell.y + dyCover, z: meCell.z + dz };
      if (!cellStandable(bot, cover.x, cover.y, cover.z, deps) || !v2CellDropSafe(bot, cover.x, cover.y, cover.z, deps)) { stageDiag.cover += 1; continue; }
      const coverCenter = center(cover);
      if (!(nearestD(coverCenter, pack) >= 2.75)) continue;
      const direct = sightCounts(bot, coverCenter, pack, deps, false);
      if (direct.open !== 0) continue;
      const retreatCell = findRetreatCell(bot, state, cover, pack, deps, null);
      if (!retreatCell || !cellStandable(bot, retreatCell.x, retreatCell.y, retreatCell.z, deps) || !v2CellDropSafe(bot, retreatCell.x, retreatCell.y, retreatCell.z, deps)) { stageDiag.retreat += 1; continue; }
      const edgeDraft = { coverCell: cover, retreatCell, natural: true, screenCells: null };
      if (liveEdgeVeto(bot, state, spawnerPos, meCell, cover, pack, deps, now)) continue;
      const edge = firstStepFeasible(bot, meCell, cover, pack, spawnerPos, deps, edgeDraft);
      if (!edge.feasible) continue;
      for (const [px, pz] of peekCandidateOffsets(3)) {
        for (const dyPeek of [0, -1, 1]) {
          const peekCell = { x: cover.x + px, y: cover.y + dyPeek, z: cover.z + pz };
          if (!cellStandable(bot, peekCell.x, peekCell.y, peekCell.z, deps) || !v2CellDropSafe(bot, peekCell.x, peekCell.y, peekCell.z, deps)) continue;
          if (!notchDrySolidFloor(bot, deps, peekCell.x, peekCell.y, peekCell.z)) continue;
          const peekCenter = center(peekCell);
          if (!(nearestD(peekCenter, pack) >= 2.75)) continue;
          const sight = sightCounts(bot, peekCenter, pack, deps, true);
          if ((sight.visible || []).length !== 0) continue;
          const peekPath = findProtectivePath(bot, cover, peekCell, pack, deps, { local: true });
          if (!peekPath) { stageDiag.path += 1; continue; }
          const rankedDirs = dirs
            .map(([ox, oz]) => {
              const vx = Number(target.x) - (peekCell.x + 0.5);
              const vz = Number(target.z) - (peekCell.z + 0.5);
              return [ox, oz, ox * vx + oz * vz];
            })
            .filter((row) => row[2] > 0)
            .sort((a, b) => b[2] - a[2]);
          for (const [ox, oz] of rankedDirs) {
            const notchCol = { x: peekCell.x + ox, y: peekCell.y, z: peekCell.z + oz };
            const eyeBlock = { x: notchCol.x, y: peekCell.y + 1, z: notchCol.z };
            const feetBlock = { x: notchCol.x, y: peekCell.y, z: notchCol.z };
            if (notchVetoed(state, spawnerPos, cover, notchCol, now)) { stageDiag.veto += 1; continue; }
            const eyeVetoed = notchVetoed(state, spawnerPos, cover, notchCol, now, [eyeBlock]);
            if (!notchWhitelistBlock(bot, deps, eyeBlock.x, eyeBlock.y, eyeBlock.z)) { stageDiag.whitelist += 1; continue; }
            const feetNow = notchBlockAt(bot, deps, feetBlock.x, feetBlock.y, feetBlock.z);
            const eyeOmit = new Set([notchOmitKey(eyeBlock.x, eyeBlock.y, eyeBlock.z)]);
            const eyeSides = notchDigSidesClear(bot, deps, [eyeBlock]);
            const eyeLowerSolid = notchBlockSolid(feetNow, deps) && !blockHot(deps, feetNow);
            if (!eyeVetoed && eyeSides && eyeLowerSolid) {
              const simPeek = notchSightSim(bot, peekCenter, pack, deps, eyeOmit);
              const simCover = notchSightSim(bot, coverCenter, pack, deps, eyeOmit);
              if (simCover.open !== 0) stageDiag.simCover += 1;
              if (simPeek.open < 1 || simPeek.open > 2) stageDiag.simPeek += 1;
              if (simCover.open === 0 && simPeek.open >= 1 && simPeek.open <= 2) {
                const score = 12 + simPeek.open * 0.35 + Math.min(nearestD(peekCenter, pack), 7) * 0.2 - dist3(me, peekCenter) * 0.05 - Math.abs(dyPeek) * 0.2;
                if (!best || score > best.score) {
                  best = { coverCell: cover, peekCell, peekPath, retreatCell, notchCol, blocks: [{ ...eyeBlock, kind: "eye" }], score, simOpen: simPeek.open, edgeStepCell: edge.step || null, edgeTarget: simPeek.visible[0]?.blaze || null };
                }
              }
              if ((simPeek.visible || []).length > 0) continue;
            }
            if (eyeVetoed) continue;
            if (!notchWhitelistBlock(bot, deps, feetBlock.x, feetBlock.y, feetBlock.z)) continue;
            if (!notchDrySolidFloor(bot, deps, feetBlock.x, feetBlock.y, feetBlock.z)) continue;
            const both = [eyeBlock, feetBlock];
            if (notchVetoed(state, spawnerPos, cover, notchCol, now, both)) continue;
            if (!notchDigSidesClear(bot, deps, both)) continue;
            const omit = new Set(both.map((cell) => notchOmitKey(cell.x, cell.y, cell.z)));
            const simPeek2 = notchSightSim(bot, peekCenter, pack, deps, omit);
            const simCover2 = notchSightSim(bot, coverCenter, pack, deps, omit);
            if (simCover2.open !== 0) stageDiag.simCover += 1;
            if (simPeek2.open < 1 || simPeek2.open > 2) stageDiag.simPeek += 1;
            if (!(simCover2.open === 0 && simPeek2.open >= 1 && simPeek2.open <= 2)) continue;
            const score2 = 7 + simPeek2.open * 0.35 + Math.min(nearestD(peekCenter, pack), 7) * 0.2 - dist3(me, peekCenter) * 0.05 - Math.abs(dyPeek) * 0.2;
            if (!best || score2 > best.score) {
              best = { coverCell: cover, peekCell, peekPath, retreatCell, notchCol, blocks: [{ ...eyeBlock, kind: "eye" }, { ...feetBlock, kind: "feet" }], score: score2, simOpen: simPeek2.open, edgeStepCell: edge.step || null, edgeTarget: simPeek2.visible[0]?.blaze || null };
            }
          }
        }
      }
    }
  }
  if (!best) stageDiag.exec += 1;
  else stageDiag.exec = 0;
  return best;
}

function notchHasShield(bot, deps = {}) {
  if (typeof deps?.hasShield === "function") {
    try {
      if (deps.hasShield(bot)) return true;
    } catch {}
  }
  const items = bot?.inventory?.items?.() || [];
  return bot?.inventory?.slots?.[45]?.name === "shield" || items.some((i) => i?.name === "shield");
}

function notchNonBlazeMeleeNear(bot, maxDistance = 4.5) {
  const me = bot?.entity?.position;
  if (!me) return null;
  let best = null;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const name = String(e?.name || "").toLowerCase().replaceAll(" ", "_");
    if (!/^(piglin|piglin_brute|wither_skeleton|hoglin|zoglin|magma_cube|enderman)$/.test(name)) continue;
    const d = e.position.distanceTo(me);
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > maxDistance || dy > 2.4) continue;
    if (!best || d < best.d) best = { e, d, name };
  }
  return best;
}

async function notchPreconditions(bot, pack, deps, plan) {
  const hp = Number(bot?.health ?? 20);
  const food = Number(bot?.food ?? 20);
  if (!(hp >= 18)) return { ok: false, reason: "hp" };
  if (!(food >= 16)) return { ok: false, reason: "food" };
  if (!notchHasShield(bot, deps)) return { ok: false, reason: "no-shield" };
  if (typeof deps?.feetFire === "function" && deps.feetFire(bot)) return { ok: false, reason: "feet-fire" };
  if (typeof deps?.botBurning === "function" && deps.botBurning(bot)) return { ok: false, reason: "burning" };
  if (freshHurt(bot)) return { ok: false, reason: "fresh-hurt" };
  if (notchNonBlazeMeleeNear(bot, 4.5)) return { ok: false, reason: "melee" };
  const me = bot?.entity?.position;
  if (!me || !(nearestD(me, pack) >= 2.75)) return { ok: false, reason: "pack-close" };
  if (typeof deps?.digSolid !== "function") return { ok: false, reason: "no-digSolid" };
  const active = bot?._shieldUseActive === true && bot?.usingHeldItem !== false;
  if (!active && typeof deps?.aimShield === "function") {
    const threat = plan?.edgeTarget?.position || centroid(pack) || null;
    if (threat) await deps.aimShield(bot, threat, { force: true }).catch(() => false);
  }
  if (!(bot?._shieldUseActive === true && bot?.usingHeldItem !== false)) return { ok: false, reason: "shield-down" };
  return { ok: true, reason: "ok" };
}

async function notchMoveToCell(bot, state, lane, targetCell, pack, ctx, deps) {
  for (let n = 0; n < 5; n++) {
    const meCell = cellOfPos(bot?.entity?.position);
    if (sameMoveCell(meCell, targetCell)) return { ok: true };
    const micro = await microToCover(bot, state, lane, targetCell, pack, ctx, deps, "notch", { protective: true, purpose: "v2-notch", sidePeek: true });
    if (!micro?.moved) return { ok: false, reason: micro?.reason || "move-refused" };
  }
  return { ok: sameMoveCell(cellOfPos(bot?.entity?.position), targetCell), reason: "move-incomplete" };
}

async function digNotchBlock(bot, ctx, deps, cell, deadline) {
  if (!cell || typeof deps?.digSolid !== "function") return false;
  const x = Math.floor(cell.x);
  const y = Math.floor(cell.y);
  const z = Math.floor(cell.z);
  try {
    return !!(await deps.digSolid(bot, ctx?.mcData, x, y, z, deadline, true, { noVacuum: true }));
  } catch {
    return false;
  }
}

export async function executeLocalPeekNotch(bot, state, ctx = {}, packInput = null, deps = {}, plan = null) {
  const now0 = Date.now();
  const pack = Array.isArray(packInput) ? packInput.filter(validBlaze) : (Array.isArray(ctx?.blazes) ? ctx.blazes.filter(validBlaze) : packList(bot, ctx?.spawnerPos, deps));
  const cover = plan?.coverCell ? { x: Math.floor(plan.coverCell.x), y: Math.floor(plan.coverCell.y), z: Math.floor(plan.coverCell.z) } : null;
  const peek = plan?.peekCell ? { x: Math.floor(plan.peekCell.x), y: Math.floor(plan.peekCell.y), z: Math.floor(plan.peekCell.z) } : null;
  const col = plan?.notchCol ? { x: Math.floor(plan.notchCol.x), y: Math.floor(plan.notchCol.y), z: Math.floor(plan.notchCol.z) } : null;
  const blocks = Array.isArray(plan?.blocks) ? plan.blocks.filter((cell) => cell && [cell.x, cell.y, cell.z].every(finite)).slice(0, 2) : [];
  let lane = null;
  let logged = false;
  let exitRequired = false;
  let exitAttempted = false;
  let coverReturned = null;
  const threatPos = () => plan?.edgeTarget?.position || centroid(pack) || pos(ctx?.spawnerPos);
  const shieldActive = () => bot?._shieldUseActive === true && bot?.usingHeldItem !== false;
  const raiseShield = async () => {
    const threat = threatPos();
    if (!threat || typeof deps?.aimShield !== "function") return shieldActive();
    const raised = await deps.aimShield(bot, threat, { force: true }).catch(() => false);
    return raised === true || shieldActive();
  };
  const inCover = () => !!(cover && sameMoveCell(cellOfPos(bot?.entity?.position), cover));
  const noteRetreatNeeded = () => {
    const v2 = state?._blazeFarmV2;
    if (!v2 || typeof v2 !== "object") return;
    v2.phase = "RETREAT";
    v2.phaseAt = Date.now();
    v2.retreatAttempts = 0;
    if (lane) v2.lane = { ...lane };
    v2.retreatReason = "notch-return";
  };
  const secureExit = async () => {
    if (!cover) return false;
    if (exitAttempted) return coverReturned === true;
    exitAttempted = true;
    await raiseShield();
    let returned = inCover();
    if (!returned && lane) {
      if (lane.peekPath) await followPeekPath(bot, state, lane, pack, ctx, deps, "in").catch(() => null);
      else await notchMoveToCell(bot, state, lane, cover, pack, ctx, deps).catch(() => ({ ok: false }));
      returned = inCover();
    }
    if (!returned && lane) {
      await notchMoveToCell(bot, state, lane, cover, pack, ctx, deps).catch(() => ({ ok: false }));
      returned = inCover();
    }
    const shieldOk = await raiseShield();
    const meAfter = pos(bot?.entity?.position);
    returned = !!(meAfter && sameMoveCell(cellOfPos(meAfter), cover));
    coverReturned = returned === true && shieldOk === true;
    if (!coverReturned) noteRetreatNeeded();
    return coverReturned;
  };
  const finish = async (ok, reason, extra = {}) => {
    const ret = exitRequired ? await secureExit() : inCover();
    let finalOk = ok;
    let finalReason = String(reason || "unknown");
    if (exitRequired && ret !== true && finalOk) {
      finalOk = false;
      finalReason = "return-failed";
    }
    if (!logged) {
      logged = true;
      try {
        ctx?.log?.(`[blaze-v2] notch cover=${fmtCell(cover)} peek=${fmtCell(peek)} col=${fmtCell(col)} blocks=${blocks.length} ok=${finalOk ? 1 : 0} reason=${finalReason.slice(0, 48)} ret=${ret === true ? 1 : 0}`);
      } catch {}
    }
    return { ok: finalOk, reason: finalReason, blocks: Number(extra.dug || 0), scan: extra.scan || null, lane: extra.lane || null, coverReturn: ret === true };
  };
  const refuse = async (reason, blockPos = null) => {
    if (cover && col) noteNotchVeto(state, ctx?.spawnerPos, cover, col, reason, Date.now(), reason === "los-closed" ? blocks : blockPos);
    return await finish(false, reason);
  };
  if (!notchCellFinite(cover) || !notchCellFinite(peek) || !notchCellFinite(col) || !blocks.length || blocks.length > 2) return await finish(false, "bad-plan");
  if (notchVetoed(state, ctx?.spawnerPos, cover, col, now0, blocks)) return await finish(false, "vetoed");
  let pre = await notchPreconditions(bot, pack, deps, plan);
  if (!pre.ok) return await refuse(pre.reason);
  lane = {
    key: "notch",
    coverCell: cover,
    peekCell: peek,
    peekPath: cloneCellPath(plan.peekPath),
    retreatCell: plan.retreatCell || cover,
    natural: true,
    local: true,
    screenCells: null,
  };
  exitRequired = true;
  try {
    const coverMove = await notchMoveToCell(bot, state, lane, cover, pack, ctx, deps);
    if (!coverMove.ok) return await refuse(`cover-${coverMove.reason || "unreachable"}`);
    pre = await notchPreconditions(bot, pack, deps, plan);
    if (!pre.ok) return await refuse(pre.reason);
    if (!sameMoveCell(cover, peek)) {
      const out = lane.peekPath ? await followPeekPath(bot, state, lane, pack, ctx, deps, "out") : await notchMoveToCell(bot, state, lane, peek, pack, ctx, deps);
      if (!out?.arrived && out?.ok !== true) return await refuse(`peek-${out?.reason || "unreachable"}`);
    }
    let dug = 0;
    for (const cell of blocks) {
      pre = await notchPreconditions(bot, pack, deps, plan);
      if (!pre.ok) return await refuse(pre.reason);
      const meNow = pos(bot?.entity?.position);
      const liveSight = meNow ? sightCountsWithScreen(bot, meNow, pack, deps, true, null) : { open: 99, visible: [] };
      if (Number(liveSight?.open) !== 0) {
        if (dug > 0) break;
        return await refuse("cover-exposed", col);
      }
      if (!notchWhitelistBlock(bot, deps, cell.x, cell.y, cell.z)) return await refuse("whitelist", cell);
      if (!notchDigSidesClear(bot, deps, [cell])) return await refuse("lava-neighbor", cell);
      const deadline = Math.min(Number(ctx?.deadline || Date.now() + 3200), Date.now() + 3200);
      const okDig = await digNotchBlock(bot, ctx, deps, cell, deadline);
      const after = notchBlockAt(bot, deps, cell.x, cell.y, cell.z);
      if (after == null) return await refuse("verify-null", cell);
      if (!okDig || notchBlockSolid(after, deps)) return await refuse("dig-failed", cell);
      dug += 1;
      await raiseShield();
    }
    const returned = await secureExit();
    if (!returned) return await refuse("return-failed");
    const postPeek = sightCounts(bot, center(peek), pack, deps, true);
    const postCover = sightCounts(bot, center(cover), pack, deps, false);
    const opened = postCover.open === 0 && postPeek.open >= 1 && postPeek.open <= 2;
    if (!opened) return await refuse("los-closed");
    const rescan = scanBlazeFarmV2Lanes(bot, state, { ...ctx, blazes: pack, now: Date.now() }, deps);
    const laneOut = (rescan?.lanes || [])[0] || null;
    return await finish(true, laneOut ? "lane" : "dug", { dug, scan: rescan, lane: laneOut });
  } catch (e) {
    return await finish(false, `abort:${String(e?.message || e || "error").slice(0, 32)}`);
  }
}

async function tryLocalPeekNotchStep(bot, state, v2, ctx, deps, activation, scan, now) {
  if (!scan || (scan.lanes || []).length || !(Number(scan?.rejected?.npVis || 0) > 0)) return null;
  const plan = findLocalPeekNotchPlan(bot, state, { ...ctx, now }, activation?.pack, deps, scan);
  if (!plan) {
    const d = state?._blazeV2NotchScanDiag || {};
    if (now - Number(v2?.lastNotchScanLogAt || 0) >= 2500) {
      if (v2) v2.lastNotchScanLogAt = now;
      ctx?.log?.(`[blaze-v2] notch-scan hdDy=${d.hdDy || 0} npVis=${d.npVis || 0} cover=${d.cover || 0} retreat=${d.retreat || 0} path=${d.path || 0} whitelist=${d.whitelist || 0} simCover=${d.simCover || 0} simPeek=${d.simPeek || 0} veto=${d.veto || 0} exec=${d.exec || 0}`);
    }
    return null;
  }
  const exec = await executeLocalPeekNotch(bot, state, { ...ctx, now }, activation?.pack, deps, plan);
  if (!exec?.ok) return result(`blaze v2 notch hold reason=${exec?.reason || "refused"}`);
  const lanes = exec.scan?.lanes || [];
  if (lanes.length) {
    selectLane(v2, lanes[0], now);
    rememberLaneEdge(state, ctx.spawnerPos, v2.lane);
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation?.packCount, los: lanes[0].losCount, nearest: lanes[0].nearest }, "notch-lane");
    return result(`blaze v2 scan lane=${fmtCell(lanes[0].coverCell)} pack=${activation?.denseCount ?? "?"} los=${lanes[0].losCount}`);
  }
  return result("blaze v2 notch rescan");
}

function sameMoveCell(a, b) {
  return !!(a && b) && Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y) && Math.floor(a.z) === Math.floor(b.z);
}

function moveAccept(bot, state, lane, pack, deps = {}, opts = {}) {
  return (cell) => {
    if (!cell) return false;
    const p = center(cell);
    const me = pos(bot?.entity?.position);
    const nearest = nearestD(p, pack);
    const botNearest = me ? nearestD(me, pack) : Infinity;
    const directRaw = sightCounts(bot, p, pack, deps, false).open;
    const direct = lane?.screenBuilt === true && Array.isArray(lane?.screenCells) && lane.screenCells.length
      ? sightCountsWithScreen(bot, p, pack, deps, false, lane.screenCells).open
      : directRaw;
    const currentOpen = me ? sightCounts(bot, me, pack, deps, false).open : direct;
    const cover = lane?.coverCell ? center(lane.coverCell) : null;
    const coverReturn = !!(cover && me && dist3(p, cover) < dist3(me, cover) - 0.05);
    const coverTarget = !!(lane?.coverCell && sameMoveCell(lane.coverCell, cell));
    const retreatTarget = !!(lane?.retreatCell && sameMoveCell(lane.retreatCell, cell));
    const increases = nearest > botNearest + 0.03;
    const coveredReturn = (coverReturn || coverTarget || retreatTarget) && direct <= 1;
    const verifiedPathEdge = opts?.verifiedPathEdge === true && sameMoveCell(cell, opts?.targetCell);
    const protectiveSidePeek = opts?.protective === true && opts?.sidePeek === true && verifiedPathEdge && nearest >= 2.75;
    if (nearest < 3.2 && !increases && !coveredReturn && !protectiveSidePeek) return false;
    let contactAt = null;
    if (opts?.protective === true) {
      const x = Math.floor(cell.x);
      const y = Math.floor(cell.y);
      const z = Math.floor(cell.z);
      if (!cellStandable(bot, x, y, z, deps)) return false;
      if (!v2CellDropSafe(bot, x, y, z, deps)) return false;
      if (!(nearest >= 2.75) || (direct > 2 && direct > currentOpen)) return false;
      contactAt = contactTarget(bot, state, pack, deps, { fromPos: p, maxCenterD: 3.8 });
      const decreases = nearest < botNearest - 0.03;
      if (decreases) {
        const sidePeekOk = opts?.sidePeek === true && nearest >= (verifiedPathEdge ? 2.75 : 3.2) && (direct <= 1 || !!contactAt) && peekReturnReady(bot, lane, deps);
        const corridorTarget = opts?.targetCell ? center(opts.targetCell) : lane?.coverCell ? center(lane.coverCell) : null;
        const targetGain = !!(corridorTarget && me && dist3(p, corridorTarget) < dist3(me, corridorTarget) - 0.05);
        const corridorOk = opts?.innerStrike === true && targetGain && nearest >= 2.75 && (direct <= 1 || !!contactAt);
        if (!coveredReturn && !sidePeekOk && !corridorOk) return false;
      }
    }
    const policyTarget = opts?.targetCell ? center(opts.targetCell) : lane?.coverCell ? center(lane.coverCell) : p;
    const policy = typeof deps.packApproachPolicy === "function"
      ? deps.packApproachPolicy(bot, policyTarget, {
          state,
          purpose: opts?.purpose || "v2-covered-prepare",
          protective: true,
          peekReady: direct <= 1 || lane?.natural === true || (opts?.sidePeek === true && !!contactAt),
          nextPos: p,
        })
      : { allowOpenChase: true };
    if (policy?.allowOpenChase === false) return false;
    return true;
  };
}

async function microToCover(bot, state, lane, targetCell, pack, ctx, deps, phaseName, moveOpts = {}) {
  const deadline = Math.min(Number(ctx.deadline || Date.now() + 2200), Date.now() + 2200);
  let exactTargetCell = targetCell ? cellOfPos(targetCell) : null;
  const meCell0 = cellOfPos(bot?.entity?.position);
  const useExactEdge = !!lane?.peekPath;
  if (useExactEdge && moveOpts?.protective === true && meCell0 && exactTargetCell && !sameMoveCell(meCell0, exactTargetCell)) {
    const planned = findProtectivePath(bot, meCell0, exactTargetCell, pack, deps, { local: lane?.local === true, screenCells: lane?.screenCells || null });
    if (Array.isArray(planned) && planned.length > 1) exactTargetCell = cellOfPos(planned[1]);
  }
  const target = center(exactTargetCell || targetCell);
  if (typeof deps.aimShield === "function") {
    const threat = laneThreatPos(lane, pack);
    if (threat) await deps.aimShield(bot, threat, { force: true }).catch(() => false);
  }
  if (typeof deps.blazeFarmMicroStep !== "function") return { moved: false, reason: "no-microstep" };
  const opts = moveOpts && typeof moveOpts === "object" ? { ...moveOpts, targetCell, exactTargetCell } : { targetCell, exactTargetCell };
  return await deps.blazeFarmMicroStep(
    bot,
    ctx.mcData,
    target,
    deadline,
    moveAccept(bot, state, lane, pack, deps, opts),
    opts.protective === true ? { v2ProtectiveStep: true, ...(useExactEdge ? { exactTargetCell } : {}) } : (useExactEdge && exactTargetCell ? { exactTargetCell } : null)
  ).catch(() => ({ moved: false, reason: `${phaseName}-refused` }));
}

function lanePeekPathCells(lane) {
  const path = cloneCellPath(lane?.peekPath);
  if (!path || path.length < 2) return null;
  if (lane?.coverCell && !sameMoveCell(path[0], lane.coverCell)) return null;
  if (lane?.peekCell && !sameMoveCell(path[path.length - 1], lane.peekCell)) return null;
  return path;
}

function peekPathNearestIndex(path, me) {
  if (!Array.isArray(path) || !me) return -1;
  const meCell = cellOfPos(me);
  return path.findIndex((cell) => sameMoveCell(cell, meCell));
}

function localPeekPathCellSafe(bot, lane, cell, pack, deps = {}) {
  if (!cell || ![cell.x, cell.y, cell.z].every(finite)) return false;
  const x = Math.floor(cell.x);
  const y = Math.floor(cell.y);
  const z = Math.floor(cell.z);
  if (!cellStandable(bot, x, y, z, deps) || !v2CellDropSafe(bot, x, y, z, deps)) return false;
  const p = center(cell);
  if (!(nearestD(p, pack) >= 2.75)) return false;
  const screenCells = lane?.screenBuilt === true && Array.isArray(lane?.screenCells) ? lane.screenCells : null;
  const sight = screenCells ? sightCountsWithScreen(bot, p, pack, deps, false, screenCells) : sightCounts(bot, p, pack, deps, false);
  return sight.open <= 1;
}

function localPeekPathStepSafe(bot, lane, fromCell, cell, pack, deps = {}) {
  if (!protectiveEdgeClear(bot, fromCell, cell, deps)) return false;
  return localPeekPathCellSafe(bot, lane, cell, pack, deps);
}

function orientPeekPathTowardGoal(path, meCell, goalCell) {
  if (!Array.isArray(path) || !meCell || !goalCell) return null;
  const meIdx = path.findIndex((cell) => sameMoveCell(cell, meCell));
  const goalIdx = path.findIndex((cell) => sameMoveCell(cell, goalCell));
  if (meIdx < 0 || goalIdx < 0) return null;
  if (goalIdx >= meIdx) return path.slice(meIdx);
  return path.slice(0, meIdx + 1).reverse();
}

export async function followPeekPath(bot, state, lane, pack, ctx, deps, direction = "out") {
  const originalPath = lanePeekPathCells(lane);
  if (!originalPath) return { moved: false, arrived: false, reason: "no-peek-path" };
  const outbound = direction !== "back" && direction !== "in";
  const goal = cellOfPos(outbound ? (lane?.peekCell || originalPath[originalPath.length - 1]) : (lane?.coverCell || originalPath[0]));
  if (!goal) return { moved: false, arrived: false, reason: "no-peek-goal" };
  let activePath = null;
  let movedAny = false;
  for (let guard = 0; guard < 12; guard++) {
    const me = pos(bot?.entity?.position);
    if (!me) return { moved: movedAny, arrived: false, reason: "no-position" };
    const meCell = cellOfPos(me);
    if (sameMoveCell(meCell, goal)) {
      const a = originalPath[0];
      const b = originalPath[originalPath.length - 1];
      const forwardOk = findProtectivePath(bot, a, b, pack, deps, { local: true, screenCells: lane?.screenCells || null });
      const reverseOk = findProtectivePath(bot, b, a, pack, deps, { local: true, screenCells: lane?.screenCells || null });
      if (!forwardOk || !reverseOk) return { moved: movedAny, arrived: false, reason: "path-verify" };
      return { moved: movedAny, arrived: true };
    }
    let idx = activePath ? peekPathNearestIndex(activePath, me) : -1;
    if (!activePath || idx < 0 || !sameMoveCell(activePath[activePath.length - 1], goal)) {
      activePath = orientPeekPathTowardGoal(originalPath, meCell, goal);
      if (!activePath) {
        const replanned = findProtectivePath(bot, meCell, goal, pack, deps, { local: true, screenCells: lane?.screenCells || null });
        if (!Array.isArray(replanned) || replanned.length < 2) return { moved: movedAny, arrived: false, reason: "off-path" };
        activePath = cloneCellPath(replanned);
        // A replanned route is already ordered meCell -> goal. Always execute
        // it forward from index 0; reversing the orientation here used to make
        // cell 0 both the current cell and the terminal cell ("path-end").
        idx = sameMoveCell(activePath[0], meCell) ? 0 : peekPathNearestIndex(activePath, me);
      } else {
        idx = peekPathNearestIndex(activePath, me);
      }
      if (idx < 0) return { moved: movedAny, arrived: false, reason: "off-path" };
    }
    const next = activePath[idx + 1];
    if (!next || sameMoveCell(next, activePath[idx])) return { moved: movedAny, arrived: false, reason: "path-end" };
    if (!localPeekPathStepSafe(bot, lane, activePath[idx], next, pack, deps)) return { moved: movedAny, arrived: false, reason: "step-veto" };
    const before = { x: me.x, y: me.y, z: me.z };
    const micro = await microToCover(bot, state, lane, next, pack, ctx, deps, "peek-hit", {
      protective: true,
      purpose: outbound ? "v2-local-peek" : "v2-local-retreat",
      sidePeek: outbound,
      verifiedPathEdge: true,
    });
    if (!micro?.moved) return { moved: movedAny, arrived: false, reason: micro?.reason || "step-refused" };
    movedAny = true;
    const after = pos(bot?.entity?.position);
    if (after && dist3(before, after) < 0.02) return { moved: true, arrived: false, reason: "no-progress" };
  }
  return { moved: movedAny, arrived: false, reason: "path-incomplete" };
}

async function retreatAlongLocalPeek(bot, state, lane, pack, ctx, deps) {
  if (lanePeekPathCells(lane)) return await followPeekPath(bot, state, lane, pack, ctx, deps, "back");
  return await microToCover(bot, state, lane, lane?.coverCell, pack, ctx, deps, "peek-hit", { protective: true, purpose: "v2-local-retreat" });
}

function screenCellSolid(bot, cell, deps = {}) {
  if (!cell || typeof deps.blockAt !== "function") return false;
  const b = deps.blockAt(bot, Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z));
  return !!(b && !blockIsAir(deps, b) && !blockHot(deps, b) && b.boundingBox === "block");
}

function rememberScreenCell(state, cell) {
  if (!state || typeof state !== "object" || !cell) return;
  if (!state._split5WallCells || typeof state._split5WallCells !== "object") state._split5WallCells = Object.create(null);
  const x = Math.floor(cell.x);
  const y = Math.floor(cell.y);
  const z = Math.floor(cell.z);
  state._split5WallCells[`${x},${y},${z}`] = { x, y, z, at: Date.now() };
}

async function placePlannedScreenBlock(bot, mat, cell, deps = {}) {
  const placer = typeof deps.placeIntoCell === "function" ? deps.placeIntoCell : fortressPlaceIntoCell;
  if (typeof placer !== "function") return false;
  return !!(await placer(bot, mat, Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z)).catch(() => false));
}

async function buildPlannedScreen(bot, state, lane, pack, ctx, deps = {}) {
  const cells = Array.isArray(lane?.screenCells) ? lane.screenCells.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x) || (a.z - b.z)) : [];
  if (!cells.length) return { done: false, reason: "no-screen-cells" };
  const hp = Number(bot?.health ?? 20);
  if (!(hp >= 18) || freshHurt(bot) || (typeof deps.feetFire === "function" && deps.feetFire(bot)) || (typeof deps.botBurning === "function" && deps.botBurning(bot))) return { done: false, reason: "unsafe" };
  const mat = screenBuildItem(bot, deps);
  if (!mat) return { done: false, reason: "no-material" };
  const threat = laneThreatPos(lane, pack) || ctx.spawnerPos;
  if (threat && typeof deps.aimShield === "function") await deps.aimShield(bot, threat, { force: true }).catch(() => false);
  let placed = 0;
  for (const cell of cells) {
    if (screenCellEntityBlocked(bot, pack, Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z))) return { done: false, reason: "entity-overlap", placed };
    if (screenCellSolid(bot, cell, deps)) {
      rememberScreenCell(state, cell);
      continue;
    }
    if (!screenCellPlanSafe(bot, cell, deps)) return { done: false, reason: "bad-cell", placed };
    const policy = typeof deps.packApproachPolicy === "function"
      ? deps.packApproachPolicy(bot, laneThreatPos(lane, pack) || ctx?.spawnerPos || bot?.entity?.position, {
          state,
          purpose: "v2-screen-build",
          protective: true,
          peekReady: true,
          nextPos: { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 },
        })
      : { allowOpenChase: true };
    if (policy?.allowOpenChase === false) return { done: false, reason: "policy-veto", placed };
    const ok = await placePlannedScreenBlock(bot, mat, cell, deps);
    if (!ok || !screenCellSolid(bot, cell, deps)) return { done: false, reason: "place-fail", placed };
    rememberScreenCell(state, cell);
    placed += 1;
  }
  const missingAfter = cells.some((cell) => !screenCellSolid(bot, cell, deps));
  const retreatCell = lane?.retreatCell || null;
  const retreatOpen = !retreatCell || (
    cellStandable(bot, retreatCell.x, retreatCell.y, retreatCell.z, deps) &&
    v2CellDropSafe(bot, retreatCell.x, retreatCell.y, retreatCell.z, deps)
  );
  if (missingAfter || !retreatOpen) return { done: false, reason: "verify-fail", placed };
  markLaneScreenBuilt(lane);
  return { done: true, reason: "built", placed };
}

function countRodsNow(bot, deps = {}) {
  if (typeof deps.countRods === "function") return Number(deps.countRods(bot) || 0);
  let n = 0;
  for (const item of bot?.inventory?.items?.() || []) if (item?.name === "blaze_rod") n += Number(item.count || 0);
  return n;
}

function localWeapon(bot) {
  const re = /(?:_sword|_axe)$/;
  if (re.test(bot?.heldItem?.name || "")) return bot.heldItem;
  return (bot?.inventory?.items?.() || []).find((item) => re.test(item?.name || "") && Number(item.count || 0) > 0) || null;
}

function weaponChargeMsLocal(deps, weapon) {
  if (typeof deps.weaponChargeMs === "function") return Number(deps.weaponChargeMs(weapon) || 625);
  const name = typeof weapon === "string" ? weapon : weapon?.name || "";
  if (/_sword$/.test(name)) return 625;
  if (/^(wooden|stone)_axe$/.test(name)) return 1250;
  if (/^iron_axe$/.test(name)) return 1111;
  if (/^(golden|diamond|netherite)_axe$/.test(name)) return 1000;
  return 625;
}

function nonBlazeMeleeNear(bot, deps = {}, maxD = 4.0) {
  if (typeof deps.meleeThreats !== "function") return null;
  const me = bot?.entity?.position;
  if (!me) return null;
  for (const threat of deps.meleeThreats(bot, maxD + 0.5) || []) {
    const e = threat?.e || threat;
    const name = threat?.name || e?.name || "";
    if (!e?.position || name === "blaze") continue;
    const d = Number.isFinite(Number(threat?.d)) ? Number(threat.d) : dist3(me, e.position);
    if (d <= maxD) return { e, d, name };
  }
  return null;
}

function retreatCellFree(bot, cell, pack, deps = {}) {
  if (!cell || !cellStandable(bot, cell.x, cell.y, cell.z, deps) || !v2CellDropSafe(bot, cell.x, cell.y, cell.z, deps)) return false;
  const entityBlocked = (e, height = 1.8) => {
    const p = e?.position;
    if (!p || e?.isValid === false) return false;
    const overlapY = Number(p.y) < Number(cell.y) + 1 && Number(p.y) + Number(e?.height || height) > Number(cell.y);
    return overlapY && Math.floor(p.x) === Math.floor(cell.x) && Math.floor(p.z) === Math.floor(cell.z);
  };
  for (const blaze of pack || []) {
    if (!validBlaze(blaze)) continue;
    if (entityBlocked(blaze)) return false;
  }
  for (const e of Object.values(bot?.entities || {})) {
    if (!e || e.name === "blaze" || e === bot?.entity) continue;
    const kind = String(e.name || e.mobType || "").toLowerCase();
    if (!kind || /^(item|fireball|small_fireball|experience_orb|xp_orb|arrow|spectral_arrow|snowball|egg|ender_pearl|potion|falling_block|primed_tnt|tnt)$/.test(kind)) continue;
    if (entityBlocked(e)) return false;
  }
  return true;
}

function localCoverOpen(bot, lane, pack, deps = {}) {
  if (!lane?.coverCell) return 99;
  const from = center(lane.coverCell);
  return lane.screenBuilt === true && Array.isArray(lane.screenCells) && lane.screenCells.length
    ? sightCountsWithScreen(bot, from, pack, deps, false, lane.screenCells).open
    : sightCounts(bot, from, pack, deps, false).open;
}

function localPeekTarget(bot, state, lane, pack, deps = {}) {
  if (!lane?.peekCell) return { target: null, reason: "no-peek", open: 99 };
  const screenCells = lane.screenBuilt === true && Array.isArray(lane.screenCells) ? lane.screenCells : null;
  const from = center(lane.peekCell);
  const sight = sightCountsWithScreen(bot, from, pack, deps, true, screenCells);
  if (sight.open > 1) return { target: null, reason: "second-los", open: sight.open };
  const candidates = [];
  for (const hit of sight.visible || []) {
    const blaze = hit?.blaze;
    if (!validBlaze(blaze)) continue;
    const centerD = Number(hit.d ?? dist3(from, blaze.position));
    const hitboxD = centerD - 0.35;
    if (!(centerD <= 4.0) || !(hitboxD <= 3.4) || Math.abs(Number(blaze.position.y) - Number(from.y)) > 2.4) continue;
    candidates.push(blaze);
  }
  if (candidates.length !== 1) return { target: null, reason: candidates.length ? "target-count" : "no-target", open: sight.open };
  const target = candidates[0];
  if (lane.edgeTargetId != null && target.id != null && target.id !== lane.edgeTargetId) return { target: null, reason: "target-mismatch", open: sight.open };
  return { target, reason: "ok", open: sight.open };
}

function strictLocal1v1(bot, state, lane, pack, deps = {}, now = Date.now()) {
  const hp = Number(bot?.health ?? 20);
  const food = Number(bot?.food ?? 20);
  const melee = nonBlazeMeleeNear(bot, deps, 4.0);
  if (melee) return { ok: false, reason: "melee", melee };
  if (!(hp >= 16) || !(food >= 16)) return { ok: false, reason: "unsafe" };
  if ((typeof deps.feetFire === "function" && deps.feetFire(bot)) || (typeof deps.botBurning === "function" && deps.botBurning(bot))) return { ok: false, reason: "fire" };
  if (freshHurt(bot, now)) return { ok: false, reason: "fresh-hurt" };
  if (typeof deps.immediateFireballs === "function" && (deps.immediateFireballs(bot, 10) || []).length) return { ok: false, reason: "incoming" };
  if (localCoverOpen(bot, lane, pack, deps) !== 0) return { ok: false, reason: "cover-open" };
  if (!retreatCellFree(bot, lane?.retreatCell, pack, deps)) return { ok: false, reason: "retreat-blocked" };
  const weapon = localWeapon(bot);
  if (!weapon) return { ok: false, reason: "no-weapon" };
  const chargeMs = weaponChargeMsLocal(deps, weapon);
  if (now - Number(state?._split5SwingAt || 0) < chargeMs) return { ok: false, reason: "recharge" };
  const targetInfo = localPeekTarget(bot, state, lane, pack, deps);
  if (!targetInfo.target) return { ok: false, reason: targetInfo.reason || "no-target", open: targetInfo.open };
  return { ok: true, reason: "ok", target: targetInfo.target, open: targetInfo.open };
}

function localStrictTransientReason(reason) {
  return /^(melee|unsafe|fire|fresh-hurt|incoming|recharge)$/.test(String(reason || ""));
}

async function localPeekFailure(bot, state, v2, ctx, deps, activation, lane, reason, threatPos = null) {
  const why = String(reason || "strict-reject");
  const aim = threatPos || laneThreatPos(lane, activation?.pack);
  if (aim && typeof deps.aimShield === "function") await deps.aimShield(bot, aim, { force: true }).catch(() => false);
  if (lane?.coverCell) await retreatAlongLocalPeek(bot, state, lane, activation?.pack, ctx, deps);
  if (!v2.localStrictFirst) {
    const meCell = cellOfPos(bot?.entity?.position);
    const packNow = Array.isArray(activation?.pack) ? activation.pack.filter(validBlaze) : [];
    v2.localStrictFirst = {
      firstReason: why,
      rawReason: why,
      curCell: lane?.coverCell ? fmtCell(lane.coverCell) : "none",
      nextCell: lane?.peekCell ? fmtCell(lane.peekCell) : "none",
      actualCell: meCell ? fmtCell(meCell) : "none",
      b24: packNow.length,
      pack6: packNow.filter((b) => dist3(bot?.entity?.position, b?.position) <= 6).length,
      nearest: nearestD(bot?.entity?.position, packNow),
      at: Date.now(),
    };
  }
  if (!localStrictTransientReason(why)) v2.localStrictRejectN = Number(v2.localStrictRejectN || 0) + 1;
  if (Number(v2.localStrictRejectN || 0) >= 3) {
    recordLaneEdgeVeto(bot, state, ctx, lane, activation?.pack, "local-strict-reject", deps);
    const failAt = Date.now();
    const override = v2DemoteOverride(bot, state, ctx?.spawnerPos, deps, failAt);
    const failedCoverKey = cellKey(v2?.lane?.coverCell || lane?.coverCell);
    let hasOtherLocal = false;
    if (override.active) {
      const scan = scanBlazeFarmV2Lanes(bot, state, { ...ctx, spawnerPos: ctx?.spawnerPos, blazes: activation?.pack, now: failAt }, deps);
      hasOtherLocal = !!(scan?.lanes || []).some((l) => localLaneUsable(l) && cellKey(l?.coverCell) !== failedCoverKey);
    }
    const first = v2.localStrictFirst;
    if (first) ctx?.log?.(`[blaze-v2] local-strict firstReason=${first.firstReason} rawReason=${first.rawReason} cur=${first.curCell} next=${first.nextCell} actual=${first.actualCell} b24=${first.b24} pack6=${first.pack6} nearest=${fmtM(first.nearest)}`);
    const backoffWanted = override.active && !hasOtherLocal;
    const meCellNow = cellOfPos(bot?.entity?.position);
    const inCover = !!(meCellNow && lane?.coverCell && sameMoveCell(meCellNow, lane.coverCell));
    if (!inCover && lane?.coverCell) {
      v2.retreatNext = backoffWanted ? "backoff" : "ROTATE_LANE";
      v2.retreatNextReason = "local-strict-reject";
      v2.retreatNextKey = override.key || cellKey(ctx?.spawnerPos);
      transition(v2, BLAZE_V2_PHASE.RETREAT, ctx, { packCount: activation?.packCount, nearest: activation?.nearest }, "local-strict-reject");
      return result(`blaze v2 peek-hit cover reason=${why}`);
    }
    blacklistLane(v2, failAt);
    if (backoffWanted) {
      if (state && typeof state === "object") {
        delete state._blazeFarmV2;
        state._blazeV2Backoff = { key: override.key || cellKey(ctx?.spawnerPos), at: failAt, until: failAt + LOCAL_STRICT_BACKOFF_MS, reason: "local-strict-reject" };
      }
      return null;
    }
    transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation?.packCount, nearest: activation?.nearest, los: "?" }, "local-strict-reject");
    return result("blaze v2 rotate lane reason=local-strict-reject");
  }
  transition(v2, BLAZE_V2_PHASE.RETREAT, ctx, { packCount: activation?.packCount, nearest: activation?.nearest }, why);
  return result(`blaze v2 peek-hit cover reason=${why}`);
}

async function localPeekHitPhase(bot, state, v2, ctx, deps, activation) {
  const pack = activation.pack;
  const lane = v2.lane;
  const now = Date.now();
  if (!lane?.coverCell || !lane?.peekCell || typeof deps.shieldedBlazePoke !== "function") {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, nearest: activation.nearest }, "local-lane-lost");
    return result("blaze v2 peek-hit cover reason=local-lane-lost");
  }
  const pre = strictLocal1v1(bot, state, lane, pack, deps, now);
  if (!pre.ok) return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, pre.reason, pre.melee?.e?.position || null);
  const me = pos(bot?.entity?.position);
  if (!me || !sameMoveCell(cellOfPos(me), lane.peekCell)) {
    if (lanePeekPathCells(lane)) {
      const pathMove = await followPeekPath(bot, state, lane, pack, ctx, deps, "out");
      if (!pathMove?.arrived) {
        if (pathMove?.moved) return result("blaze v2 local peek");
        return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, pathMove?.reason || "peek-unreachable");
      }
    } else {
      const micro = await microToCover(bot, state, lane, lane.peekCell, pack, ctx, deps, "peek-hit", { protective: true, purpose: "v2-local-peek", sidePeek: true });
      if (micro?.moved) return result("blaze v2 local peek");
      return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, micro?.reason || "peek-unreachable");
    }
  }
  const strictNow = strictLocal1v1(bot, state, lane, pack, deps, Date.now());
  const contact = strictNow.target ? contactTarget(bot, state, pack, deps) : null;
  const sameContact = !!(strictNow.target && contact && (strictNow.target.id == null || contact.id === strictNow.target.id));
  if (!strictNow.ok || !sameContact) {
    const why = strictNow.ok ? "target-lost" : strictNow.reason;
    return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, why);
  }
  const target = strictNow.target;
  const targetId = target?.id ?? lane.edgeTargetId ?? null;
  const meNow = pos(bot?.entity?.position);
  const actualScreenCells = lane.screenBuilt === true && Array.isArray(lane.screenCells) ? lane.screenCells : null;
  const actualSight = meNow ? sightCountsWithScreen(bot, meNow, pack, deps, true, actualScreenCells) : { open: 99, visible: [] };
  const actualVisible = Array.isArray(actualSight.visible) ? actualSight.visible.filter((hit) => validBlaze(hit?.blaze)) : [];
  const targetVisible = actualVisible.filter((hit) => {
    const blaze = hit?.blaze;
    if (target?.id != null) return blaze?.id === target.id;
    if (targetId != null) return blaze?.id === targetId;
    return blaze === target;
  });
  if (!meNow) return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, "no-position", target?.position || null);
  if (Number(actualSight.open || 0) > 1) return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, "actual-second-los", target?.position || null);
  if (actualVisible.length !== 1 || targetVisible.length !== 1) return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, "actual-target-mismatch", target?.position || null);
  if (!retreatCellFree(bot, lane?.retreatCell, pack, deps)) return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, "retreat-blocked", target?.position || null);
  const rodsBefore = countRodsNow(bot, deps);
  const hpBefore = Number(target?.health ?? target?.hp ?? NaN);
  const deadline = Math.min(Number(ctx.deadline || Date.now() + 1000), Date.now() + 1000);
  const hurtId = target?.id ?? null;
  let hurtSeen = false;
  const onHurt = (e) => {
    if (hurtId != null && e?.id === hurtId) hurtSeen = true;
  };
  const listening = typeof bot?.on === "function";
  if (listening) bot.on("entityHurt", onHurt);
  let poke;
  try {
    poke = await deps.shieldedBlazePoke(bot, ctx.mcData, state, target, deadline, {
      minHp: 16,
      maxDistance: 4.0,
      hitboxReach: 3.4,
      allowPack: true,
      allowIncoming: false,
      allowPartialLos: true,
    }).catch(() => ({ swung: false, confirmed: false, reason: "error" }));
  } finally {
    if (listening) {
      if (typeof bot.removeListener === "function") bot.removeListener("entityHurt", onHurt);
      else if (typeof bot.off === "function") bot.off("entityHurt", onHurt);
    }
  }
  if (target?.position && typeof deps.aimShield === "function") await deps.aimShield(bot, target.position, { force: true }).catch(() => false);
  const live = targetId != null ? bot?.entities?.[targetId] : target;
  const gone = targetId != null && (!live || live.isValid === false);
  const hpAfter = Number(live?.health ?? live?.hp ?? target?.health ?? target?.hp ?? NaN);
  const swung = poke?.swung === true;
  const hitConfirmed = !!(hurtSeen || poke?.hitConfirmed === true || poke?.confirmed === true || gone || (Number.isFinite(hpBefore) && Number.isFinite(hpAfter) && hpAfter < hpBefore));
  const dRods = countRodsNow(bot, deps) - rodsBefore;
  if (hitConfirmed || dRods > 0) v2.localStrictRejectN = 0;
  v2.lastLocalPoke = { targetId, swung, hitConfirmed, dRods, hurtSeen, at: Date.now() };
  ctx?.log?.(`[blaze-v2] local-hit from=${fmtCell(lane.coverCell)} goal=${fmtCell(lane.peekCell)} to=${fmtCell(target?.position)} targetId=${targetId ?? "none"} swung=${swung ? 1 : 0} hit=${hitConfirmed ? 1 : 0} dRods=${dRods}`);
  await retreatAlongLocalPeek(bot, state, lane, pack, ctx, deps);
  if (swung) {
    v2.lastProgressAt = Date.now();
    v2.baitAdvanceN = 0;
    v2.swingsInLane = Number(v2.swingsInLane || 0) + 1;
    if (hitConfirmed) {
      v2.hitsInLane = Number(v2.hitsInLane || 0) + 1;
      const campRec = state?._split5CampNoContact;
      if (campRec && typeof campRec === "object") {
        campRec.n = 0;
        campRec.cycles = 0;
      }
    }
    transition(v2, BLAZE_V2_PHASE.RETREAT, ctx, { packCount: activation.packCount, nearest: activation.nearest }, "local-hit-cover");
    const out = result("blaze v2 peek-hit poke");
    out.combatProgress = hitConfirmed || dRods > 0;
    return out;
  }
  return await localPeekFailure(bot, state, v2, ctx, deps, activation, lane, poke?.reason || "poke-refused", target?.position || null);
}

async function peekHitPhase(bot, state, v2, ctx, deps, activation) {
  const pack = activation.pack;
  const lane = v2.lane;
  if (lane?.local === true) return await localPeekHitPhase(bot, state, v2, ctx, deps, activation);
  const target = contactTarget(bot, state, pack, deps);
  const pressure = pressureNow(bot, state, pack, deps);
  if (!target) {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: pressure.los, nearest: activation.nearest }, "target-left-window");
    return result("blaze v2 peek-hit wait");
  }
  if (pressure.pressure && pressure.reason !== "crossfire") {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: pressure.los, nearest: activation.nearest }, pressure.reason);
    return result(`blaze v2 peek-hit cover reason=${pressure.reason}`);
  }
  if (pressure.los > 2) {
    if (lane?.coverCell) await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "peek-hit", { protective: true, purpose: "v2-peek-hit-retreat" });
    return result("blaze v2 peek-hit cover reason=crossfire");
  }
  if (typeof deps.shieldedBlazePoke !== "function") return result("blaze v2 peek-hit wait");
  const deadline = Math.min(Number(ctx.deadline || Date.now() + 1200), Date.now() + 1200);
  const poke = await deps.shieldedBlazePoke(bot, ctx.mcData, state, target, deadline, {
    minHp: 18,
    maxDistance: 4.0,
    hitboxReach: 3.4,
    allowPack: true,
    allowIncoming: true,
    allowPartialLos: true,
  }).catch(() => ({ swung: false, reason: "error" }));
  if (poke?.swung) {
    const now = Date.now();
    v2.lastProgressAt = now;
    v2.baitAdvanceN = 0;
    v2.hitsInLane = Number(v2.hitsInLane || 0) + 1;
    const campRec = state?._split5CampNoContact;
    if (campRec && typeof campRec === "object") {
      campRec.n = 0;
      campRec.cycles = 0;
    }
    const after = pressureNow(bot, state, pack, deps);
    if (after.los >= 2 && lane?.coverCell) {
      transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: after.los, nearest: activation.nearest }, "post-hit-crossfire");
      await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "peek-hit", { protective: true, purpose: "v2-peek-hit-retreat" });
    }
    const out = result("blaze v2 peek-hit poke");
    out.combatProgress = true;
    return out;
  }
  if (poke?.reason === "unsafe" || poke?.reason === "melee" || poke?.reason === "incoming") return result(`blaze v2 peek-hit cover reason=${poke.reason}`);
  transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: pressure.los, nearest: activation.nearest }, poke?.reason || "poke-refused");
  return result(`blaze v2 peek-hit wait reason=${poke?.reason || "refused"}`);
}

function rodDropName(deps, entity) {
  if (typeof deps.dropName === "function") return deps.dropName(entity);
  try {
    return String(entity?.getDroppedItem?.()?.name || entity?.item?.name || "");
  } catch {
    return "";
  }
}

function rodDropKey(drop) {
  if (!drop) return "drop:none";
  if (drop.id != null) return `drop:${drop.id}`;
  const p = drop.position || {};
  const x = Number.isFinite(Number(p.x)) ? Math.floor(Number(p.x)) : 0;
  const y = Number.isFinite(Number(p.y)) ? Math.floor(Number(p.y)) : 0;
  const z = Number.isFinite(Number(p.z)) ? Math.floor(Number(p.z)) : 0;
  return `drop-cell:${x},${y},${z}`;
}

function rodDropCooldownBox(v2, create = false) {
  if (!v2 || typeof v2 !== "object") return null;
  if (!v2.rodDropCooldowns || typeof v2.rodDropCooldowns !== "object") {
    if (!create) return null;
    v2.rodDropCooldowns = Object.create(null);
  }
  return v2.rodDropCooldowns;
}

function rodDropCooldownLive(v2, key, now = Date.now()) {
  const box = rodDropCooldownBox(v2, false);
  const rec = box?.[key];
  if (!rec) return null;
  if (!(Number(rec.until || 0) > now)) {
    try { delete box[key]; } catch {}
    return null;
  }
  return rec;
}

function noteRodDropCooldown(v2, drop, now = Date.now()) {
  const box = rodDropCooldownBox(v2, true);
  if (!box) return null;
  const key = rodDropKey(drop);
  const rec = box[key] = { until: now + ROD_REFUSAL_COOLDOWN_MS, at: now };
  return { key, rec };
}

function clearRodDropCooldown(v2, key) {
  const box = rodDropCooldownBox(v2, false);
  if (!box || !key) return;
  try { delete box[key]; } catch {}
}

function safeRodDrop(bot, state, pack, deps = {}, v2 = state?._blazeFarmV2) {
  const me = bot?.entity?.position;
  if (!me || typeof deps.rodDrops !== "function") return null;
  const hp = Number(bot?.health ?? 20);
  if (hp < 16) return null;
  const now = Date.now();
  const drops = deps.rodDrops(bot, state, 8) || [];
  const packCount = Array.isArray(pack) ? pack.length : 0;
  const botPackD = nearestD(me, pack);
  let firstRefused = null;
  for (const hit of drops) {
    const e = hit?.e;
    if (!e?.position || rodDropName(deps, e) !== "blaze_rod") continue;
    if (e?.id == null) {
      noteRodDropCooldown(v2, e, now);
      continue;
    }
    const d = dist3(me, e.position);
    if (!(d <= 8)) continue;
    let nearestToRod = Infinity;
    for (const blaze of pack || []) if (validBlaze(blaze)) nearestToRod = Math.min(nearestToRod, dist3(e.position, blaze.position));
    const key = rodDropKey(e);
    if (rodDropCooldownLive(v2, key, now)) {
      if (packCount < 3 || nearestToRod >= 3.2) clearRodDropCooldown(v2, key);
      else continue;
    }
    if (packCount >= 3 && nearestToRod < 3.0) {
      const noted = noteRodDropCooldown(v2, e, now);
      if (!firstRefused) firstRefused = { refused: true, drop: e, nearestToRod, rodPackD: nearestToRod, botPackD, cooldownUntil: Number(noted?.rec?.until || 0) };
      continue;
    }
    if (!(nearestToRod >= 3.2)) continue;
    const mid = { x: me.x + (e.position.x - me.x) * 0.5, y: me.y + (e.position.y - me.y) * 0.5, z: me.z + (e.position.z - me.z) * 0.5 };
    const midLos = sightCounts(bot, mid, pack, deps, false).open;
    const endLos = sightCounts(bot, e.position, pack, deps, false).open;
    if (Math.max(midLos, endLos) <= 1 || nearestToRod >= 4.2) return { drop: e, d, nearestToRod, rodPackD: nearestToRod, botPackD, los: Math.max(midLos, endLos) };
  }
  return firstRefused;
}

function itemDropEntity(e) {
  const name = String(e?.name || "").toLowerCase();
  return name === "item" || name === "item_entity";
}

function scopedItemEntities(entities, keepDrop) {
  const keepId = keepDrop?.id;
  if (!entities || typeof entities !== "object" || keepId == null) return null;
  const visible = (key) => {
    const e = entities[key];
    return !itemDropEntity(e) || e?.id === keepId;
  };
  try {
    return new Proxy(entities, {
      get(target, key, receiver) {
        if (!visible(key)) return undefined;
        return Reflect.get(target, key, receiver);
      },
      ownKeys(target) {
        return Reflect.ownKeys(target).filter((key) => visible(key));
      },
      getOwnPropertyDescriptor(target, key) {
        if (!visible(key)) return undefined;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      has(target, key) {
        return visible(key) && Reflect.has(target, key);
      },
    });
  } catch {
    return null;
  }
}

function botWithScopedEntities(bot, scopedEntities) {
  if (!bot || typeof bot !== "object" || !scopedEntities) return bot;
  try {
    return new Proxy(bot, {
      get(target, key, receiver) {
        if (key === "entities") return scopedEntities;
        const val = Reflect.get(target, key, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
  } catch {
    return bot;
  }
}

async function pickupValidatedRodDrop(bot, state, ctx, deps, rod) {
  const deadline = Math.min(Number(ctx.deadline || Date.now() + 2800), Date.now() + 2800);
  const validatedDrop = rod?.drop || null;
  const onlyDropId = validatedDrop?.id;
  if (onlyDropId == null) return { tried: 0, picked: 0, reason: "no-drop-id" };
  const opts = { onlyDropId };
  if (deps.pickupDrops?.supportsOnlyDropId === true) {
    return await deps.pickupDrops(bot, ctx.mcData, state, deadline, validatedDrop, opts).catch(() => ({ tried: 0, picked: 0 }));
  }
  const scoped = scopedItemEntities(bot?.entities, validatedDrop);
  const pickupBot = scoped ? botWithScopedEntities(bot, scoped) : bot;
  return await deps.pickupDrops(pickupBot, ctx.mcData, state, deadline, validatedDrop, opts).catch(() => ({ tried: 0, picked: 0 }));
}

async function collectPhase(bot, state, v2, ctx, deps, activation, preflightRod = null) {
  const rod = preflightRod || safeRodDrop(bot, state, activation.pack, deps, v2);
  const botPackD = nearestD(bot?.entity?.position, activation.pack);
  if (rod?.refused) {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, nearest: rod.nearestToRod, los: "?", botPackD: rod.botPackD ?? botPackD, rodPackD: rod.rodPackD ?? rod.nearestToRod }, "rod-inside-pack");
    return result("blaze v2 collect hold reason=rod-inside-pack");
  }
  if (!rod?.drop || typeof deps.pickupDrops !== "function") {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?", botPackD, rodPackD: null }, "no-safe-rod");
    return result("blaze v2 collect hold");
  }
  const pickup = await pickupValidatedRodDrop(bot, state, ctx, deps, rod);
  if ((pickup?.picked || 0) > 0) {
    v2.lastProgressAt = Date.now();
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: rod.los, botPackD: rod.botPackD ?? botPackD, rodPackD: rod.rodPackD ?? rod.nearestToRod }, "rod-collected");
    v2.laneStartedAt = Date.now();
    const out = result(`blaze v2 collect rod +${pickup.picked}`);
    out.combatProgress = true;
    return out;
  }
  if (pickup?.reason === "no-drop-id") {
    noteRodDropCooldown(v2, rod.drop, Date.now());
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: rod.los, botPackD: rod.botPackD ?? botPackD, rodPackD: rod.rodPackD ?? rod.nearestToRod }, "no-drop-id");
    return result("blaze v2 collect hold reason=no-drop-id");
  }
  if ((pickup?.tried || 0) > 0) return result("blaze v2 collect rod");
  return result("blaze v2 collect hold");
}

function sidePeekSafe(bot, deps = {}) {
  const hp = Number(bot?.health ?? 20);
  if (!(hp >= 18)) return false;
  if (typeof deps.hasShield === "function" && !deps.hasShield(bot)) return false;
  if (typeof deps.feetFire === "function" && deps.feetFire(bot)) return false;
  if (typeof deps.botBurning === "function" && deps.botBurning(bot)) return false;
  return !freshHurt(bot);
}

function findDynamicBaitAdvanceNode(bot, state, lane, pack, spawnerPos, deps = {}) {
  if (!lane?.coverCell || !spawnerPos) return null;
  const sc = spawnerCenter(spawnerPos);
  const cur = lane.coverCell;
  const curCenter = center(cur);
  const curHd = sc ? distH(curCenter, sc) : Infinity;
  if (!sc || !(curHd > 3.8)) return null;
  const cx = Math.floor(cur.x);
  const cy = Math.floor(cur.y);
  const cz = Math.floor(cur.z);
  let best = null;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (!dx && !dz) continue;
      for (const dy of [0, -1, 1]) {
        const x = cx + dx;
        const y = cy + dy;
        const z = cz + dz;
        const cell = { x, y, z };
        if (!cellStandable(bot, x, y, z, deps) || !v2CellDropSafe(bot, x, y, z, deps)) continue;
        const p = center(cell);
        const hd = distH(p, sc);
        const gain = curHd - hd;
        if (!(hd >= 3.5 && hd <= 6.2) || !(gain >= 0.8 && gain <= 2.7)) continue;
        if (!(dist3(p, curCenter) <= 3.2)) continue;
        const nearest = nearestD(p, pack);
        if (!(nearest >= 2.75)) continue;
        const direct = sightCounts(bot, p, pack, deps, false);
        const natural = direct.open <= 1;
        let screenPlan = null;
        if (!natural) {
          if (!screenBuildItem(bot, deps)) continue;
          screenPlan = planScreenLane(bot, state, cell, pack, spawnerPos, deps, null);
          if (!screenPlan || !(Number(screenPlan.postOpen) <= 1)) continue;
        }
        const screenCells = screenPlan?.screenCells || null;
        const postOpen = screenPlan ? screenPlan.postOpen : direct.open;
        if (!(postOpen <= 1)) continue;
        const peekCell = screenPlan?.peekCell || findPeekCell(bot, state, cell, pack, deps, screenCells);
        if (!peekCell || screenOverlapsXZ(screenCells, peekCell)) continue;
        const retreatCell = { x: Math.floor(cur.x), y: Math.floor(cur.y), z: Math.floor(cur.z) };
        if (screenOverlapsXZ(screenCells, retreatCell)) continue;
        const score = gain * 2.4 + (1 - postOpen) * 1.8 + Math.min(nearest, 5) * 0.25 - Math.abs(dy) * 0.35;
        if (!best || score > best.score) {
          best = {
            kind: "strike",
            dynamic: true,
            coverCell: cell,
            peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
            retreatCell,
            edgeTargetId: peekCell.edgeTarget?.id ?? null,
            edgePos: peekCell.edgeTarget?.position ? { x: peekCell.edgeTarget.position.x, y: peekCell.edgeTarget.position.y, z: peekCell.edgeTarget.position.z } : null,
            natural,
            screenLane: !!screenPlan,
            screenCells,
            postScreenOpen: postOpen,
            losCount: direct.open,
            actionablePeek: false,
            nearest,
            hd,
            score,
          };
        }
      }
    }
  }
  return best;
}

function baitAdvanceNodeSafe(bot, node, pack, deps = {}) {
  if (!node?.coverCell || !sidePeekSafe(bot, deps)) return false;
  const p = center(node.coverCell);
  if (!(nearestD(p, pack) >= 2.75)) return false;
  if (Array.isArray(node.screenCells) && node.screenCells.length) return Number(node.postScreenOpen) <= 1;
  return node.natural === true && sightCounts(bot, p, pack, deps, false).open <= 1;
}

function prepareBaitAdvance(bot, state, v2, ctx, deps, activation, lane, now) {
  if (Number(v2.baitAdvanceN || 0) >= BAIT_ADVANCE_MAX) {
    lane.baitAdvanceBlockedReason = "advance-cap";
    return null;
  }
  if (!Array.isArray(lane.nodes) || !lane.nodes.length) lane.nodes = laneNodeList(lane).map((node) => ({ ...node }));
  const idx = Math.max(0, Math.min(lane.nodes.length - 1, Number(lane.nodeIndex || 0)));
  let next = lane.nodes[idx + 1] || null;
  let nextIndex = idx + 1;
  if (!next) {
    next = findDynamicBaitAdvanceNode(bot, state, lane, activation.pack, ctx.spawnerPos, deps);
    if (next) {
      lane.nodes.splice(idx + 1, 0, next);
      nextIndex = idx + 1;
    }
  }
  if (!next) {
    lane.baitAdvanceBlockedReason = "no-node";
    return null;
  }
  if (!baitAdvanceNodeSafe(bot, next, activation.pack, deps)) {
    lane.baitAdvanceBlockedReason = "unsafe-node";
    return null;
  }
  applyLaneNode(lane, nextIndex);
  lane.failN = 0;
  resetLaneNodeTrack(lane);
  lane.sidePeek = null;
  lane.sidePeekDone = false;
  lane.baitAdvancedAt = now;
  v2.baitAdvanceN = Number(v2.baitAdvanceN || 0) + 1;
  transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: next.postScreenOpen ?? next.losCount ?? "?" }, "bait-advance");
  return result(`blaze v2 bait advance ${fmtCell(next.coverCell)}`);
}

async function baitSidePeekStep(bot, state, v2, ctx, deps, activation, lane, now) {
  if (!lane?.coverCell || !lane?.peekCell) {
    if (lane) lane.sidePeekDone = true;
    return null;
  }
  if (!sidePeekSafe(bot, deps)) return null;
  const pack = activation.pack;
  const me = pos(bot?.entity?.position);
  if (!me) return null;
  const peek = center(lane.peekCell);
  const cover = center(lane.coverCell);
  if (!lane.sidePeek || typeof lane.sidePeek !== "object") lane.sidePeek = { state: "out", startedAt: now, probeAt: 0, failN: 0, moved: false };
  const side = lane.sidePeek;
  const tryContact = async () => {
    const target = contactTarget(bot, state, pack, deps, { maxCenterD: 3.8 });
    if (!target) return null;
    lane.lastContactAt = Date.now();
    transition(v2, BLAZE_V2_PHASE.PEEK_HIT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "side-peek-contact");
    return await peekHitPhase(bot, state, v2, ctx, deps, activation);
  };
  const immediateContact = await tryContact();
  if (immediateContact) return immediateContact;
  if (side.state === "return") {
    if (dist3(me, cover) > 0.85) {
      const back = await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "bait-side-return", { protective: true, purpose: "v2-side-peek-retreat" });
      if (back?.moved) return result("blaze v2 bait side-peek return");
      side.failN = Number(side.failN || 0) + 1;
      if (side.failN < 2) return result(`blaze v2 bait side-peek return hold reason=${back?.reason || "no-step"}`);
    }
    lane.sidePeekDone = true;
    side.state = "done";
    return result("blaze v2 bait side-peek done");
  }
  if (dist3(me, peek) <= 1.0) {
    const hit = await tryContact();
    if (hit) return hit;
    const post = pressureNow(bot, state, pack, deps);
    if (!Number(side.probeAt || 0)) {
      side.probeAt = now;
      return result("blaze v2 bait side-peek probe");
    }
    if (post.los >= 2 || freshHurt(bot, now) || now - Number(side.probeAt || now) >= BAIT_SIDE_PEEK_HOLD_MS) {
      side.state = "return";
      if (dist3(me, cover) > 0.85) {
        const back = await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "bait-side-rollback", { protective: true, purpose: "v2-side-peek-retreat" });
        if (back?.moved) return result("blaze v2 bait side-peek rollback");
      }
      lane.sidePeekDone = true;
      side.state = "done";
      return result("blaze v2 bait side-peek done");
    }
    return result("blaze v2 bait side-peek hold");
  }
  const micro = await microToCover(bot, state, lane, lane.peekCell, pack, ctx, deps, "bait-side-peek", { protective: true, purpose: "v2-side-peek", sidePeek: true });
  if (micro?.moved) {
    side.moved = true;
    const hit = await tryContact();
    if (hit) return hit;
    const post = pressureNow(bot, state, pack, deps);
    if (post.los >= 2 || freshHurt(bot)) {
      side.state = "return";
      await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "bait-side-rollback", { protective: true, purpose: "v2-side-peek-retreat" });
      return result("blaze v2 bait side-peek rollback");
    }
    return result("blaze v2 bait side-peek");
  }
  side.failN = Number(side.failN || 0) + 1;
  if (side.failN >= 2) {
    lane.sidePeekDone = true;
    lane.sidePeekProbeFailed = true;
  }
  return result(`blaze v2 bait side-peek hold reason=${micro?.reason || "no-step"}`);
}

function rotateProbeTarget(bot, v2, ctx = {}, state = null, now = Date.now()) {
  const me = pos(bot?.entity?.position);
  const sc = spawnerCenter(ctx.spawnerPos);
  if (!me || !sc) return null;
  const n0 = Number(v2?.probeN || 0) + Number(v2?.probeRefuseN || 0);
  const curAngle = angleDeg(sc, me);
  const radiusNow = distH(me, sc);
  const shifts = [120, -120, 90, -90, 45, -45, 180, 0];
  for (let attempt = 0; attempt < shifts.length; attempt++) {
    const n = n0 + attempt;
    const shift = shifts[((n % shifts.length) + shifts.length) % shifts.length];
    const targetAngle = curAngle + shift;
    const sector = sectorKey(targetAngle);
    if (v2SectorCooldownActive(state, ctx.spawnerPos, sector, now)) continue;
    const radius = Math.max(6.5, Math.min(10, n % 3 === 1 ? 10 : radiusNow < 7.5 ? 8.5 : 6.8));
    const rad = targetAngle * Math.PI / 180;
    return {
      x: sc.x + Math.cos(rad) * radius,
      y: me.y,
      z: sc.z + Math.sin(rad) * radius,
      angle: targetAngle,
      radius,
      sector,
    };
  }
  return null;
}

function rotateEscapeTarget(bot, state, pack, deps, startPos) {
  const botNearest = nearestD(startPos, pack);
  if (!(botNearest < 4.5)) return null;
  const bx = Math.floor(startPos.x);
  const by = Math.floor(startPos.y);
  const bz = Math.floor(startPos.z);
  const threat = centroid(pack);
  const centerD0 = threat ? distH(startPos, threat) : Infinity;
  let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (const dy of [0, -1, 1]) {
      const x = bx + dx;
      const y = by + dy;
      const z = bz + dz;
      if (!cellStandable(bot, x, y, z, deps)) continue;
      if (!v2CellDropSafe(bot, x, y, z, deps)) continue;
      const p = center({ x, y, z });
      const near = nearestD(p, pack);
      if (!(near > botNearest + 0.35)) continue;
      const centerD1 = threat ? distH(p, threat) : Infinity;
      const radial = Number.isFinite(centerD0) && Number.isFinite(centerD1) ? centerD1 - centerD0 : 0;
      if (radial < -0.2) continue;
      const open = sightCounts(bot, p, pack, deps, false).open;
      const startOpen = sightCounts(bot, startPos, pack, deps, false).open;
      if (open > 2 && open > startOpen) continue;
      const bandPenalty = near < 4.5 ? (4.5 - near) * 0.55 : near > 6.5 ? (near - 6.5) * 0.8 : 0;
      const score = near * 1.3 + Math.max(0, radial) * 0.8 - bandPenalty - Math.abs(dy) * 0.4 - (Math.abs(dx) + Math.abs(dz) > 1 ? 0.08 : 0);
      if (!best || score > best.score) best = { x: x + 0.5, y, z: z + 0.5, score, nearest: near, radial, escape: true };
    }
  }
  return best;
}

function rotateEscapeAccept(bot, state, pack, target, deps, startPos, botNearest) {
  const threat = centroid(pack);
  const centerD0 = threat ? distH(startPos, threat) : Infinity;
  const startOpen = sightCounts(bot, startPos, pack, deps, false).open;
  return (cell) => {
    if (!cell) return false;
    if (!cellStandable(bot, cell.x, cell.y, cell.z, deps)) return false;
    if (Math.abs(Number(cell.y) - Math.floor(startPos.y)) > 1) return false;
    if (!v2CellDropSafe(bot, Math.floor(cell.x), Math.floor(cell.y), Math.floor(cell.z), deps)) return false;
    const p = center(cell);
    const near = nearestD(p, pack);
    if (!(near > botNearest + 0.35)) return false;
    const centerD1 = threat ? distH(p, threat) : Infinity;
    const radial = Number.isFinite(centerD0) && Number.isFinite(centerD1) ? centerD1 - centerD0 : 0;
    if (radial < -0.2) return false;
    if (!(dist3(p, target) < dist3(startPos, target) - 0.05)) return false;
    const open = sightCounts(bot, p, pack, deps, false).open;
    if (open > 2 && open > startOpen) return false;
    const policy = typeof deps.packApproachPolicy === "function"
      ? deps.packApproachPolicy(bot, target, {
          state,
          purpose: "v2-outward-escape",
          protective: true,
          peekReady: false,
          nextPos: p,
        })
      : { allowOpenChase: true };
    return policy?.allowOpenChase !== false;
  };
}

function rotateProbeAccept(bot, state, pack, target, deps, startPos) {
  return (cell) => {
    if (!cell) return false;
    if (!cellStandable(bot, cell.x, cell.y, cell.z, deps)) return false;
    if (Math.abs(Number(cell.y) - Math.floor(startPos.y)) > 1) return false;
    const p = center(cell);
    if (nearestD(p, pack) < 4.0) return false;
    if (!(dist3(p, target) < dist3(startPos, target) - 0.05)) return false;
    const policy = typeof deps.packApproachPolicy === "function"
      ? deps.packApproachPolicy(bot, target, {
          state,
          purpose: "v2-rotate-probe",
          protective: true,
          peekReady: false,
          nextPos: p,
        })
      : { allowOpenChase: true };
    return policy?.allowOpenChase !== false;
  };
}

async function rotateProbeStep(bot, state, v2, ctx, deps, pack) {
  const me = pos(bot?.entity?.position);
  if (!me) return { moved: false, reason: "no-position" };
  const botNearest = nearestD(me, pack);
  const escape = botNearest < 4.5 ? rotateEscapeTarget(bot, state, pack, deps, me) : null;
  if (botNearest < 4.5 && !escape) return { moved: false, reason: "no-outward-escape", escape: true };
  const target = escape || rotateProbeTarget(bot, v2, ctx, state, Date.now());
  if (!target) return { moved: false, reason: "sector-cooldown" };
  const threat = centroid(pack) || spawnerCenter(ctx.spawnerPos);
  if (threat && typeof deps.aimShield === "function") await deps.aimShield(bot, threat, { force: true }).catch(() => false);
  const deadline = Math.min(Number(ctx.deadline || Date.now() + 2400), Date.now() + 2400);
  if (typeof deps.blazeFarmMicroStep === "function") {
    const accept = escape
      ? rotateEscapeAccept(bot, state, pack, target, deps, me, botNearest)
      : rotateProbeAccept(bot, state, pack, target, deps, me);
    const micro = await deps.blazeFarmMicroStep(
      bot,
      ctx.mcData,
      target,
      deadline,
      accept,
      escape ? { v2ProtectiveStep: true } : null
    ).catch(() => ({ moved: false, reason: "probe-refused" }));
    return { moved: !!micro?.moved, reason: micro?.reason || "no-step", target, escape: !!escape };
  }
  if (!escape && typeof deps.fortressApproach === "function") {
    const dx = target.x - me.x;
    const dz = target.z - me.z;
    const len = Math.hypot(dx, dz) || 1;
    const nearTarget = { x: me.x + dx / len * 2, y: me.y, z: me.z + dz / len * 2 };
    const out = await deps.fortressApproach(bot, ctx.mcData, nearTarget, deadline, { allowBlazeContact: true, moveOnly: true }).catch(() => null);
    return { moved: out === "went", reason: out === "went" ? "approach" : bot?._lastFortressApproach?.reason || "approach-refused", target };
  }
  return { moved: false, reason: "no-microstep", target, escape: !!escape };
}

async function rotatePhase(bot, state, v2, ctx, deps, activation, reason = "rotate") {
  const now = Date.now();
  const meNow = pos(bot?.entity?.position);
  const spawnerC = spawnerCenter(ctx.spawnerPos);
  const closeRangeNow = () => v2InCloseRange(pos(bot?.entity?.position), spawnerC);
  const inCloseRange = v2InCloseRange(meNow, spawnerC);
  const scan = scanBlazeFarmV2Lanes(bot, state, { ...ctx, spawnerPos: ctx.spawnerPos, blazes: activation.pack, now }, deps);
  let lanes = scan.lanes || [];
  const override = v2DemoteOverride(bot, state, ctx.spawnerPos, deps, now);
  if (override.active) lanes = lanes.filter(localLaneUsable);
  if (finite(v2.lastFailedAngle)) {
    const strict = lanes.filter((lane) => angleDiff(lane.angle, v2.lastFailedAngle) >= 60);
    if (strict.length) lanes = strict;
  }
  if (!lanes.length && override.active) {
    if (state && typeof state === "object") {
      delete state._blazeFarmV2;
      state._blazeV2Backoff = { key: cellKey(ctx.spawnerPos), at: now, until: now + V2_FAR_BACKOFF_MS, reason: "local-override-no-lane" };
    }
    return null;
  }
  if (lanes.length) {
    selectLane(v2, lanes[0], now);
    rememberLaneEdge(state, ctx.spawnerPos, v2.lane);
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, los: lanes[0].losCount, nearest: lanes[0].nearest }, reason);
    return result(`blaze v2 rotate lane ${fmtCell(lanes[0].coverCell)}`);
  }
  if (!override.active) {
    const notch = await tryLocalPeekNotchStep(bot, state, v2, ctx, deps, activation, scan, now);
    if (notch) return notch;
  }
  if (!Number(v2.noLaneSince || 0)) v2.noLaneSince = now;
  logScanTelemetry(ctx, v2, scan, "rotate-no-lane");
  const activeMs = now - Number(v2.sessionStartedAt || now);
  const noProgressMs = now - Number(v2.lastProgressAt || v2.sessionStartedAt || now);
  const noLaneMs = now - Number(v2.noLaneSince || now);
  const probeN = Number(v2.probeN || 0);
  const probeRefuseN = Number(v2.probeRefuseN || 0);
  const noteProbeSectorFailure = (sector, why = "probe-refused") => {
    if (!sector) return null;
    if (!v2.probeSectorFail || typeof v2.probeSectorFail !== "object") v2.probeSectorFail = Object.create(null);
    const n = Number(v2.probeSectorFail[sector] || 0) + 1;
    v2.probeSectorFail[sector] = n;
    if (n < 3) return null;
    delete v2.probeSectorFail[sector];
    return v2NoteSectorCooldown(state, ctx.spawnerPos, sector, now, why);
  };
  const sectorFanExhausted = () => Object.keys(v2.probeVisitedSectors || {}).length >= 3 || v2ActiveSectorCooldownCount(state, ctx.spawnerPos, Date.now()) >= 3;
  const finishNoLane = () => {
    if (state && typeof state === "object") delete state._blazeFarmV2;
    if (!closeRangeNow()) {
      if (state && typeof state === "object") state._blazeV2Backoff = { key: cellKey(ctx.spawnerPos), at: now, until: now + V2_FAR_BACKOFF_MS, reason: "v2-no-viable-lane" };
      return null;
    }
    const visitedN = Object.keys(v2.probeVisitedSectors || {}).length;
    const cooledNow = v2ActiveSectorCooldownCount(state, ctx.spawnerPos, Date.now());
    const exhausted = Number(v2.lanesTried || 0) >= 3 || probeN >= ROTATE_PROBE_MAX || visitedN >= 3 || cooledNow >= 3;
    if (!exhausted) {
      if (state && typeof state === "object") state._blazeV2Backoff = { key: cellKey(ctx.spawnerPos), at: now, until: now + V2_SECTOR_COOLDOWN_MS, reason: "sector-cooldown" };
      return result("blaze v2 sector cooldown reason=v2-no-viable-lane");
    }
    if (typeof deps.demoteSpawner === "function") deps.demoteSpawner(ctx.spawnerPos, DEMOTE_TTL_MS, "v2-no-viable-lane", "spawner");
    return result("blaze v2 rotate lane demote reason=v2-no-viable-lane");
  };
  if (!inCloseRange || Number(v2.lanesTried || 0) >= 3 || probeN >= ROTATE_PROBE_MAX || noLaneMs >= ROTATE_NO_LANE_MS || activeMs >= DEMOTE_IDLE_MS || noProgressMs >= DEMOTE_IDLE_MS) {
    return finishNoLane();
  }
  const beforePos = pos(bot?.entity?.position);
  const beforeSector = beforePos && spawnerC ? sectorKey(angleDeg(spawnerC, beforePos)) : null;
  if (!v2.probeVisitedSectors || typeof v2.probeVisitedSectors !== "object") v2.probeVisitedSectors = Object.create(null);
  if (beforeSector && !v2.probeVisitedSectors[beforeSector]) v2.probeVisitedSectors[beforeSector] = 1;
  const probe = await rotateProbeStep(bot, state, v2, ctx, deps, activation.pack);
  const afterPos = pos(bot?.entity?.position);
  const moved = !!(probe?.moved && beforePos && afterPos && dist3(beforePos, afterPos) >= 0.4);
  v2.lastProbeAt = now;
  if (probe?.target) v2.lastProbeTarget = { x: Number(probe.target.x), y: Number(probe.target.y), z: Number(probe.target.z), angle: Number(probe.target.angle || 0), escape: probe.escape === true, at: now };
  if (moved) {
    const beforeHd = beforePos && spawnerC ? distH(beforePos, spawnerC) : Infinity;
    const afterHd = afterPos && spawnerC ? distH(afterPos, spawnerC) : Infinity;
    const sector = afterPos && spawnerC ? sectorKey(angleDeg(spawnerC, afterPos)) : null;
    if (!v2.probeVisitedSectors || typeof v2.probeVisitedSectors !== "object") v2.probeVisitedSectors = Object.create(null);
    const visits = sector ? Number(v2.probeVisitedSectors[sector] || 0) : 0;
    const bestHd = finite(v2.probeBestHd) ? Number(v2.probeBestHd) : beforeHd;
    const hdImproved = afterHd < Math.min(beforeHd, bestHd) - 0.15;
    if (sector) v2.probeVisitedSectors[sector] = visits + 1;
    if (afterHd < bestHd - 0.15) v2.probeBestHd = afterHd;
    else if (!finite(v2.probeBestHd)) v2.probeBestHd = beforeHd;
    const pingPong = visits > 0 && !hdImproved;
    if (!pingPong) {
      v2.probeN = probeN + 1;
      v2.probeRefuseN = 0;
      v2.lastProgressAt = now;
      return result(probe?.escape ? `blaze v2 rotate probe escape ${fmtCell(probe.target)}` : `blaze v2 rotate probe ${fmtCell(probe.target)}`);
    }
    v2.probePingPongN = Number(v2.probePingPongN || 0) + 1;
    v2.probeRefuseN = probeRefuseN + 1;
    {
      const cooled = noteProbeSectorFailure(sector || beforeSector, "ping-pong");
      if (cooled) {
        if (sectorFanExhausted()) return finishNoLane();
        return result("blaze v2 sector cooldown reason=ping-pong");
      }
    }
    return result("blaze v2 rotate probe hold reason=ping-pong");
  }
  const reasonText = String(probe?.reason || "no-step");
  const safetyHold = /^(pack-close|combat-interrupt|fire-interrupt|fireball-interrupt|hurt-interrupt|blaze-close|melee-close|sector-cooldown)$/.test(reasonText);
  const nextRefuseN = safetyHold ? probeRefuseN : probeRefuseN + 1;
  v2.probeRefuseN = nextRefuseN;
  if (!safetyHold) {
    const probeSector = probe?.target?.sector || (probe?.target && spawnerC ? sectorKey(angleDeg(spawnerC, probe.target)) : null);
    const failSector = probeSector || beforeSector;
    const cooled = noteProbeSectorFailure(failSector, reasonText);
    if (cooled) {
      if (sectorFanExhausted()) return finishNoLane();
      return result(`blaze v2 sector cooldown reason=${reasonText}`);
    }
  }
  return result(`blaze v2 rotate probe hold reason=${reasonText}`);
}


export async function blazeFarmV2Step(bot, state, ctx = {}, deps = {}) {
  const activation = blazeFarmV2Activation(bot, state, ctx, deps);
  if (!activation.active) return null;
  const now = Date.now();
  const v2 = ensureV2State(state, ctx.spawnerPos, now);
  activation.nearest = nearestD(bot?.entity?.position, activation.pack);
  const rod = safeRodDrop(bot, state, activation.pack, deps, v2);
  const lane = v2.lane;
  rememberV2WorkPos(state, ctx, v2);
  if (v2.phase !== BLAZE_V2_PHASE.SCAN && v2.phase !== BLAZE_V2_PHASE.ROTATE_LANE && !lane?.coverCell) {
    transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "lane-lost");
    return result("blaze v2 scan lane-lost");
  }
  if (rod?.drop && !rod.refused && v2.phase !== BLAZE_V2_PHASE.COLLECT) transition(v2, BLAZE_V2_PHASE.COLLECT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: rod.los, botPackD: rod.botPackD, rodPackD: rod.rodPackD }, "safe-rod");

  if (v2.phase === BLAZE_V2_PHASE.COLLECT) return await collectPhase(bot, state, v2, ctx, deps, activation, rod);

  if (v2.phase === BLAZE_V2_PHASE.ROTATE_LANE) return await rotatePhase(bot, state, v2, ctx, deps, activation, "lane-rotate");

  if (v2.phase === BLAZE_V2_PHASE.RETREAT) {
    v2.retreatAttempts = Number(v2.retreatAttempts || 0) + 1;
    const retreatAgeMs = now - Number(v2.phaseAt || now);
    const retreatLane = v2.lane && typeof v2.lane === "object" ? v2.lane : null;
    const targetCell = retreatLane?.coverCell || retreatLane?.retreatCell || null;
    if (!targetCell) {
      transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "retreat-no-cover");
      return result("blaze v2 scan retreat-no-cover");
    }
    const coverCell = cellOfPos(targetCell);
    const inRetreatCover = () => {
      const meNow = pos(bot?.entity?.position);
      return !!(meNow && coverCell && sameMoveCell(cellOfPos(meNow), coverCell));
    };
    const shieldActive = () => bot?._shieldUseActive === true && bot?.usingHeldItem !== false;
    const raiseRetreatShield = async () => {
      const threat = laneThreatPos(retreatLane, activation.pack) || pos(ctx?.spawnerPos);
      if (!threat || typeof deps?.aimShield !== "function") return shieldActive();
      const raised = await deps.aimShield(bot, threat, { force: true }).catch(() => false);
      return raised === true || shieldActive();
    };
    await raiseRetreatShield();
    if (!inRetreatCover() && retreatLane) {
      if (retreatLane.peekPath) await followPeekPath(bot, state, retreatLane, activation.pack, ctx, deps, "in").catch(() => null);
      if (!inRetreatCover()) await notchMoveToCell(bot, state, retreatLane, coverCell, activation.pack, ctx, deps).catch(() => ({ ok: false }));
    }
    const shieldOk = await raiseRetreatShield();
    const meAfter = pos(bot?.entity?.position);
    const returned = !!(meAfter && coverCell && sameMoveCell(cellOfPos(meAfter), coverCell));
    if (returned && shieldOk === true) {
      v2.retreatAttempts = 0;
      const deferred = applyRetreatNext(state, v2, ctx, activation, Date.now());
      if (deferred) return deferred.out;
      transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "retreat-cover");
      return result("blaze v2 retreat cover");
    }
    if (returned && shieldOk === false && bot?._shieldUseActive === true && bot?.usingHeldItem === false && v2.retreatAttempts >= 2) {
      v2.retreatAttempts = 0;
      const deferred = applyRetreatNext(state, v2, ctx, activation, Date.now());
      if (deferred) return deferred.out;
      transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "retreat-using-held-flake");
      return result("blaze v2 retreat cover");
    }
    if (!returned && retreatLane?.local === true && v2.localStrictFirst && !v2.retreatNext) {
      v2.localStrictRejectN = Number(v2.localStrictRejectN || 0) + 1;
      if (v2.localStrictRejectN >= 3) {
        recordLaneEdgeVeto(bot, state, ctx, retreatLane, activation?.pack, "local-strict-reject", deps);
        const failAt = Date.now();
        const override = v2DemoteOverride(bot, state, ctx?.spawnerPos, deps, failAt);
        blacklistLane(v2, failAt);
        if (override.active) {
          if (state && typeof state === "object") {
            delete state._blazeFarmV2;
            state._blazeV2Backoff = { key: override.key || cellKey(ctx?.spawnerPos), at: failAt, until: failAt + LOCAL_STRICT_BACKOFF_MS, reason: "local-strict-reject" };
          }
          return null;
        }
        transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "local-strict-reject");
        return result("blaze v2 rotate lane reason=local-strict-reject");
      }
      return result(`blaze v2 peek-hit cover reason=${v2.localStrictFirst.firstReason || "strict-reject"}`);
    }
    if (v2.retreatAttempts >= 4 || retreatAgeMs >= 5000) {
      v2.retreatAttempts = 0;
      const deferred = applyRetreatNext(state, v2, ctx, activation, now);
      if (deferred) return deferred.out;
      const override = v2DemoteOverride(bot, state, ctx.spawnerPos, deps, now);
      transition(v2, override.active ? BLAZE_V2_PHASE.SCAN : BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "retreat-timeout");
      return result("blaze v2 retreat timeout");
    }
    return result("blaze v2 retreat hold");
  }

  if (v2.phase === BLAZE_V2_PHASE.SCAN) {
    const scan = activation.scan || scanBlazeFarmV2Lanes(bot, state, { ...ctx, blazes: activation.pack, now }, deps);
    if (!scan.lanes.length) {
      const notch = await tryLocalPeekNotchStep(bot, state, v2, ctx, deps, activation, scan, now);
      if (notch) return notch;
      if (!Number(v2.noLaneSince || 0)) v2.noLaneSince = now;
      logScanTelemetry(ctx, v2, scan, "scan-no-lane");
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: scan.nearest, los: "?" }, scan.reason || "no-lane");
      return result("blaze v2 scan no-lane");
    }
    selectLane(v2, scan.lanes[0], now);
    rememberLaneEdge(state, ctx.spawnerPos, v2.lane);
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, los: scan.lanes[0].losCount, nearest: scan.lanes[0].nearest }, "lane-selected");
    return result(`blaze v2 scan lane=${fmtCell(scan.lanes[0].coverCell)} pack=${activation.denseCount} los=${scan.lanes[0].losCount}`);
  }

  if (v2.phase === BLAZE_V2_PHASE.PREPARE) {
    const me = pos(bot?.entity?.position);
    const node = currentLaneNode(lane) || synthLaneNode(lane);
    if (!node?.coverCell) {
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "prepare-node-lost");
      return result("blaze v2 rotate lane reason=prepare-node-lost");
    }
    const cover = center(node.coverCell);
    const coverD = me ? dist3(me, cover) : Infinity;
    const enteringStrike = laneNodeIsStrike(lane, node);
    const meCellPrepare = cellOfPos(me);
    const exactCoverArrived = !!(meCellPrepare && sameMoveCell(meCellPrepare, node.coverCell) && cellStandable(bot, meCellPrepare.x, meCellPrepare.y, meCellPrepare.z, deps) && v2CellDropSafe(bot, meCellPrepare.x, meCellPrepare.y, meCellPrepare.z, deps));
    const exactCoverRequired = lane?.local === true || !!lane?.peekPath;
    const arrived = enteringStrike ? strikeNodeArrived(me, node) : (exactCoverRequired ? exactCoverArrived : coverD <= 1.6);
    ensurePrepareTrack(lane, node, me, now);
    const timeoutMs = prepareTimeoutMs(lane);
    if (((now - Number(lane.nodeStartedAt || now)) > timeoutMs || Number(lane.nodeNoProgressN || 0) >= 3) && !arrived) {
      const stalled = Number(lane.nodeNoProgressN || 0) >= 3;
      if (stalled) recordLaneEdgeVeto(bot, state, ctx, lane, activation.pack, "prepare-stall", deps);
      blacklistLane(v2, now);
      const why = stalled ? "prepare-stall" : "prepare-timeout";
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, why);
      return result(`blaze v2 rotate lane reason=${why}`);
    }
    if (enteringStrike) {
      const gate = strikeEntryGate(bot, state, lane, node, activation.pack, deps, now);
      if (gate.screenRequired) {
        const screen = await buildPlannedScreen(bot, state, lane, activation.pack, ctx, deps);
        if (screen.done) {
          notePrepareProgress(lane, node, pos(bot?.entity?.position) || me, now, true);
          return result(`blaze v2 prepare strike screen +${screen.placed}`);
        }
        if (screen.reason === "verify-fail") recordLaneEdgeVeto(bot, state, ctx, lane, activation.pack, "screen-verify-fail", deps);
        blacklistLane(v2, now);
        transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, `strike-screen-${screen.reason || "failed"}`);
        return result(`blaze v2 rotate lane reason=strike-screen-${screen.reason || "failed"}`);
      }
      if (!gate.ok) {
        blacklistLane(v2, now);
        transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, `strike-${gate.reason || "unsafe"}`);
        return result(`blaze v2 rotate lane reason=strike-${gate.reason || "unsafe"}`);
      }
    }
    if (arrived) {
      notePrepareProgress(lane, node, me, now, true);
      const direct = sightCounts(bot, me, activation.pack, deps, false).open;
      if (direct <= 1 || (!enteringStrike && lane.screenBuilt)) {
        const target = contactTarget(bot, state, activation.pack, deps);
        transition(v2, target ? BLAZE_V2_PHASE.PEEK_HIT : BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: direct, nearest: activation.nearest }, "cover-ready");
        return result("blaze v2 prepare ready");
      }
      if (Array.isArray(lane.screenCells) && lane.screenCells.length) {
        const screen = await buildPlannedScreen(bot, state, lane, activation.pack, ctx, deps);
        if (screen.done) {
          notePrepareProgress(lane, node, pos(bot?.entity?.position) || me, now, true);
          return result(`blaze v2 prepare screen exact +${screen.placed}`);
        }
        if (screen.reason === "verify-fail") recordLaneEdgeVeto(bot, state, ctx, lane, activation.pack, "screen-verify-fail", deps);
        blacklistLane(v2, now);
        transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, los: direct, nearest: activation.nearest }, `screen-${screen.reason || "failed"}`);
        return result(`blaze v2 rotate lane reason=screen-${screen.reason || "failed"}`);
      }
      if (lane.buildable && typeof deps.blazeLosWall === "function") {
        const threat = laneThreatPos(lane, activation.pack) || ctx.spawnerPos;
        const wall = await deps.blazeLosWall(bot, threat, ctx.spawnerPos, state, Math.min(Number(ctx.deadline || Date.now() + 1400), Date.now() + 1400), {}).catch(() => false);
        if (wall) {
          markLaneScreenBuilt(lane);
          notePrepareProgress(lane, node, pos(bot?.entity?.position) || me, now, true);
          return result("blaze v2 prepare screen");
        }
      }
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, los: direct, nearest: activation.nearest }, "cover-exposed");
      return result("blaze v2 rotate lane reason=cover-exposed");
    }
    const micro = await microToCover(bot, state, lane, node.coverCell, activation.pack, ctx, deps, "prepare", {
      protective: true,
      purpose: enteringStrike ? "v2-strike-prepare" : "v2-covered-prepare",
      innerStrike: enteringStrike,
    });
    const afterMe = pos(bot?.entity?.position) || me;
    const progress = notePrepareProgress(lane, node, afterMe, now, false);
    if (micro?.moved && Number(progress.noProgressN || 0) < 3) return result(`blaze v2 prepare move ${fmtCell(node.coverCell)}`);
    lane.failN = Number(lane.failN || 0) + (micro?.moved ? 0 : 1);
    if (!micro?.moved && /cell-veto/.test(String(micro?.reason || ""))) recordLaneEdgeVeto(bot, state, ctx, lane, activation.pack, "cell-veto", deps);
    if (Number(progress.noProgressN || 0) >= 3 || lane.failN >= 2) {
      const stalled = Number(progress.noProgressN || 0) >= 3;
      recordLaneEdgeVeto(bot, state, ctx, lane, activation.pack, stalled ? "prepare-stall" : "prepare-no-path", deps);
      blacklistLane(v2, now);
      const why = stalled ? "prepare-stall" : (micro?.reason || "prepare-no-path");
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, why);
      return result(`blaze v2 rotate lane reason=${stalled ? "prepare-stall" : "prepare-no-path"}`);
    }
    return result(micro?.moved ? `blaze v2 prepare move ${fmtCell(node.coverCell)}` : `blaze v2 prepare hold reason=${micro?.reason || "no-step"}`);
  }

  if (v2.phase === BLAZE_V2_PHASE.BAIT) {
    const meBait0 = pos(bot?.entity?.position);
    const baitInCover = !!(meBait0 && lane?.coverCell && sameMoveCell(cellOfPos(meBait0), lane.coverCell));
    const exactBaitCoverRequired = lane?.local === true || !!lane?.peekPath;
    if (exactBaitCoverRequired && !baitInCover) {
      transition(v2, BLAZE_V2_PHASE.RETREAT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "bait-off-cover");
      return result("blaze v2 retreat off-cover");
    }
    const target = contactTarget(bot, state, activation.pack, deps);
    const localInfo = lane?.local === true ? localPeekTarget(bot, state, lane, activation.pack, deps) : null;
    const localTarget = localInfo?.target || null;
    if (target || localTarget) {
      lane.lastContactAt = now;
      v2.baitAdvanceN = 0;
      transition(v2, BLAZE_V2_PHASE.PEEK_HIT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, localTarget && !target ? "local-contact-window" : "contact-window");
      return await peekHitPhase(bot, state, v2, ctx, deps, activation);
    }
    const pressure = pressureNow(bot, state, activation.pack, deps);
    if (pressure.los === 0) {
      if (!Number(v2.baitNoContactSince || 0)) v2.baitNoContactSince = now;
    } else {
      v2.baitNoContactSince = 0;
    }
    const contactBase = Math.max(Number(v2.laneStartedAt || now), Number(v2.lastProgressAt || 0), Number(lane.lastContactAt || 0));
    const meNow = bot?.entity?.position;
    const atCover = !!(meNow && lane.coverCell && dist3(meNow, center(lane.coverCell)) <= 1.6);
    const sidePeekPending = pressure.los === 0 && lane.sidePeekDone !== true && atCover;
    if (pressure.pressure && pressure.reason !== "crossfire") return null;
    if (pressure.reason === "crossfire") {
      if (lane.coverCell) await microToCover(bot, state, lane, lane.coverCell, activation.pack, ctx, deps, "bait", { protective: true, purpose: "v2-bait-retreat" });
      return result("blaze v2 bait cover reason=crossfire");
    }
    if (pressure.los === 0 && lane.sidePeekDone !== true && atCover && now - Number(v2.baitNoContactSince || now) >= BAIT_SIDE_PEEK_MS) {
      const sidePeek = await baitSidePeekStep(bot, state, v2, ctx, deps, activation, lane, now);
      if (sidePeek) return sidePeek;
    }
    const noContactMs = now - contactBase;
    const nearestLive = meNow ? nearestD(meNow, activation.pack) : activation.nearest;
    const advanceDue = atCover && nearestLive >= 4.0 && nearestLive <= 9.0 && (lane.sidePeekDone === true || noContactMs >= BAIT_SIDE_PEEK_MS);
    if (advanceDue) {
      const advance = prepareBaitAdvance(bot, state, v2, ctx, deps, activation, lane, now);
      if (advance) return advance;
    }
    if (noContactMs >= BAIT_NO_CONTACT_MS && !sidePeekPending) {
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "bait-no-contact");
      return await rotatePhase(bot, state, v2, ctx, deps, activation, "bait-no-contact");
    }
    const edge = resolveEdgeTarget(bot, lane, activation.pack);
    if (edge?.position && typeof deps.aimShield === "function") await deps.aimShield(bot, edge.position, { force: true }).catch(() => false);
    const peek = lane.peekCell ? center(lane.peekCell) : null;
    const me = bot?.entity?.position;
    if (lane.sidePeekDone !== true && peek && me && dist3(me, peek) > 1.0 && edge?.position) {
      const edgeD = dist3(center(lane.coverCell), edge.position);
      if (edgeD >= 3.6 && edgeD <= 9.5) {
        const micro = await microToCover(bot, state, lane, lane.peekCell, activation.pack, ctx, deps, "bait", { protective: true, purpose: "v2-side-peek", sidePeek: true });
        if (micro?.moved) return result("blaze v2 bait peek");
      }
    }
    if (lane?.local === true) {
      const openN = Number(localInfo?.open ?? pressure.los ?? 0);
      let noTargetReason = localInfo?.reason || (target ? "ok" : "noTarget");
      if (!target && !localTarget) {
        if (!baitInCover) noTargetReason = "notInCover";
        else if (openN > 1) noTargetReason = "open>1";
        else if (!localInfo || localInfo.reason === "no-target") noTargetReason = "tooFar";
      }
      if (now - Number(v2.lastBaitReasonLogAt || 0) >= 2500) {
        v2.lastBaitReasonLogAt = now;
        ctx?.log?.(`[blaze-v2] bait-no-window reason=${noTargetReason} open=${openN} target=${target ? 1 : 0} local=${localTarget ? 1 : 0} cover=${baitInCover ? 1 : 0}`);
      }
    }
    return result("blaze v2 bait show");
  }


  if (v2.phase === BLAZE_V2_PHASE.PEEK_HIT) {
    return await peekHitPhase(bot, state, v2, ctx, deps, activation);
  }

  transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "unknown-phase");
  return result("blaze v2 scan reset");
}
