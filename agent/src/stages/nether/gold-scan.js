// m2s-12: cached, palette-first nether gold scan (acyclic leaf).
import { normalizeName } from "../../planner/snapshot.js";

export const GOLD_SCAN_TTL_MS = 12_000;
const GOLD_SCAN_MOVE = 6, LIVE_NAME = "nether_gold_ore";
const GOLD_STATE_IDS = new WeakMap(), FN_IDS = new WeakMap(), FN_SEQ = { n: 0 };

function fnId(fn) {
  if (typeof fn !== "function") return 0;
  let id = FN_IDS.get(fn);
  if (!id) { id = ++FN_SEQ.n; FN_IDS.set(fn, id); }
  return id;
}

function goldStateIds(bot) {
  const registry = bot?.registry, block = registry?.blocksByName?.nether_gold_ore;
  if (!registry?.blocksByStateId || !block) return null;
  let ids = GOLD_STATE_IDS.get(registry);
  if (ids) return ids;
  const lo = Number(block.minStateId), hi = Number(block.maxStateId);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  ids = new Set();
  for (let id = lo; id <= hi; id += 1) ids.add(id);
  GOLD_STATE_IDS.set(registry, ids);
  return ids;
}

function sectionHoldsGold(section, ids) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) if (ids.has(palette[i])) return true;
    return false;
  }
  const container = section?.data;
  if (container && typeof container.value === "number" && !Array.isArray(container.palette)) return ids.has(container.value);
  return true;
}

function scanLoadedGold(bot, me, maxDistance, count) {
  const world = bot?.world, ids = goldStateIds(bot);
  const getColumn = typeof world?.getColumn === "function" ? (cx, cz) => world.getColumn(cx, cz)
    : typeof world?.getColumnAt === "function" ? (cx, cz) => world.getColumnAt({ x: cx * 16, y: 0, z: cz * 16 }) : null;
  if (!world || !getColumn || !ids || !me) return null;
  const maxSq = maxDistance * maxDistance, yLo = Math.max(32, Math.floor(Number(me.y) - 16)), yHi = Math.min(96, Math.floor(Number(me.y) + 18));
  const out = [], cell = { x: 0, y: 0, z: 0 };
  const cx0 = Math.floor((me.x - maxDistance) / 16), cx1 = Math.floor((me.x + maxDistance) / 16);
  const cz0 = Math.floor((me.z - maxDistance) / 16), cz1 = Math.floor((me.z + maxDistance) / 16);
  for (let cx = cx0; cx <= cx1; cx += 1) for (let cz = cz0; cz <= cz1; cz += 1) {
    if (Math.hypot(cx * 16 + 8 - me.x, cz * 16 + 8 - me.z) - 12 > maxDistance) continue;
    let column = null;
    try { column = getColumn(cx, cz); } catch { column = null; }
    if (!column || !Array.isArray(column.sections)) continue;
    const minY = Number(column.minY ?? bot?.game?.minY ?? -64);
    for (let index = 0; index < column.sections.length; index += 1) {
      const section = column.sections[index];
      if (!section || typeof section.get !== "function" || !sectionHoldsGold(section, ids)) continue;
      const baseY = minY + index * 16;
      if (baseY + 15 < yLo || baseY > yHi) continue;
      for (let ly = Math.max(0, yLo - baseY); ly <= Math.min(15, yHi - baseY); ly += 1) {
        const y = baseY + ly, dy = y - me.y;
        for (let lz = 0; lz < 16; lz += 1) for (let lx = 0; lx < 16; lx += 1) {
          const x = cx * 16 + lx, z = cz * 16 + lz, dx = x + 0.5 - me.x, dz = z + 0.5 - me.z;
          if (dx * dx + dy * dy + dz * dz > maxSq) continue;
          cell.x = lx; cell.y = ly; cell.z = lz;
          let state = -1;
          try { state = section.get(cell); } catch { continue; }
          if (ids.has(state)) out.push({ x, y, z });
        }
      }
    }
  }
  out.sort((a, b) => Math.hypot(a.x + 0.5 - me.x, a.y - me.y, a.z + 0.5 - me.z) - Math.hypot(b.x + 0.5 - me.x, b.y - me.y, b.z + 0.5 - me.z));
  return out.slice(0, count);
}

export function goldCombatActive(bot) {
  if (bot?._combatReflex?._blocking === true || bot?._combatReflexInstance?._blocking === true) return true;
  const me = bot?.entity?.position;
  if (!me) return false;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true || e.metadata?.dead === true || (Number.isFinite(Number(e.health)) && Number(e.health) <= 0)) continue;
    if (normalizeName(e?.name) !== "magma_cube") continue;
    try { if (e.position.distanceTo(me) <= 8.5) return true; } catch {
      if (Math.hypot(Number(e.position.x) - Number(me.x), Number(e.position.y) - Number(me.y), Number(e.position.z) - Number(me.z)) <= 8.5) return true;
    }
  }
  return false;
}

function goldSig(bot, owner) {
  let sig = "";
  for (const it of bot?.inventory?.items?.() || []) {
    const name = normalizeName(it?.name);
    if (name === "gold_nugget" || name === "gold_ingot" || name === "gold_block" || name === "raw_gold" || name === "nether_gold_ore") sig += `${name}:${Number(it?.count || 0)};`;
  }
  return `${sig}|${Number(owner?._lastCarveAt ?? owner?._plannerGoldScout?._lastCarveAt ?? owner?._plannerScoutCourse?._lastCarveAt ?? 0)}|${fnId(bot?.findBlocks)}|${fnId(bot?.world?.getColumn)}|${fnId(bot?.world?.getColumnAt)}`;
}

function goldLive(bot, p) {
  if (!p) return false;
  if (typeof bot?.blockAt !== "function") return true;
  try { return normalizeName(bot.blockAt(p)?.name) === LIVE_NAME; } catch { return false; }
}

function goldAlive(bot, p) {
  if (!p) return false;
  if (typeof bot?.blockAt !== "function") return true;
  try { const b = bot.blockAt(p); return !b || normalizeName(b?.name) === LIVE_NAME; } catch { return false; }
}

function liveCacheOres(bot, entry) {
  if (entry.blind && !entry.nullBlind) return entry.ores;
  const list = entry.ores.filter(p => goldAlive(bot, p));
  if (list.length !== entry.ores.length) entry.ores = list;
  return list;
}

export function scanGoldCached(bot, me, owner, now, fallback, maxDistance = 40, count = 128) {
  if (!me) return [];
  const key = owner && typeof owner === "object" ? owner : null;
  const entry = key ? key._goldOreScan : null;
  const hasEntry = !!(entry && Array.isArray(entry.ores));
  const fresh = hasEntry && now - Number(entry.at || 0) <= GOLD_SCAN_TTL_MS &&
    Math.hypot(Number(me.x) - entry.ax, Number(me.y) - entry.ay, Number(me.z) - entry.az) < GOLD_SCAN_MOVE &&
    entry.radius === maxDistance && entry.count === count && entry.sig === goldSig(bot, key);
  if (fresh) return liveCacheOres(bot, entry);
  if (goldCombatActive(bot)) return hasEntry ? liveCacheOres(bot, entry) : [];
  let ores = scanLoadedGold(bot, me, maxDistance, count);
  if (!ores) ores = typeof fallback === "function" ? fallback() : [];
  if (!Array.isArray(ores)) ores = [];
  const blind = ores.length > 0 && !ores.some(p => goldLive(bot, p));
  const nullBlind = blind && typeof bot?.blockAt === "function" && ores.every(p => { try { return bot.blockAt(p) == null; } catch { return false; } });
  if (key) key._goldOreScan = { at: now, ax: Number(me.x), ay: Number(me.y), az: Number(me.z), radius: maxDistance, count, sig: goldSig(bot, key), ores, blind, nullBlind };
  return ores;
}

export function noteNetherPerf(owner, log, name, ms, now = Date.now()) {
  if (!(Number(ms) > 250)) return false;
  const key = `_netherPerfAt_${name}`;
  if (owner && typeof owner === "object" && Number(owner[key] || 0) > 0 && now - Number(owner[key]) < 10_000) return false;
  if (owner && typeof owner === "object") owner[key] = now;
  const fn = typeof log === "function" ? log : typeof console?.log === "function" ? console.log.bind(console) : null;
  if (fn) fn(`[nether-perf] slow=${name} ms=${Math.round(Number(ms))}`);
  return true;
}
