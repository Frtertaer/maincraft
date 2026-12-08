export const BLAZE_V2_PHASE = Object.freeze({
  SCAN: "SCAN",
  PREPARE: "PREPARE",
  BAIT: "BAIT",
  PEEK_HIT: "PEEK_HIT",
  COLLECT: "COLLECT",
  ROTATE_LANE: "ROTATE_LANE",
});

const LANE_TTL_MS = 60000;
const PAUSE_RESET_MS = 45000;
const PREPARE_TIMEOUT_MS = 11000;
const BAIT_NO_CONTACT_MS = 25000;
const DEMOTE_IDLE_MS = 80000;
const DEMOTE_TTL_MS = 52000;
const CONTACT_RETRY_MS = 5200;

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
  return String(Math.round(((angle % 360) + 360) % 360 / 15));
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

function cellStandable(bot, x, y, z, deps = {}) {
  if (![x, y, z].every(finite)) return false;
  if (typeof deps.pathFloorOk === "function" && !deps.pathFloorOk(bot, x, y, z, { solidFloor: true })) return false;
  if (typeof deps.openCell === "function" && !deps.openCell(bot, x, y, z)) return false;
  if (typeof deps.blockAt === "function") {
    const isAir = deps.isAir || ((b) => !b || /^(air|cave_air|void_air)$/.test(b.name || ""));
    const hotKind = deps.hotKind || (() => null);
    const floor = deps.blockAt(bot, x, y - 1, z);
    const feet = deps.blockAt(bot, x, y, z);
    const head = deps.blockAt(bot, x, y + 1, z);
    if (hotKind(floor) || hotKind(feet) || hotKind(head)) return false;
    if (!floor || isAir(floor) || floor.boundingBox !== "block") return false;
    if ((feet && !isAir(feet) && feet.boundingBox === "block") || (head && !isAir(head) && head.boundingBox === "block")) return false;
  }
  return true;
}

function ownWallCell(state, x, y, z) {
  const box = state?._split5WallCells;
  if (!box || typeof box !== "object") return false;
  for (let dy = -2; dy <= 2; dy++) if (box[`${Math.floor(x)},${Math.floor(y + dy)},${Math.floor(z)}`]) return true;
  return false;
}

function findRetreatCell(bot, state, cover, pack, deps = {}) {
  const c = centroid(pack);
  const coverCenter = center(cover);
  const near0 = nearestD(coverCenter, pack);
  const d0 = c ? dist3(coverCenter, c) : Infinity;
  const los0 = sightCounts(bot, coverCenter, pack, deps, false).open;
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
        const los = sightCounts(bot, p, pack, deps, false).open;
        if (los > los0 + 1) continue;
        const score = (near - near0) * 1.8 + (dc - d0) - los * 0.4 - Math.abs(dy) * 0.3;
        if (!best || score > best.score) best = { x, y, z, score };
      }
    }
  }
  return best;
}

function findPeekCell(bot, state, cover, pack, deps = {}) {
  const cells = [];
  const cx = Math.floor(cover.x);
  const cy = Math.floor(cover.y);
  const cz = Math.floor(cover.z);
  for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
    for (const dy of [0, -1, 1]) cells.push({ x: cx + dx, y: cy + dy, z: cz + dz });
  }
  let best = null;
  for (const cell of cells) {
    if (!cellStandable(bot, cell.x, cell.y, cell.z, deps)) continue;
    const p = center(cell);
    const sight = sightCounts(bot, p, pack, deps, true);
    if (!sight.visible.length || sight.open > 2) continue;
    for (const hit of sight.visible) {
      if (!(hit.d <= 9.5)) continue;
      const others = sight.visible.filter((v) => v.blaze !== hit.blaze).length;
      const score = hit.d * 0.7 + others * 2.0 + sight.open * 0.8 + Math.abs(cell.y - cy) * 0.4 - (hit.status.partial ? 0.25 : 0);
      if (!best || score < best.score) best = { ...cell, score, edgeTarget: hit.blaze, losCount: sight.open, partial: !!hit.status.partial };
    }
  }
  return best;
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

export function scanBlazeFarmV2Lanes(bot, state, ctx = {}, deps = {}) {
  const me = pos(bot?.entity?.position);
  const spawnerPos = pos(ctx.spawnerPos);
  const now = Number(ctx.now || Date.now());
  if (!me || !spawnerPos) return { lanes: [], packCount: 0, denseCount: 0, nearest: Infinity, reason: "no-position" };
  const pack = Array.isArray(ctx.blazes) && ctx.blazes.length ? ctx.blazes.filter(validBlaze) : packList(bot, spawnerPos, deps);
  const denseCount = densePackCount(pack);
  if (denseCount < 3) return { lanes: [], packCount: pack.length, denseCount, nearest: nearestD(me, pack), reason: "loose-pack" };
  const v2 = state?._blazeFarmV2 && typeof state._blazeFarmV2 === "object" ? state._blazeFarmV2 : null;
  const sx = Math.floor(spawnerPos.x);
  const sy = Math.floor(spawnerPos.y);
  const sz = Math.floor(spawnerPos.z);
  const hasBuildMat = typeof deps.pickBridgeItem === "function" ? !!(deps.pickBridgeItem(bot, true) || deps.pickBridgeItem(bot, false)) : false;
  const lanes = [];
  const seen = new Set();
  const rejected = Object.create(null);
  const reject = (why) => { rejected[why] = Number(rejected[why] || 0) + 1; };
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
        if (v2 && laneBlacklisted(v2, angleDeg({ x: sx + 0.5, z: sz + 0.5 }, coverCenter), now)) { reject("blacklisted"); continue; }
        if (!cellStandable(bot, x, y, z, deps)) { reject("not-standable"); continue; }
        const nearest = nearestD(coverCenter, pack);
        if (!(nearest >= 3.5)) { reject("too-close"); continue; }
        const direct = sightCounts(bot, coverCenter, pack, deps, false);
        const natural = direct.open <= 1;
        const buildable = !natural && hasBuildMat && direct.open <= 3 && hd <= 8.7;
        if (!natural && !buildable) { reject("exposed"); continue; }
        const cover = { x, y, z };
        const retreatCell = findRetreatCell(bot, state, cover, pack, deps);
        if (!retreatCell) { reject("no-retreat"); continue; }
        const peekCell = findPeekCell(bot, state, cover, pack, deps);
        if (!peekCell) { reject("no-peek"); continue; }
        const laneAngle = angleDeg({ x: sx + 0.5, z: sz + 0.5 }, coverCenter);
        const travel = dist3(me, coverCenter);
        const sameLevel = Math.abs(y - sy) <= 1 ? 1 : 0;
        const score =
          (natural ? 8 : 3) +
          (2 - Math.min(direct.open, 2)) * 1.7 +
          Math.min(nearest, 7) * 0.35 +
          sameLevel * 1.2 -
          travel * 0.16 -
          Math.abs(dy) * 0.7 -
          radius * 0.05;
        lanes.push({
          key: `${sectorKey(laneAngle)}:${y}`,
          angle: laneAngle,
          coverCell: cover,
          peekCell: { x: peekCell.x, y: peekCell.y, z: peekCell.z },
          retreatCell,
          edgeTargetId: peekCell.edgeTarget?.id ?? null,
          edgePos: peekCell.edgeTarget?.position ? { x: peekCell.edgeTarget.position.x, y: peekCell.edgeTarget.position.y, z: peekCell.edgeTarget.position.z } : null,
          buildable,
          natural,
          losCount: direct.open,
          nearest,
          score,
        });
      }
    }
  }
  lanes.sort((a, b) => b.score - a.score);
  return { lanes, packCount: pack.length, denseCount, nearest: nearestD(me, pack), reason: lanes.length ? "lanes" : "no-viable-lane", rejected };
}

function spawnerCenter(spawnerPos) {
  const p = pos(spawnerPos);
  return p ? { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y), z: Math.floor(p.z) + 0.5 } : null;
}

function freshHurt(bot, now = Date.now()) {
  if (now - Number(bot?._lastHurtAt || 0) < 2500) return true;
  return Array.isArray(bot?._hurtTrail) && bot._hurtTrail.some((t) => Number.isFinite(t) && now - t < 2500);
}

export function blazeFarmV2Activation(bot, state, ctx = {}, deps = {}) {
  const now = Number(ctx.now || Date.now());
  const me = pos(bot?.entity?.position);
  const spawnerPos = pos(ctx.spawnerPos);
  if (!me || !spawnerPos) return { active: false, reason: "no-spawner" };
  const sc = spawnerCenter(spawnerPos) || spawnerPos;
  if (distH(me, sc) > 18 || Math.abs(me.y - sc.y) > 4) return { active: false, reason: "outside-zone" };
  const worn = [5, 6, 7, 8].map((slot) => bot?.inventory?.slots?.[slot]).filter(Boolean);
  const armor = typeof deps.armorPoints === "function" ? deps.armorPoints(worn) : 0;
  if (armor > 0) return { active: false, reason: "armored", armor };
  const pack = packList(bot, spawnerPos, deps);
  const denseCount = densePackCount(pack);
  if (denseCount < 3) return { active: false, reason: "loose-pack", packCount: pack.length, denseCount, armor };
  const hp = Number(bot?.health ?? 20);
  const food = Number(bot?.food ?? 20);
  const shield = typeof deps.hasShield === "function" ? deps.hasShield(bot) : false;
  const feetFire = typeof deps.feetFire === "function" ? deps.feetFire(bot) : false;
  const burning = typeof deps.botBurning === "function" ? deps.botBurning(bot) : false;
  if (!(hp >= 18 && food >= 16 && shield && !feetFire && !burning && !freshHurt(bot, now))) return { active: false, reason: "unsafe", packCount: pack.length, denseCount, armor };
  const key = cellKey(spawnerPos);
  if (state?._split5CampDemoteExit?.key === key) return { active: false, reason: "camp-demote-exit", packCount: pack.length, denseCount, armor };
  const demoted = state?._split5SpawnerDemoted;
  if (demoted && cellKey(demoted) === key && Number(demoted.until || 0) > now) return { active: false, reason: "demoted", packCount: pack.length, denseCount, armor };
  if (typeof deps.approachTargetDemoted === "function" && deps.approachTargetDemoted(bot, spawnerPos)) return { active: false, reason: "demoted", packCount: pack.length, denseCount, armor };
  if (now - Number(state?._split5CampContactAt || 0) < CONTACT_RETRY_MS) return { active: false, reason: "camp-contact-cooldown", packCount: pack.length, denseCount, armor };
  const existing = state?._blazeFarmV2 && typeof state._blazeFarmV2 === "object" && state._blazeFarmV2.spawnerKey === key;
  const needsScan = !existing || existing.phase === BLAZE_V2_PHASE.SCAN || existing.phase === BLAZE_V2_PHASE.ROTATE_LANE;
  const scan = needsScan ? scanBlazeFarmV2Lanes(bot, state, { ...ctx, spawnerPos, blazes: pack, now }, deps) : null;
  if (!existing && !scan?.lanes?.length) return { active: false, reason: "no-viable-lane", packCount: pack.length, denseCount, armor, scan };
  return { active: true, reason: "dense-pack", pack, packCount: pack.length, denseCount, armor, scan, spawnerKey: key };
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

function v2Log(ctx, v2, oldPhase, newPhase, metrics = {}, reason = "") {
  const now = Date.now();
  if (oldPhase === newPhase && now - Number(v2.lastDiagAt || 0) < 2000) return;
  v2.lastDiagAt = now;
  const lane = v2?.lane?.coverCell ? fmtCell(v2.lane.coverCell) : "none";
  ctx?.log?.(`[blaze-v2] ${oldPhase || "?"}->${newPhase || "?"} pack=${metrics.packCount ?? "?"} los=${metrics.los ?? "?"} nearest=${fmtM(metrics.nearest)}m lane=${lane} tried=${v2.lanesTried || 0} reason=${reason || metrics.reason || "phase"}`);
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

function selectLane(v2, lane, now) {
  v2.lane = { ...lane, failN: 0, selectedAt: now };
  v2.laneStartedAt = now;
  v2.hitsInLane = 0;
  v2.lanesTried = Number(v2.lanesTried || 0) + 1;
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

function contactTarget(bot, state, pack, deps = {}) {
  const me = bot?.entity?.position;
  if (!me) return null;
  const list = [];
  for (const blaze of pack || []) {
    if (!validBlaze(blaze)) continue;
    const centerD = dist3(me, blaze.position);
    if (!(centerD <= 4.0)) continue;
    const hitbox = typeof deps.hitboxDistance === "function" ? deps.hitboxDistance(bot, blaze) : centerD - 0.35;
    if (!(hitbox <= 3.4)) continue;
    const st = losStatus(bot, me, blaze.position, deps);
    const partial = typeof deps.partialLosPokeOk === "function" && deps.partialLosPokeOk(bot, state, blaze);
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

function moveAccept(bot, state, lane, pack, deps = {}) {
  return (cell) => {
    if (!cell) return false;
    const p = center(cell);
    const nearest = nearestD(p, pack);
    if (nearest < 3.2) return false;
    const direct = sightCounts(bot, p, pack, deps, false).open;
    const policy = typeof deps.packApproachPolicy === "function"
      ? deps.packApproachPolicy(bot, lane?.coverCell ? center(lane.coverCell) : p, {
          state,
          purpose: "v2-covered-prepare",
          protective: true,
          peekReady: direct <= 1 || lane?.natural === true,
          nextPos: p,
        })
      : { allowOpenChase: true };
    if (policy?.allowOpenChase === false) return false;
    return true;
  };
}

async function microToCover(bot, state, lane, targetCell, pack, ctx, deps, phaseName) {
  const deadline = Math.min(Number(ctx.deadline || Date.now() + 2200), Date.now() + 2200);
  const target = center(targetCell);
  if (typeof deps.aimShield === "function") {
    const threat = laneThreatPos(lane, pack);
    if (threat) await deps.aimShield(bot, threat, { force: true }).catch(() => false);
  }
  if (typeof deps.blazeFarmMicroStep !== "function") return { moved: false, reason: "no-microstep" };
  return await deps.blazeFarmMicroStep(
    bot,
    ctx.mcData,
    target,
    deadline,
    moveAccept(bot, state, lane, pack, deps)
  ).catch(() => ({ moved: false, reason: `${phaseName}-refused` }));
}

async function peekHitPhase(bot, state, v2, ctx, deps, activation) {
  const pack = activation.pack;
  const lane = v2.lane;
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
    if (lane?.coverCell) await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "peek-hit");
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
    v2.hitsInLane = Number(v2.hitsInLane || 0) + 1;
    const campRec = state?._split5CampNoContact;
    if (campRec && typeof campRec === "object") {
      campRec.n = 0;
      campRec.cycles = 0;
    }
    const after = pressureNow(bot, state, pack, deps);
    if (after.los >= 2 && lane?.coverCell) {
      transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: after.los, nearest: activation.nearest }, "post-hit-crossfire");
      await microToCover(bot, state, lane, lane.coverCell, pack, ctx, deps, "peek-hit");
    }
    return result("blaze v2 peek-hit poke");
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

function safeRodDrop(bot, state, pack, deps = {}) {
  const me = bot?.entity?.position;
  if (!me || typeof deps.rodDrops !== "function") return null;
  const hp = Number(bot?.health ?? 20);
  if (hp < 16) return null;
  const drops = deps.rodDrops(bot, state, 8) || [];
  for (const hit of drops) {
    const e = hit?.e;
    if (!e?.position || rodDropName(deps, e) !== "blaze_rod") continue;
    const d = dist3(me, e.position);
    if (!(d <= 8)) continue;
    let nearestToRod = Infinity;
    for (const blaze of pack || []) if (validBlaze(blaze)) nearestToRod = Math.min(nearestToRod, dist3(e.position, blaze.position));
    if ((pack?.length || 0) >= 3 && nearestToRod < 3.0) return { refused: true, drop: e, nearestToRod };
    if (!(nearestToRod >= 3.2)) continue;
    const mid = { x: me.x + (e.position.x - me.x) * 0.5, y: me.y + (e.position.y - me.y) * 0.5, z: me.z + (e.position.z - me.z) * 0.5 };
    const midLos = sightCounts(bot, mid, pack, deps, false).open;
    const endLos = sightCounts(bot, e.position, pack, deps, false).open;
    if (Math.max(midLos, endLos) <= 1 || nearestToRod >= 4.2) return { drop: e, d, nearestToRod, los: Math.max(midLos, endLos) };
  }
  return null;
}

async function collectPhase(bot, state, v2, ctx, deps, activation) {
  const rod = safeRodDrop(bot, state, activation.pack, deps);
  if (rod?.refused) {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, nearest: rod.nearestToRod, los: "?" }, "rod-inside-pack");
    return result("blaze v2 collect hold reason=rod-inside-pack");
  }
  if (!rod?.drop || typeof deps.pickupDrops !== "function") {
    transition(v2, BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "no-safe-rod");
    return result("blaze v2 collect hold");
  }
  const pickup = await deps.pickupDrops(bot, ctx.mcData, state, Math.min(Number(ctx.deadline || Date.now() + 2800), Date.now() + 2800)).catch(() => ({ tried: 0, picked: 0 }));
  if ((pickup?.picked || 0) > 0) {
    v2.lastProgressAt = Date.now();
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: rod.los }, "rod-collected");
    v2.laneStartedAt = Date.now();
    return result(`blaze v2 collect rod +${pickup.picked}`);
  }
  if ((pickup?.tried || 0) > 0) return result("blaze v2 collect rod");
  return result("blaze v2 collect hold");
}

async function rotatePhase(bot, state, v2, ctx, deps, activation, reason = "rotate") {
  const now = Date.now();
  const scan = scanBlazeFarmV2Lanes(bot, state, { ...ctx, spawnerPos: ctx.spawnerPos, blazes: activation.pack, now }, deps);
  let lanes = scan.lanes || [];
  if (finite(v2.lastFailedAngle)) {
    const strict = lanes.filter((lane) => angleDiff(lane.angle, v2.lastFailedAngle) >= 60);
    if (strict.length) lanes = strict;
  }
  if (lanes.length) {
    selectLane(v2, lanes[0], now);
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, los: lanes[0].losCount, nearest: lanes[0].nearest }, reason);
    return result(`blaze v2 rotate lane ${fmtCell(lanes[0].coverCell)}`);
  }
  const activeMs = now - Number(v2.sessionStartedAt || now);
  const noProgressMs = now - Number(v2.lastProgressAt || v2.sessionStartedAt || now);
  if (Number(v2.lanesTried || 0) >= 3 || activeMs >= DEMOTE_IDLE_MS || noProgressMs >= DEMOTE_IDLE_MS) {
    if (typeof deps.demoteSpawner === "function") deps.demoteSpawner(ctx.spawnerPos, DEMOTE_TTL_MS, "v2-no-viable-lane");
    if (state && typeof state === "object") delete state._blazeFarmV2;
    return result("blaze v2 rotate lane demote reason=v2-no-viable-lane");
  }
  transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.scan?.nearest, los: "?" }, "no-viable-lane");
  return result("blaze v2 rotate lane none reason=no-viable-lane");
}

export async function blazeFarmV2Step(bot, state, ctx = {}, deps = {}) {
  const activation = blazeFarmV2Activation(bot, state, ctx, deps);
  if (!activation.active) return null;
  const now = Date.now();
  const v2 = ensureV2State(state, ctx.spawnerPos, now);
  activation.nearest = nearestD(bot?.entity?.position, activation.pack);
  const rod = safeRodDrop(bot, state, activation.pack, deps);
  if (rod?.drop && v2.phase !== BLAZE_V2_PHASE.COLLECT) transition(v2, BLAZE_V2_PHASE.COLLECT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: rod.los }, "safe-rod");

  if (v2.phase === BLAZE_V2_PHASE.COLLECT) return await collectPhase(bot, state, v2, ctx, deps, activation);

  if (v2.phase === BLAZE_V2_PHASE.ROTATE_LANE) return await rotatePhase(bot, state, v2, ctx, deps, activation, "lane-rotate");

  if (v2.phase === BLAZE_V2_PHASE.SCAN) {
    const scan = activation.scan || scanBlazeFarmV2Lanes(bot, state, { ...ctx, blazes: activation.pack, now }, deps);
    if (!scan.lanes.length) {
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: scan.nearest, los: "?" }, scan.reason || "no-lane");
      return result("blaze v2 scan no-lane");
    }
    selectLane(v2, scan.lanes[0], now);
    transition(v2, BLAZE_V2_PHASE.PREPARE, ctx, { packCount: activation.packCount, los: scan.lanes[0].losCount, nearest: scan.lanes[0].nearest }, "lane-selected");
    return result(`blaze v2 scan lane=${fmtCell(scan.lanes[0].coverCell)} pack=${activation.denseCount} los=${scan.lanes[0].losCount}`);
  }

  const lane = v2.lane;
  if (!lane?.coverCell) {
    transition(v2, BLAZE_V2_PHASE.SCAN, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "lane-lost");
    return result("blaze v2 scan lane-lost");
  }

  if (v2.phase === BLAZE_V2_PHASE.PREPARE) {
    const me = bot?.entity?.position;
    const cover = center(lane.coverCell);
    const coverD = me ? dist3(me, cover) : Infinity;
    if (now - Number(v2.laneStartedAt || now) > PREPARE_TIMEOUT_MS && coverD > 1.6) {
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "prepare-timeout");
      return result("blaze v2 rotate lane reason=prepare-timeout");
    }
    if (coverD <= 1.6) {
      const direct = sightCounts(bot, me, activation.pack, deps, false).open;
      if (direct <= 1 || lane.screenBuilt) {
        const target = contactTarget(bot, state, activation.pack, deps);
        transition(v2, target ? BLAZE_V2_PHASE.PEEK_HIT : BLAZE_V2_PHASE.BAIT, ctx, { packCount: activation.packCount, los: direct, nearest: activation.nearest }, "cover-ready");
        return result("blaze v2 prepare ready");
      }
      if (lane.buildable && typeof deps.blazeLosWall === "function") {
        const threat = laneThreatPos(lane, activation.pack) || ctx.spawnerPos;
        const wall = await deps.blazeLosWall(bot, threat, ctx.spawnerPos, state, Math.min(Number(ctx.deadline || Date.now() + 1400), Date.now() + 1400), {}).catch(() => false);
        if (wall) {
          lane.screenBuilt = true;
          return result("blaze v2 prepare screen");
        }
      }
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, los: direct, nearest: activation.nearest }, "cover-exposed");
      return result("blaze v2 rotate lane reason=cover-exposed");
    }
    const micro = await microToCover(bot, state, lane, lane.coverCell, activation.pack, ctx, deps, "prepare");
    if (micro?.moved) return result(`blaze v2 prepare move ${fmtCell(lane.coverCell)}`);
    lane.failN = Number(lane.failN || 0) + 1;
    if (lane.failN >= 2) {
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, micro?.reason || "prepare-no-path");
      return result("blaze v2 rotate lane reason=prepare-no-path");
    }
    return result(`blaze v2 prepare hold reason=${micro?.reason || "no-step"}`);
  }

  if (v2.phase === BLAZE_V2_PHASE.BAIT) {
    const target = contactTarget(bot, state, activation.pack, deps);
    if (target) {
      transition(v2, BLAZE_V2_PHASE.PEEK_HIT, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "contact-window");
      return await peekHitPhase(bot, state, v2, ctx, deps, activation);
    }
    if (now - Number(v2.laneStartedAt || now) >= BAIT_NO_CONTACT_MS) {
      blacklistLane(v2, now);
      transition(v2, BLAZE_V2_PHASE.ROTATE_LANE, ctx, { packCount: activation.packCount, nearest: activation.nearest, los: "?" }, "bait-no-contact");
      return await rotatePhase(bot, state, v2, ctx, deps, activation, "bait-no-contact");
    }
    const pressure = pressureNow(bot, state, activation.pack, deps);
    if (pressure.pressure && pressure.reason !== "crossfire") return null;
    if (pressure.reason === "crossfire") {
      if (lane.coverCell) await microToCover(bot, state, lane, lane.coverCell, activation.pack, ctx, deps, "bait");
      return result("blaze v2 bait cover reason=crossfire");
    }
    const edge = resolveEdgeTarget(bot, lane, activation.pack);
    if (edge?.position && typeof deps.aimShield === "function") await deps.aimShield(bot, edge.position, { force: true }).catch(() => false);
    const peek = lane.peekCell ? center(lane.peekCell) : null;
    const me = bot?.entity?.position;
    if (peek && me && dist3(me, peek) > 1.0 && edge?.position) {
      const edgeD = dist3(center(lane.coverCell), edge.position);
      if (edgeD >= 3.6 && edgeD <= 9.5) {
        const micro = await microToCover(bot, state, lane, lane.peekCell, activation.pack, ctx, deps, "bait");
        if (micro?.moved) return result("blaze v2 bait peek");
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
