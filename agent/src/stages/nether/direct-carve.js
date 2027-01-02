import { Vec3 } from "vec3";
import { normalizeName } from "../../planner/snapshot.js";
import { blockAt, noteMacroCarve } from "./tunnel-recovery.js";
import { behindOrigin } from "./gold-route.js";
import { mostWornStonePickaxe, toolRemainingUses } from "../../core/equip.js";

const CARDS = [[1, 0], [-1, 0], [0, 1], [0, -1]], DYS = [0, 1, -1], NEIGHBORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const CARVE_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/;
const HARD_RE = /^(bedrock|barrier|obsidian|crying_obsidian|ancient_debris|respawn_anchor|spawner|nether_brick|nether_bricks|cracked_nether_bricks|chiseled_nether_bricks|gilded_blackstone|iron_bars|chain)$/;
const AIR_RE = /^(air|cave_air|void_air)$/, LAVA_FIRE_RE = /^(lava|flowing_lava|fire|soul_fire)$/, GOLD_AGGRO_RE = /^(nether_gold_ore|gilded_blackstone|gold_block|raw_gold_block|gold_ore|deepslate_gold_ore)$/;
const DRY_BAD_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/;
const nameOf = (b) => normalizeName(b?.name), solid = (b) => !!b && b.boundingBox === "block", finite = (v) => Number.isFinite(Number(v)); function nearLivePiglin(bot, p) { if (!p || !bot?.entities) return false; for (const e of Object.values(bot.entities)) { if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true) continue; const nm = normalizeName(e?.name ?? e?.displayName); if (nm !== "piglin" && nm !== "piglin_brute") continue; const hp = Number(e.health ?? e.hp); if (Number.isFinite(hp) && hp <= 0) continue; if (Math.hypot(Number(e.position.x) - Number(p.x), Number(e.position.y) - Number(p.y), Number(e.position.z) - Number(p.z)) <= 20) return true; } return false; }
const dryFloor = (b) => solid(b) && !DRY_BAD_RE.test(nameOf(b)), openCell = (b) => !!b && b.boundingBox !== "block" && !DRY_BAD_RE.test(nameOf(b));
const cellOf = (v) => { const r = v?.position || v?.pos || v; return r && finite(r.x) && finite(r.y) && finite(r.z) ? { x: Math.floor(Number(r.x)), y: Math.floor(Number(r.y)), z: Math.floor(Number(r.z)) } : null; };
const DIRECT_DIG_TIMEOUT_MS = 2200;
async function digWithTimeout(bot, blk) { let timer, res; try { res = await Promise.race([Promise.resolve().then(() => bot.dig(blk, true)).then(() => "ok", () => "error"), new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), DIRECT_DIG_TIMEOUT_MS); })]); if (res === "timeout") { try { bot.stopDigging?.(); } catch { /* stop best effort */ } } return res; } finally { clearTimeout(timer); } }
function isolatedCube(bot, me, e) {
  const p = e.position, tx = Number(p.x), ty = Number(p.y) + 0.6, tz = Number(p.z), cb = blockAt(bot, tx, ty, tz); if (!cb || cb.boundingBox === "block") return false;
  const ex = Number(me.x), ey = Number(me.y) + 1.5, ez = Number(me.z), dx = tx - ex, dy = ty - ey, dz = tz - ez, steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.5)), bk = `${Math.floor(ex)},${Math.floor(Number(me.y))},${Math.floor(ez)}`, ck = `${Math.floor(tx)},${Math.floor(ty)},${Math.floor(tz)}`;
  for (let i = 1; i < steps; i++) { const x = Math.floor(ex + dx * i / steps), y = Math.floor(ey + dy * i / steps), z = Math.floor(ez + dz * i / steps), k = `${x},${y},${z}`; if (k === bk || k === ck) continue; const b = blockAt(bot, x, y, z); if (!b) continue; if (b.boundingBox === "block") return true; }
  return false; } function standoffCube(bot, e, me, hp) { const p = me || bot?.entity?.position; if (!p || !bot || !e?.position) return false; if (!(bot._magmaStandoff instanceof Map)) bot._magmaStandoff = new Map(); const st0 = bot._magmaStandoff, now = Date.now(), hurtAt = Math.max(0, [bot?._combatReflex?._lastHurtAt, bot?._combatReflexInstance?._lastHurtAt, bot?._lastHurtAt, bot?._magmaStandoffHurtAt].reduce((m, v) => { const n = Number(v); return Number.isFinite(n) && n > m ? n : m; }, 0)); if ((hp > 0 && hp <= 12) || (hurtAt > 0 && now - hurtAt <= 4000)) { st0.clear(); return false; } const ex = Number(e.position.x), ey = Number(e.position.y), ez = Number(e.position.z), px = Number(p.x), py = Number(p.y), pz = Number(p.z); if (![ex, ey, ez, px, py, pz].every(Number.isFinite)) return false; const d = Math.hypot(ex - px, ey - py, ez - pz), key = e.id != null ? String(e.id) : `${Math.round(ex)},${Math.round(ey)},${Math.round(ez)}`; if (d <= 3.6 || d > 8.5) { st0.delete(key); return false; } for (const [k, st] of st0) if (now - Number(st?.lastSeenAt ?? 0) > 15000) st0.delete(k); let st = st0.get(key); if (st && hp < Number(st.lastHp ?? hp)) { st0.clear(); return false; } if (!st || Math.hypot(px - st.botPos.x, py - st.botPos.y, pz - st.botPos.z) > 3.5) { st0.set(key, { firstAt: now, lastSeenAt: now, botPos: { x: px, y: py, z: pz }, minCubeToAnchor: d, lastHp: hp }); return false; } const cubeToAnchor = Math.hypot(ex - st.botPos.x, ey - st.botPos.y, ez - st.botPos.z); if (cubeToAnchor < st.minCubeToAnchor - 0.75) { st.firstAt = now; st.minCubeToAnchor = cubeToAnchor; st.lastSeenAt = now; st.lastHp = hp; return false; } st.lastSeenAt = now; st.lastHp = hp; return now - st.firstAt >= 8000; }
export function combatYieldState(bot) {
  const res = { active: false, blocking: bot?._combatReflex?._blocking === true || bot?._combatReflexInstance?._blocking === true, visibleCombat: false, deadzone: false, combat: false, deadzoneCubes: [], cube: null }, me = bot?.entity?.position; if (res.blocking) { res.active = true; return res; }
  if (!me) return res; const hp = Number(bot?.health ?? 20), reach = hp <= 15 ? 8.5 : 6.5, combat = hp <= 15 ? 8.0 : 5.5; let bestD = Infinity;
  for (const e of Object.values(bot?.entities || {})) { if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true || e.metadata?.dead === true || (Number.isFinite(Number(e.health)) && Number(e.health) <= 0) || normalizeName(e?.name) !== "magma_cube") continue; const d = Math.hypot(Number(e.position.x) - Number(me.x), Number(e.position.y) - Number(me.y), Number(e.position.z) - Number(me.z)); if (d > reach || isolatedCube(bot, me, e) || standoffCube(bot, e, me, hp)) continue;
    res.active = true; if (d <= combat) { res.visibleCombat = true; res.combat = true; } else { res.deadzone = true; res.deadzoneCubes.push(e); } if (d < bestD) { bestD = d; res.cube = e; } }
  return res;
}
export function combatYieldActive(bot) { return combatYieldState(bot).active; }
function dirCliff(bot, nx, ny, nz, dx, dz) { const side = (sx, sz) => dryFloor(blockAt(bot, sx, ny, sz)) || dryFloor(blockAt(bot, sx, ny - 1, sz)); if (!side(nx - dz, nz + dx) && !side(nx + dz, nz - dx)) return true; for (let k = 1; k <= 2; k++) { const ax = nx + dx * k, az = nz + dz * k, feet = blockAt(bot, ax, ny, az); if (solid(feet)) continue; if (!dryFloor(blockAt(bot, ax, ny - 1, az))) return true; for (let d = 1; d <= 3; d++) { const below = blockAt(bot, ax, ny - 1 - d, az); if (LAVA_FIRE_RE.test(nameOf(below))) return true; if (solid(below) || !below) break; } } return false; }
export function directCarveKey(rec) { return `${Math.floor(Number(rec.x))},${Math.floor(Number(rec.y))},${Math.floor(Number(rec.z))}`; }
function emitLog(course, opts, key, throttleMs, msg, now) { if (!course || typeof course !== "object") return; if (Number(course[key]) > 0 && now - Number(course[key]) < throttleMs) return; course[key] = now; const log = typeof opts?.log === "function" ? opts.log : typeof console?.log === "function" ? console.log.bind(console) : null; if (log) log(msg); }
function neighborsLava(bot, x, y, z) { for (const [ax, ay, az] of NEIGHBORS) if (LAVA_FIRE_RE.test(nameOf(blockAt(bot, x + ax, y + ay, z + az)))) return true; return false; }
function openFaceCount(bot, rec) { let n = 0; for (const [ax, ay, az] of NEIGHBORS) if (AIR_RE.test(nameOf(blockAt(bot, Number(rec.x) + ax, Number(rec.y) + ay, Number(rec.z) + az)))) n += 1; return n; }
function markVisited(course, pos, now) { if (!course || typeof course !== "object" || !pos) return; const map = (course.visitedSectors ||= {}); map[`${Math.floor(Number(pos.x) / 8)}_${Math.floor(Number(pos.z) / 8)}`] = now; for (const k of Object.keys(map)) if (now - Number(map[k] || 0) > 600_000) delete map[k]; }

export function noteGoldCommit(bot, course, rec, mode, opts = {}) {
  if (!course || typeof course !== "object" || !rec) return;
  const now = finite(opts.now) ? Number(opts.now) : Date.now(), me = opts.me || bot?.entity?.position || {}, d = Math.hypot(Number(rec.x) - Number(me.x), Number(rec.y) - Number(me.y), Number(rec.z) - Number(me.z));
  emitLog(course, opts, "_lastGoldCommitLogAt", 10_000, `[nether-route] gold-commit pos=${Math.floor(Number(rec.x))},${Math.floor(Number(rec.y))},${Math.floor(Number(rec.z))} d=${d.toFixed(1)} open=${openFaceCount(bot, rec)} mode=${mode}`, now);
}
export function directCarveHeld(bot, course, now = Date.now()) {
  const rec = course?.committedGoldTarget;
  if (!rec || typeof rec !== "object" || !finite(rec.x) || !finite(rec.y) || !finite(rec.z) || now - Number(rec.at || 0) > 120_000 || Number(course.goldTunnelBans?.[directCarveKey(rec)]) > now) return null;
  return nameOf(blockAt(bot, rec.x, rec.y, rec.z)) === "nether_gold_ore" ? rec : null; }
function walkReachableNear(bot, me, ore) {
  const sx = Math.floor(Number(me.x)), sy = Math.floor(Number(me.y)), sz = Math.floor(Number(me.z)), seen = new Set([`${sx},${sy},${sz}`]), queue = [{ x: sx, y: sy, z: sz }];
  const stand = (x, y, z) => dryFloor(blockAt(bot, x, y - 1, z)) && openCell(blockAt(bot, x, y, z)) && openCell(blockAt(bot, x, y + 1, z));
  for (let qi = 0; qi < queue.length && qi < 180; qi += 1) { const c = queue[qi]; if (Math.abs(c.y - ore.y) <= 3 && Math.hypot(c.x - ore.x, c.y - ore.y, c.z - ore.z) <= 4.2) return true;
    for (const [dx, dz] of CARDS) for (const dy of [0, -1, 1]) { const nx = c.x + dx, ny = c.y + dy, nz = c.z + dz, key = `${nx},${ny},${nz}`; if (!seen.has(key) && stand(nx, ny, nz)) { seen.add(key); queue.push({ x: nx, y: ny, z: nz }); } } }
  return false; }
const backtracks = (target, me, course) => !!target && ["macroEscapeOrigin", "portalPos"].some((k) => behindOrigin(target, me, course?.[k]));
function boreAxis(me, x, z) { const fx = Math.floor(Number(me.x)), fz = Math.floor(Number(me.z)), dx = Math.abs(x - fx) >= Math.abs(z - fz) ? Math.sign(x - fx) : 0, dz = dx ? 0 : Math.sign(z - fz); return { fx, fz, dx, dz, my: Math.floor(Number(me.y)) }; }
function boreGate(bot, me, state, rec, course) {
  if (!rec || !me) return null; const x = Math.floor(Number(rec.x)), y = Math.floor(Number(rec.y)), z = Math.floor(Number(rec.z)), my = Math.floor(Number(me.y)); if (![x, y, z].every(Number.isFinite) || y < 44 || Math.abs(y - my) > 4) return null; const d = Math.hypot(x + 0.5 - Number(me.x), y - Number(me.y), z + 0.5 - Number(me.z));
  if (d > 20.0 || backtracks(rec, me, course)) return null;
  const masked = !!(state && typeof state === "object" && state._goldRouteMaskedKeys && state._goldRouteMaskedKeys[`${x},${y},${z}`]);
  if (!masked && walkReachableNear(bot, me, { x, y, z })) return null;
  const { fx, fz, dx, dz } = boreAxis(me, x, z), abyss = !!(dx || dz) && (dirCliff(bot, fx + dx, my, fz + dz, dx, dz) || !dryFloor(blockAt(bot, fx + dx, my - 1, fz + dz))); return { x, y, z, d, abyss };
}
export function directCarveCliffed(bot, me, state, rec, course) { const t = boreGate(bot, me, state, rec, course); return !!t && t.abyss; }
export function directCarveBore(bot, me, state, rec, course) { const t = boreGate(bot, me, state, rec, course); return t && !t.abyss ? { x: t.x, y: t.y, z: t.z, d: t.d } : null; }
export function directCarveReady(bot, state, course, target) {
  const me = cellOf(bot?.entity?.position); if (!me || !target || backtracks(target, me, course)) return false; const flow = { lavaBlocked: false };
  for (const [dx, dz] of CARDS) for (const dy of DYS) if (evaluateDir(bot, me, dx, dz, dy, target, flow)) return true; return false; }
function noteGoldStall(course, target, now, lavaBlocked) {
  if (!course || typeof course !== "object") return false; const rec = course.committedGoldTarget; if (!rec || typeof rec !== "object" || (target && directCarveKey(target) !== directCarveKey(rec))) return false;
  rec.stalls = Number(rec.stalls || 0) + 1; if (rec.stalls < 4 && !lavaBlocked) return false; (course.goldTunnelBans ||= {})[directCarveKey(rec)] = now + 180_000; course.committedGoldTarget = null; return true; }
function evaluateDir(bot, me, dx, dz, dy, target, flow, climbPiglin = false, forbidGold = false, descendPiglin = false) {
  const nx = me.x + dx, ny = me.y + dy, nz = me.z + dz, descend = descendPiglin === true && dy === -1; if (dy === -1 && (descend ? ny < 36 : ny <= 46)) return null; if (dirCliff(bot, nx, ny, nz, dx, dz)) { if (dy === 0) flow.cliffBlocked = true; return null; } if (descend) { const under = blockAt(bot, nx, ny - 2, nz); if (!under) return null; if (neighborsLava(bot, nx, ny - 1, nz) || LAVA_FIRE_RE.test(nameOf(under))) { flow.lavaBlocked = true; return null; } if (!dryFloor(under) && !CARDS.some(([ax, az]) => !(ax === -dx && az === -dz) && dryFloor(blockAt(bot, nx + ax, ny - 1, nz + az)))) return null; }
  const closeAbove = !!target && Number(target.y) > me.y && Math.hypot(Number(target.x) - me.x, Number(target.y) - me.y, Number(target.z) - me.z) <= 10; if (dy === 1 && (ny >= 74 || (ny >= 68 && !closeAbove))) return null; if (!dryFloor(blockAt(bot, nx, ny - 1, nz))) { if (dy === 0) flow.cliffBlocked = true; return null; }
  const eye = { x: me.x + 0.5, y: me.y + 1.62, z: me.z + 0.5 }, cells = [[nx, ny, nz], [nx, ny + 1, nz]], carve = [];
  if (dy === 1) cells.push([me.x, me.y + 2, me.z]); if (dy === -1) cells.push([nx, me.y + 1, nz]); const climb = climbPiglin === true && dy === 1 && Math.floor(Number(me.y)) < 64 && ny <= 76; if (climb) { const okClimb = ([x, y, z]) => { const b = blockAt(bot, x, y, z); if (!b) return false; const nm = nameOf(b); if (LAVA_FIRE_RE.test(nm) || DRY_BAD_RE.test(nm)) return false; if (b.boundingBox === "block") { if (HARD_RE.test(nm)) { flow.hardBlocked = true; return false; } if (!CARVE_RE.test(nm)) return false; } else if (!AIR_RE.test(nm)) return false; return NEIGHBORS.every(([ax, ay, az]) => { const nb = blockAt(bot, x + ax, y + ay, z + az); return !!nb && !DRY_BAD_RE.test(nameOf(nb)); }); }; if (!cells.every(okClimb)) return null; }
  for (const [x, y, z] of cells) {
    if (neighborsLava(bot, x, y, z)) { flow.lavaBlocked = true; return null; } const b = blockAt(bot, x, y, z); if (!b) return null; const nm = nameOf(b);
    if (forbidGold && GOLD_AGGRO_RE.test(nm)) return null; if (LAVA_FIRE_RE.test(nm)) { flow.lavaBlocked = true; return null; } if (DRY_BAD_RE.test(nm)) return null; if (b.boundingBox !== "block" || AIR_RE.test(nm)) continue; if (HARD_RE.test(nm)) { flow.hardBlocked = true; return null; }
    if (!CARVE_RE.test(nm) || Math.hypot(x + 0.5 - eye.x, y + 0.5 - eye.y, z + 0.5 - eye.z) > 4.0) return null; carve.push({ x, y, z }); }
  if (dy === -1 && ny < 72 && (descend ? ny < 36 || !!(target && !(Number(target.y) < me.y)) : (target ? !(Number(target.y) < me.y && Number(target.y) >= 44) : !carve.some((c) => c.x === nx && c.y === ny && c.z === nz)))) return null;
  return carve.length ? (descend ? { dx, dz, dy, nx, ny, nz, carve, descend: true } : { dx, dz, dy, nx, ny, nz, carve }) : null;
}
function scoreDir(me, cand, target, course, now, pref) {
  const { dx, dz, dy, nx, ny, nz } = cand; let score = 0;
  if (target) { const gx = Number(target.x) - me.x, gy = Number(target.y) - (me.y + 1), gz = Number(target.z) - me.z, d0 = Math.hypot(gx, gy, gz), d1 = Math.hypot(Number(target.x) - (nx + 0.5), Number(target.y) - ny, Number(target.z) - (nz + 0.5)), step = d0 - d1, mainZ = Math.abs(Number(target.z) - me.z) > Math.abs(Number(target.x) - me.x), along = mainZ ? (dz ? (Math.sign(Number(target.z) - me.z) === dz ? 1 : -1) : 0) : (dx ? (Math.sign(Number(target.x) - me.x) === dx ? 1 : -1) : 0); score += step * 40 + (step > 0.05 ? 30 : -20) + along * (mainZ ? 35 : 20) - (along < 0 ? 25 : 0); }
  else { const sk = `${Math.floor(nx / 8)}_${Math.floor(nz / 8)}`, seen = course?.visitedSectors?.[sk], carved = course?.carvedSectors?.[sk]; if (seen && now - Number(seen) <= 600_000) score -= 4; if (carved && now - Number(carved.at || 0) <= 300_000 && Number(carved.count || 0) >= 3) score -= 6; if (Number(course?.bannedTunnelDirs?.[`${dx},${dz}`]) > now) score -= 20; if (pref && finite(pref.dx) && finite(pref.dz)) { const dot = dx * Math.sign(Number(pref.dx)) + dz * Math.sign(Number(pref.dz)); score += dot > 0 ? 14 + dot * 6 : -24; } if (course?.biomeExitBannedDirs instanceof Map && Number(course.biomeExitBannedDirs.get(`${dx},${dz}`)) > now) score -= 30; }
  for (const key of ["portalPos", "macroEscapeOrigin", "biomeExitOrigin"]) { const origin = course?.[key]; if (!origin || !finite(origin.x) || !finite(origin.z)) continue; const d0 = Math.hypot(me.x - Number(origin.x), me.z - Number(origin.z)), d1 = Math.hypot(nx - Number(origin.x), nz - Number(origin.z)); if (d0 >= 12 && d1 < d0) score -= 10; }
  return dy !== 0 ? score - 0.5 : score;
}
function columnPassable(bot, cand, me = null) { const { nx, ny, nz, dx, dz, dy } = cand; const ceil = dy !== 1 || !me || openCell(blockAt(bot, me.x, me.y + 2, me.z)), entry = dy !== -1 || (openCell(blockAt(bot, nx, ny + 2, nz)) && !neighborsLava(bot, nx, ny + 2, nz)), under = blockAt(bot, nx, ny - 2, nz), deep = cand.descend !== true || (!!under && !LAVA_FIRE_RE.test(nameOf(under)) && !neighborsLava(bot, nx, ny - 1, nz)); return ceil && entry && deep && openCell(blockAt(bot, nx, ny, nz)) && openCell(blockAt(bot, nx, ny + 1, nz)) && dryFloor(blockAt(bot, nx, ny - 1, nz)) && !neighborsLava(bot, nx, ny, nz) && !neighborsLava(bot, nx, ny + 1, nz) && !dirCliff(bot, nx, ny, nz, dx, dz); }
async function stepCell(bot, me, cand, opts) {
  const { nx, ny, nz, dy } = cand;
  if (!columnPassable(bot, cand, me)) return false;
  try { if (typeof bot.lookAt === "function") await bot.lookAt(new Vec3(nx + 0.5, ny + 1.62, nz + 0.5), true); } catch { /* look best effort */ }
  if (typeof bot.setControlState !== "function" || !columnPassable(bot, cand, me)) return false;
  const reached = () => { const p = bot?.entity?.position; return !!p && Math.floor(Number(p.x)) === nx && Math.floor(Number(p.z)) === nz && Math.abs(Math.floor(Number(p.y)) - ny) <= 1; };
  const limit = finite(opts?.stepWait) ? Math.max(0, Math.min(650, Number(opts.stepWait))) : 650;
  try { bot.setControlState("forward", true); if (dy === 1) bot.setControlState("jump", true);
    if (!reached() && limit > 0) { const deadline = Date.now() + limit; while (Date.now() < deadline && !reached()) { if (!columnPassable(bot, cand, me)) return false; await new Promise((resolve) => setTimeout(resolve, Math.min(16, Math.max(1, deadline - Date.now())))); } }
    return reached(); }
  finally { try { bot.setControlState?.("jump", false); bot.setControlState?.("forward", false); bot.clearControlStates?.(); } catch { /* controls best effort */ } }
}
function emitDirectLog(course, opts, dir, dug, stepped, mode, now) { emitLog(course, opts, "_lastDirectCarveLogAt", 5000, `[nether-route] direct-carve dir=${dir.dx},${dir.dy},${dir.dz} dug=${dug} stepped=${stepped ? 1 : 0} mode=${mode}`, now); }
async function holdLocked(bot, pick, fn) {
  const hadLock = Object.prototype.hasOwnProperty.call(bot, "_toolLock"), prevLock = bot._toolLock;
  try { bot._toolLock = true; try { await bot.equip?.(pick, "hand"); } catch { /* equip refused */ }
    const held = bot.heldItem; if (!held || normalizeName(held.name) !== "stone_pickaxe" || toolRemainingUses(held) <= 0) return null;
    return await fn(); }
  finally { if (hadLock || prevLock !== undefined) bot._toolLock = prevLock; else delete bot._toolLock; }
}
async function carveAndStep(bot, course, pick, me, cand, mode, opts, now, job) {
  let hardHit = false; const stepStart = job.stepStart;
  const dug = await holdLocked(bot, pick, async () => { let count = 0, attempts = job.attempts;
    for (const c of cand.carve) { if (attempts >= 2) break; if (attempts >= 1 && Date.now() - stepStart >= 2400) break;
      const held = bot.heldItem; if (!held || normalizeName(held.name) !== "stone_pickaxe" || toolRemainingUses(held) <= 0) break;
      if (neighborsLava(bot, c.x, c.y, c.z)) break; const live = blockAt(bot, c.x, c.y, c.z); if (!live || live.boundingBox !== "block") continue;
      if (HARD_RE.test(nameOf(live))) { hardHit = true; break; }
      if (!CARVE_RE.test(nameOf(live)) || (opts?.forbidGoldOre === true || (mode !== "gold" && nearLivePiglin(bot, opts?.me && finite(opts.me.x) && finite(opts.me.y) && finite(opts.me.z) ? opts.me : me))) && GOLD_AGGRO_RE.test(nameOf(live))) break; attempts += 1; job.attempts = attempts;
      const res = await digWithTimeout(bot, live); if (res !== "ok") break;
      const after = blockAt(bot, c.x, c.y, c.z); if (after != null) { if (!after || after.boundingBox === "empty" || AIR_RE.test(nameOf(after))) count += 1; }
      if (count >= 2) break; }
    return count; });
  if (dug === null) return { acted: false, dug: 0, stepped: false, reason: "direct-carve-held", mode };
  let stepped = false; if (dug > 0 && columnPassable(bot, cand, me)) stepped = await stepCell(bot, me, cand, opts);
  if (dug > 0) { noteMacroCarve(course, { x: cand.nx + 0.5, y: cand.ny, z: cand.nz + 0.5 }, dug, now); if (course && typeof course === "object") course._lastCarveAt = now; }
  if (dug > 0 || stepped) markVisited(course, stepped ? { x: cand.nx, y: cand.ny, z: cand.nz } : me, now);
  const acted = dug > 0 || stepped;
  if (acted) emitDirectLog(course, opts, { dx: cand.dx, dy: cand.dy, dz: cand.dz }, dug, stepped, mode, now);
  return { acted, dug, stepped, dir: { dx: cand.dx, dy: cand.dy, dz: cand.dz }, reason: acted ? "direct-carve" : hardHit ? "hard-block" : "direct-carve-dig", mode };
}
async function harvestReachGold(bot, state, course, pick, target, opts, now, job = null) {
  const raw = bot?.entity?.position, me = cellOf(raw);
  if (!me || !dryFloor(blockAt(bot, me.x, me.y - 1, me.z))) return { acted: false, dug: 0, stepped: false };
  const eye = { x: Number(raw.x), y: Number(raw.y) + 1.62, z: Number(raw.z) }, list = [], deadCubes = opts.ignoreDeadzoneYield === true ? (combatYieldState(bot).deadzoneCubes || []) : [];
  if (target && finite(target.x)) list.push(target);
  if (typeof bot?.findBlocks === "function") { try { for (const hit of bot.findBlocks({ matching: (b) => normalizeName(b?.name) === "nether_gold_ore", maxDistance: 5, count: 16 }) || []) { const p = cellOf(hit); if (p) list.push(p); } } catch { /* scan best effort */ } }
  let best = null;
  for (const p of list) {
    if (opts.forbidGoldOre === true || nameOf(blockAt(bot, p.x, p.y, p.z)) !== "nether_gold_ore" || neighborsLava(bot, p.x, p.y, p.z)) continue;
    const d = Math.hypot(p.x + 0.5 - eye.x, p.y + 0.5 - eye.y, p.z + 0.5 - eye.z), dx = p.x - me.x, dz = p.z - me.z, dy = p.y - me.y;
    if (d > 4.0 || Math.abs(dy) > 2 || (dy === -1 && p.y <= 46) || (deadCubes.length && deadCubes.some((c) => (p.x + 0.5 - Number(raw.x)) * (Number(c.position.x) - Number(raw.x)) + (p.z + 0.5 - Number(raw.z)) * (Number(c.position.z) - Number(raw.z)) > 0))) continue;
    if (!best || d < best.d) best = { p, d, cand: { nx: p.x, ny: p.y, nz: p.z, dx: Math.sign(dx), dz: Math.sign(dz), dy, adjacent: Math.abs(dx) + Math.abs(dz) === 1 && Math.abs(dy) <= 1 } };
  }
  if (!best) return { acted: false, dug: 0, stepped: false };
  const key = `${best.p.x},${best.p.y},${best.p.z}`; if (state && typeof state === "object") { if (state._oreFailBan && typeof state._oreFailBan === "object") delete state._oreFailBan[key];
    if (state.memory?.unreachableIronOres && typeof state.memory.unreachableIronOres === "object") delete state.memory.unreachableIronOres[key];
    if (state._goldRouteMaskedKeys && typeof state._goldRouteMaskedKeys === "object") delete state._goldRouteMaskedKeys[key]; }
  const dug = await holdLocked(bot, pick, async () => { if (neighborsLava(bot, best.p.x, best.p.y, best.p.z)) return 0; const live = blockAt(bot, best.p.x, best.p.y, best.p.z);
    if (nameOf(live) !== "nether_gold_ore") return 0; if (job) job.attempts += 1; const res = await digWithTimeout(bot, live); if (res !== "ok") { if (job && res === "timeout") job.timedOut = true; return 0; } const after = blockAt(bot, best.p.x, best.p.y, best.p.z); return after != null && (after.boundingBox === "empty" || AIR_RE.test(nameOf(after))) ? 1 : 0; });
  if (!dug) return { acted: false, dug: 0, stepped: false };
  let stepped = false; if (best.cand.adjacent && columnPassable(bot, best.cand, me)) stepped = await stepCell(bot, me, best.cand, opts);
  noteMacroCarve(course, { x: best.p.x + 0.5, y: best.p.y, z: best.p.z }, dug, now); if (course && typeof course === "object") course._lastCarveAt = now; markVisited(course, best.p, now);
  const dir = { dx: best.cand.dx, dy: best.p.y - me.y, dz: best.cand.dz };
  emitDirectLog(course, opts, dir, dug, stepped, "gold", now);
  return { acted: true, dug, stepped, dir, reason: "direct-carve-gold", mode: "gold" };
}
export async function directCarveStep(bot, state, course, opts = {}) {
  const ys = combatYieldState(bot), deadCubes = ys.deadzone && opts.ignoreDeadzoneYield === true ? (ys.deadzoneCubes && ys.deadzoneCubes.length ? ys.deadzoneCubes : ys.cube ? [ys.cube] : []) : [];
  if (ys.blocking || ys.visibleCombat || (ys.deadzone && opts.ignoreDeadzoneYield !== true)) return { acted: false, dug: 0, stepped: false, reason: "combat-yield" };
  const job = { stepStart: Date.now(), attempts: 0, timedOut: false };
  const mode = opts.mode === "gold" ? "gold" : opts.mode === "biome" || opts.mode === "piglin" || opts.mode === "retreat" ? opts.mode : "stall", now = finite(opts.now) ? Number(opts.now) : Date.now(), me = cellOf(opts.me || bot?.entity?.position), p = bot?.entity?.position || me, pf = (mode === "biome" || mode === "piglin") && opts.preferredDir ? { dx: Math.sign(Number(opts.preferredDir.dx) || 0), dz: Math.sign(Number(opts.preferredDir.dz) || 0) } : null, adx = Math.sign(Number(opts.alignDir?.dx) || 0), adz = Math.sign(Number(opts.alignDir?.dz) || 0); const pigPos = opts.me && finite(opts.me.x) && finite(opts.me.y) && finite(opts.me.z) ? opts.me : p, forbidGold = opts.forbidGoldOre === true || (mode !== "gold" && nearLivePiglin(bot, pigPos));
  const heldRec = course?.committedGoldTarget; if (heldRec && Number(heldRec.stalls || 0) >= 4) { (course.goldTunnelBans ||= {})[directCarveKey(heldRec)] = now + 180_000; course.committedGoldTarget = null; return { acted: false, dug: 0, stepped: false, reason: "gold-stall-ban" }; } if (!me || typeof bot?.blockAt !== "function") return { acted: false, dug: 0, stepped: false, reason: "direct-carve-no-position" };
  const pick = mostWornStonePickaxe(bot);
  if (!pick) { if (mode === "gold") noteGoldStall(course, opts.target, now, false); return { acted: false, dug: 0, stepped: false, reason: "direct-carve-no-pick" }; }
  if (typeof bot?.dig !== "function") return { acted: false, dug: 0, stepped: false, reason: "direct-carve-no-dig" };
  const target = opts.target && finite(opts.target.x) && finite(opts.target.y) && finite(opts.target.z) ? opts.target : null; const descend = opts.descendPiglin === true || (mode === "piglin" && !!target && Number(target.y) <= me.y - 1.5);
  if (target && backtracks(target, me, course)) return { acted: false, dug: 0, stepped: false, reason: "direct-carve-backtrack" };
  const pfDirs = pf ? (pf.dx && pf.dz ? [{ dx: pf.dx, dz: 0 }, { dx: 0, dz: pf.dz }] : [pf]) : [];
  let pfSafe = false, pfHard = false, pfHazard = false; for (const d of pfDirs) for (const dy of DYS) { const fl = { lavaBlocked: false, hardBlocked: false, cliffBlocked: false }; if (evaluateDir(bot, me, d.dx, d.dz, dy, target, fl, opts.climbPiglin === true, forbidGold, descend)) { pfSafe = true; break; } if (fl.hardBlocked) pfHard = true; if ((dy === 0 || (descend && dy === -1)) && (fl.lavaBlocked || fl.cliffBlocked)) pfHazard = true; }
  if (pfDirs.length && !pfSafe && pfHard) return { acted: false, dug: 0, stepped: false, reason: "hard-block", mode };
  if (mode === "gold") { const harvested = await harvestReachGold(bot, state, course, pick, target, opts, now, job); if (harvested.acted) return harvested;
    if (job.timedOut || Date.now() - job.stepStart >= 2400 || job.attempts >= 2) return { acted: false, dug: 0, stepped: false, reason: "direct-carve-dig", mode }; }
  const flow = { lavaBlocked: false, hardBlocked: false, cliffBlocked: false };
  let best = null;
  const pickBest = (allowBanned) => { for (const [dx, dz] of CARDS) for (const dy of DYS) { const bb = course?.biomeExitBannedDirs, pb = mode === "piglin" ? course?.piglinMarchDirBans : null; const banned = ((mode === "biome" || mode === "retreat") && Number(bb instanceof Map ? bb.get(`${dx},${dz}`) : bb?.[`${dx},${dz}`]) > now) || (mode === "piglin" && pb && Number(pb[`${dx},${dz}`]) > now); if (!allowBanned && banned) continue; if ((adx || adz) && dx * adx + dz * adz < 0) continue; if (deadCubes.length && deadCubes.some((c) => dx * (Number(c.position.x) - Number(p.x)) + dz * (Number(c.position.z) - Number(p.z)) > 0)) continue; const cand = evaluateDir(bot, me, dx, dz, dy, target, flow, opts.climbPiglin === true, forbidGold, descend); if (!cand) continue; cand.score = scoreDir(me, cand, target, course, now, opts.preferredDir); const pfx = Math.sign(Number(opts.preferredDir?.dx) || 0), pfz = Math.sign(Number(opts.preferredDir?.dz) || 0), climbAligned = (!pfx && !pfz) || cand.dx * pfx + cand.dz * pfz > 0; if (climbAligned) { if (opts.climbPiglin === true && cand.dy === 1 && Math.floor(Number(me.y)) < 56 && cand.ny <= 76) cand.score += 100; } if (mode === "piglin" && !!target && cand.dy === -1 && Number(target.y) <= me.y - 1.5) { const tdx = Math.sign(Number(target.x) - me.x), tdz = Math.sign(Number(target.z) - me.z); if ((!tdx && !tdz) || cand.dx * tdx + cand.dz * tdz > 0 || Math.hypot(Number(target.x) - me.x, Number(target.z) - me.z) <= 12) cand.score += 100; } if (!best || cand.score > best.score) best = cand; } };
  pickBest(false);
  if (!best && mode !== "retreat") pickBest(true);
  if (!best) { if (mode === "gold") noteGoldStall(course, target, now, flow.lavaBlocked); if (deadCubes.length) return { acted: false, dug: 0, stepped: false, reason: "combat-yield" }; return { acted: false, dug: 0, stepped: false, reason: flow.hardBlocked ? "hard-block" : "direct-carve-no-safe-dir", lavaBlocked: flow.lavaBlocked, hazard: pfDirs.length ? pfHazard : (flow.lavaBlocked === true || flow.cliffBlocked === true) }; }
  const result = await carveAndStep(bot, course, pick, me, best, mode, opts, now, job);
  if (!result.acted && mode === "gold") noteGoldStall(course, target, now, false);
  return result;
}
