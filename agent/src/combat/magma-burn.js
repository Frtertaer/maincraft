// m2r-core-3a: magmaBurn methods installed on CombatReflex.prototype (acyclic leaf).
import { Vec3 } from "vec3";
import { columnScan, hasLosTo, hotBlockName } from "../insurance.js";
import { pickBestFood } from "../actions.js";
import { controlStepToCell, isDryStandableCell, isEntityOnFire, isTouchingHot, touchingFireBlocks } from "../fire-utils.js";
import { goals, NETHER_WALL_ORDER } from "./common.js";

function hasMagmaShield(self) {
  return self.bot.inventory?.slots?.[45]?.name === "shield" || self._hasShieldSpare();
}

async function holdMagmaSword(self) {
  const bot = self.bot;
  if (self._eatLockActive() || self._blazeSwarmPinActive() || !self._preparedMutationValid()) return false;
  const items = bot.inventory?.items?.() || [];
  for (const tier of ["netherite", "diamond", "iron", "stone", "golden", "wooden"]) {
    const name = tier + "_sword";
    if (bot.heldItem?.name === name) return true;
    const sword = items.find(i => i?.name === name);
    if (!sword) continue;
    try { await bot.equip(sword, "hand"); } catch { return false; }
    return bot.heldItem?.name === name && !self._eatLockActive();
  }
  return false;
}

function fullBlock(b) {
  return b?.boundingBox === "block" && (!b.shapes || b.shapes.some(s =>
    s[0] === 0 && s[1] === 0 && s[2] === 0 && s[3] === 1 && s[4] === 1 && s[5] === 1));
}

function hasEnclosedChokeCorridor(bot, targetPos) {
  const me = bot.entity?.position;
  if (!me || !targetPos || !bot.blockAt) return false;
  const dx = targetPos.x - me.x, dz = targetPos.z - me.z;
  // Inspect the actual doorway one cell towards the cube, never a side pocket.
  const x = Math.abs(dx) > Math.abs(dz) ? Math.sign(dx) : 0;
  const z = x ? 0 : Math.sign(dz);
  if ((!x && !z) || Math.abs(dx * z - dz * x) > 0.9) return false;
  const door = me.floored().offset(x, 0, z);
  const at = (side, y) => bot.blockAt(door.offset(side * z, y, -side * x));
  return fullBlock(at(0, -1)) && fullBlock(at(0, 2)) && [0, 1].every(y =>
    /^(air|cave_air|void_air)$/.test(at(0, y)?.name) && fullBlock(at(-1, y)) && fullBlock(at(1, y)));
}

function dryBackoffCell(bot, p) {
  const at = (x, y, z) => bot.blockAt(p.offset(x, y, z));
  const bad = b => /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal)$/.test(b?.name);
  const floor = at(0, -1, 0);
  if (!fullBlock(floor) || bad(floor) || bad(at(0, -2, 0))) return false;
  for (const y of [0, 1]) {
    const b = at(0, y, 0);
    if (b?.boundingBox !== "empty" || bad(b)) return false;
    if (bad(at(1, y, 0)) || bad(at(-1, y, 0)) || bad(at(0, y, 1)) || bad(at(0, y, -1))) return false;
  }
  return true;
}
export function installMagmaBurn(proto) {
  const holdMagmaSword = restoreMagmaSword;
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
  // No safe cell behind us. Sneak on the rim while the normal counter runs.
  async _magmaEdgeHold(target, dist, hp, now) {
    const bot = this.bot;
    this._chaseGoal(null);
    try {
      bot.clearControlStates();
      bot.setControlState("sneak", true);
      clearTimeout(this._magmaSneakOff);
      this._magmaSneakOff = setTimeout(() => {
        try { bot.setControlState("sneak", false); } catch {}
      }, 900);
    } catch {}
    return this._magmaCloseCounter(target, dist, now);
  },
  async _magmaCloseCounter(target, dist, now, prepareOnly = false) { const bot = this.bot;
    await magmaPreCounter(this, target, dist, now, prepareOnly);
    if (!(await prepareMagmaCounter(this, target, dist)) || prepareOnly) return false;
    if (!Number.isFinite(dist) || this._eatLockActive() || !this._preparedMutationValid()) return false;
    this._faceThreat(target.position, "magma_cube");
    const shielded = hasMagmaShield(this);
    if (shielded) await this._startBlock();
    if (!(await holdMagmaSword(this))) return false;

    // A continuous block must warm up once. A missing shield or the cube's
    // vertical velocity must never cost us a charged sword swing.
    const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
    const reach = shielded ? 3.5 : 3.6;
    const canSwing = () => {
      const me = bot.entity.position;
      return this._preparedMutationValid() && !this._eatLockActive() && !this._blazeSwarmPinActive() &&
        target.isValid !== false && !target.dead && Number(target.health ?? target.hp ?? 20) > 0 &&
        target.position.distanceTo(me) <= reach && Math.abs(target.position.y - me.y) <= 2.6 &&
        /_sword$/.test(bot.heldItem?.name) && (!shielded || (bot.health >= 9 && this._shieldReady()));
    };
    if (dist > reach || now - this._lastHitAt < chargeMs || !canSwing()) return false;
    try {
      await bot.lookAt(target.position.offset(0, Math.max(0.3, (target.height || 0.5) * 0.5), 0), true);
      if (!canSwing() || Date.now() - this._lastHitAt < chargeMs) return false;
      if (this._blocking) this._stopBlock();
      await bot.attack(target);
      this._lastHitAt = Date.now();
      this._stats.hits += 1;
      return true;
    } catch {
      return false;
    } finally {
      if (shielded && !this._eatLockActive()) await this._startBlock();
    }
  },
  _nearbyMagmaCount() { return nearbyMagmaCount(this); },
  _magmaBackoffCell(target, minDistance = null) {
    if (minDistance == null) return chooseMagmaRetreat(this, target);

    // Explicit longer retreats still check every crossed cell and diagonal corner.
    const dryBackoffCell = safeCombatCell;
    const bot = this.bot, me = bot?.entity?.position, tp = target?.position;
    if (!me || !tp || !bot.blockAt) return null;
    const p = me.floored();
    const distance = q => Math.hypot(q.x + 0.5 - tp.x, q.z + 0.5 - tp.z);
    let best = null, single = null;
    for (const [dx, dz] of this._retreatDirs(tp)) {
      let prev = p;
      for (let step = 1; step <= 6; step++) {
        const q = prev.offset(dx, 0, dz);
        // Reject the whole ray at the first gap, including both corners of a diagonal.
        if (!dryBackoffCell(bot, q) || (dx && dz &&
          (!dryBackoffCell(bot, prev.offset(dx, 0, 0)) || !dryBackoffCell(bot, prev.offset(0, 0, dz))))) break;
        if (distance(q) <= distance(prev)) break;
        if (step === 1 && (!single || distance(q) > distance(single))) single = q;
        if (distance(q) >= minDistance) {
          if (!best || distance(q) < distance(best)) best = q;
          break;
        }
        prev = q;
      }
    }
    return best || single;
  },
  _magmaCubeBackOff: guardMagmaRetreat(function (target) {
    const bot = this.bot;
    if (bot._phaseMove || this._eatLockActive() || !this._preparedMutationValid()) return false;
    const cell = this._magmaBackoffCell(target);
    if (!cell) return false;
    this._faceThreat(target.position, "magma_cube");
    this._chaseGoal(new goals.GoalNear(cell.x, cell.y, cell.z, 0));
    this._engagedUntil = Math.max(this._engagedUntil, Date.now() + 1200);
    return true;
  }),
  async _magmaCubeTactic(target, dist, hp, now) {
    const bot = this.bot;
    if (!bot?.entity || !target?.position || this._eatLockActive()) return true;
    const dy = Math.abs(target.position.y - bot.entity.position.y);
    if (dist > 6 || dy > 3.5 || target.isValid === false || target.dead) return true;
    if (dist > 3.6 && bot._phaseMove) return true;
    if (dist > 3.15 && !this._botHasLos(target.position)) return true;

    const pinned = !bot._phaseMove && this._edgeNear() && !this._magmaBackoffCell(target);
    const hit = pinned ? await this._magmaEdgeHold(target, dist, hp, now) : await this._magmaCloseCounter(target, dist, now);
    if (bot._phaseMove || this._eatLockActive() || !this._preparedMutationValid()) return true;
    const d = target.position.distanceTo(bot.entity.position);
    if (!hit && !hasMagmaShield(this) && hp <= 12) {
      // Only spend a cooldown on a barrier in a real one-wide, two-high doorway.
      if (d >= 2.2 && now - (this._wallAt || 0) >= 1500 && hasEnclosedChokeCorridor(bot, target.position)) {
        const items = bot.inventory.items();
        const barrier = NETHER_WALL_ORDER.map(name => items.find(i => i.name === name)).find(Boolean);
        if (barrier) {
          this._wallAt = now;
          await this._threatWall(target.position, barrier).catch(() => 0);
          await holdMagmaSword(this);
        }
      }
      if ((hp <= 7 || target.position.distanceTo(bot.entity.position) >= 2.6) &&
          bot.food < 20 && now - this._lastEatAt >= 2500 && now >= (this._eatAbortUntil || 0)) {
        await this._tryEat(true, null, { covered: true });
        await holdMagmaSword(this);
      }
    }
    if (!pinned && d < 5.5) this._magmaCubeBackOff(target);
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
    if (!blazePressure && !this._shieldMeleeHold() && !burnClearShieldHold(this, now)) this._stopBlock("burn-clear"); // outside blaze pressure a raised shield only slows the retreat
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

function burnClearShieldHold(self, now) {
  const bot = self.bot, me = bot?.entity?.position;
  if (!me || !bot?.entities) return false;
  const upAt = Math.max(Number(self._shieldUpAt || 0), Number(self._blockSince || 0));
  const warming = self._blocking === true && (upAt <= 0 || now - upAt < 350);
  const hurt = bot._lastMobHurt, hurtAt = Number(hurt?.at || 0), fresh = hurtAt > 0 && now - hurtAt <= 5000;
  const zpHurt = fresh && String(hurt?.name || "").toLowerCase().replace(/^minecraft:/, "") === "zombified_piglin";
  const names = new Set(["magma_cube", "wither_skeleton", "piglin_brute", "hoglin", "zoglin", "skeleton", "blaze"]);
  for (const e of Object.values(bot.entities)) {
    if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true) continue;
    if (Number.isFinite(Number(e.health ?? e.hp)) && Number(e.health ?? e.hp) <= 0) continue;
    const name = self._mobName(e), d = e.position.distanceTo(me);
    if (!Number.isFinite(d)) continue;
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    let threat = false;
    if (name === "zombified_piglin") {
      const byId = fresh && e.id != null && hurt.id === e.id, byName = zpHurt && (hurt.id == null || hurt.id === e.id);
      const target = e.target === bot.entity || (e.target?.id != null && e.target.id === bot.entity?.id) || e.attackTarget === bot.entity || e.targetEntity === bot.entity;
      const v = e.velocity, speed = v ? Math.hypot(Number(v.x || 0), Number(v.z || 0)) : 0;
      const dx = me.x - e.position.x, dz = me.z - e.position.z, hd = Math.hypot(dx, dz);
      const chase = speed >= 0.12 && hd > 0.1 && (dx * Number(v.x || 0) + dz * Number(v.z || 0)) / (hd * speed) >= 0.5;
      const extra = e.angry === true || e.isAngry === true || e.hostile === true || (self._lockedId === e.id && (self._engagedUntil || 0) > now && self._stats?.lastTarget === "zombified_piglin") || ((bot._combatInterruptUntil || 0) > now && bot._combatInterruptTarget === "zombified_piglin");
      threat = byId || byName || target || chase || extra;
    } else if (names.has(name) || (name === "piglin" && self._isHostile?.(e)) || self._isHostile?.(e) === true) threat = true;
    if (!threat) continue;
    if (d <= 6.5 && dy <= 3.5) return true;
    if (warming && d <= 8.0 && dy <= 4.0) return true;
  }
  return false;
}

function nearbyMagmaCount(self) { const me = self.bot?.entity?.position; if (!me) return 0; return Object.values(self.bot.entities || {}).filter(e => e?.position && e !== self.bot.entity && e.isValid !== false && !e.dead && self._mobName(e) === "magma_cube" && e.position.distanceTo(me) <= 8).length; }

function isSword(item) { return /_sword$/.test(item?.name); }

async function prepareMagmaCounter(self, target, dist) {
  const me = self.bot.entity?.position;
  if (!me || !target?.position || self._mobName(target) !== "magma_cube" || !self._inNether() || target.isValid === false || target.dead || !Number.isFinite(dist) || self._eatLockActive() || !self._preparedMutationValid()) return false;
  const dy = target.position.y - me.y;
  if (dist > 6.5 || Math.abs(dy) > 3.5) return false;
  if (self._blocking && (isSword(self.bot.heldItem) || dist <= 5.5 ||
      target.position.distanceTo(me) <= 5.5 || dy > 0.55 || target.velocity?.y > 0.12)) return true;
  await holdMagmaSword(self);
  return true;
}

function restoreMagmaSword(self) { if (self._eatLockActive() || !self._preparedMutationValid()) return false; if (self._blocking || isSword(self.bot.heldItem)) return isSword(self.bot.heldItem); return holdMagmaSword(self); }

function isMagmaOverheadThreat(bot, target) { const me = bot?.entity?.position, tp = target?.position; if (!me || !tp) return false; const dy = tp.y - me.y, horizontal = Math.hypot(tp.x - me.x, tp.z - me.z); return (horizontal <= 3.2 && (dy > 0.55 || target.velocity?.y > 0.12)) || (horizontal <= 1.4 && dy >= 0.25); }

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function hasCliffDropRisk(bot, cx, cy, cz) {
  for (const [dx, dz] of SIDES) { let gap = 0; for (let depth = 1; depth <= 8; depth++) { const block = bot.blockAt(new Vec3(cx + dx, cy - depth, cz + dz)); if (!block || /^(flowing_)?lava$/.test(block.name)) return true; gap = fullBlock(block) ? 0 : gap + 1; if (gap >= 3) return true; } }
  return false;
}

// Return the number of supporting neighbours, or zero for an unsafe cell.
function safeCombatCell(bot, p) {
  if (!dryBackoffCell(bot, p)) return 0;
  let solid = 0;
  for (const [dx, dz] of SIDES) {
    const floor = bot.blockAt(p.offset(dx, -1, dz));
    if (fullBlock(floor) && !hotBlockName(floor.name)) solid++;
  }
  return solid > 1 ? solid : 0;
}

function chooseMagmaRetreat(self, target) {
  const bot = self.bot;
  const jump = isMagmaOverheadThreat(bot, target);
  const pierce = Date.now() - Number(self._lastShieldPierceAt || 0) <= 4000;
  const step = pickSafeCombatStep(bot, target, jump, { pierce, lowHp: Number(bot.health) <= 12 });
  if (!step || jump || needsMagmaFoodSpace(bot, target)) return step;
  // Open ground still permits breaking contact in one goal. Keep the short
  // step if the longer route would take us onto a more exposed shelf.
  const far = self._magmaBackoffCell(target, 5.5);
  if (!far || far.offset(0.5, 0, 0.5).distanceTo(target.position) < 5.5 ||
      safeCombatCell(bot, far) < safeCombatCell(bot, step)) return step;
  if (hasCliffDropRisk(bot, far.x, far.y, far.z) && !hasCliffDropRisk(bot, step.x, step.y, step.z)) return step;
  return far;
}

function needsMagmaFoodSpace(bot, target) {
  return bot.health > 7 && bot.health <= 12 && target.position.distanceTo(bot.entity.position) < 2.6;
}

// A rejected route can also mean a narrow spur that the generic edge check
// missed. Cancel stale movement and sneak without attempting a second swing.
function guardMagmaRetreat(move) {
  return function (target) {
    if (move.call(this, target)) return true;
    if (target?.position && !this.bot._phaseMove && !this._eatLockActive() && this._preparedMutationValid()) {
      void this._magmaEdgeHold();
    }
    return false;
  };
}

function pickSafeCombatStep(bot, target, preferLateral, opts = {}) {
  const me = bot?.entity?.position, tp = target?.position;
  if (!me || !tp || !bot.blockAt) return null;
  const p = me.floored(), tx = tp.x - me.x, tz = tp.z - me.z;
  const horizontal = Math.hypot(tx, tz);
  const needSpace = needsMagmaFoodSpace(bot, target);
  const alert = opts.pierce === true || opts.lowHp === true;
  const cells = new Map();
  const support = (x, z) => {
    const key = x * 5 + z;
    if (!cells.has(key)) cells.set(key, safeCombatCell(bot, p.offset(x, 0, z)));
    return cells.get(key);
  };
  let best = null, bestScore = -Infinity;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      const dot = dx * tx + dz * tz;
      if ((!dx && !dz) || dot > 0) continue;
      const solid = support(dx, dz);
      if (!solid) continue;
      // Check the whole swept rectangle, including both ways around corners.
      let clear = true;
      for (let x = 0; x <= Math.abs(dx) && clear; x++) {
        for (let z = 0; z <= Math.abs(dz); z++) {
          if ((x || z) && !support(x * Math.sign(dx), z * Math.sign(dz))) {
            clear = false;
            break;
          }
        }
      }
      if (!clear) continue;
      const q = p.offset(dx, 0, dz);
      const distance = Math.hypot(q.x + 0.5 - tp.x, q.z + 0.5 - tp.z);
      if (distance <= horizontal) continue;
      const rim = hasCliffDropRisk(bot, q.x, q.y, q.z);
      const lateral = preferLateral && horizontal ? 1 + dot / (horizontal * Math.hypot(dx, dz)) : 0;
      const shortOfFoodRange = needSpace && Math.hypot(distance, tp.y - me.y) < 2.6;
      const cover = cellCover(bot, q);
      const coverBonus = alert ? cover.walls * 1.2 + cover.roof * 6 : cover.walls * 0.3 + cover.roof * 1.5;
      const dropPenalty = cover.drops * (alert ? 1.4 : 0.9);
      const farBonus = alert && Math.hypot(distance, tp.y - me.y) >= 3 ? 4 : 0;
      const score = (alert ? 1.7 : 1) * distance + 2 * solid + 3 * lateral + coverBonus + farBonus -
        (rim ? 16 : 0) - dropPenalty - (shortOfFoodRange ? (alert ? 9 : 4) : 0);
      if (score > bestScore) {
        best = q;
        bestScore = score;
      }
    }
  }
  return best;
}

function magmaMeleeInfo(self, radius = 8) {
  const bot = self.bot, me = bot?.entity?.position;
  if (!me) return null;
  let nearest = Infinity, other = false;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true) continue;
    if (Number(e.health ?? e.hp ?? 20) <= 0) continue;
    const name = self._mobName(e), d = e.position.distanceTo(me);
    if (!Number.isFinite(d) || d > radius) continue;
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    if (name === "magma_cube") { if (dy <= 3.5 && d < nearest) nearest = d; continue; }
    if (name === "zombified_piglin" || dy > 4) continue;
    if (name === "piglin" && !self._isHostile(e)) continue;
    if (name === "phantom" || name === "blaze" || name === "creeper") { other = true; continue; }
    if (!(self._isHostile(e) || e.kind === "Hostile mobs")) continue;
    other = true;
  }
  if (!Number.isFinite(nearest)) return null;
  return { nearest, only: !other, food: Number(bot.food ?? 20), hasFood: !!pickBestFood(bot) };
}

function hasSolidCeiling(bot) {
  const me = bot?.entity?.position;
  if (!me || !bot.blockAt) return false;
  const b = bot.blockAt(new Vec3(Math.floor(me.x), Math.floor(me.y) + 2, Math.floor(me.z)));
  return !!b && fullBlock(b) && !hotBlockName(b.name);
}

function cellCover(bot, p) {
  const at = (dx, dy, dz) => bot.blockAt(new Vec3(Math.floor(p.x) + dx, Math.floor(p.y) + dy, Math.floor(p.z) + dz));
  let walls = 0;
  for (const [dx, dz] of SIDES) for (const dy of [0, 1]) {
    const b = at(dx, dy, dz);
    if (fullBlock(b) && !hotBlockName(b.name)) walls++;
  }
  const roofB = at(0, 2, 0);
  const roof = fullBlock(roofB) && !hotBlockName(roofB.name) ? 1 : 0;
  let drops = 0;
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const d = Math.hypot(dx, dz);
    if (d < 0.5 || d > 3.01) continue;
    const f1 = at(dx, -1, dz), f2 = at(dx, -2, dz);
    if (!f1 || !fullBlock(f1) || hotBlockName(f1.name) || !f2 || hotBlockName(f2.name)) drops++;
  }
  return { walls, roof, drops };
}

async function magmaPreCounter(self, target, dist, now, prepareOnly) {
  const bot = self.bot, me = bot?.entity?.position;
  if (!me || !target?.position || !self._inNether?.() || self._mobName(target) !== "magma_cube") return;
  const hp = Number(bot.health ?? 20), d = target.position.distanceTo(me);
  const shieldUpAt = Math.max(Number(self._shieldUpAt || 0), Number(self._blockSince || 0));
  const upAgeMs = self._blocking && shieldUpAt > 0 ? now - shieldUpAt : 0;
  const hurtAt = Math.max(Number(self._lastHurtAt || 0), Number(bot._lastHurtAt || 0), Number(bot._lastMobHurt?.at || 0));
  if (upAgeMs >= 400 && hurtAt > 0 && now - hurtAt <= 800 && d <= 4.5) self._lastShieldPierceAt = now;
  if (hp <= 12 && d <= 4.5 && !hasSolidCeiling(bot)) self._lastShieldPierceAt = now;
  if (prepareOnly || self._eatLockActive(now)) return;
  const pack = magmaMeleeInfo(self, 8), food = Number(bot.food ?? 20), shieldUp = bot.inventory?.slots?.[45]?.name === "shield";
  const win = shieldUp ? (hp <= 13 || (hp <= 15 && food <= 17)) : hp <= 12;
  if (!pack?.only || food >= 20 || !win) return;
  if (hp <= 8 && d < 2.6) {
    const step = pickSafeCombatStep(bot, target, isMagmaOverheadThreat(bot, target), { pierce: true, lowHp: true });
    if (step) self._chaseGoal(new goals.GoalNear(step.x, step.y, step.z, 0));
  }
  await self._tryEat(true);
}
