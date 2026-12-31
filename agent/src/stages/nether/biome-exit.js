import { Vec3 } from "vec3";
import { normalizeName } from "../../planner/snapshot.js";
const DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const AIR_RE = /^(air|cave_air|void_air)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|barrier)$/;
const ROCK_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks|crimson_nylium|warped_nylium|soul_sand|soul_soil)$/; const HARD_RE = /^(bedrock|barrier|obsidian|crying_obsidian|ancient_debris|respawn_anchor|spawner|nether_brick|nether_bricks|cracked_nether_bricks|chiseled_nether_bricks|gilded_blackstone|iron_bars|chain)$/;
const PIGLIN_BIOMES = new Set(["nether_wastes", "crimson_forest"]), NON_PIGLIN_BIOMES = new Set(["basalt_deltas", "soul_sand_valley", "warped_forest"]);
const LOG_MS = 10_000, LOCK_MS = 90_000, DIR_BAN_MS = 180_000, FAR_STEPS = [40, 52, 64, 76, 88], FAR_FINE = [44, 48, 56, 60], FAR_TTL_MS = 10_000, EXHAUST_MS = 600_000, MACRO_STALL_MS = 150_000, MACRO_DEEP_MS = 210_000, REAR_LOCK_MS = 15_000, STALL_EXTRA_MS = 45_000;
function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(Number(x)), Math.floor(Number(y)), Math.floor(Number(z)))); } catch { return null; } } function cellOf(value) { const raw = value && (value.position || value.pos || value); if (!raw) return null; const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z); return [x, y, z].every(Number.isFinite) ? { x, y, z } : null; }
function biomeNameOf(block, bot) {
  const raw = block?.biome; if (raw == null) return "";
  if (typeof raw === "string") return normalizeName(raw); if (typeof raw === "number") return normalizeName(bot?.registry?.biomes?.[raw]?.name ?? bot?.registry?.biomes?.[String(raw)]?.name);
  if (typeof raw === "object") { if (raw.name) return normalizeName(raw.name); const id = raw.id ?? raw.type; if (Number.isFinite(Number(id))) return normalizeName(bot?.registry?.biomes?.[id]?.name ?? bot?.registry?.biomes?.[String(id)]?.name); }
  return ""; }
export function isPiglinBiome(name) { return PIGLIN_BIOMES.has(normalizeName(name)); }
export function isNonPiglinBiome(name) { return NON_PIGLIN_BIOMES.has(normalizeName(name)); }
export function isChunkLoadedAt(bot, x, y, z) {
  const fx = Math.floor(Number(x)), fy = Math.floor(Number(y)), fz = Math.floor(Number(z)); if (![fx, fy, fz].every(Number.isFinite)) return false; const p = new Vec3(fx, fy, fz);
  try { if (typeof bot?.world?.getColumnAt === "function" && !bot.world.getColumnAt(p)) return false; } catch { return false; } try { return !!bot?.blockAt?.(p); } catch { return false; } }
export function detectNetherBiome(bot, pos) {
  const p = cellOf(pos || bot?.entity?.position); if (!p) return "unknown";
  const direct = biomeNameOf(blockAt(bot, p.x, p.y, p.z), bot); if (isPiglinBiome(direct) || isNonPiglinBiome(direct)) return direct;
  const counts = new Map(); let total = 0;
  for (const dx of [-6, -3, 0, 3, 6]) for (const dz of [-6, -3, 0, 3, 6]) for (const dy of [-2, -1, 0, 1, 2]) { const b = blockAt(bot, p.x + dx, p.y + dy, p.z + dz); if (!b) continue; const name = normalizeName(b.name); if (!name || AIR_RE.test(name)) continue; total += 1; counts.set(name, (counts.get(name) || 0) + 1); }
  if (!total) return "unknown";
  let crimson = 0, warped = 0, basalt = 0, basaltCore = 0, soul = 0;
  for (const [name, n] of counts) { if (/^(crimson_nylium|crimson_stem|shroomlight)$/.test(name)) crimson += n; if (/^(warped_nylium|warped_stem)$/.test(name)) warped += n; if (/^(basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|magma_block)$/.test(name)) basalt += n; if (/^(basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone)$/.test(name)) basaltCore += n; if (/^(soul_sand|soul_soil)$/.test(name)) soul += n; }
  if (crimson > 0) return "crimson_forest"; if (warped >= 3) return "warped_forest"; if (basalt / total >= 0.45) return "basalt_deltas"; if (soul / total >= 0.35) return "soul_sand_valley"; if ((counts.get("netherrack") || 0) / total >= 0.60 && basaltCore / total < 0.25) return "nether_wastes"; return "unknown";
}
function dirVec(dir) { if (!dir) return null; const dx = Math.sign(Number(dir.dx) || 0), dz = Math.sign(Number(dir.dz) || 0); return dx || dz ? { dx, dz } : null; }
function dirKey(dir) { return `${dir.dx},${dir.dz}`; }
function dirDot(a, b) { const ax = Number(a?.dx) || 0, az = Number(a?.dz) || 0, bx = Number(b?.dx) || 0, bz = Number(b?.dz) || 0, an = Math.hypot(ax, az), bn = Math.hypot(bx, bz); return an && bn ? (ax * bx + az * bz) / (an * bn) : 0; }
function dirUnit(dir) { const dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0), n = Math.hypot(dx, dz); return n ? { dx, dz, ux: dx / n, uz: dz / n } : null; }
function mapGet(m, k) { return m instanceof Map ? m.get(k) : m?.[k]; } function dirActive(map, dir, now) { return Number(mapGet(map, dirKey(dir))) > now; }
function dirExhausted(course, dir, now) { return Number(mapGet(course?.biomeExitExhaustedHeadings, dirKey(dir))) > now; }
function headingProj(me, origin, dir) { const d = dirUnit(dir), o = origin || me; return d && o ? ((me.x - Number(o.x)) * d.dx + (me.z - Number(o.z)) * d.dz) / Math.hypot(d.dx, d.dz) : 0; } function noteMacroProj(course, me, dir) { const d = dirUnit(dir); if (!d) return 0; const o = course.biomeExitMacroOrigin || me, cp = ((me.x - Number(o.x)) * d.dx + (me.z - Number(o.z)) * d.dz) / Math.hypot(d.dx, d.dz); if (!Number.isFinite(course.biomeExitMaxMacroProj) || cp > course.biomeExitMaxMacroProj) course.biomeExitMaxMacroProj = cp; return cp; }
function initHeadingMeta(course, me, now, dir, keepBans = false) { if (!course || typeof course !== "object") return; course.biomeExitHeadingStartedAt = now; course.biomeExitHeadingProgressAt = now; course.biomeExitHeadingBestProj = headingProj(me, course.biomeExitMacroOrigin, dir); course.biomeExitHeadingBans = keepBans ? Number(course.biomeExitHeadingBans || 0) : 0; }
function farPiglinBiomeRay(bot, me, course, now) {
  const none = () => { if (course && typeof course.biomeExitFarHint === "string") course.biomeExitFarHint = "none"; }; if (typeof bot?.world?.getColumnAt !== "function") { none(); return null; }
  const cache = course?._farBiomeCache, bans = course?.biomeExitBannedDirs, active = activeBanCount(bans, now); if (active >= 8) { none(); return null; }
  if (cache && now - Number(cache.at || 0) < FAR_TTL_MS && Math.hypot(me.x - Number(cache.x), me.z - Number(cache.z)) < 8) { if (!cache.dir) { none(); return null; } const cd = dirVec(cache.dir); if (cd && !dirActive(bans, cd, now) && !dirExhausted(course, cd, now) && (dirSafe(bot, me, cd) || nearDrySafe(bot, me, cd))) return cd; if (course) course._farBiomeCache = null; }
  let best = null, bestD = Infinity, sawMissing = false, scanned = false;
  for (const [dx, dz] of DIR8) { const dir = { dx, dz }; if (dirActive(bans, dir, now) || dirExhausted(course, dir, now)) continue; const u = dirUnit(dir);
    const probe = (r) => { const p = new Vec3(Math.round(me.x + u.ux * r), Math.round(me.y), Math.round(me.z + u.uz * r)); let col = null; try { col = bot.world.getColumnAt(p); } catch { col = null; } if (!col || typeof col.getBiome !== "function") { if (!col) sawMissing = true; return null; } let nm = ""; try { nm = biomeNameOf({ biome: col.getBiome(p) }, bot); } catch { nm = ""; } return nm; };
    let found = 0, sd = false; for (const r of FAR_STEPS) { const nm = probe(r); if (nm == null) continue; sd = true; scanned = true; if (!isPiglinBiome(nm)) continue; found = r; break; }
    if (!found && sd) for (const r of FAR_FINE) { const nm = probe(r); if (nm == null || !isPiglinBiome(nm)) continue; found = r; break; } if (found && (dirSafe(bot, me, dir) || (active < 8 && nearDrySafe(bot, me, dir))) && found < bestD) { bestD = found; best = dir; } }
  course._farBiomeCache = { x: me.x, z: me.z, at: now, dir: best ? { dx: best.dx, dz: best.dz } : null }; if (scanned || sawMissing || typeof course.biomeExitFarHint === "string") course.biomeExitFarHint = best ? `${best.dx},${best.dz}` : "none"; return best; }
function openOrCarve(b) { if (!b) return false; const name = normalizeName(b.name); if (HOT_RE.test(name)) return false; return b.boundingBox !== "block" || AIR_RE.test(name) ? true : ROCK_RE.test(name); }
function sideSupport(bot, x, y, z) { const a = blockAt(bot, x, y, z), b = blockAt(bot, x, y - 1, z); return [a, b].some((blk) => blk && blk.boundingBox === "block" && !HOT_RE.test(normalizeName(blk.name))); }
function nearDrySafe(bot, me, dir) {
  const x = Math.floor(me.x + dir.dx), y = Math.floor(me.y), z = Math.floor(me.z + dir.dz), feet = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z);
  if (!feet || !head) return false; if (HOT_RE.test(normalizeName(feet.name)) || HOT_RE.test(normalizeName(head.name)) || HARD_RE.test(normalizeName(feet.name)) || HARD_RE.test(normalizeName(head.name)) || !openOrCarve(head)) return false;
  if (feet.boundingBox === "block" && !openOrCarve(feet)) return false; for (let d = 1; d <= 3; d++) { const b = blockAt(bot, x, y - d, z); if (!b || HOT_RE.test(normalizeName(b.name))) return false; if (b.boundingBox === "block") return true; } return false;
}
function activeBanCount(bans, now) { let n = 0; if (bans instanceof Map) { for (const u of bans.values()) if (Number(u) > now) n += 1; } else if (bans && typeof bans === "object") { for (const k of Object.keys(bans)) if (Number(bans[k]) > now) n += 1; } return n; }
export function dirSafe(bot, me, dir) {
  for (let k = 1; k <= 4; k++) {
    const x = Math.floor(me.x + dir.dx * k), y = Math.floor(me.y), z = Math.floor(me.z + dir.dz * k), feet = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z); if (!feet || !head || !openOrCarve(head)) return false;
    if (!sideSupport(bot, x - dir.dz, y, z + dir.dx) && !sideSupport(bot, x + dir.dz, y, z - dir.dx)) return false;
    if (feet.boundingBox === "block") { const name = normalizeName(feet.name); if (HOT_RE.test(name) || /^(bedrock|obsidian|crying_obsidian)$/.test(name)) return false; continue; } if (HOT_RE.test(normalizeName(feet.name))) return false;
    let support = false; for (let d = 1; d <= 4 && !support; d++) { const b = blockAt(bot, x, y - d, z); if (!b) return false; if (HOT_RE.test(normalizeName(b.name))) return false; if (b.boundingBox === "block") support = true; } if (!support) return false;
  } return true;
}
function piglinBiomeDir(bot, me, maxDist = 32, course = null, now = Date.now(), opts = null) {
  let best = null, bestD = Infinity; const bans = course?.biomeExitBannedDirs;
  for (const [dx, dz] of DIR8) {
    const dir = { dx, dz }; if (bans instanceof Map && Number(bans.get(dirKey(dir))) > now) continue;
    let found = 0; for (let step = 4; step <= maxDist; step += 4) { const d = Math.hypot(dx * step, dz * step); if (d > 32.0) continue; const x = Math.floor(me.x + dx * step), z = Math.floor(me.z + dz * step), b = blockAt(bot, x, Math.floor(me.y), z) || blockAt(bot, x, Math.floor(me.y) - 1, z); if (b && isPiglinBiome(biomeNameOf(b, bot))) { found = d; break; } }
    if (!found) continue; if (!dirSafe(bot, me, dir)) { if (course) course._biomeExitBanCause = "hazard"; banBiomeExitDir(course, dir, now, opts); continue; } if (found < bestD) { bestD = found; best = dir; }
  } return best;
}
function dirScore(me, dir, course, prevDir = null) {
  let score = 0;
  for (const [key, w] of [["portalPos", 12], ["macroEscapeOrigin", 12], ["biomeExitMacroOrigin", 22], ["biomeExitOrigin", 12]]) { const o = course?.[key]; if (!o || !Number.isFinite(Number(o.x)) || !Number.isFinite(Number(o.z))) continue; const d0 = Math.hypot(me.x - o.x, me.z - o.z); if (d0 < 12) continue; const d1 = Math.hypot(me.x + dir.dx * 4 - o.x, me.z + dir.dz * 4 - o.z); score += d1 > d0 + 0.5 ? w : d1 < d0 - 0.5 ? -w : 0; }
  const cur = dirVec(course?.biomeExitDir) || dirVec(prevDir) || dirVec(course?._biomeExitPrevDir);
  if (cur) { const a = DIR8.findIndex(([x, z]) => x === cur.dx && z === cur.dz), b = DIR8.findIndex(([x, z]) => x === dir.dx && z === dir.dz); if (a >= 0 && b >= 0) { score -= Math.min(Math.abs(a - b), 8 - Math.abs(a - b)) * 1.5; if (dir.dx * cur.dx + dir.dz * cur.dz < -0.5) score -= 60; } }
  const macro = dirVec(course?.biomeExitMacroHeading); if (macro) score += 48 * dirDot(dir, macro);
  const hint = dirVec(course?._farBiomeHint); if (hint) score += 72 * dirDot(dir, hint); return score;
}
function resetBiomeMarchFields(course) { if (!course || typeof course !== "object") return; Object.assign(course, { biomeMarchBestProj: null, biomeMarchNoProgressTicks: 0, biomeMarchCarveStalls: 0, biomeMarchStuckAtProgress: 0, biomeMarchRecentCells: [], _biomeMarchAt: 0, _biomeMarchLastOk: undefined }); }
export function logBiomeExit(ctx, course, biome, dir, me, now, opts = {}) {
  if (!course || typeof course !== "object" || (Number(course._lastBiomeExitLogAt) > 0 && now - Number(course._lastBiomeExitLogAt) < LOG_MS)) return false;
  course._lastBiomeExitLogAt = now; const origin = course.biomeExitOrigin, dist = origin ? Math.hypot(me.x - Number(origin.x), me.z - Number(origin.z)) : 0, dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0), proj = origin && dir ? ((me.x - Number(origin.x)) * dx + (me.z - Number(origin.z)) * dz) / (Math.hypot(dx, dz) || 1) : 0;
  const msg = `[nether-route] biome-exit biome=${biome} dir=${dir ? `${dir.dx},${dir.dz}` : "none"} dist=${Math.round(dist)} proj=${Math.round(proj)} noProg=${Number(course.biomeMarchNoProgressTicks || 0)} mode=${opts.mode || course._biomeExitMode || "walk"}${typeof course.biomeExitFarHint === "string" ? ` far=${course.biomeExitFarHint}` : ""}`;
  if (typeof ctx?.log === "function") ctx.log(msg); else if (typeof opts?.log === "function") opts.log(msg); else if (typeof console?.log === "function") console.log(msg); return true;
}
export function banBiomeExitDir(course, dir, now = Date.now(), opts = null) {
  if (!course || typeof course !== "object") return; const d = dirVec(dir); if (!d) return;
  const cause = opts?.cause || course._biomeExitBanCause || "hazard", bans = course.biomeExitBannedDirs instanceof Map ? course.biomeExitBannedDirs : (course.biomeExitBannedDirs = new Map()); bans.set(dirKey(d), now + DIR_BAN_MS); course.biomeExitHeadingBans = Number(course.biomeExitHeadingBans || 0) + 1; const mp = opts?.me || course._biomeExitMe; if ((cause === "hazard" || cause === "bridge") && mp && Number.isFinite(Number(mp.x)) && Number.isFinite(Number(mp.z))) { const meta = course.biomeExitBanMeta instanceof Map ? course.biomeExitBanMeta : (course.biomeExitBanMeta = new Map()); meta.set(dirKey(d), { x: Number(mp.x), z: Number(mp.z), cause, at: now }); } else if (cause !== "hazard" && cause !== "bridge" && course.biomeExitBanMeta instanceof Map) course.biomeExitBanMeta.delete(dirKey(d));
  const cur = dirVec(course.biomeExitDir); if (cur && cur.dx === d.dx && cur.dz === d.dz) { course._biomeExitPrevDir = { dx: cur.dx, dz: cur.dz }; course.biomeExitDir = null; course.biomeExitDirLockedUntil = 0; resetBiomeMarchFields(course); }
  const logFn = opts?.ctx?.log || opts?.log || course._biomeExitLogFn;
  if (typeof logFn === "function") { const banLogs = course._biomeExitBanLogs instanceof Map ? course._biomeExitBanLogs : (course._biomeExitBanLogs = new Map()), banKey = dirKey(d) + ":" + cause, last = Number(banLogs.get(banKey) || 0); if (!(last > 0 && now - last < LOG_MS)) { banLogs.set(banKey, now); logFn(`[nether-route] biome-exit ban dir=${d.dx},${d.dz} cause=${cause} bans=${activeBanCount(bans, now)}/8`); } }
}
export function resetBiomeExitCourse(course) {
  if (!course || typeof course !== "object") return; resetBiomeMarchFields(course);
  Object.assign(course, { biomeExitDir: null, biomeExitDirLockedUntil: 0, biomeExitOrigin: null, biomeExitMacroOrigin: null, biomeExitMacroHeading: null, biomeExitLastBiome: null, _biomeExitPrevDir: null, _biomeExitMode: "walk", biomeExitHeadingStartedAt: 0, biomeExitHeadingProgressAt: 0, biomeExitHeadingBestProj: null, biomeExitHeadingBans: 0, biomeExitExhaustedHeadings: {}, _farBiomeCache: null, _farBiomeHint: null, _bridgeCluster: null, biomeExitMaxMacroProj: null, biomeExitDetourActiveUntil: 0, biomeExitBanMeta: new Map(), biomeExitFarHint: null });
}
function rotateBiomeMacroHeading(bot, me, course, now, oldH, reason, bans, opts) {
  const ex = course.biomeExitExhaustedHeadings && typeof course.biomeExitExhaustedHeadings === "object" ? course.biomeExitExhaustedHeadings : (course.biomeExitExhaustedHeadings = {}); for (const k of Object.keys(ex)) if (!(Number(ex[k]) > now)) delete ex[k]; ex[dirKey(oldH)] = now + EXHAUST_MS;
  const bansActive = activeBanCount(bans, now);
  const pickNew = () => { let best = null, bestScore = -Infinity; for (const [dx, dz] of DIR8) { const dir = { dx, dz }; if (Number(bans.get(dirKey(dir))) > now || Number(ex[dirKey(dir)]) > now) continue; const safe = dirSafe(bot, me, dir), dry = bansActive < 8 && nearDrySafe(bot, me, dir); if (!safe && !dry) continue; let sc = safe ? 10 : 0;
      for (const k of Object.keys(ex)) if (Number(ex[k]) > now) { const parts = k.split(","); if (dirDot(dir, { dx: Number(parts[0]), dz: Number(parts[1]) }) > 0.5) sc -= 90; } const d = dirDot(dir, oldH); if (d <= -0.5) sc += 55; else if (d <= 0.01) sc += 25; if (sc > bestScore) { bestScore = sc; best = dir; } } return best; };
  let newH = pickNew(); const activeEx = Object.keys(ex).filter((k) => Number(ex[k]) > now).length;
  if (!newH && activeEx >= 8) { for (const k of Object.keys(ex)) delete ex[k]; newH = pickNew(); } if (!newH) return null;
  course.biomeExitMacroHeading = { dx: newH.dx, dz: newH.dz }; course.biomeExitDir = { dx: newH.dx, dz: newH.dz }; course.biomeExitDirLockedUntil = now + LOCK_MS; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeExitMaxMacroProj = null; course.biomeExitDetourActiveUntil = 0; course.biomeExitBanMeta = new Map();
  course.biomeMarchOriginKey = `${me.x},${me.z}`; resetBiomeMarchFields(course); initHeadingMeta(course, me, now, newH);
  const exCount = Object.keys(ex).filter((k) => Number(ex[k]) > now).length, logFn = opts?.ctx?.log || opts?.log || course._biomeExitLogFn; if (typeof logFn === "function") logFn(`[nether-route] biome-exit macro-rotate from=${oldH.dx},${oldH.dz} to=${newH.dx},${newH.dz} reason=${reason} exhausted=${exCount}/8`); return newH;
}
export function ensureBiomeExitCourse(bot, state, course, biome, opts = {}) {
  if (!course || typeof course !== "object") return null;
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now(), me = cellOf(bot?.entity?.position); if (!me) return null; course._biomeExitMe = me;
  const noMacro = !course.biomeExitMacroOrigin; if (!course.portalPos && state?.portalPos) course.portalPos = state.portalPos; if (noMacro && isNonPiglinBiome(biome)) course.biomeExitMacroOrigin = { x: me.x, y: me.y, z: me.z };
  const bans = course.biomeExitBannedDirs instanceof Map ? course.biomeExitBannedDirs : (course.biomeExitBannedDirs = new Map()), meta = course.biomeExitBanMeta instanceof Map ? course.biomeExitBanMeta : (course.biomeExitBanMeta = new Map()); for (const [k, until] of bans) if (!(until > now)) { bans.delete(k); meta.delete(k); } for (const k of [...meta.keys()]) if (!(Number(bans.get(k)) > now)) meta.delete(k);
  const mAct = activeBanCount(bans, now); if (mAct < 8 && meta.size) for (const [k, m] of meta) { const until = Number(bans.get(k)), parts = k.split(","), d = dirVec({ dx: Number(parts[0]), dz: Number(parts[1]) }), u = d && dirUnit(d); if (!(until > now)) { meta.delete(k); continue; } if (!u || !m || (m.cause !== "hazard" && m.cause !== "bridge")) continue;
    const dx = me.x - Number(m.x), dz = me.z - Number(m.z); if (!(m.cause === "bridge" && Math.hypot(dx, dz) < 6) && (Math.abs(dx * u.uz - dz * u.ux) >= 4 || Math.hypot(dx, dz) >= 12) && (dirSafe(bot, me, d) || nearDrySafe(bot, me, d))) { bans.delete(k); meta.delete(k); course._farBiomeCache = null; course.biomeExitDirLockedUntil = 0; } }
  if (course.biomeExitLastBiome !== biome || !course.biomeExitOrigin) { course.biomeExitLastBiome = biome; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; course._biomeExitMode = "walk"; resetBiomeMarchFields(course); if (opts.resetDir === true) { course.biomeExitDir = null; course.biomeExitDirLockedUntil = 0; } }
  const visible = piglinBiomeDir(bot, me, 32, course, now, opts);
  if (visible) {
    if (!course.biomeExitDir || Number(course.biomeExitDir.dx) !== visible.dx || Number(course.biomeExitDir.dz) !== visible.dz) { if (course.biomeExitDir) course._biomeExitPrevDir = { dx: Number(course.biomeExitDir.dx) || 0, dz: Number(course.biomeExitDir.dz) || 0 }; course.biomeExitDir = { ...visible }; course.biomeExitDirLockedUntil = now + LOCK_MS; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; course._biomeExitTier = "tier1"; resetBiomeMarchFields(course); }
    const vm = dirVec(course.biomeExitMacroHeading); if (!vm || dirDot(vm, visible) < 0.65) { course.biomeExitMacroHeading = { dx: visible.dx, dz: visible.dz }; course.biomeExitMaxMacroProj = null; initHeadingMeta(course, me, now, visible); } noteMacroProj(course, me, dirVec(course.biomeExitMacroHeading)); course._farBiomeHint = null; course.biomeExitFarHint = "none"; logBiomeExit(opts.ctx, course, biome, course.biomeExitDir, me, now, opts); return course.biomeExitDir;
  }
  let cur = dirVec(course.biomeExitDir), curKey = cur ? dirKey(cur) : null, macro = dirVec(course.biomeExitMacroHeading), curSafe = cur ? dirSafe(bot, me, cur) : false;
  if (cur && !course.biomeExitMacroHeading && noMacro && Number(course.biomeExitDirLockedUntil || 0) > now && !(Number(bans.get(curKey)) > now) && isNonPiglinBiome(biome)) { course.biomeExitMacroHeading = { dx: cur.dx, dz: cur.dz }; macro = dirVec(course.biomeExitMacroHeading); }
  if (macro) { if (!(Number(course.biomeExitHeadingStartedAt) > 0) || !Number.isFinite(Number(course.biomeExitHeadingProgressAt)) || !Number.isFinite(Number(course.biomeExitHeadingBestProj))) initHeadingMeta(course, me, now, macro, true);
    else { const hp = headingProj(me, course.biomeExitMacroOrigin, macro); if (hp >= Number(course.biomeExitHeadingBestProj) + 12) { course.biomeExitHeadingBestProj = hp; course.biomeExitHeadingProgressAt = now; } } }
  const farHint = farPiglinBiomeRay(bot, me, course, now); course._farBiomeHint = farHint ? { dx: farHint.dx, dz: farHint.dz } : null;
  const farSteer = !!farHint && (!macro || dirDot(macro, farHint) < 0.65); if (farSteer) { course.biomeExitMacroHeading = { dx: farHint.dx, dz: farHint.dz }; macro = dirVec(course.biomeExitMacroHeading); course.biomeExitMaxMacroProj = null; initHeadingMeta(course, me, now, macro); }
  const cp = macro ? noteMacroProj(course, me, macro) : 0, retreated = !!macro && Number.isFinite(course.biomeExitMaxMacroProj) && cp <= course.biomeExitMaxMacroProj - 12, stMeta = macro ? meta.get(dirKey(macro)) : null, stallMs = MACRO_STALL_MS + (Number(course.biomeExitDetourActiveUntil || 0) > now && stMeta && (stMeta.cause === "hazard" || stMeta.cause === "bridge") && macro && Number(bans.get(dirKey(macro))) > now ? STALL_EXTRA_MS : 0), farAdv = farSteer ? farHint : null;
  { const farHint = farAdv; if (macro && !farHint && activeBanCount(bans, now) < 8) { const prog = Number(course.biomeExitHeadingProgressAt || now), started = Number(course.biomeExitHeadingStartedAt || now), banCount = Number(course.biomeExitHeadingBans || 0), deepOver = now - started >= MACRO_DEEP_MS; let reason = null; if (deepOver && stallMs > MACRO_STALL_MS) reason = "deep"; else if (now - prog >= stallMs) reason = "stall"; else if (deepOver) reason = "deep"; else if (banCount >= 6 && now - started >= 60_000) reason = "bans";
    if (reason) { const newH = rotateBiomeMacroHeading(bot, me, course, now, macro, reason, bans, opts); if (newH) { macro = dirVec(course.biomeExitMacroHeading); cur = dirVec(course.biomeExitDir); curKey = cur ? dirKey(cur) : null; curSafe = cur ? dirSafe(bot, me, cur) : false; } } } }
  if (macro && cur && Number(course.biomeMarchBestProj) >= 20 && dirDot(cur, macro) < 0.9 && !(Number(bans.get(dirKey(macro))) > now) && dirSafe(bot, me, macro)) { const oldO = course.biomeExitOrigin, moved = !oldO || Math.hypot(oldO.x - me.x, oldO.z - me.z) >= 12; course._biomeExitPrevDir = { dx: cur.dx, dz: cur.dz }; course.biomeExitDir = { dx: macro.dx, dz: macro.dz }; course.biomeExitDirLockedUntil = now + LOCK_MS; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; course._biomeExitTier = "tier1"; resetBiomeMarchFields(course); if (moved) course.biomeMarchBestProj = 0; logBiomeExit(opts.ctx, course, biome, course.biomeExitDir, me, now, opts); return course.biomeExitDir; }
  let locked = !!cur && Number(course.biomeExitDirLockedUntil || 0) > now && !(Number(bans.get(curKey)) > now);
  if (locked && cur) { const frontOpen = !!macro && dirDot(cur, macro) < -0.01 && (retreated || DIR8.some(([dx, dz]) => { const dir = { dx, dz }; return !(Number(bans.get(dirKey(dir))) > now) && dirDot(dir, macro) >= -0.01 && (dirSafe(bot, me, dir) || (activeBanCount(bans, now) < 8 && nearDrySafe(bot, me, dir))); })); if (frontOpen) locked = false; else if (curSafe || (activeBanCount(bans, now) < 8 && nearDrySafe(bot, me, cur))) { logBiomeExit(opts.ctx, course, biome, cur, me, now, opts); return cur; } else { course._biomeExitBanCause = "hazard"; banBiomeExitDir(course, cur, now, opts); cur = null; locked = false; } }
  const bansActive = activeBanCount(bans, now), cand = [];
  for (const [dx, dz] of DIR8) {
    const dir = { dx, dz }; if (Number(bans.get(dirKey(dir))) > now) continue;
    const front = !macro || dirDot(dir, macro) >= -0.01, narrow = !!macro && front && (dirDot(dir, macro) >= 0.65 || dirDot(dir, macro) < -0.01);
    const s = dirScore(me, dir, course, cur || dirVec(course._biomeExitPrevDir)), t1 = dirSafe(bot, me, dir), t2 = bansActive < 8 && !t1 && nearDrySafe(bot, me, dir);
    cand.push({ dir, s, front, narrow, tier: t1 ? 1 : t2 ? 2 : 0 });
  }
  const pickBest = (tier, frontOnly, narrowOnly) => { let best = null, bestScore = -Infinity; for (const c of cand) { if (c.tier !== tier || (frontOnly && !c.front) || (narrowOnly && !c.narrow)) continue; if (c.s > bestScore || (c.s === bestScore && !best)) { bestScore = c.s; best = c; } } return best; };
  const farCand = farHint ? cand.find((c) => c.dir.dx === farHint.dx && c.dir.dz === farHint.dz && c.tier > 0 && c.front) : null; const win = farCand || (macro ? (pickBest(1, true, true) || pickBest(2, true, true) || pickBest(1, true, false) || pickBest(2, true, false) || (retreated ? null : (pickBest(1, false, false) || pickBest(2, false, false)))) : (pickBest(1, true, false) || pickBest(2, true, false)));
  if (!win) { if (course.biomeExitDir) course._biomeExitPrevDir = dirVec(course.biomeExitDir); course.biomeExitDir = null; course.biomeExitDirLockedUntil = 0; course._biomeExitTier = "none"; logBiomeExit(opts.ctx, course, biome, null, me, now, opts); return null; }
  const picked = win.dir, same = !!cur && Number(cur.dx) === Number(picked.dx) && Number(cur.dz) === Number(picked.dz), prevPick = cur || dirVec(course._biomeExitPrevDir); if (prevPick) course._biomeExitPrevDir = { dx: prevPick.dx, dz: prevPick.dz };
  course.biomeExitDir = { ...picked }; course.biomeExitDirLockedUntil = now + (macro && dirDot(picked, macro) < -0.01 ? REAR_LOCK_MS : LOCK_MS); course._biomeExitMode = "walk"; course._biomeExitTier = win.tier === 1 ? "tier1" : "tier2";
  if (!course.biomeExitMacroHeading && isNonPiglinBiome(biome) && !same) { course.biomeExitMacroHeading = { dx: picked.dx, dz: picked.dz }; course.biomeExitMaxMacroProj = null; initHeadingMeta(course, me, now, picked); }
  if (!same) { const oldO = course.biomeExitOrigin, moved = !oldO || Math.hypot(oldO.x - me.x, oldO.z - me.z) >= 12; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; resetBiomeMarchFields(course); if (moved) course.biomeMarchBestProj = 0; }
  logBiomeExit(opts.ctx, course, biome, course.biomeExitDir, me, now, opts); return course.biomeExitDir;
}
