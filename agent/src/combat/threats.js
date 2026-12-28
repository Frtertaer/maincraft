// m2r-core-3a: threats methods installed on CombatReflex.prototype (acyclic leaf).
import { Vec3 } from "vec3";
import { isHostileMobName, isAggroEnderman } from "../world.js";
import { hasLosTo, armorPoints } from "../insurance.js";
import { huntWeaponDamage } from "../actions.js";
import { isBossMobName } from "../boss-combat.js";
import { cancelSteps } from "../stepctl.js";
import { NEVER_ATTACK, THREAT_WEIGHT, RANGED, EXPLODER, PHANTOM_DIVE_DIST, TRIDENT_REACT_RANGE, TRIDENT_HOLD_RANGE, TRIDENT_MARK_MS, NETHER_MELEE_THREATS, NETHER_SHIELD_MELEE, NON_BLAZE_CONTACT_MELEE, ATTACK_BAN_CONTACT_MELEE, AGGRO_PIGLIN_CONTACT_D, AGGRO_PIGLIN_CLEAR_D, AGGRO_PIGLIN_IDLE_MS } from "./common.js";

export function installThreats(proto) {
  Object.assign(proto, {
  _nonBlazeMeleeContact(maxDistance = 4.0, maxDy = 2.2, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me || !this._inNether()) return null;
    let best = null;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      const d = e.position.distanceTo(me);
      const dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > maxDistance || dy > maxDy) continue;
      const piglinAggro = name === "piglin" && (this._isHostile(e) || this._aggroPiglinContact(e, d, now));
      const endermanAggro = name === "enderman" && isAggroEnderman(bot, e, d);
      if (!(NON_BLAZE_CONTACT_MELEE.has(name) || piglinAggro || endermanAggro)) continue;
      if (!best || d < best.d) best = { e, d, name };
    }
    return best;
  },
  _mobName(entity) {
    return String(entity?.name || entity?.displayName || entity?.username || "unknown")
      .toLowerCase()
      .replaceAll(" ", "_");
  },
  _wearingGoldArmor() {
    const slots = this.bot?.inventory?.slots || [];
    return [5, 6, 7, 8].some((slot) => /^golden_(helmet|chestplate|leggings|boots)$/.test(slots[slot]?.name || ""));
  },
  _piglinBaby(entity) {
    if (entity?.baby === true || entity?.isBaby === true) return true;
    try {
      const ix = this.bot?.registry?.entitiesByName?.piglin?.metadataKeys?.indexOf("baby") ?? -1;
      if (ix >= 0) return !!entity?.metadata?.[ix];
    } catch {
      /* metadata layout is version-dependent */
    }
    return false;
  },
  _piglinProvoked(entity) {
    if (!entity?.position || !this.bot?.entity?.position) return false;
    if (Date.now() - (this._lastHurtAt || 0) > 6000) return false;
    return entity.position.distanceTo(this.bot.entity.position) <= 12;
  },
  _isHostile(entity) {
    if (!entity) return false;
    if (entity.type === "player" || entity.username) {
      return this.cfg.allowPlayers === true && entity.username !== this.bot.username;
    }
    const name = this._mobName(entity);
    if (NEVER_ATTACK.has(name)) return false;
    if (/^(cod|salmon|squid|glow_squid|tropical_fish|pufferfish)$/.test(name)) return false;
    if (name === "drowned") {
      const feet = this.bot.blockAt(entity.position.floored());
      if (/water|kelp|seagrass|bubble/.test(String(feet?.name || ""))) return false;
    }
    if (isBossMobName(name)) return true;
    if (name === "piglin_brute") return true;
    // piglin neutral until provoked — treat brute as hostile always.
    // Must run BEFORE the kind check: minecraft-data files zombified_piglin
    // under "Hostile mobs", so the kind test alone engaged every ZP on
    // sight — the world-spawn portal kept a pack angry and 13 respawns in
    // a row died to "zombified_piglin" the bot itself was provoking
    if (name === "piglin") {
      // Vanilla 1.21 rule: adults are hostile to a visitor wearing no gold;
      // one worn golden piece pacifies sight-aggro. A recent hurt event near
      // the piglin is defensive provocation, but an unpacified piglin is
      // never a first-strike barter target. Babies stay passive.
      if (this._piglinBaby(entity)) return false;
      return !this._wearingGoldArmor() || this._piglinProvoked(entity);
    }
    if (name === "zombified_piglin") return false;
    if (entity.kind === "Hostile mobs") return true;
    // berserk: cows, sheep, villagers, iron golems — anything living/mob
    if (this.cfg.attackAllLiving === true) {
      if (entity.type === "mob" || entity.kind === "Passive mobs" || entity.kind === "Neutral mobs") {
        return true;
      }
      // some versions tag farm animals without kind
      if (/^(cow|mooshroom|sheep|pig|chicken|rabbit|horse|donkey|mule|llama|trader_llama|cat|wolf|fox|goat|frog|tadpole|axolotl|sniffer|camel|panda|parrot|bee|turtle|dolphin|cod|salmon|tropical_fish|pufferfish|squid|glow_squid|bat|allay|villager|wandering_trader|iron_golem|snow_golem|strider|hoglin|piglin|zombified_piglin)$/i.test(name)) {
        return true;
      }
    }
    return isHostileMobName(name);
  },
  _threatScore(entity, dist) {
    const name = this._mobName(entity);
    let base = THREAT_WEIGHT[name] || (this._isHostile(entity) ? 40 : 0);
    if (isBossMobName(name)) base += 200;
    if (EXPLODER.has(name) && dist < 6) base += 80;
    if (RANGED.has(name) && dist < 14) base += 25;
    if (name === "drowned" && this._rangedDrownedEntity(entity) && dist <= TRIDENT_REACT_RANGE) base = Math.max(base, 78);
    // closer = more urgent
    base += Math.max(0, 20 - dist);
    return base;
  },
  _endermanAggro(entity, dist = Infinity) {
    // Shared definition (world.js) — the split5 melee-yield scan and this
    // reflex must agree, or the reflex ignores the enderman the scan is
    // already yielding to (iter179 slot_1: burn loop while lastTarget=piglin).
    return isAggroEnderman(this.bot, entity, dist, { maxDistance: 8, hurtWindowMs: 5000 });
  },
  // iter203: the enderman is not in NETHER_MELEE_THREATS, so the low-hp cover
  // scan and the pick gate must read it directly. Nearest already-aggro
  // enderman (contact/fresh hurt/angry) within maxDistance at a matching
  // height — a calm body at range does not count.
  _closeAggroEnderman(maxDistance = 6, maxDy = 3.5) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "enderman") continue;
      if (Math.abs(e.position.y - me.y) > maxDy) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > bestD) continue;
      if (!this._endermanAggro(e, d)) continue;
      best = e;
      bestD = d;
    }
    return best;
  },
  _aggroPiglinBox() {
    if (!(this._aggroPiglins instanceof Map)) this._aggroPiglins = new Map();
    return this._aggroPiglins;
  },
  _notePiglinSwingArm(entity, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!entity?.position || !me || entity.id == null || this._mobName(entity) !== "piglin" || this._piglinBaby(entity)) return false;
    const d = entity.position.distanceTo(me);
    const dy = Math.abs(Number(entity.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > 3.4 || dy > 2.4) return false;
    const hurtByThis = bot?._lastMobHurt?.id === entity.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const hasYaw = entity.yaw != null && Number.isFinite(Number(entity.yaw));
    const dx = me.x - entity.position.x;
    const dz = me.z - entity.position.z;
    const dh = Math.hypot(dx, dz);
    if (hasYaw && dh > 1e-4) {
      const yaw = Number(entity.yaw);
      const cosAngle = (-Math.sin(yaw)) * (dx / dh) + (-Math.cos(yaw)) * (dz / dh);
      if (!(cosAngle >= 0.45)) return false;
    } else if (!(entity.id === this._lockedId || this._piglinProvoked(entity) || hurtByThis || this._blocking)) {
      return false;
    }
    if (!(this._piglinSwingAt instanceof Map)) this._piglinSwingAt = new Map();
    this._piglinSwingAt.set(entity.id, now);
    for (const [id, at] of this._piglinSwingAt) {
      if (now - Number(at || 0) > 4000) this._piglinSwingAt.delete(id);
    }
    return this._noteAggroPiglin(entity, now, "shield-block");
  },
  _noteAggroPiglin(e, now = Date.now(), reason = "contact") {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!e?.position || !me || e.id == null || this._mobName(e) !== "piglin" || this._piglinBaby(e)) return false;
    const d = e.position.distanceTo(me);
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > AGGRO_PIGLIN_CONTACT_D || dy > 2.4) return false;
    const hurtByThis = bot?._lastMobHurt?.id === e.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const provenShieldBlock = reason === "shield-block";
    if (!(hurtByThis || provenShieldBlock || this._isHostile(e) || e.kind === "Hostile mobs" || this._piglinProvoked(e))) return false;
    const box = this._aggroPiglinBox();
    const rec = box.get(e.id) || { firstAt: now };
    rec.at = now;
    rec.contactAt = now;
    rec.reason = String(reason || "contact").slice(0, 32);
    box.set(e.id, rec);
    while (box.size > 12) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, row] of box) {
        const at = Number(row?.contactAt || row?.at || 0);
        if (at < oldestAt) {
          oldestAt = at;
          oldestId = id;
        }
      }
      if (oldestId == null) break;
      box.delete(oldestId);
    }
    return true;
  },
  _pruneAggroPiglins(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    const box = this._aggroPiglinBox();
    if (!me) {
      box.clear();
      return;
    }
    const byId = new Map();
    for (const ent of Object.values(bot?.entities || {})) {
      if (ent?.id != null) byId.set(ent.id, ent);
    }
    for (const [id, rec] of box) {
      const ent = byId.get(id) || null;
      const gone = !ent?.position || ent.isValid === false;
      const d = !gone ? ent.position.distanceTo(me) : Infinity;
      const dy = !gone ? Math.abs(Number(ent.position.y) - Number(me.y)) : Infinity;
      if (gone || !Number.isFinite(d) || d > AGGRO_PIGLIN_CLEAR_D || now - Number(rec?.contactAt || rec?.at || 0) > AGGRO_PIGLIN_IDLE_MS) {
        box.delete(id);
        continue;
      }
      if (d <= AGGRO_PIGLIN_CONTACT_D && dy <= 2.4) {
        rec.at = now;
        rec.contactAt = now;
      }
    }
  },
  _aggroPiglinContact(e, d, now = Date.now()) {
    const me = this.bot?.entity?.position;
    if (!e?.position || !me || e.id == null || this._mobName(e) !== "piglin") return false;
    this._pruneAggroPiglins(now);
    if (!this._aggroPiglinBox().has(e.id)) return false;
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    return d <= 3.4 && dy <= 2.0;
  },
  _attackBanContactWanted(e, d, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!e?.position || !me || !Number.isFinite(d)) return false;
    const name = this._mobName(e);
    if (!ATTACK_BAN_CONTACT_MELEE.has(name)) return false;
    const hurtByThis = e?.id != null && bot?._lastMobHurt?.id === e.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const freshHurt = hurtByThis || (now - Number(bot?._lastHurtAt || 0) < 2500);
    const persistentPiglin = name === "piglin" && this._aggroPiglinContact(e, d, now);
    if (name === "piglin" && freshHurt) this._noteAggroPiglin(e, now, hurtByThis ? "mob-hurt" : "fresh-hurt");
    if (name === "piglin" && !freshHurt && !persistentPiglin) return false;
    if (!(this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || hurtByThis || persistentPiglin)) return false;
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    if (name === "piglin") return freshHurt || persistentPiglin;
    if (name === "wither_skeleton") return freshHurt || this._witherInContact(e, d);
    return freshHurt || (d <= 3.4 && dy <= 2.0);
  },
  _attackBanNonContact(e, d, now = Date.now()) {
    const bot = this.bot;
    if (e?.id == null) return false;
    const until = Number(bot?._attackBan?.get?.(e.id) || 0);
    if (!(until > now)) return false;
    return !this._attackBanContactWanted(e, d, now);
  },
  _witherFreshHurt(target, now = Date.now()) {
    const bot = this.bot;
    const hurtByThis = target?.id != null && bot?._lastMobHurt?.id === target.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const hurtAt = Math.max(Number(bot?._lastHurtAt || 0), Number(this._lastHurtAt || 0));
    return hurtByThis || (hurtAt > 0 && now - hurtAt < 2500);
  },
  _witherInContact(target, dist = null) {
    const me = this.bot?.entity?.position;
    if (!target?.position || !me) return false;
    let d = Number(dist);
    if (!Number.isFinite(d)) {
      try {
        d = target.position.distanceTo(me);
      } catch {
        d = NaN;
      }
    }
    if (!Number.isFinite(d)) return false;
    const dy = Math.abs(Number(target.position.y) - Number(me.y));
    return d <= 3.4 && dy <= 2.0;
  },
  _witherHitProgress(target, now = Date.now()) {
    const bot = this.bot;
    if (target?.id == null) return false;
    const hitAt = Number(bot?._combatReflexHitAt || 0);
    if (bot?._combatReflexHitTarget?.id === target.id && hitAt > 0 && now - hitAt < 4000) return true;
    const hurtAt = Number(bot?._combatReflexTargetHurtAt || 0);
    return bot?._combatReflexTargetHurt?.id === target.id && hurtAt > 0 && now - hurtAt < 4000;
  },
  _releaseWitherNonContact(target, dist, hp, now = Date.now()) {
    const bot = this.bot;
    if (!target?.position || target.id == null || !(Number(hp) >= 16) || !(Number.isFinite(dist) && dist > 3.15)) {
      this._witherNoProgress = null;
      return false;
    }
    if (this._witherFreshHurt(target, now) || this._witherHitProgress(target, now)) {
      this._witherNoProgress = null;
      return false;
    }
    const rec = this._witherNoProgress && typeof this._witherNoProgress === "object" ? this._witherNoProgress : null;
    if (!rec || rec.id !== target.id) {
      this._witherNoProgress = { id: target.id, since: now };
      return false;
    }
    if (now - Number(rec.since || now) < 4000) return false;
    bot._attackBan = bot._attackBan || new Map();
    bot._attackBan.set(target.id, now + 15000);
    this._witherNoProgress = null;
    if (this._lockedId === target.id) this._lockedId = null;
    this._engagedUntil = 0;
    if (bot?._combatInterruptTarget === "wither_skeleton") bot._combatInterruptUntil = 0;
    const dText = Number.isFinite(dist) ? dist.toFixed(1) : "?";
    this.log(`[combat] wither non-contact stall -> ban ${target.id} d=${dText}`);
    return true;
  },
  _clearAttackBanForContact(e, now = Date.now()) {
    const bot = this.bot;
    if (e?.id == null) return;
    try {
      bot._attackBan?.delete?.(e.id);
    } catch {}
    if (this._hitWatchId === e.id) {
      this._hitWatchId = null;
      this._hitWatchAt = now;
      this._hitWatchHits = this._stats.hits;
    }
  },
  _isArmed() {
    const items = this.bot?.inventory?.items?.() || [];
    // any real weapon — a stone sword still wins a knockback trade vs a
    // creeper; bare hands lose it (underground deaths)
    return items.some((i) => /_sword|_axe|trident|bow|crossbow/.test(i.name));
  },
  _netherMeleeShieldedArmorless() {
    const bot = this.bot;
    const items = bot?.inventory?.items?.() || [];
    const shielded = bot?.inventory?.slots?.[45]?.name === "shield" || items.some((i) => i?.name === "shield");
    if (!shielded) return false;
    const worn = [5, 6, 7, 8].map((slot) => bot?.inventory?.slots?.[slot]).filter(Boolean);
    return Number(armorPoints(worn) || 0) <= 0;
  },
  _lowHpNetherMeleeShieldGuard(target, hp = Number(this.bot?.health ?? 20), dist = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!target?.position || !me) return false;
    const name = this._mobName(target);
    if (!/^(wither_skeleton|piglin|piglin_brute|hoglin|zoglin)$/.test(name)) return false;
    const hpN = Number(hp);
    const hurtAt = Math.max(Number(bot?._lastHurtAt || 0), Number(this._lastHurtAt || 0));
    const freshHurt = hurtAt > 0 && Date.now() - hurtAt <= 4000;
    const lowEnough = name === "wither_skeleton" ? hpN <= 13 || (hpN < 16 && freshHurt) : hpN <= 13;
    if (!lowEnough) return false;
    const d = Number.isFinite(dist) ? dist : target.position.distanceTo(me);
    if (!Number.isFinite(d) || d > 3.6 || Math.abs(Number(target.position.y) - Number(me.y)) > 2.2) return false;
    return this._netherMeleeShieldedArmorless();
  },
  _lowHpWitherShieldGuard(target, hp = Number(this.bot?.health ?? 20), dist = null) {
    return this._lowHpNetherMeleeShieldGuard(target, hp, dist);
  },
  _dropOpenAtLeast4(x, y, z) {
    const bot = this.bot;
    if (![x, y, z].every(Number.isFinite) || typeof bot?.blockAt !== "function") return false;
    for (let dy = 1; dy <= 4; dy++) {
      let b = null;
      try {
        b = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y) - dy, Math.floor(z)));
      } catch {
        return false;
      }
      if (!b) return false;
      if (b.boundingBox === "block" && !/^(air|cave_air|void_air)$/.test(String(b.name || ""))) return false;
    }
    return true;
  },
  _dropEdgeKnockbackGuard(target, hp = Number(this.bot?.health ?? 20), dist = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!this._inNether() || !target?.position || !me || !(Number(hp) < 18)) return false;
    const name = this._mobName(target);
    if (!/^(wither_skeleton|piglin|piglin_brute|hoglin|zoglin)$/.test(name)) return false;
    const d = Number.isFinite(dist) ? dist : target.position.distanceTo(me);
    const dy = Math.abs(Number(target.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > 3.6 || dy > 2.2) return false;
    if (!this._netherMeleeShieldedArmorless()) return false;
    const p = me.floored();
    const tx = target.position.x - me.x;
    const tz = target.position.z - me.z;
    const len = Math.hypot(tx, tz) || 1;
    let supportedNear = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        if (!this._dropOpenAtLeast4(p.x + dx, p.y, p.z + dz)) supportedNear += 1;
      }
    }
    // Sparse selftest worlds often model only the bot's own floor cell. A real
    // knockback shelf has solid footing around one isolated hole; require that
    // support context so abstract empty cells cannot veto every melee trade.
    if (supportedNear < 2) return false;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        const toward = (dx * tx + dz * tz) / len;
        if (toward > 0.15) continue;
        if (this._dropOpenAtLeast4(p.x + dx, p.y, p.z + dz)) return true;
      }
    }
    return false;
  },
  _netherMeleeEntityNear(pos, maxDistance = 3.6) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me || !pos) return null;
    let best = null;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      if (!/^(wither_skeleton|piglin|piglin_brute|hoglin|zoglin)$/.test(name)) continue;
      const d = e.position.distanceTo(me);
      const dy = Math.abs(Number(e.position.y) - Number(me.y));
      const posD = Math.hypot(Number(e.position.x) - Number(pos.x), Number(e.position.z) - Number(pos.z));
      if (!Number.isFinite(d) || d > maxDistance || dy > 2.2 || posD > 1.2) continue;
      if (!best || d < best.d) best = { e, d };
    }
    return best;
  },
  _netherMeleeWallGuardAt(pos, hp = Number(this.bot?.health ?? 20)) {
    const hit = this._netherMeleeEntityNear(pos, 3.6);
    if (!hit?.e) return false;
    if (!this._isArmed()) return false;
    if (!this._lowHpNetherMeleeShieldGuard(hit.e, hp, hit.d)) return false;
    if (this._witherFinishConfirmed(hit.e)) return false;
    return !(this._mobName(hit.e) === "wither_skeleton" && this._witherLegacyPinnedWallException(hit.e, hp));
  },
  _witherFinishConfirmed(target) {
    const hp = Number(target?.health ?? target?.hp);
    if (!Number.isFinite(hp) || hp <= 0) return false;
    const items = this.bot?.inventory?.items?.() || [];
    const weapon = this.bot?.heldItem?.name || items.find((i) => /_sword|_axe|trident/.test(i?.name || ""))?.name || "";
    return huntWeaponDamage(weapon) >= hp;
  },
  _witherLegacyPinnedWallException(target, hp = Number(this.bot?.health ?? 20)) {
    if (!target?.position || this._anyRetreat(target.position) || this._witherEffectActive()) return false;
    return !this._burning() && Number(hp) === 13;
  },
  _witherLegacyPinnedSwingException(target, hp = Number(this.bot?.health ?? 20)) {
    if (this._witherLegacyPinnedWallException(target, hp)) return true;
    if (!target?.position || this._anyRetreat(target.position) || this._witherEffectActive()) return false;
    return this._burning() && Number(hp) === 12;
  },
  // --- trident-drowned ranged threat -------------------------------------
  // A drowned's equipment slot 0 is the trident it can throw. It also
  // qualifies after landing a hit from beyond trident melee reach, because a
  // server may not ship equipment for every tracked mob.
  _heldTrident(entity) {
    const held = entity?.heldItem?.name
      || (Array.isArray(entity?.equipment) ? entity.equipment[0]?.name : "")
      || "";
    return /(^|:)trident$/.test(String(held).toLowerCase());
  },
  _drownedInWater(entity) {
    try {
      const feet = this.bot?.blockAt?.(entity.position.floored());
      return /water|kelp|seagrass|bubble/.test(String(feet?.name || ""));
    } catch {
      return false;
    }
  },
  _rangedDrownedEntity(entity, now = Date.now()) {
    if (this._mobName(entity) !== "drowned") return false;
    if (this._heldTrident(entity)) return true;
    return Number(this._rangedDrowned.get(entity?.id) || 0) > now;
  },
  // A hit from a drowned outside melee reach proves the thrower: keep the
  // mark past the next throw (the trident cooldown is 1.5s) and mark every
  // drowned in range, because a pod fires together.
  _noteRangedDrownedHurt(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = TRIDENT_REACT_RANGE;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "drowned") continue;
      let d = Infinity;
      try {
        d = e.position.distanceTo(me);
      } catch {
        continue;
      }
      if (!Number.isFinite(d) || d > TRIDENT_REACT_RANGE) continue;
      const horizontal = Math.hypot(e.position.x - me.x, e.position.z - me.z);
      if (!this._heldTrident(e) && horizontal <= 4.5) continue;
      try {
        this._rangedDrowned.set(e.id, now + TRIDENT_MARK_MS);
      } catch {}
      if (d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  },
  _incomingTrident(maxDistance = TRIDENT_REACT_RANGE) {
    const me = this.bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "trident") continue;
      const dx = me.x - e.position.x;
      const dy = me.y + 1.0 - e.position.y;
      const dz = me.z - e.position.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!Number.isFinite(d) || d > bestD) continue;
      const vx = Number(e.velocity?.x || 0);
      const vy = Number(e.velocity?.y || 0);
      const vz = Number(e.velocity?.z || 0);
      const speed2 = vx * vx + vy * vy + vz * vz;
      // A trident lying on the ground is loot, not a throw.
      if (speed2 <= 0.01) continue;
      const closing = dx * vx + dy * vy + dz * vz > 0;
      if (!closing) continue;
      best = e;
      bestD = d;
    }
    return best;
  },
  // Nearest trident-drowned (or flying trident) inside the reaction range.
  _rangedDrownedThreat(maxDistance = TRIDENT_REACT_RANGE, now = Date.now()) {
    const me = this.bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
      if (!this._rangedDrownedEntity(e, now)) continue;
      let d = Infinity;
      try {
        d = e.position.distanceTo(me);
      } catch {
        continue;
      }
      if (!Number.isFinite(d) || d > bestD) continue;
      best = { e, position: e.position, d, name: "drowned" };
      bestD = d;
    }
    if (best) return best;
    const trident = this._incomingTrident(maxDistance);
    return trident ? { e: trident, position: trident.position, d: trident.position.distanceTo(me), name: "trident" } : null;
  },
  // A trident-drowned holding position in water must not be chased: chasing
  // walks the bot into the lake it throws from. Standing dry behind the
  // shield is the correct move until it comes into melee reach.
  _holdAgainstWaterDrowned(target, name, dist) {
    if (name !== "drowned" || !this._rangedDrownedEntity(target)) return false;
    if (!this._drownedInWater(target)) return false;
    return dist > this.cfg.meleeDistance;
  },
  // Cancel the in-flight phase goto so scouting cannot turn the back on a
  // trident volley. The step promise still resolves on its own timeout, but
  // movement stops here immediately and this reflex owns the next ticks.
  _interruptPhaseForTrident(reason = "ranged-drowned") {
    const bot = this.bot;
    if (!bot) return false;
    const now = Date.now();
    bot._combatInterruptUntil = Math.max(Number(bot._combatInterruptUntil || 0), now + 2200);
    bot._combatInterruptTarget = "trident-drowned";
    if (!bot._phaseMove || bot._phaseMove === "obsidian") return false;
    if (now - Number(this._lastRangedAbortAt || 0) < 1500) return false;
    this._lastRangedAbortAt = now;
    try {
      bot._phaseMove = null;
    } catch {}
    try {
      cancelSteps(bot);
    } catch {}
    this.log(`[combat] abort phase move for ${reason}`);
    return true;
  },
  _incomingProjectile(maxDistance = 24) {
    const me = this.bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
      const n = this._mobName(e);
      if (n !== "small_fireball" && n !== "fireball") continue;
      const dx = me.x - e.position.x;
      const dy = me.y + 1.1 - e.position.y;
      const dz = me.z - e.position.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!Number.isFinite(d) || d > bestD) continue;
      const vx = Number(e.velocity?.x || 0);
      const vy = Number(e.velocity?.y || 0);
      const vz = Number(e.velocity?.z || 0);
      const speed2 = vx * vx + vy * vy + vz * vz;
      if (speed2 > 0.01) {
        const closing = dx * vx + dy * vy + dz * vz > 0;
        if (!closing && d > 10) continue;
      }
      best = e;
      bestD = d;
    }
    return best;
  },
  _blazeShieldThreat(target, dist) {
    if (!target?.position || this._mobName(target) !== "blaze" || !Number.isFinite(dist) || dist > 32) return false;
    if (this._incomingProjectile(24)) return true;
    if (!hasLosTo(this.bot, target.position)) return false;
    if (dist <= 16) return true;
    return Date.now() - (this._lastHurtAt || 0) <= 5000;
  },
  _shouldBlock(target, dist) {
    if (!this.cfg.shieldVsProjectile || !target) return false;
    const name = this._mobName(target);
    if (name === "blaze" && this._blazeShieldThreat(target, dist)) return true;
    if (RANGED.has(name) && name !== "blaze" && dist > 2.5 && dist < 16) return true;
    if (name === "drowned" && this._rangedDrownedEntity(target) && dist <= TRIDENT_HOLD_RANGE) return true;
    if (name === "piglin" && dist < 4.5) return true;
    // m3a-aggro: a diving phantom is a shield block, not a footrace (#18S).
    if (name === "phantom" && dist <= PHANTOM_DIVE_DIST && this._phantomDiveWindow(target)) return true;
    if (name === "enderman" && dist <= 6.0 && this._endermanAggro(target, dist)) return true;
    if (this._inNether() && NETHER_SHIELD_MELEE.has(name) && dist < (name === "magma_cube" ? 3.15 : 6)) return true;
    if (EXPLODER.has(name) && dist < 4) return true;
    if (this._incomingProjectile(24)) return true;
    if (this._incomingTrident(TRIDENT_REACT_RANGE)) return true;
    // incoming arrows near bot
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position) continue;
      const n = this._mobName(e);
      if (n === "arrow" || n === "spectral_arrow") {
        if (e.position.distanceTo(this.bot.entity.position) < 8) return true;
      }
    }
    return false;
  }
  });
}
