import { Vec3 } from "vec3";
import { normalizeName } from "../../planner/snapshot.js";
const DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const AIR_RE = /^(air|cave_air|void_air)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|barrier)$/;
const ROCK_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks|crimson_nylium|warped_nylium|soul_sand|soul_soil)$/; const HARD_RE = /^(bedrock|barrier|obsidian|crying_obsidian|ancient_debris|respawn_anchor|spawner|nether_brick|nether_bricks|cracked_nether_bricks|chiseled_nether_bricks|gilded_blackstone|iron_bars|chain)$/;
const PIGLIN_BIOMES = new Set(["nether_wastes", "crimson_forest"]), NON_PIGLIN_BIOMES = new Set(["basalt_deltas", "soul_sand_valley", "warped_forest"]);
const LOG_MS = 10_000, LOCK_MS = 90_000, DIR_BAN_MS = 180_000;
function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(Number(x)), Math.floor(Number(y)), Math.floor(Number(z)))); } catch { return null; } }
function cellOf(value) { const raw = value && (value.position || value.pos || value); if (!raw) return null; const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z); return [x, y, z].every(Number.isFinite) ? { x, y, z } : null; }
function biomeNameOf(block, bot) {
  const raw = block?.biome; if (raw == null) return "";
  if (typeof raw === "string") return normalizeName(raw);
  if (typeof raw === "number") return normalizeName(bot?.registry?.biomes?.[raw]?.name ?? bot?.registry?.biomes?.[String(raw)]?.name);
  if (typeof raw === "object") { if (raw.name) return normalizeName(raw.name); const id = raw.id ?? raw.type; if (Number.isFinite(Number(id))) return normalizeName(bot?.registry?.biomes?.[id]?.name ?? bot?.registry?.biomes?.[String(id)]?.name); }
  return "";
}
export function isPiglinBiome(name) { return PIGLIN_BIOMES.has(normalizeName(name)); }
export function isNonPiglinBiome(name) { return NON_PIGLIN_BIOMES.has(normalizeName(name)); }
export function isChunkLoadedAt(bot, x, y, z) {
  const fx = Math.floor(Number(x)), fy = Math.floor(Number(y)), fz = Math.floor(Number(z)); if (![fx, fy, fz].every(Number.isFinite)) return false; const p = new Vec3(fx, fy, fz);
  try { if (typeof bot?.world?.getColumnAt === "function" && !bot.world.getColumnAt(p)) return false; } catch { return false; }
  try { return !!bot?.blockAt?.(p); } catch { return false; }
}
export function detectNetherBiome(bot, pos) {
  const p = cellOf(pos || bot?.entity?.position); if (!p) return "unknown";
  const direct = biomeNameOf(blockAt(bot, p.x, p.y, p.z), bot); if (isPiglinBiome(direct) || isNonPiglinBiome(direct)) return direct;
  const counts = new Map(); let total = 0;
  for (const dx of [-6, -3, 0, 3, 6]) for (const dz of [-6, -3, 0, 3, 6]) for (const dy of [-2, -1, 0, 1, 2]) {
    const b = blockAt(bot, p.x + dx, p.y + dy, p.z + dz); if (!b) continue;
    const name = normalizeName(b.name); if (!name || AIR_RE.test(name)) continue; total += 1; counts.set(name, (counts.get(name) || 0) + 1);
  }
  if (!total) return "unknown";
  let crimson = 0, warped = 0, basalt = 0, basaltCore = 0, soul = 0;
  for (const [name, n] of counts) {
    if (/^(crimson_nylium|crimson_stem|shroomlight)$/.test(name)) crimson += n;
    if (/^(warped_nylium|warped_stem)$/.test(name)) warped += n;
    if (/^(basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|magma_block)$/.test(name)) basalt += n;
    if (/^(basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone)$/.test(name)) basaltCore += n;
    if (/^(soul_sand|soul_soil)$/.test(name)) soul += n;
  }
  if (crimson > 0) return "crimson_forest"; if (warped >= 3) return "warped_forest"; if (basalt / total >= 0.45) return "basalt_deltas"; if (soul / total >= 0.35) return "soul_sand_valley"; if ((counts.get("netherrack") || 0) / total >= 0.60 && basaltCore / total < 0.25) return "nether_wastes"; return "unknown";
}
function dirVec(dir) { if (!dir) return null; const dx = Math.sign(Number(dir.dx) || 0), dz = Math.sign(Number(dir.dz) || 0); return dx || dz ? { dx, dz } : null; }
function dirKey(dir) { return `${dir.dx},${dir.dz}`; }
function dirDot(a, b) { const ax = Number(a?.dx) || 0, az = Number(a?.dz) || 0, bx = Number(b?.dx) || 0, bz = Number(b?.dz) || 0, an = Math.hypot(ax, az), bn = Math.hypot(bx, bz);
  return an && bn ? (ax * bx + az * bz) / (an * bn) : 0; }
function openOrCarve(b) { if (!b) return false; const name = normalizeName(b.name); if (HOT_RE.test(name)) return false; return b.boundingBox !== "block" || AIR_RE.test(name) ? true : ROCK_RE.test(name); }
function sideSupport(bot, x, y, z) { const a = blockAt(bot, x, y, z), b = blockAt(bot, x, y - 1, z); return [a, b].some((blk) => blk && blk.boundingBox === "block" && !HOT_RE.test(normalizeName(blk.name))); }
function nearDrySafe(bot, me, dir) {
  const x = Math.floor(me.x + dir.dx), y = Math.floor(me.y), z = Math.floor(me.z + dir.dz), feet = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z);
  if (!feet || !head) return false; if (HOT_RE.test(normalizeName(feet.name)) || HOT_RE.test(normalizeName(head.name)) || HARD_RE.test(normalizeName(feet.name)) || HARD_RE.test(normalizeName(head.name)) || !openOrCarve(head)) return false;
  if (feet.boundingBox === "block" && !openOrCarve(feet)) return false;
  for (let d = 1; d <= 3; d++) { const b = blockAt(bot, x, y - d, z); if (!b || HOT_RE.test(normalizeName(b.name))) return false; if (b.boundingBox === "block") return true; }
  return false;
}
function activeBanCount(bans, now) { let n = 0; if (bans instanceof Map) for (const u of bans.values()) if (Number(u) > now) n += 1; return n; }
export function dirSafe(bot, me, dir) {
  for (let k = 1; k <= 4; k++) {
    const x = Math.floor(me.x + dir.dx * k), y = Math.floor(me.y), z = Math.floor(me.z + dir.dz * k);
    const feet = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z);
    if (!feet || !head || !openOrCarve(head)) return false;
    if (!sideSupport(bot, x - dir.dz, y, z + dir.dx) && !sideSupport(bot, x + dir.dz, y, z - dir.dx)) return false;
    if (feet.boundingBox === "block") { const name = normalizeName(feet.name); if (HOT_RE.test(name) || /^(bedrock|obsidian|crying_obsidian)$/.test(name)) return false; continue; }
    if (HOT_RE.test(normalizeName(feet.name))) return false;
    let support = false;
    for (let d = 1; d <= 4 && !support; d++) { const b = blockAt(bot, x, y - d, z); if (!b) return false; if (HOT_RE.test(normalizeName(b.name))) return false; if (b.boundingBox === "block") support = true; }
    if (!support) return false;
  }
  return true;
}
function piglinBiomeDir(bot, me, maxDist = 32, course = null, now = Date.now(), opts = null) {
  let best = null, bestD = Infinity;
  const bans = course?.biomeExitBannedDirs;
  for (const [dx, dz] of DIR8) {
    const dir = { dx, dz };
    if (bans instanceof Map && Number(bans.get(dirKey(dir))) > now) continue;
    let found = 0;
    for (let step = 4; step <= maxDist; step += 4) {
      const d = Math.hypot(dx * step, dz * step);
      if (d > 32.0) continue;
      const x = Math.floor(me.x + dx * step), z = Math.floor(me.z + dz * step), b = blockAt(bot, x, Math.floor(me.y), z) || blockAt(bot, x, Math.floor(me.y) - 1, z);
      if (b && isPiglinBiome(biomeNameOf(b, bot))) { found = d; break; }
    }
    if (!found) continue;
    if (!dirSafe(bot, me, dir)) { if (course) course._biomeExitBanCause = "hazard"; banBiomeExitDir(course, dir, now, opts); continue; }
    if (found < bestD) { bestD = found; best = dir; }
  }
  return best;
}
function dirScore(me, dir, course, prevDir = null) {
  let score = 0;
  for (const [key, w] of [["portalPos", 12], ["macroEscapeOrigin", 12], ["biomeExitMacroOrigin", 22], ["biomeExitOrigin", 12]]) { const o = course?.[key]; if (!o || !Number.isFinite(Number(o.x)) || !Number.isFinite(Number(o.z))) continue; const d0 = Math.hypot(me.x - o.x, me.z - o.z); if (d0 < 12) continue; const d1 = Math.hypot(me.x + dir.dx * 4 - o.x, me.z + dir.dz * 4 - o.z); score += d1 > d0 + 0.5 ? w : d1 < d0 - 0.5 ? -w : 0; }
  const cur = dirVec(course?.biomeExitDir) || dirVec(prevDir) || dirVec(course?._biomeExitPrevDir);
  if (cur) { const a = DIR8.findIndex(([x, z]) => x === cur.dx && z === cur.dz), b = DIR8.findIndex(([x, z]) => x === dir.dx && z === dir.dz); if (a >= 0 && b >= 0) { score -= Math.min(Math.abs(a - b), 8 - Math.abs(a - b)) * 1.5; if (dir.dx * cur.dx + dir.dz * cur.dz < -0.5) score -= 60; } }
  const macro = dirVec(course?.biomeExitMacroHeading); if (macro) score += 48 * dirDot(dir, macro);
  return score;
}
function resetBiomeMarchFields(course) { if (!course || typeof course !== "object") return; Object.assign(course, { biomeMarchBestProj: null, biomeMarchNoProgressTicks: 0, biomeMarchCarveStalls: 0, biomeMarchStuckAtProgress: 0, biomeMarchRecentCells: [], _biomeMarchAt: 0, _biomeMarchLastOk: undefined }); }
export function logBiomeExit(ctx, course, biome, dir, me, now, opts = {}) {
  if (!course || typeof course !== "object" || (Number(course._lastBiomeExitLogAt) > 0 && now - Number(course._lastBiomeExitLogAt) < LOG_MS)) return false;
  course._lastBiomeExitLogAt = now; const origin = course.biomeExitOrigin, dist = origin ? Math.hypot(me.x - Number(origin.x), me.z - Number(origin.z)) : 0;
  const dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0), proj = origin && dir ? ((me.x - Number(origin.x)) * dx + (me.z - Number(origin.z)) * dz) / (Math.hypot(dx, dz) || 1) : 0;
  const msg = `[nether-route] biome-exit biome=${biome} dir=${dir ? `${dir.dx},${dir.dz}` : "none"} dist=${Math.round(dist)} proj=${Math.round(proj)} noProg=${Number(course.biomeMarchNoProgressTicks || 0)} mode=${opts.mode || course._biomeExitMode || "walk"}`;
  if (typeof ctx?.log === "function") ctx.log(msg); else if (typeof opts?.log === "function") opts.log(msg); else if (typeof console?.log === "function") console.log(msg);
  return true;
}
export function banBiomeExitDir(course, dir, now = Date.now(), opts = null) {
  if (!course || typeof course !== "object") return; const d = dirVec(dir); if (!d) return;
  const bans = course.biomeExitBannedDirs instanceof Map ? course.biomeExitBannedDirs : (course.biomeExitBannedDirs = new Map());
  bans.set(dirKey(d), now + DIR_BAN_MS);
  const cur = dirVec(course.biomeExitDir); if (cur && cur.dx === d.dx && cur.dz === d.dz) { course._biomeExitPrevDir = { dx: cur.dx, dz: cur.dz }; course.biomeExitDir = null; course.biomeExitDirLockedUntil = 0; resetBiomeMarchFields(course); }
  const logFn = opts?.ctx?.log || opts?.log || course._biomeExitLogFn;
  if (typeof logFn === "function") { const banCause = opts?.cause || course._biomeExitBanCause || "hazard", banLogs = course._biomeExitBanLogs instanceof Map ? course._biomeExitBanLogs : (course._biomeExitBanLogs = new Map()), banKey = dirKey(d) + ":" + banCause, last = Number(banLogs.get(banKey) || 0); if (!(last > 0 && now - last < LOG_MS)) { banLogs.set(banKey, now); logFn(`[nether-route] biome-exit ban dir=${d.dx},${d.dz} cause=${banCause} bans=${activeBanCount(bans, now)}/8`); } }
}
export function resetBiomeExitCourse(course) {
  if (!course || typeof course !== "object") return; resetBiomeMarchFields(course);
  Object.assign(course, { biomeExitDir: null, biomeExitDirLockedUntil: 0, biomeExitOrigin: null, biomeExitMacroOrigin: null, biomeExitMacroHeading: null, biomeExitLastBiome: null, _biomeExitPrevDir: null, _biomeExitMode: "walk" });
}
export function ensureBiomeExitCourse(bot, state, course, biome, opts = {}) {
  if (!course || typeof course !== "object") return null;
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now(), me = cellOf(bot?.entity?.position); if (!me) return null;
  const noMacro = !course.biomeExitMacroOrigin; if (!course.portalPos && state?.portalPos) course.portalPos = state.portalPos; if (noMacro && isNonPiglinBiome(biome)) course.biomeExitMacroOrigin = { x: me.x, y: me.y, z: me.z };
  const bans = course.biomeExitBannedDirs instanceof Map ? course.biomeExitBannedDirs : (course.biomeExitBannedDirs = new Map());
  for (const [k, until] of bans) if (!(until > now)) bans.delete(k);
  if (course.biomeExitLastBiome !== biome || !course.biomeExitOrigin) { course.biomeExitLastBiome = biome; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; course._biomeExitMode = "walk"; resetBiomeMarchFields(course); if (opts.resetDir === true) { course.biomeExitDir = null; course.biomeExitDirLockedUntil = 0; } }
  const visible = piglinBiomeDir(bot, me, 32, course, now, opts);
  if (visible) {
    if (!course.biomeExitDir || Number(course.biomeExitDir.dx) !== visible.dx || Number(course.biomeExitDir.dz) !== visible.dz) { if (course.biomeExitDir) course._biomeExitPrevDir = { dx: Number(course.biomeExitDir.dx) || 0, dz: Number(course.biomeExitDir.dz) || 0 }; course.biomeExitDir = { ...visible }; course.biomeExitDirLockedUntil = now + LOCK_MS; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; course._biomeExitTier = "tier1"; resetBiomeMarchFields(course); }
    course.biomeExitMacroHeading = { dx: visible.dx, dz: visible.dz }; logBiomeExit(opts.ctx, course, biome, course.biomeExitDir, me, now, opts); return course.biomeExitDir;
  }
  let cur = dirVec(course.biomeExitDir), curKey = cur ? dirKey(cur) : null, macro = dirVec(course.biomeExitMacroHeading), curSafe = cur ? dirSafe(bot, me, cur) : false;
  if (macro && cur && Number(course.biomeMarchBestProj) >= 20 && dirDot(cur, macro) < 0.9 && !(Number(bans.get(dirKey(macro))) > now) && dirSafe(bot, me, macro)) { const oldO = course.biomeExitOrigin, moved = !oldO || Math.hypot(oldO.x - me.x, oldO.z - me.z) >= 12; course._biomeExitPrevDir = { dx: cur.dx, dz: cur.dz }; course.biomeExitDir = { dx: macro.dx, dz: macro.dz }; course.biomeExitDirLockedUntil = now + LOCK_MS; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; course._biomeExitTier = "tier1"; resetBiomeMarchFields(course); if (moved) course.biomeMarchBestProj = 0; logBiomeExit(opts.ctx, course, biome, course.biomeExitDir, me, now, opts); return course.biomeExitDir; }
  if (cur && !course.biomeExitMacroHeading && noMacro && Number(course.biomeExitDirLockedUntil || 0) > now && !(Number(bans.get(curKey)) > now) && isNonPiglinBiome(biome)) { course.biomeExitMacroHeading = { dx: cur.dx, dz: cur.dz }; macro = dirVec(course.biomeExitMacroHeading); } let locked = !!cur && Number(course.biomeExitDirLockedUntil || 0) > now && !(Number(bans.get(curKey)) > now);
  if (locked && cur) { const frontOpen = !!macro && dirDot(cur, macro) < -0.01 && DIR8.some(([dx, dz]) => { const dir = { dx, dz }; return !(Number(bans.get(dirKey(dir))) > now) && dirDot(dir, macro) >= -0.01 && (dirSafe(bot, me, dir) || (activeBanCount(bans, now) < 8 && nearDrySafe(bot, me, dir))); }); if (frontOpen) locked = false; else if (curSafe || (activeBanCount(bans, now) < 8 && nearDrySafe(bot, me, cur))) { logBiomeExit(opts.ctx, course, biome, cur, me, now, opts); return cur; } else { course._biomeExitBanCause = "hazard"; banBiomeExitDir(course, cur, now, opts); cur = null; locked = false; } }
  const bansActive = activeBanCount(bans, now), cand = [];
  for (const [dx, dz] of DIR8) {
    const dir = { dx, dz }; if (Number(bans.get(dirKey(dir))) > now) continue;
    const s = dirScore(me, dir, course, cur || dirVec(course._biomeExitPrevDir)), front = !macro || dirDot(dir, macro) >= -0.01, t1 = dirSafe(bot, me, dir), t2 = bansActive < 8 && !t1 && nearDrySafe(bot, me, dir);
    cand.push({ dir, s, front, tier: t1 ? 1 : t2 ? 2 : 0 });
  }
  const pickBest = (tier, frontOnly) => { let best = null, bestScore = -Infinity; for (const c of cand) { if (c.tier !== tier || (frontOnly && !c.front)) continue; if (c.s > bestScore || (c.s === bestScore && !best)) { bestScore = c.s; best = c; } } return best; };
  const win = macro ? (pickBest(1, true) || pickBest(2, true) || pickBest(1, false) || pickBest(2, false)) : (pickBest(1, true) || pickBest(2, true));
  if (!win) { if (course.biomeExitDir) course._biomeExitPrevDir = dirVec(course.biomeExitDir); course.biomeExitDir = null; course.biomeExitDirLockedUntil = 0; course._biomeExitTier = "none"; logBiomeExit(opts.ctx, course, biome, null, me, now, opts); return null; }
  const picked = win.dir, same = !!cur && Number(cur.dx) === Number(picked.dx) && Number(cur.dz) === Number(picked.dz), prevPick = cur || dirVec(course._biomeExitPrevDir); if (prevPick) course._biomeExitPrevDir = { dx: prevPick.dx, dz: prevPick.dz };
  course.biomeExitDir = { ...picked }; course.biomeExitDirLockedUntil = now + LOCK_MS; course._biomeExitMode = "walk"; course._biomeExitTier = win.tier === 1 ? "tier1" : "tier2";
  if (!course.biomeExitMacroHeading && isNonPiglinBiome(biome) && !same) course.biomeExitMacroHeading = { dx: picked.dx, dz: picked.dz }; if (!same) { const oldO = course.biomeExitOrigin, moved = !oldO || Math.hypot(oldO.x - me.x, oldO.z - me.z) >= 12; course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }; course.biomeMarchOriginKey = `${me.x},${me.z}`; resetBiomeMarchFields(course); if (moved) course.biomeMarchBestProj = 0; }
  logBiomeExit(opts.ctx, course, biome, course.biomeExitDir, me, now, opts); return course.biomeExitDir;
}
