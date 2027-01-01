/**
 * Local combat reflex — ~50ms loop, no LLM.
 * PvE focus: kite creepers, shield vs projectiles, equip weapon, crit/sprint-hit, eat, multi-threat priority.
 */
import { isHostileMobName } from "./world.js";
import { hasLosTo } from "./insurance.js";
import { dropLosWall } from "./actions.js";
import { bossCombatTick, isBossMobName } from "./boss-combat.js";
import { activateShieldOnce, deactivateShieldUse } from "./fire-utils.js";
import { goals, applyChaseMovements, DEFAULTS, OVERMATCHED, RANGED, EXPLODER, SWEEP_MIN_HP, TRIDENT_REACT_RANGE, TRIDENT_HOLD_RANGE, EDGE_HOLD_REACH, EDGE_HOLD_MOBS, MAGMA_TACTIC_Y, NETHER_MELEE_THREATS, NETHER_SHIELD_MELEE, AGGRO_PIGLIN_CONTACT_D } from "./combat/common.js";
import { installShieldEat, visibleHostileWithin } from "./combat/shield-eat.js";
import { installThreats } from "./combat/threats.js";
import { installMovement } from "./combat/movement.js";
import { installMagmaBurn } from "./combat/magma-burn.js";
import { installMelee } from "./combat/melee.js"; import { isMagmaThreatActive, isMagmaStandoffIgnored, noteMagmaHurt, withActiveMagma } from "./planner/magma-standoff.js";

class CombatReflex {
  constructor({ bot, cfg = {}, log = console.log }) {
    this.bot = bot;
    try {
      bot._combatReflexInstance = this;
    } catch {}
    this.log = log;
    this.cfg = { ...DEFAULTS, ...(cfg.combat || {}) };
    this.running = false;
    this._timer = null;
    this._lastHitAt = 0;
    this._lastEquipAt = 0;
    this._lastEatAt = 0;
    this._engagedUntil = 0;
    this._lockedId = null;
    this._blocking = false;
    this._strafeDir = 1;
    this._strafeFlipAt = 0;
    this._edgeAt = 0;
    this._edge = false;
    this._wallAt = 0;
    this._fireExitUntil = 0;
    this._coverMoveUntil = 0;
    this._coverSteps = 0;
    this._phantomHoldSince = 0;
    this._phantomTrack = new Map();
    this._phantomContactAt = 0;
    this._lastShieldOffhandAt = 0;
    this._meleeRecoverUntilHp = 0;
    this._frontStepUntil = 0;
    this._blockSince = 0;
    this._cubeBusy = false;
    this._cubeCoverUntil = 0;
    this._magmaSneakOff = null; this._lastShieldPierceAt = 0;
    this._aggroPiglins = new Map();
    this._piglinSwingAt = new Map();
    this._stats = {
      ticks: 0,
      hits: 0,
      engages: 0,
      flees: 0,
      kites: 0,
      blocks: 0,
      eats: 0,
      kills: 0,
      sweeps: 0,
      lastTickMs: 0,
      maxTickMs: 0,
      sumTickMs: 0,
      lastTarget: null,
    };
    this.mode = this.cfg.mode || "auto";
    this._onEntityGone = null;
    this._onHurt = null;
    this._onEntitySwingArm = null;
    this._lastHurtAt = 0;
    this._tickInFlight = false;
    this._hitInFlight = false;
    this._creeperRetreatUntil = 0;
    this._creeperStrikes = 0;
    this._lastYawOwner = "none";
    this._lastYawDeltaDeg = 0;
    this._shieldUpAt = 0;
    this._shieldDropReason = "none";
    this._shieldQbs = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
    this._lastShieldRaiseAt = 0;
    this._lastShieldStopAt = 0;
    this._rangedDrowned = new Map();
    this._lastRangedAbortAt = 0;
    this._witherNoProgress = null;
    this._lastCombatHurtLogAt = 0;
    this._lastLoggedHurtAt = 0; this._lastStopBlockCaller = "unknown";
    this._bossState = { allowStickTp: false };
    this._installShieldInterruptObservers();
  }

  getBossState() {
    return { ...this._bossState };
  }

  // True while the reflex owns movement fighting a normal mob — long-running
  // phase actions (staircases, collects) should yield instead of fighting the
  // reflex for the pathfinder. Boss mobs are excluded: boss phases drive the
  // fight themselves.
  shouldYield() {
    if (this.mode === "off" || !this.cfg.enabled) return false;
    const t = this._lockedId != null ? this.bot.entities[this._lockedId] : null;
    if (t && t.isValid !== false) return !isBossMobName(this._mobName(t));
    // Recently-engaged window: the reflex may be re-acquiring the same mob
    // between ticks — keep yielding so phase actions don't win the race.
    if (Date.now() < this._engagedUntil) return !isBossMobName(this._stats.lastTarget);
    return false;
  }

  // Approach-chase goal — skipped while a phase action owns the pathfinder
  // (_phaseMove), so reflex chasing can't stomp staircases/collects. Melee
  // hits, creeper kiting and low-hp flees still run: they don't chase.
  _restoreChaseMovements() {
    const pf = this.bot?.pathfinder, base = pf?._m2s1cBaseMovements; if (!base) return false;
    applyChaseMovements(pf, base); pf._m2s1cBaseMovements = null; pf._m2s1cCombatMovements = null; return true;
  }

  _chaseGoal(goal) {
    if (!this._preparedMutationValid()) return;
    const bot = this.bot, pf = bot.pathfinder;
    if (!goal) { this._restoreChaseMovements(); this._chaseAt = 0; if (!bot._phaseMove) try { pf.setGoal(null, true); } catch { /* pathfinder not ready */ } return; }
    if (bot._phaseMove) { this._restoreChaseMovements(); return; }
    this._chaseAt = Date.now();
    if (pf && typeof pf.setGoal === "function" && !pf._m2s1cGoalHook) {
      const setGoal = pf.setGoal.bind(pf);
      pf.setGoal = (g, d) => { if (g == null) this._restoreChaseMovements(); return setGoal(g, d); };
      pf._m2s1cGoalHook = true;
    }
    const mv = pf?.movements;
    if (mv && !pf._m2s1cBaseMovements && typeof mv === "object") try { const clone = Object.assign(Object.create(Object.getPrototypeOf(mv) || Object.prototype), mv); clone.canDig = false; pf._m2s1cBaseMovements = mv; pf._m2s1cCombatMovements = clone; applyChaseMovements(pf, clone); } catch {}
    try { pf.setGoal(goal, true); } catch { /* pathfinder not ready */ }
  }

  getStats() {
    const n = Math.max(1, this._stats.ticks);
    return {
      ...this._stats,
      avgTickMs: Number((this._stats.sumTickMs / n).toFixed(2)),
      intervalMs: this.cfg.intervalMs,
      mode: this.mode,
      enabled: this.cfg.enabled,
      blocking: this._blocking,
      lockedId: this._lockedId,
      boss: this._bossState,
    };
  }

  setMode(mode) {
    const allowed = ["auto", "hold", "off"];
    if (!allowed.includes(mode)) throw new Error(`combat mode must be ${allowed.join("|")}`);
    this.mode = mode;
    if (mode === "off") {
      this._lockedId = null;
      this._engagedUntil = 0;
      this._stopBlock("off");
      this._clearMotion();
    }
  }

  setOwnershipControl(control) {
    this._ownershipControl = control || null;
    return this;
  }

  _clearPreparedFight() {
    this._fightOwnerToken = null;
    this._fightOwnerControl = null;
    this._fightTargetId = null;
  }

  fightOwner() {
    return this._fightOwnerToken || null;
  }

  assertFightOwner(token = this._fightOwnerToken) {
    if (!token || token !== this._fightOwnerToken) throw new Error("no prepared fight owner");
    const control = this._fightOwnerControl || this._ownershipControl;
    if (!control) throw new Error("prepared fight has no ownership control");
    return control.assertOwner(token);
  }

  validateFightOwner() {
    try {
      this.assertFightOwner();
      return true;
    } catch {
      return false;
    }
  }

  _preparedMutationValid() {
    if (!this._fightOwnerToken) return true;
    if (this.validateFightOwner()) return true;
    // Ownership lapses are terminal for the prepared engagement: clear the
    // fight lane instead of continuing it as an unowned kill-aura target.
    const targetId = this._fightTargetId;
    this._clearPreparedFight();
    if (targetId != null && this._lockedId === targetId) {
      this._lockedId = null;
      this._engagedUntil = 0;
    }
    return false;
  }

  releaseFight(token = null) {
    if (!this._fightOwnerToken) return false;
    if (token && token !== this._fightOwnerToken) return false;
    const targetId = this._fightTargetId;
    this._clearPreparedFight();
    if (targetId != null && this._lockedId === targetId) {
      this._lockedId = null;
      this._engagedUntil = 0;
    }
    return true;
  }

  engage(options = {}) {
    const target = options.entity || this._pickBestThreat(options);
    if (!target) return false;
    const ownerToken = options.ownerToken || options.owner || null;
    const ownerControl = options.control || this._ownershipControl || null;
    const prepared = ownerToken != null || options.prepared === true;
    if (prepared) {
      if (!ownerToken || !ownerControl || !ownerControl.isOwner(ownerToken)) {
        if (ownerToken && ownerToken === this._fightOwnerToken) this._clearPreparedFight();
        return false;
      }
      this._fightOwnerToken = ownerToken;
      this._fightOwnerControl = ownerControl;
      this._fightTargetId = target.id ?? null;
    } else if (this._fightTargetId != null && target.id !== this._fightTargetId) {
      this._clearPreparedFight();
    }
    this._lockedId = target.id;
    this._engagedUntil = Date.now() + (options.holdMs ?? this.cfg.holdMsAfterHit);
    this._stats.engages += 1;
    this._stats.lastTarget = this._mobName(target);
    return true;
  }

  start() {
    if (this.running || !this.cfg.enabled) return;
    this.running = true;

    this._onHurt = (entity) => {
      if (!this.running || this.mode === "off") return;
      if (entity && entity !== this.bot.entity) {
        try {
          const name = this._mobName(entity);
          if (entity.id != null && entity.id === this._lockedId) {
            this.bot._combatReflexTargetHurtAt = Date.now();
            this.bot._combatReflexTargetHurt = { id: entity.id, name };
          }
        } catch {}
      }
      if (entity === this.bot.entity) {
        this._lastHurtAt = Date.now(); noteMagmaHurt(this.bot, this._lastHurtAt);
        // entityHurt does not name the attacker. A hurt tick with an enderman
        // already in reach is the only attribution available, and it must
        // outlive the generic 5s window: an enderman on a 4s cadence that
        // teleports between swings otherwise reads as "peaceful" mid-fight
        // (iter179 slot_1: killed while the scan still yielded to it).
        try {
          const me = this.bot?.entity?.position;
          if (me) {
            let hurtBy = null;
            let hurtD = 6;
            for (const e of Object.values(this.bot.entities || {})) {
              if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
              if (this._mobName(e) !== "enderman") continue;
              const d = e.position.distanceTo(me);
              if (Number.isFinite(d) && d <= hurtD) {
                hurtBy = e;
                hurtD = d;
              }
            }
            if (hurtBy) this.bot._lastMobHurt = { id: hurtBy.id, name: "enderman", at: this._lastHurtAt };
            let pigHurt = null;
            let pigD = AGGRO_PIGLIN_CONTACT_D;
            for (const e of Object.values(this.bot.entities || {})) {
              if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
              if (this._mobName(e) !== "piglin") continue;
              const d = e.position.distanceTo(me);
              const dy = Math.abs(Number(e.position.y) - Number(me.y));
              if (!Number.isFinite(d) || d > pigD || dy > 2.4) continue;
              pigHurt = e;
              pigD = d;
            }
            if (pigHurt) this._noteAggroPiglin(pigHurt, this._lastHurtAt, "hurt");
          }
        } catch { /* diagnostics only */ }
        try {
          this.bot._lastHurtAt = this._lastHurtAt;
          const trail = Array.isArray(this.bot._hurtTrail) ? this.bot._hurtTrail : [];
          trail.push(this._lastHurtAt);
          while (trail.length && this._lastHurtAt - trail[0] > 7000) trail.shift();
          while (trail.length > 16) trail.shift();
          this.bot._hurtTrail = trail;
        } catch { /* diagnostics only */ }
        this._logCombatHurt(this._lastHurtAt);
        // A drowned hit from outside melee reach is a trident throw (or a
        // pod of them). Mark the throwers, take the yaw and lock the shield
        // up before engage() runs; the next ticks keep them covered.
        const rangedDrowned = this._noteRangedDrownedHurt(this._lastHurtAt);
        if (rangedDrowned) {
          this._lockedId = rangedDrowned.id;
          this._engagedUntil = Math.max(this._engagedUntil, Date.now() + 3000);
          this._stats.lastTarget = "drowned";
          this._faceThreat(rangedDrowned.position, "drowned");
          void this._startBlock();
          this._interruptPhaseForTrident("ranged-hurt");
        }
        // fire ticks hurt every second — engaging on them turns a burn
        // into a blind chase across the lava that lit it
        if (!this._burning()) this.engage({ holdMs: this.cfg.holdMsAfterHit * 2 });
        const closeMelee = this._closeMeleeThreats(8), magmaOnly = !closeMelee.length && this._inNether() && !!this._hostileContactWithin(8, "magma_cube"); if ((!closeMelee.length || magmaOnly) && !this._closeVisibleBlaze(3.4)) void this._tryEat(true);
      }
    };
    this.bot.on("entityHurt", this._onHurt);

    this._onEntitySwingArm = (entity) => {
      if (!this.running || this.mode === "off") return;
      this._notePiglinSwingArm(entity);
    };
    this.bot.on("entitySwingArm", this._onEntitySwingArm);

    this._onEntityGone = (entity) => {
      try {
        if (entity?.id != null) this._aggroPiglins?.delete?.(entity.id);
      } catch {}
      if (!entity || entity.id !== this._lockedId) return;
      if (this._isHostile(entity)) {
        this._stats.kills += 1;
        this.log(`[combat] kill? target gone id=${entity.id} name=${this._mobName(entity)}`);
      }
      this._lockedId = null;
    };
    this.bot.on("entityGone", this._onEntityGone);

    const tick = () => {
      if (!this.running) return;
      const t0 = performance.now();
      try {
        void this._tick();
      } catch (err) {
        this.log(`[combat] tick error: ${err?.message || err}`);
      }
      const dt = performance.now() - t0;
      this._stats.ticks += 1;
      this._stats.lastTickMs = Number(dt.toFixed(2));
      this._stats.sumTickMs += dt;
      if (dt > this._stats.maxTickMs) this._stats.maxTickMs = Number(dt.toFixed(2));
      this._timer = setTimeout(tick, this.cfg.intervalMs);
    };
    tick();
  }

  stop() {
    this.running = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    if (this._packEscapeTimer) clearTimeout(this._packEscapeTimer); this._packEscapeTimer = null;
    if (this._onHurt) this.bot.removeListener("entityHurt", this._onHurt);
    if (this._onEntitySwingArm) this.bot.removeListener("entitySwingArm", this._onEntitySwingArm);
    if (this._onEntityGone) this.bot.removeListener("entityGone", this._onEntityGone);
    this._stopBlock("cleanup");
    this._clearMotion();
    try {
      if (!this.bot._phaseMove) this.bot.pathfinder?.setGoal(null);
    } catch {
      /* ignore */
    }
  }

  _logCombatHurt(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    const hurtAt = Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0));
    if (!me || !(hurtAt > 0) || Number(this._lastLoggedHurtAt || 0) === hurtAt) return false;
    if (now - Number(this._lastCombatHurtLogAt || 0) < 800) return false;
    let threat = null;
    let threatD = Infinity;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      const hostile = this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze";
      if (!hostile) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > 10 || d >= threatD) continue;
      threat = { e, name, d };
      threatD = d;
    }
    if (!threat) return false;
    this._lastCombatHurtLogAt = now;
    this._lastLoggedHurtAt = hurtAt;
    this._shieldDropState(now);
    const num = (v, digits = 1) => Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : "?";
    const hp = Number(bot?.health);
    const shield = bot?._shieldUseActive === true ? 1 : 0;
    const offhand = bot?.inventory?.slots?.[45]?.name === "shield" ? 1 : 0;
    const using = bot?.usingHeldItem === true ? 1 : 0;
    const blk = this._blocking === true ? 1 : 0;
    const upAgeMs = Number.isFinite(Number(this._shieldUpAt)) && Number(this._shieldUpAt) > 0 ? Math.max(0, now - Number(this._shieldUpAt)) : 0;
    const yawDeltaDeg = Number.isFinite(Number(this._lastYawDeltaDeg)) ? Number(this._lastYawDeltaDeg).toFixed(1) : "0.0";
    const owner = String(this._lastYawOwner || "none").replace(/[^a-z0-9_:-]/gi, "_").slice(0, 32);
    const dropReason = String(this._shieldDropReason || "none").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32); const stopCaller = String(this._lastStopBlockCaller || "unknown").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32);
    const rawSlotRec = bot?._combatReflexShieldInterrupts?.slot || null;
    const qbsNow = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
    const slotAt = Number(rawSlotRec?.at || 0);
    const slotFresh = Number.isFinite(slotAt) && slotAt > 0 && slotAt <= now + 100 && now - slotAt <= 2500;
    const slotMatches = !!rawSlotRec && (
      (qbsNow != null && Number(rawSlotRec.nextSlot) === qbsNow) ||
      (Number.isFinite(Number(this._shieldQbs)) && Number(rawSlotRec.prevSlot) === Number(this._shieldQbs))
    );
    const slotRec = dropReason === "slotChange" && slotFresh && slotMatches ? rawSlotRec : null;
    const slotDiag = dropReason === "slotChange" && slotRec
      ? ` prevSlot=${slotRec?.prevSlot ?? "?"} nextSlot=${slotRec?.nextSlot ?? (qbsNow ?? "?")} item=${String(slotRec?.itemName || bot?.heldItem?.name || "?").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32)} caller=${String(slotRec?.caller || "unknown").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32)}`
      : "";
    this.log(`[combat-hurt] hp=${num(hp, 1)} threat=${threat.name}@${num(threat.d, 1)}m shield=${shield} offhand=${offhand} using=${using} blk=${blk} upAgeMs=${Math.round(upAgeMs)} dropReason=${dropReason} stopCaller=${stopCaller}${slotDiag} yawOwner=${owner} yawDeltaDeg=${yawDeltaDeg}`);
    return true;
  }

  _pickBestThreat(options = {}) {
    const bot = this.bot;
    if (!bot?.entity) return null;
    const now = Date.now();
    // m2b26 P0-1: a close ground melee keeps target priority over a phantom.
    const groundMelee = this._groundMeleeContact(3.5);
    // Bosses: look farther
    let maxD = options.maxDistance ?? this.cfg.engageDistance;
    const anyBoss = Object.values(bot.entities || {}).some(
      (e) => e && e !== bot.entity && isBossMobName(this._mobName(e))
    );
    if (anyBoss) maxD = Math.max(maxD, 80);
    // A trident-drowned is a ranged threat even while _isHostile refuses it
    // for standing in water (the water check exists to stop chases, not to
    // make the pod invisible).
    const hostiles = Object.values(bot.entities || {}).filter(
      (e) => e && e.position && e !== bot.entity
        && (this._isHostile(e) || isBossMobName(this._mobName(e)) || this._rangedDrownedEntity(e, now))
        && (this._mobName(e) !== "phantom" || (this._phantomDiveWindow(e) && (!groundMelee || e.position.distanceTo(bot.entity.position) < groundMelee.d - 0.05)))
    );
    // Nether ledge rule: on a rim, magma cubes and zombified piglins past
    // melee reach are never picked — the chase walks the edge. _tick holds
    // the same line for a lock taken before the footing went bad.
    const edgeHold = this._inNether() && this._edgeNear();
    let best = null;
    let bestScore = -Infinity;
    for (const e of hostiles) {
      if (options.name && this._mobName(e) !== String(options.name).toLowerCase()) continue;
      const d = e.position.distanceTo(bot.entity.position);
      const banUntil = bot._attackBan?.get(e.id) || 0;
      if (banUntil > now) {
        if (!this._attackBanContactWanted(e, d, now)) continue;
        this._clearAttackBanForContact(e, now);
      }
      if (!Number.isFinite(d) || d > maxD) continue;
      const eName = this._mobName(e); if (eName === "magma_cube" && !(d <= 3.15 && Math.abs(Number(e.position.y) - Number(bot.entity.position.y)) <= 2.5) && isMagmaStandoffIgnored(bot, e, { hp: bot.health, lastHurtAt: this._lastHurtAt, now })) continue;
      if (edgeHold && EDGE_HOLD_MOBS.has(eName) && d > EDGE_HOLD_REACH) continue;
      // Melee-aggro LOS gate (runs 073723/074734): entities load through
      // walls, so "spider 23" sealed behind stone kept winning the threat
      // scan and GoalFollow ground out four 10s hit-watches against the
      // wall between, interrupting the climb and smelt. Offense only —
      // the seal/partition/backstop reads elsewhere stay unchanged; a
      // hostile with no eye-line, or >3.5m off our level, joins the ignore
      // list ~30s (the same _attackBan convention as the 0-hits ban in
      // _tick) instead of initiating an approach. A thrown LOS check keeps
      // the target, like the old canSeeBlock fallback; berserk-mode prey
      // stays ungated (foliage is a full cube — a cow under leaves is
      // still dinner).
      const bossMob = isBossMobName(eName);
      const rangedDrowned = eName === "drowned" && this._rangedDrownedEntity(e, now);
      const trueHostile = bossMob || e.kind === "Hostile mobs" || isHostileMobName(eName) || this._isHostile(e);
      // A trident flies over the crest: the off-level/no-LOS gate below is
      // for melee chases, so it must not hide a ranged thrower (run #8's
      // drowned sat ~5 blocks below the hilltop at 9.9m).
      if (!bossMob && trueHostile && !rangedDrowned) {
        let los = true;
        try {
          los = hasLosTo(bot, e.position);
        } catch {
          /* if LOS check unsupported, keep the target */
        }
        if (!los || Math.abs(e.position.y - bot.entity.position.y) > 3.5) {
          // iter203: a close, already-aggro enderman behind a broken LOS is
          // not a safe drop — it teleports and lands -7 from behind. Face
          // it and raise the shield in place (no chase through the wall)
          // instead of walking the line with a silent continue.
          const dy = Math.abs(e.position.y - bot.entity.position.y);
          if (eName === "enderman" && d <= 6.5 && dy <= 3.5 && this._endermanAggro(e, d)) {
            if (d <= 6.0) {
              this._faceThreat(e.position);
              void this._startBlock();
            }
            continue;
          }
          const hurtByThis = bot?._lastMobHurt?.id === e.id && Date.now() - Number(bot?._lastMobHurt?.at || 0) < 5000;
          const freshHurt = hurtByThis || (d <= 3.5 && Date.now() - Number(bot?._lastHurtAt || 0) < 1600);
          const magmaContact = eName === "magma_cube" && d <= 3.15 && dy <= 2.5;
          const activeMelee = magmaContact || (eName === "piglin" && this._isHostile(e)) || hurtByThis;
          const closeMeleeContact = NETHER_MELEE_THREATS.has(eName) && d <= 3.5 && dy <= 2.4 && (freshHurt || activeMelee);
          if (!closeMeleeContact) {
            if (d > 8) {
              bot._attackBan = bot._attackBan || new Map();
              bot._attackBan.set(e.id, Date.now() + 30000);
            }
            continue;
          }
        }
      }
      // A peaceful enderman is never engaged — looking at it is the aggro
      // trigger itself. Once it is already close/attacking, however, ignoring
      // it leaves the bot holding a blaze bailout while being killed.
      if (eName === "enderman" && !this._endermanAggro(e, d)) continue;
      // iter178: a point-blank aggro enderman outranks a farther blaze (90) —
      // it is the mob actually landing hits while the reflex farms.
      const score = this._threatScore(e, d) + (eName === "enderman" && d <= 4 ? 60 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  // iron+ weaponry or real armor — the line where an overmatched mob stops
  // being a death sentence: an iron sword clears a silverfish swarm faster
  // than the call-out replenishes it, armor makes cave-spider poison
  // survivable. A wooden/stone kit loses the same trade every time.
  _wellArmed() {
    const items = this.bot?.inventory?.items?.() || [];
    const ironWeapon = items.some((i) => /^(iron|diamond|netherite)_(sword|axe|shovel|pickaxe)$|trident|bow|crossbow/.test(i.name));
    const ironArmor = items.filter((i) => /^(iron|diamond|netherite|golden)_(helmet|chestplate|leggings|boots)$/.test(i.name)).length >= 2;
    return ironWeapon || ironArmor;
  }

  _clearMotion() {
    try {
      const bot = this.bot;
      for (const s of ["forward", "back", "left", "right", "sprint", "jump", "sneak"]) {
        bot.setControlState(s, false);
      }
    } catch {
      /* ignore */
    }
  }

  _stopBlock(reason = "unknown") { this._lastStopBlockCaller = String(reason || "unknown");
    if (!this._blocking) return;
    if (!this._eatLockActive()) deactivateShieldUse(this.bot);
    else try { this.bot._shieldUseActive = false; this.bot.usingHeldItem = false; } catch {}
    this._blocking = false;
    this._resetShieldReadiness("stopBlock");
    this._lastShieldStopAt = Date.now();
  }

  async _tick() {
    if (this._tickInFlight) return false;
    this._tickInFlight = true;
    try {
      return await this._tickImpl();
    } finally {
      this._tickInFlight = false;
    }
  }

  async _tickImpl() {
    const bot = this.bot;
    if (!bot?.entity || bot.health == null) return;
    if (this.mode === "off" || !this.cfg.enabled) return;

    // A prepared fight is valid only while the stage still owns the exact
    // planner token. Validate on every combat tick, before any target scan or
    // mutation; once invalid, the prepared lane is released immediately.
    if (!this._preparedMutationValid()) return false;

    // A boss tick is mid-await (climb/eat/shoot take seconds) — let it own
    // the bot exclusively or we'd stomp its gear and control states.
    if (this._bossState?._tickBusy) return;

    const now = Date.now();
    if (bot._phaseMove || (this._chaseAt && Date.now() - this._chaseAt > 1000)) this._restoreChaseMovements();
    const inWater = this._isInWater(bot);
    if (!inWater && this._waterSwim) { this._waterSwim = this._waterForward = false; try { for (const k of ["jump", "forward", "back", "left", "right"]) bot.setControlState(k, false); } catch {} }
    this._reconcileBrokenShield();
    if (this._shieldCooldownActive(now) && this._blocking) this._stopBlock("cooldown");
    this._updatePhantomTracks(now);
    this._pruneAggroPiglins(now);
    if (this._eatLockActive(now)) {
      const eatThreat = this._shieldThreat(4.5);
      if (eatThreat && this._criticalEatInterrupt(eatThreat, now)) this._abortEatForMeleeDefense(eatThreat);
    }
    if (this._burning() && await this._burnTick(now)) return;
    const earlyPhantom = this._divingPhantom();
    if (earlyPhantom?.position && await this._phantomTactic(earlyPhantom, earlyPhantom.position.distanceTo(bot.entity.position), now)) return;
    const tridentThreat = this._rangedDrownedThreat(TRIDENT_REACT_RANGE, now);
    if (tridentThreat) {
      bot._combatReflexUntil = now + 400;
      const currentTarget = this._lockedId != null ? bot.entities[this._lockedId] : null;
      if ((!currentTarget || currentTarget.isValid === false) && tridentThreat.name === "drowned" && tridentThreat.e?.id != null) {
        this._lockedId = tridentThreat.e.id;
        this._engagedUntil = Math.max(this._engagedUntil, now + 2000);
        this._stats.lastTarget = "drowned";
      }
      const meleeContact = this._hostileContactWithin(4.5);
      const otherMelee = meleeContact && meleeContact.e?.id !== tridentThreat.e?.id;
      if (!otherMelee) this._faceThreat(tridentThreat.position, tridentThreat.name);
      await this._startBlock();
      this._interruptPhaseForTrident(`ranged-${tridentThreat.name}`);
    }
    const hp = Number(bot.health);
    if (inWater && await this._waterSurvivalTick(Date.now(), hp)) return;

    // Sheltered (sealed burrow pocket / night pillar): hostiles are behind
    // walls we can't path to — engaging only pathfinds against the seal or
    // walks us off the edge. The shelter's own wait-loop handles campers.
    if (!inWater && (bot._inShelter || bot._burrowActive)) {
      // _burrowActive: mid-burrow the reflex's engage-gotos supersede every
      // relocate/carve hop — the bot hot-loops standing still next to the
      // mob it can't outrun anyway. Parked until the burrow resolves.
      this._lockedId = null;
      this._stopBlock("shelter");
      return;
    }

    if (hp > 16) this._coverSteps = 0;
    if (Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0)) > 0 && now - Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0)) <= 4000) this._logCombatHurt(now);

    // Warm up even on a rim where the offensive picker refuses a distant cube.
    // The contact/fresh-hurt gate below still owns phase interruption.
    const magma = this._inNether() ? this._hostileContactWithin(6, "magma_cube") : null;
    const closeShield = this._shieldMeleeHold() || magma;
    const mOpts = { hp: this.bot.health, lastHurtAt: this._lastHurtAt, now }, act = (fn) => withActiveMagma(this.bot, mOpts, fn), aMagma = act(() => (this._inNether() ? this._hostileContactWithin(6, "magma_cube") : null)), aClose = act(() => this._shieldMeleeHold()) || aMagma; const magmaOk = (t) => (!t || this._mobName(t.e || t) !== "magma_cube" || isMagmaThreatActive(this.bot, t.e || t, mOpts)) ? t : null; const fMagma = magmaOk(aMagma), fClose = magmaOk(aClose);
    const warmCube = fMagma || magmaOk(act(() => (this._inNether() && this._hostileContactWithin(6.5, "magma_cube")))); if (aMagma && !fMagma && this._blocking && !this._eatLockActive() && !fClose && !magmaOk(act(() => this._shieldMeleeHold())) && !magmaOk(act(() => this._shieldThreat(6))) && !magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, now))) && !this._rangedDrownedThreat(TRIDENT_HOLD_RANGE, now) && !this._closeVisibleBlaze(3.4) && !this._incomingProjectile(24) && !(this._inNether() && this._closestBlaze(6))) this._stopBlock("magma-standoff"); if (warmCube && !this._blocking && !this._eatLockActive(now)) await this._magmaCloseCounter(warmCube.e, warmCube.d, now, true);
    const warmThreat = fClose || warmCube;
    if (warmThreat && !this._eatLockActive() && this._preparedMutationValid()) {
      if (warmThreat.e?.position) this._faceThreat(warmThreat.e.position, warmThreat.name);
      await this._startBlock();
    }
    if (warmCube && (this._eatLockActive() || (!fClose && this._blocking))) return;
    const holdThreat = bot.inventory?.slots?.[45]?.name !== "shield" && !this._shieldCooldownActive(now) && !this._eatLockActive(now) && magmaOk(act(() => this._shieldThreat()));
    if (holdThreat) {
      const equipped = await this._ensureShieldOffhand(now);
      if (this.mode === "off" || !this._preparedMutationValid() || !this._threatStillLive(holdThreat, 4.5)) return;
      if (equipped && bot.inventory?.slots?.[45]?.name === "shield" && !this._eatLockActive()) {
        if (holdThreat.e?.position) this._faceThreat(holdThreat.e.position, holdThreat.name);
        await this._startBlock();
      }
    }
    const swarmPin = this._blazeSwarmPinInfo();
    if (swarmPin.active) {
      this._lockedId = null;
      this._engagedUntil = 0;
      try { bot.pathfinder?.setGoal?.(null); } catch {}
      try { bot.clearControlStates?.(); } catch {}
      if (swarmPin.nearest?.position) this._faceThreat(swarmPin.nearest.position, "blaze-swarm-pin");
      await this._startBlock();
      return true;
    }

    const closeBlaze = this._inNether() ? this._closestBlaze(6) : null;
    const liveContactAtEntry = magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, Date.now())));
    if (closeBlaze && !liveContactAtEntry) {
      this._faceThreat(closeBlaze.position, "blaze");
      void this._startBlock();
    }

    if (closeBlaze) bot._combatReflexUntil = now + 400;

    const closeMelee = this._closeMeleeThreats(8);
    if (closeMelee.length) bot._combatReflexUntil = now + 400;
    const nearestMelee = closeMelee[0] || null;
    const activeNetherMelee = this._inNether() && nearestMelee;
    if (activeNetherMelee) {
      this._noteMeleeDefense(nearestMelee, now);
      await this._startBlock();
    }
    if (activeNetherMelee && nearestMelee.name === "wither_skeleton") {
      const wd = nearestMelee.e.position.distanceTo(bot.entity.position);
      if (await this._witherSkeletonTactic(nearestMelee.e, wd, hp, now)) return;
    }

    const packInfo = !this._inNether() ? this._surfacePackInfo(7) : null;
    if (packInfo?.packed && (hp <= 16 || packInfo.threats.length >= 3) && await this._surfacePackEscape(packInfo, now)) { bot._combatReflexUntil = now + 400; return; }
    if (packInfo?.packed && (hp <= 16 || packInfo.threats.length >= 3)) {
      bot._combatReflexUntil = now + 400;
      if (bot._phaseMove) { bot._phaseMove = null; try { bot.pathfinder?.setGoal?.(null); } catch {} }
      if (packInfo.nearest?.e?.position) this._faceThreat(packInfo.nearest.e.position, packInfo.nearest.name);
      try { bot.setControlState("forward", false); bot.setControlState("sprint", false); } catch {}
      await this._startBlock(); return;
    }
    if (!this._inNether() && hp <= 12 && !packInfo?.packed && !activeNetherMelee) {
      const lone = this._groundMeleeContact(4.5);
      if (lone) { this._engagedUntil = Math.max(this._engagedUntil, now + 1200); this._kiteAway(lone.e); bot._combatReflexUntil = now + 400; return; }
    }

    // Emergency flee only at very low HP after eat attempt. A close Nether
    // melee mob is never fled back-first: the shielded frontal defense below
    // owns that contact even at critical HP.
    if (hp <= this.cfg.fleeAtHealth && !activeNetherMelee && !magma) {
      await this._tryEat(true);
      if (Number(bot.health) <= this.cfg.fleeAtHealth) {
        if (this._lockedId != null) this._stats.flees += 1;
        const lockedFlee = this._lockedId != null ? bot.entities[this._lockedId] : null;
        const fleeThreat = lockedFlee || act(() => this._pickBestThreat({ maxDistance: 24 })) || null;
        const fleeName = fleeThreat ? this._mobName(fleeThreat) : "";
        const fleeD = fleeThreat?.position ? fleeThreat.position.distanceTo(bot.entity.position) : Infinity;
        const frontShield = NETHER_MELEE_THREATS.has(fleeName) && fleeD <= 8;
        this._lockedId = null;
        this._engagedUntil = 0;
        if (!frontShield && !magmaOk(act(() => this._shieldMeleeHold()))) this._stopBlock("flee");
        try {
          if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
          bot.clearControlStates();
          if (this._inNether()) {
            // a blind back-step walks off a rim — scan the columns first,
            // and if the rim is ringed hold ground behind sneak+wall
            const from = fleeThreat?.position || null;
            if (!this._netherRetreatAway(fleeThreat || from)) void this._netherHoldGround(from);
          } else {
            bot.setControlState("back", true);
            bot.setControlState("sprint", true);
            setTimeout(() => {
              try {
                bot.setControlState("back", false);
                bot.setControlState("sprint", false);
              } catch {
                /* ignore */
              }
            }, 500);
          }
        } catch {
          /* ignore */
        }
        return;
      }
    }

    if (!activeNetherMelee && !magma && (hp <= this.cfg.eatBelowHealth || Number(bot.food) <= this.cfg.eatBelowFood)) {
      // eat if not face-tanking (or force golden apple under heavy pressure)
      const near = act(() => this._pickBestThreat({ maxDistance: 3.5 }));
      const coverFirst = this._inNether() && hp <= 14 ? act(() => this._pickBestThreat({ maxDistance: 4 })) : null;
      if (!coverFirst && (!near || hp <= 10)) {
        void this._tryEat(hp <= 10);
        if (this._eatLockActive()) return;
      }
    }

    if ((this._meleeRecoverUntilHp || 0) <= hp) this._meleeRecoverUntilHp = 0; if (!activeNetherMelee && !magma && !this._eatLockActive() && hp > this.cfg.eatBelowHealth && Number(bot.food) > this.cfg.eatBelowFood && hp <= 17 && Number(bot.food) <= 17 && !this._burning() && !visibleHostileWithin(this, 8.0)) { void this._tryEat(false); if (this._eatLockActive()) return; }
    if (this._inNether() && nearestMelee && nearestMelee.name !== "magma_cube") {
      const severalMelee = closeMelee.length > 1;
      if (hp <= 13 || severalMelee || (this._meleeRecoverUntilHp || 0) > hp) {
        if (hp <= 13 || severalMelee) this._meleeRecoverUntilHp = Math.max(this._meleeRecoverUntilHp || 0, 16);
        this._noteMeleeDefense(nearestMelee, now);
        const coverState = await this._lowHpCover(nearestMelee.e, now);
        if (coverState === "moving") return;
        const postMelee = this._closeMeleeThreats(8)[0] || null;
        if (!postMelee) {
          const pork =
            hp <= 14
              ? (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null
              : null;
          if (pork && !this._eatLockActive()) await this._tryEat(true, pork);
        } else if (hp > 12 && !this._witherEffectActive() && postMelee.d <= this.cfg.meleeDistance + 0.15 && this._isArmed()) {
          const hitsBefore = this._stats.hits;
          await this._meleeHit(postMelee.e, { plain: true });
          if (this._stats.hits > hitsBefore) void this._startBlock();
        }
        void this._startBlock();
        return;
      }
    }

    // Nether low-hp cover reflex (run 28 — hp 11.5→2.6 against a basalt-
    // pocket magma_cube with 0 porkchops eaten): any hostile inside ~4m
    // at hp<=16 is shield + a micro-retreat into rock, never a melee
    // trade — break line-of-sight first, and at hp<=14 a carried
    // cooked_porkchop gets eaten behind that cover until regen takes
    // over (a full hunger bar IS the fuel, so _tryEat's food>=20 early-
    // out marks the recovery point). The lock keeps yielding the phase
    // moves; the melee legs below resume once hp climbs past the trigger.
    if (this._inNether() && hp <= 16) {
      // iter203: an aggro enderman inside 6m is the mob landing hits right
      // now. Yielding the tick to _lowHpCover (micro-retreat into rock) just
      // turns our back on a teleporter that hits through the turn — hand the
      // tick to the melee/shield path instead. Calm bodies, ifrits, piglins,
      // lava and every other cover case are unchanged.
      const coverAggroEnderman = this._closeAggroEnderman(6.0);
      let coverFoe = null;
      let coverD = 4;
      const soloPiglinFight =
        hp >= 16 && closeMelee.length === 1 && closeMelee[0].name === "piglin" && this._isArmed() ? closeMelee[0].e : null;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity || e.isValid === false) continue;
        const eName = this._mobName(e);
        if (isBossMobName(eName)) continue;
        // defensive read, not the engage gate: a provoked zombified_piglin
        // at 3m still hurts even though _isHostile refuses to swing first
        const hostile = e.kind === "Hostile mobs" || isHostileMobName(eName) || this._isHostile(e);
        if (!hostile || e === soloPiglinFight) continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (Number.isFinite(d) && d <= coverD) {
          coverFoe = e;
          coverD = d;
        }
      }
      // Cube counters and wall placement share one decision after the interrupt gate.
      if (coverFoe && !coverAggroEnderman && this._mobName(coverFoe) !== "magma_cube") {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1500);
        this._chaseGoal(null);
        const coverState = await this._lowHpCover(coverFoe, now);
        if (coverState === "moving") return;
        const pork =
          hp <= 14
            ? (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null
            : null;
        const blazeCover = this._mobName(coverFoe) === "blaze";
        if (pork && !this._eatLockActive() && (!blazeCover || this._criticalBlazeEatWindow(hp, now))) {
          await this._tryEat(true, pork, blazeCover ? { covered: true } : {});
        }
        void this._startBlock(); // shield back up for the next contact
        return;
      }
    }

    // m3a-aggro: proactive perimeter sweep before the gear refresh. An armed,
    // healthy bot takes the nearest hostile in range on sight — not after the
    // first hurt. A flier owning the lock (phantom) never starves the ground
    // body that is actually in reach.
    if (this.cfg.autoEngageHostiles && this.mode !== "off" && !this._eatLockActive()
      && Number(bot.health ?? 20) >= SWEEP_MIN_HP && this._isArmed()) {
      const sweep = magmaOk(act(() => this._pickSweepThreat(now)));
      if (sweep) {
        const locked = this._lockedId != null ? bot.entities[this._lockedId] : null;
        const lockedName = locked ? this._mobName(locked) : "";
        const sweepD = sweep.position.distanceTo(bot.entity.position);
        const lockedD = locked?.position ? locked.position.distanceTo(bot.entity.position) : Infinity;
        const earLock = RANGED.has(lockedName) || lockedName === "phantom" || OVERMATCHED.has(lockedName);
        if (!locked || locked.isValid === false || (earLock && sweepD < lockedD)) {
          try {
            bot._attackBan?.delete?.(sweep.id);
          } catch {
            /* map absent */
          }
          this._lockedId = sweep.id;
          this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
          this._stats.engages += 1;
          this._stats.sweeps += 1;
          this._stats.lastTarget = this._mobName(sweep);
        }
      }
    }

    // gear refresh uses current lock for pumpkin/shield choice
    const lockedPreview = this._lockedId != null ? bot.entities[this._lockedId] : null;
    const previewName = lockedPreview ? this._mobName(lockedPreview) : "";
    // While a boss is engaged the boss tick owns the hotbar — a
    // void-launched gear swap from this gap window lands mid-place
    // and stomps the held block (the "diamond_sword place" fails).
    if (!magma && !this._eatLockActive() && !isBossMobName(previewName)) void this._ensureGear(false, lockedPreview);

    let target = this._lockedId != null ? bot.entities[this._lockedId] : null;
    if (!target || target.isValid === false) {
      this._lockedId = null;
      target = null;
    }

    const engaged = now < this._engagedUntil || this.mode === "hold";
    if (!target && (engaged || (this.cfg.autoEngageHostiles && this.mode === "auto"))) {
      target = act(() => this._pickBestThreat());
      if (target) {
        this._lockedId = target.id;
        this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
        this._stats.engages += 1;
        this._stats.lastTarget = this._mobName(target);
      }
    } else if (target && this.cfg.prioritizeExploders) {
      // retarget creeper if closer bomb appears
      const bomb = act(() => this._pickBestThreat({ maxDistance: 8 }));
      if (bomb && EXPLODER.has(this._mobName(bomb)) && bomb.id !== target.id) {
        const dBomb = bomb.position.distanceTo(bot.entity.position);
        const dCur = target.position.distanceTo(bot.entity.position);
        if (dBomb < dCur || dBomb < 5) {
          target = bomb;
          this._lockedId = bomb.id;
          this._stats.lastTarget = this._mobName(bomb);
        }
      }
    }

    // Keep facing a jumping cube across the ledge/LOS selection gap and
    // follow the nearest split instead of a farther locked parent.
    if (magma && (!target || this._mobName(target) === "magma_cube")) target = magma.e;
    if (target && this._mobName(target) === "magma_cube" && !isMagmaThreatActive(this.bot, target, mOpts)) target = fMagma ? fMagma.e : null; if (!target) {
      const liveContact = magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, Date.now())));
      if (liveContact?.e?.position) {
        this._faceThreat(liveContact.e.position, liveContact.name);
        await this._startBlock();
      } else if (closeBlaze) {
        this._faceThreat(closeBlaze.position, "blaze");
        await this._startBlock();
      } else if (magmaOk(act(() => this._shieldMeleeHold()))) {
        await this._startBlock();
      } else {
        // A raised block is held to the wider keep-range: between two throws
        // the thrower may drift past the reaction radius without the shield
        // dropping.
        const hold = this._rangedDrownedThreat(this._blocking ? TRIDENT_HOLD_RANGE : TRIDENT_REACT_RANGE, Date.now());
        if (hold) {
          this._faceThreat(hold.position, hold.name);
          await this._startBlock();
        } else {
          if (this._incomingProjectile(24) || (this._inNether() && this._closestBlaze(6))) await this._startBlock(); else this._stopBlock(magma && !fMagma ? "magma-standoff" : "no-target");
        }
      }
      return;
    }

    // iter178: an aggro enderman inside 4m takes the tick even while the
    // passive split5 blaze farm-lock owns the current target — standing in
    // the farm while it hits is a death. A peaceful enderman or a farm with
    // no close aggro is untouched and still returns through the lock below.
    if ((bot._split5BlazeFarmUntil || 0) > now && this._mobName(target) !== "enderman") {
      let aggroEnderman = null;
      let aggroD = 4;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity || e.isValid === false) continue;
        if (this._mobName(e) !== "enderman") continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (!Number.isFinite(d) || d > aggroD) continue;
        if (!this._endermanAggro(e, d)) continue;
        aggroEnderman = e;
        aggroD = d;
      }
      if (aggroEnderman) {
        target = aggroEnderman;
        this._lockedId = target.id;
        this._stats.lastTarget = "enderman";
      }
    }
    const dist = target.position.distanceTo(bot.entity.position);
    const tName = this._mobName(target); if (tName === "magma_cube" && !isMagmaThreatActive(this.bot, target, mOpts)) { if (this._lockedId === target.id) this._lockedId = null; this._engagedUntil = 0; if (this._blocking && !this._eatLockActive() && !fClose && !magmaOk(act(() => this._shieldMeleeHold())) && !magmaOk(act(() => this._shieldThreat(6))) && !magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, now))) && !this._rangedDrownedThreat(TRIDENT_HOLD_RANGE, now) && !this._closeVisibleBlaze(3.4) && !this._incomingProjectile(24) && !(this._inNether() && this._closestBlaze(6))) this._stopBlock("magma-standoff"); return; }
    if (tName === "piglin" && dist <= AGGRO_PIGLIN_CONTACT_D) {
      const hurtByTarget = target.id != null && bot?._lastMobHurt?.id === target.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
      const dy = Math.abs(Number(target.position.y) - Number(bot.entity.position.y));
      const closeContact = dist <= 3.4 && dy <= 2.4;
      const swingAt = target.id != null ? Number(this._piglinSwingAt?.get?.(target.id) || 0) : 0;
      const swungPointBlank = closeContact && swingAt > 0 && now - swingAt < 2500;
      if (hurtByTarget || (closeContact && (this._piglinProvoked(target) || swungPointBlank))) {
        this._noteAggroPiglin(target, now, hurtByTarget ? "mob-hurt" : "shield-block");
      }
    }
    if (Number.isFinite(dist) && dist <= 32) bot._combatReflexUntil = now + 400;
    if (this._inNether() && tName === "piglin" && dist <= 8) this._faceThreat(target.position);
    // A close active Nether melee threat owns the next instant even if a
    // fortress/spawner approach already owns the pathfinder. Cancel that
    // move, hold the shield, and mark a short interrupt window; long phase
    // loops additionally yield through shouldYield once this lock exists.
    const split5BlazeOwnUntil =
      tName === "blaze" ? Math.max(bot._split5BlazeMeleeUntil || 0, bot._split5BlazeSafetyUntil || 0) : 0;
    const split5CooperativeBlaze = split5BlazeOwnUntil > now;
    const split5PassiveFarmBlaze = tName === "blaze" && !split5CooperativeBlaze && (bot._split5BlazeFarmUntil || 0) > now;
    const closeInterruptRange = tName === "blaze" ? 6 : 5;
    const targetDy = Math.abs(Number(target.position.y) - Number(bot.entity.position.y));
    const magmaFreshHurt = (target.id != null && bot?._lastMobHurt?.id === target.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000) || now - Number(bot?._lastHurtAt || 0) < 1600;
    const magmaSkipInterrupt = tName === "magma_cube" && !magmaFreshHurt && !(dist <= 3.15 && targetDy <= 2.5);
    const witherNonContactNav = tName === "wither_skeleton" && !this._witherInContact(target, dist) && !this._witherFreshHurt(target, now) && !(dist <= 4.0 && Math.abs(Number(target.position.y) - Number(bot.entity.position.y)) <= 2.0 && this._botHasLos(target.position));
    if (this._inNether() && dist <= closeInterruptRange && /^(piglin|piglin_brute|wither_skeleton|blaze|hoglin|zoglin|magma_cube)$/.test(tName) && !witherNonContactNav && !magmaSkipInterrupt) {
      if (!split5CooperativeBlaze) {
        try {
          bot.pathfinder?.setGoal(null);
          bot.stopDigging?.();
          if (bot._phaseMove && bot._phaseMove !== "obsidian") bot._phaseMove = null;
          if (!this._defenseMoveActive(now)) bot.clearControlStates?.();
        } catch {
          /* interruption is best-effort */
        }
        bot._combatInterruptUntil = now + 1400;
        bot._combatInterruptTarget = tName;
      }
      if (tName === "blaze" && this._inNether()) {
        const liveContact = magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, Date.now())));
        if (!liveContact) this._faceThreat(target.position, "blaze");
        void this._startBlock();
      } else {
        void this._startBlock();
      }
    }
    const bossRange = isBossMobName(tName) ? 96 : this.cfg.maxDistance + 6;
    if (!Number.isFinite(dist) || dist > bossRange) {
      this._lockedId = null;
      if (!magmaOk(act(() => this._shieldMeleeHold()))) this._stopBlock("range");
      return;
    }

    // split5 owns the melee cooldown/positioning for a blaze once its attack
    // loop is active. The passive farm ownership flag is weaker: while the
    // farm is only digging/repositioning, a blaze already inside reach gets
    // one plain defensive swing here instead of free contact hits until the
    // next farm decision. No chase or strafe — split5 still owns movement.
    if (split5BlazeOwnUntil > now || split5PassiveFarmBlaze) {
      if (this._hitWatchId === target.id) {
        this._hitWatchAt = now;
        this._hitWatchHits = this._stats.hits;
      }
      const liveContactBeforeEat = magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, Date.now())));
      if (!liveContactBeforeEat && this._blazeShieldThreat(target, dist)) this._faceThreat(target.position, "blaze");
      if (this._criticalBlazeEatWindow(hp, now)) {
        const ate = await this._tryEat(true, null, { covered: true });
        if (ate) {
          const liveContactAfterEat = magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, Date.now())));
          if (!liveContactAfterEat && this._blazeShieldThreat(target, dist)) this._faceThreat(target.position, "blaze");
          await this._startBlock();
          return;
        }
      }
      await this._startBlock();
      const passiveContactDefense =
        split5PassiveFarmBlaze && split5BlazeOwnUntil <= now && dist <= this.cfg.meleeDistance && hp > 12;
      if (passiveContactDefense) {
        bot._combatInterruptUntil = now + 1400;
        bot._combatInterruptTarget = tName;
        await this._meleeHit(target, { plain: true });
        await this._startBlock();
      }
      return;
    }

    // Never fall through to generic pursuit or an unchecked kite on a rim.
    if (
      tName === "magma_cube" &&
      this._inNether() &&
      bot.entity.position.y >= MAGMA_TACTIC_Y &&
      (await this._magmaCubeTactic(target, dist, hp, now))
    ) {
      return;
    }

    // Nether ledge rule (run 100458 — 22.9s of swings at a magma_cube
    // >3.2m out over the rim): on edge footing a magma cube or zombified
    // piglin past melee reach is shield work, not chase work — no goal, no
    // swing. Hold the rim behind sneak+shield; a hop into EDGE_HOLD_REACH
    // falls through to the normal melee path as plain self-defense, and
    // the 10s hit-watch still bans one that never closes. A phase move in
    // flight keeps its own controls — the walk off the rim IS the fix.
    if (EDGE_HOLD_MOBS.has(tName) && dist > EDGE_HOLD_REACH && this._inNether() && this._edgeNear()) {
      this._chaseGoal(null);
      if (!bot._phaseMove) {
        try {
          bot.clearControlStates();
        } catch {
          /* ignore */
        }
        this._sneakGuard();
      }
      void this._startBlock();
      return;
    }

    if (dist <= this.cfg.engageDistance || isBossMobName(tName)) {
      this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
    }
    // Cave-spider poison with no armor kills before a swing lands. Leave
    // before the 10s hit-watch spends the fight in the web (split4b, y=-10).
    if (tName === "cave_spider") {
      const armored =
        (bot.inventory?.items?.() || []).filter((i) =>
          /^(iron|diamond|netherite|golden)_(helmet|chestplate|leggings|boots)$/.test(i.name)
        ).length >= 2;
      if (!armored) {
        this._lockedId = null;
        if (dist < 16) {
          this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
          this._kiteAway(target);
        } else {
          this._engagedUntil = 0;
        }
        return;
      }
    }
    if (this._hitWatchId !== target.id) {
      this._hitWatchId = target.id;
      this._hitWatchAt = now;
      this._hitWatchHits = this._stats.hits;
    }
    if (!isBossMobName(tName) && now - this._hitWatchAt > 10000 && this._stats.hits === this._hitWatchHits && !(EXPLODER.has(tName) && dist <= 12)) {
      if (this._attackBanContactWanted(target, dist, now)) {
        this._hitWatchAt = now;
        this._hitWatchHits = this._stats.hits;
      } else {
        const shieldHold = magmaOk(act(() => this._shieldMeleeHold()));
        if (split5BlazeOwnUntil > now - 1500 || shieldHold) {
          this._hitWatchAt = now;
          this._hitWatchHits = this._stats.hits;
          void this._startBlock();
          return;
        }
        bot._attackBan = bot._attackBan || new Map();
        if ((bot._attackBan.get(target.id) || 0) > now) {
          this._hitWatchId = null;
          this._hitWatchAt = now;
          this._hitWatchHits = this._stats.hits;
          if (this._lockedId === target.id) this._lockedId = null;
          this._engagedUntil = 0;
          return;
        }
        bot._attackBan.set(target.id, now + 60000);
        this._lockedId = null;
        this._engagedUntil = 0;
        // Overlapping 40ms ticks can already hold this same entity in a local
        // variable. Reset the watch synchronously BEFORE the wall/kite awaits so
        // those continuations see a fresh watch instead of logging the same ban
        // once per tick (run 151: 65 copies in 2.6s).
        this._hitWatchId = null;
        this._hitWatchAt = now;
        this._hitWatchHits = this._stats.hits;
        this.log(`[combat] 0 hits in 10s — ignore ${target.id} ${tName}`);
        await dropLosWall(bot, target.position).catch(() => false);
        this._kiteAway(target);
        return;
      }
    }

    // Boss skills take over entirely
    if (isBossMobName(tName)) {
      this._stopBlock("boss");
      try {
        const handled = await bossCombatTick(bot, target, this._bossState, this.log);
        if (handled) {
          this._stats.lastTarget = tName;
          return;
        }
      } catch (err) {
        this.log(`[combat] boss tick: ${err?.message || err}`);
      }
    }

    const name = tName;

    // m2j13: phantoms are never chased in the air; shield + counter only the dive.
    if (name === "phantom" && !isBossMobName(name)) {
      await this._phantomTactic(target, dist, now);
      return;
    }

    // Bare hands lose every trade — never engage unarmed, just create
    // distance (the respawn-camp death spiral lesson: punching a zombie
    // bare-handed is a guaranteed loss). Ranged plinks from ~30 though —
    // kiting only under 14m lets a skeleton shoot the working bot in the
    // back. Hold the lock while fleeing so phase steps yield to the flee.
    if (!this._isArmed() && !isBossMobName(name)) {
      this._lockedId = null;
      const kiteRange = RANGED.has(name) ? 30 : 14;
      if (dist < kiteRange) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
        this._kiteAway(target);
      } else {
        this._engagedUntil = 0;
      }
      return;
    }

    // Overmatched without iron+: a wooden-sword swing at a silverfish calls
    // more out of the stone than it removes, and a cave spider's poison
    // outlasts the fight. Kite to distance exactly like the unarmed case —
    // the win is leaving, not a fight the swarm can join.
    if (OVERMATCHED.has(name) && !this._wellArmed() && !isBossMobName(name)) {
      this._lockedId = null;
      const kiteRange = RANGED.has(name) ? 30 : 16;
      if (dist < kiteRange) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
        this._kiteAway(target);
      } else {
        this._engagedUntil = 0;
      }
      return;
    }

    // A silverfish/endermite PACK is a spawner feed, not a fight: the portal
    // room cage keeps hatching replacements, and every swing that fails to
    // one-shot calls more out of the infested stone. Even an iron kit loses
    // the attrition trade — retreat the corridor instead of meleeing a swarm.
    if ((name === "silverfish" || name === "endermite") && !isBossMobName(name)) {
      let pack = 0;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity) continue;
        const en = this._mobName(e);
        if ((en === "silverfish" || en === "endermite") && e.position.distanceTo(bot.entity.position) < 12) pack += 1;
      }
      if (pack >= 4) {
        this._lockedId = null;
        if (dist < 16) {
          this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
          this._kiteAway(target);
        } else {
          this._engagedUntil = 0;
        }
        return;
      }
    }

    // Creeper: armed bots run the hit-and-back profile (strike 2.4-3.6m,
    // sprint out past 4.6m to reset the fuse, repeat). Bare hands still only
    // create distance.
    if (EXPLODER.has(name)) {
      // A farm or dig sets _phaseMove and used to keep walking into the hiss.
      if (dist < 7) {
        try {
          bot.pathfinder?.setGoal(null);
          if (bot._phaseMove !== "obsidian") bot._phaseMove = null;
        } catch {
          /* ignore */
        }
      }
      await this._creeperTactic(target, dist, now);
      return;
    }

    // Shield vs ranged / heavy melee. Ghast and skeleton within 12 raise the
    // off-hand shield and, under 10hp, are not pathed into.
    const heavyMelee = name === "vindicator" || name === "ravager" || name === "piglin_brute" || name === "enderman" || (this._inNether() && NETHER_SHIELD_MELEE.has(name));
    // iter203: an enderman hits from up to 6m (teleport + reach) — widen only
    // its shield radius; every other heavy melee body keeps the 4.5m gate.
    const heavyMeleeClose = name === "enderman" ? dist <= 6.0 : dist < 4.5;
    const ghastOrSkel = (name === "ghast" || name === "skeleton") && dist <= 12;
    if (ghastOrSkel && bot.inventory?.slots?.[45]?.name === "shield" && !this._eatLockActive() && !/water/.test(bot.heldItem?.name || "")) {
      try {
        const raised = activateShieldOnce(bot, true);
        if (raised) {
          this._blocking = true;
          this._stats.blocks += 1;
        } else if (bot._shieldUseActive === true && bot.usingHeldItem !== false) {
          this._blocking = true;
        }
      } catch {
        /* off-hand shield */
      }
    }
    if (ghastOrSkel && (bot.health ?? 20) < 10 && dist > this.cfg.meleeDistance) {
      try {
        if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
      } catch {
        /* ignore */
      }
      return;
    }
    if (this._shouldBlock(target, dist) || ghastOrSkel || (heavyMelee && heavyMeleeClose && now - this._lastHitAt < 200)) {
      if (!this._blocking) void this._startBlock();
      if (dist > this.cfg.meleeDistance && name !== "ghast" && !this._holdAgainstWaterDrowned(target, name, dist)) {
        this._chaseGoal(new goals.GoalFollow(target, heavyMelee ? 2.4 : 2.0));
      }
      const inbound = this._incomingProjectile(24);
      const liveContact = magmaOk(act(() => this._nonBlazeMeleeContact(4.0, 2.2, Date.now())));
      if (!liveContact && this._inNether() && (this._blazeShieldThreat(target, dist) || inbound)) this._faceThreat(this._blazeShieldThreat(target, dist) ? target.position : inbound.position, this._blazeShieldThreat(target, dist) ? "blaze" : "fireball");
    } else if (!(heavyMelee && dist <= this.cfg.meleeDistance) && !magmaOk(act(() => this._shieldMeleeHold()))) {
      this._stopBlock("switch");
    }

    // A ghast floats over the lava it baits you onto — a follow-goal
    // bridge-walks the lake it shoots from. Never chase: hold ground
    // (the shield check above already covers inbound fireballs) and
    // swing only if one swoops into reach.
    if (name === "ghast") {
      if (dist <= this.cfg.meleeDistance) void this._meleeHit(target);
      return;
    }

    // iter38 run-47/48/50: ALL THREE delta deaths were the same trade — a
    // magma_cube melee at y~41 whose knockback vector threw the bot into
    // the lava lake behind it. Never accept an open trade on a lava rim:
    // freeze forward motion, shield up, sidestep OFF the knockback line
    // (perpendicular — toward neither mob nor lava) when a safe cell
    // exists, and swing strictly in place. Kill-aura stays correct: the
    // swing is allowed, the CHASE across the rim is what is banned.
    if (this._inNether() && dist <= 6.5) {
      const rim = this._lavaBehindCell(target.position);
      if (rim) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
        this._chaseGoal(null);
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sprint", false);
          bot.setControlState("jump", false);
        } catch {
          /* controls gone */
        }
        void this._startBlock();
        if (!bot._phaseMove) this._sideStepOffRim(target.position);
        if (dist <= this.cfg.meleeDistance) void this._meleeHit(target, { plain: true });
        return;
      }
    }

    // Enderman: always hard-chase (teleports), water when in range, look only at feet
    if (name === "enderman") {
      this._engagedUntil = Math.max(this._engagedUntil, now + 15000);
      if (dist <= 5) void this._splashWaterNear(target);
      if (dist > this.cfg.meleeDistance) {
        this._chaseGoal(new goals.GoalNear(target.position.x, target.position.y, target.position.z, 1));
        if (!bot._phaseMove) {
          const edge = this._sneakGuard();
          bot.setControlState("sprint", !edge);
          bot.setControlState("forward", true);
          bot.setControlState("jump", !edge);
        }
        // swing if slightly out of range but line of sight
        if (dist < 4.2 && now - this._lastHitAt >= this.cfg.cooldownMs) {
          void this._meleeHit(target);
        }
        return;
      }
    }

    // Evoker: keep moving, never stand still for fangs
    if (name === "evoker") {
      this._strafeAround(target);
      if (dist < 3) this._kiteAway(target);
    }

    // Piglin brute: always shield between swings
    if (name === "piglin_brute" && dist < 5) {
      if (now - this._lastHitAt > 100) void this._startBlock();
    }

    if (this._holdAgainstWaterDrowned(target, name, dist)) {
      // Stay dry behind the block: its tridents are shield work, and a chase
      // into the lake is the drowning trap, not a kill.
      void this._startBlock();
      return;
    }

    if (dist > this.cfg.meleeDistance) {
      // m3a-aggro geo safety: never step into lava, the lake or a drop to close
      // on a mob. Hold the dry edge behind the shield and swing only inside
      // reach (<=3.2m); the chase waits for the mob to come back to dry land.
      if (!this._geoStepSafeToward(target)) {
        this._chaseGoal(null);
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sprint", false);
        } catch {
          /* ignore */
        }
        this._faceThreat(target.position, name);
        await this._startBlock();
        if (dist <= 3.2) void this._meleeHit(target, { plain: true });
        return;
      }
      // ranged: close gap aggressively
      const range = RANGED.has(name) ? 1.8 : 2.2;
      this._chaseGoal(new goals.GoalFollow(target, range));
      if (!bot._phaseMove) bot.setControlState("sprint", !this._sneakGuard());
      return;
    }

    // Melee range. A phase-owned move in flight (migration/goto) keeps it:
    // clearing the goal to strafe in place aborts the escape leg every time
    // a mob wanders into reach — the migration through a kill field dies to
    // "goal superseded" one mob at a time. Outrunning a melee mob IS the
    // escape; we still swing back defensively without owning the position.
    if (!bot._phaseMove || packInfo?.packed) {
      try {
        bot.pathfinder.setGoal(null);
      } catch {
        /* ignore */
      }
      if (packInfo?.packed && bot._phaseMove) bot._phaseMove = null;
      if (this._dryStrafeSafe(target)) this._strafeAround(target);
    }
    if (this._blocking && bot.inventory?.slots?.[45]?.name === "shield" && !this._shieldReady(now) && !/_sword|_axe|trident/.test(bot.heldItem?.name || "")) {
      this._faceThreat(target.position, name);
      await this._startBlock();
      return;
    }
    void this._meleeHit(target);
  }
}

installShieldEat(CombatReflex.prototype);
installThreats(CombatReflex.prototype);
installMovement(CombatReflex.prototype);
installMagmaBurn(CombatReflex.prototype);
installMelee(CombatReflex.prototype);

export { CombatReflex };
