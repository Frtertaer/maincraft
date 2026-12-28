// m2r-core-3a: magmaBurn methods installed on CombatReflex.prototype (acyclic leaf).
import { Vec3 } from "vec3";
import { columnScan, hasLosTo, hotBlockName } from "../insurance.js";
import { pickBestFood } from "../actions.js";
import { controlStepToCell, isDryStandableCell, isEntityOnFire, isTouchingHot, touchingFireBlocks } from "../fire-utils.js";
import { goals, MAGMA_TACTIC_Y, NETHER_WALL_ORDER } from "./common.js";

export function installMagmaBurn(proto) {
  Object.assign(proto, {
  // Hardcore wither-skeleton cycle: face it, keep the shield up, retreat
  // shield-first instead of strafing, and spend at most one charged swing
  // from an already-raised shield. At hp<=12 or under Wither there is no
  // trade at all — cover/screen first, recovery food only behind it.
  async _witherSkeletonTactic(target, dist, hp, now) {
    if (!this._inNether() || !target?.position || this._mobName(target) !== "wither_skeleton" || dist > 8) return false;
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return false;
    const dy = Math.abs(Number(target.position.y) - Number(me.y));
    if (this._attackBanNonContact(target, dist, now)) {
      if (this._lockedId === target.id) this._lockedId = null;
      if (bot?._combatInterruptTarget === "wither_skeleton") bot._combatInterruptUntil = 0;
      return false;
    }
    const freshHurt = this._witherFreshHurt(target, now);
    if (!this._witherInContact(target, dist) && !freshHurt) {
      this._releaseWitherNonContact(target, dist, hp, now);
      if (this._lockedId === target.id) this._lockedId = null;
      if (bot?._combatInterruptTarget === "wither_skeleton") bot._combatInterruptUntil = 0;
      return false;
    }
    this._witherNoProgress = null;
    this._lockedId = target.id;
    this._engagedUntil = Math.max(this._engagedUntil, now + 1600);
    this._stats.lastTarget = "wither_skeleton";
    bot._combatInterruptUntil = now + 1600;
    bot._combatInterruptTarget = "wither_skeleton";
    this._chaseGoal(null);
    this._faceThreat(target.position);
    if (this._eatLockActive() && dist <= 4.5 && !this._meleeScreened(target.position)) this._clearEatLock();
    await this._startBlock();
    const critical = hp <= 13 || this._witherEffectActive();
    const items = bot.inventory?.items?.() || [];
    const shielded = bot.inventory?.slots?.[45]?.name === "shield" || items.some((i) => i?.name === "shield");
    const barrierItem = NETHER_WALL_ORDER.map((name) => items.find((i) => i?.name === name)).find(Boolean) || null;
    const lowHpShieldGuard = this._lowHpWitherShieldGuard(target, hp, dist);
    const finishConfirmed = this._witherFinishConfirmed(target);
    const legacyPinnedWall = lowHpShieldGuard && this._witherLegacyPinnedWallException(target, hp);
    const legacyPinnedSwing = lowHpShieldGuard && this._witherLegacyPinnedSwingException(target, hp);
    const shieldHoldGuard = lowHpShieldGuard && !finishConfirmed && !legacyPinnedWall;
    // A shieldless or critical contact must manufacture the 2-high choke
    // while it backs off — standing in the open is the run-155 death loop.
    // An unarmoured hp<=13 shielded contact with a real retreat must not spend
    // the raised shield on that placement; the pinned last-resort below stays legacy.
    if ((critical || !shielded) && !shieldHoldGuard && !this._meleeScreened(target.position) && barrierItem && now - (this._wallAt || 0) >= 1500) {
      this._wallAt = now;
      await this._threatWall(target.position, barrierItem).catch(() => 0);
      this._faceThreat(target.position);
      await this._startBlock();
    }
    if (!shielded) {
      if (!bot._phaseMove && !this._defenseMoveActive(now)) {
        const moved = this._netherFrontStepAway(target.position);
        if (!moved && dist <= 4.8) await this._netherHoldGround(target.position);
      }
      return true;
    }
    if (critical) {
      let pinned = false;
      if (!bot._phaseMove && !this._defenseMoveActive(now)) {
        const moved = this._netherFrontStepAway(target.position);
        pinned = !moved;
        if (!moved && dist <= 4.8) {
          if (shieldHoldGuard) {
            this._faceThreat(target.position);
            await this._startBlock();
          } else await this._netherHoldGround(target.position);
        }
      }
      const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
      if (pinned && dist <= this.cfg.meleeDistance && this._isArmed() && now - this._lastHitAt >= chargeMs && (!lowHpShieldGuard || finishConfirmed || legacyPinnedSwing)) {
        await this._meleeHit(target, { plain: true, reblock: true });
        this._faceThreat(target.position);
        await this._startBlock();
      }
      const screened = this._meleeScreened(target.position);
      if (screened && hp <= 14 && !this._eatLockActive()) {
        const pork = (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null;
        await this._tryEat(true, pork, { covered: true });
        this._faceThreat(target.position);
        await this._startBlock();
      }
      return true;
    }
    if (dist > this.cfg.meleeDistance) {
      if (dist <= 4.2 && !this._defenseMoveActive(now)) {
        const moved = this._netherFrontStepAway(target.position);
        if (!moved) await this._netherHoldGround(target.position);
      }
      this._faceThreat(target.position);
      await this._startBlock();
      return true;
    }
    const shieldReady = this._shieldReady(now);
    const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
    if (shieldReady && this._isArmed() && now - this._lastHitAt >= chargeMs) {
      await this._meleeHit(target, { plain: true, reblock: true });
    }
    this._faceThreat(target.position);
    await this._startBlock();
    return true;
  },
  // Pinned-rim trade: sneak refuses the slide, the off-hand shield eats
  // the landing body-check, iron_sword swings only in the gap after the
  // hop lands, cooked_porkchop at <=15hp. No retreat exists here — the
  // lava/drop veto already proved it — so holding IS the escape.
  async _magmaEdgeHold(target, dist, hp, now) {
    const bot = this.bot;
    this._chaseGoal(null);
    try {
      bot.clearControlStates();
      bot.setControlState("sneak", true);
      clearTimeout(this._magmaSneakOff);
      this._magmaSneakOff = setTimeout(() => {
        try {
          bot.setControlState("sneak", false);
        } catch {
          /* ignore */
        }
      }, 900);
    } catch {
      /* ignore */
    }
    try {
      await bot.lookAt(target.position.offset(0, Math.max(0.3, (target.height || 0.5) * 0.5), 0), true);
    } catch {
      /* facing is best-effort */
    }
    if (hp <= 15) {
      const pork = (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null;
      void this._tryEat(true, pork);
    }
    void this._startBlock(); // raises the off-hand shield (activateItem(true))
    if (dist > this.cfg.meleeDistance + 0.4 || now - this._lastHitAt < this.cfg.cooldownMs || !this._shieldReady()) return;
    if (this._eatLockActive() || !this._cubeHopGap(target)) return; // a swing mid-bite cancels the eat
    const hpNow = Number(bot?.health ?? hp ?? 20);
    const name = this._mobName(target);
    const finishConfirmed = this._witherFinishConfirmed(target);
    const lowHpNetherGuard =
      this._lowHpNetherMeleeShieldGuard(target, hpNow, dist) &&
      !finishConfirmed &&
      !(name === "wither_skeleton" && this._witherLegacyPinnedSwingException(target, hpNow));
    const dropEdgeGuard = this._dropEdgeKnockbackGuard(target, hpNow, dist) && !finishConfirmed;
    if (lowHpNetherGuard || dropEdgeGuard) {
      await this._startBlock();
      return;
    }
    try {
      if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) return;
      const sword = (bot.inventory?.items?.() || []).find((i) => i.name === "iron_sword");
      if (sword && bot.heldItem?.name !== "iron_sword" && !this._eatLockActive() && !this._blazeSwarmPinActive()) {
        await Promise.resolve(bot.equip(sword, "hand")).catch(() => {});
      }
      if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) return;
      if (this._blocking) {
        if (!this._eatLockActive()) try { bot.deactivateItem(); } catch { /* ignore */ }
        this._blocking = false;
      }
      if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) return;
      await Promise.resolve(bot.attack(target));
      this._lastHitAt = now;
      this._stats.hits += 1;
      void this._startBlock(); // shield right back up for the next hop
    } catch {
      /* swing failed */
    }
  },
  // Low-hp cover still owns the retreat/wall decision (iter203), but a cube
  // already inside contact reach cannot be answered with hits=0 forever. Spend
  // one plain hop-gap swing and put the shield back immediately; no chase, no
  // jump-crit, and never mid-bite.
  async _magmaCloseCounter(target, dist, now) {
    const bot = this.bot;
    if (!target?.position || this._mobName(target) !== "magma_cube" || !this._inNether()) return false;
    if (!Number.isFinite(dist) || dist > 3.8 || !this._isArmed()) return false;
    this._faceThreat(target.position);
    await this._startBlock();
    if (this._eatLockActive(now) || dist > this.cfg.meleeDistance + 0.35 || !this._cubeHopGap(target) || !this._shieldReady()) return false;
    const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
    if (now - this._lastHitAt < chargeMs) return false;
    const hitsBefore = this._stats.hits;
    await this._meleeHit(target, { plain: true, reblock: true });
    this._faceThreat(target.position);
    await this._startBlock();
    return this._stats.hits > hitsBefore;
  },
  _nearbyMagmaCount() {
    const me = this.bot?.entity?.position; if (!me) return 0;
    let n = 0; for (const e of Object.values(this.bot?.entities || {})) if (e?.position && e !== this.bot.entity && e.isValid !== false && e.dead !== true && this._mobName(e) === "magma_cube" && e.position.distanceTo(me) <= 8) n += 1;
    return n;
  },
  _magmaBackoffCell(target, minDistance = 5.5) {
    const bot = this.bot, me = bot?.entity?.position, tp = target?.position; if (!me || !tp || typeof bot?.blockAt !== "function") return null;
    const p = me.floored(), at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const bad = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal)$/.test(String(b?.name || "")), solid = (b) => !!b && b.boundingBox === "block";
    let best = null, bestD = Infinity;
    for (const [dx, dz] of this._retreatDirs(tp)) for (let step = 2; step <= 6; step++) {
      const x = p.x + dx * step, z = p.z + dz * step, cd = Math.hypot(x + 0.5 - tp.x, z + 0.5 - tp.z), floor = at(x, p.y - 1, z), feet = at(x, p.y, z), head = at(x, p.y + 1, z);
      if (cd < minDistance || cd >= bestD || !solid(floor) || bad(floor) || bad(feet) || bad(head) || bad(at(x, p.y - 2, z))) continue;
      if ((feet && solid(feet)) || (head && solid(head))) continue;
      let hazard = false; for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const ay of [0, 1]) if (bad(at(x + ax, p.y + ay, z + az))) hazard = true;
      if (!hazard) { best = { x, y: p.y, z }; bestD = cd; break; }
    }
    return best;
  },
  _magmaCubeBackOff(target) {
    const bot = this.bot, cell = this._magmaBackoffCell(target); if (!cell || bot._phaseMove) return false;
    this._faceThreat(target.position, "magma_cube"); this._chaseGoal(new goals.GoalNear(cell.x, cell.y, cell.z, 1));
    this._engagedUntil = Math.max(this._engagedUntil, Date.now() + 1200); void this._startBlock(); return true;
  },
  // Magma-cube tactic picker at nether y>=MAGMA_TACTIC_Y: corridor cover
  // first, then the pinned-rim hold. Anything else returns false so the
  // normal ledge/melee rules take the tick.
  async _magmaCubeTactic(target, dist, hp, now) {
    const bot = this.bot;
    if (!bot?.entity || bot._phaseMove) return false;
    if (this._cubeBusy) return true; // a corridor move is in flight — ticks overlap (void'd _tick)
    if (now < (this._cubeCoverUntil || 0)) return false; // plug bought cover — normal pathing owns it
    const cell = this._corridorCell(target.position);
    if (cell) {
      this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
      this._cubeBusy = true;
      try {
        await this._takeCorridor(cell, target.position);
      } finally {
        this._cubeBusy = false;
      }
      return true;
    }
    if (!this._edgeNear() || this._anyRetreat(target.position)) return false;
    this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
    await this._magmaEdgeHold(target, dist, hp, now);
    return true;
  },
  // Shared entity-flags bit 0 = on fire. metadata[0] can lag a tick behind
  // the actual ignite — standing inside fire/lava is the fallback read.
  _burning() {
    const bot = this.bot;
    if (!bot?.entity) return false;
    return isEntityOnFire(bot) || isTouchingHot(bot);
  },
  _blazeLosPressure(maxDistance = 16) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return false;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "blaze") continue;
      if (e.position.distanceTo(me) > maxDistance) continue;
      let los = true;
      try {
        los = hasLosTo(bot, e.position);
      } catch {
        /* an unread ray stays defensive */
      }
      if (los) return true;
    }
    return false;
  },
  _fireThreatPos() {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = 18;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "blaze") continue;
      const d = e.position.distanceTo(me);
      if (d < bestD) {
        best = e.position;
        bestD = d;
      }
    }
    if (best) return best;
    return this._pickBestThreat({ maxDistance: 16 })?.position || null;
  },
  _fireExitCell(threatPos = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    const fx = Math.floor(me.x);
    const fy = Math.floor(me.y);
    const fz = Math.floor(me.z);
    const at = (x, y, z) => bot.blockAt?.(new Vec3(x, y, z));
    const cornerOpen = (x, z) => isDryStandableCell(bot, x, fy, z);
    const fires = touchingFireBlocks(bot).map((c) => c.block?.position).filter(Boolean);
    const out = [];
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      for (const dy of [0, -1, 1]) {
        const x = fx + dx;
        const y = fy + dy;
        const z = fz + dz;
        if (dx && dz && (!cornerOpen(fx + dx, fz) || !cornerOpen(fx, fz + dz))) continue;
        if (!isDryStandableCell(bot, x, y, z)) continue;
        if (this._inNether() && !this._retreatSafe(at, x, y, z)) continue;
        const center = { x: x + 0.5, y, z: z + 0.5 };
        let fireGap = Infinity;
        for (const fp of fires) fireGap = Math.min(fireGap, Math.hypot(center.x - (fp.x + 0.5), center.z - (fp.z + 0.5)));
        if (!Number.isFinite(fireGap)) fireGap = 2;
        const away = threatPos ? Math.hypot(center.x - threatPos.x, center.z - threatPos.z) : 0;
        const recenter = dx === 0 && dz === 0 && dy === 0 ? -6 : 0;
        out.push({ x, y, z, score: recenter + (dy === 0 ? 0 : dy === -1 ? 3 : 6) + (dx && dz ? 1.5 : 0) - fireGap - away * 0.15 });
      }
    }
    out.sort((a, b) => a.score - b.score);
    return out[0] || null;
  },
  async _fireExitStep() {
    const threatPos = this._fireThreatPos();
    const cell = this._fireExitCell(threatPos);
    if (!cell) return false;
    await this._startBlock();
    const ok = await controlStepToCell(this.bot, cell, { facePos: threatPos });
    await this._startBlock();
    return ok;
  },
  async _burningCriticalMeleeRecovery(now) {
    const bot = this.bot;
    if (!this._inNether() || !this._burning()) return false;
    const hp = Number(bot?.health ?? 20);
    const food = Number(bot?.food ?? 20);
    if (!(Number.isFinite(hp) && hp <= 15 && Number.isFinite(food) && food <= 18)) return false;
    const foodItem = pickBestFood(bot);
    if (!foodItem) return false;
    const threat = this._closeMeleeThreats(8)[0] || null;
    if (!threat?.e?.position) return false;
    const target = threat.e;
    const dist = this._threatDistance(threat);
    if (!Number.isFinite(dist)) return false;
    const screened = this._meleeScreened(target.position);
    if (dist > 2.6 || screened) {
      if (!this._eatLockActive(now)) await this._tryEat(true, foodItem, { covered: true });
      return true;
    }
    const pinned = !this._anyRetreat(target.position);
    if (this._mobName(target) === "wither_skeleton" && dist <= 2.8 && hp <= 13 && pinned && this._isArmed()) {
      await this._startBlock();
      if (this._burnWitherSwingId !== target.id) {
        const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
        if (now - this._lastHitAt >= chargeMs) {
          const hitsBefore = this._stats.hits;
          await this._meleeHit(target, { plain: true, reblock: true });
          if (this._stats.hits > hitsBefore) this._burnWitherSwingId = target.id;
        }
      }
      this._faceThreat(target.position);
      await this._startBlock();
      return true;
    }
    return false;
  },
  // Burning outranks fighting: a graze ticks ~1hp/s for seconds and every
  // combat branch below moves blind (flee back-step, strafe, chase) —
  // sprinting on through the lava that lit it is how a survivable burn
  // ends the run. Step off the nearest hot block once, then hold in safe
  // air and let the flag drop. Consumes the tick while fire persists.
  async _burnTick(now) {
    const bot = this.bot;
    if (!this._burning()) {
      this._burnHoldUntil = 0;
      this._burnWitherSwingId = null;
      return false;
    }
    if (isTouchingHot(bot)) {
      if (now < (this._fireExitUntil || 0)) return true;
      this._fireExitUntil = now + 1000;
      const escaped = await this._fireExitStep();
      if (!escaped) void this._startBlock();
      return true;
    }
    if (await this._burningCriticalMeleeRecovery(now)) return true;
    if (now < (this._burnHoldUntil || 0)) return true;
    if ((bot._split5BlazeSafetyUntil || 0) > now) {
      if (this._blazeLosPressure()) void this._startBlock();
      return true;
    }
    this._burnHoldUntil = now + 400;
    const blazePressure = this._blazeLosPressure();
    if (!blazePressure) void this._tryEat(false); // fire drains hp — top up if food allows
    let hot = null;
    try {
      hot = bot.findBlock({ matching: (b) => b && hotBlockName(b.name), maxDistance: 3 });
    } catch {
      /* findBlock unsupported */
    }
    if (!hot) {
      // Leftover blaze burn on safe ground is shield time, not eat-in-the-open
      // time: once a wall breaks the blaze ray the pressure read above flips
      // off and the same tick may eat again.
      if (blazePressure) void this._startBlock();
      if (!bot._phaseMove) bot.clearControlStates();
      return true;
    }
    if (!blazePressure && !this._shieldMeleeHold()) this._stopBlock(); // outside blaze pressure a raised shield only slows the retreat
    // a goal that walks the fire line re-ignites every step — phase move
    // or not, it loses this argument
    try {
      bot.pathfinder?.setGoal(null);
    } catch {
      /* ignore */
    }
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const ax = bot.entity.position.x - (hot.position.x + 0.5);
    const az = bot.entity.position.z - (hot.position.z + 0.5);
    const L = Math.hypot(ax, az) || 1;
    // straight back first, then the flanks — each candidate must be a
    // standable column (open cell, floor within 2, nothing hot) or the
    // step is refused: retreating into a second hazard is exactly the
    // failure this branch exists to prevent
    for (const [ux, uz] of [
      [ax / L, az / L],
      [-az / L, ax / L],
      [az / L, -ax / L],
    ]) {
      const dx = Math.abs(ux) > 0.35 ? Math.sign(ux) : 0;
      const dz = Math.abs(uz) > 0.35 ? Math.sign(uz) : 0;
      if (!dx && !dz) continue;
      // nether cells get the full lava-safe veto (3x3 seep check, >2
      // drop ban); elsewhere the old column scan still picks the step
      const ok = this._inNether()
        ? this._retreatSafe(at, p.x + dx, p.y, p.z + dz)
        : columnScan(at, p.x + dx, p.y, p.z + dz, 2) === "drop";
      if (!ok) continue;
      this._sneakGuard();
      bot.entity.yaw = Math.atan2(-dx, -dz);
      bot.setControlState("forward", true);
      setTimeout(() => {
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sneak", false);
        } catch {
          /* ignore */
        }
      }, 350);
      return true;
    }
    bot.clearControlStates(); // ringed by heat — burning still beats a dive
    return true;
  }
  });
}
