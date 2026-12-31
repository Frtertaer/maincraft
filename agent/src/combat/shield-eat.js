// m2r-core-3a: shieldEat methods installed on CombatReflex.prototype (acyclic leaf).
import { Vec3 } from "vec3";
import { isHostileMobName } from "../world.js";
import { hasLosTo } from "../insurance.js";
import { equipBestWeapon, equipBestShield, pickBestFood, consumeFood } from "../actions.js";
import { isBossMobName } from "../boss-combat.js";
import { activateShieldOnce, deactivateShieldUse } from "../fire-utils.js";
import { NEVER_ATTACK, RANGED, EXPLODER, TRIDENT_REACT_RANGE, TRIDENT_HOLD_RANGE, NETHER_MELEE_THREATS } from "./common.js";

export function installShieldEat(proto) {
  Object.assign(proto, {
  _installShieldInterruptObservers() {
    const bot = this.bot;
    if (!bot || typeof bot !== "object") return;
    let rec = bot._combatReflexShieldInterrupts;
    if (!rec || typeof rec !== "object") {
      rec = { attackAt: 0, placeAt: 0, consumeAt: 0, slot: null };
      try {
        bot._combatReflexShieldInterrupts = rec;
      } catch {
        return;
      }
    }
    const origEquip = bot.equip;
    if (typeof origEquip === "function" && origEquip._combatReflexShieldWrapped !== true) {
      const wrappedEquip = function (...args) {
        const prevSlot = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
        const itemName = String(args[0]?.name || args[0] || "unknown");
        const caller = String(args[2] || args[1]?.caller || "equip").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 40);
        const note = () => {
          try {
            const nextSlot = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
            if (prevSlot == null || nextSlot == null || nextSlot === prevSlot) return;
            rec.slot = {
              prevSlot,
              nextSlot,
              itemName: itemName.slice(0, 40),
              caller,
              at: Date.now(),
            };
          } catch {}
        };
        let out;
        try {
          out = origEquip.apply(this, args);
        } catch (err) {
          note();
          throw err;
        }
        if (out && typeof out.then === "function") {
          return out.then((value) => {
            note();
            return value;
          }, (err) => {
            note();
            throw err;
          });
        }
        note();
        return out;
      };
      wrappedEquip._combatReflexShieldWrapped = true;
      wrappedEquip._combatReflexShieldOriginal = origEquip;
      try { bot.equip = wrappedEquip; } catch {}
    }
    for (const [method, kind] of [["attack", "attack"], ["placeBlock", "place"], ["consume", "consume"]]) {
      const orig = bot[method];
      if (typeof orig !== "function" || orig._combatReflexShieldWrapped === true) continue;
      const wrapped = function (...args) {
        const mark = () => {
          try {
            rec[`${kind}At`] = Date.now();
            rec[`${kind}Caller`] = String(args?.[2] || args?.[1]?.caller || args?.[0]?.caller || kind).replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 40);
          } catch {}
        };
        if (kind !== "place") {
          mark();
          return orig.apply(this, args);
        }
        const shieldWasActive = bot?._shieldUseActive === true;
        const markConfirmed = (completed) => {
          if (completed === true || (shieldWasActive && bot?._shieldUseActive !== true)) mark();
        };
        let out;
        try {
          out = orig.apply(this, args);
        } catch (err) {
          markConfirmed(false);
          throw err;
        }
        if (out && typeof out.then === "function") {
          return out.then(
            (value) => {
              markConfirmed(true);
              return value;
            },
            (err) => {
              markConfirmed(false);
              throw err;
            }
          );
        }
        markConfirmed(true);
        return out;
      };
      wrapped._combatReflexShieldWrapped = true;
      wrapped._combatReflexShieldOriginal = orig;
      try {
        bot[method] = wrapped;
      } catch {}
    }
  },
  _resetShieldReadiness(reason = "interrupted") {
    this._shieldUpAt = 0;
    this._blockSince = 0;
    this._shieldDropReason = String(reason || "interrupted");
  },
  _shieldActionInterruptAt() {
    const bot = this.bot;
    const rec = bot?._combatReflexShieldInterrupts;
    const attackAt = Math.max(
      Number(rec?.attackAt || 0),
      Number(bot?._lastAttackAt || 0),
      Number(bot?._lastBotAttackAt || 0)
    );
    const placeAt = Math.max(
      Number(rec?.placeAt || 0),
      Number(bot?._lastPlaceAt || 0),
      Number(bot?._lastPlaceBlockAt || 0),
      Number(bot?._lastBlockPlaceAt || 0)
    );
    const consumeAt = Math.max(Number(rec?.consumeAt || 0), Number(bot?._lastConsumeAt || 0), Number(bot?._lastEatAt || 0));
    return { attackAt, placeAt, consumeAt };
  },
  _confirmedShieldInterruption(now = Date.now()) {
    const bot = this.bot;
    const qbs = Number(bot?.quickBarSlot);
    if (Number.isFinite(qbs) && Number.isFinite(Number(this._shieldQbs)) && qbs !== Number(this._shieldQbs)) {
      // m2b26: an off-hand block survives a main-hand slot swap (only a real
      // server-side stop or a main-hand shield counts as a drop).
      if (bot?.inventory?.slots?.[45]?.name === "shield" && bot?._shieldUseActive === true && bot?.usingHeldItem !== false) this._shieldQbs = qbs;
      else return "slotChange";
    }
    if (this._shieldCooldownActive(now)) return "cooldown";
    const raiseAt = Math.max(Number(this._shieldUpAt || 0), Number(this._blockSince || 0));
    const recentAfterRaise = (at, windowMs = 2500) => {
      const t = Number(at || 0);
      return Number.isFinite(t) && t > 0 && now - t <= windowMs && (!(raiseAt > 0) || t > raiseAt);
    };
    const actionAt = this._shieldActionInterruptAt();
    if (this._eatLockActive(now) || recentAfterRaise(actionAt.consumeAt)) return "eat";
    if (recentAfterRaise(actionAt.placeAt)) return "placeBlock";
    if (recentAfterRaise(actionAt.attackAt)) return "attack";
    if (bot?.usingHeldItem === false) {
      if (bot?._shieldUseActive !== true) return "useStopped";
      const hurtAt = Math.max(Number(bot?._lastHurtAt || 0), Number(this._lastHurtAt || 0));
      if (recentAfterRaise(hurtAt)) {
        const contact = this._hostileContactWithin(4.5);
        const fireTick = bot?.entity?.onFire === true || this._burning() === true;
        const mobHurtAt = Number(bot?._lastMobHurt?.at || 0);
        const attributed = !!(contact?.e?.id != null && bot?._lastMobHurt?.id === contact.e.id && recentAfterRaise(mobHurtAt));
        if (contact && (!fireTick || attributed)) return "freshHurt";
      }
    }
    return null;
  },
  _hostileContactWithin(maxDistance = 4.5, onlyName = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      if (onlyName && (name !== onlyName || e.dead === true || Number(e.health ?? e.hp ?? 20) <= 0)) continue;
      const hostile = this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze";
      if (!hostile) continue;
      const d = e.position.distanceTo(me);
      const dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > maxDistance || dy > (onlyName === "magma_cube" ? 3.5 : 3.0)) continue;
      if (!best || d < best.d) best = { e, d, name };
    }
    return best;
  },
  _shieldThreat(radius = 4.5) {
    const me = this.bot?.entity?.position; if (!me) return null;
    let best = null;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false || e.dead === true || Number(e.health ?? e.hp ?? 20) <= 0) continue;
      const name = this._mobName(e), d = e.position.distanceTo(me), dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > radius || dy > 3.0 || EXPLODER.has(name) || isBossMobName(name) || NEVER_ATTACK.has(name)) continue;
      if (!this._botHasLos(e.position)) continue;
      if (name === "enderman" && !this._endermanAggro(e, d)) continue;
      if (name === "piglin" && !this._isHostile(e)) continue;
      if (!(this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze")) continue;
      if (!best || d < best.d) best = { e, d, name };
    }
    return best;
  },
  _shieldMeleeHold(radius = 4.5) {
    const bot = this.bot; if (!bot?.entity?.position || bot?.inventory?.slots?.[45]?.name !== "shield" || this._shieldCooldownActive()) return null;
    return this._shieldThreat(radius) || aggressiveZombifiedPiglinNear(this, Math.max(Number(radius) || 4.5, 6.5), Date.now());
  },
  // m2b26 P0-1: nearest close ground melee (no phantom/exploder, with LOS).
  _groundMeleeContact(maxDistance = 4.5) {
    const bot = this.bot, me = bot?.entity?.position; if (!me) return null;
    let best = null;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true || Number(e.health ?? e.hp ?? 20) <= 0) continue;
      const name = this._mobName(e);
      if (name === "magma_cube" && this._inNether() && this._eatLockActive()) continue;
      if (name === "phantom" || EXPLODER.has(name) || isBossMobName(name) || NEVER_ATTACK.has(name)) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > maxDistance || Math.abs(Number(e.position.y) - Number(me.y)) > 2.4) continue;
      if (!this._botHasLos(e.position)) continue;
      if (name === "drowned" && !this._isHostile(e)) continue;
      if (name === "enderman" && !this._endermanAggro(e, d)) continue;
      if (name === "piglin" && !this._isHostile(e)) continue;
      if (!(this._isHostile(e) || NETHER_MELEE_THREATS.has(name) || isHostileMobName(name))) continue;
      if (!best || d < best.d) best = { e, name, d };
    }
    return best;
  },
  // m2b26 P0-3: no main-hand churn while the off-hand shield holds a close fight.
  _weaponSwapBlocked(now = Date.now()) {
    const bot = this.bot;
    if (!bot?.entity?.position) return false;
    const slotShield = bot.inventory?.slots?.[45]?.name === "shield";
    if (!slotShield && !this._hasShieldSpare()) return false;
    if (!this._blocking && bot._shieldUseActive !== true && !(slotShield && Number(bot?.health ?? 20) <= 12)) return false;
    const upAt = Math.max(Number(this._shieldUpAt || 0), Number(this._blockSince || 0)); if (this._blocking === true && (upAt <= 0 || now - upAt < 350) && aggressiveZombifiedPiglinNear(this, 8.0, now)) return true; const hold = this._shieldMeleeHold() || this._shieldThreat(4.5) || this._groundMeleeContact(4.5);
    if (!hold) return false;
    if (Number(bot?.health ?? 20) <= 12 || this._divingPhantom()) return true;
    if (this._blocking && !this._shieldReady(now)) return true;
    if (/_sword|_axe|trident/.test(bot.heldItem?.name || "")) return true;
    return !(Number(hold.d ?? (hold.e?.position ? hold.e.position.distanceTo(bot.entity.position) : NaN)) <= this.cfg.meleeDistance);
  },
  _botHasLos(pos) { const bot = this.bot; if (!bot?.blockAt || !pos) return true; try { return hasLosTo(bot, pos); } catch { return true; } },
  _hasShieldSpare() { return (this.bot?.inventory?.items?.() || []).some((i) => i?.name === "shield"); },
  _reconcileBrokenShield() {
    const bot = this.bot; if (!bot || bot.inventory?.slots?.[45]?.name === "shield" || this._hasShieldSpare()) return false;
    if (!this._blocking && (this._eatLockActive() || (bot._shieldUseActive !== true && bot.usingHeldItem !== true))) return false;
    if (this._blocking) this._stopBlock("shield-broken"); else deactivateShieldUse(bot); return true;
  },
  _threatStillLive(threat, radius = 4.5) {
    const e = threat?.e, me = this.bot?.entity?.position; if (!e?.position || e.isValid === false || (Number.isFinite(Number(e.hp)) && Number(e.hp) <= 0)) return false;
    try { return !!me && e.position.distanceTo(me) <= radius; } catch { return false; }
  },
  _wetName(b) { return /(?:^|:)(?:water|flowing_water|bubble_column|kelp|seagrass)$/.test(String(b?.name || "")); },
  _isInWater(bot = this.bot) {
    const e = bot?.entity, p = e?.position; if (!e || !p) return false;
    if (e.isInWater === true) return true;
    try { return this._wetName(bot.blockAt?.(p.floored())) || this._wetName(bot.blockAt?.(p.offset(0, 1.62, 0).floored())); } catch { return false; }
  },
  _isSubmerged(bot = this.bot) { const p = bot?.entity?.position; if (!p) return false; try { return this._wetName(bot.blockAt?.(p.offset(0, 1.62, 0).floored())); } catch { return false; } },
  async _ensureShieldOffhand(now = Date.now()) {
    const bot = this.bot; if (!bot) return false;
    if (bot.inventory?.slots?.[45]?.name === "shield") return true;
    if (this._shieldEquipInFlight || now < Number(this._shieldOffhandRetryAt || 0) || this._eatLockActive() || bot._placingTower) return false;
    const shield = (bot.inventory?.items?.() || []).find((i) => i?.name === "shield"); if (!shield) return false;
    const prevLock = bot._toolLock; this._shieldEquipInFlight = true; this._lastShieldOffhandAt = now;
    try { bot._toolLock = false; await bot.equip(shield, "off-hand"); if (bot.inventory?.slots?.[45]?.name !== "shield") return false; this._shieldOffhandRetryAt = 0; return true; }
    catch { this._shieldOffhandRetryAt = now + 1200; return false; } finally { bot._toolLock = prevLock; this._shieldEquipInFlight = false; }
  },
  _dryStrafeSafe(target = null) {
    const bot = this.bot, me = bot?.entity?.position; if (!me || !bot?.blockAt || this._isInWater(bot)) return true;
    const tp = target?.position; let ux = 0, uz = 0; if (tp) { const dx = Number(tp.x) - Number(me.x), dz = Number(tp.z) - Number(me.z), l = Math.hypot(dx, dz); if (Number.isFinite(l) && l > 1e-3) { ux = -dz / l; uz = dx / l; } }
    if (!ux && !uz) ux = 1;
    for (const s of [-1, 1]) for (const y of [0, 1]) { try { if (this._wetName(bot.blockAt(me.offset(ux * s, y, uz * s)))) return false; } catch { return true; } }
    return true;
  },
  _swimUpOut(threat = null) {
    const bot = this.bot, p = bot.entity.position;
    this._waterSwim = true;
    const at = (x, y, z) => bot.blockAt?.(new Vec3(x, y, z)), fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z); let shore = null;
    // The roof cell is the one directly above the hitbox top (pos.y + 1.8):
    // at 45.2 that is Y=47, at 45.8 it is Y=48. Checking fy+2 missed a lid one
    // block higher and kept jumping into it.
    const roof = at(fx, Math.ceil(p.y + (Number(bot.entity.height) || 1.8)), fz);
    try { bot.setControlState("jump", !(roof && roof.boundingBox === "block" && !this._wetName(roof))); } catch {}
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const d = Math.hypot(dx, dz); if (shore && d >= shore.d) continue;
      for (const dy of [0, 1, -1]) { const f = at(fx + dx, fy + dy, fz + dz), h = at(fx + dx, fy + dy + 1, fz + dz), u = at(fx + dx, fy + dy - 1, fz + dz); if (f && h && u && f.boundingBox !== "block" && h.boundingBox !== "block" && u.boundingBox === "block" && !this._wetName(f) && !this._wetName(h) && !this._wetName(u)) { shore = { x: fx + dx, z: fz + dz, d }; break; } }
    }
    if (!shore) { if (threat) this._faceThreat(threat.e?.position || threat.position, threat.name); try { for (const k of ["forward", "back", "left", "right"]) bot.setControlState(k, false); } catch {} return; }
    this._faceThreat(new Vec3(shore.x + 0.5, p.y, shore.z + 0.5), "shore");
    try { bot.setControlState("forward", true); for (const k of ["back", "left", "right"]) bot.setControlState(k, false); this._waterForward = true; } catch {}
  },
  async _waterSurvivalTick(now = Date.now(), hp = Number(this.bot?.health ?? 20)) {
    const bot = this.bot; if (!bot?.entity) return false;
    if (bot._inShelter || bot._burrowActive) { try { bot._inShelter = false; bot._burrowActive = false; } catch {} }
    this._reconcileBrokenShield(); if (this._shieldCooldownActive(now) && this._blocking) this._stopBlock("cooldown");
    const lowAirNow = () => this._isSubmerged(bot) || Number(bot?.oxygenLevel ?? 20) < 14;
    const eatThreat = this._eatLockActive(now) ? this._shieldThreat(4.5) : null;
    if (eatThreat && this._criticalEatInterrupt(eatThreat, now)) this._abortEatForMeleeDefense(eatThreat);
    let lowAir = lowAirNow(), threat = this._shieldThreat(4.5);
    const tridentHold = !!this._rangedDrownedThreat(TRIDENT_HOLD_RANGE, now);
    if (!threat && !lowAir && !this._blocking && !this._waterSwim && !tridentHold && hp > 12) return false;
    if (threat && !this._shieldCooldownActive(now)) {
      const wasLowAir = lowAir;
      if (bot.inventory?.slots?.[45]?.name === "shield") {
        if (!this._eatLockActive(now)) { if (threat.e?.position) this._faceThreat(threat.e.position, threat.name); await this._startBlock(); }
      } else if (this._hasShieldSpare()) {
        const got = await this._ensureShieldOffhand(now);
        if (this.mode === "off" || !this._preparedMutationValid() || !this._threatStillLive(threat, 4.5) || !got || bot.inventory?.slots?.[45]?.name !== "shield") { if (this._blocking) this._stopBlock("water"); return true; }
        const lowAfter = lowAirNow();
        if (lowAfter && !wasLowAir) { if (this._blocking) this._stopBlock("water"); this._swimUpOut(threat); return true; }
        lowAir = lowAfter;
        if (threat.e?.position) this._faceThreat(threat.e.position, threat.name);
        await this._startBlock();
        if (this.mode === "off" || !this._preparedMutationValid() || !this._threatStillLive(threat, 4.5)) { if (this._blocking) this._stopBlock("water"); return true; }
      }
    }
    const hpNow = Number(bot?.health ?? hp);
    if (threat && !lowAir && hpNow > 12 && Number(threat.d) <= this.cfg.meleeDistance && this._isArmed() && !this._eatLockActive(now)) {
      const hasShield = bot.inventory?.slots?.[45]?.name === "shield";
      if (!hasShield || (this._blocking && this._shieldReady(Date.now()))) { await this._meleeHit(threat.e, { plain: true, reblock: hasShield }); if (hasShield && !this._blocking && !this._shieldCooldownActive(Date.now()) && this._threatStillLive(threat, 4.5)) await this._startBlock(); }
    }
    if (!threat && !tridentHold && this._blocking) this._stopBlock("water");
    if (lowAir || (threat && hpNow <= 12) || (!threat && this._waterSwim)) this._swimUpOut(threat);
    return true;
  },
  _shieldCooldownActive(now = Date.now()) {
    const bot = this.bot;
    const until = Math.max(
      Number(bot?._shieldCooldownUntil || 0),
      Number(bot?._shieldUseCooldownUntil || 0),
      Number(bot?._shieldBlockedUntil || 0),
      Number(bot?._shieldCooldownEndAt || 0)
    );
    return Number.isFinite(until) && until > now;
  },
  _shieldDropState(now = Date.now()) {
    const bot = this.bot;
    const serverUp = bot?._shieldUseActive === true;
    const usingFalse = bot?.usingHeldItem === false;
    if (this._shieldDropReason === "stopBlock" && usingFalse) {
      return { active: false, serverUp, usingFalse, reason: "stopBlock", spurious: false };
    }
    const confirmed = this._blocking ? this._confirmedShieldInterruption(now) : null;
    if (confirmed) {
      this._resetShieldReadiness(confirmed);
      return { active: false, serverUp, usingFalse, reason: confirmed, spurious: false };
    }
    if (!serverUp) return { active: false, serverUp, usingFalse, reason: this._shieldDropReason === "stopBlock" ? "stopBlock" : "none", spurious: false };
    if (!usingFalse) {
      this._shieldDropReason = "none";
      const qbs = Number(bot?.quickBarSlot);
      if (Number.isFinite(qbs)) this._shieldQbs = qbs;
      return { active: true, serverUp, usingFalse, reason: "none", spurious: false };
    }
    const reason = "entityStatusFalse";
    this._shieldDropReason = reason;
    return { active: false, serverUp, usingFalse, reason, spurious: true };
  },
  _shieldReady(now = Date.now()) {
    if (this._blocking !== true) return false;
    const upAt = Number(this._shieldUpAt || 0);
    if (upAt > 0) return now - upAt >= 250;
    // Legacy/manual fixtures may pre-seed an already-server-active block with
    // only _blockSince. New raises always stamp _shieldUpAt and obey 250ms;
    // the pre-seeded continuous-block fallback keeps the iter120/135 contract.
    const since = Number(this._blockSince || 0);
    return this.bot?._shieldUseActive === true && this.bot?.usingHeldItem !== false && since > 0 && now - since >= 120;
  },
  _defenseMoveActive(now = Date.now()) {
    return now < (this._frontStepUntil || 0) || now < (this._coverMoveUntil || 0);
  },
  async _ensureGear(force = false, target = null) {
    if (!this._preparedMutationValid()) return;
    const now = Date.now();
    if (this.bot._placingTower) return; // tower hop+place owns the hand
    if (this._eatLockActive() || this.bot._toolLock) return; // eat or a diamond-pick dig owns the hand
    const moldUntil = Math.max(Number(this.bot?._moldPlacingUntil || 0), Number(this.bot?.state?._moldPlacingUntil || 0));
    if (!this._inNether() && this.bot.inventory?.slots?.[45]?.name !== "shield" && (this.bot.inventory?.items?.() || []).some((i) => i.name === "shield") && now - Number(this._lastShieldOffhandAt || 0) > 2000) {
      this._lastShieldOffhandAt = now;
      try { await equipBestShield(this.bot); } catch { /* keep hand */ }
    }
    // m3a-aggro arbitration (m2m6 lock preserved): during the mold window the
    // hand belongs to placeBlock unless a hostile is inside 6m (or just hit) or
    // a phantom is mid-dive — an inevitable attack ~0.4s away pierces the lock.
    if (moldUntil > now && !this._hostileContactWithin(6.0) && !this._divingPhantom()) return; // mold equip→click owns the hand
    if (this._divingPhantom()) return; // an active dive owns the hand; no foreign slotChange
    if (!force && now - this._lastEquipAt < this.cfg.equipEveryMs && (this.bot.inventory?.slots?.[45]?.name === "shield" || this._hasShieldSpare())) return;
    this._lastEquipAt = now;
    try {
      if (this._eatLockActive()) return;
      if (!this._weaponSwapBlocked(now)) await equipBestWeapon(this.bot);
      if (!this._preparedMutationValid()) return;
      if (this._eatLockActive()) return;
      const name = target ? this._mobName(target) : "";
      // Enderman: do NOT wear pumpkin — it makes them ignore us and never close for melee.
      // Look-at-feet + water + aggressive chase instead.
      // Prefer shield vs axe raiders / ranged; keep totem if no shield
      const needShield =
        !name ||
        RANGED.has(name) ||
        name === "phantom" ||
        name === "vindicator" ||
        name === "ravager" ||
        name === "piglin_brute" ||
        EXPLODER.has(name);
      if (needShield) {
        if (!this._eatLockActive()) await equipBestShield(this.bot);
      } else {
        const totem = this.bot.inventory.items().find((i) => i.name === "totem_of_undying");
        if (totem) {
          try {
            if (!this._eatLockActive()) await this.bot.equip(totem, "off-hand");
          } catch {
            if (!this._eatLockActive()) await equipBestShield(this.bot);
          }
        } else if (!this._eatLockActive()) {
          await equipBestShield(this.bot);
        }
      }
    } catch {
      /* inventory race */
    }
  },
  _eatLockActive(now = Date.now()) {
    const bot = this.bot;
    return !!(bot?._eating || Number(bot?._eatBusyUntil || 0) > now || Number(bot?._eatingUntil || 0) > now);
  },
  _clearEatLock() {
    const bot = this.bot;
    try {
      bot._eating = false;
      bot._eatBusyUntil = 0;
      bot._eatingUntil = 0;
    } catch {}
  },
  _criticalEatInterrupt(threat, now = Date.now()) {
    if (!this._eatLockActive(now)) return false;
    const bot = this.bot;
    const e = threat?.e || threat;
    const hp = Number(bot?.health ?? 20);
    const d = this._threatDistance(threat);
    const hurtAt = Number(bot?._lastHurtAt || 0);
    const freshHurt = hurtAt > 0 && now - hurtAt < 1600;
    const hurtByThis = e?.id != null && bot?._lastMobHurt?.id === e.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const dive = this._divingPhantom();
    if (dive?.position && dive.position.distanceTo(bot.entity.position) <= 4.5) return true;
    if (this._mobName(e) === "magma_cube" && this._inNether()) return false; if (Number.isFinite(d) && d <= 3.6 && hp <= 8) return true;
    if ((threat?.name === "drowned" || this._mobName(e) === "drowned") && Number.isFinite(d) && d <= 4.5 && (freshHurt || hurtByThis || hp <= 8)) return true;
    // m2b26 P0-2: any close melee contact cancels an in-flight bite.
    if (this._groundMeleeContact(4.5)) return true;
    return !!(Number.isFinite(d) && d <= 2.35 && (freshHurt || hurtByThis));
  },
  _abortEatForMeleeDefense(threat = null) {
    const bot = this.bot;
    if (!this._eatLockActive()) return false;
    if (!this._criticalEatInterrupt(threat)) return false;
    deactivateShieldUse(bot);
    if (this._blocking) { this._blocking = false; this._resetShieldReadiness("eat"); }
    this._eatRun = Number(this._eatRun || 0) + 1;
    this._eatAbortUntil = Date.now() + 1500;
    this._clearEatLock();
    try {
      bot._lastEatFailureReason = { reason: "blocked-by-melee", at: Date.now() };
    } catch {}
    return true;
  },
  // A passive/out-of-reach melee body nearby must not steal the movement goal:
  // only a real contact state — low hp, fresh hurt, or inside melee reach — may
  // arm _combatInterruptUntil and halt a fortress/spawner approach every tick.
  _meleeDefenseWanted(threat, now = Date.now()) {
    const bot = this.bot;
    if (!(Number(bot?.health ?? 20) > 14.9)) return true;
    const hurtAt = Number(bot?._lastHurtAt || 0);
    if (hurtAt > 0 && now - hurtAt < 2500) return true;
    // iter203: an enderman is absent from NETHER_MELEE_THREATS, so at hp
    // 15..20 with no fresh hurt the iter193 calm gate would drop it. Its
    // -7 hit at 6m is contact enough to keep the defense armed; the calm
    // piglin rule below is untouched.
    const e = threat?.e || threat;
    const name = threat?.name || this._mobName(e);
    const d = this._threatDistance(threat);
    if (name === "enderman" && Number.isFinite(d) && d <= 6.0 && this._endermanAggro(e, d)) return true;
    const reach = Number(this.cfg?.meleeDistance) || 3.15;
    return !(Number.isFinite(d) && d > reach);
  },
  _threatDistance(threat) {
    if (Number.isFinite(threat?.d)) return threat.d;
    const me = this.bot?.entity?.position;
    const pos = threat?.e?.position || threat?.position;
    if (!me || !pos) return NaN;
    try {
      return me.distanceTo(pos);
    } catch {
      return NaN;
    }
  },
  _noteMeleeDefense(threat, now) {
    const bot = this.bot;
    const e = threat?.e || threat;
    if (!e?.position) return;
    const name = threat?.name || this._mobName(e);
    if (!this._meleeDefenseWanted(threat, now)) return;
    if (e.id != null && this._lockedId !== e.id) this._stats.engages += 1;
    if (e.id != null) this._lockedId = e.id;
    this._engagedUntil = Math.max(this._engagedUntil, now + 1500);
    this._stats.lastTarget = name;
    this._chaseGoal(null);
    try {
      bot.pathfinder?.setGoal(null);
      bot.stopDigging?.();
      if (bot._phaseMove && bot._phaseMove !== "obsidian") bot._phaseMove = null;
      if (!this._defenseMoveActive(now)) bot.clearControlStates?.();
    } catch {}
    bot._combatInterruptUntil = now + 1400;
    bot._combatInterruptTarget = name;
    this._abortEatForMeleeDefense(threat);
    this._faceThreat(e.position, name);
  },
  async _tryEat(force = false, want = null, opts = {}) {
    if (!this._preparedMutationValid()) return false;
    if (this._blazeSwarmPinActive()) return false;
    const bot = this.bot;
    const now = Date.now();
    if (!force && now < Number(this._eatAbortUntil || 0)) return false;
    if (bot._placingTower) return false; // tower hop+place owns the hand
    // Never trade the shield for a bite under trident fire: the consume takes
    // ~2s and the next throw lands inside it (run #8 ate at hp 5.6 with a
    // drowned at 9.5m; using went 1->0 before the killing trident).
    const hp = Number(bot.health), food = Number(bot.food);
    const magmaInfo = !opts.covered && this._inNether() ? magmaMeleeInfo(this, 8) : null;
    const shieldUp = bot.inventory?.slots?.[45]?.name === "shield";
    const magmaNormal = shieldUp ? (hp <= 13 || (hp <= 15 && food <= 17)) : hp <= 12;
    const magmaNearOk = !!magmaInfo && (magmaInfo.nearest >= 2.6 || hp <= (shieldUp ? 8 : 7));
    const magmaSafeEat = !!magmaInfo?.only && food < 20 && magmaInfo.hasFood && magmaNormal && magmaNearOk && !this._incomingProjectile(12);
    if (shieldUp && (this._rangedDrownedThreat(TRIDENT_REACT_RANGE, now) || this._incomingTrident(TRIDENT_REACT_RANGE))) return false;
    if (!opts.covered && !magmaSafeEat && shieldUp && this._shieldMeleeHold()) return false;
    if (!opts.covered && !magmaSafeEat && this._shieldThreat(4.5)?.name === "drowned") return false;
    if (!opts.covered && !magmaSafeEat) {
      // m2b26 P0-2: no unprotected bite with any close melee (or diving phantom).
      const dive = this._divingPhantom();
      const diveNear = !!dive?.position && dive.position.distanceTo(bot.entity.position) <= 4.5;
      if (this._groundMeleeContact(4.5) || diveNear) return false;
    }
    const criticalNetherEat = this._inNether() && hp <= 15 && food <= 17; if (!opts.covered && !force && !magmaSafeEat && hp <= 17 && food <= 17 && visibleHostileWithin(this, 8.0)) return false;
    if (this._inNether() && !opts.covered && !magmaSafeEat && !criticalNetherEat && (this._closeMeleeThreats(8).length || this._closeVisibleBlaze(3.4))) return false;
    if (this._inNether() && !opts.covered && !magmaSafeEat && criticalNetherEat) {
      const openMelee = this._closeMeleeThreats(8).some((t) => {
        if (!(t?.d <= 2.2)) return false;
        try { return hasLosTo(bot, t.e?.position || t.position); } catch { return true; }
      });
      if (openMelee || this._closeVisibleBlaze(2.2) || this._incomingProjectile(12)) return false;
    }
    if (this._eatLockActive(now)) return false; // a second consume cancels the one in flight
    if (typeof bot.food === "number" && bot.food >= 20) return false;
    if (now - this._lastEatAt < 2500 && !force) return false;
    if (!force && (quietRegenWindow(this, hp, food, opts) ? !(food <= 14 || (hp <= 17 && food <= 17)) : (hp > this.cfg.eatBelowHealth && food > this.cfg.eatBelowFood))) return false;
    // `want` pins the bite (the edge-hold's cooked_porkchop) instead of
    // letting the pick order burn a golden apple meant for a boss
    const item = want || pickBestFood(bot);
    if (!item) return false;
    // the eat action lane (ensureFed) holds the same hand — concurrent
    // consume() calls hard-cancel each other and nothing ever lands
    // (20:33: seven "ate" logs, food pinned at 13). Defer a tick instead.
    if (bot._eatBusyUntil && Date.now() < bot._eatBusyUntil) return false;
    const eatRun = (this._eatRun = Number(this._eatRun || 0) + 1);
    this._lastEatAt = now;
    this._stopBlock("eat");
    deactivateShieldUse(bot);
    this._clearMotion();
    // flag the equip window too; consumeFood owns the flag through the bite
    bot._eating = true;
    bot._eatBusyUntil = Date.now() + 4000;
    const eatGuardUntil = Date.now() + 4200;
    bot._eatingUntil = eatGuardUntil;
    let ate = false;
    try {
      if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
      await bot.equip(item, "hand");
      if (!this._preparedMutationValid()) return false;
      const res = await consumeFood(bot, item, { ...opts, allowRetry: false });
      ate = res?.ok === true;
      if (ate) this._stats.eats += 1;
    } catch {
      ate = false;
    } finally {
      if (this._eatRun === eatRun) {
        bot._eating = false;
        bot._eatBusyUntil = 0;
        if (bot._eatingUntil === eatGuardUntil) bot._eatingUntil = 0;
      }
    }
    if (!ate) return false;
    // weapon goes back only after _eating is cleared — equipping mid-bite
    // cancels the animation. Boss steps own the hotbar themselves.
    if (!this._eatLockActive() && !this._weaponSwapBlocked()) {
      const locked = this._lockedId != null ? bot.entities[this._lockedId] : null;
      if (!locked || !isBossMobName(this._mobName(locked))) {
        try {
          await equipBestWeapon(bot);
        } catch {
          /* restore is best-effort; the bite already landed */
        }
      }
    }
    return true;
  },
  async _startBlock() {
    if (!this._preparedMutationValid()) return;
    const bot = this.bot;
    const now = Date.now();
    if (this._shieldCooldownActive(now)) { if (this._blocking) this._stopBlock("cooldown"); return; }
    const dropState = this._shieldDropState(now);
    const shieldActive = dropState.active;
    const stampLiveAdoption = () => {
      const adoptedAt = Date.now();
      if (!(Number(this._blockSince) > 0)) this._blockSince = adoptedAt;
      if (!(Number(this._shieldUpAt) > 0)) this._shieldUpAt = Number(this._blockSince) || adoptedAt;
    };
    if (this._blocking && shieldActive) {
      // A pre-seeded continuous block (_blocking=true before this raise path)
      // is legacy state: leave _shieldUpAt zero so _shieldReady can use the
      // caller-supplied _blockSince instead of restarting a fresh warm-up.
      if (!(Number(this._shieldUpAt) > 0) && !(Number(this._blockSince) > 0)) this._blockSince = now;
      return;
    }
    if (this._blocking && !shieldActive) {
      if (dropState.serverUp && dropState.spurious) {
        if (this._eatLockActive(now)) return;
        // A cube can land again inside the normal 450 ms retry window.
        // Reassert off-hand use without restarting a continuous block's warm-up.
        const cube = bot.inventory?.slots?.[45]?.name === "shield" && this._hostileContactWithin(5, "magma_cube");
        if (cube || now - Number(this._lastShieldRaiseAt || 0) >= 450) {
          this._lastShieldRaiseAt = now;
          try {
            if (!this._preparedMutationValid()) return;
            activateShieldOnce(bot, true);
          } catch {
            /* rate-limited re-raise is best-effort */
          }
        }
        return;
      }
      this._blocking = false;
      this._resetShieldReadiness(dropState.reason && dropState.reason !== "none" ? dropState.reason : "serverDown");
    }
    if (this._eatLockActive()) return; // off-hand shield raise cancels the eat
    const items = bot.inventory.items();
    const shield = bot.inventory.slots[45]?.name === "shield" ? bot.inventory.slots[45] : items.find((i) => i.name === "shield");
    if (!shield) return;
    const held = bot.heldItem?.name || "";
    const stampRaise = () => {
      const raisedAt = Date.now();
      this._lastShieldRaiseAt = raisedAt;
      this._shieldUpAt = raisedAt;
      this._blockSince = raisedAt;
    };
    try {
      if (!this._eatLockActive() && !this._blazeSwarmPinActive() && bot.inventory.slots[45]?.name !== "shield") {
        const equipped = await equipBestShield(bot);
        if (!this._preparedMutationValid()) return;
        if (!equipped && bot.inventory.slots[45]?.name !== "shield") return;
      }
      if (this._eatLockActive()) return;
      // off-hand only. Main-hand use would pour or take the pick/sword off the bar.
      if (/water/.test(held) || /water/.test(bot.inventory.slots[45]?.name || "")) return;
      if (!this._preparedMutationValid()) return;
      const raised = activateShieldOnce(bot, true);
      if (raised) {
        stampRaise();
        this._blocking = true;
        this._stats.blocks += 1;
      } else if (bot._shieldUseActive === true && bot.usingHeldItem !== false) {
        stampLiveAdoption();
        this._blocking = true;
      }
    } catch {
      try {
        if (this._eatLockActive()) return;
        if (/pickaxe|_sword|water/.test(bot.heldItem?.name || held)) return;
        if (!this._preparedMutationValid()) return;
        const raised = activateShieldOnce(bot, false);
        if (raised) {
          stampRaise();
          this._blocking = true;
        } else if (bot._shieldUseActive === true && bot.usingHeldItem !== false) {
          stampLiveAdoption();
          this._blocking = true;
        }
      } catch {
        /* no shield */
      }
    }
    if (this._blocking && bot?._shieldUseActive === true && bot.usingHeldItem !== false) {
      const qbs = Number(bot?.quickBarSlot);
      if (Number.isFinite(qbs)) this._shieldQbs = qbs;
      this._shieldDropReason = "none";
    }
  }
  });
} export function visibleHostileWithin(self, radius = 8.0) { const bot = self.bot, me = bot?.entity?.position; if (!bot?.entities || !me) return null; for (const e of Object.values(bot.entities)) { if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true) continue; if (Number.isFinite(Number(e.health ?? e.hp)) && Number(e.health ?? e.hp) <= 0) continue; const name = self._mobName(e); if (name === "zombified_piglin") { if (!aggressiveZombifiedPiglinNear(self, radius, Date.now())) continue; } else if (!(self._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze")) continue; const d = e.position.distanceTo(me); if (Number.isFinite(d) && d <= radius) return e; } return null; }
function aggressiveZombifiedPiglinNear(self, radius = 6.5, now = Date.now()) {
  const bot = self.bot, me = bot?.entity?.position; if (!me || !bot?.entities) return null;
  const hurt = bot._lastMobHurt, hurtAt = Number(hurt?.at || 0), fresh = hurtAt > 0 && now - hurtAt <= 5000, zpHurt = fresh && String(hurt?.name || "").toLowerCase().replace(/^minecraft:/, "") === "zombified_piglin"; let best = null, bestD = Infinity;
  for (const e of Object.values(bot.entities)) { if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true || (Number.isFinite(Number(e.health ?? e.hp)) && Number(e.health ?? e.hp) <= 0) || self._mobName(e) !== "zombified_piglin") continue;
    const d = e.position.distanceTo(me); if (!Number.isFinite(d) || d > radius || Math.abs(Number(e.position.y) - Number(me.y)) > 3.5) continue; if (typeof self._botHasLos === "function" && !self._botHasLos(e.position)) continue;
    const byId = fresh && e.id != null && hurt.id === e.id, byName = zpHurt && (hurt.id == null || hurt.id === e.id), target = e.target === bot.entity || (e.target?.id != null && e.target.id === bot.entity?.id) || e.attackTarget === bot.entity || e.targetEntity === bot.entity;
    const v = e.velocity, speed = v ? Math.hypot(Number(v.x || 0), Number(v.z || 0)) : 0, dx = me.x - e.position.x, dz = me.z - e.position.z, hd = Math.hypot(dx, dz), chase = speed >= 0.12 && hd > 0.1 && (dx * Number(v.x || 0) + dz * Number(v.z || 0)) / (hd * speed) >= 0.5;
    const extra = e.angry === true || e.isAngry === true || e.hostile === true || (self._lockedId === e.id && (self._engagedUntil || 0) > now && self._stats?.lastTarget === "zombified_piglin") || ((bot._combatInterruptUntil || 0) > now && bot._combatInterruptTarget === "zombified_piglin") || self._isHostile?.(e) === true;
    if ((byId || byName || target || chase || extra) && d < bestD) { bestD = d; best = { e, d, name: "zombified_piglin" }; } }
  return best;
}
function quietRegenWindow(self, hp, food, opts = {}) {
  if (opts?.covered || !self.bot?.entity?.position || !Number.isFinite(Number(hp)) || !Number.isFinite(Number(food))) return false;
  if ((typeof self._burning === "function" && self._burning() === true) || (typeof self._closeMeleeThreats === "function" && (self._closeMeleeThreats(8) || []).length) || (typeof self._groundMeleeContact === "function" && self._groundMeleeContact(8)) || (typeof self._closeVisibleBlaze === "function" && self._closeVisibleBlaze(8)) || visibleHostileWithin(self, 8.0)) return false;
  const now = Date.now(); if ((typeof self._incomingProjectile === "function" && self._incomingProjectile(12)) || (typeof self._incomingTrident === "function" && self._incomingTrident(TRIDENT_REACT_RANGE)) || (typeof self._rangedDrownedThreat === "function" && self._rangedDrownedThreat(TRIDENT_REACT_RANGE, now)) || aggressiveZombifiedPiglinNear(self, 8, now)) return false;
  return true;
}
function magmaMeleeInfo(self, radius = 8) { const bot = self.bot, me = bot?.entity?.position; if (!me) return null; let nearest = Infinity, other = false;
  for (const e of Object.values(bot.entities || {})) { if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true || Number(e.health ?? e.hp ?? 20) <= 0) continue; const name = self._mobName(e), d = e.position.distanceTo(me); if (!Number.isFinite(d) || d > radius) continue; const dy = Math.abs(Number(e.position.y) - Number(me.y)); if (name === "magma_cube") { if (dy <= 3.5 && d < nearest) nearest = d; continue; } if (name === "zombified_piglin" || dy > 4) continue; if (name === "piglin" && !self._isHostile(e)) continue; if (name === "phantom" || name === "blaze" || name === "creeper") { other = true; continue; } if (self._isHostile(e) || e.kind === "Hostile mobs") other = true; }
  return !Number.isFinite(nearest) ? null : { nearest, only: !other, food: Number(bot.food ?? 20), hasFood: !!pickBestFood(bot) };
}
