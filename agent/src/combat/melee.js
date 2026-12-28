// m2r-core-3a: melee methods installed on CombatReflex.prototype (acyclic leaf).
import { NETHER_MELEE_THREATS, NETHER_SHIELD_MELEE } from "./common.js";

export function installMelee(proto) {
  Object.assign(proto, {
  async _meleeHit(target, opts = {}) {
    if (!this._preparedMutationValid()) return false;
    const bot = this.bot;
    const now = Date.now();
    const name = this._mobName(target);
    if (this._eatLockActive(now)) { await this._startBlock(); return false; }
    if (this._blocking && !this._shieldReady(now)) { await this._startBlock(); return false; }
    if (this._blazeSwarmPinActive()) {
      await this._startBlock();
      return false;
    }
    // iter38 rim contract: a plain swing skips the jump-crit hop and the
    // sprint-reset — both are momentum moves that belong to open ground,
    // never to a lava rim the knockback line crosses.
    const plain = !!opts.plain;
    const hpNow = Number(bot?.health ?? 20);
    const finishConfirmed = this._witherFinishConfirmed(target);
    const lowHpNetherGuard =
      this._lowHpNetherMeleeShieldGuard(target, hpNow, null) &&
      !finishConfirmed &&
      !(name === "wither_skeleton" && this._witherLegacyPinnedSwingException(target, hpNow));
    const dropEdgeGuard = this._dropEdgeKnockbackGuard(target, hpNow, null) && !finishConfirmed;
    const shieldGuard = !!this._shieldMeleeHold(4.5) && hpNow <= 12 && !finishConfirmed;
    if (lowHpNetherGuard || dropEdgeGuard || shieldGuard) {
      if (shieldGuard && target?.position) this._faceThreat(target.position, name);
      await this._startBlock();
      return false;
    }
    // Vindicator / raiders: shorter cooldown if diamond+ gear present
    let cd = this.cfg.cooldownMs;
    if (name === "vindicator" || name === "ravager") cd = Math.min(cd, 480);
    cd = Math.max(cd, this._weaponChargeMs());
    // m3a-aggro: the 50ms loop can re-enter while a swing is still awaiting
    // lookAt, and every copy passed the cooldown check before _lastHitAt was
    // stamped — that is the 150ms spam at 20% charge. Reserve the swing
    // synchronously and reject overlapping calls outright.
    if (this._hitInFlight) return false;
    if (now - this._lastHitAt < cd) return false;
    this._hitInFlight = true;
    this._lastHitAt = now;
    let swapToolLock = false;
    let needFinalReblock = false;
    if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) {
      this._hitInFlight = false;
      return false;
    }

    const aimY = Math.max(0.4, (target.height || 1.6) * 0.55);
    // enderman: look at feet only (pumpkin also helps)
    const aim = target.position.offset(0, name === "enderman" ? 0.05 : aimY, 0);

    try {
      if (!plain && this.cfg.jumpCrit && bot.entity.onGround && name !== "enderman") {
        bot.setControlState("jump", true);
        setTimeout(() => {
          try {
            bot.setControlState("jump", false);
          } catch {
            /* ignore */
          }
        }, 120);
      }
      // sprint-attack: the knockback (and the 1.21.1 sweep) needs the sprint
      // flag live when the packet lands — setting it after the attack was a
      // no-op that let a zombie walk back into 0.6m between swings.
      if (!plain && this.cfg.sprintHit) {
        bot.setControlState("sprint", true);
      }
      // enderman: never look at head
      if (name === "enderman") {
        await bot.lookAt(aim, true);
      } else {
        await bot.lookAt(aim, true);
      }
      if (this._blazeSwarmPinActive()) {
        await this._swarmPinPostAwaitVeto();
        return false;
      }
      const hpAfterAim = Number(bot?.health ?? 20);
      const finishAfterAim = this._witherFinishConfirmed(target);
      const lowHpAfterAim =
        this._lowHpNetherMeleeShieldGuard(target, hpAfterAim, null) &&
        !finishAfterAim &&
        !(name === "wither_skeleton" && this._witherLegacyPinnedSwingException(target, hpAfterAim));
      const dropEdgeAfterAim = this._dropEdgeKnockbackGuard(target, hpAfterAim, null) && !finishAfterAim;
      const shieldAfterAim = !!this._shieldMeleeHold(4.5) && hpAfterAim <= 12 && !finishAfterAim;
      if (lowHpAfterAim || dropEdgeAfterAim || shieldAfterAim) {
        if (shieldAfterAim && target?.position) this._faceThreat(target.position, name);
        await this._startBlock();
        return false;
      }
      if (!this._preparedMutationValid()) return false;
      if (/pickaxe$/.test(bot.heldItem?.name || "")) {
        const items = bot.inventory?.items?.() || [];
        const melee = items.find((i) => i.name === "iron_sword") || items.find((i) => /_(sword|axe)$/.test(i.name || ""));
        if (!melee) return false;
        swapToolLock = bot._toolLock === true;
        bot._toolLock = false;
        await Promise.resolve(bot.equip(melee, "hand")).catch(() => {});
        if (/pickaxe$/.test(bot.heldItem?.name || "")) return false;
      }
      this._stopBlock();
      needFinalReblock = true;
      if (!this._preparedMutationValid()) return false;
      await Promise.resolve(bot.attack(target));
      if (!this._preparedMutationValid()) return false;
      // hit-and-block vs heavy melee; wither-class contact cannot spend
      // even one extra melee-tick window with the shield down.
      if (opts.reblock || NETHER_SHIELD_MELEE.has(name) || this._shieldMeleeHold(4.5)) {
        await this._startBlock();
      } else if (name === "vindicator" || name === "ravager" || name === "blaze" || NETHER_MELEE_THREATS.has(name)) {
        setTimeout(() => {
          void this._startBlock();
        }, 80);
      }
      needFinalReblock = false;
      this._stats.hits += 1;
      try {
        bot._combatReflexHitAt = now;
        bot._combatReflexHitTarget = { id: target.id, name };
      } catch {}
    } catch {
      /* swing failed */
    } finally {
      if (swapToolLock) bot._toolLock = true;
      try {
        const liveTarget = target?.isValid !== false && !(Number.isFinite(Number(target?.hp ?? target?.health)) && Number(target.hp ?? target.health) <= 0);
        const hasShield = bot?.inventory?.slots?.[45]?.name === "shield" || (bot?.inventory?.items?.() || []).some((i) => i.name === "shield");
        if (needFinalReblock && liveTarget && hasShield && !this._shieldCooldownActive() && (opts.reblock || NETHER_SHIELD_MELEE.has(name) || this._shieldMeleeHold(4.5))) await this._startBlock();
      } catch {
        /* re-block failed */
      }
      this._hitInFlight = false;
    }
  }
  });
}
