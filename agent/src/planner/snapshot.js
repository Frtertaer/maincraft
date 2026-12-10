import { Vec3 } from "vec3";
import { armorPoints, foodNutrition } from "../insurance.js";

export const FIRE_RESISTANCE_EFFECT_ID = 12;
export const FIRE_RESISTANCE_POTION_IDS = new Set([12, 13]); // fire_resistance, long_fire_resistance in the 1.21.x registry order
export const WATER_POTION_IDS = new Set([1]);

export function normalizeName(value) {
  return String(value || "").toLowerCase().replace(/^minecraft:/, "").replaceAll(" ", "_");
}

export function dimensionName(botOrDimension) {
  const raw = typeof botOrDimension === "string" ? botOrDimension : botOrDimension?.game?.dimension;
  return normalizeName(raw) || "unknown";
}

export function isNetherDimension(botOrDimension) {
  return dimensionName(botOrDimension).includes("nether");
}

function posOf(pos) {
  if (!pos) return null;
  const x = Number(pos.x);
  const y = Number(pos.y);
  const z = Number(pos.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") {
    try {
      return a.distanceTo(b);
    } catch {
      /* fall through */
    }
  }
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

/**
 * Inventory items plus equipment slots 5-8 and 45, object/slot deduplicated.
 * This is a read-only view: no slot is moved and no item is mutated.
 */
export function carriedItems(bot) {
  const out = [];
  const seenObjects = new Set();
  const seenSlots = new Set();
  const push = (item, slot = null) => {
    if (!item?.name) return;
    const slotKey = slot != null ? `s${slot}` : item.slot != null ? `s${item.slot}` : null;
    if (seenObjects.has(item)) return;
    if (slotKey && seenSlots.has(slotKey)) return;
    seenObjects.add(item);
    if (slotKey) seenSlots.add(slotKey);
    out.push(item);
  };
  try {
    for (const item of bot?.inventory?.items?.() || []) push(item);
  } catch {
    /* inventory windows can be mid-update */
  }
  const slots = bot?.inventory?.slots;
  if (slots) {
    for (const slot of [5, 6, 7, 8, 45]) push(slots[slot], slot);
  }
  return out;
}

export function inventoryCounts(bot) {
  const exact = Object.create(null);
  const items = carriedItems(bot);
  for (const item of items) {
    const name = normalizeName(item.name);
    exact[name] = (exact[name] || 0) + (Number(item.count) || 0);
  }
  return { exact, items };
}

export function countExact(botOrSnapshot, name) {
  const wanted = normalizeName(name);
  if (botOrSnapshot?.inventory?.exact) return Number(botOrSnapshot.inventory.exact[wanted]) || 0;
  return inventoryCounts(botOrSnapshot).exact[wanted] || 0;
}

export function wornArmor(bot) {
  const slots = bot?.inventory?.slots || [];
  return {
    head: slots[5] || null,
    torso: slots[6] || null,
    legs: slots[7] || null,
    feet: slots[8] || null,
  };
}

export function wornArmorList(bot) {
  const worn = wornArmor(bot);
  return [worn.head, worn.torso, worn.legs, worn.feet].filter(Boolean);
}

export function wornArmorPoints(bot) {
  try {
    return armorPoints(wornArmorList(bot));
  } catch {
    return 0;
  }
}

export function offhandItem(bot) {
  return bot?.inventory?.slots?.[45] || null;
}

export function hasGoldHelmet(bot) {
  return normalizeName(bot?.inventory?.slots?.[5]?.name) === "golden_helmet";
}

function unwrapNbtValue(value) {
  if (value == null) return value;
  if (typeof value === "object" && "value" in value && Object.keys(value).length <= 2) return unwrapNbtValue(value.value);
  return value;
}

function componentEntries(item) {
  const out = [];
  const push = (type, data) => {
    if (type != null) out.push([normalizeName(type), data]);
  };
  try {
    if (item?.componentMap instanceof Map) {
      for (const [type, component] of item.componentMap.entries()) push(type, component?.data ?? component);
    } else if (item?.componentMap && typeof item.componentMap === "object") {
      for (const [type, component] of Object.entries(item.componentMap)) push(type, component?.data ?? component);
    }
  } catch {
    /* component map is best-effort */
  }
  try {
    for (const component of item?.components || []) push(component?.type, component?.data ?? component);
  } catch {
    /* malformed component lists are ignored */
  }
  return out;
}

function normalizeEffectList(value) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return list
    .map((effect) => {
      const id = unwrapNbtValue(effect?.id ?? effect?.effectId ?? effect?.effect ?? effect?.potionEffectId);
      return {
        id,
        amplifier: Number(unwrapNbtValue(effect?.amplifier) ?? 0) || 0,
        duration: Number(unwrapNbtValue(effect?.duration) ?? 0) || 0,
      };
    })
    .filter((effect) => effect.id != null);
}

/**
 * Paper 1.21.1 carries potion data in the `potion_contents` component:
 * `{ potionId?, customEffects?, customName? }`. Older/bridged fixtures may
 * expose `potion`/`Potion` strings instead. This parser is deliberately
 * exact: a plain water bottle is not a Fire Resistance source merely because
 * it uses the same item type (`potion`).
 */
export function parsePotionContents(item) {
  const out = { potion: null, potionId: null, customEffects: [], customName: null };
  if (!item) return out;
  for (const [type, raw] of componentEntries(item)) {
    if (type !== "potion_contents") continue;
    const data = unwrapNbtValue(raw) || {};
    const potion = unwrapNbtValue(data.potion ?? data.potionId ?? data.id);
    if (typeof potion === "string") out.potion = normalizeName(potion);
    else if (Number.isFinite(Number(potion))) out.potionId = Number(potion);
    const namedPotion = unwrapNbtValue(data.potion ?? data.name);
    if (typeof namedPotion === "string") out.potion = normalizeName(namedPotion);
    out.customEffects.push(...normalizeEffectList(unwrapNbtValue(data.customEffects ?? data.custom_effects)));
    const customName = unwrapNbtValue(data.customName ?? data.custom_name);
    if (customName != null) out.customName = String(customName);
  }
  const nbt = unwrapNbtValue(item.nbt);
  if (nbt && typeof nbt === "object") {
    const legacy = unwrapNbtValue(nbt.Potion ?? nbt.potion ?? nbt.potionId);
    if (typeof legacy === "string") out.potion = normalizeName(legacy);
    else if (Number.isFinite(Number(legacy)) && out.potionId == null) out.potionId = Number(legacy);
    out.customEffects.push(...normalizeEffectList(unwrapNbtValue(nbt.custom_effects ?? nbt.CustomEffects ?? nbt.customEffects)));
  }
  if (typeof item.potion === "string") out.potion = normalizeName(item.potion);
  if (Number.isFinite(Number(item.potionId)) && out.potionId == null) out.potionId = Number(item.potionId);
  return out;
}

export function isFireResistanceEffectId(id) {
  if (Number.isFinite(Number(id)) && Number(id) === FIRE_RESISTANCE_EFFECT_ID) return true;
  return normalizeName(id) === "fire_resistance";
}

export function isFireResistancePotion(item) {
  const name = normalizeName(item?.name);
  if (!/^(potion|splash_potion|lingering_potion)$/.test(name)) return false;
  const contents = parsePotionContents(item);
  if (contents.customEffects.some((effect) => isFireResistanceEffectId(effect.id))) return true;
  if (contents.potion === "fire_resistance" || contents.potion === "long_fire_resistance") return true;
  return contents.potionId != null && FIRE_RESISTANCE_POTION_IDS.has(contents.potionId);
}

export function isPlainWaterPotion(item) {
  const name = normalizeName(item?.name);
  if (!/^(potion|splash_potion|lingering_potion)$/.test(name)) return false;
  const contents = parsePotionContents(item);
  if (contents.customEffects.length) return false;
  return contents.potion === "water" || (contents.potionId != null && WATER_POTION_IDS.has(contents.potionId));
}

export function fireResistancePotions(bot) {
  const drinkable = [];
  const splash = [];
  const lingering = [];
  for (const item of carriedItems(bot)) {
    if (!isFireResistancePotion(item)) continue;
    const name = normalizeName(item.name);
    if (name === "potion") drinkable.push(item);
    else if (name === "splash_potion") splash.push(item);
    else lingering.push(item);
  }
  return { drinkable, splash, lingering, all: [...drinkable, ...splash, ...lingering] };
}

/**
 * Confirmed-effect tracker. The packet events are the only source of truth:
 * inventory potions and `entity.effects` copies never count unless the bot's
 * own entityEffect event was observed by this tracker.
 */
export class FireResistanceTracker {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.effect = null;
    this.bot = null;
    this._offs = [];
  }

  attach(bot) {
    if (!bot || this.bot === bot) return this;
    this.clear();
    this.bot = bot;
    const onEffect = (entity, effect) => this.noteEffect(bot, entity, effect);
    const onEnd = (entity, effect) => this.noteEffectEnd(bot, entity, effect);
    const onGone = () => this.clear();
    bot.on?.("entityEffect", onEffect);
    bot.on?.("entityEffectEnd", onEnd);
    bot.once?.("end", onGone);
    bot.once?.("kicked", onGone);
    this._offs = [
      () => bot.off?.("entityEffect", onEffect),
      () => bot.off?.("entityEffectEnd", onEnd),
      () => bot.off?.("end", onGone),
      () => bot.off?.("kicked", onGone),
    ];
    return this;
  }

  detach() {
    for (const off of this._offs.splice(0)) {
      try {
        off();
      } catch {
        /* listener removal is best-effort */
      }
    }
    this.bot = null;
    this.clear();
  }

  clear() {
    this.effect = null;
  }

  reconnect() {
    this.clear();
  }

  _isBotEntity(bot, entity) {
    if (!bot?.entity || !entity) return false;
    if (entity === bot.entity) return true;
    if (entity.id != null && bot.entity.id != null) return entity.id === bot.entity.id;
    return false;
  }

  noteEffect(bot, entity, effect) {
    if (!this._isBotEntity(bot, entity) || !isFireResistanceEffectId(effect?.id)) return false;
    const duration = Number(effect.duration);
    const at = this.now();
    if (!Number.isFinite(duration) || duration === 0) return false;
    this.effect = {
      id: effect.id,
      amplifier: Number(effect.amplifier) || 0,
      duration,
      startedAt: at,
      expiresAt: duration < 0 ? Infinity : at + duration * 50,
    };
    return true;
  }

  noteEffectEnd(bot, entity, effect) {
    if (!this._isBotEntity(bot, entity) || !isFireResistanceEffectId(effect?.id)) return false;
    this.effect = null;
    return true;
  }

  remainingTicks(at = this.now()) {
    if (!this.effect) return 0;
    if (this.effect.expiresAt === Infinity) return Math.max(1, Math.floor(this.effect.duration));
    return Math.max(0, Math.ceil((this.effect.expiresAt - at) / 50));
  }

  active(at = this.now()) {
    return this.remainingTicks(at) > 0;
  }
}

function scanNearestLava(bot, radius = 7) {
  const me = bot?.entity?.position;
  if (!me || typeof bot.blockAt !== "function") return null;
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  let best = null;
  let bestD = Infinity;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        let block = null;
        try {
          block = bot.blockAt(new Vec3(bx + dx, by + dy, bz + dz));
        } catch {
          block = null;
        }
        if (!/^(lava|flowing_lava)$/.test(normalizeName(block?.name))) continue;
        const d = Math.hypot(dx, dy, dz);
        if (d < bestD) {
          bestD = d;
          best = { x: bx + dx, y: by + dy, z: bz + dz, distance: d };
        }
      }
    }
  }
  return best;
}

function blockNameAt(bot, x, y, z) {
  if (typeof bot?.blockAt !== "function") return null;
  try {
    return normalizeName(bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))?.name);
  } catch {
    return null;
  }
}

function normalizeStructureEntry(key, value, currentDim) {
  const raw = value && typeof value === "object" ? value : {};
  const type = normalizeName(raw.type ?? raw.kind ?? raw.name ?? key);
  const pos = posOf(raw.pos ?? raw.position ?? raw);
  if (!type || !pos) return null;
  const dim = normalizeName(raw.dim ?? raw.dimension ?? raw.world) || null;
  if (dim && dim !== currentDim) return null;
  return { type, ...pos, dim: dim || currentDim, key: String(key) };
}

export function knownStructuresForDimension(state, dimension) {
  const out = [];
  const src = state?.knownStructures;
  const push = (key, value) => {
    const hit = normalizeStructureEntry(key, value, dimension);
    if (hit) out.push(hit);
  };
  if (Array.isArray(src)) src.forEach((value, i) => push(value?.type ?? value?.kind ?? i, value));
  else if (src && typeof src === "object") for (const [key, value] of Object.entries(src)) push(key, value);

  const portal = posOf(state?.netherPortalPos ?? state?._netherPortalPos ?? state?.portalPos);
  if (portal && dimension.includes("nether")) out.push({ type: "portal", ...portal, dim: dimension, key: "state.portal" });
  const fortress = posOf(state?.fortressContact ?? state?._split5Spawner ?? state?._scSpawner);
  if (fortress && dimension.includes("nether")) out.push({ type: "fortress", ...fortress, dim: dimension, key: "state.fortress" });
  return out;
}

function collectThreats(bot) {
  const me = bot?.entity?.position;
  if (!me) return [];
  const threats = [];
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity?.position || entity === bot.entity || entity.isValid === false) continue;
    const name = normalizeName(entity.name ?? entity.displayName);
    if (!/^(blaze|piglin|piglin_brute|ghast|wither_skeleton|hoglin|zoglin|magma_cube)$/.test(name)) continue;
    const d = dist(me, entity.position);
    if (!Number.isFinite(d) || d > 48) continue;
    threats.push({ id: entity.id ?? null, name, distance: d, position: posOf(entity.position) });
  }
  threats.sort((a, b) => a.distance - b.distance);
  return threats;
}

export function collectSnapshot(bot, state = {}, options = {}) {
  const counts = inventoryCounts(bot);
  const worn = wornArmor(bot);
  const firePotions = fireResistancePotions(bot);
  const tracker = options.fireTracker || options.tracker || null;
  const dim = dimensionName(bot);
  const me = posOf(bot?.entity?.position);
  const feetName = me ? blockNameAt(bot, me.x, me.y, me.z) : null;
  const headName = me ? blockNameAt(bot, me.x, me.y + 1, me.z) : null;
  const belowName = me ? blockNameAt(bot, me.x, me.y - 1, me.z) : null;
  const threats = collectThreats(bot);
  const nearestThreat = threats[0] || null;
  const effectTicks = tracker ? tracker.remainingTicks() : 0;
  return {
    at: Date.now(),
    dimension: dim,
    position: me,
    hp: Number(bot?.health) || 0,
    food: Number(bot?.food) || 0,
    oxygenLevel: Number.isFinite(Number(bot?.oxygenLevel)) ? Number(bot.oxygenLevel) : null,
    inventory: {
      items: counts.items,
      exact: counts.exact,
      foodPoints: foodNutrition(counts.items),
    },
    armor: {
      slots: worn,
      points: wornArmorPoints(bot),
      hasGoldHelmet: hasGoldHelmet(bot),
      shieldOffhand: normalizeName(offhandItem(bot)?.name) === "shield",
      offhand: offhandItem(bot),
    },
    fireResistance: {
      drinkable: firePotions.drinkable.reduce((n, i) => n + (i.count || 0), 0),
      splash: firePotions.splash.reduce((n, i) => n + (i.count || 0), 0),
      lingering: firePotions.lingering.reduce((n, i) => n + (i.count || 0), 0),
      bottles: firePotions.all.reduce((n, i) => n + (i.count || 0), 0),
      potionItems: firePotions,
      effectTicks,
      active: effectTicks > 0,
      confirmed: effectTicks > 0,
    },
    lava: {
      feet: /^(lava|flowing_lava)$/.test(feetName || "") || bot?.entity?.isInLava === true,
      head: /^(lava|flowing_lava)$/.test(headName || ""),
      below: /^(lava|flowing_lava)$/.test(belowName || ""),
      nearest: scanNearestLava(bot),
    },
    threats,
    criticalContact: nearestThreat && nearestThreat.distance <= 2.2 ? nearestThreat : null,
    knownStructures: knownStructuresForDimension(state, dim),
  };
}
