import { Vec3 } from "vec3";
import { executeAction } from "../../actions.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, done, waiting, yielded } from "../../planner/stage.js";
import { countExact, isFireResistancePotion, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { craftGoldIngotFromNuggets, findSafeGoldOre, GOLD_HELMET_INGOT_COST, mostWornStonePick } from "./equipment.js";
import { scoutStep } from "./travel.js"; import { combatYieldState, directCarveStep } from "./direct-carve.js"; import { retreatVisited, retreatCellBlocked, markRetreatVisited, retreatCarveDir, noteBarterCarve, resetPlannerHolds, pruneOldRetreatVisited, findRetreatBfsTarget, piglinApproachKey, pruneApproachFails, recordApproachFail, clearApproachFail } from "./barter-retreat.js";
import { detectNetherBiome, ensureBiomeExitCourse, isNonPiglinBiome, resetBiomeExitCourse } from "./biome-exit.js"; import { findFarCalmPiglin, farPiglinBlocked, farPiglinFailCount, recordFarPiglinFail, clearFarPiglinFail, findFarStepTarget } from "./piglin-homing.js";

export const BARTER_TIMEOUT_MS = 7000;
export const BARTER_WORLD_INGOT_MAX_MS = 12_000;
export const BARTER_PAYOUT_WINDOW_MS = 14_000;
export const BARTER_BAN_TTL_MS = 120_000; const BARTER_BAN_SHORT_MS = 18_000;
export const FIRE_RESISTANCE_SECURE_TICKS = 2400;
export const BARTER_DROPS = new Set(["spectral_arrow", "potion", "splash_potion", "ender_pearl", "obsidian", "crying_obsidian", "iron_nugget", "quartz", "string", "leather", "fire_charge", "soul_sand", "nether_brick", "gravel", "blackstone", "enchanted_book", "iron_boots"]);
const BARTER_LOOT = BARTER_DROPS;
const SOUL_BLOCKS = /^(soul_fire|soul_lantern|soul_torch|soul_campfire)$/;
const DRY_BAD_BLOCKS = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/;
const HOT_BLOCKS = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal)$/;
const DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]], TRADER_TTL_MS = 600_000, GOLD_GUARD_RADIUS = 16, GOLD_PIGLIN_FILTER_RADIUS = 17;
function dist(a, b) { if (!a || !b) return Infinity; if (typeof a.distanceTo === "function") { try { return a.distanceTo(b); } catch { /* fall through */ } } return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z)); }
function liveEntity(entity) { return !!entity && entity.isValid !== false && entity.dead !== true && !(Number.isFinite(Number(entity.health ?? entity.hp)) && Number(entity.health ?? entity.hp) <= 0); }
function itemEntityName(entity) { try { const dropped = entity?.getDroppedItem?.(); if (dropped?.name) return normalizeName(dropped.name); } catch { /* dropped-item metadata can be absent in mocks */ } return normalizeName(entity?.item?.name ?? entity?.name ?? entity?.displayName); }
function countItem(bot, name) { let total = 0; try { for (const item of bot?.inventory?.items?.() || []) if (normalizeName(item?.name) === name) total += Number(item?.count) || 0; } catch { /* inventory optional */ } return total; }
function inventorySnapshot(bot) { const snapshot = {}; for (const name of BARTER_DROPS) snapshot[name] = countItem(bot, name); return snapshot; }
function inventoryPayout(bot, tx) { for (const name of BARTER_DROPS) { const delta = countItem(bot, name) - Number(tx?.startInv?.[name] || 0); if (delta > 0) return { name, delta }; } return null; }
function lootKey(entity) { if (entity?.id != null) return `id:${entity.id}`; const p = entity?.position; return p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))) ? `pos:${Math.round(Number(p.x))},${Math.round(Number(p.y))},${Math.round(Number(p.z))}` : null; }
function freshLootPayout(bot, tx) { const seen = Array.isArray(tx?.startLootKeys) ? tx.startLootKeys : []; for (const drop of barterLootEntities(bot, 8)) { const k = lootKey(drop), dropped = drop?.getDroppedItem?.() || drop?.item || null; if (!(k && seen.includes(k))) return { name: itemEntityName(drop), delta: Math.max(1, Number(dropped?.count) || 1) }; } return null; }
function confirmBarterPayout(state, ctx, payout, bot = null, tx = null) { const course = payoutCourse(state), entity = tx?.piglinId != null ? bot?.entities?.[tx.piglinId] : null, now = Date.now(); if (course) { if (entity?.position && liveEntity(entity) && !piglinSpooked(bot, entity)) course._lastTraderPos = { x: Number(entity.position.x), y: Number(entity.position.y), z: Number(entity.position.z), at: now, emptyChecks: 0 }; else if (course._lastTraderPos && typeof course._lastTraderPos === "object") { course._lastTraderPos.at = now; course._lastTraderPos.emptyChecks = 0; } } clearBarterState(state); state._plannerBarterWorldIngot = null; state._plannerBarterCooldownUntil = 0; const label = `barter payout confirmed item=${payout.name} +${payout.delta} — transaction complete`; if (typeof ctx?.log === "function") ctx.log(`[nether-barter] ${label}`); return acted(label, { phase: "barter", milestone: "BARTER", item: payout.name, delta: payout.delta }); }
export function fireResistanceSecured(snapshot) { const fr = snapshot?.fireResistance; return !!fr && ((Number(fr.bottles) || 0) > 0 || (Number(fr.effectTicks) || 0) >= FIRE_RESISTANCE_SECURE_TICKS); }
export function barterComplete(snapshot) { return (Number(snapshot?.inventory?.exact?.ender_pearl) || 0) >= 12 && fireResistanceSecured(snapshot); }
export function goldHelmetObtained(bot, snapshot = null) { if (snapshot?.armor?.hasGoldHelmet || bot?.inventory?.slots?.[5]?.name === "golden_helmet") return true; const counts = snapshot?.inventory?.exact; return counts ? (Number(counts.golden_helmet) || 0) > 0 : countExact(bot, "golden_helmet") > 0; }
export function barterGoldAvailable(bot, snapshot = null) { const total = snapshot?.inventory?.exact ? Number(snapshot.inventory.exact.gold_ingot) || 0 : countExact(bot, "gold_ingot"); return Math.max(0, total - (goldHelmetObtained(bot, snapshot) ? 0 : GOLD_HELMET_INGOT_COST)); }
function metaFlag(entity, fragments) { const wanted = Array.isArray(fragments) ? fragments : [fragments], object = entity?.metadata; if (!object) return false; const check = (key, value) => { const low = normalizeName(key); return wanted.some((f) => low.includes(f)) && (value === true || value === 1 || value === "true"); }; if (!Array.isArray(object) && typeof object === "object") { for (const key of Object.keys(object)) { const value = typeof object[key] === "object" && object[key] && "value" in object[key] ? object[key].value : object[key]; if (check(key, value)) return true; } } if (Array.isArray(object)) for (const entry of object) { const value = typeof entry === "object" && entry && "value" in entry ? entry.value : entry; if (check(entry?.key ?? entry?.name ?? "", value)) return true; } return false; }
function metadataNumericValue(entity, index) { const md = entity?.metadata; if (md == null || !Number.isFinite(index)) return undefined; const raw = Array.isArray(md) ? md[index] : md[index] ?? md[String(index)]; return raw && typeof raw === "object" && "value" in raw ? raw.value : raw; }
function piglinBabyMetadataIndex(bot = null) { try { const keys = bot?.registry?.entitiesByName?.piglin?.metadataKeys; const idx = Array.isArray(keys) ? keys.findIndex((key) => /baby|child/i.test(String(key))) : -1; if (idx >= 0) return idx; } catch { /* registry is optional */ } return 17; }
export function isBabyPiglinByNumericMetadata(entity, bot = null) { const value = metadataNumericValue(entity, piglinBabyMetadataIndex(bot)); return value === true || value === 1 || value === "true"; }
export function isAdultPiglin(entity, bot = null) { if (normalizeName(entity?.name ?? entity?.displayName) !== "piglin") return false; if (Number.isFinite(Number(entity?.height)) && Number(entity.height) < 1.2) return false; if (entity.isBaby === true || entity.baby === true || entity.child === true || isBabyPiglinByNumericMetadata(entity, bot)) return false; return !metaFlag(entity, ["baby", "child"]); }
export function isCalmAdultPiglin(entity, bot = null) { if (!isAdultPiglin(entity, bot) || !liveEntity(entity)) return false; if (entity.angry === true || entity.isAngry === true || entity.hostile === true || entity.target || entity.attackTarget || entity.targetEntity) return false; return !metaFlag(entity, ["angry", "aggro", "hostile"]); }
function piglinBanKeys(entity) { const keys = []; if (entity?.id != null) keys.push(`id:${entity.id}`); const p = entity?.position; if (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.z))) keys.push(`cell:${Math.floor(Number(p.x) / 4)},${Math.floor(Number(p.z) / 4)}`); return keys; }
function isPiglinBanned(state, entity, now = Date.now()) { const bans = state?.barterBannedPiglins; if (!bans || typeof bans !== "object") return false; const rel = state?._barterBanShortRelease; for (const k of Object.keys(bans)) { const r = rel && typeof rel === "object" ? Number(rel[k] || 0) : 0; if (r > 0 && r <= now) { delete bans[k]; if (rel && typeof rel === "object") delete rel[k]; } else if (!(Number(bans[k]) > now)) delete bans[k]; } return piglinBanKeys(entity).some((k) => Number(bans[k]) > now); }
function banPiglin(state, entity, now = Date.now(), opts = null) { if (!state || typeof state !== "object" || !entity) return false; const bans = state.barterBannedPiglins && typeof state.barterBannedPiglins === "object" ? state.barterBannedPiglins : (state.barterBannedPiglins = {}), keys = piglinBanKeys(entity); if (!keys.length) return false; const uKey = entity?.id != null ? "id:" + entity.id : keys[0], rel = state._barterBanShortRelease && typeof state._barterBanShortRelease === "object" ? state._barterBanShortRelease : (state._barterBanShortRelease = {}), used = state._barterBanShortUsed && typeof state._barterBanShortUsed === "object" ? state._barterBanShortUsed : (state._barterBanShortUsed = {}); for (const k of Object.keys(used)) if (!(Number(used[k]) > now)) delete used[k]; const shortOk = opts?.short === true && !(Number(used[uKey]) > now) && !keys.some((k) => Number(bans[k]) > now); for (const k of keys) { bans[k] = now + BARTER_BAN_TTL_MS; if (shortOk) { rel[k] = now + BARTER_BAN_SHORT_MS; } else delete rel[k]; } if (shortOk) used[uKey] = now + 600_000; return true; }
function ingotKey(entity) { if (entity?.id != null) return `id:${entity.id}`; const p = entity?.position; return p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))) ? `pos:${Math.round(Number(p.x))},${Math.round(Number(p.y))},${Math.round(Number(p.z))}` : null; } function ingotIgnored(state, entity, now = Date.now()) { const map = state?.barterIgnoredIngots; if (!map || typeof map !== "object") return false; for (const k of Object.keys(map)) if (!(Number(map[k]) > now)) delete map[k]; const k = ingotKey(entity); return !!k && Number(map[k]) > now; } function ignoreWorldIngots(state, drops, now = Date.now()) { if (!state || typeof state !== "object" || !Array.isArray(drops) || !drops.length) return false; const map = state.barterIgnoredIngots && typeof state.barterIgnoredIngots === "object" ? state.barterIgnoredIngots : (state.barterIgnoredIngots = {}); let any = false; for (const entity of drops) { const k = ingotKey(entity); if (k) { map[k] = now + BARTER_BAN_TTL_MS; any = true; } } return any; }
function piglinSpooked(bot, entity) { const p = entity?.position; if (!p) return false; for (const e of Object.values(bot?.entities || {})) if (e !== entity && liveEntity(e) && normalizeName(e?.name ?? e?.displayName) === "zombified_piglin" && dist(p, e.position) <= 8.0) return true; if (typeof bot?.blockAt !== "function") return false; const fx = Math.floor(Number(p.x)), fy = Math.floor(Number(p.y)), fz = Math.floor(Number(p.z)); for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) { try { if (SOUL_BLOCKS.test(normalizeName(bot.blockAt(new Vec3(fx + dx, fy + dy, fz + dz))?.name))) return true; } catch { /* best effort */ } } return false; }
export function nearestCalmPiglin(bot, maxDistance = 18, state = null) {
  const me = bot?.entity?.position; if (!me) return null; const now = Date.now(); let best = null, bestD = Infinity;
  for (const entity of Object.values(bot?.entities || {})) { if (!entity?.position || entity === bot.entity || !isCalmAdultPiglin(entity, bot)) continue; const dy = Math.abs(Number(entity.position.y) - Number(me.y)); if (!Number.isFinite(dy) || dy > 2.5 || isPiglinBanned(state, entity, now)) continue; const d = dist(me, entity.position); if (!(d < maxDistance) || d >= bestD || piglinSpooked(bot, entity)) continue; best = entity; bestD = d; }
  return best; }
function findGoldIngot(bot) { try { return bot?.inventory?.items?.().find((item) => normalizeName(item.name) === "gold_ingot" && (item.count || 0) > 0) || null; } catch { return null; } }
function farCardinalDryDir(bot, me, far) { const x0 = Math.floor(Number(me.x)), y0 = Math.floor(Number(me.y)), z0 = Math.floor(Number(me.z)), at = (x, y, z) => { try { return bot.blockAt(new Vec3(x, y, z)); } catch { return null; } }, card = [[1, 0], [-1, 0], [0, 1], [0, -1]], forbidGold = nearestGuardDistance(bot, me) <= GOLD_GUARD_RADIUS + 4, goldish = (b) => forbidGold && CRAFT_GOLD_BLOCK_RE.test(normalizeName(b?.name)); for (const [dx, dz] of card) { const nx = x0 + dx, nz = z0 + dz, below = at(nx, y0 - 1, nz), feet = at(nx, y0, nz), head = at(nx, y0 + 1, nz); if (drySolidBlock(below) && feet && head && feet.boundingBox !== "block" && head.boundingBox !== "block" && !HOT_BLOCKS.test(normalizeName(feet.name)) && !HOT_BLOCKS.test(normalizeName(head.name))) return { dx, dz }; } for (const [dx, dz] of card) { const nx = x0 + dx, nz = z0 + dz, below = at(nx, y0 - 1, nz), feet = at(nx, y0, nz), head = at(nx, y0 + 1, nz); if (drySolidBlock(below) && feet && head && !HOT_BLOCKS.test(normalizeName(feet.name)) && !HOT_BLOCKS.test(normalizeName(head.name)) && !goldish(feet) && !goldish(head) && (feet.boundingBox === "block" || head.boundingBox === "block")) return { dx, dz }; } return { dx: Math.sign(Number(far?.position?.x ?? 0) - Number(me.x)) || 1, dz: Math.sign(Number(far?.position?.z ?? 0) - Number(me.z)) || 0 }; }
function barterState(state) { state._plannerBarter = state._plannerBarter && typeof state._plannerBarter === "object" ? state._plannerBarter : null; return state._plannerBarter; }
function clearBarterState(state) { state._plannerBarter = null; }
function barterCourse(state) { if (!state || typeof state !== "object") return null; const course = state._plannerPiglinScout; return course && typeof course === "object" ? course : (state._plannerPiglinScout = { slot: 0, ring: 0 }); }
function payoutCourse(state) { if (!state || typeof state !== "object") return null; const desc = Object.getOwnPropertyDescriptor(state, "_plannerPiglinScout"); if (desc && typeof desc.get === "function") return null; return barterCourse(state); }
export function clearBarterMemory(state) { if (!state || typeof state !== "object") return; for (const key of ["_plannerPiglinScout", "_plannerGoldScout"]) { const course = state[key]; if (course && typeof course === "object") { course._lastTraderPos = null; course._barterGoldRestock = null; } } }
function rememberTrader(state, piglin, now = Date.now()) { const pos = piglin?.position; if (!pos || ![pos.x, pos.y, pos.z].every((v) => Number.isFinite(Number(v)))) return; const course = barterCourse(state); if (!course) return; course._lastTraderPos = { x: Number(pos.x), y: Number(pos.y), z: Number(pos.z), at: now, emptyChecks: 0 }; }
function quantizeDir(dx, dz) { const n = Math.hypot(dx, dz); if (!(n > 1e-6)) return { dx: 0, dz: 0 }; const [x, z] = DIR8[(Math.round(Math.atan2(dz, dx) * 4 / Math.PI) + 8) % 8] || [0, 0]; return { dx: x, dz: z }; }
function traderDirection(course, me, now) { const rec = course?._lastTraderPos; if (!rec || typeof rec !== "object" || !me) return null; const dx = Number(rec.x) - Number(me.x), dz = Number(rec.z) - Number(me.z), d = Math.hypot(dx, dz); if (!Number.isFinite(d) || now - Number(rec.at || 0) > TRADER_TTL_MS || d > 96) { course._lastTraderPos = null; return null; } if (d <= 8) { rec.emptyChecks = Number(rec.emptyChecks || 0) + 1; if (rec.emptyChecks >= 2) { course._lastTraderPos = null; return null; } } else rec.emptyChecks = 0; if (!(d > 4)) return null; const q = quantizeDir(dx, dz); return q.dx || q.dz ? q : null; }
function goldIngredientCounts(bot, snapshot) { const exact = snapshot?.inventory?.exact || {}, ingots = Math.max(Number(exact.gold_ingot) || 0, countItem(bot, "gold_ingot")), nuggets = Math.max(Number(exact.gold_nugget) || 0, countItem(bot, "gold_nugget")); return { ingots, nuggets, equiv: ingots + Math.floor(nuggets / 9) }; }

export function barterTransactionActive(state) { return !!barterState(state); }
export function barterWaitActive(state, now = Date.now()) { const tx = barterState(state); if (!tx) return false; const until = tx.claimedAt ? Number(tx.payoutDeadline || 0) : Number(tx.hardDeadline || tx.timeoutAt || 0); return now < until; }

export function piglinHoldingGold(entity) { if (!entity) return false; const candidates = []; try { if (Array.isArray(entity.equipment)) candidates.push(...entity.equipment); else if (entity.equipment && typeof entity.equipment === "object") candidates.push(...Object.values(entity.equipment)); } catch { /* equipment shape is version-specific */ } candidates.push(entity.heldItem, entity.itemInHand, entity.mainHandItem); for (const value of Object.values(entity.metadata || {})) { const unwrapped = value && typeof value === "object" && "value" in value ? value.value : value; if (unwrapped && typeof unwrapped === "object" && unwrapped.name) candidates.push(unwrapped); } return candidates.some((item) => normalizeName(item?.name) === "gold_ingot"); }

function unresolvedBarterEvidence(bot, tx, state = null) { const piglin = tx?.piglinId != null ? bot?.entities?.[tx.piglinId] : null; const goldDrops = goldIngotDropEntities(bot, 9, state), lootDrops = barterLootEntities(bot, 8); return { piglin, piglinHasGold: piglinHoldingGold(piglin), goldDrops, lootDrops, unresolved: piglinHoldingGold(piglin) || goldDrops.length > 0 }; }

function selfPickupReturned(bot, tx, evidence) { return !evidence.piglinHasGold && evidence.goldDrops.length === 0 && countItem(bot, "gold_ingot") >= Number(tx?.startGold ?? tx?.goldBefore ?? 0); }
function resetSelfPickup(state, ctx, tx, now) { clearBarterState(state); state._plannerBarterWorldIngot = null; state._plannerBarterCooldownUntil = now + 600; state._plannerBarterSaferOfferUntil = now + 10_000; if (typeof ctx?.log === "function") ctx.log(`[nether-barter] self-pickup detected piglin=${tx?.piglinId ?? "none"} — retry at safer toss distance`); return waiting("barter self-pickup — transaction reset before safer offer", { phase: "barter", reason: "self-pickup", expectedWait: true, pauseUntil: now + 600 }); }

function piglinGuardName(entity) { const name = normalizeName(entity?.name ?? entity?.displayName); return name === "piglin" || name === "piglin_brute"; }
function piglinNearPoint(bot, pos, radius = GOLD_GUARD_RADIUS) { if (!pos || !bot?.entities) return false; for (const e of Object.values(bot.entities)) { if (!e?.position || e === bot.entity || !liveEntity(e) || !piglinGuardName(e)) continue; if (dist(pos, e.position) <= radius) return true; } return false; }
export function goldMiningPiglinBlocked(bot, pos = null, radius = GOLD_GUARD_RADIUS) { const me = bot?.entity?.position; return piglinNearPoint(bot, me, radius) || (!!pos && piglinNearPoint(bot, pos, radius)); }

function goldIngotDropEntities(bot, radius = 9, state = null) { const me = bot?.entity?.position, now = Date.now(); if (!me) return []; return Object.values(bot?.entities || {}).filter((entity) => entity?.position && entity !== bot.entity && entity.isValid !== false && dist(me, entity.position) <= radius && itemEntityName(entity) === "gold_ingot" && !ingotIgnored(state, entity, now)); }

function barterLootEntities(bot, radius = 8) { const me = bot?.entity?.position; if (!me) return []; return Object.values(bot?.entities || {}).filter((entity) => { if (!entity?.position || entity === bot.entity || entity.isValid === false || dist(me, entity.position) > radius) return false; const name = itemEntityName(entity); if (!BARTER_LOOT.has(name)) return false; if (!/^(potion|splash_potion|lingering_potion)$/.test(name)) return true; return isFireResistancePotion(entity?.getDroppedItem?.() || entity?.item); }); }

export async function pickupBarterLoot(bot, ctx, radius = 8, tx = null, budget = ctx?.gotoBudget || { count: 0, max: 2 }) {
  let visited = 0; const me = bot?.entity?.position, seen = Array.isArray(tx?.startLootKeys) ? tx.startLootKeys : [];
  for (const drop of barterLootEntities(bot, radius).slice(0, 3)) {
    if (seen.includes(lootKey(drop))) continue;
    if (!budgetLeft(budget) || !safeIngotDrop(bot, drop, me)) continue;
    spendBudget(budget);
    const p = drop.position, result = await controlled(ctx.control, ctx.token, async () => executeAction(bot, { type: "goto", x: p.x, y: p.y, z: p.z, range: 1, timeoutMs: 3500 }, ctx.mcData).catch(() => ({ ok: false })));
    if (result?.ok) visited += 1;
  }
  return visited;
}

function drySolidBlock(b) { return !!b && b.boundingBox === "block" && !DRY_BAD_BLOCKS.test(normalizeName(b.name)); }

function safeIngotDrop(bot, drop, me) {
  const p = drop?.position; if (!p || !me || typeof bot?.blockAt !== "function") return false;
  if (dist(me, p) > 6.0 || Math.abs(Number(p.y) - Number(me.y)) > 2.5) return false;
  const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z));
  try {
    const below = bot.blockAt(new Vec3(x, y - 1, z)), deep = bot.blockAt(new Vec3(x, y - 2, z)), feet = bot.blockAt(new Vec3(x, y, z));
    if (!drySolidBlock(below) || !drySolidBlock(deep) || !feet || feet.boundingBox === "block" || HOT_BLOCKS.test(normalizeName(feet.name))) return false;
    let sideSolid = 0;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = bot.blockAt(new Vec3(x + ox, y, z + oz)), b = bot.blockAt(new Vec3(x + ox, y - 1, z + oz));
      if ((a && HOT_BLOCKS.test(normalizeName(a.name))) || (b && HOT_BLOCKS.test(normalizeName(b.name)))) return false;
      if (drySolidBlock(b)) sideSolid += 1;
    }
    return sideSolid >= 4;
  } catch { return false; }
}

function cellWalkable(bot, x, y, z) { try { const head = bot.blockAt(new Vec3(x, y + 1, z)), feet = bot.blockAt(new Vec3(x, y, z)), below = bot.blockAt(new Vec3(x, y - 1, z)), deep = bot.blockAt(new Vec3(x, y - 2, z)); return !!feet && feet.boundingBox !== "block" && !HOT_BLOCKS.test(normalizeName(feet.name)) && !(head && (head.boundingBox === "block" || HOT_BLOCKS.test(normalizeName(head.name)))) && drySolidBlock(below) && drySolidBlock(deep); } catch { return false; } }
function retreatSafeCell(bot, x, y, z) { if (!cellWalkable(bot, x, y, z)) return false; const at = (xx, yy, zz) => { try { return bot.blockAt(new Vec3(xx, yy, zz)); } catch { return null; } }, hot = (xx, yy, zz) => { const b = at(xx, yy, zz); return !b || HOT_BLOCKS.test(normalizeName(b.name)); }; for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (hot(x + ox, y, z + oz) || hot(x + ox, y - 1, z + oz)) return false; const sideOk = (sx, sz) => { let solid = false; for (const yy of [y, y - 1, y - 2]) { const b = at(sx, yy, sz); if (b && HOT_BLOCKS.test(normalizeName(b.name))) return false; if (drySolidBlock(b)) solid = true; } return solid; }; return (sideOk(x + 1, z) || sideOk(x - 1, z)) && (sideOk(x, z + 1) || sideOk(x, z - 1)); } function openAirCell(bot, x, y, z) { try { const b = bot.blockAt(new Vec3(x, y, z)); return !!b && b.boundingBox !== "block" && !HOT_BLOCKS.test(normalizeName(b.name)); } catch { return false; } }
function safePath(bot, from, to) {
  const fx = Number(from?.x), fy = Math.floor(Number(from?.y)), fz = Number(from?.z), tx = Number(to?.x), tz = Number(to?.z);
  if (![fx, fy, fz, tx, tz].every(Number.isFinite) || typeof bot?.blockAt !== "function") return false;
  const d = Math.hypot(tx - fx, tz - fz), steps = Math.max(1, Math.ceil(d / 0.5)); let px = null, pz = null;
  for (let i = 0; i <= steps; i++) {
    const x = Math.floor(fx + (tx - fx) * (i / steps)), z = Math.floor(fz + (tz - fz) * (i / steps));
    if (!retreatSafeCell(bot, x, fy, z) || (px != null && px !== x && pz !== z && (!retreatSafeCell(bot, x, fy, pz) || !retreatSafeCell(bot, px, fy, z)))) return false;
    px = x; pz = z;
  }
  return true;
}

function preOfferStepBack(bot, piglin, state, now) {
  const me = bot?.entity?.position, pp = piglin?.position;
  if (!me || !pp || typeof bot?.blockAt !== "function" || typeof bot?.setControlState !== "function") return 0;
  const d = dist(me, pp); if (!(d < 2.2)) return 0;
  let ux = (Number(me.x) - Number(pp.x)) / (d || 1), uz = (Number(me.z) - Number(pp.z)) / (d || 1);
  if (!Number.isFinite(ux) || !Number.isFinite(uz) || (Math.abs(ux) < 1e-6 && Math.abs(uz) < 1e-6)) { ux = -1; uz = 0; }
  const target = Number(state?._plannerBarterSaferOfferUntil || 0) > now ? 3.6 : 2.9;
  const cand = new Vec3(Number(pp.x) + ux * target, Number(me.y), Number(pp.z) + uz * target);
  if (!safeIngotDrop(bot, { position: cand }, me) || !safePath(bot, me, cand)) return 0;
  return Math.max(120, Math.min(500, Math.round(((target - d) / 4.317) * 1000)));
}

function budgetLeft(budget) { const gb = budget && typeof budget === "object" ? budget : null, cap = gb ? Math.min(2, Number(gb.max ?? 2)) : 2; return !gb || Number(gb.count ?? gb.used ?? 0) < cap; }
function spendBudget(budget) { const gb = budget && typeof budget === "object" ? budget : null; if (gb) gb.count = Number(gb.count ?? gb.used ?? 0) + 1; }

async function pickupSafeIngot(bot, ctx, drop, me, budget = ctx?.gotoBudget || { count: 0, max: 2 }) {
  if (!drop || !safeIngotDrop(bot, drop, me) || !budgetLeft(budget) || combatYieldState(bot)?.active) return false; spendBudget(budget);
  const p = drop.position, mv = bot?.pathfinder?.movements, hasCanDig = !!mv && Object.prototype.hasOwnProperty.call(mv, "canDig"), prevCanDig = hasCanDig ? mv.canDig : undefined; if (mv) mv.canDig = false;
  try { const res = await controlled(ctx.control, ctx.token, async () => executeAction(bot, { type: "goto", x: p.x, y: p.y, z: p.z, range: 0.6, timeoutMs: 3000, allowWet: false }, ctx.mcData).catch(() => ({ ok: false }))); return res?.ok === true; } finally { if (mv) { if (hasCanDig) mv.canDig = prevCanDig; else delete mv.canDig; } }
}

function nearestPiglinCandidate(bot, maxDistance = 18, state = null, now = Date.now()) {
  const me = bot?.entity?.position; if (!me) return null;
  let best = null, bestD = Infinity;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot.entity || !liveEntity(e) || normalizeName(e?.name ?? e?.displayName) !== "piglin" || isPiglinBanned(state, e, now)) continue;
    const d = dist(me, e.position);
    if (Number.isFinite(d) && d <= maxDistance && d < bestD) { best = e; bestD = d; }
  }
  return best;
}

async function resetIngotTimeout(bot, ctx, state, tx, drops, now, budget = ctx?.gotoBudget || { count: 0, max: 2 }) {
  const me = bot?.entity?.position, drop = drops?.[0] || null;
  const picked = drop && me ? await pickupSafeIngot(bot, ctx, drop, me, budget).catch(() => false) : false;
  let piglin = tx?.piglinId != null ? bot?.entities?.[tx.piglinId] : null; if (!piglin?.position || isPiglinBanned(state, piglin, now)) piglin = nearestPiglinCandidate(bot, 18, state, now);
  const pKeys = piglin ? piglinBanKeys(piglin) : [], uKey = piglin ? (piglin.id != null ? "id:" + piglin.id : pKeys[0]) : null, calmBan = piglin ? liveEntity(piglin) && isCalmAdultPiglin(piglin, bot) && !piglinSpooked(bot, piglin) : false, usedMap = state?._barterBanShortUsed, shortBan = calmBan && !(uKey && Number(usedMap?.[uKey]) > now) && !pKeys.some((k) => Number(state?.barterBannedPiglins?.[k]) > now);
  const banned = banPiglin(state, piglin, now, { short: shortBan }); ignoreWorldIngots(state, drops, now);
  clearBarterState(state); state._plannerBarterCooldownUntil = 0; state._plannerBarterWorldIngot = null;
  if (typeof ctx?.log === "function") ctx.log(`[nether-barter] transaction reset reason=pickup-timeout piglin=${piglin?.id ?? tx?.piglinId ?? "none"} banned=${banned ? 1 : 0} drops=${drops?.length || 0} pickup=${picked ? "ok" : "skipped"} banTtlMs=${shortBan ? BARTER_BAN_SHORT_MS : BARTER_BAN_TTL_MS}`);
  return waiting("barter verified pickup timeout — transaction reset before another ingot", { phase: "barter", reason: "pickup-timeout" });
}
const CRAFT_GOLD_BLOCK_RE = /^(nether_gold_ore|gilded_blackstone|gold_block|raw_gold_block|gold_ore|deepslate_gold_ore)$/;
async function placeBarterCraftTable(bot, ctx, now) {
  if (typeof bot?.blockAt !== "function" || countExact(bot, "crafting_table") < 1) return null; const me = bot?.entity?.position; if (!me) return null; const bx = Math.floor(Number(me.x)), by = Math.floor(Number(me.y)), bz = Math.floor(Number(me.z)); if (![bx, by, bz].every(Number.isFinite)) return null;
  const at = (x, y, z) => { try { return bot.blockAt(new Vec3(x, y, z)); } catch { return null; } }, openOk = (b) => !!b && b.boundingBox !== "block" && !HOT_BLOCKS.test(normalizeName(b.name)) && !CRAFT_GOLD_BLOCK_RE.test(normalizeName(b.name)), solidOk = (b) => !!b && b.boundingBox === "block" && !DRY_BAD_BLOCKS.test(normalizeName(b.name)) && !CRAFT_GOLD_BLOCK_RE.test(normalizeName(b.name)) && !HOT_BLOCKS.test(normalizeName(b.name));
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const tx2 = bx + dx, ty2 = by, tz2 = bz + dz, support = at(tx2, ty2 - 1, tz2), feet = at(tx2, ty2, tz2), head = at(tx2, ty2 + 1, tz2); if (!solidOk(support) || !openOk(feet) || !openOk(head)) continue; let hot = false; for (const [ax, ay, az] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const nb = at(tx2 + ax, ty2 + ay, tz2 + az); if (!nb || HOT_BLOCKS.test(normalizeName(nb.name)) || CRAFT_GOLD_BLOCK_RE.test(normalizeName(nb.name))) { hot = true; break; } } if (hot) continue;
    const res = await controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "place", item: "crafting_table", x: tx2, y: ty2, z: tz2 }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) }))); if (res?.ok === true && normalizeName(at(tx2, ty2, tz2)?.name) === "crafting_table") return { x: tx2, y: ty2, z: tz2, placedAt: now }; }
  return null;
}
async function reclaimBarterCraftTable(bot, ctx, t) {
  if (!t || typeof bot?.blockAt !== "function") return false; const at = () => { try { return bot.blockAt(new Vec3(t.x, t.y, t.z)); } catch { return null; } }, block = at(); if (normalizeName(block?.name) !== "crafting_table") return false; const items = bot?.inventory?.items?.() || [], find = (re) => items.find((i) => re.test(normalizeName(i?.name)) && (Number(i?.count) || 0) > 0), tool = find(/^(wooden|stone|iron|golden|diamond|netherite)_axe$/) || find(/^stone_pickaxe$/), held = normalizeName(bot?.heldItem?.name); if (!tool && /^(iron|diamond|netherite)_pickaxe$/.test(held)) return false;
  const hadLock = Object.prototype.hasOwnProperty.call(bot, "_toolLock"), prevLock = bot._toolLock, restoreLock = () => { if (hadLock) bot._toolLock = prevLock; else delete bot._toolLock; }; bot._toolLock = true; try { return await controlled(ctx.control, ctx.token, async () => { try { if (combatYieldState(bot)?.active) return false; if (tool && typeof bot?.equip === "function") { try { await bot.equip(tool, "hand"); } catch { /* hand fallback */ } } if (combatYieldState(bot)?.active || /^(iron|diamond|netherite)_pickaxe$/.test(normalizeName(bot?.heldItem?.name))) return false; let dug = false; if (typeof bot?.dig === "function") { try { await bot.dig(block); dug = true; } catch { /* fall through to action dig */ } } if (!dug) { const res = await (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "dig", x: t.x, y: t.y, z: t.z, timeoutMs: 6000 }, ctx.mcData).catch(() => ({ ok: false })); dug = res?.ok === true; } return dug && normalizeName(at()?.name) !== "crafting_table"; } finally { restoreLock(); } }); } catch { restoreLock(); return false; }
}

function findPiglinSafeGoldOre(bot, ctx, state) {
  const keep = (hit) => { const pos = hit?.position || hit; return !!pos && !piglinNearPoint(bot, pos, GOLD_PIGLIN_FILTER_RADIUS); }; const wrap = (opts = {}) => { const prev = opts?.useExtraInfo; return { ...opts, useExtraInfo: (blk) => keep(blk) && (typeof prev === "function" ? prev(blk) : true) }; };
  const filtered = new Proxy(bot, { get(target, prop) {
    if (prop === "findBlocks") return (opts = {}) => { try { return (typeof target.findBlocks === "function" ? target.findBlocks(wrap(opts)) || [] : []).filter(keep); } catch { return []; } };
    if (prop === "findBlock") return (opts = {}) => { try { const hit = typeof target.findBlock === "function" ? target.findBlock(wrap(opts)) : null; return hit && keep(hit) ? hit : null; } catch { return null; } };
    const value = Reflect.get(target, prop, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  return findSafeGoldOre(filtered, 32, state);
}

function liveDangerPiglin(bot, radius = GOLD_GUARD_RADIUS) {
  const me = bot?.entity?.position; if (!me) return null;
  for (const e of Object.values(bot?.entities || {})) { if (!e?.position || e === bot.entity || !liveEntity(e)) continue; const name = normalizeName(e?.name ?? e?.displayName), adult = name === "piglin" ? isAdultPiglin(e, bot) : name === "piglin_brute"; if (adult && dist(me, e.position) <= radius) return e; }
  return null;
}

function awayDirFromPiglins(bot, me, radius = 20) {
  let sx = 0, sz = 0;
  for (const e of Object.values(bot?.entities || {})) { if (!e?.position || e === bot.entity || !liveEntity(e) || !piglinGuardName(e)) continue; const d = dist(me, e.position); if (!(d <= radius)) continue; const denom = Math.max(0.5, d); sx += (Number(me.x) - Number(e.position.x)) / denom; sz += (Number(me.z) - Number(e.position.z)) / denom; }
  return quantizeDir(sx, sz);
}

function nearestGuardDistance(bot, pos, radius = 40) {
  let best = Infinity;
  for (const e of Object.values(bot?.entities || {})) { if (!e?.position || e === bot.entity || !liveEntity(e) || !piglinGuardName(e)) continue; const d = dist(pos, e.position); if (d <= radius && d < best) best = d; }
  return best;
}

function retreatTarget(bot, me, away, deadline = Date.now() + 40, visited = null) {
  if (typeof bot?.blockAt !== "function" || !me) return null; const bx = Math.floor(Number(me.x)), by = Math.floor(Number(me.y)), bz = Math.floor(Number(me.z)); if (![bx, by, bz].every(Number.isFinite)) return null;
  const current = nearestGuardDistance(bot, me), dirs = DIR8.map(([dx, dz]) => { const align = dx * away.dx + dz * away.dz, lateral = Math.abs(dx * away.dz - dz * away.dx); return { dx, dz, align, lateral }; }).filter((d) => d.align >= 0 || (!away.dx && !away.dz)).sort((a, b) => b.align - a.align || a.lateral - b.lateral);
  let fallback = null, fallbackD = current;
  for (const d of dirs) { if (Date.now() >= deadline) return fallback; let cx = bx, cy = by, cz = bz; const cells = [];
    for (let s = 1; s <= 14; s++) { if (Date.now() >= deadline) return fallback; const nx = bx + d.dx * s, nz = bz + d.dz * s; let ny = null; for (const cand of [cy, cy + 1, cy - 1]) { if (!retreatSafeCell(bot, nx, cand, nz) || (d.dx && d.dz && (!retreatSafeCell(bot, nx, cand, cz) || !retreatSafeCell(bot, cx, cand, nz))) || (cand > cy && !openAirCell(bot, nx, cy + 2, nz)) || (cand < cy && !openAirCell(bot, nx, cy + 1, nz))) continue; ny = cand; break; } if (ny == null) break; cells.push({ x: nx, y: ny, z: nz }); cx = nx; cy = ny; cz = nz; }
    for (let r = cells.length; r >= 4; r--) { if (Date.now() >= deadline) return fallback; const c = cells[r - 1]; if (retreatCellBlocked(visited, c.x, c.y, c.z, Date.now())) continue; const cand = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, gap = nearestGuardDistance(bot, cand); if (gap <= current + 0.5) continue; if (gap > GOLD_GUARD_RADIUS) return cand; if (gap > fallbackD) { fallback = cand; fallbackD = gap; } } }
  return fallback;
}

async function goldPiglinGuardStep(bot, ctx, state, budget) {
  if (combatYieldState(bot)?.active) return blocked("barter retreat yielding to active combat", { phase: "barter", reason: "combat-yield" }); const denied = () => blocked("mining safe gold ore denied: live piglin within 16m", { phase: "barter", reason: "gold-piglin-guard" });
  const danger = liveDangerPiglin(bot, GOLD_GUARD_RADIUS); if (!danger) return denied();
  const trader = nearestCalmPiglin(bot, 20, state); if (trader && !piglinSpooked(bot, trader)) rememberTrader(state, trader, Date.now());
  if (combatYieldState(bot)?.active) return denied();
  const local = budget && typeof budget === "object" ? budget : { count: 0, max: 2 }, me = bot?.entity?.position; if (!me) return denied();
  const now = Date.now(), away = awayDirFromPiglins(bot, me, 20), course = barterCourse(state), visited = retreatVisited(course, now), current = nearestGuardDistance(bot, me);
  let target = retreatTarget(bot, me, away, now + 40, visited), wallDir = retreatCarveDir(bot, me, away); if (!target) target = findRetreatBfsTarget(bot, me, away, { visited, now, budgetMs: 15 }); if (!target && !wallDir && pruneOldRetreatVisited(course, now) > 0) { target = retreatTarget(bot, me, away, now + 40, visited) || findRetreatBfsTarget(bot, me, away, { visited, now, budgetMs: 15 }); wallDir = retreatCarveDir(bot, me, away); } const gap = target ? nearestGuardDistance(bot, target) : -Infinity, streak = Number(course._piglinRetreatStreak || 0);
  const fullWalk = !!target && gap > GOLD_GUARD_RADIUS, micro = !!target && !fullWalk && gap - current < 4.0, stuck = !!wallDir && micro && streak >= 1, walkOk = !!target && (fullWalk || (!stuck && gap > current + 0.5)) && budgetLeft(local);
  if (walkOk) { spendBudget(local); const mv = bot?.pathfinder?.movements, hasCanDig = !!mv && Object.prototype.hasOwnProperty.call(mv, "canDig"), prevCanDig = hasCanDig ? mv.canDig : undefined; if (mv) mv.canDig = false;
    const startPos = { x: Number(me.x), y: Number(me.y), z: Number(me.z) }; let moved; try { moved = await controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "goto", x: target.x, y: target.y, z: target.z, range: 1, timeoutMs: 4500, allowWet: false }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) }))); } finally { if (mv) { if (hasCanDig) mv.canDig = prevCanDig; else delete mv.canDig; } }
    const curMe = bot?.entity?.position || me, botMoved = Math.hypot(Number(curMe.x) - startPos.x, Number(curMe.y) - startPos.y, Number(curMe.z) - startPos.z); if (moved?.ok && botMoved >= 0.5) { markRetreatVisited(course, startPos, now); course._piglinRetreatStreak = nearestGuardDistance(bot, curMe) > GOLD_GUARD_RADIUS ? 0 : streak + 1; resetPlannerHolds(ctx); return acted("retreating >16m from piglins to mine gold", { phase: "barter", reason: "gold-piglin-retreat", x: target.x, y: target.y, z: target.z }); }
    if (moved?.ok) { markRetreatVisited(course, target, now); course._piglinRetreatStreak = streak + 1; return acted("retreating >16m from piglins to mine gold", { phase: "barter", reason: "gold-piglin-retreat", x: target.x, y: target.y, z: target.z }); } markRetreatVisited(course, target, now); course._piglinRetreatStreak = streak + 1; }
  const cMe = bot?.entity?.position || me, cAway = awayDirFromPiglins(bot, cMe, 20), cWall = retreatCarveDir(bot, cMe, cAway); if (cWall) { const dc = await directCarveStep(bot, state, course, { mode: "retreat", preferredDir: cWall, alignDir: cAway, forbidGoldOre: true, log: ctx?.log, now: Date.now(), me: cMe }); if (dc?.acted && Number(dc.dug) > 0) { noteBarterCarve(ctx, dc); const postMe = bot?.entity?.position || cMe; course._piglinRetreatStreak = nearestGuardDistance(bot, postMe) > GOLD_GUARD_RADIUS ? 0 : Math.max(1, Number(course._piglinRetreatStreak || 0)); return acted("carving >16m from piglins to mine gold", { phase: "barter", reason: "gold-piglin-retreat", carved: dc.dug, stepped: dc.stepped }); } }
  return denied();
}

async function digVisibleGold(bot, ctx, state = ctx?.state || {}, budget = ctx?.gotoBudget, now = Date.now()) {
  if (goldMiningPiglinBlocked(bot)) return await goldPiglinGuardStep(bot, ctx, state, budget);
  let ore = findSafeGoldOre(bot, 32, state);
  if (ore?.position && piglinNearPoint(bot, ore.position, GOLD_PIGLIN_FILTER_RADIUS)) {
    const safe = findPiglinSafeGoldOre(bot, ctx, state);
    if (!safe?.position || piglinNearPoint(bot, safe.position, GOLD_PIGLIN_FILTER_RADIUS)) return { guardSkipped: true, message: "mining safe gold ore denied: target within 16m of a live piglin", reason: "gold-piglin-guard" };
    ore = safe;
  }
  if (!ore?.position) return null;
  if (goldMiningPiglinBlocked(bot, ore.position)) return { guardSkipped: true, message: "mining safe gold ore denied: target within 16m of a live piglin", reason: "gold-piglin-guard" };
  const p = ore.position;
  const dug = await controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "dig", x: p.x, y: p.y, z: p.z, timeoutMs: 12000 }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err })));
  return dug?.ok ? acted("mining safe gold ore for barter", { phase: "barter" }) : blocked(`gold ore dig failed: ${dug?.message || "no route"}`, { reason: "gold-route" });
}

/** One conservative piglin transaction: at most one ingot in flight; reconnect never tosses a second blind ingot. */
export async function barterStep(bot, ctx) {
  const snapshot = ctx.snapshot, state = ctx.state || {}, budget = ctx?.gotoBudget && typeof ctx.gotoBudget === "object" ? ctx.gotoBudget : { count: 0, max: 2 };
  if (!isNetherDimension(snapshot?.dimension)) return waiting("barter waits for the nether", { phase: "barter" });
  if (barterComplete(snapshot)) { if (barterState(state)) clearBarterState(state); clearBarterMemory(state); return done("barter complete: pearls and fire resistance secured", { phase: "barter" }); }
  if (snapshot?.armor?.hasGoldHelmet !== true) return blocked("calm piglin barter requires a worn golden helmet", { reason: "gold-helmet-required" });
  const now = Date.now(), timeoutMs = Number(ctx.barterTimeoutMs) || BARTER_TIMEOUT_MS;
  let tx = barterState(state);
  if (tx) {
    if (!Number.isFinite(Number(tx.hardDeadline))) tx.hardDeadline = Number(tx.offeredAt || tx.startedAt || now) + BARTER_WORLD_INGOT_MAX_MS;
    if (tx.generation !== ctx.control?.generation) {
      // Transaction is world state across reconnects; only world payout/unclaimed/hand evidence resolves it.
      tx.generation = ctx.control?.generation ?? tx.generation;
      tx.reconnects = (tx.reconnects || 0) + 1;
      tx.timeoutAt = Math.min(Math.max(Number(tx.timeoutAt) || 0, now + timeoutMs), Number(tx.hardDeadline));
      const waitUntil = Number(tx.claimedAt ? tx.payoutDeadline : tx.hardDeadline) || now + timeoutMs;
      return yielded("barter reconnect — transaction preserved, no blind ingot", { phase: "barter", reason: "reconnect", expectedWait: true, pauseUntil: waitUntil });
    }
    const evidence = unresolvedBarterEvidence(bot, tx, state);
    const settled = tx.claimedAt || !(evidence.goldDrops.length && !evidence.piglinHasGold);
    const early = inventoryPayout(bot, tx);
    if (early && settled) return confirmBarterPayout(state, ctx, early, bot, tx);
    await pickupBarterLoot(bot, ctx, 8, tx, budget).catch(() => 0);
    const paid = settled ? (inventoryPayout(bot, tx) || freshLootPayout(bot, tx)) : null;
    if (paid) return confirmBarterPayout(state, ctx, paid, bot, tx);
    if (selfPickupReturned(bot, tx, evidence)) return resetSelfPickup(state, ctx, tx, now);
    const hard = Number(tx.hardDeadline);
    if (!tx.claimedAt && now >= hard) return await resetIngotTimeout(bot, ctx, state, tx, evidence.goldDrops, now, budget);
    if (!tx.claimedAt && liveEntity(evidence.piglin) && (evidence.piglinHasGold || evidence.goldDrops.length === 0)) {
      tx.claimedAt = now; tx.payoutDeadline = now + BARTER_PAYOUT_WINDOW_MS; tx.phase = "claimed";
      if (typeof ctx?.log === "function") ctx.log(`[nether-barter] piglin claimed ingot tx payoutWindowMs=${BARTER_PAYOUT_WINDOW_MS}`);
    }
    if (tx.claimedAt) {
      const payoutUntil = Number(tx.payoutDeadline || 0);
      if (now >= payoutUntil) return await resetIngotTimeout(bot, ctx, state, tx, evidence.goldDrops, now, budget);
      return waiting("waiting for piglin barter payout", { phase: "barter", reason: "payout-window", expectedWait: true, pauseUntil: payoutUntil });
    }
    if (evidence.goldDrops.length) tx.worldIngotPasses = Number(tx.worldIngotPasses || 0) + 1; const pigNow = tx.piglinId != null ? bot?.entities?.[tx.piglinId] : null, pickupCalm = liveEntity(pigNow) && isCalmAdultPiglin(pigNow, bot) && !piglinSpooked(bot, pigNow), verifyUntil = Math.min((Number.isFinite(Number(tx.offeredAt)) ? Number(tx.offeredAt) : Number(tx.startedAt ?? now)) + 6000, Number.isFinite(Number(tx.hardDeadline)) ? Number(tx.hardDeadline) : hard);
    if (evidence.goldDrops.length && (Number(tx.worldIngotPasses || 0) >= 3 || (now > verifyUntil && !Number(tx.reconnects || 0))) && (!pickupCalm || now >= verifyUntil)) return await resetIngotTimeout(bot, ctx, state, tx, evidence.goldDrops, now, budget);
    if (evidence.goldDrops.length) return waiting("gold ingot still in the world — verifying piglin pickup before another offer", { phase: "barter", expectedWait: true, pauseUntil: verifyUntil });
    if (evidence.lootDrops.length) return waiting("barter loot still in the world — collecting before another offer", { phase: "barter", expectedWait: true, pauseUntil: hard });
    if (now >= tx.timeoutAt) { clearBarterState(state); state._plannerBarterCooldownUntil = now + 500; return waiting("barter verified unpaid/unclaimed — transaction reset before another ingot", { phase: "barter", reason: "unpaid-reset", expectedWait: true, pauseUntil: now + 500 }); }
    return waiting("waiting for piglin barter payout", { phase: "barter", reason: "payout-window", expectedWait: true, pauseUntil: hard });
  }
  if (now < Number(state._plannerBarterCooldownUntil || 0)) return waiting("barter verification cooldown", { phase: "barter", reason: "cooldown", expectedWait: true, pauseUntil: Number(state._plannerBarterCooldownUntil) });
  const restock = barterCourse(state)?._barterGoldRestock;
  const craftCourse = barterCourse(state), craftGold = goldIngredientCounts(bot, snapshot).ingots, nuggetCount = countExact(bot, "gold_nugget");
  if (craftGold === 0 && nuggetCount >= 9 && now >= Number(craftCourse?._nuggetCraftCooldownUntil || 0)) {
    if (combatYieldState(bot)?.active) return blocked("barter nugget craft yielded to active combat", { phase: "barter", reason: "combat-yield" }); const craftCtx = ctx?.snapshot?.inventory?.exact ? { ...ctx, snapshot: { ...ctx.snapshot, inventory: { ...ctx.snapshot.inventory, exact: { ...ctx.snapshot.inventory.exact, gold_nugget: Math.max(Number(ctx.snapshot.inventory.exact.gold_nugget) || 0, nuggetCount) } } } } : ctx;
    const directCraft = await craftGoldIngotFromNuggets(bot, craftCtx).catch(() => null);
    if (directCraft?.ok) return acted("crafted gold_ingot from 9 nuggets for barter", { phase: "barter", reason: "craft-barter-ingot", crafted: Number(directCraft.count) || 1 });
    const craftTable = await placeBarterCraftTable(bot, ctx, now);
    const stagedCraft = craftTable ? await craftGoldIngotFromNuggets(bot, craftCtx).catch(() => null) : null;
    const reclaimed = craftTable ? await reclaimBarterCraftTable(bot, ctx, craftTable) : false;
    if (stagedCraft?.ok) return acted("crafted gold_ingot from nuggets for barter", { phase: "barter", reason: "craft-barter-ingot", crafted: Number(stagedCraft.count) || 1, tableReclaimed: reclaimed });
    craftCourse._nuggetCraftCooldownUntil = now + 15_000;
  }
  if (restock?.active === true) {
    const gc = goldIngredientCounts(bot, snapshot), started = Number(restock.startedAt ?? now), doneRestock = gc.equiv >= Number(restock.targetIngots || 4) || (now - started >= 90_000 && gc.equiv >= 1);
    if (doneRestock) restock.active = false;
    else { const mined = await digVisibleGold(bot, ctx, state, budget, now); if (mined?.status === "acted") return mined; if (mined && !mined.guardSkipped && mined.reason !== "gold-route") return mined; const curMe = bot?.entity?.position, gd = nearestGuardDistance(bot, curMe); if (mined?.guardSkipped && gd <= GOLD_GUARD_RADIUS) return await goldPiglinGuardStep(bot, ctx, state, budget); const away = gd <= 40 ? awayDirFromPiglins(bot, curMe, 40) : null, scoutCtx = ctx?.gotoBudget ? ctx : { ...ctx, gotoBudget: budget }, scout = await scoutStep(bot, scoutCtx, { key: "_plannerGoldScout", label: "gold", radius: 16, timeoutMs: 6500, ...(away && (away.dx || away.dz) ? { preferredDir: away } : {}) }); if (scout.status === "acted") return scout; if (mined?.guardSkipped && nearestGuardDistance(bot, bot?.entity?.position) <= GOLD_GUARD_RADIUS) return await goldPiglinGuardStep(bot, ctx, state, budget); return blocked(`barter gold exhausted (helmet reserve protected); ${scout.message}`, { reason: "gold-shortage" }); }
  }
  const goldAvailable = Math.max(barterGoldAvailable(bot, snapshot), goldIngredientCounts(bot, snapshot).ingots);
  if (goldAvailable < 1) {
    const nuggetCraft = now < Number(craftCourse?._nuggetCraftCooldownUntil || 0) || combatYieldState(bot)?.active ? null : await craftGoldIngotFromNuggets(bot, ctx);
    if (nuggetCraft?.ok) return acted("crafted gold_ingot from 9 nuggets for barter", { phase: "barter", reason: "craft-barter-ingot" });
    const gc = goldIngredientCounts(bot, snapshot), course = craftCourse;
    if (gc.ingots === 0 && gc.nuggets < 9 && !barterState(state) && course && course._barterGoldRestock?.active !== true) course._barterGoldRestock = { active: true, startedAt: now, targetIngots: 4 };
    const mined = await digVisibleGold(bot, ctx, state, budget, now); const curMe = bot?.entity?.position, gd = nearestGuardDistance(bot, curMe);
    if (mined?.status === "acted") return mined; if (mined?.guardSkipped && gd <= GOLD_GUARD_RADIUS + 4) return await goldPiglinGuardStep(bot, ctx, state, budget); if (mined && !mined.guardSkipped && mined.reason !== "gold-route") return mined;
    const away = gd <= 40 ? awayDirFromPiglins(bot, curMe, 40) : null, scoutCtx = ctx?.gotoBudget ? ctx : { ...ctx, gotoBudget: budget }, scout = await scoutStep(bot, scoutCtx, { key: "_plannerGoldScout", label: "gold", radius: 16, timeoutMs: 6500, ...(away && (away.dx || away.dz) ? { preferredDir: away } : {}) });
    if (scout.status === "acted") return scout; if (mined?.guardSkipped && nearestGuardDistance(bot, bot?.entity?.position) <= GOLD_GUARD_RADIUS) return await goldPiglinGuardStep(bot, ctx, state, budget);
    return blocked(`barter gold exhausted (helmet reserve protected); ${scout.message}`, { reason: "gold-shortage" });
  }
  const piglin = nearestCalmPiglin(bot, 18, state);
  if (!piglin?.position) {
    const me = bot?.entity?.position, course = barterCourse(state);
    if (course._lastTraderPos && typeof course._lastTraderPos === "object" && (!me || now - Number(course._lastTraderPos.at || 0) > TRADER_TTL_MS || Math.hypot(Number(course._lastTraderPos.x) - Number(me.x), Number(course._lastTraderPos.z) - Number(me.z)) > 96)) course._lastTraderPos = null;
    const biome = detectNetherBiome(bot, me);
    if (isNonPiglinBiome(biome)) {
      if (!course.portalPos && state?.portalPos) course.portalPos = state.portalPos; const tr = course._lastTraderPos, td = tr && me ? Math.hypot(Number(tr.x) - Number(me.x), Number(tr.z) - Number(me.z)) : NaN; if (tr && typeof tr === "object" && [tr.x, tr.y, tr.z].every((v) => Number.isFinite(Number(v))) && now - Number(tr.at || 0) <= TRADER_TTL_MS && td >= 4 && td <= 96 && (!course._lastPiglinBiomePos || Number(tr.at || 0) >= Number(course._lastPiglinBiomePos.at || 0))) course._lastPiglinBiomePos = { x: Number(tr.x), y: Number(tr.y), z: Number(tr.z), at: Number(tr.at || now) };
      ensureBiomeExitCourse(bot, state, course, biome, { log: ctx.log });
      const result = await scoutStep(bot, ctx, { key: "_plannerPiglinScout", label: "biome-exit", radius: 14, timeoutMs: 6500, preferredDir: course.biomeExitDir });
      const tag = `exiting_${biome}_for_piglin`, suffix = result?.reason && result.reason !== "biome-exit" ? `:${result.reason}` : "";
      return result && typeof result === "object" ? { ...result, reason: `${tag}${suffix}` } : result;
    }
    resetBiomeExitCourse(course); const far = findFarCalmPiglin(bot, state, now, { isCalm: isCalmAdultPiglin, isBanned: (s, e, t) => isPiglinBanned(s, e, t) || farPiglinBlocked(course, e, t), isSpooked: piglinSpooked }); if (far?.position && findGoldIngot(bot)) { if (combatYieldState(bot)?.active) return blocked("far piglin homing yielded to active combat", { phase: "barter", reason: "combat-yield" }); const curMe = bot?.entity?.position || me, farPos = far.position, farDy = Math.abs(Number(farPos.y) - Number(curMe.y)), distBefore = dist(curMe, farPos), failCount = farPiglinFailCount(course, far, now); let gotoOk = false, gotoNote = "skipped", gotoSuperseded = false; if (budgetLeft(budget) && (farDy <= 12 || failCount === 0)) { spendBudget(budget); const mv = bot?.pathfinder?.movements, hasCanDig = !!mv && Object.prototype.hasOwnProperty.call(mv, "canDig"), prevCanDig = hasCanDig ? mv.canDig : undefined, startPos = { x: Number(curMe.x), y: Number(curMe.y), z: Number(curMe.z) }; if (mv) mv.canDig = false; let moved; try { moved = await controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "goto", x: farPos.x, y: farPos.y, z: farPos.z, range: 3.5, timeoutMs: 4500, allowWet: false }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) }))); } finally { if (mv) { if (hasCanDig) mv.canDig = prevCanDig; else delete mv.canDig; } } const afterMe = bot?.entity?.position || curMe, botMoved = Math.hypot(Number(afterMe.x) - startPos.x, Number(afterMe.y) - startPos.y, Number(afterMe.z) - startPos.z), distAfter = dist(afterMe, farPos); gotoNote = moved?.ok === true ? (botMoved >= 0.5 && distBefore - distAfter >= 0.25 ? "ok" : "no-progress") : String(moved?.message || moved?.reason || "failed"); gotoOk = moved?.ok === true && botMoved >= 0.5 && distBefore - distAfter >= 0.25; gotoSuperseded = moved?.ok !== true && /goal superseded/i.test(gotoNote); if (gotoOk) { resetPlannerHolds(ctx); clearFarPiglinFail(course, far); rememberTrader(state, far, now); if (typeof ctx?.log === "function") ctx.log(`[nether-barter] far-piglin homing goto d=${distAfter.toFixed(1)} dy=${(Number(farPos.y) - Number(curMe.y)).toFixed(1)}`); return acted("homing toward distant calm piglin", { phase: "barter", reason: "far-piglin-homing" }); } } if (!gotoOk) { const cMe = bot?.entity?.position || curMe, cDx = Number(farPos.x) - Number(cMe.x), cDz = Number(farPos.z) - Number(cMe.z), cDH = Math.hypot(cDx, cDz), tDir = cDH >= 1.5 ? { dx: Math.sign(cDx), dz: Math.sign(cDz) } : farCardinalDryDir(bot, cMe, far); let dc = null, atFn = (x, y, z) => { try { return bot.blockAt(new Vec3(x, y, z)); } catch { return null; } }, hasAdjCarve = (pos) => { const cy = Math.floor(Number(pos.y)), cx0 = Math.floor(Number(pos.x)), cz0 = Math.floor(Number(pos.z)), cre = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/; for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const oy of [0, 1]) { const b = atFn(cx0 + ox, cy + oy, cz0 + oz); if (b && b.boundingBox === "block" && cre.test(normalizeName(b.name))) return true; } return false; }, freshCarve = () => { const rMe = bot?.entity?.position || cMe, rDx = Number(farPos.x) - Number(rMe.x), rDz = Number(farPos.z) - Number(rMe.z), rDH = Math.hypot(rDx, rDz), rDir = rDH >= 1.5 ? { dx: Math.sign(rDx), dz: Math.sign(rDz) } : farCardinalDryDir(bot, rMe, far), rForbidGold = nearestGuardDistance(bot, rMe) <= GOLD_GUARD_RADIUS + 4; return { rMe, rDir, rDH, rForbidGold }; }, runStepGoto = async (st) => { spendBudget(budget); const tmv = bot?.pathfinder?.movements, tHasCanDig = !!tmv && Object.prototype.hasOwnProperty.call(tmv, "canDig"), tPrevCanDig = tHasCanDig ? tmv.canDig : undefined, tStart = { x: Number(cMe.x), y: Number(cMe.y), z: Number(cMe.z) }, sDistBefore = dist(tStart, farPos); if (tmv) tmv.canDig = false; let sMoved; try { sMoved = await controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "goto", x: st.x, y: st.y, z: st.z, range: 1.5, timeoutMs: 3500, allowWet: false }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) }))); } finally { if (tmv) { if (tHasCanDig) tmv.canDig = tPrevCanDig; else delete tmv.canDig; } } const sAfter = bot?.entity?.position || cMe, sBotMoved = Math.hypot(Number(sAfter.x) - tStart.x, Number(sAfter.y) - tStart.y, Number(sAfter.z) - tStart.z), sDistAfter = dist(sAfter, farPos); if (sMoved?.ok === true && sBotMoved >= 0.5 && sDistAfter < sDistBefore - 0.25) { resetPlannerHolds(ctx); clearFarPiglinFail(course, far); rememberTrader(state, far, now); if (typeof ctx?.log === "function") ctx.log(`[nether-barter] far-piglin homing ledge-step d=${sDistAfter.toFixed(1)} dy=${(Number(farPos.y) - Number(cMe.y)).toFixed(1)}`); return acted("stepping toward distant calm piglin", { phase: "barter", reason: "far-piglin-homing" }); } (course._farStepVisited ||= {})[st.key] = now + 20_000; return null; }, runShortFarGoto = async () => { spendBudget(budget); const smv = bot?.pathfinder?.movements, sHasCanDig = !!smv && Object.prototype.hasOwnProperty.call(smv, "canDig"), sPrevCanDig = sHasCanDig ? smv.canDig : undefined, smStart = { x: Number(cMe.x), y: Number(cMe.y), z: Number(cMe.z) }, smBefore = dist(smStart, farPos), sHadLock = Object.prototype.hasOwnProperty.call(bot, "_cliffSneakLock"), sPrevLock = bot._cliffSneakLock; if (smv) smv.canDig = false; bot._cliffSneakLock = true; bot.setControlState?.("sneak", true); let sm; try { sm = await controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "goto", x: farPos.x, y: farPos.y, z: farPos.z, range: 3.5, timeoutMs: 3500, allowWet: false }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) }))); } finally { bot.setControlState?.("sneak", false); if (smv) { if (sHasCanDig) smv.canDig = sPrevCanDig; else delete smv.canDig; } if (sHadLock) bot._cliffSneakLock = sPrevLock; else delete bot._cliffSneakLock; } const smAfter = bot?.entity?.position || cMe, smMoved = Math.hypot(Number(smAfter.x) - smStart.x, Number(smAfter.y) - smStart.y, Number(smAfter.z) - smStart.z), smAfterD = dist(smAfter, farPos); if (sm?.ok === true && smMoved >= 0.5 && smBefore - smAfterD >= 0.25) { resetPlannerHolds(ctx); clearFarPiglinFail(course, far); rememberTrader(state, far, now); if (typeof ctx?.log === "function") ctx.log(`[nether-barter] far-piglin homing short goto d=${smAfterD.toFixed(1)} dy=${(Number(farPos.y) - Number(cMe.y)).toFixed(1)}`); return acted("homing toward distant calm piglin", { phase: "barter", reason: "far-piglin-homing" }); } return null; }, runCarve = async () => { const { rMe, rDir, rDH, rForbidGold } = freshCarve(); let res = await directCarveStep(bot, state, course, { mode: "piglin", target: farPos, preferredDir: rDir, alignDir: rDH >= 2.5 ? rDir : null, climbPiglin: Number(farPos.y) > Number(rMe.y) + 1.5, descendPiglin: Number(farPos.y) <= Number(rMe.y) - 1.5, forbidGoldOre: rForbidGold, log: ctx?.log, now: Date.now(), me: rMe }); if (res?.reason === "direct-carve-no-safe-dir" && !combatYieldState(bot)?.active) { const cre = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/, rdx = Math.sign(Number(rDir.dx) || 0), rdz = Math.sign(Number(rDir.dz) || 0), x0 = Math.floor(Number(rMe.x)), y0 = Math.floor(Number(rMe.y)), z0 = Math.floor(Number(rMe.z)), dirs = [[rdx, rdz], [1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz], i, arr) => (dx || dz) && arr.findIndex(([ax, az]) => ax === dx && az === dz) === i), okB = (b) => !!b && b.boundingBox === "block" && cre.test(normalizeName(b.name)) && !(rForbidGold && CRAFT_GOLD_BLOCK_RE.test(normalizeName(b.name))); let dirPick = null, digCells = []; for (const [dx, dz] of dirs) { const bx = x0 + dx, bz = z0 + dz, cells = []; for (const oy of [0, 1]) { const b = atFn(bx, y0 + oy, bz); if (okB(b)) cells.push({ x: bx, y: y0 + oy, z: bz }); } if (cells.length) { dirPick = { dx, dz }; digCells = cells; break; } } const pick = digCells.length ? mostWornStonePick(bot) : null; if (pick && typeof bot?.dig === "function") { const hadLock = Object.prototype.hasOwnProperty.call(bot, "_toolLock"), prevLock = bot._toolLock; bot._toolLock = true; let carved = 0; try { try { await bot.equip?.(pick, "hand"); } catch { /* equip refused */ } const heldOk = () => { const h = bot.heldItem; return !!h && normalizeName(h.name) === "stone_pickaxe" && Number(h.maxDurability || 0) - Number(h.durabilityUsed || 0) > 0; }; if (heldOk()) for (const c of digCells) { const live = atFn(c.x, c.y, c.z); if (!okB(live)) continue; try { await bot.dig(live, true); const after = atFn(c.x, c.y, c.z); if (after && after.boundingBox !== "block") carved += 1; } catch { /* dig failed */ } } } finally { if (hadLock || prevLock !== undefined) bot._toolLock = prevLock; else delete bot._toolLock; } if (carved > 0 && dirPick) res = { acted: true, dug: carved, stepped: false, dir: { dx: dirPick.dx, dy: 0, dz: dirPick.dz }, reason: "direct-carve", mode: "piglin" }; } } return res; }, runFallback = async () => { const { rMe, rDir, rDH, rForbidGold } = freshCarve(); if (!(rDH >= 2.5 && Number(farPos.y) <= Number(rMe.y) - 1.5)) return null; return directCarveStep(bot, state, course, { mode: "piglin", target: farPos, preferredDir: rDir, alignDir: null, climbPiglin: Number(farPos.y) > Number(rMe.y) + 1.5, descendPiglin: true, forbidGoldOre: rForbidGold, log: ctx?.log, now: Date.now(), me: rMe }); }; if (gotoSuperseded && !combatYieldState(bot)?.active) { const st0 = budgetLeft(budget) ? findFarStepTarget(bot, cMe, farPos, { at: atFn, visited: course._farStepVisited, now }) : null; if (st0) { const sr0 = await runStepGoto(st0); if (sr0) return sr0; } else if (budgetLeft(budget)) { const sh0 = await runShortFarGoto(); if (sh0) return sh0; } const rMe = bot?.entity?.position || cMe; const rCarveNeeded = Math.abs(Number(farPos.y) - Number(rMe.y)) >= 1.5 || hasAdjCarve(rMe); if (rCarveNeeded || !st0) { dc = await runCarve(); if (dc?.reason !== "combat-yield" && dc?.acted !== true) { const fb = await runFallback(); if (fb) dc = fb; } } } else { dc = await runCarve(); if (dc?.reason !== "combat-yield" && dc?.acted !== true) { const fb = await runFallback(); if (fb) dc = fb; } } if (dc?.reason === "combat-yield") return blocked("far piglin homing yielded to active combat", { phase: "barter", reason: "combat-yield" }); if (dc?.acted === true && Number(dc.dug) > 0) { noteBarterCarve(ctx, dc); const postMe = bot?.entity?.position || cMe, distAfter = dist(postMe, farPos); if (dc.stepped || distAfter < distBefore) clearFarPiglinFail(course, far); else recordFarPiglinFail(course, far, now); rememberTrader(state, far, now); if (typeof ctx?.log === "function") ctx.log(`[nether-barter] far-piglin homing carve dug=${dc.dug} stepped=${dc.stepped ? 1 : 0} d=${distAfter.toFixed(1)}`); return acted("carving toward distant calm piglin", { phase: "barter", reason: "far-piglin-homing", carved: dc.dug, stepped: dc.stepped }); } if (dc?.acted !== true && dc?.reason === "direct-carve-no-safe-dir" && !combatYieldState(bot)?.active && budgetLeft(budget)) { const stepT = findFarStepTarget(bot, cMe, farPos, { at: atFn, visited: course._farStepVisited, now }); if (stepT) { const sr = await runStepGoto(stepT); if (sr) return sr; } } const fails = recordFarPiglinFail(course, far, now); if (typeof ctx?.log === "function") ctx.log(`[nether-barter] far-piglin fail id=${far.id ?? "none"} fails=${fails} dy=${(Number(farPos.y) - Number(cMe.y)).toFixed(1)} goto=${gotoNote} carve=${dc?.reason || "none"}`); if (fails >= 3) { if (course._lastTraderPos && dist(course._lastTraderPos, farPos) <= 8) course._lastTraderPos = null; if (typeof ctx?.log === "function") ctx.log(`[nether-barter] far-piglin ban id=${far.id ?? "none"} fails=${fails} ttlMs=120000`); } if (fails < 3 || nearestGuardDistance(bot, cMe) <= GOLD_GUARD_RADIUS + 4) return blocked("far piglin homing carve unavailable", { phase: "barter", reason: "far-piglin-homing-fail" }); } }
    const traderDir = traderDirection(course, me, now);
    return scoutStep(bot, ctx?.gotoBudget ? ctx : { ...ctx, gotoBudget: budget }, { key: "_plannerPiglinScout", label: "piglin", radius: 14, timeoutMs: 6500, ...(traderDir ? { preferredDir: traderDir } : {}) });
  }
  rememberTrader(state, piglin, now);
  if (dist(bot.entity?.position, piglin.position) > 3.2) {
    const course = barterCourse(state), pkey = piglinApproachKey(piglin), distBefore = dist(bot.entity?.position, piglin.position); pruneApproachFails(course, now); if (!budgetLeft(budget)) return waiting("barter approach goto budget exhausted", { phase: "barter", reason: "goto-budget", expectedWait: true }); spendBudget(budget);
    const startPos = bot.entity?.position ? { x: Number(bot.entity.position.x), y: Number(bot.entity.position.y), z: Number(bot.entity.position.z) } : null; const runApproach = (locked) => controlled(ctx.control, ctx.token, async () => (typeof ctx?.executeAction === "function" ? ctx.executeAction : executeAction)(bot, { type: "goto", x: piglin.position.x, y: piglin.position.y, z: piglin.position.z, range: 3, timeoutMs: 9000, ...(locked ? { allowWet: false } : {}) }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))); let approached = await runApproach(false);
    if (!approached?.ok && /superseded|cliff/i.test(String(approached?.message || approached?.reason || "")) && budgetLeft(budget)) { spendBudget(budget); const mv = bot?.pathfinder?.movements, hasCanDig = !!mv && Object.prototype.hasOwnProperty.call(mv, "canDig"), prevCanDig = hasCanDig ? mv.canDig : undefined, hadLock = Object.prototype.hasOwnProperty.call(bot, "_cliffSneakLock"), prevLock = bot._cliffSneakLock; if (mv) mv.canDig = false; bot._cliffSneakLock = true;
      try { approached = await runApproach(true); } finally { bot.setControlState?.("sneak", false); if (mv) { if (hasCanDig) mv.canDig = prevCanDig; else delete mv.canDig; } if (hadLock) bot._cliffSneakLock = prevLock; else delete bot._cliffSneakLock; } }
    const curPos = bot.entity?.position, botMoved = startPos && curPos ? Math.hypot(Number(curPos.x) - startPos.x, Number(curPos.y) - startPos.y, Number(curPos.z) - startPos.z) : 0; if (approached?.ok || (botMoved >= 0.5 && distBefore - dist(curPos, piglin.position) >= 1.5)) clearApproachFail(course, pkey); else if (pkey) { const fails = recordApproachFail(course, pkey, Date.now()); if (fails >= 3) { banPiglin(state, piglin, Date.now()); if (course._lastTraderPos && dist(course._lastTraderPos, piglin.position) <= 4) course._lastTraderPos = null; } }
    if (!approached?.ok) return blocked(`piglin approach failed: ${approached?.message || "no route"}`, { reason: "piglin-route" }); return acted("approached calm adult piglin", { phase: "barter" });
  }
  const ingot = findGoldIngot(bot);
  if (!ingot) return blocked("no spendable gold ingot outside the helmet reserve", { reason: "gold-shortage" });
  const drops = goldIngotDropEntities(bot, 9, state);
  if (drops.length) {
    const prev = state._plannerBarterWorldIngot && typeof state._plannerBarterWorldIngot === "object" ? state._plannerBarterWorldIngot : null;
    const rec = prev || (state._plannerBarterWorldIngot = { firstSeenAt: now, hardDeadline: now + BARTER_WORLD_INGOT_MAX_MS, refusals: 0 });
    if (!Number.isFinite(Number(rec.hardDeadline))) rec.hardDeadline = Number(rec.firstSeenAt || now) + BARTER_WORLD_INGOT_MAX_MS;
    rec.refusals = Number(rec.refusals || 0) + 1;
    if (now >= Number(rec.hardDeadline) || rec.refusals >= 3) return await resetIngotTimeout(bot, ctx, state, null, drops, now, budget);
    return waiting("gold ingot still in the world — verifying piglin pickup before another offer", { phase: "barter", expectedWait: true, pauseUntil: Number(rec.hardDeadline) });
  }
  if (state._plannerBarterWorldIngot) state._plannerBarterWorldIngot = null;
  const nextTx = {
    piglinId: piglin.id ?? null, generation: ctx.control?.generation ?? 0,
    startInv: inventorySnapshot(bot), startGold: countItem(bot, "gold_ingot"), startLootKeys: barterLootEntities(bot, 8).map(lootKey).filter(Boolean),
    startedAt: now, timeoutAt: Math.min(now + timeoutMs, now + BARTER_WORLD_INGOT_MAX_MS), hardDeadline: now + BARTER_WORLD_INGOT_MAX_MS, worldIngotPasses: 0, phase: "created" };
  state._plannerBarter = nextTx;
  state._plannerBarterWorldIngot = null;
  const backMs = preOfferStepBack(bot, piglin, state, now);
  await controlled(ctx.control, ctx.token, async () => {
    if (typeof bot.lookAt === "function") { try { await bot.lookAt(piglin.position.offset(0, 1.6, 0)); } catch { /* look optional */ } }
    if (backMs) { bot.setControlState?.("back", true); await new Promise((resolve) => setTimeout(resolve, backMs)); bot.setControlState?.("back", false); }
    await bot.toss(ingot.type, null, 1);
  });
  nextTx.phase = "offered";
  nextTx.offeredAt = Date.now();
  nextTx.hardDeadline = nextTx.offeredAt + BARTER_WORLD_INGOT_MAX_MS;
  nextTx.timeoutAt = Math.min(now + timeoutMs, nextTx.hardDeadline);
  return acted("offered one gold ingot to piglin", { phase: "barter", milestone: "BARTER_OFFER" });
}
